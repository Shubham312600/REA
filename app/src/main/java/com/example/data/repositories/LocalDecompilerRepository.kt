package com.example.data.repositories

import androidx.room.withTransaction
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.logging.LogLevel
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.ProjectId
import com.example.data.database.ActivityEventDao
import com.example.data.database.ActivityEventEntity
import com.example.data.database.AnalysisJobDao
import com.example.data.database.AnalysisJobEntity
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.DecodedResourceEntity
import com.example.data.database.DecompilationJobEntity
import com.example.data.database.DecompiledClassEntity
import com.example.data.database.DecompiledDexUnitEntity
import com.example.data.database.DecompilerDao
import com.example.data.database.MappingFileEntity
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DexUnitSummary
import com.example.decompiler.MappingFileRecord
import com.example.domain.repositories.DecompilerRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class LocalDecompilerRepository(
    private val database: ApkInspectorDatabase,
    private val decompilerDao: DecompilerDao = database.decompilerDao(),
    private val analysisJobDao: AnalysisJobDao = database.analysisJobDao(),
    private val activityEventDao: ActivityEventDao = database.activityEventDao(),
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) : DecompilerRepository {

    override fun observeLatestJob(projectId: ProjectId): Flow<DecompilationJobRecord?> =
        decompilerDao.observeLatestJob(projectId.value).map { it?.toDomain() }

    override fun observeLatestUsableJob(projectId: ProjectId): Flow<DecompilationJobRecord?> =
        decompilerDao.observeLatestUsableJob(projectId.value).map { it?.toDomain() }

    override fun observeJobsForProject(projectId: ProjectId): Flow<List<DecompilationJobRecord>> =
        decompilerDao.observeJobsForProject(projectId.value).map { list -> list.map { it.toDomain() } }

    override fun observeDexUnitsForJob(jobId: String): Flow<List<DexUnitSummary>> =
        decompilerDao.observeDexUnitsForJob(jobId).map { list -> list.map { it.toDomain() } }

    override fun observeClassesForJob(jobId: String): Flow<List<DecompiledClassRecord>> =
        decompilerDao.observeClassesForJob(jobId).map { list -> list.map { it.toDomain() } }

    override fun observeResourcesForJob(jobId: String): Flow<List<DecodedResourceEntry>> =
        decompilerDao.observeResourcesForJob(jobId).map { list -> list.map { it.toDomain() } }

    override fun observeMappingFiles(projectId: ProjectId): Flow<List<MappingFileRecord>> =
        decompilerDao.observeMappingFiles(projectId.value).map { list -> list.map { it.toDomain() } }

    override suspend fun findCachedUsableJob(
        projectId: ProjectId,
        cacheKey: String,
    ): AppResult<DecompilationJobRecord?> = withContext(dispatchers.io) {
        runCatchingAppResult(errorMapper = ::mapStorageError) {
            decompilerDao.findCachedUsableJob(projectId.value, cacheKey)?.toDomain(loadedFromCache = true)
        }
    }

    override suspend fun getDexUnitsForJob(jobId: String): AppResult<List<DexUnitSummary>> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                decompilerDao.getDexUnitsForJob(jobId).map { it.toDomain() }
            }
        }

    override suspend fun getClassesForJob(jobId: String): AppResult<List<DecompiledClassRecord>> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                decompilerDao.getClassesForJob(jobId).map { it.toDomain() }
            }
        }

    override suspend fun getResourcesForJob(jobId: String): AppResult<List<DecodedResourceEntry>> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                decompilerDao.getResourcesForJob(jobId).map { it.toDomain() }
            }
        }

    override suspend fun getActiveMappingFile(projectId: ProjectId): AppResult<MappingFileRecord?> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                decompilerDao.getActiveMappingFile(projectId.value)?.toDomain()
            }
        }

    override suspend fun saveDecompilationOutcome(
        job: DecompilationJobRecord,
        dexUnits: List<DexUnitSummary>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        analysisJob: AnalysisJobRecord,
        activityTitle: String,
        activityDetail: String,
    ): AppResult<Unit> = withContext(dispatchers.io) {
        runCatchingAppResult(errorMapper = ::mapStorageError) {
            database.withTransaction {
                decompilerDao.upsertJob(DecompilationJobEntity.fromDomain(job))
                if (dexUnits.isNotEmpty()) {
                    decompilerDao.insertDexUnits(
                        dexUnits.mapIndexed { idx, unit ->
                            DecompiledDexUnitEntity.fromDomain(job.jobId, job.projectId.value, idx, unit)
                        },
                    )
                }
                if (classes.isNotEmpty()) {
                    classes.chunked(250).forEach { batch ->
                        decompilerDao.insertClasses(batch.map { DecompiledClassEntity.fromDomain(it) })
                    }
                }
                if (resources.isNotEmpty()) {
                    resources.chunked(250).forEach { batch ->
                        decompilerDao.insertResources(batch.map { DecodedResourceEntity.fromDomain(it) })
                    }
                }
                analysisJobDao.upsertJob(AnalysisJobEntity.fromDomain(analysisJob))
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = activityTitle,
                        detail = activityDetail,
                        timestampEpochMs = job.completedAtEpochMs ?: job.startedAtEpochMs,
                    ),
                )
            }
            logger.log(
                LogLevel.INFO,
                TAG,
                "Saved decompilation job=${job.jobId} status=${job.status.name} classes=${classes.size} resources=${resources.size}",
            )
        }
    }

    override suspend fun saveMappingFile(mapping: MappingFileRecord): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                database.withTransaction {
                    decompilerDao.upsertMappingFile(MappingFileEntity.fromDomain(mapping))
                    activityEventDao.insertEvent(
                        ActivityEventEntity(
                            actionTitle = "Mapping File Imported",
                            detail = "Stored ${mapping.displayName} (${mapping.classMappingCount} classes, ${mapping.memberMappingCount} members). Opt-in toggle required to apply.",
                            timestampEpochMs = mapping.importedAtEpochMs,
                        ),
                    )
                }
            }
        }

    override suspend fun setActiveMapping(projectId: ProjectId, mappingId: String?): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                database.withTransaction {
                    decompilerDao.deactivateAllMappings(projectId.value)
                    if (mappingId != null) {
                        decompilerDao.activateMapping(projectId.value, mappingId)
                    }
                }
                logger.log(
                    LogLevel.INFO,
                    TAG,
                    "Updated active mapping for project=${projectId.value} mappingId=${mappingId ?: "none"}",
                )
            }
        }

    override suspend fun deleteMappingFile(projectId: ProjectId, mappingId: String): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                decompilerDao.deleteMappingFile(projectId.value, mappingId)
            }
        }

    private fun mapStorageError(throwable: Throwable): AppError =
        AppError.StorageUnavailable(
            userMessage = "Could not persist or load decompilation metadata from local database.",
            technicalDetail = throwable.javaClass.simpleName,
            cause = throwable,
        ).also { logger.logError(TAG, it) }

    companion object {
        private const val TAG = "DecompilerRepository"
    }
}
