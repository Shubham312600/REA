package com.example.features.runtime

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.FolderOff
import androidx.compose.material.icons.filled.Sensors
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.runtime.RuntimeSessionState
import com.example.runtime.selftest.SampleInstrumentedTargetActivity
import com.example.ui.components.EmptyState
import com.example.ui.components.LoadingIndicator
import com.example.ui.theme.JetBrainsMonoFontFamily

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RuntimeMonitorScreen(
    viewModel: RuntimeMonitorViewModel,
    onNavigateBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val context = LocalContext.current

    LaunchedEffect(state.transientNotice) {
        state.transientNotice?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeNotice()
        }
    }

    val exportLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/x-ndjson"),
    ) { uri ->
        if (uri != null) {
            viewModel.exportTracesToUri(uri)
        }
    }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        viewModel.refreshReconciliation()
    }

    BackHandler(
        enabled = state.pendingConsentRequest != null ||
            state.isClearConfirmDialogOpen ||
            state.selectedEvent != null,
    ) {
        when {
            state.pendingConsentRequest != null -> viewModel.dismissConsentDialog()
            state.isClearConfirmDialogOpen -> viewModel.dismissClearConfirmDialog()
            state.selectedEvent != null -> viewModel.selectEvent(null)
        }
    }

    state.pendingConsentRequest?.let { consent ->
        RuntimeConsentDialog(
            consent = consent,
            onConfirm = viewModel::confirmAndStartSession,
            onDismiss = viewModel::dismissConsentDialog,
        )
    }

    if (state.isClearConfirmDialogOpen) {
        ClearTracesConfirmationDialog(
            onConfirm = viewModel::confirmClearTraces,
            onDismiss = viewModel::dismissClearConfirmDialog,
        )
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .testTag("runtime_monitor_screen"),
    ) {
        val isWide = maxWidth >= 600.dp

        if (!isWide) {
            state.selectedEvent?.let { ev ->
                CompactEventDetailDialog(
                    event = ev,
                    onDismiss = { viewModel.selectEvent(null) },
                )
            }
        }

        Scaffold(
            modifier = Modifier.fillMaxSize(),
            containerColor = MaterialTheme.colorScheme.background,
            snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
            topBar = {
                Column {
                    TopAppBar(
                        navigationIcon = {
                            IconButton(
                                onClick = onNavigateBack,
                                modifier = Modifier.testTag("runtime_monitor_back_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = stringResource(R.string.cd_navigate_back),
                                )
                            }
                        },
                        title = {
                            Column {
                                Text(
                                    text = stringResource(R.string.runtime_monitor_screen_title),
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = state.project?.packageNameHint
                                        ?: state.project?.name
                                        ?: stringResource(R.string.runtime_monitor_screen_title),
                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                    )
                    RuntimeTruthfulnessBanner(
                        sessionState = state.activeOrLatestSession?.state ?: RuntimeSessionState.IDLE,
                    )
                }
            },
        ) { innerPadding ->
            when {
                state.isLoading -> {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding),
                        contentAlignment = Alignment.Center,
                    ) {
                        LoadingIndicator()
                    }
                }

                state.project == null -> {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                            .padding(16.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        EmptyState(
                            icon = Icons.Filled.FolderOff,
                            title = stringResource(R.string.detail_project_missing_title),
                            body = stringResource(R.string.detail_project_missing_body),
                        )
                    }
                }

                isWide -> {
                    WideRuntimeMonitorBody(
                        state = state,
                        viewModel = viewModel,
                        onLaunchSelfTest = {
                            context.startActivity(Intent(context, SampleInstrumentedTargetActivity::class.java))
                        },
                        onExportJsonl = {
                            val slug = (state.project?.packageNameHint ?: "runtime_trace")
                                .replace(Regex("[^A-Za-z0-9._-]"), "_")
                            exportLauncher.launch("${slug}_trace.jsonl")
                        },
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                            .testTag("runtime_monitor_wide_layout"),
                    )
                }

                else -> {
                    CompactRuntimeMonitorBody(
                        state = state,
                        viewModel = viewModel,
                        onLaunchSelfTest = {
                            context.startActivity(Intent(context, SampleInstrumentedTargetActivity::class.java))
                        },
                        onExportJsonl = {
                            val slug = (state.project?.packageNameHint ?: "runtime_trace")
                                .replace(Regex("[^A-Za-z0-9._-]"), "_")
                            exportLauncher.launch("${slug}_trace.jsonl")
                        },
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                            .testTag("runtime_monitor_compact_layout"),
                    )
                }
            }
        }
    }
}

@Composable
private fun CompactRuntimeMonitorBody(
    state: RuntimeMonitorUiState,
    viewModel: RuntimeMonitorViewModel,
    onLaunchSelfTest: () -> Unit,
    onExportJsonl: () -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "controls") {
            SessionControlsCard(
                state = state,
                onRequestStartConsent = viewModel::requestStartConsent,
                onPauseSession = viewModel::pauseSession,
                onResumeSession = viewModel::resumeSession,
                onStopSession = viewModel::stopSession,
                onLaunchSelfTestTarget = onLaunchSelfTest,
                onExportJsonl = onExportJsonl,
                onRequestClearTraces = viewModel::openClearConfirmDialog,
            )
        }
        if (state.totalDroppedEvents > 0L) {
            item(key = "dropped_banner") {
                DroppedEventsWarningBanner(droppedCount = state.totalDroppedEvents)
            }
        }
        item(key = "capabilities") {
            ProviderCapabilityMatrixCard(
                capabilitiesList = state.capabilitiesList,
                selectedProviderId = state.selectedProviderId,
                selectedCategories = state.selectedCategories,
                isSessionRunning = state.isSessionRunning,
                onSelectProvider = viewModel::selectProvider,
                onToggleCategory = viewModel::toggleRequestedCategory,
            )
        }
        item(key = "filters") {
            TimelineFilterHeader(
                searchQuery = state.searchQuery,
                activeFilters = state.activeCategoryFilters,
                onSearchChange = viewModel::updateSearchQuery,
                onToggleFilter = viewModel::toggleFilterCategory,
                onClearFilters = viewModel::clearEventFilters,
            )
        }
        if (state.filteredEvents.isEmpty()) {
            item(key = "empty_events") {
                EmptyState(
                    icon = Icons.Filled.Sensors,
                    title = stringResource(R.string.runtime_monitor_empty_events_title),
                    body = stringResource(R.string.runtime_monitor_empty_events_body),
                )
            }
        } else {
            items(items = state.filteredEvents, key = { it.eventId }) { event ->
                RuntimeEventTimelineRow(
                    event = event,
                    isSelected = event.eventId == state.selectedEventId,
                    onClick = { viewModel.selectEvent(event.eventId) },
                )
            }
        }
        item(key = "bottom_spacer") {
            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

@Composable
private fun WideRuntimeMonitorBody(
    state: RuntimeMonitorUiState,
    viewModel: RuntimeMonitorViewModel,
    onLaunchSelfTest: () -> Unit,
    onExportJsonl: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier) {
        Column(
            modifier = Modifier
                .weight(0.42f)
                .fillMaxHeight()
                .verticalScroll(rememberScrollState())
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SessionControlsCard(
                state = state,
                onRequestStartConsent = viewModel::requestStartConsent,
                onPauseSession = viewModel::pauseSession,
                onResumeSession = viewModel::resumeSession,
                onStopSession = viewModel::stopSession,
                onLaunchSelfTestTarget = onLaunchSelfTest,
                onExportJsonl = onExportJsonl,
                onRequestClearTraces = viewModel::openClearConfirmDialog,
            )
            ProviderCapabilityMatrixCard(
                capabilitiesList = state.capabilitiesList,
                selectedProviderId = state.selectedProviderId,
                selectedCategories = state.selectedCategories,
                isSessionRunning = state.isSessionRunning,
                onSelectProvider = viewModel::selectProvider,
                onToggleCategory = viewModel::toggleRequestedCategory,
            )
        }
        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(
            modifier = Modifier
                .weight(0.58f)
                .fillMaxHeight()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (state.totalDroppedEvents > 0L) {
                DroppedEventsWarningBanner(droppedCount = state.totalDroppedEvents)
            }
            TimelineFilterHeader(
                searchQuery = state.searchQuery,
                activeFilters = state.activeCategoryFilters,
                onSearchChange = viewModel::updateSearchQuery,
                onToggleFilter = viewModel::toggleFilterCategory,
                onClearFilters = viewModel::clearEventFilters,
            )
            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (state.filteredEvents.isEmpty()) {
                    item(key = "empty_events") {
                        EmptyState(
                            icon = Icons.Filled.Sensors,
                            title = stringResource(R.string.runtime_monitor_empty_events_title),
                            body = stringResource(R.string.runtime_monitor_empty_events_body),
                        )
                    }
                } else {
                    items(items = state.filteredEvents, key = { it.eventId }) { event ->
                        RuntimeEventTimelineRow(
                            event = event,
                            isSelected = event.eventId == state.selectedEventId,
                            onClick = { viewModel.selectEvent(event.eventId) },
                        )
                    }
                }
            }
            RuntimeEventDetailInspector(
                event = state.selectedEvent,
                modifier = Modifier.verticalScroll(rememberScrollState()),
            )
        }
    }
}
