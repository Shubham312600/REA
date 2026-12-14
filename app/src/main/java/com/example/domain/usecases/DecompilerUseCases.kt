package com.example.domain.usecases

import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompilationExecutionResult
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompileProgress
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompiledSourceDocument
import com.example.decompiler.DecompilerLimits
import com.example.decompiler.DecompilerOutputFormat
import com.example.decompiler.DecompilerProvider
import com.example.decompiler.DexUnitSummary
import com.example.decompiler.MappingFileRecord
import com.example.domain.repositories.DecompilerRepository
import kotlinx.coroutines.flow.Flow

class DecompileProjectUseCase(
    private val engine: DecompilationEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        limits: DecompilerLimits = DecompilerLimits(),
        providerId: String? = null,
        forceRerun: Boolean = false,
        onProgress: (DecompileProgress) -> Unit = {},
    ): AppResult<DecompilationExecutionResult> = engine.decompileProject(
        projectId = projectId,
        limits = limits,
        providerId = providerId,
        forceRerun = forceRerun,
        onProgress = onProgress,
    )

    fun availableProviders(): List<DecompilerProvider> = engine.availableProviders()
    fun activeProvider(providerId: String? = null): DecompilerProvider = engine.activeProvider(providerId)
}

class LoadDecompiledSourceUseCase(
    private val engine: DecompilationEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        classRecord: DecompiledClassRecord,
        format: DecompilerOutputFormat,
    ): AppResult<DecompiledSourceDocument> = engine.loadSourceDocument(projectId, classRecord, format)
}

class LoadDecodedXmlUseCase(
    private val engine: DecompilationEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        resource: DecodedResourceEntry,
    ): AppResult<String> = engine.loadDecodedXmlText(projectId, resource)
}

class ImportMappingFileUseCase(
    private val engine: DecompilationEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        uriString: String,
    ): AppResult<MappingFileRecord> = engine.importMappingFile(projectId, uriString)
}

class SetActiveMappingUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    suspend operator fun invoke(projectId: ProjectId, mappingId: String?): AppResult<Unit> =
        decompilerRepository.setActiveMapping(projectId, mappingId)
}

class ObserveLatestDecompilationJobUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<DecompilationJobRecord?> =
        decompilerRepository.observeLatestJob(projectId)
}

class ObserveLatestUsableDecompilationJobUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<DecompilationJobRecord?> =
        decompilerRepository.observeLatestUsableJob(projectId)
}

class ObserveDecompiledDexUnitsUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    operator fun invoke(jobId: String): Flow<List<DexUnitSummary>> =
        decompilerRepository.observeDexUnitsForJob(jobId)
}

class ObserveDecompiledClassesUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    operator fun invoke(jobId: String): Flow<List<DecompiledClassRecord>> =
        decompilerRepository.observeClassesForJob(jobId)
}

class ObserveDecodedResourcesUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    operator fun invoke(jobId: String): Flow<List<DecodedResourceEntry>> =
        decompilerRepository.observeResourcesForJob(jobId)
}

class ObserveMappingFilesUseCase(
    private val decompilerRepository: DecompilerRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<List<MappingFileRecord>> =
        decompilerRepository.observeMappingFiles(projectId)
}
