package com.example.apk

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.StatFs
import android.provider.OpenableColumns
import com.example.core.common.AppError
import com.example.core.common.AppResult
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

/**
 * Metadata retrieved from Android's Storage Access Framework for a user-selected document.
 */
data class SourceDocumentMetadata(
    val uriString: String,
    val displayName: String,
    val reportedByteSize: Long?,
    val mimeType: String,
    val persistablePermissionGranted: Boolean,
)

/**
 * Abstracts Storage Access Framework document access so import pipelines are cleanly testable
 * under revoked permissions, missing files, and provider read errors.
 */
interface SafSourceAccess {
    fun inspectAndAcquireReadPermission(uriString: String): AppResult<SourceDocumentMetadata>
    fun openInputStream(uriString: String): AppResult<InputStream>
}

/**
 * Abstracts available disk space queries so low-storage pre-flight checks are deterministic in tests.
 */
fun interface StorageCapacityProvider {
    fun availableBytes(directory: File): Long
}

class AndroidStorageCapacityProvider : StorageCapacityProvider {
    override fun availableBytes(directory: File): Long {
        val target = if (directory.exists()) directory else directory.parentFile ?: directory
        return runCatching { StatFs(target.absolutePath).availableBytes }.getOrDefault(0L)
    }
}

class AndroidSafSourceAccess(
    private val context: Context,
) : SafSourceAccess {

    override fun inspectAndAcquireReadPermission(uriString: String): AppResult<SourceDocumentMetadata> {
        val uri = runCatching { Uri.parse(uriString) }.getOrNull()
            ?: return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected document reference is malformed.",
                    technicalDetail = "invalid_uri",
                ),
            )

        // Attempt persistable read grant when the provider supports it; degrade gracefully if unsupported.
        val persistableGranted = try {
            context.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
            true
        } catch (_: SecurityException) {
            false
        } catch (_: UnsupportedOperationException) {
            false
        }

        return try {
            var displayName: String? = null
            var byteSize: Long? = null

            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        displayName = cursor.getString(nameIdx)
                    }
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        byteSize = cursor.getLong(sizeIdx)
                    }
                }
            }

            val resolvedName = displayName?.trim()?.takeIf { it.isNotEmpty() }
                ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
                ?: "selected_package.apk"
            val mimeType = runCatching { context.contentResolver.getType(uri) }.getOrNull()
                ?: "application/octet-stream"

            AppResult.Success(
                SourceDocumentMetadata(
                    uriString = uriString,
                    displayName = resolvedName,
                    reportedByteSize = byteSize,
                    mimeType = mimeType,
                    persistablePermissionGranted = persistableGranted,
                ),
            )
        } catch (sec: SecurityException) {
            AppResult.Failure(
                AppError.PermissionDenied(
                    userMessage = "Read permission for the selected file was revoked or denied. Please choose the file again.",
                    technicalDetail = sec.javaClass.simpleName,
                    cause = sec,
                ),
            )
        } catch (fnf: FileNotFoundException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "The selected source file could not be found or was removed.",
                    technicalDetail = fnf.javaClass.simpleName,
                    cause = fnf,
                ),
            )
        } catch (io: IOException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Unable to inspect the selected document from the storage provider.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                ),
            )
        } catch (unexpected: Exception) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Storage provider failed while inspecting the selected file.",
                    technicalDetail = unexpected.javaClass.simpleName,
                    cause = unexpected,
                ),
            )
        }
    }

    override fun openInputStream(uriString: String): AppResult<InputStream> {
        val uri = runCatching { Uri.parse(uriString) }.getOrNull()
            ?: return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected document reference is malformed.",
                    technicalDetail = "invalid_uri",
                ),
            )

        return try {
            val stream = context.contentResolver.openInputStream(uri)
                ?: return AppResult.Failure(
                    AppError.StorageUnavailable(
                        userMessage = "Storage provider returned an unreadable stream for the selected file.",
                        technicalDetail = "null_input_stream",
                    ),
                )
            AppResult.Success(stream)
        } catch (sec: SecurityException) {
            AppResult.Failure(
                AppError.PermissionDenied(
                    userMessage = "Read permission for the selected file was revoked or denied. Please choose the file again.",
                    technicalDetail = sec.javaClass.simpleName,
                    cause = sec,
                ),
            )
        } catch (fnf: FileNotFoundException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "The selected source file no longer exists.",
                    technicalDetail = fnf.javaClass.simpleName,
                    cause = fnf,
                ),
            )
        } catch (io: IOException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Failed to read the selected file from the storage provider.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                ),
            )
        } catch (unexpected: Exception) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Storage provider timed out or failed while opening the selected file.",
                    technicalDetail = unexpected.javaClass.simpleName,
                    cause = unexpected,
                ),
            )
        }
    }
}
