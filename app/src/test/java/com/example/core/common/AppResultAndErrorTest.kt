package com.example.core.common

import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AppResultAndErrorTest {

    @Test
    fun `all seven error categories expose distinct category and diagnostic id`() {
        val errors = listOf(
            AppError.InvalidInput("Invalid path"),
            AppError.UnsupportedFile("Not an APK"),
            AppError.PermissionDenied("SAF denied"),
            AppError.StorageUnavailable("Disk full"),
            AppError.OperationCancelled(),
            AppError.ResourceLimitExceeded("Over 250 MB"),
            AppError.InternalFailure("Unexpected failure"),
        )

        assertEquals(7, errors.map { it.category }.toSet().size)
        assertEquals(7, errors.map { it.diagnosticId }.toSet().size)
        errors.forEach { error ->
            assertTrue("Diagnostic ID should not be blank", error.diagnosticId.isNotBlank())
            assertTrue("User message should not be blank", error.userMessage.isNotBlank())
        }
    }

    @Test
    fun `diagnostic ids are unique across sequential calls`() {
        val first = DiagnosticIdGenerator.next("ERR")
        val second = DiagnosticIdGenerator.next("ERR")
        assertNotEquals(first, second)
        assertTrue(first.startsWith("ERR-"))
    }

    @Test
    fun `map and flatMap transform success and preserve failure`() {
        val success: AppResult<Int> = AppResult.Success(10)
        val mapped = success
            .map { it * 2 }
            .flatMap { AppResult.Success("value=$it") }

        assertTrue(mapped.isSuccess)
        assertEquals("value=20", mapped.getOrNull())

        val failure: AppResult<Int> = AppResult.Failure(AppError.InvalidInput("bad input"))
        val mappedFailure = failure.map { it + 1 }.flatMap { AppResult.Success(it.toString()) }
        assertTrue(mappedFailure.isFailure)
        assertEquals(AppError.Category.INVALID_INPUT, mappedFailure.errorOrNull()?.category)
    }

    @Test(expected = CancellationException::class)
    fun `runCatchingAppResult does not swallow CancellationException`() {
        runCatchingAppResult {
            throw CancellationException("job cancelled")
        }
    }

    @Test
    fun `runCatchingAppResult wraps standard exceptions as Failure`() {
        val outcome = runCatchingAppResult {
            error("boom")
        }
        assertTrue(outcome.isFailure)
        assertEquals(AppError.Category.INTERNAL_FAILURE, outcome.errorOrNull()?.category)
    }
}
