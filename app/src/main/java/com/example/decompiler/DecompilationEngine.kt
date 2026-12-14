package com.example.decompiler

import com.example.apk.SafSourceAccess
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
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.DecompilerRepository
import com.example.domain.repositories.ProjectRepository
import com.example.extraction.ExtractedArtifactCategory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/**
 * Orchestrates safe, cached, cancellable decompilation over immutable Part 04 extracted artifacts.
 * Guarantees original extracted files are never mutated and prior cached outputs survive
 * cancellation or failure of subsequent runs.
 */
class DecompilationEngine(
    private val providerRegistry: DecompilerProviderRegistry,
    private val storageManager: WorkspaceStorageManager,
    private val safSourceAccess: SafSourceAccess,
    private val projectRepository: ProjectRepository,
    private val decompilerRepository: DecompilerRepository,
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) {

    fun availableProviders(): List<DecompilerProvider> = providerRegistry.allProviders()

    fun activeProvider(providerId: String? = null): DecompilerProvider = providerRegistry.resolve(providerId)

    suspend fun decompileProject(
        projectId: ProjectId,
        limits: DecompilerLimits = DecompilerLimits(),
        providerId: String? = null,
        forceRerun: Boolean = false,
        onProgress: (DecompileProgress) -> Unit = {},
    ): AppResult<DecompilationExecutionResult> = withContext(dispatchers.io) {
        val startedAt = System.currentTimeMillis()
        val provider = providerRegistry.resolve(providerId)

        onProgress(
            DecompileProgress(
                status = DecompilationStatus.QUEUED,
                stageLabel = "Preparing decompilation job...",
                overallPercent = null,
                elapsedMs = 0L,
            ),
        )

        val project = when (val projRes = projectRepository.getProject(projectId)) {
            is AppResult.Success -> projRes.value
            is AppResult.Failure -> return@withContext projRes
        } ?: return@withContext AppResult.Failure(
            AppError.InvalidInput(
                userMessage = "Project could not be found in local database.",
                technicalDetail = "project_not_found=${projectId.value}",
            ),
        )

        val extractionVersion = project.latestExtractionVersion
        if (extractionVersion <= 0) {
            return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Extract the APK first before running the decompiler engine.",
                    technicalDetail = "no_completed_extraction",
                ),
            )
        }

        val projectDir = when (val dirRes = storageManager.resolveProjectWorkingDirectory(projectId.value)) {
            is AppResult.Success -> dirRes.value
            is AppResult.Failure -> return@withContext dirRes
        }

        val extractedArtifacts = when (val artRes = projectRepository.getExtractedArtifacts(projectId, extractionVersion)) {
            is AppResult.Success -> artRes.value
            is AppResult.Failure -> return@withContext artRes
        }

        // Discover ALL classes*.dex files from extracted artifacts (read-only)
        val dexArtifacts = extractedArtifacts
            .filter { it.category == ExtractedArtifactCategory.DEX }
            .sortedBy { it.originalEntryPath }

        // Strictly separate res/ and resources.arsc from assets/
        val resourceArtifacts = extractedArtifacts
            .filter { art ->
                art.category == ExtractedArtifactCategory.RESOURCE_TABLE ||
                    (art.category == ExtractedArtifactCategory.RESOURCE &&
                        !art.originalEntryPath.startsWith("assets/", ignoreCase = true) &&
                        art.originalEntryPath.endsWith(".xml", ignoreCase = true))
            }
            .sortedBy { it.originalEntryPath }

        val dexInputs = dexArtifacts.mapNotNull { art ->
            val resolved = SafePathValidator.resolveSafeChild(projectDir, art.safeRelativeOutputPath)
            val file = (resolved as? AppResult.Success)?.value ?: return@mapNotNull null
            DecompileInputDex(
                dexFileName = art.originalEntryPath,
                safeRelativePath = art.safeRelativeOutputPath,
                file = file,
                sha256Hex = art.sha256Hex,
                byteSize = art.byteSize,
            )
        }

        val resourceInputs = resourceArtifacts.mapNotNull { art ->
            val resolved = SafePathValidator.resolveSafeChild(projectDir, art.safeRelativeOutputPath)
            val file = (resolved as? AppResult.Success)?.value ?: return@mapNotNull null
            DecompileInputResource(
                originalEntryPath = art.originalEntryPath,
                safeRelativePath = art.safeRelativeOutputPath,
                file = file,
                sha256Hex = art.sha256Hex,
                byteSize = art.byteSize,
                isResourceTable = art.category == ExtractedArtifactCategory.RESOURCE_TABLE,
                isBinaryXml = art.originalEntryPath.endsWith(".xml", ignoreCase = true),
            )
        }

        if (dexInputs.isEmpty() && resourceInputs.isEmpty()) {
            return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "No extracted DEX files or Android resources were found in extraction v$extractionVersion.",
                    technicalDetail = "empty_decompile_inputs",
                ),
            )
        }

        // Load opt-in active mapping file ONLY if explicitly enabled by the user
        val activeMappingRecord = when (val mapRes = decompilerRepository.getActiveMappingFile(projectId)) {
            is AppResult.Success -> mapRes.value
            is AppResult.Failure -> null
        }
        val parsedMapping = activeMappingRecord?.let { rec ->
            val mapFile = (SafePathValidator.resolveSafeChild(projectDir, rec.relativePrivatePath) as? AppResult.Success)?.value
            if (mapFile != null && mapFile.exists() && mapFile.isFile) {
                runCatching { ProguardMappingParser.parse(mapFile.readText(Charsets.UTF_8)) }.getOrNull()
            } else {
                null
            }
        }

        val cacheKey = computeCacheKey(
            extractionVersion = extractionVersion,
            dexInputs = dexInputs,
            resourceInputs = resourceInputs,
            provider = provider,
            limits = limits,
            activeMappingSha256 = activeMappingRecord?.sha256Hex,
        )

        // Check persistent cache if not forcing rerun
        if (!forceRerun) {
            val cachedJob = (decompilerRepository.findCachedUsableJob(projectId, cacheKey) as? AppResult.Success)?.value
            if (cachedJob != null) {
                val cachedRoot = (SafePathValidator.resolveSafeChild(projectDir, cachedJob.outputRelativeRoot) as? AppResult.Success)?.value
                if (cachedRoot != null && cachedRoot.exists() && cachedRoot.isDirectory) {
                    val dexUnits = (decompilerRepository.getDexUnitsForJob(cachedJob.jobId) as? AppResult.Success)?.value.orEmpty()
                    val classes = (decompilerRepository.getClassesForJob(cachedJob.jobId) as? AppResult.Success)?.value.orEmpty()
                    val resources = (decompilerRepository.getResourcesForJob(cachedJob.jobId) as? AppResult.Success)?.value.orEmpty()
                    onProgress(
                        DecompileProgress(
                            status = cachedJob.status,
                            stageLabel = "Loaded cached decompilation (${classes.size} classes, ${resources.size} resources)",
                            overallPercent = 100,
                            elapsedMs = 0L,
                            dexProgress = dexUnits.map {
                                DecompileDexProgress(it.dexFileName, it.decompiledClassCount, it.classCount, it.failedClassCount, it.status)
                            },
                            decodedResourcesCount = resources.size,
                            warningCount = cachedJob.diagnostics.count { it.severity == DecompilerDiagnosticSeverity.WARNING },
                            errorCount = cachedJob.diagnostics.count { it.severity == DecompilerDiagnosticSeverity.ERROR },
                        ),
                    )
                    logger.log(LogLevel.INFO, TAG, "Cache hit for project=${projectId.value} key=$cacheKey")
                    return@withContext AppResult.Success(
                        DecompilationExecutionResult(
                            job = cachedJob.copy(loadedFromCache = true),
                            dexUnits = dexUnits,
                            classes = classes,
                            resources = resources,
                            loadedFromCache = true,
                        ),
                    )
                }
            }
        }

        // Prepare isolated staging directory (never modifies extracted/v<N>/ or prior cache directories)
        val decompiledBaseDir = File(projectDir, DECOMPILED_DIR).apply { mkdirs() }
        cleanStaleStagingDirs(decompiledBaseDir)

        val jobId = "dec_${UUID.randomUUID().toString().replace("-", "").take(12)}"
        val nonce = UUID.randomUUID().toString().take(8)
        val stagingDir = File(decompiledBaseDir, "$STAGING_PREFIX$nonce").apply { mkdirs() }
        val outputRelativeRoot = "$DECOMPILED_DIR/$cacheKey"
        val finalTargetDir = File(decompiledBaseDir, cacheKey)

        val request = DecompileRequest(
            projectId = projectId,
            extractionVersion = extractionVersion,
            jobId = jobId,
            cacheKey = cacheKey,
            dexInputs = dexInputs,
            resourceInputs = resourceInputs,
            stagingOutputDir = stagingDir,
            outputRelativeRoot = outputRelativeRoot,
            limits = limits,
            activeMapping = parsedMapping,
            activeMappingRecord = activeMappingRecord,
        )

        var promoted = false
        try {
            val result = withContext(dispatchers.default) {
                provider.decompile(request, onProgress)
            }

            if (result.status.isUsableOutput) {
                promoteStagingAtomically(stagingDir, finalTargetDir)
                promoted = true
            }

            val completedAt = System.currentTimeMillis()
            val totalClasses = result.dexUnits.sumOf { it.classCount }
            val decompiledClasses = result.classes.size
            val failedClasses = result.dexUnits.sumOf { it.failedClassCount }
            val totalMethods = result.classes.sumOf { it.methodCount }
            val unsupportedResources = result.resources.count { it.isUnknownOrUnsupported }

            val jobRecord = DecompilationJobRecord(
                jobId = jobId,
                projectId = projectId,
                extractionVersion = extractionVersion,
                cacheKey = cacheKey,
                providerId = provider.versionInfo.providerId,
                providerVersion = provider.versionInfo.engineVersion,
                status = result.status,
                allClassesSucceeded = result.allClassesSucceeded,
                totalDexCount = dexInputs.size,
                totalClassCount = totalClasses,
                decompiledClassCount = decompiledClasses,
                failedClassCount = failedClasses,
                totalMethodCount = totalMethods,
                decodedResourceCount = result.resources.size,
                unsupportedResourceCount = unsupportedResources,
                activeMappingId = activeMappingRecord?.mappingId,
                activeMappingName = activeMappingRecord?.displayName,
                outputRelativeRoot = outputRelativeRoot,
                elapsedMs = result.elapsedMs,
                diagnostics = result.diagnostics,
                startedAtEpochMs = startedAt,
                completedAtEpochMs = completedAt,
                loadedFromCache = false,
            )

            val analysisJob = AnalysisJobRecord(
                jobId = jobId,
                projectId = projectId,
                projectName = project.name,
                sessionType = SessionType.STATIC_ANALYSIS,
                jobType = "Decompile (${provider.versionInfo.providerId} v${provider.versionInfo.engineVersion})",
                state = when (result.status) {
                    DecompilationStatus.COMPLETED,
                    DecompilationStatus.PARTIALLY_COMPLETED,
                    -> AnalysisJobState.Succeeded(completedAt)
                    DecompilationStatus.CANCELLED -> AnalysisJobState.Cancelled
                    else -> AnalysisJobState.Failed(
                        AppError.InvalidInput(
                            userMessage = "Decompilation failed for ${project.name}.",
                            technicalDetail = "status=${result.status.name}",
                        ),
                    )
                },
                createdAtEpochMs = startedAt,
                updatedAtEpochMs = completedAt,
            )

            val saveRes = decompilerRepository.saveDecompilationOutcome(
                job = jobRecord,
                dexUnits = result.dexUnits,
                classes = result.classes,
                resources = result.resources,
                analysisJob = analysisJob,
                activityTitle = if (result.allClassesSucceeded) "APK Decompiled" else "Decompilation ${result.status.label}",
                activityDetail = "${project.name}: $decompiledClasses/$totalClasses classes across ${dexInputs.size} DEX, ${result.resources.size} resources (${result.elapsedMs} ms).",
            )
            if (saveRes is AppResult.Failure) {
                return@withContext saveRes
            }

            AppResult.Success(
                DecompilationExecutionResult(
                    job = jobRecord,
                    dexUnits = result.dexUnits,
                    classes = result.classes,
                    resources = result.resources,
                    loadedFromCache = false,
                ),
            )
        } catch (c: CancellationException) {
            withContext(NonCancellable) {
                val cancelledAt = System.currentTimeMillis()
                val elapsed = (cancelledAt - startedAt).coerceAtLeast(0L)
                onProgress(
                    DecompileProgress(
                        status = DecompilationStatus.CANCELLED,
                        stageLabel = "Decompilation cancelled (prior cached outputs preserved)",
                        overallPercent = null,
                        elapsedMs = elapsed,
                    ),
                )
                val cancelledJob = DecompilationJobRecord(
                    jobId = jobId,
                    projectId = projectId,
                    extractionVersion = extractionVersion,
                    cacheKey = cacheKey,
                    providerId = provider.versionInfo.providerId,
                    providerVersion = provider.versionInfo.engineVersion,
                    status = DecompilationStatus.CANCELLED,
                    allClassesSucceeded = false,
                    totalDexCount = dexInputs.size,
                    totalClassCount = 0,
                    decompiledClassCount = 0,
                    failedClassCount = 0,
                    totalMethodCount = 0,
                    decodedResourceCount = 0,
                    unsupportedResourceCount = 0,
                    activeMappingId = activeMappingRecord?.mappingId,
                    activeMappingName = activeMappingRecord?.displayName,
                    outputRelativeRoot = outputRelativeRoot,
                    elapsedMs = elapsed,
                    diagnostics = listOf(
                        DecompilerDiagnostic(
                            code = "DECOMPILE_CANCELLED",
                            severity = DecompilerDiagnosticSeverity.INFO,
                            stage = "lifecycle",
                            message = "Decompilation was cancelled by user; previously completed outputs remain intact.",
                        ),
                    ),
                    startedAtEpochMs = startedAt,
                    completedAtEpochMs = cancelledAt,
                )
                decompilerRepository.saveDecompilationOutcome(
                    job = cancelledJob,
                    dexUnits = emptyList(),
                    classes = emptyList(),
                    resources = emptyList(),
                    analysisJob = AnalysisJobRecord(
                        jobId = jobId,
                        projectId = projectId,
                        projectName = project.name,
                        sessionType = SessionType.STATIC_ANALYSIS,
                        jobType = "Decompile (${provider.versionInfo.providerId})",
                        state = AnalysisJobState.Cancelled,
                        createdAtEpochMs = startedAt,
                        updatedAtEpochMs = cancelledAt,
                    ),
                    activityTitle = "Decompilation Cancelled",
                    activityDetail = "Cancelled decompilation for ${project.name}; prior outputs untouched.",
                )
            }
            throw c
        } catch (e: Exception) {
            val err = AppError.InternalFailure(
                userMessage = "Decompilation failed unexpectedly: ${e.message ?: e.javaClass.simpleName}",
                technicalDetail = e.javaClass.simpleName,
                cause = e,
            )
            logger.logError(TAG, err)
            AppResult.Failure(err)
        } finally {
            if (!promoted && stagingDir.exists()) {
                stagingDir.deleteRecursively()
            }
        }
    }

    suspend fun importMappingFile(
        projectId: ProjectId,
        uriString: String,
        maxMappingBytes: Long = 16L * 1024L * 1024L,
    ): AppResult<MappingFileRecord> = withContext(dispatchers.io) {
        val meta = when (val m = safSourceAccess.inspectAndAcquireReadPermission(uriString)) {
            is AppResult.Success -> m.value
            is AppResult.Failure -> return@withContext m
        }
        val projectDir = when (val d = storageManager.resolveProjectWorkingDirectory(projectId.value)) {
            is AppResult.Success -> d.value
            is AppResult.Failure -> return@withContext d
        }
        val stream = when (val s = safSourceAccess.openInputStream(uriString)) {
            is AppResult.Success -> s.value
            is AppResult.Failure -> return@withContext s
        }

        val bytes = try {
            stream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0L
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > maxMappingBytes) {
                        return@withContext AppResult.Failure(
                            AppError.ResourceLimitExceeded(
                                userMessage = "Mapping file exceeds the ${maxMappingBytes / (1024 * 1024)} MB safety limit.",
                                technicalDetail = "mapping_size>$maxMappingBytes",
                            ),
                        )
                    }
                    out.write(buf, 0, read)
                }
                out.toByteArray()
            }
        } catch (e: Exception) {
            return@withContext AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Could not read selected mapping file.",
                    technicalDetail = e.javaClass.simpleName,
                    cause = e,
                ),
            )
        }

        if (bytes.isEmpty()) {
            return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected mapping file is empty.",
                    technicalDetail = "empty_mapping_file",
                ),
            )
        }

        val text = String(bytes, Charsets.UTF_8)
        val parsed = ProguardMappingParser.parse(text)
        if (parsed.classMappingCount == 0 && parsed.memberMappingCount == 0) {
            return@withContext AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "No valid R8/ProGuard class or member mapping entries were recognized in ${meta.displayName}.",
                    technicalDetail = "unrecognized_mapping_format",
                ),
            )
        }

        val sha = sha256Hex(bytes)
        val relPath = "$MAPPINGS_DIR/${sha.take(16)}.txt"
        val targetFile = when (val r = SafePathValidator.resolveSafeChild(projectDir, relPath)) {
            is AppResult.Success -> r.value
            is AppResult.Failure -> return@withContext r
        }
        targetFile.parentFile?.mkdirs()
        targetFile.writeBytes(bytes)

        val record = MappingFileRecord(
            mappingId = "map_${sha.take(12)}",
            projectId = projectId,
            displayName = meta.displayName,
            sha256Hex = sha,
            byteSize = bytes.size.toLong(),
            relativePrivatePath = relPath,
            classMappingCount = parsed.classMappingCount,
            memberMappingCount = parsed.memberMappingCount,
            isActive = false, // Strictly opt-in: user must explicitly activate
            importedAtEpochMs = System.currentTimeMillis(),
        )
        when (val save = decompilerRepository.saveMappingFile(record)) {
            is AppResult.Success -> AppResult.Success(record)
            is AppResult.Failure -> save
        }
    }

    suspend fun loadSourceDocument(
        projectId: ProjectId,
        classRecord: DecompiledClassRecord,
        format: DecompilerOutputFormat,
    ): AppResult<DecompiledSourceDocument> = withContext(dispatchers.io) {
        val projectDir = when (val d = storageManager.resolveProjectWorkingDirectory(projectId.value)) {
            is AppResult.Success -> d.value
            is AppResult.Failure -> return@withContext d
        }
        val relPath = when (format) {
            DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED -> classRecord.javaRelativePath
            DecompilerOutputFormat.SMALI -> classRecord.smaliRelativePath
            else -> null
        } ?: return@withContext AppResult.Failure(
            AppError.InvalidInput(
                userMessage = "No ${format.label} document is available for ${classRecord.descriptor}.",
                technicalDetail = "missing_doc_path",
            ),
        )

        val file = when (val r = SafePathValidator.resolveSafeChild(projectDir, relPath)) {
            is AppResult.Success -> r.value
            is AppResult.Failure -> return@withContext r
        }
        if (!file.exists() || !file.isFile) {
            return@withContext AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Cached ${format.label} file is missing from workspace; rerun decompilation to regenerate.",
                    technicalDetail = "missing_cached_file=$relPath",
                ),
            )
        }

        val warnings = buildList {
            if (!classRecord.hasLineNumbers) {
                add("Debug line-number metadata is absent in DEX; bytecode offsets are shown instead.")
            }
            if (classRecord.isObfuscatedHeuristic && classRecord.mappedDisplayName == null) {
                add("Obfuscated identifiers detected; original names cannot be recovered without a matching R8/ProGuard mapping.")
            }
            if (classRecord.isPartialOrApproximate) {
                add("Output contains unsupported opcodes or approximate reconstruction; verify against Smali.")
            }
            classRecord.diagnostics.forEach { d -> add("${d.code}: ${d.message}") }
        }

        AppResult.Success(
            DecompiledSourceDocument(
                classId = classRecord.stableId,
                format = format,
                content = file.readText(Charsets.UTF_8),
                isReconstructed = format == DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED,
                disclaimerBanner = if (format == DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED) {
                    JavaLikeReconstructor.RECONSTRUCTION_DISCLAIMER
                } else {
                    "Smali disassembly derived directly from Dalvik bytecode in ${classRecord.dexFileName}."
                },
                sourceFileName = classRecord.sourceFileName,
                hasLineNumbers = classRecord.hasLineNumbers,
                warnings = warnings,
            ),
        )
    }

    suspend fun loadDecodedXmlText(
        projectId: ProjectId,
        resource: DecodedResourceEntry,
    ): AppResult<String> = withContext(dispatchers.io) {
        val relPath = resource.decodedXmlRelativePath ?: return@withContext AppResult.Failure(
            AppError.InvalidInput(
                userMessage = "No decoded XML document is available for ${resource.entryName}.",
                technicalDetail = "no_decoded_xml_path",
            ),
        )
        val projectDir = when (val d = storageManager.resolveProjectWorkingDirectory(projectId.value)) {
            is AppResult.Success -> d.value
            is AppResult.Failure -> return@withContext d
        }
        val file = when (val r = SafePathValidator.resolveSafeChild(projectDir, relPath)) {
            is AppResult.Success -> r.value
            is AppResult.Failure -> return@withContext r
        }
        if (!file.exists() || !file.isFile) {
            return@withContext AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Cached decoded XML file is missing; rerun decompilation.",
                    technicalDetail = "missing_xml=$relPath",
                ),
            )
        }
        AppResult.Success(file.readText(Charsets.UTF_8))
    }

    fun computeCacheKey(
        extractionVersion: Int,
        dexInputs: List<DecompileInputDex>,
        resourceInputs: List<DecompileInputResource>,
        provider: DecompilerProvider,
        limits: DecompilerLimits,
        activeMappingSha256: String?,
    ): String {
        val payload = buildString {
            append("ext=v").append(extractionVersion).append('|')
            append("prov=").append(provider.versionInfo.providerId).append('@').append(provider.versionInfo.engineVersion).append('|')
            append("lim=").append(limits.signature()).append('|')
            append("map=").append(activeMappingSha256 ?: "none").append('|')
            dexInputs.sortedBy { it.dexFileName }.forEach {
                append("dex:").append(it.dexFileName).append('=').append(it.sha256Hex).append(';')
            }
            resourceInputs.sortedBy { it.originalEntryPath }.forEach {
                append("res:").append(it.originalEntryPath).append('=').append(it.sha256Hex).append(';')
            }
        }
        return sha256Hex(payload.toByteArray(Charsets.UTF_8)).take(20)
    }

    private fun promoteStagingAtomically(stagingDir: File, targetDir: File) {
        val backupDir = if (targetDir.exists()) {
            File(targetDir.parentFile, ".backup_${targetDir.name}_${System.nanoTime()}").also { b ->
                if (!targetDir.renameTo(b)) {
                    targetDir.deleteRecursively()
                }
            }
        } else {
            null
        }
        if (!stagingDir.renameTo(targetDir)) {
            stagingDir.copyRecursively(targetDir, overwrite = true)
            stagingDir.deleteRecursively()
        }
        backupDir?.deleteRecursively()
    }

    private fun cleanStaleStagingDirs(decompiledBaseDir: File) {
        decompiledBaseDir.listFiles()
            ?.filter { it.isDirectory && (it.name.startsWith(STAGING_PREFIX) || it.name.startsWith(".backup_")) }
            ?.forEach { it.deleteRecursively() }
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    companion object {
        private const val TAG = "DecompilationEngine"
        const val DECOMPILED_DIR = "decompiled"
        const val MAPPINGS_DIR = "mappings"
        const val STAGING_PREFIX = ".staging_"
    }
}
