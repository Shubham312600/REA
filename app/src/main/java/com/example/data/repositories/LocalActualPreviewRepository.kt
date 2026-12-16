package com.example.data.repositories

import com.example.actualpreview.ActualPreviewScreenshotRecord
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.model.ProjectId
import com.example.data.database.ActualPreviewScreenshotEntity
import com.example.data.database.ActualPreviewSessionEntity
import com.example.data.database.ApkInspectorDatabase
import com.example.domain.repositories.ActualPreviewRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class LocalActualPreviewRepository(
    private val database: ApkInspectorDatabase,
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) : ActualPreviewRepository {

    private val dao = database.actualPreviewDao()

    override fun observeSession(projectId: ProjectId): Flow<ActualPreviewSessionRecord?> =
        dao.observeSession(projectId.value).map { it?.toDomain() }

    override suspend fun getSession(projectId: ProjectId): ActualPreviewSessionRecord? =
        withContext(dispatchers.io) {
            runCatching { dao.getSession(projectId.value)?.toDomain() }.getOrNull()
        }

    override suspend fun saveSession(session: ActualPreviewSessionRecord): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not persist actual preview session state.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                dao.upsertSession(ActualPreviewSessionEntity.fromDomain(session))
            }
        }

    override fun observeScreenshots(projectId: ProjectId): Flow<List<ActualPreviewScreenshotRecord>> =
        dao.observeScreenshots(projectId.value).map { list -> list.map { it.toDomain() } }

    override suspend fun saveScreenshot(screenshot: ActualPreviewScreenshotRecord): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not persist preview screenshot record.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                dao.insertScreenshot(ActualPreviewScreenshotEntity.fromDomain(screenshot))
            }
        }

    override suspend fun deleteScreenshot(screenshotId: String): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult {
                dao.deleteScreenshotById(screenshotId)
            }
        }

    companion object {
        private const val TAG = "ActualPreviewRepo"
    }
}
