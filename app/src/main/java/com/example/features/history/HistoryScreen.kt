package com.example.features.history

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AnalysisJobState
import com.example.core.model.SessionType
import com.example.ui.components.EmptyState
import com.example.ui.components.FeatureUnavailableNotice
import com.example.ui.components.StatusChip
import com.example.ui.components.formatTimestamp
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun HistoryScreen(
    viewModel: HistoryViewModel,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()

    state.inspectedSession?.let { session ->
        SessionDetailDialog(
            session = session,
            onDismiss = viewModel::dismissSessionDetail,
        )
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("history_screen"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "history_header") {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = stringResource(R.string.history_header_title),
                    style = MaterialTheme.typography.headlineMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                )
                Text(
                    text = stringResource(R.string.history_header_subtitle),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        item(key = "session_type_filters") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    selected = state.selectedSessionTypeFilter == null,
                    onClick = { viewModel.selectSessionTypeFilter(null) },
                    label = { Text(stringResource(R.string.history_filter_all_types)) },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("history_filter_type_all"),
                )
                FilterChip(
                    selected = state.selectedSessionTypeFilter == SessionType.STATIC_ANALYSIS,
                    onClick = { viewModel.selectSessionTypeFilter(SessionType.STATIC_ANALYSIS) },
                    label = { Text(stringResource(R.string.history_filter_analysis)) },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("history_filter_type_analysis"),
                )
                FilterChip(
                    selected = state.selectedSessionTypeFilter == SessionType.RUNTIME_SESSION,
                    onClick = { viewModel.selectSessionTypeFilter(SessionType.RUNTIME_SESSION) },
                    label = { Text(stringResource(R.string.history_filter_runtime)) },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("history_filter_type_runtime"),
                )
            }
        }

        if (state.projects.isNotEmpty()) {
            item(key = "project_filters") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilterChip(
                        selected = state.selectedProjectIdFilter == null,
                        onClick = { viewModel.selectProjectFilter(null) },
                        label = { Text(stringResource(R.string.history_filter_all_projects)) },
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("history_filter_project_all"),
                    )
                    state.projects.forEach { project ->
                        FilterChip(
                            selected = state.selectedProjectIdFilter == project.id.value,
                            onClick = { viewModel.selectProjectFilter(project.id.value) },
                            label = {
                                Text(
                                    text = project.name,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("history_filter_project_${project.id.value}"),
                        )
                    }
                }
            }
        }

        if (state.selectedSessionTypeFilter == SessionType.RUNTIME_SESSION) {
            item(key = "runtime_unavailable_notice") {
                FeatureUnavailableNotice(
                    title = stringResource(R.string.history_runtime_notice_title),
                    description = stringResource(R.string.history_runtime_notice_body),
                    icon = Icons.Filled.Terminal,
                    modifier = Modifier.testTag("history_runtime_notice"),
                )
            }
        }

        if (state.filteredSessions.isEmpty()) {
            item(key = "history_empty_state") {
                EmptyState(
                    icon = Icons.Filled.History,
                    title = stringResource(R.string.history_empty_title),
                    body = stringResource(R.string.history_empty_body),
                    modifier = Modifier.testTag("history_empty_state"),
                )
            }
        } else {
            items(items = state.filteredSessions, key = { it.jobId }) { session ->
                HistorySessionCard(
                    session = session,
                    onClick = { viewModel.openSessionDetail(session) },
                )
            }
        }

        item(key = "history_bottom_spacer") {
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

@Composable
private fun HistorySessionCard(
    session: AnalysisJobRecord,
    onClick: () -> Unit,
) {
    val (label, fg, bg) = sessionStateAppearance(session.state)
    val updatedText = remember(session.updatedAtEpochMs) { formatTimestamp(session.updatedAtEpochMs) }

    Surface(
        onClick = onClick,
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("history_session_card_${session.jobId}"),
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
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = session.projectName ?: session.projectId.value,
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "${session.sessionType.label} • ${session.jobType}",
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                StatusChip(
                    label = label,
                    contentColor = fg,
                    containerColor = bg,
                )
            }
            Text(
                text = "Updated $updatedText",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun SessionDetailDialog(
    session: AnalysisJobRecord,
    onDismiss: () -> Unit,
) {
    val (statusLabel, fg, bg) = sessionStateAppearance(session.state)
    val createdText = remember(session.createdAtEpochMs) { formatTimestamp(session.createdAtEpochMs) }
    val updatedText = remember(session.updatedAtEpochMs) { formatTimestamp(session.updatedAtEpochMs) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(text = stringResource(R.string.history_detail_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                StatusChip(label = statusLabel, contentColor = fg, containerColor = bg)
                Text(
                    text = "Project: ${session.projectName ?: session.projectId.value}",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    text = "Session ID: ${session.jobId}",
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = "Type: ${session.sessionType.label} (${session.jobType})",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "Created: $createdText\nUpdated: $updatedText",
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (session.state is AnalysisJobState.Failed) {
                    Text(
                        text = "Error [${session.state.error.diagnosticId}]: ${session.state.error.userMessage}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(
                    text = stringResource(R.string.history_detail_placeholder_note),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("history_detail_close_button"),
            ) {
                Text(text = stringResource(R.string.action_close))
            }
        },
    )
}

@Composable
private fun sessionStateAppearance(
    state: AnalysisJobState,
): Triple<String, androidx.compose.ui.graphics.Color, androidx.compose.ui.graphics.Color> {
    val semantic = LocalWorkstationStatusColors.current
    return when (state) {
        AnalysisJobState.Idle -> Triple("Idle", MaterialTheme.colorScheme.secondary, MaterialTheme.colorScheme.secondaryContainer)
        AnalysisJobState.Queued -> Triple("Queued", semantic.info, semantic.infoContainer)
        is AnalysisJobState.Running -> Triple("Running ${state.progressPercent}%", semantic.info, semantic.infoContainer)
        is AnalysisJobState.Succeeded -> Triple("Completed", semantic.ready, semantic.readyContainer)
        AnalysisJobState.Cancelled -> Triple("Cancelled", semantic.caution, semantic.cautionContainer)
        is AnalysisJobState.Failed -> Triple("Failed", MaterialTheme.colorScheme.error, MaterialTheme.colorScheme.errorContainer)
    }
}
