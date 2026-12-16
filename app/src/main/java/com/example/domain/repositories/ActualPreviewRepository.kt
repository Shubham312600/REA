package com.example.domain.repositories

import com.example.actualpreview.ActualPreviewScreenshotRecord
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import kotlinx.coroutines.flow.Flow

interface ActualPreviewRepository {
    fun observeSession(projectId: ProjectId): Flow<ActualPreviewSessionRecord?>
    suspend fun getSession(projectId: ProjectId): ActualPreviewSessionRecord?
    suspend fun saveSession(session: ActualPreviewSessionRecord): AppResult<Unit>
    fun observeScreenshots(projectId: ProjectId): Flow<List<ActualPreviewScreenshotRecord>>
    suspend fun saveScreenshot(screenshot: ActualPreviewScreenshotRecord): AppResult<Unit>
    suspend fun deleteScreenshot(screenshotId: String): AppResult<Unit>
}
