package com.example.explorer.search

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.SearchIndexEntryEntity
import com.example.decompiler.BinaryXmlDecoder
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompilerOutputFormat
import com.example.domain.repositories.ExplorerRepository
import com.example.explorer.ExplorerDocumentCatalog
import com.example.explorer.ExplorerDocumentKind
import com.example.explorer.ExplorerDocumentLoader
import com.example.explorer.ExplorerFormat
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.security.MessageDigest

/**
 * Builds and caches a project-scoped Room search index across all 8 Explorer search scopes.
 * Invalidates automatically whenever the extraction version, decompilation job, cache key,
 * provider version, or index schema version changes.
 */
class ExplorerSearchIndexer(
    private val explorerRepository: ExplorerRepository,
    private val decompilationEngine: DecompilationEngine,
    private val storageManager: WorkspaceStorageManager,
    private val dispatchers: DispatcherProvider,
) {

    suspend fun ensureIndexBuilt(
        projectId: ProjectId,
        extractionReport: ExtractionReport?,
        decompilationJob: DecompilationJobRecord?,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog,
        onProgress: (SearchUiState.Indexing) -> Unit = {},
    ): AppResult<SearchIndexMeta> = withContext(dispatchers.default) {
        val extractionVersion = extractionReport?.extractionVersion ?: 0
        val fingerprint = computeFingerprint(
            extractionVersion = extractionVersion,
            job = decompilationJob,
            classCount = classes.size,
            resourceCount = resources.size,
        )

        val existing = when (val res = explorerRepository.getSearchIndexMeta(projectId)) {
            is AppResult.Success -> res.value
            is AppResult.Failure -> return@withContext res
        }
        if (existing != null &&
            existing.indexFingerprint == fingerprint &&
            existing.schemaVersion == INDEX_SCHEMA_VERSION
        ) {
            return@withContext AppResult.Success(existing)
        }

        val startMs = System.currentTimeMillis()
        val entries = ArrayList<SearchIndexEntryEntity>(
            (classes.size * 6 + resources.size + 64).coerceAtMost(MAX_TOTAL_INDEX_ENTRIES),
        )
        val totalUnits = classes.size + resources.size + 1

        try {
            onProgress(
                SearchUiState.Indexing(
                    stageLabel = "Indexing manifest & classes…",
                    processedUnits = 0,
                    totalUnits = totalUnits,
                ),
            )

            // 1. Manifest components & metadata
            indexManifest(
                projectId = projectId,
                catalog = catalog,
                resources = resources,
                out = entries,
            )

            // 2. Classes, methods, fields, decompiled text, smali text, string constants
            var sourceTextEntriesCount = 0
            classes.forEachIndexed { index, cls ->
                currentCoroutineContext().ensureActive()
                if (index % 25 == 0) {
                    onProgress(
                        SearchUiState.Indexing(
                            stageLabel = "Indexing ${cls.simpleName} (${index + 1}/${classes.size})…",
                            processedUnits = index,
                            totalUnits = totalUnits,
                        ),
                    )
                }

                val classDocId = com.example.explorer.PackageTreeBuilder.classDocumentId(cls.stableId)
                val classVisibility = normalizeVisibility(cls.accessSummary)
                val classFormat = if (cls.javaRelativePath != null) {
                    ExplorerFormat.JAVA_LIKE_RECONSTRUCTED
                } else {
                    ExplorerFormat.SMALI
                }

                val classSearchable = buildString {
                    append(cls.effectiveDisplayName)
                    if (cls.mappedDisplayName != null && cls.mappedDisplayName != cls.displayName) {
                        append(' ').append(cls.displayName)
                    }
                    append(' ').append(cls.descriptor)
                }
                entries += SearchIndexEntryEntity(
                    projectId = projectId.value,
                    scope = SearchScope.CLASS_PACKAGE.name,
                    documentId = classDocId,
                    documentKind = ExplorerDocumentKind.CLASS.name,
                    targetFormat = classFormat.name,
                    classOrFileLabel = cls.effectiveDisplayName,
                    packageName = cls.packageName.ifBlank { null },
                    contextLabel = cls.accessSummary,
                    dexOrigin = cls.dexFileName,
                    visibility = classVisibility,
                    symbolId = null,
                    lineNumber = null,
                    locationLabel = cls.dexFileName,
                    locationResolvable = false,
                    searchableText = classSearchable,
                    searchableLower = classSearchable.lowercase(),
                    snippet = "${cls.accessSummary} class ${cls.effectiveDisplayName}",
                )

                // Methods
                cls.methods.forEach { method ->
                    if (entries.size >= MAX_TOTAL_INDEX_ENTRIES) return@forEach
                    val methodSearchable = buildString {
                        append(method.effectiveName)
                        if (method.mappedName != null && method.mappedName != method.name) {
                            append(' ').append(method.name)
                        }
                        append(' ').append(method.descriptor)
                        append(' ').append(method.returnType)
                        if (method.parameterTypes.isNotEmpty()) {
                            append(' ').append(method.parameterTypes.joinToString(", "))
                        }
                    }
                    val methodLine = if (cls.hasLineNumbers) method.javaLineStart else null
                    val locLabel = if (methodLine != null) {
                        "Line $methodLine"
                    } else {
                        "@0x${method.codeOffset.toString(16).padStart(4, '0')}"
                    }
                    entries += SearchIndexEntryEntity(
                        projectId = projectId.value,
                        scope = SearchScope.METHOD_DESCRIPTOR.name,
                        documentId = classDocId,
                        documentKind = ExplorerDocumentKind.CLASS.name,
                        targetFormat = classFormat.name,
                        classOrFileLabel = cls.effectiveDisplayName,
                        packageName = cls.packageName.ifBlank { null },
                        contextLabel = "${method.effectiveName}(${method.parameterTypes.joinToString(", ")}) -> ${method.returnType}",
                        dexOrigin = cls.dexFileName,
                        visibility = normalizeVisibility(method.accessSummary),
                        symbolId = method.stableId,
                        lineNumber = methodLine,
                        locationLabel = locLabel,
                        locationResolvable = true,
                        searchableText = methodSearchable,
                        searchableLower = methodSearchable.lowercase(),
                        snippet = "${method.accessSummary} ${method.returnType} ${method.effectiveName}(${method.parameterTypes.joinToString(", ")})",
                    )
                }

                // Fields (+ static string initializers)
                cls.fields.forEach { field ->
                    if (entries.size >= MAX_TOTAL_INDEX_ENTRIES) return@forEach
                    val effectiveFieldName = field.mappedName ?: field.name
                    val fieldSearchable = buildString {
                        append(effectiveFieldName)
                        if (field.mappedName != null && field.mappedName != field.name) {
                            append(' ').append(field.name)
                        }
                        append(' ').append(field.typeName)
                        append(' ').append(field.descriptor)
                    }
                    entries += SearchIndexEntryEntity(
                        projectId = projectId.value,
                        scope = SearchScope.FIELD_NAME.name,
                        documentId = classDocId,
                        documentKind = ExplorerDocumentKind.CLASS.name,
                        targetFormat = classFormat.name,
                        classOrFileLabel = cls.effectiveDisplayName,
                        packageName = cls.packageName.ifBlank { null },
                        contextLabel = "${field.typeName} $effectiveFieldName",
                        dexOrigin = cls.dexFileName,
                        visibility = normalizeVisibility(field.accessSummary),
                        symbolId = "field:${field.name}",
                        lineNumber = null,
                        locationLabel = field.accessSummary,
                        locationResolvable = false,
                        searchableText = fieldSearchable,
                        searchableLower = fieldSearchable.lowercase(),
                        snippet = "${field.accessSummary} ${field.typeName} $effectiveFieldName${field.initialValue?.let { " = $it" } ?: ""}",
                    )

                    val initVal = field.initialValue?.trim()
                    if (!initVal.isNullOrEmpty() && (initVal.startsWith("\"") || initVal.length >= 2)) {
                        val cleaned = initVal.removeSurrounding("\"")
                        if (cleaned.isNotEmpty() && entries.size < MAX_TOTAL_INDEX_ENTRIES) {
                            entries += SearchIndexEntryEntity(
                                projectId = projectId.value,
                                scope = SearchScope.STRING_CONSTANT.name,
                                documentId = classDocId,
                                documentKind = ExplorerDocumentKind.CLASS.name,
                                targetFormat = classFormat.name,
                                classOrFileLabel = cls.effectiveDisplayName,
                                packageName = cls.packageName.ifBlank { null },
                                contextLabel = "Field $effectiveFieldName",
                                dexOrigin = cls.dexFileName,
                                visibility = normalizeVisibility(field.accessSummary),
                                symbolId = "field:${field.name}",
                                lineNumber = null,
                                locationLabel = "Field initializer",
                                locationResolvable = false,
                                searchableText = cleaned,
                                searchableLower = cleaned.lowercase(),
                                snippet = "$effectiveFieldName = \"$cleaned\"",
                            )
                        }
                    }
                }

                // Read Smali & Java-like text from workspace cache if available and under source budget
                if (sourceTextEntriesCount < MAX_TOTAL_SOURCE_TEXT_ENTRIES &&
                    entries.size < MAX_TOTAL_INDEX_ENTRIES
                ) {
                    sourceTextEntriesCount += indexClassTextDocuments(
                        projectId = projectId,
                        cls = cls,
                        classDocId = classDocId,
                        remainingBudget = MAX_TOTAL_INDEX_ENTRIES - entries.size,
                        out = entries,
                    )
                }
            }

            // 3. Resources (Decoded XML + resources.arsc entries)
            val resStartUnit = classes.size + 1
            resources.forEachIndexed { idx, res ->
                currentCoroutineContext().ensureActive()
                if (entries.size >= MAX_TOTAL_INDEX_ENTRIES) return@forEachIndexed
                if (idx % 100 == 0) {
                    onProgress(
                        SearchUiState.Indexing(
                            stageLabel = "Indexing resources (${idx + 1}/${resources.size})…",
                            processedUnits = resStartUnit + idx,
                            totalUnits = totalUnits,
                        ),
                    )
                }
                val isXml = res.decodedXmlRelativePath != null
                val docId = if (isXml) {
                    ExplorerDocumentLoader.xmlDocumentId(res.entryId)
                } else {
                    ExplorerDocumentLoader.RESOURCE_TABLE_DOC_ID
                }
                val docKind = if (isXml) ExplorerDocumentKind.XML_RESOURCE else ExplorerDocumentKind.RESOURCE_TABLE
                val format = if (isXml) ExplorerFormat.DECODED_XML else ExplorerFormat.RESOURCE_TABLE
                val searchable = "${res.packageName}:${res.typeName}/${res.entryName} @${res.typeName}/${res.entryName} ${res.resourceIdHex} ${res.valuePreview}"
                entries += SearchIndexEntryEntity(
                    projectId = projectId.value,
                    scope = SearchScope.RESOURCE_NAME_VALUE.name,
                    documentId = docId,
                    documentKind = docKind.name,
                    targetFormat = format.name,
                    classOrFileLabel = res.sourceRelativePath?.substringAfterLast('/')
                        ?: "@${res.typeName}/${res.entryName}",
                    packageName = res.packageName.ifBlank { null },
                    contextLabel = "${res.resourceIdHex} (${res.configQualifier})",
                    dexOrigin = null,
                    visibility = "NONE",
                    symbolId = res.entryId,
                    lineNumber = null,
                    locationLabel = "${res.resourceIdHex} (${res.configQualifier})",
                    locationResolvable = isXml,
                    searchableText = searchable,
                    searchableLower = searchable.lowercase(),
                    snippet = "@${res.typeName}/${res.entryName} = ${res.valuePreview}",
                )
            }

            val durationMs = (System.currentTimeMillis() - startMs).coerceAtLeast(1L)
            val meta = SearchIndexMeta(
                projectId = projectId,
                indexFingerprint = fingerprint,
                schemaVersion = INDEX_SCHEMA_VERSION,
                extractionVersion = extractionVersion,
                decompilationJobId = decompilationJob?.jobId,
                decompilationCacheKey = decompilationJob?.cacheKey,
                providerId = decompilationJob?.providerId,
                providerVersion = decompilationJob?.providerVersion,
                totalEntries = entries.size,
                buildDurationMs = durationMs,
                builtAtEpochMs = System.currentTimeMillis(),
            )
            onProgress(
                SearchUiState.Indexing(
                    stageLabel = "Saving ${entries.size} index entries…",
                    processedUnits = totalUnits,
                    totalUnits = totalUnits,
                ),
            )

            return@withContext when (val saveRes = explorerRepository.replaceSearchIndex(projectId, meta, entries)) {
                is AppResult.Success -> AppResult.Success(meta)
                is AppResult.Failure -> saveRes
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (t: Throwable) {
            return@withContext AppResult.Failure(
                AppError.InternalFailure(
                    userMessage = "Failed to build Code Explorer search index.",
                    technicalDetail = t.message,
                    cause = t,
                ),
            )
        }
    }

    private suspend fun indexManifest(
        projectId: ProjectId,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
        out: MutableList<SearchIndexEntryEntity>,
    ) {
        val manifest = catalog.decodedManifest ?: return
        val manifestDoc = catalog.manifestDocument ?: return
        val manifestXmlLines = loadManifestXmlLines(projectId, catalog, resources)

        fun findLine(token: String): Int? {
            if (manifestXmlLines.isEmpty() || token.isBlank()) return null
            val shortToken = token.substringAfterLast('.')
            val idx = manifestXmlLines.indexOfFirst { line ->
                line.contains(token) || (shortToken.length >= 3 && line.contains(shortToken))
            }
            return if (idx >= 0) idx + 1 else null
        }

        manifest.packageName?.let { pkg ->
            val ln = findLine(pkg)
            out += SearchIndexEntryEntity(
                projectId = projectId.value,
                scope = SearchScope.MANIFEST_COMPONENT.name,
                documentId = manifestDoc.documentId,
                documentKind = ExplorerDocumentKind.MANIFEST.name,
                targetFormat = manifestDoc.defaultFormat.name,
                classOrFileLabel = "AndroidManifest.xml",
                packageName = pkg,
                contextLabel = "manifest package",
                dexOrigin = null,
                visibility = "NONE",
                symbolId = pkg,
                lineNumber = ln,
                locationLabel = ln?.let { "Line $it" } ?: "Manifest root",
                locationResolvable = ln != null,
                searchableText = pkg,
                searchableLower = pkg.lowercase(),
                snippet = "package=\"$pkg\" versionName=${manifest.versionName ?: "-"}",
            )
        }

        val components = manifest.activities + manifest.services + manifest.receivers + manifest.providers
        components.forEach { comp ->
            val resolved = ExplorerDocumentLoader.resolveComponentClassName(manifest.packageName, comp.name)
            val searchable = "${comp.type} ${comp.name} $resolved ${comp.permission.orEmpty()} ${comp.authorities.orEmpty()} ${comp.intentFilters.flatMap { it.actions }.joinToString(" ")}"
            val ln = findLine(comp.name)
            out += SearchIndexEntryEntity(
                projectId = projectId.value,
                scope = SearchScope.MANIFEST_COMPONENT.name,
                documentId = manifestDoc.documentId,
                documentKind = ExplorerDocumentKind.MANIFEST.name,
                targetFormat = manifestDoc.defaultFormat.name,
                classOrFileLabel = "AndroidManifest.xml",
                packageName = manifest.packageName,
                contextLabel = "<${comp.type}> exported=${comp.exported?.toString() ?: "implicit"}",
                dexOrigin = null,
                visibility = "NONE",
                symbolId = comp.name,
                lineNumber = ln,
                locationLabel = ln?.let { "Line $it" } ?: "<${comp.type}>",
                locationResolvable = ln != null,
                searchableText = searchable,
                searchableLower = searchable.lowercase(),
                snippet = "<${comp.type} android:name=\"${comp.name}\" />",
            )
        }

        manifest.permissions.forEach { perm ->
            val ln = findLine(perm)
            out += SearchIndexEntryEntity(
                projectId = projectId.value,
                scope = SearchScope.MANIFEST_COMPONENT.name,
                documentId = manifestDoc.documentId,
                documentKind = ExplorerDocumentKind.MANIFEST.name,
                targetFormat = manifestDoc.defaultFormat.name,
                classOrFileLabel = "AndroidManifest.xml",
                packageName = manifest.packageName,
                contextLabel = "<uses-permission>",
                dexOrigin = null,
                visibility = "NONE",
                symbolId = perm,
                lineNumber = ln,
                locationLabel = ln?.let { "Line $it" } ?: "<uses-permission>",
                locationResolvable = ln != null,
                searchableText = perm,
                searchableLower = perm.lowercase(),
                snippet = "<uses-permission android:name=\"$perm\" />",
            )
        }

        val allMeta = manifest.metaData + components.flatMap { it.metaData }
        allMeta.forEach { md ->
            val strVal = md.value ?: return@forEach
            val ln = findLine(md.name)
            out += SearchIndexEntryEntity(
                projectId = projectId.value,
                scope = SearchScope.STRING_CONSTANT.name,
                documentId = manifestDoc.documentId,
                documentKind = ExplorerDocumentKind.MANIFEST.name,
                targetFormat = manifestDoc.defaultFormat.name,
                classOrFileLabel = "AndroidManifest.xml",
                packageName = manifest.packageName,
                contextLabel = "meta-data ${md.name}",
                dexOrigin = null,
                visibility = "NONE",
                symbolId = md.name,
                lineNumber = ln,
                locationLabel = ln?.let { "Line $it" } ?: "<meta-data>",
                locationResolvable = ln != null,
                searchableText = "${md.name} $strVal",
                searchableLower = "${md.name} $strVal".lowercase(),
                snippet = "<meta-data android:name=\"${md.name}\" android:value=\"$strVal\" />",
            )
        }
    }

    private suspend fun loadManifestXmlLines(
        projectId: ProjectId,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): List<String> {
        val art = catalog.manifestDocument?.extractedArtifact ?: return emptyList()
        val dir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as? AppResult.Success)?.value
            ?: return emptyList()
        val file = (SafePathValidator.resolveSafeChild(dir, art.safeRelativeOutputPath) as? AppResult.Success)?.value
            ?: return emptyList()
        if (!file.exists() || !file.isFile || file.length() > 1024L * 1024L) return emptyList()
        val resLookup = resources.mapNotNull { entry ->
            val parsedId = entry.resourceIdHex.removePrefix("0x").toLongOrNull(16)?.toInt() ?: return@mapNotNull null
            parsedId to "@${entry.typeName}/${entry.entryName}"
        }.toMap()
        val decoded = BinaryXmlDecoder.decode(file.readBytes(), resLookup)
        return decoded.xmlText?.lines().orEmpty()
    }

    private suspend fun indexClassTextDocuments(
        projectId: ProjectId,
        cls: DecompiledClassRecord,
        classDocId: String,
        remainingBudget: Int,
        out: MutableList<SearchIndexEntryEntity>,
    ): Int {
        var added = 0
        val methodsByLineJava = cls.methods.sortedBy { it.javaLineStart }
        val methodsByLineSmali = cls.methods.sortedBy { it.smaliLineStart }

        // Index Java-like text lines
        if (cls.javaRelativePath != null && added < remainingBudget) {
            val loaded = decompilationEngine.loadSourceDocument(
                projectId = projectId,
                classRecord = cls,
                format = DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED,
            )
            if (loaded is AppResult.Success) {
                val lines = loaded.value.content.lines()
                var methodIdx = 0
                lines.take(MAX_SOURCE_LINES_PER_CLASS).forEachIndexed { zeroIdx, line ->
                    if (added >= remainingBudget) return@forEachIndexed
                    val trimmed = line.trim()
                    if (trimmed.isEmpty() || trimmed.startsWith("// ===")) return@forEachIndexed
                    val oneBased = zeroIdx + 1
                    while (methodIdx + 1 < methodsByLineJava.size && methodsByLineJava[methodIdx + 1].javaLineStart <= oneBased) {
                        methodIdx++
                    }
                    val currentMethod = methodsByLineJava.getOrNull(methodIdx)?.takeIf { it.javaLineStart <= oneBased }
                    val lineNum = if (cls.hasLineNumbers) oneBased else null
                    val locLabel = if (lineNum != null) {
                        "Line $lineNum"
                    } else if (currentMethod != null) {
                        "${currentMethod.effectiveName}()"
                    } else {
                        "Reconstructed Java-like"
                    }
                    out += SearchIndexEntryEntity(
                        projectId = projectId.value,
                        scope = SearchScope.DECOMPILED_TEXT.name,
                        documentId = classDocId,
                        documentKind = ExplorerDocumentKind.CLASS.name,
                        targetFormat = ExplorerFormat.JAVA_LIKE_RECONSTRUCTED.name,
                        classOrFileLabel = cls.effectiveDisplayName,
                        packageName = cls.packageName.ifBlank { null },
                        contextLabel = currentMethod?.let { "${it.effectiveName}()" } ?: cls.simpleName,
                        dexOrigin = cls.dexFileName,
                        visibility = currentMethod?.let { normalizeVisibility(it.accessSummary) }
                            ?: normalizeVisibility(cls.accessSummary),
                        symbolId = currentMethod?.stableId,
                        lineNumber = lineNum,
                        locationLabel = locLabel,
                        locationResolvable = lineNum != null || currentMethod != null,
                        searchableText = trimmed,
                        searchableLower = trimmed.lowercase(),
                        snippet = trimmed.take(180),
                    )
                    added++
                }
            }
        }

        // Index Smali text lines AND extract const-string literals into STRING_CONSTANT
        if (cls.smaliRelativePath != null && added < remainingBudget) {
            val loaded = decompilationEngine.loadSourceDocument(
                projectId = projectId,
                classRecord = cls,
                format = DecompilerOutputFormat.SMALI,
            )
            if (loaded is AppResult.Success) {
                val lines = loaded.value.content.lines()
                var methodIdx = 0
                var pendingSourceLine: Int? = null
                lines.take(MAX_SOURCE_LINES_PER_CLASS).forEachIndexed { zeroIdx, line ->
                    if (added >= remainingBudget) return@forEachIndexed
                    val trimmed = line.trim()
                    if (trimmed.isEmpty()) return@forEachIndexed
                    val oneBased = zeroIdx + 1
                    while (methodIdx + 1 < methodsByLineSmali.size && methodsByLineSmali[methodIdx + 1].smaliLineStart <= oneBased) {
                        methodIdx++
                    }
                    val currentMethod = methodsByLineSmali.getOrNull(methodIdx)?.takeIf { it.smaliLineStart <= oneBased }

                    val dotLineMatch = SMALI_DOT_LINE_REGEX.matchEntire(trimmed)
                    if (dotLineMatch != null) {
                        pendingSourceLine = dotLineMatch.groupValues[1].toIntOrNull()
                    }
                    if (trimmed.startsWith(".end method")) {
                        pendingSourceLine = null
                    }
                    val offsetMatch = SMALI_OFFSET_COMMENT_REGEX.find(line)
                    val offsetStr = offsetMatch?.let { "@0x${it.groupValues[1]}" }
                    val realLine = pendingSourceLine

                    val locLabel = when {
                        offsetStr != null && realLine != null -> "Line $realLine ($offsetStr)"
                        offsetStr != null -> offsetStr
                        realLine != null -> "Line $realLine"
                        currentMethod != null -> "${currentMethod.effectiveName}()"
                        else -> "Smali"
                    }

                    out += SearchIndexEntryEntity(
                        projectId = projectId.value,
                        scope = SearchScope.SMALI_TEXT.name,
                        documentId = classDocId,
                        documentKind = ExplorerDocumentKind.CLASS.name,
                        targetFormat = ExplorerFormat.SMALI.name,
                        classOrFileLabel = cls.effectiveDisplayName,
                        packageName = cls.packageName.ifBlank { null },
                        contextLabel = currentMethod?.let { "${it.effectiveName}()" } ?: cls.simpleName,
                        dexOrigin = cls.dexFileName,
                        visibility = currentMethod?.let { normalizeVisibility(it.accessSummary) }
                            ?: normalizeVisibility(cls.accessSummary),
                        symbolId = currentMethod?.stableId,
                        lineNumber = realLine,
                        locationLabel = locLabel,
                        locationResolvable = currentMethod != null || offsetStr != null || realLine != null,
                        searchableText = trimmed,
                        searchableLower = trimmed.lowercase(),
                        snippet = trimmed.take(180),
                    )
                    added++

                    // Also extract literal string constants from const-string instructions
                    val constMatch = CONST_STRING_REGEX.find(trimmed)
                    if (constMatch != null && added < remainingBudget) {
                        val literal = constMatch.groupValues[1]
                        if (literal.isNotEmpty()) {
                            out += SearchIndexEntryEntity(
                                projectId = projectId.value,
                                scope = SearchScope.STRING_CONSTANT.name,
                                documentId = classDocId,
                                documentKind = ExplorerDocumentKind.CLASS.name,
                                targetFormat = ExplorerFormat.SMALI.name,
                                classOrFileLabel = cls.effectiveDisplayName,
                                packageName = cls.packageName.ifBlank { null },
                                contextLabel = currentMethod?.let { "${it.effectiveName}()" } ?: cls.simpleName,
                                dexOrigin = cls.dexFileName,
                                visibility = currentMethod?.let { normalizeVisibility(it.accessSummary) }
                                    ?: normalizeVisibility(cls.accessSummary),
                                symbolId = currentMethod?.stableId,
                                lineNumber = realLine,
                                locationLabel = locLabel,
                                locationResolvable = currentMethod != null || offsetStr != null || realLine != null,
                                searchableText = literal,
                                searchableLower = literal.lowercase(),
                                snippet = "\"$literal\"",
                            )
                            added++
                        }
                    }
                }
            }
        }

        return added
    }

    private fun computeFingerprint(
        extractionVersion: Int,
        job: DecompilationJobRecord?,
        classCount: Int,
        resourceCount: Int,
    ): String {
        val raw = buildString {
            append("schema=").append(INDEX_SCHEMA_VERSION)
            append("|ext=").append(extractionVersion)
            append("|job=").append(job?.jobId ?: "none")
            append("|cache=").append(job?.cacheKey ?: "none")
            append("|prov=").append(job?.providerId ?: "none")
            append("|pver=").append(job?.providerVersion ?: "none")
            append("|cls=").append(classCount)
            append("|res=").append(resourceCount)
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    companion object {
        const val INDEX_SCHEMA_VERSION = 1
        private const val MAX_SOURCE_LINES_PER_CLASS = 400
        private const val MAX_TOTAL_SOURCE_TEXT_ENTRIES = 12_000
        private const val MAX_TOTAL_INDEX_ENTRIES = 25_000

        private val SMALI_DOT_LINE_REGEX = Regex("""^\.line\s+(\d+)$""")
        private val SMALI_OFFSET_COMMENT_REGEX = Regex("""#\s*@0x([0-9a-fA-F]+)""")
        private val CONST_STRING_REGEX = Regex("""^const-string(?:/jumbo)?\s+[^,]+,\s*"(.*)"(?:\s+#.*)?$""")

        fun normalizeVisibility(accessSummary: String?): String {
            val lower = accessSummary?.lowercase().orEmpty()
            return when {
                "public" in lower -> SearchVisibilityFilter.PUBLIC.name
                "protected" in lower -> SearchVisibilityFilter.PROTECTED.name
                "private" in lower -> SearchVisibilityFilter.PRIVATE.name
                lower.isNotBlank() -> SearchVisibilityFilter.PACKAGE_PRIVATE.name
                else -> "NONE"
            }
        }
    }
}
