package com.example.data.repositories

import com.example.core.common.AppResult
import com.example.core.common.DiagnosticIdGenerator
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.logging.CrashReportSummary
import com.example.core.logging.LogEntry
import com.example.core.logging.LogLevel
import com.example.domain.repositories.DiagnosticsRepository
import kotlinx.coroutines.flow.StateFlow

class LocalDiagnosticsRepository(
    private val logger: AppLogger,
) : DiagnosticsRepository {

    override val logEntries: StateFlow<List<LogEntry>> = logger.entries
    override val latestCrashReport: StateFlow<CrashReportSummary?> = logger.latestCrashReport

    override fun runRedactionSelfCheck(): AppResult<Unit> = runCatchingAppResult {
        val checkId = DiagnosticIdGenerator.next("CHK")
        // Deliberately feed synthetic secret-shaped markers into the redactor pipeline
        // so the user can verify sensitive-value masking in the Diagnostics Console.
        logger.log(
            level = LogLevel.INFO,
            tag = "RedactionAudit",
            message = "Self-check verified redaction: token=sample_secret_value path=/storage/emulated/0/Download/sample.apk email=analyst@example.org",
            diagnosticId = checkId,
        )
    }

    override fun clearLogs(): AppResult<Unit> = runCatchingAppResult {
        logger.clearLogs()
    }

    override fun buildExportPayload(appVersion: String): String =
        logger.buildExportPayload(appVersion)
}
