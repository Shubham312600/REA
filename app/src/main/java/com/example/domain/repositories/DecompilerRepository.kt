package com.example.domain.repositories

import com.example.core.common.AppResult
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DexUnitSummary
import com.example.decompiler.MappingFileRecord
import kotlinx.coroutines.flow.Flow

interface DecompilerRepository {
    fun observeLatestJob(projectId: ProjectId): Flow<DecompilationJobRecord?>
    fun observeLatestUsableJob(projectId: ProjectId): Flow<DecompilationJobRecord?>
    fun observeJobsForProject(projectId: ProjectId): Flow<List<DecompilationJobRecord>>
    fun observeDexUnitsForJob(jobId: String): Flow<List<DexUnitSummary>>
    fun observeClassesForJob(jobId: String): Flow<List<DecompiledClassRecord>>
    fun observeResourcesForJob(jobId: String): Flow<List<DecodedResourceEntry>>
    fun observeMappingFiles(projectId: ProjectId): Flow<List<MappingFileRecord>>

    suspend fun findCachedUsableJob(projectId: ProjectId, cacheKey: String): AppResult<DecompilationJobRecord?>
    suspend fun getDexUnitsForJob(jobId: String): AppResult<List<DexUnitSummary>>
    suspend fun getClassesForJob(jobId: String): AppResult<List<DecompiledClassRecord>>
    suspend fun getResourcesForJob(jobId: String): AppResult<List<DecodedResourceEntry>>
    suspend fun getActiveMappingFile(projectId: ProjectId): AppResult<MappingFileRecord?>

    suspend fun saveDecompilationOutcome(
        job: DecompilationJobRecord,
        dexUnits: List<DexUnitSummary>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        analysisJob: AnalysisJobRecord,
        activityTitle: String,
        activityDetail: String,
    ): AppResult<Unit>

    suspend fun saveMappingFile(mapping: MappingFileRecord): AppResult<Unit>
    suspend fun setActiveMapping(projectId: ProjectId, mappingId: String?): AppResult<Unit>
    suspend fun deleteMappingFile(projectId: ProjectId, mappingId: String): AppResult<Unit>
}
