package com.aistudio.apkinspector.vkmqtr.receivers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import com.aistudio.apkinspector.vkmqtr.plugins.ReaPackageInstallerPlugin
import org.json.JSONObject

/**
 * Non-exported receiver for Android PackageInstaller session status callbacks.
 * Persists every terminal or pending status in app-private SharedPreferences so
 * state survives app backgrounding and process death, and forwards events to
 * ReaPackageInstallerPlugin when the WebView host is alive.
 */
class ReaPackageInstallerReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val expectedAction = "${context.packageName}.REA_INSTALL_STATUS"
        if (intent.action != expectedAction) return

        val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        if (sessionId < 0) return

        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, Int.MIN_VALUE)
        val rawMessage = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)?.take(240)
        val statusCode = mapStatusCode(status)
        val hasPendingIntent = if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            if (confirmIntent != null) {
                confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ReaPackageInstallerPlugin.cachePendingConfirmationIntent(sessionId, confirmIntent)
                true
            } else {
                false
            }
        } else {
            ReaPackageInstallerPlugin.clearPendingConfirmationIntent(sessionId)
            false
        }

        val nowMs = System.currentTimeMillis()
        val record = JSONObject().apply {
            put("sessionId", sessionId)
            put("statusCode", statusCode)
            put("rawStatus", status)
            if (!rawMessage.isNullOrBlank()) put("message", rawMessage)
            put("hasPendingConfirmationIntent", hasPendingIntent)
            put("updatedAtMs", nowMs)
        }

        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString("session_$sessionId", record.toString()).apply()

        ReaPackageInstallerPlugin.onInstallStatusReceived(
            sessionId = sessionId,
            statusCode = statusCode,
            message = rawMessage,
            hasPendingConfirmationIntent = hasPendingIntent,
            updatedAtMs = nowMs,
        )
    }

    companion object {
        const val PREFS_NAME = "rea_install_status"

        fun mapStatusCode(status: Int): String = when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> "PENDING_USER_ACTION"
            PackageInstaller.STATUS_SUCCESS -> "SUCCESS"
            PackageInstaller.STATUS_FAILURE_ABORTED -> "FAILURE_ABORTED"
            PackageInstaller.STATUS_FAILURE_BLOCKED -> "FAILURE_BLOCKED"
            PackageInstaller.STATUS_FAILURE_CONFLICT -> "FAILURE_CONFLICT"
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "FAILURE_INCOMPATIBLE"
            PackageInstaller.STATUS_FAILURE_INVALID -> "FAILURE_INVALID"
            PackageInstaller.STATUS_FAILURE_STORAGE -> "FAILURE_STORAGE"
            else -> "UNKNOWN"
        }
    }
}
