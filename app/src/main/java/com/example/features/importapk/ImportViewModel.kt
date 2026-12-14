package com.example.features.importapk

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.apk.ApkImportResult
import com.example.apk.ImportProgress
import com.example.apk.ImportStage
import com.example.apk.StorageOutcome
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.core.security.SecurityLimits
import com.example.domain.usecases.ImportApkUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

sealed interface ImportPhase {
    data object Ready : ImportPhase

    data class InProgress(
        val progress: ImportProgress,
    ) : ImportPhase

    data class Succeeded(
        val result: ApkImportResult,
    ) : ImportPhase

    data class Cancelled(
        val lastUriString: String?,
        val storageOutcome: StorageOutcome = StorageOutcome.REJECTED_NO_COPY_KEPT,
    ) : ImportPhase

    data class Failed(
        val error: AppError,
        val lastUriString: String?,
        val canRetryLastUri: Boolean,
        val storageOutcome: StorageOutcome = StorageOutcome.REJECTED_NO_COPY_KEPT,
    ) : ImportPhase
}

data class ImportScreenUiState(
    val phase: ImportPhase = ImportPhase.Ready,
    val activeLimits: SecurityLimits = SecurityLimits(),
)

class ImportViewModel(
    private val importApkUseCase: ImportApkUseCase,
    private val selectWorkspaceProjectUseCase: SelectWorkspaceProjectUseCase,
    observeSettingsUseCase: ObserveSettingsUseCase,
) : ViewModel() {

    private val currentPhase = MutableStateFlow<ImportPhase>(ImportPhase.Ready)
    private val latestLimits = MutableStateFlow(SecurityLimits())
    private var activeImportJob: Job? = null

    val uiState: StateFlow<ImportScreenUiState> = combine(
        currentPhase,
        observeSettingsUseCase(),
    ) { phase, settings ->
        latestLimits.value = settings.securityLimits
        ImportScreenUiState(
            phase = phase,
            activeLimits = settings.securityLimits,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = ImportScreenUiState(),
    )

    fun startImport(uriString: String) {
        activeImportJob?.cancel()
        val limits = latestLimits.value
        currentPhase.value = ImportPhase.InProgress(
            ImportProgress(
                stage = ImportStage.INSPECTING_SOURCE,
                progressPercent = 2,
                detail = "Preparing secure intake…",
            ),
        )

        activeImportJob = viewModelScope.launch {
            try {
                val outcome = importApkUseCase(
                    uriString = uriString,
                    limits = limits,
                    onProgress = { progress ->
                        currentPhase.value = ImportPhase.InProgress(progress)
                    },
                )
                when (outcome) {
                    is AppResult.Success -> {
                        currentPhase.value = ImportPhase.Succeeded(outcome.value)
                    }

                    is AppResult.Failure -> {
                        val isPermissionIssue = outcome.error is AppError.PermissionDenied
                        currentPhase.value = ImportPhase.Failed(
                            error = outcome.error,
                            lastUriString = uriString,
                            canRetryLastUri = !isPermissionIssue,
                        )
                    }
                }
            } catch (_: CancellationException) {
                currentPhase.value = ImportPhase.Cancelled(lastUriString = uriString)
            }
        }
    }

    fun cancelActiveImport() {
        val job = activeImportJob
        if (job != null && job.isActive) {
            job.cancel()
            activeImportJob = null
        }
    }

    fun retryLastImport() {
        val uri = when (val phase = currentPhase.value) {
            is ImportPhase.Failed -> phase.lastUriString
            is ImportPhase.Cancelled -> phase.lastUriString
            else -> null
        } ?: return
        startImport(uri)
    }

    fun resetToReady() {
        cancelActiveImport()
        currentPhase.value = ImportPhase.Ready
    }

    fun openImportedProject(projectId: ProjectId, onNavigateToWorkspace: () -> Unit) {
        viewModelScope.launch {
            selectWorkspaceProjectUseCase(projectId)
            onNavigateToWorkspace()
        }
    }

    override fun onCleared() {
        activeImportJob?.cancel()
        super.onCleared()
    }

    companion object {
        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T = ImportViewModel(
                    importApkUseCase = container.importApkUseCase,
                    selectWorkspaceProjectUseCase = container.selectWorkspaceProjectUseCase,
                    observeSettingsUseCase = container.observeSettingsUseCase,
                ) as T
            }
    }
}
