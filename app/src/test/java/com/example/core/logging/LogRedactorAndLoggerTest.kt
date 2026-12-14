package com.example.core.logging

import com.example.core.common.AppError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LogRedactorAndLoggerTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun `redactor masks tokens, secrets, emails, content URIs, and external paths`() {
        val raw = "Failed auth bearer: abcdef1234567890 api_key=my_secret_key " +
            "user=analyst@example.org uri=content://com.android.externalstorage/doc/123 " +
            "file=/storage/emulated/0/Download/private.apk"

        val result = LogRedactor.redact(raw)

        assertTrue(result.redactionCount >= 5)
        assertFalse(result.sanitizedText.contains("abcdef1234567890"))
        assertFalse(result.sanitizedText.contains("my_secret_key"))
        assertFalse(result.sanitizedText.contains("analyst@example.org"))
        assertFalse(result.sanitizedText.contains("private.apk"))
        assertTrue(result.sanitizedText.contains("<REDACTED_TOKEN>"))
        assertTrue(result.sanitizedText.contains("<REDACTED>"))
        assertTrue(result.sanitizedText.contains("<REDACTED_EMAIL>"))
        assertTrue(result.sanitizedText.contains("content://<REDACTED_URI>"))
        assertTrue(result.sanitizedText.contains("<REDACTED_PATH>"))
    }

    @Test
    fun `logger respects minimum level, enable toggle, crash capture, persistence, and clear`() {
        val dir = tempFolder.newFolder("diagnostics")
        val logger = LocalAppLogger(diagnosticsDirectory = dir)

        logger.updateConfiguration(enabled = true, minimumLevel = LogLevel.WARN)
        logger.log(LogLevel.INFO, "Test", "Ignored info message")
        logger.log(LogLevel.WARN, "Test", "Kept warning with password=supersecret")

        assertEquals(1, logger.entries.value.size)
        assertFalse(logger.entries.value.first().message.contains("supersecret"))
        assertTrue(logger.entries.value.first().redactionsApplied >= 1)

        logger.logError("Test", AppError.UnsupportedFile("Not an APK", diagnosticId = "FIL-TEST0001"))
        assertEquals(2, logger.entries.value.size)
        assertEquals("FIL-TEST0001", logger.entries.value.last().diagnosticId)

        logger.recordCrash("main", IllegalStateException("Crash with email user@example.com"))
        assertNotNull(logger.latestCrashReport.value)
        assertFalse(logger.latestCrashReport.value!!.redactedMessage.contains("user@example.com"))

        // Verify persistence reload in a fresh instance
        val reloaded = LocalAppLogger(diagnosticsDirectory = dir)
        assertEquals(3, reloaded.entries.value.size)
        assertNotNull(reloaded.latestCrashReport.value)

        val exportPayload = reloaded.buildExportPayload("1.0")
        assertTrue(exportPayload.contains("Redacted Diagnostic Export"))
        assertTrue(exportPayload.contains("FIL-TEST0001"))
        assertFalse(exportPayload.contains("supersecret"))

        // Verify pausing logging drops new entries
        reloaded.updateConfiguration(enabled = false, minimumLevel = LogLevel.DEBUG)
        reloaded.log(LogLevel.ERROR, "Test", "Should not be recorded while disabled")
        assertEquals(3, reloaded.entries.value.size)

        // Verify clear removes entries and crash report
        reloaded.clearLogs()
        assertTrue(reloaded.entries.value.isEmpty())
        assertEquals(null, reloaded.latestCrashReport.value)
    }
}
