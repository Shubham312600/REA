package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.StatFs
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/**
 * Exports a redacted native Android device, thermal, battery, storage, and
 * REA self-process health snapshot for local execution and diagnostic bundles.
 *
 * Security invariants:
 * - Reads only public device telemetry and REA's own process/app-private directories.
 * - Does NOT read system logcat, other apps' memory, or privileged settings.
 * - Bounds recursive directory sizing to MAX_DIR_WALK_ENTRIES so calls stay fast and deterministic.
 * - Zero shell execution, zero process spawning, zero forbidden permissions.
 */
@CapacitorPlugin(name = "ReaDiagnostics")
class ReaDiagnosticsPlugin : Plugin() {

    companion object {
        private const val PLUGIN_ID = "ReaDiagnostics"
        private const val PLUGIN_VERSION = "1.2.0"
        private const val MAX_DIR_WALK_ENTRIES = 1_000
        private const val MAX_STATUS_LINES = 80
    }

    @PluginMethod
    fun getNativeDiagnosticsSnapshot(call: PluginCall) {
        try {
            call.resolve(buildResourceSnapshot())
        } catch (err: Exception) {
            call.reject("Native diagnostics snapshot failed: ${err.javaClass.simpleName}", "INTERNAL")
        }
    }

    @PluginMethod
    fun getResourcePolicySnapshot(call: PluginCall) {
        try {
            val snap = buildResourceSnapshot()
            call.resolve(
                snap.apply {
                    put("pluginId", PLUGIN_ID)
                    put("pluginVersion", PLUGIN_VERSION)
                },
            )
        } catch (err: Exception) {
            call.reject("Resource policy snapshot failed: ${err.javaClass.simpleName}", "INTERNAL")
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("getNativeDiagnosticsSnapshot")
                put("getResourcePolicySnapshot")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", PLUGIN_ID)
                    put("pluginVersion", PLUGIN_VERSION)
                    put("contractVersion", 1)
                    put("state", "READY")
                    put("safeMessage", "Safe device, thermal, battery, storage, and self-process memory diagnostics available (no secrets or system logcat collected).")
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("ReaDiagnostics health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    private fun buildResourceSnapshot(): JSObject {
        val ctx = context
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memInfo = ActivityManager.MemoryInfo()
        am?.getMemoryInfo(memInfo)

        val stat = StatFs(ctx.filesDir.absolutePath)
        val freeInternalBytes = stat.availableBlocksLong * stat.blockSizeLong
        val totalInternalBytes = stat.blockCountLong * stat.blockSizeLong

        val runtime = Runtime.getRuntime()
        val jvmUsedBytes = (runtime.totalMemory() - runtime.freeMemory()).coerceAtLeast(0L)

        val pssBytes = readSelfProcessPssBytes()
        val rssBytes = readSelfProcessRssBytes()
        val thermal = readThermalStatus(ctx)
        val battery = readBatteryState(ctx)

        val stagingBytes = measureAppPrivateDirBytes(ctx, "rea_staging").first +
            measureAppPrivateDirBytes(ctx, "staging").first
        val captureBytes = measureAppPrivateDirBytes(ctx, "rea_captures").first
        val workspaceBytes = measureAppPrivateDirBytes(ctx, "workspace").first

        return JSObject().apply {
            put("sdkInt", Build.VERSION.SDK_INT)
            put("androidRelease", Build.VERSION.RELEASE ?: "unknown")
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("primaryAbi", Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown")

            // Device & self-process memory
            put("deviceTotalMemBytes", memInfo.totalMem)
            put("deviceAvailableMemBytes", memInfo.availMem)
            put("deviceMemThresholdBytes", memInfo.threshold)
            put("deviceLowMemory", memInfo.lowMemory)
            put("appJvmHeapUsedBytes", jvmUsedBytes)
            put("appJvmHeapMaxBytes", runtime.maxMemory())
            put("appProcessPssBytes", pssBytes ?: JSObject.NULL)
            put("appProcessRssBytes", rssBytes ?: JSObject.NULL)

            // Storage & app-private artifacts
            put("freeInternalStorageBytes", freeInternalBytes)
            put("totalInternalStorageBytes", totalInternalBytes)
            put("stagingBytes", stagingBytes)
            put("captureBytes", captureBytes)
            put("workspaceBytes", workspaceBytes)

            // Thermal (API 29+)
            put("thermalStatusCode", thermal.code ?: JSObject.NULL)
            put("thermalStatusLabel", thermal.label)

            // Battery (passive sticky broadcast, zero permissions required)
            put("batteryPercent", battery.percent ?: JSObject.NULL)
            put("batteryCharging", battery.charging ?: JSObject.NULL)
            put("batteryTemperatureCelsius", battery.temperatureCelsius ?: JSObject.NULL)

            put("capturedAtEpochMs", System.currentTimeMillis())
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    private fun readSelfProcessPssBytes(): Long? {
        return try {
            val info = Debug.MemoryInfo()
            Debug.getMemoryInfo(info)
            val totalPssKb = info.totalPss.toLong()
            if (totalPssKb > 0L) totalPssKb * 1024L else null
        } catch (_: Throwable) {
            null
        }
    }

    private fun readSelfProcessRssBytes(): Long? {
        return try {
            val statusFile = File("/proc/self/status")
            if (!statusFile.canRead()) return null
            statusFile.bufferedReader().useLines { lines ->
                var seen = 0
                for (line in lines) {
                    if (++seen > MAX_STATUS_LINES) break
                    if (line.startsWith("VmRSS:")) {
                        val parts = line.trim().split(Regex("\\s+"))
                        val kb = parts.getOrNull(1)?.toLongOrNull()
                        if (kb != null && kb >= 0L) return kb * 1024L
                        return null
                    }
                }
                null
            }
        } catch (_: Throwable) {
            null
        }
    }

    private data class ThermalReading(val code: Int?, val label: String)

    private fun readThermalStatus(ctx: Context): ThermalReading {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return ThermalReading(null, "UNKNOWN")
        }
        return try {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                ?: return ThermalReading(null, "UNKNOWN")
            val code = pm.currentThermalStatus
            val label = when (code) {
                PowerManager.THERMAL_STATUS_NONE -> "NONE"
                PowerManager.THERMAL_STATUS_LIGHT -> "LIGHT"
                PowerManager.THERMAL_STATUS_MODERATE -> "MODERATE"
                PowerManager.THERMAL_STATUS_SEVERE -> "SEVERE"
                PowerManager.THERMAL_STATUS_CRITICAL -> "CRITICAL"
                PowerManager.THERMAL_STATUS_EMERGENCY -> "EMERGENCY"
                PowerManager.THERMAL_STATUS_SHUTDOWN -> "SHUTDOWN"
                else -> "UNKNOWN"
            }
            ThermalReading(code, label)
        } catch (_: Throwable) {
            ThermalReading(null, "UNKNOWN")
        }
    }

    private data class BatteryReading(
        val percent: Int?,
        val charging: Boolean?,
        val temperatureCelsius: Double?,
    )

    private fun readBatteryState(ctx: Context): BatteryReading {
        return try {
            val intent = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                ?: return BatteryReading(null, null, null)
            val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            val percent = if (level >= 0 && scale > 0) {
                ((level.toDouble() / scale.toDouble()) * 100.0).toInt().coerceIn(0, 100)
            } else {
                null
            }
            val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            val charging = if (status >= 0) {
                status == BatteryManager.BATTERY_STATUS_CHARGING ||
                    status == BatteryManager.BATTERY_STATUS_FULL
            } else {
                null
            }
            val tempTenths = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
            val tempC = if (tempTenths != Int.MIN_VALUE && tempTenths > -500 && tempTenths < 1500) {
                tempTenths / 10.0
            } else {
                null
            }
            BatteryReading(percent, charging, tempC)
        } catch (_: Throwable) {
            BatteryReading(null, null, null)
        }
    }

    private fun measureAppPrivateDirBytes(ctx: Context, childName: String): Pair<Long, Boolean> {
        return try {
            val root = File(ctx.filesDir, childName)
            if (!root.exists()) return Pair(0L, false)
            val canonicalBase = ctx.filesDir.canonicalPath + File.separator
            if (!root.canonicalPath.startsWith(canonicalBase)) return Pair(0L, false)

            var total = 0L
            var visited = 0
            var truncated = false
            val stack = ArrayDeque<File>()
            stack.addLast(root)
            while (stack.isNotEmpty()) {
                val current = stack.removeLast()
                if (++visited > MAX_DIR_WALK_ENTRIES) {
                    truncated = true
                    break
                }
                if (current.isFile) {
                    total += current.length().coerceAtLeast(0L)
                } else if (current.isDirectory) {
                    val children = current.listFiles() ?: continue
                    for (child in children) {
                        if (child.canonicalPath.startsWith(canonicalBase)) {
                            stack.addLast(child)
                        }
                    }
                }
            }
            Pair(total, truncated)
        } catch (_: Throwable) {
            Pair(0L, false)
        }
    }
}
