package com.aritsia.client

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

object NotificationHelper {
    const val CHANNEL_RUNNING = "aritsia_running"
    const val CHANNEL_ALERTS = "aritsia_alerts"

    const val EXTRA_SESSION_ID = "aritsia_session_id"
    const val EXTRA_AGENT_ID = "aritsia_agent_id"

    @Volatile
    var isAppInForeground: Boolean = false

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val running = NotificationChannel(
            CHANNEL_RUNNING,
            "Aritsia 后台运行状态",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "保持 AI 思考、图像生成和 PSD 处理在后台稳定运行"
            setShowBadge(false)
        }

        val alerts = NotificationChannel(
            CHANNEL_ALERTS,
            "Aritsia 任务完成与询问通知",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "当对话、生图或 Agent 询问需要处理时提醒"
        }

        nm.createNotificationChannel(running)
        nm.createNotificationChannel(alerts)
    }

    private fun openTask(context: Context, id: Int, sessionId: String?, agentId: String?): PendingIntent {
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            action = "com.aritsia.client.OPEN_TASK.$sessionId.$agentId"
            if (!sessionId.isNullOrBlank()) putExtra(EXTRA_SESSION_ID, sessionId)
            if (!agentId.isNullOrBlank()) putExtra(EXTRA_AGENT_ID, agentId)
        }
        return PendingIntent.getActivity(
            context,
            id,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun buildRunningNotification(
        context: Context, title: String, detail: String, sessionId: String?, agentId: String?
    ): Notification {
        ensureChannels(context)
        return NotificationCompat.Builder(context, CHANNEL_RUNNING)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title.ifBlank { "Aritsia 正在后台运行" })
            .setContentText(detail.ifBlank { "正在处理 AI 任务..." })
            .setStyle(NotificationCompat.BigTextStyle().bigText(detail.ifBlank { "正在处理 AI 任务..." }))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openTask(context, 1001, sessionId, agentId))
            .build()
    }

    fun showTaskAlert(
        context: Context,
        title: String,
        body: String,
        onlyWhenBackground: Boolean,
        sessionId: String?,
        agentId: String?,
        kind: String
    ) {
        if (onlyWhenBackground && isAppInForeground) return

        // Android 13+ (API 33+) requires runtime POST_NOTIFICATIONS permission
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        ensureChannels(context)
        val progress = kind == "progress"
        val notifId = 2001
        val notif = NotificationCompat.Builder(context, if (progress) CHANNEL_RUNNING else CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title.ifBlank { "Aritsia" })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(progress)
            .setSilent(progress)
            .setAutoCancel(true)
            .setPriority(if (progress) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openTask(context, notifId, sessionId, agentId))
            .build()

        try {
            NotificationManagerCompat.from(context).notify("task:$sessionId:$agentId", notifId, notif)
        } catch (_: SecurityException) {
            // Ignored when user revoked notifications
        }
    }
}
