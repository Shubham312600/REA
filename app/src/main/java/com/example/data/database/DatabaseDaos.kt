package com.example.data.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ProjectDao {
    @Query("SELECT * FROM projects ORDER BY last_opened_at_epoch_ms DESC")
    fun observeAllProjects(): Flow<List<ProjectEntity>>

    @Query("SELECT COUNT(*) FROM projects")
    fun observeProjectCount(): Flow<Int>

    @Query("SELECT * FROM projects WHERE id = :projectId LIMIT 1")
    suspend fun getProjectById(projectId: String): ProjectEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertProject(project: ProjectEntity)

    @Query("UPDATE projects SET name = :newName, last_opened_at_epoch_ms = :updatedAt WHERE id = :projectId")
    suspend fun renameProject(projectId: String, newName: String, updatedAt: Long)

    @Query("UPDATE projects SET last_opened_at_epoch_ms = :openedAt WHERE id = :projectId")
    suspend fun touchProjectOpened(projectId: String, openedAt: Long)

    @Query("UPDATE projects SET project_state = :state, internal_source_copy_path = NULL, extraction_status = NULL, latest_extraction_version = 0 WHERE id = :projectId")
    suspend fun markWorkingDataCleared(projectId: String, state: String)

    @Query("UPDATE projects SET extraction_status = :extractionStatus, latest_extraction_version = :latestVersion, analysis_status = :analysisStatus WHERE id = :projectId")
    suspend fun updateExtractionState(
        projectId: String,
        extractionStatus: String,
        latestVersion: Int,
        analysisStatus: String,
    )

    @Query("UPDATE projects SET extraction_status = :extractionStatus WHERE id = :projectId")
    suspend fun updateExtractionStatusOnly(
        projectId: String,
        extractionStatus: String,
    )

    @Query("DELETE FROM projects WHERE id = :projectId")
    suspend fun deleteProjectById(projectId: String)

    @Query("DELETE FROM projects")
    suspend fun clearAllProjects()
}

@Dao
interface ProjectArtifactDao {
    @Query("SELECT * FROM project_artifacts WHERE project_id = :projectId ORDER BY artifact_type ASC, split_identifier ASC")
    fun observeArtifactsForProject(projectId: String): Flow<List<ProjectArtifactEntity>>

    @Query("SELECT * FROM project_artifacts WHERE project_id = :projectId ORDER BY artifact_type ASC, split_identifier ASC")
    suspend fun getArtifactsForProject(projectId: String): List<ProjectArtifactEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertArtifacts(artifacts: List<ProjectArtifactEntity>)

    @Query("DELETE FROM project_artifacts WHERE project_id = :projectId")
    suspend fun deleteArtifactsForProject(projectId: String)

    @Query("DELETE FROM project_artifacts")
    suspend fun clearAllArtifacts()
}

@Dao
interface ExtractedArtifactDao {
    @Query(
        "SELECT * FROM extracted_artifacts WHERE project_id = :projectId AND extraction_version = :version ORDER BY category ASC, original_entry_path ASC",
    )
    fun observeArtifactsForVersion(projectId: String, version: Int): Flow<List<ExtractedArtifactEntity>>

    @Query(
        "SELECT * FROM extracted_artifacts WHERE project_id = :projectId AND extraction_version = :version ORDER BY category ASC, original_entry_path ASC",
    )
    suspend fun getArtifactsForVersion(projectId: String, version: Int): List<ExtractedArtifactEntity>

    @Query(
        "SELECT * FROM extracted_artifacts WHERE project_id = :projectId ORDER BY extraction_version DESC, category ASC, original_entry_path ASC",
    )
    suspend fun getAllArtifactsForProject(projectId: String): List<ExtractedArtifactEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertArtifacts(artifacts: List<ExtractedArtifactEntity>)

    @Query("DELETE FROM extracted_artifacts WHERE project_id = :projectId")
    suspend fun deleteArtifactsForProject(projectId: String)

    @Query("DELETE FROM extracted_artifacts")
    suspend fun clearAllExtractedArtifacts()
}

@Dao
interface ExtractionReportDao {
    @Query(
        "SELECT * FROM extraction_reports WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC LIMIT 1",
    )
    fun observeLatestReport(projectId: String): Flow<ExtractionReportEntity?>

    @Query(
        "SELECT * FROM extraction_reports WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC",
    )
    fun observeAllReportsForProject(projectId: String): Flow<List<ExtractionReportEntity>>

    @Query(
        "SELECT * FROM extraction_reports WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC LIMIT 1",
    )
    suspend fun getLatestReport(projectId: String): ExtractionReportEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertReport(report: ExtractionReportEntity)

    @Query("DELETE FROM extraction_reports WHERE project_id = :projectId")
    suspend fun deleteReportsForProject(projectId: String)

    @Query("DELETE FROM extraction_reports")
    suspend fun clearAllReports()
}

@Dao
interface AnalysisJobDao {
    @Query("SELECT * FROM analysis_jobs ORDER BY updated_at_epoch_ms DESC")
    fun observeAllJobs(): Flow<List<AnalysisJobEntity>>

    @Query("SELECT * FROM analysis_jobs WHERE project_id = :projectId ORDER BY updated_at_epoch_ms DESC")
    fun observeJobsForProject(projectId: String): Flow<List<AnalysisJobEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertJob(job: AnalysisJobEntity)

    @Query("DELETE FROM analysis_jobs WHERE project_id = :projectId")
    suspend fun deleteJobsForProject(projectId: String)

    @Query("DELETE FROM analysis_jobs")
    suspend fun clearAllJobs()
}

@Dao
interface ActivityEventDao {
    @Query("SELECT * FROM activity_events ORDER BY timestamp_epoch_ms DESC, id DESC LIMIT :limit")
    fun observeRecentActivity(limit: Int = 15): Flow<List<ActivityEventEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertEvent(event: ActivityEventEntity)

    @Query("DELETE FROM activity_events")
    suspend fun clearAllEvents()
}
