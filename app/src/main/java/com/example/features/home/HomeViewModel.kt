package com.example.features.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.core.common.AppResult
import com.example.core.model.ActivityEventRecord
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.core.model.WorkspaceStorageSummary
import com.example.core.permissions.CapabilityInspector
import com.example.core.permissions.CapabilityItem
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.DiagnosticsRepository
import com.example.domain.usecases.ObserveAllSessionsUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRecentActivityUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

sealed interface HomeUiState {
    data object Loading : HomeUiState
    data class Content(
        val projectCount: Int,
        val recentProjects: List<InspectorProject>,
        val sessionCount: Int,
        val recentActivity: List<ActivityEventRecord>,
        val logCount: Int,
        val loggingEnabled: Boolean,
        val securityLimits: SecurityLimits,
        val storageSummary: WorkspaceStorageSummary?,
        val storageErrorMessage: String?,
        val capabilities: List<CapabilityItem>,
        val showImportUnavailableDialog: Boolean,
    ) : HomeUiState
}

class HomeViewModel(
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeAllSessionsUseCase: ObserveAllSessionsUseCase,
    observeRecentActivityUseCase: ObserveRecentActivityUseCase,
    observeSettingsUseCase: ObserveSettingsUseCase,
    diagnosticsRepository: DiagnosticsRepository,
    private val selectWorkspaceProjectUseCase: SelectWorkspaceProjectUseCase,
    private val storageManager: WorkspaceStorageManager,
    private val capabilityInspector: CapabilityInspector,
) : ViewModel() {

    private val showImportDialog = MutableStateFlow(false)

    private val databaseFeeds = combine(
        observeProjectsUseCase(),
        observeAllSessionsUseCase(),
        observeRecentActivityUseCase(limit = 6),
    ) { projects, sessions, activity ->
        DatabaseFeeds(projects, sessions.size, activity)
    }

    val uiState: StateFlow<HomeUiState> = combine(
        databaseFeeds,
        observeSettingsUseCase(),
        diagnosticsRepository.logEntries,
        showImportDialog,
    ) { feeds, settings, logs, importDialogVisible ->
        val storageOutcome = storageManager.getStorageSummary()
        val storageSummary = (storageOutcome as? AppResult.Success)?.value
        val storageError = (storageOutcome as? AppResult.Failure)?.error?.let {
            "${it.userMessage} (${it.diagnosticId})"
        }
        HomeUiState.Content(
            projectCount = feeds.projects.size,
            recentProjects = feeds.projects.take(4),
            sessionCount = feeds.sessionCount,
            recentActivity = feeds.recentActivity,
            logCount = logs.size,
            loggingEnabled = settings.loggingEnabled,
            securityLimits = settings.securityLimits,
            storageSummary = storageSummary,
            storageErrorMessage = storageError,
            capabilities = capabilityInspector.inspectCapabilities(),
            showImportUnavailableDialog = importDialogVisible,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = HomeUiState.Loading,
    )

    fun onImportApkClicked() {
        showImportDialog.value = true
    }

    fun dismissImportUnavailableDialog() {
        showImportDialog.value = false
    }

    fun selectProjectForWorkspace(projectId: ProjectId, onSelected: () -> Unit) {
        viewModelScope.launch {
            selectWorkspaceProjectUseCase(projectId)
            onSelected()
        }
    }

    private data class DatabaseFeeds(
        val projects: List<InspectorProject>,
        val sessionCount: Int,
        val recentActivity: List<ActivityEventRecord>,
    )

    companion object {
        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T = HomeViewModel(
                    observeProjectsUseCase = container.observeProjectsUseCase,
                    observeAllSessionsUseCase = container.observeAllSessionsUseCase,
                    observeRecentActivityUseCase = container.observeRecentActivityUseCase,
                    observeSettingsUseCase = container.observeSettingsUseCase,
                    diagnosticsRepository = container.diagnosticsRepository,
                    selectWorkspaceProjectUseCase = container.selectWorkspaceProjectUseCase,
                    storageManager = container.storageManager,
                    capabilityInspector = container.capabilityInspector,
                ) as T
            }
    }
}
