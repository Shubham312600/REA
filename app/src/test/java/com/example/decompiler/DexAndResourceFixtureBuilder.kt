package com.example.decompiler

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Deterministic binary fixture builder for Part 05 Decompiler Engine tests.
 * Produces spec-compliant DEX v035/v039 binaries (with optional debug_info_item line mappings),
 * binary resources.arsc tables (including strings, colors, dimensions, styles, and unknown types),
 * and binary Android XML (AXML) files.
 */
object DexAndResourceFixtureBuilder {

    data class MethodSpec(
        val name: String,
        val returnType: String = "V",
        val paramTypes: List<String> = emptyList(),
        val accessFlags: Int = 0x0001, // public
        val isDirect: Boolean = false,
        val registersSize: Int = 2,
        val insSize: Int = 1,
        val outsSize: Int = 1,
        val instructions: ShortArray = shortArrayOf(0x000e), // return-void
        val debugStartLine: Int? = null, // When non-null, writes a real debug_info_item
    )

    data class FieldSpec(
        val name: String,
        val typeDescriptor: String = "I",
        val accessFlags: Int = 0x0002, // private
        val isStatic: Boolean = false,
    )

    data class ClassSpec(
        val descriptor: String,
        val superDescriptor: String = "Ljava/lang/Object;",
        val sourceFileName: String? = null,
        val accessFlags: Int = 0x0001, // public
        val fields: List<FieldSpec> = emptyList(),
        val methods: List<MethodSpec> = emptyList(),
    )

    fun buildDex(
        version: String = "035",
        classes: List<ClassSpec>,
        extraStrings: List<String> = emptyList(),
    ): ByteArray {
        require(version.length == 3)
        // Collect unique strings, types, protos, fields, methods
        val stringSet = LinkedHashSet<String>()
        val typeSet = LinkedHashSet<String>()
        data class ProtoKey(val shorty: String, val returnType: String, val params: List<String>)
        val protoSet = LinkedHashSet<ProtoKey>()
        data class FieldKey(val cls: String, val type: String, val name: String)
        val fieldList = mutableListOf<FieldKey>()
        data class MethodKey(val cls: String, val proto: ProtoKey, val name: String)
        val methodList = mutableListOf<MethodKey>()

        fun shortyFor(desc: String): Char = when (desc.firstOrNull()) {
            'V', 'Z', 'B', 'S', 'C', 'I', 'J', 'F', 'D' -> desc.first()
            else -> 'L'
        }

        extraStrings.forEach { stringSet += it }

        classes.forEach { cls ->
            stringSet += cls.descriptor
            typeSet += cls.descriptor
            stringSet += cls.superDescriptor
            typeSet += cls.superDescriptor
            cls.sourceFileName?.let { stringSet += it }
            cls.fields.forEach { f ->
                stringSet += f.name
                stringSet += f.typeDescriptor
                typeSet += f.typeDescriptor
                fieldList += FieldKey(cls.descriptor, f.typeDescriptor, f.name)
            }
            cls.methods.forEach { m ->
                stringSet += m.name
                stringSet += m.returnType
                typeSet += m.returnType
                m.paramTypes.forEach { pt ->
                    stringSet += pt
                    typeSet += pt
                }
                val shorty = buildString {
                    append(shortyFor(m.returnType))
                    m.paramTypes.forEach { append(shortyFor(it)) }
                }
                stringSet += shorty
                val pk = ProtoKey(shorty, m.returnType, m.paramTypes)
                protoSet += pk
                methodList += MethodKey(cls.descriptor, pk, m.name)
            }
        }

        val strings = stringSet.toList().sorted()
        val stringIdx = strings.withIndex().associate { it.value to it.index }

        val types = typeSet.toList().sortedBy { stringIdx.getValue(it) }
        val typeIdx = types.withIndex().associate { it.value to it.index }

        val protos = protoSet.toList()
        val protoIdx = protos.withIndex().associate { it.value to it.index }

        val fields = fieldList.distinct()
        val fieldIdx = fields.withIndex().associate { it.value to it.index }

        val methods = methodList.distinct()
        val methodIdx = methods.withIndex().associate { it.value to it.index }

        val headerSize = 0x70
        val stringIdsOff = headerSize
        val typeIdsOff = stringIdsOff + strings.size * 4
        val protoIdsOff = typeIdsOff + types.size * 4
        val fieldIdsOff = protoIdsOff + protos.size * 12
        val methodIdsOff = fieldIdsOff + fields.size * 8
        val classDefsOff = methodIdsOff + methods.size * 8
        val dataStart = classDefsOff + classes.size * 32

        val dataStream = ByteArrayOutputStream()
        fun dataOffset(): Int = dataStart + dataStream.size()
        fun align4() {
            while (dataOffset() % 4 != 0) dataStream.write(0)
        }

        // Write string_data_items
        val stringDataOffsets = IntArray(strings.size)
        strings.forEachIndexed { idx, s ->
            stringDataOffsets[idx] = dataOffset()
            writeUleb128(dataStream, s.length)
            dataStream.write(s.toByteArray(Charsets.UTF_8))
            dataStream.write(0)
        }

        // Write proto parameter type_lists
        val protoParamOffsets = IntArray(protos.size)
        protos.forEachIndexed { idx, p ->
            if (p.params.isNotEmpty()) {
                align4()
                protoParamOffsets[idx] = dataOffset()
                writeIntLE(dataStream, p.params.size)
                p.params.forEach { pt ->
                    writeShortLE(dataStream, typeIdx.getValue(pt))
                }
            }
        }

        // Write debug_info_item, code_item, and class_data_item per class
        val classDataOffsets = IntArray(classes.size)
        classes.forEachIndexed { cIdx, cls ->
            val methodCodeOffsets = mutableMapOf<MethodSpec, Int>()
            cls.methods.forEach { m ->
                var debugOff = 0
                if (m.debugStartLine != null) {
                    debugOff = dataOffset()
                    writeUleb128(dataStream, m.debugStartLine) // line_start
                    writeUleb128(dataStream, m.paramTypes.size) // parameters_size
                    repeat(m.paramTypes.size) { writeUleb128(dataStream, 0) } // NO_INDEX + 1
                    // Emit special opcode mapping addr 0 -> line_start:
                    // adj = (0 - (-4)) + 15 * 0 = 4 -> opcode = 0x0a + 4 = 0x0e
                    dataStream.write(0x0e)
                    // If >= 2 insn units, emit second line mapping (+1 addr, +2 line):
                    if (m.instructions.size >= 2) {
                        // adj = (2 - (-4)) + 15 * 1 = 21 -> opcode = 0x0a + 21 = 0x1f
                        dataStream.write(0x1f)
                    }
                    dataStream.write(0x00) // DBG_END_SEQUENCE
                }

                align4()
                methodCodeOffsets[m] = dataOffset()
                writeShortLE(dataStream, m.registersSize)
                writeShortLE(dataStream, m.insSize)
                writeShortLE(dataStream, m.outsSize)
                writeShortLE(dataStream, 0) // tries_size
                writeIntLE(dataStream, debugOff)
                writeIntLE(dataStream, m.instructions.size)
                m.instructions.forEach { unit ->
                    writeShortLE(dataStream, unit.toInt() and 0xFFFF)
                }
            }

            if (cls.fields.isNotEmpty() || cls.methods.isNotEmpty()) {
                classDataOffsets[cIdx] = dataOffset()
                val staticFields = cls.fields.filter { it.isStatic }
                    .sortedBy { fieldIdx.getValue(FieldKey(cls.descriptor, it.typeDescriptor, it.name)) }
                val instanceFields = cls.fields.filterNot { it.isStatic }
                    .sortedBy { fieldIdx.getValue(FieldKey(cls.descriptor, it.typeDescriptor, it.name)) }
                val directMethods = cls.methods.filter { it.isDirect }
                    .sortedBy { m ->
                        val pk = ProtoKey(
                            buildString {
                                append(shortyFor(m.returnType))
                                m.paramTypes.forEach { append(shortyFor(it)) }
                            },
                            m.returnType,
                            m.paramTypes,
                        )
                        methodIdx.getValue(MethodKey(cls.descriptor, pk, m.name))
                    }
                val virtualMethods = cls.methods.filterNot { it.isDirect }
                    .sortedBy { m ->
                        val pk = ProtoKey(
                            buildString {
                                append(shortyFor(m.returnType))
                                m.paramTypes.forEach { append(shortyFor(it)) }
                            },
                            m.returnType,
                            m.paramTypes,
                        )
                        methodIdx.getValue(MethodKey(cls.descriptor, pk, m.name))
                    }

                writeUleb128(dataStream, staticFields.size)
                writeUleb128(dataStream, instanceFields.size)
                writeUleb128(dataStream, directMethods.size)
                writeUleb128(dataStream, virtualMethods.size)

                fun writeFields(list: List<FieldSpec>) {
                    var prev = 0
                    list.forEach { f ->
                        val idx = fieldIdx.getValue(FieldKey(cls.descriptor, f.typeDescriptor, f.name))
                        writeUleb128(dataStream, idx - prev)
                        writeUleb128(dataStream, f.accessFlags)
                        prev = idx
                    }
                }
                writeFields(staticFields)
                writeFields(instanceFields)

                fun writeMethods(list: List<MethodSpec>) {
                    var prev = 0
                    list.forEach { m ->
                        val pk = ProtoKey(
                            buildString {
                                append(shortyFor(m.returnType))
                                m.paramTypes.forEach { append(shortyFor(it)) }
                            },
                            m.returnType,
                            m.paramTypes,
                        )
                        val idx = methodIdx.getValue(MethodKey(cls.descriptor, pk, m.name))
                        writeUleb128(dataStream, idx - prev)
                        writeUleb128(dataStream, m.accessFlags)
                        writeUleb128(dataStream, methodCodeOffsets[m] ?: 0)
                        prev = idx
                    }
                }
                writeMethods(directMethods)
                writeMethods(virtualMethods)
            }
        }

        val dataBytes = dataStream.toByteArray()
        val totalSize = dataStart + dataBytes.size
        val out = ByteArray(totalSize)
        val buf = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)

        // Header
        "dex\n$version\u0000".toByteArray(Charsets.US_ASCII).copyInto(out, 0)
        buf.putInt(32, totalSize)
        buf.putInt(36, headerSize)
        buf.putInt(40, 0x12345678) // endian_tag
        buf.putInt(56, strings.size)
        buf.putInt(60, if (strings.isEmpty()) 0 else stringIdsOff)
        buf.putInt(64, types.size)
        buf.putInt(68, if (types.isEmpty()) 0 else typeIdsOff)
        buf.putInt(72, protos.size)
        buf.putInt(76, if (protos.isEmpty()) 0 else protoIdsOff)
        buf.putInt(80, fields.size)
        buf.putInt(84, if (fields.isEmpty()) 0 else fieldIdsOff)
        buf.putInt(88, methods.size)
        buf.putInt(92, if (methods.isEmpty()) 0 else methodIdsOff)
        buf.putInt(96, classes.size)
        buf.putInt(100, if (classes.isEmpty()) 0 else classDefsOff)

        // Tables
        strings.indices.forEach { i -> buf.putInt(stringIdsOff + i * 4, stringDataOffsets[i]) }
        types.forEachIndexed { i, t -> buf.putInt(typeIdsOff + i * 4, stringIdx.getValue(t)) }
        protos.forEachIndexed { i, p ->
            val off = protoIdsOff + i * 12
            buf.putInt(off, stringIdx.getValue(p.shorty))
            buf.putInt(off + 4, typeIdx.getValue(p.returnType))
            buf.putInt(off + 8, protoParamOffsets[i])
        }
        fields.forEachIndexed { i, f ->
            val off = fieldIdsOff + i * 8
            buf.putShort(off, typeIdx.getValue(f.cls).toShort())
            buf.putShort(off + 2, typeIdx.getValue(f.type).toShort())
            buf.putInt(off + 4, stringIdx.getValue(f.name))
        }
        methods.forEachIndexed { i, m ->
            val off = methodIdsOff + i * 8
            buf.putShort(off, typeIdx.getValue(m.cls).toShort())
            buf.putShort(off + 2, protoIdx.getValue(m.proto).toShort())
            buf.putInt(off + 4, stringIdx.getValue(m.name))
        }
        classes.forEachIndexed { i, cls ->
            val off = classDefsOff + i * 32
            buf.putInt(off, typeIdx.getValue(cls.descriptor))
            buf.putInt(off + 4, cls.accessFlags)
            buf.putInt(off + 8, typeIdx.getValue(cls.superDescriptor))
            buf.putInt(off + 12, 0) // interfaces_off
            buf.putInt(off + 16, cls.sourceFileName?.let { stringIdx.getValue(it) } ?: -1)
            buf.putInt(off + 20, 0) // annotations_off
            buf.putInt(off + 24, classDataOffsets[i])
            buf.putInt(off + 28, 0) // static_values_off
        }

        dataBytes.copyInto(out, dataStart)
        return out
    }

    /**
     * Convenience valid single-class DEX with real bytecode instructions and debug line numbers.
     */
    fun buildSampleDex(
        classDescriptor: String = "Lcom/example/sample/Greeter;",
        sourceFileName: String? = "Greeter.java",
        version: String = "035",
        includeLineNumbers: Boolean = true,
    ): ByteArray {
        val greetCode = shortArrayOf(
            // const/4 v0, 5  -> opcode 0x12, vA=0, literal=5 -> 0x5012
            0x5012.toShort(),
            // add-int/lit8 v1, v0, 7 -> 0x00d8, 0x0700
            0x01d8.toShort(),
            0x0700.toShort(),
            // return v1 -> 0x010f
            0x010f.toShort(),
        )
        return buildDex(
            version = version,
            classes = listOf(
                ClassSpec(
                    descriptor = classDescriptor,
                    sourceFileName = sourceFileName,
                    fields = listOf(
                        FieldSpec(name = "counter", typeDescriptor = "I", accessFlags = 0x0002),
                    ),
                    methods = listOf(
                        MethodSpec(
                            name = "computeScore",
                            returnType = "I",
                            paramTypes = listOf("I"),
                            accessFlags = 0x0001,
                            isDirect = false,
                            registersSize = 3,
                            insSize = 2,
                            outsSize = 0,
                            instructions = greetCode,
                            debugStartLine = if (includeLineNumbers) 42 else null,
                        ),
                    ),
                ),
            ),
        )
    }

    /**
     * Builds a DEX with one valid method and one method containing reserved/unsupported opcode 0x3e.
     */
    fun buildPartiallyUnsupportedDex(): ByteArray {
        return buildDex(
            version = "039",
            classes = listOf(
                ClassSpec(
                    descriptor = "Lcom/example/partial/MixedClass;",
                    sourceFileName = "MixedClass.java",
                    methods = listOf(
                        MethodSpec(
                            name = "validMethod",
                            returnType = "I",
                            instructions = shortArrayOf(0x3012.toShort(), 0x000f.toShort()),
                            debugStartLine = 10,
                        ),
                        MethodSpec(
                            name = "unsupportedOpMethod",
                            returnType = "V",
                            instructions = shortArrayOf(0x003e.toShort(), 0x000e.toShort()),
                            debugStartLine = 20,
                        ),
                    ),
                ),
            ),
        )
    }

    /**
     * Builds a rich binary resources.arsc containing:
     * - string/app_name ("Inspector Fixture")
     * - color/accent_cyan (#FF00D4FF)
     * - dimen/card_padding (16dp)
     * - style/AppTheme (complex bag entry)
     * - custom/unknown_entry (unknown value type 0x7f preserved with raw ID)
     */
    fun buildRichResourcesArsc(packageName: String = "com.example.fixture"): ByteArray {
        val globalStrings = listOf("Inspector Fixture")
        val typeStrings = listOf("string", "color", "dimen", "style", "custom")
        val keyStrings = listOf("app_name", "accent_cyan", "card_padding", "AppTheme", "unknown_entry")

        val globalPool = buildUtf8StringPool(globalStrings)
        val typePool = buildUtf8StringPool(typeStrings)
        val keyPool = buildUtf8StringPool(keyStrings)

        // Simple entry helper: ResTable_entry (8 bytes) + Res_value (8 bytes)
        fun simpleTypeChunk(typeId: Int, keyIdx: Int, dataType: Int, data: Int): ByteArray {
            val headerSize = 20
            val offsetsSize = 4
            val entryBytes = ByteArray(16)
            val eb = ByteBuffer.wrap(entryBytes).order(ByteOrder.LITTLE_ENDIAN)
            eb.putShort(0, 8) // entry size
            eb.putShort(2, 0) // flags = simple
            eb.putInt(4, keyIdx)
            eb.putShort(8, 8) // Res_value size
            eb.put(10, 0)
            eb.put(11, dataType.toByte())
            eb.putInt(12, data)

            val total = headerSize + offsetsSize + entryBytes.size
            val chunk = ByteArray(total)
            val cb = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN)
            cb.putShort(0, 0x0201) // RES_TABLE_TYPE_TYPE
            cb.putShort(2, headerSize.toShort())
            cb.putInt(4, total)
            cb.put(8, typeId.toByte())
            cb.putInt(12, 1) // entryCount
            cb.putInt(16, headerSize + offsetsSize) // entriesStart
            cb.putInt(headerSize, 0) // entry 0 offset
            entryBytes.copyInto(chunk, headerSize + offsetsSize)
            return chunk
        }

        // Complex style entry: ResTable_map_entry (16 bytes) + 1 map item (12 bytes)
        fun styleTypeChunk(typeId: Int, keyIdx: Int): ByteArray {
            val headerSize = 20
            val offsetsSize = 4
            val entryBytes = ByteArray(28)
            val eb = ByteBuffer.wrap(entryBytes).order(ByteOrder.LITTLE_ENDIAN)
            eb.putShort(0, 16) // map entry size
            eb.putShort(2, 0x0001) // FLAG_COMPLEX
            eb.putInt(4, keyIdx)
            eb.putInt(8, 0x01030005) // parent
            eb.putInt(12, 1) // count = 1
            // item 0: nameId (4) + Res_value (8)
            eb.putInt(16, 0x01010031)
            eb.putShort(20, 8)
            eb.put(22, 0)
            eb.put(23, 0x1c.toByte()) // TYPE_INT_COLOR_ARGB8
            eb.putInt(24, 0xFF102030.toInt())

            val total = headerSize + offsetsSize + entryBytes.size
            val chunk = ByteArray(total)
            val cb = ByteBuffer.wrap(chunk).order(ByteOrder.LITTLE_ENDIAN)
            cb.putShort(0, 0x0201)
            cb.putShort(2, headerSize.toShort())
            cb.putInt(4, total)
            cb.put(8, typeId.toByte())
            cb.putInt(12, 1)
            cb.putInt(16, headerSize + offsetsSize)
            cb.putInt(headerSize, 0)
            entryBytes.copyInto(chunk, headerSize + offsetsSize)
            return chunk
        }

        val typeChunks = listOf(
            simpleTypeChunk(typeId = 1, keyIdx = 0, dataType = 0x03, data = 0), // string/app_name
            simpleTypeChunk(typeId = 2, keyIdx = 1, dataType = 0x1c, data = 0xFF00D4FF.toInt()), // color/accent_cyan
            simpleTypeChunk(typeId = 3, keyIdx = 2, dataType = 0x05, data = (16 shl 8) or 1), // dimen/card_padding = 16dp
            styleTypeChunk(typeId = 4, keyIdx = 3), // style/AppTheme
            simpleTypeChunk(typeId = 5, keyIdx = 4, dataType = 0x7f, data = 0xCAFEBABE.toInt()), // unknown type 0x7f
        )

        val pkgHeaderSize = 288
        val typeStringsRel = pkgHeaderSize
        val keyStringsRel = typeStringsRel + typePool.size
        val typesBodySize = typeChunks.sumOf { it.size }
        val pkgSize = pkgHeaderSize + typePool.size + keyPool.size + typesBodySize

        val pkgChunk = ByteArray(pkgSize)
        val pb = ByteBuffer.wrap(pkgChunk).order(ByteOrder.LITTLE_ENDIAN)
        pb.putShort(0, 0x0200) // RES_TABLE_PACKAGE_TYPE
        pb.putShort(2, pkgHeaderSize.toShort())
        pb.putInt(4, pkgSize)
        pb.putInt(8, 0x7f) // packageId
        val pkgUtf16 = packageName.toByteArray(Charsets.UTF_16LE)
        pkgUtf16.copyInto(pkgChunk, 12, 0, minOf(pkgUtf16.size, 254))
        pb.putInt(268, typeStringsRel)
        pb.putInt(276, keyStringsRel)

        var cursor = pkgHeaderSize
        typePool.copyInto(pkgChunk, cursor)
        cursor += typePool.size
        keyPool.copyInto(pkgChunk, cursor)
        cursor += keyPool.size
        typeChunks.forEach { tc ->
            tc.copyInto(pkgChunk, cursor)
            cursor += tc.size
        }

        val rootHeaderSize = 12
        val totalSize = rootHeaderSize + globalPool.size + pkgChunk.size
        val root = ByteArray(totalSize)
        val rb = ByteBuffer.wrap(root).order(ByteOrder.LITTLE_ENDIAN)
        rb.putShort(0, 0x0002) // RES_TABLE_TYPE
        rb.putShort(2, rootHeaderSize.toShort())
        rb.putInt(4, totalSize)
        rb.putInt(8, 1) // packageCount
        globalPool.copyInto(root, rootHeaderSize)
        pkgChunk.copyInto(root, rootHeaderSize + globalPool.size)
        return root
    }

    /**
     * Builds a valid binary Android XML (AXML) layout file referencing @string/app_name (0x7f010000).
     */
    fun buildBinaryLayoutXml(): ByteArray {
        val strings = listOf(
            "android",
            "http://schemas.android.com/apk/res/android",
            "LinearLayout",
            "TextView",
            "text",
        )
        val pool = buildUtf8StringPool(strings)

        fun startNs(): ByteArray {
            val b = ByteArray(24)
            val bb = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
            bb.putShort(0, 0x0100)
            bb.putShort(2, 16)
            bb.putInt(4, 24)
            bb.putInt(16, 0) // prefix "android"
            bb.putInt(20, 1) // uri
            return b
        }

        fun startElem(nameIdx: Int, withTextAttr: Boolean): ByteArray {
            val attrCount = if (withTextAttr) 1 else 0
            val size = 16 + 20 + attrCount * 20
            val b = ByteArray(size)
            val bb = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
            bb.putShort(0, 0x0102) // START_ELEMENT
            bb.putShort(2, 16)
            bb.putInt(4, size)
            bb.putInt(16, -1) // ns
            bb.putInt(20, nameIdx)
            bb.putShort(24, 20) // attrStart
            bb.putShort(26, 20) // attrSize
            bb.putShort(28, attrCount.toShort())
            if (withTextAttr) {
                val aPos = 36
                bb.putInt(aPos, 1) // ns = android
                bb.putInt(aPos + 4, 4) // name = "text"
                bb.putInt(aPos + 8, -1) // rawValue = none
                bb.putShort(aPos + 12, 8)
                bb.put(aPos + 15, 0x01.toByte()) // TYPE_REFERENCE
                bb.putInt(aPos + 16, 0x7f010000) // @string/app_name
            }
            return b
        }

        fun endElem(nameIdx: Int): ByteArray {
            val b = ByteArray(24)
            val bb = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN)
            bb.putShort(0, 0x0103) // END_ELEMENT
            bb.putShort(2, 16)
            bb.putInt(4, 24)
            bb.putInt(16, -1)
            bb.putInt(20, nameIdx)
            return b
        }

        val chunks = listOf(
            pool,
            startNs(),
            startElem(2, withTextAttr = false),
            startElem(3, withTextAttr = true),
            endElem(3),
            endElem(2),
        )
        val total = 8 + chunks.sumOf { it.size }
        val out = ByteArray(total)
        val ob = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
        ob.putShort(0, 0x0003) // RES_XML_TYPE
        ob.putShort(2, 8)
        ob.putInt(4, total)
        var pos = 8
        chunks.forEach { c ->
            c.copyInto(out, pos)
            pos += c.size
        }
        return out
    }

    private fun buildUtf8StringPool(strings: List<String>): ByteArray {
        val dataOut = ByteArrayOutputStream()
        val offsets = IntArray(strings.size)
        strings.forEachIndexed { idx, s ->
            offsets[idx] = dataOut.size()
            val utf8 = s.toByteArray(Charsets.UTF_8)
            dataOut.write(s.length and 0x7F)
            dataOut.write(utf8.size and 0x7F)
            dataOut.write(utf8)
            dataOut.write(0)
        }
        while (dataOut.size() % 4 != 0) dataOut.write(0)
        val stringData = dataOut.toByteArray()

        val headerSize = 28
        val stringsStart = headerSize + strings.size * 4
        val totalSize = stringsStart + stringData.size
        val pool = ByteArray(totalSize)
        val pb = ByteBuffer.wrap(pool).order(ByteOrder.LITTLE_ENDIAN)
        pb.putShort(0, 0x0001) // RES_STRING_POOL_TYPE
        pb.putShort(2, headerSize.toShort())
        pb.putInt(4, totalSize)
        pb.putInt(8, strings.size)
        pb.putInt(12, 0) // styleCount
        pb.putInt(16, 1 shl 8) // UTF-8 flag
        pb.putInt(20, stringsStart)
        pb.putInt(24, 0) // stylesStart
        offsets.forEachIndexed { i, off -> pb.putInt(headerSize + i * 4, off) }
        stringData.copyInto(pool, stringsStart)
        return pool
    }

    private fun writeUleb128(out: ByteArrayOutputStream, value: Int) {
        var remaining = value
        do {
            var byte = remaining and 0x7F
            remaining = remaining ushr 7
            if (remaining != 0) byte = byte or 0x80
            out.write(byte)
        } while (remaining != 0)
    }

    private fun writeIntLE(out: ByteArrayOutputStream, v: Int) {
        out.write(v and 0xFF)
        out.write((v ushr 8) and 0xFF)
        out.write((v ushr 16) and 0xFF)
        out.write((v ushr 24) and 0xFF)
    }

    private fun writeShortLE(out: ByteArrayOutputStream, v: Int) {
        out.write(v and 0xFF)
        out.write((v ushr 8) and 0xFF)
    }
}
