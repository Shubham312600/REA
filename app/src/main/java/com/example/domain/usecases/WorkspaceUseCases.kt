package com.example.domain.usecases

import com.example.apk.ApkImportEngine
import com.example.apk.ApkImportResult
import com.example.apk.ImportProgress
import com.example.core.common.AppResult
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
import com.example.core.security.SecurityLimits
import com.example.domain.repositories.DiagnosticsRepository
import com.example.domain.repositories.ProjectRepository
import com.example.domain.repositories.SettingsRepository
import com.example.extraction.ApkExtractionEngine
import com.example.extraction.ApkExtractionResult
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionIntegrityReport
import com.example.extraction.ExtractionProgress
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.flow.Flow

class ImportApkUseCase(
    private val importEngine: ApkImportEngine,
) {
    suspend operator fun invoke(
        uriString: String,
        limits: SecurityLimits,
        onProgress: (ImportProgress) -> Unit = {},
    ): AppResult<ApkImportResult> = importEngine.importDocument(
        uriString = uriString,
        limits = limits,
        onProgress = onProgress,
    )
}

class ExtractApkUseCase(
    private val extractionEngine: ApkExtractionEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        limits: SecurityLimits,
        onProgress: (ExtractionProgress) -> Unit = {},
    ): AppResult<ApkExtractionResult> = extractionEngine.extractProject(
        projectId = projectId,
        limits = limits,
        onProgress = onProgress,
    )
}

class VerifyExtractionIntegrityUseCase(
    private val extractionEngine: ApkExtractionEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        verifySha256: Boolean = false,
        limits: SecurityLimits = SecurityLimits(),
    ): AppResult<ExtractionIntegrityReport> = extractionEngine.verifyProjectExtractionIntegrity(
        projectId = projectId,
        verifySha256 = verifySha256,
        limits = limits,
    )
}

class ObserveLatestExtractionReportUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<ExtractionReport?> =
        projectRepository.observeLatestExtractionReport(projectId)
}

class ObserveExtractedArtifactsUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(projectId: ProjectId, extractionVersion: Int): Flow<List<ExtractedArtifactRecord>> =
        projectRepository.observeExtractedArtifacts(projectId, extractionVersion)
}

class ObserveProjectArtifactsUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<List<ProjectArtifact>> =
        projectRepository.observeProjectArtifacts(projectId)
}

class ObserveProjectsUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(): Flow<List<InspectorProject>> = projectRepository.observeProjects()
}

class ObserveProjectCountUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(): Flow<Int> = projectRepository.observeProjectCount()
}

class ObserveAllSessionsUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(): Flow<List<AnalysisJobRecord>> = projectRepository.observeAllSessions()
}

class ObserveRecentActivityUseCase(
    private val projectRepository: ProjectRepository,
) {
    operator fun invoke(limit: Int = 10): Flow<List<ActivityEventRecord>> =
        projectRepository.observeRecentActivity(limit)
}

class RenameProjectUseCase(
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(projectId: ProjectId, newName: String): AppResult<Unit> =
        projectRepository.renameProject(projectId, newName)
}

class RemoveProjectFromListUseCase(
    private val projectRepository: ProjectRepository,
    private val settingsRepository: SettingsRepository,
) {
    suspend operator fun invoke(projectId: ProjectId): AppResult<Unit> {
        val result = projectRepository.removeProjectFromList(projectId)
        if (result.isSuccess) {
            settingsRepository.setSelectedProjectId(null)
        }
        return result
    }
}

class DeleteProjectWorkingDataUseCase(
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(projectId: ProjectId): AppResult<Unit> =
        projectRepository.deleteProjectWorkingData(projectId)
}

class DeleteProjectUseCase(
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(projectId: ProjectId): AppResult<Unit> =
        projectRepository.deleteProject(projectId)
}

class SelectWorkspaceProjectUseCase(
    private val projectRepository: ProjectRepository,
    private val settingsRepository: SettingsRepository,
) {
    suspend operator fun invoke(projectId: ProjectId?): AppResult<Unit> {
        if (projectId != null) {
            projectRepository.touchProjectOpened(projectId)
        }
        return settingsRepository.setSelectedProjectId(projectId)
    }
}

class ObserveSelectedProjectIdUseCase(
    private val settingsRepository: SettingsRepository,
) {
    operator fun invoke(): Flow<ProjectId?> = settingsRepository.observeSelectedProjectId()
}

class ClearAllLocalDataUseCase(
    private val projectRepository: ProjectRepository,
    private val settingsRepository: SettingsRepository,
    private val diagnosticsRepository: DiagnosticsRepository,
) {
    suspend operator fun invoke(): AppResult<Unit> {
        diagnosticsRepository.clearLogs()
        settingsRepository.setSelectedProjectId(null)
        return projectRepository.clearAllLocalData()
    }
}

class ObserveSettingsUseCase(
    private val settingsRepository: SettingsRepository,
) {
    operator fun invoke(): Flow<AppSettings> = settingsRepository.observeSettings()
}

class UpdateThemeModeUseCase(
    private val settingsRepository: SettingsRepository,
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(themeMode: ThemeMode): AppResult<Unit> {
        val result = settingsRepository.setThemeMode(themeMode)
        if (result.isSuccess) {
            projectRepository.recordActivity(
                actionTitle = "Theme Updated",
                detail = "Switched appearance to ${themeMode.name.lowercase().replaceFirstChar { it.uppercase() }} mode.",
            )
        }
        return result
    }
}

class UpdateWorkspaceLayoutUseCase(
    private val settingsRepository: SettingsRepository,
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(layoutMode: WorkspaceLayoutMode): AppResult<Unit> {
        val result = settingsRepository.setDefaultWorkspaceLayout(layoutMode)
        if (result.isSuccess) {
            projectRepository.recordActivity(
                actionTitle = "Workspace Layout Updated",
                detail = "Default layout set to ${layoutMode.name.replace('_', ' ').lowercase()}.",
            )
        }
        return result
    }
}

class UpdateLoggingSettingsUseCase(
    private val settingsRepository: SettingsRepository,
) {
    suspend fun setEnabled(enabled: Boolean): AppResult<Unit> =
        settingsRepository.setLoggingEnabled(enabled)

    suspend fun setMinimumLevel(level: LogLevel): AppResult<Unit> =
        settingsRepository.setMinimumLogLevel(level)
}

class UpdateSecurityPresetUseCase(
    private val settingsRepository: SettingsRepository,
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(preset: SecurityLimitPreset): AppResult<Unit> {
        val result = settingsRepository.setSecurityLimitPreset(preset)
        if (result.isSuccess) {
            projectRepository.recordActivity(
                actionTitle = "Security Limits Updated",
                detail = "Resource limit profile changed to ${preset.name.lowercase().replaceFirstChar { it.uppercase() }}.",
            )
        }
        return result
    }
}

class RunDiagnosticsSelfCheckUseCase(
    private val diagnosticsRepository: DiagnosticsRepository,
    private val projectRepository: ProjectRepository,
) {
    suspend operator fun invoke(): AppResult<Unit> {
        val result = diagnosticsRepository.runRedactionSelfCheck()
        if (result.isSuccess) {
            projectRepository.recordActivity(
                actionTitle = "Diagnostics Self-Check",
                detail = "Verified sensitive-data redaction pipeline locally.",
            )
        }
        return result
    }
}
