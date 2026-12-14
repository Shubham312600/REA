package com.example.features.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.logging.LogLevel
import com.example.core.model.AppSettings
import com.example.core.model.SecurityLimitPreset
import com.example.core.model.ThemeMode
import com.example.core.model.WorkspaceLayoutMode
import com.example.core.model.WorkspaceStorageSummary
import com.example.core.permissions.CapabilityInspector
import com.example.core.permissions.PermissionAuditRecord
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.DiagnosticsRepository
import com.example.domain.usecases.ClearAllLocalDataUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.UpdateLoggingSettingsUseCase
import com.example.domain.usecases.UpdateSecurityPresetUseCase
import com.example.domain.usecases.UpdateThemeModeUseCase
import com.example.domain.usecases.UpdateWorkspaceLayoutUseCase
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class SettingsUiState(
    val settings: AppSettings = AppSettings(),
    val logEntryCount: Int = 0,
    val storageSummary: WorkspaceStorageSummary? = null,
    val permissionAudit: List<PermissionAuditRecord> = emptyList(),
    val showClearLocalDataConfirm: Boolean = false,
    val statusMessage: String? = null,
    val error: AppError? = null,
)

class SettingsViewModel(
    observeSettingsUseCase: ObserveSettingsUseCase,
    diagnosticsRepository: DiagnosticsRepository,
    capabilityInspector: CapabilityInspector,
    private val storageManager: WorkspaceStorageManager,
    private val updateThemeModeUseCase: UpdateThemeModeUseCase,
    private val updateWorkspaceLayoutUseCase: UpdateWorkspaceLayoutUseCase,
    private val updateLoggingSettingsUseCase: UpdateLoggingSettingsUseCase,
    private val updateSecurityPresetUseCase: UpdateSecurityPresetUseCase,
    private val clearAllLocalDataUseCase: ClearAllLocalDataUseCase,
) : ViewModel() {

    private val currentError = MutableStateFlow<AppError?>(null)
    private val showClearDialog = MutableStateFlow(false)
    private val statusMessage = MutableStateFlow<String?>(null)
    private val storageRefreshTick = MutableStateFlow(0)
    private val auditRecords = capabilityInspector.inspectPermissionAudit()

    private val transientControls = combine(
        showClearDialog,
        statusMessage,
        currentError,
        storageRefreshTick,
    ) { showClear, msg, err, _ ->
        TransientControls(showClear, msg, err)
    }

    val uiState: StateFlow<SettingsUiState> = combine(
        observeSettingsUseCase(),
        diagnosticsRepository.logEntries,
        transientControls,
    ) { settings, logs, controls ->
        val storage = (storageManager.getStorageSummary() as? AppResult.Success)?.value
        SettingsUiState(
            settings = settings,
            logEntryCount = logs.size,
            storageSummary = storage,
            permissionAudit = auditRecords,
            showClearLocalDataConfirm = controls.showClear,
            statusMessage = controls.statusMessage,
            error = controls.error,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = SettingsUiState(permissionAudit = auditRecords),
    )

    fun selectThemeMode(themeMode: ThemeMode) {
        viewModelScope.launch {
            handleResult(updateThemeModeUseCase(themeMode))
        }
    }

    fun selectWorkspaceLayout(layoutMode: WorkspaceLayoutMode) {
        viewModelScope.launch {
            handleResult(updateWorkspaceLayoutUseCase(layoutMode))
        }
    }

    fun selectSecurityPreset(preset: SecurityLimitPreset) {
        viewModelScope.launch {
            handleResult(updateSecurityPresetUseCase(preset))
        }
    }

    fun setLoggingEnabled(enabled: Boolean) {
        viewModelScope.launch {
            handleResult(updateLoggingSettingsUseCase.setEnabled(enabled))
        }
    }

    fun setMinimumLogLevel(level: LogLevel) {
        viewModelScope.launch {
            handleResult(updateLoggingSettingsUseCase.setMinimumLevel(level))
        }
    }

    fun requestClearLocalData() {
        showClearDialog.value = true
    }

    fun dismissClearLocalDataDialog() {
        showClearDialog.value = false
    }

    fun confirmClearLocalData(successMessage: String) {
        showClearDialog.value = false
        viewModelScope.launch {
            when (val outcome = clearAllLocalDataUseCase()) {
                is AppResult.Success -> {
                    currentError.value = null
                    storageRefreshTick.value += 1
                    statusMessage.value = successMessage
                }

                is AppResult.Failure -> currentError.value = outcome.error
            }
        }
    }

    fun consumeStatusMessage() {
        statusMessage.value = null
    }

    fun dismissError() {
        currentError.value = null
    }

    private fun handleResult(result: AppResult<Unit>) {
        if (result is AppResult.Failure) {
            currentError.value = result.error
        } else {
            currentError.value = null
        }
    }

    private data class TransientControls(
        val showClear: Boolean,
        val statusMessage: String?,
        val error: AppError?,
    )

    companion object {
        fun factory(container: AppContainer): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T = SettingsViewModel(
                    observeSettingsUseCase = container.observeSettingsUseCase,
                    diagnosticsRepository = container.diagnosticsRepository,
                    capabilityInspector = container.capabilityInspector,
                    storageManager = container.storageManager,
                    updateThemeModeUseCase = container.updateThemeModeUseCase,
                    updateWorkspaceLayoutUseCase = container.updateWorkspaceLayoutUseCase,
                    updateLoggingSettingsUseCase = container.updateLoggingSettingsUseCase,
                    updateSecurityPresetUseCase = container.updateSecurityPresetUseCase,
                    clearAllLocalDataUseCase = container.clearAllLocalDataUseCase,
                ) as T
            }
    }
}
