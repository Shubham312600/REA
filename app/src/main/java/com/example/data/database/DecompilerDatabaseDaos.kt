package com.example.data.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface DecompilerDao {

    @Query("SELECT * FROM decompilation_jobs WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC LIMIT 1")
    fun observeLatestJob(projectId: String): Flow<DecompilationJobEntity?>

    @Query(
        "SELECT * FROM decompilation_jobs WHERE project_id = :projectId AND status IN ('COMPLETED', 'PARTIALLY_COMPLETED') ORDER BY started_at_epoch_ms DESC LIMIT 1",
    )
    fun observeLatestUsableJob(projectId: String): Flow<DecompilationJobEntity?>

    @Query("SELECT * FROM decompilation_jobs WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC")
    fun observeJobsForProject(projectId: String): Flow<List<DecompilationJobEntity>>

    @Query(
        "SELECT * FROM decompilation_jobs WHERE project_id = :projectId AND cache_key = :cacheKey AND status IN ('COMPLETED', 'PARTIALLY_COMPLETED') ORDER BY started_at_epoch_ms DESC LIMIT 1",
    )
    suspend fun findCachedUsableJob(projectId: String, cacheKey: String): DecompilationJobEntity?

    @Query("SELECT * FROM decompiled_dex_units WHERE job_id = :jobId ORDER BY dex_file_name ASC")
    fun observeDexUnitsForJob(jobId: String): Flow<List<DecompiledDexUnitEntity>>

    @Query("SELECT * FROM decompiled_dex_units WHERE job_id = :jobId ORDER BY dex_file_name ASC")
    suspend fun getDexUnitsForJob(jobId: String): List<DecompiledDexUnitEntity>

    @Query("SELECT * FROM decompiled_classes WHERE job_id = :jobId ORDER BY dex_file_name ASC, display_name ASC")
    fun observeClassesForJob(jobId: String): Flow<List<DecompiledClassEntity>>

    @Query("SELECT * FROM decompiled_classes WHERE job_id = :jobId ORDER BY dex_file_name ASC, display_name ASC")
    suspend fun getClassesForJob(jobId: String): List<DecompiledClassEntity>

    @Query("SELECT * FROM decoded_resources WHERE job_id = :jobId ORDER BY resource_category ASC, type_name ASC, entry_name ASC")
    fun observeResourcesForJob(jobId: String): Flow<List<DecodedResourceEntity>>

    @Query("SELECT * FROM decoded_resources WHERE job_id = :jobId ORDER BY resource_category ASC, type_name ASC, entry_name ASC")
    suspend fun getResourcesForJob(jobId: String): List<DecodedResourceEntity>

    @Query("SELECT * FROM mapping_files WHERE project_id = :projectId ORDER BY imported_at_epoch_ms DESC")
    fun observeMappingFiles(projectId: String): Flow<List<MappingFileEntity>>

    @Query("SELECT * FROM mapping_files WHERE project_id = :projectId AND is_active = 1 LIMIT 1")
    suspend fun getActiveMappingFile(projectId: String): MappingFileEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertJob(job: DecompilationJobEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertDexUnits(units: List<DecompiledDexUnitEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertClasses(classes: List<DecompiledClassEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertResources(resources: List<DecodedResourceEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertMappingFile(mapping: MappingFileEntity)

    @Query("UPDATE mapping_files SET is_active = 0 WHERE project_id = :projectId")
    suspend fun deactivateAllMappings(projectId: String)

    @Query("UPDATE mapping_files SET is_active = 1 WHERE project_id = :projectId AND mapping_id = :mappingId")
    suspend fun activateMapping(projectId: String, mappingId: String)

    @Query("DELETE FROM mapping_files WHERE project_id = :projectId AND mapping_id = :mappingId")
    suspend fun deleteMappingFile(projectId: String, mappingId: String)

    @Query("DELETE FROM decompilation_jobs WHERE project_id = :projectId")
    suspend fun deleteJobsForProject(projectId: String)

    @Query("DELETE FROM mapping_files WHERE project_id = :projectId")
    suspend fun deleteMappingsForProject(projectId: String)

    @Query("DELETE FROM decompilation_jobs")
    suspend fun clearAllDecompilationJobs()

    @Query("DELETE FROM mapping_files")
    suspend fun clearAllMappings()
}
