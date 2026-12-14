package com.example.extraction

import com.example.apk.SafeArchiveScanner
import com.example.apk.StorageCapacityProvider
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.AppLogger
import com.example.core.logging.LogLevel
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AnalysisJobState
import com.example.core.model.ProjectId
import com.example.core.model.SessionType
import com.example.core.security.SafePathValidator
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.ProjectRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipException
import java.util.zip.ZipInputStream

/**
 * Safe, incremental, versioned APK extraction engine.
 *
 * - Revalidates every archive entry (path traversal, absolute paths, drive prefixes, size/count/ratio limits).
 * - Streams directly to temporary `.part` files and atomically renames into a versioned staging tree (`extracted/v<N>/`).
 * - Never overwrites prior completed extraction versions in place.
 * - Preserves original APK and extracted bytes without executing any target code.
 * - Supports cooperative cancellation, mid-extraction storage checks, and guaranteed cleanup on failure/cancellation.
 */
class ApkExtractionEngine(
    private val storageManager: WorkspaceStorageManager,
    private val storageCapacityProvider: StorageCapacityProvider,
    private val projectRepository: ProjectRepository,
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) {
    private val planner = ExtractionPlanner(storageManager, storageCapacityProvider)

    suspend fun extractProject(
        projectId: ProjectId,
        limits: SecurityLimits = SecurityLimits(),
        onProgress: (ExtractionProgress) -> Unit = {},
    ): AppResult<ApkExtractionResult> = withContext(dispatchers.io) {
        val startedAt = System.currentTimeMillis()
        val reportId = "ext_${UUID.randomUUID().toString().replace("-", "").take(12)}"

        onProgress(
            ExtractionProgress(
                status = ExtractionStatus.QUEUED,
                phaseDetail = "Queued extraction request…",
            ),
        )

        val projectResult = projectRepository.getProject(projectId)
        if (projectResult is AppResult.Failure) return@withContext projectResult
        val project = (projectResult as AppResult.Success).value
            ?: return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected project could not be found in the local database.",
                    technicalDetail = "project_not_found:${projectId.value}",
                ),
            )

        val projectArtifactsResult = projectRepository.getProjectArtifacts(projectId)
        val projectArtifacts = when (projectArtifactsResult) {
            is AppResult.Success -> projectArtifactsResult.value
            is AppResult.Failure -> emptyList()
        }

        onProgress(
            ExtractionProgress(
                status = ExtractionStatus.PREPARING,
                phaseDetail = "Checking workspace integrity, storage headroom, and archive layout…",
            ),
        )

        val planResult = planner.buildPlan(project, projectArtifacts, limits)
        if (planResult is AppResult.Failure) {
            persistFailedOrCancelledReport(
                reportId = reportId,
                projectId = projectId,
                extractionVersion = project.latestExtractionVersion,
                status = ExtractionStatus.FAILED,
                error = planResult.error,
                startedAt = startedAt,
            )
            logger.logError(TAG, planResult.error)
            return@withContext planResult
        }
        val plan = (planResult as AppResult.Success).value

        val nonce = UUID.randomUUID().toString().take(8)
        val stagingDir = File(plan.extractedBaseDir, "${ExtractionPlanner.STAGING_PREFIX}${plan.nextExtractionVersion}_$nonce")
        val finalVersionDir = File(plan.extractedBaseDir, "v${plan.nextExtractionVersion}")

        var committed = false
        try {
            if (!stagingDir.mkdirs()) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Could not create app-private extraction staging directory.",
                    technicalDetail = "staging_mkdirs_failed",
                )
                persistFailedOrCancelledReport(reportId, projectId, project.latestExtractionVersion, ExtractionStatus.FAILED, err, startedAt)
                return@withContext AppResult.Failure(err)
            }

            currentCoroutineContext().ensureActive()

            val warnings = ArrayList<ExtractionWarning>()
            if (plan.cleanedStaleStagingDirs > 0) {
                warnings.add(
                    ExtractionWarning(
                        code = "STALE_STAGING_CLEANED",
                        title = "Cleaned interrupted extraction data",
                        detail = "Removed ${plan.cleanedStaleStagingDirs} incomplete temporary extraction folder(s) before starting cleanly.",
                    ),
                )
            }

            val artifacts = ArrayList<ExtractedArtifactRecord>()
            val nativeAbis = LinkedHashSet<String>()
            val unknownNativeAbis = LinkedHashSet<String>()

            // Track total entries/bytes across all source archives for strict global limits
            var totalEntriesProcessed = 0
            var totalUncompressedBytes = 0L
            var lastStorageCheckBytes = 0L
            var lastStorageCheckEntries = 0

            var baseManifestFile: File? = null
            var baseResourcesArscFile: File? = null

            val totalSourcesSize = plan.sources.sumOf { it.sourceFile.length() }.takeIf { it > 0L }

            for (source in plan.sources) {
                currentCoroutineContext().ensureActive()
                val archiveResult = extractSingleArchive(
                    source = source,
                    plan = plan,
                    stagingDir = stagingDir,
                    limits = limits,
                    startEntryCount = totalEntriesProcessed,
                    startTotalBytes = totalUncompressedBytes,
                    onCountersUpdated = { newEntries, newTotalBytes, currentEntry ->
                        totalEntriesProcessed = newEntries
                        totalUncompressedBytes = newTotalBytes

                        if (newTotalBytes - lastStorageCheckBytes >= STORAGE_CHECK_INTERVAL_BYTES ||
                            newEntries - lastStorageCheckEntries >= STORAGE_CHECK_INTERVAL_ENTRIES
                        ) {
                            lastStorageCheckBytes = newTotalBytes
                            lastStorageCheckEntries = newEntries
                            val freeNow = storageCapacityProvider.availableBytes(storageManager.workspacesRoot)
                            if (freeNow in 0L until limits.minFreeStorageBufferBytes) {
                                return@extractSingleArchive AppResult.Failure(
                                    AppError.StorageUnavailable(
                                        userMessage = "Available device storage dropped below the safety threshold during extraction.",
                                        technicalDetail = "low_storage_mid_extraction:available=$freeNow",
                                    ),
                                )
                            }
                        }

                        onProgress(
                            ExtractionProgress(
                                status = ExtractionStatus.EXTRACTING,
                                phaseDetail = "Extracting ${source.sourceFile.name} ($newEntries entries)…",
                                processedEntries = newEntries,
                                totalEntries = null, // Truthful: streaming ZIP does not pre-know exact count
                                processedBytes = newTotalBytes,
                                totalBytes = null, // Truthful: uncompressed total unknown until streamed
                                currentEntryName = currentEntry,
                            ),
                        )
                        AppResult.Success(Unit)
                    },
                    onArtifactExtracted = { record, stagedFile, isBaseManifest, isBaseArsc, abi, isUnknownAbi ->
                        artifacts.add(record)
                        if (isBaseManifest && baseManifestFile == null) baseManifestFile = stagedFile
                        if (isBaseArsc && baseResourcesArscFile == null) baseResourcesArscFile = stagedFile
                        if (abi != null) {
                            nativeAbis.add(abi)
                            if (isUnknownAbi) unknownNativeAbis.add(abi)
                        }
                    },
                    onWarning = { warning -> warnings.add(warning) },
                )

                if (archiveResult is AppResult.Failure) {
                    persistFailedOrCancelledReport(
                        reportId = reportId,
                        projectId = projectId,
                        extractionVersion = project.latestExtractionVersion,
                        status = ExtractionStatus.FAILED,
                        error = archiveResult.error,
                        startedAt = startedAt,
                    )
                    logger.logError(TAG, archiveResult.error)
                    return@withContext archiveResult
                }
            }

            currentCoroutineContext().ensureActive()

            // Stage: VERIFYING (decode manifest + bounded concurrent file verification)
            onProgress(
                ExtractionProgress(
                    status = ExtractionStatus.VERIFYING,
                    phaseDetail = "Decoding AndroidManifest.xml and verifying extracted artifacts…",
                    processedEntries = artifacts.size,
                    totalEntries = artifacts.size,
                    processedBytes = totalUncompressedBytes,
                    totalBytes = totalUncompressedBytes.takeIf { it > 0L },
                ),
            )

            // Decode base AndroidManifest.xml (preserving original binary bytes untouched)
            var decodedManifest: DecodedManifestDocument? = null
            var manifestDecodeStatus = ManifestDecodeStatus.NOT_RUN
            var manifestSummaryRelativePath: String? = null

            val manifestFile = baseManifestFile
            if (manifestFile != null && manifestFile.exists()) {
                val manifestBytes = if (manifestFile.length() <= MAX_MANIFEST_DECODE_BYTES) {
                    manifestFile.readBytes()
                } else {
                    null
                }
                val arscBytes = baseResourcesArscFile?.takeIf {
                    it.exists() && it.length() <= MAX_ARSC_LOOKUP_BYTES
                }?.readBytes()

                if (manifestBytes == null) {
                    manifestDecodeStatus = ManifestDecodeStatus.RAW_ONLY_FAILED
                    warnings.add(
                        ExtractionWarning(
                            code = "MANIFEST_TOO_LARGE_FOR_DECODE",
                            title = "Manifest exceeds structured decode buffer",
                            detail = "Preserved raw AndroidManifest.xml bytes, but skipped structured decoding because it exceeded 8 MB.",
                            entryPath = "AndroidManifest.xml",
                        ),
                    )
                } else {
                    when (val decoded = StructuredManifestDecoder.decode(manifestBytes, arscBytes)) {
                        is AppResult.Success -> {
                            decodedManifest = decoded.value
                            manifestDecodeStatus = if (decoded.value.warnings.isEmpty()) {
                                ManifestDecodeStatus.DECODED
                            } else {
                                ManifestDecodeStatus.DECODED_WITH_WARNINGS
                            }
                            decoded.value.warnings.forEach { warn ->
                                warnings.add(
                                    ExtractionWarning(
                                        code = "MANIFEST_DECODE_WARNING",
                                        title = "Manifest decoder warning",
                                        detail = warn,
                                        entryPath = "AndroidManifest.xml",
                                    ),
                                )
                            }
                            // Write decoded manifest JSON atomically
                            val manifestJsonRel = "manifest/decoded_manifest.json"
                            val manifestJsonFile = File(stagingDir, manifestJsonRel)
                            manifestJsonFile.parentFile?.mkdirs()
                            writeFileAtomically(manifestJsonFile, StructuredManifestDecoder.toJsonString(decoded.value))
                            manifestSummaryRelativePath = "${plan.versionRelativePrefix}/$manifestJsonRel"
                        }

                        is AppResult.Failure -> {
                            manifestDecodeStatus = ManifestDecodeStatus.RAW_ONLY_FAILED
                            warnings.add(
                                ExtractionWarning(
                                    code = "MANIFEST_DECODE_FAILED",
                                    title = "Manifest structured decode failed",
                                    detail = "Preserved raw AndroidManifest.xml bytes, but structured decoding reported: ${decoded.error.userMessage}",
                                    entryPath = "AndroidManifest.xml",
                                ),
                            )
                        }
                    }
                }
            } else {
                manifestDecodeStatus = ManifestDecodeStatus.RAW_ONLY_FAILED
                warnings.add(
                    ExtractionWarning(
                        code = "MANIFEST_MISSING",
                        title = "AndroidManifest.xml missing",
                        detail = "No base AndroidManifest.xml entry was found during extraction.",
                    ),
                )
            }

            // Update manifest artifact decoderStatus in registry
            val finalizedArtifacts = artifacts.map { rec ->
                if (rec.category == ExtractedArtifactCategory.MANIFEST && rec.subcategory == "base_manifest") {
                    rec.copy(decoderStatus = manifestDecodeStatus.name)
                } else {
                    rec
                }
            }

            // Bounded concurrent verification of extracted staged files
            val verificationFailure = verifyStagedArtifactsBounded(
                stagingDir = stagingDir,
                versionRelativePrefix = plan.versionRelativePrefix,
                artifacts = finalizedArtifacts,
            )
            if (verificationFailure != null) {
                persistFailedOrCancelledReport(
                    reportId = reportId,
                    projectId = projectId,
                    extractionVersion = project.latestExtractionVersion,
                    status = ExtractionStatus.FAILED,
                    error = verificationFailure,
                    startedAt = startedAt,
                )
                return@withContext AppResult.Failure(verificationFailure)
            }

            val completedAt = System.currentTimeMillis()
            val finalStatus = if (warnings.isEmpty()) {
                ExtractionStatus.COMPLETED
            } else {
                ExtractionStatus.COMPLETED_WITH_WARNINGS
            }

            val dexArtifacts = finalizedArtifacts.filter { it.category == ExtractedArtifactCategory.DEX }
            val resourceArtifacts = finalizedArtifacts.filter {
                it.category == ExtractedArtifactCategory.RESOURCE || it.category == ExtractedArtifactCategory.RESOURCE_TABLE
            }
            val assetArtifacts = finalizedArtifacts.filter { it.category == ExtractedArtifactCategory.ASSET }
            val nativeArtifacts = finalizedArtifacts.filter { it.category == ExtractedArtifactCategory.NATIVE_LIBRARY }
            val otherArtifacts = finalizedArtifacts.filter { it.category == ExtractedArtifactCategory.OTHER_KNOWN }
            val unknownArtifacts = finalizedArtifacts.filter { it.category == ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED }

            val reportJsonRelativePath = "${plan.versionRelativePrefix}/extraction_report.json"
            val report = ExtractionReport(
                reportId = reportId,
                projectId = projectId,
                extractionVersion = plan.nextExtractionVersion,
                status = finalStatus,
                manifestDecodeStatus = manifestDecodeStatus,
                dexCount = dexArtifacts.size,
                dexTotalBytes = dexArtifacts.sumOf { it.byteSize },
                resourceCount = resourceArtifacts.size,
                resourceTotalBytes = resourceArtifacts.sumOf { it.byteSize },
                assetCount = assetArtifacts.size,
                assetTotalBytes = assetArtifacts.sumOf { it.byteSize },
                nativeLibCount = nativeArtifacts.size,
                nativeLibTotalBytes = nativeArtifacts.sumOf { it.byteSize },
                nativeAbis = nativeAbis.toList().sorted(),
                unknownNativeAbis = unknownNativeAbis.toList().sorted(),
                otherEntryCount = otherArtifacts.size,
                unknownEntryCount = unknownArtifacts.size,
                totalExtractedArtifacts = finalizedArtifacts.size,
                totalExtractedBytes = finalizedArtifacts.sumOf { it.byteSize },
                warnings = warnings,
                manifestSummaryJsonPath = manifestSummaryRelativePath,
                reportJsonPath = reportJsonRelativePath,
                durationMs = (completedAt - startedAt).coerceAtLeast(1L),
                startedAtEpochMs = startedAt,
                completedAtEpochMs = completedAt,
            )

            // Write extraction_report.json atomically into staging before promoting directory
            val reportFile = File(stagingDir, "extraction_report.json")
            writeFileAtomically(reportFile, serializeReportToJson(report, finalizedArtifacts, totalSourcesSize))

            currentCoroutineContext().ensureActive()

            // Atomic directory promotion: stagingDir -> extracted/v<N>
            if (finalVersionDir.exists()) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Target extraction version directory v${plan.nextExtractionVersion} already exists.",
                    technicalDetail = "version_dir_collision:v${plan.nextExtractionVersion}",
                )
                persistFailedOrCancelledReport(reportId, projectId, project.latestExtractionVersion, ExtractionStatus.FAILED, err, startedAt)
                return@withContext AppResult.Failure(err)
            }
            if (!stagingDir.renameTo(finalVersionDir)) {
                val err = AppError.StorageUnavailable(
                    userMessage = "Failed to finalize extracted artifacts into app-private workspace.",
                    technicalDetail = "atomic_staging_promote_failed",
                )
                persistFailedOrCancelledReport(reportId, projectId, project.latestExtractionVersion, ExtractionStatus.FAILED, err, startedAt)
                return@withContext AppResult.Failure(err)
            }

            // Persist report + artifacts + session + project extraction status atomically in Room
            val jobRecord = AnalysisJobRecord(
                jobId = reportId,
                projectId = projectId,
                projectName = project.name,
                sessionType = SessionType.STATIC_ANALYSIS,
                jobType = "APK Extraction (v${plan.nextExtractionVersion})",
                state = AnalysisJobState.Succeeded(completedAtEpochMs = completedAt),
                createdAtEpochMs = startedAt,
                updatedAtEpochMs = completedAt,
            )
            val activityDetail = "Extracted v${plan.nextExtractionVersion} for \"${project.name}\": " +
                "${report.totalExtractedArtifacts} artifacts (${report.dexCount} DEX, ${report.resourceCount} resources, " +
                "${report.assetCount} assets, ${report.nativeLibCount} native libs)."

            val saveOutcome = projectRepository.saveExtractionOutcome(
                report = report,
                artifacts = finalizedArtifacts,
                extractionJob = jobRecord,
                updateProjectLatestVersion = true,
                activityDetail = activityDetail,
            )
            if (saveOutcome is AppResult.Failure) {
                // Roll back promoted version directory to preserve strict DB/filesystem consistency
                finalVersionDir.deleteRecursively()
                logger.logError(TAG, saveOutcome.error)
                return@withContext saveOutcome
            }

            committed = true
            onProgress(
                ExtractionProgress(
                    status = finalStatus,
                    phaseDetail = "Extraction v${plan.nextExtractionVersion} completed (${report.totalExtractedArtifacts} artifacts).",
                    processedEntries = finalizedArtifacts.size,
                    totalEntries = finalizedArtifacts.size,
                    processedBytes = report.totalExtractedBytes,
                    totalBytes = report.totalExtractedBytes,
                ),
            )
            logger.log(
                LogLevel.INFO,
                TAG,
                "Extracted project=${projectId.value} v${plan.nextExtractionVersion} artifacts=${report.totalExtractedArtifacts} bytes=${report.totalExtractedBytes} durationMs=${report.durationMs}",
            )

            AppResult.Success(
                ApkExtractionResult(
                    report = report,
                    artifacts = finalizedArtifacts,
                    decodedManifest = decodedManifest,
                ),
            )
        } catch (ce: CancellationException) {
            // Cleanup happens in finally; record cancelled report non-cancellably on best-effort basis
            runCatching {
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                    persistFailedOrCancelledReport(
                        reportId = reportId,
                        projectId = projectId,
                        extractionVersion = project.latestExtractionVersion,
                        status = ExtractionStatus.CANCELLED,
                        error = null,
                        startedAt = startedAt,
                    )
                }
            }
            throw ce
        } finally {
            if (!committed && stagingDir.exists()) {
                stagingDir.deleteRecursively()
            }
        }
    }

    suspend fun verifyProjectExtractionIntegrity(
        projectId: ProjectId,
        verifySha256: Boolean = false,
        limits: SecurityLimits = SecurityLimits(),
    ): AppResult<ExtractionIntegrityReport> = withContext(dispatchers.io) {
        val projectResult = projectRepository.getProject(projectId)
        if (projectResult is AppResult.Failure) return@withContext projectResult
        val project = (projectResult as AppResult.Success).value
            ?: return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Project could not be found.",
                    technicalDetail = "project_not_found",
                ),
            )
        val version = project.latestExtractionVersion
        val artifactsResult = projectRepository.getExtractedArtifacts(projectId, version)
        if (artifactsResult is AppResult.Failure) return@withContext artifactsResult
        val artifacts = (artifactsResult as AppResult.Success).value
        planner.verifyIntegrity(
            projectId = projectId,
            extractionVersion = version,
            artifacts = artifacts,
            verifySha256 = verifySha256,
            limits = limits,
        )
    }

    private suspend fun extractSingleArchive(
        source: PlannedSourceArchive,
        plan: ExtractionPlan,
        stagingDir: File,
        limits: SecurityLimits,
        startEntryCount: Int,
        startTotalBytes: Long,
        onCountersUpdated: suspend (entries: Int, totalBytes: Long, currentEntry: String) -> AppResult<Unit>,
        onArtifactExtracted: (
            record: ExtractedArtifactRecord,
            stagedFile: File,
            isBaseManifest: Boolean,
            isBaseArsc: Boolean,
            abi: String?,
            isUnknownAbi: Boolean,
        ) -> Unit,
        onWarning: (ExtractionWarning) -> Unit,
    ): AppResult<Unit> {
        val magicCheck = SafeArchiveScanner.hasZipMagic(source.sourceFile)
        if (magicCheck is AppResult.Failure) return magicCheck
        if (!(magicCheck as AppResult.Success).value) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive signature validation failed during extraction (${source.sourceFile.name}).",
                    technicalDetail = "extraction_missing_zip_magic",
                ),
            )
        }
        if (!SafeArchiveScanner.hasValidEndOfCentralDirectory(source.sourceFile)) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive appears truncated or corrupt during extraction (${source.sourceFile.name}).",
                    technicalDetail = "extraction_missing_eocd",
                ),
            )
        }

        var entryCount = startEntryCount
        var totalBytes = startTotalBytes
        val occurrenceByPath = HashMap<String, Int>()
        val hashByEntryPath = HashMap<String, String>()
        val createdAt = System.currentTimeMillis()

        return try {
            val countingRaw = CountingInputStream(BufferedInputStream(FileInputStream(source.sourceFile), STREAM_BUFFER_SIZE))
            ZipInputStream(countingRaw).use { zis ->
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val entryStartCompressedOffset = countingRaw.bytesRead
                    val entry = zis.nextEntry ?: break

                    val rawEntryName = entry.name
                    val normalizedForPathCheck = rawEntryName.trimEnd('/')
                    if (normalizedForPathCheck.isEmpty()) {
                        zis.closeEntry()
                        continue
                    }

                    // Strict archive path re-validation (absolute, drive prefix, traversal, backslashes, control chars)
                    val rawPathCheck = SafePathValidator.resolveSafeChild(
                        rootDirectory = stagingDir,
                        untrustedRelativePath = normalizedForPathCheck,
                        limits = limits,
                    )
                    if (rawPathCheck is AppResult.Failure) {
                        return AppResult.Failure(
                            AppError.InvalidInput(
                                userMessage = "Extraction aborted: archive entry path violated sandbox safety rules.",
                                technicalDetail = "extraction_unsafe_entry:${rawPathCheck.error.technicalDetail}",
                            ),
                        )
                    }

                    if (entry.isDirectory) {
                        zis.closeEntry()
                        continue
                    }

                    entryCount++
                    val countBudget = limits.validateExtractionBudget(entryCount, totalBytes)
                    if (countBudget is AppResult.Failure) return countBudget

                    val method = entry.method
                    if (method != -1 && method != ZipEntry.STORED && method != ZipEntry.DEFLATED) {
                        return AppResult.Failure(
                            AppError.UnsupportedFile(
                                userMessage = "Unsupported ZIP compression method ($method) encountered for \"$rawEntryName\".",
                                technicalDetail = "extraction_unsupported_method=$method",
                            ),
                        )
                    }

                    if (entry.size > 0L) {
                        val singleDeclared = limits.validateSingleEntrySize(entry.size)
                        if (singleDeclared is AppResult.Failure) return singleDeclared
                        val totalDeclared = limits.validateExtractionBudget(entryCount, totalBytes + entry.size)
                        if (totalDeclared is AppResult.Failure) return totalDeclared
                        if (entry.compressedSize >= 0L) {
                            val ratioDeclared = limits.validateCompressionRatio(entry.compressedSize, entry.size)
                            if (ratioDeclared is AppResult.Failure) return ratioDeclared
                        }
                    }

                    val classified = EntryClassifier.classify(rawEntryName, source.splitPrefix)
                    classified.warning?.let(onWarning)

                    val seenCount = (occurrenceByPath[rawEntryName] ?: 0) + 1
                    occurrenceByPath[rawEntryName] = seenCount

                    val relativeDestInVersion = if (seenCount == 1) {
                        classified.relativeDestinationInVersion
                    } else {
                        EntryClassifier.disambiguateDuplicatePath(classified.relativeDestinationInVersion, seenCount)
                    }

                    val destFileResult = SafePathValidator.resolveSafeChild(
                        rootDirectory = stagingDir,
                        untrustedRelativePath = relativeDestInVersion,
                        limits = limits,
                    )
                    if (destFileResult is AppResult.Failure) {
                        return AppResult.Failure(
                            AppError.InvalidInput(
                                userMessage = "Resolved extraction destination escaped the app-private project root.",
                                technicalDetail = "destination_escape:${destFileResult.error.technicalDetail}",
                            ),
                        )
                    }
                    val destFile = (destFileResult as AppResult.Success).value
                    destFile.parentFile?.mkdirs()

                    val partFile = File(destFile.parentFile, "${destFile.name}.part")
                    val digest = MessageDigest.getInstance("SHA-256")
                    val headerSample = ByteArray(4)
                    var headerSampleLen = 0
                    var entryBytesWritten = 0L

                    try {
                        BufferedOutputStream(FileOutputStream(partFile), STREAM_BUFFER_SIZE).use { out ->
                            val buffer = ByteArray(STREAM_BUFFER_SIZE)
                            while (true) {
                                currentCoroutineContext().ensureActive()
                                val read = zis.read(buffer)
                                if (read == -1) break

                                if (headerSampleLen < 4) {
                                    val copyLen = (4 - headerSampleLen).coerceAtMost(read)
                                    System.arraycopy(buffer, 0, headerSample, headerSampleLen, copyLen)
                                    headerSampleLen += copyLen
                                }

                                entryBytesWritten += read
                                totalBytes += read

                                val singleCheck = limits.validateSingleEntrySize(entryBytesWritten)
                                if (singleCheck is AppResult.Failure) throw LimitAbortException(singleCheck.error)
                                val totalCheck = limits.validateExtractionBudget(entryCount, totalBytes)
                                if (totalCheck is AppResult.Failure) throw LimitAbortException(totalCheck.error)

                                val compressedDelta = (countingRaw.bytesRead - entryStartCompressedOffset)
                                    .coerceAtLeast(if (entry.compressedSize > 0L) entry.compressedSize else 0L)
                                val ratioCheck = limits.validateCompressionRatio(compressedDelta, entryBytesWritten)
                                if (ratioCheck is AppResult.Failure) throw LimitAbortException(ratioCheck.error)

                                digest.update(buffer, 0, read)
                                out.write(buffer, 0, read)
                            }
                            out.flush()
                        }
                    } catch (t: Throwable) {
                        partFile.delete()
                        throw t
                    }

                    val finalCompressed = if (entry.compressedSize > 0L) {
                        entry.compressedSize
                    } else {
                        (countingRaw.bytesRead - entryStartCompressedOffset).coerceAtLeast(1L)
                    }
                    val finalRatioCheck = limits.validateCompressionRatio(finalCompressed, entryBytesWritten)
                    if (finalRatioCheck is AppResult.Failure) {
                        partFile.delete()
                        return finalRatioCheck
                    }

                    val sha256Hex = digest.digest().joinToString("") { "%02x".format(it) }

                    // Avoid duplicating byte-identical metadata entries while preserving all distinct/content entries
                    val isIdenticalDuplicateMetadata = seenCount > 1 &&
                        classified.category == ExtractedArtifactCategory.OTHER_KNOWN &&
                        hashByEntryPath[rawEntryName] == sha256Hex

                    if (isIdenticalDuplicateMetadata) {
                        partFile.delete()
                        onWarning(
                            ExtractionWarning(
                                code = "DUPLICATE_METADATA_SKIPPED",
                                title = "Skipped duplicate identical metadata entry",
                                detail = "Archive contained repeated byte-identical metadata entry \"$rawEntryName\"; kept the first extracted copy.",
                                entryPath = rawEntryName,
                            ),
                        )
                        zis.closeEntry()
                        continue
                    }

                    if (!partFile.renameTo(destFile)) {
                        partFile.delete()
                        return AppResult.Failure(
                            AppError.StorageUnavailable(
                                userMessage = "Failed to atomically commit extracted entry \"$rawEntryName\".",
                                technicalDetail = "part_rename_failed:$rawEntryName",
                            ),
                        )
                    }

                    if (seenCount == 1) {
                        hashByEntryPath[rawEntryName] = sha256Hex
                    }

                    val entryWarnings = ArrayList<String>()
                    if (seenCount > 1) {
                        val dupWarning = ExtractionWarning(
                            code = "DUPLICATE_ARCHIVE_ENTRY",
                            title = "Duplicate archive entry preserved separately",
                            detail = "Archive contained duplicate entry \"$rawEntryName\" (#$seenCount); saved separately to \"$relativeDestInVersion\" without overwriting.",
                            entryPath = rawEntryName,
                        )
                        onWarning(dupWarning)
                        entryWarnings.add(dupWarning.detail)
                    }
                    classified.warning?.let { entryWarnings.add(it.detail) }

                    var decoderStatus: String? = null
                    if (classified.category == ExtractedArtifactCategory.DEX) {
                        val hasDexMagic = headerSampleLen >= 4 &&
                            headerSample[0] == 0x64.toByte() && // 'd'
                            headerSample[1] == 0x65.toByte() && // 'e'
                            headerSample[2] == 0x78.toByte() && // 'x'
                            headerSample[3] == 0x0A.toByte() // '\n'
                        if (hasDexMagic) {
                            decoderStatus = "DEX_MAGIC_VERIFIED"
                        } else {
                            decoderStatus = "DEX_HEADER_UNEXPECTED"
                            val w = ExtractionWarning(
                                code = "DEX_MAGIC_UNEXPECTED",
                                title = "Unexpected DEX file header",
                                detail = "Extracted \"$rawEntryName\" did not begin with standard dex\\n magic bytes; original bytes preserved.",
                                entryPath = rawEntryName,
                            )
                            onWarning(w)
                            entryWarnings.add(w.detail)
                        }
                    } else if (classified.category == ExtractedArtifactCategory.NATIVE_LIBRARY) {
                        decoderStatus = if (classified.isUnknownNativeAbi) "UNKNOWN_ABI_PRESERVED" else "ELF_RAW_PRESERVED"
                    } else if (classified.category == ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED) {
                        decoderStatus = "UNCLASSIFIED_RAW_PRESERVED"
                    } else {
                        decoderStatus = "RAW_PRESERVED"
                    }

                    val originalArchivePath = if (source.splitPrefix != null) {
                        "${source.sourceFile.name}!/$rawEntryName"
                    } else {
                        rawEntryName
                    }
                    val safeRelativePath = "${plan.versionRelativePrefix}/$relativeDestInVersion"
                    val stableArtifactId = buildStableArtifactId(
                        projectId = plan.project.id.value,
                        extractionVersion = plan.nextExtractionVersion,
                        safeRelativePath = safeRelativePath,
                    )

                    val record = ExtractedArtifactRecord(
                        artifactId = stableArtifactId,
                        projectId = plan.project.id,
                        extractionVersion = plan.nextExtractionVersion,
                        category = classified.category,
                        subcategory = classified.subcategory,
                        originalEntryPath = originalArchivePath,
                        safeRelativeOutputPath = safeRelativePath,
                        byteSize = entryBytesWritten,
                        sha256Hex = sha256Hex,
                        extractionStatus = if (entryWarnings.isEmpty()) {
                            ArtifactExtractionStatus.EXTRACTED
                        } else {
                            ArtifactExtractionStatus.EXTRACTED_WITH_WARNINGS
                        },
                        decoderStatus = decoderStatus,
                        warnings = entryWarnings,
                        createdAtEpochMs = createdAt,
                    )

                    val isBaseManifest = source.isBaseApk && rawEntryName == "AndroidManifest.xml" && seenCount == 1
                    val isBaseArsc = source.isBaseApk && rawEntryName == "resources.arsc" && seenCount == 1
                    onArtifactExtracted(
                        record,
                        destFile,
                        isBaseManifest,
                        isBaseArsc,
                        classified.nativeAbi,
                        classified.isUnknownNativeAbi,
                    )

                    val counterResult = onCountersUpdated(entryCount, totalBytes, rawEntryName)
                    if (counterResult is AppResult.Failure) return counterResult

                    zis.closeEntry()
                }
            }
            AppResult.Success(Unit)
        } catch (abort: LimitAbortException) {
            AppResult.Failure(abort.appError)
        } catch (zipEx: ZipException) {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive failed ZIP decompression during extraction.",
                    technicalDetail = zipEx.message ?: zipEx.javaClass.simpleName,
                    cause = zipEx,
                ),
            )
        } catch (eof: EOFException) {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive ended unexpectedly during extraction (truncated or corrupt).",
                    technicalDetail = eof.javaClass.simpleName,
                    cause = eof,
                ),
            )
        } catch (io: IOException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "I/O error occurred while extracting archive entries.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                ),
            )
        }
    }

    private suspend fun verifyStagedArtifactsBounded(
        stagingDir: File,
        versionRelativePrefix: String,
        artifacts: List<ExtractedArtifactRecord>,
    ): AppError? = coroutineScope {
        val semaphore = Semaphore(VERIFICATION_CONCURRENCY)
        val prefixWithSlash = "$versionRelativePrefix/"
        val checks = artifacts.map { record ->
            async(dispatchers.default) {
                semaphore.withPermit {
                    currentCoroutineContext().ensureActive()
                    val relInsideVersion = record.safeRelativeOutputPath.removePrefix(prefixWithSlash)
                    val target = File(stagingDir, relInsideVersion)
                    if (!target.exists() || !target.isFile || target.length() != record.byteSize) {
                        AppError.StorageUnavailable(
                            userMessage = "Extracted artifact verification failed for \"${record.originalEntryPath}\".",
                            technicalDetail = "verify_mismatch:${record.safeRelativeOutputPath}",
                        )
                    } else {
                        null
                    }
                }
            }
        }
        checks.awaitAll().firstOrNull { it != null }
    }

    private suspend fun persistFailedOrCancelledReport(
        reportId: String,
        projectId: ProjectId,
        extractionVersion: Int,
        status: ExtractionStatus,
        error: AppError?,
        startedAt: Long,
    ) {
        val completedAt = System.currentTimeMillis()
        val report = ExtractionReport(
            reportId = reportId,
            projectId = projectId,
            extractionVersion = extractionVersion,
            status = status,
            manifestDecodeStatus = ManifestDecodeStatus.NOT_RUN,
            errorDiagnosticId = error?.diagnosticId,
            errorMessage = error?.userMessage,
            durationMs = (completedAt - startedAt).coerceAtLeast(1L),
            startedAtEpochMs = startedAt,
            completedAtEpochMs = completedAt,
        )
        val jobState = when (status) {
            ExtractionStatus.CANCELLED -> AnalysisJobState.Cancelled
            else -> AnalysisJobState.Failed(
                error ?: AppError.InternalFailure(
                    userMessage = "Extraction failed unexpectedly.",
                    technicalDetail = "unknown_extraction_failure",
                ),
            )
        }
        val jobRecord = AnalysisJobRecord(
            jobId = reportId,
            projectId = projectId,
            sessionType = SessionType.STATIC_ANALYSIS,
            jobType = "APK Extraction",
            state = jobState,
            createdAtEpochMs = startedAt,
            updatedAtEpochMs = completedAt,
        )
        val detail = if (status == ExtractionStatus.CANCELLED) {
            "Extraction cancelled; temporary staging files cleaned safely."
        } else {
            "Extraction failed (${error?.diagnosticId ?: "ERR"}): ${error?.userMessage ?: "Unknown error"}"
        }
        projectRepository.saveExtractionOutcome(
            report = report,
            artifacts = emptyList(),
            extractionJob = jobRecord,
            updateProjectLatestVersion = false,
            activityDetail = detail,
        )
    }

    private fun writeFileAtomically(target: File, content: String) {
        val part = File(target.parentFile, "${target.name}.part")
        part.writeText(content, Charsets.UTF_8)
        if (!part.renameTo(target)) {
            part.delete()
            throw IOException("Failed atomic rename for ${target.name}")
        }
    }

    private fun serializeReportToJson(
        report: ExtractionReport,
        artifacts: List<ExtractedArtifactRecord>,
        sourceBytes: Long?,
    ): String {
        val root = JSONObject().apply {
            put("reportId", report.reportId)
            put("projectId", report.projectId.value)
            put("extractionVersion", report.extractionVersion)
            put("status", report.status.name)
            put("manifestDecodeStatus", report.manifestDecodeStatus.name)
            put("sourceArchiveBytes", sourceBytes ?: JSONObject.NULL)
            put("dexCount", report.dexCount)
            put("dexTotalBytes", report.dexTotalBytes)
            put("resourceCount", report.resourceCount)
            put("resourceTotalBytes", report.resourceTotalBytes)
            put("assetCount", report.assetCount)
            put("assetTotalBytes", report.assetTotalBytes)
            put("nativeLibCount", report.nativeLibCount)
            put("nativeLibTotalBytes", report.nativeLibTotalBytes)
            put("nativeAbis", JSONArray(report.nativeAbis))
            put("unknownNativeAbis", JSONArray(report.unknownNativeAbis))
            put("otherEntryCount", report.otherEntryCount)
            put("unknownEntryCount", report.unknownEntryCount)
            put("totalExtractedArtifacts", report.totalExtractedArtifacts)
            put("totalExtractedBytes", report.totalExtractedBytes)
            put("durationMs", report.durationMs)
            put("startedAtEpochMs", report.startedAtEpochMs)
            put("completedAtEpochMs", report.completedAtEpochMs ?: JSONObject.NULL)
            put("manifestSummaryJsonPath", report.manifestSummaryJsonPath ?: JSONObject.NULL)
            put(
                "warnings",
                JSONArray().apply {
                    report.warnings.forEach { w ->
                        put(
                            JSONObject().apply {
                                put("code", w.code)
                                put("title", w.title)
                                put("detail", w.detail)
                                put("entryPath", w.entryPath ?: JSONObject.NULL)
                            },
                        )
                    }
                },
            )
            put(
                "artifactManifest",
                JSONArray().apply {
                    artifacts.forEach { a ->
                        put(
                            JSONObject().apply {
                                put("artifactId", a.artifactId)
                                put("category", a.category.name)
                                put("subcategory", a.subcategory ?: JSONObject.NULL)
                                put("originalEntryPath", a.originalEntryPath)
                                put("safeRelativeOutputPath", a.safeRelativeOutputPath)
                                put("byteSize", a.byteSize)
                                put("sha256Hex", a.sha256Hex)
                                put("extractionStatus", a.extractionStatus.name)
                                put("decoderStatus", a.decoderStatus ?: JSONObject.NULL)
                                put("createdAtEpochMs", a.createdAtEpochMs)
                            },
                        )
                    }
                },
            )
        }
        return root.toString(2)
    }

    private fun buildStableArtifactId(
        projectId: String,
        extractionVersion: Int,
        safeRelativePath: String,
    ): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$projectId|v$extractionVersion|$safeRelativePath".toByteArray(Charsets.UTF_8))
        return "ext_${digest.take(10).joinToString("") { "%02x".format(it) }}"
    }

    private class CountingInputStream(input: InputStream) : FilterInputStream(input) {
        var bytesRead: Long = 0L
            private set

        override fun read(): Int {
            val v = super.read()
            if (v != -1) bytesRead++
            return v
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val n = super.read(b, off, len)
            if (n > 0) bytesRead += n
            return n
        }
    }

    private class LimitAbortException(val appError: AppError) : IOException(appError.userMessage)

    companion object {
        private const val TAG = "ApkExtractionEngine"
        private const val STREAM_BUFFER_SIZE = 16 * 1024
        private const val STORAGE_CHECK_INTERVAL_BYTES = 1L * 1024L * 1024L
        private const val STORAGE_CHECK_INTERVAL_ENTRIES = 25
        private const val MAX_MANIFEST_DECODE_BYTES = 8 * 1024 * 1024L
        private const val MAX_ARSC_LOOKUP_BYTES = 8 * 1024 * 1024L
        private const val VERIFICATION_CONCURRENCY = 2
    }
}
