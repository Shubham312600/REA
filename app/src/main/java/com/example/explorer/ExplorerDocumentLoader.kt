package com.example.explorer

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import com.example.decompiler.BinaryXmlDecoder
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompilerOutputFormat
import com.example.decompiler.descriptorToJavaType
import com.example.extraction.DecodedApplicationInfo
import com.example.extraction.DecodedComponentInfo
import com.example.extraction.DecodedFeatureDeclaration
import com.example.extraction.DecodedIntentFilter
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.DecodedMetaDataEntry
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.extraction.StructuredManifestDecoder
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Builds the real document catalog for a project and loads bounded document previews off the main thread.
 * Never fabricates line numbers, classes, or unverified relationships.
 */
class ExplorerDocumentLoader(
    private val storageManager: WorkspaceStorageManager,
    private val decompilationEngine: DecompilationEngine,
    private val dispatchers: DispatcherProvider,
) {

    suspend fun buildCatalog(
        projectId: ProjectId,
        extractionReport: ExtractionReport?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
    ): ExplorerDocumentCatalog = withContext(dispatchers.io) {
        val documentsById = LinkedHashMap<String, ExplorerDocumentRef>()
        val classDocsByClassId = LinkedHashMap<String, ExplorerDocumentRef>()
        val classDocsByDescriptor = LinkedHashMap<String, ExplorerDocumentRef>()
        val classDocsByDisplayName = LinkedHashMap<String, ExplorerDocumentRef>()
        val xmlDocsByEntryId = LinkedHashMap<String, ExplorerDocumentRef>()

        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as? AppResult.Success)?.value
        val decodedManifest = loadDecodedManifest(projectDir, extractionReport, extractedArtifacts)

        // 1. AndroidManifest.xml document (when extracted)
        val manifestArtifact = extractedArtifacts.firstOrNull {
            it.category == ExtractedArtifactCategory.MANIFEST && it.subcategory == "base_manifest"
        } ?: extractedArtifacts.firstOrNull { it.category == ExtractedArtifactCategory.MANIFEST }

        val manifestDoc = if (manifestArtifact != null || decodedManifest != null) {
            val formats = buildList {
                if (manifestArtifact != null) add(ExplorerFormat.DECODED_XML)
                if (decodedManifest != null) add(ExplorerFormat.TEXT_RAW)
            }.ifEmpty { listOf(ExplorerFormat.TEXT_RAW) }
            ExplorerDocumentRef(
                documentId = MANIFEST_DOC_ID,
                projectId = projectId,
                kind = ExplorerDocumentKind.MANIFEST,
                title = "AndroidManifest.xml",
                subtitle = decodedManifest?.packageName?.let { "Package: $it" }
                    ?: manifestArtifact?.originalEntryPath
                    ?: "Decoded Manifest",
                packageName = decodedManifest?.packageName,
                availableFormats = formats,
                defaultFormat = formats.first(),
                extractedArtifact = manifestArtifact,
                isIncompleteOrApproximate = decodedManifest?.warnings?.isNotEmpty() == true,
                statusWarnings = decodedManifest?.warnings.orEmpty(),
            ).also { documentsById[it.documentId] = it }
        } else {
            null
        }

        // 2. Decompiled classes
        classes.forEach { cls ->
            val available = buildList {
                if (cls.javaRelativePath != null) add(ExplorerFormat.JAVA_LIKE_RECONSTRUCTED)
                if (cls.smaliRelativePath != null) add(ExplorerFormat.SMALI)
            }.ifEmpty { listOf(ExplorerFormat.JAVA_LIKE_RECONSTRUCTED) }
            val docId = PackageTreeBuilder.classDocumentId(cls.stableId)
            val doc = ExplorerDocumentRef(
                documentId = docId,
                projectId = projectId,
                kind = ExplorerDocumentKind.CLASS,
                title = cls.simpleName,
                subtitle = "${cls.effectiveDisplayName} • ${cls.dexFileName}",
                packageName = cls.packageName,
                originalDescriptor = cls.descriptor,
                dexFileName = cls.dexFileName,
                availableFormats = available,
                defaultFormat = available.first(),
                classRecord = cls,
                isIncompleteOrApproximate = cls.isPartialOrApproximate || !cls.hasLineNumbers,
                statusWarnings = buildList {
                    if (!cls.hasLineNumbers) add("DEX debug line numbers absent.")
                    if (cls.isPartialOrApproximate) add("Approximate / unsupported opcodes present.")
                    if (cls.isObfuscatedHeuristic && cls.mappedDisplayName == null) {
                        add("Short/obfuscated symbols detected.")
                    }
                },
            )
            documentsById[docId] = doc
            classDocsByClassId[cls.stableId] = doc
            classDocsByDescriptor[cls.descriptor] = doc
            classDocsByDisplayName[cls.displayName] = doc
            cls.mappedDisplayName?.let { classDocsByDisplayName[it] = doc }
        }

        // 3. Decoded XML resources
        resources.filter { it.decodedXmlRelativePath != null }.forEach { res ->
            val docId = xmlDocumentId(res.entryId)
            val doc = ExplorerDocumentRef(
                documentId = docId,
                projectId = projectId,
                kind = ExplorerDocumentKind.XML_RESOURCE,
                title = res.sourceRelativePath?.substringAfterLast('/') ?: "${res.entryName}.xml",
                subtitle = "${res.resourceIdHex} • ${res.typeName}/${res.entryName} (${res.configQualifier})",
                packageName = res.packageName,
                availableFormats = listOf(ExplorerFormat.DECODED_XML),
                defaultFormat = ExplorerFormat.DECODED_XML,
                resourceEntry = res,
                isIncompleteOrApproximate = res.isUnknownOrUnsupported || res.warnings.isNotEmpty(),
                statusWarnings = res.warnings,
            )
            documentsById[docId] = doc
            xmlDocsByEntryId[res.entryId] = doc
        }

        // 4. Resource table summary (resources.arsc)
        val arscEntries = resources.filter { it.decodedXmlRelativePath == null }
        val resourceTableDoc = if (arscEntries.isNotEmpty()) {
            ExplorerDocumentRef(
                documentId = RESOURCE_TABLE_DOC_ID,
                projectId = projectId,
                kind = ExplorerDocumentKind.RESOURCE_TABLE,
                title = "resources.arsc (Decoded Table)",
                subtitle = "${arscEntries.size} resource table entries",
                availableFormats = listOf(ExplorerFormat.RESOURCE_TABLE),
                defaultFormat = ExplorerFormat.RESOURCE_TABLE,
                isIncompleteOrApproximate = arscEntries.any { it.isUnknownOrUnsupported },
            ).also { documentsById[it.documentId] = it }
        } else {
            null
        }

        // 5. Text-inspectable extracted resources & assets (excluding binary XML already in decoded XML and DEX/native)
        val xmlSourcePaths = resources.mapNotNull { it.sourceRelativePath }.toSet()
        val textDocs = extractedArtifacts
            .asSequence()
            .filter { art ->
                (art.category == ExtractedArtifactCategory.ASSET ||
                    art.category == ExtractedArtifactCategory.RESOURCE ||
                    art.category == ExtractedArtifactCategory.OTHER_KNOWN) &&
                    art.safeRelativeOutputPath !in xmlSourcePaths &&
                    isLikelyTextArtifact(art.originalEntryPath)
            }
            .take(MAX_TEXT_CATALOG_ENTRIES)
            .map { art ->
                val docId = assetDocumentId(art.artifactId)
                ExplorerDocumentRef(
                    documentId = docId,
                    projectId = projectId,
                    kind = ExplorerDocumentKind.TEXT_RESOURCE_OR_ASSET,
                    title = art.originalEntryPath.substringAfterLast('/'),
                    subtitle = "${art.originalEntryPath} (${art.byteSize} B)",
                    availableFormats = listOf(ExplorerFormat.TEXT_RAW),
                    defaultFormat = ExplorerFormat.TEXT_RAW,
                    extractedArtifact = art,
                ).also { documentsById[docId] = it }
            }
            .toList()

        ExplorerDocumentCatalog(
            documentsById = documentsById,
            classDocumentsByClassId = classDocsByClassId,
            classDocumentsByDescriptor = classDocsByDescriptor,
            classDocumentsByDisplayName = classDocsByDisplayName,
            xmlDocumentsByEntryId = xmlDocsByEntryId,
            manifestDocument = manifestDoc,
            resourceTableDocument = resourceTableDoc,
            textArtifactDocuments = textDocs,
            decodedManifest = decodedManifest,
        )
    }

    suspend fun loadDocument(
        projectId: ProjectId,
        docRef: ExplorerDocumentRef,
        requestedFormat: ExplorerFormat,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): AppResult<ExplorerLoadedDocument> = withContext(dispatchers.io) {
        val format = if (requestedFormat in docRef.availableFormats) {
            requestedFormat
        } else {
            docRef.defaultFormat
        }

        when (docRef.kind) {
            ExplorerDocumentKind.CLASS -> loadClassDocument(projectId, docRef, format, catalog, resources)
            ExplorerDocumentKind.MANIFEST -> loadManifestDocument(projectId, docRef, format, catalog, resources)
            ExplorerDocumentKind.XML_RESOURCE -> loadXmlResourceDocument(projectId, docRef, catalog, resources)
            ExplorerDocumentKind.RESOURCE_TABLE -> loadResourceTableDocument(docRef, resources)
            ExplorerDocumentKind.TEXT_RESOURCE_OR_ASSET -> loadTextArtifactDocument(projectId, docRef)
        }
    }

    private suspend fun loadClassDocument(
        projectId: ProjectId,
        docRef: ExplorerDocumentRef,
        format: ExplorerFormat,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): AppResult<ExplorerLoadedDocument> {
        val cls = docRef.classRecord ?: return AppResult.Failure(
            AppError.InvalidInput("Class metadata unavailable.", "missing_class_record"),
        )
        val decompilerFormat = if (format == ExplorerFormat.SMALI) {
            DecompilerOutputFormat.SMALI
        } else {
            DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED
        }
        val loaded = when (val res = decompilationEngine.loadSourceDocument(projectId, cls, decompilerFormat)) {
            is AppResult.Success -> res.value
            is AppResult.Failure -> return res
        }

        val rawLines = loaded.content.lines()
        val truncated = rawLines.size > MAX_VIEWER_LINES
        val lines = if (truncated) rawLines.take(MAX_VIEWER_LINES) else rawLines

        val gutterLabels: List<String?>
        val hasMeaningfulNumbers: Boolean
        val gutterTitle: String
        if (format == ExplorerFormat.SMALI) {
            gutterLabels = extractSmaliGutterLabels(lines)
            hasMeaningfulNumbers = gutterLabels.any { it != null }
            gutterTitle = if (cls.hasLineNumbers) "Line/Off" else "Offset"
        } else {
            if (cls.hasLineNumbers) {
                gutterLabels = List(lines.size) { idx -> (idx + 1).toString() }
                hasMeaningfulNumbers = true
                gutterTitle = "Line"
            } else {
                // Never fabricate original source line numbers when DEX lacks debug_info_item
                gutterLabels = emptyList()
                hasMeaningfulNumbers = false
                gutterTitle = "—"
            }
        }

        val symbolLocations = LinkedHashMap<String, Int>()
        cls.methods.forEach { method ->
            val targetLine = if (format == ExplorerFormat.SMALI) method.smaliLineStart else method.javaLineStart
            val zeroBased = (targetLine - 1).coerceIn(0, (lines.size - 1).coerceAtLeast(0))
            symbolLocations[method.stableId] = zeroBased
        }

        val crossLinks = buildClassCrossLinks(cls, lines, catalog, resources)

        val bannerTitle = if (format == ExplorerFormat.JAVA_LIKE_RECONSTRUCTED) {
            "Reconstructed / Decompiled Output — Not Original Source"
        } else {
            "Smali Bytecode Disassembly (${cls.dexFileName})"
        }
        val bannerBody = buildString {
            append(loaded.disclaimerBanner)
            if (!cls.hasLineNumbers && format == ExplorerFormat.JAVA_LIKE_RECONSTRUCTED) {
                append(" Line numbers are omitted because DEX debug metadata is absent.")
            }
            if (truncated) {
                append(" Showing first $MAX_VIEWER_LINES of ${rawLines.size} lines to preserve memory.")
            }
        }

        return AppResult.Success(
            ExplorerLoadedDocument(
                documentRef = docRef,
                format = format,
                lines = lines,
                rawText = loaded.content,
                hasMeaningfulLineNumbers = hasMeaningfulNumbers,
                gutterTitle = gutterTitle,
                gutterLabels = gutterLabels,
                isIncompleteOrApproximate = docRef.isIncompleteOrApproximate || truncated,
                bannerTitle = bannerTitle,
                bannerBody = bannerBody,
                warnings = loaded.warnings,
                symbolLineIndices = symbolLocations,
                crossLinks = crossLinks,
                truncated = truncated,
            ),
        )
    }

    private suspend fun loadManifestDocument(
        projectId: ProjectId,
        docRef: ExplorerDocumentRef,
        format: ExplorerFormat,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): AppResult<ExplorerLoadedDocument> {
        val projectDir = when (val dirRes = storageManager.resolveProjectWorkingDirectory(projectId.value)) {
            is AppResult.Success -> dirRes.value
            is AppResult.Failure -> return dirRes
        }

        val resLookup = resources.mapNotNull { entry ->
            val parsedId = entry.resourceIdHex.removePrefix("0x").toLongOrNull(16)?.toInt() ?: return@mapNotNull null
            parsedId to "@${entry.typeName}/${entry.entryName}"
        }.toMap()

        var text: String? = null
        val warnings = mutableListOf<String>()
        var isApprox = docRef.isIncompleteOrApproximate

        if (format == ExplorerFormat.DECODED_XML && docRef.extractedArtifact != null) {
            val fileRes = SafePathValidator.resolveSafeChild(projectDir, docRef.extractedArtifact.safeRelativeOutputPath)
            val file = (fileRes as? AppResult.Success)?.value
            if (file != null && file.exists() && file.length() <= MAX_TEXT_PREVIEW_BYTES) {
                val decoded = BinaryXmlDecoder.decode(file.readBytes(), resLookup)
                if (decoded.xmlText != null) {
                    text = decoded.xmlText
                    warnings += decoded.warnings
                } else {
                    decoded.error?.let { warnings += it }
                    isApprox = true
                }
            }
        }

        if (text == null && catalog.decodedManifest != null) {
            text = StructuredManifestDecoder.toJsonString(catalog.decodedManifest)
            if (format == ExplorerFormat.DECODED_XML) {
                warnings += "Binary XML preview unavailable; displaying structured decoded manifest JSON."
                isApprox = true
            }
        }

        val finalContent = text ?: return AppResult.Failure(
            AppError.StorageUnavailable(
                userMessage = "AndroidManifest.xml could not be loaded from this project's workspace.",
                technicalDetail = "manifest_unavailable",
            ),
        )

        val lines = finalContent.lines().take(MAX_VIEWER_LINES)
        val crossLinks = buildManifestCrossLinks(catalog.decodedManifest, catalog, lines)
        val symbolLocations = LinkedHashMap<String, Int>()
        catalog.decodedManifest?.let { manifest ->
            val allComponents = manifest.activities + manifest.services + manifest.receivers + manifest.providers
            allComponents.forEach { comp ->
                val shortName = comp.name.substringAfterLast('.')
                val idx = lines.indexOfFirst { it.contains(comp.name) || (shortName.isNotEmpty() && it.contains(shortName)) }
                if (idx >= 0) symbolLocations[comp.name] = idx
            }
        }

        return AppResult.Success(
            ExplorerLoadedDocument(
                documentRef = docRef,
                format = if (text == finalContent && format == ExplorerFormat.DECODED_XML && !isApprox) {
                    ExplorerFormat.DECODED_XML
                } else {
                    format
                },
                lines = lines,
                rawText = finalContent,
                hasMeaningfulLineNumbers = true,
                gutterTitle = "Line",
                gutterLabels = List(lines.size) { (it + 1).toString() },
                isIncompleteOrApproximate = isApprox,
                bannerTitle = "Decoded AndroidManifest.xml",
                bannerBody = "Decoded statically from extracted binary manifest; original bytes remain untouched.",
                warnings = warnings,
                symbolLineIndices = symbolLocations,
                crossLinks = crossLinks,
                truncated = finalContent.lines().size > MAX_VIEWER_LINES,
            ),
        )
    }

    private suspend fun loadXmlResourceDocument(
        projectId: ProjectId,
        docRef: ExplorerDocumentRef,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): AppResult<ExplorerLoadedDocument> {
        val entry = docRef.resourceEntry ?: return AppResult.Failure(
            AppError.InvalidInput("Resource entry metadata missing.", "missing_resource_entry"),
        )
        val raw = when (val res = decompilationEngine.loadDecodedXmlText(projectId, entry)) {
            is AppResult.Success -> res.value
            is AppResult.Failure -> return res
        }
        val allLines = raw.lines()
        val truncated = allLines.size > MAX_VIEWER_LINES
        val lines = if (truncated) allLines.take(MAX_VIEWER_LINES) else allLines

        val links = buildResourceAndClassLinksFromXml(raw, catalog, resources)
        return AppResult.Success(
            ExplorerLoadedDocument(
                documentRef = docRef,
                format = ExplorerFormat.DECODED_XML,
                lines = lines,
                rawText = raw,
                hasMeaningfulLineNumbers = true,
                gutterTitle = "Line",
                gutterLabels = List(lines.size) { (it + 1).toString() },
                isIncompleteOrApproximate = docRef.isIncompleteOrApproximate || truncated,
                bannerTitle = "Decoded Binary XML Resource",
                bannerBody = "Source: ${entry.sourceRelativePath ?: entry.entryName} (${entry.resourceIdHex}).",
                warnings = entry.warnings,
                crossLinks = links,
                truncated = truncated,
            ),
        )
    }

    private fun loadResourceTableDocument(
        docRef: ExplorerDocumentRef,
        resources: List<DecodedResourceEntry>,
    ): AppResult<ExplorerLoadedDocument> {
        val entries = resources.filter { it.decodedXmlRelativePath == null }.take(MAX_VIEWER_LINES)
        val lines = entries.map { e ->
            "${e.resourceIdHex}  [${e.typeName}]  ${e.packageName}:${e.typeName}/${e.entryName} (${e.configQualifier}) = ${e.valuePreview}"
        }
        val raw = lines.joinToString("\n")
        val symbolLocations = LinkedHashMap<String, Int>()
        entries.forEachIndexed { idx, e ->
            symbolLocations[e.entryId] = idx
        }
        return AppResult.Success(
            ExplorerLoadedDocument(
                documentRef = docRef,
                format = ExplorerFormat.RESOURCE_TABLE,
                lines = lines,
                rawText = raw,
                hasMeaningfulLineNumbers = false,
                gutterTitle = "—",
                gutterLabels = emptyList(),
                isIncompleteOrApproximate = docRef.isIncompleteOrApproximate || resources.size > MAX_VIEWER_LINES,
                bannerTitle = "Decoded resources.arsc Table",
                bannerBody = "Showing ${entries.size} decoded entries from resources.arsc (line numbers not applicable to binary resource tables).",
                symbolLineIndices = symbolLocations,
            ),
        )
    }

    private suspend fun loadTextArtifactDocument(
        projectId: ProjectId,
        docRef: ExplorerDocumentRef,
    ): AppResult<ExplorerLoadedDocument> {
        val artifact = docRef.extractedArtifact ?: return AppResult.Failure(
            AppError.InvalidInput("Artifact record missing.", "missing_artifact"),
        )
        val projectDir = when (val d = storageManager.resolveProjectWorkingDirectory(projectId.value)) {
            is AppResult.Success -> d.value
            is AppResult.Failure -> return d
        }
        val file = when (val r = SafePathValidator.resolveSafeChild(projectDir, artifact.safeRelativeOutputPath)) {
            is AppResult.Success -> r.value
            is AppResult.Failure -> return r
        }
        if (!file.exists() || !file.isFile) {
            return AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Extracted file is missing from workspace.",
                    technicalDetail = "missing_file=${artifact.safeRelativeOutputPath}",
                ),
            )
        }
        if (file.length() > MAX_TEXT_PREVIEW_BYTES) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "File is too large (${file.length()} bytes) for bounded text preview (max ${MAX_TEXT_PREVIEW_BYTES / 1024} KB).",
                    technicalDetail = "text_preview_limit_exceeded",
                ),
            )
        }
        val bytes = file.readBytes()
        if (isLikelyBinaryBytes(bytes)) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "${artifact.originalEntryPath} appears to contain binary data and cannot be displayed as text.",
                    technicalDetail = "binary_content_detected",
                ),
            )
        }
        val text = String(bytes, Charsets.UTF_8)
        val allLines = text.lines()
        val truncated = allLines.size > MAX_VIEWER_LINES
        val lines = if (truncated) allLines.take(MAX_VIEWER_LINES) else allLines

        return AppResult.Success(
            ExplorerLoadedDocument(
                documentRef = docRef,
                format = ExplorerFormat.TEXT_RAW,
                lines = lines,
                rawText = text,
                hasMeaningfulLineNumbers = true,
                gutterTitle = "Line",
                gutterLabels = List(lines.size) { (it + 1).toString() },
                isIncompleteOrApproximate = truncated,
                bannerTitle = "Extracted Text Resource / Asset",
                bannerBody = "Read-only preview of ${artifact.originalEntryPath} (${artifact.byteSize} bytes).",
                truncated = truncated,
            ),
        )
    }

    private fun extractSmaliGutterLabels(lines: List<String>): List<String?> {
        var pendingSourceLine: Int? = null
        return lines.map { line ->
            val trimmed = line.trim()
            val lineMatch = SMALI_DOT_LINE_REGEX.matchEntire(trimmed)
            if (lineMatch != null) {
                pendingSourceLine = lineMatch.groupValues[1].toIntOrNull()
                return@map pendingSourceLine?.let { "L$it" }
            }
            val offsetMatch = SMALI_OFFSET_COMMENT_REGEX.find(line)
            if (offsetMatch != null) {
                val off = "0x${offsetMatch.groupValues[1]}"
                val label = if (pendingSourceLine != null) "L$pendingSourceLine $off" else off
                pendingSourceLine = null
                return@map label
            }
            null
        }
    }

    private fun buildClassCrossLinks(
        cls: DecompiledClassRecord,
        lines: List<String>,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): List<ExplorerNavLink> {
        val links = LinkedHashMap<String, ExplorerNavLink>()

        fun addClassDescriptorLink(descriptor: String, relationLabel: String) {
            if (descriptor == cls.descriptor || descriptor == "Ljava/lang/Object;") return
            val targetDoc = catalog.classDocumentsByDescriptor[descriptor]
                ?: catalog.classDocumentsByDisplayName[descriptorToJavaType(descriptor)]
            if (targetDoc != null) {
                links.putIfAbsent(
                    "cls:${targetDoc.documentId}",
                    ExplorerNavLink(
                        id = "cls:${targetDoc.documentId}",
                        kind = ExplorerNavLinkKind.CLASS_REFERENCE,
                        label = targetDoc.title,
                        detail = "$relationLabel • ${targetDoc.subtitle}",
                        targetDocumentId = targetDoc.documentId,
                        targetFormat = targetDoc.defaultFormat,
                        isResolvable = true,
                    ),
                )
            }
        }

        cls.superClassDescriptor?.let { addClassDescriptorLink(it, "Superclass") }
        cls.interfaceDescriptors.forEach { addClassDescriptorLink(it, "Interface") }
        cls.fields.forEach { field ->
            if (field.descriptor.startsWith("L")) {
                addClassDescriptorLink(field.descriptor, "Field ${field.effectiveNameSafe()}")
            }
        }
        cls.methods.take(40).forEach { method ->
            method.parameterTypes.forEach { param ->
                val clean = param.removeSuffix("[]")
                catalog.classDocumentsByDisplayName[clean]?.let { targetDoc ->
                    if (targetDoc.documentId != PackageTreeBuilder.classDocumentId(cls.stableId)) {
                        links.putIfAbsent(
                            "cls:${targetDoc.documentId}",
                            ExplorerNavLink(
                                id = "cls:${targetDoc.documentId}",
                                kind = ExplorerNavLinkKind.CLASS_REFERENCE,
                                label = targetDoc.title,
                                detail = "Param in ${method.effectiveName}() • ${targetDoc.subtitle}",
                                targetDocumentId = targetDoc.documentId,
                                targetFormat = targetDoc.defaultFormat,
                                isResolvable = true,
                            ),
                        )
                    }
                }
            }
        }

        // Scan bounded lines for referenced descriptors or hex resource IDs
        val resByHex = resources.associateBy { it.resourceIdHex.lowercase() }
        lines.take(800).forEach { line ->
            DESCRIPTOR_TOKEN_REGEX.findAll(line).take(6).forEach { m ->
                addClassDescriptorLink(m.value, "Referenced in code")
            }
            HEX_RES_ID_REGEX.findAll(line).take(4).forEach { m ->
                val hex = m.value.lowercase()
                val res = resByHex[hex]
                if (res != null) {
                    val targetDocId = catalog.xmlDocumentsByEntryId[res.entryId]?.documentId
                        ?: catalog.resourceTableDocument?.documentId
                    links.putIfAbsent(
                        "res:${res.entryId}",
                        ExplorerNavLink(
                            id = "res:${res.entryId}",
                            kind = ExplorerNavLinkKind.RESOURCE_REFERENCE,
                            label = "@${res.typeName}/${res.entryName}",
                            detail = "${res.resourceIdHex} = ${res.valuePreview}",
                            targetDocumentId = targetDocId,
                            targetFormat = if (catalog.xmlDocumentsByEntryId.containsKey(res.entryId)) {
                                ExplorerFormat.DECODED_XML
                            } else {
                                ExplorerFormat.RESOURCE_TABLE
                            },
                            targetSymbolId = res.entryId,
                            isResolvable = targetDocId != null,
                        ),
                    )
                }
            }
        }

        // Manifest link if this class is declared in AndroidManifest.xml
        catalog.decodedManifest?.let { manifest ->
            val allComponents = manifest.activities + manifest.services + manifest.receivers + manifest.providers
            val matchingComp = allComponents.firstOrNull { comp ->
                resolveComponentClassName(manifest.packageName, comp.name) == cls.displayName ||
                    comp.name == cls.displayName
            }
            if (matchingComp != null && catalog.manifestDocument != null) {
                links.putIfAbsent(
                    "manifest:${matchingComp.name}",
                    ExplorerNavLink(
                        id = "manifest:${matchingComp.name}",
                        kind = ExplorerNavLinkKind.MANIFEST_COMPONENT,
                        label = "Manifest <${matchingComp.type}>",
                        detail = matchingComp.name,
                        targetDocumentId = catalog.manifestDocument.documentId,
                        targetFormat = catalog.manifestDocument.defaultFormat,
                        targetSymbolId = matchingComp.name,
                        isResolvable = true,
                    ),
                )
            }
        }

        return links.values.take(30).toList()
    }

    private fun buildManifestCrossLinks(
        manifest: DecodedManifestDocument?,
        catalog: ExplorerDocumentCatalog,
        lines: List<String>,
    ): List<ExplorerNavLink> {
        if (manifest == null) return emptyList()
        val links = LinkedHashMap<String, ExplorerNavLink>()
        val components = manifest.activities + manifest.services + manifest.receivers + manifest.providers
        components.forEach { comp ->
            val resolvedName = resolveComponentClassName(manifest.packageName, comp.name)
            val targetDoc = catalog.classDocumentsByDisplayName[resolvedName]
                ?: catalog.classDocumentsByDisplayName[comp.name]
            links[comp.type + ":" + comp.name] = ExplorerNavLink(
                id = "comp:${comp.type}:${comp.name}",
                kind = ExplorerNavLinkKind.MANIFEST_COMPONENT,
                label = "${comp.type}: ${comp.name.substringAfterLast('.')}",
                detail = if (targetDoc != null) {
                    "$resolvedName (${targetDoc.dexFileName})"
                } else {
                    "$resolvedName (class not decompiled or external)"
                },
                targetDocumentId = targetDoc?.documentId,
                targetFormat = targetDoc?.defaultFormat,
                isResolvable = targetDoc != null,
            )
        }
        manifest.application.name?.let { appClass ->
            val resolved = resolveComponentClassName(manifest.packageName, appClass)
            val targetDoc = catalog.classDocumentsByDisplayName[resolved]
                ?: catalog.classDocumentsByDisplayName[appClass]
            links["app:$appClass"] = ExplorerNavLink(
                id = "app:$appClass",
                kind = ExplorerNavLinkKind.MANIFEST_COMPONENT,
                label = "application: ${appClass.substringAfterLast('.')}",
                detail = resolved,
                targetDocumentId = targetDoc?.documentId,
                targetFormat = targetDoc?.defaultFormat,
                isResolvable = targetDoc != null,
            )
        }
        return links.values.toList()
    }

    private fun buildResourceAndClassLinksFromXml(
        rawXml: String,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): List<ExplorerNavLink> {
        val links = LinkedHashMap<String, ExplorerNavLink>()
        val resByName = resources.associateBy { "${it.typeName}/${it.entryName}" }
        val resByHex = resources.associateBy { it.resourceIdHex.lowercase() }

        XML_RES_REF_REGEX.findAll(rawXml).take(25).forEach { m ->
            val ref = m.groupValues[1]
            val entry = resByName[ref]
            if (entry != null) {
                val targetDocId = catalog.xmlDocumentsByEntryId[entry.entryId]?.documentId
                    ?: catalog.resourceTableDocument?.documentId
                links.putIfAbsent(
                    "xmlres:${entry.entryId}",
                    ExplorerNavLink(
                        id = "xmlres:${entry.entryId}",
                        kind = ExplorerNavLinkKind.RESOURCE_REFERENCE,
                        label = "@$ref",
                        detail = "${entry.resourceIdHex} = ${entry.valuePreview}",
                        targetDocumentId = targetDocId,
                        targetFormat = if (catalog.xmlDocumentsByEntryId.containsKey(entry.entryId)) {
                            ExplorerFormat.DECODED_XML
                        } else {
                            ExplorerFormat.RESOURCE_TABLE
                        },
                        targetSymbolId = entry.entryId,
                        isResolvable = targetDocId != null,
                    ),
                )
            }
        }

        HEX_RES_ID_REGEX.findAll(rawXml).take(25).forEach { m ->
            val entry = resByHex[m.value.lowercase()]
            if (entry != null) {
                val targetDocId = catalog.xmlDocumentsByEntryId[entry.entryId]?.documentId
                    ?: catalog.resourceTableDocument?.documentId
                links.putIfAbsent(
                    "xmlres:${entry.entryId}",
                    ExplorerNavLink(
                        id = "xmlres:${entry.entryId}",
                        kind = ExplorerNavLinkKind.RESOURCE_REFERENCE,
                        label = "@${entry.typeName}/${entry.entryName}",
                        detail = "${entry.resourceIdHex} = ${entry.valuePreview}",
                        targetDocumentId = targetDocId,
                        targetFormat = if (catalog.xmlDocumentsByEntryId.containsKey(entry.entryId)) {
                            ExplorerFormat.DECODED_XML
                        } else {
                            ExplorerFormat.RESOURCE_TABLE
                        },
                        targetSymbolId = entry.entryId,
                        isResolvable = targetDocId != null,
                    ),
                )
            }
        }

        return links.values.toList()
    }

    private fun loadDecodedManifest(
        projectDir: File?,
        report: ExtractionReport?,
        artifacts: List<ExtractedArtifactRecord>,
    ): DecodedManifestDocument? {
        if (projectDir == null) return null
        val jsonPath = report?.manifestSummaryJsonPath
        if (!jsonPath.isNullOrBlank()) {
            val jsonFile = (SafePathValidator.resolveSafeChild(projectDir, jsonPath) as? AppResult.Success)?.value
            if (jsonFile != null && jsonFile.exists() && jsonFile.isFile && jsonFile.length() <= MAX_TEXT_PREVIEW_BYTES) {
                parseDecodedManifestJson(jsonFile.readText(Charsets.UTF_8))?.let { return it }
            }
        }
        val manifestArt = artifacts.firstOrNull {
            it.category == ExtractedArtifactCategory.MANIFEST && it.subcategory == "base_manifest"
        } ?: return null
        val manifestFile = (SafePathValidator.resolveSafeChild(projectDir, manifestArt.safeRelativeOutputPath) as? AppResult.Success)?.value
            ?: return null
        if (!manifestFile.exists() || manifestFile.length() > MAX_MANIFEST_DECODE_BYTES) return null
        return (StructuredManifestDecoder.decode(manifestFile.readBytes()) as? AppResult.Success)?.value
    }

    private fun com.example.decompiler.DecompiledFieldMetadata.effectiveNameSafe(): String = mappedName ?: name

    private fun isLikelyTextArtifact(path: String): Boolean {
        val lower = path.lowercase()
        val ext = lower.substringAfterLast('.', "")
        return ext in TEXT_EXTENSIONS || lower.endsWith("proguard.cfg") || lower.endsWith(".pro")
    }

    private fun isLikelyBinaryBytes(bytes: ByteArray): Boolean {
        val sampleSize = bytes.size.coerceAtMost(2048)
        if (sampleSize == 0) return false
        var controlCount = 0
        for (i in 0 until sampleSize) {
            val b = bytes[i].toInt() and 0xFF
            if (b == 0) return true
            if (b < 0x09 || (b in 0x0E..0x1F && b != 0x1B)) controlCount++
        }
        return controlCount > (sampleSize / 8)
    }

    companion object {
        const val MANIFEST_DOC_ID = "manifest:android_manifest"
        const val RESOURCE_TABLE_DOC_ID = "res_table:arsc"
        private const val MAX_TEXT_CATALOG_ENTRIES = 250
        private const val MAX_TEXT_PREVIEW_BYTES = 512L * 1024L
        private const val MAX_MANIFEST_DECODE_BYTES = 8L * 1024L * 1024L
        private const val MAX_VIEWER_LINES = 4_000

        private val TEXT_EXTENSIONS = setOf(
            "txt", "json", "xml", "properties", "cfg", "conf", "pro", "yml", "yaml", "html", "htm", "js", "css", "md", "ini", "sf", "mf",
        )
        private val SMALI_DOT_LINE_REGEX = Regex("""^\.line\s+(\d+)$""")
        private val SMALI_OFFSET_COMMENT_REGEX = Regex("""#\s*@0x([0-9a-fA-F]+)""")
        private val DESCRIPTOR_TOKEN_REGEX = Regex("""L[A-Za-z0-9_$/-]+;""")
        private val HEX_RES_ID_REGEX = Regex("""0x7f[0-9a-fA-F]{6}\b""")
        private val XML_RES_REF_REGEX = Regex("""@([a-zA-Z0-9_]+/[a-zA-Z0-9_.]+)""")

        fun xmlDocumentId(entryId: String): String = "xml:$entryId"
        fun assetDocumentId(artifactId: String): String = "asset:$artifactId"

        fun resolveComponentClassName(manifestPackage: String?, componentName: String): String {
            if (componentName.startsWith(".")) {
                return if (!manifestPackage.isNullOrBlank()) "$manifestPackage$componentName" else componentName
            }
            if (!componentName.contains('.') && !manifestPackage.isNullOrBlank()) {
                return "$manifestPackage.$componentName"
            }
            return componentName
        }

        fun parseDecodedManifestJson(raw: String): DecodedManifestDocument? = runCatching {
            val root = JSONObject(raw)
            fun optStr(obj: JSONObject, key: String): String? =
                if (obj.isNull(key)) null else obj.optString(key).takeIf { it.isNotEmpty() }

            fun optIntOrNull(obj: JSONObject, key: String): Int? =
                if (obj.isNull(key)) null else obj.optInt(key)

            fun optLongOrNull(obj: JSONObject, key: String): Long? =
                if (obj.isNull(key)) null else obj.optLong(key)

            fun optBoolOrNull(obj: JSONObject, key: String): Boolean? =
                if (obj.isNull(key)) null else obj.optBoolean(key)

            fun strList(arr: JSONArray?): List<String> =
                if (arr == null) emptyList() else List(arr.length()) { arr.optString(it) }.filter { it.isNotEmpty() }

            fun strMap(obj: JSONObject?): Map<String, String> {
                if (obj == null) return emptyMap()
                val out = LinkedHashMap<String, String>()
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    out[k] = obj.optString(k)
                }
                return out
            }

            fun metaList(arr: JSONArray?): List<DecodedMetaDataEntry> {
                if (arr == null) return emptyList()
                return List(arr.length()) { i ->
                    val o = arr.getJSONObject(i)
                    DecodedMetaDataEntry(
                        name = o.optString("name"),
                        value = optStr(o, "value"),
                        resource = optStr(o, "resource"),
                    )
                }
            }

            fun compList(arr: JSONArray?): List<DecodedComponentInfo> {
                if (arr == null) return emptyList()
                return List(arr.length()) { i ->
                    val o = arr.getJSONObject(i)
                    val filtersArr = o.optJSONArray("intentFilters")
                    val filters = if (filtersArr == null) {
                        emptyList()
                    } else {
                        List(filtersArr.length()) { fi ->
                            val fo = filtersArr.getJSONObject(fi)
                            DecodedIntentFilter(
                                actions = strList(fo.optJSONArray("actions")),
                                categories = strList(fo.optJSONArray("categories")),
                                dataSchemes = strList(fo.optJSONArray("dataSchemes")),
                                dataHosts = strList(fo.optJSONArray("dataHosts")),
                                dataMimeTypes = strList(fo.optJSONArray("dataMimeTypes")),
                            )
                        }
                    }
                    DecodedComponentInfo(
                        type = o.optString("type"),
                        name = o.optString("name"),
                        exported = optBoolOrNull(o, "exported"),
                        enabled = optBoolOrNull(o, "enabled"),
                        permission = optStr(o, "permission"),
                        process = optStr(o, "process"),
                        authorities = optStr(o, "authorities"),
                        intentFilters = filters,
                        metaData = metaList(o.optJSONArray("metaData")),
                        unknownAttributes = strMap(o.optJSONObject("unknownAttributes")),
                    )
                }
            }

            val appObj = root.optJSONObject("application") ?: JSONObject()
            val featuresArr = root.optJSONArray("usesFeatures")
            val features = if (featuresArr == null) {
                emptyList()
            } else {
                List(featuresArr.length()) { i ->
                    val o = featuresArr.getJSONObject(i)
                    DecodedFeatureDeclaration(
                        name = o.optString("name"),
                        required = optBoolOrNull(o, "required"),
                        glEsVersion = optStr(o, "glEsVersion"),
                    )
                }
            }

            DecodedManifestDocument(
                packageName = optStr(root, "packageName"),
                versionName = optStr(root, "versionName"),
                versionCode = optLongOrNull(root, "versionCode"),
                minSdkVersion = optIntOrNull(root, "minSdkVersion"),
                targetSdkVersion = optIntOrNull(root, "targetSdkVersion"),
                compileSdkVersion = optIntOrNull(root, "compileSdkVersion"),
                sharedUserId = optStr(root, "sharedUserId"),
                splitName = optStr(root, "splitName"),
                application = DecodedApplicationInfo(
                    name = optStr(appObj, "name"),
                    label = optStr(appObj, "label"),
                    labelResourceId = optStr(appObj, "labelResourceId"),
                    icon = optStr(appObj, "icon"),
                    allowBackup = optBoolOrNull(appObj, "allowBackup"),
                    debuggable = optBoolOrNull(appObj, "debuggable"),
                    usesCleartextTraffic = optBoolOrNull(appObj, "usesCleartextTraffic"),
                    extractNativeLibs = optBoolOrNull(appObj, "extractNativeLibs"),
                    networkSecurityConfig = optStr(appObj, "networkSecurityConfig"),
                    unknownAttributes = strMap(appObj.optJSONObject("unknownAttributes")),
                ),
                permissions = strList(root.optJSONArray("permissions")),
                customPermissions = strList(root.optJSONArray("customPermissions")),
                usesFeatures = features,
                activities = compList(root.optJSONArray("activities")),
                services = compList(root.optJSONArray("services")),
                receivers = compList(root.optJSONArray("receivers")),
                providers = compList(root.optJSONArray("providers")),
                metaData = metaList(root.optJSONArray("metaData")),
                unknownElements = strList(root.optJSONArray("unknownElements")),
                unknownManifestAttributes = strMap(root.optJSONObject("unknownManifestAttributes")),
                warnings = strList(root.optJSONArray("warnings")),
                limitations = strList(root.optJSONArray("limitations")),
            )
        }.getOrNull()
    }
}
