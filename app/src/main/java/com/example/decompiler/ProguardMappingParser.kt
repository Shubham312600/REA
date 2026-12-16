package com.example.decompiler

enum class MappingValidationStatus(val label: String) {
    VALIDATED("Build Validated"),
    PARTIAL_OVERLAP("Partial Overlap"),
    UNVERIFIED_LOW_OVERLAP("Low Overlap (Unverified)"),
    BUILD_MISMATCH("Build / Package Mismatch"),
    EMPTY("Empty Mapping"),
}

data class MappingBuildValidation(
    val status: MappingValidationStatus,
    val matchedClassCount: Int,
    val totalMappedClassCount: Int,
    val matchedMemberCount: Int,
    val headerPackageName: String? = null,
    val headerVersionCode: Long? = null,
    val reason: String,
) {
    val isUsable: Boolean
        get() = status == MappingValidationStatus.VALIDATED || status == MappingValidationStatus.PARTIAL_OVERLAP
}

data class ProguardMethodMappingEntry(
    val obfuscatedOwnerFqcn: String,
    val originalOwnerFqcn: String,
    val obfuscatedName: String,
    val originalName: String,
    val originalOwnerOverride: String?,
    val originalReturnType: String,
    val originalParameters: List<String>,
    val originalJvmDescriptor: String,
    val obfuscatedJvmDescriptor: String,
    val obfuscatedLineRange: IntRange?,
    val originalLineRange: IntRange?,
) {
    val qualifiedOriginalTarget: String
        get() {
            val owner = originalOwnerOverride ?: originalOwnerFqcn
            return "$owner.$originalName(${originalParameters.joinToString(", ")})"
        }
}

data class ParsedProguardMapping(
    val classMap: Map<String, String>, // obfuscated FQCN -> original FQCN
    val fieldMap: Map<String, Map<String, String>>, // obfuscated FQCN -> (obfField -> origField)
    val methodMap: Map<String, Map<String, String>>, // obfuscated FQCN -> (obfMethodName[:jvmDesc] -> origMethodName)
    val methodEntriesByObfOwner: Map<String, List<ProguardMethodMappingEntry>> = emptyMap(),
    val headerPackageName: String? = null,
    val headerVersionCode: Long? = null,
    val classMappingCount: Int,
    val memberMappingCount: Int,
    val warnings: List<String> = emptyList(),
) {
    private val originalToObfClass: Map<String, String> by lazy {
        classMap.entries.associate { (obf, orig) -> orig to obf }
    }

    fun mapClassDescriptor(descriptor: String): String? {
        if (!descriptor.startsWith("L") || !descriptor.endsWith(";")) return null
        val obfFqcn = descriptor.substring(1, descriptor.length - 1).replace('/', '.')
        return classMap[obfFqcn]
    }

    fun findObfuscatedClassForOriginal(originalFqcn: String): String? =
        originalToObfClass[originalFqcn]

    fun mapFieldName(classDescriptor: String, obfFieldName: String): String? {
        if (!classDescriptor.startsWith("L") || !classDescriptor.endsWith(";")) return null
        val obfFqcn = classDescriptor.substring(1, classDescriptor.length - 1).replace('/', '.')
        return fieldMap[obfFqcn]?.get(obfFieldName)
    }

    fun findMethodEntries(
        classDescriptor: String,
        obfMethodName: String,
        jvmDescriptor: String?,
    ): List<ProguardMethodMappingEntry> {
        if (!classDescriptor.startsWith("L") || !classDescriptor.endsWith(";")) return emptyList()
        val obfFqcn = classDescriptor.substring(1, classDescriptor.length - 1).replace('/', '.')
        val all = methodEntriesByObfOwner[obfFqcn]?.filter { it.obfuscatedName == obfMethodName }.orEmpty()
        if (all.isEmpty()) return emptyList()
        if (jvmDescriptor.isNullOrBlank()) return all
        val exact = all.filter {
            it.obfuscatedJvmDescriptor == jvmDescriptor || it.originalJvmDescriptor == jvmDescriptor
        }
        return if (exact.isNotEmpty()) exact else all
    }

    fun mapMethodName(classDescriptor: String, obfMethodName: String, jvmDescriptor: String): String? {
        if (!classDescriptor.startsWith("L") || !classDescriptor.endsWith(";")) return null
        val obfFqcn = classDescriptor.substring(1, classDescriptor.length - 1).replace('/', '.')
        val exactEntries = findMethodEntries(classDescriptor, obfMethodName, jvmDescriptor)
        val nonInlineEntry = exactEntries.firstOrNull { it.originalOwnerOverride == null }
        if (nonInlineEntry != null) return nonInlineEntry.originalName
        if (exactEntries.isNotEmpty()) return exactEntries.first().originalName

        val perClass = methodMap[obfFqcn] ?: return null
        return perClass["$obfMethodName:$jvmDescriptor"] ?: perClass[obfMethodName]
    }

    /**
     * Validates that this mapping file genuinely corresponds to the inspected APK build rather than
     * trusting arbitrary parsed syntax.
     */
    fun validateAgainstProject(
        projectPackageName: String?,
        projectVersionCode: Long?,
        classes: List<DecompiledClassRecord>,
    ): MappingBuildValidation {
        if (classMap.isEmpty()) {
            return MappingBuildValidation(
                status = MappingValidationStatus.EMPTY,
                matchedClassCount = 0,
                totalMappedClassCount = 0,
                matchedMemberCount = 0,
                headerPackageName = headerPackageName,
                headerVersionCode = headerVersionCode,
                reason = "Mapping file contains no class entries.",
            )
        }

        if (!headerPackageName.isNullOrBlank() &&
            !projectPackageName.isNullOrBlank() &&
            headerPackageName != projectPackageName
        ) {
            return MappingBuildValidation(
                status = MappingValidationStatus.BUILD_MISMATCH,
                matchedClassCount = 0,
                totalMappedClassCount = classMap.size,
                matchedMemberCount = 0,
                headerPackageName = headerPackageName,
                headerVersionCode = headerVersionCode,
                reason = "Mapping header package '$headerPackageName' does not match project package '$projectPackageName'.",
            )
        }

        if (headerVersionCode != null &&
            projectVersionCode != null &&
            headerVersionCode > 0L &&
            projectVersionCode > 0L &&
            headerVersionCode != projectVersionCode
        ) {
            return MappingBuildValidation(
                status = MappingValidationStatus.BUILD_MISMATCH,
                matchedClassCount = 0,
                totalMappedClassCount = classMap.size,
                matchedMemberCount = 0,
                headerPackageName = headerPackageName,
                headerVersionCode = headerVersionCode,
                reason = "Mapping header versionCode ($headerVersionCode) does not match APK versionCode ($projectVersionCode).",
            )
        }

        val dexClassByFqcn = classes.associateBy { it.displayName }
        var matchedClasses = 0
        var matchedMembers = 0
        for ((obfFqcn, _) in classMap) {
            val dexClass = dexClassByFqcn[obfFqcn] ?: continue
            matchedClasses++
            val dexMethodKeys = dexClass.methods.map { "${it.name}:${it.descriptor}" }.toSet()
            val dexMethodNames = dexClass.methods.map { it.name }.toSet()
            val dexFieldNames = dexClass.fields.map { it.name }.toSet()

            methodEntriesByObfOwner[obfFqcn]?.forEach { mEntry ->
                if ("${mEntry.obfuscatedName}:${mEntry.obfuscatedJvmDescriptor}" in dexMethodKeys ||
                    mEntry.obfuscatedName in dexMethodNames
                ) {
                    matchedMembers++
                }
            }
            fieldMap[obfFqcn]?.keys?.forEach { obfField ->
                if (obfField in dexFieldNames) {
                    matchedMembers++
                }
            }
        }

        if (classes.isNotEmpty() && matchedClasses == 0) {
            return MappingBuildValidation(
                status = MappingValidationStatus.BUILD_MISMATCH,
                matchedClassCount = 0,
                totalMappedClassCount = classMap.size,
                matchedMemberCount = 0,
                headerPackageName = headerPackageName,
                headerVersionCode = headerVersionCode,
                reason = "None of the ${classMap.size} obfuscated class names in the mapping file match any DEX class in this APK.",
            )
        }

        val overlapRatio = if (classMap.isNotEmpty()) matchedClasses.toDouble() / classMap.size.toDouble() else 0.0
        val status = when {
            classes.isEmpty() -> MappingValidationStatus.UNVERIFIED_LOW_OVERLAP
            matchedClasses >= 1 && (overlapRatio >= 0.4 || matchedMembers > 0) -> MappingValidationStatus.VALIDATED
            matchedClasses >= 1 && overlapRatio >= 0.15 -> MappingValidationStatus.PARTIAL_OVERLAP
            else -> MappingValidationStatus.UNVERIFIED_LOW_OVERLAP
        }

        val reason = when (status) {
            MappingValidationStatus.VALIDATED ->
                "Validated $matchedClasses/${classMap.size} mapped classes and $matchedMembers member signature(s) against DEX."
            MappingValidationStatus.PARTIAL_OVERLAP ->
                "Partially validated ($matchedClasses/${classMap.size} classes matched DEX; some entries may belong to stripped code)."
            MappingValidationStatus.UNVERIFIED_LOW_OVERLAP ->
                "Low overlap ($matchedClasses/${classMap.size} classes matched); verify this mapping came from the exact APK build."
            MappingValidationStatus.BUILD_MISMATCH, MappingValidationStatus.EMPTY -> ""
        }

        return MappingBuildValidation(
            status = status,
            matchedClassCount = matchedClasses,
            totalMappedClassCount = classMap.size,
            matchedMemberCount = matchedMembers,
            headerPackageName = headerPackageName,
            headerVersionCode = headerVersionCode,
            reason = reason,
        )
    }
}

/**
 * Parses standard R8 / ProGuard mapping.txt files while preserving overload signatures,
 * R8 inlined line ranges, and optional header metadata.
 * Mapping is strictly opt-in and never invents symbol names not present in the file.
 */
object ProguardMappingParser {

    private val CLASS_LINE = Regex("""^([A-Za-z0-9_.$]+)\s*->\s*([A-Za-z0-9_.$]+):\s*$""")
    private val METHOD_LINE = Regex(
        """^(?:(\d+):(\d+):)?([^\s]+)\s+([A-Za-z0-9_.<>$]+)\(([^)]*)\)(?::(\d+)(?::(\d+))?)?\s*->\s*([A-Za-z0-9_<>$]+)\s*$""",
    )
    private val FIELD_LINE = Regex("""^([^\s]+)\s+([A-Za-z0-9_$]+)\s*->\s*([A-Za-z0-9_$]+)\s*$""")
    private val HEADER_PACKAGE = Regex("""^#\s*(?:package|application_id|app_id)\s*:\s*([A-Za-z0-9_.]+)\s*$""", RegexOption.IGNORE_CASE)
    private val HEADER_VERSION_CODE = Regex("""^#\s*(?:version_code|versionCode)\s*:\s*(\d+)\s*$""", RegexOption.IGNORE_CASE)

    fun parse(content: String, maxLines: Int = 250_000): ParsedProguardMapping {
        val classMap = LinkedHashMap<String, String>()
        val fieldMap = LinkedHashMap<String, MutableMap<String, String>>()
        val methodMap = LinkedHashMap<String, MutableMap<String, String>>()
        val rawMethods = ArrayList<RawMethodEntry>()
        val warnings = mutableListOf<String>()

        var headerPackage: String? = null
        var headerVersionCode: Long? = null
        var currentObfClass: String? = null
        var currentOrigClass: String? = null
        var memberCount = 0
        var lineCount = 0

        for (rawLine in content.lineSequence()) {
            lineCount++
            if (lineCount > maxLines) {
                warnings += "Mapping file exceeded $maxLines lines; remaining lines skipped."
                break
            }
            val trimmed = rawLine.trim()
            if (trimmed.isEmpty()) continue
            if (trimmed.startsWith("#")) {
                HEADER_PACKAGE.matchEntire(trimmed)?.let { m ->
                    if (headerPackage == null) headerPackage = m.groupValues[1]
                }
                HEADER_VERSION_CODE.matchEntire(trimmed)?.let { m ->
                    if (headerVersionCode == null) headerVersionCode = m.groupValues[1].toLongOrNull()
                }
                continue
            }

            val isIndented = rawLine.startsWith(" ") || rawLine.startsWith("\t")
            if (!isIndented) {
                val match = CLASS_LINE.matchEntire(trimmed)
                if (match != null) {
                    val origClass = match.groupValues[1]
                    val obfClass = match.groupValues[2]
                    classMap[obfClass] = origClass
                    currentObfClass = obfClass
                    currentOrigClass = origClass
                } else {
                    currentObfClass = null
                    currentOrigClass = null
                }
            } else {
                val obfOwner = currentObfClass ?: continue
                val origOwner = currentOrigClass ?: obfOwner
                val mMatch = METHOD_LINE.matchEntire(trimmed)
                if (mMatch != null) {
                    val obfStart = mMatch.groupValues[1].toIntOrNull()
                    val obfEnd = mMatch.groupValues[2].toIntOrNull()
                    val origReturnType = mMatch.groupValues[3]
                    val origMethodExpr = mMatch.groupValues[4]
                    val rawParams = mMatch.groupValues[5].trim()
                    val origLineStart = mMatch.groupValues[6].toIntOrNull()
                    val origLineEnd = mMatch.groupValues[7].toIntOrNull()
                    val obfName = mMatch.groupValues[8]

                    val lastDot = origMethodExpr.lastIndexOf('.')
                    val origOwnerOverride = if (lastDot > 0) origMethodExpr.substring(0, lastDot) else null
                    val origName = if (lastDot > 0) origMethodExpr.substring(lastDot + 1) else origMethodExpr
                    val params = if (rawParams.isEmpty()) {
                        emptyList()
                    } else {
                        rawParams.split(',').map { it.trim() }.filter { it.isNotEmpty() }
                    }
                    val obfRange = if (obfStart != null && obfEnd != null) obfStart..obfEnd else null
                    val origRange = if (origLineStart != null) {
                        origLineStart..(origLineEnd ?: origLineStart)
                    } else {
                        null
                    }

                    rawMethods += RawMethodEntry(
                        obfuscatedOwnerFqcn = obfOwner,
                        originalOwnerFqcn = origOwner,
                        obfuscatedName = obfName,
                        originalName = origName,
                        originalOwnerOverride = origOwnerOverride,
                        originalReturnType = origReturnType,
                        originalParameters = params,
                        obfuscatedLineRange = obfRange,
                        originalLineRange = origRange,
                    )
                    memberCount++
                    continue
                }
                val fMatch = FIELD_LINE.matchEntire(trimmed)
                if (fMatch != null) {
                    val origField = fMatch.groupValues[2]
                    val obfField = fMatch.groupValues[3]
                    val bucket = fieldMap.getOrPut(obfOwner) { LinkedHashMap() }
                    bucket[obfField] = origField
                    memberCount++
                }
            }
        }

        val origToObfClass = classMap.entries.associate { (obf, orig) -> orig to obf }
        val entriesByOwner = LinkedHashMap<String, MutableList<ProguardMethodMappingEntry>>()

        for (raw in rawMethods) {
            val origJvm = buildJvmDescriptor(raw.originalParameters, raw.originalReturnType, null)
            val obfJvm = buildJvmDescriptor(raw.originalParameters, raw.originalReturnType, origToObfClass)
            val entry = ProguardMethodMappingEntry(
                obfuscatedOwnerFqcn = raw.obfuscatedOwnerFqcn,
                originalOwnerFqcn = raw.originalOwnerFqcn,
                obfuscatedName = raw.obfuscatedName,
                originalName = raw.originalName,
                originalOwnerOverride = raw.originalOwnerOverride,
                originalReturnType = raw.originalReturnType,
                originalParameters = raw.originalParameters,
                originalJvmDescriptor = origJvm,
                obfuscatedJvmDescriptor = obfJvm,
                obfuscatedLineRange = raw.obfuscatedLineRange,
                originalLineRange = raw.originalLineRange,
            )
            entriesByOwner.getOrPut(raw.obfuscatedOwnerFqcn) { mutableListOf() }.add(entry)
            val bucket = methodMap.getOrPut(raw.obfuscatedOwnerFqcn) { LinkedHashMap() }
            if (raw.originalOwnerOverride == null) {
                bucket["${raw.obfuscatedName}:$obfJvm"] = raw.originalName
                if (origJvm != obfJvm) {
                    bucket.putIfAbsent("${raw.obfuscatedName}:$origJvm", raw.originalName)
                }
                bucket.putIfAbsent(raw.obfuscatedName, raw.originalName)
            }
        }

        return ParsedProguardMapping(
            classMap = classMap,
            fieldMap = fieldMap,
            methodMap = methodMap,
            methodEntriesByObfOwner = entriesByOwner,
            headerPackageName = headerPackage,
            headerVersionCode = headerVersionCode,
            classMappingCount = classMap.size,
            memberMappingCount = memberCount,
            warnings = warnings,
        )
    }

    private fun buildJvmDescriptor(
        params: List<String>,
        returnType: String,
        origToObfClass: Map<String, String>?,
    ): String = buildString {
        append('(')
        params.forEach { append(javaTypeToJvmDescriptor(it, origToObfClass)) }
        append(')')
        append(javaTypeToJvmDescriptor(returnType, origToObfClass))
    }

    private fun javaTypeToJvmDescriptor(
        javaType: String,
        origToObfClass: Map<String, String>?,
    ): String {
        var t = javaType.trim()
        val arrayDims = StringBuilder()
        while (t.endsWith("[]")) {
            arrayDims.append('[')
            t = t.removeSuffix("[]").trim()
        }
        val base = when (t) {
            "void" -> "V"
            "boolean" -> "Z"
            "byte" -> "B"
            "short" -> "S"
            "char" -> "C"
            "int" -> "I"
            "long" -> "J"
            "float" -> "F"
            "double" -> "D"
            else -> {
                val mapped = origToObfClass?.get(t) ?: t
                "L${mapped.replace('.', '/')};"
            }
        }
        return "$arrayDims$base"
    }

    private data class RawMethodEntry(
        val obfuscatedOwnerFqcn: String,
        val originalOwnerFqcn: String,
        val obfuscatedName: String,
        val originalName: String,
        val originalOwnerOverride: String?,
        val originalReturnType: String,
        val originalParameters: List<String>,
        val obfuscatedLineRange: IntRange?,
        val originalLineRange: IntRange?,
    )
}

