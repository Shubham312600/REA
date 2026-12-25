package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.StatFs
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Exports a redacted native Android device & REA process health snapshot for
 * local diagnostic bundles. Does NOT read system logcat or other apps' memory.
 */
@CapacitorPlugin(name = "ReaDiagnostics")
class ReaDiagnosticsPlugin : Plugin() {

    @PluginMethod
    fun getNativeDiagnosticsSnapshot(call: PluginCall) {
        try {
            val ctx = context
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            am?.getMemoryInfo(memInfo)

            val stat = StatFs(ctx.filesDir.absolutePath)
            val freeInternalBytes = stat.availableBlocksLong * stat.blockSizeLong

            val runtime = Runtime.getRuntime()
            val jvmUsedBytes = runtime.totalMemory() - runtime.freeMemory()

            call.resolve(
                JSObject().apply {
                    put("sdkInt", Build.VERSION.SDK_INT)
                    put("androidRelease", Build.VERSION.RELEASE ?: "unknown")
                    put("manufacturer", Build.MANUFACTURER)
                    put("model", Build.MODEL)
                    put("primaryAbi", Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown")
                    put("deviceAvailableMemBytes", memInfo.availMem)
                    put("deviceLowMemory", memInfo.lowMemory)
                    put("appJvmHeapUsedBytes", jvmUsedBytes)
                    put("appJvmHeapMaxBytes", runtime.maxMemory())
                    put("freeInternalStorageBytes", freeInternalBytes)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("Native diagnostics snapshot failed: ${err.javaClass.simpleName}", "INTERNAL")
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = com.getcapacitor.JSArray().apply {
                put("getNativeDiagnosticsSnapshot")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaDiagnostics")
                    put("pluginVersion", "1.1.0")
                    put("contractVersion", 1)
                    put("state", "READY")
                    put("safeMessage", "Safe device and JVM memory diagnostics available (no secrets or system logcat collected).")
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("ReaDiagnostics health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }
}
