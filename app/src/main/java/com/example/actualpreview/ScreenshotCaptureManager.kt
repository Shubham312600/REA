package com.example.actualpreview

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.projection.MediaProjectionManager
import android.net.Uri
import androidx.core.content.ContextCompat
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

class ScreenshotCaptureManager(
    private val context: Context,
    private val storageManager: WorkspaceStorageManager,
    private val dispatchers: DispatcherProvider,
) {

    fun createMediaProjectionConsentIntent(): Intent {
        val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        return mgr.createScreenCaptureIntent()
    }

    suspend fun importFromPhotoPicker(
        projectId: ProjectId,
        uri: Uri,
        sessionStateAtCapture: String,
    ): AppResult<ActualPreviewScreenshotRecord> = withContext(dispatchers.io) {
        val dirResult = resolveScreenshotDirectory(projectId)
        if (dirResult is AppResult.Failure) return@withContext dirResult
        val screenshotsDir = (dirResult as AppResult.Success).value.apply { mkdirs() }

        val screenshotId = "shot_${UUID.randomUUID().toString().replace("-", "").take(12)}"
        val relativePath = "$SCREENSHOTS_REL_DIR/$screenshotId.png"
        val outFile = File(screenshotsDir, "$screenshotId.png")

        return@withContext try {
            val stream = context.contentResolver.openInputStream(uri)
                ?: return@withContext AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Selected image could not be opened.",
                        technicalDetail = "null_input_stream",
                    ),
                )
            val decoded = stream.use { input ->
                decodeBoundedBitmap(input.readBytes(), maxEdgePx = 1920)
            } ?: return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected file is not a supported bitmap image.",
                    technicalDetail = "bitmap_decode_failed",
                ),
            )

            FileOutputStream(outFile).use { fos ->
                decoded.compress(Bitmap.CompressFormat.PNG, 92, fos)
            }
            val width = decoded.width
            val height = decoded.height
            decoded.recycle()

            AppResult.Success(
                ActualPreviewScreenshotRecord(
                    screenshotId = screenshotId,
                    projectId = projectId,
                    sessionStateAtCapture = sessionStateAtCapture,
                    source = ScreenshotSource.PHOTO_PICKER,
                    relativePrivatePath = relativePath,
                    widthPx = width,
                    heightPx = height,
                    byteSize = outFile.length(),
                    capturedAtEpochMs = System.currentTimeMillis(),
                ),
            )
        } catch (t: Throwable) {
            outFile.delete()
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Failed to import screenshot into app-private storage.",
                    technicalDetail = t.message ?: t.javaClass.simpleName,
                    cause = t,
                ),
            )
        }
    }

    suspend fun prepareMediaProjectionOutputPath(
        projectId: ProjectId,
    ): AppResult<Pair<String, File>> = withContext(dispatchers.io) {
        val dirResult = resolveScreenshotDirectory(projectId)
        if (dirResult is AppResult.Failure) return@withContext dirResult
        val screenshotsDir = (dirResult as AppResult.Success).value.apply { mkdirs() }
        val screenshotId = "shot_${UUID.randomUUID().toString().replace("-", "").take(12)}"
        val file = File(screenshotsDir, "$screenshotId.png")
        AppResult.Success(screenshotId to file)
    }

    fun launchMediaProjectionService(
        projectId: ProjectId,
        outputFile: File,
        resultCode: Int,
        resultData: Intent,
    ) {
        val metrics = context.resources.displayMetrics
        val targetWidth = metrics.widthPixels.coerceIn(360, 1440)
        val targetHeight = metrics.heightPixels.coerceIn(480, 2560)
        val serviceIntent = Intent(context, MediaProjectionCaptureService::class.java).apply {
            putExtra(MediaProjectionCaptureService.EXTRA_PROJECT_ID, projectId.value)
            putExtra(MediaProjectionCaptureService.EXTRA_OUTPUT_PATH, outputFile.absolutePath)
            putExtra(MediaProjectionCaptureService.EXTRA_RESULT_CODE, resultCode)
            putExtra(MediaProjectionCaptureService.EXTRA_RESULT_DATA, resultData)
            putExtra(MediaProjectionCaptureService.EXTRA_WIDTH_PX, targetWidth)
            putExtra(MediaProjectionCaptureService.EXTRA_HEIGHT_PX, targetHeight)
            putExtra(MediaProjectionCaptureService.EXTRA_DENSITY_DPI, metrics.densityDpi)
        }
        ContextCompat.startForegroundService(context, serviceIntent)
    }

    fun resolveScreenshotFile(
        projectId: ProjectId,
        relativePath: String,
    ): File? {
        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as? AppResult.Success)?.value
            ?: return null
        val fileResult = SafePathValidator.resolveSafeChild(projectDir, relativePath)
        return (fileResult as? AppResult.Success)?.value?.takeIf { it.exists() && it.isFile }
    }

    private fun resolveScreenshotDirectory(projectId: ProjectId): AppResult<File> {
        val projectDirResult = storageManager.resolveProjectWorkingDirectory(projectId.value)
        if (projectDirResult is AppResult.Failure) return projectDirResult
        val projectDir = (projectDirResult as AppResult.Success).value
        return SafePathValidator.resolveSafeChild(projectDir, SCREENSHOTS_REL_DIR)
    }

    private fun decodeBoundedBitmap(bytes: ByteArray, maxEdgePx: Int): Bitmap? {
        if (bytes.isEmpty() || bytes.size > MAX_SCREENSHOT_INPUT_BYTES) return null
        val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, boundsOpts)
        if (boundsOpts.outWidth <= 0 || boundsOpts.outHeight <= 0) return null

        var sampleSize = 1
        while ((boundsOpts.outWidth / sampleSize) > maxEdgePx ||
            (boundsOpts.outHeight / sampleSize) > maxEdgePx
        ) {
            sampleSize *= 2
        }
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
    }

    companion object {
        const val SCREENSHOTS_REL_DIR = "actual_preview/screenshots"
        private const val MAX_SCREENSHOT_INPUT_BYTES = 24 * 1024 * 1024
    }
}
