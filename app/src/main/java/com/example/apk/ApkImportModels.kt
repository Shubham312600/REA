package com.example.apk

import com.example.core.model.ApkContainerType
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ValidationStatus

/**
 * Non-fatal structural or metadata warning discovered during APK/APKS/XAPK validation.
 */
data class ImportWarning(
    val code: String,
    val title: String,
    val detail: String,
)

/**
 * Explicitly communicates the final storage disposition of the imported source file.
 */
enum class StorageOutcome(val label: String, val detail: String) {
    COPIED_WITH_SOURCE_REFERENCE(
        label = "Copied to Private Workspace • Source Reference Retained",
        detail = "An immutable working copy was saved inside app-private storage with a persistable read reference to your original file. The original file was never modified.",
    ),
    COPIED_ONLY(
        label = "Copied to Private Workspace",
        detail = "An immutable working copy was saved inside app-private storage (the provider did not grant a persistable URI token, so the private copy ensures restart persistence). The original file was never modified.",
    ),
    REJECTED_NO_COPY_KEPT(
        label = "Rejected • No Copy Kept",
        detail = "Validation failed or was cancelled. All temporary staging files were deleted and your original file was never modified.",
    ),
}

enum class ImportStage(val label: String) {
    INSPECTING_SOURCE("Inspecting source document"),
    COPYING_AND_HASHING("Streaming copy & computing SHA-256"),
    VALIDATING_CONTAINER("Validating archive structure & safety limits"),
    EXTRACTING_METADATA("Extracting binary manifest & split metadata"),
    SAVING_PROJECT("Saving project & artifact records"),
}

data class ImportProgress(
    val stage: ImportStage,
    val progressPercent: Int,
    val detail: String,
    val fileName: String? = null,
    val bytesProcessed: Long = 0L,
    val totalBytes: Long? = null,
)

/**
 * Metadata decoded directly from a binary AndroidManifest.xml without installing or loading the APK.
 */
data class ExtractedManifestMetadata(
    val packageName: String?,
    val versionName: String?,
    val versionCode: Long?,
    val minSdkVersion: Int?,
    val targetSdkVersion: Int?,
    val appLabel: String?,
    val appLabelResourceId: Int? = null,
    val splitName: String? = null,
    val isSplitRequired: Boolean = false,
)

/**
 * Validation and relationship metadata for an individual APK contained within an .apks or .xapk archive.
 */
data class SplitApkMetadata(
    val splitIdentifier: String,
    val artifactType: ProjectArtifactType,
    val archiveEntryName: String,
    val relativePrivatePath: String,
    val sha256Hex: String,
    val byteSize: Long,
    val manifest: ExtractedManifestMetadata,
    val dexCount: Int,
    val nativeAbis: List<String>,
)

/**
 * Aggregated static validation report produced by the APK container validator.
 */
data class ApkValidationSummary(
    val containerType: ApkContainerType,
    val validationStatus: ValidationStatus,
    val packageName: String?,
    val versionName: String?,
    val versionCode: Long?,
    val minSdkVersion: Int?,
    val targetSdkVersion: Int?,
    val appLabel: String?,
    val dexCount: Int,
    val nativeAbis: List<String>,
    val hasResourcesArsc: Boolean,
    val totalArchiveEntries: Int,
    val totalUncompressedBytes: Long,
    val splits: List<SplitApkMetadata>,
    val warnings: List<ImportWarning>,
)

/**
 * Complete result returned after a successful APK/APKS/XAPK import and persistence commit.
 */
data class ApkImportResult(
    val project: InspectorProject,
    val validationSummary: ApkValidationSummary,
    val artifacts: List<ProjectArtifact>,
    val storageOutcome: StorageOutcome,
    val persistablePermissionGranted: Boolean,
)
