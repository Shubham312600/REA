package com.example.features.preview

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompiledClassRecord
import com.example.domain.usecases.BuildExplorerCatalogUseCase
import com.example.domain.usecases.BuildPreviewBundleUseCase
import com.example.domain.usecases.DiscoverPreviewScreensUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObservePreviewSessionUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.SavePreviewSessionUseCase
import com.example.explorer.ExplorerDocumentCatalog
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.preview.DevicePreviewProfile
import com.example.preview.DiscoveredPreviewScreen
import com.example.preview.PreviewBundleResult
import com.example.preview.PreviewIrNode
import com.example.preview.PreviewSessionPreferences
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class PreviewCompactPane {
    CANVAS,
    SCREENS,
    PROFILE,
    INSPECTOR,
    DIAGNOSTICS,
}

enum class PreviewWideLeftTab {
    SCREENS,
    PROFILE,
}

enum class PreviewWideRightTab {
    INSPECTOR,
    DIAGNOSTICS,
}

data class PreviewUiState(
    val isLoading: Boolean = true,
    val isCompiling: Boolean = false,
    val project: InspectorProject? = null,
    val extractionReport: ExtractionReport? = null,
    val discoveredScreens: List<DiscoveredPreviewScreen> = emptyList(),
    val selectedScreen: DiscoveredPreviewScreen? = null,
    val deviceProfile: DevicePreviewProfile = DevicePreviewProfile(),
    val zoomScale: Float = 1.0f,
    val showHierarchyBounds: Boolean = true,
    val bundle: PreviewBundleResult? = null,
    val selectedNodeId: String? = null,
    val selectedNode: PreviewIrNode? = null,
    val compactPane: PreviewCompactPane = PreviewCompactPane.CANVAS,
    val wideLeftTab: PreviewWideLeftTab = PreviewWideLeftTab.SCREENS,
    val wideRightTab: PreviewWideRightTab = PreviewWideRightTab.INSPECTOR,
    val showRawXmlInDiagnostics: Boolean = false,
    val showActualPreviewComparisonDialog: Boolean = false,
    val transientNotice: String? = null,
)

private data class PreviewArtifactBundle(
    val project: InspectorProject?,
    val extractionReport: ExtractionReport?,
    val extractedArtifacts: List<ExtractedArtifactRecord>,
    val classes: List<DecompiledClassRecord>,
    val resources: List<DecodedResourceEntry>,
)

private data class PreviewLocalState(
    val isDiscovering: Boolean = true,
    val isCompiling: Boolean = false,
    val discoveredScreens: List<DiscoveredPreviewScreen> = emptyList(),
    val selectedScreenId: String? = null,
    val deviceProfile: DevicePreviewProfile = DevicePreviewProfile(),
    val zoomScale: Float = 1.0f,
    val showHierarchyBounds: Boolean = true,
    val bundle: PreviewBundleResult? = null,
    val selectedNodeId: String? = null,
    val compactPane: PreviewCompactPane = PreviewCompactPane.CANVAS,
    val wideLeftTab: PreviewWideLeftTab = PreviewWideLeftTab.SCREENS,
    val wideRightTab: PreviewWideRightTab = PreviewWideRightTab.INSPECTOR,
    val showRawXmlInDiagnostics: Boolean = false,
    val showActualPreviewComparisonDialog: Boolean = false,
    val transientNotice: String? = null,
)

@OptIn(ExperimentalCoroutinesApi::class)
class PreviewViewModel(
    private val projectId: ProjectId,
    private val initialDocumentId: String? = null,
    observeProjects: ObserveProjectsUseCase,
    observeLatestExtractionReport: ObserveLatestExtractionReportUseCase,
    observeExtractedArtifacts: ObserveExtractedArtifactsUseCase,
    observeLatestUsableDecompilationJob: ObserveLatestUsableDecompilationJobUseCase,
    observeDecompiledClasses: ObserveDecompiledClassesUseCase,
    observeDecodedResources: ObserveDecodedResourcesUseCase,
    private val observePreviewSession: ObservePreviewSessionUseCase,
    private val savePreviewSession: SavePreviewSessionUseCase,
    private val buildExplorerCatalog: BuildExplorerCatalogUseCase,
    private val loadPreviewDecodedManifest: LoadPreviewDecodedManifestUseCase,
    private val discoverPreviewScreens: DiscoverPreviewScreensUseCase,
    private val buildPreviewBundle: BuildPreviewBundleUseCase,
) : ViewModel() {

    private val localState = MutableStateFlow(PreviewLocalState())
    private var latestArtifacts: PreviewArtifactBundle? = null
    private var latestCatalog: ExplorerDocumentCatalog? = null
    private var latestManifest: DecodedManifestDocument? = null
    private var sessionRestored = false
    private var compileJob: Job? = null

    private val extractionPairFlow = observeLatestExtractionReport(projectId)
        .flatMapLatest { report ->
            if (report == null) {
                flowOf(null to emptyList())
            } else {
                observeExtractedArtifacts(projectId, report.extractionVersion)
                    .flatMapLatest { artifacts -> flowOf(report to artifacts) }
            }
        }

    private val decompArtifactsFlow = observeLatestUsableDecompilationJob(projectId)
        .flatMapLatest { job ->
            if (job == null) {
                flowOf(emptyList<DecompiledClassRecord>() to emptyList<DecodedResourceEntry>())
            } else {
                combine(
                    observeDecompiledClasses(job.jobId),
                    observeDecodedResources(job.jobId),
                ) { cls, res -> cls to res }
            }
        }

    private val artifactBundleFlow = combine(
        observeProjects(),
        extractionPairFlow,
        decompArtifactsFlow,
    ) { projects, (report, extArts), (classes, resources) ->
        PreviewArtifactBundle(
            project = projects.firstOrNull { it.id == projectId },
            extractionReport = report,
            extractedArtifacts = extArts,
            classes = classes,
            resources = resources,
        )
    }

    val uiState: StateFlow<PreviewUiState> = combine(
        artifactBundleFlow,
        localState,
    ) { bundle, local ->
        val selectedScreen = local.selectedScreenId?.let { id ->
            local.discoveredScreens.firstOrNull { it.screenId == id }
        }
        val selectedNode = local.selectedNodeId?.let { nid ->
            local.bundle?.nodeIndex?.get(nid)
        }
        PreviewUiState(
            isLoading = local.isDiscovering && local.discoveredScreens.isEmpty(),
            isCompiling = local.isCompiling,
            project = bundle.project,
            extractionReport = bundle.extractionReport,
            discoveredScreens = local.discoveredScreens,
            selectedScreen = selectedScreen,
            deviceProfile = local.deviceProfile,
            zoomScale = local.zoomScale,
            showHierarchyBounds = local.showHierarchyBounds,
            bundle = local.bundle,
            selectedNodeId = local.selectedNodeId,
            selectedNode = selectedNode,
            compactPane = local.compactPane,
            wideLeftTab = local.wideLeftTab,
            wideRightTab = local.wideRightTab,
            showRawXmlInDiagnostics = local.showRawXmlInDiagnostics,
            showActualPreviewComparisonDialog = local.showActualPreviewComparisonDialog,
            transientNotice = local.transientNotice,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = PreviewUiState(),
    )

    init {
        viewModelScope.launch {
            artifactBundleFlow.collect { data ->
                latestArtifacts = data
                val restoredPrefs = if (!sessionRestored) {
                    sessionRestored = true
                    observePreviewSession(projectId).first()
                } else {
                    null
                }

                val catalog = buildExplorerCatalog(
                    projectId = projectId,
                    extractionReport = data.extractionReport,
                    extractedArtifacts = data.extractedArtifacts,
                    classes = data.classes,
                    resources = data.resources,
                )
                latestCatalog = catalog
                val manifest = catalog.decodedManifest ?: loadPreviewDecodedManifest(
                    projectId = projectId,
                    extractionReport = data.extractionReport,
                    extractedArtifacts = data.extractedArtifacts,
                )
                latestManifest = manifest

                val screens = discoverPreviewScreens(
                    projectId = projectId,
                    decodedManifest = manifest,
                    extractedArtifacts = data.extractedArtifacts,
                    classes = data.classes,
                    resources = data.resources,
                    catalog = catalog,
                )

                val currentLocal = localState.value
                val effectiveProfile = restoredPrefs?.deviceProfile ?: currentLocal.deviceProfile
                val effectiveZoom = restoredPrefs?.zoomScale ?: currentLocal.zoomScale
                val effectiveBounds = restoredPrefs?.showHierarchyBounds ?: currentLocal.showHierarchyBounds

                val targetScreen = resolveInitialScreen(
                    screens = screens,
                    explicitDocId = initialDocumentId,
                    savedScreenId = restoredPrefs?.lastScreenId,
                    savedLayoutPath = restoredPrefs?.lastLayoutPath,
                    currentSelectedId = currentLocal.selectedScreenId,
                )

                localState.update {
                    it.copy(
                        isDiscovering = false,
                        discoveredScreens = screens,
                        selectedScreenId = targetScreen?.screenId,
                        deviceProfile = effectiveProfile,
                        zoomScale = effectiveZoom,
                        showHierarchyBounds = effectiveBounds,
                    )
                }

                if (targetScreen != null) {
                    compileSelectedScreen(targetScreen, effectiveProfile, screens, persist = false)
                }
            }
        }
    }

    private fun resolveInitialScreen(
        screens: List<DiscoveredPreviewScreen>,
        explicitDocId: String?,
        savedScreenId: String?,
        savedLayoutPath: String?,
        currentSelectedId: String?,
    ): DiscoveredPreviewScreen? {
        if (screens.isEmpty()) return null
        if (!explicitDocId.isNullOrBlank()) {
            screens.firstOrNull { it.layoutDocumentId == explicitDocId }?.let { return it }
            screens.firstOrNull { it.activityDocumentId == explicitDocId }?.let { return it }
        }
        if (!currentSelectedId.isNullOrBlank()) {
            screens.firstOrNull { it.screenId == currentSelectedId }?.let { return it }
        }
        if (!savedScreenId.isNullOrBlank()) {
            screens.firstOrNull { it.screenId == savedScreenId }?.let { return it }
        }
        if (!savedLayoutPath.isNullOrBlank()) {
            screens.firstOrNull { it.layoutArtifactPath == savedLayoutPath }?.let { return it }
        }
        return screens.first()
    }

    fun selectScreen(screen: DiscoveredPreviewScreen) {
        val current = localState.value
        localState.update {
            it.copy(
                selectedScreenId = screen.screenId,
                selectedNodeId = null,
                compactPane = PreviewCompactPane.CANVAS,
            )
        }
        compileSelectedScreen(screen, current.deviceProfile, current.discoveredScreens, persist = true)
    }

    fun selectScreenById(screenId: String) {
        val screen = localState.value.discoveredScreens.firstOrNull { it.screenId == screenId } ?: return
        selectScreen(screen)
    }

    fun updateDeviceProfile(newProfile: DevicePreviewProfile) {
        val current = localState.value
        localState.update { it.copy(deviceProfile = newProfile) }
        val screen = current.selectedScreenId?.let { id ->
            current.discoveredScreens.firstOrNull { it.screenId == id }
        }
        if (screen != null) {
            compileSelectedScreen(screen, newProfile, current.discoveredScreens, persist = true)
        } else {
            persistSession()
        }
    }

    fun updateZoomScale(scale: Float) {
        localState.update { it.copy(zoomScale = scale.coerceIn(0.5f, 2.5f)) }
        persistSession()
    }

    fun setShowHierarchyBounds(show: Boolean) {
        localState.update { it.copy(showHierarchyBounds = show) }
        persistSession()
    }

    fun selectNode(nodeId: String, openInspectorOnCompact: Boolean = false) {
        localState.update { cur ->
            cur.copy(
                selectedNodeId = nodeId,
                compactPane = if (openInspectorOnCompact) PreviewCompactPane.INSPECTOR else cur.compactPane,
                wideRightTab = PreviewWideRightTab.INSPECTOR,
            )
        }
    }

    fun selectCompactPane(pane: PreviewCompactPane) {
        localState.update { it.copy(compactPane = pane) }
    }

    fun selectWideLeftTab(tab: PreviewWideLeftTab) {
        localState.update { it.copy(wideLeftTab = tab) }
    }

    fun selectWideRightTab(tab: PreviewWideRightTab) {
        localState.update { it.copy(wideRightTab = tab) }
    }

    fun toggleRawXmlInDiagnostics(showRawXml: Boolean) {
        localState.update { it.copy(showRawXmlInDiagnostics = showRawXml) }
    }

    fun setActualPreviewDialogVisible(visible: Boolean) {
        localState.update { it.copy(showActualPreviewComparisonDialog = visible) }
    }

    fun consumeNotice() {
        localState.update { it.copy(transientNotice = null) }
    }

    private fun compileSelectedScreen(
        screen: DiscoveredPreviewScreen,
        profile: DevicePreviewProfile,
        allScreens: List<DiscoveredPreviewScreen>,
        persist: Boolean,
    ) {
        val data = latestArtifacts ?: return
        compileJob?.cancel()
        compileJob = viewModelScope.launch {
            localState.update { it.copy(isCompiling = true) }
            val result = buildPreviewBundle(
                projectId = projectId,
                screen = screen,
                profile = profile,
                allScreens = allScreens,
                extractedArtifacts = data.extractedArtifacts,
                resources = data.resources,
                catalog = latestCatalog,
            )
            localState.update { cur ->
                val retainedNodeId = cur.selectedNodeId?.takeIf { result.nodeIndex.containsKey(it) }
                    ?: result.rootNode?.nodeId
                cur.copy(
                    isCompiling = false,
                    bundle = result,
                    selectedNodeId = retainedNodeId,
                )
            }
            if (persist) {
                persistSession()
            }
        }
    }

    private fun persistSession() {
        val cur = localState.value
        val screen = cur.selectedScreenId?.let { id ->
            cur.discoveredScreens.firstOrNull { it.screenId == id }
        }
        viewModelScope.launch {
            savePreviewSession(
                PreviewSessionPreferences(
                    projectId = projectId,
                    deviceProfile = cur.deviceProfile,
                    lastScreenId = screen?.screenId,
                    lastLayoutPath = screen?.layoutArtifactPath,
                    zoomScale = cur.zoomScale,
                    showHierarchyBounds = cur.showHierarchyBounds,
                    diagnosticsSummary = cur.bundle?.diagnostics?.map { "${it.code}: ${it.message}" }.orEmpty(),
                ),
            )
        }
    }

    override fun onCleared() {
        compileJob?.cancel()
        super.onCleared()
    }

    companion object {
        fun factory(
            container: AppContainer,
            projectId: ProjectId,
            initialDocumentId: String? = null,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = PreviewViewModel(
                projectId = projectId,
                initialDocumentId = initialDocumentId,
                observeProjects = container.observeProjectsUseCase,
                observeLatestExtractionReport = container.observeLatestExtractionReportUseCase,
                observeExtractedArtifacts = container.observeExtractedArtifactsUseCase,
                observeLatestUsableDecompilationJob = container.observeLatestUsableDecompilationJobUseCase,
                observeDecompiledClasses = container.observeDecompiledClassesUseCase,
                observeDecodedResources = container.observeDecodedResourcesUseCase,
                observePreviewSession = container.observePreviewSessionUseCase,
                savePreviewSession = container.savePreviewSessionUseCase,
                buildExplorerCatalog = container.buildExplorerCatalogUseCase,
                loadPreviewDecodedManifest = container.loadPreviewDecodedManifestUseCase,
                discoverPreviewScreens = container.discoverPreviewScreensUseCase,
                buildPreviewBundle = container.buildPreviewBundleUseCase,
            ) as T
        }
    }
}
