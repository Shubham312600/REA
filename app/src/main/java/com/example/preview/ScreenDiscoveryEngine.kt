package com.example.preview

import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompiledClassRecord
import com.example.explorer.ExplorerDocumentCatalog
import com.example.extraction.DecodedComponentInfo
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale

/**
 * Discovers inspectable screens from decoded AndroidManifest.xml activities,
 * static DEX/decompiled class references (setContentView / R.layout IDs), and all res/layout XMLs.
 */
class ScreenDiscoveryEngine(
    private val storageManager: WorkspaceStorageManager,
    private val dispatchers: DispatcherProvider,
) {
    suspend fun discoverScreens(
        projectId: ProjectId,
        decodedManifest: DecodedManifestDocument?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog?,
    ): List<DiscoveredPreviewScreen> = withContext(dispatchers.io) {
        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as? AppResult.Success)?.value
        val layoutArtifacts = extractedArtifacts
            .filter { art ->
                art.category == ExtractedArtifactCategory.RESOURCE &&
                    art.originalEntryPath.startsWith("res/layout", ignoreCase = true) &&
                    art.originalEntryPath.endsWith(".xml", ignoreCase = true)
            }
            .sortedBy { it.originalEntryPath }

        if (layoutArtifacts.isEmpty()) return@withContext emptyList()

        // Group layout variants by base layout name (e.g., activity_main)
        val layoutGroups = LinkedHashMap<String, MutableList<ExtractedArtifactRecord>>()
        for (art in layoutArtifacts) {
            val baseName = art.originalEntryPath.substringAfterLast('/').substringBeforeLast('.')
            layoutGroups.getOrPut(baseName) { mutableListOf() }.add(art)
        }

        val layoutEntryBySafePath = resources
            .filter { it.decodedXmlRelativePath != null && it.sourceRelativePath != null }
            .associateBy { it.sourceRelativePath!! }

        val layoutHexToName = resources
            .filter { it.typeName.equals("layout", ignoreCase = true) }
            .associate { QualifierResourceResolver.normalizeHexId(it.resourceIdHex) to it.entryName }

        val layoutNameToEntry = resources
            .filter { it.typeName.equals("layout", ignoreCase = true) }
            .associateBy { it.entryName }

        fun findLayoutDocId(safePath: String): String? {
            val entry = layoutEntryBySafePath[safePath] ?: return null
            return catalog?.xmlDocumentsByEntryId?.get(entry.entryId)?.documentId ?: "xml:${entry.entryId}"
        }

        val discovered = mutableListOf<DiscoveredPreviewScreen>()
        val linkedLayoutNames = HashSet<String>()
        val activityScreensByClassName = LinkedHashMap<String, String>() // className -> screenId

        val manifestPkg = decodedManifest?.packageName.orEmpty()
        val activities = decodedManifest?.activities.orEmpty()

        // Pass 1: Match manifest activities to layout XMLs
        for (act in activities) {
            val resolvedClassName = resolveManifestClassName(act.name, manifestPkg)
            val clsRecord = findClassRecord(resolvedClassName, classes)
            val activityDocId = clsRecord?.let {
                catalog?.classDocumentsByClassId?.get(it.stableId)?.documentId ?: "class:${it.stableId}"
            }

            val codeText = readBoundedDecompiledText(projectDir, clsRecord)
            val staticLayoutMatch = findStaticLayoutInCode(
                codeText = codeText,
                layoutHexToName = layoutHexToName,
                availableLayoutNames = layoutGroups.keys,
            )
            val inferredLayoutMatch = if (staticLayoutMatch == null) {
                inferLayoutNameFromActivity(resolvedClassName, layoutGroups.keys)
            } else {
                null
            }

            val matchedLayoutName = staticLayoutMatch ?: inferredLayoutMatch
            if (matchedLayoutName != null) {
                val variants = layoutGroups[matchedLayoutName].orEmpty()
                val primaryVariant = pickDefaultVariant(variants) ?: continue
                linkedLayoutNames += matchedLayoutName
                val isLauncher = isLauncherComponent(act)
                val evidence = buildList {
                    add(PreviewEvidenceSource.MANIFEST_METADATA)
                    add(PreviewEvidenceSource.DECODED_XML_LAYOUT)
                    if (staticLayoutMatch != null) {
                        add(PreviewEvidenceSource.STATIC_CODE_REFERENCE)
                    } else {
                        add(PreviewEvidenceSource.INFERRED_RELATIONSHIP)
                    }
                }
                val screenId = "screen_act_${resolvedClassName.replace('.', '_')}"
                activityScreensByClassName[resolvedClassName] = screenId

                discovered += DiscoveredPreviewScreen(
                    screenId = screenId,
                    displayTitle = act.unknownAttributes["label"]
                        ?.takeIf { it.isNotBlank() && !it.startsWith("@") }
                        ?: resolvedClassName.substringAfterLast('.'),
                    subtitle = "$resolvedClassName -> res/layout/$matchedLayoutName.xml",
                    sourceType = PreviewScreenSourceType.MANIFEST_LINKED,
                    activityClassName = resolvedClassName,
                    activityDocumentId = activityDocId,
                    isLauncherActivity = isLauncher,
                    layoutName = matchedLayoutName,
                    layoutArtifactPath = primaryVariant.safeRelativeOutputPath,
                    layoutDocumentId = findLayoutDocId(primaryVariant.safeRelativeOutputPath)
                        ?: layoutNameToEntry[matchedLayoutName]?.let { "xml:${it.entryId}" },
                    confidence = if (staticLayoutMatch != null) ScreenLinkConfidence.HIGH else ScreenLinkConfidence.INFERRED,
                    evidenceSources = evidence,
                    evidenceDetail = if (staticLayoutMatch != null) {
                        "Matched manifest activity $resolvedClassName to @layout/$matchedLayoutName via static bytecode/layout reference."
                    } else {
                        "Inferred link between manifest activity $resolvedClassName and res/layout/$matchedLayoutName.xml by naming convention."
                    },
                    variantPaths = variants.map { it.safeRelativeOutputPath },
                )
            }
        }

        // Pass 1b: Populate static/inferred navigation hints between manifest screens
        val enrichedActivityScreens = discovered.map { screen ->
            val clsRecord = screen.activityClassName?.let { findClassRecord(it, classes) }
            val codeText = readBoundedDecompiledText(projectDir, clsRecord)
            val targets = if (codeText != null) {
                activityScreensByClassName.entries
                    .filter { (targetCls, targetId) ->
                        targetId != screen.screenId &&
                            (codeText.contains(targetCls) || codeText.contains(targetCls.substringAfterLast('.')))
                    }
                    .map { it.value }
            } else {
                emptyList()
            }
            screen.copy(linkedTargetScreenIds = targets)
        }

        // Pass 2: Include ALL res/layout/*.xml files (so every layout can be inspected directly)
        val allLayoutScreens = layoutGroups.entries.map { (layoutName, variants) ->
            val primary = pickDefaultVariant(variants) ?: variants.first()
            val alreadyLinked = layoutName in linkedLayoutNames
            DiscoveredPreviewScreen(
                screenId = "screen_layout_$layoutName",
                displayTitle = "$layoutName.xml",
                subtitle = if (variants.size > 1) {
                    "res/layout/$layoutName.xml (${variants.size} variants)"
                } else {
                    primary.originalEntryPath
                },
                sourceType = PreviewScreenSourceType.LAYOUT_XML_ONLY,
                activityClassName = null,
                activityDocumentId = null,
                isLauncherActivity = false,
                layoutName = layoutName,
                layoutArtifactPath = primary.safeRelativeOutputPath,
                layoutDocumentId = findLayoutDocId(primary.safeRelativeOutputPath)
                    ?: layoutNameToEntry[layoutName]?.let { "xml:${it.entryId}" },
                confidence = ScreenLinkConfidence.HIGH,
                evidenceSources = listOf(PreviewEvidenceSource.DECODED_XML_LAYOUT),
                evidenceDetail = if (alreadyLinked) {
                    "Direct XML layout artifact (also linked from a manifest activity)."
                } else {
                    "Direct XML layout artifact from res/layout (no verified manifest activity link)."
                },
                variantPaths = variants.map { it.safeRelativeOutputPath },
            )
        }

        // Sort: Launcher activities first, then manifest-linked activities, then standalone layouts
        val sortedManifest = enrichedActivityScreens.sortedWith(
            compareByDescending<DiscoveredPreviewScreen> { it.isLauncherActivity }
                .thenBy { it.confidence.ordinal }
                .thenBy { it.displayTitle.lowercase(Locale.US) },
        )
        val sortedLayouts = allLayoutScreens.sortedBy { it.layoutName.lowercase(Locale.US) }
        sortedManifest + sortedLayouts
    }

    private fun resolveManifestClassName(rawName: String, pkg: String): String {
        val trimmed = rawName.trim()
        return when {
            trimmed.startsWith(".") && pkg.isNotBlank() -> pkg + trimmed
            !trimmed.contains('.') && pkg.isNotBlank() -> "$pkg.$trimmed"
            else -> trimmed
        }
    }

    private fun findClassRecord(
        fqcn: String,
        classes: List<DecompiledClassRecord>,
    ): DecompiledClassRecord? {
        return classes.firstOrNull {
            it.displayName == fqcn || it.mappedDisplayName == fqcn
        } ?: classes.firstOrNull {
            it.simpleName.equals(fqcn.substringAfterLast('.'), ignoreCase = true)
        }
    }

    private fun readBoundedDecompiledText(
        projectDir: File?,
        cls: DecompiledClassRecord?,
    ): String? {
        if (projectDir == null || cls == null) return null
        val rel = cls.javaRelativePath ?: cls.smaliRelativePath ?: return null
        val file = (SafePathValidator.resolveSafeChild(projectDir, rel) as? AppResult.Success)?.value
            ?: return null
        if (!file.isFile || file.length() > MAX_CODE_SCAN_BYTES) return null
        return runCatching { file.readText(Charsets.UTF_8) }.getOrNull()
    }

    private fun findStaticLayoutInCode(
        codeText: String?,
        layoutHexToName: Map<String, String>,
        availableLayoutNames: Set<String>,
    ): String? {
        if (codeText.isNullOrBlank()) return null

        // 1. Direct R.layout.<name> or @layout/<name> reference
        val nameRegex = Regex("""R(?:\$|.)layout[.:]([A-Za-z0-9_]+)""")
        for (m in nameRegex.findAll(codeText)) {
            val candidate = m.groupValues[1]
            if (candidate in availableLayoutNames) return candidate
        }

        // 2. Hex constant near setContentView or inflate (e.g., 0x7f0b001c / 2131427356)
        val setContentRegex = Regex("""setContentView\s*\([^)]*(0x[0-9a-fA-F]{8}|\d{9,10})""")
        setContentRegex.find(codeText)?.let { match ->
            val token = match.groupValues[1]
            val hex = if (token.startsWith("0x", ignoreCase = true)) {
                QualifierResourceResolver.normalizeHexId(token)
            } else {
                token.toLongOrNull()?.let { "0x${it.toString(16).padStart(8, '0')}" }
            }
            val found = hex?.let { layoutHexToName[it] }
            if (found != null && found in availableLayoutNames) return found
        }

        // 3. Any known layout hex ID referenced in the activity class
        val hexRegex = Regex("""0x7[fF][0-9a-fA-F]{6}""")
        for (m in hexRegex.findAll(codeText)) {
            val norm = QualifierResourceResolver.normalizeHexId(m.value)
            val found = layoutHexToName[norm]
            if (found != null && found in availableLayoutNames) return found
        }
        return null
    }

    private fun inferLayoutNameFromActivity(
        fqcn: String,
        availableLayoutNames: Set<String>,
    ): String? {
        val simple = fqcn.substringAfterLast('.')
        val stem = simple
            .removeSuffix("Activity")
            .removeSuffix("Fragment")
            .removeSuffix("Screen")
        val snake = camelToSnake(stem)
        val simpleSnake = camelToSnake(simple)
        val candidates = listOf(
            "activity_$snake",
            "screen_$snake",
            "fragment_$snake",
            simpleSnake,
            snake,
        )
        return candidates.firstOrNull { it in availableLayoutNames }
    }

    private fun camelToSnake(input: String): String {
        if (input.isEmpty()) return ""
        val sb = StringBuilder()
        input.forEachIndexed { idx, ch ->
            if (ch.isUpperCase() && idx > 0 && input[idx - 1].isLowerCase()) {
                sb.append('_')
            }
            sb.append(ch.lowercaseChar())
        }
        return sb.toString()
    }

    private fun pickDefaultVariant(variants: List<ExtractedArtifactRecord>): ExtractedArtifactRecord? =
        variants.firstOrNull { it.originalEntryPath.startsWith("res/layout/", ignoreCase = true) }
            ?: variants.firstOrNull()

    private fun isLauncherComponent(component: DecodedComponentInfo): Boolean =
        component.intentFilters.any { filter ->
            filter.actions.any { it.endsWith(".MAIN") || it == "android.intent.action.MAIN" } &&
                filter.categories.any { it.endsWith(".LAUNCHER") || it == "android.intent.category.LAUNCHER" }
        }

    companion object {
        private const val MAX_CODE_SCAN_BYTES = 512 * 1024L
    }
}
