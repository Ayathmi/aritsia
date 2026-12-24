package com.aritsia.client

import android.util.Log
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Native OkHttp 4 networking layer bypassing WebView CORS limits.
 * Supports JSON requests, multipart file uploads (/v1/images/edits),
 * true line-by-line SSE streaming, direct file downloads, and per-request cancellation.
 */
class NativeHttpClient {

    companion object {
        private const val TAG = "AritsiaHttp"
        private val RESPONSE_TERMINAL_EVENTS = setOf(
            "response.completed", "response.done", "response.incomplete", "response.failed", "response.cancelled", "error"
        )
    }

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .readTimeout(300, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val activeCalls = ConcurrentHashMap<String, Call>()
    private val directClient = client.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()

    fun abort(requestId: String) {
        if (requestId.isBlank()) return
        activeCalls.remove(requestId)?.let { call ->
            Log.d(TAG, "Aborting request $requestId")
            call.cancel()
        }
    }

    fun request(params: JSONObject): JSONObject {
        val requestId = params.optString("requestId").ifBlank { "req_${UUID.randomUUID()}" }
        val url = params.optString("url")
        val method = params.optString("method", "GET").uppercase()
        val headersObj = params.optJSONObject("headers")
        val multipartObj = params.optJSONObject("multipart")

        val builder = Request.Builder().url(url)
        var contentTypeHeader: String? = null
        if (headersObj != null) {
            val keys = headersObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = headersObj.optString(k)
                if (k.equals("Content-Type", ignoreCase = true)) {
                    contentTypeHeader = v
                }
                if (multipartObj == null || !k.equals("Content-Type", ignoreCase = true)) {
                    builder.header(k, v)
                }
            }
        }

        val reqBody: RequestBody? = when {
            multipartObj != null -> buildMultipartBody(multipartObj)
            method == "GET" || method == "HEAD" -> null
            else -> {
                val bodyStr = params.optString("body", "")
                val mediaType = (contentTypeHeader ?: "application/json; charset=utf-8").toMediaTypeOrNull()
                bodyStr.toRequestBody(mediaType)
            }
        }

        builder.method(method, reqBody)
        val direct = params.optBoolean("noRedirect", false)
        val call = (if (direct) directClient else client).newCall(builder.build())
        if (direct) call.timeout().timeout(params.optLong("timeoutMs", 30000L), TimeUnit.MILLISECONDS)
        activeCalls[requestId] = call

        return try {
            call.execute().use { resp ->
                val text = resp.body?.string() ?: ""
                JSONObject()
                    .put("status", resp.code)
                    .put("ok", resp.isSuccessful)
                    .put("text", text)
            }
        } catch (e: IOException) {
            val canceled = call.isCanceled()
            Log.w(TAG, "HTTP $method $url failed (canceled=$canceled): ${e.message}")
            JSONObject()
                .put("status", 0)
                .put("ok", false)
                .put("text", "")
                .put("error", if (canceled) "ABORTED" else (e.message ?: e.toString()))
        } finally {
            activeCalls.remove(requestId, call)
        }
    }

    fun streamSse(
        params: JSONObject,
        onEvent: (event: String?, data: String) -> Unit
    ): JSONObject {
        val requestId = params.optString("requestId").ifBlank { "sse_${UUID.randomUUID()}" }
        val url = params.optString("url")
        val method = params.optString("method", "POST").uppercase()
        val headersObj = params.optJSONObject("headers")
        val multipartObj = params.optJSONObject("multipart")
        val bodyStr = params.optString("body", "")
        val textProtocol = params.optString("textProtocol", "")
        val imageProtocol = params.optString("imageProtocol", "")
        val imageCount = params.optInt("imageCount", 1).coerceIn(1, 10)

        val builder = Request.Builder().url(url)
        var contentTypeHeader = "application/json; charset=utf-8"
        if (headersObj != null) {
            val keys = headersObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = headersObj.optString(k)
                if (k.equals("Content-Type", ignoreCase = true)) {
                    contentTypeHeader = v
                }
                if (multipartObj == null || !k.equals("Content-Type", ignoreCase = true)) {
                    builder.header(k, v)
                }
            }
        }
        builder.header("Accept", "text/event-stream, application/json")
        val reqBody: RequestBody = if (multipartObj != null) {
            buildMultipartBody(multipartObj)
        } else {
            bodyStr.toRequestBody(contentTypeHeader.toMediaTypeOrNull())
        }
        builder.method(method, reqBody)

        val call = client.newCall(builder.build())
        activeCalls[requestId] = call

        return try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) {
                    val errText = resp.body?.string() ?: ""
                    Log.w(TAG, "SSE HTTP ${resp.code} from $url")
                    return JSONObject()
                        .put("status", resp.code)
                        .put("ok", false)
                        .put("errorText", errText)
                }

                val body = resp.body
                    ?: return JSONObject()
                        .put("status", resp.code)
                        .put("ok", false)
                        .put("errorText", "Empty SSE response body")

                val respContentType = (resp.header("Content-Type") ?: "").lowercase()
                if (!respContentType.contains("text/event-stream")) {
                    // Server returned plain JSON instead of SSE (common on OpenAI-compat image proxies)
                    val fullText = body.string()
                    return JSONObject()
                        .put("status", resp.code)
                        .put("ok", true)
                        .put("isJsonFallback", true)
                        .put("text", fullText)
                }

                BufferedReader(InputStreamReader(body.byteStream(), StandardCharsets.UTF_8)).use { reader ->
                    var currentEvent: String? = null
                    var chatFinished = false
                    var completedImages = 0
                    val dataLines = mutableListOf<String>()

                    fun flushEvent(): Boolean {
                        if (dataLines.isEmpty()) {
                            currentEvent = null
                            return false
                        }
                        val joined = dataLines.joinToString("\n")
                        val eventName = currentEvent
                        dataLines.clear()
                        currentEvent = null
                        onEvent(eventName, joined)
                        if (joined.trim() == "[DONE]") return true
                        if (imageProtocol.isNotBlank()) {
                            val frame by lazy { runCatching { JSONObject(joined) }.getOrNull() }
                            val kind = eventName?.takeIf { it.contains('.') } ?: frame?.optString("type")
                            if (kind in RESPONSE_TERMINAL_EVENTS || kind == "image_generation.error") return true
                            return when (imageProtocol) {
                                "images" -> {
                                    if (kind == "image_generation.completed" || kind == "image_edit.completed") {
                                        completedImages += frame?.optJSONArray("data")?.length() ?: 1
                                    }
                                    completedImages >= imageCount
                                }
                                "ark" -> kind == "image_generation.completed"
                                "bailian" -> frame?.optJSONObject("output")?.optJSONArray("choices")
                                    ?.optJSONObject(0)?.optString("finish_reason") == "stop"
                                "gemini" -> frame?.optJSONArray("candidates")?.optJSONObject(0)
                                    ?.optString("finishReason").orEmpty().isNotBlank()
                                else -> false
                            }
                        }
                        if (textProtocol.isBlank()) return false
                        if (textProtocol == "responses") {
                            val kind = eventName?.takeIf { it.startsWith("response.") || it == "error" }
                                ?: runCatching { JSONObject(joined).optString("type") }.getOrDefault("")
                            return kind in RESPONSE_TERMINAL_EVENTS
                        }
                        if (textProtocol == "gemini") {
                            val chunk = runCatching { JSONObject(joined) }.getOrNull() ?: return false
                            if (!chunk.isNull("error") || chunk.optJSONObject("promptFeedback")?.has("blockReason") == true) return true
                            val candidate = chunk.optJSONArray("candidates")?.optJSONObject(0)
                            // Keep reading optional signatures and usage after the last visible delta.
                            if (candidate?.optString("finishReason").orEmpty().isNotEmpty()) {
                                body.source().timeout().deadline(2, TimeUnit.SECONDS)
                            }
                            return false
                        }
                        if (textProtocol == "chat_completions" &&
                            (chatFinished || joined.contains("\"finish_reason\"") || joined.contains("\"error\""))) {
                            val chunk = runCatching { JSONObject(joined) }.getOrNull() ?: return false
                            if (!chunk.isNull("error")) return true
                            val choice = chunk.optJSONArray("choices")?.optJSONObject(0)
                            if (!chatFinished && choice != null && !choice.isNull("finish_reason") && choice.optString("finish_reason").isNotBlank()) {
                                chatFinished = true
                                // The finish message is terminal; only wait briefly for optional usage and [DONE].
                                body.source().timeout().deadline(2, TimeUnit.SECONDS)
                            }
                            // The finish frame can carry placeholder counts. Allow the final usage-only frame through.
                            val usage = chunk.optJSONObject("usage")
                            return chatFinished && choice == null && usage != null &&
                                usage.optLong("prompt_tokens") > 0 && usage.optLong("completion_tokens") > 0
                        }
                        return false
                    }

                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) {
                            if (flushEvent()) break
                        } else if (line.startsWith(":")) {
                            // SSE heartbeat comment — ignore
                        } else if (line.startsWith("event:")) {
                            currentEvent = line.substring(6).trim()
                        } else if (line.startsWith("data:")) {
                            val payload = line.substring(5)
                            dataLines.add(if (payload.startsWith(" ")) payload.substring(1) else payload)
                        }
                    }
                    flushEvent()
                }

                JSONObject()
                    .put("status", resp.code)
                    .put("ok", true)
            }
        } catch (e: IOException) {
            val canceled = call.isCanceled()
            Log.w(TAG, "SSE $url ended (canceled=$canceled): ${e.message}")
            JSONObject()
                .put("status", 0)
                .put("ok", false)
                .put("errorText", if (canceled) "ABORTED" else (e.message ?: e.toString()))
        } finally {
            activeCalls.remove(requestId, call)
        }
    }

    fun downloadFile(params: JSONObject): JSONObject {
        val requestId = params.optString("requestId").ifBlank { "dl_${UUID.randomUUID()}" }
        val url = params.optString("url")
        val destPath = params.optString("destPath")

        val destFile = File(destPath)
        destFile.parentFile?.mkdirs()

        val call = client.newCall(Request.Builder().url(url).get().build())
        activeCalls[requestId] = call

        return try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) {
                    throw IOException("Download HTTP ${resp.code} for $url")
                }
                val stream = resp.body?.byteStream() ?: throw IOException("Empty download body")
                FileOutputStream(destFile).use { out ->
                    stream.copyTo(out)
                }
                JSONObject().put("path", destFile.absolutePath)
            }
        } finally {
            activeCalls.remove(requestId, call)
        }
    }

    private fun buildMultipartBody(mp: JSONObject): RequestBody {
        val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
        val fields = mp.optJSONObject("fields")
        if (fields != null) {
            val keys = fields.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                builder.addFormDataPart(k, fields.optString(k))
            }
        }
        val files = mp.optJSONArray("files")
        if (files != null) {
            for (i in 0 until files.length()) {
                val entry = files.optJSONObject(i) ?: continue
                val field = entry.optString("field", "image")
                val filePath = entry.optString("filePath")
                val fileName = entry.optString("fileName", File(filePath).name)
                val mimeType = entry.optString("mimeType", "image/png")
                val file = File(filePath)
                if (file.exists() && file.isFile) {
                    builder.addFormDataPart(
                        field,
                        fileName,
                        file.asRequestBody(mimeType.toMediaTypeOrNull())
                    )
                }
            }
        }
        return builder.build()
    }
}
