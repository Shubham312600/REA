package com.example.features.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.BugReport
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.ViewQuilt
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.BuildConfig
import com.example.R
import com.example.core.logging.LogLevel
import com.example.core.model.SecurityLimitPreset
import com.example.core.model.ThemeMode
import com.example.core.model.WorkspaceLayoutMode
import com.example.core.permissions.PermissionAuditRecord
import com.example.core.security.SecurityLimits
import com.example.ui.components.ConfirmActionDialog
import com.example.ui.components.ErrorBanner
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.components.formatByteSize
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun SettingsScreen(
    viewModel: SettingsViewModel,
    onOpenDiagnostics: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val settings = uiState.settings
    val snackbarHostState = remember { SnackbarHostState() }
    val clearSuccessText = stringResource(R.string.settings_clear_data_success)

    LaunchedEffect(uiState.statusMessage) {
        uiState.statusMessage?.let { message ->
            snackbarHostState.showSnackbar(message)
            viewModel.consumeStatusMessage()
        }
    }

    if (uiState.showClearLocalDataConfirm) {
        ConfirmActionDialog(
            title = stringResource(R.string.settings_clear_data_confirm_title),
            body = stringResource(R.string.settings_clear_data_confirm_body),
            confirmLabel = stringResource(R.string.settings_clear_data_button),
            onConfirm = { viewModel.confirmClearLocalData(clearSuccessText) },
            onDismiss = viewModel::dismissClearLocalDataDialog,
            confirmTestTag = "settings_confirm_clear_data_button",
        )
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("settings_screen"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item(key = "settings_title") {
                Text(
                    text = stringResource(R.string.settings_header_title),
                    style = MaterialTheme.typography.headlineMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                )
            }

            uiState.error?.let { error ->
                item(key = "settings_error") {
                    ErrorBanner(error = error, onDismiss = viewModel::dismissError)
                }
            }

            // Appearance Section
            item(key = "appearance_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_appearance),
                    icon = Icons.Filled.Palette,
                )
            }

            item(key = "appearance_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        val modes = listOf(
                            ThemeMode.DARK to stringResource(R.string.settings_theme_dark),
                            ThemeMode.LIGHT to stringResource(R.string.settings_theme_light),
                            ThemeMode.SYSTEM to stringResource(R.string.settings_theme_system),
                        )
                        modes.forEach { (mode, label) ->
                            FilterChip(
                                selected = settings.themeMode == mode,
                                onClick = { viewModel.selectThemeMode(mode) },
                                label = {
                                    Text(
                                        text = label,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("settings_theme_${mode.name.lowercase()}"),
                            )
                        }
                    }
                }
            }

            // Default Workspace Layout Preference
            item(key = "workspace_layout_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_workspace_layout),
                    icon = Icons.Filled.ViewQuilt,
                )
            }

            item(key = "workspace_layout_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.settings_layout_note),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            val layouts = listOf(
                                WorkspaceLayoutMode.AUTO_ADAPTIVE to stringResource(R.string.settings_layout_auto),
                                WorkspaceLayoutMode.COMPACT_TABS to stringResource(R.string.settings_layout_compact),
                                WorkspaceLayoutMode.SPLIT_PANELS to stringResource(R.string.settings_layout_split),
                            )
                            layouts.forEach { (mode, label) ->
                                FilterChip(
                                    selected = settings.defaultWorkspaceLayout == mode,
                                    onClick = { viewModel.selectWorkspaceLayout(mode) },
                                    label = {
                                        Text(
                                            text = label,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("settings_layout_${mode.name.lowercase()}"),
                                )
                            }
                        }
                    }
                }
            }

            // Storage Usage Summary
            item(key = "storage_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_storage),
                    icon = Icons.Filled.Storage,
                )
            }

            item(key = "storage_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("settings_storage_summary_card"),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        KeyValueRow(
                            label = stringResource(R.string.settings_storage_workspaces),
                            value = uiState.storageSummary?.let { formatByteSize(it.usedWorkspaceBytes) } ?: "--",
                        )
                        KeyValueRow(
                            label = stringResource(R.string.settings_storage_diagnostics),
                            value = uiState.storageSummary?.let { formatByteSize(it.usedDiagnosticsBytes) } ?: "--",
                        )
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        KeyValueRow(
                            label = stringResource(R.string.settings_storage_available),
                            value = uiState.storageSummary?.let { formatByteSize(it.availableBytes) } ?: "--",
                        )
                    }
                }
            }

            // Security & Resource Limits
            item(key = "security_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_security),
                    icon = Icons.Filled.Security,
                )
            }

            item(key = "security_limits_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.settings_security_note),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            val presets = listOf(
                                SecurityLimitPreset.CONSERVATIVE to stringResource(R.string.settings_limit_preset_conservative),
                                SecurityLimitPreset.STANDARD to stringResource(R.string.settings_limit_preset_standard),
                                SecurityLimitPreset.WORKSTATION to stringResource(R.string.settings_limit_preset_large),
                            )
                            presets.forEach { (preset, label) ->
                                FilterChip(
                                    selected = settings.securityLimitPreset == preset,
                                    onClick = { viewModel.selectSecurityPreset(preset) },
                                    label = {
                                        Text(
                                            text = label,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("settings_preset_${preset.name.lowercase()}"),
                                )
                            }
                        }

                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                        KeyValueRow(
                            label = stringResource(R.string.settings_limit_max_apk_label),
                            value = SecurityLimits.formatMegabytes(settings.securityLimits.maxApkSizeBytes),
                        )
                        KeyValueRow(
                            label = stringResource(R.string.settings_limit_max_entries_label),
                            value = "${settings.securityLimits.maxExtractedEntries} files",
                        )
                        KeyValueRow(
                            label = stringResource(R.string.settings_limit_max_extract_label),
                            value = SecurityLimits.formatMegabytes(settings.securityLimits.maxTotalExtractedBytes),
                        )
                        KeyValueRow(
                            label = stringResource(R.string.settings_limit_max_ratio_label),
                            value = "${settings.securityLimits.maxCompressionRatio.toInt()}:1",
                        )
                    }
                }
            }

            // Observability & Diagnostics
            item(key = "observability_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_observability),
                    icon = Icons.Filled.Terminal,
                )
            }

            item(key = "observability_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(end = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    text = stringResource(R.string.settings_logging_enabled_title),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                Text(
                                    text = stringResource(R.string.settings_logging_enabled_subtitle),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Switch(
                                checked = settings.loggingEnabled,
                                onCheckedChange = viewModel::setLoggingEnabled,
                                modifier = Modifier.testTag("settings_logging_switch"),
                            )
                        }

                        Text(
                            text = stringResource(R.string.settings_min_level_label),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            LogLevel.entries.forEach { level ->
                                FilterChip(
                                    selected = settings.minimumLogLevel == level,
                                    onClick = { viewModel.setMinimumLogLevel(level) },
                                    label = { Text(text = level.name) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("settings_log_level_${level.name.lowercase()}"),
                                )
                            }
                        }

                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                        Surface(
                            onClick = onOpenDiagnostics,
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.surfaceContainer,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 56.dp)
                                .testTag("settings_open_diagnostics_button"),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.BugReport,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier.size(22.dp),
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = stringResource(R.string.settings_open_diagnostics_title),
                                        style = MaterialTheme.typography.titleSmall,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    Text(
                                        text = "${stringResource(R.string.settings_open_diagnostics_subtitle)} (${uiState.logEntryCount} entries)",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                    contentDescription = stringResource(R.string.settings_open_diagnostics_title),
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }

            // Privacy, Permissions & Security Audit
            item(key = "permissions_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_permissions),
                    icon = Icons.Filled.VerifiedUser,
                )
            }

            item(key = "privacy_summary_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = stringResource(R.string.settings_privacy_summary),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            }

            items(items = uiState.permissionAudit, key = { it.permissionName }) { record ->
                PermissionAuditRow(record = record)
            }

            // Local Data Management
            item(key = "data_management_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_data_management),
                    icon = Icons.Filled.DeleteForever,
                )
            }

            item(key = "clear_local_data_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.35f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.settings_clear_data_subtitle),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        OutlinedButton(
                            onClick = viewModel::requestClearLocalData,
                            colors = ButtonDefaults.outlinedButtonColors(
                                contentColor = MaterialTheme.colorScheme.error,
                            ),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.6f)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("settings_clear_local_data_button"),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.DeleteForever,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.size(8.dp))
                            Text(text = stringResource(R.string.settings_clear_data_button))
                        }
                    }
                }
            }

            // About / Version Information
            item(key = "about_header") {
                SectionHeader(
                    title = stringResource(R.string.settings_section_about),
                    icon = Icons.Filled.Info,
                )
            }

            item(key = "about_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("settings_about_card"),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        KeyValueRow(
                            label = stringResource(R.string.settings_about_version),
                            value = "${BuildConfig.VERSION_NAME} (build ${BuildConfig.VERSION_CODE})",
                        )
                        KeyValueRow(
                            label = stringResource(R.string.settings_about_app_id),
                            value = BuildConfig.APPLICATION_ID,
                        )
                        KeyValueRow(
                            label = stringResource(R.string.settings_about_mode),
                            value = stringResource(R.string.settings_about_mode_value),
                        )
                    }
                }
            }

            item(key = "settings_bottom_spacer") {
                Spacer(modifier = Modifier.height(12.dp))
            }
        }
    }
}

@Composable
private fun KeyValueRow(
    label: String,
    value: String,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(end = 12.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.labelLarge.copy(fontFamily = JetBrainsMonoFontFamily),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun PermissionAuditRow(record: PermissionAuditRecord) {
    val statusColors = LocalWorkstationStatusColors.current
    val pillColor = if (record.isRequested) MaterialTheme.colorScheme.error else statusColors.ready
    val pillContainer = if (record.isRequested) {
        MaterialTheme.colorScheme.errorContainer
    } else {
        statusColors.readyContainer
    }
    val statusLabel = if (record.isRequested) "Requested" else stringResource(R.string.status_not_required)

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = record.permissionName,
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                )
                Spacer(modifier = Modifier.size(8.dp))
                StatusChip(
                    label = statusLabel,
                    contentColor = pillColor,
                    containerColor = pillContainer,
                )
            }
            Text(
                text = record.rationale,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
