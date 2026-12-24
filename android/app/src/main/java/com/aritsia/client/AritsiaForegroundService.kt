package com.aritsia.client

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Foreground keep-alive service so Android 10–16+ (including ColorOS / OriginOS)
 * does not kill active AI streaming, image generation, or PSD tasks while backgrounded.
 */
class AritsiaForegroundService : Service() {

    companion object {
        private const val TAG = "AritsiaService"
        private const val NOTIF_ID = 1001
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_DETAIL = "detail"

        fun startOrUpdate(context: Context, title: String, detail: String, sessionId: String?, agentId: String?) {
            try {
                val intent = Intent(context, AritsiaForegroundService::class.java).apply {
                    putExtra(EXTRA_TITLE, title)
                    putExtra(EXTRA_DETAIL, detail)
                    putExtra(NotificationHelper.EXTRA_SESSION_ID, sessionId)
                    putExtra(NotificationHelper.EXTRA_AGENT_ID, agentId)
                }
                ContextCompat.startForegroundService(context, intent)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to start foreground service: ${e.message}")
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, AritsiaForegroundService::class.java))
            } catch (e: Exception) {
                Log.w(TAG, "Failed to stop foreground service: ${e.message}")
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Aritsia 正在运行"
        val detail = intent?.getStringExtra(EXTRA_DETAIL) ?: "正在执行 AI 任务..."
        val notification = NotificationHelper.buildRunningNotification(
            this, title, detail,
            intent?.getStringExtra(NotificationHelper.EXTRA_SESSION_ID),
            intent?.getStringExtra(NotificationHelper.EXTRA_AGENT_ID)
        )

        try {
            val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            } else {
                0
            }
            ServiceCompat.startForeground(this, NOTIF_ID, notification, serviceType)
        } catch (e: Exception) {
            Log.e(TAG, "ServiceCompat.startForeground failed: ${e.message}", e)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
