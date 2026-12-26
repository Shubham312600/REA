package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Debug
import android.os.StatFs
import com.aistudio.apkinspector.vkmqtr.services.ReaShizukuHiddenApiBridge
import com.aistudio.apkinspector.vkmqtr.services.ReaShizukuLogReaderHolder
import com.aistudio.apkinspector.vkmqtr.services.ReaShizukuLogcatSanitizer
import com.aistudio.apkinspector.vkmqtr.services.ReaShizukuOperationRegistry
import com.aistudio.apkinspector.vkmqtr.services.ShizukuOperationConfirmation
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import rikka.shizuku.Shizuku
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Shizuku lifecycle, strict backend-identity, safe operation registry, and bounded
 * redacted logcat plugin for REA Local Android Execution.
 *
 * Security invariants:
 * - Zero arbitrary shell execution (no executeShell, no Runtime.exec, no ProcessBuilder).
 * - Never equates "Shizuku installed" with "running" or "authorized".
 * - Maps Shizuku.getUid() strictly: 2000 -> SHIZUKU_ADB, 0 -> SHIZUKU_ROOT, else UNKNOWN.
 * - Never silently requests authorization or switches to root mode (UID 0 requires rootModeConfirmed=true).
 * - Keeps PACKAGE_CLEAR_DATA_SELECTED disabled by default (requires highRiskEnabled + strongConfirmPhrase).
 * - Redacts all logcat lines and audit arguments before returning to JavaScript.
 * - Unregisters all Binder/permission listeners and clears UserService reader references on destroy.
 */
@CapacitorPlugin(name = "ReaShizuku")
class ReaShizukuPlugin : Plugin() {

    companion object {
        private const val PLUGIN_ID = "ReaShizuku"
        private const val PLUGIN_VERSION = "1.1.0"
        private const val SHIZUKU_PACKAGE = "moe.shizuku.privileged.api"
        private const val SHIZUKU_ADB_UID = 2000
        private const val SHIZUKU_ROOT_UID = 0
        private const val DEFAULT_REQUEST_CODE = 4721
    }

    private val lifecycleEventsEnabled = AtomicBoolean(false)
    private val permissionRequestInFlight = AtomicBoolean(false)
    private val operationsCancelled = AtomicBoolean(false)
    private val activeOperationCount = AtomicInteger(0)
    private var pendingPermissionCall: PluginCall? = null
    private var pendingRequestCode: Int = DEFAULT_REQUEST_CODE

    private val binderReceivedListener = Shizuku.OnBinderReceivedListener {
        operationsCancelled.set(false)
        if (lifecycleEventsEnabled.get()) {
            notifyListeners("shizukuLifecycleEvent", buildStatusObject(event = "BINDER_RECEIVED"))
        }
    }

    private val binderDeadListener = Shizuku.OnBinderDeadListener {
        operationsCancelled.set(true)
        ReaShizukuLogReaderHolder.clear()
        permissionRequestInFlight.set(false)
        pendingPermissionCall?.let { call ->
            pendingPermissionCall = null
            call.reject("Shizuku Binder disconnected.", "SHIZUKU_BINDER_DEAD")
        }
        if (lifecycleEventsEnabled.get()) {
            val payload = JSObject().apply {
                put("event", "BINDER_DEAD")
                put("installed", isShizukuAppInstalled())
                put("binderAlive", false)
                put("authorized", false)
                put("backendUid", JSObject.NULL)
                put("identity", "UNKNOWN")
                put("reasonCode", "SHIZUKU_BINDER_DEAD")
                put("androidSdk", Build.VERSION.SDK_INT)
                put("evidenceType", "OBSERVED_DEVICE")
            }
            notifyListeners("shizukuLifecycleEvent", payload)
        }
    }

    private val permissionResultListener =
        Shizuku.OnRequestPermissionResultListener { requestCode, grantResult ->
            if (requestCode == pendingRequestCode) {
                val call = pendingPermissionCall
                pendingPermissionCall = null
                permissionRequestInFlight.set(false)
                val status = buildStatusObject(event = "PERMISSION_RESULT")
                status.put("requestCode", requestCode)
                status.put("granted", grantResult == PackageManager.PERMISSION_GRANTED)
                if (lifecycleEventsEnabled.get()) {
                    notifyListeners("shizukuLifecycleEvent", status)
                }
                call?.resolve(status)
            }
        }

    override fun load() {
        super.load()
        try {
            Shizuku.addBinderReceivedListenerSticky(binderReceivedListener)
            Shizuku.addBinderDeadListener(binderDeadListener)
            Shizuku.addRequestPermissionResultListener(permissionResultListener)
        } catch (_: Throwable) {
            // Shizuku API unavailable on this runtime; status methods report honestly.
        }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        if (lifecycleEventsEnabled.get()) {
            notifyListeners("shizukuLifecycleEvent", buildStatusObject(event = "APP_RESUMED"))
        }
    }

    override fun handleOnDestroy() {
        operationsCancelled.set(true)
        ReaShizukuLogReaderHolder.clear()
        try {
            Shizuku.removeBinderReceivedListener(binderReceivedListener)
            Shizuku.removeBinderDeadListener(binderDeadListener)
            Shizuku.removeRequestPermissionResultListener(permissionResultListener)
        } catch (_: Throwable) {
            // Safe cleanup even if binder is already gone.
        }
        permissionRequestInFlight.set(false)
        pendingPermissionCall = null
        lifecycleEventsEnabled.set(false)
        super.handleOnDestroy()
    }

    private fun mapUidToIdentity(uid: Int?): String = when (uid) {
        SHIZUKU_ADB_UID -> "SHIZUKU_ADB"
        SHIZUKU_ROOT_UID -> "SHIZUKU_ROOT"
        else -> "UNKNOWN"
    }

    private fun isShizukuAppInstalled(): Boolean {
        return try {
            val pm = context.packageManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(SHIZUKU_PACKAGE, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(SHIZUKU_PACKAGE, 0)
            }
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        } catch (_: Throwable) {
            false
        }
    }

    private fun buildStatusObject(event: String? = null): JSObject {
        val installed = isShizukuAppInstalled()
        val binderAlive = try {
            Shizuku.pingBinder()
        } catch (_: Throwable) {
            false
        }

        val apiVersion: Int? = if (binderAlive) {
            try {
                Shizuku.getVersion()
            } catch (_: Throwable) {
                null
            }
        } else {
            null
        }

        val isPreV11 = if (binderAlive) {
            try {
                Shizuku.isPreV11()
            } catch (_: Throwable) {
                false
            }
        } else {
            false
        }

        val authorized = if (binderAlive && !isPreV11) {
            try {
                Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
            } catch (_: Throwable) {
                false
            }
        } else {
            false
        }

        val backendUid: Int? = if (binderAlive && authorized) {
            try {
                Shizuku.getUid()
            } catch (_: Throwable) {
                null
            }
        } else {
            null
        }

        val identity = mapUidToIdentity(backendUid)
        val reasonCode = when {
            !installed && !binderAlive -> "SHIZUKU_NOT_INSTALLED"
            !binderAlive -> "SHIZUKU_NOT_RUNNING"
            isPreV11 -> "UNSUPPORTED_ON_DEVICE"
            !authorized -> "SHIZUKU_AUTH_REQUIRED"
            identity == "UNKNOWN" -> "SHIZUKU_UID_UNKNOWN"
            else -> "OK"
        }

        return JSObject().apply {
            if (event != null) put("event", event)
            put("installed", installed)
            put("binderAlive", binderAlive)
            put("authorized", authorized)
            put("isPreV11", isPreV11)
            put("apiVersion", apiVersion ?: JSObject.NULL)
            put("backendUid", backendUid ?: JSObject.NULL)
            put("identity", identity)
            put("reasonCode", reasonCode)
            put("androidSdk", Build.VERSION.SDK_INT)
            put("logReaderAttached", ReaShizukuLogReaderHolder.get() != null)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    private fun buildAuditRecord(
        operationId: String,
        identity: String,
        args: JSObject?,
        confirmationSatisfied: Boolean,
        outcome: String,
        reasonCode: String,
    ): JSObject = JSObject().apply {
        put("operationId", operationId.take(64))
        put("provider", if (identity == "SHIZUKU_ROOT") "SHIZUKU_ROOT" else "SHIZUKU_ADB")
        put("mode", if (identity == "SHIZUKU_ROOT") "SHIZUKU_ROOT" else "SHIZUKU_ADB")
        put("redactedArgs", ReaShizukuLogcatSanitizer.sanitizeArgsForAudit(args))
        put("confirmationSatisfied", confirmationSatisfied)
        put("outcome", outcome)
        put("reasonCode", reasonCode)
        put("timestampMs", System.currentTimeMillis())
    }

    private fun resolveOperationFailure(
        call: PluginCall,
        operationId: String,
        identity: String,
        args: JSObject?,
        confirmationSatisfied: Boolean,
        reasonCode: String,
        safeMessage: String,
        evidenceType: String = "OBSERVED_DEVICE",
    ) {
        call.resolve(
            JSObject().apply {
                put("ok", false)
                put("operationId", operationId)
                put("reasonCode", reasonCode)
                put("safeMessage", safeMessage)
                put("evidenceType", evidenceType)
                put("audit", buildAuditRecord(operationId, identity, args, confirmationSatisfied, "REJECTED", reasonCode))
            },
        )
    }

    private fun estimateBytes(obj: JSObject): Int = obj.toString().toByteArray(Charsets.UTF_8).size

    private fun executeLauncherList(includeSystem: Boolean): JSObject {
        val pm = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val matches = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(intent, 0)
        }
        val apps = JSArray()
        val seen = HashSet<String>()
        var truncated = false
        for (ri in matches) {
            if (operationsCancelled.get()) break
            val ai = ri.activityInfo ?: continue
            val pkg = ai.packageName ?: continue
            if (!seen.add(pkg)) continue
            val isSystem = ((ai.applicationInfo?.flags ?: 0) and ApplicationInfo.FLAG_SYSTEM) != 0
            if (!includeSystem && isSystem) continue
            if (apps.length() >= ReaShizukuOperationRegistry.MAX_LAUNCHER_APPS) {
                truncated = true
                break
            }
            apps.put(
                JSObject().apply {
                    put("packageName", pkg)
                    put("activityName", ai.name)
                    put("label", ri.loadLabel(pm).toString().take(120))
                    put("isSystem", isSystem)
                },
            )
        }
        return JSObject().apply {
            put("apps", apps)
            put("count", apps.length())
            put("truncated", truncated)
            put("visibilityScope", "LAUNCHER_QUERIES")
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    private fun executePackageDetails(packageName: String): JSObject {
        val pm = context.packageManager
        val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(packageName, 0)
        }
        val appInfo = pkgInfo.applicationInfo
        val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pkgInfo.versionCode.toLong()
        }
        val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                pm.getInstallSourceInfo(packageName).installingPackageName
            } catch (_: Throwable) {
                null
            }
        } else {
            @Suppress("DEPRECATION")
            pm.getInstallerPackageName(packageName)
        }
        return JSObject().apply {
            put("packageName", packageName)
            put("versionName", pkgInfo.versionName ?: JSObject.NULL)
            put("versionCode", versionCode)
            put("minSdk", appInfo?.minSdkVersion ?: JSObject.NULL)
            put("targetSdk", appInfo?.targetSdkVersion ?: JSObject.NULL)
            put("enabled", appInfo?.enabled ?: false)
            put("debuggable", ((appInfo?.flags ?: 0) and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
            put("isSystem", ((appInfo?.flags ?: 0) and ApplicationInfo.FLAG_SYSTEM) != 0)
            put("installerPackageName", installer ?: JSObject.NULL)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    private fun executeInstallStatus(sessionId: Int): JSObject {
        val installer = context.packageManager.packageInstaller
        val info = installer.getSessionInfo(sessionId)
        return if (info == null) {
            JSObject().apply {
                put("sessionId", sessionId)
                put("found", false)
                put("safeMessage", "No REA-owned PackageInstaller session matches sessionId=$sessionId.")
                put("evidenceType", "OBSERVED_DEVICE")
            }
        } else {
            JSObject().apply {
                put("sessionId", sessionId)
                put("found", true)
                put("active", info.isActive)
                put("progress", info.progress)
                put("appPackageName", info.appPackageName ?: JSObject.NULL)
                put("evidenceType", "OBSERVED_DEVICE")
            }
        }
    }

    private fun executeComponentStateRead(packageName: String, componentClass: String): JSObject {
        val fqcn = if (componentClass.startsWith(".")) "$packageName$componentClass" else componentClass
        val component = ComponentName(packageName, fqcn)
        val rawState = context.packageManager.getComponentEnabledSetting(component)
        val stateName = when (rawState) {
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> "DEFAULT"
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> "ENABLED"
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> "DISABLED"
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED_USER -> "DISABLED_USER"
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED_UNTIL_USED -> "DISABLED_UNTIL_USED"
            else -> "UNKNOWN"
        }
        return JSObject().apply {
            put("packageName", packageName)
            put("componentClass", fqcn)
            put("rawState", rawState)
            put("state", stateName)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    private fun executeResourceSnapshot(): JSObject {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memInfo = ActivityManager.MemoryInfo()
        am?.getMemoryInfo(memInfo)
        val statFs = StatFs(context.filesDir.absolutePath)
        val memInfoDebug = Debug.MemoryInfo()
        Debug.getMemoryInfo(memInfoDebug)
        return JSObject().apply {
            put("deviceTotalRamBytes", if (am != null) memInfo.totalMem else JSObject.NULL)
            put("deviceAvailRamBytes", if (am != null) memInfo.availMem else JSObject.NULL)
            put("lowMemory", if (am != null) memInfo.lowMemory else false)
            put("reaNativeHeapAllocatedBytes", Debug.getNativeHeapAllocatedSize())
            put("reaTotalPssKb", memInfoDebug.totalPss)
            put("storageAvailableBytes", statFs.availableBytes)
            put("storageTotalBytes", statFs.totalBytes)
            put("androidSdk", Build.VERSION.SDK_INT)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    private fun runBoundedLogcat(
        packageName: String,
        maxLines: Int,
        minLevel: String?,
    ): Pair<Boolean, JSObject> {
        val reader = ReaShizukuLogReaderHolder.get()
        if (reader == null) {
            return false to JSObject().apply {
                put("reasonCode", "UNSUPPORTED_ON_DEVICE")
                put(
                    "safeMessage",
                    "Bounded logcat requires an attached Shizuku UserService log reader permitted on this Android release/identity. No logs were simulated.",
                )
            }
        }
        val targetUid = try {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getApplicationInfo(packageName, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getApplicationInfo(packageName, 0)
            }
            info.uid
        } catch (_: Throwable) {
            null
        }
        val rawLines = reader.readPackageLogs(
            packageName = packageName,
            targetUid = targetUid,
            maxLines = maxLines.coerceIn(1, ReaShizukuOperationRegistry.MAX_LOGCAT_LINES),
            minLevel = minLevel,
        )
        return true to ReaShizukuLogcatSanitizer.buildBoundedBatch(
            packageName = packageName,
            lines = rawLines,
            maxLines = maxLines,
            minLevel = minLevel,
        )
    }

    @PluginMethod
    fun getShizukuStatus(call: PluginCall) {
        try {
            call.resolve(buildStatusObject())
        } catch (err: Exception) {
            call.reject("Status check failed: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun checkShizukuPermission(call: PluginCall) {
        try {
            val status = buildStatusObject()
            call.resolve(
                JSObject().apply {
                    put("granted", status.optBoolean("authorized", false))
                    put("binderAlive", status.optBoolean("binderAlive", false))
                    put("reasonCode", status.getString("reasonCode", "SHIZUKU_NOT_RUNNING") ?: "SHIZUKU_NOT_RUNNING")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Permission check failed: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun requestShizukuPermission(call: PluginCall) {
        try {
            val status = buildStatusObject()
            if (!status.optBoolean("binderAlive", false)) {
                call.reject("Shizuku service is not running.", "SHIZUKU_NOT_RUNNING")
                return
            }
            if (status.optBoolean("isPreV11", false)) {
                call.reject("Shizuku API v11+ is required.", "UNSUPPORTED_ON_DEVICE")
                return
            }
            if (status.optBoolean("authorized", false)) {
                call.resolve(status)
                return
            }
            if (Shizuku.shouldShowRequestPermissionRationale()) {
                call.reject(
                    "Shizuku permission was previously denied. Authorize REA inside the Shizuku app.",
                    "SHIZUKU_AUTH_REQUIRED",
                )
                return
            }
            if (!permissionRequestInFlight.compareAndSet(false, true)) {
                call.reject("A Shizuku permission prompt is already open.", "SESSION_CONFLICT")
                return
            }
            val rawCode = call.getInt("requestCode", DEFAULT_REQUEST_CODE) ?: DEFAULT_REQUEST_CODE
            pendingRequestCode = rawCode.coerceIn(1000, 65000)
            pendingPermissionCall = call
            Shizuku.requestPermission(pendingRequestCode)
        } catch (err: Exception) {
            permissionRequestInFlight.set(false)
            pendingPermissionCall = null
            call.reject("Permission request failed: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun getShizukuBackendIdentity(call: PluginCall) {
        try {
            val status = buildStatusObject()
            call.resolve(
                JSObject().apply {
                    put("backendUid", status.opt("backendUid") ?: JSObject.NULL)
                    put("identity", status.getString("identity", "UNKNOWN") ?: "UNKNOWN")
                    put("authorized", status.optBoolean("authorized", false))
                    put("binderAlive", status.optBoolean("binderAlive", false))
                    put("reasonCode", status.getString("reasonCode", "SHIZUKU_NOT_RUNNING") ?: "SHIZUKU_NOT_RUNNING")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Identity check failed: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun getOperationRegistry(call: PluginCall) {
        try {
            val status = buildStatusObject()
            call.resolve(
                JSObject().apply {
                    put("operations", ReaShizukuOperationRegistry.toJsArray())
                    put("operationCount", ReaShizukuOperationRegistry.SPECS.size)
                    put("identity", status.getString("identity", "UNKNOWN") ?: "UNKNOWN")
                    put("binderAlive", status.optBoolean("binderAlive", false))
                    put("authorized", status.optBoolean("authorized", false))
                    put("logReaderAttached", ReaShizukuLogReaderHolder.get() != null)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Operation registry read failed: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun checkShizukuCapability(call: PluginCall) {
        try {
            val operationId = call.getString("operationId")?.trim().orEmpty()
            val spec = ReaShizukuOperationRegistry.SPECS[operationId]
            if (spec == null) {
                call.resolve(
                    JSObject().apply {
                        put("operationId", operationId.take(64))
                        put("supported", false)
                        put("reasonCode", "UNKNOWN_OPERATION_ID")
                        put("safeMessage", "Operation is not in the approved local execution registry.")
                        put("evidenceType", "UNAVAILABLE")
                    },
                )
                return
            }
            val status = buildStatusObject()
            val reason = status.getString("reasonCode", "SHIZUKU_NOT_RUNNING") ?: "SHIZUKU_NOT_RUNNING"
            if (reason != "OK") {
                call.resolve(
                    JSObject().apply {
                        put("operationId", operationId)
                        put("supported", false)
                        put("reasonCode", reason)
                        put("safeMessage", "Shizuku backend is not ready for privileged capabilities.")
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
                return
            }
            if (spec.disabledByDefault) {
                call.resolve(
                    JSObject().apply {
                        put("operationId", operationId)
                        put("supported", false)
                        put("reasonCode", "HIGH_RISK_OPERATION_DISABLED")
                        put("safeMessage", "Clear-data is disabled by default and requires explicit opt-in and strong confirmation.")
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
                return
            }
            if (operationId == "LOGCAT_READ_BOUNDED" && ReaShizukuLogReaderHolder.get() == null) {
                call.resolve(
                    JSObject().apply {
                        put("operationId", operationId)
                        put("supported", false)
                        put("reasonCode", "UNSUPPORTED_ON_DEVICE")
                        put("safeMessage", "No Shizuku UserService log reader is attached on this device/API level.")
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
                return
            }
            val msg = when (spec.id) {
                "PACKAGE_FORCE_STOP_SELECTED" ->
                    "Typed ActivityManager binder handler available (requires explicit confirmation; Android/OEM may deny)."
                "LOGCAT_READ_BOUNDED" ->
                    "Bounded, redacted target-package log reader is attached (max 200 lines / 128 KB)."
                "DEVICE_COMPONENT_STATE_READ" ->
                    "Typed PackageManager component-state reader is available."
                else ->
                    "Handled by typed standard Android APIs."
            }
            call.resolve(
                JSObject().apply {
                    put("operationId", spec.id)
                    put("supported", true)
                    put("reasonCode", "OK")
                    put("safeMessage", msg)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Capability probe failed: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun invokeRegisteredOperation(call: PluginCall) {
        val operationId = call.getString("operationId")?.trim().orEmpty()
        val args = call.getObject("args") ?: JSObject()
        val confirmationSatisfied = call.getBoolean("confirmationSatisfied", false) ?: false
        val highRiskEnabled = call.getBoolean("highRiskEnabled", false) ?: false
        val rootModeConfirmed = call.getBoolean("rootModeConfirmed", false) ?: false
        val strongConfirmPhrase = call.getString("strongConfirmPhrase")?.trim().orEmpty()

        val spec = ReaShizukuOperationRegistry.SPECS[operationId]
        if (spec == null) {
            resolveOperationFailure(
                call, operationId, "UNKNOWN", args, confirmationSatisfied,
                "UNKNOWN_OPERATION_ID", "Operation is not in the approved local execution registry.", "UNAVAILABLE",
            )
            return
        }

        val forbiddenKey = ReaShizukuOperationRegistry.containsForbiddenKey(args)
        if (forbiddenKey != null) {
            resolveOperationFailure(
                call, spec.id, "UNKNOWN", args, confirmationSatisfied,
                "FORBIDDEN_PAYLOAD_KEY", "Rejected prohibited field \"$forbiddenKey\".", "UNAVAILABLE",
            )
            return
        }

        val unexpectedKey = ReaShizukuOperationRegistry.findUnexpectedKey(args, spec.allowedKeys)
        if (unexpectedKey != null) {
            resolveOperationFailure(
                call, spec.id, "UNKNOWN", args, confirmationSatisfied,
                "INVALID_ARGUMENT", "Unexpected argument \"$unexpectedKey\" for ${spec.id}.", "UNAVAILABLE",
            )
            return
        }

        val status = buildStatusObject()
        val identity = status.getString("identity", "UNKNOWN") ?: "UNKNOWN"
        val statusReason = status.getString("reasonCode", "SHIZUKU_NOT_RUNNING") ?: "SHIZUKU_NOT_RUNNING"
        if (statusReason != "OK") {
            resolveOperationFailure(
                call, spec.id, identity, args, confirmationSatisfied,
                statusReason, "Shizuku backend is not authorized or running.", "OBSERVED_DEVICE",
            )
            return
        }

        if (identity == "SHIZUKU_ROOT" && !rootModeConfirmed) {
            resolveOperationFailure(
                call, spec.id, identity, args, confirmationSatisfied,
                "ROOT_MODE_CONFIRMATION_REQUIRED",
                "Shizuku is running as root (UID 0). Explicit root-mode confirmation is required.",
            )
            return
        }

        if (spec.disabledByDefault && !highRiskEnabled) {
            resolveOperationFailure(
                call, spec.id, identity, args, confirmationSatisfied,
                "HIGH_RISK_OPERATION_DISABLED",
                "Clear-data is disabled by default and requires explicit opt-in.",
            )
            return
        }

        if (spec.confirmation != ShizukuOperationConfirmation.NONE && !confirmationSatisfied) {
            resolveOperationFailure(
                call, spec.id, identity, args, false,
                "CONSENT_REQUIRED",
                "Explicit user confirmation is required before running ${spec.id}.",
            )
            return
        }

        operationsCancelled.set(false)
        activeOperationCount.incrementAndGet()
        try {
            val data: JSObject = when (spec.id) {
                "PACKAGE_LIST_LAUNCHER_VISIBLE" ->
                    executeLauncherList(args.optBoolean("includeSystem", false))

                "PACKAGE_GET_DETAILS" -> {
                    val pkg = args.getString("packageName")
                    if (!ReaShizukuOperationRegistry.isValidPackageName(pkg)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_PACKAGE_NAME", "A valid Android package name is required.")
                        return
                    }
                    executePackageDetails(pkg!!.trim())
                }

                "PACKAGE_INSTALL_STATUS" -> {
                    val sessionId = args.optInt("sessionId", -1)
                    if (sessionId < 0) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_ARGUMENT", "sessionId must be a non-negative integer.")
                        return
                    }
                    executeInstallStatus(sessionId)
                }

                "DEVICE_RESOURCE_SNAPSHOT" ->
                    executeResourceSnapshot()

                "DEVICE_COMPONENT_STATE_READ" -> {
                    val pkg = args.getString("packageName")
                    val component = args.getString("componentClass")
                    if (!ReaShizukuOperationRegistry.isValidPackageName(pkg)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_PACKAGE_NAME", "A valid Android package name is required.")
                        return
                    }
                    if (!ReaShizukuOperationRegistry.isValidComponentClass(component)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_ARGUMENT", "componentClass must be a valid Android component name.")
                        return
                    }
                    executeComponentStateRead(pkg!!.trim(), component!!.trim())
                }

                "PACKAGE_FORCE_STOP_SELECTED" -> {
                    val pkg = args.getString("packageName")
                    if (!ReaShizukuOperationRegistry.isValidPackageName(pkg)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_PACKAGE_NAME", "A valid Android package name is required.")
                        return
                    }
                    val cleanPkg = pkg!!.trim()
                    val outcome = ReaShizukuHiddenApiBridge.forceStopPackage(cleanPkg)
                    if (!outcome.ok) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, outcome.reasonCode, outcome.safeMessage)
                        return
                    }
                    JSObject().apply {
                        put("packageName", cleanPkg)
                        put("forceStopDispatched", true)
                        put("safeMessage", outcome.safeMessage)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                }

                "PACKAGE_CLEAR_DATA_SELECTED" -> {
                    val pkg = args.getString("packageName")
                    if (!ReaShizukuOperationRegistry.isValidPackageName(pkg)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_PACKAGE_NAME", "A valid Android package name is required.")
                        return
                    }
                    val cleanPkg = pkg!!.trim()
                    val expectedPhrase = ReaShizukuOperationRegistry.buildStrongConfirmPhrase(spec.id, cleanPkg)
                    if (strongConfirmPhrase != expectedPhrase) {
                        resolveOperationFailure(
                            call, spec.id, identity, args, confirmationSatisfied,
                            "CONSENT_REQUIRED",
                            "Strong confirmation phrase mismatch for $cleanPkg.",
                        )
                        return
                    }
                    val outcome = ReaShizukuHiddenApiBridge.clearApplicationData(context, cleanPkg)
                    if (!outcome.ok) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, outcome.reasonCode, outcome.safeMessage)
                        return
                    }
                    JSObject().apply {
                        put("packageName", cleanPkg)
                        put("clearDataDispatched", true)
                        put("safeMessage", outcome.safeMessage)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                }

                "LOGCAT_READ_BOUNDED" -> {
                    val pkg = args.getString("packageName")
                    if (!ReaShizukuOperationRegistry.isValidPackageName(pkg)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_PACKAGE_NAME", "A valid Android package name is required.")
                        return
                    }
                    val maxLines = args.optInt("maxLines", ReaShizukuOperationRegistry.DEFAULT_LOGCAT_LINES)
                    if (maxLines < 1 || maxLines > ReaShizukuOperationRegistry.MAX_LOGCAT_LINES) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_ARGUMENT", "maxLines must be between 1 and 200.")
                        return
                    }
                    val minLevel = args.getString("minLevel")?.trim()?.uppercase()
                    if (!minLevel.isNullOrEmpty() && !ReaShizukuOperationRegistry.LOG_LEVELS.contains(minLevel)) {
                        resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "INVALID_ARGUMENT", "minLevel must be one of V, D, I, W, E, F.")
                        return
                    }
                    val (ok, payload) = runBoundedLogcat(pkg!!.trim(), maxLines, minLevel?.ifEmpty { null })
                    if (!ok) {
                        resolveOperationFailure(
                            call, spec.id, identity, args, confirmationSatisfied,
                            payload.getString("reasonCode", "UNSUPPORTED_ON_DEVICE") ?: "UNSUPPORTED_ON_DEVICE",
                            payload.getString("safeMessage", "Bounded logcat is unavailable.") ?: "Bounded logcat is unavailable.",
                        )
                        return
                    }
                    payload
                }

                else -> {
                    resolveOperationFailure(call, spec.id, identity, args, confirmationSatisfied, "UNKNOWN_OPERATION_ID", "Unhandled operation ID.")
                    return
                }
            }

            if (estimateBytes(data) > spec.maxResponseBytes) {
                resolveOperationFailure(
                    call, spec.id, identity, args, confirmationSatisfied,
                    "OUTPUT_LIMIT_EXCEEDED",
                    "Operation response exceeded the ${spec.maxResponseBytes}-byte safety cap.",
                )
                return
            }

            call.resolve(
                JSObject().apply {
                    put("ok", true)
                    put("operationId", spec.id)
                    put("data", data)
                    put("reasonCode", "OK")
                    put("evidenceType", spec.defaultEvidenceType)
                    put("audit", buildAuditRecord(spec.id, identity, args, confirmationSatisfied, "ALLOWED", "OK"))
                },
            )
        } catch (err: Exception) {
            resolveOperationFailure(
                call, spec.id, identity, args, confirmationSatisfied,
                "INTERNAL_ERROR",
                "Operation failed: ${err.javaClass.simpleName}",
            )
        } finally {
            activeOperationCount.decrementAndGet()
        }
    }

    @PluginMethod
    fun readBoundedLogcat(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim().orEmpty()
        val maxLines = call.getInt("maxLines", ReaShizukuOperationRegistry.DEFAULT_LOGCAT_LINES)
            ?: ReaShizukuOperationRegistry.DEFAULT_LOGCAT_LINES
        val minLevel = call.getString("minLevel")?.trim()?.uppercase()
        val confirmationSatisfied = call.getBoolean("confirmationSatisfied", false) ?: false
        val rootModeConfirmed = call.getBoolean("rootModeConfirmed", false) ?: false

        val args = JSObject().apply {
            put("packageName", packageName)
            put("maxLines", maxLines)
            if (!minLevel.isNullOrEmpty()) put("minLevel", minLevel)
        }

        if (!ReaShizukuOperationRegistry.isValidPackageName(packageName)) {
            resolveOperationFailure(call, "LOGCAT_READ_BOUNDED", "UNKNOWN", args, confirmationSatisfied, "INVALID_PACKAGE_NAME", "A valid Android package name is required.")
            return
        }
        if (maxLines < 1 || maxLines > ReaShizukuOperationRegistry.MAX_LOGCAT_LINES) {
            resolveOperationFailure(call, "LOGCAT_READ_BOUNDED", "UNKNOWN", args, confirmationSatisfied, "INVALID_ARGUMENT", "maxLines must be between 1 and 200.")
            return
        }
        if (!minLevel.isNullOrEmpty() && !ReaShizukuOperationRegistry.LOG_LEVELS.contains(minLevel)) {
            resolveOperationFailure(call, "LOGCAT_READ_BOUNDED", "UNKNOWN", args, confirmationSatisfied, "INVALID_ARGUMENT", "minLevel must be one of V, D, I, W, E, F.")
            return
        }

        val status = buildStatusObject()
        val identity = status.getString("identity", "UNKNOWN") ?: "UNKNOWN"
        val statusReason = status.getString("reasonCode", "SHIZUKU_NOT_RUNNING") ?: "SHIZUKU_NOT_RUNNING"
        if (statusReason != "OK") {
            resolveOperationFailure(call, "LOGCAT_READ_BOUNDED", identity, args, confirmationSatisfied, statusReason, "Shizuku backend is not authorized or running.")
            return
        }
        if (identity == "SHIZUKU_ROOT" && !rootModeConfirmed) {
            resolveOperationFailure(call, "LOGCAT_READ_BOUNDED", identity, args, confirmationSatisfied, "ROOT_MODE_CONFIRMATION_REQUIRED", "Explicit root-mode confirmation is required for UID 0.")
            return
        }
        if (!confirmationSatisfied) {
            resolveOperationFailure(call, "LOGCAT_READ_BOUNDED", identity, args, false, "CONSENT_REQUIRED", "Explicit user confirmation is required before reading target-app logs.")
            return
        }

        val (ok, payload) = runBoundedLogcat(packageName, maxLines, minLevel?.ifEmpty { null })
        if (!ok) {
            resolveOperationFailure(
                call, "LOGCAT_READ_BOUNDED", identity, args, confirmationSatisfied,
                payload.getString("reasonCode", "UNSUPPORTED_ON_DEVICE") ?: "UNSUPPORTED_ON_DEVICE",
                payload.getString("safeMessage", "Bounded logcat is unavailable.") ?: "Bounded logcat is unavailable.",
            )
            return
        }
        call.resolve(
            JSObject().apply {
                put("ok", true)
                put("operationId", "LOGCAT_READ_BOUNDED")
                put("data", payload)
                put("reasonCode", "OK")
                put("evidenceType", "OBSERVED_TARGET_APP")
                put("audit", buildAuditRecord("LOGCAT_READ_BOUNDED", identity, args, confirmationSatisfied, "ALLOWED", "OK"))
            },
        )
    }

    @PluginMethod
    fun cancelActiveOperations(call: PluginCall) {
        operationsCancelled.set(true)
        call.resolve(
            JSObject().apply {
                put("cancelled", true)
                put("inFlightCount", activeOperationCount.get())
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun addBinderLifecycleListener(call: PluginCall) {
        lifecycleEventsEnabled.set(true)
        call.resolve(buildStatusObject(event = "LISTENER_ATTACHED"))
    }

    @PluginMethod
    fun removeBinderLifecycleListener(call: PluginCall) {
        lifecycleEventsEnabled.set(false)
        call.resolve(
            JSObject().apply {
                put("listening", false)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("getShizukuStatus")
                put("checkShizukuPermission")
                put("requestShizukuPermission")
                put("getShizukuBackendIdentity")
                put("getOperationRegistry")
                put("checkShizukuCapability")
                put("invokeRegisteredOperation")
                put("readBoundedLogcat")
                put("cancelActiveOperations")
                put("addBinderLifecycleListener")
                put("removeBinderLifecycleListener")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", PLUGIN_ID)
                    put("pluginVersion", PLUGIN_VERSION)
                    put("contractVersion", 1)
                    put("state", "READY")
                    put("safeMessage", "Shizuku lifecycle and safe operation registry plugin is callable. Live Binder state requires Shizuku on Android.")
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("ReaShizuku health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }
}
