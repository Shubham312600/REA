package com.example.features.workspace

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import com.example.AppContainer
import com.example.core.model.InspectorProject
import com.example.core.model.WorkspaceLayoutMode
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveSelectedProjectIdUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn

enum class WorkspaceTab {
    ACTUAL_PREVIEW,
    RECONSTRUCTED_PREVIEW,
    CODE,
    EXECUTION,
}

enum class PreviewMode {
    ACTUAL,
    RECONSTRUCTED,
}

data class WorkspaceUiState(
    val selectedProject: InspectorProject? = null,
    val availableProjectCount: Int = 0,
    val activeTab: WorkspaceTab = WorkspaceTab.ACTUAL_PREVIEW,
    val previewMode: PreviewMode = PreviewMode.ACTUAL,
    val preferredLayoutMode: WorkspaceLayoutMode = WorkspaceLayoutMode.AUTO_ADAPTIVE,
    val portraitLayoutOverride: WorkspaceLayoutMode? = null,
    val splitRatio: Float = 0.5f,
    val isExecutionExpanded: Boolean = true,
    val latestDecompilationJob: DecompilationJobRecord? = null,
    val decompiledClassesPreview: List<DecompiledClassRecord> = emptyList(),
) {
    fun shouldUseSplitInPortrait(): Boolean {
        val effective = portraitLayoutOverride ?: preferredLayoutMode
        return effective == WorkspaceLayoutMode.SPLIT_PANELS
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class WorkspaceViewModel(
    private val savedStateHandle: SavedStateHandle,
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeSelectedProjectIdUseCase: ObserveSelectedProjectIdUseCase,
    observeSettingsUseCase: ObserveSettingsUseCase,
    observeLatestUsableDecompilationJobUseCase: ObserveLatestUsableDecompilationJobUseCase? = null,
    observeDecompiledClassesUseCase: ObserveDecompiledClassesUseCase? = null,
) : ViewModel() {

    private val activeTabName = savedStateHandle.getStateFlow(KEY_ACTIVE_TAB, WorkspaceTab.ACTUAL_PREVIEW.name)
    private val previewModeName = savedStateHandle.getStateFlow(KEY_PREVIEW_MODE, PreviewMode.ACTUAL.name)
    private val portraitOverrideName = savedStateHandle.getStateFlow<String?>(KEY_PORTRAIT_OVERRIDE, null)
    private val splitRatio = savedStateHandle.getStateFlow(KEY_SPLIT_RATIO, 0.5f)
    private val executionExpanded = savedStateHandle.getStateFlow(KEY_EXECUTION_EXPANDED, true)

    private val panelControls = combine(
        activeTabName,
        previewModeName,
        portraitOverrideName,
        splitRatio,
        executionExpanded,
    ) { tabName, previewName, overrideName, ratio, execExpanded ->
        PanelControls(
            activeTab = runCatching { WorkspaceTab.valueOf(tabName) }.getOrDefault(WorkspaceTab.ACTUAL_PREVIEW),
            previewMode = runCatching { PreviewMode.valueOf(previewName) }.getOrDefault(PreviewMode.ACTUAL),
            portraitOverride = overrideName?.let { runCatching { WorkspaceLayoutMode.valueOf(it) }.getOrNull() },
            splitRatio = ratio.coerceIn(MIN_SPLIT_RATIO, MAX_SPLIT_RATIO),
            executionExpanded = execExpanded,
        )
    }

    private val selectedProjectIdFlow = observeSelectedProjectIdUseCase()

    private val decompilationSliceFlow = selectedProjectIdFlow.flatMapLatest { projectId ->
        if (projectId == null || observeLatestUsableDecompilationJobUseCase == null) {
            flowOf(DecompilationSummarySlice())
        } else {
            observeLatestUsableDecompilationJobUseCase(projectId).flatMapLatest { job ->
                if (job == null || observeDecompiledClassesUseCase == null) {
                    flowOf(DecompilationSummarySlice(job = job))
                } else {
                    observeDecompiledClassesUseCase(job.jobId).flatMapLatest { classes ->
                        flowOf(DecompilationSummarySlice(job = job, previewClasses = classes.take(6)))
                    }
                }
            }
        }
    }

    val uiState: StateFlow<WorkspaceUiState> = combine(
        observeProjectsUseCase(),
        selectedProjectIdFlow,
        observeSettingsUseCase(),
        panelControls,
        decompilationSliceFlow,
    ) { projects, selectedId, settings, controls, decomp ->
        val selectedProject = selectedId?.let { id -> projects.firstOrNull { it.id == id } }
        WorkspaceUiState(
            selectedProject = selectedProject,
            availableProjectCount = projects.size,
            activeTab = controls.activeTab,
            previewMode = controls.previewMode,
            preferredLayoutMode = settings.defaultWorkspaceLayout,
            portraitLayoutOverride = controls.portraitOverride,
            splitRatio = controls.splitRatio,
            isExecutionExpanded = controls.executionExpanded,
            latestDecompilationJob = decomp.job,
            decompiledClassesPreview = decomp.previewClasses,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = WorkspaceUiState(),
    )

    fun selectTab(tab: WorkspaceTab) {
        savedStateHandle[KEY_ACTIVE_TAB] = tab.name
        when (tab) {
            WorkspaceTab.ACTUAL_PREVIEW -> savedStateHandle[KEY_PREVIEW_MODE] = PreviewMode.ACTUAL.name
            WorkspaceTab.RECONSTRUCTED_PREVIEW -> savedStateHandle[KEY_PREVIEW_MODE] = PreviewMode.RECONSTRUCTED.name
            else -> Unit
        }
    }

    fun selectPreviewMode(mode: PreviewMode) {
        savedStateHandle[KEY_PREVIEW_MODE] = mode.name
        savedStateHandle[KEY_ACTIVE_TAB] = when (mode) {
            PreviewMode.ACTUAL -> WorkspaceTab.ACTUAL_PREVIEW.name
            PreviewMode.RECONSTRUCTED -> WorkspaceTab.RECONSTRUCTED_PREVIEW.name
        }
    }

    fun setPortraitLayoutMode(mode: WorkspaceLayoutMode) {
        savedStateHandle[KEY_PORTRAIT_OVERRIDE] = mode.name
    }

    fun adjustSplitRatio(delta: Float) {
        val next = (splitRatio.value + delta).coerceIn(MIN_SPLIT_RATIO, MAX_SPLIT_RATIO)
        savedStateHandle[KEY_SPLIT_RATIO] = next
    }

    fun toggleExecutionExpanded() {
        savedStateHandle[KEY_EXECUTION_EXPANDED] = !executionExpanded.value
    }

    private data class PanelControls(
        val activeTab: WorkspaceTab,
        val previewMode: PreviewMode,
        val portraitOverride: WorkspaceLayoutMode?,
        val splitRatio: Float,
        val executionExpanded: Boolean,
    )

    private data class DecompilationSummarySlice(
        val job: DecompilationJobRecord? = null,
        val previewClasses: List<DecompiledClassRecord> = emptyList(),
    )

    companion object {
        const val MIN_SPLIT_RATIO = 0.30f
        const val MAX_SPLIT_RATIO = 0.70f

        private const val KEY_ACTIVE_TAB = "workspace_active_tab"
        private const val KEY_PREVIEW_MODE = "workspace_preview_mode"
        private const val KEY_PORTRAIT_OVERRIDE = "workspace_portrait_override"
        private const val KEY_SPLIT_RATIO = "workspace_split_ratio"
        private const val KEY_EXECUTION_EXPANDED = "workspace_execution_expanded"

        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
                    return WorkspaceViewModel(
                        savedStateHandle = extras.createSavedStateHandle(),
                        observeProjectsUseCase = container.observeProjectsUseCase,
                        observeSelectedProjectIdUseCase = container.observeSelectedProjectIdUseCase,
                        observeSettingsUseCase = container.observeSettingsUseCase,
                        observeLatestUsableDecompilationJobUseCase = container.observeLatestUsableDecompilationJobUseCase,
                        observeDecompiledClassesUseCase = container.observeDecompiledClassesUseCase,
                    ) as T
                }
            }
    }
}
