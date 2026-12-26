package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.aistudio.apkinspector.vkmqtr.receivers.ReaPackageInstallerReceiver
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * User-confirmed Android PackageInstaller session plugin (single APK or split set).
 * Security invariants:
 * - Never executes shell commands (no `pm install`).
 * - Accepts only canonical files inside app-private `rea_workspace` (and project-scoped when projectId provided).
 * - Optionally verifies staged file SHA-256 against caller-supplied expected digest before writing session.
 * - Distinguishes `SUBMITTED_PENDING_USER` from `CONFIRMED_INSTALLED` via PackageManager.
 */
@CapacitorPlugin(name = "ReaPackageInstaller")
class ReaPackageInstallerPlugin : Plugin() {

    private val ioExecutor = Executors.newSingleThreadExecutor()

    private fun recordDiagnostic(
        operation: String,
        statusCode: String,
        reasonCode: String?,
        safeMessage: String,
        sessionId: Int? = null,
    ) {
        lastOperationDiagnostic = OperationDiagnosticRecord(
            operation = operation,
            statusCode = statusCode,
            reasonCode = reasonCode,
            safeMessage = safeMessage.take(200),
            sessionId = sessionId,
            timestampMs = System.currentTimeMillis(),
        )
    }

    override fun load() {
        super.load()
        activeInstance = WeakReference(this)
    }

    private fun isSafeId(value: String): Boolean =
        value.isNotEmpty() && Regex("^[A-Za-z0-9._-]+$").matches(value)

    private fun resolveWorkspaceApk(relativePath: String, projectId: String?): File? {
        if (relativePath.isBlank() || relativePath.startsWith("/") || relativePath.contains("\\")) return null
        val segments = relativePath.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty() || segments.any { it == "." || it == ".." }) return null
        if (!projectId.isNullOrBlank()) {
            if (!isSafeId(projectId)) return null
            if (segments.size < 3 || segments[0] != "projects" || segments[1] != projectId) return null
        }
        val root = File(context.filesDir, "rea_workspace").canonicalFile
        val target = File(root, segments.joinToString(File.separator)).canonicalFile
        if (!target.path.startsWith(root.path + File.separator)) return null
        if (!target.exists() || !target.isFile || !target.name.endsWith(".apk", ignoreCase = true)) return null
        return target
    }

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @PluginMethod
    fun checkInstallPermission(call: PluginCall) {
        val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
        call.resolve(
            JSObject().apply {
                put("canRequestPackageInstalls", allowed)
                put("requiresSettingsIntent", !allowed)
            }
        )
    }

    @PluginMethod
    fun openUnknownSourcesSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }
        call.resolve(JSObject().apply { put("opened", true) })
    }

    @PluginMethod
    fun commitWorkspaceInstallSession(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            call.reject("Unknown-sources install permission is not granted.", "PERMISSION_DENIED")
            return
        }

        val pathsArr = call.getArray("apkRelativePaths")
        if (pathsArr == null || pathsArr.length() == 0) {
            call.reject("Provide at least one validated workspace APK path.", "INVALID_INPUT")
            return
        }

        val projectId = call.getString("projectId")?.trim()?.takeIf { it.isNotEmpty() }
        val expectedShaMap = call.getObject("expectedSha256s")

        val resolvedEntries = mutableListOf<Pair<String, File>>()
        for (i in 0 until pathsArr.length()) {
            val rel = pathsArr.optString(i, "")
            val resolved = resolveWorkspaceApk(rel, projectId) ?: run {
                call.reject("Rejected invalid, out-of-scope, or missing APK path at index $i.", "INVALID_INPUT")
                return
            }
            resolvedEntries.add(rel to resolved)
        }

        ioExecutor.execute {
            val installer = context.packageManager.packageInstaller
            var sessionId = -1
            try {
                // Re-verify expected SHA-256 digests before creating an OS install session.
                for ((rel, file) in resolvedEntries) {
                    val expected = expectedShaMap?.optString(rel, "")?.trim()?.lowercase()
                    if (!expected.isNullOrEmpty()) {
                        val actual = computeFileSha256(file)
                        if (actual != expected) {
                            call.reject(
                                "Staged APK digest mismatch before install session creation.",
                                "INTEGRITY_MISMATCH",
                            )
                            return@execute
                        }
                    }
                }

                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                val totalSize = resolvedEntries.sumOf { it.second.length() }
                params.setSize(totalSize)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
                }

                sessionId = installer.createSession(params)
                installer.openSession(sessionId).use { session ->
                    val buffer = ByteArray(64 * 1024)
                    resolvedEntries.forEachIndexed { idx, (_, file) ->
                        val splitName = if (idx == 0) "base.apk" else "split_${idx}.apk"
                        session.openWrite(splitName, 0, file.length()).use { out ->
                            FileInputStream(file).use { input ->
                                while (true) {
                                    val read = input.read(buffer)
                                    if (read <= 0) break
                                    out.write(buffer, 0, read)
                                }
                            }
                            session.fsync(out)
                        }
                    }

                    val callbackIntent = Intent("${context.packageName}.REA_INSTALL_STATUS").apply {
                        setPackage(context.packageName)
                        setClass(context, ReaPackageInstallerReceiver::class.java)
                    }
                    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                    } else {
                        PendingIntent.FLAG_UPDATE_CURRENT
                    }
                    val pending = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags)
                    session.commit(pending.intentSender)
                }

                recordDiagnostic(
                    operation = "commitWorkspaceInstallSession",
                    statusCode = "SUBMITTED_PENDING_USER",
                    reasonCode = null,
                    safeMessage = "Session committed to Android PackageInstaller awaiting user confirmation.",
                    sessionId = sessionId,
                )
                call.resolve(
                    JSObject().apply {
                        put("sessionId", sessionId)
                        put("status", "SUBMITTED_PENDING_USER")
                        put("splitCount", resolvedEntries.size)
                        put("confirmedInstalled", false)
                        put("note", "Session committed to Android PackageInstaller. Confirm installation via PackageManager after user approval.")
                    }
                )
            } catch (err: Exception) {
                if (sessionId >= 0) {
                    try { installer.abandonSession(sessionId) } catch (_: Exception) {}
                }
                recordDiagnostic(
                    operation = "commitWorkspaceInstallSession",
                    statusCode = "FAILED",
                    reasonCode = "INSTALL_FAILURE",
                    safeMessage = "PackageInstaller session failed: ${err.javaClass.simpleName}",
                    sessionId = if (sessionId >= 0) sessionId else null,
                )
                call.reject("PackageInstaller session failed: ${err.javaClass.simpleName}", "INSTALL_FAILURE")
            }
        }
    }

    @PluginMethod
    fun getInstallSessionStatus(call: PluginCall) {
        val sessionId = call.getInt("sessionId") ?: -1
        if (sessionId < 0) {
            call.reject("Provide a valid sessionId.", "INVALID_INPUT")
            return
        }
        val prefs = context.getSharedPreferences(ReaPackageInstallerReceiver.PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString("session_$sessionId", null)
        val hasIntent = pendingConfirmIntents.containsKey(sessionId)
        val activeInfo = try {
            context.packageManager.packageInstaller.getSessionInfo(sessionId)
        } catch (_: Exception) {
            null
        }

        if (raw == null) {
            call.resolve(
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("found", activeInfo != null)
                    put("statusCode", if (activeInfo != null) "PENDING_USER_ACTION" else "UNKNOWN")
                    put("isActive", activeInfo != null)
                    put("progress", activeInfo?.progress ?: 0f)
                    put("hasPendingConfirmationIntent", hasIntent)
                }
            )
            return
        }

        val obj = JSONObject(raw)
        call.resolve(
            JSObject().apply {
                put("sessionId", sessionId)
                put("found", true)
                put("statusCode", obj.optString("statusCode", "UNKNOWN"))
                if (obj.has("message")) put("message", obj.optString("message"))
                put("isActive", activeInfo != null)
                put("progress", activeInfo?.progress ?: 0f)
                put("hasPendingConfirmationIntent", hasIntent || obj.optBoolean("hasPendingConfirmationIntent", false))
                put("updatedAtMs", obj.optLong("updatedAtMs", 0L))
            }
        )
    }

    @PluginMethod
    fun launchPendingConfirmation(call: PluginCall) {
        val sessionId = call.getInt("sessionId") ?: -1
        if (sessionId < 0) {
            call.reject("Provide a valid sessionId.", "INVALID_INPUT")
            return
        }
        val confirmIntent = pendingConfirmIntents[sessionId]
        if (confirmIntent == null) {
            call.resolve(
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("launched", false)
                    put("reason", "Confirmation intent is no longer cached in memory.")
                }
            )
            return
        }
        try {
            val hostActivity = activity
            if (hostActivity != null && !hostActivity.isFinishing) {
                hostActivity.startActivity(confirmIntent)
            } else {
                confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(confirmIntent)
            }
            call.resolve(
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("launched", true)
                }
            )
        } catch (err: Exception) {
            call.reject("Unable to launch Android confirmation dialog: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        }
    }

    @PluginMethod
    fun abandonInstallSession(call: PluginCall) {
        val sessionId = call.getInt("sessionId") ?: -1
        if (sessionId < 0) {
            call.reject("Provide a valid sessionId.", "INVALID_INPUT")
            return
        }
        clearPendingConfirmationIntent(sessionId)
        try {
            context.packageManager.packageInstaller.abandonSession(sessionId)
            call.resolve(JSObject().apply { put("sessionId", sessionId); put("abandoned", true) })
        } catch (_: SecurityException) {
            call.reject("Session cannot be abandoned (already committed or not owned).", "PERMISSION_DENIED")
        } catch (err: Exception) {
            call.resolve(JSObject().apply { put("sessionId", sessionId); put("abandoned", false); put("note", err.javaClass.simpleName) })
        }
    }

    @PluginMethod
    fun listActiveSessions(call: PluginCall) {
        val sessions = JSArray()
        try {
            for (info in context.packageManager.packageInstaller.mySessions) {
                sessions.put(
                    JSObject().apply {
                        put("sessionId", info.sessionId)
                        put("appPackageName", info.appPackageName ?: "")
                        put("progress", info.progress)
                        put("active", info.isActive)
                        put("hasPendingConfirmationIntent", pendingConfirmIntents.containsKey(info.sessionId))
                    }
                )
            }
        } catch (_: Exception) {
            // Return empty list truthfully if PackageInstaller query is restricted.
        }
        call.resolve(JSObject().apply { put("sessions", sessions) })
    }

    @PluginMethod
    fun verifyInstalledPackage(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim() ?: ""
        if (packageName.isEmpty() || !Regex("^[A-Za-z0-9._]+$").matches(packageName)) {
            call.reject("Invalid Android package name.", "INVALID_INPUT")
            return
        }
        try {
            val pm = context.packageManager
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                @Suppress("DEPRECATION")
                PackageManager.GET_SIGNATURES
            }
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, flags)
            }
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            val certSha256 = extractFirstCertSha256(info)

            call.resolve(
                JSObject().apply {
                    put("installed", true)
                    put("packageName", info.packageName)
                    put("versionName", info.versionName ?: "unknown")
                    put("versionCode", versionCode)
                    put("signingCertSha256", certSha256)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (_: PackageManager.NameNotFoundException) {
            call.resolve(
                JSObject().apply {
                    put("installed", false)
                    put("packageName", packageName)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        }
    }

    @PluginMethod
    fun launchInstalledPackage(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim() ?: ""
        val validPackageRegex = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
        if (!validPackageRegex.matches(packageName)) {
            recordDiagnostic("launchInstalledPackage", "REJECTED", "INVALID_INPUT", "Invalid Android package name.")
            call.reject("Invalid Android package name.", "INVALID_INPUT")
            return
        }
        val requestedActivity = call.getString("activityName")?.trim()?.takeIf { it.isNotEmpty() }
        if (requestedActivity != null && !Regex("^\\.?[A-Za-z][A-Za-z0-9_.$]*$").matches(requestedActivity)) {
            recordDiagnostic("launchInstalledPackage", "REJECTED", "INVALID_INPUT", "Invalid optional activity name.")
            call.reject("Invalid optional activity name.", "INVALID_INPUT")
            return
        }
        try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
            if (info.applicationInfo?.enabled == false) {
                recordDiagnostic("launchInstalledPackage", "BLOCKED", "APP_DISABLED", "Package is installed but disabled.")
                call.resolve(
                    JSObject().apply {
                        put("launched", false)
                        put("packageName", packageName)
                        put("reasonCode", "APP_DISABLED")
                        put("note", "Package is installed but currently disabled by the user or device policy.")
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
                return
            }

            val launchIntent: Intent = if (requestedActivity != null) {
                val fqClass = if (requestedActivity.startsWith(".")) {
                    packageName + requestedActivity
                } else {
                    requestedActivity
                }
                val targetComponent = android.content.ComponentName(packageName, fqClass)
                val activityInfo = try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        pm.getActivityInfo(targetComponent, PackageManager.ComponentInfoFlags.of(0))
                    } else {
                        @Suppress("DEPRECATION")
                        pm.getActivityInfo(targetComponent, 0)
                    }
                } catch (_: PackageManager.NameNotFoundException) {
                    recordDiagnostic("launchInstalledPackage", "BLOCKED", "ACTIVITY_NOT_FOUND", "Requested activity was not found in target package.")
                    call.resolve(
                        JSObject().apply {
                            put("launched", false)
                            put("packageName", packageName)
                            put("reasonCode", "ACTIVITY_NOT_FOUND")
                            put("note", "Requested activity does not exist in this installed package.")
                            put("evidenceType", "OBSERVED_DEVICE")
                        }
                    )
                    return
                }
                if (!activityInfo.exported || !activityInfo.enabled) {
                    recordDiagnostic("launchInstalledPackage", "BLOCKED", "ACTIVITY_NOT_EXPORTED", "Requested activity is not exported or is disabled.")
                    call.resolve(
                        JSObject().apply {
                            put("launched", false)
                            put("packageName", packageName)
                            put("reasonCode", "ACTIVITY_NOT_EXPORTED")
                            put("note", "Only exported, enabled activities may be launched directly.")
                            put("evidenceType", "OBSERVED_DEVICE")
                        }
                    )
                    return
                }
                Intent(Intent.ACTION_MAIN).apply {
                    setClassName(packageName, fqClass)
                }
            } else {
                // Strictly resolve explicit launcher intent via PackageManager; never accept arbitrary extras from JS.
                val resolved = pm.getLaunchIntentForPackage(packageName)
                if (resolved == null) {
                    recordDiagnostic("launchInstalledPackage", "BLOCKED", "NO_LAUNCHER_ACTIVITY", "Package declares no launchable main activity.")
                    call.resolve(
                        JSObject().apply {
                            put("launched", false)
                            put("packageName", packageName)
                            put("reasonCode", "NO_LAUNCHER_ACTIVITY")
                            put("note", "Package is installed but declares no launchable main activity.")
                            put("evidenceType", "OBSERVED_DEVICE")
                        }
                    )
                    return
                }
                resolved
            }

            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val componentName = launchIntent.component?.flattenToShortString()
            val hostActivity = activity
            if (hostActivity != null && !hostActivity.isFinishing) {
                hostActivity.startActivity(launchIntent)
            } else {
                context.startActivity(launchIntent)
            }
            recordDiagnostic("launchInstalledPackage", "LAUNCH_REQUESTED", null, "Launch intent dispatched via PackageManager.")
            call.resolve(
                JSObject().apply {
                    put("launched", true)
                    put("packageName", packageName)
                    put("componentName", componentName)
                    put("evidenceType", "OBSERVED_DEVICE")
                    put("note", "Launch requested via PackageManager; does not prove app rendered correctly.")
                }
            )
        } catch (_: PackageManager.NameNotFoundException) {
            recordDiagnostic("launchInstalledPackage", "BLOCKED", "PACKAGE_NOT_FOUND", "Package not installed or hidden by visibility rules.")
            call.resolve(
                JSObject().apply {
                    put("launched", false)
                    put("packageName", packageName)
                    put("reasonCode", "PACKAGE_NOT_FOUND")
                    put("note", "Package is not installed or is hidden by Android package visibility rules.")
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: SecurityException) {
            recordDiagnostic("launchInstalledPackage", "FAILED", "PERMISSION_DENIED", "Android denied launching package: ${err.javaClass.simpleName}")
            call.reject("Android denied launching this package: ${err.javaClass.simpleName}", "PERMISSION_DENIED")
        } catch (err: android.content.ActivityNotFoundException) {
            recordDiagnostic("launchInstalledPackage", "FAILED", "LAUNCH_FAILED", "Activity not found during launch.")
            call.reject("Launcher activity could not be opened: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        } catch (err: Exception) {
            recordDiagnostic("launchInstalledPackage", "FAILED", "LAUNCH_FAILED", "Launch failed: ${err.javaClass.simpleName}")
            call.reject("Unable to launch verified package: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        }
    }

    @PluginMethod
    fun getCapabilities(call: PluginCall) {
        val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
        val installerAvailable = try {
            context.packageManager.packageInstaller != null
        } catch (_: Exception) {
            false
        }
        call.resolve(
            JSObject().apply {
                put("pluginId", "ReaPackageInstaller")
                put("pluginVersion", "1.4.0")
                put("contractVersion", 1)
                put("androidApiLevel", Build.VERSION.SDK_INT)
                put("packageInstallerAvailable", installerAvailable)
                put("canRequestPackageInstalls", canInstall)
                put("canInstallApk", installerAvailable && canInstall)
                put("canInstallSplitSet", installerAvailable && canInstall)
                put("canLaunchInstalledPackage", true)
                put("canObserveInstallStatus", installerAvailable)
                put("canCaptureScreen", false)
                put("evidenceType", "OBSERVED_DEVICE")
            }
        )
    }

    @PluginMethod
    fun getLastOperationDiagnostics(call: PluginCall) {
        val diag = lastOperationDiagnostic
        if (diag == null) {
            call.resolve(
                JSObject().apply {
                    put("hasDiagnostic", false)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
            return
        }
        call.resolve(
            JSObject().apply {
                put("hasDiagnostic", true)
                put("operation", diag.operation)
                put("statusCode", diag.statusCode)
                if (diag.reasonCode != null) put("reasonCode", diag.reasonCode)
                put("safeMessage", diag.safeMessage)
                if (diag.sessionId != null) put("sessionId", diag.sessionId)
                put("timestampMs", diag.timestampMs)
                put("evidenceType", "OBSERVED_DEVICE")
            }
        )
    }

    private fun extractFirstCertSha256(info: android.content.pm.PackageInfo): String? {
        val sigBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo ?: return null
            val sigs = if (signingInfo.hasMultipleSigners()) {
                signingInfo.apkContentsSigners
            } else {
                signingInfo.signingCertificateHistory
            }
            sigs?.firstOrNull()?.toByteArray()
        } else {
            @Suppress("DEPRECATION")
            info.signatures?.firstOrNull()?.toByteArray()
        } ?: return null

        return MessageDigest.getInstance("SHA-256")
            .digest(sigBytes)
            .joinToString("") { "%02x".format(it) }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.packageManager.canRequestPackageInstalls()
            } else {
                true
            }
            val installerAvailable = try {
                context.packageManager.packageInstaller != null
            } catch (_: Exception) {
                false
            }
            val state = when {
                !installerAvailable -> "UNAVAILABLE"
                !canInstall -> "PERMISSION_REQUIRED"
                else -> "READY"
            }
            val supported = JSArray().apply {
                put("checkInstallPermission")
                put("openUnknownSourcesSettings")
                put("commitWorkspaceInstallSession")
                put("getInstallSessionStatus")
                put("launchPendingConfirmation")
                put("abandonInstallSession")
                put("listActiveSessions")
                put("verifyInstalledPackage")
                put("launchInstalledPackage")
                put("getCapabilities")
                put("getLastOperationDiagnostics")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaPackageInstaller")
                    put("pluginVersion", "1.4.0")
                    put("contractVersion", 1)
                    put("state", state)
                    if (!installerAvailable) {
                        put("reasonCode", "INSTALLER_UNAVAILABLE")
                    } else if (!canInstall) {
                        put("reasonCode", "UNKNOWN_SOURCES_PERMISSION_REQUIRED")
                    }
                    put(
                        "safeMessage",
                        when (state) {
                            "READY" -> "Android PackageInstaller is available and install permission is granted."
                            "PERMISSION_REQUIRED" -> "Unknown-sources install permission must be granted in Android settings before installing APKs."
                            else -> "Android PackageInstaller service is unavailable on this device."
                        }
                    )
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("ReaPackageInstaller health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    override fun handleOnDestroy() {
        if (activeInstance?.get() === this) {
            activeInstance = null
        }
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    private fun emitStatusEvent(
        sessionId: Int,
        statusCode: String,
        message: String?,
        hasPendingConfirmationIntent: Boolean,
        updatedAtMs: Long,
    ) {
        val data = JSObject().apply {
            put("sessionId", sessionId)
            put("statusCode", statusCode)
            if (!message.isNullOrBlank()) put("message", message)
            put("hasPendingConfirmationIntent", hasPendingConfirmationIntent)
            put("updatedAtMs", updatedAtMs)
        }
        notifyListeners("installStatus", data)
    }

    companion object {
        private data class OperationDiagnosticRecord(
            val operation: String,
            val statusCode: String,
            val reasonCode: String?,
            val safeMessage: String,
            val sessionId: Int?,
            val timestampMs: Long,
        )

        @Volatile
        private var lastOperationDiagnostic: OperationDiagnosticRecord? = null
        private val pendingConfirmIntents = ConcurrentHashMap<Int, Intent>()
        @Volatile
        private var activeInstance: WeakReference<ReaPackageInstallerPlugin>? = null

        fun cachePendingConfirmationIntent(sessionId: Int, intent: Intent) {
            pendingConfirmIntents[sessionId] = intent
        }

        fun clearPendingConfirmationIntent(sessionId: Int) {
            pendingConfirmIntents.remove(sessionId)
        }

        fun onInstallStatusReceived(
            sessionId: Int,
            statusCode: String,
            message: String?,
            hasPendingConfirmationIntent: Boolean,
            updatedAtMs: Long,
        ) {
            val instance = activeInstance?.get() ?: return
            instance.emitStatusEvent(
                sessionId = sessionId,
                statusCode = statusCode,
                message = message,
                hasPendingConfirmationIntent = hasPendingConfirmationIntent,
                updatedAtMs = updatedAtMs,
            )
        }
    }
}
