package com.example.data.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ActualPreviewDao {
    @Query("SELECT * FROM actual_preview_sessions WHERE project_id = :projectId LIMIT 1")
    fun observeSession(projectId: String): Flow<ActualPreviewSessionEntity?>

    @Query("SELECT * FROM actual_preview_sessions WHERE project_id = :projectId LIMIT 1")
    suspend fun getSession(projectId: String): ActualPreviewSessionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSession(session: ActualPreviewSessionEntity)

    @Query("DELETE FROM actual_preview_sessions WHERE project_id = :projectId")
    suspend fun deleteSessionForProject(projectId: String)

    @Query("DELETE FROM actual_preview_sessions")
    suspend fun clearAllSessions()

    @Query("SELECT * FROM actual_preview_screenshots WHERE project_id = :projectId ORDER BY captured_at_epoch_ms DESC")
    fun observeScreenshots(projectId: String): Flow<List<ActualPreviewScreenshotEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertScreenshot(screenshot: ActualPreviewScreenshotEntity)

    @Query("DELETE FROM actual_preview_screenshots WHERE screenshot_id = :screenshotId")
    suspend fun deleteScreenshotById(screenshotId: String)

    @Query("DELETE FROM actual_preview_screenshots WHERE project_id = :projectId")
    suspend fun deleteScreenshotsForProject(projectId: String)

    @Query("DELETE FROM actual_preview_screenshots")
    suspend fun clearAllScreenshots()
}
