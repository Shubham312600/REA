package com.example.core.logging

enum class LogLevel(val priority: Int, val shortLabel: String) {
    DEBUG(1, "DBG"),
    INFO(2, "INF"),
    WARN(3, "WRN"),
    ERROR(4, "ERR"),
}

data class LogEntry(
    val id: String,
    val timestampEpochMs: Long,
    val level: LogLevel,
    val tag: String,
    val message: String,
    val diagnosticId: String? = null,
    val redactionsApplied: Int = 0,
)

data class CrashReportSummary(
    val timestampEpochMs: Long,
    val diagnosticId: String,
    val threadName: String,
    val exceptionType: String,
    val redactedMessage: String,
)
