package com.aritsia.client

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.FileProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Async JSON-RPC & Event bridge exposed to WebView as `window.AritsiaNative`.
 * All heavy I/O, HTTP, and Python operations run off the UI thread.
 */
class AritsiaNativeBridge(
    private val activity: MainActivity,
    private val webView: WebView,
    private val httpClient: NativeHttpClient,
    private val pythonBridge: PythonBridge
) {

    companion object {
        private const val TAG = "AritsiaNative"
        private const val KEYSTORE_ALIAS = "aritsia_api_secret_aes_key"
        private val SUPPORTED_ART_EXTS = setOf(
            ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".psd", ".psb",
            ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".pdf"
        )
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val protectionPreferences = activity.getSharedPreferences("secret_protection", Context.MODE_PRIVATE)

    private val storageRoot: File by lazy {
        File(activity.filesDir, "aritsia").apply { mkdirs() }
    }
    private val cacheRoot: File by lazy {
        File(activity.cacheDir, "aritsia_cache").apply { mkdirs() }
    }
    private val psdLayerCacheDir: File by lazy {
        File(cacheRoot, "psd_layers").apply { mkdirs() }
    }
    private val generatedDir: File by lazy {
        File(storageRoot, "generated").apply { mkdirs() }
    }

    fun destroy() {
        scope.cancel()
    }

    @JavascriptInterface
    fun invoke(callId: String, method: String, paramsJson: String) {
        scope.launch {
            try {
                val params = if (paramsJson.isBlank()) JSONObject() else JSONObject(paramsJson)
                val result = dispatch(method, params)
                resolveCall(callId, true, serializeValue(result))
            } catch (e: Exception) {
                Log.e(TAG, "Bridge error [$method]: ${e.message}", e)
                val errJson = JSONObject().put("error", e.message ?: e.toString()).toString()
                resolveCall(callId, false, errJson)
            }
        }
    }

    fun emitEvent(channel: String, payloadJson: String) {
        val js = "window.__aritsiaNativeEvent && window.__aritsiaNativeEvent(${JSONObject.quote(channel)}, ${JSONObject.quote(payloadJson)});"
        activity.runOnUiThread {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun resolveCall(callId: String, ok: Boolean, payloadJson: String) {
        val js = "window.__aritsiaNativeResolve && window.__aritsiaNativeResolve(${JSONObject.quote(callId)}, $ok, ${JSONObject.quote(payloadJson)});"
        activity.runOnUiThread {
            webView.evaluateJavascript(js, null)
        }
    }

    private fun serializeValue(value: Any?): String {
        return when (value) {
            null -> "null"
            is JSONObject -> value.toString()
            is JSONArray -> value.toString()
            is Boolean -> value.toString()
            is Number -> value.toString()
            is String -> JSONObject.quote(value)
            else -> JSONObject.quote(value.toString())
        }
    }

    private fun ensureWorkspaceDirectory(path: String) {
        val requested = File(path)
        val workspaceRoot = File(storageRoot.canonicalFile, "workspaces")
        val directory = File(workspaceRoot, requested.name)
        require(
            requested.isAbsolute && requested.name.isNotBlank() && requested.name !in setOf(".", "..") &&
                workspaceRoot.canonicalFile == workspaceRoot &&
                requested.parentFile?.canonicalFile == workspaceRoot &&
                requested.canonicalFile == directory
        ) { "Choose a folder inside Aritsia's Android workspaces." }
        if (!directory.isDirectory) directory.mkdirs()
        check(directory.isDirectory) {
            "Aritsia could not create the workspace folder."
        }
    }

    private suspend fun dispatch(method: String, params: JSONObject): Any? {
        return when (method) {
            "env.getInfo" -> {
                storageRoot.mkdirs()
                cacheRoot.mkdirs()
                psdLayerCacheDir.mkdirs()
                generatedDir.mkdirs()
                JSONObject()
                    .put("storageRoot", storageRoot.absolutePath)
                    .put("cacheDir", cacheRoot.absolutePath)
                    .put("psdLayerCacheDir", psdLayerCacheDir.absolutePath)
                    .put("generatedDir", generatedDir.absolutePath)
                    .put("apiLevel", Build.VERSION.SDK_INT)
                    .put("deviceModel", "${Build.MANUFACTURER} ${Build.MODEL}")
            }

            // --- File System ---
            "workspace.ensureDirectory" -> {
                ensureWorkspaceDirectory(params.getString("path"))
                true
            }

            "fs.exists" -> {
                val p = params.optString("path")
                p.isNotBlank() && File(p).exists()
            }

            "fs.fileSize" -> File(params.getString("path")).length()

            "fs.readText" -> {
                val p = params.optString("path")
                val f = File(p)
                if (!f.exists() || !f.isFile) null else f.readText(StandardCharsets.UTF_8)
            }

            "fs.writeText" -> {
                val f = File(params.optString("path"))
                val content = params.optString("content", "")
                f.parentFile?.mkdirs()
                // Atomic write to avoid partial JSON corruption
                val tmp = File(f.parentFile, "${f.name}.tmp_${System.nanoTime()}")
                try {
                    tmp.writeText(content, StandardCharsets.UTF_8)
                    check(tmp.renameTo(f)) { "Could not replace ${f.name}" }
                } finally {
                    tmp.delete()
                }
                true
            }

            "fs.appendText" -> {
                val f = File(params.optString("path"))
                val content = params.optString("content", "")
                f.parentFile?.mkdirs()
                f.appendText(content, StandardCharsets.UTF_8)
                true
            }

            "fs.readBase64" -> {
                val f = File(params.optString("path"))
                if (!f.exists() || !f.isFile) {
                    throw IllegalArgumentException("File not found: ${f.absolutePath}")
                }
                Base64.encodeToString(f.readBytes(), Base64.NO_WRAP)
            }

            "fs.writeBase64" -> {
                val f = File(params.optString("path"))
                val b64 = params.optString("base64", "")
                f.parentFile?.mkdirs()
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                f.writeBytes(bytes)
                true
            }

            "fs.delete" -> {
                val p = params.optString("path")
                if (p.isBlank()) return false
                val f = File(p)
                if (!f.exists()) return true
                if (f.isDirectory) f.deleteRecursively() else f.delete()
            }

            "fs.listArtFiles" -> {
                val rootDir = File(params.optString("rootDir"))
                val maxFiles = params.optInt("maxFiles", 300).coerceIn(1, 2000)
                listArtFiles(rootDir, maxFiles)
            }

            // --- Native OkHttp Networking ---
            "http.request" -> httpClient.request(params)

            "http.streamSse" -> {
                val requestId = params.optString("requestId")
                httpClient.streamSse(params) { event, data ->
                    val payload = JSONObject()
                        .put("requestId", requestId)
                        .put("data", data)
                    if (!event.isNullOrBlank()) {
                        payload.put("event", event)
                    }
                    emitEvent("http:sse", payload.toString())
                }
            }

            "http.downloadFile" -> httpClient.downloadFile(params)

            "http.abort" -> {
                httpClient.abort(params.optString("requestId"))
                true
            }

            // --- Embedded Chaquopy Python ---
            "python.status" -> pythonBridge.status()

            "python.call" -> {
                val pyMethod = params.optString("method")
                val pyParams = params.optJSONObject("params") ?: JSONObject()
                pythonBridge.call(pyMethod, pyParams)
            }

            // --- SAF File Pickers & Export ---
            "dialog.pickFiles" -> {
                val multi = params.optBoolean("multi", true)
                val mimeArray = params.optJSONArray("mimeTypes")
                val mimes = mutableListOf<String>()
                if (mimeArray != null) {
                    for (i in 0 until mimeArray.length()) {
                        val m = mimeArray.optString(i)
                        if (m.isNotBlank()) mimes.add(m)
                    }
                }
                if (mimes.isEmpty()) mimes.add("*/*")
                val paths = activity.pickFilesSuspending(multi, mimes.toTypedArray())
                JSONArray(paths)
            }

            "dialog.pickFolder" -> {
                val paths = activity.pickFolderSuspending()
                JSONArray(paths)
            }

            "dialog.pickImages" -> JSONArray(activity.pickImagesSuspending())
            "dialog.pickJson" -> activity.pickJsonSuspending()
            "intent.takeOpenedJson" -> JSONArray(activity.takeOpenedJson())
            "intent.readOpenedJson" -> activity.readOpenedJson(params.getString("path"))
            "intent.releaseOpenedJson" -> activity.releaseOpenedJson(params.getString("path"))

            "dialog.saveFile" -> {
                val sourcePath = params.optString("sourcePath")
                val suggestedName = params.optString("suggestedName", File(sourcePath).name.ifBlank { "aritsia_export.png" })
                val mimeType = params.optString("mimeType", "application/octet-stream")
                if (mimeType == "image/svg+xml") {
                    val source = File(sourcePath)
                    val workspace = source.parentFile?.name ?: error("Missing workspace")
                    val expected = File(File(generatedDir.canonicalFile, workspace), source.name)
                    require(source.canonicalFile == expected && source.extension == "svg") {
                        "Expected a generated SVG in this workspace"
                    }
                }
                activity.saveFileSuspending(sourcePath, suggestedName, mimeType)
            }

            // --- System Share Sheet ---
            "shell.shareFile" -> {
                val filePath = params.optString("filePath")
                val mimeType = params.optString("mimeType", "*/*")
                shareFile(filePath, mimeType)
                true
            }

            "shell.copyPng" -> {
                copyPng(params.getString("base64"))
                true
            }

            // --- Foreground Service & Notifications ---
            "service.setRunningTasks" -> {
                val count = params.optInt("count", 0)
                val title = params.optString("title", "Aritsia 正在运行")
                val detail = params.optString("detail", "")
                if (count > 0) {
                    AritsiaForegroundService.startOrUpdate(
                        activity.applicationContext, title, detail,
                        params.optString("sessionId", "").ifBlank { null },
                        params.optString("agentId", "").ifBlank { null }
                    )
                } else {
                    AritsiaForegroundService.stop(activity.applicationContext)
                }
                true
            }

            "notify.show" -> {
                val title = params.optString("title", "Aritsia")
                val body = params.optString("body", "")
                val onlyWhenBackground = params.optBoolean("onlyWhenBackground", true)
                val sessionId = params.optString("sessionId", "").ifBlank { null }
                val agentId = params.optString("agentId", "").ifBlank { null }
                NotificationHelper.showTaskAlert(
                    activity.applicationContext,
                    title,
                    body,
                    onlyWhenBackground,
                    sessionId,
                    agentId,
                    params.optString("kind", "completed")
                )
                true
            }

            "secrets.status" -> {
                val available = try {
                    getOrCreateSecretKey()
                    true
                } catch (_: Exception) {
                    protectionPreferences.edit().putBoolean("failed", true).commit()
                    false
                }
                JSONObject()
                    .put("available", available)
                    .put("failed", protectionPreferences.getBoolean("failed", false))
            }

            "secrets.setFailure" -> {
                check(protectionPreferences.edit().putBoolean("failed", params.getBoolean("failed")).commit()) {
                    "Could not save key protection status"
                }
                true
            }

            "secrets.encrypt" -> {
                JSONObject().put("encrypted", encryptWithKeystore(params.getString("plaintext")))
            }

            "secrets.decrypt" -> {
                JSONObject().put("plaintext", decryptWithKeystore(params.getString("ciphertext")))
            }

            else -> throw IllegalArgumentException("Unknown native bridge method: $method")
        }
    }

    private fun listArtFiles(rootDir: File, maxFiles: Int): JSONArray {
        val out = JSONArray()
        if (!rootDir.exists() || !rootDir.isDirectory) return out
        val rootCanonical = rootDir.absolutePath.trimEnd('/')
        val queue = ArrayDeque<File>()
        queue.add(rootDir)

        while (queue.isNotEmpty() && out.length() < maxFiles) {
            val dir = queue.removeFirst()
            val children = dir.listFiles() ?: continue
            children.sortBy { it.name.lowercase() }
            for (child in children) {
                if (out.length() >= maxFiles) break
                if (child.name.startsWith(".")) continue
                if (child.isDirectory) {
                    queue.add(child)
                } else if (child.isFile) {
                    val dot = child.name.lastIndexOf('.')
                    val ext = if (dot >= 0) child.name.substring(dot).lowercase() else ""
                    if (ext in SUPPORTED_ART_EXTS) {
                        val abs = child.absolutePath
                        val rel = abs.removePrefix(rootCanonical).trimStart('/')
                        out.put(
                            JSONObject()
                                .put("path", abs)
                                .put("name", child.name)
                                .put("relativePath", rel)
                                .put("ext", ext)
                                .put("size", child.length())
                                .put("mtimeMs", child.lastModified())
                        )
                    }
                }
            }
        }
        return out
    }

    private suspend fun shareFile(filePath: String, mimeType: String) = withContext(Dispatchers.Main) {
        val file = File(filePath)
        if (!file.isFile) {
            throw IllegalArgumentException("File does not exist: $filePath")
        }
        val uri = FileProvider.getUriForFile(
            activity,
            "${activity.packageName}.fileprovider",
            file
        )
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = mimeType.ifBlank { "*/*" }
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newUri(activity.contentResolver, file.name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(shareIntent, file.name))
    }

    private suspend fun copyPng(base64: String) {
        require(base64.length <= 140_000_000) { "PNG is too large to copy" }
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        val signature = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10)
        require(bytes.size > signature.size && bytes.copyOf(signature.size).contentEquals(signature)) {
            "Expected PNG clipboard data"
        }
        val dir = File(cacheRoot, "clipboard").apply { mkdirs() }
        val file = File.createTempFile("aritsia_", ".png", dir)
        file.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        withContext(Dispatchers.Main) {
            val clipboard = activity.getSystemService(ClipboardManager::class.java)
            clipboard.setPrimaryClip(ClipData.newUri(activity.contentResolver, "Aritsia PNG", uri))
        }
    }

    @Synchronized
    private fun getOrCreateSecretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(KEYSTORE_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    private fun encryptWithKeystore(plaintext: String): String {
        if (plaintext.isEmpty()) return ""
        val key = getOrCreateSecretKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val enc = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        val combined = ByteArray(1 + iv.size + enc.size)
        combined[0] = iv.size.toByte()
        System.arraycopy(iv, 0, combined, 1, iv.size)
        System.arraycopy(enc, 0, combined, 1 + iv.size, enc.size)
        return "aks:" + Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decryptWithKeystore(encoded: String): String {
        require(encoded.startsWith("aks:")) { "Invalid key ciphertext" }
        val combined = Base64.decode(encoded.removePrefix("aks:"), Base64.NO_WRAP)
        require(combined.isNotEmpty()) { "Invalid key ciphertext" }
        val ivLen = combined[0].toInt() and 0xFF
        require(ivLen > 0 && combined.size > 1 + ivLen) { "Invalid key ciphertext" }
        val iv = combined.copyOfRange(1, 1 + ivLen)
        val enc = combined.copyOfRange(1 + ivLen, combined.size)
        val key = getOrCreateSecretKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        return String(cipher.doFinal(enc), StandardCharsets.UTF_8)
    }
}
