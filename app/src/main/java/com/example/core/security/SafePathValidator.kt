package com.example.core.security

import com.example.core.common.AppError
import com.example.core.common.AppResult
import java.io.File
import java.io.IOException

/**
 * Validates untrusted relative archive or workspace entry paths against a canonical root directory.
 * Prevents zip-slip (`../`), absolute path injection, null/control characters, backslash tricks,
 * excessive path depth/length, and sibling-directory prefix collisions (e.g., `/base` vs `/base2`).
 */
object SafePathValidator {

    fun resolveSafeChild(
        rootDirectory: File,
        untrustedRelativePath: String,
        limits: SecurityLimits = SecurityLimits(),
    ): AppResult<File> {
        if (untrustedRelativePath.isBlank()) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Entry path cannot be empty.",
                    technicalDetail = "blank_entry_path",
                ),
            )
        }

        if (untrustedRelativePath.length > limits.maxEntryPathLength) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Entry path exceeds maximum allowed length (${limits.maxEntryPathLength}).",
                    technicalDetail = "length=${untrustedRelativePath.length}",
                ),
            )
        }

        if (untrustedRelativePath.any { it == '\u0000' || it.code < 0x20 }) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Entry path contains forbidden control characters.",
                    technicalDetail = "control_char_rejected",
                ),
            )
        }

        if (untrustedRelativePath.startsWith("/") ||
            untrustedRelativePath.startsWith("\\") ||
            untrustedRelativePath.contains('\\') ||
            Regex("^[A-Za-z]:").containsMatchIn(untrustedRelativePath)
        ) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Absolute or non-POSIX entry paths are not permitted.",
                    technicalDetail = "absolute_or_backslash_path_rejected",
                ),
            )
        }

        val segments = untrustedRelativePath.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty()) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Entry path does not resolve to a valid child name.",
                    technicalDetail = "empty_segments",
                ),
            )
        }

        if (segments.any { it == "." || it == ".." }) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Relative traversal segments are not permitted in entry paths.",
                    technicalDetail = "traversal_segment_rejected",
                ),
            )
        }

        if (segments.size > limits.maxDirectoryDepth) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Entry path exceeds maximum directory depth (${limits.maxDirectoryDepth}).",
                    technicalDetail = "depth=${segments.size}",
                ),
            )
        }

        return try {
            val canonicalRoot = rootDirectory.canonicalFile
            val candidate = File(canonicalRoot, segments.joinToString(File.separator)).canonicalFile
            val rootPrefix = canonicalRoot.path.let { path ->
                if (path.endsWith(File.separator)) path else path + File.separator
            }

            if (!candidate.path.startsWith(rootPrefix)) {
                AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Resolved path escapes the app-private workspace boundary.",
                        technicalDetail = "canonical_boundary_violation",
                    ),
                )
            } else {
                AppResult.Success(candidate)
            }
        } catch (io: IOException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Unable to validate canonical workspace path.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                ),
            )
        }
    }

    /**
     * Sanitizes a project identifier into a strict alphanumeric directory segment.
     */
    fun sanitizeProjectSegment(rawId: String): AppResult<String> {
        val cleaned = rawId.trim()
        val validPattern = Regex("^[a-zA-Z0-9_-]{1,64}$")
        return if (validPattern.matches(cleaned)) {
            AppResult.Success(cleaned)
        } else {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Project identifier contains unsupported characters.",
                    technicalDetail = "invalid_project_segment",
                ),
            )
        }
    }
}
