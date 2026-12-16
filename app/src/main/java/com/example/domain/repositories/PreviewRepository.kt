package com.example.domain.repositories

import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.preview.PreviewSessionPreferences
import kotlinx.coroutines.flow.Flow

interface PreviewRepository {
    fun observeSessionPreferences(projectId: ProjectId): Flow<PreviewSessionPreferences?>
    suspend fun getSessionPreferences(projectId: ProjectId): AppResult<PreviewSessionPreferences?>
    suspend fun saveSessionPreferences(preferences: PreviewSessionPreferences): AppResult<Unit>
}
