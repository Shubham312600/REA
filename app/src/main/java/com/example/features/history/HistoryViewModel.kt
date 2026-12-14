package com.example.features.history

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import com.example.AppContainer
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.InspectorProject
import com.example.core.model.SessionType
import com.example.domain.usecases.ObserveAllSessionsUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

data class HistoryUiState(
    val projects: List<InspectorProject> = emptyList(),
    val filteredSessions: List<AnalysisJobRecord> = emptyList(),
    val totalSessionCount: Int = 0,
    val selectedProjectIdFilter: String? = null,
    val selectedSessionTypeFilter: SessionType? = null,
    val inspectedSession: AnalysisJobRecord? = null,
)

class HistoryViewModel(
    private val savedStateHandle: SavedStateHandle,
    observeAllSessionsUseCase: ObserveAllSessionsUseCase,
    observeProjectsUseCase: ObserveProjectsUseCase,
) : ViewModel() {

    private val projectIdFilter = savedStateHandle.getStateFlow<String?>(KEY_PROJECT_FILTER, null)
    private val sessionTypeFilterName = savedStateHandle.getStateFlow<String?>(KEY_SESSION_TYPE_FILTER, null)
    private val inspectedSession = MutableStateFlow<AnalysisJobRecord?>(null)

    val uiState: StateFlow<HistoryUiState> = combine(
        observeProjectsUseCase(),
        observeAllSessionsUseCase(),
        projectIdFilter,
        sessionTypeFilterName,
        inspectedSession,
    ) { projects, sessions, selectedProjId, typeName, detailSession ->
        val selectedType = typeName?.let { runCatching { SessionType.valueOf(it) }.getOrNull() }
        val filtered = sessions.filter { record ->
            val matchesProject = selectedProjId == null || record.projectId.value == selectedProjId
            val matchesType = selectedType == null || record.sessionType == selectedType
            matchesProject && matchesType
        }
        HistoryUiState(
            projects = projects,
            filteredSessions = filtered,
            totalSessionCount = sessions.size,
            selectedProjectIdFilter = selectedProjId,
            selectedSessionTypeFilter = selectedType,
            inspectedSession = detailSession,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = HistoryUiState(),
    )

    fun selectProjectFilter(projectId: String?) {
        savedStateHandle[KEY_PROJECT_FILTER] = projectId
    }

    fun selectSessionTypeFilter(type: SessionType?) {
        savedStateHandle[KEY_SESSION_TYPE_FILTER] = type?.name
    }

    fun openSessionDetail(record: AnalysisJobRecord) {
        inspectedSession.value = record
    }

    fun dismissSessionDetail() {
        inspectedSession.value = null
    }

    companion object {
        private const val KEY_PROJECT_FILTER = "history_project_filter"
        private const val KEY_SESSION_TYPE_FILTER = "history_session_type_filter"

        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
                    return HistoryViewModel(
                        savedStateHandle = extras.createSavedStateHandle(),
                        observeAllSessionsUseCase = container.observeAllSessionsUseCase,
                        observeProjectsUseCase = container.observeProjectsUseCase,
                    ) as T
                }
            }
    }
}
