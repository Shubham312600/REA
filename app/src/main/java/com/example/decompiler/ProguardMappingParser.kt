package com.example.decompiler

data class ParsedProguardMapping(
    val classMap: Map<String, String>, // obfuscated FQCN -> original FQCN
    val fieldMap: Map<String, Map<String, String>>, // obfuscated FQCN -> (obfField -> origField)
    val methodMap: Map<String, Map<String, String>>, // obfuscated FQCN -> (obfMethodName -> origMethodName)
    val classMappingCount: Int,
    val memberMappingCount: Int,
    val warnings: List<String> = emptyList(),
) {
    fun mapClassDescriptor(descriptor: String): String? {
        if (!descriptor.startsWith("L") || !descriptor.endsWith(";")) return null
        val obfFqcn = descriptor.substring(1, descriptor.length - 1).replace('/', '.')
        return classMap[obfFqcn]
    }

    fun mapFieldName(classDescriptor: String, obfFieldName: String): String? {
        if (!classDescriptor.startsWith("L") || !classDescriptor.endsWith(";")) return null
        val obfFqcn = classDescriptor.substring(1, classDescriptor.length - 1).replace('/', '.')
        return fieldMap[obfFqcn]?.get(obfFieldName)
    }

    fun mapMethodName(classDescriptor: String, obfMethodName: String, jvmDescriptor: String): String? {
        if (!classDescriptor.startsWith("L") || !classDescriptor.endsWith(";")) return null
        val obfFqcn = classDescriptor.substring(1, classDescriptor.length - 1).replace('/', '.')
        val perClass = methodMap[obfFqcn] ?: return null
        return perClass["$obfMethodName:$jvmDescriptor"] ?: perClass[obfMethodName]
    }
}

/**
 * Parses standard R8 / ProGuard mapping.txt files.
 * Mapping is strictly opt-in and never invents symbol names not present in the file.
 */
object ProguardMappingParser {

    private val CLASS_LINE = Regex("""^([A-Za-z0-9_.$]+)\s*->\s*([A-Za-z0-9_.$]+):\s*$""")
    private val METHOD_LINE = Regex("""^(?:\d+:\d+:)?([^\s]+)\s+([A-Za-z0-9_<>$]+)\(([^)]*)\)(?::\d+(?::\d+)?)?\s*->\s*([A-Za-z0-9_<>$]+)\s*$""")
    private val FIELD_LINE = Regex("""^([^\s]+)\s+([A-Za-z0-9_$]+)\s*->\s*([A-Za-z0-9_$]+)\s*$""")

    fun parse(content: String, maxLines: Int = 250_000): ParsedProguardMapping {
        val classMap = LinkedHashMap<String, String>()
        val fieldMap = LinkedHashMap<String, MutableMap<String, String>>()
        val methodMap = LinkedHashMap<String, MutableMap<String, String>>()
        val warnings = mutableListOf<String>()

        var currentObfClass: String? = null
        var memberCount = 0
        var lineCount = 0

        for (rawLine in content.lineSequence()) {
            lineCount++
            if (lineCount > maxLines) {
                warnings += "Mapping file exceeded $maxLines lines; remaining lines skipped."
                break
            }
            val trimmed = rawLine.trim()
            if (trimmed.isEmpty() || trimmed.startsWith("#")) continue

            val isIndented = rawLine.startsWith(" ") || rawLine.startsWith("\t")
            if (!isIndented) {
                val match = CLASS_LINE.matchEntire(trimmed)
                if (match != null) {
                    val origClass = match.groupValues[1]
                    val obfClass = match.groupValues[2]
                    classMap[obfClass] = origClass
                    currentObfClass = obfClass
                } else {
                    currentObfClass = null
                }
            } else {
                val obfOwner = currentObfClass ?: continue
                val mMatch = METHOD_LINE.matchEntire(trimmed)
                if (mMatch != null) {
                    val origName = mMatch.groupValues[2]
                    val obfName = mMatch.groupValues[4]
                    val bucket = methodMap.getOrPut(obfOwner) { LinkedHashMap() }
                    bucket.putIfAbsent(obfName, origName)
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

        return ParsedProguardMapping(
            classMap = classMap,
            fieldMap = fieldMap,
            methodMap = methodMap,
            classMappingCount = classMap.size,
            memberMappingCount = memberCount,
            warnings = warnings,
        )
    }
}
