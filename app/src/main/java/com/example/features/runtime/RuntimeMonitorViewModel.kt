package com.example.features.runtime

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.actualpreview.ActualCompatibilityReport
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectId
import com.example.domain.usecases.AnalyzeActualPreviewCompatibilityUseCase
import com.example.domain.usecases.BuildRuntimeConsentRequestUseCase
import com.example.domain.usecases.ClearRuntimeTracesUseCase
import com.example.domain.usecases.ExportRuntimeTracesUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.NegotiateRuntimeCapabilitiesUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLiveCollectorSnapshotUseCase
import com.example.domain.usecases.ObserveProjectArtifactsUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRuntimeEventsUseCase
import com.example.domain.usecases.ObserveRuntimeSessionsUseCase
import com.example.domain.usecases.PauseRuntimeInstrumentationUseCase
import com.example.domain.usecases.ReconcileRuntimeSessionsUseCase
import com.example.domain.usecases.ResumeRuntimeInstrumentationUseCase
import com.example.domain.usecases.StartRuntimeInstrumentationUseCase
import com.example.domain.usecases.StopRuntimeInstrumentationUseCase
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.runtime.InstrumentationCapabilities
import com.example.runtime.InstrumentationSessionRecord
import com.example.runtime.LiveCollectorSnapshot
import com.example.runtime.RuntimeConsentRequest
import com.example.runtime.RuntimeEvent
import com.example.runtime.RuntimeEventCategory
import com.example.runtime.RuntimeSessionState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class RuntimeMonitorUiState(
    val isLoading: Boolean = true,
    val project: InspectorProject? = null,
    val capabilitiesList: List<InstrumentationCapabilities> = emptyList(),
    val selectedProviderId: String = "",
    val selectedCategories: Set<RuntimeEventCategory> = setOf(RuntimeEventCategory.SESSION_LIFECYCLE),
    val sessions: List<InstrumentationSessionRecord> = emptyList(),
    val activeOrLatestSession: InstrumentationSessionRecord? = null,
    val liveSnapshot: LiveCollectorSnapshot = LiveCollectorSnapshot(),
    val allEvents: List<RuntimeEvent> = emptyList(),
    val filteredEvents: List<RuntimeEvent> = emptyList(),
    val activeCategoryFilters: Set<RuntimeEventCategory> = emptySet(),
    val searchQuery: String = "",
    val selectedEventId: String? = null,
    val pendingConsentRequest: RuntimeConsentRequest? = null,
    val isClearConfirmDialogOpen: Boolean = false,
    val elapsedSeconds: Long = 0L,
    val transientNotice: String? = null,
) {
    val selectedCapabilities: InstrumentationCapabilities?
        get() = capabilitiesList.firstOrNull { it.providerId == selectedProviderId }
            ?: capabilitiesList.firstOrNull()

    val selectedEvent: RuntimeEvent?
        get() = filteredEvents.firstOrNull { it.eventId == selectedEventId }
            ?: allEvents.firstOrNull { it.eventId == selectedEventId }

    val isSessionRunning: Boolean
        get() = activeOrLatestSession?.state == RuntimeSessionState.ACTIVE ||
            activeOrLatestSession?.state == RuntimeSessionState.PAUSED

    val totalDroppedEvents: Long
        get() {
            val liveDrops = if (liveSnapshot.activeSession?.projectId == project?.id) {
                liveSnapshot.totalDroppedEvents
            } else {
                0L
            }
            return maxOf(liveDrops, activeOrLatestSession?.totalDroppedEvents ?: 0L)
        }
}

@OptIn(ExperimentalCoroutinesApi::class)
class RuntimeMonitorViewModel(
    private val projectId: ProjectId,
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeProjectArtifactsUseCase: ObserveProjectArtifactsUseCase,
    observeLatestExtractionReportUseCase: ObserveLatestExtractionReportUseCase,
    observeExtractedArtifactsUseCase: ObserveExtractedArtifactsUseCase,
    observeRuntimeSessionsUseCase: ObserveRuntimeSessionsUseCase,
    observeRuntimeEventsUseCase: ObserveRuntimeEventsUseCase,
    observeLiveCollectorSnapshotUseCase: ObserveLiveCollectorSnapshotUseCase,
    private val loadPreviewDecodedManifestUseCase: LoadPreviewDecodedManifestUseCase,
    private val analyzeCompatibilityUseCase: AnalyzeActualPreviewCompatibilityUseCase,
    private val negotiateCapabilitiesUseCase: NegotiateRuntimeCapabilitiesUseCase,
    private val buildConsentRequestUseCase: BuildRuntimeConsentRequestUseCase,
    private val startInstrumentationUseCase: StartRuntimeInstrumentationUseCase,
    private val pauseInstrumentationUseCase: PauseRuntimeInstrumentationUseCase,
    private val resumeInstrumentationUseCase: ResumeRuntimeInstrumentationUseCase,
    private val stopInstrumentationUseCase: StopRuntimeInstrumentationUseCase,
    private val reconcileRuntimeSessionsUseCase: ReconcileRuntimeSessionsUseCase,
    private val clearRuntimeTracesUseCase: ClearRuntimeTracesUseCase,
    private val exportRuntimeTracesUseCase: ExportRuntimeTracesUseCase,
) : ViewModel() {

    private val capabilitiesFlow = MutableStateFlow<List<InstrumentationCapabilities>>(emptyList())
    private val selectedProviderId = MutableStateFlow("")
    private val selectedCategories = MutableStateFlow<Set<RuntimeEventCategory>>(RuntimeEventCategory.entries.toSet())
    private val activeCategoryFilters = MutableStateFlow<Set<RuntimeEventCategory>>(emptySet())
    private val searchQuery = MutableStateFlow("")
    private val selectedEventId = MutableStateFlow<String?>(null)
    private val pendingConsent = MutableStateFlow<RuntimeConsentRequest?>(null)
    private val clearConfirmOpen = MutableStateFlow(false)
    private val transientNotice = MutableStateFlow<String?>(null)

    private var latestProject: InspectorProject? = null
    private var latestSessions: List<InstrumentationSessionRecord> = emptyList()

    private val clockTickerFlow = flow {
        while (true) {
            emit(System.currentTimeMillis())
            delay(1_000L)
        }
    }

    private val projectSliceFlow = observeProjectsUseCase().flatMapLatest { projects ->
        val project = projects.firstOrNull { it.id == projectId }
        if (project == null) {
            flowOf(ProjectSlice(null, emptyList(), null, emptyList()))
        } else {
            val reportFlow = observeLatestExtractionReportUseCase(projectId)
            val artifactsFlow = observeProjectArtifactsUseCase(projectId)
            val extractedFlow = reportFlow.flatMapLatest { report ->
                if (report == null) flowOf(emptyList()) else observeExtractedArtifactsUseCase(projectId, report.extractionVersion)
            }
            combine(artifactsFlow, reportFlow, extractedFlow) { arts, report, extArts ->
                ProjectSlice(project, arts, report, extArts)
            }
        }
    }

    private val selectionSliceFlow = combine(
        capabilitiesFlow,
        selectedProviderId,
        selectedCategories,
        activeCategoryFilters,
        searchQuery,
    ) { caps, providerId, selCats, filterCats, query ->
        SelectionSlice(caps, providerId, selCats, filterCats, query)
    }

    private val dialogSliceFlow = combine(
        selectedEventId,
        pendingConsent,
        clearConfirmOpen,
        transientNotice,
        clockTickerFlow,
    ) { evId, consent, clearOpen, notice, nowMs ->
        DialogSlice(evId, consent, clearOpen, notice, nowMs)
    }

    val uiState: StateFlow<RuntimeMonitorUiState> = combine(
        projectSliceFlow,
        observeRuntimeSessionsUseCase(projectId),
        observeRuntimeEventsUseCase(projectId, limit = 500),
        observeLiveCollectorSnapshotUseCase(),
        selectionSliceFlow,
        dialogSliceFlow,
    ) { values ->
        val projectBundle = values[0] as ProjectSlice
        @Suppress("UNCHECKED_CAST")
        val sessions = values[1] as List<InstrumentationSessionRecord>
        @Suppress("UNCHECKED_CAST")
        val events = values[2] as List<RuntimeEvent>
        val live = values[3] as LiveCollectorSnapshot
        val sel = values[4] as SelectionSlice
        val dlg = values[5] as DialogSlice

        latestSessions = sessions

        val liveForProject = live.activeSession?.takeIf { it.projectId == projectId }
        val persistedLatest = sessions.firstOrNull()
        val effectiveSession = when {
            liveForProject != null && persistedLatest?.sessionId == liveForProject.sessionId -> {
                if (liveForProject.state.isRunningOrActive) liveForProject else persistedLatest
            }
            liveForProject != null -> liveForProject
            else -> persistedLatest
        }

        val queryLower = sel.searchQuery.trim().lowercase()
        val filtered = events.filter { ev ->
            val catMatch = sel.activeCategoryFilters.isEmpty() || ev.category in sel.activeCategoryFilters
            val queryMatch = queryLower.isEmpty() ||
                ev.methodOrAction.lowercase().contains(queryLower) ||
                ev.classOrComponent?.lowercase()?.contains(queryLower) == true ||
                ev.sanitizedDetail?.lowercase()?.contains(queryLower) == true ||
                ev.exceptionType?.lowercase()?.contains(queryLower) == true
            catMatch && queryMatch
        }

        val elapsedSec = if (effectiveSession != null && effectiveSession.state.isRunningOrActive) {
            ((dlg.nowMs - effectiveSession.startedAtEpochMs) / 1_000L).coerceAtLeast(0L)
        } else if (effectiveSession?.endedAtEpochMs != null) {
            ((effectiveSession.endedAtEpochMs - effectiveSession.startedAtEpochMs) / 1_000L).coerceAtLeast(0L)
        } else {
            0L
        }

        RuntimeMonitorUiState(
            isLoading = false,
            project = projectBundle.project,
            capabilitiesList = sel.capabilities,
            selectedProviderId = sel.selectedProviderId,
            selectedCategories = sel.selectedCategories,
            sessions = sessions,
            activeOrLatestSession = effectiveSession,
            liveSnapshot = live,
            allEvents = events,
            filteredEvents = filtered,
            activeCategoryFilters = sel.activeCategoryFilters,
            searchQuery = sel.searchQuery,
            selectedEventId = dlg.selectedEventId,
            pendingConsentRequest = dlg.pendingConsent,
            isClearConfirmDialogOpen = dlg.clearConfirmOpen,
            elapsedSeconds = elapsedSec,
            transientNotice = dlg.notice,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = RuntimeMonitorUiState(),
    )

    init {
        viewModelScope.launch {
            reconcileRuntimeSessionsUseCase(projectId)
        }

        viewModelScope.launch {
            projectSliceFlow.collectLatest { bundle ->
                val project = bundle.project ?: return@collectLatest
                latestProject = project
                val decodedManifest = if (bundle.extractionReport != null) {
                    loadPreviewDecodedManifestUseCase(
                        projectId = projectId,
                        extractionReport = bundle.extractionReport,
                        extractedArtifacts = bundle.extractedArtifacts,
                    )
                } else {
                    null
                }
                val compat: ActualCompatibilityReport = analyzeCompatibilityUseCase(
                    project = project,
                    artifacts = bundle.artifacts,
                    decodedManifest = decodedManifest,
                )
                val negotiated = negotiateCapabilitiesUseCase(
                    project = project,
                    compatibilityReport = compat,
                    decodedManifest = decodedManifest,
                )
                capabilitiesFlow.value = negotiated
                if (selectedProviderId.value.isBlank() || negotiated.none { it.providerId == selectedProviderId.value }) {
                    val defaultCap = negotiated.firstOrNull { it.isAvailable } ?: negotiated.firstOrNull()
                    if (defaultCap != null) {
                        selectedProviderId.value = defaultCap.providerId
                        selectedCategories.value = defaultCap.supportedCategories
                    }
                }
            }
        }
    }

    fun selectProvider(providerId: String) {
        selectedProviderId.value = providerId
        val cap = capabilitiesFlow.value.firstOrNull { it.providerId == providerId }
        if (cap != null) {
            selectedCategories.value = cap.supportedCategories
        }
    }

    fun toggleRequestedCategory(category: RuntimeEventCategory) {
        val cap = uiState.value.selectedCapabilities ?: return
        if (category !in cap.supportedCategories) return
        val next = selectedCategories.value.toMutableSet()
        if (!next.add(category) && next.size > 1) {
            next.remove(category)
        }
        selectedCategories.value = next
    }

    fun requestStartConsent() {
        val project = latestProject ?: return
        val cap = uiState.value.selectedCapabilities ?: return
        val consent = buildConsentRequestUseCase(
            project = project,
            capabilities = cap,
            selectedCategories = selectedCategories.value,
        )
        if (consent == null) {
            transientNotice.value = cap.unsupportedReasons.firstOrNull()
                ?: "Selected instrumentation mode cannot collect any supported category on this target."
            return
        }
        pendingConsent.value = consent
    }

    fun dismissConsentDialog() {
        pendingConsent.value = null
    }

    fun confirmAndStartSession() {
        val project = latestProject ?: return
        val cap = uiState.value.selectedCapabilities ?: return
        val consent = pendingConsent.value ?: return
        pendingConsent.value = null
        viewModelScope.launch {
            val res = startInstrumentationUseCase(project, cap, consent)
            res.onFailure { err ->
                transientNotice.value = err.message ?: "Could not start instrumentation session."
            }.onSuccess { started ->
                transientNotice.value = "Started ${started.mode.label} session for ${started.targetPackageName}."
            }
        }
    }

    fun pauseSession() {
        viewModelScope.launch { pauseInstrumentationUseCase() }
    }

    fun resumeSession() {
        viewModelScope.launch { resumeInstrumentationUseCase() }
    }

    fun stopSession() {
        viewModelScope.launch {
            stopInstrumentationUseCase(
                terminalState = RuntimeSessionState.STOPPED,
                reason = "Stopped by user in Runtime Monitor.",
            )
            transientNotice.value = "Runtime instrumentation session stopped."
        }
    }

    fun toggleFilterCategory(category: RuntimeEventCategory) {
        val next = activeCategoryFilters.value.toMutableSet()
        if (!next.add(category)) {
            next.remove(category)
        }
        activeCategoryFilters.value = next
    }

    fun clearEventFilters() {
        activeCategoryFilters.value = emptySet()
        searchQuery.value = ""
    }

    fun updateSearchQuery(query: String) {
        searchQuery.value = query
    }

    fun selectEvent(eventId: String?) {
        selectedEventId.value = eventId
    }

    fun openClearConfirmDialog() {
        clearConfirmOpen.value = true
    }

    fun dismissClearConfirmDialog() {
        clearConfirmOpen.value = false
    }

    fun confirmClearTraces() {
        clearConfirmOpen.value = false
        viewModelScope.launch {
            if (uiState.value.isSessionRunning) {
                stopInstrumentationUseCase(
                    terminalState = RuntimeSessionState.STOPPED,
                    reason = "Stopped before clearing project traces.",
                )
            }
            when (val res = clearRuntimeTracesUseCase(projectId)) {
                is AppResult.Success -> {
                    selectedEventId.value = null
                    transientNotice.value = "Deleted stored runtime traces for this project."
                }
                is AppResult.Failure -> {
                    transientNotice.value = res.error.userMessage
                }
            }
        }
    }

    fun exportTracesToUri(uri: Uri) {
        val project = latestProject ?: return
        viewModelScope.launch {
            when (
                val res = exportRuntimeTracesUseCase(
                    projectId = projectId,
                    projectName = project.name,
                    destinationUri = uri,
                    sessions = latestSessions,
                )
            ) {
                is AppResult.Success -> {
                    transientNotice.value = "Exported ${res.value} sanitized runtime event(s) to JSONL."
                }
                is AppResult.Failure -> {
                    transientNotice.value = res.error.userMessage
                }
            }
        }
    }

    fun consumeNotice() {
        transientNotice.value = null
    }

    fun refreshReconciliation() {
        viewModelScope.launch {
            reconcileRuntimeSessionsUseCase(projectId)
        }
    }

    private data class ProjectSlice(
        val project: InspectorProject?,
        val artifacts: List<ProjectArtifact>,
        val extractionReport: ExtractionReport?,
        val extractedArtifacts: List<ExtractedArtifactRecord>,
    )

    private data class SelectionSlice(
        val capabilities: List<InstrumentationCapabilities>,
        val selectedProviderId: String,
        val selectedCategories: Set<RuntimeEventCategory>,
        val activeCategoryFilters: Set<RuntimeEventCategory>,
        val searchQuery: String,
    )

    private data class DialogSlice(
        val selectedEventId: String?,
        val pendingConsent: RuntimeConsentRequest?,
        val clearConfirmOpen: Boolean,
        val notice: String?,
        val nowMs: Long,
    )

    companion object {
        fun factory(
            container: AppContainer,
            projectId: ProjectId,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = RuntimeMonitorViewModel(
                projectId = projectId,
                observeProjectsUseCase = container.observeProjectsUseCase,
                observeProjectArtifactsUseCase = container.observeProjectArtifactsUseCase,
                observeLatestExtractionReportUseCase = container.observeLatestExtractionReportUseCase,
                observeExtractedArtifactsUseCase = container.observeExtractedArtifactsUseCase,
                observeRuntimeSessionsUseCase = container.observeRuntimeSessionsUseCase,
                observeRuntimeEventsUseCase = container.observeRuntimeEventsUseCase,
                observeLiveCollectorSnapshotUseCase = container.observeLiveCollectorSnapshotUseCase,
                loadPreviewDecodedManifestUseCase = container.loadPreviewDecodedManifestUseCase,
                analyzeCompatibilityUseCase = container.analyzeActualPreviewCompatibilityUseCase,
                negotiateCapabilitiesUseCase = container.negotiateRuntimeCapabilitiesUseCase,
                buildConsentRequestUseCase = container.buildRuntimeConsentRequestUseCase,
                startInstrumentationUseCase = container.startRuntimeInstrumentationUseCase,
                pauseInstrumentationUseCase = container.pauseRuntimeInstrumentationUseCase,
                resumeInstrumentationUseCase = container.resumeRuntimeInstrumentationUseCase,
                stopInstrumentationUseCase = container.stopRuntimeInstrumentationUseCase,
                reconcileRuntimeSessionsUseCase = container.reconcileRuntimeSessionsUseCase,
                clearRuntimeTracesUseCase = container.clearRuntimeTracesUseCase,
                exportRuntimeTracesUseCase = container.exportRuntimeTracesUseCase,
            ) as T
        }
    }
}
