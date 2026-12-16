package com.example.preview

import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import java.util.Locale
import kotlin.math.abs

data class ResolvedResourceLookup(
    val rawReference: String,
    val resolvedText: String?,
    val resolvedColorArgb: Long? = null,
    val resolvedDimensionDp: Float? = null,
    val resolvedDimensionSp: Float? = null,
    val resolvedBoolean: Boolean? = null,
    val resolvedAssetPath: String? = null,
    val resolvedEntry: DecodedResourceEntry? = null,
    val selectedQualifier: String = "default",
    val evidenceSource: PreviewEvidenceSource,
    val targetDocumentId: String? = null,
    val isMissing: Boolean = false,
    val isApproximated: Boolean = false,
    val diagnosticMessage: String? = null,
)

data class ParsedStyleAttributes(
    val textColor: String? = null,
    val textSize: String? = null,
    val background: String? = null,
    val textStyle: String? = null,
    val padding: String? = null,
)

/**
 * Pure-Kotlin deterministic resource & qualifier resolver for Part 07 Reconstructed Preview.
 * Scores ARSC entries and extracted res/ folder artifacts against the active DevicePreviewProfile
 * (locale, density bucket, orientation, API level) with deterministic tie-breaking and explicit
 * missing-resource reporting rather than silent substitution.
 */
class QualifierResourceResolver(
    private val resources: List<DecodedResourceEntry>,
    private val extractedArtifacts: List<ExtractedArtifactRecord>,
    private val xmlDocumentIdsByEntryId: Map<String, String> = emptyMap(),
    private val resourceTableDocumentId: String? = null,
) {
    private val entriesByTypeAndName: Map<String, List<DecodedResourceEntry>>
    private val entriesByHexId: Map<String, List<DecodedResourceEntry>>
    private val resFilesByTypeAndName: Map<String, List<QualifiedResFile>>
    private val xmlEntriesBySafePath: Map<String, DecodedResourceEntry>
    private val availableLocaleSet: LinkedHashSet<String>

    data class QualifiedResFile(
        val typeName: String,
        val baseName: String,
        val qualifier: String,
        val safeRelativePath: String,
        val originalEntryPath: String,
    )

    init {
        val byName = LinkedHashMap<String, MutableList<DecodedResourceEntry>>()
        val byHex = LinkedHashMap<String, MutableList<DecodedResourceEntry>>()
        val byPath = LinkedHashMap<String, DecodedResourceEntry>()
        val locales = LinkedHashSet<String>().apply { add("default") }

        for (entry in resources) {
            val key = "${entry.typeName.lowercase(Locale.US)}/${entry.entryName}"
            byName.getOrPut(key) { mutableListOf() }.add(entry)
            byHex.getOrPut(normalizeHexId(entry.resourceIdHex)) { mutableListOf() }.add(entry)
            entry.sourceRelativePath?.let { byPath.putIfAbsent(it, entry) }
            extractLocaleToken(entry.configQualifier)?.let { locales.add(it) }
        }

        val resFiles = LinkedHashMap<String, MutableList<QualifiedResFile>>()
        for (art in extractedArtifacts) {
            if (art.category != ExtractedArtifactCategory.RESOURCE) continue
            val orig = art.originalEntryPath
            if (!orig.startsWith("res/", ignoreCase = true)) continue
            val segments = orig.split('/')
            if (segments.size < 3) continue
            val folder = segments[1]
            val fileName = segments.last()
            val dashIdx = folder.indexOf('-')
            val typeName = if (dashIdx > 0) folder.substring(0, dashIdx) else folder
            val qualifier = if (dashIdx > 0) folder.substring(dashIdx + 1) else "default"
            val baseName = fileName.substringBeforeLast('.').removeSuffix(".9")
            val normalizedType = normalizeResourceFolderType(typeName)
            val key = "$normalizedType/$baseName"
            resFiles.getOrPut(key) { mutableListOf() }.add(
                QualifiedResFile(
                    typeName = normalizedType,
                    baseName = baseName,
                    qualifier = qualifier,
                    safeRelativePath = art.safeRelativeOutputPath,
                    originalEntryPath = orig,
                ),
            )
            extractLocaleToken(qualifier)?.let { locales.add(it) }
        }

        entriesByTypeAndName = byName
        entriesByHexId = byHex
        resFilesByTypeAndName = resFiles
        xmlEntriesBySafePath = byPath
        availableLocaleSet = locales
    }

    fun availableLocales(): List<String> = availableLocaleSet.toList()

    fun findXmlDocumentIdForPath(safeRelativePath: String?): String? {
        if (safeRelativePath == null) return null
        val entry = xmlEntriesBySafePath[safeRelativePath] ?: return null
        return xmlDocumentIdsByEntryId[entry.entryId] ?: "xml:${entry.entryId}"
    }

    fun selectBestLayoutVariant(
        baseSafePath: String,
        profile: DevicePreviewProfile,
    ): QualifiedResFile? {
        val fileName = baseSafePath.substringAfterLast('/')
        val baseName = fileName.substringBeforeLast('.')
        val candidates = resFilesByTypeAndName["layout/$baseName"] ?: return null
        return candidates.maxWithOrNull(
            compareBy<QualifiedResFile> { scoreQualifier(it.qualifier, profile) }
                .thenBy { if (it.qualifier == "default") 1 else 0 }
                .thenByDescending { it.safeRelativePath },
        )
    }

    fun resolveAttribute(
        rawValue: String?,
        profile: DevicePreviewProfile,
        depth: Int = 0,
    ): ResolvedResourceLookup {
        val trimmed = rawValue?.trim().orEmpty()
        if (trimmed.isEmpty()) {
            return ResolvedResourceLookup(
                rawReference = "",
                resolvedText = null,
                evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            )
        }
        if (depth >= MAX_REFERENCE_DEPTH) {
            return ResolvedResourceLookup(
                rawReference = trimmed,
                resolvedText = trimmed,
                evidenceSource = PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN,
                isMissing = true,
                diagnosticMessage = "Resource reference cycle or max depth reached for \"$trimmed\".",
            )
        }

        // Literal inline color
        parseColorLiteral(trimmed)?.let { argb ->
            return ResolvedResourceLookup(
                rawReference = trimmed,
                resolvedText = trimmed,
                resolvedColorArgb = argb,
                evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            )
        }

        // Literal inline dimension
        parseDimension(trimmed)?.let { (dpVal, spVal) ->
            return ResolvedResourceLookup(
                rawReference = trimmed,
                resolvedText = trimmed,
                resolvedDimensionDp = dpVal,
                resolvedDimensionSp = spVal,
                evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            )
        }

        // Literal inline boolean
        if (trimmed.equals("true", ignoreCase = true) || trimmed.equals("false", ignoreCase = true)) {
            return ResolvedResourceLookup(
                rawReference = trimmed,
                resolvedText = trimmed.lowercase(Locale.US),
                resolvedBoolean = trimmed.equals("true", ignoreCase = true),
                evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            )
        }

        // Theme attribute reference (?attr/... or ?android:attr/...)
        if (trimmed.startsWith("?")) {
            return resolveThemeAttribute(trimmed, profile)
        }

        // Resource reference (@type/name, @android:type/name, @0x7f..., 0x7f...)
        if (trimmed.startsWith("@") || trimmed.startsWith("0x", ignoreCase = true)) {
            return resolveResourceReference(trimmed, profile, depth)
        }

        // Plain literal string
        return ResolvedResourceLookup(
            rawReference = trimmed,
            resolvedText = trimmed,
            evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
        )
    }

    private fun resolveResourceReference(
        ref: String,
        profile: DevicePreviewProfile,
        depth: Int,
    ): ResolvedResourceLookup {
        if (ref == "@null") {
            return ResolvedResourceLookup(
                rawReference = ref,
                resolvedText = null,
                evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            )
        }

        // Handle @android:... framework references deterministically as inferred system values
        if (ref.startsWith("@android:", ignoreCase = true)) {
            val inner = ref.removePrefix("@android:")
            parseFrameworkColor(inner)?.let { argb ->
                return ResolvedResourceLookup(
                    rawReference = ref,
                    resolvedText = ref,
                    resolvedColorArgb = argb,
                    evidenceSource = PreviewEvidenceSource.INFERRED_RELATIONSHIP,
                    isApproximated = true,
                )
            }
            return ResolvedResourceLookup(
                rawReference = ref,
                resolvedText = inner,
                evidenceSource = PreviewEvidenceSource.INFERRED_RELATIONSHIP,
                isApproximated = true,
                diagnosticMessage = "Framework resource $ref approximated statically.",
            )
        }

        val clean = ref.removePrefix("@").removePrefix("+")
        val hexKey = normalizeHexId(clean)
        val candidates: List<DecodedResourceEntry> = if (hexKey.startsWith("0x")) {
            entriesByHexId[hexKey].orEmpty()
        } else {
            val slashIdx = clean.indexOf('/')
            if (slashIdx > 0) {
                val typeName = clean.substring(0, slashIdx).lowercase(Locale.US)
                val entryName = clean.substring(slashIdx + 1)
                entriesByTypeAndName["$typeName/$entryName"].orEmpty()
            } else {
                emptyList()
            }
        }

        val bestEntry = candidates.maxWithOrNull(
            compareBy<DecodedResourceEntry> { scoreQualifier(it.configQualifier, profile) }
                .thenBy { if (it.configQualifier == "default") 1 else 0 }
                .thenByDescending { it.entryId },
        )

        // Check extracted file-based drawables/mipmaps/layouts/menus as well
        val fileCandidates = findMatchingAssetFiles(clean, bestEntry)
        val bestFile = fileCandidates.maxWithOrNull(
            compareBy<QualifiedResFile> { scoreQualifier(it.qualifier, profile) }
                .thenBy { if (it.qualifier == "default") 1 else 0 }
                .thenByDescending { it.safeRelativePath },
        )

        if (bestEntry == null && bestFile == null) {
            return ResolvedResourceLookup(
                rawReference = ref,
                resolvedText = null,
                evidenceSource = PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN,
                targetDocumentId = resourceTableDocumentId,
                isMissing = true,
                diagnosticMessage = "Missing resource: $ref was not found in decoded resources.arsc or res/ entries.",
            )
        }

        if (bestEntry != null) {
            val preview = bestEntry.valuePreview.trim()
            val docId = bestEntry.sourceRelativePath?.let { findXmlDocumentIdForPath(it) }
                ?: resourceTableDocumentId

            // If entry value points to another reference, follow chain
            if ((preview.startsWith("@") || preview.startsWith("?")) &&
                preview != ref &&
                !preview.startsWith("@null") &&
                bestFile == null
            ) {
                val chained = resolveAttribute(preview, profile, depth + 1)
                return chained.copy(
                    rawReference = ref,
                    resolvedEntry = chained.resolvedEntry ?: bestEntry,
                    selectedQualifier = if (bestEntry.configQualifier != "default") bestEntry.configQualifier else chained.selectedQualifier,
                    evidenceSource = if (chained.isMissing) chained.evidenceSource else PreviewEvidenceSource.RESOURCE_TABLE_VALUE,
                    targetDocumentId = chained.targetDocumentId ?: docId,
                )
            }

            // If valuePreview is a res/ file path (e.g., res/drawable-xxhdpi/ic_logo.png)
            val assetPath = bestFile?.safeRelativePath
                ?: resolveFilePathFromValue(preview, clean, profile)?.safeRelativePath
            val qualifier = bestFile?.qualifier ?: bestEntry.configQualifier

            val color = parseColorLiteral(preview)
            val dimen = if (bestEntry.resourceCategory == DecodedResourceType.DIMENSION) parseDimension(preview) else null
            val boolVal = if (bestEntry.resourceCategory == DecodedResourceType.BOOLEAN) {
                preview.equals("true", ignoreCase = true)
            } else {
                null
            }

            return ResolvedResourceLookup(
                rawReference = ref,
                resolvedText = if (bestEntry.resourceCategory == DecodedResourceType.STRING) preview else preview,
                resolvedColorArgb = color,
                resolvedDimensionDp = dimen?.first,
                resolvedDimensionSp = dimen?.second,
                resolvedBoolean = boolVal,
                resolvedAssetPath = assetPath,
                resolvedEntry = bestEntry,
                selectedQualifier = qualifier,
                evidenceSource = PreviewEvidenceSource.RESOURCE_TABLE_VALUE,
                targetDocumentId = docId,
            )
        }

        // Only file candidate matched (e.g., drawable/mipmap extracted directly)
        val file = bestFile!!
        return ResolvedResourceLookup(
            rawReference = ref,
            resolvedText = file.originalEntryPath,
            resolvedAssetPath = file.safeRelativePath,
            selectedQualifier = file.qualifier,
            evidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
            targetDocumentId = findXmlDocumentIdForPath(file.safeRelativePath) ?: resourceTableDocumentId,
        )
    }

    private fun findMatchingAssetFiles(
        cleanRef: String,
        entry: DecodedResourceEntry?,
    ): List<QualifiedResFile> {
        val list = mutableListOf<QualifiedResFile>()
        if (cleanRef.contains('/')) {
            val type = normalizeResourceFolderType(cleanRef.substringBefore('/'))
            val name = cleanRef.substringAfter('/')
            list += resFilesByTypeAndName["$type/$name"].orEmpty()
        }
        if (entry != null) {
            val type = normalizeResourceFolderType(entry.typeName)
            list += resFilesByTypeAndName["$type/${entry.entryName}"].orEmpty()
        }
        return list.distinctBy { it.safeRelativePath }
    }

    private fun resolveFilePathFromValue(
        preview: String,
        cleanRef: String,
        profile: DevicePreviewProfile,
    ): QualifiedResFile? {
        if (!preview.startsWith("res/", ignoreCase = true)) return null
        val fileName = preview.substringAfterLast('/')
        val folder = preview.substringAfter('/').substringBefore('/')
        val type = normalizeResourceFolderType(folder.substringBefore('-'))
        val baseName = fileName.substringBeforeLast('.').removeSuffix(".9")
        val candidates = resFilesByTypeAndName["$type/$baseName"].orEmpty()
        return candidates.maxWithOrNull(
            compareBy<QualifiedResFile> { scoreQualifier(it.qualifier, profile) }
                .thenBy { if (it.safeRelativePath.endsWith(preview)) 1 else 0 },
        ) ?: candidates.firstOrNull()
    }

    private fun resolveThemeAttribute(
        attrRef: String,
        profile: DevicePreviewProfile,
    ): ResolvedResourceLookup {
        val attrLower = attrRef.lowercase(Locale.US)
        val colorArgb = when {
            attrLower.contains("colorprimaryvariant") || attrLower.contains("colorprimarydark") -> 0xFF3700B3L
            attrLower.contains("colorprimary") -> 0xFF6750A4L
            attrLower.contains("coloronprimary") -> 0xFFFFFFFFL
            attrLower.contains("colorsecondary") || attrLower.contains("coloraccent") -> 0xFF03DAC5L
            attrLower.contains("colorbackground") || attrLower.contains("windowsbackground") -> 0xFFF8FAFEL
            attrLower.contains("colorsurface") -> 0xFFFFFFFFL
            attrLower.contains("textcolorprimary") || attrLower.contains("coloronsurface") -> 0xFF1C1B1FL
            attrLower.contains("textcolorsecondary") || attrLower.contains("coloronsurfacevariant") -> 0xFF49454FL
            attrLower.contains("colorerror") -> 0xFFB3261EL
            else -> null
        }
        val dimenDp = when {
            attrLower.contains("actionbarsize") -> 56f
            attrLower.contains("listpreferreditemheight") -> 56f
            else -> null
        }
        val isResolvedStandard = colorArgb != null || dimenDp != null
        return ResolvedResourceLookup(
            rawReference = attrRef,
            resolvedText = if (colorArgb != null) "#${colorArgb.toString(16).uppercase(Locale.US)}" else attrRef,
            resolvedColorArgb = colorArgb,
            resolvedDimensionDp = dimenDp,
            selectedQualifier = "theme-api${profile.apiLevelProfile.apiLevel}",
            evidenceSource = if (isResolvedStandard) PreviewEvidenceSource.INFERRED_RELATIONSHIP else PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN,
            targetDocumentId = resourceTableDocumentId,
            isMissing = !isResolvedStandard,
            isApproximated = isResolvedStandard,
            diagnosticMessage = if (isResolvedStandard) {
                "Theme attribute $attrRef approximated using Material defaults (exact runtime theme inflation unavailable)."
            } else {
                "Unresolved theme attribute $attrRef."
            },
        )
    }

    fun resolveStyleAttributes(styleRef: String?, profile: DevicePreviewProfile): ParsedStyleAttributes {
        if (styleRef.isNullOrBlank()) return ParsedStyleAttributes()
        val clean = styleRef.removePrefix("@")
        val slash = clean.indexOf('/')
        val styleName = if (slash > 0) clean.substring(slash + 1) else clean
        val entry = entriesByTypeAndName["style/$styleName"]?.firstOrNull()
        val lowerName = styleName.lowercase(Locale.US)
        val previewLower = entry?.valuePreview?.lowercase(Locale.US).orEmpty()

        val textSize = when {
            lowerName.contains("headline") || lowerName.contains("title") -> "20sp"
            lowerName.contains("subtitle") || lowerName.contains("subhead") -> "16sp"
            lowerName.contains("caption") || lowerName.contains("labelsmall") -> "12sp"
            else -> null
        }
        val textStyle = when {
            lowerName.contains("bold") || lowerName.contains("title") || lowerName.contains("headline") -> "bold"
            else -> null
        }
        val textColor = when {
            previewLower.contains("#") -> Regex("#[0-9a-f]{6,8}").find(previewLower)?.value
            else -> null
        }
        return ParsedStyleAttributes(
            textColor = textColor,
            textSize = textSize,
            textStyle = textStyle,
        )
    }

    fun scoreQualifier(qualifier: String, profile: DevicePreviewProfile): Int {
        val normalized = qualifier.lowercase(Locale.US).trim()
        if (normalized.isEmpty() || normalized == "default") {
            return 100
        }
        val tokens = normalized.split('-')
        var score = 100

        // 1. Locale scoring
        val reqLocale = profile.localeTag.lowercase(Locale.US)
        val localeToken = tokens.firstOrNull { isLanguageToken(it) }
        if (localeToken != null) {
            if (reqLocale != "default" && (localeToken == reqLocale || reqLocale.startsWith("$localeToken-"))) {
                score += 250
            } else {
                // Explicit non-matching language must lose to default unless no default exists
                score -= 300
            }
        } else if (reqLocale != "default") {
            score += 40
        }

        // 2. Orientation scoring
        val orientToken = tokens.firstOrNull { it == "port" || it == "land" }
        if (orientToken != null) {
            score += if (orientToken == profile.orientation.qualifierName) 120 else -200
        }

        // 3. Density scoring
        val densityToken = tokens.firstOrNull { it in DENSITY_DPI_MAP.keys }
        if (densityToken != null) {
            val targetDpi = profile.densityBucket.dpi
            val tokenDpi = DENSITY_DPI_MAP[densityToken] ?: 160
            score += when {
                densityToken == "anydpi" -> 95
                tokenDpi == targetDpi -> 90
                densityToken == "nodpi" -> 35
                else -> {
                    val diff = abs(tokenDpi - targetDpi)
                    (70 - (diff / 16)).coerceAtLeast(10)
                }
            }
        }

        // 4. API version check
        val vToken = tokens.firstOrNull { it.startsWith("v") && it.drop(1).all(Char::isDigit) }
        if (vToken != null) {
            val minSdk = vToken.drop(1).toIntOrNull() ?: 0
            score += if (minSdk <= profile.apiLevelProfile.apiLevel) {
                20 + minSdk
            } else {
                -250
            }
        }

        return score
    }

    companion object {
        private const val MAX_REFERENCE_DEPTH = 8

        private val DENSITY_DPI_MAP = mapOf(
            "ldpi" to 120,
            "mdpi" to 160,
            "tvdpi" to 213,
            "hdpi" to 240,
            "xhdpi" to 320,
            "xxhdpi" to 480,
            "xxxhdpi" to 640,
            "nodpi" to 0,
            "anydpi" to 640,
        )

        fun normalizeHexId(raw: String): String {
            val clean = raw.trim().removePrefix("@").lowercase(Locale.US)
            return if (clean.startsWith("0x")) {
                "0x" + clean.removePrefix("0x").padStart(8, '0')
            } else {
                clean
            }
        }

        fun normalizeResourceFolderType(type: String): String {
            val lower = type.lowercase(Locale.US)
            return when {
                lower.startsWith("drawable") -> "drawable"
                lower.startsWith("mipmap") -> "mipmap"
                lower.startsWith("layout") -> "layout"
                lower.startsWith("values") -> "values"
                lower.startsWith("menu") -> "menu"
                lower.startsWith("color") -> "color"
                else -> lower
            }
        }

        fun extractLocaleToken(qualifier: String): String? {
            if (qualifier.isBlank() || qualifier == "default") return null
            val tokens = qualifier.lowercase(Locale.US).split('-')
            val lang = tokens.firstOrNull { isLanguageToken(it) } ?: return null
            val idx = tokens.indexOf(lang)
            val next = tokens.getOrNull(idx + 1)
            return if (next != null && next.length == 3 && next.startsWith("r")) {
                "$lang-${next.drop(1).uppercase(Locale.US)}"
            } else {
                lang
            }
        }

        private fun isLanguageToken(token: String): Boolean =
            token.length == 2 && token[0] in 'a'..'z' && token[1] in 'a'..'z'

        fun parseColorLiteral(raw: String): Long? {
            val s = raw.trim()
            if (!s.startsWith("#")) return null
            val hex = s.substring(1)
            return when (hex.length) {
                3 -> {
                    val r = hex[0].digitToIntOrNull(16) ?: return null
                    val g = hex[1].digitToIntOrNull(16) ?: return null
                    val b = hex[2].digitToIntOrNull(16) ?: return null
                    (0xFFL shl 24) or ((r * 17L) shl 16) or ((g * 17L) shl 8) or (b * 17L)
                }
                4 -> {
                    val a = hex[0].digitToIntOrNull(16) ?: return null
                    val r = hex[1].digitToIntOrNull(16) ?: return null
                    val g = hex[2].digitToIntOrNull(16) ?: return null
                    val b = hex[3].digitToIntOrNull(16) ?: return null
                    ((a * 17L) shl 24) or ((r * 17L) shl 16) or ((g * 17L) shl 8) or (b * 17L)
                }
                6 -> {
                    val rgb = hex.toLongOrNull(16) ?: return null
                    0xFF000000L or rgb
                }
                8 -> hex.toLongOrNull(16)
                else -> null
            }
        }

        fun parseDimension(raw: String): Pair<Float?, Float?>? {
            val s = raw.trim().lowercase(Locale.US)
            return when {
                s.endsWith("dp") -> s.removeSuffix("dp").toFloatOrNull()?.let { it to null }
                s.endsWith("dip") -> s.removeSuffix("dip").toFloatOrNull()?.let { it to null }
                s.endsWith("sp") -> s.removeSuffix("sp").toFloatOrNull()?.let { null to it }
                s.endsWith("px") -> s.removeSuffix("px").toFloatOrNull()?.let { (it / 2f) to null }
                else -> null
            }
        }

        private fun parseFrameworkColor(inner: String): Long? = when (inner.lowercase(Locale.US)) {
            "color/white" -> 0xFFFFFFFFL
            "color/black" -> 0xFF000000L
            "color/transparent" -> 0x00000000L
            "color/darker_gray" -> 0xFFAAAAAAAL
            "color/holo_blue_light", "color/holo_blue_bright" -> 0xFF33B5E5L
            "color/holo_green_light" -> 0xFF99CC00L
            "color/holo_red_light" -> 0xFFFF4444L
            else -> null
        }
    }
}
