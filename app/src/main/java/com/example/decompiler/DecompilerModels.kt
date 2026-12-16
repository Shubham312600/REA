package com.example.decompiler

import com.example.core.model.ProjectId
import com.example.core.model.SecurityLimitPreset

enum class DecompilationStatus(val label: String) {
    QUEUED("Queued"),
    RUNNING("Running"),
    COMPLETED("Completed"),
    PARTIALLY_COMPLETED("Partially Completed"),
    CANCELLED("Cancelled"),
    FAILED("Failed"),
    ;

    val isActive: Boolean
        get() = this == QUEUED || this == RUNNING

    val isUsableOutput: Boolean
        get() = this == COMPLETED || this == PARTIALLY_COMPLETED
}

enum class DecompilerOutputFormat(val label: String) {
    JAVA_LIKE_RECONSTRUCTED("Reconstructed Java-like"),
    SMALI("Smali Disassembly"),
    DECODED_XML("Decoded XML"),
    RESOURCE_TABLE("Resource Table"),
}

enum class DecompilerDiagnosticSeverity(val label: String) {
    INFO("Info"),
    WARNING("Warning"),
    ERROR("Error"),
}

data class DecompilerDiagnostic(
    val code: String,
    val severity: DecompilerDiagnosticSeverity,
    val stage: String,
    val message: String,
    val dexFileName: String? = null,
    val classDescriptor: String? = null,
    val resourcePath: String? = null,
    val technicalDetail: String? = null,
)

data class DecompilerVersionInfo(
    val providerId: String,
    val displayName: String,
    val engineVersion: String,
    val licenseName: String,
    val licenseSummary: String,
    val isBuiltIn: Boolean = true,
)

data class DecompilerCapabilities(
    val supportedDexVersions: List<String>,
    val outputFormats: Set<DecompilerOutputFormat>,
    val supportsCancellation: Boolean,
    val supportsLineNumberMapping: Boolean,
    val supportsProguardMapping: Boolean,
    val knownLimitations: List<String>,
)

data class DecompilerLimits(
    val maxDexFileSizeBytes: Long = 64L * 1024L * 1024L,
    val maxResourceFileSizeBytes: Long = 32L * 1024L * 1024L,
    val maxClassCount: Int = 20_000,
    val maxMethodCountPerClass: Int = 2_000,
    val maxTotalMethodCount: Int = 150_000,
    val maxRecursionDepth: Int = 32,
    val maxMemoryBudgetBytes: Long = 128L * 1024L * 1024L,
    val maxExecutionTimeMs: Long = 90_000L,
    val maxResourceEntries: Int = 30_000,
) {
    fun signature(): String =
        "dex=$maxDexFileSizeBytes;res=$maxResourceFileSizeBytes;cls=$maxClassCount;mcls=$maxMethodCountPerClass;mtot=$maxTotalMethodCount;rec=$maxRecursionDepth;mem=$maxMemoryBudgetBytes;time=$maxExecutionTimeMs;rent=$maxResourceEntries"

    companion object {
        fun fromPreset(preset: SecurityLimitPreset): DecompilerLimits = when (preset) {
            SecurityLimitPreset.CONSERVATIVE -> DecompilerLimits(
                maxDexFileSizeBytes = 32L * 1024L * 1024L,
                maxResourceFileSizeBytes = 16L * 1024L * 1024L,
                maxClassCount = 8_000,
                maxMethodCountPerClass = 1_000,
                maxTotalMethodCount = 60_000,
                maxRecursionDepth = 24,
                maxMemoryBudgetBytes = 64L * 1024L * 1024L,
                maxExecutionTimeMs = 45_000L,
                maxResourceEntries = 15_000,
            )

            SecurityLimitPreset.STANDARD -> DecompilerLimits()

            SecurityLimitPreset.WORKSTATION -> DecompilerLimits(
                maxDexFileSizeBytes = 128L * 1024L * 1024L,
                maxResourceFileSizeBytes = 64L * 1024L * 1024L,
                maxClassCount = 60_000,
                maxMethodCountPerClass = 4_000,
                maxTotalMethodCount = 300_000,
                maxRecursionDepth = 48,
                maxMemoryBudgetBytes = 256L * 1024L * 1024L,
                maxExecutionTimeMs = 180_000L,
                maxResourceEntries = 80_000,
            )
        }
    }
}

data class DexUnitSummary(
    val dexFileName: String,
    val dexVersion: String?,
    val sha256Hex: String,
    val byteSize: Long,
    val classCount: Int,
    val methodCount: Int,
    val decompiledClassCount: Int,
    val failedClassCount: Int,
    val status: DecompilationStatus,
    val warningCount: Int,
)

data class DecompiledFieldMetadata(
    val name: String,
    val mappedName: String? = null,
    val descriptor: String,
    val typeName: String,
    val accessFlags: Int,
    val accessSummary: String,
    val isStatic: Boolean,
    val initialValue: String? = null,
    val annotations: List<String> = emptyList(),
)

data class BytecodeLineMapping(
    val bytecodeOffset: Int,
    val sourceLine: Int,
)

data class DecompiledMethodMetadata(
    val stableId: String,
    val name: String,
    val mappedName: String? = null,
    val descriptor: String,
    val returnType: String,
    val parameterTypes: List<String>,
    val accessFlags: Int,
    val accessSummary: String,
    val isStatic: Boolean,
    val isConstructor: Boolean,
    val isSynthetic: Boolean,
    val registerCount: Int,
    val instructionCount: Int,
    val codeOffset: Int,
    val dexMethodIndex: Int? = null,
    val javaLineStart: Int,
    val smaliLineStart: Int,
    val lineMappings: List<BytecodeLineMapping> = emptyList(),
    val hasLineNumbers: Boolean = false,
    val isApproximate: Boolean = false,
    val annotations: List<String> = emptyList(),
    val warnings: List<String> = emptyList(),
) {
    val effectiveName: String
        get() = mappedName ?: name
}

data class DecompiledClassRecord(
    val stableId: String,
    val projectId: ProjectId,
    val jobId: String,
    val dexFileName: String,
    val descriptor: String,
    val displayName: String,
    val mappedDisplayName: String? = null,
    val packageName: String,
    val accessFlags: Int,
    val accessSummary: String,
    val superClassDescriptor: String? = null,
    val interfaceDescriptors: List<String> = emptyList(),
    val sourceFileName: String? = null,
    val isObfuscatedHeuristic: Boolean = false,
    val hasLineNumbers: Boolean = false,
    val isPartialOrApproximate: Boolean = false,
    val methodCount: Int = 0,
    val fieldCount: Int = 0,
    val javaRelativePath: String? = null,
    val smaliRelativePath: String? = null,
    val fields: List<DecompiledFieldMetadata> = emptyList(),
    val methods: List<DecompiledMethodMetadata> = emptyList(),
    val diagnostics: List<DecompilerDiagnostic> = emptyList(),
) {
    val effectiveDisplayName: String
        get() = mappedDisplayName ?: displayName

    val simpleName: String
        get() = effectiveDisplayName.substringAfterLast('.')
}

data class DecompiledSourceDocument(
    val classId: String,
    val format: DecompilerOutputFormat,
    val content: String,
    val isReconstructed: Boolean,
    val disclaimerBanner: String,
    val sourceFileName: String? = null,
    val hasLineNumbers: Boolean = false,
    val warnings: List<String> = emptyList(),
)

enum class DecodedResourceType(val label: String) {
    STRING("Strings"),
    COLOR("Colors"),
    DIMENSION("Dimensions"),
    BOOLEAN("Booleans"),
    INTEGER("Integers"),
    FLOAT("Floats"),
    REFERENCE("References"),
    STYLE("Styles"),
    THEME("Themes"),
    ARRAY("Arrays"),
    XML_FILE("Decoded XML"),
    UNKNOWN("Unknown / Unsupported"),
}

data class DecodedResourceEntry(
    val entryId: String,
    val projectId: ProjectId,
    val jobId: String,
    val resourceIdHex: String,
    val packageName: String,
    val typeName: String,
    val entryName: String,
    val resourceCategory: DecodedResourceType,
    val configQualifier: String = "default",
    val valuePreview: String,
    val rawValueType: String,
    val isUnknownOrUnsupported: Boolean = false,
    val decodedXmlRelativePath: String? = null,
    val sourceRelativePath: String? = null,
    val warnings: List<String> = emptyList(),
)

data class MappingFileRecord(
    val mappingId: String,
    val projectId: ProjectId,
    val displayName: String,
    val sha256Hex: String,
    val byteSize: Long,
    val relativePrivatePath: String,
    val classMappingCount: Int,
    val memberMappingCount: Int,
    val isActive: Boolean,
    val importedAtEpochMs: Long,
)

data class DecompileDexProgress(
    val dexFileName: String,
    val processedClasses: Int,
    val totalClasses: Int,
    val failedClasses: Int,
    val status: DecompilationStatus,
) {
    val percent: Int?
        get() = if (totalClasses > 0) ((processedClasses * 100) / totalClasses).coerceIn(0, 100) else null
}

data class DecompileProgress(
    val status: DecompilationStatus,
    val stageLabel: String,
    val overallPercent: Int?,
    val elapsedMs: Long,
    val dexProgress: List<DecompileDexProgress> = emptyList(),
    val decodedResourcesCount: Int = 0,
    val warningCount: Int = 0,
    val errorCount: Int = 0,
)

data class DecompilationJobRecord(
    val jobId: String,
    val projectId: ProjectId,
    val extractionVersion: Int,
    val cacheKey: String,
    val providerId: String,
    val providerVersion: String,
    val status: DecompilationStatus,
    val allClassesSucceeded: Boolean,
    val totalDexCount: Int,
    val totalClassCount: Int,
    val decompiledClassCount: Int,
    val failedClassCount: Int,
    val totalMethodCount: Int,
    val decodedResourceCount: Int,
    val unsupportedResourceCount: Int,
    val activeMappingId: String? = null,
    val activeMappingName: String? = null,
    val outputRelativeRoot: String,
    val elapsedMs: Long,
    val diagnostics: List<DecompilerDiagnostic> = emptyList(),
    val startedAtEpochMs: Long,
    val completedAtEpochMs: Long? = null,
    val loadedFromCache: Boolean = false,
)

data class DecompilationExecutionResult(
    val job: DecompilationJobRecord,
    val dexUnits: List<DexUnitSummary>,
    val classes: List<DecompiledClassRecord>,
    val resources: List<DecodedResourceEntry>,
    val loadedFromCache: Boolean,
)
