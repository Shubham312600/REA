package com.example.extraction

/**
 * Result of classifying a single ZIP entry inside an APK container.
 */
data class ClassifiedEntry(
    val category: ExtractedArtifactCategory,
    val subcategory: String?,
    /** Relative path beneath the versioned extraction root (e.g. "dex/classes2.dex" or "resources/res/drawable-xhdpi/ic.png"). */
    val relativeDestinationInVersion: String,
    val nativeAbi: String? = null,
    val isUnknownNativeAbi: Boolean = false,
    val warning: ExtractionWarning? = null,
)

/**
 * Classifies APK archive entries into extraction buckets while preserving relative paths,
 * supporting unbounded multi-DEX numbering, detecting unknown native ABI folders without
 * rejecting the APK, and classifying unknown/unsupported packaged entries cleanly.
 */
object EntryClassifier {

    private val DEX_REGEX = Regex("^classes(\\d*)\\.dex$")

    val KNOWN_ANDROID_ABIS: Set<String> = setOf(
        "arm64-v8a",
        "armeabi-v7a",
        "armeabi",
        "x86",
        "x86_64",
        "mips",
        "mips64",
        "riscv64",
    )

    fun classify(
        entryPath: String,
        splitPrefix: String? = null,
    ): ClassifiedEntry {
        val cleanEntry = entryPath.trimStart('/')
        val splitFolder = splitPrefix?.takeIf { it.isNotBlank() }?.let { "splits/$it/" } ?: ""

        // 1. AndroidManifest.xml
        if (cleanEntry == "AndroidManifest.xml") {
            return ClassifiedEntry(
                category = ExtractedArtifactCategory.MANIFEST,
                subcategory = if (splitPrefix == null) "base_manifest" else "split_manifest",
                relativeDestinationInVersion = "${splitFolder}manifest/AndroidManifest.xml",
            )
        }

        // 2. DEX files: classes.dex, classes2.dex, classes3.dex, ... (no fixed maximum)
        val dexMatch = DEX_REGEX.matchEntire(cleanEntry)
        if (dexMatch != null) {
            val numberPart = dexMatch.groupValues[1]
            val subcategory = if (numberPart.isEmpty()) "dex_primary" else "dex_secondary_$numberPart"
            return ClassifiedEntry(
                category = ExtractedArtifactCategory.DEX,
                subcategory = subcategory,
                relativeDestinationInVersion = "${splitFolder}dex/$cleanEntry",
            )
        }

        // 3. Resource table (resources.arsc)
        if (cleanEntry == "resources.arsc") {
            return ClassifiedEntry(
                category = ExtractedArtifactCategory.RESOURCE_TABLE,
                subcategory = "resource_table",
                relativeDestinationInVersion = "${splitFolder}resources/resources.arsc",
            )
        }

        // 4. Packaged resources (res/...) preserving full relative directory tree
        if (cleanEntry.startsWith("res/") && cleanEntry.length > 4) {
            val firstDir = cleanEntry.removePrefix("res/").substringBefore('/', "")
            val baseType = firstDir.substringBefore('-').lowercase()
            val subcategory = when {
                baseType.startsWith("drawable") -> "drawable"
                baseType.startsWith("mipmap") -> "mipmap"
                baseType == "xml" -> "xml"
                baseType == "raw" -> "raw"
                baseType == "values" -> "values"
                baseType == "font" -> "font"
                baseType == "layout" -> "layout"
                baseType == "color" -> "color"
                baseType == "anim" || baseType == "animator" -> "anim"
                baseType == "menu" -> "menu"
                baseType == "navigation" -> "navigation"
                firstDir.isNotEmpty() -> baseType
                else -> "resource_root"
            }
            return ClassifiedEntry(
                category = ExtractedArtifactCategory.RESOURCE,
                subcategory = subcategory,
                relativeDestinationInVersion = "${splitFolder}resources/$cleanEntry",
            )
        }

        // 5. Assets (assets/...) preserving full relative path
        if (cleanEntry.startsWith("assets/") && cleanEntry.length > 7) {
            val ext = cleanEntry.substringAfterLast('.', "").lowercase().takeIf { it.isNotEmpty() && it.length <= 12 }
            return ClassifiedEntry(
                category = ExtractedArtifactCategory.ASSET,
                subcategory = ext ?: "asset_file",
                relativeDestinationInVersion = "${splitFolder}$cleanEntry",
            )
        }

        // 6. Native libraries (lib/<abi>/*.so)
        if (cleanEntry.startsWith("lib/")) {
            val segments = cleanEntry.split('/')
            if (segments.size >= 3 && segments.last().endsWith(".so", ignoreCase = true)) {
                val abi = segments[1]
                val isUnknownAbi = abi !in KNOWN_ANDROID_ABIS
                val warning = if (isUnknownAbi) {
                    ExtractionWarning(
                        code = "UNKNOWN_ABI_FOLDER",
                        title = "Unrecognized native ABI folder",
                        detail = "Extracted native library under unrecognized ABI folder \"$abi\" ($cleanEntry).",
                        entryPath = cleanEntry,
                    )
                } else {
                    null
                }
                return ClassifiedEntry(
                    category = ExtractedArtifactCategory.NATIVE_LIBRARY,
                    subcategory = abi,
                    relativeDestinationInVersion = "${splitFolder}native/$cleanEntry",
                    nativeAbi = abi,
                    isUnknownNativeAbi = isUnknownAbi,
                    warning = warning,
                )
            }
        }

        // 7. Known packaged metadata & auxiliary entries
        if (isKnownPackagedEntry(cleanEntry)) {
            val sub = when {
                cleanEntry.startsWith("META-INF/") -> "meta_inf"
                cleanEntry.startsWith("kotlin/") -> "kotlin_metadata"
                cleanEntry.startsWith("okhttp3/") -> "okhttp_data"
                cleanEntry.startsWith("dexopt/") -> "dexopt"
                cleanEntry.endsWith(".properties") -> "properties"
                else -> "packaged_meta"
            }
            return ClassifiedEntry(
                category = ExtractedArtifactCategory.OTHER_KNOWN,
                subcategory = sub,
                relativeDestinationInVersion = "${splitFolder}other/$cleanEntry",
            )
        }

        // 8. Unknown or unsupported entries (preserved safely with warning)
        return ClassifiedEntry(
            category = ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED,
            subcategory = cleanEntry.substringAfterLast('.', "unknown").lowercase().take(16),
            relativeDestinationInVersion = "${splitFolder}other/unknown/$cleanEntry",
            warning = ExtractionWarning(
                code = "UNKNOWN_ARCHIVE_ENTRY",
                title = "Unknown packaged entry",
                detail = "Preserved unrecognized archive entry \"$cleanEntry\" under other/unknown/.",
                entryPath = cleanEntry,
            ),
        )
    }

    private fun isKnownPackagedEntry(path: String): Boolean = when {
        path.startsWith("META-INF/") -> true
        path.startsWith("kotlin/") -> true
        path.startsWith("okhttp3/") -> true
        path.startsWith("dexopt/") -> true
        path.startsWith("org/") && path.endsWith(".properties") -> true
        path.startsWith("com/") && path.endsWith(".properties") -> true
        path == "DebugProbesKt.bin" -> true
        path == "stamp-cert-sha256" -> true
        path == "kotlin-tooling-metadata.json" -> true
        path.endsWith(".properties") && !path.contains('/') -> true
        else -> false
    }

    /**
     * Generates a non-colliding suffixed relative destination path when an archive contains
     * duplicate entry names so earlier extracted files are never silently overwritten.
     */
    fun disambiguateDuplicatePath(baseRelativePath: String, occurrenceIndex: Int): String {
        val lastSlash = baseRelativePath.lastIndexOf('/')
        val dir = if (lastSlash >= 0) baseRelativePath.substring(0, lastSlash + 1) else ""
        val fileName = if (lastSlash >= 0) baseRelativePath.substring(lastSlash + 1) else baseRelativePath
        val dot = fileName.lastIndexOf('.')
        val uniqueName = if (dot > 0) {
            "${fileName.substring(0, dot)}__dup$occurrenceIndex${fileName.substring(dot)}"
        } else {
            "${fileName}__dup$occurrenceIndex"
        }
        return "$dir$uniqueName"
    }
}
