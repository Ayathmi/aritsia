package com.aritsia.client

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.MimeTypeMap
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.documentfile.provider.DocumentFile
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.ByteArrayOutputStream
import java.io.FileInputStream
import java.io.FileOutputStream

class MainActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "AritsiaMain"
        private const val WEBVIEW_TAG = "AritsiaWebView"
        private const val APP_ORIGIN = "https://appassets.androidplatform.net"
        private const val START_URL = "$APP_ORIGIN/assets/web/index.html"
        private const val MAX_JSON_BYTES = 2_000_000
        private const val MAX_PICKED_IMAGES = 10
        // Same screen short-side breakpoint as renderer/utils/android-layout.ts.
        private const val TABLET_MIN_DP = 540
        private val DIRECT_IMAGE_EXTS = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp")
    }

    private lateinit var webView: WebView
    private lateinit var rootContainer: FrameLayout
    private lateinit var httpClient: NativeHttpClient
    private lateinit var pythonBridge: PythonBridge
    private lateinit var nativeBridge: AritsiaNativeBridge
    private val albumThumbnails = AlbumThumbnails()
    private var lastImeVisible = false
    private var lastInsetTopDp = 0f
    private var lastInsetBottomDp = 0f
    private var lastInsetLeftDp = 0f
    private var lastInsetRightDp = 0f
    private var lastRootBackPressMs = 0L

    @Volatile
    private var pageReady = false
    private val pendingSharedPaths = mutableListOf<String>()
    private val pendingJsonPaths = mutableListOf<String>()
    private var pendingNavigatePayload: JSONObject? = null

    // Pending SAF activity continuations
    private var pendingMultiFiles: CompletableDeferred<List<Uri>>? = null
    private var pendingImages: CompletableDeferred<List<Uri>>? = null
    private var pendingSingleFile: CompletableDeferred<Uri?>? = null
    private var pendingFolderTree: CompletableDeferred<Uri?>? = null
    private var pendingSaveFile: CompletableDeferred<Uri?>? = null

    private lateinit var openMultipleLauncher: ActivityResultLauncher<Array<String>>
    private lateinit var pickImagesLauncher: ActivityResultLauncher<PickVisualMediaRequest>
    private lateinit var openSingleLauncher: ActivityResultLauncher<Array<String>>
    private lateinit var openTreeLauncher: ActivityResultLauncher<Uri?>
    private lateinit var createDocLauncher: ActivityResultLauncher<Intent>
    private lateinit var notifPermLauncher: ActivityResultLauncher<String>

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyScreenOrientation(resources.configuration)

        NotificationHelper.ensureChannels(this)
        registerActivityLaunchers()

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        httpClient = NativeHttpClient()
        pythonBridge = PythonBridge(applicationContext)

        val isDarkNow = isSystemDarkMode()
        val initBgColor = getColor(R.color.aritsia_bg)

        webView = WebView(this).apply {
            setBackgroundColor(initBgColor)
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                @Suppress("DEPRECATION")
                allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = false
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
        }

        nativeBridge = AritsiaNativeBridge(this, webView, httpClient, pythonBridge)
        webView.addJavascriptInterface(nativeBridge, "AritsiaNative")

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                if (uri.host == "appassets.androidplatform.net") {
                    return false
                }
                val scheme = (uri.scheme ?: "").lowercase()
                if (scheme == "https" || scheme == "http") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                        // no browser installed
                    }
                }
                // Block file://, javascript:, intent:, and custom schemes inside WebView
                return true
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                if (uri.host == "appassets.androidplatform.net" && uri.path == "/local-file") {
                    return serveLocalFile(uri.getQueryParameter("path"), uri.getQueryParameter("thumbnail") == "1")
                }
                return assetLoader.shouldInterceptRequest(uri)
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                Log.i(TAG, "WebView loaded: $url (API ${Build.VERSION.SDK_INT}, ${Build.MANUFACTURER} ${Build.MODEL})")
                pageReady = true
                pushCssInsetsToWebView()
                pushThemeToWebView()
                flushPendingIntentEvents()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                val msg = "${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})"
                when (consoleMessage.messageLevel()) {
                    ConsoleMessage.MessageLevel.ERROR -> Log.e(WEBVIEW_TAG, msg)
                    ConsoleMessage.MessageLevel.WARNING -> Log.w(WEBVIEW_TAG, msg)
                    else -> Log.d(WEBVIEW_TAG, msg)
                }
                return true
            }
        }

        // True full-screen edge-to-edge immersion (transparent status bar & gesture nav pill, zero black bars!)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isStatusBarContrastEnforced = false
            window.isNavigationBarContrastEnforced = false
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(initBgColor)
            addView(
                webView,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
        }
        applySystemBarAppearance(isDarkNow)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val sysBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density.coerceAtLeast(1f)

            // Keep top/left/right = 0 so app background flows seamlessly behind status bar & gesture pill.
            // Only apply bottom native padding when soft keyboard (IME) is open to lift the composer above IME.
            view.setPadding(0, 0, 0, if (imeVisible) ime.bottom else 0)

            lastInsetTopDp = sysBars.top / density
            lastInsetBottomDp = if (imeVisible) 0f else (sysBars.bottom / density)
            lastInsetLeftDp = sysBars.left / density
            lastInsetRightDp = sysBars.right / density
            val keyboardOpened = imeVisible && !lastImeVisible
            lastImeVisible = imeVisible
            pushCssInsetsToWebView()

            if (keyboardOpened && pageReady) {
                webView.postDelayed({
                    webView.evaluateJavascript(
                        "(function(){var el=document.activeElement;if(el&&(el.tagName==='TEXTAREA'||el.tagName==='INPUT')){el.scrollIntoView({block:'nearest',behavior:'smooth'});}})();",
                        null
                    )
                }, 120L)
            }
            WindowInsetsCompat.CONSUMED
        }

        setContentView(rootContainer)
        ViewCompat.requestApplyInsets(rootContainer)

        // Item #36: Delegate Android Back key/gesture to WebView in-app navigation stack first.
        // Only move app to background on double-back when already at the root screen.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!pageReady) {
                    moveTaskToBack(true)
                    return
                }
                webView.evaluateJavascript(
                    "(function(){try{return Boolean(window.__aritsiaHandleAndroidBack&&window.__aritsiaHandleAndroidBack());}catch(e){return false;}})();"
                ) { result ->
                    if (result == "true") {
                        lastRootBackPressMs = 0L
                        return@evaluateJavascript
                    }
                    val now = System.currentTimeMillis()
                    if (now - lastRootBackPressMs <= 2000L) {
                        lastRootBackPressMs = 0L
                        moveTaskToBack(true)
                    } else {
                        lastRootBackPressMs = now
                        val isZh = resources.configuration.locales[0]?.language?.startsWith("zh") == true
                        Toast.makeText(
                            this@MainActivity,
                            if (isZh) "再按一次返回桌面" else "Press back again to minimize",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                }
            }
        })

        requestNotificationPermissionIfNeeded()
        handleIncomingIntent(intent)
        webView.loadUrl(START_URL)
    }

    override fun onResume() {
        super.onResume()
        NotificationHelper.isAppInForeground = true
    }

    override fun onPause() {
        NotificationHelper.isAppInForeground = false
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyScreenOrientation(newConfig)
        val isDark = (newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val bg = getColor(R.color.aritsia_bg)
        rootContainer.setBackgroundColor(bg)
        webView.setBackgroundColor(bg)
        applySystemBarAppearance(isDark)
        pushThemeToWebView(isDark)
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun applyScreenOrientation(config: Configuration) {
        // Use the full display so a keyboard or a narrow tablet window cannot trigger portrait lock.
        val shortSideDp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = windowManager.maximumWindowMetrics.bounds
            minOf(bounds.width(), bounds.height()) / resources.displayMetrics.density
        } else {
            config.smallestScreenWidthDp.toFloat()
        }
        val orientation = if (shortSideDp < TABLET_MIN_DP) {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        } else {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        if (requestedOrientation != orientation) requestedOrientation = orientation
    }

    private fun isSystemDarkMode(): Boolean {
        return (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }

    private fun applySystemBarAppearance(isDark: Boolean) {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !isDark
            isAppearanceLightNavigationBars = !isDark
        }
    }

    private fun pushCssInsetsToWebView() {
        if (!pageReady) return
        val js = """
            (function(){
              document.documentElement.classList.toggle('ime-open', $lastImeVisible);
              var s = document.documentElement.style;
              s.setProperty('--aritsia-inset-top', '${String.format(java.util.Locale.US, "%.1f", lastInsetTopDp)}px');
              s.setProperty('--aritsia-inset-bottom', '${String.format(java.util.Locale.US, "%.1f", lastInsetBottomDp)}px');
              s.setProperty('--aritsia-inset-left', '${String.format(java.util.Locale.US, "%.1f", lastInsetLeftDp)}px');
              s.setProperty('--aritsia-inset-right', '${String.format(java.util.Locale.US, "%.1f", lastInsetRightDp)}px');
            })();
        """.trimIndent()
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    private fun pushThemeToWebView(isDark: Boolean = isSystemDarkMode()) {
        if (!pageReady) return
        val themeStr = if (isDark) "dark" else "light"
        nativeBridge.emitEvent("native:theme", JSONObject().put("theme", themeStr).toString())
    }

    override fun onDestroy() {
        nativeBridge.destroy()
        webView.destroy()
        super.onDestroy()
    }

    private fun registerActivityLaunchers() {
        openMultipleLauncher = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            pendingMultiFiles?.complete(uris ?: emptyList())
            pendingMultiFiles = null
        }

        pickImagesLauncher = registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_PICKED_IMAGES)) { uris ->
            pendingImages?.complete(uris.take(MAX_PICKED_IMAGES))
            pendingImages = null
        }

        openSingleLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            pendingSingleFile?.complete(uri)
            pendingSingleFile = null
        }

        openTreeLauncher = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            pendingFolderTree?.complete(uri)
            pendingFolderTree = null
        }

        createDocLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            pendingSaveFile?.complete(if (result.resultCode == Activity.RESULT_OK) result.data?.data else null)
            pendingSaveFile = null
        }

        notifPermLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            Log.i(TAG, "POST_NOTIFICATIONS granted=$granted")
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun serveLocalFile(rawPath: String?, thumbnail: Boolean): WebResourceResponse {
        if (rawPath.isNullOrBlank()) {
            return WebResourceResponse("text/plain", "utf-8", 400, "Bad Request", emptyMap(), null)
        }
        return try {
            val target = File(rawPath).canonicalFile
            val allowedRoots = if (thumbnail) listOf(
                File(filesDir.canonicalFile, "aritsia/generated").path,
                File(cacheDir.canonicalFile, "aritsia_cache").path
            ) else listOfNotNull(
                filesDir.canonicalPath,
                cacheDir.canonicalPath,
                getExternalFilesDir(null)?.canonicalPath
            )
            val insideAllowed = allowedRoots.any { root ->
                target.path == root || target.path.startsWith("$root${File.separator}")
            }
            if (!insideAllowed || !target.exists() || !target.isFile ||
                (thumbnail && target.extension.lowercase() !in DIRECT_IMAGE_EXTS)) {
                Log.w(TAG, "Blocked or missing local-file request: ${target.path}")
                return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null)
            }
            val mime = if (thumbnail) "image/png" else guessMimeType(target.name)
            val headers = mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cache-Control" to "no-store"
            )
            val stream = if (thumbnail) albumThumbnails.read(target).inputStream() else FileInputStream(target)
            WebResourceResponse(mime, null, 200, "OK", headers, stream)
        } catch (e: Exception) {
            Log.e(TAG, "serveLocalFile error: ${e.message}")
            WebResourceResponse("text/plain", "utf-8", 500, "Error", emptyMap(), null)
        }
    }

    private fun guessMimeType(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext in markdownExtensions) return "text/markdown"
        return when (ext) {
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "bmp" -> "image/bmp"
            "svg" -> "image/svg+xml"
            "psd" -> "image/vnd.adobe.photoshop"
            "doc" -> "application/msword"
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xls" -> "application/vnd.ms-excel"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "ppt" -> "application/vnd.ms-powerpoint"
            "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
    }

    // --- SAF File Pickers called from AritsiaNativeBridge ---

    suspend fun pickFilesSuspending(multi: Boolean, mimeTypes: Array<String>): List<String> {
        val uris: List<Uri> = if (multi) {
            val deferred = CompletableDeferred<List<Uri>>()
            pendingMultiFiles = deferred
            withContext(Dispatchers.Main) {
                openMultipleLauncher.launch(mimeTypes)
            }
            deferred.await()
        } else {
            listOfNotNull(pickSingleDocument(mimeTypes))
        }
        return withContext(Dispatchers.IO) {
            uris.mapNotNull { copyContentUriToImport(it) }
        }
    }

    private suspend fun pickSingleDocument(mimeTypes: Array<String>): Uri? {
        val deferred = CompletableDeferred<Uri?>()
        withContext(Dispatchers.Main) {
            check(pendingSingleFile == null) { "A document picker is already open" }
            pendingSingleFile = deferred
            try {
                openSingleLauncher.launch(mimeTypes)
            } catch (e: Exception) {
                pendingSingleFile = null
                throw e
            }
        }
        return deferred.await()
    }

    suspend fun pickJsonSuspending(): String? {
        val uri = pickSingleDocument(arrayOf("application/json", "text/json")) ?: return null
        return withContext(Dispatchers.IO) { readJsonUri(uri) }
    }

    suspend fun pickImagesSuspending(): List<String> {
        val deferred = CompletableDeferred<List<Uri>>()
        withContext(Dispatchers.Main) {
            check(pendingImages == null) { "The photo picker is already open" }
            pendingImages = deferred
            try {
                pickImagesLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            } catch (e: Exception) {
                pendingImages = null
                throw e
            }
        }
        return withContext(Dispatchers.IO) { deferred.await().map(::importPickedImage) }
    }

    private fun importPickedImage(uri: Uri): String {
        val mime = contentResolver.getType(uri)
        val name = queryDisplayName(uri).orEmpty()
        val extension = name.substringAfterLast('.', "").lowercase()
        if (extension in DIRECT_IMAGE_EXTS) {
            return requireNotNull(copyContentUriToImport(uri)) { "Could not import the selected photo" }
        }
        val mimeExtension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
        if (mimeExtension != null && mimeExtension in DIRECT_IMAGE_EXTS) {
            return requireNotNull(copyContentUriToImport(uri, "photo.$mimeExtension")) { "Could not import the selected photo" }
        }

        val imports = File(filesDir, "aritsia/imports").apply { mkdirs() }
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { decoder, info, _ ->
            require(info.size.width.toLong() * info.size.height <= 50_000_000) { "Selected photo is too large" }
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
        val destination = File.createTempFile("photo_", ".png", imports)
        try {
            destination.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
            return destination.absolutePath
        } catch (e: Exception) {
            destination.delete()
            throw e
        } finally {
            bitmap.recycle()
        }
    }

    suspend fun pickFolderSuspending(): List<String> {
        val deferred = CompletableDeferred<Uri?>()
        pendingFolderTree = deferred
        withContext(Dispatchers.Main) {
            openTreeLauncher.launch(null)
        }
        val treeUri = deferred.await() ?: return emptyList()

        return withContext(Dispatchers.IO) {
            try {
                contentResolver.takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            } catch (_: Exception) {
                // Some providers don't support persistable permissions; proceed with one-time copy
            }
            val treeDoc = DocumentFile.fromTreeUri(this@MainActivity, treeUri)
            val folderName = sanitizeFileName(treeDoc?.name ?: "Workspace_${System.currentTimeMillis() % 10000}")
            val localWsDir = File(File(filesDir, "aritsia/workspaces"), folderName).apply { mkdirs() }

            // Import top-level art assets from selected SAF folder so Python/PSD tools have direct POSIX access
            var copied = 0
            treeDoc?.listFiles()?.forEach { child ->
                if (copied >= 100) return@forEach
                if (!child.isFile) return@forEach
                val childName = child.name ?: return@forEach
                val ext = childName.substringAfterLast('.', "").lowercase()
                val markdown = markdownFileName(childName, if (ext in supportedArtExtensions) null else child.type)
                if (ext in supportedArtExtensions || markdown != null) {
                    val dest = File(localWsDir, markdown ?: sanitizeFileName(childName))
                    try {
                        contentResolver.openInputStream(child.uri)?.use { input ->
                            FileOutputStream(dest).use { output -> input.copyTo(output) }
                        }
                        copied++
                    } catch (e: Exception) {
                        Log.w(TAG, "Skip SAF file $childName: ${e.message}")
                    }
                }
            }
            Log.i(TAG, "Imported SAF folder '$folderName' ($copied art files) -> ${localWsDir.absolutePath}")
            listOf(localWsDir.absolutePath)
        }
    }

    suspend fun saveFileSuspending(
        sourcePath: String,
        suggestedName: String,
        mimeType: String
    ): JSONObject {
        val src = File(sourcePath)
        if (!src.exists() || !src.isFile) {
            throw IllegalArgumentException("Source file not found: $sourcePath")
        }
        val deferred = CompletableDeferred<Uri?>()
        withContext(Dispatchers.Main) {
            check(pendingSaveFile == null) { "A save dialog is already open" }
            pendingSaveFile = deferred
            try {
                createDocLauncher.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType
                    putExtra(Intent.EXTRA_TITLE, suggestedName)
                })
            } catch (e: Exception) {
                pendingSaveFile = null
                throw e
            }
        }
        val destUri = deferred.await()
            ?: return JSONObject().put("canceled", true)

        return withContext(Dispatchers.IO) {
            contentResolver.openOutputStream(destUri)?.use { output ->
                FileInputStream(src).use { input -> input.copyTo(output) }
            } ?: throw IllegalStateException("Unable to open destination stream")

            val displayName = queryDisplayName(destUri) ?: suggestedName
            Log.i(TAG, "Exported ${src.name} ($mimeType) -> $displayName")
            JSONObject()
                .put("canceled", false)
                .put("outputPath", displayName)
        }
    }

    // --- Incoming Share Intents & Notification Deep Links ---

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return

        // 1. Notification tap deep-link
        val sessId = intent.getStringExtra(NotificationHelper.EXTRA_SESSION_ID)
        if (!sessId.isNullOrBlank()) {
            val agentId = intent.getStringExtra(NotificationHelper.EXTRA_AGENT_ID)
            val nav = JSONObject()
                .put("kind", "agent")
                .put("sessionId", sessId)
                .put("agentId", if (agentId.isNullOrBlank()) JSONObject.NULL else agentId)
            pendingNavigatePayload = nav
            if (pageReady) flushPendingIntentEvents()
        }

        if (intent.action == Intent.ACTION_VIEW) {
            val uri = intent.data?.takeIf { it.scheme == "content" } ?: return
            Thread {
                try {
                    val file = File.createTempFile("opened_", ".json", openedJsonDir())
                    try {
                        file.writeText(readJsonUri(uri))
                    } catch (e: Exception) {
                        file.delete()
                        throw e
                    }
                    synchronized(pendingJsonPaths) { pendingJsonPaths.add(file.absolutePath) }
                    if (pageReady) nativeBridge.emitEvent("native:openedJsonReady", "null")
                } catch (e: Exception) {
                    runOnUiThread {
                        Toast.makeText(this, R.string.open_json_failed, Toast.LENGTH_LONG).show()
                    }
                }
            }.start()
            return
        }

        // 2. Android Share Sheet (ACTION_SEND / ACTION_SEND_MULTIPLE)
        val uris = mutableListOf<Uri>()
        when (intent.action) {
            Intent.ACTION_SEND -> {
                @Suppress("DEPRECATION")
                val u = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (u != null) uris.add(u)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                @Suppress("DEPRECATION")
                val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                if (list != null) uris.addAll(list)
            }
        }

        if (uris.isNotEmpty()) {
            Thread {
                val imported = uris.mapNotNull { copyContentUriToImport(it) }
                if (imported.isNotEmpty()) {
                    synchronized(pendingSharedPaths) {
                        pendingSharedPaths.addAll(imported)
                    }
                    if (pageReady) flushPendingIntentEvents()
                }
            }.start()
        }
    }

    private fun flushPendingIntentEvents() {
        val nav = pendingNavigatePayload
        if (nav != null) {
            pendingNavigatePayload = null
            nativeBridge.emitEvent("native:navigate", nav.toString())
        }

        val sharedCopy: List<String>
        if (synchronized(pendingJsonPaths) { pendingJsonPaths.isNotEmpty() }) {
            nativeBridge.emitEvent("native:openedJsonReady", "null")
        }
        synchronized(pendingSharedPaths) {
            if (pendingSharedPaths.isEmpty()) return
            sharedCopy = pendingSharedPaths.toList()
            pendingSharedPaths.clear()
        }
        nativeBridge.emitEvent("native:sharedFiles", JSONArray(sharedCopy).toString())
    }

    private fun openedJsonDir() = File(cacheDir, "opened_json").apply { mkdirs() }

    fun takeOpenedJson(): List<String> = synchronized(pendingJsonPaths) {
        pendingJsonPaths.toList().also { pendingJsonPaths.clear() }
    }

    fun readOpenedJson(path: String): String {
        val file = File(path).canonicalFile
        require(file.parentFile == openedJsonDir().canonicalFile && file.isFile && file.length() <= MAX_JSON_BYTES) {
            "Invalid opened JSON file"
        }
        return file.readText()
    }

    fun releaseOpenedJson(path: String): Boolean {
        val file = File(path).canonicalFile
        return file.parentFile == openedJsonDir().canonicalFile && file.delete()
    }

    private fun readJsonUri(uri: Uri): String {
        require(uri.scheme == "content") { "Expected a file from the system picker" }
        return contentResolver.openInputStream(uri)?.use { input ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                require(output.size() + count <= MAX_JSON_BYTES) { "JSON file exceeds 2 MB" }
                output.write(buffer, 0, count)
            }
            output.toByteArray().toString(Charsets.UTF_8)
        } ?: throw IllegalArgumentException("Could not read the selected JSON file")
    }

    private fun copyContentUriToImport(uri: Uri, fallbackName: String? = null): String? {
        return try {
            val rawName = fallbackName ?: queryDisplayName(uri)
            val ext = rawName.orEmpty().substringAfterLast('.', "").lowercase()
            val markdown = markdownFileName(rawName, if (ext in supportedArtExtensions) null else contentResolver.getType(uri))
            val importsDir = File(filesDir, "aritsia/imports").apply { mkdirs() }
            val dest = if (markdown != null) {
                require(uri.scheme == "content") { "Select a document from a content provider" }
                // Isolate repeated imports without adding a timestamp to the name sent to the model.
                val directory = java.nio.file.Files.createTempDirectory(importsDir.toPath(), "markdown_")
                File(directory.toFile(), markdown)
            } else {
                val cleanName = sanitizeFileName(rawName ?: "imported_${System.currentTimeMillis()}.png")
                File(importsDir, "${System.currentTimeMillis()}_$cleanName")
            }
            contentResolver.openInputStream(uri)?.use { input ->
                FileOutputStream(dest).use { output -> input.copyTo(output) }
            } ?: return null
            Log.d(TAG, "Imported content URI -> ${dest.absolutePath} (${dest.length()} bytes)")
            dest.absolutePath
        } catch (e: Exception) {
            Log.e(TAG, "Failed to import URI $uri: ${e.message}", e)
            null
        }
    }

    private fun queryDisplayName(uri: Uri): String? {
        if (uri.scheme == "file") return uri.lastPathSegment
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) return cursor.getString(idx)
            }
        }
        return uri.lastPathSegment
    }

    private fun sanitizeFileName(name: String): String {
        val cleaned = name.replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_").trim('_')
        return cleaned.ifBlank { "file_${System.currentTimeMillis()}" }
    }
}
