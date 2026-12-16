package com.example.preview

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.example.core.common.AppResult
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import com.example.decompiler.BinaryXmlDecoder
import com.example.decompiler.DecompilerLimits
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.File
import java.io.StringReader
import java.util.Locale

/**
 * Bounded, read-only drawable asset loader for Part 07 Reconstructed Preview.
 * Supports raster images (PNG/JPG/WebP) with strict pixel/memory caps plus
 * XML <shape>, <selector>, <layer-list>, <inset>, and <vector> drawables.
 * Never loads native libraries or executes APK code.
 */
class SafePreviewAssetLoader(
    private val storageManager: WorkspaceStorageManager,
) {
    fun loadAsset(
        projectIdValue: String,
        assetKey: String,
        safeRelativePath: String?,
        rawReference: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        remainingMemoryBudgetBytes: LongArray,
        diagnostics: MutableList<PreviewDiagnostic>,
        nodeId: String? = null,
        depth: Int = 0,
    ): PreviewAsset {
        if (depth >= MAX_ASSET_DEPTH) {
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Drawable reference nesting exceeded limit ($MAX_ASSET_DEPTH).",
            )
        }

        // Direct color literal asset
        QualifierResourceResolver.parseColorLiteral(rawReference)?.let { argb ->
            return PreviewAsset.ColorValue(
                assetKey = assetKey,
                qualifier = qualifier,
                evidenceSource = evidenceSource,
                argb = argb,
            )
        }

        if (safeRelativePath.isNullOrBlank()) {
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "No extracted file found for $rawReference.",
            )
        }

        val projectDirResult = storageManager.resolveProjectWorkingDirectory(projectIdValue)
        val projectDir = (projectDirResult as? AppResult.Success)?.value
            ?: return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Project working directory is unavailable.",
            )

        val fileResult = SafePathValidator.resolveSafeChild(projectDir, safeRelativePath)
        val file = (fileResult as? AppResult.Success)?.value
        if (file == null || !file.isFile) {
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Extracted asset file is missing on disk ($safeRelativePath).",
            )
        }

        val lowerName = file.name.lowercase(Locale.US)
        return when {
            lowerName.endsWith(".xml") -> loadXmlDrawable(
                projectIdValue = projectIdValue,
                file = file,
                assetKey = assetKey,
                qualifier = qualifier,
                evidenceSource = evidenceSource,
                rawReference = rawReference,
                resolver = resolver,
                profile = profile,
                remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                diagnostics = diagnostics,
                nodeId = nodeId,
                depth = depth,
            )
            lowerName.endsWith(".png") || lowerName.endsWith(".jpg") ||
                lowerName.endsWith(".jpeg") || lowerName.endsWith(".webp") -> loadBoundedRaster(
                file = file,
                assetKey = assetKey,
                qualifier = qualifier,
                evidenceSource = evidenceSource,
                rawReference = rawReference,
                remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                diagnostics = diagnostics,
                nodeId = nodeId,
            )
            else -> PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Unsupported drawable format (${file.extension.ifBlank { "unknown" }}).",
            )
        }
    }

    private fun loadBoundedRaster(
        file: File,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        rawReference: String,
        remainingMemoryBudgetBytes: LongArray,
        diagnostics: MutableList<PreviewDiagnostic>,
        nodeId: String?,
    ): PreviewAsset {
        if (file.length() > MAX_RASTER_FILE_BYTES) {
            diagnostics += PreviewDiagnostic(
                id = "diag_raster_cap_${assetKey}_${diagnostics.size}",
                severity = PreviewDiagnosticSeverity.WARNING,
                code = "ASSET_FILE_SIZE_LIMIT",
                nodeId = nodeId,
                message = "Image $rawReference (${file.length()} bytes) exceeds raster decoder cap.",
            )
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Image exceeds ${MAX_RASTER_FILE_BYTES / 1024} KB safety cap.",
            )
        }

        return runCatching {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, bounds)
            val origW = bounds.outWidth
            val origH = bounds.outHeight
            if (origW <= 0 || origH <= 0) {
                return@runCatching PreviewAsset.Missing(
                    assetKey = assetKey,
                    qualifier = qualifier,
                    requestedReference = rawReference,
                    reason = "Corrupt or undecodable image header (${file.name}).",
                )
            }

            var sampleSize = 1
            while ((origW / sampleSize) > MAX_EDGE_PX ||
                (origH / sampleSize) > MAX_EDGE_PX ||
                ((origW.toLong() / sampleSize) * (origH.toLong() / sampleSize)) > MAX_PIXEL_COUNT
            ) {
                sampleSize *= 2
            }

            val estW = (origW / sampleSize).coerceAtLeast(1)
            val estH = (origH / sampleSize).coerceAtLeast(1)
            val estimatedBytes = estW.toLong() * estH.toLong() * 4L
            if (estimatedBytes > remainingMemoryBudgetBytes[0]) {
                diagnostics += PreviewDiagnostic(
                    id = "diag_mem_budget_${assetKey}_${diagnostics.size}",
                    severity = PreviewDiagnosticSeverity.WARNING,
                    code = "PREVIEW_IMAGE_MEMORY_BUDGET",
                    nodeId = nodeId,
                    message = "Skipped decoding $rawReference to preserve preview memory budget.",
                )
                return@runCatching PreviewAsset.Missing(
                    assetKey = assetKey,
                    qualifier = qualifier,
                    requestedReference = rawReference,
                    reason = "Preview image memory budget reached.",
                )
            }

            val decodeOpts = BitmapFactory.Options().apply {
                inSampleSize = sampleSize
                inPreferredConfig = Bitmap.Config.ARGB_8888
                inMutable = false
            }
            val bitmap = BitmapFactory.decodeFile(file.absolutePath, decodeOpts)
                ?: return@runCatching PreviewAsset.Missing(
                    assetKey = assetKey,
                    qualifier = qualifier,
                    requestedReference = rawReference,
                    reason = "Bitmap decoder returned empty image for ${file.name}.",
                )

            val actualBytes = bitmap.allocationByteCount.toLong().coerceAtLeast(estimatedBytes)
            remainingMemoryBudgetBytes[0] = (remainingMemoryBudgetBytes[0] - actualBytes).coerceAtLeast(0L)

            PreviewAsset.Raster(
                assetKey = assetKey,
                qualifier = qualifier,
                evidenceSource = evidenceSource,
                originalWidthPx = origW,
                originalHeightPx = origH,
                sampledWidthPx = bitmap.width,
                sampledHeightPx = bitmap.height,
                sampleSize = sampleSize,
                bitmap = bitmap,
            )
        }.getOrElse { err ->
            diagnostics += PreviewDiagnostic(
                id = "diag_raster_err_${assetKey}_${diagnostics.size}",
                severity = PreviewDiagnosticSeverity.WARNING,
                code = "ASSET_DECODE_ERROR",
                nodeId = nodeId,
                message = "Could not safely decode image $rawReference: ${err.message ?: err.javaClass.simpleName}",
            )
            PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Image decode failed (${err.javaClass.simpleName}).",
            )
        }
    }

    private fun loadXmlDrawable(
        projectIdValue: String,
        file: File,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        rawReference: String,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        remainingMemoryBudgetBytes: LongArray,
        diagnostics: MutableList<PreviewDiagnostic>,
        nodeId: String?,
        depth: Int,
    ): PreviewAsset {
        if (file.length() > DecompilerLimits().maxResourceFileSizeBytes) {
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Drawable XML exceeds resource size cap.",
            )
        }
        val bytes = runCatching { file.readBytes() }.getOrElse {
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Unable to read drawable XML.",
            )
        }

        val xmlResult = BinaryXmlDecoder.decode(bytes, maxDepth = 24)
        val xmlText = xmlResult.xmlText
        if (xmlText.isNullOrBlank()) {
            return PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = xmlResult.error ?: "Could not decode drawable binary XML.",
            )
        }

        return parseDrawableXmlText(
            xmlText = xmlText,
            projectIdValue = projectIdValue,
            assetKey = assetKey,
            qualifier = qualifier,
            evidenceSource = evidenceSource,
            rawReference = rawReference,
            resolver = resolver,
            profile = profile,
            remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
            diagnostics = diagnostics,
            nodeId = nodeId,
            depth = depth,
        )
    }

    internal fun parseDrawableXmlText(
        xmlText: String,
        projectIdValue: String,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        rawReference: String,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        remainingMemoryBudgetBytes: LongArray = longArrayOf(DEFAULT_MEMORY_BUDGET_BYTES),
        diagnostics: MutableList<PreviewDiagnostic> = mutableListOf(),
        nodeId: String? = null,
        depth: Int = 0,
    ): PreviewAsset {
        return runCatching {
            val factory = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }
            val parser = factory.newPullParser()
            parser.setInput(StringReader(xmlText))

            var event = parser.eventType
            while (event != XmlPullParser.END_DOCUMENT) {
                if (event == XmlPullParser.START_TAG) {
                    return when (parser.name.lowercase(Locale.US)) {
                        "shape" -> parseShape(parser, assetKey, qualifier, evidenceSource, resolver, profile)
                        "vector" -> parseVector(parser, assetKey, qualifier, evidenceSource, resolver, profile)
                        "selector" -> parseSelector(
                            parser = parser,
                            projectIdValue = projectIdValue,
                            assetKey = assetKey,
                            qualifier = qualifier,
                            evidenceSource = evidenceSource,
                            rawReference = rawReference,
                            resolver = resolver,
                            profile = profile,
                            remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                            diagnostics = diagnostics,
                            nodeId = nodeId,
                            depth = depth,
                        )
                        "layer-list", "inset" -> parseLayerOrInset(
                            parser = parser,
                            projectIdValue = projectIdValue,
                            assetKey = assetKey,
                            qualifier = qualifier,
                            evidenceSource = evidenceSource,
                            rawReference = rawReference,
                            resolver = resolver,
                            profile = profile,
                            remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                            diagnostics = diagnostics,
                            nodeId = nodeId,
                            depth = depth,
                        )
                        "bitmap" -> {
                            val src = attr(parser, "src")
                            if (src != null) {
                                val resolved = resolver.resolveAttribute(src, profile)
                                loadAsset(
                                    projectIdValue = projectIdValue,
                                    assetKey = assetKey,
                                    safeRelativePath = resolved.resolvedAssetPath,
                                    rawReference = src,
                                    qualifier = resolved.selectedQualifier,
                                    evidenceSource = resolved.evidenceSource,
                                    resolver = resolver,
                                    profile = profile,
                                    remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                                    diagnostics = diagnostics,
                                    nodeId = nodeId,
                                    depth = depth + 1,
                                )
                            } else {
                                PreviewAsset.Missing(assetKey, qualifier, requestedReference = rawReference, reason = "<bitmap> lacks android:src")
                            }
                        }
                        else -> PreviewAsset.Missing(
                            assetKey = assetKey,
                            qualifier = qualifier,
                            requestedReference = rawReference,
                            reason = "Unsupported XML drawable root <${parser.name}>.",
                        )
                    }
                }
                event = parser.next()
            }
            PreviewAsset.Missing(assetKey, qualifier, requestedReference = rawReference, reason = "Empty XML drawable.")
        }.getOrElse { err ->
            diagnostics += PreviewDiagnostic(
                id = "diag_xml_drawable_${assetKey}_${diagnostics.size}",
                severity = PreviewDiagnosticSeverity.WARNING,
                code = "DRAWABLE_XML_PARSE_ERROR",
                nodeId = nodeId,
                message = "Drawable XML $rawReference failed to parse: ${err.message ?: err.javaClass.simpleName}",
            )
            PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Malformed XML drawable.",
            )
        }
    }

    private fun parseShape(
        parser: XmlPullParser,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
    ): PreviewAsset.Shape {
        val shapeAttr = attr(parser, "shape")?.lowercase(Locale.US)
        val kind = when (shapeAttr) {
            "oval" -> PreviewShapeKind.OVAL
            "line" -> PreviewShapeKind.LINE
            "ring" -> PreviewShapeKind.RING
            else -> PreviewShapeKind.RECTANGLE
        }
        var fillColor: Long? = null
        var gradStart: Long? = null
        var gradEnd: Long? = null
        var strokeColor: Long? = null
        var strokeWidth = 0f
        var cornerRadius = 0f

        val startDepth = parser.depth
        var event = parser.next()
        while (event != XmlPullParser.END_DOCUMENT && !(event == XmlPullParser.END_TAG && parser.depth == startDepth)) {
            if (event == XmlPullParser.START_TAG) {
                when (parser.name.lowercase(Locale.US)) {
                    "solid" -> {
                        fillColor = resolver.resolveAttribute(attr(parser, "color"), profile).resolvedColorArgb ?: fillColor
                    }
                    "gradient" -> {
                        gradStart = resolver.resolveAttribute(attr(parser, "startColor"), profile).resolvedColorArgb
                        gradEnd = resolver.resolveAttribute(attr(parser, "endColor"), profile).resolvedColorArgb
                        if (fillColor == null) fillColor = gradStart
                    }
                    "stroke" -> {
                        strokeColor = resolver.resolveAttribute(attr(parser, "color"), profile).resolvedColorArgb
                        strokeWidth = resolver.resolveAttribute(attr(parser, "width"), profile).resolvedDimensionDp ?: 1f
                    }
                    "corners" -> {
                        val r = attr(parser, "radius") ?: attr(parser, "topLeftRadius")
                        cornerRadius = resolver.resolveAttribute(r, profile).resolvedDimensionDp ?: cornerRadius
                    }
                }
            }
            event = parser.next()
        }
        return PreviewAsset.Shape(
            assetKey = assetKey,
            qualifier = qualifier,
            evidenceSource = evidenceSource,
            shapeKind = kind,
            fillColorArgb = fillColor,
            gradientStartArgb = gradStart,
            gradientEndArgb = gradEnd,
            strokeColorArgb = strokeColor,
            strokeWidthDp = strokeWidth,
            cornerRadiusDp = cornerRadius,
        )
    }

    private fun parseVector(
        parser: XmlPullParser,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
    ): PreviewAsset.Vector {
        val vpW = attr(parser, "viewportWidth")?.toFloatOrNull()?.coerceIn(1f, 2048f) ?: 24f
        val vpH = attr(parser, "viewportHeight")?.toFloatOrNull()?.coerceIn(1f, 2048f) ?: 24f
        val tint = resolver.resolveAttribute(attr(parser, "tint"), profile).resolvedColorArgb
        val paths = mutableListOf<PreviewVectorPath>()

        val startDepth = parser.depth
        var event = parser.next()
        while (event != XmlPullParser.END_DOCUMENT && !(event == XmlPullParser.END_TAG && parser.depth == startDepth)) {
            if (event == XmlPullParser.START_TAG && parser.name.equals("path", ignoreCase = true)) {
                if (paths.size < MAX_VECTOR_PATHS) {
                    val pathData = attr(parser, "pathData").orEmpty()
                    if (pathData.isNotBlank()) {
                        val fill = resolver.resolveAttribute(attr(parser, "fillColor"), profile).resolvedColorArgb
                        val stroke = resolver.resolveAttribute(attr(parser, "strokeColor"), profile).resolvedColorArgb
                        val strokeW = attr(parser, "strokeWidth")?.toFloatOrNull() ?: 0f
                        val alpha = attr(parser, "fillAlpha")?.toFloatOrNull()?.coerceIn(0f, 1f) ?: 1f
                        paths += PreviewVectorPath(
                            pathData = pathData,
                            fillColorArgb = fill,
                            strokeColorArgb = stroke,
                            strokeWidth = strokeW,
                            fillAlpha = alpha,
                        )
                    }
                }
            }
            event = parser.next()
        }
        return PreviewAsset.Vector(
            assetKey = assetKey,
            qualifier = qualifier,
            evidenceSource = evidenceSource,
            viewportWidth = vpW,
            viewportHeight = vpH,
            tintColorArgb = tint,
            paths = paths,
        )
    }

    private fun parseSelector(
        parser: XmlPullParser,
        projectIdValue: String,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        rawReference: String,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        remainingMemoryBudgetBytes: LongArray,
        diagnostics: MutableList<PreviewDiagnostic>,
        nodeId: String?,
        depth: Int,
    ): PreviewAsset {
        var stateCount = 0
        var defaultInner: PreviewAsset? = null
        var firstInner: PreviewAsset? = null

        val startDepth = parser.depth
        var event = parser.next()
        while (event != XmlPullParser.END_DOCUMENT && !(event == XmlPullParser.END_TAG && parser.depth == startDepth)) {
            if (event == XmlPullParser.START_TAG && parser.name.equals("item", ignoreCase = true)) {
                stateCount++
                val hasStateAttr = (0 until parser.attributeCount).any { idx ->
                    val name = parser.getAttributeName(idx).lowercase(Locale.US)
                    name.contains("state_")
                }
                val drawableRef = attr(parser, "drawable")
                val candidateAsset = if (drawableRef != null) {
                    val res = resolver.resolveAttribute(drawableRef, profile)
                    loadAsset(
                        projectIdValue = projectIdValue,
                        assetKey = "${assetKey}_item_$stateCount",
                        safeRelativePath = res.resolvedAssetPath,
                        rawReference = drawableRef,
                        qualifier = res.selectedQualifier,
                        evidenceSource = res.evidenceSource,
                        resolver = resolver,
                        profile = profile,
                        remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                        diagnostics = diagnostics,
                        nodeId = nodeId,
                        depth = depth + 1,
                    )
                } else {
                    // Check for inline <shape>/<vector> child inside <item>
                    var inlineAsset: PreviewAsset? = null
                    val itemDepth = parser.depth
                    var innerEv = parser.next()
                    while (innerEv != XmlPullParser.END_DOCUMENT && !(innerEv == XmlPullParser.END_TAG && parser.depth == itemDepth)) {
                        if (innerEv == XmlPullParser.START_TAG) {
                            inlineAsset = when (parser.name.lowercase(Locale.US)) {
                                "shape" -> parseShape(parser, "${assetKey}_item_$stateCount", qualifier, evidenceSource, resolver, profile)
                                "vector" -> parseVector(parser, "${assetKey}_item_$stateCount", qualifier, evidenceSource, resolver, profile)
                                else -> null
                            }
                            if (inlineAsset != null) break
                        }
                        innerEv = parser.next()
                    }
                    inlineAsset
                }
                if (firstInner == null) firstInner = candidateAsset
                if (!hasStateAttr && defaultInner == null) defaultInner = candidateAsset
            }
            event = parser.next()
        }

        val resolved = defaultInner ?: firstInner
        return PreviewAsset.Selector(
            assetKey = assetKey,
            qualifier = qualifier,
            evidenceSource = evidenceSource,
            stateCount = stateCount,
            resolvedDefault = resolved ?: PreviewAsset.Missing(
                assetKey = assetKey,
                qualifier = qualifier,
                requestedReference = rawReference,
                reason = "Selector had no resolvable default drawable item.",
            ),
        )
    }

    private fun parseLayerOrInset(
        parser: XmlPullParser,
        projectIdValue: String,
        assetKey: String,
        qualifier: String,
        evidenceSource: PreviewEvidenceSource,
        rawReference: String,
        resolver: QualifierResourceResolver,
        profile: DevicePreviewProfile,
        remainingMemoryBudgetBytes: LongArray,
        diagnostics: MutableList<PreviewDiagnostic>,
        nodeId: String?,
        depth: Int,
    ): PreviewAsset {
        val directRef = attr(parser, "drawable")
        if (directRef != null) {
            val res = resolver.resolveAttribute(directRef, profile)
            return loadAsset(
                projectIdValue = projectIdValue,
                assetKey = assetKey,
                safeRelativePath = res.resolvedAssetPath,
                rawReference = directRef,
                qualifier = res.selectedQualifier,
                evidenceSource = res.evidenceSource,
                resolver = resolver,
                profile = profile,
                remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                diagnostics = diagnostics,
                nodeId = nodeId,
                depth = depth + 1,
            )
        }

        val startDepth = parser.depth
        var event = parser.next()
        while (event != XmlPullParser.END_DOCUMENT && !(event == XmlPullParser.END_TAG && parser.depth == startDepth)) {
            if (event == XmlPullParser.START_TAG) {
                when (parser.name.lowercase(Locale.US)) {
                    "item" -> {
                        val ref = attr(parser, "drawable")
                        if (ref != null) {
                            val res = resolver.resolveAttribute(ref, profile)
                            return loadAsset(
                                projectIdValue = projectIdValue,
                                assetKey = assetKey,
                                safeRelativePath = res.resolvedAssetPath,
                                rawReference = ref,
                                qualifier = res.selectedQualifier,
                                evidenceSource = res.evidenceSource,
                                resolver = resolver,
                                profile = profile,
                                remainingMemoryBudgetBytes = remainingMemoryBudgetBytes,
                                diagnostics = diagnostics,
                                nodeId = nodeId,
                                depth = depth + 1,
                            )
                        }
                    }
                    "shape" -> return parseShape(parser, assetKey, qualifier, evidenceSource, resolver, profile)
                    "vector" -> return parseVector(parser, assetKey, qualifier, evidenceSource, resolver, profile)
                }
            }
            event = parser.next()
        }
        return PreviewAsset.Missing(
            assetKey = assetKey,
            qualifier = qualifier,
            requestedReference = rawReference,
            reason = "Layer/inset drawable contained no resolvable visual item.",
        )
    }

    private fun attr(parser: XmlPullParser, localName: String): String? {
        for (i in 0 until parser.attributeCount) {
            val name = parser.getAttributeName(i)
            val clean = name.substringAfter(':')
            if (clean.equals(localName, ignoreCase = true)) {
                return parser.getAttributeValue(i)
            }
        }
        return null
    }

    companion object {
        const val DEFAULT_MEMORY_BUDGET_BYTES = 12L * 1024L * 1024L
        private const val MAX_RASTER_FILE_BYTES = 4L * 1024L * 1024L
        private const val MAX_EDGE_PX = 512
        private const val MAX_PIXEL_COUNT = 512L * 512L
        private const val MAX_VECTOR_PATHS = 128
        private const val MAX_ASSET_DEPTH = 4
    }
}
