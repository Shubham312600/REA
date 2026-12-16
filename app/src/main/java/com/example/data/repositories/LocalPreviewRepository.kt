package com.example.data.repositories

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.model.ProjectId
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.PreviewDao
import com.example.data.database.PreviewSessionEntity
import com.example.domain.repositories.PreviewRepository
import com.example.preview.PreviewSessionPreferences
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class LocalPreviewRepository(
    private val database: ApkInspectorDatabase,
    private val previewDao: PreviewDao = database.previewDao(),
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) : PreviewRepository {

    override fun observeSessionPreferences(projectId: ProjectId): Flow<PreviewSessionPreferences?> =
        previewDao.observeSession(projectId.value).map { it?.toDomain() }

    override suspend fun getSessionPreferences(projectId: ProjectId): AppResult<PreviewSessionPreferences?> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                previewDao.getSession(projectId.value)?.toDomain()
            }
        }

    override suspend fun saveSessionPreferences(preferences: PreviewSessionPreferences): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                previewDao.upsertSession(
                    PreviewSessionEntity.fromDomain(
                        preferences.copy(updatedAtEpochMs = System.currentTimeMillis()),
                    ),
                )
            }
        }

    private fun mapStorageError(throwable: Throwable): AppError =
        AppError.StorageUnavailable(
            userMessage = "Could not save or load reconstructed preview preferences.",
            technicalDetail = throwable.javaClass.simpleName,
            cause = throwable,
        ).also { logger.logError(TAG, it) }

    companion object {
        private const val TAG = "PreviewRepository"
    }
}
