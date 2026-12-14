package com.example.features.decompiler

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompilationStatus
import com.example.decompiler.DecompileProgress
import com.example.decompiler.DecompilerDiagnostic
import com.example.decompiler.DecompilerDiagnosticSeverity
import com.example.decompiler.DexUnitSummary
import com.example.ui.components.EmptyState
import com.example.ui.components.ErrorBanner
import com.example.ui.components.LoadingIndicator
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.components.formatByteSize
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DecompilerScreen(
    viewModel: DecompilerViewModel,
    onNavigateBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    val copiedCodeMsg = stringResource(R.string.decompiler_copied_code)
    val copiedDescMsg = stringResource(R.string.decompiler_copied_descriptor)

    LaunchedEffect(state.transientNotice) {
        state.transientNotice?.let { notice ->
            snackbarHostState.showSnackbar(notice)
            viewModel.dismissNotice()
        }
    }

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .testTag("decompiler_screen"),
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = stringResource(R.string.decompiler_screen_title),
                            style = MaterialTheme.typography.titleLarge,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        state.project?.let { project ->
                            Text(
                                text = project.name,
                                style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                                color = MaterialTheme.colorScheme.primary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(
                        onClick = {
                            viewModel.cancelDecompilation()
                            onNavigateBack()
                        },
                        modifier = Modifier.testTag("decompiler_back_button"),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.cd_navigate_back),
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                ),
            )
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
                        icon = Icons.Filled.Code,
                        title = stringResource(R.string.detail_project_missing_title),
                        body = stringResource(R.string.detail_project_missing_body),
                    )
                }
            }

            else -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                ) {
                    val tabs = listOf(
                        DecompilerTab.OVERVIEW to stringResource(R.string.decompiler_tab_overview),
                        DecompilerTab.CODE to stringResource(R.string.decompiler_tab_code),
                        DecompilerTab.RESOURCES to stringResource(R.string.decompiler_tab_resources),
                        DecompilerTab.MAPPINGS to stringResource(R.string.decompiler_tab_mappings),
                    )
                    PrimaryTabRow(selectedTabIndex = state.activeTab.ordinal) {
                        tabs.forEach { (tab, label) ->
                            Tab(
                                selected = state.activeTab == tab,
                                onClick = { viewModel.selectTab(tab) },
                                text = {
                                    Text(
                                        text = label,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                },
                                modifier = Modifier.testTag("decompiler_tab_${tab.name.lowercase()}"),
                            )
                        }
                    }

                    state.activeError?.let { err ->
                        Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) {
                            ErrorBanner(error = err, onDismiss = viewModel::dismissError)
                        }
                    }

                    when (state.activeTab) {
                        DecompilerTab.OVERVIEW -> DecompilerOverviewTab(
                            state = state,
                            onRun = { viewModel.startDecompilation(forceRerun = false) },
                            onForceRerun = { viewModel.startDecompilation(forceRerun = true) },
                            onCancel = viewModel::cancelDecompilation,
                            onOpenCodeTab = { viewModel.selectTab(DecompilerTab.CODE) },
                            modifier = Modifier.weight(1f),
                        )

                        DecompilerTab.CODE -> DecompilerCodeViewer(
                            state = state,
                            onSelectDexFilter = viewModel::selectDexFilter,
                            onSelectClass = { viewModel.selectClass(it) },
                            onSwitchFormat = viewModel::switchCodeFormat,
                            onJumpToMethod = viewModel::jumpToMethod,
                            onSearchQueryChange = viewModel::onSearchQueryChanged,
                            onStepSearch = viewModel::stepSearchMatch,
                            onCopyCode = { text ->
                                clipboard.setText(AnnotatedString(text))
                                scope.launch { snackbarHostState.showSnackbar(copiedCodeMsg) }
                            },
                            onCopyDescriptor = { desc ->
                                clipboard.setText(AnnotatedString(desc))
                                scope.launch { snackbarHostState.showSnackbar(copiedDescMsg) }
                            },
                            modifier = Modifier.weight(1f),
                        )

                        DecompilerTab.RESOURCES -> DecompilerResourcesPanel(
                            state = state,
                            onSelectFilter = viewModel::selectResourceFilter,
                            onOpenXmlPreview = viewModel::openXmlPreview,
                            onCloseXmlPreview = viewModel::closeXmlPreview,
                            modifier = Modifier.weight(1f),
                        )

                        DecompilerTab.MAPPINGS -> DecompilerMappingsPanel(
                            state = state,
                            onImportMappingUri = viewModel::importMappingFromUri,
                            onToggleMapping = viewModel::toggleMappingActive,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DecompilerOverviewTab(
    state: DecompilerUiState,
    onRun: () -> Unit,
    onForceRerun: () -> Unit,
    onCancel: () -> Unit,
    onOpenCodeTab: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val project = state.project ?: return
    val statusColors = LocalWorkstationStatusColors.current

    if (project.latestExtractionVersion <= 0) {
        Box(
            modifier = modifier
                .fillMaxSize()
                .padding(16.dp),
            contentAlignment = Alignment.Center,
        ) {
            EmptyState(
                icon = Icons.Filled.Code,
                title = stringResource(R.string.decompiler_no_extraction_title),
                body = stringResource(R.string.decompiler_no_extraction_body),
            )
        }
        return
    }

    val (statusFg, statusBg) = decompilationStatusColors(state.effectiveStatus)
    val latestJob = state.latestJob

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("decompiler_overview_list"),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "status_card") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, statusFg.copy(alpha = 0.5f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("decompiler_status_card"),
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
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Static Decompilation Pipeline",
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = "Extraction snapshot v${project.latestExtractionVersion} • Limit preset: ${state.securityPreset.name.lowercase().replaceFirstChar { it.uppercase() }}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        StatusChip(
                            label = state.effectiveStatus?.label ?: "Not Run",
                            contentColor = statusFg,
                            containerColor = statusBg,
                        )
                    }

                    if (latestJob != null && !state.isRunning) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (latestJob.status.isUsableOutput) {
                                val badgeLabel = if (latestJob.allClassesSucceeded) {
                                    stringResource(R.string.decompiler_all_succeeded_badge)
                                } else {
                                    stringResource(R.string.decompiler_partial_warning_badge)
                                }
                                val fg = if (latestJob.allClassesSucceeded) statusColors.ready else statusColors.caution
                                val bg = if (latestJob.allClassesSucceeded) statusColors.readyContainer else statusColors.cautionContainer
                                StatusChip(
                                    label = badgeLabel,
                                    contentColor = fg,
                                    containerColor = bg,
                                    modifier = Modifier.testTag("decompiler_completeness_badge"),
                                )
                            }
                            if (latestJob.loadedFromCache) {
                                StatusChip(
                                    label = stringResource(R.string.decompiler_cached_badge),
                                    contentColor = MaterialTheme.colorScheme.primary,
                                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                                    dotColor = null,
                                    modifier = Modifier.testTag("decompiler_cached_badge"),
                                )
                            }
                            latestJob.activeMappingName?.let { mapName ->
                                StatusChip(
                                    label = "Mapping: $mapName",
                                    contentColor = MaterialTheme.colorScheme.secondary,
                                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                    dotColor = null,
                                )
                            }
                        }

                        JobMetricsSummary(job = latestJob)
                    }

                    state.liveProgress?.let { progress ->
                        LiveDecompileProgressSection(
                            progress = progress,
                            onCancel = onCancel,
                        )
                    }

                    if (!state.isRunning) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = onRun,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("decompiler_run_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.PlayArrow,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(text = stringResource(R.string.decompiler_action_run))
                            }
                            if (latestJob != null) {
                                OutlinedButton(
                                    onClick = onForceRerun,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("decompiler_rerun_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.Refresh,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(text = stringResource(R.string.decompiler_action_rerun))
                                }
                            }
                        }

                        if (state.classes.isNotEmpty()) {
                            OutlinedButton(
                                onClick = onOpenCodeTab,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("decompiler_open_code_tab_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Code,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(text = "Inspect ${state.classes.size} Decompiled Class(es)")
                            }
                        }
                    }
                }
            }
        }

        if (state.dexUnits.isNotEmpty()) {
            item(key = "dex_units_card") {
                DexUnitsSummaryCard(dexUnits = state.dexUnits)
            }
        }

        if (latestJob != null && latestJob.diagnostics.isNotEmpty()) {
            item(key = "diagnostics_card") {
                DecompilerDiagnosticsCard(diagnostics = latestJob.diagnostics)
            }
        }

        state.providerInfo?.let { info ->
            item(key = "provider_card") {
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
                        SectionHeader(
                            title = "${info.displayName} v${info.engineVersion}",
                            icon = Icons.Filled.Memory,
                        )
                        Text(
                            text = "Provider ID: ${info.providerId} • License: ${info.licenseName}",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        state.providerCapabilities?.let { caps ->
                            Text(
                                text = "Supported DEX versions: ${caps.supportedDexVersions.joinToString(", ")}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            caps.knownLimitations.forEach { limit ->
                                Text(
                                    text = "• $limit",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun JobMetricsSummary(job: DecompilationJobRecord) {
    Text(
        text = "${job.totalDexCount} DEX • ${job.decompiledClassCount}/${job.totalClassCount} classes (${job.failedClassCount} failed) • ${job.totalMethodCount} methods • ${job.decodedResourceCount} resources (${job.unsupportedResourceCount} unknown) • ${job.elapsedMs} ms",
        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
        color = MaterialTheme.colorScheme.onSurface,
    )
}

@Composable
private fun LiveDecompileProgressSection(
    progress: DecompileProgress,
    onCancel: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("decompiler_live_progress"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = progress.stageLabel,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            progress.overallPercent?.let { pct ->
                Text(
                    text = "$pct%",
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
        val pct = progress.overallPercent
        if (pct != null) {
            LinearProgressIndicator(
                progress = { pct / 100f },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp),
            )
        } else {
            LinearProgressIndicator(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp),
            )
        }
        progress.dexProgress.forEach { dex ->
            Text(
                text = "${dex.dexFileName}: ${dex.processedClasses}/${dex.totalClasses} classes (${dex.status.label})",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        OutlinedButton(
            onClick = onCancel,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .testTag("decompiler_cancel_button"),
        ) {
            Icon(Icons.Filled.Cancel, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.size(6.dp))
            Text(text = stringResource(R.string.decompiler_action_cancel))
        }
    }
}

@Composable
private fun DexUnitsSummaryCard(dexUnits: List<DexUnitSummary>) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("decompiler_dex_summary_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SectionHeader(
                title = "DEX Units (${dexUnits.size})",
                icon = Icons.Filled.Code,
            )
            dexUnits.forEachIndexed { idx, unit ->
                if (idx > 0) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
                val (fg, bg) = decompilationStatusColors(unit.status)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "${unit.dexFileName} (DEX ${unit.dexVersion ?: "unknown"})",
                            style = MaterialTheme.typography.titleSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "${unit.decompiledClassCount}/${unit.classCount} classes • ${unit.methodCount} methods • ${formatByteSize(unit.byteSize)} • ${unit.warningCount} warn",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    StatusChip(
                        label = unit.status.label,
                        contentColor = fg,
                        containerColor = bg,
                    )
                }
            }
        }
    }
}

@Composable
private fun DecompilerDiagnosticsCard(diagnostics: List<DecompilerDiagnostic>) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, statusColors.caution.copy(alpha = 0.5f)),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("decompiler_diagnostics_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SectionHeader(
                title = "Decompiler Diagnostics (${diagnostics.size})",
                icon = Icons.Filled.WarningAmber,
            )
            diagnostics.take(30).forEach { diag ->
                val bg = when (diag.severity) {
                    DecompilerDiagnosticSeverity.ERROR -> MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.5f)
                    DecompilerDiagnosticSeverity.WARNING -> statusColors.cautionContainer.copy(alpha = 0.45f)
                    DecompilerDiagnosticSeverity.INFO -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)
                }
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = bg,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = "[${diag.severity.label}] ${diag.code} (${diag.stage})",
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = diag.message,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun decompilationStatusColors(status: DecompilationStatus?): Pair<Color, Color> {
    val statusColors = LocalWorkstationStatusColors.current
    return when (status) {
        DecompilationStatus.COMPLETED -> statusColors.ready to statusColors.readyContainer
        DecompilationStatus.PARTIALLY_COMPLETED -> statusColors.caution to statusColors.cautionContainer
        DecompilationStatus.RUNNING, DecompilationStatus.QUEUED ->
            MaterialTheme.colorScheme.primary to MaterialTheme.colorScheme.primaryContainer
        DecompilationStatus.CANCELLED ->
            MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surfaceVariant
        DecompilationStatus.FAILED ->
            MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
        null ->
            MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surfaceVariant
    }
}
