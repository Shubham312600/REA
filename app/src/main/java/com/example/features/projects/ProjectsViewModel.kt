package com.example.features.projects

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import com.example.AppContainer
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.core.model.ProjectSortOrder
import com.example.core.model.WorkspaceStorageSummary
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.usecases.DeleteProjectWorkingDataUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.RemoveProjectFromListUseCase
import com.example.domain.usecases.RenameProjectUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

sealed interface ProjectDialogState {
    data object None : ProjectDialogState
    data object ImportUnavailable : ProjectDialogState
    data class Rename(val project: InspectorProject, val draftName: String) : ProjectDialogState
    data class ConfirmRemoveFromList(val project: InspectorProject) : ProjectDialogState
    data class ConfirmDeleteWorkingData(val project: InspectorProject) : ProjectDialogState
}

sealed interface ProjectsUiState {
    data object Loading : ProjectsUiState
    data class Content(
        val allProjectCount: Int,
        val visibleProjects: List<InspectorProject>,
        val searchQuery: String,
        val sortOrder: ProjectSortOrder,
        val isGridMode: Boolean,
        val storageSummary: WorkspaceStorageSummary?,
        val securityLimits: SecurityLimits,
        val activeError: AppError?,
        val statusMessage: String?,
        val dialogState: ProjectDialogState,
    ) : ProjectsUiState
}

class ProjectsViewModel(
    private val savedStateHandle: SavedStateHandle,
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeSettingsUseCase: ObserveSettingsUseCase,
    private val renameProjectUseCase: RenameProjectUseCase,
    private val removeProjectFromListUseCase: RemoveProjectFromListUseCase,
    private val deleteProjectWorkingDataUseCase: DeleteProjectWorkingDataUseCase,
    private val selectWorkspaceProjectUseCase: SelectWorkspaceProjectUseCase,
    private val storageManager: WorkspaceStorageManager,
) : ViewModel() {

    private val searchQuery = savedStateHandle.getStateFlow(KEY_SEARCH_QUERY, "")
    private val sortOrderName = savedStateHandle.getStateFlow(KEY_SORT_ORDER, ProjectSortOrder.RECENTLY_ADDED.name)
    private val isGridMode = savedStateHandle.getStateFlow(KEY_IS_GRID_MODE, false)

    private val activeError = MutableStateFlow<AppError?>(null)
    private val statusMessage = MutableStateFlow<String?>(null)
    private val dialogState = MutableStateFlow<ProjectDialogState>(ProjectDialogState.None)

    private val queryControls = combine(
        searchQuery,
        sortOrderName,
        isGridMode,
    ) { query, sortName, grid ->
        val sort = runCatching { ProjectSortOrder.valueOf(sortName) }
            .getOrDefault(ProjectSortOrder.RECENTLY_ADDED)
        QueryControls(query, sort, grid)
    }

    private val transientControls = combine(
        activeError,
        statusMessage,
        dialogState,
    ) { err, msg, dlg ->
        TransientControls(err, msg, dlg)
    }

    val uiState: StateFlow<ProjectsUiState> = combine(
        observeProjectsUseCase(),
        observeSettingsUseCase(),
        queryControls,
        transientControls,
    ) { projects, settings, controls, transient ->
        val normalizedQuery = controls.query.trim().lowercase()
        val filtered = if (normalizedQuery.isEmpty()) {
            projects
        } else {
            projects.filter { project ->
                project.name.lowercase().contains(normalizedQuery) ||
                    (project.packageNameHint?.lowercase()?.contains(normalizedQuery) == true) ||
                    project.fileMetadata.displayName.lowercase().contains(normalizedQuery)
            }
        }
        val sorted = when (controls.sortOrder) {
            ProjectSortOrder.RECENTLY_ADDED -> filtered.sortedByDescending { it.createdAtEpochMs }
            ProjectSortOrder.NAME -> filtered.sortedBy { it.name.lowercase() }
            ProjectSortOrder.SIZE -> filtered.sortedByDescending { it.fileMetadata.byteSize }
        }
        val storageSummary = (storageManager.getStorageSummary() as? AppResult.Success)?.value

        ProjectsUiState.Content(
            allProjectCount = projects.size,
            visibleProjects = sorted,
            searchQuery = controls.query,
            sortOrder = controls.sortOrder,
            isGridMode = controls.isGridMode,
            storageSummary = storageSummary,
            securityLimits = settings.securityLimits,
            activeError = transient.error,
            statusMessage = transient.statusMessage,
            dialogState = transient.dialogState,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = ProjectsUiState.Loading,
    )

    fun onSearchQueryChanged(query: String) {
        savedStateHandle[KEY_SEARCH_QUERY] = query
    }

    fun onSortOrderSelected(sortOrder: ProjectSortOrder) {
        savedStateHandle[KEY_SORT_ORDER] = sortOrder.name
    }

    fun onToggleGridMode() {
        savedStateHandle[KEY_IS_GRID_MODE] = !isGridMode.value
    }

    fun onImportApkClicked() {
        dialogState.value = ProjectDialogState.ImportUnavailable
    }

    fun onOpenProject(projectId: ProjectId, onNavigateToWorkspace: () -> Unit) {
        viewModelScope.launch {
            selectWorkspaceProjectUseCase(projectId)
            onNavigateToWorkspace()
        }
    }

    fun requestRename(project: InspectorProject) {
        dialogState.value = ProjectDialogState.Rename(project = project, draftName = project.name)
    }

    fun updateRenameDraft(draft: String) {
        val current = dialogState.value as? ProjectDialogState.Rename ?: return
        dialogState.value = current.copy(draftName = draft)
    }

    fun confirmRename() {
        val current = dialogState.value as? ProjectDialogState.Rename ?: return
        dialogState.value = ProjectDialogState.None
        viewModelScope.launch {
            when (val outcome = renameProjectUseCase(current.project.id, current.draftName)) {
                is AppResult.Success -> {
                    activeError.value = null
                    statusMessage.value = "Project renamed."
                }
                is AppResult.Failure -> activeError.value = outcome.error
            }
        }
    }

    fun requestRemoveFromList(project: InspectorProject) {
        dialogState.value = ProjectDialogState.ConfirmRemoveFromList(project)
    }

    fun confirmRemoveFromList(projectId: ProjectId) {
        dialogState.value = ProjectDialogState.None
        viewModelScope.launch {
            when (val outcome = removeProjectFromListUseCase(projectId)) {
                is AppResult.Success -> {
                    activeError.value = null
                    statusMessage.value = "Project removed from list. Original file untouched."
                }
                is AppResult.Failure -> activeError.value = outcome.error
            }
        }
    }

    fun requestDeleteWorkingData(project: InspectorProject) {
        dialogState.value = ProjectDialogState.ConfirmDeleteWorkingData(project)
    }

    fun confirmDeleteWorkingData(projectId: ProjectId) {
        dialogState.value = ProjectDialogState.None
        viewModelScope.launch {
            when (val outcome = deleteProjectWorkingDataUseCase(projectId)) {
                is AppResult.Success -> {
                    activeError.value = null
                    statusMessage.value = "App-private working data deleted. Original file untouched."
                }
                is AppResult.Failure -> activeError.value = outcome.error
            }
        }
    }

    fun dismissDialog() {
        dialogState.value = ProjectDialogState.None
    }

    fun dismissError() {
        activeError.value = null
    }

    fun consumeStatusMessage() {
        statusMessage.value = null
    }

    private data class QueryControls(
        val query: String,
        val sortOrder: ProjectSortOrder,
        val isGridMode: Boolean,
    )

    private data class TransientControls(
        val error: AppError?,
        val statusMessage: String?,
        val dialogState: ProjectDialogState,
    )

    companion object {
        private const val KEY_SEARCH_QUERY = "projects_search_query"
        private const val KEY_SORT_ORDER = "projects_sort_order"
        private const val KEY_IS_GRID_MODE = "projects_is_grid_mode"

        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
                    return ProjectsViewModel(
                        savedStateHandle = extras.createSavedStateHandle(),
                        observeProjectsUseCase = container.observeProjectsUseCase,
                        observeSettingsUseCase = container.observeSettingsUseCase,
                        renameProjectUseCase = container.renameProjectUseCase,
                        removeProjectFromListUseCase = container.removeProjectFromListUseCase,
                        deleteProjectWorkingDataUseCase = container.deleteProjectWorkingDataUseCase,
                        selectWorkspaceProjectUseCase = container.selectWorkspaceProjectUseCase,
                        storageManager = container.storageManager,
                    ) as T
                }
            }
    }
}
