package com.example.apk

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.AppLogger
import com.example.core.logging.LogLevel
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AnalysisJobState
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ProjectId
import com.example.core.model.ProjectLifecycleState
import com.example.core.model.SessionType
import com.example.core.security.SafePathValidator
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.ProjectRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

/**
 * End-to-end offline APK/APKS/XAPK intake engine:
 * 1. Inspects SAF document and requests optional persistable read grant
 * 2. Performs pre-flight free-storage check
 * 3. Streams source once into app-private staging while computing SHA-256 and enforcing size caps
 * 4. Validates container structure (.apk / .apks / .xapk), binary manifest, splits, and zip-bomb caps
 * 5. Promotes verified source & split copies atomically into app-private workspace storage
 * 6. Commits Project, ProjectArtifacts, Import Session, and Activity Event into Room
 * 7. Guarantees cleanup of incomplete staging/workspace files on error or cancellation
 */
class ApkImportEngine(
    private val safSourceAccess: SafSourceAccess,
    private val storageManager: WorkspaceStorageManager,
    private val storageCapacityProvider: StorageCapacityProvider,
    private val projectRepository: ProjectRepository,
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) {

    suspend fun importDocument(
        uriString: String,
        limits: SecurityLimits,
        onProgress: (ImportProgress) -> Unit = {},
    ): AppResult<ApkImportResult> = withContext(dispatchers.io) {
        val projectId = ProjectId("proj_${UUID.randomUUID().toString().replace("-", "").take(12)}")
        val startedAt = System.currentTimeMillis()
        var projectDir: File? = null
        var committed = false

        try {
            currentCoroutineContext().ensureActive()
            onProgress(
                ImportProgress(
                    stage = ImportStage.INSPECTING_SOURCE,
                    progressPercent = 5,
                    detail = "Checking document readability and permissions…",
                ),
            )

            // 1. Inspect SAF document
            val metaResult = safSourceAccess.inspectAndAcquireReadPermission(uriString)
            if (metaResult is AppResult.Failure) {
                logger.logError(TAG, metaResult.error)
                return@withContext metaResult
            }
            val sourceMeta = (metaResult as AppResult.Success).value
            val displayName = sourceMeta.displayName

            // Early extension validation before copying large unknown files
            val detectedType = ApkContainerValidator.detectContainerTypeFromName(displayName)
            if (detectedType == com.example.core.model.ApkContainerType.UNKNOWN) {
                val err = AppError.UnsupportedFile(
                    userMessage = "Unsupported file type \"$displayName\". Supported formats are .apk, .apks, and .xapk.",
                    technicalDetail = "unsupported_extension:$displayName",
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            }

            // Early size validation if provider reported a size
            sourceMeta.reportedByteSize?.let { reportedSize ->
                if (reportedSize == 0L) {
                    val err = AppError.InvalidInput(
                        userMessage = "Selected file \"$displayName\" is empty (0 bytes).",
                        technicalDetail = "reported_empty_file",
                    )
                    logger.logError(TAG, err)
                    return@withContext AppResult.Failure(err)
                }
                if (reportedSize > 0L) {
                    val sizeCheck = limits.validateApkSize(reportedSize)
                    if (sizeCheck is AppResult.Failure) {
                        logger.logError(TAG, sizeCheck.error)
                        return@withContext sizeCheck
                    }
                }
            }

            // 2. Pre-flight available storage check
            val estimatedRequiredBytes = ((sourceMeta.reportedByteSize ?: 0L).coerceAtLeast(0L) * 2L) +
                limits.minFreeStorageBufferBytes
            val availableBytes = storageCapacityProvider.availableBytes(storageManager.workspacesRoot)
            if (availableBytes < estimatedRequiredBytes) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Insufficient local storage to safely copy and validate \"$displayName\". Free up space and retry.",
                    technicalDetail = "availableBytes=$availableBytes, requiredBytes=$estimatedRequiredBytes",
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            }

            // 3. Prepare isolated app-private workspace and staging directory
            val projectDirResult = storageManager.resolveProjectWorkingDirectory(projectId.value, limits)
            if (projectDirResult is AppResult.Failure) {
                logger.logError(TAG, projectDirResult.error)
                return@withContext projectDirResult
            }
            val resolvedProjectDir = (projectDirResult as AppResult.Success).value
            projectDir = resolvedProjectDir

            val stagingDirResult = SafePathValidator.resolveSafeChild(resolvedProjectDir, "staging", limits)
            if (stagingDirResult is AppResult.Failure) return@withContext stagingDirResult
            val stagingDir = (stagingDirResult as AppResult.Success).value
            if (!stagingDir.mkdirs() && !stagingDir.exists()) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Could not create app-private staging directory.",
                    technicalDetail = "staging_mkdir_failed",
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            }

            val safeSourceFileName = sanitizeSourceFilename(displayName, detectedType.extension)
            val stagedSourceResult = SafePathValidator.resolveSafeChild(stagingDir, safeSourceFileName, limits)
            if (stagedSourceResult is AppResult.Failure) return@withContext stagedSourceResult
            val stagedSourceFile = (stagedSourceResult as AppResult.Success).value

            // 4. Single-pass streaming copy + SHA-256 calculation
            onProgress(
                ImportProgress(
                    stage = ImportStage.COPYING_AND_HASHING,
                    progressPercent = 15,
                    detail = "Copying to app-private staging & computing SHA-256…",
                    fileName = displayName,
                    bytesProcessed = 0L,
                    totalBytes = sourceMeta.reportedByteSize?.takeIf { it > 0L },
                ),
            )

            val streamResult = safSourceAccess.openInputStream(uriString)
            if (streamResult is AppResult.Failure) {
                logger.logError(TAG, streamResult.error)
                return@withContext streamResult
            }

            val digest = MessageDigest.getInstance("SHA-256")
            var copiedBytes = 0L
            try {
                (streamResult as AppResult.Success).value.use { input ->
                    FileOutputStream(stagedSourceFile).use { output ->
                        val buffer = ByteArray(COPY_BUFFER_SIZE)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val n = input.read(buffer)
                            if (n == -1) break
                            copiedBytes += n
                            if (copiedBytes > limits.maxApkSizeBytes) {
                                val err = AppError.ResourceLimitExceeded(
                                    userMessage = "File exceeds the configured ${SecurityLimits.formatMegabytes(limits.maxApkSizeBytes)} size limit.",
                                    technicalDetail = "streamedBytes=$copiedBytes, limit=${limits.maxApkSizeBytes}",
                                )
                                logger.logError(TAG, err)
                                return@withContext AppResult.Failure(err)
                            }
                            digest.update(buffer, 0, n)
                            output.write(buffer, 0, n)

                            val total = sourceMeta.reportedByteSize?.takeIf { it > 0L }
                            val copyPercent = if (total != null) {
                                15 + ((copiedBytes.toDouble() / total.toDouble()) * 30.0).toInt().coerceIn(0, 30)
                            } else {
                                30
                            }
                            onProgress(
                                ImportProgress(
                                    stage = ImportStage.COPYING_AND_HASHING,
                                    progressPercent = copyPercent,
                                    detail = "Copied ${formatCompactBytes(copiedBytes)}…",
                                    fileName = displayName,
                                    bytesProcessed = copiedBytes,
                                    totalBytes = total,
                                ),
                            )
                        }
                    }
                }
            } catch (sec: SecurityException) {
                val err = AppError.PermissionDenied(
                    userMessage = "Read permission for the selected file was revoked during transfer.",
                    technicalDetail = sec.javaClass.simpleName,
                    cause = sec,
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            } catch (io: IOException) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Read/write error while copying the selected file into private storage.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            }

            if (copiedBytes == 0L) {
                val err = AppError.InvalidInput(
                    userMessage = "Selected file \"$displayName\" is empty (0 bytes).",
                    technicalDetail = "copied_zero_bytes",
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            }

            val sourceSha256 = digest.digest().toHexString()

            // Re-check disk budget after streaming copy (guards unknown-size SAF providers)
            val postCopyAvailable = storageCapacityProvider.availableBytes(storageManager.workspacesRoot)
            if (postCopyAvailable < limits.minFreeStorageBufferBytes) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Insufficient free storage remaining after copying source file. Temporary files were cleaned up.",
                    technicalDetail = "postCopyAvailable=$postCopyAvailable, buffer=${limits.minFreeStorageBufferBytes}",
                )
                logger.logError(TAG, err)
                return@withContext AppResult.Failure(err)
            }

            // 5. Validate container structure, safety limits, splits, and binary AndroidManifest
            currentCoroutineContext().ensureActive()
            onProgress(
                ImportProgress(
                    stage = ImportStage.VALIDATING_CONTAINER,
                    progressPercent = 52,
                    detail = "Scanning archive entries, signatures, and zip-bomb limits…",
                    fileName = displayName,
                    bytesProcessed = copiedBytes,
                    totalBytes = copiedBytes,
                ),
            )

            val stagingSplitsDirResult = SafePathValidator.resolveSafeChild(stagingDir, "splits", limits)
            if (stagingSplitsDirResult is AppResult.Failure) return@withContext stagingSplitsDirResult
            val stagingSplitsDir = (stagingSplitsDirResult as AppResult.Success).value

            val validationResult = ApkContainerValidator.validateContainer(
                stagedFile = stagedSourceFile,
                displayName = displayName,
                stagingSplitsDir = stagingSplitsDir,
                sandboxRoot = resolvedProjectDir,
                limits = limits,
            )
            if (validationResult is AppResult.Failure) {
                logger.logError(TAG, validationResult.error)
                return@withContext validationResult
            }
            val summary = (validationResult as AppResult.Success).value

            currentCoroutineContext().ensureActive()
            onProgress(
                ImportProgress(
                    stage = ImportStage.EXTRACTING_METADATA,
                    progressPercent = 78,
                    detail = "Finalizing verified app-private working copy & metadata…",
                    fileName = displayName,
                    bytesProcessed = copiedBytes,
                    totalBytes = copiedBytes,
                ),
            )

            // 6. Promote staged files into permanent app-private workspace layout
            val sourceDirResult = SafePathValidator.resolveSafeChild(resolvedProjectDir, "source", limits)
            if (sourceDirResult is AppResult.Failure) return@withContext sourceDirResult
            val finalSourceDir = (sourceDirResult as AppResult.Success).value.apply { mkdirs() }

            val finalSourceRelative = "source/$safeSourceFileName"
            val finalSourceFileResult = SafePathValidator.resolveSafeChild(resolvedProjectDir, finalSourceRelative, limits)
            if (finalSourceFileResult is AppResult.Failure) return@withContext finalSourceFileResult
            val finalSourceFile = (finalSourceFileResult as AppResult.Success).value

            moveFileSafely(stagedSourceFile, finalSourceFile)

            val artifacts = ArrayList<ProjectArtifact>()
            artifacts.add(
                ProjectArtifact(
                    artifactId = "art_${UUID.randomUUID().toString().replace("-", "").take(12)}",
                    projectId = projectId,
                    artifactType = if (summary.splits.isEmpty()) ProjectArtifactType.BASE_APK else ProjectArtifactType.SOURCE_ARCHIVE,
                    relativePrivatePath = finalSourceRelative,
                    sha256Hex = sourceSha256,
                    byteSize = copiedBytes,
                    splitIdentifier = if (summary.splits.isEmpty()) "base" else null,
                ),
            )

            if (summary.splits.isNotEmpty()) {
                val finalSplitsDirResult = SafePathValidator.resolveSafeChild(resolvedProjectDir, "splits", limits)
                if (finalSplitsDirResult is AppResult.Failure) return@withContext finalSplitsDirResult
                (finalSplitsDirResult as AppResult.Success).value.mkdirs()

                for (split in summary.splits) {
                    currentCoroutineContext().ensureActive()
                    val stagedSplitFileResult = SafePathValidator.resolveSafeChild(
                        rootDirectory = stagingDir,
                        untrustedRelativePath = split.relativePrivatePath,
                        limits = limits,
                    )
                    val finalSplitFileResult = SafePathValidator.resolveSafeChild(
                        rootDirectory = resolvedProjectDir,
                        untrustedRelativePath = split.relativePrivatePath,
                        limits = limits,
                    )
                    if (stagedSplitFileResult is AppResult.Failure) return@withContext stagedSplitFileResult
                    if (finalSplitFileResult is AppResult.Failure) return@withContext finalSplitFileResult

                    moveFileSafely(
                        (stagedSplitFileResult as AppResult.Success).value,
                        (finalSplitFileResult as AppResult.Success).value,
                    )

                    artifacts.add(
                        ProjectArtifact(
                            artifactId = "art_${UUID.randomUUID().toString().replace("-", "").take(12)}",
                            projectId = projectId,
                            artifactType = split.artifactType,
                            relativePrivatePath = split.relativePrivatePath,
                            sha256Hex = split.sha256Hex,
                            byteSize = split.byteSize,
                            splitIdentifier = split.splitIdentifier,
                        ),
                    )
                }
            }

            // Write verified metadata summary JSON artifact
            val metadataDirResult = SafePathValidator.resolveSafeChild(resolvedProjectDir, "metadata", limits)
            if (metadataDirResult is AppResult.Failure) return@withContext metadataDirResult
            (metadataDirResult as AppResult.Success).value.mkdirs()

            val metadataRelative = "metadata/import_summary.json"
            val metadataFileResult = SafePathValidator.resolveSafeChild(resolvedProjectDir, metadataRelative, limits)
            if (metadataFileResult is AppResult.Failure) return@withContext metadataFileResult
            val metadataFile = (metadataFileResult as AppResult.Success).value
            val metadataBytes = buildMetadataJson(displayName, sourceSha256, copiedBytes, summary).toByteArray(Charsets.UTF_8)
            metadataFile.writeBytes(metadataBytes)
            val metadataSha = MessageDigest.getInstance("SHA-256").digest(metadataBytes).toHexString()

            artifacts.add(
                ProjectArtifact(
                    artifactId = "art_${UUID.randomUUID().toString().replace("-", "").take(12)}",
                    projectId = projectId,
                    artifactType = ProjectArtifactType.EXTRACTED_METADATA,
                    relativePrivatePath = metadataRelative,
                    sha256Hex = metadataSha,
                    byteSize = metadataBytes.size.toLong(),
                    splitIdentifier = null,
                ),
            )

            // Remove staging directory once promoted
            stagingDir.deleteRecursively()

            // 7. Save Project, Artifacts, Import Session, and Activity Event into Room
            onProgress(
                ImportProgress(
                    stage = ImportStage.SAVING_PROJECT,
                    progressPercent = 92,
                    detail = "Saving project index and artifact records…",
                    fileName = displayName,
                    bytesProcessed = copiedBytes,
                    totalBytes = copiedBytes,
                ),
            )

            val completedAt = System.currentTimeMillis()
            val projectDisplayName = summary.appLabel?.takeIf { it.isNotBlank() }
                ?: summary.packageName?.substringAfterLast('.')?.replaceFirstChar { it.uppercase(Locale.US) }
                ?: displayName.substringBeforeLast('.')

            val warningsSummaryText = summary.warnings
                .takeIf { it.isNotEmpty() }
                ?.joinToString(separator = "; ") { it.title }

            val project = InspectorProject(
                id = projectId,
                name = projectDisplayName.take(80),
                packageNameHint = summary.packageName,
                versionName = summary.versionName,
                versionCode = summary.versionCode,
                minSdkVersion = summary.minSdkVersion,
                targetSdkVersion = summary.targetSdkVersion,
                appLabel = summary.appLabel,
                containerType = summary.containerType,
                internalSourceCopyPath = finalSourceRelative,
                dexCount = summary.dexCount,
                nativeAbis = summary.nativeAbis,
                splitCount = summary.splits.size,
                validationStatus = summary.validationStatus,
                warningsSummary = warningsSummaryText,
                projectState = ProjectLifecycleState.READY,
                analysisStatus = ProjectAnalysisStatus.INDEXED,
                fileMetadata = ImportedFileMetadata(
                    displayName = displayName,
                    byteSize = copiedBytes,
                    mimeType = sourceMeta.mimeType,
                    sha256Hex = sourceSha256,
                    sourceUriReference = uriString,
                    importedAtEpochMs = completedAt,
                    isReadOnlySource = true,
                ),
                workspaceRelativePath = "workspaces/${projectId.value}",
                createdAtEpochMs = completedAt,
                lastOpenedAtEpochMs = completedAt,
            )

            val importJob = AnalysisJobRecord(
                jobId = "job_${UUID.randomUUID().toString().replace("-", "").take(12)}",
                projectId = projectId,
                projectName = project.name,
                sessionType = SessionType.STATIC_ANALYSIS,
                jobType = "Import & Validation (${summary.containerType.label})",
                state = AnalysisJobState.Succeeded(completedAtEpochMs = completedAt),
                createdAtEpochMs = startedAt,
                updatedAtEpochMs = completedAt,
            )

            val storageOutcome = if (sourceMeta.persistablePermissionGranted) {
                StorageOutcome.COPIED_WITH_SOURCE_REFERENCE
            } else {
                StorageOutcome.COPIED_ONLY
            }

            val persistResult = projectRepository.saveImportedProject(
                project = project,
                artifacts = artifacts,
                importSession = importJob,
                activityDetail = buildString {
                    append("Imported ${summary.containerType.label} \"${project.name}\"")
                    summary.packageName?.let { append(" ($it)") }
                    append(" • ${summary.validationStatus.label}")
                },
            )

            if (persistResult is AppResult.Failure) {
                logger.logError(TAG, persistResult.error)
                return@withContext persistResult
            }

            committed = true
            onProgress(
                ImportProgress(
                    stage = ImportStage.SAVING_PROJECT,
                    progressPercent = 100,
                    detail = "Import complete.",
                    fileName = displayName,
                    bytesProcessed = copiedBytes,
                    totalBytes = copiedBytes,
                ),
            )

            logger.log(
                LogLevel.INFO,
                TAG,
                "Imported project id=${project.id.value} type=${summary.containerType.name} status=${summary.validationStatus.name} warnings=${summary.warnings.size}",
            )

            AppResult.Success(
                ApkImportResult(
                    project = project,
                    validationSummary = summary,
                    artifacts = artifacts,
                    storageOutcome = storageOutcome,
                    persistablePermissionGranted = sourceMeta.persistablePermissionGranted,
                ),
            )
        } catch (cancelled: CancellationException) {
            logger.log(LogLevel.INFO, TAG, "Import cancelled by user for projectId=${projectId.value}; cleaning up staging files.")
            throw cancelled
        } catch (unexpected: Exception) {
            val err = AppError.InternalFailure(
                userMessage = "An unexpected error occurred during APK import.",
                technicalDetail = unexpected.javaClass.simpleName,
                cause = unexpected,
            )
            logger.logError(TAG, err)
            AppResult.Failure(err)
        } finally {
            if (!committed) {
                projectDir?.let { dir ->
                    runCatching {
                        if (dir.exists()) {
                            dir.deleteRecursively()
                        }
                    }
                }
            }
        }
    }

    private fun moveFileSafely(source: File, destination: File) {
        if (destination.exists()) {
            destination.delete()
        }
        if (!source.renameTo(destination)) {
            source.copyTo(destination, overwrite = true)
            source.delete()
        }
    }

    private fun sanitizeSourceFilename(displayName: String, extension: String): String {
        val base = displayName.substringAfterLast('/').substringBeforeLast('.')
        val cleaned = base.replace(Regex("[^a-zA-Z0-9._-]"), "_").take(48).ifBlank { "package" }
        return "$cleaned$extension"
    }

    private fun buildMetadataJson(
        displayName: String,
        sha256Hex: String,
        byteSize: Long,
        summary: ApkValidationSummary,
    ): String {
        val root = JSONObject()
        root.put("displayName", displayName)
        root.put("sha256", sha256Hex)
        root.put("byteSize", byteSize)
        root.put("containerType", summary.containerType.name)
        root.put("validationStatus", summary.validationStatus.name)
        root.put("packageName", summary.packageName ?: JSONObject.NULL)
        root.put("versionName", summary.versionName ?: JSONObject.NULL)
        root.put("versionCode", summary.versionCode ?: JSONObject.NULL)
        root.put("minSdkVersion", summary.minSdkVersion ?: JSONObject.NULL)
        root.put("targetSdkVersion", summary.targetSdkVersion ?: JSONObject.NULL)
        root.put("appLabel", summary.appLabel ?: JSONObject.NULL)
        root.put("dexCount", summary.dexCount)
        root.put("hasResourcesArsc", summary.hasResourcesArsc)
        root.put("totalArchiveEntries", summary.totalArchiveEntries)
        root.put("totalUncompressedBytes", summary.totalUncompressedBytes)
        root.put("nativeAbis", JSONArray(summary.nativeAbis))
        val splitsArr = JSONArray()
        summary.splits.forEach { split ->
            splitsArr.put(
                JSONObject().apply {
                    put("splitIdentifier", split.splitIdentifier)
                    put("artifactType", split.artifactType.name)
                    put("relativePrivatePath", split.relativePrivatePath)
                    put("sha256", split.sha256Hex)
                    put("byteSize", split.byteSize)
                    put("dexCount", split.dexCount)
                    put("nativeAbis", JSONArray(split.nativeAbis))
                },
            )
        }
        root.put("splits", splitsArr)
        val warningsArr = JSONArray()
        summary.warnings.forEach { warning ->
            warningsArr.put(
                JSONObject().apply {
                    put("code", warning.code)
                    put("title", warning.title)
                    put("detail", warning.detail)
                },
            )
        }
        root.put("warnings", warningsArr)
        return root.toString(2)
    }

    private fun formatCompactBytes(bytes: Long): String {
        if (bytes < 1024L) return "$bytes B"
        val kb = bytes / 1024.0
        if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
        val mb = kb / 1024.0
        return String.format(Locale.US, "%.1f MB", mb)
    }

    private fun ByteArray.toHexString(): String =
        joinToString(separator = "") { byte -> "%02x".format(Locale.US, byte.toInt() and 0xFF) }

    companion object {
        private const val TAG = "ApkImportEngine"
        private const val COPY_BUFFER_SIZE = 32 * 1024
    }
}
