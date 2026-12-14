package com.example.features.diagnostics

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.BuildConfig
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.logging.CrashReportSummary
import com.example.core.logging.LogEntry
import com.example.core.logging.LogLevel
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.DiagnosticsRepository
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.RunDiagnosticsSelfCheckUseCase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class DiagnosticsUiState(
    val selectedLevelFilter: LogLevel? = null,
    val filteredEntries: List<LogEntry> = emptyList(),
    val totalEntryCount: Int = 0,
    val loggingEnabled: Boolean = true,
    val latestCrashReport: CrashReportSummary? = null,
    val showClearConfirmation: Boolean = false,
    val statusMessage: String? = null,
    val activeError: AppError? = null,
)

class DiagnosticsViewModel(
    private val diagnosticsRepository: DiagnosticsRepository,
    private val runSelfCheckUseCase: RunDiagnosticsSelfCheckUseCase,
    private val storageManager: WorkspaceStorageManager,
    observeSettingsUseCase: ObserveSettingsUseCase,
) : ViewModel() {

    private val levelFilter = MutableStateFlow<LogLevel?>(null)
    private val showClearDialog = MutableStateFlow(false)
    private val statusMessage = MutableStateFlow<String?>(null)
    private val activeError = MutableStateFlow<AppError?>(null)

    private val transientControls = combine(
        levelFilter,
        showClearDialog,
        statusMessage,
        activeError,
    ) { filter, showClear, status, error ->
        TransientControls(filter, showClear, status, error)
    }

    val uiState: StateFlow<DiagnosticsUiState> = combine(
        diagnosticsRepository.logEntries,
        diagnosticsRepository.latestCrashReport,
        observeSettingsUseCase(),
        transientControls,
    ) { allEntries, crashReport, settings, controls ->
        val filtered = if (controls.filter == null) {
            allEntries.reversed()
        } else {
            allEntries.filter { it.level == controls.filter }.reversed()
        }
        DiagnosticsUiState(
            selectedLevelFilter = controls.filter,
            filteredEntries = filtered,
            totalEntryCount = allEntries.size,
            loggingEnabled = settings.loggingEnabled,
            latestCrashReport = crashReport,
            showClearConfirmation = controls.showClear,
            statusMessage = controls.status,
            activeError = controls.error,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = DiagnosticsUiState(),
    )

    fun selectFilter(level: LogLevel?) {
        levelFilter.value = level
    }

    fun runRedactionSelfCheck(successMessage: String) {
        viewModelScope.launch {
            when (val outcome = runSelfCheckUseCase()) {
                is AppResult.Success -> {
                    activeError.value = null
                    statusMessage.value = successMessage
                }

                is AppResult.Failure -> activeError.value = outcome.error
            }
        }
    }

    fun requestClearLogs() {
        showClearDialog.value = true
    }

    fun dismissClearDialog() {
        showClearDialog.value = false
    }

    fun confirmClearLogs() {
        showClearDialog.value = false
        when (val outcome = diagnosticsRepository.clearLogs()) {
            is AppResult.Success -> {
                activeError.value = null
                statusMessage.value = "Local diagnostic logs cleared."
            }

            is AppResult.Failure -> activeError.value = outcome.error
        }
    }

    fun exportLogsToUri(uri: Uri, successMessage: String) {
        viewModelScope.launch {
            val payload = diagnosticsRepository.buildExportPayload(BuildConfig.VERSION_NAME)
            when (val outcome = storageManager.writeTextToSafUri(uri, payload)) {
                is AppResult.Success -> {
                    activeError.value = null
                    statusMessage.value = successMessage
                }

                is AppResult.Failure -> activeError.value = outcome.error
            }
        }
    }

    fun consumeStatusMessage() {
        statusMessage.value = null
    }

    fun dismissError() {
        activeError.value = null
    }

    private data class TransientControls(
        val filter: LogLevel?,
        val showClear: Boolean,
        val status: String?,
        val error: AppError?,
    )

    companion object {
        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T = DiagnosticsViewModel(
                    diagnosticsRepository = container.diagnosticsRepository,
                    runSelfCheckUseCase = container.runDiagnosticsSelfCheckUseCase,
                    storageManager = container.storageManager,
                    observeSettingsUseCase = container.observeSettingsUseCase,
                ) as T
            }
    }
}
