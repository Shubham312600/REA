package com.example.decompiler

import com.example.core.common.AppResult
import com.example.core.security.SafePathValidator
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.File
import java.security.MessageDigest

/**
 * Built-in pure-Kotlin decompiler provider implementing DecompilerProvider.
 * Combines DexBinaryParser, DalvikDisassembler, JavaLikeReconstructor,
 * ResourceTableDecoder, and BinaryXmlDecoder with zero external runtime dependencies.
 */
class BuiltInPureKotlinDecompilerProvider : DecompilerProvider {

    override val versionInfo: DecompilerVersionInfo = DecompilerVersionInfo(
        providerId = PROVIDER_ID,
        displayName = "APK Inspector Built-in Kotlin Engine",
        engineVersion = ENGINE_VERSION,
        licenseName = "Apache-2.0 (First-Party Pure Kotlin)",
        licenseSummary = "Zero external bytecode library dependencies; pure Kotlin DEX/Smali/AXML/ARSC implementation.",
        isBuiltIn = true,
    )

    override val capabilities: DecompilerCapabilities = DecompilerCapabilities(
        supportedDexVersions = DexBinaryParser.SUPPORTED_VERSIONS,
        outputFormats = setOf(
            DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED,
            DecompilerOutputFormat.SMALI,
            DecompilerOutputFormat.DECODED_XML,
            DecompilerOutputFormat.RESOURCE_TABLE,
        ),
        supportsCancellation = true,
        supportsLineNumberMapping = true,
        supportsProguardMapping = true,
        knownLimitations = listOf(
            "Reconstructed Java-like output uses structured statement translation with explicit goto labels for complex branches rather than full AST/de-sugaring recovery.",
            "Kotlin coroutines, lambdas, and synthetic compiler classes are displayed honestly as bytecode-level structures.",
            "Reserved, ODEX-optimized, or vendor-specific opcodes are flagged as unsupported rather than guessed; inspect Smali for raw units.",
            "Line numbers are shown strictly when present in DEX debug_info_item; stripped release builds will report absent line numbers.",
            "Obfuscated symbols are only remapped when the user explicitly imports and activates a matching R8/ProGuard mapping file.",
        ),
    )

    override suspend fun decompile(
        request: DecompileRequest,
        onProgress: (DecompileProgress) -> Unit,
    ): DecompileResult {
        val startMs = System.currentTimeMillis()
        val deadlineMs = startMs + request.limits.maxExecutionTimeMs
        val diagnostics = mutableListOf<DecompilerDiagnostic>()
        val dexUnits = mutableListOf<DexUnitSummary>()
        val allClasses = mutableListOf<DecompiledClassRecord>()
        val allResources = mutableListOf<DecodedResourceEntry>()
        val dexProgressMap = LinkedHashMap<String, DecompileDexProgress>()

        request.dexInputs.forEach { input ->
            dexProgressMap[input.dexFileName] = DecompileDexProgress(
                dexFileName = input.dexFileName,
                processedClasses = 0,
                totalClasses = 0,
                failedClasses = 0,
                status = DecompilationStatus.QUEUED,
            )
        }

        fun emitProgress(stage: String, processedUnits: Int, totalUnits: Int) {
            val pct = if (totalUnits > 0) ((processedUnits * 100) / totalUnits).coerceIn(0, 99) else null
            onProgress(
                DecompileProgress(
                    status = DecompilationStatus.RUNNING,
                    stageLabel = stage,
                    overallPercent = pct,
                    elapsedMs = (System.currentTimeMillis() - startMs).coerceAtLeast(0L),
                    dexProgress = dexProgressMap.values.toList(),
                    decodedResourcesCount = allResources.size,
                    warningCount = diagnostics.count { it.severity == DecompilerDiagnosticSeverity.WARNING },
                    errorCount = diagnostics.count { it.severity == DecompilerDiagnosticSeverity.ERROR },
                ),
            )
        }

        val totalWorkStages = (request.dexInputs.size + request.resourceInputs.size).coerceAtLeast(1)
        var completedWorkStages = 0
        var remainingClasses = request.limits.maxClassCount
        var remainingMethods = request.limits.maxTotalMethodCount
        var totalMemoryReadBytes = 0L
        var anyFatalFailure = false
        var anyPartialOrFailedClass = false

        try {
            // Stage 1: DEX analysis, Smali disassembly, and reconstructed Java-like generation
            for (dexInput in request.dexInputs) {
                currentCoroutineContext().ensureActive()
                if (System.currentTimeMillis() > deadlineMs) {
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = "LIMIT_EXECUTION_TIME",
                        severity = DecompilerDiagnosticSeverity.WARNING,
                        stage = "dex_decompile",
                        message = "Execution time budget (${request.limits.maxExecutionTimeMs} ms) exhausted before ${dexInput.dexFileName}.",
                        dexFileName = dexInput.dexFileName,
                    )
                    dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                        status = DecompilationStatus.FAILED,
                    )
                    dexUnits += DexUnitSummary(
                        dexFileName = dexInput.dexFileName,
                        dexVersion = null,
                        sha256Hex = dexInput.sha256Hex,
                        byteSize = dexInput.byteSize,
                        classCount = 0,
                        methodCount = 0,
                        decompiledClassCount = 0,
                        failedClassCount = 0,
                        status = DecompilationStatus.FAILED,
                        warningCount = 1,
                    )
                    break
                }

                dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                    status = DecompilationStatus.RUNNING,
                )
                emitProgress("Parsing ${dexInput.dexFileName}", completedWorkStages, totalWorkStages)

                if (!dexInput.file.exists() || !dexInput.file.isFile) {
                    anyFatalFailure = true
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = "DEX_FILE_MISSING",
                        severity = DecompilerDiagnosticSeverity.ERROR,
                        stage = "dex_parse",
                        message = "Extracted DEX file ${dexInput.dexFileName} is missing from workspace.",
                        dexFileName = dexInput.dexFileName,
                    )
                    dexUnits += failedDexSummary(dexInput)
                    dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                        status = DecompilationStatus.FAILED,
                    )
                    completedWorkStages++
                    continue
                }

                val fileLen = dexInput.file.length()
                if (fileLen > request.limits.maxDexFileSizeBytes || totalMemoryReadBytes + fileLen > request.limits.maxMemoryBudgetBytes) {
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = "LIMIT_MEMORY_OR_SIZE",
                        severity = DecompilerDiagnosticSeverity.ERROR,
                        stage = "dex_parse",
                        message = "${dexInput.dexFileName} ($fileLen bytes) exceeds configured size or memory budget.",
                        dexFileName = dexInput.dexFileName,
                    )
                    dexUnits += failedDexSummary(dexInput)
                    dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                        status = DecompilationStatus.FAILED,
                    )
                    completedWorkStages++
                    continue
                }

                val parsedDex = try {
                    val bytes = dexInput.file.readBytes()
                    totalMemoryReadBytes += bytes.size
                    DexBinaryParser.parse(
                        dexFileName = dexInput.dexFileName,
                        bytes = bytes,
                        limits = request.limits,
                        deadlineMs = deadlineMs,
                        remainingClassBudget = remainingClasses,
                        remainingMethodBudget = remainingMethods,
                    )
                } catch (c: CancellationException) {
                    throw c
                } catch (e: DexFormatException) {
                    anyFatalFailure = true
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = e.code,
                        severity = DecompilerDiagnosticSeverity.ERROR,
                        stage = "dex_parse",
                        message = e.message,
                        dexFileName = dexInput.dexFileName,
                    )
                    dexUnits += failedDexSummary(dexInput)
                    dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                        status = DecompilationStatus.FAILED,
                    )
                    completedWorkStages++
                    continue
                } catch (e: DexLimitException) {
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = e.code,
                        severity = DecompilerDiagnosticSeverity.WARNING,
                        stage = "dex_parse",
                        message = e.message,
                        dexFileName = dexInput.dexFileName,
                    )
                    dexUnits += failedDexSummary(dexInput)
                    dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                        status = DecompilationStatus.FAILED,
                    )
                    completedWorkStages++
                    continue
                } catch (e: Exception) {
                    anyFatalFailure = true
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = "DEX_UNEXPECTED_ERROR",
                        severity = DecompilerDiagnosticSeverity.ERROR,
                        stage = "dex_parse",
                        message = "Failed to parse ${dexInput.dexFileName}: ${e.message ?: e.javaClass.simpleName}",
                        dexFileName = dexInput.dexFileName,
                        technicalDetail = e.javaClass.simpleName,
                    )
                    dexUnits += failedDexSummary(dexInput)
                    dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(
                        status = DecompilationStatus.FAILED,
                    )
                    completedWorkStages++
                    continue
                }

                diagnostics += parsedDex.diagnostics
                if (parsedDex.truncatedByLimits) {
                    anyPartialOrFailedClass = true
                }

                val dexTotalClasses = parsedDex.classes.size
                var dexDecompiled = 0
                var dexFailed = 0
                var dexMethodTotal = 0
                var dexWarnings = parsedDex.diagnostics.size

                dexProgressMap[dexInput.dexFileName] = DecompileDexProgress(
                    dexFileName = dexInput.dexFileName,
                    processedClasses = 0,
                    totalClasses = dexTotalClasses,
                    failedClasses = 0,
                    status = DecompilationStatus.RUNNING,
                )

                for ((classIdx, parsedClass) in parsedDex.classes.withIndex()) {
                    if (classIdx % 8 == 0) {
                        currentCoroutineContext().ensureActive()
                        emitProgress(
                            "Decompiling ${dexInput.dexFileName} (${classIdx + 1}/$dexTotalClasses)",
                            completedWorkStages,
                            totalWorkStages,
                        )
                    }

                    val classResult = runCatching {
                        decompileSingleClass(
                            request = request,
                            dexInput = dexInput,
                            parsedDex = parsedDex,
                            parsedClass = parsedClass,
                        )
                    }

                    if (classResult.isSuccess) {
                        val rec = classResult.getOrThrow()
                        allClasses += rec
                        dexDecompiled++
                        dexMethodTotal += rec.methodCount
                        remainingClasses = (remainingClasses - 1).coerceAtLeast(0)
                        remainingMethods = (remainingMethods - rec.methodCount).coerceAtLeast(0)
                        if (rec.isPartialOrApproximate || rec.diagnostics.any { it.severity == DecompilerDiagnosticSeverity.ERROR }) {
                            anyPartialOrFailedClass = true
                        }
                        if (rec.diagnostics.isNotEmpty()) {
                            diagnostics += rec.diagnostics.filterNot { it in parsedDex.diagnostics }
                            dexWarnings += rec.diagnostics.size
                        }
                    } else {
                        dexFailed++
                        anyPartialOrFailedClass = true
                        val err = classResult.exceptionOrNull()
                        if (err is CancellationException) throw err
                        diagnostics += DecompilerDiagnostic(
                            code = "CLASS_DECOMPILE_FAILED",
                            severity = DecompilerDiagnosticSeverity.ERROR,
                            stage = "class_decompile",
                            message = "Failed to decompile ${parsedClass.descriptor}: ${err?.message ?: "unknown error"}",
                            dexFileName = dexInput.dexFileName,
                            classDescriptor = parsedClass.descriptor,
                            technicalDetail = err?.javaClass?.simpleName,
                        )
                    }

                    dexProgressMap[dexInput.dexFileName] = DecompileDexProgress(
                        dexFileName = dexInput.dexFileName,
                        processedClasses = classIdx + 1,
                        totalClasses = dexTotalClasses,
                        failedClasses = dexFailed,
                        status = DecompilationStatus.RUNNING,
                    )
                }

                val dexStatus = when {
                    dexFailed > 0 && dexDecompiled == 0 -> DecompilationStatus.FAILED
                    dexFailed > 0 || parsedDex.truncatedByLimits -> DecompilationStatus.PARTIALLY_COMPLETED
                    else -> DecompilationStatus.COMPLETED
                }
                dexProgressMap[dexInput.dexFileName] = dexProgressMap[dexInput.dexFileName]!!.copy(status = dexStatus)
                dexUnits += DexUnitSummary(
                    dexFileName = dexInput.dexFileName,
                    dexVersion = parsedDex.dexVersion,
                    sha256Hex = dexInput.sha256Hex,
                    byteSize = dexInput.byteSize,
                    classCount = dexTotalClasses,
                    methodCount = dexMethodTotal,
                    decompiledClassCount = dexDecompiled,
                    failedClassCount = dexFailed,
                    status = dexStatus,
                    warningCount = dexWarnings,
                )
                completedWorkStages++
            }

            // Stage 2: Resource Table (resources.arsc) & Binary XML (res/**/*.xml) decoding
            // Strictly excludes assets/ — only verified resource inputs enter this stage.
            val resourceTableInputs = request.resourceInputs.filter { it.isResourceTable }
            val xmlInputs = request.resourceInputs.filter { it.isBinaryXml && !it.isResourceTable }
            val resourceIdLookup = LinkedHashMap<Int, String>()

            for (resTable in resourceTableInputs) {
                currentCoroutineContext().ensureActive()
                emitProgress("Decoding resources.arsc", completedWorkStages, totalWorkStages)
                if (resTable.file.exists() && resTable.file.isFile) {
                    val bytes = resTable.file.readBytes()
                    val decoded = ResourceTableDecoder.decode(
                        projectId = request.projectId,
                        jobId = request.jobId,
                        bytes = bytes,
                        sourceRelativePath = resTable.safeRelativePath,
                        limits = request.limits,
                    )
                    allResources += decoded.entries
                    resourceIdLookup.putAll(decoded.resourceIdToName)
                    diagnostics += decoded.diagnostics
                    if (decoded.diagnostics.any { it.severity == DecompilerDiagnosticSeverity.ERROR }) {
                        anyPartialOrFailedClass = true
                    }
                }
                completedWorkStages++
            }

            var xmlIndex = 0
            for (xmlInput in xmlInputs) {
                currentCoroutineContext().ensureActive()
                if (System.currentTimeMillis() > deadlineMs) {
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = "LIMIT_EXECUTION_TIME",
                        severity = DecompilerDiagnosticSeverity.WARNING,
                        stage = "xml_decode",
                        message = "Time limit reached during binary XML decoding.",
                        resourcePath = xmlInput.originalEntryPath,
                    )
                    break
                }
                if (xmlIndex % 8 == 0) {
                    emitProgress("Decoding XML (${xmlIndex + 1}/${xmlInputs.size})", completedWorkStages, totalWorkStages)
                }
                xmlIndex++

                // Double-check strict res/ vs assets/ separation
                if (xmlInput.originalEntryPath.startsWith("assets/", ignoreCase = true)) {
                    completedWorkStages++
                    continue
                }

                if (!xmlInput.file.exists() || !xmlInput.file.isFile || xmlInput.file.length() > request.limits.maxResourceFileSizeBytes) {
                    completedWorkStages++
                    continue
                }

                val xmlBytes = xmlInput.file.readBytes()
                val decoded = BinaryXmlDecoder.decode(
                    bytes = xmlBytes,
                    resourceIdLookup = resourceIdLookup,
                    maxDepth = request.limits.maxRecursionDepth,
                )
                val safeXmlRel = "resources/xml/${sanitizeFileStem(xmlInput.originalEntryPath)}.xml"
                val writtenRel = if (decoded.xmlText != null) {
                    writeStagedText(request.stagingOutputDir, safeXmlRel, decoded.xmlText)
                } else {
                    null
                }
                if (decoded.error != null) {
                    anyPartialOrFailedClass = true
                    diagnostics += DecompilerDiagnostic(
                        code = "BINARY_XML_DECODE_FAILED",
                        severity = DecompilerDiagnosticSeverity.WARNING,
                        stage = "xml_decode",
                        message = "Could not decode ${xmlInput.originalEntryPath}: ${decoded.error}",
                        resourcePath = xmlInput.originalEntryPath,
                    )
                }
                decoded.warnings.forEach { warn ->
                    diagnostics += DecompilerDiagnostic(
                        code = "BINARY_XML_WARNING",
                        severity = DecompilerDiagnosticSeverity.WARNING,
                        stage = "xml_decode",
                        message = "${xmlInput.originalEntryPath}: $warn",
                        resourcePath = xmlInput.originalEntryPath,
                    )
                }

                val entryName = xmlInput.originalEntryPath.substringAfterLast('/').substringBeforeLast('.')
                val folderType = xmlInput.originalEntryPath
                    .removePrefix("res/")
                    .substringBefore('/', "xml")
                    .substringBefore('-')
                val previewLine = decoded.xmlText
                    ?.lineSequence()
                    ?.firstOrNull { it.trim().startsWith("<") && !it.trim().startsWith("<?") && !it.trim().startsWith("<!--") }
                    ?.trim()
                    ?.take(120)
                    ?: decoded.error
                    ?: "Binary XML (unparsed)"

                allResources += DecodedResourceEntry(
                    entryId = "${request.jobId}_xml_$xmlIndex",
                    projectId = request.projectId,
                    jobId = request.jobId,
                    resourceIdHex = "XML",
                    packageName = "res",
                    typeName = folderType,
                    entryName = entryName,
                    resourceCategory = if (decoded.xmlText != null) DecodedResourceType.XML_FILE else DecodedResourceType.UNKNOWN,
                    configQualifier = xmlInput.originalEntryPath.removePrefix("res/").substringBefore('/').substringAfter('-', "default"),
                    valuePreview = previewLine,
                    rawValueType = if (decoded.isBinaryXml) "BINARY_XML" else "TEXT_XML",
                    isUnknownOrUnsupported = decoded.xmlText == null,
                    decodedXmlRelativePath = writtenRel?.let { "${request.outputRelativeRoot}/$it" },
                    sourceRelativePath = xmlInput.safeRelativePath,
                    warnings = decoded.warnings + listOfNotNull(decoded.error),
                )
                completedWorkStages++
            }

            val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(0L)
            val hasAnyUsable = allClasses.isNotEmpty() || allResources.isNotEmpty()
            val hasErrors = diagnostics.any { it.severity == DecompilerDiagnosticSeverity.ERROR }
            val failedDexCount = dexUnits.count { it.status == DecompilationStatus.FAILED }
            val allClassesSucceeded =
                !anyPartialOrFailedClass &&
                    !anyFatalFailure &&
                    failedDexCount == 0 &&
                    dexUnits.all { it.failedClassCount == 0 } &&
                    allClasses.none { it.isPartialOrApproximate }

            val finalStatus = when {
                !hasAnyUsable && (hasErrors || request.dexInputs.isNotEmpty()) -> DecompilationStatus.FAILED
                allClassesSucceeded && !hasErrors -> DecompilationStatus.COMPLETED
                else -> DecompilationStatus.PARTIALLY_COMPLETED
            }

            onProgress(
                DecompileProgress(
                    status = finalStatus,
                    stageLabel = if (finalStatus == DecompilationStatus.COMPLETED) {
                        "Decompilation completed (all classes succeeded)"
                    } else if (finalStatus == DecompilationStatus.PARTIALLY_COMPLETED) {
                        "Decompilation partially completed with diagnostics"
                    } else {
                        "Decompilation failed"
                    },
                    overallPercent = 100,
                    elapsedMs = elapsed,
                    dexProgress = dexProgressMap.values.toList(),
                    decodedResourcesCount = allResources.size,
                    warningCount = diagnostics.count { it.severity == DecompilerDiagnosticSeverity.WARNING },
                    errorCount = diagnostics.count { it.severity == DecompilerDiagnosticSeverity.ERROR },
                ),
            )

            return DecompileResult(
                status = finalStatus,
                allClassesSucceeded = allClassesSucceeded,
                dexUnits = dexUnits,
                classes = allClasses,
                resources = allResources,
                diagnostics = diagnostics,
                elapsedMs = elapsed,
            )
        } catch (c: CancellationException) {
            throw c
        }
    }

    private fun decompileSingleClass(
        request: DecompileRequest,
        dexInput: DecompileInputDex,
        parsedDex: ParsedDexFile,
        parsedClass: ParsedDexClass,
    ): DecompiledClassRecord {
        val disasmByMethod = LinkedHashMap<String, DisassembledMethodResult>()
        val classDiagnostics = parsedClass.diagnostics.toMutableList()

        parsedClass.methods.forEach { method ->
            val key = DalvikDisassembler.methodKey(parsedClass.descriptor, method)
            val disasm = DalvikDisassembler.disassembleMethod(method, parsedDex)
            disasmByMethod[key] = disasm
            disasm.warnings.forEach { w ->
                classDiagnostics += DecompilerDiagnostic(
                    code = "UNSUPPORTED_BYTECODE",
                    severity = DecompilerDiagnosticSeverity.WARNING,
                    stage = "disassemble",
                    message = "${parsedClass.descriptor}->${method.name}: $w",
                    dexFileName = dexInput.dexFileName,
                    classDescriptor = parsedClass.descriptor,
                )
            }
        }

        val smaliResult = DalvikDisassembler.generateSmaliClass(
            parsedClass = parsedClass,
            dex = parsedDex,
            disassembledMethods = disasmByMethod,
            activeMapping = request.activeMapping,
        )
        val javaResult = JavaLikeReconstructor.reconstructClass(
            parsedClass = parsedClass,
            dex = parsedDex,
            disassembledMethods = disasmByMethod,
            activeMapping = request.activeMapping,
        )

        val stableId = stableHash("${request.jobId}:${dexInput.dexFileName}:${parsedClass.descriptor}")
        val dexStem = sanitizeFileStem(dexInput.dexFileName)
        val classStem = "${sanitizeFileStem(descriptorToJavaType(parsedClass.descriptor)).take(64)}_${stableId.take(8)}"

        val javaRel = writeStagedText(request.stagingOutputDir, "java/$dexStem/$classStem.java.txt", javaResult.javaDocument)
        val smaliRel = writeStagedText(request.stagingOutputDir, "smali/$dexStem/$classStem.smali", smaliResult.smaliDocument)

        val originalDisplayName = descriptorToJavaType(parsedClass.descriptor)
        val mappedDisplayName = request.activeMapping?.mapClassDescriptor(parsedClass.descriptor)
        val pkgName = (mappedDisplayName ?: originalDisplayName).substringBeforeLast('.', "")

        val fieldMeta = parsedClass.fields.map { f ->
            DecompiledFieldMetadata(
                name = f.name,
                mappedName = request.activeMapping?.mapFieldName(parsedClass.descriptor, f.name),
                descriptor = f.typeDescriptor,
                typeName = descriptorToJavaType(f.typeDescriptor),
                accessFlags = f.accessFlags,
                accessSummary = formatAccessFlags(f.accessFlags),
                isStatic = f.isStatic,
                initialValue = f.initialValue,
                annotations = f.annotations,
            )
        }

        val methodMeta = parsedClass.methods.map { m ->
            val key = DalvikDisassembler.methodKey(parsedClass.descriptor, m)
            val disasm = disasmByMethod[key]
            val mWarnings = m.warnings + disasm?.warnings.orEmpty()
            DecompiledMethodMetadata(
                stableId = stableHash("$stableId:${m.name}:${m.descriptor}:${m.codeOffset}"),
                name = m.name,
                mappedName = request.activeMapping?.mapMethodName(parsedClass.descriptor, m.name, m.descriptor),
                descriptor = m.descriptor,
                returnType = descriptorToJavaType(m.returnTypeDescriptor),
                parameterTypes = m.parameterTypeDescriptors.map { descriptorToJavaType(it) },
                accessFlags = m.accessFlags,
                accessSummary = formatAccessFlags(m.accessFlags, isMethod = true),
                isStatic = (m.accessFlags and 0x0008) != 0,
                isConstructor = m.name == "<init>" || m.name == "<clinit>",
                isSynthetic = (m.accessFlags and 0x1000) != 0,
                registerCount = m.registersSize,
                instructionCount = disasm?.instructions?.size ?: 0,
                codeOffset = m.codeOffset,
                dexMethodIndex = m.methodIndex,
                javaLineStart = javaResult.methodLineStarts[key] ?: 1,
                smaliLineStart = smaliResult.methodLineStarts[key] ?: 1,
                lineMappings = m.lineMappings,
                hasLineNumbers = m.lineMappings.isNotEmpty(),
                isApproximate = (disasm?.unsupportedCount ?: 0) > 0 || mWarnings.isNotEmpty(),
                annotations = m.annotations,
                warnings = mWarnings,
            )
        }

        return DecompiledClassRecord(
            stableId = stableId,
            projectId = request.projectId,
            jobId = request.jobId,
            dexFileName = dexInput.dexFileName,
            descriptor = parsedClass.descriptor,
            displayName = originalDisplayName,
            mappedDisplayName = mappedDisplayName,
            packageName = pkgName,
            accessFlags = parsedClass.accessFlags,
            accessSummary = formatAccessFlags(parsedClass.accessFlags, isClass = true),
            superClassDescriptor = parsedClass.superClassDescriptor,
            interfaceDescriptors = parsedClass.interfaceDescriptors,
            sourceFileName = parsedClass.sourceFileName,
            isObfuscatedHeuristic = javaResult.isObfuscatedHeuristic,
            hasLineNumbers = javaResult.hasLineNumbers,
            isPartialOrApproximate = javaResult.isPartialOrApproximate,
            methodCount = methodMeta.size,
            fieldCount = fieldMeta.size,
            javaRelativePath = "${request.outputRelativeRoot}/$javaRel",
            smaliRelativePath = "${request.outputRelativeRoot}/$smaliRel",
            fields = fieldMeta,
            methods = methodMeta,
            diagnostics = classDiagnostics,
        )
    }

    private fun writeStagedText(stagingRoot: File, relativePath: String, content: String): String {
        val resolved = SafePathValidator.resolveSafeChild(stagingRoot, relativePath)
        val targetFile = when (resolved) {
            is AppResult.Success -> resolved.value
            is AppResult.Failure -> throw IllegalStateException(resolved.error.userMessage)
        }
        targetFile.parentFile?.mkdirs()
        val tempFile = File(targetFile.parentFile, "${targetFile.name}.part")
        tempFile.writeText(content, Charsets.UTF_8)
        if (targetFile.exists()) targetFile.delete()
        if (!tempFile.renameTo(targetFile)) {
            targetFile.writeText(content, Charsets.UTF_8)
            tempFile.delete()
        }
        return relativePath
    }

    private fun failedDexSummary(input: DecompileInputDex): DexUnitSummary = DexUnitSummary(
        dexFileName = input.dexFileName,
        dexVersion = null,
        sha256Hex = input.sha256Hex,
        byteSize = input.byteSize,
        classCount = 0,
        methodCount = 0,
        decompiledClassCount = 0,
        failedClassCount = 0,
        status = DecompilationStatus.FAILED,
        warningCount = 1,
    )

    private fun sanitizeFileStem(raw: String): String =
        raw.replace(Regex("""[^A-Za-z0-9._-]"""), "_").trim('_').ifEmpty { "unit" }

    private fun stableHash(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.take(12).joinToString("") { "%02x".format(it) }
    }

    companion object {
        const val PROVIDER_ID = "builtin-pure-kotlin"
        const val ENGINE_VERSION = "1.4.0"
    }
}
