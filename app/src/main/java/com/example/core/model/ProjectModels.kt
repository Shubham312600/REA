package com.example.core.model

import com.example.core.common.AppError
import com.example.core.logging.LogLevel
import com.example.core.security.SecurityLimits

/**
 * Strongly typed identifier for an indexed local workspace project.
 */
data class ProjectId(val value: String)

enum class ProjectAnalysisStatus(val label: String) {
    NOT_ANALYZED("Not Analyzed"),
    INDEXED("Indexed"),
    IN_PROGRESS("Analyzing"),
    FAILED("Analysis Failed"),
}

enum class ProjectSortOrder {
    RECENTLY_ADDED,
    NAME,
    SIZE,
}

enum class SessionType(val label: String) {
    STATIC_ANALYSIS("Analysis"),
    RUNTIME_SESSION("Runtime"),
}

enum class WorkspaceLayoutMode {
    AUTO_ADAPTIVE,
    COMPACT_TABS,
    SPLIT_PANELS,
}

enum class ApkContainerType(val label: String, val extension: String) {
    APK("APK", ".apk"),
    APKS("Split APKS", ".apks"),
    XAPK("XAPK", ".xapk"),
    UNKNOWN("Unknown", ""),
}

enum class ValidationStatus(val label: String) {
    UNVALIDATED("Unvalidated"),
    VALID("Valid"),
    VALID_WITH_WARNINGS("Valid with Warnings"),
    INVALID("Invalid"),
}

enum class ProjectLifecycleState(val label: String) {
    IMPORTED("Imported"),
    READY("Ready"),
    FAILED("Failed"),
    WORKING_DATA_CLEARED("Working Copy Cleared"),
}

enum class ProjectArtifactType(val label: String) {
    SOURCE_ARCHIVE("Source Archive"),
    BASE_APK("Base APK"),
    CONFIG_SPLIT_APK("Config Split"),
    FEATURE_SPLIT_APK("Feature Split"),
    EXTRACTED_METADATA("Metadata Summary"),
}

/**
 * Persistent artifact owned by a local project beneath its app-private workspace directory.
 */
data class ProjectArtifact(
    val artifactId: String,
    val projectId: ProjectId,
    val artifactType: ProjectArtifactType,
    val relativePrivatePath: String,
    val sha256Hex: String,
    val byteSize: Long,
    val splitIdentifier: String? = null,
)

/**
 * Read-only metadata describing a user-selected APK file obtained via Storage Access Framework.
 * Contains no Android framework types so it stays portable across domain and JVM test layers.
 */
data class ImportedFileMetadata(
    val displayName: String,
    val byteSize: Long,
    val mimeType: String,
    val sha256Hex: String?,
    val sourceUriReference: String,
    val importedAtEpochMs: Long,
    val isReadOnlySource: Boolean = true,
)

/**
 * Domain model representing a local APK inspection project stored inside app-private storage.
 */
data class InspectorProject(
    val id: ProjectId,
    val name: String,
    val packageNameHint: String?,
    val versionName: String? = null,
    val versionCode: Long? = null,
    val minSdkVersion: Int? = null,
    val targetSdkVersion: Int? = null,
    val appLabel: String? = null,
    val containerType: ApkContainerType = ApkContainerType.APK,
    val internalSourceCopyPath: String? = null,
    val dexCount: Int = 0,
    val nativeAbis: List<String> = emptyList(),
    val splitCount: Int = 0,
    val validationStatus: ValidationStatus = ValidationStatus.UNVALIDATED,
    val warningsSummary: String? = null,
    val projectState: ProjectLifecycleState = ProjectLifecycleState.READY,
    val analysisStatus: ProjectAnalysisStatus = ProjectAnalysisStatus.NOT_ANALYZED,
    val latestExtractionStatus: com.example.extraction.ExtractionStatus? = null,
    val latestExtractionVersion: Int = 0,
    val fileMetadata: ImportedFileMetadata,
    val workspaceRelativePath: String,
    val createdAtEpochMs: Long,
    val lastOpenedAtEpochMs: Long,
)

/**
 * Lifecycle state for an asynchronous static-analysis or workspace job.
 */
sealed interface AnalysisJobState {
    data object Idle : AnalysisJobState
    data object Queued : AnalysisJobState
    data class Running(
        val progressPercent: Int,
        val stageLabel: String,
    ) : AnalysisJobState

    data class Succeeded(val completedAtEpochMs: Long) : AnalysisJobState
    data object Cancelled : AnalysisJobState
    data class Failed(val error: AppError) : AnalysisJobState
}

/**
 * Persistent record tracking a project's background or interactive analysis job.
 */
data class AnalysisJobRecord(
    val jobId: String,
    val projectId: ProjectId,
    val projectName: String? = null,
    val sessionType: SessionType = SessionType.STATIC_ANALYSIS,
    val jobType: String,
    val state: AnalysisJobState,
    val createdAtEpochMs: Long,
    val updatedAtEpochMs: Long,
)

/**
 * Real recorded workstation action (settings changed, project renamed/removed, logs cleared, etc.).
 * Never populated with synthetic or fabricated APK analysis data.
 */
data class ActivityEventRecord(
    val id: Long,
    val actionTitle: String,
    val detail: String,
    val timestampEpochMs: Long,
)

/**
 * High-level status for deferrable or long-running background operations (e.g., WorkManager in Part 03+).
 */
sealed interface BackgroundOperationStatus {
    val operationId: String

    data class Idle(override val operationId: String) : BackgroundOperationStatus
    data class Scheduled(override val operationId: String, val summary: String) : BackgroundOperationStatus
    data class InProgress(
        override val operationId: String,
        val summary: String,
        val progressPercent: Int?,
    ) : BackgroundOperationStatus

    data class Completed(
        override val operationId: String,
        val completedAtEpochMs: Long,
    ) : BackgroundOperationStatus

    data class Cancelled(override val operationId: String) : BackgroundOperationStatus
    data class Failed(
        override val operationId: String,
        val error: AppError,
    ) : BackgroundOperationStatus
}

enum class ThemeMode {
    DARK,
    LIGHT,
    SYSTEM,
}

enum class SecurityLimitPreset {
    CONSERVATIVE,
    STANDARD,
    WORKSTATION,
}

/**
 * Persisted user preferences for workstation appearance, workspace layout, logging,
 * and untrusted-input resource limits.
 */
data class AppSettings(
    val themeMode: ThemeMode = ThemeMode.DARK,
    val defaultWorkspaceLayout: WorkspaceLayoutMode = WorkspaceLayoutMode.AUTO_ADAPTIVE,
    val loggingEnabled: Boolean = true,
    val minimumLogLevel: LogLevel = LogLevel.INFO,
    val securityLimitPreset: SecurityLimitPreset = SecurityLimitPreset.STANDARD,
    val securityLimits: SecurityLimits = SecurityLimits.fromPreset(SecurityLimitPreset.STANDARD),
)

/**
 * Snapshot of app-private local workspace and diagnostics storage metrics.
 */
data class WorkspaceStorageSummary(
    val workspacePathLabel: String,
    val availableBytes: Long,
    val usedWorkspaceBytes: Long,
    val usedDiagnosticsBytes: Long = 0L,
    val isWritable: Boolean,
)
