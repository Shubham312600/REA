package com.example.core.security

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.SecurityLimitPreset

/**
 * Non-negotiable security invariants enforced by APK Inspector Studio.
 */
object SecurityPolicy {
    const val AUTO_INSTALL_ALLOWED: Boolean = false
    const val DYNAMIC_CODE_LOADING_ALLOWED: Boolean = false
    const val EXTRACTED_NATIVE_EXECUTION_ALLOWED: Boolean = false
    const val ORIGINAL_SOURCE_READ_ONLY: Boolean = true
    const val BROAD_STORAGE_PERMISSION_REQUIRED: Boolean = false
    const val ACCESSIBILITY_WORKAROUND_ALLOWED: Boolean = false
    const val ROOT_REQUIRED_FOR_STANDARD_MODE: Boolean = false
}

/**
 * Configurable resource caps guarding against zip bombs, excessive archive fan-out,
 * and oversized untrusted APK inputs.
 */
data class SecurityLimits(
    val maxApkSizeBytes: Long = 250L * 1024L * 1024L,
    val maxExtractedEntries: Int = 25_000,
    val maxTotalExtractedBytes: Long = 1024L * 1024L * 1024L,
    val maxSingleEntryBytes: Long = 128L * 1024L * 1024L,
    val maxEntryPathLength: Int = 512,
    val maxDirectoryDepth: Int = 32,
    val maxCompressionRatio: Double = 100.0,
    val minCompressionRatioCheckBytes: Long = 64L * 1024L,
    val minFreeStorageBufferBytes: Long = 32L * 1024L * 1024L,
) {
    fun validateApkSize(byteSize: Long): AppResult<Unit> {
        if (byteSize <= 0L) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected file size must be greater than zero bytes.",
                    technicalDetail = "byteSize=$byteSize",
                ),
            )
        }
        if (byteSize > maxApkSizeBytes) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "APK exceeds the configured ${formatMegabytes(maxApkSizeBytes)} size limit.",
                    technicalDetail = "byteSize=$byteSize, limit=$maxApkSizeBytes",
                ),
            )
        }
        return AppResult.Success(Unit)
    }

    fun validateExtractionBudget(entryCount: Int, totalExtractedBytes: Long): AppResult<Unit> {
        if (entryCount < 0 || totalExtractedBytes < 0L) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Extraction metrics cannot be negative.",
                    technicalDetail = "entryCount=$entryCount, totalBytes=$totalExtractedBytes",
                ),
            )
        }
        if (entryCount > maxExtractedEntries) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Archive exceeds the configured maximum of $maxExtractedEntries entries.",
                    technicalDetail = "entryCount=$entryCount, limit=$maxExtractedEntries",
                ),
            )
        }
        if (totalExtractedBytes > maxTotalExtractedBytes) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Extracted size exceeds the configured ${formatMegabytes(maxTotalExtractedBytes)} budget.",
                    technicalDetail = "totalBytes=$totalExtractedBytes, limit=$maxTotalExtractedBytes",
                ),
            )
        }
        return AppResult.Success(Unit)
    }

    fun validateSingleEntrySize(entryBytes: Long): AppResult<Unit> {
        if (entryBytes > maxSingleEntryBytes) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "An archive entry exceeds the configured ${formatMegabytes(maxSingleEntryBytes)} per-entry limit.",
                    technicalDetail = "entryBytes=$entryBytes, limit=$maxSingleEntryBytes",
                ),
            )
        }
        return AppResult.Success(Unit)
    }

    fun validateCompressionRatio(compressedBytes: Long, uncompressedBytes: Long): AppResult<Unit> {
        if (uncompressedBytes < minCompressionRatioCheckBytes) {
            return AppResult.Success(Unit)
        }
        if (compressedBytes <= 0L) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Archive entry has suspicious compression metadata (possible decompression bomb).",
                    technicalDetail = "compressed=$compressedBytes, uncompressed=$uncompressedBytes",
                ),
            )
        }
        val ratio = uncompressedBytes.toDouble() / compressedBytes.toDouble()
        if (ratio > maxCompressionRatio) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Archive compression ratio (${String.format(java.util.Locale.US, "%.1f", ratio)}:1) exceeds the ${maxCompressionRatio.toInt()}:1 safety cap.",
                    technicalDetail = "ratio=$ratio, limit=$maxCompressionRatio, compressed=$compressedBytes, uncompressed=$uncompressedBytes",
                ),
            )
        }
        return AppResult.Success(Unit)
    }

    companion object {
        fun fromPreset(preset: SecurityLimitPreset): SecurityLimits = when (preset) {
            SecurityLimitPreset.CONSERVATIVE -> SecurityLimits(
                maxApkSizeBytes = 100L * 1024L * 1024L,
                maxExtractedEntries = 10_000,
                maxTotalExtractedBytes = 512L * 1024L * 1024L,
                maxSingleEntryBytes = 64L * 1024L * 1024L,
                maxCompressionRatio = 50.0,
            )

            SecurityLimitPreset.STANDARD -> SecurityLimits(
                maxApkSizeBytes = 250L * 1024L * 1024L,
                maxExtractedEntries = 25_000,
                maxTotalExtractedBytes = 1024L * 1024L * 1024L,
                maxSingleEntryBytes = 128L * 1024L * 1024L,
                maxCompressionRatio = 100.0,
            )

            SecurityLimitPreset.WORKSTATION -> SecurityLimits(
                maxApkSizeBytes = 512L * 1024L * 1024L,
                maxExtractedEntries = 60_000,
                maxTotalExtractedBytes = 2L * 1024L * 1024L * 1024L,
                maxSingleEntryBytes = 256L * 1024L * 1024L,
                maxCompressionRatio = 150.0,
            )
        }

        fun formatMegabytes(bytes: Long): String {
            val mb = bytes / (1024L * 1024L)
            return if (mb >= 1024L && mb % 1024L == 0L) {
                "${mb / 1024L} GB"
            } else {
                "$mb MB"
            }
        }
    }
}
