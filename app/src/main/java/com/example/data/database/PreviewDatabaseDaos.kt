package com.example.data.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface PreviewDao {
    @Query("SELECT * FROM preview_sessions WHERE project_id = :projectId LIMIT 1")
    fun observeSession(projectId: String): Flow<PreviewSessionEntity?>

    @Query("SELECT * FROM preview_sessions WHERE project_id = :projectId LIMIT 1")
    suspend fun getSession(projectId: String): PreviewSessionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSession(session: PreviewSessionEntity)

    @Query("DELETE FROM preview_sessions WHERE project_id = :projectId")
    suspend fun deleteSessionForProject(projectId: String)

    @Query("DELETE FROM preview_sessions")
    suspend fun clearAllSessions()
}
