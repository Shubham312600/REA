package com.example.decompiler

import com.example.core.model.ProjectId
import java.io.File

data class DecompileInputDex(
    val dexFileName: String,
    val safeRelativePath: String,
    val file: File,
    val sha256Hex: String,
    val byteSize: Long,
)

data class DecompileInputResource(
    val originalEntryPath: String,
    val safeRelativePath: String,
    val file: File,
    val sha256Hex: String,
    val byteSize: Long,
    val isResourceTable: Boolean,
    val isBinaryXml: Boolean,
)

data class DecompileRequest(
    val projectId: ProjectId,
    val extractionVersion: Int,
    val jobId: String,
    val cacheKey: String,
    val dexInputs: List<DecompileInputDex>,
    val resourceInputs: List<DecompileInputResource>,
    val stagingOutputDir: File,
    val outputRelativeRoot: String,
    val limits: DecompilerLimits,
    val activeMapping: ParsedProguardMapping? = null,
    val activeMappingRecord: MappingFileRecord? = null,
)

data class DecompileResult(
    val status: DecompilationStatus,
    val allClassesSucceeded: Boolean,
    val dexUnits: List<DexUnitSummary>,
    val classes: List<DecompiledClassRecord>,
    val resources: List<DecodedResourceEntry>,
    val diagnostics: List<DecompilerDiagnostic>,
    val elapsedMs: Long,
)

/**
 * Pluggable decompiler adapter contract isolating tool-specific parsing/decompilation
 * implementation from UI, ViewModels, and persistence layers.
 */
interface DecompilerProvider {
    val versionInfo: DecompilerVersionInfo
    val capabilities: DecompilerCapabilities

    suspend fun decompile(
        request: DecompileRequest,
        onProgress: (DecompileProgress) -> Unit = {},
    ): DecompileResult
}

/**
 * Registry of available decompiler providers enabling clean swaps or multi-engine upgrades.
 */
class DecompilerProviderRegistry(
    providers: List<DecompilerProvider>,
    defaultProviderId: String? = null,
) {
    private val providersById: LinkedHashMap<String, DecompilerProvider> = LinkedHashMap<String, DecompilerProvider>().apply {
        providers.forEach { put(it.versionInfo.providerId, it) }
    }

    val defaultProvider: DecompilerProvider =
        defaultProviderId?.let { providersById[it] }
            ?: providers.firstOrNull()
            ?: error("At least one DecompilerProvider must be registered.")

    fun allProviders(): List<DecompilerProvider> = providersById.values.toList()

    fun resolve(providerId: String?): DecompilerProvider =
        if (providerId != null) providersById[providerId] ?: defaultProvider else defaultProvider
}
