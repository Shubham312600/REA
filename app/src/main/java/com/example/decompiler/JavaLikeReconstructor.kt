package com.example.decompiler

data class JavaReconstructionResult(
    val javaDocument: String,
    val methodLineStarts: Map<String, Int>,
    val isPartialOrApproximate: Boolean,
    val hasLineNumbers: Boolean,
    val isObfuscatedHeuristic: Boolean,
)

/**
 * Generates an honest, navigable Java-like reconstructed representation from parsed DEX
 * structures and disassembled Dalvik instructions. Never claims output is original source
 * and never invents line numbers or unverified symbol names.
 */
object JavaLikeReconstructor {

    const val RECONSTRUCTION_DISCLAIMER =
        "RECONSTRUCTED / DECOMPILED OUTPUT — NOT ORIGINAL SOURCE CODE. Derived statically from Dalvik bytecode; inspect Smali for exact instruction semantics."

    fun reconstructClass(
        parsedClass: ParsedDexClass,
        dex: ParsedDexFile,
        disassembledMethods: Map<String, DisassembledMethodResult>,
        activeMapping: ParsedProguardMapping? = null,
    ): JavaReconstructionResult {
        val lines = mutableListOf<String>()
        val methodLineStarts = mutableMapOf<String, Int>()

        val originalFullName = descriptorToJavaType(parsedClass.descriptor)
        val mappedFullName = activeMapping?.mapClassDescriptor(parsedClass.descriptor)
        val effectiveFullName = mappedFullName ?: originalFullName
        val pkgName = effectiveFullName.substringBeforeLast('.', "")
        val simpleName = effectiveFullName.substringAfterLast('.')
        val isObfuscated = detectObfuscatedName(originalFullName, parsedClass)
        val anyLineNumbers = parsedClass.methods.any { it.lineMappings.isNotEmpty() }
        var isApproximate = parsedClass.diagnostics.any {
            it.severity != DecompilerDiagnosticSeverity.INFO
        }

        // Honest header banner
        lines += "/*"
        lines += " * $RECONSTRUCTION_DISCLAIMER"
        lines += " * Origin DEX: ${dex.dexFileName} (DEX v${dex.dexVersion})"
        lines += " * Original descriptor: ${parsedClass.descriptor}"
        if (parsedClass.sourceFileName != null) {
            lines += " * Recorded .source metadata: ${parsedClass.sourceFileName}"
        } else {
            lines += " * Recorded .source metadata: absent"
        }
        if (!anyLineNumbers) {
            lines += " * Line numbers: absent in DEX debug info (no line numbers invented)"
        }
        if (mappedFullName != null && mappedFullName != originalFullName) {
            lines += " * Opt-in R8/ProGuard mapping applied: $originalFullName -> $mappedFullName"
        } else if (isObfuscated) {
            lines += " * Naming notice: Short/obfuscated identifiers detected; original names are not recovered without a matching mapping file."
        }
        lines += " */"
        if (pkgName.isNotEmpty()) {
            lines += "package $pkgName;"
            lines += ""
        }

        parsedClass.annotations.forEach { ann ->
            lines += "@${shortTypeName(ann)}"
        }

        val accessStr = formatAccessFlags(parsedClass.accessFlags, isClass = true)
        val kindKeyword = when {
            (parsedClass.accessFlags and 0x0200) != 0 -> "" // "interface" already in accessStr
            (parsedClass.accessFlags and 0x4000) != 0 -> "" // "enum" already in accessStr
            else -> "class"
        }
        val headerBuilder = StringBuilder()
        if (accessStr.isNotBlank()) headerBuilder.append(accessStr).append(' ')
        if (kindKeyword.isNotBlank()) headerBuilder.append(kindKeyword).append(' ')
        headerBuilder.append(simpleName)

        parsedClass.superClassDescriptor?.takeIf { it != "Ljava/lang/Object;" }?.let { sup ->
            val supJava = activeMapping?.mapClassDescriptor(sup) ?: descriptorToJavaType(sup)
            headerBuilder.append(" extends ").append(supJava)
        }
        if (parsedClass.interfaceDescriptors.isNotEmpty()) {
            val ifaces = parsedClass.interfaceDescriptors.joinToString(", ") { iface ->
                activeMapping?.mapClassDescriptor(iface) ?: descriptorToJavaType(iface)
            }
            val kw = if ((parsedClass.accessFlags and 0x0200) != 0) " extends " else " implements "
            headerBuilder.append(kw).append(ifaces)
        }
        headerBuilder.append(" {")
        lines += headerBuilder.toString()

        // Fields
        if (parsedClass.fields.isNotEmpty()) {
            lines += ""
            parsedClass.fields.forEach { field ->
                field.annotations.forEach { ann ->
                    lines += "    @${shortTypeName(ann)}"
                }
                val fAccess = formatAccessFlags(field.accessFlags)
                val fType = mapTypeDescriptor(field.typeDescriptor, activeMapping)
                val mappedField = activeMapping?.mapFieldName(parsedClass.descriptor, field.name)
                val fName = mappedField ?: field.name
                val initPart = field.initialValue?.let { " = $it" }.orEmpty()
                val origNote = if (mappedField != null && mappedField != field.name) " /* obf: ${field.name} */" else ""
                lines += "    ${if (fAccess.isNotBlank()) "$fAccess " else ""}$fType $fName$initPart;$origNote"
            }
        }

        // Methods
        parsedClass.methods.forEach { method ->
            lines += ""
            val key = DalvikDisassembler.methodKey(parsedClass.descriptor, method)
            method.annotations.forEach { ann ->
                lines += "    @${shortTypeName(ann)}"
            }
            methodLineStarts[key] = lines.size + 1

            val mAccess = formatAccessFlags(method.accessFlags, isMethod = true)
            val isStatic = (method.accessFlags and 0x0008) != 0
            val mappedMethod = activeMapping?.mapMethodName(parsedClass.descriptor, method.name, method.descriptor)
            val displayMethodName = when {
                method.name == "<init>" -> simpleName
                method.name == "<clinit>" -> "static"
                else -> mappedMethod ?: method.name
            }
            val paramStartReg = (method.registersSize - method.insSize).coerceAtLeast(0)
            val paramsFormatted = method.parameterTypeDescriptors.mapIndexed { idx, pDesc ->
                val regIdx = paramStartReg + (if (isStatic) idx else idx + 1)
                "${mapTypeDescriptor(pDesc, activeMapping)} p$idx /* v$regIdx */"
            }.joinToString(", ")

            val signatureLine = if (method.name == "<clinit>") {
                "    static { // <clinit> @0x${method.codeOffset.toString(16)}"
            } else if (method.name == "<init>") {
                "    ${if (mAccess.isNotBlank()) "$mAccess " else ""}$simpleName($paramsFormatted)" +
                    if (method.codeOffset == 0) ";" else " {"
            } else {
                val retType = mapTypeDescriptor(method.returnTypeDescriptor, activeMapping)
                val obfComment = if (mappedMethod != null && mappedMethod != method.name) " /* obf: ${method.name} */" else ""
                "    ${if (mAccess.isNotBlank()) "$mAccess " else ""}$retType $displayMethodName($paramsFormatted)$obfComment" +
                    if (method.codeOffset == 0) ";" else " {"
            }
            lines += signatureLine

            if (method.codeOffset != 0) {
                val disasm = disassembledMethods[key]
                if (disasm == null) {
                    isApproximate = true
                    lines += "        /* Disassembly unavailable; inspect Smali */"
                } else {
                    if (disasm.unsupportedCount > 0 || method.warnings.isNotEmpty()) {
                        isApproximate = true
                    }
                    if (method.lineMappings.isEmpty()) {
                        lines += "        // Debug line numbers unavailable in DEX; bytecode offsets shown"
                    }
                    val lineByOffset = method.lineMappings.associate { it.bytecodeOffset to it.sourceLine }
                    val branchTargets = disasm.instructions.mapNotNull { it.branchTargetOffset }.toSet()
                    val regExpr = mutableMapOf<Int, String>()
                    if (!isStatic && method.registersSize > 0) {
                        regExpr[paramStartReg] = "this"
                    }
                    method.parameterTypeDescriptors.forEachIndexed { idx, _ ->
                        val r = paramStartReg + (if (isStatic) idx else idx + 1)
                        regExpr[r] = "p$idx"
                    }
                    var lastInvokeResult: String? = null

                    disasm.instructions.forEach { insn ->
                        if (insn.offset in branchTargets) {
                            lines += "        L_${insn.offset.toString(16)}:"
                        }
                        lineByOffset[insn.offset]?.let { srcLine ->
                            lines += "        // source line $srcLine (bytecode @0x${insn.offset.toString(16)})"
                        }
                        val stmt = translateInstructionToJavaLike(
                            insn = insn,
                            regExpr = regExpr,
                            lastInvokeResult = lastInvokeResult,
                            activeMapping = activeMapping,
                        )
                        if (insn.methodRef != null) {
                            lastInvokeResult = stmt.invokeCallExpr
                        } else if (insn.mnemonic.startsWith("move-result")) {
                            lastInvokeResult = null
                        }
                        stmt.lines.forEach { line -> lines += "        $line" }
                    }
                }
                lines += "    }"
            }
        }

        lines += "}"
        return JavaReconstructionResult(
            javaDocument = lines.joinToString("\n"),
            methodLineStarts = methodLineStarts,
            isPartialOrApproximate = isApproximate,
            hasLineNumbers = anyLineNumbers,
            isObfuscatedHeuristic = isObfuscated,
        )
    }

    private data class TranslatedStmt(
        val lines: List<String>,
        val invokeCallExpr: String? = null,
    )

    private fun translateInstructionToJavaLike(
        insn: DecodedInstruction,
        regExpr: MutableMap<Int, String>,
        lastInvokeResult: String?,
        activeMapping: ParsedProguardMapping?,
    ): TranslatedStmt {
        fun reg(r: Int?): String = if (r == null) "?" else (regExpr[r] ?: "v$r")

        if (insn.isUnsupported) {
            return TranslatedStmt(
                listOf("/* UNSUPPORTED BYTECODE @0x${insn.offset.toString(16)}: ${insn.smaliText} — inspect Smali */"),
            )
        }

        val m = insn.mnemonic
        return when {
            m == "nop" -> TranslatedStmt(emptyList())
            m.startsWith("const-string") -> {
                val r = insn.destReg ?: 0
                val lit = "\"${escapeJavaString(insn.stringValue.orEmpty())}\""
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("String v$r = $lit;"))
            }
            m == "const-class" -> {
                val r = insn.destReg ?: 0
                val t = mapTypeDescriptor(insn.typeDescriptor.orEmpty(), activeMapping)
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("Class<?> v$r = $t.class;"))
            }
            m.startsWith("const-wide") -> {
                val r = insn.destReg ?: 0
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("long v$r = ${insn.literalValue ?: 0L}L;"))
            }
            m.startsWith("const") -> {
                val r = insn.destReg ?: 0
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("int v$r = ${insn.literalValue ?: 0L};"))
            }
            m.startsWith("move-result") -> {
                val r = insn.destReg ?: 0
                regExpr[r] = "v$r"
                val rhs = lastInvokeResult ?: "/* callResult */"
                TranslatedStmt(listOf("var v$r = $rhs;"))
            }
            m == "move-exception" -> {
                val r = insn.destReg ?: 0
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("Throwable v$r = /* caughtException */;"))
            }
            m.startsWith("move") -> {
                val dst = insn.destReg ?: 0
                val src = reg(insn.srcRegA)
                regExpr[dst] = "v$dst"
                TranslatedStmt(listOf("var v$dst = $src;"))
            }
            m == "return-void" -> TranslatedStmt(listOf("return;"))
            m.startsWith("return") -> TranslatedStmt(listOf("return ${reg(insn.srcRegA)};"))
            m == "throw" -> TranslatedStmt(listOf("throw ${reg(insn.srcRegA)};"))
            m == "new-instance" -> {
                val r = insn.destReg ?: 0
                val t = mapTypeDescriptor(insn.typeDescriptor.orEmpty(), activeMapping)
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("$t v$r = /* allocate */ new $t();"))
            }
            m == "new-array" -> {
                val r = insn.destReg ?: 0
                val t = mapTypeDescriptor(insn.typeDescriptor.orEmpty(), activeMapping)
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("$t v$r = new ${t.removeSuffix("[]")}[${reg(insn.srcRegA)}];"))
            }
            m == "array-length" -> {
                val r = insn.destReg ?: 0
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("int v$r = ${reg(insn.srcRegA)}.length;"))
            }
            m == "check-cast" -> {
                val r = insn.destReg ?: 0
                val t = mapTypeDescriptor(insn.typeDescriptor.orEmpty(), activeMapping)
                TranslatedStmt(listOf("${reg(r)} = ($t) ${reg(r)};"))
            }
            m == "instance-of" -> {
                val r = insn.destReg ?: 0
                val t = mapTypeDescriptor(insn.typeDescriptor.orEmpty(), activeMapping)
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("boolean v$r = ${reg(insn.srcRegA)} instanceof $t;"))
            }
            m.startsWith("iget") -> {
                val r = insn.destReg ?: 0
                val ref = insn.fieldRef
                val fname = ref?.let { activeMapping?.mapFieldName(it.classDescriptor, it.name) ?: it.name } ?: "field"
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("var v$r = ${reg(insn.srcRegA)}.$fname;"))
            }
            m.startsWith("iput") -> {
                val ref = insn.fieldRef
                val fname = ref?.let { activeMapping?.mapFieldName(it.classDescriptor, it.name) ?: it.name } ?: "field"
                TranslatedStmt(listOf("${reg(insn.srcRegA)}.$fname = ${reg(insn.destReg)};"))
            }
            m.startsWith("sget") -> {
                val r = insn.destReg ?: 0
                val ref = insn.fieldRef
                val owner = ref?.let { shortTypeName(activeMapping?.mapClassDescriptor(it.classDescriptor) ?: descriptorToJavaType(it.classDescriptor)) } ?: "Type"
                val fname = ref?.let { activeMapping?.mapFieldName(it.classDescriptor, it.name) ?: it.name } ?: "field"
                regExpr[r] = "v$r"
                TranslatedStmt(listOf("var v$r = $owner.$fname;"))
            }
            m.startsWith("sput") -> {
                val ref = insn.fieldRef
                val owner = ref?.let { shortTypeName(activeMapping?.mapClassDescriptor(it.classDescriptor) ?: descriptorToJavaType(it.classDescriptor)) } ?: "Type"
                val fname = ref?.let { activeMapping?.mapFieldName(it.classDescriptor, it.name) ?: it.name } ?: "field"
                TranslatedStmt(listOf("$owner.$fname = ${reg(insn.destReg)};"))
            }
            m.startsWith("invoke-") -> {
                val ref = insn.methodRef
                val isStaticCall = m.startsWith("invoke-static")
                val owner = ref?.let {
                    shortTypeName(activeMapping?.mapClassDescriptor(it.classDescriptor) ?: descriptorToJavaType(it.classDescriptor))
                } ?: "Target"
                val mName = ref?.let {
                    activeMapping?.mapMethodName(it.classDescriptor, it.name, it.jvmDescriptor) ?: it.name
                } ?: "call"
                val args = insn.argRegs
                val callExpr = if (isStaticCall) {
                    "$owner.$mName(${args.joinToString(", ") { reg(it) }})"
                } else {
                    val receiver = args.firstOrNull()?.let { reg(it) } ?: "this"
                    val callArgs = args.drop(1).joinToString(", ") { reg(it) }
                    if (mName == "<init>") "$receiver.<init>($callArgs)" else "$receiver.$mName($callArgs)"
                }
                val isVoid = ref?.returnTypeDescriptor == "V"
                if (isVoid) {
                    TranslatedStmt(listOf("$callExpr;"), invokeCallExpr = null)
                } else {
                    TranslatedStmt(listOf("$callExpr; // result consumed by next move-result if used"), invokeCallExpr = callExpr)
                }
            }
            m.startsWith("if-") -> {
                val target = "L_${(insn.branchTargetOffset ?: 0).toString(16)}"
                val cond = when (m) {
                    "if-eq" -> "${reg(insn.srcRegA)} == ${reg(insn.srcRegB)}"
                    "if-ne" -> "${reg(insn.srcRegA)} != ${reg(insn.srcRegB)}"
                    "if-lt" -> "${reg(insn.srcRegA)} < ${reg(insn.srcRegB)}"
                    "if-ge" -> "${reg(insn.srcRegA)} >= ${reg(insn.srcRegB)}"
                    "if-gt" -> "${reg(insn.srcRegA)} > ${reg(insn.srcRegB)}"
                    "if-le" -> "${reg(insn.srcRegA)} <= ${reg(insn.srcRegB)}"
                    "if-eqz" -> "${reg(insn.srcRegA)} == 0"
                    "if-nez" -> "${reg(insn.srcRegA)} != 0"
                    "if-ltz" -> "${reg(insn.srcRegA)} < 0"
                    "if-gez" -> "${reg(insn.srcRegA)} >= 0"
                    "if-gtz" -> "${reg(insn.srcRegA)} > 0"
                    "if-lez" -> "${reg(insn.srcRegA)} <= 0"
                    else -> insn.smaliText
                }
                TranslatedStmt(listOf("if ($cond) goto $target;"))
            }
            m.startsWith("goto") -> {
                val target = "L_${(insn.branchTargetOffset ?: 0).toString(16)}"
                TranslatedStmt(listOf("goto $target;"))
            }
            m.startsWith("add-") || m.startsWith("sub-") || m.startsWith("mul-") ||
                m.startsWith("div-") || m.startsWith("rem-") || m.startsWith("and-") ||
                m.startsWith("or-") || m.startsWith("xor-") || m.startsWith("shl-") ||
                m.startsWith("shr-") || m.startsWith("ushr-") -> {
                val op = when {
                    m.startsWith("add-") -> "+"
                    m.startsWith("sub-") -> "-"
                    m.startsWith("mul-") -> "*"
                    m.startsWith("div-") -> "/"
                    m.startsWith("rem-") -> "%"
                    m.startsWith("and-") -> "&"
                    m.startsWith("or-") -> "|"
                    m.startsWith("xor-") -> "^"
                    m.startsWith("shl-") -> "<<"
                    m.startsWith("shr-") -> ">>"
                    else -> ">>>"
                }
                val dst = insn.destReg ?: 0
                val rhs = insn.literalValue?.toString() ?: reg(insn.srcRegB)
                regExpr[dst] = "v$dst"
                TranslatedStmt(listOf("var v$dst = ${reg(insn.srcRegA)} $op $rhs;"))
            }
            else -> TranslatedStmt(listOf("/* ${insn.smaliText} */"))
        }
    }

    private fun mapTypeDescriptor(desc: String, activeMapping: ParsedProguardMapping?): String {
        if (activeMapping == null) return descriptorToJavaType(desc)
        var depth = 0
        while (depth < desc.length && desc[depth] == '[') depth++
        val base = desc.substring(depth)
        val mapped = activeMapping.mapClassDescriptor(base) ?: descriptorToJavaType(base)
        return if (depth == 0) mapped else mapped + "[]".repeat(depth)
    }

    private fun shortTypeName(fqcn: String): String = fqcn.substringAfterLast('.')

    private fun detectObfuscatedName(fullName: String, parsedClass: ParsedDexClass): Boolean {
        val simple = fullName.substringAfterLast('.').substringBefore('$')
        if (simple.length <= 2 && simple.all { it.isLetter() }) return true
        val segments = fullName.split('.')
        val shortSegments = segments.count { it.length == 1 && it[0].isLetter() }
        if (shortSegments >= 2) return true
        val shortMethods = parsedClass.methods.count {
            !it.name.startsWith("<") && it.name.length == 1 && it.name[0].isLetter()
        }
        return shortMethods >= 2
    }
}
