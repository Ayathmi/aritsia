package com.aritsia.client

import android.content.Context
import android.util.Log
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Thread-safe in-process Chaquopy Python 3.13 bridge executing Aritsia's shared
 * python/aritsia_worker.py (Pillow + numpy + psd-tools).
 */
class PythonBridge(private val appContext: Context) {

    companion object {
        private const val TAG = "AritsiaPython"
        private val pythonDispatcher = Executors.newFixedThreadPool(2) { runnable ->
            Thread(runnable, "aritsia-python-worker").apply { isDaemon = true }
        }.asCoroutineDispatcher()
        private val reqSeq = AtomicInteger(0)

        @Volatile
        private var workerModule: PyObject? = null
    }

    private fun ensureWorkerLocked(): PyObject = synchronized(Companion) {
        workerModule?.let { return it }
        val t0 = System.currentTimeMillis()
        if (!Python.isStarted()) {
            Log.i(TAG, "Starting Chaquopy Python 3.13 runtime...")
            Python.start(AndroidPlatform(appContext))
        }
        val py = Python.getInstance()
        val mod = py.getModule("aritsia_worker")
        workerModule = mod
        Log.i(TAG, "aritsia_worker loaded in ${System.currentTimeMillis() - t0}ms")
        mod
    }

    suspend fun call(method: String, params: JSONObject): JSONObject = withContext(pythonDispatcher) {
        val reqId = "py_${reqSeq.incrementAndGet()}"
        val t0 = System.currentTimeMillis()
        try {
            val mod = ensureWorkerLocked()
            val req = JSONObject()
                .put("id", reqId)
                .put("method", method)
                .put("params", params)
            val rawResp = mod.callAttr("handle_request_json", req.toString()).toString()
            val parsed = JSONObject(rawResp)
            val ok = parsed.optBoolean("ok", false)
            if (!ok) {
                Log.e(
                    TAG,
                    "Python method '$method' failed (${System.currentTimeMillis() - t0}ms): ${parsed.optString("error")}\n${parsed.optString("traceback")}"
                )
            } else {
                Log.d(TAG, "Python method '$method' ok in ${System.currentTimeMillis() - t0}ms")
            }
            parsed
        } catch (e: Exception) {
            Log.e(TAG, "Python bridge exception in '$method': ${e.message}", e)
            JSONObject()
                .put("id", reqId)
                .put("ok", false)
                .put("error", e.message ?: e.toString())
        }
    }

    suspend fun status(): JSONObject {
        val resp = call("ping", JSONObject())
        return if (resp.optBoolean("ok", false)) {
            val info = resp.optJSONObject("result") ?: JSONObject()
            JSONObject()
                .put("ready", true)
                .put("pythonPath", "Chaquopy Embedded Python (Android)")
                .put("pythonVersion", info.optString("pythonVersion", "3.13"))
                .put("pillowVersion", info.optString("pillowVersion", ""))
                .put("psdToolsVersion", info.optString("psdToolsVersion", ""))
        } else {
            JSONObject()
                .put("ready", false)
                .put("pythonPath", "Chaquopy Embedded Python (Android)")
                .put("error", resp.optString("error", "Python runtime initialization failed"))
        }
    }
}
