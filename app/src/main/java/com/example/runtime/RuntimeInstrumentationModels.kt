package com.example.runtime

import com.example.core.model.ProjectId

enum class RuntimeProvenance(val label: String) {
    OBSERVED("Observed"),
    SAMPLED("Sampled"),
    UNAVAILABLE("Unavailable"),
}

enum class RuntimeSessionState(val label: String) {
    IDLE("Idle"),
    NEGOTIATING("Negotiating"),
    AWAITING_CONSENT("Awaiting Consent"),
    ACTIVE("Active"),
    PAUSED("Paused"),
    STOPPING("Stopping"),
    STOPPED("Stopped"),
    TARGET_EXITED("Target Exited"),
    INTERRUPTED("Interrupted"),
    FAILED("Failed"),
    UNSUPPORTED("Unsupported"),
    ;

    val isRunningOrActive: Boolean
        get() = this == ACTIVE || this == PAUSED || this == STOPPING
}

enum class RuntimeEventCategory(val label: String) {
    SESSION_LIFECYCLE("Session Lifecycle"),
    METHOD_TRACE("Method Trace"),
    EXCEPTION("Exception"),
    NETWORK_METADATA("Network Meta"),
    FILE_DATABASE_METADATA("File/DB Meta"),
    UI_CALLBACK("UI Callback"),
    CUSTOM_PROBE("Custom Probe"),
}

enum class RuntimeDiagnosticFlag(val label: String) {
    NONE("Clean"),
    PRIVACY_REDACTED("Redacted"),
    OUT_OF_ORDER_TIMESTAMP("Out-of-Order Clock"),
    DUPLICATE_TIMESTAMP("Duplicate Timestamp"),
    MALFORMED_PAYLOAD_RECOVERED("Malformed Recovered"),
    DROPPED_OVERFLOW_SUMMARY("Overflow Drops"),
    SAMPLED_BY_POLICY("Sampled"),
    STORAGE_QUOTA_TRIMMED("Quota Trimmed"),
}

enum class InstrumentationMode(val label: String) {
    AUTO_NEGOTIATED("Auto-Negotiated"),
    OS_SESSION_TELEMETRY("OS Session Telemetry"),
    AUTHORIZED_DEBUG_PROBE("Authorized Debug Probe"),
    SELF_TEST_TARGET("Built-In Self-Test Target"),
}

data class InstrumentationPermissionRequirement(
    val permissionName: String,
    val isGranted: Boolean,
    val isRequired: Boolean,
    val rationale: String,
)

data class CategoryCapability(
    val category: RuntimeEventCategory,
    val provenance: RuntimeProvenance,
    val detail: String,
)

data class InstrumentationCapabilities(
    val providerId: String,
    val providerName: String,
    val providerVersion: String,
    val mode: InstrumentationMode,
    val isAvailable: Boolean,
    val supportsPauseResume: Boolean,
    val requiresDebuggableTarget: Boolean,
    val requiresRoot: Boolean,
    val targetPackageName: String?,
    val isTargetDebuggable: Boolean,
    val categoryMatrix: List<CategoryCapability>,
    val permissionRequirements: List<InstrumentationPermissionRequirement>,
    val unsupportedReasons: List<String>,
    val feasibilitySummary: String,
) {
    val supportedCategories: Set<RuntimeEventCategory>
        get() = categoryMatrix
            .filter { it.provenance != RuntimeProvenance.UNAVAILABLE }
            .map { it.category }
            .toSet()

    val unavailableCategories: List<CategoryCapability>
        get() = categoryMatrix.filter { it.provenance == RuntimeProvenance.UNAVAILABLE }
}

data class InstrumentationRequest(
    val sessionId: String,
    val projectId: ProjectId,
    val targetPackageName: String,
    val mode: InstrumentationMode,
    val enabledCategories: Set<RuntimeEventCategory>,
    val queueCapacity: Int = DEFAULT_QUEUE_CAPACITY,
    val maxStoredEventsPerProject: Int = DEFAULT_MAX_EVENTS_PER_PROJECT,
    val samplingIntervalMs: Long = 0L,
    val launchSelfTestTarget: Boolean = false,
) {
    companion object {
        const val DEFAULT_QUEUE_CAPACITY = 128
        const val DEFAULT_MAX_EVENTS_PER_PROJECT = 2_000
    }
}

data class InstrumentationDiagnostic(
    val code: String,
    val severity: String,
    val message: String,
    val detail: String? = null,
    val timestampEpochMs: Long = System.currentTimeMillis(),
)

/**
 * Unnormalized event emitted by an [InstrumentationProvider] before validation, clock check,
 * redaction, and schema assignment.
 */
data class RawProviderEvent(
    val eventId: String? = null,
    val monotonicNanos: Long,
    val wallClockEpochMs: Long,
    val packageName: String?,
    val targetPackageVersionCode: Long? = null,
    val processId: Int? = null,
    val threadName: String? = null,
    val rawCategoryName: String,
    val classOrComponent: String? = null,
    val methodOrAction: String? = null,
    val dexFileName: String? = null,
    val dexMethodIndex: Int? = null,
    val methodDescriptor: String? = null,
    val instructionOffset: Int? = null,
    val sourceLineHint: Int? = null,
    val durationMicros: Long? = null,
    val exceptionType: String? = null,
    val detailText: String? = null,
    val provenance: RuntimeProvenance = RuntimeProvenance.OBSERVED,
    val isSampled: Boolean = false,
    val providerDiagnosticsNote: String? = null,
)

/**
 * Typed, versioned (schema v2) normalized runtime event persisted and streamed to the UI.
 */
data class RuntimeEvent(
    val eventId: String,
    val schemaVersion: Int = CURRENT_SCHEMA_VERSION,
    val sessionId: String,
    val projectId: ProjectId,
    val sequenceNumber: Long,
    val monotonicNanos: Long,
    val wallClockEpochMs: Long,
    val packageName: String,
    val targetPackageVersionCode: Long? = null,
    val processId: Int?,
    val threadName: String?,
    val category: RuntimeEventCategory,
    val classOrComponent: String?,
    val methodOrAction: String,
    val dexFileName: String? = null,
    val dexMethodIndex: Int? = null,
    val methodDescriptor: String? = null,
    val instructionOffset: Int? = null,
    val sourceLineHint: Int? = null,
    val durationMicros: Long?,
    val exceptionType: String?,
    val sanitizedDetail: String?,
    val providerId: String,
    val providerVersion: String,
    val provenance: RuntimeProvenance,
    val droppedSincePrevious: Long,
    val diagnosticFlags: List<RuntimeDiagnosticFlag>,
    val providerDiagnosticsNote: String? = null,
) {
    companion object {
        const val CURRENT_SCHEMA_VERSION = 2
    }
}

data class InstrumentationSessionRecord(
    val sessionId: String,
    val projectId: ProjectId,
    val providerId: String,
    val providerName: String,
    val providerVersion: String,
    val mode: InstrumentationMode,
    val targetPackageName: String,
    val state: RuntimeSessionState,
    val supportsPauseResume: Boolean,
    val enabledCategories: List<RuntimeEventCategory>,
    val totalObservedEvents: Long,
    val totalDroppedEvents: Long,
    val startedAtEpochMs: Long,
    val updatedAtEpochMs: Long,
    val endedAtEpochMs: Long? = null,
    val lastFailureReason: String? = null,
    val diagnosticsSummary: List<String> = emptyList(),
)

data class RuntimeConsentRequest(
    val projectId: ProjectId,
    val targetPackageName: String,
    val capabilities: InstrumentationCapabilities,
    val mode: InstrumentationMode,
    val enabledCategories: Set<RuntimeEventCategory>,
    val redactionGuarantee: String,
    val storageQuotaEvents: Int,
)
