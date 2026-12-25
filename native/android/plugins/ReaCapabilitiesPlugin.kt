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

            val plugins = JSArray().apply {
                put("ReaCapabilities")
                put("ReaDocumentPicker")
                put("ReaWorkspace")
                put("ReaPackageInstaller")
                put("ReaInstalledApps")
                put("ReaDiagnostics")
            }

            val result = JSObject().apply {
                put("protocolVersion", 1)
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
                put("registeredPlugins", plugins)
                put("rootRequired", false)
                put("evidenceType", "OBSERVED_DEVICE")
            }
            call.resolve(result)
        } catch (err: Exception) {
            call.reject("CAPABILITY_HANDSHAKE_FAILED: ${err.javaClass.simpleName}", "BRIDGE_UNAVAILABLE")
        }
    }
}
