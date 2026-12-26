package com.aistudio.apkinspector.vkmqtr.plugins

import android.content.pm.PackageManager
import android.os.Build
import android.os.StatFs
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Reports real Android device, SDK, ABI, package-install capability, and storage
 * metrics without requesting privileged or broad-storage permissions.
 */
@CapacitorPlugin(name = "ReaCapabilities")
class ReaCapabilitiesPlugin : Plugin() {

    private fun isPackageVisible(pkg: String): Boolean {
        return try {
            val pm = context.packageManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(pkg, 0)
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    @PluginMethod
    fun getCapabilitySnapshot(call: PluginCall) {
        try {
            val ctx = context
            val pm = ctx.packageManager
            val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(ctx.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(ctx.packageName, 0)
            }

            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.versionCode.toLong()
            }

            val abis = JSArray()
            Build.SUPPORTED_ABIS.forEach { abis.put(it) }

            val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                pm.canRequestPackageInstalls()
            } else {
                true
            }

            val stat = StatFs(ctx.filesDir.absolutePath)
            val availableBytes = stat.availableBlocksLong * stat.blockSizeLong
            val totalBytes = stat.blockCountLong * stat.blockSizeLong

            // Only ReaCapabilities is verified by this call; callers must probe each plugin independently.
            val verifiedSelf = JSArray().apply {
                put("ReaCapabilities")
            }
            val expectedPlugins = JSArray().apply {
                put("ReaCapabilities")
                put("ReaDocumentPicker")
                put("ReaWorkspace")
                put("ReaPackageInstaller")
                put("ReaInstalledApps")
                put("ReaDiagnostics")
                put("ReaShizuku")
            }
            val optionalLocalExecutionPlugins = JSArray().apply {
                put("ReaShizuku")
                put("ReaScreenCapture")
            }

            val result = JSObject().apply {
                put("protocolVersion", 1)
                put("pluginId", "ReaCapabilities")
                put("pluginVersion", "1.2.0")
                put("activeEngine", "NATIVE_ANDROID_HOST")
                put("platform", "android")
                put("manufacturer", Build.MANUFACTURER)
                put("model", Build.MODEL)
                put("sdkInt", Build.VERSION.SDK_INT)
                put("release", Build.VERSION.RELEASE ?: "unknown")
                put("supportedAbis", abis)
                put("appPackage", ctx.packageName)
                put("appVersionName", pkgInfo.versionName ?: "unknown")
                put("appVersionCode", versionCode)
                put("canRequestPackageInstalls", canInstall)
                put("internalAvailableBytes", availableBytes)
                put("internalTotalBytes", totalBytes)
                put("registeredPlugins", verifiedSelf)
                put("expectedPlugins", expectedPlugins)
                put("optionalLocalExecutionPlugins", optionalLocalExecutionPlugins)
                put("shizukuAppInstalled", isPackageVisible(SHIZUKU_PACKAGE))
                put("supportsLocalExecutionContracts", true)
                put("rootRequired", false)
                put("evidenceType", "OBSERVED_DEVICE")
            }
            call.resolve(result)
        } catch (err: Exception) {
            call.reject("CAPABILITY_HANDSHAKE_FAILED: ${err.javaClass.simpleName}", "BRIDGE_UNAVAILABLE")
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("getCapabilitySnapshot")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaCapabilities")
                    put("pluginVersion", "1.2.0")
                    put("contractVersion", 1)
                    put("state", "READY")
                    put("safeMessage", "Host capability metadata plugin is callable. Other plugins are probed independently.")
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("ReaCapabilities health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    companion object {
        private const val SHIZUKU_PACKAGE = "moe.shizuku.privileged.api"
    }
}
