package com.example.features.runtime

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BugReport
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Sensors
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.runtime.AuthorizedDebugTargetProbeProvider
import com.example.runtime.InstrumentationCapabilities
import com.example.runtime.InstrumentationSessionRecord
import com.example.runtime.RuntimeConsentRequest
import com.example.runtime.RuntimeDiagnosticFlag
import com.example.runtime.RuntimeEvent
import com.example.runtime.RuntimeEventCategory
import com.example.runtime.RuntimeProvenance
import com.example.runtime.RuntimeSessionState
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
internal fun RuntimeTruthfulnessBanner(
    sessionState: RuntimeSessionState,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val (badgeFg, badgeBg) = sessionStatusColors(sessionState)
    Surface(
        color = statusColors.infoContainer,
        border = BorderStroke(1.dp, statusColors.info.copy(alpha = 0.45f)),
        modifier = modifier
            .fillMaxWidth()
            .testTag("runtime_truthfulness_banner"),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.Security,
                contentDescription = null,
                tint = statusColors.info,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = stringResource(R.string.runtime_monitor_truthfulness_banner),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            StatusChip(
                label = sessionState.label,
                contentColor = badgeFg,
                containerColor = badgeBg,
                modifier = Modifier.testTag("runtime_session_state_chip"),
            )
        }
    }
}

@Composable
internal fun ProviderCapabilityMatrixCard(
    capabilitiesList: List<InstrumentationCapabilities>,
    selectedProviderId: String,
    selectedCategories: Set<RuntimeEventCategory>,
    isSessionRunning: Boolean,
    onSelectProvider: (String) -> Unit,
    onToggleCategory: (RuntimeEventCategory) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val activeCap = capabilitiesList.firstOrNull { it.providerId == selectedProviderId }
        ?: capabilitiesList.firstOrNull()

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("runtime_capability_matrix_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.runtime_monitor_providers_title),
                icon = Icons.Filled.Sensors,
            )

            capabilitiesList.forEach { cap ->
                val isSelected = cap.providerId == activeCap?.providerId
                val (fg, bg) = if (cap.isAvailable) {
                    statusColors.ready to statusColors.readyContainer
                } else {
                    MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
                }
                Surface(
                    onClick = { if (!isSessionRunning) onSelectProvider(cap.providerId) },
                    enabled = !isSessionRunning,
                    shape = MaterialTheme.shapes.small,
                    color = if (isSelected) {
                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.25f)
                    } else {
                        MaterialTheme.colorScheme.surfaceContainer
                    },
                    border = BorderStroke(
                        width = if (isSelected) 1.5.dp else 1.dp,
                        color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("runtime_provider_card_${cap.providerId}"),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = cap.providerName,
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            StatusChip(
                                label = if (cap.isAvailable) "Ready" else "Unavailable",
                                contentColor = fg,
                                containerColor = bg,
                                dotColor = null,
                            )
                        }
                        Text(
                            text = cap.feasibilitySummary,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (cap.unsupportedReasons.isNotEmpty()) {
                            cap.unsupportedReasons.forEach { reason ->
                                Text(
                                    text = "• $reason",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = statusColors.caution,
                                )
                            }
                        }
                    }
                }
            }

            if (activeCap != null) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(
                    text = stringResource(R.string.runtime_monitor_categories_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                activeCap.categoryMatrix.forEach { item ->
                    val (pFg, pBg) = provenanceColors(item.provenance)
                    val isSupported = item.provenance != RuntimeProvenance.UNAVAILABLE
                    val isChecked = isSupported && item.category in selectedCategories
                    Surface(
                        onClick = {
                            if (isSupported && !isSessionRunning) {
                                onToggleCategory(item.category)
                            }
                        },
                        enabled = isSupported && !isSessionRunning,
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceContainer,
                        border = BorderStroke(
                            width = 1.dp,
                            color = if (isChecked) MaterialTheme.colorScheme.primary.copy(alpha = 0.6f)
                            else MaterialTheme.colorScheme.outlineVariant,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("runtime_capability_row_${item.category.name.lowercase(Locale.US)}"),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = item.category.label,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (isSupported) {
                                        MaterialTheme.colorScheme.onSurface
                                    } else {
                                        MaterialTheme.colorScheme.onSurfaceVariant
                                    },
                                )
                                Text(
                                    text = item.detail,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            StatusChip(
                                label = item.provenance.label,
                                contentColor = pFg,
                                containerColor = pBg,
                                dotColor = null,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun SessionControlsCard(
    state: RuntimeMonitorUiState,
    onRequestStartConsent: () -> Unit,
    onPauseSession: () -> Unit,
    onResumeSession: () -> Unit,
    onStopSession: () -> Unit,
    onLaunchSelfTestTarget: () -> Unit,
    onExportJsonl: () -> Unit,
    onRequestClearTraces: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val session = state.activeOrLatestSession
    val selectedCap = state.selectedCapabilities
    val isRunning = state.isSessionRunning
    val isPaused = session?.state == RuntimeSessionState.PAUSED
    val isSelfTestCap = selectedCap?.providerId == AuthorizedDebugTargetProbeProvider.PROVIDER_ID ||
        session?.providerId == AuthorizedDebugTargetProbeProvider.PROVIDER_ID

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("runtime_session_controls_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionHeader(
                    title = "Session Telemetry & Actions",
                    icon = Icons.Filled.PlayArrow,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = formatElapsedSeconds(state.elapsedSeconds),
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.testTag("runtime_elapsed_timer"),
                )
            }

            if (session != null) {
                val totalObserved = maxOf(
                    session.totalObservedEvents,
                    if (state.liveSnapshot.activeSession?.sessionId == session.sessionId) {
                        state.liveSnapshot.totalObservedEvents
                    } else {
                        0L
                    },
                )
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Text(
                            text = "${session.providerName} v${session.providerVersion} • ${session.targetPackageName}",
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "Observed: $totalObserved • Dropped: ${state.totalDroppedEvents} • Stored events: ${state.allEvents.size}",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        session.lastFailureReason?.takeIf { it.isNotBlank() }?.let { reason ->
                            Text(
                                text = "Note: $reason",
                                style = MaterialTheme.typography.labelSmall,
                                color = statusColors.caution,
                            )
                        }
                    }
                }
            }

            if (!isRunning) {
                Button(
                    onClick = onRequestStartConsent,
                    enabled = selectedCap?.isAvailable == true && state.selectedCategories.isNotEmpty(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("runtime_start_consent_button"),
                ) {
                    Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.runtime_monitor_start_action))
                }
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (session?.supportsPauseResume == true) {
                        if (isPaused) {
                            Button(
                                onClick = onResumeSession,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("runtime_resume_button"),
                            ) {
                                Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(stringResource(R.string.runtime_monitor_resume_action))
                            }
                        } else {
                            FilledTonalButton(
                                onClick = onPauseSession,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("runtime_pause_button"),
                            ) {
                                Icon(Icons.Filled.Pause, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(stringResource(R.string.runtime_monitor_pause_action))
                            }
                        }
                    }
                    Button(
                        onClick = onStopSession,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = MaterialTheme.colorScheme.onError,
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .testTag("runtime_stop_button"),
                    ) {
                        Icon(Icons.Filled.Stop, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.runtime_monitor_stop_action))
                    }
                }
            }

            if (isSelfTestCap) {
                FilledTonalButton(
                    onClick = onLaunchSelfTestTarget,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("runtime_launch_selftest_button"),
                ) {
                    Icon(Icons.Filled.BugReport, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.runtime_monitor_launch_selftest))
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onExportJsonl,
                    enabled = state.allEvents.isNotEmpty() || state.sessions.isNotEmpty(),
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("runtime_export_jsonl_button"),
                ) {
                    Icon(Icons.Filled.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.runtime_monitor_export_jsonl),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                OutlinedButton(
                    onClick = onRequestClearTraces,
                    enabled = state.allEvents.isNotEmpty() || state.sessions.isNotEmpty(),
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("runtime_clear_traces_button"),
                ) {
                    Icon(Icons.Filled.DeleteOutline, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.runtime_monitor_clear_traces),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
internal fun DroppedEventsWarningBanner(
    droppedCount: Long,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.small,
        color = statusColors.cautionContainer,
        border = BorderStroke(1.dp, statusColors.caution),
        modifier = modifier
            .fillMaxWidth()
            .testTag("runtime_dropped_banner"),
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = Icons.Filled.WarningAmber,
                contentDescription = null,
                tint = statusColors.caution,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = stringResource(R.string.runtime_monitor_dropped_banner, droppedCount),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}

@Composable
internal fun TimelineFilterHeader(
    searchQuery: String,
    activeFilters: Set<RuntimeEventCategory>,
    onSearchChange: (String) -> Unit,
    onToggleFilter: (RuntimeEventCategory) -> Unit,
    onClearFilters: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        OutlinedTextField(
            value = searchQuery,
            onValueChange = onSearchChange,
            singleLine = true,
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
            placeholder = { Text(stringResource(R.string.runtime_monitor_search_hint)) },
            trailingIcon = {
                if (searchQuery.isNotEmpty() || activeFilters.isNotEmpty()) {
                    TextButton(
                        onClick = onClearFilters,
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(stringResource(R.string.action_clear))
                    }
                }
            },
            modifier = Modifier
                .fillMaxWidth()
                .testTag("runtime_search_input"),
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            RuntimeEventCategory.entries.forEach { category ->
                FilterChip(
                    selected = category in activeFilters,
                    onClick = { onToggleFilter(category) },
                    label = { Text(category.label) },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("runtime_filter_chip_${category.name.lowercase(Locale.US)}"),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RuntimeEventTimelineRow(
    event: RuntimeEvent,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val (pFg, pBg) = provenanceColors(event.provenance)
    val isRedacted = RuntimeDiagnosticFlag.PRIVACY_REDACTED in event.diagnosticFlags
    val hasWarningFlag = event.diagnosticFlags.any {
        it == RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED ||
            it == RuntimeDiagnosticFlag.OUT_OF_ORDER_TIMESTAMP ||
            it == RuntimeDiagnosticFlag.DROPPED_OVERFLOW_SUMMARY
    }

    Surface(
        onClick = onClick,
        shape = MaterialTheme.shapes.small,
        color = if (isSelected) {
            MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.25f)
        } else {
            MaterialTheme.colorScheme.surfaceContainerLow
        },
        border = BorderStroke(
            width = if (isSelected) 1.5.dp else 1.dp,
            color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
        ),
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .testTag("runtime_event_row_${event.eventId}"),
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "#${event.sequenceNumber} • ${formatTimeMillis(event.wallClockEpochMs)}",
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    StatusChip(
                        label = event.category.label,
                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                        dotColor = null,
                    )
                    StatusChip(
                        label = event.provenance.label,
                        contentColor = pFg,
                        containerColor = pBg,
                        dotColor = null,
                    )
                }
            }
            Text(
                text = buildString {
                    event.classOrComponent?.let { append("$it.") }
                    append(event.methodOrAction)
                },
                style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            event.sanitizedDetail?.takeIf { it.isNotBlank() }?.let { detail ->
                Text(
                    text = detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                event.durationMicros?.let { micros ->
                    Text(
                        text = "${micros}µs",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                if (isRedacted) {
                    Text(
                        text = "PRIVACY REDACTED",
                        style = MaterialTheme.typography.labelSmall,
                        color = statusColors.info,
                    )
                }
                if (hasWarningFlag) {
                    Text(
                        text = event.diagnosticFlags.filter { it != RuntimeDiagnosticFlag.NONE }.joinToString(", ") { it.label },
                        style = MaterialTheme.typography.labelSmall,
                        color = statusColors.caution,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
internal fun RuntimeEventDetailInspector(
    event: RuntimeEvent?,
    modifier: Modifier = Modifier,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("runtime_event_detail_panel"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.runtime_monitor_detail_title),
                icon = Icons.Filled.BugReport,
            )
            if (event == null) {
                Text(
                    text = stringResource(R.string.runtime_monitor_detail_empty),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                EventDetailFields(event = event)
            }
        }
    }
}

@Composable
internal fun EventDetailFields(event: RuntimeEvent) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        KeyValueBlock("Event ID / Schema", "${event.eventId} (v${event.schemaVersion}, seq #${event.sequenceNumber})")
        KeyValueBlock("Provider & Provenance", "${event.providerId} v${event.providerVersion} • ${event.provenance.label}")
        KeyValueBlock("Category", event.category.label)
        KeyValueBlock("Package / PID / Thread", "${event.packageName} • pid=${event.processId ?: "N/A"} • ${event.threadName ?: "N/A"}")
        KeyValueBlock("Component / Method or Action", "${event.classOrComponent ?: "—"} :: ${event.methodOrAction}")
        KeyValueBlock("Timestamps", "wall=${formatTimeMillis(event.wallClockEpochMs)} • mono=${event.monotonicNanos}ns")
        event.durationMicros?.let { KeyValueBlock("Measured Duration", "$it µs") }
        event.exceptionType?.let { KeyValueBlock("Exception Type", it) }
        KeyValueBlock("Sanitized Detail", event.sanitizedDetail ?: "(none)")
        KeyValueBlock("Dropped Since Previous", event.droppedSincePrevious.toString())
        KeyValueBlock(
            "Diagnostic Flags",
            event.diagnosticFlags.joinToString(", ") { it.label },
        )
        event.providerDiagnosticsNote?.takeIf { it.isNotBlank() }?.let { note ->
            KeyValueBlock("Provider Diagnostics Note", note)
        }
    }
}

@Composable
internal fun RuntimeConsentDialog(
    consent: RuntimeConsentRequest,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.runtime_monitor_consent_title)) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = consent.redactionGuarantee,
                    style = MaterialTheme.typography.bodySmall,
                    color = statusColors.info,
                )
                KeyValueBlock("Target Package", consent.targetPackageName)
                KeyValueBlock("Provider", "${consent.capabilities.providerName} v${consent.capabilities.providerVersion}")
                KeyValueBlock("Enabled Categories", consent.enabledCategories.joinToString(", ") { it.label })
                KeyValueBlock("Retention Quota", "Max ${consent.storageQuotaEvents} events retained per project")
                if (consent.capabilities.unavailableCategories.isNotEmpty()) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Text(
                        text = "Unavailable Categories (Not Hooked):",
                        style = MaterialTheme.typography.labelMedium,
                        color = statusColors.caution,
                    )
                    Text(
                        text = consent.capabilities.unavailableCategories.joinToString(", ") { it.category.label },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = onConfirm,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("runtime_consent_confirm_button"),
            ) {
                Icon(Icons.Filled.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text(stringResource(R.string.runtime_monitor_consent_confirm))
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("runtime_consent_cancel_button"),
            ) {
                Text(stringResource(R.string.action_cancel))
            }
        },
        modifier = Modifier.testTag("runtime_consent_dialog"),
    )
}

@Composable
internal fun ClearTracesConfirmationDialog(
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.runtime_monitor_clear_confirm_title)) },
        text = { Text(stringResource(R.string.runtime_monitor_clear_confirm_body)) },
        confirmButton = {
            Button(
                onClick = onConfirm,
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.error,
                    contentColor = MaterialTheme.colorScheme.onError,
                ),
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("runtime_clear_confirm_button"),
            ) {
                Text(stringResource(R.string.action_delete))
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("runtime_clear_cancel_button"),
            ) {
                Text(stringResource(R.string.action_cancel))
            }
        },
        modifier = Modifier.testTag("runtime_clear_confirm_dialog"),
    )
}

@Composable
internal fun CompactEventDetailDialog(
    event: RuntimeEvent,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.runtime_monitor_detail_title)) },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                EventDetailFields(event = event)
            }
        },
        confirmButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("runtime_event_detail_close_button"),
            ) {
                Text(stringResource(R.string.action_close))
            }
        },
        modifier = Modifier.testTag("runtime_event_detail_dialog"),
    )
}

@Composable
private fun KeyValueBlock(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
internal fun provenanceColors(provenance: RuntimeProvenance): Pair<Color, Color> {
    val statusColors = LocalWorkstationStatusColors.current
    return when (provenance) {
        RuntimeProvenance.OBSERVED -> statusColors.ready to statusColors.readyContainer
        RuntimeProvenance.SAMPLED -> statusColors.caution to statusColors.cautionContainer
        RuntimeProvenance.UNAVAILABLE -> MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surfaceContainerHighest
    }
}

@Composable
internal fun sessionStatusColors(state: RuntimeSessionState): Pair<Color, Color> {
    val statusColors = LocalWorkstationStatusColors.current
    return when (state) {
        RuntimeSessionState.ACTIVE -> statusColors.ready to statusColors.readyContainer
        RuntimeSessionState.PAUSED,
        RuntimeSessionState.NEGOTIATING,
        RuntimeSessionState.AWAITING_CONSENT,
        RuntimeSessionState.STOPPING,
        -> statusColors.caution to statusColors.cautionContainer
        RuntimeSessionState.FAILED,
        RuntimeSessionState.UNSUPPORTED,
        RuntimeSessionState.INTERRUPTED,
        -> MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
        RuntimeSessionState.IDLE,
        RuntimeSessionState.STOPPED,
        RuntimeSessionState.TARGET_EXITED,
        -> statusColors.info to statusColors.infoContainer
    }
}

private fun formatTimeMillis(epochMs: Long): String {
    val formatter = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
    return formatter.format(Date(epochMs))
}

private fun formatElapsedSeconds(seconds: Long): String {
    val mins = seconds / 60L
    val secs = seconds % 60L
    return String.format(Locale.US, "%02d:%02d", mins, secs)
}
