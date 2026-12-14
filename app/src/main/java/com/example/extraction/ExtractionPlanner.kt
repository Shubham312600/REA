package com.example.extraction

import com.example.apk.StorageCapacityProvider
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.ApkContainerType
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ProjectId
import com.example.core.security.SafePathValidator
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/**
 * Planned source APK archive to extract (either the single APK or one split inside an APKS/XAPK bundle).
 */
data class PlannedSourceArchive(
    val sourceFile: File,
    val splitPrefix: String?,
    val isBaseApk: Boolean,
)

/**
 * Immutable execution plan created by [ExtractionPlanner] before streaming any bytes.
 */
data class ExtractionPlan(
    val project: InspectorProject,
    val projectDir: File,
    val extractedBaseDir: File,
    val nextExtractionVersion: Int,
    val versionRelativePrefix: String,
    val sources: List<PlannedSourceArchive>,
    val estimatedRequiredBytes: Long,
    val cleanedStaleStagingDirs: Int,
)

/**
 * Plans safe, versioned incremental extractions, cleans up interrupted staging folders,
 * checks storage capacity, and verifies DB/filesystem consistency.
 */
class ExtractionPlanner(
    private val storageManager: WorkspaceStorageManager,
    private val storageCapacityProvider: StorageCapacityProvider,
) {
    fun buildPlan(
        project: InspectorProject,
        projectArtifacts: List<ProjectArtifact>,
        limits: SecurityLimits,
    ): AppResult<ExtractionPlan> {
        val projectDirResult = storageManager.resolveProjectWorkingDirectory(project.id.value, limits)
        if (projectDirResult is AppResult.Failure) return projectDirResult
        val projectDir = (projectDirResult as AppResult.Success).value

        if (!projectDir.exists() || !projectDir.isDirectory) {
            return AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Project working directory is missing. Re-import the APK to restore the private working copy.",
                    technicalDetail = "missing_project_workspace_dir",
                ),
            )
        }

        val sources = resolveSourceArchives(project, projectDir, projectArtifacts, limits)
        if (sources is AppResult.Failure) return sources
        val plannedSources = (sources as AppResult.Success).value

        val extractedBaseDir = File(projectDir, EXTRACTED_ROOT_NAME).apply { mkdirs() }
        val cleanedStale = cleanupStaleStagingDirectories(extractedBaseDir)

        val highestDiskVersion = discoverHighestCompletedVersion(extractedBaseDir)
        val nextVersion = maxOf(project.latestExtractionVersion, highestDiskVersion) + 1
        val versionRelativePrefix = "$EXTRACTED_ROOT_NAME/v$nextVersion"

        val totalSourceBytes = plannedSources.sumOf { it.sourceFile.length() }
        val estimatedOutputBytes = (totalSourceBytes * 2L).coerceAtLeast(1024L * 1024L)
        val requiredFreeBytes = estimatedOutputBytes + limits.minFreeStorageBufferBytes
        val availableBytes = storageCapacityProvider.availableBytes(storageManager.workspacesRoot)
        if (availableBytes in 0L until requiredFreeBytes) {
            return AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Insufficient free storage to extract this APK safely (need ~${SecurityLimits.formatMegabytes(requiredFreeBytes)} available).",
                    technicalDetail = "low_storage_preflight:available=$availableBytes,required=$requiredFreeBytes",
                ),
            )
        }

        return AppResult.Success(
            ExtractionPlan(
                project = project,
                projectDir = projectDir,
                extractedBaseDir = extractedBaseDir,
                nextExtractionVersion = nextVersion,
                versionRelativePrefix = versionRelativePrefix,
                sources = plannedSources,
                estimatedRequiredBytes = requiredFreeBytes,
                cleanedStaleStagingDirs = cleanedStale,
            ),
        )
    }

    /**
     * Removes any interrupted `.staging_*` temporary extraction directories without touching
     * completed versioned directories (`v1`, `v2`, ...).
     */
    fun cleanupStaleStagingDirectories(extractedBaseDir: File): Int {
        if (!extractedBaseDir.exists() || !extractedBaseDir.isDirectory) return 0
        var cleaned = 0
        extractedBaseDir.listFiles()?.forEach { child ->
            if (child.isDirectory && child.name.startsWith(STAGING_PREFIX)) {
                if (child.deleteRecursively()) {
                    cleaned++
                }
            }
        }
        return cleaned
    }

    /**
     * Checks that every DB-registered extracted artifact exists on disk with matching byte size
     * (and optionally matching SHA-256 hash) and cleans up stale temporary folders.
     */
    fun verifyIntegrity(
        projectId: ProjectId,
        extractionVersion: Int,
        artifacts: List<ExtractedArtifactRecord>,
        verifySha256: Boolean = false,
        limits: SecurityLimits = SecurityLimits(),
    ): AppResult<ExtractionIntegrityReport> {
        val projectDirResult = storageManager.resolveProjectWorkingDirectory(projectId.value, limits)
        if (projectDirResult is AppResult.Failure) return projectDirResult
        val projectDir = (projectDirResult as AppResult.Success).value
        val cleaned = cleanupStaleStagingDirectories(File(projectDir, EXTRACTED_ROOT_NAME))

        val missing = ArrayList<String>()
        val mismatched = ArrayList<String>()
        var verifiedCount = 0

        for (artifact in artifacts) {
            if (artifact.extractionStatus == ArtifactExtractionStatus.SKIPPED ||
                artifact.extractionStatus == ArtifactExtractionStatus.FAILED
            ) {
                continue
            }
            val resolved = SafePathValidator.resolveSafeChild(
                rootDirectory = projectDir,
                untrustedRelativePath = artifact.safeRelativeOutputPath,
                limits = limits,
            )
            if (resolved is AppResult.Failure) {
                missing.add(artifact.safeRelativeOutputPath)
                continue
            }
            val file = (resolved as AppResult.Success).value
            if (!file.exists() || !file.isFile) {
                missing.add(artifact.safeRelativeOutputPath)
                continue
            }
            if (file.length() != artifact.byteSize) {
                mismatched.add(artifact.safeRelativeOutputPath)
                continue
            }
            if (verifySha256) {
                val actualHash = computeFileSha256(file)
                if (!actualHash.equals(artifact.sha256Hex, ignoreCase = true)) {
                    mismatched.add(artifact.safeRelativeOutputPath)
                    continue
                }
            }
            verifiedCount++
        }

        return AppResult.Success(
            ExtractionIntegrityReport(
                projectId = projectId,
                extractionVersion = extractionVersion,
                totalRegistered = artifacts.size,
                verifiedFiles = verifiedCount,
                missingPaths = missing,
                mismatchedPaths = mismatched,
                cleanedTempDirs = cleaned,
            ),
        )
    }

    private fun resolveSourceArchives(
        project: InspectorProject,
        projectDir: File,
        projectArtifacts: List<ProjectArtifact>,
        limits: SecurityLimits,
    ): AppResult<List<PlannedSourceArchive>> {
        val result = ArrayList<PlannedSourceArchive>()

        if (project.containerType == ApkContainerType.APKS || project.containerType == ApkContainerType.XAPK) {
            val splitArtifacts = projectArtifacts.filter {
                it.artifactType == ProjectArtifactType.BASE_APK ||
                    it.artifactType == ProjectArtifactType.CONFIG_SPLIT_APK ||
                    it.artifactType == ProjectArtifactType.FEATURE_SPLIT_APK
            }.sortedByDescending { it.artifactType == ProjectArtifactType.BASE_APK }

            for (split in splitArtifacts) {
                val resolved = SafePathValidator.resolveSafeChild(projectDir, split.relativePrivatePath, limits)
                if (resolved is AppResult.Failure) return resolved
                val file = (resolved as AppResult.Success).value
                if (!file.exists() || !file.isFile) {
                    return AppResult.Failure(
                        AppError.StorageUnavailable(
                            userMessage = "Split APK working file is missing (${split.splitIdentifier ?: file.name}).",
                            technicalDetail = "missing_split_apk:${split.relativePrivatePath}",
                        ),
                    )
                }
                val isBase = split.artifactType == ProjectArtifactType.BASE_APK
                val prefix = if (isBase) null else sanitizeSplitFolderName(split.splitIdentifier ?: file.nameWithoutExtension)
                result.add(
                    PlannedSourceArchive(
                        sourceFile = file,
                        splitPrefix = prefix,
                        isBaseApk = isBase,
                    ),
                )
            }
            if (result.isNotEmpty()) {
                return AppResult.Success(result)
            }
        }

        val sourceRelPath = project.internalSourceCopyPath
            ?: projectArtifacts.firstOrNull { it.artifactType == ProjectArtifactType.SOURCE_ARCHIVE }?.relativePrivatePath
            ?: return AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "No private APK working copy is available for this project.",
                    technicalDetail = "missing_internal_source_copy_path",
                ),
            )

        val resolvedSource = SafePathValidator.resolveSafeChild(projectDir, sourceRelPath, limits)
        if (resolvedSource is AppResult.Failure) return resolvedSource
        val sourceFile = (resolvedSource as AppResult.Success).value
        if (!sourceFile.exists() || !sourceFile.isFile) {
            return AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Private APK working copy no longer exists on disk. Re-import the file to extract.",
                    technicalDetail = "missing_source_file:$sourceRelPath",
                ),
            )
        }
        result.add(
            PlannedSourceArchive(
                sourceFile = sourceFile,
                splitPrefix = null,
                isBaseApk = true,
            ),
        )
        return AppResult.Success(result)
    }

    private fun discoverHighestCompletedVersion(extractedBaseDir: File): Int {
        if (!extractedBaseDir.exists() || !extractedBaseDir.isDirectory) return 0
        val versionRegex = Regex("^v(\\d+)$")
        return extractedBaseDir.listFiles()
            ?.mapNotNull { dir ->
                if (dir.isDirectory) versionRegex.matchEntire(dir.name)?.groupValues?.get(1)?.toIntOrNull() else null
            }
            ?.maxOrNull()
            ?: 0
    }

    private fun sanitizeSplitFolderName(raw: String): String {
        val cleaned = raw.replace(Regex("[^a-zA-Z0-9._-]"), "_").take(48)
        return if (cleaned.isBlank() || cleaned == "." || cleaned == "..") "split" else cleaned
    }

    companion object {
        const val EXTRACTED_ROOT_NAME = "extracted"
        const val STAGING_PREFIX = ".staging_v"

        fun computeFileSha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(16 * 1024)
            FileInputStream(file).use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
