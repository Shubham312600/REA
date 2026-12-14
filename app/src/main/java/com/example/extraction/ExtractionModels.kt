package com.example.extraction

import com.example.core.model.ProjectId

/**
 * Explicit lifecycle states for the incremental APK extraction pipeline.
 */
enum class ExtractionStatus(val label: String) {
    QUEUED("Queued"),
    PREPARING("Preparing"),
    EXTRACTING("Extracting"),
    VERIFYING("Verifying"),
    COMPLETED("Completed"),
    COMPLETED_WITH_WARNINGS("Completed with Warnings"),
    CANCELLED("Cancelled"),
    FAILED("Failed"),
    ;

    val isTerminal: Boolean
        get() = this == COMPLETED || this == COMPLETED_WITH_WARNINGS || this == CANCELLED || this == FAILED

    val isActive: Boolean
        get() = this == QUEUED || this == PREPARING || this == EXTRACTING || this == VERIFYING
}

/**
 * Classification categories for extracted APK entries.
 */
enum class ExtractedArtifactCategory(
    val label: String,
    val outputFolder: String,
) {
    MANIFEST("Manifest", "manifest"),
    DEX("DEX Files", "dex"),
    RESOURCE_TABLE("Resource Table", "resources"),
    RESOURCE("Resources", "resources"),
    ASSET("Assets", "assets"),
    NATIVE_LIBRARY("Native Libraries", "native"),
    OTHER_KNOWN("Packaged Entries", "other"),
    UNKNOWN_OR_UNSUPPORTED("Unknown / Unsupported", "other"),
}

/**
 * Per-artifact extraction outcome recorded in the Artifact Registry.
 */
enum class ArtifactExtractionStatus(val label: String) {
    EXTRACTED("Extracted"),
    EXTRACTED_WITH_WARNINGS("Extracted with Warnings"),
    SKIPPED("Skipped"),
    FAILED("Failed"),
}

/**
 * Decoding status for AndroidManifest.xml.
 */
enum class ManifestDecodeStatus(val label: String) {
    NOT_RUN("Not Decoded"),
    DECODED("Decoded"),
    DECODED_WITH_WARNINGS("Decoded with Warnings"),
    RAW_ONLY_FAILED("Raw Preserved (Decode Failed)"),
}

/**
 * Structured non-fatal warning recorded during extraction or manifest decoding.
 */
data class ExtractionWarning(
    val code: String,
    val title: String,
    val detail: String,
    val entryPath: String? = null,
)

/**
 * Truthful progress snapshot emitted during extraction.
 * [progressPercent] is null whenever total work cannot be measured reliably.
 */
data class ExtractionProgress(
    val status: ExtractionStatus,
    val phaseDetail: String,
    val processedEntries: Int = 0,
    val totalEntries: Int? = null,
    val processedBytes: Long = 0L,
    val totalBytes: Long? = null,
    val currentEntryName: String? = null,
) {
    val progressPercent: Int?
        get() = when {
            status == ExtractionStatus.COMPLETED || status == ExtractionStatus.COMPLETED_WITH_WARNINGS -> 100
            totalBytes != null && totalBytes > 0L -> ((processedBytes * 100L) / totalBytes).toInt().coerceIn(0, 99)
            totalEntries != null && totalEntries > 0 -> ((processedEntries * 100) / totalEntries).coerceIn(0, 99)
            else -> null
        }
}

/**
 * Persistent Artifact Registry entry representing one extracted file in app-private storage.
 */
data class ExtractedArtifactRecord(
    val artifactId: String,
    val projectId: ProjectId,
    val extractionVersion: Int,
    val category: ExtractedArtifactCategory,
    val subcategory: String? = null,
    val originalEntryPath: String,
    val safeRelativeOutputPath: String,
    val byteSize: Long,
    val sha256Hex: String,
    val extractionStatus: ArtifactExtractionStatus,
    val decoderStatus: String? = null,
    val warnings: List<String> = emptyList(),
    val createdAtEpochMs: Long,
)

/**
 * Persistent summary report for one versioned extraction run of a project.
 */
data class ExtractionReport(
    val reportId: String,
    val projectId: ProjectId,
    val extractionVersion: Int,
    val status: ExtractionStatus,
    val manifestDecodeStatus: ManifestDecodeStatus,
    val dexCount: Int = 0,
    val dexTotalBytes: Long = 0L,
    val resourceCount: Int = 0,
    val resourceTotalBytes: Long = 0L,
    val assetCount: Int = 0,
    val assetTotalBytes: Long = 0L,
    val nativeLibCount: Int = 0,
    val nativeLibTotalBytes: Long = 0L,
    val nativeAbis: List<String> = emptyList(),
    val unknownNativeAbis: List<String> = emptyList(),
    val otherEntryCount: Int = 0,
    val unknownEntryCount: Int = 0,
    val totalExtractedArtifacts: Int = 0,
    val totalExtractedBytes: Long = 0L,
    val warnings: List<ExtractionWarning> = emptyList(),
    val manifestSummaryJsonPath: String? = null,
    val reportJsonPath: String? = null,
    val errorDiagnosticId: String? = null,
    val errorMessage: String? = null,
    val durationMs: Long = 0L,
    val startedAtEpochMs: Long,
    val completedAtEpochMs: Long? = null,
)

/**
 * Verification summary checking that all registered DB artifacts exist on disk and match recorded bytes/hashes.
 */
data class ExtractionIntegrityReport(
    val projectId: ProjectId,
    val extractionVersion: Int,
    val totalRegistered: Int,
    val verifiedFiles: Int,
    val missingPaths: List<String>,
    val mismatchedPaths: List<String>,
    val cleanedTempDirs: Int,
) {
    val isHealthy: Boolean
        get() = missingPaths.isEmpty() && mismatchedPaths.isEmpty()
}

/**
 * Structured representation of decoded binary AndroidManifest.xml.
 */
data class DecodedManifestDocument(
    val packageName: String?,
    val versionName: String?,
    val versionCode: Long?,
    val minSdkVersion: Int?,
    val targetSdkVersion: Int?,
    val compileSdkVersion: Int?,
    val sharedUserId: String?,
    val splitName: String?,
    val application: DecodedApplicationInfo,
    val permissions: List<String>,
    val customPermissions: List<String>,
    val usesFeatures: List<DecodedFeatureDeclaration>,
    val activities: List<DecodedComponentInfo>,
    val services: List<DecodedComponentInfo>,
    val receivers: List<DecodedComponentInfo>,
    val providers: List<DecodedComponentInfo>,
    val metaData: List<DecodedMetaDataEntry>,
    val unknownElements: List<String>,
    val unknownManifestAttributes: Map<String, String>,
    val warnings: List<String>,
    val limitations: List<String>,
)

data class DecodedApplicationInfo(
    val name: String? = null,
    val label: String? = null,
    val labelResourceId: String? = null,
    val icon: String? = null,
    val allowBackup: Boolean? = null,
    val debuggable: Boolean? = null,
    val usesCleartextTraffic: Boolean? = null,
    val extractNativeLibs: Boolean? = null,
    val networkSecurityConfig: String? = null,
    val unknownAttributes: Map<String, String> = emptyMap(),
)

data class DecodedFeatureDeclaration(
    val name: String,
    val required: Boolean? = null,
    val glEsVersion: String? = null,
)

data class DecodedIntentFilter(
    val actions: List<String>,
    val categories: List<String>,
    val dataSchemes: List<String>,
    val dataHosts: List<String>,
    val dataMimeTypes: List<String>,
)

data class DecodedComponentInfo(
    val type: String,
    val name: String,
    val exported: Boolean? = null,
    val enabled: Boolean? = null,
    val permission: String? = null,
    val process: String? = null,
    val authorities: String? = null,
    val intentFilters: List<DecodedIntentFilter> = emptyList(),
    val metaData: List<DecodedMetaDataEntry> = emptyList(),
    val unknownAttributes: Map<String, String> = emptyMap(),
)

data class DecodedMetaDataEntry(
    val name: String,
    val value: String?,
    val resource: String?,
)

/**
 * Full extraction result returned to callers upon completion.
 */
data class ApkExtractionResult(
    val report: ExtractionReport,
    val artifacts: List<ExtractedArtifactRecord>,
    val decodedManifest: DecodedManifestDocument?,
)
