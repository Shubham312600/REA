package com.aistudio.apkinspector.vkmqtr.services

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.drawable.Icon
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import com.getcapacitor.JSObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Dedicated foreground Service for user-consented MediaProjection screen capture.
 *
 * Security invariants:
 * - Started strictly after explicit OS MediaProjection consent dialog returns RESULT_OK.
 * - Uses foregroundServiceType="mediaProjection" (API 29+) and persistent notification with Stop action.
 * - Registers MediaProjection.Callback BEFORE createVirtualDisplay (required on Android 14+ / API 34+).
 * - Never persists, logs, or reuses MediaProjection tokens across sessions.
 * - Enforces hard bounds on duration (3 min), single screenshot (12 MB), session total (50 MB), and size (1280x2560).
 * - Writes exclusively under app-private filesDir/rea_captures/<validatedSessionId>/ with canonical containment.
 * - Releases all projection, VirtualDisplay, ImageReader, and background thread resources on stop, revoke, or destroy.
 */
class ReaScreenCaptureService : Service() {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var handlerThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    private val captureActive = AtomicBoolean(false)
    private val captureStartMs = AtomicLong(0L)
    private val capturedBytes = AtomicLong(0L)
    private val screenshotCount = AtomicInteger(0)
    @Volatile private var activeSessionId: String? = null
    @Volatile private var activeWidth: Int = 0
    @Volatile private var activeHeight: Int = 0
    @Volatile private var activeDensityDpi: Int = DisplayMetrics.DENSITY_DEFAULT
    @Volatile private var lastStopReason: String = "IDLE"

    private val autoStopRunnable = Runnable {
        stopCaptureInternal("MAX_DURATION_REACHED")
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stopCaptureInternal("PROJECTION_REVOKED")
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instanceRef = WeakReference(this)
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ACTION_START_CAPTURE
        if (action == ACTION_STOP_CAPTURE) {
            stopCaptureInternal("USER_STOPPED")
            return START_NOT_STICKY
        }

        val sessionId = intent?.getStringExtra(EXTRA_SESSION_ID)?.trim().orEmpty()
        if (!SESSION_ID_RE.matches(sessionId)) {
            lastStopReason = "INVALID_SESSION_ID"
            stopSelf()
            return START_NOT_STICKY
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            lastStopReason = "CONSENT_REQUIRED"
            stopSelf()
            return START_NOT_STICKY
        }

        // Stop any existing session before starting a fresh one (single-session invariant).
        if (captureActive.get()) {
            releaseMediaResources()
        }

        try {
            val notification = buildOngoingNotification(sessionId)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }

            val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
                ?: throw IllegalStateException("MediaProjectionManager unavailable")

            val projection = mpm.getMediaProjection(resultCode, resultData)
                ?: throw IllegalStateException("Failed to obtain MediaProjection from OS consent result")

            val thread = HandlerThread("ReaScreenCapture").apply { start() }
            val handler = Handler(thread.looper)
            handlerThread = thread
            captureHandler = handler

            // Required on Android 14+ (API 34+) BEFORE createVirtualDisplay.
            projection.registerCallback(projectionCallback, handler)

            val dims = computeBoundedDimensions()
            val reader = ImageReader.newInstance(dims.width, dims.height, PixelFormat.RGBA_8888, 2)
            val display = projection.createVirtualDisplay(
                VIRTUAL_DISPLAY_NAME,
                dims.width,
                dims.height,
                dims.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                handler,
            )

            mediaProjection = projection
            imageReader = reader
            virtualDisplay = display
            activeSessionId = sessionId
            activeWidth = dims.width
            activeHeight = dims.height
            activeDensityDpi = dims.densityDpi
            capturedBytes.set(0L)
            screenshotCount.set(0)
            captureStartMs.set(System.currentTimeMillis())
            lastStopReason = "ACTIVE"
            captureActive.set(true)

            mainHandler.removeCallbacks(autoStopRunnable)
            mainHandler.postDelayed(autoStopRunnable, MAX_CAPTURE_DURATION_MS)
        } catch (_: Throwable) {
            stopCaptureInternal("START_FAILED")
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopCaptureInternal("SERVICE_DESTROYED")
        if (instanceRef?.get() === this) {
            instanceRef = null
        }
        super.onDestroy()
    }

    fun captureScreenshotPng(): JSObject {
        val sessionId = activeSessionId
        if (!captureActive.get() || sessionId.isNullOrBlank()) {
            return errorResponse("CONSENT_REQUIRED", "No active screen capture session.")
        }
        val elapsedMs = System.currentTimeMillis() - captureStartMs.get()
        if (elapsedMs >= MAX_CAPTURE_DURATION_MS) {
            stopCaptureInternal("MAX_DURATION_REACHED")
            return errorResponse("RESOURCE_LIMIT_EXCEEDED", "Screen capture reached the 3-minute safety limit.")
        }
        if (capturedBytes.get() >= MAX_SESSION_CAPTURE_BYTES) {
            stopCaptureInternal("MAX_BYTES_REACHED")
            return errorResponse("RESOURCE_LIMIT_EXCEEDED", "Screen capture reached the 50 MB session limit.")
        }

        val reader = imageReader ?: return errorResponse("UNAVAILABLE", "Capture surface is unavailable.")
        val image: Image = try {
            reader.acquireLatestImage()
        } catch (_: Throwable) {
            null
        } ?: return errorResponse("TEMPORARILY_UNAVAILABLE", "No fresh display frame is currently available.")

        var bitmap: Bitmap? = null
        var cropped: Bitmap? = null
        return try {
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val width = image.width
            val height = image.height
            val rowPadding = rowStride - pixelStride * width
            val bitmapWidth = width + (if (pixelStride > 0) rowPadding / pixelStride else 0)

            bitmap = Bitmap.createBitmap(bitmapWidth, height, Bitmap.Config.ARGB_8888)
            bitmap.copyPixelsFromBuffer(buffer)
            cropped = if (bitmapWidth != width) {
                Bitmap.createBitmap(bitmap, 0, 0, width, height)
            } else {
                bitmap
            }

            val baos = ByteArrayOutputStream()
            val encoded = cropped.compress(Bitmap.CompressFormat.PNG, 100, baos)
            if (!encoded) {
                return errorResponse("CAPTURE_FAILED", "Failed to encode screenshot as PNG.")
            }
            val bytes = baos.toByteArray()
            if (bytes.isEmpty() || bytes.size > MAX_SINGLE_SCREENSHOT_BYTES) {
                return errorResponse(
                    "RESOURCE_LIMIT_EXCEEDED",
                    "Screenshot exceeds the 12 MB single-frame safety cap.",
                )
            }
            val nextTotal = capturedBytes.get() + bytes.size.toLong()
            if (nextTotal > MAX_SESSION_CAPTURE_BYTES) {
                stopCaptureInternal("MAX_BYTES_REACHED")
                return errorResponse(
                    "RESOURCE_LIMIT_EXCEEDED",
                    "Saving this screenshot would exceed the 50 MB session capture limit.",
                )
            }

            val sessionDir = resolveSafeSessionDir(applicationContext, sessionId)
                ?: return errorResponse("INVALID_PATH", "Capture session directory failed path validation.")
            if (!sessionDir.exists()) sessionDir.mkdirs()
            val seq = screenshotCount.incrementAndGet()
            val outFile = File(sessionDir, "frame_${seq.toString().padStart(4, '0')}.png")
            val canonicalRoot = sessionDir.canonicalPath + File.separator
            if (!outFile.canonicalPath.startsWith(canonicalRoot)) {
                return errorResponse("INVALID_PATH", "Capture output path escaped app-private session directory.")
            }
            FileOutputStream(outFile).use { fos ->
                fos.write(bytes)
                fos.flush()
            }

            capturedBytes.set(nextTotal)
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            val sha256 = digest.joinToString("") { "%02x".format(it) }

            JSObject().apply {
                put("ok", true)
                put("sessionId", sessionId)
                put("fileName", outFile.name)
                put("relativePath", "rea_captures/$sessionId/${outFile.name}")
                put("byteSize", bytes.size)
                put("sessionTotalBytes", nextTotal)
                put("width", width)
                put("height", height)
                put("sha256", sha256)
                put("mimeType", "image/png")
                put("capturedAtEpochMs", System.currentTimeMillis())
                put("evidenceType", "OBSERVED_DEVICE")
            }
        } catch (_: Throwable) {
            errorResponse("CAPTURE_FAILED", "Screenshot capture failed safely without exposing screen content.")
        } finally {
            if (cropped != null && cropped !== bitmap) {
                cropped.recycle()
            }
            bitmap?.recycle()
            try {
                image.close()
            } catch (_: Throwable) {
                // Already closed.
            }
        }
    }

    fun getStatusSnapshot(): JSObject {
        val active = captureActive.get()
        val elapsedMs = if (active && captureStartMs.get() > 0L) {
            (System.currentTimeMillis() - captureStartMs.get()).coerceAtLeast(0L)
        } else {
            0L
        }
        return JSObject().apply {
            put("active", active)
            put("sessionId", activeSessionId ?: JSObject.NULL)
            put("width", activeWidth)
            put("height", activeHeight)
            put("elapsedMs", elapsedMs)
            put("capturedBytes", capturedBytes.get())
            put("screenshotCount", screenshotCount.get())
            put("maxDurationMs", MAX_CAPTURE_DURATION_MS)
            put("maxSessionBytes", MAX_SESSION_CAPTURE_BYTES)
            put("maxSingleScreenshotBytes", MAX_SINGLE_SCREENSHOT_BYTES)
            put("maxFps", MAX_CAPTURE_FPS)
            put("lastStopReason", lastStopReason)
            put("foregroundServiceTypeSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            put("androidSdk", Build.VERSION.SDK_INT)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    fun stopCaptureInternal(reason: String) {
        mainHandler.removeCallbacks(autoStopRunnable)
        captureActive.set(false)
        lastStopReason = reason
        releaseMediaResources()
        activeSessionId = null
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Throwable) {
            // Ignore if never promoted to foreground.
        }
        stopSelf()
    }

    private fun releaseMediaResources() {
        try {
            virtualDisplay?.release()
        } catch (_: Throwable) {
            // Ignore cleanup failure.
        }
        virtualDisplay = null

        try {
            imageReader?.close()
        } catch (_: Throwable) {
            // Ignore cleanup failure.
        }
        imageReader = null

        val proj = mediaProjection
        mediaProjection = null
        if (proj != null) {
            try {
                proj.unregisterCallback(projectionCallback)
            } catch (_: Throwable) {
                // Ignore if already stopped.
            }
            try {
                proj.stop()
            } catch (_: Throwable) {
                // Ignore if already stopped.
            }
        }

        val thread = handlerThread
        handlerThread = null
        captureHandler = null
        if (thread != null) {
            try {
                thread.quitSafely()
            } catch (_: Throwable) {
                // Ignore cleanup failure.
            }
        }
    }

    private data class CaptureDimensions(val width: Int, val height: Int, val densityDpi: Int)

    private fun computeBoundedDimensions(): CaptureDimensions {
        val metrics = DisplayMetrics()
        val wm = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && wm != null) {
            val bounds = wm.currentWindowMetrics.bounds
            metrics.widthPixels = bounds.width()
            metrics.heightPixels = bounds.height()
            metrics.densityDpi = resources.displayMetrics.densityDpi
        } else {
            metrics.setTo(resources.displayMetrics)
        }

        var w = metrics.widthPixels.coerceAtLeast(320)
        var h = metrics.heightPixels.coerceAtLeast(320)
        val scaleW = if (w > MAX_CAPTURE_WIDTH) MAX_CAPTURE_WIDTH.toFloat() / w.toFloat() else 1f
        val scaleH = if (h > MAX_CAPTURE_HEIGHT) MAX_CAPTURE_HEIGHT.toFloat() / h.toFloat() else 1f
        val scale = minOf(scaleW, scaleH)
        w = (w * scale).toInt().coerceAtLeast(320)
        h = (h * scale).toInt().coerceAtLeast(320)
        // Ensure even dimensions for hardware compositor compatibility.
        if (w % 2 != 0) w -= 1
        if (h % 2 != 0) h -= 1
        return CaptureDimensions(w, h, metrics.densityDpi.coerceAtLeast(120))
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val existing = nm.getNotificationChannel(NOTIFICATION_CHANNEL_ID)
            if (existing == null) {
                val channel = NotificationChannel(
                    NOTIFICATION_CHANNEL_ID,
                    "REA Local Screen Capture",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Displayed while user-consented screen capture is active for local testing."
                    setShowBadge(false)
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun buildOngoingNotification(sessionId: String): Notification {
        val stopIntent = Intent(this, ReaScreenCaptureService::class.java).apply {
            action = ACTION_STOP_CAPTURE
        }
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val stopPendingIntent = PendingIntent.getService(this, 0, stopIntent, piFlags)

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("REA screen capture active")
            .setContentText("Session $sessionId • Tap Stop to end immediately")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(
                    null as Icon?,
                    "Stop",
                    stopPendingIntent,
                ).build(),
            )
            .build()
    }

    private fun errorResponse(reasonCode: String, safeMessage: String): JSObject {
        return JSObject().apply {
            put("ok", false)
            put("reasonCode", reasonCode)
            put("safeMessage", safeMessage)
            put("evidenceType", "OBSERVED_DEVICE")
        }
    }

    companion object {
        const val ACTION_START_CAPTURE = "com.aistudio.apkinspector.vkmqtr.action.START_CAPTURE"
        const val ACTION_STOP_CAPTURE = "com.aistudio.apkinspector.vkmqtr.action.STOP_CAPTURE"
        const val EXTRA_SESSION_ID = "rea_capture_session_id"
        const val EXTRA_RESULT_CODE = "rea_capture_result_code"
        const val EXTRA_RESULT_DATA = "rea_capture_result_data"

        const val NOTIFICATION_CHANNEL_ID = "rea_screen_capture"
        const val NOTIFICATION_ID = 4912
        const val VIRTUAL_DISPLAY_NAME = "ReaLocalCaptureDisplay"

        const val MAX_CAPTURE_DURATION_MS = 180_000L
        const val MAX_SINGLE_SCREENSHOT_BYTES = 12 * 1024 * 1024
        const val MAX_SESSION_CAPTURE_BYTES = 50 * 1024 * 1024
        const val MAX_CAPTURE_FPS = 10
        const val MAX_CAPTURE_WIDTH = 1280
        const val MAX_CAPTURE_HEIGHT = 2560

        val SESSION_ID_RE = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")

        @Volatile
        private var instanceRef: WeakReference<ReaScreenCaptureService>? = null

        fun getActiveInstance(): ReaScreenCaptureService? = instanceRef?.get()

        fun resolveSafeSessionDir(context: Context, sessionId: String): File? {
            if (!SESSION_ID_RE.matches(sessionId)) return null
            val baseDir = File(context.filesDir, "rea_captures")
            val targetDir = File(baseDir, sessionId)
            return try {
                val baseCanonical = baseDir.canonicalPath + File.separator
                if (targetDir.canonicalPath.startsWith(baseCanonical)) targetDir else null
            } catch (_: Throwable) {
                null
            }
        }

        fun cleanupSessionDirectory(context: Context, sessionId: String): Boolean {
            val dir = resolveSafeSessionDir(context, sessionId) ?: return false
            if (!dir.exists()) return true
            return try {
                dir.deleteRecursively()
            } catch (_: Throwable) {
                false
            }
        }
    }
}
