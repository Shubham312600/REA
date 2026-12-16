package com.example.data.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

@Dao
interface RuntimeInstrumentationDao {

    @Query("SELECT * FROM runtime_sessions WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC")
    fun observeSessionsForProject(projectId: String): Flow<List<RuntimeSessionEntity>>

    @Query("SELECT * FROM runtime_sessions WHERE project_id = :projectId ORDER BY started_at_epoch_ms DESC LIMIT 1")
    suspend fun getLatestSessionForProject(projectId: String): RuntimeSessionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSession(session: RuntimeSessionEntity)

    @Query("SELECT * FROM runtime_events WHERE project_id = :projectId ORDER BY wall_clock_epoch_ms DESC, sequence_number DESC LIMIT :limit")
    fun observeEventsForProject(projectId: String, limit: Int): Flow<List<RuntimeEventEntity>>

    @Query("SELECT * FROM runtime_events WHERE session_id = :sessionId ORDER BY sequence_number DESC LIMIT :limit")
    fun observeEventsForSession(sessionId: String, limit: Int): Flow<List<RuntimeEventEntity>>

    @Query("SELECT * FROM runtime_events WHERE project_id = :projectId ORDER BY wall_clock_epoch_ms ASC, sequence_number ASC")
    suspend fun getAllEventsForProject(projectId: String): List<RuntimeEventEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertEvents(events: List<RuntimeEventEntity>)

    @Query("SELECT COUNT(*) FROM runtime_events WHERE project_id = :projectId")
    suspend fun countEventsForProject(projectId: String): Int

    @Query(
        """
        DELETE FROM runtime_events WHERE event_id IN (
            SELECT event_id FROM runtime_events
            WHERE project_id = :projectId
            ORDER BY wall_clock_epoch_ms ASC, sequence_number ASC
            LIMIT :deleteCount
        )
        """,
    )
    suspend fun deleteOldestEventsForProject(projectId: String, deleteCount: Int): Int

    @Transaction
    suspend fun insertEventsWithQuota(
        projectId: String,
        events: List<RuntimeEventEntity>,
        maxEventsForProject: Int,
    ): Int {
        insertEvents(events)
        val total = countEventsForProject(projectId)
        val excess = total - maxEventsForProject
        return if (excess > 0) {
            deleteOldestEventsForProject(projectId, excess)
        } else {
            0
        }
    }

    @Query("DELETE FROM runtime_events WHERE project_id = :projectId")
    suspend fun deleteEventsForProject(projectId: String)

    @Query("DELETE FROM runtime_sessions WHERE project_id = :projectId")
    suspend fun deleteSessionsForProject(projectId: String)

    @Query("DELETE FROM runtime_events")
    suspend fun clearAllEvents()

    @Query("DELETE FROM runtime_sessions")
    suspend fun clearAllSessions()
}
