package com.example.domain.repositories

import com.example.core.common.AppResult
import com.example.core.logging.CrashReportSummary
import com.example.core.logging.LogEntry
import com.example.core.logging.LogLevel
import com.example.core.model.ActivityEventRecord
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AppSettings
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectId
import com.example.core.model.SecurityLimitPreset
import com.example.core.model.ThemeMode
import com.example.core.model.WorkspaceLayoutMode
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

interface ProjectRepository {
    fun observeProjects(): Flow<List<InspectorProject>>
    fun observeProjectCount(): Flow<Int>
    fun observeAllSessions(): Flow<List<AnalysisJobRecord>>
    fun observeJobsForProject(projectId: ProjectId): Flow<List<AnalysisJobRecord>>
    fun observeProjectArtifacts(projectId: ProjectId): Flow<List<ProjectArtifact>>
    fun observeLatestExtractionReport(projectId: ProjectId): Flow<ExtractionReport?>
    fun observeExtractionReports(projectId: ProjectId): Flow<List<ExtractionReport>>
    fun observeExtractedArtifacts(projectId: ProjectId, extractionVersion: Int): Flow<List<ExtractedArtifactRecord>>
    fun observeRecentActivity(limit: Int = 15): Flow<List<ActivityEventRecord>>

    suspend fun getProject(projectId: ProjectId): AppResult<InspectorProject?>
    suspend fun getProjectArtifacts(projectId: ProjectId): AppResult<List<ProjectArtifact>>
    suspend fun getExtractedArtifacts(projectId: ProjectId, extractionVersion: Int): AppResult<List<ExtractedArtifactRecord>>
    suspend fun saveProject(project: InspectorProject): AppResult<Unit>
    suspend fun saveImportedProject(
        project: InspectorProject,
        artifacts: List<ProjectArtifact>,
        importSession: AnalysisJobRecord,
        activityDetail: String,
    ): AppResult<Unit>
    suspend fun saveExtractionOutcome(
        report: ExtractionReport,
        artifacts: List<ExtractedArtifactRecord>,
        extractionJob: AnalysisJobRecord,
        updateProjectLatestVersion: Boolean,
        activityDetail: String,
    ): AppResult<Unit>
    suspend fun renameProject(projectId: ProjectId, newName: String): AppResult<Unit>
    suspend fun touchProjectOpened(projectId: ProjectId): AppResult<Unit>
    suspend fun removeProjectFromList(projectId: ProjectId): AppResult<Unit>
    suspend fun deleteProjectWorkingData(projectId: ProjectId): AppResult<Unit>
    suspend fun deleteProject(projectId: ProjectId): AppResult<Unit>
    suspend fun recordActivity(actionTitle: String, detail: String): AppResult<Unit>
    suspend fun clearAllLocalData(): AppResult<Unit>
}

interface SettingsRepository {
    fun observeSettings(): Flow<AppSettings>
    fun observeSelectedProjectId(): Flow<ProjectId?>
    suspend fun setThemeMode(themeMode: ThemeMode): AppResult<Unit>
    suspend fun setDefaultWorkspaceLayout(layoutMode: WorkspaceLayoutMode): AppResult<Unit>
    suspend fun setLoggingEnabled(enabled: Boolean): AppResult<Unit>
    suspend fun setMinimumLogLevel(level: LogLevel): AppResult<Unit>
    suspend fun setSecurityLimitPreset(preset: SecurityLimitPreset): AppResult<Unit>
    suspend fun setSelectedProjectId(projectId: ProjectId?): AppResult<Unit>
}

interface DiagnosticsRepository {
    val logEntries: StateFlow<List<LogEntry>>
    val latestCrashReport: StateFlow<CrashReportSummary?>

    fun runRedactionSelfCheck(): AppResult<Unit>
    fun clearLogs(): AppResult<Unit>
    fun buildExportPayload(appVersion: String): String
}
