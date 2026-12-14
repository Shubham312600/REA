package com.example.features.projectdetail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.usecases.ExtractApkUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import com.example.domain.usecases.VerifyExtractionIntegrityUseCase
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionIntegrityReport
import com.example.extraction.ExtractionProgress
import com.example.extraction.ExtractionReport
import com.example.extraction.ExtractionStatus
import com.example.extraction.StructuredManifestDecoder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.File

enum class ArtifactCategoryFilter(val label: String) {
    ALL("All"),
    MANIFEST("Manifest"),
    DEX("DEX Files"),
    RESOURCES("Resources"),
    ASSETS("Assets"),
    NATIVE("Native Libs"),
    OTHER("Other"),
    ;

    fun matches(category: ExtractedArtifactCategory): Boolean = when (this) {
        ALL -> true
        MANIFEST -> category == ExtractedArtifactCategory.MANIFEST
        DEX -> category == ExtractedArtifactCategory.DEX
        RESOURCES -> category == ExtractedArtifactCategory.RESOURCE || category == ExtractedArtifactCategory.RESOURCE_TABLE
        ASSETS -> category == ExtractedArtifactCategory.ASSET
        NATIVE -> category == ExtractedArtifactCategory.NATIVE_LIBRARY
        OTHER -> category == ExtractedArtifactCategory.OTHER_KNOWN || category == ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED
    }
}

data class ProjectDetailUiState(
    val isLoading: Boolean = true,
    val project: InspectorProject? = null,
    val latestReport: ExtractionReport? = null,
    val artifacts: List<ExtractedArtifactRecord> = emptyList(),
    val activeProgress: ExtractionProgress? = null,
    val activeError: AppError? = null,
    val decodedManifest: DecodedManifestDocument? = null,
    val integrityReport: ExtractionIntegrityReport? = null,
    val activeLimits: SecurityLimits = SecurityLimits(),
    val isArtifactBrowserOpen: Boolean = false,
    val selectedCategoryFilter: ArtifactCategoryFilter = ArtifactCategoryFilter.ALL,
    val artifactSearchQuery: String = "",
    val statusMessage: String? = null,
) {
    val effectiveStatus: ExtractionStatus?
        get() = activeProgress?.status ?: latestReport?.status ?: project?.latestExtractionStatus

    val isExtracting: Boolean
        get() = activeProgress?.status?.isActive == true

    val filteredArtifacts: List<ExtractedArtifactRecord>
        get() {
            val q = artifactSearchQuery.trim().lowercase()
            return artifacts.filter { artifact ->
                selectedCategoryFilter.matches(artifact.category) &&
                    (q.isEmpty() ||
                        artifact.originalEntryPath.lowercase().contains(q) ||
                        artifact.safeRelativeOutputPath.lowercase().contains(q) ||
                        artifact.subcategory?.lowercase()?.contains(q) == true)
            }
        }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ProjectDetailViewModel(
    private val projectId: ProjectId,
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeLatestExtractionReportUseCase: ObserveLatestExtractionReportUseCase,
    private val observeExtractedArtifactsUseCase: ObserveExtractedArtifactsUseCase,
    observeSettingsUseCase: ObserveSettingsUseCase,
    private val extractApkUseCase: ExtractApkUseCase,
    private val verifyExtractionIntegrityUseCase: VerifyExtractionIntegrityUseCase,
    private val selectWorkspaceProjectUseCase: SelectWorkspaceProjectUseCase,
    private val storageManager: WorkspaceStorageManager,
) : ViewModel() {

    private val activeProgress = MutableStateFlow<ExtractionProgress?>(null)
    private val activeError = MutableStateFlow<AppError?>(null)
    private val decodedManifest = MutableStateFlow<DecodedManifestDocument?>(null)
    private val integrityReport = MutableStateFlow<ExtractionIntegrityReport?>(null)
    private val isBrowserOpen = MutableStateFlow(false)
    private val selectedFilter = MutableStateFlow(ArtifactCategoryFilter.ALL)
    private val searchQuery = MutableStateFlow("")
    private val statusMessage = MutableStateFlow<String?>(null)
    private val latestLimits = MutableStateFlow(SecurityLimits())

    private var activeExtractionJob: Job? = null
    private var lastLoadedManifestVersion: Int = -1

    private val projectFlow = observeProjectsUseCase().map { list ->
        list.firstOrNull { it.id == projectId }
    }

    private val artifactsFlow = projectFlow.flatMapLatest { project ->
        val version = project?.latestExtractionVersion ?: 0
        if (version > 0) {
            observeExtractedArtifactsUseCase(projectId, version)
        } else {
            flowOf(emptyList())
        }
    }

    private val interactiveState = combine(
        activeProgress,
        activeError,
        decodedManifest,
        integrityReport,
        isBrowserOpen,
    ) { progress, error, manifest, integrity, browserOpen ->
        InteractiveSlice(progress, error, manifest, integrity, browserOpen)
    }

    private val filterState = combine(
        selectedFilter,
        searchQuery,
        statusMessage,
    ) { filter, query, message ->
        FilterSlice(filter, query, message)
    }

    val uiState: StateFlow<ProjectDetailUiState> = combine(
        projectFlow,
        observeLatestExtractionReportUseCase(projectId),
        artifactsFlow,
        observeSettingsUseCase(),
        interactiveState,
        filterState,
    ) { values ->
        val project = values[0] as InspectorProject?
        val report = values[1] as ExtractionReport?
        @Suppress("UNCHECKED_CAST")
        val artifacts = values[2] as List<ExtractedArtifactRecord>
        val settings = values[3] as com.example.core.model.AppSettings
        val interactive = values[4] as InteractiveSlice
        val filters = values[5] as FilterSlice

        latestLimits.value = settings.securityLimits

        // Lazily hydrate structured manifest from disk when returning to an already-extracted project
        if (project != null && project.latestExtractionVersion > 0 &&
            interactive.decodedManifest == null &&
            lastLoadedManifestVersion != project.latestExtractionVersion
        ) {
            lastLoadedManifestVersion = project.latestExtractionVersion
            hydrateDecodedManifestFromDisk(project.latestExtractionVersion)
        }

        ProjectDetailUiState(
            isLoading = false,
            project = project,
            latestReport = report,
            artifacts = artifacts,
            activeProgress = interactive.progress,
            activeError = interactive.error,
            decodedManifest = interactive.decodedManifest,
            integrityReport = interactive.integrity,
            activeLimits = settings.securityLimits,
            isArtifactBrowserOpen = interactive.browserOpen,
            selectedCategoryFilter = filters.filter,
            artifactSearchQuery = filters.query,
            statusMessage = filters.message,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = ProjectDetailUiState(),
    )

    fun startExtraction() {
        if (activeExtractionJob?.isActive == true) return
        activeError.value = null
        integrityReport.value = null
        val limits = latestLimits.value

        activeProgress.value = ExtractionProgress(
            status = ExtractionStatus.QUEUED,
            phaseDetail = "Queued incremental extraction…",
        )

        activeExtractionJob = viewModelScope.launch {
            try {
                when (
                    val outcome = extractApkUseCase(
                        projectId = projectId,
                        limits = limits,
                        onProgress = { progress -> activeProgress.value = progress },
                    )
                ) {
                    is AppResult.Success -> {
                        activeProgress.value = null
                        activeError.value = null
                        decodedManifest.value = outcome.value.decodedManifest
                        lastLoadedManifestVersion = outcome.value.report.extractionVersion
                        statusMessage.value = "Extracted ${outcome.value.report.totalExtractedArtifacts} artifacts (v${outcome.value.report.extractionVersion})."
                    }

                    is AppResult.Failure -> {
                        activeProgress.value = null
                        activeError.value = outcome.error
                    }
                }
            } catch (_: CancellationException) {
                activeProgress.value = null
                statusMessage.value = "Extraction cancelled. Temporary staging files were removed."
            }
        }
    }

    fun cancelExtraction() {
        val job = activeExtractionJob
        if (job != null && job.isActive) {
            job.cancel()
            activeExtractionJob = null
        }
    }

    fun verifyIntegrity() {
        viewModelScope.launch {
            when (
                val res = verifyExtractionIntegrityUseCase(
                    projectId = projectId,
                    verifySha256 = true,
                    limits = latestLimits.value,
                )
            ) {
                is AppResult.Success -> {
                    integrityReport.value = res.value
                    statusMessage.value = if (res.value.isHealthy) {
                        "Verified ${res.value.verifiedFiles}/${res.value.totalRegistered} extracted artifacts (hashes match)."
                    } else {
                        "Integrity check found ${res.value.missingPaths.size} missing and ${res.value.mismatchedPaths.size} mismatched artifact(s)."
                    }
                }

                is AppResult.Failure -> {
                    activeError.value = res.error
                }
            }
        }
    }

    fun openArtifactBrowser(category: ArtifactCategoryFilter = ArtifactCategoryFilter.ALL) {
        selectedFilter.value = category
        searchQuery.value = ""
        isBrowserOpen.value = true
    }

    fun closeArtifactBrowser() {
        isBrowserOpen.value = false
    }

    fun selectCategoryFilter(filter: ArtifactCategoryFilter) {
        selectedFilter.value = filter
    }

    fun onArtifactSearchChanged(query: String) {
        searchQuery.value = query
    }

    fun openInWorkspace(onNavigateToWorkspace: () -> Unit) {
        viewModelScope.launch {
            selectWorkspaceProjectUseCase(projectId)
            onNavigateToWorkspace()
        }
    }

    fun dismissError() {
        activeError.value = null
    }

    fun consumeStatusMessage() {
        statusMessage.value = null
    }

    private fun hydrateDecodedManifestFromDisk(version: Int) {
        viewModelScope.launch {
            val dirResult = storageManager.resolveProjectWorkingDirectory(projectId.value, latestLimits.value)
            if (dirResult is AppResult.Success) {
                val manifestFile = File(dirResult.value, "extracted/v$version/manifest/AndroidManifest.xml")
                val arscFile = File(dirResult.value, "extracted/v$version/resources/resources.arsc")
                if (manifestFile.exists() && manifestFile.length() <= 8L * 1024L * 1024L) {
                    val arscBytes = arscFile.takeIf { it.exists() && it.length() <= 8L * 1024L * 1024L }?.readBytes()
                    val decoded = StructuredManifestDecoder.decode(manifestFile.readBytes(), arscBytes)
                    if (decoded is AppResult.Success) {
                        decodedManifest.value = decoded.value
                    }
                }
            }
        }
    }

    override fun onCleared() {
        activeExtractionJob?.cancel()
        super.onCleared()
    }

    private data class InteractiveSlice(
        val progress: ExtractionProgress?,
        val error: AppError?,
        val decodedManifest: DecodedManifestDocument?,
        val integrity: ExtractionIntegrityReport?,
        val browserOpen: Boolean,
    )

    private data class FilterSlice(
        val filter: ArtifactCategoryFilter,
        val query: String,
        val message: String?,
    )

    companion object {
        fun factory(
            container: AppContainer,
            projectId: ProjectId,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ProjectDetailViewModel(
                projectId = projectId,
                observeProjectsUseCase = container.observeProjectsUseCase,
                observeLatestExtractionReportUseCase = container.observeLatestExtractionReportUseCase,
                observeExtractedArtifactsUseCase = container.observeExtractedArtifactsUseCase,
                observeSettingsUseCase = container.observeSettingsUseCase,
                extractApkUseCase = container.extractApkUseCase,
                verifyExtractionIntegrityUseCase = container.verifyExtractionIntegrityUseCase,
                selectWorkspaceProjectUseCase = container.selectWorkspaceProjectUseCase,
                storageManager = container.storageManager,
            ) as T
        }
    }
}
