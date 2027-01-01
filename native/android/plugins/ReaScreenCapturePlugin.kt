package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Build
import androidx.activity.result.ActivityResult
import com.aistudio.apkinspector.vkmqtr.services.ReaScreenCaptureService
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.atomic.AtomicBoolean

/**
 * User-consented MediaProjection screen capture Capacitor plugin for REA Local Android Execution.
 *
 * Security invariants:
 * - Always invokes the system MediaProjection consent dialog per session; never caches tokens.
 * - Starts ReaScreenCaptureService with foregroundServiceType="mediaProjection" (API 29+).
 * - Enforces strict sessionId allowlist and canonical app-private directory containment.
 * - Stops active captures and clears pending consent calls immediately on handleOnDestroy().
 * - Zero shell execution, zero process spawning, zero FLAG_SECURE bypass, zero forbidden permissions.
 */
@CapacitorPlugin(name = "ReaScreenCapture")
class ReaScreenCapturePlugin : Plugin() {

    companion object {
        private const val PLUGIN_ID = "ReaScreenCapture"
        private const val PLUGIN_VERSION = "1.0.0"
    }

    private val consentInFlight = AtomicBoolean(false)
    @Volatile private var pendingSessionId: String? = null

    override fun handleOnDestroy() {
        consentInFlight.set(false)
        pendingSessionId = null
        ReaScreenCaptureService.getActiveInstance()?.stopCaptureInternal("PLUGIN_DESTROYED")
        super.handleOnDestroy()
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("checkHealth")
                put("getCaptureStatus")
                put("requestCaptureConsent")
                put("captureScreenshot")
                put("stopCapture")
                put("cleanupSessionCaptures")
            }
            call.resolve(
                JSObject().apply {
                    put("ok", true)
                    put("pluginId", PLUGIN_ID)
                    put("pluginVersion", PLUGIN_VERSION)
                    put("contractVersion", 1)
                    put("state", "READY")
                    put("safeMessage", "Native MediaProjection screen capture plugin is callable.")
                    put("supportedOperations", supported)
                    put("supportedMethods", supported)
                    put("androidSdk", Build.VERSION.SDK_INT)
                    put("foregroundServiceTypeSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("SCREEN_CAPTURE_HEALTH_FAILED: ${err.javaClass.simpleName}", "BRIDGE_UNAVAILABLE")
        }
    }

    @PluginMethod
    fun getCaptureStatus(call: PluginCall) {
        val active = ReaScreenCaptureService.getActiveInstance()
        if (active != null) {
            call.resolve(active.getStatusSnapshot())
            return
        }
        call.resolve(
            JSObject().apply {
                put("active", false)
                put("sessionId", JSObject.NULL)
                put("width", 0)
                put("height", 0)
                put("elapsedMs", 0L)
                put("capturedBytes", 0L)
                put("screenshotCount", 0)
                put("maxDurationMs", ReaScreenCaptureService.MAX_CAPTURE_DURATION_MS)
                put("maxSessionBytes", ReaScreenCaptureService.MAX_SESSION_CAPTURE_BYTES)
                put("maxSingleScreenshotBytes", ReaScreenCaptureService.MAX_SINGLE_SCREENSHOT_BYTES)
                put("maxFps", ReaScreenCaptureService.MAX_CAPTURE_FPS)
                put("lastStopReason", "IDLE")
                put("foregroundServiceTypeSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                put("androidSdk", Build.VERSION.SDK_INT)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun requestCaptureConsent(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val userConfirmed = call.getBoolean("userConfirmed", false) ?: false
        if (!userConfirmed) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "CONSENT_REQUIRED")
                    put("safeMessage", "Explicit user confirmation is required before requesting screen capture.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        if (!ReaScreenCaptureService.SESSION_ID_RE.matches(sessionId)) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "INVALID_SESSION_ID")
                    put("safeMessage", "Capture sessionId contains invalid characters or exceeds 64 chars.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        if (!consentInFlight.compareAndSet(false, true)) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "CONSENT_IN_FLIGHT")
                    put("safeMessage", "Another screen capture consent dialog is already active.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }

        try {
            val mpm = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
            if (mpm == null) {
                consentInFlight.set(false)
                call.resolve(
                    JSObject().apply {
                        put("ok", false)
                        put("reasonCode", "UNSUPPORTED_ON_DEVICE")
                        put("safeMessage", "MediaProjection is unavailable on this device.")
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
                return
            }
            pendingSessionId = sessionId
            val captureIntent = mpm.createScreenCaptureIntent()
            startActivityForResult(call, captureIntent, "handleCaptureConsentResult")
        } catch (_: Throwable) {
            consentInFlight.set(false)
            pendingSessionId = null
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "UNAVAILABLE")
                    put("safeMessage", "Unable to launch system screen capture consent dialog.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        }
    }

    @ActivityCallback
    private fun handleCaptureConsentResult(call: PluginCall?, result: ActivityResult) {
        consentInFlight.set(false)
        val sessionId = pendingSessionId
        pendingSessionId = null

        if (call == null) return
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null || sessionId.isNullOrBlank()) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("granted", false)
                    put("reasonCode", "CONSENT_REQUIRED")
                    put("safeMessage", "Screen capture consent was declined or cancelled by the user.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }

        try {
            val serviceIntent = Intent(context, ReaScreenCaptureService::class.java).apply {
                action = ReaScreenCaptureService.ACTION_START_CAPTURE
                putExtra(ReaScreenCaptureService.EXTRA_SESSION_ID, sessionId)
                putExtra(ReaScreenCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(ReaScreenCaptureService.EXTRA_RESULT_DATA, data)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent)
            } else {
                context.startService(serviceIntent)
            }
            call.resolve(
                JSObject().apply {
                    put("ok", true)
                    put("granted", true)
                    put("sessionId", sessionId)
                    put("reasonCode", "OK")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (_: Throwable) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("granted", false)
                    put("reasonCode", "START_FAILED")
                    put("safeMessage", "Failed to start MediaProjection foreground service.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        }
    }

    @PluginMethod
    fun captureScreenshot(call: PluginCall) {
        val active = ReaScreenCaptureService.getActiveInstance()
        if (active == null) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "CONSENT_REQUIRED")
                    put("safeMessage", "Start a user-consented capture session before taking a screenshot.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        call.resolve(active.captureScreenshotPng())
    }

    @PluginMethod
    fun stopCapture(call: PluginCall) {
        val active = ReaScreenCaptureService.getActiveInstance()
        if (active == null) {
            call.resolve(
                JSObject().apply {
                    put("ok", true)
                    put("stopped", false)
                    put("reasonCode", "OK")
                    put("safeMessage", "No active screen capture session to stop.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        val summary = active.getStatusSnapshot()
        active.stopCaptureInternal("USER_STOPPED")
        summary.put("ok", true)
        summary.put("stopped", true)
        summary.put("active", false)
        summary.put("lastStopReason", "USER_STOPPED")
        call.resolve(summary)
    }

    @PluginMethod
    fun cleanupSessionCaptures(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        if (!ReaScreenCaptureService.SESSION_ID_RE.matches(sessionId)) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "INVALID_SESSION_ID")
                    put("safeMessage", "Capture sessionId is invalid.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        val cleaned = ReaScreenCaptureService.cleanupSessionDirectory(context, sessionId)
        call.resolve(
            JSObject().apply {
                put("ok", cleaned)
                put("sessionId", sessionId)
                put("reasonCode", if (cleaned) "OK" else "CLEANUP_FAILED")
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }
}
