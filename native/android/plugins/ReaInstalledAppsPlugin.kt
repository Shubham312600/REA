package com.aistudio.apkinspector.vkmqtr.plugins

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicReference

/**
 * Package-visibility-aware installed app metadata & target-app binding plugin.
 * Does NOT request QUERY_ALL_PACKAGES; only apps visible through Android's
 * standard <queries> launcher filter are returned.
 */
@CapacitorPlugin(name = "ReaInstalledApps")
class ReaInstalledAppsPlugin : Plugin() {

    private data class BoundTargetRecord(
        val packageName: String,
        val versionName: String,
        val versionCode: Long,
        val signingCertSha256s: List<String>,
        val hasMultipleSigners: Boolean,
        val launchable: Boolean,
        val boundAtMs: Long,
    )

    private val boundTargetRef = AtomicReference<BoundTargetRecord?>(null)

    private fun isValidPackageName(name: String): Boolean =
        name.length <= 255 && PACKAGE_NAME_RE.matches(name)

    private fun extractVersionCode(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }

    private fun extractAllCertSha256s(info: PackageInfo): Pair<List<String>, Boolean> {
        val md = MessageDigest.getInstance("SHA-256")
        val rawCerts: List<ByteArray>
        val hasMultipleSigners: Boolean
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo ?: return Pair(emptyList(), false)
            hasMultipleSigners = signingInfo.hasMultipleSigners()
            val sigs = if (hasMultipleSigners) {
                signingInfo.apkContentsSigners
            } else {
                signingInfo.signingCertificateHistory
            }
            rawCerts = sigs?.map { it.toByteArray() } ?: emptyList()
        } else {
            @Suppress("DEPRECATION")
            val sigs = info.signatures
            hasMultipleSigners = (sigs?.size ?: 0) > 1
            rawCerts = sigs?.map { it.toByteArray() } ?: emptyList()
        }
        val digests = rawCerts
            .map { bytes ->
                md.reset()
                md.digest(bytes).joinToString("") { "%02x".format(it) }
            }
            .distinct()
            .sorted()
        return Pair(digests, hasMultipleSigners)
    }

    private fun fetchPackageInfoWithSigners(pkg: String): PackageInfo {
        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNATURES
        }
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(flags.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(pkg, flags)
        }
    }

    private fun buildDetailsJson(info: PackageInfo): JSObject {
        val pm = context.packageManager
        val pkg = info.packageName
        val appInfo = info.applicationInfo
        val isSystem = appInfo != null && (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
        val isDebuggable = appInfo != null && (appInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        val versionCode = extractVersionCode(info)
        val label = appInfo?.let { pm.getApplicationLabel(it).toString() } ?: pkg
        val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try { pm.getInstallSourceInfo(pkg).installingPackageName } catch (_: Exception) { null }
        } else {
            @Suppress("DEPRECATION")
            try { pm.getInstallerPackageName(pkg) } catch (_: Exception) { null }
        }
        val (signers, multi) = extractAllCertSha256s(info)
        val signerArr = JSArray().apply { signers.forEach { put(it) } }
        val launchable = try {
            pm.getLaunchIntentForPackage(pkg) != null
        } catch (_: Exception) {
            false
        }
        return JSObject().apply {
            put("found", true)
            put("packageName", pkg)
            put("label", label.take(128))
            put("versionName", info.versionName ?: "unknown")
            put("versionCode", versionCode)
            put("minSdk", appInfo?.minSdkVersion ?: JSObject.NULL)
            put("targetSdk", appInfo?.targetSdkVersion ?: 0)
            put("enabled", appInfo?.enabled ?: false)
            put("debuggable", isDebuggable)
            put("isSystemApp", isSystem)
            put("installerSource", installer ?: JSObject.NULL)
            put("signingCertSha256", signers.firstOrNull() ?: JSObject.NULL)
            put("signingCertSha256s", signerArr)
            put("hasMultipleSigners", multi)
            put("canLaunch", launchable)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    override fun handleOnDestroy() {
        boundTargetRef.set(null)
        super.handleOnDestroy()
    }

    @PluginMethod
    fun listVisibleApps(call: PluginCall) {
        try {
            val pm = context.packageManager
            val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            val resolved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.queryIntentActivities(launcherIntent, PackageManager.ResolveInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.queryIntentActivities(launcherIntent, 0)
            }

            val seen = mutableSetOf<String>()
            val apps = JSArray()
            for (ri in resolved) {
                val pkg = ri.activityInfo?.packageName ?: continue
                if (!seen.add(pkg)) continue
                try {
                    val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
                    } else {
                        @Suppress("DEPRECATION")
                        pm.getPackageInfo(pkg, 0)
                    }
                    val appInfo = info.applicationInfo
                    val isSystem = appInfo != null && (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
                    val versionCode = extractVersionCode(info)
                    val label = appInfo?.let { pm.getApplicationLabel(it).toString() } ?: pkg
                    val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        try { pm.getInstallSourceInfo(pkg).installingPackageName } catch (_: Exception) { null }
                    } else {
                        @Suppress("DEPRECATION")
                        try { pm.getInstallerPackageName(pkg) } catch (_: Exception) { null }
                    }

                    apps.put(
                        JSObject().apply {
                            put("packageName", pkg)
                            put("label", label.take(128))
                            put("versionName", info.versionName ?: "unknown")
                            put("versionCode", versionCode)
                            put("targetSdk", appInfo?.targetSdkVersion ?: 0)
                            put("isSystemApp", isSystem)
                            put("installerSource", installer ?: JSObject.NULL)
                            put("canLaunch", true)
                        },
                    )
                } catch (_: PackageManager.NameNotFoundException) {
                    continue
                }
            }

            call.resolve(
                JSObject().apply {
                    put("apps", apps)
                    put("visibilityNote", "Filtered by Android package visibility (<queries> launcher intent only; broad all-packages permission is not requested).")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Failed to list visible apps: ${err.javaClass.simpleName}", "PERMISSION_DENIED")
        }
    }

    @PluginMethod
    fun getPackageDetails(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        try {
            val info = fetchPackageInfoWithSigners(pkg)
            call.resolve(buildDetailsJson(info))
        } catch (_: PackageManager.NameNotFoundException) {
            call.resolve(
                JSObject().apply {
                    put("found", false)
                    put("packageName", pkg)
                    put("reasonCode", "PACKAGE_NOT_FOUND")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Failed to read package details: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun bindTargetApp(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        try {
            val info = fetchPackageInfoWithSigners(pkg)
            val appInfo = info.applicationInfo
            val (signers, multi) = extractAllCertSha256s(info)
            val launchable = try {
                context.packageManager.getLaunchIntentForPackage(pkg) != null
            } catch (_: Exception) {
                false
            }
            val nowMs = System.currentTimeMillis()
            val record = BoundTargetRecord(
                packageName = info.packageName,
                versionName = info.versionName ?: "unknown",
                versionCode = extractVersionCode(info),
                signingCertSha256s = signers,
                hasMultipleSigners = multi,
                launchable = launchable,
                boundAtMs = nowMs,
            )
            boundTargetRef.set(record)
            val signerArr = JSArray().apply { signers.forEach { put(it) } }
            call.resolve(
                JSObject().apply {
                    put("bound", true)
                    put("packageName", record.packageName)
                    put("versionName", record.versionName)
                    put("versionCode", record.versionCode)
                    put("enabled", appInfo?.enabled ?: false)
                    put("signingCertSha256", signers.firstOrNull() ?: JSObject.NULL)
                    put("signingCertSha256s", signerArr)
                    put("hasMultipleSigners", multi)
                    put("launchable", launchable)
                    put("boundAtMs", nowMs)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (_: PackageManager.NameNotFoundException) {
            call.resolve(
                JSObject().apply {
                    put("bound", false)
                    put("packageName", pkg)
                    put("reasonCode", "PACKAGE_NOT_FOUND")
                    put("safeMessage", "Target package is not installed or is hidden by Android package visibility rules.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("Failed to bind target app: ${err.javaClass.simpleName}", "INTERNAL_ERROR")
        }
    }

    @PluginMethod
    fun getBoundTargetApp(call: PluginCall) {
        val record = boundTargetRef.get()
        if (record == null) {
            call.resolve(
                JSObject().apply {
                    put("bound", false)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        val signerArr = JSArray().apply { record.signingCertSha256s.forEach { put(it) } }
        call.resolve(
            JSObject().apply {
                put("bound", true)
                put("packageName", record.packageName)
                put("versionName", record.versionName)
                put("versionCode", record.versionCode)
                put("signingCertSha256", record.signingCertSha256s.firstOrNull() ?: JSObject.NULL)
                put("signingCertSha256s", signerArr)
                put("hasMultipleSigners", record.hasMultipleSigners)
                put("launchable", record.launchable)
                put("boundAtMs", record.boundAtMs)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun clearBoundTargetApp(call: PluginCall) {
        boundTargetRef.set(null)
        call.resolve(
            JSObject().apply {
                put("bound", false)
                put("cleared", true)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun openAppDetails(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$pkg")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().apply { put("opened", true) })
        } catch (err: ActivityNotFoundException) {
            call.reject("System app settings screen unavailable: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        }
    }

    @PluginMethod
    fun launchApp(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        try {
            val launch = context.packageManager.getLaunchIntentForPackage(pkg) ?: run {
                call.reject("No exported launcher intent found for $pkg.", "INVALID_INPUT")
                return
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(launch)
            call.resolve(JSObject().apply { put("launched", true) })
        } catch (err: ActivityNotFoundException) {
            call.reject("Launcher activity could not be opened: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        } catch (err: SecurityException) {
            call.reject("Android denied launching $pkg: ${err.javaClass.simpleName}", "PERMISSION_DENIED")
        }
    }

    @PluginMethod
    fun requestUninstall(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_DELETE).apply {
                data = Uri.parse("package:$pkg")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().apply { put("requestedSystemPrompt", true) })
        } catch (err: ActivityNotFoundException) {
            call.reject("System uninstall prompt unavailable: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val pmAvailable = context.packageManager != null
            val supported = JSArray().apply {
                put("listVisibleApps")
                put("getPackageDetails")
                put("bindTargetApp")
                put("getBoundTargetApp")
                put("clearBoundTargetApp")
                put("openAppDetails")
                put("launchApp")
                put("requestUninstall")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaInstalledApps")
                    put("pluginVersion", "1.2.0")
                    put("contractVersion", 1)
                    put("state", if (pmAvailable) "DEGRADED" else "UNAVAILABLE")
                    put("reasonCode", if (pmAvailable) "PACKAGE_VISIBILITY_FILTERED" else "PACKAGE_MANAGER_UNAVAILABLE")
                    put(
                        "safeMessage",
                        if (pmAvailable) {
                            "Available with Android <queries> launcher visibility only (broad all-packages permission is intentionally not requested)."
                        } else {
                            "Android PackageManager is unavailable."
                        },
                    )
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("ReaInstalledApps health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    companion object {
        private val PACKAGE_NAME_RE = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
    }
}
