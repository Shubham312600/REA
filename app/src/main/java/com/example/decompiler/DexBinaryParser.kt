package com.example.decompiler

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.nio.ByteBuffer
import java.nio.ByteOrder

data class ParsedDexMethod(
    val methodIndex: Int,
    val name: String,
    val declaringClassDescriptor: String,
    val descriptor: String,
    val returnTypeDescriptor: String,
    val parameterTypeDescriptors: List<String>,
    val accessFlags: Int,
    val isDirect: Boolean,
    val codeOffset: Int,
    val registersSize: Int,
    val insSize: Int,
    val outsSize: Int,
    val instructions: ShortArray,
    val lineMappings: List<BytecodeLineMapping>,
    val annotations: List<String>,
    val warnings: List<String>,
)

data class ParsedDexField(
    val fieldIndex: Int,
    val name: String,
    val typeDescriptor: String,
    val accessFlags: Int,
    val isStatic: Boolean,
    val initialValue: String? = null,
    val annotations: List<String> = emptyList(),
)

data class ParsedDexClass(
    val descriptor: String,
    val accessFlags: Int,
    val superClassDescriptor: String?,
    val interfaceDescriptors: List<String>,
    val sourceFileName: String?,
    val annotations: List<String>,
    val fields: List<ParsedDexField>,
    val methods: List<ParsedDexMethod>,
    val diagnostics: List<DecompilerDiagnostic>,
)

data class ParsedDexFile(
    val dexFileName: String,
    val dexVersion: String,
    val strings: List<String>,
    val typeDescriptors: List<String>,
    val fieldRefs: List<DexFieldRef>,
    val methodRefs: List<DexMethodRef>,
    val classes: List<ParsedDexClass>,
    val diagnostics: List<DecompilerDiagnostic>,
    val truncatedByLimits: Boolean = false,
)

data class DexFieldRef(
    val classDescriptor: String,
    val typeDescriptor: String,
    val name: String,
)

data class DexMethodRef(
    val classDescriptor: String,
    val name: String,
    val returnTypeDescriptor: String,
    val parameterDescriptors: List<String>,
) {
    val jvmDescriptor: String
        get() = "(${parameterDescriptors.joinToString("")})$returnTypeDescriptor"
}

/**
 * Pure-Kotlin bounds-checked DEX binary parser supporting DEX versions 035-040.
 * Treats all bytes as untrusted input and never loads or executes bytecode.
 */
object DexBinaryParser {

    val SUPPORTED_VERSIONS: List<String> = listOf("035", "037", "038", "039", "040")
    private const val MIN_HEADER_SIZE = 0x70
    private const val ENDIAN_CONSTANT = 0x12345678
    private const val NO_INDEX = -1

    suspend fun parse(
        dexFileName: String,
        bytes: ByteArray,
        limits: DecompilerLimits,
        deadlineMs: Long,
        remainingClassBudget: Int,
        remainingMethodBudget: Int,
    ): ParsedDexFile {
        val diagnostics = mutableListOf<DecompilerDiagnostic>()
        if (bytes.size < MIN_HEADER_SIZE) {
            throw DexFormatException(
                code = "DEX_TOO_SMALL",
                message = "$dexFileName is too small (${bytes.size} bytes) to contain a valid DEX header.",
            )
        }
        if (bytes.size.toLong() > limits.maxDexFileSizeBytes) {
            throw DexLimitException(
                code = "DEX_FILE_TOO_LARGE",
                message = "$dexFileName (${bytes.size} bytes) exceeds configured max DEX size (${limits.maxDexFileSizeBytes} bytes).",
            )
        }

        // Validate magic: "dex\nXXX\0"
        if (bytes[0] != 'd'.code.toByte() ||
            bytes[1] != 'e'.code.toByte() ||
            bytes[2] != 'x'.code.toByte() ||
            bytes[3] != '\n'.code.toByte() ||
            bytes[7] != 0.toByte()
        ) {
            throw DexFormatException(
                code = "DEX_INVALID_MAGIC",
                message = "$dexFileName does not start with a valid DEX magic header.",
            )
        }

        val version = String(bytes, 4, 3, Charsets.US_ASCII)
        if (version !in SUPPORTED_VERSIONS) {
            diagnostics += DecompilerDiagnostic(
                code = "DEX_UNSUPPORTED_VERSION",
                severity = DecompilerDiagnosticSeverity.WARNING,
                stage = "dex_parse",
                message = "$dexFileName declares DEX version $version (supported: ${SUPPORTED_VERSIONS.joinToString(", ")}). Attempting best-effort parsing.",
                dexFileName = dexFileName,
            )
        }

        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val fileSize = buf.getInt(32)
        val headerSize = buf.getInt(36)
        val endianTag = buf.getInt(40)

        if (endianTag != ENDIAN_CONSTANT) {
            throw DexFormatException(
                code = "DEX_INVALID_ENDIAN",
                message = "$dexFileName has unsupported endian tag 0x${endianTag.toUInt().toString(16)}.",
            )
        }
        if (headerSize < MIN_HEADER_SIZE || headerSize > bytes.size) {
            throw DexFormatException(
                code = "DEX_INVALID_HEADER_SIZE",
                message = "$dexFileName has invalid header size $headerSize.",
            )
        }
        if (fileSize <= 0 || fileSize > bytes.size) {
            diagnostics += DecompilerDiagnostic(
                code = "DEX_FILE_SIZE_MISMATCH",
                severity = DecompilerDiagnosticSeverity.WARNING,
                stage = "dex_parse",
                message = "$dexFileName header file_size ($fileSize) differs from actual size (${bytes.size}); clamping reads to buffer bounds.",
                dexFileName = dexFileName,
            )
        }

        val stringIdsSize = buf.getInt(56)
        val stringIdsOff = buf.getInt(60)
        val typeIdsSize = buf.getInt(64)
        val typeIdsOff = buf.getInt(68)
        val protoIdsSize = buf.getInt(72)
        val protoIdsOff = buf.getInt(76)
        val fieldIdsSize = buf.getInt(80)
        val fieldIdsOff = buf.getInt(84)
        val methodIdsSize = buf.getInt(88)
        val methodIdsOff = buf.getInt(92)
        val classDefsSize = buf.getInt(96)
        val classDefsOff = buf.getInt(100)

        val strings = parseStrings(bytes, buf, stringIdsSize, stringIdsOff, dexFileName, diagnostics)
        val types = parseTypes(bytes.size, buf, typeIdsSize, typeIdsOff, strings, dexFileName, diagnostics)
        val protos = parseProtos(bytes.size, buf, protoIdsSize, protoIdsOff, types, dexFileName, diagnostics)
        val fields = parseFieldRefs(bytes.size, buf, fieldIdsSize, fieldIdsOff, types, strings, dexFileName, diagnostics)
        val methods = parseMethodRefs(bytes.size, buf, methodIdsSize, methodIdsOff, types, protos, strings, dexFileName, diagnostics)

        val parsedClasses = mutableListOf<ParsedDexClass>()
        var truncatedByLimits = false
        var methodBudgetLeft = remainingMethodBudget

        if (classDefsSize < 0 || (classDefsSize > 0 && !isTableInBounds(classDefsOff, classDefsSize, 32, bytes.size))) {
            throw DexFormatException(
                code = "DEX_INVALID_CLASS_DEFS",
                message = "$dexFileName class_defs table is out of bounds (count=$classDefsSize, offset=$classDefsOff).",
            )
        }

        val maxClassesHere = minOf(classDefsSize, remainingClassBudget.coerceAtLeast(0))
        if (classDefsSize > maxClassesHere) {
            truncatedByLimits = true
            diagnostics += DecompilerDiagnostic(
                code = "LIMIT_CLASS_COUNT",
                severity = DecompilerDiagnosticSeverity.WARNING,
                stage = "dex_parse",
                message = "$dexFileName contains $classDefsSize classes, exceeding remaining class budget ($maxClassesHere). Additional classes were skipped.",
                dexFileName = dexFileName,
            )
        }

        for (i in 0 until maxClassesHere) {
            if (i % 16 == 0) {
                currentCoroutineContext().ensureActive()
                if (System.currentTimeMillis() > deadlineMs) {
                    truncatedByLimits = true
                    diagnostics += DecompilerDiagnostic(
                        code = "LIMIT_EXECUTION_TIME",
                        severity = DecompilerDiagnosticSeverity.WARNING,
                        stage = "dex_parse",
                        message = "Execution time budget reached while parsing $dexFileName at class $i/$classDefsSize.",
                        dexFileName = dexFileName,
                    )
                    break
                }
            }

            val off = classDefsOff + i * 32
            val classIdx = buf.getInt(off)
            val accessFlags = buf.getInt(off + 4)
            val superIdx = buf.getInt(off + 8)
            val interfacesOff = buf.getInt(off + 12)
            val sourceFileIdx = buf.getInt(off + 16)
            val annotationsOff = buf.getInt(off + 20)
            val classDataOff = buf.getInt(off + 24)
            val staticValuesOff = buf.getInt(off + 28)

            val classDesc = types.getOrNull(classIdx) ?: "Lunknown/Class_$i;"
            val superDesc = if (superIdx == NO_INDEX) null else types.getOrNull(superIdx)
            val sourceFile = if (sourceFileIdx == NO_INDEX) null else strings.getOrNull(sourceFileIdx)
            val classDiagnostics = mutableListOf<DecompilerDiagnostic>()

            val interfaces = parseTypeList(bytes.size, buf, interfacesOff, types)
            val annotationInfo = parseAnnotationsDirectory(
                bytes = bytes,
                buf = buf,
                annotationsOff = annotationsOff,
                types = types,
                maxDepth = limits.maxRecursionDepth,
            )
            val staticInitValues = parseStaticEncodedArray(
                bytes = bytes,
                staticValuesOff = staticValuesOff,
                strings = strings,
                types = types,
                maxDepth = limits.maxRecursionDepth,
            )

            val parsedFields = mutableListOf<ParsedDexField>()
            val parsedMethods = mutableListOf<ParsedDexMethod>()

            if (classDataOff != 0) {
                if (classDataOff < 0 || classDataOff >= bytes.size) {
                    classDiagnostics += DecompilerDiagnostic(
                        code = "DEX_BAD_CLASS_DATA_OFF",
                        severity = DecompilerDiagnosticSeverity.ERROR,
                        stage = "dex_parse",
                        message = "Class $classDesc has out-of-bounds class_data_off ($classDataOff).",
                        dexFileName = dexFileName,
                        classDescriptor = classDesc,
                    )
                } else {
                    try {
                        val cursor = ByteCursor(bytes, classDataOff)
                        val staticFieldsSize = cursor.readUleb128()
                        val instanceFieldsSize = cursor.readUleb128()
                        val directMethodsSize = cursor.readUleb128()
                        val virtualMethodsSize = cursor.readUleb128()

                        var fieldIdx = 0
                        for (sf in 0 until staticFieldsSize) {
                            fieldIdx += cursor.readUleb128()
                            val fAccess = cursor.readUleb128()
                            val ref = fields.getOrNull(fieldIdx)
                            if (ref != null) {
                                parsedFields += ParsedDexField(
                                    fieldIndex = fieldIdx,
                                    name = ref.name,
                                    typeDescriptor = ref.typeDescriptor,
                                    accessFlags = fAccess,
                                    isStatic = true,
                                    initialValue = staticInitValues.getOrNull(sf),
                                    annotations = annotationInfo.fieldAnnotations[fieldIdx].orEmpty(),
                                )
                            }
                        }
                        fieldIdx = 0
                        for (inf in 0 until instanceFieldsSize) {
                            fieldIdx += cursor.readUleb128()
                            val fAccess = cursor.readUleb128()
                            val ref = fields.getOrNull(fieldIdx)
                            if (ref != null) {
                                parsedFields += ParsedDexField(
                                    fieldIndex = fieldIdx,
                                    name = ref.name,
                                    typeDescriptor = ref.typeDescriptor,
                                    accessFlags = fAccess,
                                    isStatic = false,
                                    annotations = annotationInfo.fieldAnnotations[fieldIdx].orEmpty(),
                                )
                            }
                        }

                        var classMethodCounter = 0
                        fun readMethods(count: Int, isDirect: Boolean) {
                            var mIdx = 0
                            for (m in 0 until count) {
                                mIdx += cursor.readUleb128()
                                val mAccess = cursor.readUleb128()
                                val codeOff = cursor.readUleb128()
                                if (classMethodCounter >= limits.maxMethodCountPerClass || methodBudgetLeft <= 0) {
                                    truncatedByLimits = true
                                    if (classMethodCounter == limits.maxMethodCountPerClass) {
                                        classDiagnostics += DecompilerDiagnostic(
                                            code = "LIMIT_METHOD_COUNT",
                                            severity = DecompilerDiagnosticSeverity.WARNING,
                                            stage = "dex_parse",
                                            message = "Class $classDesc exceeded method limit (${limits.maxMethodCountPerClass}); remaining methods omitted.",
                                            dexFileName = dexFileName,
                                            classDescriptor = classDesc,
                                        )
                                    }
                                    classMethodCounter++
                                    continue
                                }
                                classMethodCounter++
                                methodBudgetLeft--

                                val ref = methods.getOrNull(mIdx) ?: DexMethodRef(
                                    classDescriptor = classDesc,
                                    name = "unknownMethod_$mIdx",
                                    returnTypeDescriptor = "V",
                                    parameterDescriptors = emptyList(),
                                )
                                val methodWarnings = mutableListOf<String>()
                                val codeData = parseCodeItem(
                                    bytes = bytes,
                                    buf = buf,
                                    codeOff = codeOff,
                                    warnings = methodWarnings,
                                )
                                parsedMethods += ParsedDexMethod(
                                    methodIndex = mIdx,
                                    name = ref.name,
                                    declaringClassDescriptor = ref.classDescriptor,
                                    descriptor = ref.jvmDescriptor,
                                    returnTypeDescriptor = ref.returnTypeDescriptor,
                                    parameterTypeDescriptors = ref.parameterDescriptors,
                                    accessFlags = mAccess,
                                    isDirect = isDirect,
                                    codeOffset = codeOff,
                                    registersSize = codeData.registersSize,
                                    insSize = codeData.insSize,
                                    outsSize = codeData.outsSize,
                                    instructions = codeData.instructions,
                                    lineMappings = codeData.lineMappings,
                                    annotations = annotationInfo.methodAnnotations[mIdx].orEmpty(),
                                    warnings = methodWarnings,
                                )
                            }
                        }

                        readMethods(directMethodsSize, isDirect = true)
                        readMethods(virtualMethodsSize, isDirect = false)
                    } catch (e: Exception) {
                        classDiagnostics += DecompilerDiagnostic(
                            code = "DEX_MALFORMED_CLASS_DATA",
                            severity = DecompilerDiagnosticSeverity.ERROR,
                            stage = "dex_parse",
                            message = "Malformed class_data_item in $classDesc: ${e.message}",
                            dexFileName = dexFileName,
                            classDescriptor = classDesc,
                            technicalDetail = e.javaClass.simpleName,
                        )
                    }
                }
            }

            parsedClasses += ParsedDexClass(
                descriptor = classDesc,
                accessFlags = accessFlags,
                superClassDescriptor = superDesc,
                interfaceDescriptors = interfaces,
                sourceFileName = sourceFile,
                annotations = annotationInfo.classAnnotations,
                fields = parsedFields,
                methods = parsedMethods,
                diagnostics = classDiagnostics,
            )
            diagnostics += classDiagnostics
        }

        return ParsedDexFile(
            dexFileName = dexFileName,
            dexVersion = version,
            strings = strings,
            typeDescriptors = types,
            fieldRefs = fields,
            methodRefs = methods,
            classes = parsedClasses,
            diagnostics = diagnostics,
            truncatedByLimits = truncatedByLimits,
        )
    }

    private fun parseStrings(
        bytes: ByteArray,
        buf: ByteBuffer,
        size: Int,
        off: Int,
        dexFileName: String,
        diagnostics: MutableList<DecompilerDiagnostic>,
    ): List<String> {
        if (size <= 0) return emptyList()
        if (!isTableInBounds(off, size, 4, bytes.size)) {
            throw DexFormatException("DEX_INVALID_STRINGS", "$dexFileName string_ids table out of bounds.")
        }
        val list = ArrayList<String>(size)
        for (i in 0 until size) {
            val dataOff = buf.getInt(off + i * 4)
            if (dataOff < 0 || dataOff >= bytes.size) {
                list += "<invalid_string_$i>"
                diagnostics += DecompilerDiagnostic(
                    code = "DEX_BAD_STRING_OFFSET",
                    severity = DecompilerDiagnosticSeverity.WARNING,
                    stage = "dex_parse",
                    message = "String #$i offset ($dataOff) in $dexFileName is out of bounds.",
                    dexFileName = dexFileName,
                )
            } else {
                list += runCatching {
                    val c = ByteCursor(bytes, dataOff)
                    val utf16Len = c.readUleb128().coerceAtMost(65_536)
                    c.readMutf8(utf16Len)
                }.getOrElse { "<corrupt_string_$i>" }
            }
        }
        return list
    }

    private fun parseTypes(
        fileSize: Int,
        buf: ByteBuffer,
        size: Int,
        off: Int,
        strings: List<String>,
        dexFileName: String,
        diagnostics: MutableList<DecompilerDiagnostic>,
    ): List<String> {
        if (size <= 0) return emptyList()
        if (!isTableInBounds(off, size, 4, fileSize)) {
            throw DexFormatException("DEX_INVALID_TYPES", "$dexFileName type_ids table out of bounds.")
        }
        return List(size) { i ->
            val strIdx = buf.getInt(off + i * 4)
            strings.getOrNull(strIdx) ?: run {
                diagnostics += DecompilerDiagnostic(
                    code = "DEX_BAD_TYPE_INDEX",
                    severity = DecompilerDiagnosticSeverity.WARNING,
                    stage = "dex_parse",
                    message = "Type #$i references invalid string index $strIdx in $dexFileName.",
                    dexFileName = dexFileName,
                )
                "Lunknown/Type_$i;"
            }
        }
    }

    private data class ProtoDef(val returnType: String, val params: List<String>)

    private fun parseProtos(
        fileSize: Int,
        buf: ByteBuffer,
        size: Int,
        off: Int,
        types: List<String>,
        dexFileName: String,
        diagnostics: MutableList<DecompilerDiagnostic>,
    ): List<ProtoDef> {
        if (size <= 0) return emptyList()
        if (!isTableInBounds(off, size, 12, fileSize)) {
            throw DexFormatException("DEX_INVALID_PROTOS", "$dexFileName proto_ids table out of bounds.")
        }
        return List(size) { i ->
            val base = off + i * 12
            val retIdx = buf.getInt(base + 4)
            val paramsOff = buf.getInt(base + 8)
            val ret = types.getOrNull(retIdx) ?: run {
                diagnostics += DecompilerDiagnostic(
                    code = "DEX_BAD_PROTO_RETURN",
                    severity = DecompilerDiagnosticSeverity.WARNING,
                    stage = "dex_parse",
                    message = "Proto #$i references invalid return type index $retIdx in $dexFileName.",
                    dexFileName = dexFileName,
                )
                "V"
            }
            val params = parseTypeList(fileSize, buf, paramsOff, types)
            ProtoDef(returnType = ret, params = params)
        }
    }

    private fun parseFieldRefs(
        fileSize: Int,
        buf: ByteBuffer,
        size: Int,
        off: Int,
        types: List<String>,
        strings: List<String>,
        dexFileName: String,
        diagnostics: MutableList<DecompilerDiagnostic>,
    ): List<DexFieldRef> {
        if (size <= 0) return emptyList()
        if (!isTableInBounds(off, size, 8, fileSize)) {
            throw DexFormatException("DEX_INVALID_FIELDS", "$dexFileName field_ids table out of bounds.")
        }
        return List(size) { i ->
            val base = off + i * 8
            val classIdx = buf.getShort(base).toInt() and 0xFFFF
            val typeIdx = buf.getShort(base + 2).toInt() and 0xFFFF
            val nameIdx = buf.getInt(base + 4)
            DexFieldRef(
                classDescriptor = types.getOrNull(classIdx) ?: "Lunknown/Owner;",
                typeDescriptor = types.getOrNull(typeIdx) ?: "Ljava/lang/Object;",
                name = strings.getOrNull(nameIdx) ?: "field_$i",
            )
        }
    }

    private fun parseMethodRefs(
        fileSize: Int,
        buf: ByteBuffer,
        size: Int,
        off: Int,
        types: List<String>,
        protos: List<ProtoDef>,
        strings: List<String>,
        dexFileName: String,
        diagnostics: MutableList<DecompilerDiagnostic>,
    ): List<DexMethodRef> {
        if (size <= 0) return emptyList()
        if (!isTableInBounds(off, size, 8, fileSize)) {
            throw DexFormatException("DEX_INVALID_METHODS", "$dexFileName method_ids table out of bounds.")
        }
        return List(size) { i ->
            val base = off + i * 8
            val classIdx = buf.getShort(base).toInt() and 0xFFFF
            val protoIdx = buf.getShort(base + 2).toInt() and 0xFFFF
            val nameIdx = buf.getInt(base + 4)
            val proto = protos.getOrNull(protoIdx) ?: ProtoDef("V", emptyList())
            DexMethodRef(
                classDescriptor = types.getOrNull(classIdx) ?: "Lunknown/Owner;",
                name = strings.getOrNull(nameIdx) ?: "method_$i",
                returnTypeDescriptor = proto.returnType,
                parameterDescriptors = proto.params,
            )
        }
    }

    private fun parseTypeList(
        fileSize: Int,
        buf: ByteBuffer,
        off: Int,
        types: List<String>,
    ): List<String> {
        if (off <= 0 || off + 4 > fileSize) return emptyList()
        val count = buf.getInt(off)
        if (count <= 0 || !isTableInBounds(off + 4, count, 2, fileSize)) return emptyList()
        return List(count) { i ->
            val idx = buf.getShort(off + 4 + i * 2).toInt() and 0xFFFF
            types.getOrNull(idx) ?: "Ljava/lang/Object;"
        }
    }

    private data class CodeItemData(
        val registersSize: Int,
        val insSize: Int,
        val outsSize: Int,
        val instructions: ShortArray,
        val lineMappings: List<BytecodeLineMapping>,
    )

    private fun parseCodeItem(
        bytes: ByteArray,
        buf: ByteBuffer,
        codeOff: Int,
        warnings: MutableList<String>,
    ): CodeItemData {
        if (codeOff == 0) {
            return CodeItemData(0, 0, 0, ShortArray(0), emptyList())
        }
        if (codeOff < 0 || codeOff + 16 > bytes.size) {
            warnings += "code_item offset 0x${codeOff.toString(16)} is out of bounds."
            return CodeItemData(0, 0, 0, ShortArray(0), emptyList())
        }
        val registersSize = buf.getShort(codeOff).toInt() and 0xFFFF
        val insSize = buf.getShort(codeOff + 2).toInt() and 0xFFFF
        val outsSize = buf.getShort(codeOff + 4).toInt() and 0xFFFF
        val debugInfoOff = buf.getInt(codeOff + 8)
        val insnsSize = buf.getInt(codeOff + 12)
        if (insnsSize < 0 || codeOff + 16 + insnsSize.toLong() * 2L > bytes.size.toLong()) {
            warnings += "Instruction stream truncated (declared $insnsSize code units at 0x${codeOff.toString(16)})."
            return CodeItemData(registersSize, insSize, outsSize, ShortArray(0), emptyList())
        }
        val insns = ShortArray(insnsSize) { idx ->
            buf.getShort(codeOff + 16 + idx * 2)
        }
        val lineMappings = if (debugInfoOff > 0 && debugInfoOff < bytes.size) {
            parseDebugLineMappings(bytes, debugInfoOff, warnings)
        } else {
            emptyList()
        }
        return CodeItemData(
            registersSize = registersSize,
            insSize = insSize,
            outsSize = outsSize,
            instructions = insns,
            lineMappings = lineMappings,
        )
    }

    private fun parseDebugLineMappings(
        bytes: ByteArray,
        debugInfoOff: Int,
        warnings: MutableList<String>,
    ): List<BytecodeLineMapping> {
        return runCatching {
            val c = ByteCursor(bytes, debugInfoOff)
            var line = c.readUleb128()
            val paramCount = c.readUleb128().coerceAtMost(256)
            repeat(paramCount) { c.readUleb128() } // parameter_names (uleb128p1)
            var address = 0
            val mappings = mutableListOf<BytecodeLineMapping>()
            var guard = 0
            while (c.hasRemaining() && guard < 16_384) {
                guard++
                val opcode = c.readUByte()
                when (opcode) {
                    0x00 -> break // DBG_END_SEQUENCE
                    0x01 -> address += c.readUleb128() // DBG_ADVANCE_PC
                    0x02 -> line += c.readSleb128() // DBG_ADVANCE_LINE
                    0x03 -> { // DBG_START_LOCAL
                        c.readUleb128(); c.readUleb128(); c.readUleb128()
                    }
                    0x04 -> { // DBG_START_LOCAL_EXTENDED
                        c.readUleb128(); c.readUleb128(); c.readUleb128(); c.readUleb128()
                    }
                    0x05, 0x06 -> c.readUleb128() // DBG_END_LOCAL / DBG_RESTART_LOCAL
                    0x07, 0x08 -> Unit // PROLOGUE_END / EPILOGUE_BEGIN
                    0x09 -> c.readUleb128() // DBG_SET_FILE
                    else -> {
                        val adjusted = opcode - 0x0a
                        line += -4 + (adjusted % 15)
                        address += adjusted / 15
                        if (line > 0 && address >= 0) {
                            mappings += BytecodeLineMapping(bytecodeOffset = address, sourceLine = line)
                        }
                    }
                }
            }
            mappings
        }.getOrElse {
            warnings += "Malformed debug_info_item at 0x${debugInfoOff.toString(16)}; line numbers omitted."
            emptyList()
        }
    }

    private data class AnnotationDirectoryInfo(
        val classAnnotations: List<String> = emptyList(),
        val fieldAnnotations: Map<Int, List<String>> = emptyMap(),
        val methodAnnotations: Map<Int, List<String>> = emptyMap(),
    )

    private fun parseAnnotationsDirectory(
        bytes: ByteArray,
        buf: ByteBuffer,
        annotationsOff: Int,
        types: List<String>,
        maxDepth: Int,
    ): AnnotationDirectoryInfo {
        if (annotationsOff <= 0 || annotationsOff + 16 > bytes.size || maxDepth <= 0) {
            return AnnotationDirectoryInfo()
        }
        return runCatching {
            val classAnnOff = buf.getInt(annotationsOff)
            val fieldsSize = buf.getInt(annotationsOff + 4).coerceIn(0, 4096)
            val methodsSize = buf.getInt(annotationsOff + 8).coerceIn(0, 4096)
            val classAnns = parseAnnotationSet(bytes, buf, classAnnOff, types)
            val fieldMap = mutableMapOf<Int, List<String>>()
            val methodMap = mutableMapOf<Int, List<String>>()
            var pos = annotationsOff + 16
            repeat(fieldsSize) {
                if (pos + 8 <= bytes.size) {
                    val fIdx = buf.getInt(pos)
                    val setOff = buf.getInt(pos + 4)
                    val anns = parseAnnotationSet(bytes, buf, setOff, types)
                    if (anns.isNotEmpty()) fieldMap[fIdx] = anns
                    pos += 8
                }
            }
            repeat(methodsSize) {
                if (pos + 8 <= bytes.size) {
                    val mIdx = buf.getInt(pos)
                    val setOff = buf.getInt(pos + 4)
                    val anns = parseAnnotationSet(bytes, buf, setOff, types)
                    if (anns.isNotEmpty()) methodMap[mIdx] = anns
                    pos += 8
                }
            }
            AnnotationDirectoryInfo(classAnns, fieldMap, methodMap)
        }.getOrDefault(AnnotationDirectoryInfo())
    }

    private fun parseAnnotationSet(
        bytes: ByteArray,
        buf: ByteBuffer,
        setOff: Int,
        types: List<String>,
    ): List<String> {
        if (setOff <= 0 || setOff + 4 > bytes.size) return emptyList()
        val count = buf.getInt(setOff).coerceIn(0, 64)
        if (!isTableInBounds(setOff + 4, count, 4, bytes.size)) return emptyList()
        val result = mutableListOf<String>()
        for (i in 0 until count) {
            val itemOff = buf.getInt(setOff + 4 + i * 4)
            if (itemOff > 0 && itemOff + 2 < bytes.size) {
                val c = ByteCursor(bytes, itemOff + 1) // skip visibility byte
                val typeIdx = runCatching { c.readUleb128() }.getOrDefault(-1)
                types.getOrNull(typeIdx)?.let { desc ->
                    result += descriptorToJavaType(desc)
                }
            }
        }
        return result
    }

    private fun parseStaticEncodedArray(
        bytes: ByteArray,
        staticValuesOff: Int,
        strings: List<String>,
        types: List<String>,
        maxDepth: Int,
    ): List<String?> {
        if (staticValuesOff <= 0 || staticValuesOff >= bytes.size || maxDepth <= 0) return emptyList()
        return runCatching {
            val c = ByteCursor(bytes, staticValuesOff)
            val count = c.readUleb128().coerceIn(0, 512)
            List(count) { readEncodedValue(c, strings, types, maxDepth) }
        }.getOrDefault(emptyList())
    }

    private fun readEncodedValue(
        c: ByteCursor,
        strings: List<String>,
        types: List<String>,
        depthRemaining: Int,
    ): String? {
        if (depthRemaining <= 0 || !c.hasRemaining()) return null
        val header = c.readUByte()
        val valueType = header and 0x1F
        val valueArg = (header ushr 5) and 0x07
        val size = valueArg + 1
        return when (valueType) {
            0x00 -> c.readSignedInt(size).toString() // BYTE
            0x02 -> c.readSignedInt(size).toString() // SHORT
            0x03 -> "'\\u${c.readUnsignedInt(size).toString(16).padStart(4, '0')}'" // CHAR
            0x04 -> c.readSignedInt(size).toString() // INT
            0x06 -> "${c.readSignedLong(size)}L" // LONG
            0x10 -> "${java.lang.Float.intBitsToFloat(c.readRightZeroExtendedInt(size))}f" // FLOAT
            0x11 -> java.lang.Double.longBitsToDouble(c.readRightZeroExtendedLong(size)).toString() // DOUBLE
            0x17 -> {
                val idx = c.readUnsignedInt(size)
                strings.getOrNull(idx)?.let { "\"${escapeJavaString(it)}\"" }
            }
            0x18 -> {
                val idx = c.readUnsignedInt(size)
                types.getOrNull(idx)?.let { "${descriptorToJavaType(it)}.class" }
            }
            0x1c -> { // ARRAY
                val count = c.readUleb128().coerceIn(0, 64)
                val items = List(count) { readEncodedValue(c, strings, types, depthRemaining - 1) ?: "?" }
                "{${items.joinToString(", ")}}"
            }
            0x1e -> "null" // NULL
            0x1f -> if (valueArg != 0) "true" else "false" // BOOLEAN
            else -> {
                // Skip remaining payload safely for unsupported encoded types
                if (valueType in setOf(0x15, 0x16, 0x19, 0x1a, 0x1b)) {
                    c.skip(size)
                }
                null
            }
        }
    }

    private fun isTableInBounds(offset: Int, count: Int, itemBytes: Int, fileSize: Int): Boolean {
        if (count == 0) return true
        if (offset < 0 || count < 0) return false
        val end = offset.toLong() + count.toLong() * itemBytes.toLong()
        return end <= fileSize.toLong()
    }
}

class DexFormatException(val code: String, override val message: String) : Exception(message)
class DexLimitException(val code: String, override val message: String) : Exception(message)

internal class ByteCursor(
    private val data: ByteArray,
    var pos: Int = 0,
) {
    fun hasRemaining(): Boolean = pos < data.size

    fun readUByte(): Int {
        if (pos >= data.size) throw IndexOutOfBoundsException("Unexpected EOF at $pos")
        return data[pos++].toInt() and 0xFF
    }

    fun skip(n: Int) {
        if (pos + n > data.size || n < 0) throw IndexOutOfBoundsException("Skip out of bounds: $n at $pos")
        pos += n
    }

    fun readUleb128(): Int {
        var result = 0
        var shift = 0
        for (i in 0 until 5) {
            val b = readUByte()
            result = result or ((b and 0x7F) shl shift)
            if ((b and 0x80) == 0) return result
            shift += 7
        }
        throw IllegalArgumentException("Malformed ULEB128 sequence")
    }

    fun readSleb128(): Int {
        var result = 0
        var shift = 0
        var b: Int
        for (i in 0 until 5) {
            b = readUByte()
            result = result or ((b and 0x7F) shl shift)
            shift += 7
            if ((b and 0x80) == 0) {
                if (shift < 32 && (b and 0x40) != 0) {
                    result = result or (-(1 shl shift))
                }
                return result
            }
        }
        throw IllegalArgumentException("Malformed SLEB128 sequence")
    }

    fun readSignedInt(size: Int): Int {
        var result = 0
        for (i in 0 until size) {
            result = (result ushr 8) or (readUByte() shl 24)
        }
        return result shr ((4 - size) * 8)
    }

    fun readUnsignedInt(size: Int): Int {
        var result = 0
        for (i in 0 until size) {
            result = result or (readUByte() shl (i * 8))
        }
        return result
    }

    fun readSignedLong(size: Int): Long {
        var result = 0L
        for (i in 0 until size) {
            result = (result ushr 8) or (readUByte().toLong() shl 56)
        }
        return result shr ((8 - size) * 8)
    }

    fun readRightZeroExtendedInt(size: Int): Int {
        var result = 0
        for (i in 0 until size) {
            result = (result ushr 8) or (readUByte() shl 24)
        }
        return result
    }

    fun readRightZeroExtendedLong(size: Int): Long {
        var result = 0L
        for (i in 0 until size) {
            result = (result ushr 8) or (readUByte().toLong() shl 56)
        }
        return result
    }

    fun readMutf8(expectedUtf16Len: Int): String {
        val sb = StringBuilder(expectedUtf16Len.coerceIn(0, 1024))
        while (pos < data.size) {
            val a = data[pos++].toInt() and 0xFF
            if (a == 0) break
            when {
                a < 0x80 -> sb.append(a.toChar())
                (a and 0xE0) == 0xC0 && pos < data.size -> {
                    val b = data[pos++].toInt() and 0xFF
                    sb.append((((a and 0x1F) shl 6) or (b and 0x3F)).toChar())
                }
                (a and 0xF0) == 0xE0 && pos + 1 < data.size -> {
                    val b = data[pos++].toInt() and 0xFF
                    val c = data[pos++].toInt() and 0xFF
                    sb.append((((a and 0x0F) shl 12) or ((b and 0x3F) shl 6) or (c and 0x3F)).toChar())
                }
                else -> sb.append('?')
            }
        }
        return sb.toString()
    }
}

fun descriptorToJavaType(descriptor: String): String {
    if (descriptor.isEmpty()) return "void"
    var arrayDepth = 0
    while (arrayDepth < descriptor.length && descriptor[arrayDepth] == '[') {
        arrayDepth++
    }
    val base = descriptor.substring(arrayDepth)
    val baseName = when {
        base == "V" -> "void"
        base == "Z" -> "boolean"
        base == "B" -> "byte"
        base == "S" -> "short"
        base == "C" -> "char"
        base == "I" -> "int"
        base == "J" -> "long"
        base == "F" -> "float"
        base == "D" -> "double"
        base.startsWith("L") && base.endsWith(";") ->
            base.substring(1, base.length - 1).replace('/', '.')
        else -> base.replace('/', '.')
    }
    return if (arrayDepth == 0) baseName else baseName + "[]".repeat(arrayDepth)
}

fun formatAccessFlags(flags: Int, isClass: Boolean = false, isMethod: Boolean = false): String {
    val parts = mutableListOf<String>()
    if ((flags and 0x0001) != 0) parts += "public"
    if ((flags and 0x0002) != 0) parts += "private"
    if ((flags and 0x0004) != 0) parts += "protected"
    if ((flags and 0x0008) != 0) parts += "static"
    if ((flags and 0x0010) != 0) parts += "final"
    if (isMethod && (flags and 0x0020) != 0) parts += "synchronized"
    if (!isClass && !isMethod && (flags and 0x0040) != 0) parts += "volatile"
    if (!isClass && !isMethod && (flags and 0x0080) != 0) parts += "transient"
    if (isMethod && (flags and 0x0100) != 0) parts += "native"
    if (isClass && (flags and 0x0200) != 0) {
        parts += "interface"
    } else if ((flags and 0x0400) != 0) {
        parts += "abstract"
    }
    if ((flags and 0x1000) != 0) parts += "synthetic"
    if (isClass && (flags and 0x4000) != 0) parts += "enum"
    return parts.joinToString(" ")
}

fun escapeJavaString(raw: String): String = buildString(raw.length) {
    for (ch in raw) {
        when (ch) {
            '\\' -> append("\\\\")
            '"' -> append("\\\"")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (ch.code in 0x20..0x7E) append(ch) else append("\\u%04x".format(ch.code))
        }
    }
}
