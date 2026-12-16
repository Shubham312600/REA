package com.example.decompiler

import com.example.core.model.ProjectId
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale

data class DecodedResourceTableResult(
    val entries: List<DecodedResourceEntry>,
    val resourceIdToName: Map<Int, String>,
    val diagnostics: List<DecompilerDiagnostic>,
)

/**
 * Pure-Kotlin bounds-checked Android resources.arsc decoder.
 * Decodes strings, colors, dimensions, booleans, integers, floats, references,
 * styles/themes, arrays, and preserves unknown/unsupported resource entries with their raw IDs.
 */
object ResourceTableDecoder {

    private const val RES_STRING_POOL_TYPE = 0x0001
    private const val RES_TABLE_TYPE = 0x0002
    private const val RES_TABLE_PACKAGE_TYPE = 0x0200
    private const val RES_TABLE_TYPE_TYPE = 0x0201
    private const val RES_TABLE_TYPE_SPEC_TYPE = 0x0202

    private const val FLAG_COMPLEX = 0x0001

    // Res_value data types
    private const val TYPE_NULL = 0x00
    private const val TYPE_REFERENCE = 0x01
    private const val TYPE_ATTRIBUTE = 0x02
    private const val TYPE_STRING = 0x03
    private const val TYPE_FLOAT = 0x04
    private const val TYPE_DIMENSION = 0x05
    private const val TYPE_FRACTION = 0x06
    private const val TYPE_INT_DEC = 0x10
    private const val TYPE_INT_HEX = 0x11
    private const val TYPE_INT_BOOLEAN = 0x12
    private const val TYPE_INT_COLOR_ARGB8 = 0x1c
    private const val TYPE_INT_COLOR_RGB8 = 0x1d
    private const val TYPE_INT_COLOR_ARGB4 = 0x1e
    private const val TYPE_INT_COLOR_RGB4 = 0x1f

    fun decode(
        projectId: ProjectId,
        jobId: String,
        bytes: ByteArray,
        sourceRelativePath: String,
        limits: DecompilerLimits,
    ): DecodedResourceTableResult {
        val diagnostics = mutableListOf<DecompilerDiagnostic>()
        val entries = mutableListOf<DecodedResourceEntry>()
        val idToName = LinkedHashMap<Int, String>()

        if (bytes.size < 12) {
            diagnostics += DecompilerDiagnostic(
                code = "ARSC_TOO_SMALL",
                severity = DecompilerDiagnosticSeverity.ERROR,
                stage = "resource_decode",
                message = "resources.arsc is too small (${bytes.size} bytes) to contain a valid table header.",
                resourcePath = "resources.arsc",
            )
            return DecodedResourceTableResult(entries, idToName, diagnostics)
        }
        if (bytes.size.toLong() > limits.maxResourceFileSizeBytes) {
            diagnostics += DecompilerDiagnostic(
                code = "ARSC_LIMIT_EXCEEDED",
                severity = DecompilerDiagnosticSeverity.WARNING,
                stage = "resource_decode",
                message = "resources.arsc (${bytes.size} bytes) exceeds configured resource size cap (${limits.maxResourceFileSizeBytes} bytes).",
                resourcePath = "resources.arsc",
            )
            return DecodedResourceTableResult(entries, idToName, diagnostics)
        }

        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val rootType = buf.getShort(0).toInt() and 0xFFFF
        val rootHeaderSize = buf.getShort(2).toInt() and 0xFFFF
        val rootSize = buf.getInt(4).coerceAtMost(bytes.size)

        if (rootType != RES_TABLE_TYPE || rootHeaderSize < 12 || rootHeaderSize > bytes.size) {
            diagnostics += DecompilerDiagnostic(
                code = "ARSC_INVALID_HEADER",
                severity = DecompilerDiagnosticSeverity.ERROR,
                stage = "resource_decode",
                message = "resources.arsc has invalid root chunk type 0x${rootType.toString(16)}.",
                resourcePath = "resources.arsc",
            )
            return DecodedResourceTableResult(entries, idToName, diagnostics)
        }

        var globalStrings: List<String> = emptyList()
        var pos = rootHeaderSize

        while (pos + 8 <= rootSize) {
            val chunkType = buf.getShort(pos).toInt() and 0xFFFF
            val chunkHeaderSize = buf.getShort(pos + 2).toInt() and 0xFFFF
            val chunkSize = buf.getInt(pos + 4)
            if (chunkSize < 8 || pos + chunkSize > bytes.size) {
                diagnostics += DecompilerDiagnostic(
                    code = "ARSC_TRUNCATED_CHUNK",
                    severity = DecompilerDiagnosticSeverity.WARNING,
                    stage = "resource_decode",
                    message = "Truncated ARSC chunk 0x${chunkType.toString(16)} at offset $pos.",
                    resourcePath = "resources.arsc",
                )
                break
            }

            when (chunkType) {
                RES_STRING_POOL_TYPE -> {
                    globalStrings = parseStringPool(bytes, buf, pos, chunkSize)
                }

                RES_TABLE_PACKAGE_TYPE -> {
                    decodePackageChunk(
                        projectId = projectId,
                        jobId = jobId,
                        bytes = bytes,
                        buf = buf,
                        pkgStart = pos,
                        pkgHeaderSize = chunkHeaderSize,
                        pkgSize = chunkSize,
                        globalStrings = globalStrings,
                        sourceRelativePath = sourceRelativePath,
                        limits = limits,
                        entries = entries,
                        idToName = idToName,
                        diagnostics = diagnostics,
                    )
                }
            }
            pos += chunkSize
        }

        return DecodedResourceTableResult(
            entries = entries,
            resourceIdToName = idToName,
            diagnostics = diagnostics,
        )
    }

    private fun decodePackageChunk(
        projectId: ProjectId,
        jobId: String,
        bytes: ByteArray,
        buf: ByteBuffer,
        pkgStart: Int,
        pkgHeaderSize: Int,
        pkgSize: Int,
        globalStrings: List<String>,
        sourceRelativePath: String,
        limits: DecompilerLimits,
        entries: MutableList<DecodedResourceEntry>,
        idToName: MutableMap<Int, String>,
        diagnostics: MutableList<DecompilerDiagnostic>,
    ) {
        if (pkgHeaderSize < 284 || pkgStart + pkgHeaderSize > bytes.size) {
            diagnostics += DecompilerDiagnostic(
                code = "ARSC_INVALID_PACKAGE_HEADER",
                severity = DecompilerDiagnosticSeverity.WARNING,
                stage = "resource_decode",
                message = "Package chunk header at $pkgStart is smaller than expected ($pkgHeaderSize bytes).",
                resourcePath = "resources.arsc",
            )
            return
        }

        val packageId = buf.getInt(pkgStart + 8) and 0xFF
        val packageName = readUtf16FixedString(bytes, pkgStart + 12, 256).ifBlank { "pkg_0x${packageId.toString(16)}" }
        val typeStringsRel = buf.getInt(pkgStart + 268)
        val keyStringsRel = buf.getInt(pkgStart + 276)

        val typeStrings = if (typeStringsRel > 0 && pkgStart + typeStringsRel + 8 <= pkgStart + pkgSize) {
            val tSize = buf.getInt(pkgStart + typeStringsRel + 4)
            parseStringPool(bytes, buf, pkgStart + typeStringsRel, tSize)
        } else {
            emptyList()
        }
        val keyStrings = if (keyStringsRel > 0 && pkgStart + keyStringsRel + 8 <= pkgStart + pkgSize) {
            val kSize = buf.getInt(pkgStart + keyStringsRel + 4)
            parseStringPool(bytes, buf, pkgStart + keyStringsRel, kSize)
        } else {
            emptyList()
        }

        var pos = pkgStart + pkgHeaderSize
        val pkgEnd = (pkgStart + pkgSize).coerceAtMost(bytes.size)
        var typeIndexCounter = 0

        while (pos + 8 <= pkgEnd) {
            val cType = buf.getShort(pos).toInt() and 0xFFFF
            val cHeaderSize = buf.getShort(pos + 2).toInt() and 0xFFFF
            val cSize = buf.getInt(pos + 4)
            if (cSize < 8 || pos + cSize > pkgEnd) break

            if (cType == RES_TABLE_TYPE_TYPE && cHeaderSize >= 20) {
                val typeId = buf.get(pos + 8).toInt() and 0xFF
                val entryCount = buf.getInt(pos + 12).coerceIn(0, limits.maxResourceEntries)
                val entriesStart = buf.getInt(pos + 16)
                val typeName = typeStrings.getOrNull(typeId - 1) ?: "type_0x${typeId.toString(16)}"
                val configQualifier = parseResTableConfigQualifier(
                    buf = buf,
                    configStart = pos + 20,
                    maxConfigBytes = (cHeaderSize - 20).coerceAtLeast(0),
                )
                val offsetsBase = pos + cHeaderSize

                for (entryIdx in 0 until entryCount) {
                    if (entries.size >= limits.maxResourceEntries) {
                        diagnostics += DecompilerDiagnostic(
                            code = "LIMIT_RESOURCE_ENTRIES",
                            severity = DecompilerDiagnosticSeverity.WARNING,
                            stage = "resource_decode",
                            message = "Resource entry limit (${limits.maxResourceEntries}) reached; remaining entries skipped.",
                            resourcePath = "resources.arsc",
                        )
                        return
                    }
                    if (offsetsBase + (entryIdx + 1) * 4 > pos + cSize) break
                    val relOff = buf.getInt(offsetsBase + entryIdx * 4)
                    if (relOff == -1) continue // NO_ENTRY

                    val entryPos = pos + entriesStart + relOff
                    if (entryPos < pos || entryPos + 8 > pos + cSize) continue

                    val entrySize = buf.getShort(entryPos).toInt() and 0xFFFF
                    val entryFlags = buf.getShort(entryPos + 2).toInt() and 0xFFFF
                    val keyIdx = buf.getInt(entryPos + 4)
                    val entryName = keyStrings.getOrNull(keyIdx) ?: "entry_$entryIdx"
                    val resId = (packageId shl 24) or (typeId shl 16) or (entryIdx and 0xFFFF)
                    val resIdHex = "0x${resId.toUInt().toString(16).padStart(8, '0')}"
                    idToName[resId] = "@$typeName/$entryName"

                    val isComplex = (entryFlags and FLAG_COMPLEX) != 0
                    val entryWarnings = mutableListOf<String>()
                    val decoded = if (isComplex) {
                        decodeComplexEntry(
                            buf = buf,
                            entryPos = entryPos,
                            entrySize = entrySize,
                            chunkEnd = pos + cSize,
                            typeName = typeName,
                            globalStrings = globalStrings,
                        )
                    } else {
                        decodeSimpleValue(
                            buf = buf,
                            valuePos = entryPos + entrySize,
                            chunkEnd = pos + cSize,
                            typeName = typeName,
                            globalStrings = globalStrings,
                            warnings = entryWarnings,
                        )
                    }

                    entries += DecodedResourceEntry(
                        entryId = "${jobId}_res_${typeIndexCounter++}_$resIdHex",
                        projectId = projectId,
                        jobId = jobId,
                        resourceIdHex = resIdHex,
                        packageName = packageName,
                        typeName = typeName,
                        entryName = entryName,
                        resourceCategory = decoded.category,
                        configQualifier = configQualifier,
                        valuePreview = decoded.preview,
                        rawValueType = decoded.rawTypeLabel,
                        isUnknownOrUnsupported = decoded.isUnknown,
                        sourceRelativePath = sourceRelativePath,
                        warnings = entryWarnings,
                    )
                }
            }
            pos += cSize
        }
    }

    internal data class DecodedValueResult(
        val category: DecodedResourceType,
        val preview: String,
        val rawTypeLabel: String,
        val isUnknown: Boolean,
    )

    private fun decodeSimpleValue(
        buf: ByteBuffer,
        valuePos: Int,
        chunkEnd: Int,
        typeName: String,
        globalStrings: List<String>,
        warnings: MutableList<String>,
    ): DecodedValueResult {
        if (valuePos + 8 > chunkEnd) {
            warnings += "Resource value truncated."
            return DecodedValueResult(DecodedResourceType.UNKNOWN, "<truncated>", "TRUNCATED", true)
        }
        val dataType = buf.get(valuePos + 3).toInt() and 0xFF
        val data = buf.getInt(valuePos + 4)
        return formatResValue(dataType, data, typeName, globalStrings, warnings)
    }

    private fun decodeComplexEntry(
        buf: ByteBuffer,
        entryPos: Int,
        entrySize: Int,
        chunkEnd: Int,
        typeName: String,
        globalStrings: List<String>,
    ): DecodedValueResult {
        if (entryPos + 16 > chunkEnd) {
            return DecodedValueResult(DecodedResourceType.UNKNOWN, "<truncated complex entry>", "COMPLEX_TRUNCATED", true)
        }
        val parentIdent = buf.getInt(entryPos + 8)
        val count = buf.getInt(entryPos + 12).coerceIn(0, 64)
        val items = mutableListOf<String>()
        var itemPos = entryPos + entrySize.coerceAtLeast(16)
        for (i in 0 until count) {
            if (itemPos + 12 > chunkEnd) break
            val nameId = buf.getInt(itemPos)
            val dataType = buf.get(itemPos + 7).toInt() and 0xFF
            val data = buf.getInt(itemPos + 8)
            val valStr = formatResValue(dataType, data, typeName, globalStrings, mutableListOf()).preview
            items += "0x${nameId.toUInt().toString(16)}=$valStr"
            itemPos += 12
        }
        val category = when {
            typeName.contains("style", ignoreCase = true) && items.any { it.contains("Theme", ignoreCase = true) } -> DecodedResourceType.THEME
            typeName.contains("style", ignoreCase = true) -> DecodedResourceType.STYLE
            typeName.contains("array", ignoreCase = true) || typeName.contains("plurals", ignoreCase = true) -> DecodedResourceType.ARRAY
            else -> DecodedResourceType.STYLE
        }
        val parentPart = if (parentIdent != 0) "parent=0x${parentIdent.toUInt().toString(16)}; " else ""
        val preview = "$parentPart${items.take(4).joinToString(", ")}" + if (count > 4) " (+${count - 4} more)" else ""
        return DecodedValueResult(
            category = category,
            preview = preview.ifBlank { "<empty complex resource>" },
            rawTypeLabel = "COMPLEX($count items)",
            isUnknown = false,
        )
    }

    internal fun formatResValue(
        dataType: Int,
        data: Int,
        typeName: String,
        globalStrings: List<String>,
        warnings: MutableList<String>,
        idLookup: Map<Int, String> = emptyMap(),
    ): DecodedValueResult {
        return when (dataType) {
            TYPE_STRING -> {
                val str = globalStrings.getOrNull(data) ?: "<str#$data>"
                DecodedValueResult(DecodedResourceType.STRING, str, "TYPE_STRING", false)
            }
            TYPE_INT_COLOR_ARGB8, TYPE_INT_COLOR_RGB8, TYPE_INT_COLOR_ARGB4, TYPE_INT_COLOR_RGB4 -> {
                val hex = "#${data.toUInt().toString(16).uppercase(Locale.US).padStart(8, '0')}"
                DecodedValueResult(DecodedResourceType.COLOR, hex, "TYPE_COLOR(0x${dataType.toString(16)})", false)
            }
            TYPE_DIMENSION -> {
                val formatted = formatComplexDimension(data)
                DecodedValueResult(DecodedResourceType.DIMENSION, formatted, "TYPE_DIMENSION", false)
            }
            TYPE_FRACTION -> {
                val pct = decodeComplexFloat(data) * 100f
                DecodedValueResult(DecodedResourceType.DIMENSION, String.format(Locale.US, "%.2f%%", pct), "TYPE_FRACTION", false)
            }
            TYPE_INT_BOOLEAN -> {
                DecodedValueResult(DecodedResourceType.BOOLEAN, if (data != 0) "true" else "false", "TYPE_BOOLEAN", false)
            }
            TYPE_INT_DEC -> {
                DecodedValueResult(DecodedResourceType.INTEGER, data.toString(), "TYPE_INT_DEC", false)
            }
            TYPE_INT_HEX -> {
                DecodedValueResult(DecodedResourceType.INTEGER, "0x${data.toUInt().toString(16)}", "TYPE_INT_HEX", false)
            }
            TYPE_FLOAT -> {
                DecodedValueResult(DecodedResourceType.FLOAT, java.lang.Float.intBitsToFloat(data).toString(), "TYPE_FLOAT", false)
            }
            TYPE_REFERENCE -> {
                val resolved = idLookup[data] ?: "@0x${data.toUInt().toString(16).padStart(8, '0')}"
                DecodedValueResult(DecodedResourceType.REFERENCE, resolved, "TYPE_REFERENCE", false)
            }
            TYPE_ATTRIBUTE -> {
                val resolved = idLookup[data]?.replaceFirst("@", "?") ?: "?0x${data.toUInt().toString(16).padStart(8, '0')}"
                DecodedValueResult(DecodedResourceType.REFERENCE, resolved, "TYPE_ATTRIBUTE", false)
            }
            TYPE_NULL -> {
                DecodedValueResult(DecodedResourceType.UNKNOWN, "@null", "TYPE_NULL", false)
            }
            else -> {
                warnings += "Unsupported resource value type 0x${dataType.toString(16)} preserved with raw payload."
                DecodedValueResult(
                    category = DecodedResourceType.UNKNOWN,
                    preview = "raw(type=0x${dataType.toString(16)}, data=0x${data.toUInt().toString(16)})",
                    rawTypeLabel = "UNKNOWN_0x${dataType.toString(16)}",
                    isUnknown = true,
                )
            }
        }
    }

    internal fun parseStringPool(
        bytes: ByteArray,
        buf: ByteBuffer,
        chunkStart: Int,
        chunkSize: Int,
    ): List<String> {
        if (chunkStart + 28 > bytes.size || chunkSize < 28) return emptyList()
        val stringCount = buf.getInt(chunkStart + 8).coerceIn(0, 200_000)
        val flags = buf.getInt(chunkStart + 16)
        val stringsStart = buf.getInt(chunkStart + 20)
        val isUtf8 = (flags and (1 shl 8)) != 0
        val offsetsStart = chunkStart + 28
        val dataBase = chunkStart + stringsStart
        val chunkEnd = (chunkStart + chunkSize).coerceAtMost(bytes.size)
        if (offsetsStart + stringCount.toLong() * 4L > chunkEnd.toLong()) return emptyList()

        return List(stringCount) { i ->
            val rel = buf.getInt(offsetsStart + i * 4)
            val sPos = dataBase + rel
            if (sPos < dataBase || sPos >= chunkEnd) {
                ""
            } else if (isUtf8) {
                readUtf8PoolString(bytes, sPos, chunkEnd)
            } else {
                readUtf16PoolString(bytes, sPos, chunkEnd)
            }
        }
    }

    private fun readUtf8PoolString(bytes: ByteArray, start: Int, limit: Int): String {
        var pos = start
        if (pos >= limit) return ""
        // skip utf16 char len
        val cLen = bytes[pos++].toInt() and 0xFF
        if ((cLen and 0x80) != 0 && pos < limit) pos++
        if (pos >= limit) return ""
        var byteLen = bytes[pos++].toInt() and 0xFF
        if ((byteLen and 0x80) != 0 && pos < limit) {
            byteLen = ((byteLen and 0x7F) shl 8) or (bytes[pos++].toInt() and 0xFF)
        }
        val safeLen = byteLen.coerceIn(0, (limit - pos).coerceAtLeast(0))
        return String(bytes, pos, safeLen, Charsets.UTF_8)
    }

    private fun readUtf16PoolString(bytes: ByteArray, start: Int, limit: Int): String {
        if (start + 2 > limit) return ""
        var pos = start
        var charLen = (bytes[pos].toInt() and 0xFF) or ((bytes[pos + 1].toInt() and 0xFF) shl 8)
        pos += 2
        if ((charLen and 0x8000) != 0 && pos + 2 <= limit) {
            val lo = (bytes[pos].toInt() and 0xFF) or ((bytes[pos + 1].toInt() and 0xFF) shl 8)
            charLen = ((charLen and 0x7FFF) shl 16) or lo
            pos += 2
        }
        val byteLen = (charLen * 2).coerceIn(0, (limit - pos).coerceAtLeast(0))
        return String(bytes, pos, byteLen, Charsets.UTF_16LE)
    }

    private fun readUtf16FixedString(bytes: ByteArray, start: Int, byteLen: Int): String {
        val safeEnd = (start + byteLen).coerceAtMost(bytes.size)
        val sb = StringBuilder()
        var pos = start
        while (pos + 1 < safeEnd) {
            val ch = (bytes[pos].toInt() and 0xFF) or ((bytes[pos + 1].toInt() and 0xFF) shl 8)
            if (ch == 0) break
            sb.append(ch.toChar())
            pos += 2
        }
        return sb.toString()
    }

    private fun formatComplexDimension(data: Int): String {
        val value = decodeComplexFloat(data)
        val unit = when (data and 0x0F) {
            0 -> "px"
            1 -> "dp"
            2 -> "sp"
            3 -> "pt"
            4 -> "in"
            5 -> "mm"
            else -> "u${data and 0x0F}"
        }
        return if (value % 1f == 0f) "${value.toInt()}$unit" else String.format(Locale.US, "%.2f%s", value, unit)
    }

    private fun decodeComplexFloat(complex: Int): Float {
        val mantissa = (complex and 0xFFFFFF00.toInt()).toFloat()
        val radix = (complex ushr 4) and 0x03
        val mult = when (radix) {
            0 -> 1.0f / (1 shl 8)
            1 -> 1.0f / (1 shl 15)
            2 -> 1.0f / (1 shl 23)
            else -> 1.0f / (1 shl 31)
        }
        return mantissa * mult
    }

    internal fun parseResTableConfigQualifier(
        buf: ByteBuffer,
        configStart: Int,
        maxConfigBytes: Int,
    ): String {
        if (maxConfigBytes < 8 || configStart + 8 > buf.limit()) return "default"
        val configSize = buf.getInt(configStart).coerceAtMost(maxConfigBytes)
        if (configSize < 12) return "default"

        val parts = mutableListOf<String>()
        // Locale bytes at +8..+11 inside ResTable_config (language[2], country[2])
        if (configSize >= 12 && configStart + 12 <= buf.limit()) {
            val lang0 = buf.get(configStart + 8).toInt() and 0xFF
            val lang1 = buf.get(configStart + 9).toInt() and 0xFF
            val reg0 = buf.get(configStart + 10).toInt() and 0xFF
            val reg1 = buf.get(configStart + 11).toInt() and 0xFF
            val lang = if (lang0 in 0x61..0x7A && lang1 in 0x61..0x7A) {
                "${lang0.toChar()}${lang1.toChar()}"
            } else {
                ""
            }
            val region = if (reg0 in 0x41..0x5A && reg1 in 0x41..0x5A) {
                "r${reg0.toChar()}${reg1.toChar()}"
            } else {
                ""
            }
            if (lang.isNotEmpty()) {
                parts += if (region.isNotEmpty()) "$lang-$region" else lang
            }
        }

        // ScreenType at +12..+15: orientation(1), touchscreen(1), density(2)
        if (configSize >= 16 && configStart + 16 <= buf.limit()) {
            val orientation = buf.get(configStart + 12).toInt() and 0xFF
            when (orientation) {
                1 -> parts += "port"
                2 -> parts += "land"
            }
            val density = buf.getShort(configStart + 14).toInt() and 0xFFFF
            when (density) {
                120 -> parts += "ldpi"
                160 -> parts += "mdpi"
                213 -> parts += "tvdpi"
                240 -> parts += "hdpi"
                320 -> parts += "xhdpi"
                480 -> parts += "xxhdpi"
                640 -> parts += "xxxhdpi"
                0xFFFE -> parts += "anydpi"
                0xFFFF -> parts += "nodpi"
                else -> if (density in 1..1000) parts += "${density}dpi"
            }
        }

        // Version at +24..+27: sdkVersion(2), minorVersion(2)
        if (configSize >= 26 && configStart + 26 <= buf.limit()) {
            val sdkVersion = buf.getShort(configStart + 24).toInt() and 0xFFFF
            if (sdkVersion > 0) parts += "v$sdkVersion"
        }

        return if (parts.isEmpty()) "default" else parts.joinToString("-")
    }
}
