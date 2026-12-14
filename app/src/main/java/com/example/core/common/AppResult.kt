package com.example.core.common

import kotlinx.coroutines.CancellationException

/**
 * Deterministic outcome wrapper for domain, repository, and security operations.
 */
sealed interface AppResult<out T> {
    data class Success<T>(val value: T) : AppResult<T>
    data class Failure(val error: AppError) : AppResult<Nothing>

    val isSuccess: Boolean get() = this is Success
    val isFailure: Boolean get() = this is Failure

    fun getOrNull(): T? = (this as? Success)?.value
    fun errorOrNull(): AppError? = (this as? Failure)?.error
}

inline fun <T, R> AppResult<T>.map(transform: (T) -> R): AppResult<R> = when (this) {
    is AppResult.Success -> AppResult.Success(transform(value))
    is AppResult.Failure -> this
}

inline fun <T, R> AppResult<T>.flatMap(transform: (T) -> AppResult<R>): AppResult<R> = when (this) {
    is AppResult.Success -> transform(value)
    is AppResult.Failure -> this
}

inline fun <T> AppResult<T>.onSuccess(action: (T) -> Unit): AppResult<T> {
    if (this is AppResult.Success) action(value)
    return this
}

inline fun <T> AppResult<T>.onFailure(action: (AppError) -> Unit): AppResult<T> {
    if (this is AppResult.Failure) action(error)
    return this
}

/**
 * Runs a suspending or synchronous block into [AppResult], preserving coroutine cancellation
 * semantics instead of swallowing [CancellationException].
 */
inline fun <T> runCatchingAppResult(
    errorMapper: (Throwable) -> AppError = { throwable ->
        AppError.InternalFailure(
            userMessage = "An internal processing failure occurred.",
            technicalDetail = throwable.javaClass.simpleName,
            cause = throwable,
        )
    },
    block: () -> T,
): AppResult<T> = try {
    AppResult.Success(block())
} catch (ce: CancellationException) {
    throw ce
} catch (t: Throwable) {
    AppResult.Failure(errorMapper(t))
}
