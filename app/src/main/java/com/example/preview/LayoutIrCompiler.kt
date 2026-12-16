package com.example.preview

import com.example.core.common.AppResult
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import com.example.decompiler.BinaryXmlDecoder
import com.example.decompiler.DecompilerLimits
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.StringReader
import java.util.Locale

/**
 * Safely compiles decoded Android XML layouts into an immutable Intermediate Representation (IR)
 * tree (PreviewIrNode) with resolved qualifier resources, bounded assets, per-attribute evidence
 * attribution, partial-rendering fault isolation, and honest unsupported-construct diagnostics.
 */
class LayoutIrCompiler(
    private val storageManager: WorkspaceStorageManager,
    private val assetLoader: SafePreviewAssetLoader,
) {
    fun compileLayout(
        projectIdValue: String,
        screen: DiscoveredPreviewScreen,
        profile: DevicePreviewProfile,
        resolver: QualifierResourceResolver,
        allScreens: List<DiscoveredPreviewScreen> = emptyList(),
        resourceIdToName: Map<Int, String> = emptyMap(),
    ): PreviewBundleResult {
        val diagnostics = mutableListOf<PreviewDiagnostic>()
        val assets = LinkedHashMap<String, PreviewAsset>()
        val nodeIndex = LinkedHashMap<String, PreviewIrNode>()
        val parentIndex = LinkedHashMap<String, String?>()
        val memoryBudget = longArrayOf(SafePreviewAssetLoader.DEFAULT_MEMORY_BUDGET_BYTES)

        val chosenVariant = resolver.selectBestLayoutVariant(screen.layoutArtifactPath, profile)
        val resolvedSafePath = chosenVariant?.safeRelativePath ?: screen.layoutArtifactPath
        val resolvedQualifier = chosenVariant?.qualifier ?: "default"
        val layoutDocId = resolver.findXmlDocumentIdForPath(resolvedSafePath) ?: screen.layoutDocumentId

        val rawXmlText = readDecodedXml(projectIdValue, resolvedSafePath, resourceIdToName, diagnostics)
        if (rawXmlText == null) {
            diagnostics += PreviewDiagnostic(
                id = "diag_missing_layout_${screen.screenId}",
                severity = PreviewDiagnosticSeverity.ERROR,
                code = "LAYOUT_XML_UNAVAILABLE",
                message = "Could not read or decode layout XML at $resolvedSafePath.",
            )
            return PreviewBundleResult(
                screen = screen,
                resolvedLayoutPath = resolvedSafePath,
                resolvedLayoutQualifier = resolvedQualifier,
                rootNode = null,
                nodeIndex = nodeIndex,
                parentIndex = parentIndex,
                assets = assets,
                diagnostics = diagnostics,
                availableLocales = resolver.availableLocales(),
                rawXmlText = null,
                parseErrorMessage = "Decoded XML text unavailable for $resolvedSafePath.",
            )
        }

        var parseError: String? = null
        val counter = intArrayOf(0)
        val rootNode = try {
            parseLayoutXmlToIr(
                xmlText = rawXmlText,
                projectIdValue = projectIdValue,
                sourceXmlPath = resolvedSafePath,
                sourceDocumentId = layoutDocId,
                screen = screen,
                profile = profile,
                resolver = resolver,
                allScreens = allScreens,
                resourceIdToName = resourceIdToName,
                assets = assets,
                diagnostics = diagnostics,
                memoryBudget = memoryBudget,
                nodeCounter = counter,
                includeStack = emptySet(),
            )
        } catch (err: Exception) {
            parseError = "XML parse fault: ${err.message ?: err.javaClass.simpleName}"
            diagnostics += PreviewDiagnostic(
                id = "diag_xml_parse_fatal_${diagnostics.size}",
                severity = PreviewDiagnosticSeverity.ERROR,
                code = "MALFORMED_LAYOUT_XML",
                message = parseError,
                detail = "Raw decoded XML remains available in the XML tab for manual inspection.",
            )
            null
        }

        if (rootNode != null) {
            indexIrTree(rootNode, null, nodeIndex, parentIndex)
        }

        return PreviewBundleResult(
            screen = screen,
            resolvedLayoutPath = resolvedSafePath,
            resolvedLayoutQualifier = resolvedQualifier,
            rootNode = rootNode,
            nodeIndex = nodeIndex,
            parentIndex = parentIndex,
            assets = assets,
            diagnostics = diagnostics,
            availableLocales = resolver.availableLocales(),
            rawXmlText = rawXmlText,
            parseErrorMessage = parseError,
        )
    }

    private fun readDecodedXml(
        projectIdValue: String,
        safeRelativePath: String,
        resourceIdToName: Map<Int, String>,
        diagnostics: MutableList<PreviewDiagnostic>,
    ): String? {
        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectIdValue) as? AppResult.Success)?.value
            ?: return null
        val file = (SafePathValidator.resolveSafeChild(projectDir, safeRelativePath) as? AppResult.Success)?.value
            ?: return null
        if (!file.isFile || file.length() > DecompilerLimits().maxResourceFileSizeBytes) return null
        val bytes = runCatching { file.readBytes() }.getOrNull() ?: return null
        val decoded = BinaryXmlDecoder.decode(bytes, resourceIdLookup = resourceIdToName, maxDepth = MAX_XML_DEPTH)
        decoded.warnings.forEachIndexed { idx, w ->
            diagnostics += PreviewDiagnostic(
                id = "diag_axml_${safeRelativePath.hashCode()}_$idx",
                severity = PreviewDiagnosticSeverity.WARNING,
                code = "AXML_DECODE_WARNING",
                message = w,
            )
        }
        return decoded.xmlText
    }

    private fun parseLayoutXmlToIr(
        xmlText: String,
        projectIdValue: String,
        sourceXmlPath: String,
        sourceDocumentId: String?,
        screen: DiscoveredPreviewScreen,
        profile: DevicePreviewProfile,
        resolver: QualifierResourceResolver,
        allScreens: List<DiscoveredPreviewScreen>,
        resourceIdToName: Map<Int, String>,
        assets: MutableMap<String, PreviewAsset>,
        diagnostics: MutableList<PreviewDiagnostic>,
        memoryBudget: LongArray,
        nodeCounter: IntArray,
        includeStack: Set<String>,
    ): PreviewIrNode? {
        val factory = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }
        val parser = factory.newPullParser()
        parser.setInput(StringReader(xmlText))

        var rootBuilder: MutableIrNodeBuilder? = null
        val stack = ArrayDeque<MutableIrNodeBuilder>()
        var malformedPartialError: String? = null

        try {
            var event = parser.eventType
            while (event != XmlPullParser.END_DOCUMENT) {
                when (event) {
                    XmlPullParser.START_TAG -> {
                        if (nodeCounter[0] >= MAX_NODES) {
                            diagnostics += PreviewDiagnostic(
                                id = "diag_node_cap_${diagnostics.size}",
                                severity = PreviewDiagnosticSeverity.WARNING,
                                code = "LAYOUT_NODE_CAP",
                                message = "Layout exceeded $MAX_NODES nodes; remaining child elements were truncated.",
                            )
                            break
                        }
                        if (stack.size >= MAX_XML_DEPTH) {
                            diagnostics += PreviewDiagnostic(
                                id = "diag_depth_cap_${diagnostics.size}",
                                severity = PreviewDiagnosticSeverity.WARNING,
                                code = "LAYOUT_DEPTH_CAP",
                                message = "XML nesting depth exceeded $MAX_XML_DEPTH; nested tags skipped.",
                            )
                            event = parser.next()
                            continue
                        }

                        val rawTag = parser.name ?: "unknown"
                        val nodeId = "node_${nodeCounter[0]++}"
                        val parentId = stack.lastOrNull()?.nodeId
                        val attrs = readAttributes(parser)

                        val builtBuilder = buildNodeBuilder(
                            nodeId = nodeId,
                            parentId = parentId,
                            rawTag = rawTag,
                            lineNumber = parser.lineNumber.takeIf { it > 0 },
                            sourceXmlPath = sourceXmlPath,
                            sourceDocumentId = sourceDocumentId,
                            attrs = attrs,
                            projectIdValue = projectIdValue,
                            screen = screen,
                            profile = profile,
                            resolver = resolver,
                            allScreens = allScreens,
                            resourceIdToName = resourceIdToName,
                            assets = assets,
                            diagnostics = diagnostics,
                            memoryBudget = memoryBudget,
                            nodeCounter = nodeCounter,
                            includeStack = includeStack,
                        )

                        if (rootBuilder == null) {
                            rootBuilder = builtBuilder
                        } else {
                            stack.lastOrNull()?.children?.add(builtBuilder)
                        }
                        stack.addLast(builtBuilder)
                    }

                    XmlPullParser.END_TAG -> {
                        if (stack.isNotEmpty()) stack.removeLast()
                    }
                }
                event = parser.next()
            }
        } catch (err: Exception) {
            malformedPartialError = err.message ?: err.javaClass.simpleName
            diagnostics += PreviewDiagnostic(
                id = "diag_partial_xml_${diagnostics.size}",
                severity = PreviewDiagnosticSeverity.ERROR,
                code = "PARTIAL_MALFORMED_XML",
                message = "Malformed XML encountered during layout parse: $malformedPartialError",
                detail = "Supported nodes parsed prior to the error remain visible; inspect raw XML for full details.",
            )
        }

        return rootBuilder?.toImmutable()
    }

    private fun buildNodeBuilder(
        nodeId: String,
        parentId: String?,
        rawTag: String,
        lineNumber: Int?,
        sourceXmlPath: String,
        sourceDocumentId: String?,
        attrs: Map<String, String>,
        projectIdValue: String,
        screen: DiscoveredPreviewScreen,
        profile: DevicePreviewProfile,
        resolver: QualifierResourceResolver,
        allScreens: List<DiscoveredPreviewScreen>,
        resourceIdToName: Map<Int, String>,
        assets: MutableMap<String, PreviewAsset>,
        diagnostics: MutableList<PreviewDiagnostic>,
        memoryBudget: LongArray,
        nodeCounter: IntArray,
        includeStack: Set<String>,
    ): MutableIrNodeBuilder {
        val simpleTag = rawTag.substringAfterLast('.')
        val widgetKind = classifyWidgetKind(rawTag, simpleTag)
        val bindings = mutableListOf<PreviewPropertyBinding>()

        val idAttr = attrs["id"]
        val resolvedIdLookup = idAttr?.let { resolver.resolveAttribute(it, profile) }
        val resourceHex = resolvedIdLookup?.resolvedEntry?.resourceIdHex
            ?: idAttr?.takeIf { it.startsWith("@0x", ignoreCase = true) || it.startsWith("0x", ignoreCase = true) }
                ?.let { QualifierResourceResolver.normalizeHexId(it) }

        if (idAttr != null) {
            bindings += PreviewPropertyBinding(
                attributeName = "android:id",
                rawValue = idAttr,
                resolvedValue = resolvedIdLookup?.resolvedEntry?.let { "@${it.typeName}/${it.entryName} (${it.resourceIdHex})" } ?: idAttr,
                evidenceSource = if (resolvedIdLookup?.resolvedEntry != null) {
                    PreviewEvidenceSource.RESOURCE_TABLE_VALUE
                } else {
                    PreviewEvidenceSource.DECODED_XML_LAYOUT
                },
                targetDocumentId = resolvedIdLookup?.targetDocumentId,
                targetLabel = idAttr,
            )
        }

        // Style inheritance baseline
        val styleAttr = attrs["style"]
        val styleProps = resolver.resolveStyleAttributes(styleAttr, profile)
        if (styleAttr != null) {
            bindings += PreviewPropertyBinding(
                attributeName = "style",
                rawValue = styleAttr,
                resolvedValue = styleAttr,
                evidenceSource = PreviewEvidenceSource.INFERRED_RELATIONSHIP,
                isApproximated = true,
            )
        }

        // Layout params
        val widthSpec = parseSizeSpec(attrs["layout_width"], resolver, profile, "layout_width", bindings)
        val heightSpec = parseSizeSpec(attrs["layout_height"], resolver, profile, "layout_height", bindings)
        val weight = attrs["layout_weight"]?.toFloatOrNull()?.coerceAtLeast(0f) ?: 0f

        val padAll = resolveDpAttr(attrs["padding"], resolver, profile, "android:padding", bindings) ?: 0f
        val padH = resolveDpAttr(attrs["paddingHorizontal"], resolver, profile, "android:paddingHorizontal", bindings)
        val padV = resolveDpAttr(attrs["paddingVertical"], resolver, profile, "android:paddingVertical", bindings)
        val padStart = resolveDpAttr(attrs["paddingStart"] ?: attrs["paddingLeft"], resolver, profile, "android:paddingStart", bindings)
        val padEnd = resolveDpAttr(attrs["paddingEnd"] ?: attrs["paddingRight"], resolver, profile, "android:paddingEnd", bindings)
        val padTop = resolveDpAttr(attrs["paddingTop"], resolver, profile, "android:paddingTop", bindings)
        val padBottom = resolveDpAttr(attrs["paddingBottom"], resolver, profile, "android:paddingBottom", bindings)

        val margAll = resolveDpAttr(attrs["layout_margin"], resolver, profile, "android:layout_margin", bindings) ?: 0f
        val margH = resolveDpAttr(attrs["layout_marginHorizontal"], resolver, profile, "android:layout_marginHorizontal", bindings)
        val margV = resolveDpAttr(attrs["layout_marginVertical"], resolver, profile, "android:layout_marginVertical", bindings)
        val margStart = resolveDpAttr(attrs["layout_marginStart"] ?: attrs["layout_marginLeft"], resolver, profile, "android:layout_marginStart", bindings)
        val margEnd = resolveDpAttr(attrs["layout_marginEnd"] ?: attrs["layout_marginRight"], resolver, profile, "android:layout_marginEnd", bindings)
        val margTop = resolveDpAttr(attrs["layout_marginTop"], resolver, profile, "android:layout_marginTop", bindings)
        val margBottom = resolveDpAttr(attrs["layout_marginBottom"], resolver, profile, "android:layout_marginBottom", bindings)

        val isVertical = !attrs["orientation"].equals("horizontal", ignoreCase = true)
        val gravity = attrs["gravity"] ?: attrs["layout_gravity"]
        val constraintAttrs = attrs.filterKeys { it.startsWith("layout_constraint") || it.startsWith("layout_align") || it.startsWith("layout_center") }
        val constraintSummary = if (constraintAttrs.isNotEmpty()) {
            constraintAttrs.entries.take(4).joinToString(", ") { "${it.key}=${it.value}" }
        } else {
            null
        }
        val alignEndOrRight = attrs["layout_alignParentEnd"] == "true" ||
            attrs["layout_alignParentRight"] == "true" ||
            (attrs["layout_constraintEnd_toEndOf"] == "parent" && attrs["layout_constraintStart_toStartOf"] != "parent")
        val centerHorizontal = attrs["layout_centerHorizontal"] == "true" ||
            attrs["layout_centerInParent"] == "true" ||
            (attrs["layout_constraintStart_toStartOf"] == "parent" && attrs["layout_constraintEnd_toEndOf"] == "parent") ||
            gravity?.contains("center", ignoreCase = true) == true
        val centerVertical = attrs["layout_centerVertical"] == "true" ||
            attrs["layout_centerInParent"] == "true" ||
            (attrs["layout_constraintTop_toTopOf"] == "parent" && attrs["layout_constraintBottom_toBottomOf"] == "parent")

        val layoutParams = PreviewLayoutParams(
            width = widthSpec,
            height = heightSpec,
            weight = weight,
            padding = PreviewEdgeInsets(
                leftDp = padStart ?: padH ?: padAll,
                topDp = padTop ?: padV ?: padAll,
                rightDp = padEnd ?: padH ?: padAll,
                bottomDp = padBottom ?: padV ?: padAll,
            ),
            margin = PreviewEdgeInsets(
                leftDp = margStart ?: margH ?: margAll,
                topDp = margTop ?: margV ?: margAll,
                rightDp = margEnd ?: margH ?: margAll,
                bottomDp = margBottom ?: margV ?: margAll,
            ),
            orientationVertical = isVertical,
            gravity = gravity,
            constraintSummary = constraintSummary,
            alignEndOrRight = alignEndOrRight,
            centerHorizontal = centerHorizontal,
            centerVertical = centerVertical,
            minWidthDp = resolveDpAttr(attrs["minWidth"], resolver, profile, "android:minWidth", bindings),
            minHeightDp = resolveDpAttr(attrs["minHeight"], resolver, profile, "android:minHeight", bindings),
        )

        // Text / Hint / Title
        val rawText = attrs["text"] ?: attrs["title"]
        val resolvedText = rawText?.let {
            val res = resolver.resolveAttribute(it, profile)
            recordBinding("android:text", it, res, bindings, diagnostics, nodeId)
            res.resolvedText ?: if (res.isMissing) "[Missing: $it]" else null
        }

        val rawHint = attrs["hint"]
        val resolvedHint = rawHint?.let {
            val res = resolver.resolveAttribute(it, profile)
            recordBinding("android:hint", it, res, bindings, diagnostics, nodeId)
            res.resolvedText ?: if (res.isMissing) "[Missing: $it]" else null
        }

        val rawTextSize = attrs["textSize"] ?: styleProps.textSize
        val textSizeSp = rawTextSize?.let {
            val res = resolver.resolveAttribute(it, profile)
            if (attrs["textSize"] != null) recordBinding("android:textSize", it, res, bindings, diagnostics, nodeId)
            res.resolvedDimensionSp ?: res.resolvedDimensionDp
        }

        val rawTextColor = attrs["textColor"] ?: styleProps.textColor
        val textColorArgb = rawTextColor?.let {
            val res = resolver.resolveAttribute(it, profile)
            if (attrs["textColor"] != null) recordBinding("android:textColor", it, res, bindings, diagnostics, nodeId)
            res.resolvedColorArgb
        }

        val textStyleStr = attrs["textStyle"] ?: styleProps.textStyle.orEmpty()
        val isBold = textStyleStr.contains("bold", ignoreCase = true)
        val isItalic = textStyleStr.contains("italic", ignoreCase = true)
        val maxLines = attrs["maxLines"]?.toIntOrNull()?.coerceAtLeast(1)

        // Background & Image assets
        var backgroundColorArgb: Long? = null
        var backgroundAssetKey: String? = null
        val rawBg = attrs["background"] ?: attrs["cardBackgroundColor"] ?: attrs["backgroundTint"]
        if (rawBg != null && rawBg != "@null") {
            val res = resolver.resolveAttribute(rawBg, profile)
            recordBinding("android:background", rawBg, res, bindings, diagnostics, nodeId)
            if (res.resolvedColorArgb != null && res.resolvedAssetPath == null) {
                backgroundColorArgb = res.resolvedColorArgb
            } else {
                val key = "bg_${nodeId}_${rawBg.hashCode()}"
                val loaded = assetLoader.loadAsset(
                    projectIdValue = projectIdValue,
                    assetKey = key,
                    safeRelativePath = res.resolvedAssetPath,
                    rawReference = rawBg,
                    qualifier = res.selectedQualifier,
                    evidenceSource = res.evidenceSource,
                    resolver = resolver,
                    profile = profile,
                    remainingMemoryBudgetBytes = memoryBudget,
                    diagnostics = diagnostics,
                    nodeId = nodeId,
                )
                assets[key] = loaded
                backgroundAssetKey = key
            }
        }

        var imageAssetKey: String? = null
        val rawSrc = attrs["srcCompat"] ?: attrs["src"] ?: attrs["navigationIcon"]
        if (rawSrc != null && rawSrc != "@null") {
            val res = resolver.resolveAttribute(rawSrc, profile)
            recordBinding("android:src", rawSrc, res, bindings, diagnostics, nodeId)
            val key = "img_${nodeId}_${rawSrc.hashCode()}"
            val loaded = assetLoader.loadAsset(
                projectIdValue = projectIdValue,
                assetKey = key,
                safeRelativePath = res.resolvedAssetPath,
                rawReference = rawSrc,
                qualifier = res.selectedQualifier,
                evidenceSource = res.evidenceSource,
                resolver = resolver,
                profile = profile,
                remainingMemoryBudgetBytes = memoryBudget,
                diagnostics = diagnostics,
                nodeId = nodeId,
            )
            assets[key] = loaded
            imageAssetKey = key
        }

        val tintColorArgb = attrs["tint"]?.let {
            val res = resolver.resolveAttribute(it, profile)
            recordBinding("android:tint", it, res, bindings, diagnostics, nodeId)
            res.resolvedColorArgb
        }

        val cornerRadiusDp = resolveDpAttr(attrs["cardCornerRadius"] ?: attrs["cornerRadius"], resolver, profile, "app:cornerRadius", bindings)
        val elevationDp = resolveDpAttr(attrs["cardElevation"] ?: attrs["elevation"], resolver, profile, "android:elevation", bindings)

        val checked = attrs["checked"]?.equals("true", ignoreCase = true) == true
        val enabled = attrs["enabled"]?.equals("false", ignoreCase = true) != true
        val alpha = attrs["alpha"]?.toFloatOrNull()?.coerceIn(0.05f, 1f) ?: 1f
        val visibility = when (attrs["visibility"]?.lowercase(Locale.US)) {
            "invisible" -> PreviewVisibility.INVISIBLE
            "gone" -> PreviewVisibility.GONE
            else -> PreviewVisibility.VISIBLE
        }

        // Menu items for BottomNavigationView / Toolbar
        val menuItems = attrs["menu"]?.let { menuRef ->
            val res = resolver.resolveAttribute(menuRef, profile)
            recordBinding("app:menu", menuRef, res, bindings, diagnostics, nodeId)
            parseMenuItemTitles(projectIdValue, res.resolvedAssetPath, resolver, profile, resourceIdToName)
        }.orEmpty()

        // RecyclerView / ListView listitem layout hint
        val listItemRef = attrs["listitem"]
        if (listItemRef != null) {
            bindings += PreviewPropertyBinding(
                attributeName = "tools:listitem",
                rawValue = listItemRef,
                resolvedValue = listItemRef,
                evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            )
        }

        // Unsupported construct check & partial-rendering diagnostic
        val unsupportedReason = computeUnsupportedReason(rawTag, simpleTag, widgetKind)
        if (unsupportedReason != null) {
            diagnostics += PreviewDiagnostic(
                id = "diag_unsupported_${nodeId}",
                severity = PreviewDiagnosticSeverity.WARNING,
                code = "UNSUPPORTED_WIDGET",
                nodeId = nodeId,
                xmlTag = rawTag,
                message = "$rawTag: $unsupportedReason",
            )
        }

        val isApprox = widgetKind == PreviewWidgetKind.CONSTRAINT_LAYOUT ||
            widgetKind == PreviewWidgetKind.RELATIVE_LAYOUT ||
            widgetKind == PreviewWidgetKind.RECYCLER_VIEW ||
            widgetKind == PreviewWidgetKind.LIST_VIEW ||
            bindings.any { it.isApproximated }
        val approxNote = when (widgetKind) {
            PreviewWidgetKind.CONSTRAINT_LAYOUT -> "ConstraintLayout positioning approximated statically from XML constraints."
            PreviewWidgetKind.RELATIVE_LAYOUT -> "RelativeLayout rules approximated without runtime View measure pass."
            PreviewWidgetKind.RECYCLER_VIEW, PreviewWidgetKind.LIST_VIEW ->
                "List container shows static sample rows because adapter data is populated at runtime."
            else -> bindings.firstOrNull { it.isApproximated }?.let { "${it.attributeName} uses static approximation." }
        }

        // Inferred navigation link for buttons / clickable items when screen has discovered static transitions
        val inferredNav = buildInferredNavigation(
            widgetKind = widgetKind,
            screen = screen,
            allScreens = allScreens,
        )

        val children = mutableListOf<MutableIrNodeBuilder>()
        // Handle <include layout="@layout/..." /> safely with cycle prevention
        if (widgetKind == PreviewWidgetKind.INCLUDE) {
            val incLayoutRef = attrs["layout"]
            if (incLayoutRef != null) {
                val incRes = resolver.resolveAttribute(incLayoutRef, profile)
                recordBinding("layout", incLayoutRef, incRes, bindings, diagnostics, nodeId)
                val incPath = incRes.resolvedAssetPath
                if (incPath != null && incPath !in includeStack && includeStack.size < MAX_INCLUDE_DEPTH) {
                    val incXml = readDecodedXml(projectIdValue, incPath, resourceIdToName, diagnostics)
                    if (incXml != null) {
                        val incRoot = parseLayoutXmlToIr(
                            xmlText = incXml,
                            projectIdValue = projectIdValue,
                            sourceXmlPath = incPath,
                            sourceDocumentId = incRes.targetDocumentId,
                            screen = screen,
                            profile = profile,
                            resolver = resolver,
                            allScreens = allScreens,
                            resourceIdToName = resourceIdToName,
                            assets = assets,
                            diagnostics = diagnostics,
                            memoryBudget = memoryBudget,
                            nodeCounter = nodeCounter,
                            includeStack = includeStack + incPath,
                        )
                        if (incRoot != null) {
                            children += MutableIrNodeBuilder.fromImmutable(incRoot)
                        }
                    }
                } else if (incPath in includeStack) {
                    diagnostics += PreviewDiagnostic(
                        id = "diag_include_cycle_$nodeId",
                        severity = PreviewDiagnosticSeverity.WARNING,
                        code = "INCLUDE_CYCLE_BLOCKED",
                        nodeId = nodeId,
                        xmlTag = rawTag,
                        message = "Blocked recursive <include> cycle for $incLayoutRef.",
                    )
                }
            }
        }

        val primaryEvidence = when {
            unsupportedReason != null -> PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN
            bindings.any { it.evidenceSource == PreviewEvidenceSource.RESOURCE_TABLE_VALUE } -> PreviewEvidenceSource.RESOURCE_TABLE_VALUE
            else -> PreviewEvidenceSource.DECODED_XML_LAYOUT
        }

        return MutableIrNodeBuilder(
            nodeId = nodeId,
            parentId = parentId,
            xmlTag = rawTag,
            xmlLineNumber = lineNumber,
            sourceXmlPath = sourceXmlPath,
            sourceDocumentId = sourceDocumentId,
            widgetKind = widgetKind,
            idAttribute = idAttr,
            resourceIdHex = resourceHex,
            layoutParams = layoutParams,
            text = resolvedText,
            hint = resolvedHint,
            textSizeSp = textSizeSp,
            textColorArgb = textColorArgb,
            isBold = isBold,
            isItalic = isItalic,
            maxLines = maxLines,
            backgroundColorArgb = backgroundColorArgb,
            backgroundAssetKey = backgroundAssetKey,
            imageAssetKey = imageAssetKey,
            tintColorArgb = tintColorArgb,
            cornerRadiusDp = cornerRadiusDp,
            elevationDp = elevationDp,
            checked = checked,
            enabled = enabled,
            alpha = alpha,
            visibility = visibility,
            sampleItemCount = if (widgetKind == PreviewWidgetKind.RECYCLER_VIEW || widgetKind == PreviewWidgetKind.LIST_VIEW) 3 else 0,
            itemLayoutReference = listItemRef,
            menuItems = menuItems,
            bindings = bindings,
            primaryEvidence = primaryEvidence,
            inferredNavigation = inferredNav,
            unsupportedReason = unsupportedReason,
            isApproximated = isApprox,
            approximationNote = approxNote,
            children = children,
        )
    }

    private fun parseMenuItemTitles(
        projectIdValue: String,
        safeMenuPath: String?,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        resourceIdToName: Map<Int, String>,
    ): List<String> {
        if (safeMenuPath.isNullOrBlank()) return emptyList()
        val xmlText = readDecodedXml(projectIdValue, safeMenuPath, resourceIdToName, mutableListOf()) ?: return emptyList()
        val titles = mutableListOf<String>()
        runCatching {
            val parser = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }.newPullParser()
            parser.setInput(StringReader(xmlText))
            var ev = parser.eventType
            while (ev != XmlPullParser.END_DOCUMENT && titles.size < 6) {
                if (ev == XmlPullParser.START_TAG && parser.name.equals("item", ignoreCase = true)) {
                    val rawTitle = readAttributes(parser)["title"]
                    if (!rawTitle.isNullOrBlank()) {
                        val resolved = resolver.resolveAttribute(rawTitle, profile).resolvedText ?: rawTitle
                        titles += resolved
                    }
                }
                ev = parser.next()
            }
        }
        return titles
    }

    private fun buildInferredNavigation(
        widgetKind: PreviewWidgetKind,
        screen: DiscoveredPreviewScreen,
        allScreens: List<DiscoveredPreviewScreen>,
    ): PreviewInferredNavigation? {
        if (widgetKind != PreviewWidgetKind.BUTTON) return null
        val targetId = screen.linkedTargetScreenIds.firstOrNull() ?: return null
        val targetScreen = allScreens.firstOrNull { it.screenId == targetId } ?: return null
        return PreviewInferredNavigation(
            actionLabel = "Preview ${targetScreen.displayTitle}",
            targetScreenId = targetScreen.screenId,
            targetClassName = targetScreen.activityClassName,
            targetDocumentId = targetScreen.activityDocumentId ?: targetScreen.layoutDocumentId,
            evidenceSource = PreviewEvidenceSource.INFERRED_RELATIONSHIP,
            disclaimer = "Inferred interaction from static Activity reference; actual runtime handler requires Actual App Preview (Part 08).",
        )
    }

    private fun classifyWidgetKind(rawTag: String, simpleTag: String): PreviewWidgetKind {
        val lower = simpleTag.lowercase(Locale.US)
        val rawLower = rawTag.lowercase(Locale.US)
        if (rawLower.contains("webview") ||
            rawLower.contains("composeview") ||
            rawLower.contains("surfaceview") ||
            rawLower.contains("textureview") ||
            rawLower.contains("mapview") ||
            rawLower.contains("videoview") ||
            rawLower == "fragment" ||
            rawLower.contains("fragmentcontainerview") ||
            rawLower == "viewstub"
        ) {
            return PreviewWidgetKind.UNSUPPORTED
        }

        return when {
            lower == "linearlayout" -> PreviewWidgetKind.LINEAR_LAYOUT
            lower == "framelayout" || lower == "coordinatorlayout" -> PreviewWidgetKind.FRAME_LAYOUT
            lower == "constraintlayout" -> PreviewWidgetKind.CONSTRAINT_LAYOUT
            lower == "relativelayout" -> PreviewWidgetKind.RELATIVE_LAYOUT
            lower == "scrollview" || lower == "nestedscrollview" -> PreviewWidgetKind.SCROLL_VIEW
            lower == "horizontalscrollview" -> PreviewWidgetKind.HORIZONTAL_SCROLL_VIEW
            lower.contains("cardview") -> PreviewWidgetKind.CARD_VIEW
            lower.contains("toolbar") || lower == "appbarlayout" -> PreviewWidgetKind.TOOLBAR
            lower == "bottomnavigationview" -> PreviewWidgetKind.BOTTOM_NAV
            lower == "textview" || lower.endsWith("textview") -> PreviewWidgetKind.TEXT_VIEW
            lower == "button" || lower.endsWith("button") -> PreviewWidgetKind.BUTTON
            lower == "imageview" || lower.endsWith("imageview") -> PreviewWidgetKind.IMAGE_VIEW
            lower.contains("edittext") || lower == "textinputlayout" -> PreviewWidgetKind.EDIT_TEXT
            lower.contains("checkbox") -> PreviewWidgetKind.CHECK_BOX
            lower == "switch" || lower.contains("switch") -> PreviewWidgetKind.SWITCH
            lower == "radiobutton" -> PreviewWidgetKind.RADIO_BUTTON
            lower == "progressbar" || lower == "seekbar" -> PreviewWidgetKind.PROGRESS_BAR
            lower.contains("recyclerview") -> PreviewWidgetKind.RECYCLER_VIEW
            lower == "listview" || lower == "gridview" -> PreviewWidgetKind.LIST_VIEW
            lower == "view" || lower == "space" -> PreviewWidgetKind.VIEW_DIVIDER
            lower == "include" -> PreviewWidgetKind.INCLUDE
            lower == "merge" -> PreviewWidgetKind.MERGE
            // Any unknown custom view with a package prefix (e.g., com.custom.ChartView) is honestly unsupported
            rawTag.contains('.') && !rawLower.startsWith("android.") &&
                !rawLower.startsWith("androidx.") && !rawLower.startsWith("com.google.android.material.") ->
                PreviewWidgetKind.UNSUPPORTED
            else -> PreviewWidgetKind.UNSUPPORTED
        }
    }

    private fun computeUnsupportedReason(
        rawTag: String,
        simpleTag: String,
        kind: PreviewWidgetKind,
    ): String? {
        if (kind != PreviewWidgetKind.UNSUPPORTED) return null
        val lower = rawTag.lowercase(Locale.US)
        return when {
            lower.contains("webview") -> "WebView loads live HTML/JS at runtime; unavailable in static Reconstructed Preview."
            lower.contains("composeview") -> "Jetpack Compose UI tree is constructed programmatically in DEX code, not XML."
            lower.contains("surfaceview") || lower.contains("textureview") || lower.contains("videoview") ->
                "Native/hardware rendering surface requires runtime execution."
            lower.contains("mapview") -> "MapView relies on runtime SDK rendering and network tiles."
            lower == "fragment" || lower.contains("fragmentcontainerview") ->
                "Fragment container contents are inflated dynamically by runtime FragmentManager."
            lower == "viewstub" -> "ViewStub is inflated lazily at runtime."
            else -> "Custom or unrecognized view <$simpleTag> cannot be instantiated or executed safely."
        }
    }

    private fun parseSizeSpec(
        raw: String?,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        attrName: String,
        bindings: MutableList<PreviewPropertyBinding>,
    ): PreviewSizeSpec {
        if (raw.isNullOrBlank()) return PreviewSizeSpec.Unspecified
        val lower = raw.trim().lowercase(Locale.US)
        return when (lower) {
            "match_parent", "fill_parent" -> {
                bindings += PreviewPropertyBinding("android:$attrName", raw, "match_parent", PreviewEvidenceSource.DECODED_XML_LAYOUT)
                PreviewSizeSpec.MatchParent
            }
            "wrap_content" -> {
                bindings += PreviewPropertyBinding("android:$attrName", raw, "wrap_content", PreviewEvidenceSource.DECODED_XML_LAYOUT)
                PreviewSizeSpec.WrapContent
            }
            else -> {
                val res = resolver.resolveAttribute(raw, profile)
                val dp = res.resolvedDimensionDp
                bindings += PreviewPropertyBinding(
                    attributeName = "android:$attrName",
                    rawValue = raw,
                    resolvedValue = dp?.let { "${it.toInt()}dp" } ?: res.resolvedText ?: raw,
                    evidenceSource = res.evidenceSource,
                    targetDocumentId = res.targetDocumentId,
                    isMissing = res.isMissing,
                )
                if (dp != null) PreviewSizeSpec.FixedDp(dp) else PreviewSizeSpec.WrapContent
            }
        }
    }

    private fun resolveDpAttr(
        raw: String?,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        attrName: String,
        bindings: MutableList<PreviewPropertyBinding>,
    ): Float? {
        if (raw.isNullOrBlank()) return null
        val res = resolver.resolveAttribute(raw, profile)
        bindings += PreviewPropertyBinding(
            attributeName = attrName,
            rawValue = raw,
            resolvedValue = res.resolvedDimensionDp?.let { "${it.toInt()}dp" } ?: res.resolvedText ?: raw,
            evidenceSource = res.evidenceSource,
            targetDocumentId = res.targetDocumentId,
            isMissing = res.isMissing,
        )
        return res.resolvedDimensionDp
    }

    private fun recordBinding(
        attrName: String,
        rawValue: String,
        res: ResolvedResourceLookup,
        bindings: MutableList<PreviewPropertyBinding>,
        diagnostics: MutableList<PreviewDiagnostic>,
        nodeId: String,
    ) {
        bindings += PreviewPropertyBinding(
            attributeName = attrName,
            rawValue = rawValue,
            resolvedValue = res.resolvedText ?: if (res.isMissing) "MISSING" else rawValue,
            evidenceSource = res.evidenceSource,
            targetDocumentId = res.targetDocumentId,
            targetLabel = res.resolvedEntry?.let { "@${it.typeName}/${it.entryName}" } ?: rawValue,
            isMissing = res.isMissing,
            isApproximated = res.isApproximated,
        )
        if (res.isMissing && res.diagnosticMessage != null) {
            diagnostics += PreviewDiagnostic(
                id = "diag_missing_${nodeId}_${attrName}_${diagnostics.size}",
                severity = PreviewDiagnosticSeverity.WARNING,
                code = "MISSING_RESOURCE",
                nodeId = nodeId,
                message = res.diagnosticMessage,
            )
        }
    }

    private fun readAttributes(parser: XmlPullParser): Map<String, String> {
        val map = LinkedHashMap<String, String>()
        for (i in 0 until parser.attributeCount) {
            val full = parser.getAttributeName(i)
            val local = full.substringAfter(':')
            map[local] = parser.getAttributeValue(i)
        }
        return map
    }

    private fun indexIrTree(
        node: PreviewIrNode,
        parentId: String?,
        nodeIndex: MutableMap<String, PreviewIrNode>,
        parentIndex: MutableMap<String, String?>,
    ) {
        nodeIndex[node.nodeId] = node
        parentIndex[node.nodeId] = parentId
        node.children.forEach { child ->
            indexIrTree(child, node.nodeId, nodeIndex, parentIndex)
        }
    }

    private class MutableIrNodeBuilder(
        val nodeId: String,
        val parentId: String?,
        val xmlTag: String,
        val xmlLineNumber: Int?,
        val sourceXmlPath: String,
        val sourceDocumentId: String?,
        val widgetKind: PreviewWidgetKind,
        val idAttribute: String?,
        val resourceIdHex: String?,
        val layoutParams: PreviewLayoutParams,
        val text: String?,
        val hint: String?,
        val textSizeSp: Float?,
        val textColorArgb: Long?,
        val isBold: Boolean,
        val isItalic: Boolean,
        val maxLines: Int?,
        val backgroundColorArgb: Long?,
        val backgroundAssetKey: String?,
        val imageAssetKey: String?,
        val tintColorArgb: Long?,
        val cornerRadiusDp: Float?,
        val elevationDp: Float?,
        val checked: Boolean,
        val enabled: Boolean,
        val alpha: Float,
        val visibility: PreviewVisibility,
        val sampleItemCount: Int,
        val itemLayoutReference: String?,
        val menuItems: List<String>,
        val bindings: List<PreviewPropertyBinding>,
        val primaryEvidence: PreviewEvidenceSource,
        val inferredNavigation: PreviewInferredNavigation?,
        val unsupportedReason: String?,
        val isApproximated: Boolean,
        val approximationNote: String?,
        val children: MutableList<MutableIrNodeBuilder> = mutableListOf(),
    ) {
        fun toImmutable(): PreviewIrNode = PreviewIrNode(
            nodeId = nodeId,
            parentId = parentId,
            xmlTag = xmlTag,
            xmlLineNumber = xmlLineNumber,
            sourceXmlPath = sourceXmlPath,
            sourceDocumentId = sourceDocumentId,
            widgetKind = widgetKind,
            idAttribute = idAttribute,
            resourceIdHex = resourceIdHex,
            layoutParams = layoutParams,
            text = text,
            hint = hint,
            textSizeSp = textSizeSp,
            textColorArgb = textColorArgb,
            isBold = isBold,
            isItalic = isItalic,
            maxLines = maxLines,
            backgroundColorArgb = backgroundColorArgb,
            backgroundAssetKey = backgroundAssetKey,
            imageAssetKey = imageAssetKey,
            tintColorArgb = tintColorArgb,
            cornerRadiusDp = cornerRadiusDp,
            elevationDp = elevationDp,
            checked = checked,
            enabled = enabled,
            alpha = alpha,
            visibility = visibility,
            sampleItemCount = sampleItemCount,
            itemLayoutReference = itemLayoutReference,
            menuItems = menuItems,
            bindings = bindings,
            primaryEvidence = primaryEvidence,
            inferredNavigation = inferredNavigation,
            unsupportedReason = unsupportedReason,
            isApproximated = isApproximated,
            approximationNote = approximationNote,
            children = children.map { it.toImmutable() },
        )

        companion object {
            fun fromImmutable(node: PreviewIrNode): MutableIrNodeBuilder = MutableIrNodeBuilder(
                nodeId = node.nodeId,
                parentId = node.parentId,
                xmlTag = node.xmlTag,
                xmlLineNumber = node.xmlLineNumber,
                sourceXmlPath = node.sourceXmlPath,
                sourceDocumentId = node.sourceDocumentId,
                widgetKind = node.widgetKind,
                idAttribute = node.idAttribute,
                resourceIdHex = node.resourceIdHex,
                layoutParams = node.layoutParams,
                text = node.text,
                hint = node.hint,
                textSizeSp = node.textSizeSp,
                textColorArgb = node.textColorArgb,
                isBold = node.isBold,
                isItalic = node.isItalic,
                maxLines = node.maxLines,
                backgroundColorArgb = node.backgroundColorArgb,
                backgroundAssetKey = node.backgroundAssetKey,
                imageAssetKey = node.imageAssetKey,
                tintColorArgb = node.tintColorArgb,
                cornerRadiusDp = node.cornerRadiusDp,
                elevationDp = node.elevationDp,
                checked = node.checked,
                enabled = node.enabled,
                alpha = node.alpha,
                visibility = node.visibility,
                sampleItemCount = node.sampleItemCount,
                itemLayoutReference = node.itemLayoutReference,
                menuItems = node.menuItems,
                bindings = node.bindings,
                primaryEvidence = node.primaryEvidence,
                inferredNavigation = node.inferredNavigation,
                unsupportedReason = node.unsupportedReason,
                isApproximated = node.isApproximated,
                approximationNote = node.approximationNote,
                children = node.children.map { fromImmutable(it) }.toMutableList(),
            )
        }
    }

    companion object {
        private const val MAX_XML_DEPTH = 32
        private const val MAX_NODES = 600
        private const val MAX_INCLUDE_DEPTH = 4
    }
}
