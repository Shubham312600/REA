package com.example.apk

import com.example.core.common.AppError
import com.example.core.common.AppResult
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Pure-Kotlin, zero-dependency parser for Android Binary XML (AXML / ResChunk) manifests
 * and basic resources.arsc string lookup for application labels.
 *
 * Operates strictly on bounded byte arrays without invoking Android's PackageManager
 * installation/archive APIs, guaranteeing identical behavior across Android API levels and JVM tests.
 */
object BinaryManifestParser {

    private const val RES_STRING_POOL_TYPE = 0x0001
    private const val RES_TABLE_TYPE = 0x0002
    private const val RES_XML_TYPE = 0x0003
    private const val RES_XML_RESOURCE_MAP_TYPE = 0x0180
    private const val RES_XML_START_ELEMENT_TYPE = 0x0102
    private const val RES_TABLE_PACKAGE_TYPE = 0x0200
    private const val RES_TABLE_TYPE_TYPE = 0x0201

    private const val FLAG_UTF8 = 1 shl 8

    private const val TYPE_REFERENCE = 0x01
    private const val TYPE_STRING = 0x03
    private const val TYPE_INT_DEC = 0x10
    private const val TYPE_INT_HEX = 0x11
    private const val TYPE_INT_BOOLEAN = 0x12

    // Standard Android framework attribute resource IDs
    private const val ATTR_LABEL = 0x01010001
    private const val ATTR_MIN_SDK_VERSION = 0x0101020c
    private const val ATTR_VERSION_CODE = 0x0101021b
    private const val ATTR_VERSION_NAME = 0x0101021c
    private const val ATTR_TARGET_SDK_VERSION = 0x01010270
    private const val ATTR_IS_SPLIT_REQUIRED = 0x01010549
    private const val ATTR_VERSION_CODE_MAJOR = 0x01010576

    fun parse(
        manifestBytes: ByteArray,
        resourcesArscBytes: ByteArray? = null,
    ): AppResult<ExtractedManifestMetadata> {
        if (manifestBytes.size < 8) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml is too small or truncated.",
                    technicalDetail = "manifest_bytes_size=${manifestBytes.size}",
                ),
            )
        }

        val buffer = ByteBuffer.wrap(manifestBytes).order(ByteOrder.LITTLE_ENDIAN)
        val rootType = buffer.getShort(0).toInt() and 0xFFFF
        val rootHeaderSize = buffer.getShort(2).toInt() and 0xFFFF
        val rootChunkSize = buffer.getInt(4)

        if (rootType != RES_XML_TYPE) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml is not a valid Android binary XML document.",
                    technicalDetail = "unexpected_root_chunk_type=0x${rootType.toString(16)}",
                ),
            )
        }
        if (rootHeaderSize < 8 || rootChunkSize < rootHeaderSize || rootChunkSize > manifestBytes.size) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml has a corrupt binary chunk header.",
                    technicalDetail = "headerSize=$rootHeaderSize, chunkSize=$rootChunkSize, actual=${manifestBytes.size}",
                ),
            )
        }

        var strings: List<String> = emptyList()
        var resourceIds: IntArray = IntArray(0)

        var packageName: String? = null
        var versionName: String? = null
        var versionCodeLow: Int? = null
        var versionCodeMajor: Int? = null
        var minSdkVersion: Int? = null
        var targetSdkVersion: Int? = null
        var appLabel: String? = null
        var appLabelResId: Int? = null
        var splitName: String? = null
        var isSplitRequired = false
        var foundManifestTag = false

        var offset = rootHeaderSize
        while (offset + 8 <= rootChunkSize) {
            val chunkType = buffer.getShort(offset).toInt() and 0xFFFF
            val headerSize = buffer.getShort(offset + 2).toInt() and 0xFFFF
            val chunkSize = buffer.getInt(offset + 4)

            if (headerSize < 8 || chunkSize < headerSize || offset + chunkSize > rootChunkSize) {
                return AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "AndroidManifest.xml contains a truncated or malformed binary chunk.",
                        technicalDetail = "offset=$offset, chunkType=0x${chunkType.toString(16)}, chunkSize=$chunkSize",
                    ),
                )
            }

            when (chunkType) {
                RES_STRING_POOL_TYPE -> {
                    val parsedPool = parseStringPool(manifestBytes, offset, headerSize, chunkSize)
                    if (parsedPool is AppResult.Failure) return parsedPool
                    strings = (parsedPool as AppResult.Success).value
                }

                RES_XML_RESOURCE_MAP_TYPE -> {
                    val payloadBytes = chunkSize - headerSize
                    val count = payloadBytes / 4
                    resourceIds = IntArray(count) { i ->
                        buffer.getInt(offset + headerSize + (i * 4))
                    }
                }

                RES_XML_START_ELEMENT_TYPE -> {
                    if (offset + headerSize + 20 > offset + chunkSize) {
                        return AppResult.Failure(
                            AppError.InvalidInput(
                                userMessage = "AndroidManifest.xml contains an invalid XML start element.",
                                technicalDetail = "start_element_truncated_at=$offset",
                            ),
                        )
                    }
                    val extOffset = offset + headerSize
                    val nameIdx = buffer.getInt(extOffset + 4)
                    val attrStart = buffer.getShort(extOffset + 8).toInt() and 0xFFFF
                    val attrSize = buffer.getShort(extOffset + 10).toInt() and 0xFFFF
                    val attrCount = buffer.getShort(extOffset + 12).toInt() and 0xFFFF

                    val tagName = strings.getOrNull(nameIdx)
                    if (tagName == "manifest") {
                        foundManifestTag = true
                    }

                    val effectiveAttrSize = if (attrSize >= 20) attrSize else 20
                    val attrsBase = extOffset + attrStart

                    for (i in 0 until attrCount) {
                        val attrOffset = attrsBase + (i * effectiveAttrSize)
                        if (attrOffset + 20 > offset + chunkSize) {
                            return AppResult.Failure(
                                AppError.InvalidInput(
                                    userMessage = "AndroidManifest.xml attribute table is truncated.",
                                    technicalDetail = "attr_index=$i, offset=$attrOffset",
                                ),
                            )
                        }
                        val attrNameIdx = buffer.getInt(attrOffset + 4)
                        val rawValueIdx = buffer.getInt(attrOffset + 8)
                        val typedValueType = buffer.get(attrOffset + 15).toInt() and 0xFF
                        val typedValueData = buffer.getInt(attrOffset + 16)

                        val attrName = strings.getOrNull(attrNameIdx)
                        val attrResId = if (attrNameIdx in resourceIds.indices) resourceIds[attrNameIdx] else 0

                        fun readStringAttr(): String? = when {
                            typedValueType == TYPE_STRING -> strings.getOrNull(typedValueData)
                            rawValueIdx >= 0 -> strings.getOrNull(rawValueIdx)
                            else -> null
                        }

                        fun readIntAttr(): Int? = when (typedValueType) {
                            TYPE_INT_DEC, TYPE_INT_HEX -> typedValueData
                            TYPE_STRING -> strings.getOrNull(typedValueData)?.toIntOrNull()
                            else -> null
                        }

                        fun readBoolAttr(): Boolean? = when (typedValueType) {
                            TYPE_INT_BOOLEAN, TYPE_INT_DEC, TYPE_INT_HEX -> typedValueData != 0
                            TYPE_STRING -> strings.getOrNull(typedValueData)?.toBooleanStrictOrNull()
                            else -> null
                        }

                        when (tagName) {
                            "manifest" -> when {
                                attrName == "package" -> packageName = readStringAttr()?.trim()?.takeIf { it.isNotEmpty() }
                                attrName == "split" -> splitName = readStringAttr()?.trim()?.takeIf { it.isNotEmpty() }
                                attrResId == ATTR_VERSION_NAME || attrName == "versionName" -> {
                                    versionName = readStringAttr() ?: readIntAttr()?.toString()
                                }
                                attrResId == ATTR_VERSION_CODE || attrName == "versionCode" -> {
                                    versionCodeLow = readIntAttr()
                                }
                                attrResId == ATTR_VERSION_CODE_MAJOR || attrName == "versionCodeMajor" -> {
                                    versionCodeMajor = readIntAttr()
                                }
                                attrResId == ATTR_IS_SPLIT_REQUIRED || attrName == "isSplitRequired" -> {
                                    isSplitRequired = readBoolAttr() ?: false
                                }
                            }

                            "uses-sdk" -> when {
                                attrResId == ATTR_MIN_SDK_VERSION || attrName == "minSdkVersion" -> {
                                    minSdkVersion = readIntAttr()
                                }
                                attrResId == ATTR_TARGET_SDK_VERSION || attrName == "targetSdkVersion" -> {
                                    targetSdkVersion = readIntAttr()
                                }
                            }

                            "application" -> when {
                                attrResId == ATTR_LABEL || attrName == "label" -> {
                                    if (typedValueType == TYPE_REFERENCE) {
                                        appLabelResId = typedValueData
                                    } else {
                                        appLabel = readStringAttr()?.trim()?.takeIf { it.isNotEmpty() }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            offset += chunkSize
        }

        if (!foundManifestTag) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml does not contain a root <manifest> element.",
                    technicalDetail = "missing_manifest_root_tag",
                ),
            )
        }

        val combinedVersionCode: Long? = versionCodeLow?.let { low ->
            val major = (versionCodeMajor ?: 0).toLong()
            (major shl 32) or (low.toLong() and 0xFFFFFFFFL)
        }

        val resolvedLabel = appLabel ?: appLabelResId?.let { resId ->
            resourcesArscBytes?.let { arsc -> resolveStringResource(arsc, resId) }
        }

        return AppResult.Success(
            ExtractedManifestMetadata(
                packageName = packageName,
                versionName = versionName,
                versionCode = combinedVersionCode,
                minSdkVersion = minSdkVersion,
                targetSdkVersion = targetSdkVersion,
                appLabel = resolvedLabel,
                appLabelResourceId = appLabelResId,
                splitName = splitName,
                isSplitRequired = isSplitRequired,
            ),
        )
    }

    private fun parseStringPool(
        data: ByteArray,
        chunkStart: Int,
        headerSize: Int,
        chunkSize: Int,
    ): AppResult<List<String>> {
        if (headerSize < 28 || chunkStart + 28 > data.size) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Binary XML string pool header is truncated.",
                    technicalDetail = "string_pool_header_size=$headerSize",
                ),
            )
        }

        val buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val stringCount = buf.getInt(chunkStart + 8)
        val flags = buf.getInt(chunkStart + 16)
        val stringsStart = buf.getInt(chunkStart + 20)

        if (stringCount < 0 || stringCount > 500_000) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Binary XML string pool declares an excessive string count.",
                    technicalDetail = "stringCount=$stringCount",
                ),
            )
        }

        val isUtf8 = (flags and FLAG_UTF8) != 0
        val offsetsStart = chunkStart + headerSize
        val stringsAbsoluteStart = chunkStart + stringsStart
        val chunkEnd = chunkStart + chunkSize

        if (offsetsStart + (stringCount.toLong() * 4L) > chunkEnd || stringsAbsoluteStart > chunkEnd) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Binary XML string pool offsets exceed chunk bounds.",
                    technicalDetail = "stringCount=$stringCount, stringsStart=$stringsStart, chunkSize=$chunkSize",
                ),
            )
        }

        val result = ArrayList<String>(stringCount)
        for (i in 0 until stringCount) {
            val relOffset = buf.getInt(offsetsStart + (i * 4))
            val strPos = stringsAbsoluteStart + relOffset
            if (relOffset < 0 || strPos >= chunkEnd) {
                result.add("")
                continue
            }
            val decoded = if (isUtf8) {
                decodeUtf8PoolEntry(data, strPos, chunkEnd)
            } else {
                decodeUtf16PoolEntry(data, strPos, chunkEnd)
            }
            result.add(decoded)
        }
        return AppResult.Success(result)
    }

    private fun decodeUtf8PoolEntry(data: ByteArray, start: Int, limit: Int): String {
        var pos = start
        // Skip UTF-16 character length (1 or 2 bytes)
        if (pos >= limit) return ""
        val charLenFirst = data[pos].toInt() and 0xFF
        pos += if ((charLenFirst and 0x80) != 0) 2 else 1
        if (pos >= limit) return ""
        // Read UTF-8 byte length (1 or 2 bytes)
        val byteLenFirst = data[pos].toInt() and 0xFF
        val byteLen = if ((byteLenFirst and 0x80) != 0) {
            if (pos + 1 >= limit) return ""
            val second = data[pos + 1].toInt() and 0xFF
            pos += 2
            ((byteLenFirst and 0x7F) shl 8) or second
        } else {
            pos += 1
            byteLenFirst
        }
        val safeLen = byteLen.coerceAtMost((limit - pos).coerceAtLeast(0))
        return String(data, pos, safeLen, Charsets.UTF_8)
    }

    private fun decodeUtf16PoolEntry(data: ByteArray, start: Int, limit: Int): String {
        var pos = start
        if (pos + 2 > limit) return ""
        val first = (data[pos].toInt() and 0xFF) or ((data[pos + 1].toInt() and 0xFF) shl 8)
        val charLen = if ((first and 0x8000) != 0) {
            if (pos + 4 > limit) return ""
            val second = (data[pos + 2].toInt() and 0xFF) or ((data[pos + 3].toInt() and 0xFF) shl 8)
            pos += 4
            ((first and 0x7FFF) shl 16) or second
        } else {
            pos += 2
            first
        }
        val byteLen = (charLen * 2).coerceAtMost((limit - pos).coerceAtLeast(0))
        return String(data, pos, byteLen, Charsets.UTF_16LE)
    }

    /**
     * Best-effort bounded resolver for a simple @string resource ID inside resources.arsc.
     * Returns null safely if the table is complex, obfuscated, or missing the entry.
     */
    internal fun resolveStringResource(arscBytes: ByteArray, resourceId: Int): String? {
        if (arscBytes.size < 12) return null
        val targetPackageId = (resourceId ushr 24) and 0xFF
        val targetTypeId = (resourceId ushr 16) and 0xFF
        val targetEntryId = resourceId and 0xFFFF

        val buf = ByteBuffer.wrap(arscBytes).order(ByteOrder.LITTLE_ENDIAN)
        val rootType = buf.getShort(0).toInt() and 0xFFFF
        val rootHeaderSize = buf.getShort(2).toInt() and 0xFFFF
        val rootSize = buf.getInt(4)
        if (rootType != RES_TABLE_TYPE || rootHeaderSize < 12 || rootSize > arscBytes.size) return null

        var globalStrings: List<String> = emptyList()
        var offset = rootHeaderSize

        while (offset + 8 <= rootSize) {
            val chunkType = buf.getShort(offset).toInt() and 0xFFFF
            val headerSize = buf.getShort(offset + 2).toInt() and 0xFFFF
            val chunkSize = buf.getInt(offset + 4)
            if (headerSize < 8 || chunkSize < headerSize || offset + chunkSize > rootSize) return null

            when (chunkType) {
                RES_STRING_POOL_TYPE -> {
                    val pool = parseStringPool(arscBytes, offset, headerSize, chunkSize)
                    if (pool is AppResult.Success) {
                        globalStrings = pool.value
                    }
                }

                RES_TABLE_PACKAGE_TYPE -> {
                    if (offset + 12 <= offset + chunkSize) {
                        val pkgId = buf.getInt(offset + 8)
                        if (pkgId == targetPackageId && globalStrings.isNotEmpty()) {
                            val resolved = searchPackageForString(
                                data = arscBytes,
                                buf = buf,
                                pkgStart = offset,
                                pkgHeaderSize = headerSize,
                                pkgSize = chunkSize,
                                targetTypeId = targetTypeId,
                                targetEntryId = targetEntryId,
                                globalStrings = globalStrings,
                            )
                            if (resolved != null) return resolved
                        }
                    }
                }
            }
            offset += chunkSize
        }
        return null
    }

    private fun searchPackageForString(
        data: ByteArray,
        buf: ByteBuffer,
        pkgStart: Int,
        pkgHeaderSize: Int,
        pkgSize: Int,
        targetTypeId: Int,
        targetEntryId: Int,
        globalStrings: List<String>,
    ): String? {
        var childOffset = pkgStart + pkgHeaderSize
        val pkgEnd = pkgStart + pkgSize

        while (childOffset + 8 <= pkgEnd) {
            val chunkType = buf.getShort(childOffset).toInt() and 0xFFFF
            val headerSize = buf.getShort(childOffset + 2).toInt() and 0xFFFF
            val chunkSize = buf.getInt(childOffset + 4)
            if (headerSize < 8 || chunkSize < headerSize || childOffset + chunkSize > pkgEnd) return null

            if (chunkType == RES_TABLE_TYPE_TYPE && headerSize >= 20) {
                val typeId = data[childOffset + 8].toInt() and 0xFF
                val entryCount = buf.getInt(childOffset + 12)
                val entriesStart = buf.getInt(childOffset + 16)
                if (typeId == targetTypeId && targetEntryId in 0 until entryCount) {
                    val indexOffset = childOffset + headerSize + (targetEntryId * 4)
                    if (indexOffset + 4 <= childOffset + chunkSize) {
                        val entryRelOffset = buf.getInt(indexOffset)
                        if (entryRelOffset != -1) {
                            val entryAbsOffset = childOffset + entriesStart + entryRelOffset
                            if (entryAbsOffset + 16 <= childOffset + chunkSize) {
                                val entrySize = buf.getShort(entryAbsOffset).toInt() and 0xFFFF
                                val entryFlags = buf.getShort(entryAbsOffset + 2).toInt() and 0xFFFF
                                val isComplex = (entryFlags and 0x0001) != 0
                                if (!isComplex && entryAbsOffset + entrySize + 8 <= childOffset + chunkSize) {
                                    val valType = data[entryAbsOffset + entrySize + 3].toInt() and 0xFF
                                    val valData = buf.getInt(entryAbsOffset + entrySize + 4)
                                    if (valType == TYPE_STRING) {
                                        return globalStrings.getOrNull(valData)?.trim()?.takeIf { it.isNotEmpty() }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            childOffset += chunkSize
        }
        return null
    }
}
