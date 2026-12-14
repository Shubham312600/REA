package com.example.decompiler

import java.nio.ByteBuffer
import java.nio.ByteOrder

data class BinaryXmlDecodeResult(
    val xmlText: String?,
    val isBinaryXml: Boolean,
    val warnings: List<String> = emptyList(),
    val error: String? = null,
)

/**
 * Pure-Kotlin bounds-checked Android Binary XML (AXML) decoder for res/**/*.xml files.
 * Preserves unknown resource IDs and never modifies the original binary file.
 */
object BinaryXmlDecoder {

    private const val RES_STRING_POOL_TYPE = 0x0001
    private const val RES_XML_TYPE = 0x0003
    private const val RES_XML_START_NAMESPACE = 0x0100
    private const val RES_XML_END_NAMESPACE = 0x0101
    private const val RES_XML_START_ELEMENT = 0x0102
    private const val RES_XML_END_ELEMENT = 0x0103
    private const val RES_XML_CDATA = 0x0104
    private const val RES_XML_RESOURCE_MAP = 0x0180

    fun decode(
        bytes: ByteArray,
        resourceIdLookup: Map<Int, String> = emptyMap(),
        maxDepth: Int = 32,
    ): BinaryXmlDecodeResult {
        if (bytes.size < 8) {
            return BinaryXmlDecodeResult(null, false, error = "XML file is too small (${bytes.size} bytes).")
        }

        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val rootType = buf.getShort(0).toInt() and 0xFFFF
        if (rootType != RES_XML_TYPE) {
            // Check if already plain-text UTF-8 XML
            val textPrefix = String(bytes, 0, minOf(bytes.size, 64), Charsets.UTF_8).trimStart()
            return if (textPrefix.startsWith("<")) {
                BinaryXmlDecodeResult(
                    xmlText = String(bytes, Charsets.UTF_8),
                    isBinaryXml = false,
                )
            } else {
                BinaryXmlDecodeResult(
                    xmlText = null,
                    isBinaryXml = false,
                    error = "File does not have Android Binary XML header (0x0003) or plain XML root.",
                )
            }
        }

        val rootHeaderSize = buf.getShort(2).toInt() and 0xFFFF
        val rootSize = buf.getInt(4).coerceAtMost(bytes.size)
        if (rootHeaderSize < 8 || rootHeaderSize > bytes.size) {
            return BinaryXmlDecodeResult(null, true, error = "Invalid binary XML header size ($rootHeaderSize).")
        }

        var strings: List<String> = emptyList()
        val pendingNamespaces = LinkedHashMap<String, String>() // uri -> prefix
        val activeNamespaces = LinkedHashMap<String, String>() // uri -> prefix
        val warnings = mutableListOf<String>()
        val out = StringBuilder()
        out.appendLine("<?xml version=\"1.0\" encoding=\"utf-8\"?>")
        out.appendLine("<!-- Decoded from Android binary XML by APK Inspector Studio (immutable source preserved) -->")

        var depth = 0
        var pos = rootHeaderSize

        while (pos + 8 <= rootSize) {
            val chunkType = buf.getShort(pos).toInt() and 0xFFFF
            val chunkHeaderSize = buf.getShort(pos + 2).toInt() and 0xFFFF
            val chunkSize = buf.getInt(pos + 4)
            if (chunkSize < 8 || pos + chunkSize > bytes.size) {
                warnings += "Truncated binary XML chunk 0x${chunkType.toString(16)} at offset $pos."
                break
            }

            when (chunkType) {
                RES_STRING_POOL_TYPE -> {
                    strings = ResourceTableDecoder.parseStringPool(bytes, buf, pos, chunkSize)
                }

                RES_XML_START_NAMESPACE -> {
                    if (pos + chunkHeaderSize + 8 <= pos + chunkSize) {
                        val prefixIdx = buf.getInt(pos + chunkHeaderSize)
                        val uriIdx = buf.getInt(pos + chunkHeaderSize + 4)
                        val prefix = strings.getOrNull(prefixIdx).orEmpty()
                        val uri = strings.getOrNull(uriIdx).orEmpty()
                        if (uri.isNotEmpty()) {
                            pendingNamespaces[uri] = prefix
                            activeNamespaces[uri] = prefix
                        }
                    }
                }

                RES_XML_END_NAMESPACE -> {
                    if (pos + chunkHeaderSize + 8 <= pos + chunkSize) {
                        val uriIdx = buf.getInt(pos + chunkHeaderSize + 4)
                        val uri = strings.getOrNull(uriIdx).orEmpty()
                        activeNamespaces.remove(uri)
                    }
                }

                RES_XML_START_ELEMENT -> {
                    if (depth >= maxDepth) {
                        warnings += "XML nesting depth exceeded limit ($maxDepth); remaining elements truncated."
                        break
                    }
                    val extStart = pos + chunkHeaderSize
                    if (extStart + 20 > pos + chunkSize) {
                        warnings += "Truncated START_ELEMENT chunk at offset $pos."
                        break
                    }
                    val nsIdx = buf.getInt(extStart)
                    val nameIdx = buf.getInt(extStart + 4)
                    val attrStart = buf.getShort(extStart + 8).toInt() and 0xFFFF
                    val attrSize = (buf.getShort(extStart + 10).toInt() and 0xFFFF).coerceAtLeast(20)
                    val attrCount = (buf.getShort(extStart + 12).toInt() and 0xFFFF).coerceAtMost(256)

                    val elemName = qualifyName(strings.getOrNull(nsIdx), strings.getOrNull(nameIdx) ?: "unknown", activeNamespaces)
                    val indent = "    ".repeat(depth)
                    out.append(indent).append('<').append(elemName)

                    if (pendingNamespaces.isNotEmpty()) {
                        pendingNamespaces.forEach { (uri, prefix) ->
                            val decl = if (prefix.isEmpty()) "xmlns" else "xmlns:$prefix"
                            out.append(' ').append(decl).append("=\"").append(escapeXml(uri)).append('"')
                        }
                        pendingNamespaces.clear()
                    }

                    var attrPos = extStart + attrStart
                    for (a in 0 until attrCount) {
                        if (attrPos + 20 > pos + chunkSize) break
                        val aNsIdx = buf.getInt(attrPos)
                        val aNameIdx = buf.getInt(attrPos + 4)
                        val rawValIdx = buf.getInt(attrPos + 8)
                        val typedDataType = buf.get(attrPos + 15).toInt() and 0xFF
                        val typedData = buf.getInt(attrPos + 16)

                        val attrName = qualifyName(
                            nsUri = if (aNsIdx >= 0) strings.getOrNull(aNsIdx) else null,
                            localName = strings.getOrNull(aNameIdx) ?: "attr_$a",
                            namespaces = activeNamespaces,
                        )
                        val attrValue = if (rawValIdx >= 0 && rawValIdx < strings.size) {
                            strings[rawValIdx]
                        } else {
                            ResourceTableDecoder.formatResValue(
                                dataType = typedDataType,
                                data = typedData,
                                typeName = "attr",
                                globalStrings = strings,
                                warnings = warnings,
                                idLookup = resourceIdLookup,
                            ).preview
                        }
                        out.append("\n").append(indent).append("    ")
                            .append(attrName).append("=\"").append(escapeXml(attrValue)).append('"')
                        attrPos += attrSize
                    }
                    out.appendLine(">")
                    depth++
                }

                RES_XML_END_ELEMENT -> {
                    depth = (depth - 1).coerceAtLeast(0)
                    val extStart = pos + chunkHeaderSize
                    if (extStart + 8 <= pos + chunkSize) {
                        val nsIdx = buf.getInt(extStart)
                        val nameIdx = buf.getInt(extStart + 4)
                        val elemName = qualifyName(strings.getOrNull(nsIdx), strings.getOrNull(nameIdx) ?: "unknown", activeNamespaces)
                        out.append("    ".repeat(depth)).append("</").append(elemName).appendLine(">")
                    }
                }

                RES_XML_CDATA -> {
                    val extStart = pos + chunkHeaderSize
                    if (extStart + 4 <= pos + chunkSize) {
                        val dataIdx = buf.getInt(extStart)
                        val text = strings.getOrNull(dataIdx).orEmpty()
                        if (text.isNotBlank()) {
                            out.append("    ".repeat(depth)).appendLine(escapeXml(text))
                        }
                    }
                }

                RES_XML_RESOURCE_MAP -> Unit
            }

            pos += chunkSize
        }

        return BinaryXmlDecodeResult(
            xmlText = out.toString(),
            isBinaryXml = true,
            warnings = warnings,
        )
    }

    private fun qualifyName(
        nsUri: String?,
        localName: String,
        namespaces: Map<String, String>,
    ): String {
        if (nsUri.isNullOrEmpty()) return localName
        val prefix = namespaces[nsUri]
        return if (!prefix.isNullOrEmpty()) "$prefix:$localName" else localName
    }

    private fun escapeXml(raw: String): String = buildString(raw.length) {
        for (ch in raw) {
            when (ch) {
                '&' -> append("&amp;")
                '<' -> append("&lt;")
                '>' -> append("&gt;")
                '"' -> append("&quot;")
                else -> append(ch)
            }
        }
    }
}
