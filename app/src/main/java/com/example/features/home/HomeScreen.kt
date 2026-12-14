package com.example.features.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Android
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.core.model.ActivityEventRecord
import com.example.core.model.InspectorProject
import com.example.core.permissions.CapabilityCategory
import com.example.core.permissions.CapabilityItem
import com.example.core.permissions.CapabilityStatus
import com.example.ui.components.EmptyState
import com.example.ui.components.FeatureUnavailableDialog
import com.example.ui.components.LoadingIndicator
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.components.capabilityBadgeColors
import com.example.ui.components.formatByteSize
import com.example.ui.components.formatTimestamp
import com.example.ui.components.validationStatusBadgeColors
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun HomeScreen(
    viewModel: HomeViewModel,
    onNavigateToImport: () -> Unit,
    onNavigateToProjects: () -> Unit,
    onNavigateToWorkspace: () -> Unit,
    onNavigateToHistory: () -> Unit,
    onNavigateToSettings: () -> Unit,
    onNavigateToDiagnostics: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    when (val state = uiState) {
        HomeUiState.Loading -> {
            Box(
                modifier = modifier
                    .fillMaxSize()
                    .testTag("home_loading"),
                contentAlignment = Alignment.Center,
            ) {
                LoadingIndicator()
            }
        }

        is HomeUiState.Content -> {
            HomeContent(
                state = state,
                onImportApkClick = onNavigateToImport,
                onOpenRecentProject = { project ->
                    viewModel.selectProjectForWorkspace(project.id, onNavigateToWorkspace)
                },
                onNavigateToProjects = onNavigateToProjects,
                onNavigateToHistory = onNavigateToHistory,
                onNavigateToSettings = onNavigateToSettings,
                onNavigateToDiagnostics = onNavigateToDiagnostics,
                modifier = modifier,
            )
        }
    }
}

@Composable
private fun HomeContent(
    state: HomeUiState.Content,
    onImportApkClick: () -> Unit,
    onOpenRecentProject: (InspectorProject) -> Unit,
    onNavigateToProjects: () -> Unit,
    onNavigateToHistory: () -> Unit,
    onNavigateToSettings: () -> Unit,
    onNavigateToDiagnostics: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("home_screen"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item(key = "home_app_header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.app_name),
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = stringResource(R.string.app_tagline),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(
                    onClick = onNavigateToSettings,
                    modifier = Modifier.testTag("home_settings_shortcut_button"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Settings,
                        contentDescription = stringResource(R.string.cd_open_settings),
                        tint = MaterialTheme.colorScheme.onBackground,
                    )
                }
            }
        }

        item(key = "hero_banner") {
            WorkstationHeroCard(
                glowStart = statusColors.heroGlowStart,
                glowEnd = statusColors.heroGlowEnd,
                onImportApkClick = onImportApkClick,
            )
        }

        item(key = "summary_section_header") {
            SectionHeader(
                title = stringResource(R.string.home_section_summary),
                icon = Icons.Filled.Storage,
            )
        }

        item(key = "metrics_grid") {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    MetricTile(
                        title = stringResource(R.string.home_metric_projects),
                        value = state.projectCount.toString(),
                        subtitle = stringResource(R.string.home_quick_projects),
                        icon = Icons.Filled.FolderOpen,
                        onClick = onNavigateToProjects,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_metric_projects_card"),
                    )
                    MetricTile(
                        title = stringResource(R.string.home_metric_sessions),
                        value = state.sessionCount.toString(),
                        subtitle = stringResource(R.string.home_quick_history),
                        icon = Icons.Filled.History,
                        onClick = onNavigateToHistory,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_metric_sessions_card"),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    MetricTile(
                        title = stringResource(R.string.home_metric_storage),
                        value = state.storageSummary?.let { formatByteSize(it.availableBytes) } ?: "--",
                        subtitle = state.storageSummary?.workspacePathLabel ?: state.storageErrorMessage.orEmpty(),
                        icon = Icons.Filled.Storage,
                        onClick = onNavigateToSettings,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_metric_storage_card"),
                    )
                    MetricTile(
                        title = stringResource(R.string.home_metric_logs),
                        value = state.logCount.toString(),
                        subtitle = stringResource(R.string.nav_diagnostics),
                        icon = Icons.Filled.Terminal,
                        onClick = onNavigateToDiagnostics,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_metric_logs_card"),
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    FilledTonalButton(
                        onClick = onNavigateToProjects,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .testTag("home_quick_projects_button"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.FolderOpen,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.size(6.dp))
                        Text(text = stringResource(R.string.home_quick_projects))
                    }
                    FilledTonalButton(
                        onClick = onNavigateToHistory,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .testTag("home_quick_history_button"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.History,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.size(6.dp))
                        Text(text = stringResource(R.string.home_quick_history))
                    }
                }
            }
        }

        item(key = "recent_projects_header") {
            SectionHeader(
                title = stringResource(R.string.home_section_recent_projects),
                icon = Icons.Filled.Android,
            )
        }

        if (state.recentProjects.isEmpty()) {
            item(key = "recent_projects_empty") {
                EmptyState(
                    icon = Icons.Filled.UploadFile,
                    title = stringResource(R.string.home_empty_projects_title),
                    body = stringResource(R.string.home_empty_projects_body),
                    modifier = Modifier.testTag("home_empty_projects_state"),
                )
            }
        } else {
            items(items = state.recentProjects, key = { "recent_${it.id.value}" }) { project ->
                RecentProjectRow(
                    project = project,
                    onClick = { onOpenRecentProject(project) },
                )
            }
        }

        item(key = "recent_activity_header") {
            SectionHeader(
                title = stringResource(R.string.home_section_recent_activity),
                icon = Icons.Filled.History,
            )
        }

        if (state.recentActivity.isEmpty()) {
            item(key = "recent_activity_empty") {
                EmptyState(
                    icon = Icons.Filled.Terminal,
                    title = stringResource(R.string.home_empty_activity_title),
                    body = stringResource(R.string.home_empty_activity_body),
                    modifier = Modifier.testTag("home_empty_activity_state"),
                )
            }
        } else {
            items(items = state.recentActivity, key = { "activity_${it.id}" }) { event ->
                ActivityEventRow(event = event)
            }
        }

        item(key = "capability_section_header") {
            SectionHeader(
                title = stringResource(R.string.home_section_posture),
                icon = Icons.Filled.Security,
            )
        }

        items(items = state.capabilities, key = { it.id }) { item ->
            CapabilityCard(item = item)
        }

        item(key = "bottom_spacer") {
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

@Composable
private fun WorkstationHeroCard(
    glowStart: androidx.compose.ui.graphics.Color,
    glowEnd: androidx.compose.ui.graphics.Color,
    onImportApkClick: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current

    Card(
        shape = MaterialTheme.shapes.large,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.55f)),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .drawBehind {
                    drawRect(
                        brush = Brush.linearGradient(
                            colors = listOf(
                                glowStart.copy(alpha = 0.55f),
                                glowEnd.copy(alpha = 0.15f),
                            ),
                            start = Offset.Zero,
                            end = Offset(size.width, size.height),
                        ),
                    )
                }
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                StatusChip(
                    label = stringResource(R.string.foundation_badge),
                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                )
                StatusChip(
                    label = stringResource(R.string.home_badge_static),
                    contentColor = statusColors.ready,
                    containerColor = statusColors.readyContainer,
                )
            }

            Text(
                text = stringResource(R.string.home_header_title),
                style = MaterialTheme.typography.headlineMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )

            Text(
                text = stringResource(R.string.home_header_subtitle),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Button(
                onClick = onImportApkClick,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 50.dp)
                    .testTag("home_import_apk_button"),
            ) {
                Icon(
                    imageVector = Icons.Filled.UploadFile,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(modifier = Modifier.size(8.dp))
                Text(text = stringResource(R.string.home_import_primary_action))
            }
        }
    }
}

@Composable
private fun RecentProjectRow(
    project: InspectorProject,
    onClick: () -> Unit,
) {
    val (statusFg, statusBg) = validationStatusBadgeColors(project.validationStatus)
    Surface(
        onClick = onClick,
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home_recent_project_${project.id.value}"),
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.primaryContainer,
            ) {
                Icon(
                    imageVector = Icons.Filled.Android,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier
                        .padding(8.dp)
                        .size(20.dp),
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = project.name,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${project.containerType.label} • ${project.packageNameHint ?: project.fileMetadata.displayName} • ${formatByteSize(project.fileMetadata.byteSize)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            StatusChip(
                label = project.validationStatus.label,
                contentColor = statusFg,
                containerColor = statusBg,
            )
        }
    }
}

@Composable
private fun ActivityEventRow(event: ActivityEventRecord) {
    val formatted = remember(event.timestampEpochMs) { formatTimestamp(event.timestampEpochMs) }
    Surface(
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home_activity_item"),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = event.actionTitle,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = formatted,
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(
                text = event.detail,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun MetricTile(
    title: String,
    value: String,
    subtitle: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        onClick = onClick,
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.heightIn(min = 108.dp),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(18.dp),
                )
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(15.dp),
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = value,
                style = MaterialTheme.typography.headlineSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.onSurface,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun CapabilityCard(item: CapabilityItem) {
    val (fg, bg) = capabilityBadgeColors(item.status)
    val badgeText = when (item.status) {
        CapabilityStatus.READY -> stringResource(R.string.status_ready)
        CapabilityStatus.NOT_REQUIRED -> stringResource(R.string.status_not_required)
        CapabilityStatus.PLANNED_PART_02 -> stringResource(R.string.status_planned)
        CapabilityStatus.ISOLATED -> stringResource(R.string.home_badge_isolated)
        CapabilityStatus.UNAVAILABLE -> stringResource(R.string.status_unavailable)
    }

    val icon = when (item.category) {
        CapabilityCategory.STATIC_ANALYSIS -> Icons.Filled.Memory
        CapabilityCategory.STORAGE_AND_PERMISSIONS -> Icons.Filled.Storage
        CapabilityCategory.RUNTIME_ISOLATION -> Icons.Filled.Shield
    }

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("capability_card_${item.id}"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = fg,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = item.title,
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(modifier = Modifier.size(8.dp))
                StatusChip(
                    label = badgeText,
                    contentColor = fg,
                    containerColor = bg,
                )
            }
            Text(
                text = item.summary,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
