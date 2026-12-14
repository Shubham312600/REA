package com.example.data.repositories

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.logging.LogLevel
import com.example.core.model.AppSettings
import com.example.core.model.ProjectId
import com.example.core.model.SecurityLimitPreset
import com.example.core.model.ThemeMode
import com.example.core.model.WorkspaceLayoutMode
import com.example.core.security.SecurityLimits
import com.example.domain.repositories.SettingsRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import java.io.IOException

private val Context.workstationSettingsStore: DataStore<Preferences> by preferencesDataStore(
    name = "workstation_settings",
)

class LocalSettingsRepository(
    private val dataStore: DataStore<Preferences>,
    private val logger: AppLogger,
) : SettingsRepository {

    constructor(context: Context, logger: AppLogger) : this(
        dataStore = context.applicationContext.workstationSettingsStore,
        logger = logger,
    )

    override fun observeSettings(): Flow<AppSettings> = dataStore.data
        .catch { exception ->
            if (exception is IOException) {
                logger.logError(
                    TAG,
                    AppError.StorageUnavailable(
                        userMessage = "Unable to read persisted workstation preferences.",
                        technicalDetail = exception.javaClass.simpleName,
                        cause = exception,
                    ),
                )
                emit(emptyPreferences())
            } else {
                throw exception
            }
        }
        .map { prefs ->
            val themeMode = prefs[KEY_THEME_MODE]
                ?.let { runCatching { ThemeMode.valueOf(it) }.getOrNull() }
                ?: ThemeMode.DARK
            val layoutMode = prefs[KEY_WORKSPACE_LAYOUT]
                ?.let { runCatching { WorkspaceLayoutMode.valueOf(it) }.getOrNull() }
                ?: WorkspaceLayoutMode.AUTO_ADAPTIVE
            val loggingEnabled = prefs[KEY_LOGGING_ENABLED] ?: true
            val minLogLevel = prefs[KEY_MIN_LOG_LEVEL]
                ?.let { runCatching { LogLevel.valueOf(it) }.getOrNull() }
                ?: LogLevel.INFO
            val preset = prefs[KEY_SECURITY_PRESET]
                ?.let { runCatching { SecurityLimitPreset.valueOf(it) }.getOrNull() }
                ?: SecurityLimitPreset.STANDARD

            logger.updateConfiguration(enabled = loggingEnabled, minimumLevel = minLogLevel)

            AppSettings(
                themeMode = themeMode,
                defaultWorkspaceLayout = layoutMode,
                loggingEnabled = loggingEnabled,
                minimumLogLevel = minLogLevel,
                securityLimitPreset = preset,
                securityLimits = SecurityLimits.fromPreset(preset),
            )
        }

    override fun observeSelectedProjectId(): Flow<ProjectId?> = dataStore.data
        .catch { exception ->
            if (exception is IOException) emit(emptyPreferences()) else throw exception
        }
        .map { prefs ->
            prefs[KEY_SELECTED_PROJECT_ID]?.takeIf { it.isNotBlank() }?.let(::ProjectId)
        }

    override suspend fun setThemeMode(themeMode: ThemeMode): AppResult<Unit> = editPref { prefs ->
        prefs[KEY_THEME_MODE] = themeMode.name
        logger.log(LogLevel.INFO, TAG, "Theme preference updated to ${themeMode.name}")
    }

    override suspend fun setDefaultWorkspaceLayout(layoutMode: WorkspaceLayoutMode): AppResult<Unit> =
        editPref { prefs ->
            prefs[KEY_WORKSPACE_LAYOUT] = layoutMode.name
            logger.log(LogLevel.INFO, TAG, "Default workspace layout updated to ${layoutMode.name}")
        }

    override suspend fun setLoggingEnabled(enabled: Boolean): AppResult<Unit> = editPref { prefs ->
        val currentLevel = prefs[KEY_MIN_LOG_LEVEL]
            ?.let { runCatching { LogLevel.valueOf(it) }.getOrNull() }
            ?: LogLevel.INFO
        if (!enabled) {
            logger.log(LogLevel.INFO, TAG, "Local diagnostic logging paused by user")
        }
        prefs[KEY_LOGGING_ENABLED] = enabled
        logger.updateConfiguration(enabled = enabled, minimumLevel = currentLevel)
        if (enabled) {
            logger.log(LogLevel.INFO, TAG, "Local diagnostic logging enabled by user")
        }
    }

    override suspend fun setMinimumLogLevel(level: LogLevel): AppResult<Unit> = editPref { prefs ->
        val currentlyEnabled = prefs[KEY_LOGGING_ENABLED] ?: true
        prefs[KEY_MIN_LOG_LEVEL] = level.name
        logger.updateConfiguration(enabled = currentlyEnabled, minimumLevel = level)
        logger.log(LogLevel.INFO, TAG, "Minimum log threshold updated to ${level.name}")
    }

    override suspend fun setSecurityLimitPreset(preset: SecurityLimitPreset): AppResult<Unit> = editPref { prefs ->
        prefs[KEY_SECURITY_PRESET] = preset.name
        logger.log(LogLevel.INFO, TAG, "Security resource limit preset updated to ${preset.name}")
    }

    override suspend fun setSelectedProjectId(projectId: ProjectId?): AppResult<Unit> = editPref { prefs ->
        if (projectId == null) {
            prefs.remove(KEY_SELECTED_PROJECT_ID)
        } else {
            prefs[KEY_SELECTED_PROJECT_ID] = projectId.value
        }
    }

    private suspend fun editPref(
        block: (androidx.datastore.preferences.core.MutablePreferences) -> Unit,
    ): AppResult<Unit> = runCatchingAppResult(
        errorMapper = { throwable ->
            AppError.StorageUnavailable(
                userMessage = "Failed to save workstation setting locally.",
                technicalDetail = throwable.javaClass.simpleName,
                cause = throwable,
            ).also { logger.logError(TAG, it) }
        },
    ) {
        dataStore.edit { prefs -> block(prefs) }
        Unit
    }

    companion object {
        private const val TAG = "SettingsRepository"
        private val KEY_THEME_MODE = stringPreferencesKey("theme_mode")
        private val KEY_WORKSPACE_LAYOUT = stringPreferencesKey("workspace_layout_mode")
        private val KEY_LOGGING_ENABLED = booleanPreferencesKey("logging_enabled")
        private val KEY_MIN_LOG_LEVEL = stringPreferencesKey("min_log_level")
        private val KEY_SECURITY_PRESET = stringPreferencesKey("security_limit_preset")
        private val KEY_SELECTED_PROJECT_ID = stringPreferencesKey("selected_project_id")
    }
}
