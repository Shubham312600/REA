package com.example.actualpreview

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.IntentCompat
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import java.io.File
import java.io.FileOutputStream

sealed interface MediaProjectionCaptureEvent {
    val projectId: String

    data class Captured(
        override val projectId: String,
        val outputFilePath: String,
        val widthPx: Int,
        val heightPx: Int,
    ) : MediaProjectionCaptureEvent

    data class Failed(
        override val projectId: String,
        val reason: String,
    ) : MediaProjectionCaptureEvent
}

object MediaProjectionCaptureBus {
    private val _events = MutableSharedFlow<MediaProjectionCaptureEvent>(extraBufferCapacity = 8)
    val events: SharedFlow<MediaProjectionCaptureEvent> = _events.asSharedFlow()

    fun emit(event: MediaProjectionCaptureEvent) {
        _events.tryEmit(event)
    }
}

/**
 * Short-lived foreground service (foregroundServiceType="mediaProjection") that captures
 * a single user-consented screen frame into an app-private PNG file and immediately tears
 * down the VirtualDisplay, ImageReader, and MediaProjection session.
 */
class MediaProjectionCaptureService : Service() {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var capturedOnce = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        val projectId = intent.getStringExtra(EXTRA_PROJECT_ID).orEmpty()
        val outputPath = intent.getStringExtra(EXTRA_OUTPUT_PATH).orEmpty()
        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
        val resultData = IntentCompat.getParcelableExtra(intent, EXTRA_RESULT_DATA, Intent::class.java)
        val widthPx = intent.getIntExtra(EXTRA_WIDTH_PX, 720).coerceIn(240, 2160)
        val heightPx = intent.getIntExtra(EXTRA_HEIGHT_PX, 1280).coerceIn(320, 3840)
        val densityDpi = intent.getIntExtra(EXTRA_DENSITY_DPI, 320).coerceIn(120, 640)

        ensureNotificationChannel()
        val notification = buildCaptureNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        if (resultCode != Activity.RESULT_OK || resultData == null || projectId.isBlank() || outputPath.isBlank()) {
            MediaProjectionCaptureBus.emit(
                MediaProjectionCaptureEvent.Failed(
                    projectId = projectId,
                    reason = "Screen capture permission was not granted.",
                ),
            )
            cleanupAndStop()
            return START_NOT_STICKY
        }

        startSingleFrameCapture(
            projectId = projectId,
            outputPath = outputPath,
            resultCode = resultCode,
            resultData = resultData,
            widthPx = widthPx,
            heightPx = heightPx,
            densityDpi = densityDpi,
        )

        return START_NOT_STICKY
    }

    private fun startSingleFrameCapture(
        projectId: String,
        outputPath: String,
        resultCode: Int,
        resultData: Intent,
        widthPx: Int,
        heightPx: Int,
        densityDpi: Int,
    ) {
        try {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = mgr.getMediaProjection(resultCode, resultData)
            if (projection == null) {
                MediaProjectionCaptureBus.emit(
                    MediaProjectionCaptureEvent.Failed(projectId, "MediaProjection session unavailable."),
                )
                cleanupAndStop()
                return
            }
            mediaProjection = projection
            projection.registerCallback(
                object : MediaProjection.Callback() {
                    override fun onStop() {
                        cleanupAndStop()
                    }
                },
                mainHandler,
            )

            val reader = ImageReader.newInstance(widthPx, heightPx, PixelFormat.RGBA_8888, 2)
            imageReader = reader
            reader.setOnImageAvailableListener({ r ->
                if (capturedOnce) return@setOnImageAvailableListener
                val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                capturedOnce = true
                try {
                    val plane = image.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * widthPx
                    val rawBitmap = Bitmap.createBitmap(
                        widthPx + rowPadding / pixelStride,
                        heightPx,
                        Bitmap.Config.ARGB_8888,
                    )
                    rawBitmap.copyPixelsFromBuffer(buffer)
                    val cropped = Bitmap.createBitmap(rawBitmap, 0, 0, widthPx, heightPx)
                    if (rawBitmap !== cropped) rawBitmap.recycle()

                    val outFile = File(outputPath).apply { parentFile?.mkdirs() }
                    FileOutputStream(outFile).use { fos ->
                        cropped.compress(Bitmap.CompressFormat.PNG, 95, fos)
                    }
                    cropped.recycle()
                    MediaProjectionCaptureBus.emit(
                        MediaProjectionCaptureEvent.Captured(
                            projectId = projectId,
                            outputFilePath = outFile.absolutePath,
                            widthPx = widthPx,
                            heightPx = heightPx,
                        ),
                    )
                } catch (t: Throwable) {
                    MediaProjectionCaptureBus.emit(
                        MediaProjectionCaptureEvent.Failed(
                            projectId = projectId,
                            reason = "Failed to save captured frame: ${t.message ?: t.javaClass.simpleName}",
                        ),
                    )
                } finally {
                    image.close()
                    cleanupAndStop()
                }
            }, mainHandler)

            virtualDisplay = projection.createVirtualDisplay(
                "ApkInspectorCapture",
                widthPx,
                heightPx,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                mainHandler,
            )

            // Safety timeout if no frame arrives
            mainHandler.postDelayed({
                if (!capturedOnce) {
                    MediaProjectionCaptureBus.emit(
                        MediaProjectionCaptureEvent.Failed(
                            projectId = projectId,
                            reason = "Timed out waiting for a screen capture frame.",
                        ),
                    )
                    cleanupAndStop()
                }
            }, 4_000L)
        } catch (t: Throwable) {
            MediaProjectionCaptureBus.emit(
                MediaProjectionCaptureEvent.Failed(
                    projectId = projectId,
                    reason = "MediaProjection capture failed: ${t.message ?: t.javaClass.simpleName}",
                ),
            )
            cleanupAndStop()
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Screen Capture",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Active only while capturing a single user-consented preview screenshot."
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildCaptureNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("APK Inspector Studio")
            .setContentText("Capturing user-consented preview screenshot…")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun cleanupAndStop() {
        runCatching { virtualDisplay?.release() }
        runCatching { imageReader?.close() }
        runCatching { mediaProjection?.stop() }
        virtualDisplay = null
        imageReader = null
        mediaProjection = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    override fun onDestroy() {
        runCatching { mainHandler.removeCallbacksAndMessages(null) }
        runCatching { virtualDisplay?.release() }
        runCatching { imageReader?.close() }
        runCatching { mediaProjection?.stop() }
        super.onDestroy()
    }

    companion object {
        const val CHANNEL_ID = "actual_preview_capture"
        const val NOTIFICATION_ID = 8042
        const val EXTRA_PROJECT_ID = "extra_capture_project_id"
        const val EXTRA_OUTPUT_PATH = "extra_capture_output_path"
        const val EXTRA_RESULT_CODE = "extra_capture_result_code"
        const val EXTRA_RESULT_DATA = "extra_capture_result_data"
        const val EXTRA_WIDTH_PX = "extra_capture_width_px"
        const val EXTRA_HEIGHT_PX = "extra_capture_height_px"
        const val EXTRA_DENSITY_DPI = "extra_capture_density_dpi"
    }
}
