package com.example.features.workspace

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import com.example.AppContainer
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.core.model.InspectorProject
import com.example.core.model.WorkspaceLayoutMode
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.domain.usecases.BuildExplorerCatalogUseCase
import com.example.domain.usecases.DiscoverPreviewScreensUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.ObserveActualPreviewSessionUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObservePreviewSessionUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRuntimeSessionsUseCase
import com.example.domain.usecases.ObserveSelectedProjectIdUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.preview.DevicePreviewProfile
import com.example.runtime.InstrumentationSessionRecord
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.mapLatest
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
    val hasExtractedSnapshot: Boolean = false,
    val discoveredPreviewScreenCount: Int = 0,
    val activePreviewProfile: DevicePreviewProfile = DevicePreviewProfile(),
    val actualPreviewSession: ActualPreviewSessionRecord? = null,
    val runtimeInstrumentationSession: InstrumentationSessionRecord? = null,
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
    observeLatestExtractionReportUseCase: ObserveLatestExtractionReportUseCase? = null,
    observeExtractedArtifactsUseCase: ObserveExtractedArtifactsUseCase? = null,
    observeDecodedResourcesUseCase: ObserveDecodedResourcesUseCase? = null,
    observePreviewSessionUseCase: ObservePreviewSessionUseCase? = null,
    buildExplorerCatalogUseCase: BuildExplorerCatalogUseCase? = null,
    discoverPreviewScreensUseCase: DiscoverPreviewScreensUseCase? = null,
    loadPreviewDecodedManifestUseCase: LoadPreviewDecodedManifestUseCase? = null,
    observeActualPreviewSessionUseCase: ObserveActualPreviewSessionUseCase? = null,
    observeRuntimeSessionsUseCase: ObserveRuntimeSessionsUseCase? = null,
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
                if (job == null) {
                    flowOf(DecompilationSummarySlice(job = null))
                } else {
                    val classesFlow = observeDecompiledClassesUseCase?.invoke(job.jobId) ?: flowOf(emptyList())
                    val resourcesFlow = observeDecodedResourcesUseCase?.invoke(job.jobId) ?: flowOf(emptyList())
                    combine(classesFlow, resourcesFlow) { classes, resources ->
                        DecompilationSummarySlice(
                            job = job,
                            allClasses = classes,
                            previewClasses = classes.take(6),
                            resources = resources,
                        )
                    }
                }
            }
        }
    }

    private val previewSliceFlow = selectedProjectIdFlow.flatMapLatest { projectId ->
        if (projectId == null || observeLatestExtractionReportUseCase == null) {
            flowOf(PreviewSummarySlice())
        } else {
            val reportAndArtifactsFlow = observeLatestExtractionReportUseCase(projectId).flatMapLatest { report ->
                if (report == null || observeExtractedArtifactsUseCase == null) {
                    flowOf(report to emptyList())
                } else {
                    observeExtractedArtifactsUseCase(projectId, report.extractionVersion)
                        .flatMapLatest { arts -> flowOf(report to arts) }
                }
            }
            val sessionFlow = observePreviewSessionUseCase?.invoke(projectId) ?: flowOf(null)
            combine(
                reportAndArtifactsFlow,
                decompilationSliceFlow,
                sessionFlow,
            ) { (report, artifacts), decomp, session ->
                Triple(report to artifacts, decomp, session)
            }.mapLatest { (reportPair, decomp, session) ->
                val (report, artifacts) = reportPair
                val profile = session?.deviceProfile ?: DevicePreviewProfile()
                val hasExtraction = report != null || artifacts.isNotEmpty()
                val screenCount = if (!hasExtraction || discoverPreviewScreensUseCase == null) {
                    0
                } else {
                    runCatching {
                        val catalog = buildExplorerCatalogUseCase?.invoke(
                            projectId = projectId,
                            extractionReport = report,
                            extractedArtifacts = artifacts,
                            classes = decomp.allClasses,
                            resources = decomp.resources,
                        )
                        val manifest = catalog?.decodedManifest ?: loadPreviewDecodedManifestUseCase?.invoke(
                            projectId = projectId,
                            extractionReport = report,
                            extractedArtifacts = artifacts,
                        )
                        discoverPreviewScreensUseCase(
                            projectId = projectId,
                            decodedManifest = manifest,
                            extractedArtifacts = artifacts,
                            classes = decomp.allClasses,
                            resources = decomp.resources,
                            catalog = catalog,
                        ).size
                    }.getOrDefault(0)
                }
                PreviewSummarySlice(
                    hasExtraction = hasExtraction,
                    discoveredScreenCount = screenCount,
                    profile = profile,
                )
            }
        }
    }

    private val actualPreviewSessionFlow = selectedProjectIdFlow.flatMapLatest { projectId ->
        if (projectId == null || observeActualPreviewSessionUseCase == null) {
            flowOf(null)
        } else {
            observeActualPreviewSessionUseCase(projectId)
        }
    }

    private val runtimeSessionFlow = selectedProjectIdFlow.flatMapLatest { projectId ->
        if (projectId == null || observeRuntimeSessionsUseCase == null) {
            flowOf(null)
        } else {
            observeRuntimeSessionsUseCase(projectId).mapLatest { it.firstOrNull() }
        }
    }

    val uiState: StateFlow<WorkspaceUiState> = combine(
        observeProjectsUseCase(),
        selectedProjectIdFlow,
        observeSettingsUseCase(),
        panelControls,
        decompilationSliceFlow,
        previewSliceFlow,
        actualPreviewSessionFlow,
        runtimeSessionFlow,
    ) { values ->
        @Suppress("UNCHECKED_CAST")
        val projects = values[0] as List<InspectorProject>
        val selectedId = values[1] as com.example.core.model.ProjectId?
        val settings = values[2] as com.example.core.model.AppSettings
        val controls = values[3] as PanelControls
        val decomp = values[4] as DecompilationSummarySlice
        val preview = values[5] as PreviewSummarySlice
        val actualSession = values[6] as ActualPreviewSessionRecord?
        val runtimeSession = values[7] as InstrumentationSessionRecord?

        val selectedProject = selectedId?.let { id -> projects.firstOrNull { it.id == id } }
        val extracted = (selectedProject?.latestExtractionVersion ?: 0) > 0 || preview.hasExtraction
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
            hasExtractedSnapshot = extracted,
            discoveredPreviewScreenCount = preview.discoveredScreenCount,
            activePreviewProfile = preview.profile,
            actualPreviewSession = actualSession,
            runtimeInstrumentationSession = runtimeSession,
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
        val allClasses: List<DecompiledClassRecord> = emptyList(),
        val previewClasses: List<DecompiledClassRecord> = emptyList(),
        val resources: List<DecodedResourceEntry> = emptyList(),
    )

    private data class PreviewSummarySlice(
        val hasExtraction: Boolean = false,
        val discoveredScreenCount: Int = 0,
        val profile: DevicePreviewProfile = DevicePreviewProfile(),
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
                        observeLatestExtractionReportUseCase = container.observeLatestExtractionReportUseCase,
                        observeExtractedArtifactsUseCase = container.observeExtractedArtifactsUseCase,
                        observeDecodedResourcesUseCase = container.observeDecodedResourcesUseCase,
                        observePreviewSessionUseCase = container.observePreviewSessionUseCase,
                        buildExplorerCatalogUseCase = container.buildExplorerCatalogUseCase,
                        discoverPreviewScreensUseCase = container.discoverPreviewScreensUseCase,
                        loadPreviewDecodedManifestUseCase = container.loadPreviewDecodedManifestUseCase,
                        observeActualPreviewSessionUseCase = container.observeActualPreviewSessionUseCase,
                        observeRuntimeSessionsUseCase = container.observeRuntimeSessionsUseCase,
                    ) as T
                }
            }
    }
}
