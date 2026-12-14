package com.example.core.common

import java.util.UUID

/**
 * Generates a short, readable, non-sensitive diagnostic identifier for correlating
 * user-visible error states with local redacted diagnostic logs.
 */
object DiagnosticIdGenerator {
    fun next(prefix: String = "ERR"): String {
        val token = UUID.randomUUID().toString().replace("-", "").take(8).uppercase()
        return "$prefix-$token"
    }
}

/**
 * Unified, Android-free application error hierarchy covering all Part 01 error domains.
 * Every error carries a clear user-facing message and a diagnostic identifier for logs.
 */
sealed class AppError(
    open val userMessage: String,
    open val diagnosticId: String,
    open val technicalDetail: String? = null,
    open val cause: Throwable? = null,
) {
    abstract val category: Category

    enum class Category {
        INVALID_INPUT,
        UNSUPPORTED_FILE,
        PERMISSION_DENIED,
        STORAGE_UNAVAILABLE,
        OPERATION_CANCELLED,
        RESOURCE_LIMIT_EXCEEDED,
        INTERNAL_FAILURE,
    }

    data class InvalidInput(
        override val userMessage: String,
        override val diagnosticId: String = DiagnosticIdGenerator.next("INP"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.INVALID_INPUT
    }

    data class UnsupportedFile(
        override val userMessage: String,
        override val diagnosticId: String = DiagnosticIdGenerator.next("FIL"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.UNSUPPORTED_FILE
    }

    data class PermissionDenied(
        override val userMessage: String,
        override val diagnosticId: String = DiagnosticIdGenerator.next("PRM"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.PERMISSION_DENIED
    }

    data class StorageUnavailable(
        override val userMessage: String,
        override val diagnosticId: String = DiagnosticIdGenerator.next("STG"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.STORAGE_UNAVAILABLE
    }

    data class OperationCancelled(
        override val userMessage: String = "The operation was cancelled.",
        override val diagnosticId: String = DiagnosticIdGenerator.next("CNC"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.OPERATION_CANCELLED
    }

    data class ResourceLimitExceeded(
        override val userMessage: String,
        override val diagnosticId: String = DiagnosticIdGenerator.next("LIM"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.RESOURCE_LIMIT_EXCEEDED
    }

    data class InternalFailure(
        override val userMessage: String = "An unexpected internal error occurred.",
        override val diagnosticId: String = DiagnosticIdGenerator.next("INT"),
        override val technicalDetail: String? = null,
        override val cause: Throwable? = null,
    ) : AppError(userMessage, diagnosticId, technicalDetail, cause) {
        override val category: Category = Category.INTERNAL_FAILURE
    }
}
