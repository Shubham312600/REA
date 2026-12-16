package com.example.domain.repositories

import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.runtime.InstrumentationSessionRecord
import com.example.runtime.RuntimeEvent
import kotlinx.coroutines.flow.Flow

interface RuntimeInstrumentationRepository {
    fun observeSessionsForProject(projectId: ProjectId): Flow<List<InstrumentationSessionRecord>>
    suspend fun getLatestSessionForProject(projectId: ProjectId): InstrumentationSessionRecord?
    suspend fun saveSession(session: InstrumentationSessionRecord): AppResult<Unit>
    fun observeEventsForProject(projectId: ProjectId, limit: Int = 500): Flow<List<RuntimeEvent>>
    fun observeEventsForSession(sessionId: String, limit: Int = 500): Flow<List<RuntimeEvent>>
    suspend fun getAllEventsForProject(projectId: ProjectId): List<RuntimeEvent>
    suspend fun appendEventsBatch(
        projectId: ProjectId,
        events: List<RuntimeEvent>,
        maxEventsForProject: Int,
    ): AppResult<Int>

    suspend fun clearTracesForProject(projectId: ProjectId): AppResult<Unit>
}
