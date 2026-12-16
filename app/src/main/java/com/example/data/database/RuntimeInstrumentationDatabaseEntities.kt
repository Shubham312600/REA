package com.example.data.database

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import com.example.core.model.ProjectId
import com.example.runtime.InstrumentationMode
import com.example.runtime.InstrumentationSessionRecord
import com.example.runtime.RuntimeDiagnosticFlag
import com.example.runtime.RuntimeEvent
import com.example.runtime.RuntimeEventCategory
import com.example.runtime.RuntimeProvenance
import com.example.runtime.RuntimeSessionState
import org.json.JSONArray

@Entity(
    tableName = "runtime_sessions",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["project_id", "started_at_epoch_ms"]),
    ],
)
data class RuntimeSessionEntity(
    @PrimaryKey
    @ColumnInfo(name = "session_id")
    val sessionId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "provider_id")
    val providerId: String,
    @ColumnInfo(name = "provider_name")
    val providerName: String,
    @ColumnInfo(name = "provider_version")
    val providerVersion: String,
    @ColumnInfo(name = "mode")
    val mode: String,
    @ColumnInfo(name = "target_package_name")
    val targetPackageName: String,
    @ColumnInfo(name = "state")
    val state: String,
    @ColumnInfo(name = "supports_pause_resume")
    val supportsPauseResume: Boolean,
    @ColumnInfo(name = "enabled_categories_csv")
    val enabledCategoriesCsv: String,
    @ColumnInfo(name = "total_observed_events")
    val totalObservedEvents: Long,
    @ColumnInfo(name = "total_dropped_events")
    val totalDroppedEvents: Long,
    @ColumnInfo(name = "started_at_epoch_ms")
    val startedAtEpochMs: Long,
    @ColumnInfo(name = "updated_at_epoch_ms")
    val updatedAtEpochMs: Long,
    @ColumnInfo(name = "ended_at_epoch_ms")
    val endedAtEpochMs: Long?,
    @ColumnInfo(name = "last_failure_reason")
    val lastFailureReason: String?,
    @ColumnInfo(name = "diagnostics_summary_json")
    val diagnosticsSummaryJson: String,
) {
    fun toDomain(): InstrumentationSessionRecord = InstrumentationSessionRecord(
        sessionId = sessionId,
        projectId = ProjectId(projectId),
        providerId = providerId,
        providerName = providerName,
        providerVersion = providerVersion,
        mode = runCatching { InstrumentationMode.valueOf(mode) }
            .getOrDefault(InstrumentationMode.OS_SESSION_TELEMETRY),
        targetPackageName = targetPackageName,
        state = runCatching { RuntimeSessionState.valueOf(state) }
            .getOrDefault(RuntimeSessionState.STOPPED),
        supportsPauseResume = supportsPauseResume,
        enabledCategories = enabledCategoriesCsv.split(',')
            .mapNotNull { token ->
                val trimmed = token.trim()
                if (trimmed.isEmpty()) null else runCatching { RuntimeEventCategory.valueOf(trimmed) }.getOrNull()
            },
        totalObservedEvents = totalObservedEvents,
        totalDroppedEvents = totalDroppedEvents,
        startedAtEpochMs = startedAtEpochMs,
        updatedAtEpochMs = updatedAtEpochMs,
        endedAtEpochMs = endedAtEpochMs,
        lastFailureReason = lastFailureReason,
        diagnosticsSummary = runCatching {
            val arr = JSONArray(diagnosticsSummaryJson)
            List(arr.length()) { idx -> arr.optString(idx) }.filter { it.isNotBlank() }
        }.getOrDefault(emptyList()),
    )

    companion object {
        fun fromDomain(record: InstrumentationSessionRecord): RuntimeSessionEntity =
            RuntimeSessionEntity(
                sessionId = record.sessionId,
                projectId = record.projectId.value,
                providerId = record.providerId,
                providerName = record.providerName,
                providerVersion = record.providerVersion,
                mode = record.mode.name,
                targetPackageName = record.targetPackageName,
                state = record.state.name,
                supportsPauseResume = record.supportsPauseResume,
                enabledCategoriesCsv = record.enabledCategories.joinToString(",") { it.name },
                totalObservedEvents = record.totalObservedEvents,
                totalDroppedEvents = record.totalDroppedEvents,
                startedAtEpochMs = record.startedAtEpochMs,
                updatedAtEpochMs = record.updatedAtEpochMs,
                endedAtEpochMs = record.endedAtEpochMs,
                lastFailureReason = record.lastFailureReason,
                diagnosticsSummaryJson = JSONArray(record.diagnosticsSummary).toString(),
            )
    }
}

@Entity(
    tableName = "runtime_events",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["project_id", "wall_clock_epoch_ms"]),
        Index(value = ["session_id", "sequence_number"]),
    ],
)
data class RuntimeEventEntity(
    @PrimaryKey
    @ColumnInfo(name = "event_id")
    val eventId: String,
    @ColumnInfo(name = "schema_version")
    val schemaVersion: Int,
    @ColumnInfo(name = "session_id")
    val sessionId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "sequence_number")
    val sequenceNumber: Long,
    @ColumnInfo(name = "monotonic_nanos")
    val monotonicNanos: Long,
    @ColumnInfo(name = "wall_clock_epoch_ms")
    val wallClockEpochMs: Long,
    @ColumnInfo(name = "package_name")
    val packageName: String,
    @ColumnInfo(name = "target_package_version_code")
    val targetPackageVersionCode: Long?,
    @ColumnInfo(name = "process_id")
    val processId: Int?,
    @ColumnInfo(name = "thread_name")
    val threadName: String?,
    @ColumnInfo(name = "category")
    val category: String,
    @ColumnInfo(name = "class_or_component")
    val classOrComponent: String?,
    @ColumnInfo(name = "method_or_action")
    val methodOrAction: String,
    @ColumnInfo(name = "dex_file_name")
    val dexFileName: String?,
    @ColumnInfo(name = "dex_method_index")
    val dexMethodIndex: Int?,
    @ColumnInfo(name = "method_descriptor")
    val methodDescriptor: String?,
    @ColumnInfo(name = "instruction_offset")
    val instructionOffset: Int?,
    @ColumnInfo(name = "source_line_hint")
    val sourceLineHint: Int?,
    @ColumnInfo(name = "duration_micros")
    val durationMicros: Long?,
    @ColumnInfo(name = "exception_type")
    val exceptionType: String?,
    @ColumnInfo(name = "sanitized_detail")
    val sanitizedDetail: String?,
    @ColumnInfo(name = "provider_id")
    val providerId: String,
    @ColumnInfo(name = "provider_version")
    val providerVersion: String,
    @ColumnInfo(name = "provenance")
    val provenance: String,
    @ColumnInfo(name = "dropped_since_previous")
    val droppedSincePrevious: Long,
    @ColumnInfo(name = "diagnostic_flags_json")
    val diagnosticFlagsJson: String,
    @ColumnInfo(name = "provider_diagnostics_note")
    val providerDiagnosticsNote: String?,
) {
    fun toDomain(): RuntimeEvent = RuntimeEvent(
        eventId = eventId,
        schemaVersion = schemaVersion,
        sessionId = sessionId,
        projectId = ProjectId(projectId),
        sequenceNumber = sequenceNumber,
        monotonicNanos = monotonicNanos,
        wallClockEpochMs = wallClockEpochMs,
        packageName = packageName,
        targetPackageVersionCode = targetPackageVersionCode,
        processId = processId,
        threadName = threadName,
        category = runCatching { RuntimeEventCategory.valueOf(category) }
            .getOrDefault(RuntimeEventCategory.CUSTOM_PROBE),
        classOrComponent = classOrComponent,
        methodOrAction = methodOrAction,
        dexFileName = dexFileName,
        dexMethodIndex = dexMethodIndex,
        methodDescriptor = methodDescriptor,
        instructionOffset = instructionOffset,
        sourceLineHint = sourceLineHint,
        durationMicros = durationMicros,
        exceptionType = exceptionType,
        sanitizedDetail = sanitizedDetail,
        providerId = providerId,
        providerVersion = providerVersion,
        provenance = runCatching { RuntimeProvenance.valueOf(provenance) }
            .getOrDefault(RuntimeProvenance.UNAVAILABLE),
        droppedSincePrevious = droppedSincePrevious,
        diagnosticFlags = runCatching {
            val arr = JSONArray(diagnosticFlagsJson)
            List(arr.length()) { idx ->
                runCatching { RuntimeDiagnosticFlag.valueOf(arr.optString(idx)) }.getOrNull()
            }.filterNotNull()
        }.getOrDefault(emptyList()),
        providerDiagnosticsNote = providerDiagnosticsNote,
    )

    companion object {
        fun fromDomain(event: RuntimeEvent): RuntimeEventEntity = RuntimeEventEntity(
            eventId = event.eventId,
            schemaVersion = event.schemaVersion,
            sessionId = event.sessionId,
            projectId = event.projectId.value,
            sequenceNumber = event.sequenceNumber,
            monotonicNanos = event.monotonicNanos,
            wallClockEpochMs = event.wallClockEpochMs,
            packageName = event.packageName,
            targetPackageVersionCode = event.targetPackageVersionCode,
            processId = event.processId,
            threadName = event.threadName,
            category = event.category.name,
            classOrComponent = event.classOrComponent,
            methodOrAction = event.methodOrAction,
            dexFileName = event.dexFileName,
            dexMethodIndex = event.dexMethodIndex,
            methodDescriptor = event.methodDescriptor,
            instructionOffset = event.instructionOffset,
            sourceLineHint = event.sourceLineHint,
            durationMicros = event.durationMicros,
            exceptionType = event.exceptionType,
            sanitizedDetail = event.sanitizedDetail,
            providerId = event.providerId,
            providerVersion = event.providerVersion,
            provenance = event.provenance.name,
            droppedSincePrevious = event.droppedSincePrevious,
            diagnosticFlagsJson = JSONArray(event.diagnosticFlags.map { it.name }).toString(),
            providerDiagnosticsNote = event.providerDiagnosticsNote,
        )
    }
}
