package com.example.data.database

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import com.example.core.common.AppError
import com.example.core.model.ActivityEventRecord
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AnalysisJobState
import com.example.core.model.ApkContainerType
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ProjectId
import com.example.core.model.ProjectLifecycleState
import com.example.core.model.SessionType
import com.example.core.model.ValidationStatus
import com.example.extraction.ArtifactExtractionStatus
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.extraction.ExtractionStatus
import com.example.extraction.ExtractionWarning
import com.example.extraction.ManifestDecodeStatus
import org.json.JSONArray
import org.json.JSONObject

@Entity(tableName = "projects")
data class ProjectEntity(
    @PrimaryKey
    @ColumnInfo(name = "id")
    val id: String,
    @ColumnInfo(name = "name")
    val name: String,
    @ColumnInfo(name = "package_name_hint")
    val packageNameHint: String?,
    @ColumnInfo(name = "version_name")
    val versionName: String? = null,
    @ColumnInfo(name = "version_code")
    val versionCode: Long? = null,
    @ColumnInfo(name = "min_sdk_version")
    val minSdkVersion: Int? = null,
    @ColumnInfo(name = "target_sdk_version")
    val targetSdkVersion: Int? = null,
    @ColumnInfo(name = "app_label")
    val appLabel: String? = null,
    @ColumnInfo(name = "container_type")
    val containerType: String = ApkContainerType.APK.name,
    @ColumnInfo(name = "internal_source_copy_path")
    val internalSourceCopyPath: String? = null,
    @ColumnInfo(name = "dex_count")
    val dexCount: Int = 0,
    @ColumnInfo(name = "native_abis_csv")
    val nativeAbisCsv: String = "",
    @ColumnInfo(name = "split_count")
    val splitCount: Int = 0,
    @ColumnInfo(name = "validation_status")
    val validationStatus: String = ValidationStatus.UNVALIDATED.name,
    @ColumnInfo(name = "warnings_summary")
    val warningsSummary: String? = null,
    @ColumnInfo(name = "project_state")
    val projectState: String = ProjectLifecycleState.READY.name,
    @ColumnInfo(name = "analysis_status")
    val analysisStatus: String = ProjectAnalysisStatus.NOT_ANALYZED.name,
    @ColumnInfo(name = "extraction_status")
    val extractionStatus: String? = null,
    @ColumnInfo(name = "latest_extraction_version")
    val latestExtractionVersion: Int = 0,
    @ColumnInfo(name = "file_display_name")
    val fileDisplayName: String,
    @ColumnInfo(name = "file_byte_size")
    val fileByteSize: Long,
    @ColumnInfo(name = "file_mime_type")
    val fileMimeType: String,
    @ColumnInfo(name = "file_sha256_hex")
    val fileSha256Hex: String?,
    @ColumnInfo(name = "source_uri_reference")
    val sourceUriReference: String,
    @ColumnInfo(name = "imported_at_epoch_ms")
    val importedAtEpochMs: Long,
    @ColumnInfo(name = "workspace_relative_path")
    val workspaceRelativePath: String,
    @ColumnInfo(name = "created_at_epoch_ms")
    val createdAtEpochMs: Long,
    @ColumnInfo(name = "last_opened_at_epoch_ms")
    val lastOpenedAtEpochMs: Long,
) {
    fun toDomain(): InspectorProject = InspectorProject(
        id = ProjectId(id),
        name = name,
        packageNameHint = packageNameHint,
        versionName = versionName,
        versionCode = versionCode,
        minSdkVersion = minSdkVersion,
        targetSdkVersion = targetSdkVersion,
        appLabel = appLabel,
        containerType = runCatching { ApkContainerType.valueOf(containerType) }
            .getOrDefault(ApkContainerType.APK),
        internalSourceCopyPath = internalSourceCopyPath,
        dexCount = dexCount,
        nativeAbis = nativeAbisCsv.split(',').map { it.trim() }.filter { it.isNotEmpty() },
        splitCount = splitCount,
        validationStatus = runCatching { ValidationStatus.valueOf(validationStatus) }
            .getOrDefault(ValidationStatus.UNVALIDATED),
        warningsSummary = warningsSummary,
        projectState = runCatching { ProjectLifecycleState.valueOf(projectState) }
            .getOrDefault(ProjectLifecycleState.READY),
        analysisStatus = runCatching { ProjectAnalysisStatus.valueOf(analysisStatus) }
            .getOrDefault(ProjectAnalysisStatus.NOT_ANALYZED),
        latestExtractionStatus = extractionStatus?.let { raw ->
            runCatching { ExtractionStatus.valueOf(raw) }.getOrNull()
        },
        latestExtractionVersion = latestExtractionVersion,
        fileMetadata = ImportedFileMetadata(
            displayName = fileDisplayName,
            byteSize = fileByteSize,
            mimeType = fileMimeType,
            sha256Hex = fileSha256Hex,
            sourceUriReference = sourceUriReference,
            importedAtEpochMs = importedAtEpochMs,
            isReadOnlySource = true,
        ),
        workspaceRelativePath = workspaceRelativePath,
        createdAtEpochMs = createdAtEpochMs,
        lastOpenedAtEpochMs = lastOpenedAtEpochMs,
    )

    companion object {
        fun fromDomain(project: InspectorProject): ProjectEntity = ProjectEntity(
            id = project.id.value,
            name = project.name,
            packageNameHint = project.packageNameHint,
            versionName = project.versionName,
            versionCode = project.versionCode,
            minSdkVersion = project.minSdkVersion,
            targetSdkVersion = project.targetSdkVersion,
            appLabel = project.appLabel,
            containerType = project.containerType.name,
            internalSourceCopyPath = project.internalSourceCopyPath,
            dexCount = project.dexCount,
            nativeAbisCsv = project.nativeAbis.joinToString(","),
            splitCount = project.splitCount,
            validationStatus = project.validationStatus.name,
            warningsSummary = project.warningsSummary,
            projectState = project.projectState.name,
            analysisStatus = project.analysisStatus.name,
            extractionStatus = project.latestExtractionStatus?.name,
            latestExtractionVersion = project.latestExtractionVersion,
            fileDisplayName = project.fileMetadata.displayName,
            fileByteSize = project.fileMetadata.byteSize,
            fileMimeType = project.fileMetadata.mimeType,
            fileSha256Hex = project.fileMetadata.sha256Hex,
            sourceUriReference = project.fileMetadata.sourceUriReference,
            importedAtEpochMs = project.fileMetadata.importedAtEpochMs,
            workspaceRelativePath = project.workspaceRelativePath,
            createdAtEpochMs = project.createdAtEpochMs,
            lastOpenedAtEpochMs = project.lastOpenedAtEpochMs,
        )
    }
}

@Entity(
    tableName = "project_artifacts",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["project_id"])],
)
data class ProjectArtifactEntity(
    @PrimaryKey
    @ColumnInfo(name = "artifact_id")
    val artifactId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "artifact_type")
    val artifactType: String,
    @ColumnInfo(name = "relative_private_path")
    val relativePrivatePath: String,
    @ColumnInfo(name = "sha256_hex")
    val sha256Hex: String,
    @ColumnInfo(name = "byte_size")
    val byteSize: Long,
    @ColumnInfo(name = "split_identifier")
    val splitIdentifier: String? = null,
) {
    fun toDomain(): ProjectArtifact = ProjectArtifact(
        artifactId = artifactId,
        projectId = ProjectId(projectId),
        artifactType = runCatching { ProjectArtifactType.valueOf(artifactType) }
            .getOrDefault(ProjectArtifactType.SOURCE_ARCHIVE),
        relativePrivatePath = relativePrivatePath,
        sha256Hex = sha256Hex,
        byteSize = byteSize,
        splitIdentifier = splitIdentifier,
    )

    companion object {
        fun fromDomain(artifact: ProjectArtifact): ProjectArtifactEntity = ProjectArtifactEntity(
            artifactId = artifact.artifactId,
            projectId = artifact.projectId.value,
            artifactType = artifact.artifactType.name,
            relativePrivatePath = artifact.relativePrivatePath,
            sha256Hex = artifact.sha256Hex,
            byteSize = artifact.byteSize,
            splitIdentifier = artifact.splitIdentifier,
        )
    }
}

@Entity(
    tableName = "analysis_jobs",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["project_id"])],
)
data class AnalysisJobEntity(
    @PrimaryKey
    @ColumnInfo(name = "job_id")
    val jobId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "session_type")
    val sessionType: String = SessionType.STATIC_ANALYSIS.name,
    @ColumnInfo(name = "job_type")
    val jobType: String,
    @ColumnInfo(name = "state_code")
    val stateCode: String,
    @ColumnInfo(name = "progress_percent")
    val progressPercent: Int,
    @ColumnInfo(name = "stage_label")
    val stageLabel: String?,
    @ColumnInfo(name = "error_diagnostic_id")
    val errorDiagnosticId: String?,
    @ColumnInfo(name = "error_message")
    val errorMessage: String?,
    @ColumnInfo(name = "created_at_epoch_ms")
    val createdAtEpochMs: Long,
    @ColumnInfo(name = "updated_at_epoch_ms")
    val updatedAtEpochMs: Long,
) {
    fun toDomain(projectName: String? = null): AnalysisJobRecord {
        val mappedState = when (stateCode) {
            "QUEUED" -> AnalysisJobState.Queued
            "RUNNING" -> AnalysisJobState.Running(
                progressPercent = progressPercent.coerceIn(0, 100),
                stageLabel = stageLabel.orEmpty(),
            )
            "SUCCEEDED" -> AnalysisJobState.Succeeded(completedAtEpochMs = updatedAtEpochMs)
            "CANCELLED" -> AnalysisJobState.Cancelled
            "FAILED" -> AnalysisJobState.Failed(
                AppError.InternalFailure(
                    userMessage = errorMessage ?: "Analysis job failed.",
                    diagnosticId = errorDiagnosticId ?: "INT-JOBFAIL",
                ),
            )
            else -> AnalysisJobState.Idle
        }
        return AnalysisJobRecord(
            jobId = jobId,
            projectId = ProjectId(projectId),
            projectName = projectName,
            sessionType = runCatching { SessionType.valueOf(sessionType) }
                .getOrDefault(SessionType.STATIC_ANALYSIS),
            jobType = jobType,
            state = mappedState,
            createdAtEpochMs = createdAtEpochMs,
            updatedAtEpochMs = updatedAtEpochMs,
        )
    }

    companion object {
        fun fromDomain(record: AnalysisJobRecord): AnalysisJobEntity {
            val (code, percent, stage, diagId, errMsg) = when (val state = record.state) {
                AnalysisJobState.Idle -> JobStateTuple("IDLE", 0, null, null, null)
                AnalysisJobState.Queued -> JobStateTuple("QUEUED", 0, "Queued", null, null)
                is AnalysisJobState.Running -> JobStateTuple("RUNNING", state.progressPercent, state.stageLabel, null, null)
                is AnalysisJobState.Succeeded -> JobStateTuple("SUCCEEDED", 100, "Completed", null, null)
                AnalysisJobState.Cancelled -> JobStateTuple("CANCELLED", 0, "Cancelled", null, null)
                is AnalysisJobState.Failed -> JobStateTuple(
                    "FAILED",
                    0,
                    "Failed",
                    state.error.diagnosticId,
                    state.error.userMessage,
                )
            }
            return AnalysisJobEntity(
                jobId = record.jobId,
                projectId = record.projectId.value,
                sessionType = record.sessionType.name,
                jobType = record.jobType,
                stateCode = code,
                progressPercent = percent,
                stageLabel = stage,
                errorDiagnosticId = diagId,
                errorMessage = errMsg,
                createdAtEpochMs = record.createdAtEpochMs,
                updatedAtEpochMs = record.updatedAtEpochMs,
            )
        }
    }

    private data class JobStateTuple(
        val code: String,
        val percent: Int,
        val stage: String?,
        val diagId: String?,
        val errMsg: String?,
    )
}

@Entity(tableName = "activity_events")
data class ActivityEventEntity(
    @PrimaryKey(autoGenerate = true)
    @ColumnInfo(name = "id")
    val id: Long = 0L,
    @ColumnInfo(name = "action_title")
    val actionTitle: String,
    @ColumnInfo(name = "detail")
    val detail: String,
    @ColumnInfo(name = "timestamp_epoch_ms")
    val timestampEpochMs: Long,
) {
    fun toDomain(): ActivityEventRecord = ActivityEventRecord(
        id = id,
        actionTitle = actionTitle,
        detail = detail,
        timestampEpochMs = timestampEpochMs,
    )
}

@Entity(
    tableName = "extracted_artifacts",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["project_id", "extraction_version"]),
        Index(value = ["project_id", "category"]),
    ],
)
data class ExtractedArtifactEntity(
    @PrimaryKey
    @ColumnInfo(name = "artifact_id")
    val artifactId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "extraction_version")
    val extractionVersion: Int,
    @ColumnInfo(name = "category")
    val category: String,
    @ColumnInfo(name = "subcategory")
    val subcategory: String?,
    @ColumnInfo(name = "original_entry_path")
    val originalEntryPath: String,
    @ColumnInfo(name = "safe_relative_output_path")
    val safeRelativeOutputPath: String,
    @ColumnInfo(name = "byte_size")
    val byteSize: Long,
    @ColumnInfo(name = "sha256_hex")
    val sha256Hex: String,
    @ColumnInfo(name = "extraction_status")
    val extractionStatus: String,
    @ColumnInfo(name = "decoder_status")
    val decoderStatus: String?,
    @ColumnInfo(name = "warnings_json")
    val warningsJson: String,
    @ColumnInfo(name = "created_at_epoch_ms")
    val createdAtEpochMs: Long,
) {
    fun toDomain(): ExtractedArtifactRecord = ExtractedArtifactRecord(
        artifactId = artifactId,
        projectId = ProjectId(projectId),
        extractionVersion = extractionVersion,
        category = runCatching { ExtractedArtifactCategory.valueOf(category) }
            .getOrDefault(ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED),
        subcategory = subcategory,
        originalEntryPath = originalEntryPath,
        safeRelativeOutputPath = safeRelativeOutputPath,
        byteSize = byteSize,
        sha256Hex = sha256Hex,
        extractionStatus = runCatching { ArtifactExtractionStatus.valueOf(extractionStatus) }
            .getOrDefault(ArtifactExtractionStatus.EXTRACTED),
        decoderStatus = decoderStatus,
        warnings = decodeStringListJson(warningsJson),
        createdAtEpochMs = createdAtEpochMs,
    )

    companion object {
        fun fromDomain(record: ExtractedArtifactRecord): ExtractedArtifactEntity = ExtractedArtifactEntity(
            artifactId = record.artifactId,
            projectId = record.projectId.value,
            extractionVersion = record.extractionVersion,
            category = record.category.name,
            subcategory = record.subcategory,
            originalEntryPath = record.originalEntryPath,
            safeRelativeOutputPath = record.safeRelativeOutputPath,
            byteSize = record.byteSize,
            sha256Hex = record.sha256Hex,
            extractionStatus = record.extractionStatus.name,
            decoderStatus = record.decoderStatus,
            warningsJson = JSONArray(record.warnings).toString(),
            createdAtEpochMs = record.createdAtEpochMs,
        )

        private fun decodeStringListJson(raw: String): List<String> = runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { i -> arr.optString(i) }.filter { it.isNotEmpty() }
        }.getOrDefault(emptyList())
    }
}

@Entity(
    tableName = "extraction_reports",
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
data class ExtractionReportEntity(
    @PrimaryKey
    @ColumnInfo(name = "report_id")
    val reportId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "extraction_version")
    val extractionVersion: Int,
    @ColumnInfo(name = "status")
    val status: String,
    @ColumnInfo(name = "manifest_decode_status")
    val manifestDecodeStatus: String,
    @ColumnInfo(name = "dex_count")
    val dexCount: Int,
    @ColumnInfo(name = "dex_total_bytes")
    val dexTotalBytes: Long,
    @ColumnInfo(name = "resource_count")
    val resourceCount: Int,
    @ColumnInfo(name = "resource_total_bytes")
    val resourceTotalBytes: Long,
    @ColumnInfo(name = "asset_count")
    val assetCount: Int,
    @ColumnInfo(name = "asset_total_bytes")
    val assetTotalBytes: Long,
    @ColumnInfo(name = "native_lib_count")
    val nativeLibCount: Int,
    @ColumnInfo(name = "native_lib_total_bytes")
    val nativeLibTotalBytes: Long,
    @ColumnInfo(name = "native_abis_csv")
    val nativeAbisCsv: String,
    @ColumnInfo(name = "unknown_native_abis_csv")
    val unknownNativeAbisCsv: String,
    @ColumnInfo(name = "other_entry_count")
    val otherEntryCount: Int,
    @ColumnInfo(name = "unknown_entry_count")
    val unknownEntryCount: Int,
    @ColumnInfo(name = "total_extracted_artifacts")
    val totalExtractedArtifacts: Int,
    @ColumnInfo(name = "total_extracted_bytes")
    val totalExtractedBytes: Long,
    @ColumnInfo(name = "warnings_json")
    val warningsJson: String,
    @ColumnInfo(name = "manifest_summary_json_path")
    val manifestSummaryJsonPath: String?,
    @ColumnInfo(name = "report_json_path")
    val reportJsonPath: String?,
    @ColumnInfo(name = "error_diagnostic_id")
    val errorDiagnosticId: String?,
    @ColumnInfo(name = "error_message")
    val errorMessage: String?,
    @ColumnInfo(name = "duration_ms")
    val durationMs: Long,
    @ColumnInfo(name = "started_at_epoch_ms")
    val startedAtEpochMs: Long,
    @ColumnInfo(name = "completed_at_epoch_ms")
    val completedAtEpochMs: Long?,
) {
    fun toDomain(): ExtractionReport = ExtractionReport(
        reportId = reportId,
        projectId = ProjectId(projectId),
        extractionVersion = extractionVersion,
        status = runCatching { ExtractionStatus.valueOf(status) }.getOrDefault(ExtractionStatus.FAILED),
        manifestDecodeStatus = runCatching { ManifestDecodeStatus.valueOf(manifestDecodeStatus) }
            .getOrDefault(ManifestDecodeStatus.NOT_RUN),
        dexCount = dexCount,
        dexTotalBytes = dexTotalBytes,
        resourceCount = resourceCount,
        resourceTotalBytes = resourceTotalBytes,
        assetCount = assetCount,
        assetTotalBytes = assetTotalBytes,
        nativeLibCount = nativeLibCount,
        nativeLibTotalBytes = nativeLibTotalBytes,
        nativeAbis = nativeAbisCsv.split(',').map { it.trim() }.filter { it.isNotEmpty() },
        unknownNativeAbis = unknownNativeAbisCsv.split(',').map { it.trim() }.filter { it.isNotEmpty() },
        otherEntryCount = otherEntryCount,
        unknownEntryCount = unknownEntryCount,
        totalExtractedArtifacts = totalExtractedArtifacts,
        totalExtractedBytes = totalExtractedBytes,
        warnings = decodeWarningsJson(warningsJson),
        manifestSummaryJsonPath = manifestSummaryJsonPath,
        reportJsonPath = reportJsonPath,
        errorDiagnosticId = errorDiagnosticId,
        errorMessage = errorMessage,
        durationMs = durationMs,
        startedAtEpochMs = startedAtEpochMs,
        completedAtEpochMs = completedAtEpochMs,
    )

    companion object {
        fun fromDomain(report: ExtractionReport): ExtractionReportEntity = ExtractionReportEntity(
            reportId = report.reportId,
            projectId = report.projectId.value,
            extractionVersion = report.extractionVersion,
            status = report.status.name,
            manifestDecodeStatus = report.manifestDecodeStatus.name,
            dexCount = report.dexCount,
            dexTotalBytes = report.dexTotalBytes,
            resourceCount = report.resourceCount,
            resourceTotalBytes = report.resourceTotalBytes,
            assetCount = report.assetCount,
            assetTotalBytes = report.assetTotalBytes,
            nativeLibCount = report.nativeLibCount,
            nativeLibTotalBytes = report.nativeLibTotalBytes,
            nativeAbisCsv = report.nativeAbis.joinToString(","),
            unknownNativeAbisCsv = report.unknownNativeAbis.joinToString(","),
            otherEntryCount = report.otherEntryCount,
            unknownEntryCount = report.unknownEntryCount,
            totalExtractedArtifacts = report.totalExtractedArtifacts,
            totalExtractedBytes = report.totalExtractedBytes,
            warningsJson = encodeWarningsJson(report.warnings),
            manifestSummaryJsonPath = report.manifestSummaryJsonPath,
            reportJsonPath = report.reportJsonPath,
            errorDiagnosticId = report.errorDiagnosticId,
            errorMessage = report.errorMessage,
            durationMs = report.durationMs,
            startedAtEpochMs = report.startedAtEpochMs,
            completedAtEpochMs = report.completedAtEpochMs,
        )

        private fun encodeWarningsJson(warnings: List<ExtractionWarning>): String = JSONArray().apply {
            warnings.forEach { w ->
                put(
                    JSONObject().apply {
                        put("code", w.code)
                        put("title", w.title)
                        put("detail", w.detail)
                        put("entryPath", w.entryPath ?: JSONObject.NULL)
                    },
                )
            }
        }.toString()

        private fun decodeWarningsJson(raw: String): List<ExtractionWarning> = runCatching {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val obj = arr.getJSONObject(i)
                ExtractionWarning(
                    code = obj.optString("code", "WARN"),
                    title = obj.optString("title", "Warning"),
                    detail = obj.optString("detail", ""),
                    entryPath = if (obj.isNull("entryPath")) null else obj.optString("entryPath"),
                )
            }
        }.getOrDefault(emptyList())
    }
}
