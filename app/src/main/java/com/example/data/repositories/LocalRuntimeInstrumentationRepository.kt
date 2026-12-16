package com.example.data.repositories

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.model.ProjectId
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.RuntimeEventEntity
import com.example.data.database.RuntimeSessionEntity
import com.example.domain.repositories.RuntimeInstrumentationRepository
import com.example.runtime.InstrumentationSessionRecord
import com.example.runtime.RuntimeEvent
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class LocalRuntimeInstrumentationRepository(
    private val database: ApkInspectorDatabase,
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) : RuntimeInstrumentationRepository {

    private val dao = database.runtimeInstrumentationDao()

    override fun observeSessionsForProject(projectId: ProjectId): Flow<List<InstrumentationSessionRecord>> =
        dao.observeSessionsForProject(projectId.value).map { list -> list.map { it.toDomain() } }

    override suspend fun getLatestSessionForProject(projectId: ProjectId): InstrumentationSessionRecord? =
        withContext(dispatchers.io) {
            runCatching { dao.getLatestSessionForProject(projectId.value)?.toDomain() }.getOrNull()
        }

    override suspend fun saveSession(session: InstrumentationSessionRecord): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not persist runtime instrumentation session.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                dao.upsertSession(RuntimeSessionEntity.fromDomain(session))
            }
        }

    override fun observeEventsForProject(projectId: ProjectId, limit: Int): Flow<List<RuntimeEvent>> =
        dao.observeEventsForProject(projectId.value, limit).map { list -> list.map { it.toDomain() } }

    override fun observeEventsForSession(sessionId: String, limit: Int): Flow<List<RuntimeEvent>> =
        dao.observeEventsForSession(sessionId, limit).map { list -> list.map { it.toDomain() } }

    override suspend fun getAllEventsForProject(projectId: ProjectId): List<RuntimeEvent> =
        withContext(dispatchers.io) {
            runCatching { dao.getAllEventsForProject(projectId.value).map { it.toDomain() } }
                .getOrDefault(emptyList())
        }

    override suspend fun appendEventsBatch(
        projectId: ProjectId,
        events: List<RuntimeEvent>,
        maxEventsForProject: Int,
    ): AppResult<Int> = withContext(dispatchers.io) {
        if (events.isEmpty()) return@withContext AppResult.Success(0)
        runCatchingAppResult(
            errorMapper = { throwable ->
                AppError.StorageUnavailable(
                    userMessage = "Could not store runtime instrumentation events.",
                    technicalDetail = throwable.javaClass.simpleName,
                    cause = throwable,
                ).also { logger.logError(TAG, it) }
            },
        ) {
            dao.insertEventsWithQuota(
                projectId = projectId.value,
                events = events.map { RuntimeEventEntity.fromDomain(it) },
                maxEventsForProject = maxEventsForProject.coerceAtLeast(10),
            )
        }
    }

    override suspend fun clearTracesForProject(projectId: ProjectId): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not clear runtime trace records.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                dao.deleteEventsForProject(projectId.value)
                dao.deleteSessionsForProject(projectId.value)
            }
        }

    companion object {
        private const val TAG = "RuntimeInstrRepo"
    }
}
