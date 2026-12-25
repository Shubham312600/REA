package com.aistudio.apkinspector.vkmqtr.plugins

import android.content.Intent
import android.content.pm.ApplicationInfo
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

/**
 * Package-visibility-aware installed app metadata plugin.
 * Does NOT request QUERY_ALL_PACKAGES; only apps visible through Android's
 * standard <queries> launcher filter are returned.
 */
@CapacitorPlugin(name = "ReaInstalledApps")
class ReaInstalledAppsPlugin : Plugin() {

    private fun isValidPackageName(name: String): Boolean =
        name.isNotEmpty() && name.length <= 255 && Regex("^[A-Za-z0-9._]+$").matches(name)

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
                    val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        info.longVersionCode
                    } else {
                        @Suppress("DEPRECATION")
                        info.versionCode.toLong()
                    }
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
                            put("installerSource", installer)
                            put("canLaunch", true)
                        }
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
                }
            )
        } catch (err: Exception) {
            call.reject("Failed to list visible apps: ${err.javaClass.simpleName}", "PERMISSION_DENIED")
        }
    }

    @PluginMethod
    fun openAppDetails(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim() ?: ""
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:$pkg")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve(JSObject().apply { put("opened", true) })
    }

    @PluginMethod
    fun launchApp(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim() ?: ""
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        val launch = context.packageManager.getLaunchIntentForPackage(pkg) ?: run {
            call.reject("No exported launcher intent found for $pkg.", "INVALID_INPUT")
            return
        }
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(launch)
        call.resolve(JSObject().apply { put("launched", true) })
    }

    @PluginMethod
    fun requestUninstall(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim() ?: ""
        if (!isValidPackageName(pkg)) {
            call.reject("Invalid package name.", "INVALID_INPUT")
            return
        }
        val intent = Intent(Intent.ACTION_DELETE).apply {
            data = Uri.parse("package:$pkg")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve(JSObject().apply { put("requestedSystemPrompt", true) })
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val pmAvailable = context.packageManager != null
            val supported = JSArray().apply {
                put("listVisibleApps")
                put("openAppDetails")
                put("launchApp")
                put("requestUninstall")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaInstalledApps")
                    put("pluginVersion", "1.1.0")
                    put("contractVersion", 1)
                    put("state", if (pmAvailable) "DEGRADED" else "UNAVAILABLE")
                    put("reasonCode", if (pmAvailable) "PACKAGE_VISIBILITY_FILTERED" else "PACKAGE_MANAGER_UNAVAILABLE")
                    put(
                        "safeMessage",
                        if (pmAvailable) {
                            "Available with Android <queries> launcher visibility only (broad all-packages permission is intentionally not requested)."
                        } else {
                            "Android PackageManager is unavailable."
                        }
                    )
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("ReaInstalledApps health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }
}
