package com.example.core.logging

import com.example.core.common.AppError
import com.example.core.common.DiagnosticIdGenerator
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

interface AppLogger {
    val entries: StateFlow<List<LogEntry>>
    val latestCrashReport: StateFlow<CrashReportSummary?>

    fun updateConfiguration(enabled: Boolean, minimumLevel: LogLevel)
    fun log(level: LogLevel, tag: String, message: String, diagnosticId: String? = null)
    fun logError(tag: String, error: AppError)
    fun recordCrash(threadName: String, throwable: Throwable)
    fun clearLogs()
    fun buildExportPayload(appVersion: String): String
}

/**
 * Crash-safe, bounded local logger with sensitive-data redaction.
 * Persists redacted log lines and crash summaries strictly inside app-private diagnostics storage.
 */
class LocalAppLogger(
    private val diagnosticsDirectory: File,
    private val maxInMemoryEntries: Int = 250,
    private val maxPersistedLines: Int = 500,
) : AppLogger {

    private val lock = Any()
    private var loggingEnabled: Boolean = true
    private var minimumLevel: LogLevel = LogLevel.INFO

    private val logFile: File = File(diagnosticsDirectory, "app_logs.tsv")
    private val crashFile: File = File(diagnosticsDirectory, "last_crash.txt")

    private val _entries = MutableStateFlow<List<LogEntry>>(emptyList())
    override val entries: StateFlow<List<LogEntry>> = _entries.asStateFlow()

    private val _latestCrashReport = MutableStateFlow<CrashReportSummary?>(null)
    override val latestCrashReport: StateFlow<CrashReportSummary?> = _latestCrashReport.asStateFlow()

    init {
        synchronized(lock) {
            diagnosticsDirectory.mkdirs()
            _entries.value = loadPersistedEntries()
            _latestCrashReport.value = loadLastCrashReport()
        }
    }

    override fun updateConfiguration(enabled: Boolean, minimumLevel: LogLevel) {
        synchronized(lock) {
            this.loggingEnabled = enabled
            this.minimumLevel = minimumLevel
        }
    }

    override fun log(level: LogLevel, tag: String, message: String, diagnosticId: String?) {
        synchronized(lock) {
            if (!loggingEnabled || level.priority < minimumLevel.priority) return

            val safeTag = LogRedactor.redact(tag.replace("\t", " ").replace("\n", " ")).sanitizedText
            val redaction = LogRedactor.redact(message.replace("\t", " ").replace("\n", " "))

            val entry = LogEntry(
                id = UUID.randomUUID().toString(),
                timestampEpochMs = System.currentTimeMillis(),
                level = level,
                tag = safeTag,
                message = redaction.sanitizedText,
                diagnosticId = diagnosticId,
                redactionsApplied = redaction.redactionCount,
            )

            val updated = (_entries.value + entry).takeLast(maxInMemoryEntries)
            _entries.value = updated
            persistEntry(entry)
        }
    }

    override fun logError(tag: String, error: AppError) {
        val detailSuffix = error.technicalDetail?.let { " | detail=$it" } ?: ""
        log(
            level = LogLevel.ERROR,
            tag = tag,
            message = "[${error.category.name}] ${error.userMessage}$detailSuffix",
            diagnosticId = error.diagnosticId,
        )
    }

    override fun recordCrash(threadName: String, throwable: Throwable) {
        synchronized(lock) {
            val diagId = DiagnosticIdGenerator.next("CRS")
            val redactedMsg = LogRedactor.redact(
                throwable.message ?: "No exception message available",
            ).sanitizedText
            val summary = CrashReportSummary(
                timestampEpochMs = System.currentTimeMillis(),
                diagnosticId = diagId,
                threadName = threadName,
                exceptionType = throwable.javaClass.name,
                redactedMessage = redactedMsg,
            )
            _latestCrashReport.value = summary
            runCatching {
                diagnosticsDirectory.mkdirs()
                crashFile.writeText(
                    listOf(
                        summary.timestampEpochMs.toString(),
                        summary.diagnosticId,
                        summary.threadName.replace("\n", " "),
                        summary.exceptionType,
                        summary.redactedMessage.replace("\n", " "),
                    ).joinToString("\t"),
                )
            }
            log(
                level = LogLevel.ERROR,
                tag = "CrashGuard",
                message = "Uncaught ${summary.exceptionType} on ${summary.threadName}: ${summary.redactedMessage}",
                diagnosticId = diagId,
            )
        }
    }

    override fun clearLogs() {
        synchronized(lock) {
            _entries.value = emptyList()
            _latestCrashReport.value = null
            runCatching {
                if (logFile.exists()) logFile.delete()
                if (crashFile.exists()) crashFile.delete()
            }
        }
    }

    override fun buildExportPayload(appVersion: String): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US)
        val snapshot = synchronized(lock) { _entries.value to _latestCrashReport.value }
        val builder = StringBuilder()
        builder.appendLine("# APK Inspector Studio — Redacted Diagnostic Export")
        builder.appendLine("# App Version: $appVersion")
        builder.appendLine("# Exported At: ${formatter.format(Date())}")
        builder.appendLine("# Note: Sensitive credentials, tokens, URIs, and external paths are redacted.")
        builder.appendLine()

        snapshot.second?.let { crash ->
            builder.appendLine("[LATEST_CRASH_REPORT]")
            builder.appendLine("DiagnosticId: ${crash.diagnosticId}")
            builder.appendLine("Timestamp: ${formatter.format(Date(crash.timestampEpochMs))}")
            builder.appendLine("Thread: ${crash.threadName}")
            builder.appendLine("Exception: ${crash.exceptionType}")
            builder.appendLine("Message: ${crash.redactedMessage}")
            builder.appendLine()
        }

        builder.appendLine("[LOG_ENTRIES (${snapshot.first.size})]")
        if (snapshot.first.isEmpty()) {
            builder.appendLine("(No diagnostic log entries recorded)")
        } else {
            for (entry in snapshot.first) {
                val ts = formatter.format(Date(entry.timestampEpochMs))
                val diag = entry.diagnosticId?.let { " [$it]" } ?: ""
                val redactedTag = if (entry.redactionsApplied > 0) " (redacted=${entry.redactionsApplied})" else ""
                builder.appendLine("$ts ${entry.level.shortLabel}/${entry.tag}$diag: ${entry.message}$redactedTag")
            }
        }
        return builder.toString()
    }

    private fun persistEntry(entry: LogEntry) {
        runCatching {
            diagnosticsDirectory.mkdirs()
            val line = listOf(
                entry.id,
                entry.timestampEpochMs.toString(),
                entry.level.name,
                entry.tag,
                entry.diagnosticId.orEmpty(),
                entry.redactionsApplied.toString(),
                entry.message,
            ).joinToString("\t")
            logFile.appendText(line + "\n")
            val existingLines = logFile.readLines()
            if (existingLines.size > maxPersistedLines) {
                logFile.writeText(existingLines.takeLast(maxPersistedLines).joinToString("\n") + "\n")
            }
        }
    }

    private fun loadPersistedEntries(): List<LogEntry> {
        if (!logFile.exists()) return emptyList()
        return runCatching {
            logFile.readLines()
                .filter { it.isNotBlank() }
                .takeLast(maxInMemoryEntries)
                .mapNotNull { line ->
                    val parts = line.split("\t", limit = 7)
                    if (parts.size < 7) return@mapNotNull null
                    val level = runCatching { LogLevel.valueOf(parts[2]) }.getOrNull() ?: return@mapNotNull null
                    val timestamp = parts[1].toLongOrNull() ?: return@mapNotNull null
                    val redactions = parts[5].toIntOrNull() ?: 0
                    LogEntry(
                        id = parts[0],
                        timestampEpochMs = timestamp,
                        level = level,
                        tag = parts[3],
                        diagnosticId = parts[4].ifBlank { null },
                        redactionsApplied = redactions,
                        message = parts[6],
                    )
                }
        }.getOrDefault(emptyList())
    }

    private fun loadLastCrashReport(): CrashReportSummary? {
        if (!crashFile.exists()) return null
        return runCatching {
            val parts = crashFile.readText().trim().split("\t", limit = 5)
            if (parts.size < 5) return null
            CrashReportSummary(
                timestampEpochMs = parts[0].toLongOrNull() ?: return null,
                diagnosticId = parts[1],
                threadName = parts[2],
                exceptionType = parts[3],
                redactedMessage = parts[4],
            )
        }.getOrNull()
    }
}

/**
 * Installs a local crash-safe exception handler that records a redacted crash summary
 * before delegating to the default platform handler.
 */
class LocalCrashHandler(
    private val logger: AppLogger,
    private val delegate: Thread.UncaughtExceptionHandler?,
) : Thread.UncaughtExceptionHandler {
    override fun uncaughtException(thread: Thread, throwable: Throwable) {
        runCatching {
            logger.recordCrash(thread.name, throwable)
        }
        delegate?.uncaughtException(thread, throwable)
    }

    companion object {
        fun install(logger: AppLogger) {
            val existing = Thread.getDefaultUncaughtExceptionHandler()
            if (existing !is LocalCrashHandler) {
                Thread.setDefaultUncaughtExceptionHandler(LocalCrashHandler(logger, existing))
            }
        }
    }
}
