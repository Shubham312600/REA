package com.example.features.projectdetail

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
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.FolderZip
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Launch
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Sensors
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractionProgress
import com.example.extraction.ExtractionReport
import com.example.extraction.ExtractionWarning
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
fun ProjectDetailScreen(
    viewModel: ProjectDetailViewModel,
    onNavigateBack: () -> Unit,
    onNavigateToWorkspace: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenDecompiler: () -> Unit = {},
    onOpenExplorer: () -> Unit = {},
    onOpenPreview: () -> Unit = {},
    onOpenActualPreview: () -> Unit = {},
    onOpenRuntimeMonitor: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    @Suppress("DEPRECATION")
    val clipboardManager = LocalClipboardManager.current
    val copiedShaMsg = stringResource(R.string.import_sha_copied)

    LaunchedEffect(state.statusMessage) {
        state.statusMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeStatusMessage()
        }
    }

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .testTag("project_detail_screen"),
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = if (state.isArtifactBrowserOpen) {
                                stringResource(R.string.detail_browser_title)
                            } else {
                                state.project?.name ?: stringResource(R.string.detail_header_fallback)
                            },
                            style = MaterialTheme.typography.titleLarge,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        state.project?.let { project ->
                            Text(
                                text = project.packageNameHint ?: project.fileMetadata.displayName,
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
                            if (state.isArtifactBrowserOpen) {
                                viewModel.closeArtifactBrowser()
                            } else {
                                viewModel.cancelExtraction()
                                onNavigateBack()
                            }
                        },
                        modifier = Modifier.testTag("project_detail_back_button"),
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
                        icon = Icons.Filled.FolderOpen,
                        title = stringResource(R.string.detail_project_missing_title),
                        body = stringResource(R.string.detail_project_missing_body),
                    )
                }
            }

            state.isArtifactBrowserOpen -> {
                ArtifactBrowserView(
                    state = state,
                    onSelectCategory = viewModel::selectCategoryFilter,
                    onSearchQueryChange = viewModel::onArtifactSearchChanged,
                    onCopySha256 = { sha ->
                        clipboardManager.setText(AnnotatedString(sha))
                        scope.launch { snackbarHostState.showSnackbar(copiedShaMsg) }
                    },
                    onBackToSummary = viewModel::closeArtifactBrowser,
                    modifier = Modifier.padding(innerPadding),
                )
            }

            else -> {
                ProjectDetailSummaryContent(
                    state = state,
                    onStartOrRetryExtraction = viewModel::startExtraction,
                    onCancelExtraction = viewModel::cancelExtraction,
                    onOpenArtifacts = viewModel::openArtifactBrowser,
                    onVerifyIntegrity = viewModel::verifyIntegrity,
                    onOpenWorkspace = { viewModel.openInWorkspace(onNavigateToWorkspace) },
                    onOpenDecompiler = onOpenDecompiler,
                    onOpenExplorer = onOpenExplorer,
                    onOpenPreview = onOpenPreview,
                    onOpenActualPreview = onOpenActualPreview,
                    onOpenRuntimeMonitor = onOpenRuntimeMonitor,
                    onDismissError = viewModel::dismissError,
                    modifier = Modifier.padding(innerPadding),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProjectDetailSummaryContent(
    state: ProjectDetailUiState,
    onStartOrRetryExtraction: () -> Unit,
    onCancelExtraction: () -> Unit,
    onOpenArtifacts: (ArtifactCategoryFilter) -> Unit,
    onVerifyIntegrity: () -> Unit,
    onOpenWorkspace: () -> Unit,
    onOpenDecompiler: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenPreview: () -> Unit,
    onOpenActualPreview: () -> Unit,
    onOpenRuntimeMonitor: () -> Unit,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val project = state.project ?: return
    val report = state.latestReport
    val statusColors = LocalWorkstationStatusColors.current
    val (statusFg, statusBg) = extractionStatusBadgeColors(state.effectiveStatus)

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("project_detail_summary"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        state.activeError?.let { error ->
            item(key = "extraction_error") {
                ErrorBanner(error = error, onDismiss = onDismissError)
            }
        }

        item(key = "extraction_status_card") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, statusFg.copy(alpha = 0.45f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("detail_extraction_status_card"),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = stringResource(R.string.detail_extraction_engine_title),
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = if (project.latestExtractionVersion > 0) {
                                    "Active snapshot: v${project.latestExtractionVersion} • ${state.artifacts.size} indexed artifact(s)"
                                } else {
                                    stringResource(R.string.detail_not_extracted_subtitle)
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        StatusChip(
                            label = state.effectiveStatus?.label ?: stringResource(R.string.detail_status_not_extracted),
                            contentColor = statusFg,
                            containerColor = statusBg,
                        )
                    }

                    state.activeProgress?.let { progress ->
                        ExtractionProgressSection(
                            progress = progress,
                            onCancel = onCancelExtraction,
                        )
                    }

                    if (report?.errorMessage != null && !state.isExtracting) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.55f),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = "${report.errorDiagnosticId ?: "ERR"}: ${report.errorMessage}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(10.dp),
                            )
                        }
                    }

                    if (!state.isExtracting) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = onStartOrRetryExtraction,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("detail_extract_action_button"),
                            ) {
                                Icon(
                                    imageVector = if (project.latestExtractionVersion > 0 || report != null) {
                                        Icons.Filled.Refresh
                                    } else {
                                        Icons.Filled.PlayArrow
                                    },
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(
                                    text = if (project.latestExtractionVersion > 0 || report != null) {
                                        stringResource(R.string.detail_action_retry_extract)
                                    } else {
                                        stringResource(R.string.detail_action_extract_now)
                                    },
                                )
                            }

                            if (state.artifacts.isNotEmpty()) {
                                FilledTonalButton(
                                    onClick = { onOpenArtifacts(ArtifactCategoryFilter.ALL) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_artifacts_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.FolderOpen,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(text = stringResource(R.string.detail_action_open_artifacts))
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedButton(
                                onClick = onOpenWorkspace,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("detail_open_workspace_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Launch,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(text = stringResource(R.string.import_action_open_workspace))
                            }
                            if (state.artifacts.isNotEmpty()) {
                                OutlinedButton(
                                    onClick = onVerifyIntegrity,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_verify_integrity_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.VerifiedUser,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(text = stringResource(R.string.detail_action_verify_files))
                                }
                            }
                        }

                        if (project.latestExtractionVersion > 0) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilledTonalButton(
                                    onClick = onOpenDecompiler,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_decompiler_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.Code,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(
                                        text = stringResource(R.string.decompiler_open_action),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                FilledTonalButton(
                                    onClick = onOpenExplorer,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_explorer_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.FolderOpen,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(
                                        text = stringResource(R.string.explorer_open_action),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilledTonalButton(
                                    onClick = onOpenPreview,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_preview_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.Layers,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(
                                        text = stringResource(R.string.preview_open_action),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                FilledTonalButton(
                                    onClick = onOpenActualPreview,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_actual_preview_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.PhoneAndroid,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(
                                        text = stringResource(R.string.actual_preview_open_action),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            FilledTonalButton(
                                onClick = onOpenRuntimeMonitor,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("detail_open_runtime_monitor_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Sensors,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(
                                    text = stringResource(R.string.runtime_monitor_open_action),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        } else {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FilledTonalButton(
                                    onClick = onOpenActualPreview,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_actual_preview_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.PhoneAndroid,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(
                                        text = stringResource(R.string.actual_preview_open_action),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                FilledTonalButton(
                                    onClick = onOpenRuntimeMonitor,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                        .testTag("detail_open_runtime_monitor_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.Sensors,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(modifier = Modifier.size(6.dp))
                                    Text(
                                        text = stringResource(R.string.runtime_monitor_open_action),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }

                    state.integrityReport?.let { integrity ->
                        val fg = if (integrity.isHealthy) statusColors.ready else MaterialTheme.colorScheme.error
                        val bg = if (integrity.isHealthy) statusColors.readyContainer else MaterialTheme.colorScheme.errorContainer
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = bg.copy(alpha = 0.55f),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("detail_integrity_banner"),
                        ) {
                            Text(
                                text = if (integrity.isHealthy) {
                                    "Integrity OK (v${integrity.extractionVersion}): ${integrity.verifiedFiles}/${integrity.totalRegistered} files verified on disk."
                                } else {
                                    "Integrity issue: ${integrity.missingPaths.size} missing, ${integrity.mismatchedPaths.size} mismatched."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = fg,
                                modifier = Modifier.padding(10.dp),
                            )
                        }
                    }
                }
            }
        }

        if (report != null && state.artifacts.isNotEmpty()) {
            item(key = "categories_section") {
                ExtractionCategoryBreakdownCard(
                    report = report,
                    state = state,
                    onCategoryClick = onOpenArtifacts,
                )
            }
        }

        state.decodedManifest?.let { manifest ->
            item(key = "decoded_manifest_card") {
                DecodedManifestSummaryCard(manifest = manifest)
            }
        }

        if (report != null && report.warnings.isNotEmpty()) {
            item(key = "warnings_card") {
                ExtractionWarningsCard(warnings = report.warnings)
            }
        }
    }
}

@Composable
private fun ExtractionProgressSection(
    progress: ExtractionProgress,
    onCancel: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("detail_extraction_progress"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = progress.phaseDetail,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            progress.progressPercent?.let { pct ->
                Text(
                    text = "$pct%",
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }

        val pct = progress.progressPercent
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

        if (progress.processedEntries > 0 || progress.processedBytes > 0L) {
            Text(
                text = "${progress.processedEntries} entries • ${formatByteSize(progress.processedBytes)} extracted",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        OutlinedButton(
            onClick = onCancel,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .testTag("detail_cancel_extraction_button"),
        ) {
            Icon(Icons.Filled.Cancel, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.size(6.dp))
            Text(text = stringResource(R.string.detail_action_cancel_extract))
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ExtractionCategoryBreakdownCard(
    report: ExtractionReport,
    state: ProjectDetailUiState,
    onCategoryClick: (ArtifactCategoryFilter) -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val manifestCount = state.artifacts.count { it.category == ExtractedArtifactCategory.MANIFEST }
    val otherTotalCount = report.otherEntryCount + report.unknownEntryCount
    val otherTotalBytes = state.artifacts
        .filter {
            it.category == ExtractedArtifactCategory.OTHER_KNOWN ||
                it.category == ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED
        }
        .sumOf { it.byteSize }

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("detail_categories_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.detail_categories_title),
                icon = Icons.Filled.Inventory2,
            )

            CategoryBrowseRow(
                icon = Icons.Filled.Description,
                title = "Manifest",
                subtitle = "Status: ${report.manifestDecodeStatus.label} • $manifestCount file(s)",
                testTag = "detail_category_manifest",
                onClick = { onCategoryClick(ArtifactCategoryFilter.MANIFEST) },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            CategoryBrowseRow(
                icon = Icons.Filled.Code,
                title = "DEX Files",
                subtitle = "${report.dexCount} DEX file(s) • ${formatByteSize(report.dexTotalBytes)}",
                testTag = "detail_category_dex",
                onClick = { onCategoryClick(ArtifactCategoryFilter.DEX) },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            CategoryBrowseRow(
                icon = Icons.Filled.Image,
                title = "Resources",
                subtitle = "${report.resourceCount} file(s) • ${formatByteSize(report.resourceTotalBytes)}",
                testTag = "detail_category_resources",
                onClick = { onCategoryClick(ArtifactCategoryFilter.RESOURCES) },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            CategoryBrowseRow(
                icon = Icons.Filled.FolderZip,
                title = "Assets",
                subtitle = "${report.assetCount} file(s) • ${formatByteSize(report.assetTotalBytes)}",
                testTag = "detail_category_assets",
                onClick = { onCategoryClick(ArtifactCategoryFilter.ASSETS) },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            CategoryBrowseRow(
                icon = Icons.Filled.Memory,
                title = "Native Libraries",
                subtitle = "${report.nativeLibCount} library file(s) • ${formatByteSize(report.nativeLibTotalBytes)}",
                testTag = "detail_category_native",
                onClick = { onCategoryClick(ArtifactCategoryFilter.NATIVE) },
            )

            if (report.nativeAbis.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(start = 34.dp, bottom = 4.dp),
                ) {
                    report.nativeAbis.forEach { abi ->
                        val isUnknown = abi in report.unknownNativeAbis
                        StatusChip(
                            label = if (isUnknown) "$abi (unknown ABI)" else abi,
                            contentColor = if (isUnknown) statusColors.caution else MaterialTheme.colorScheme.onSecondaryContainer,
                            containerColor = if (isUnknown) statusColors.cautionContainer else MaterialTheme.colorScheme.secondaryContainer,
                            dotColor = null,
                        )
                    }
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            CategoryBrowseRow(
                icon = Icons.Filled.Inventory2,
                title = "Other & Unknown Entries",
                subtitle = "$otherTotalCount file(s) (${report.unknownEntryCount} unknown) • ${formatByteSize(otherTotalBytes)}",
                testTag = "detail_category_other",
                onClick = { onCategoryClick(ArtifactCategoryFilter.OTHER) },
            )
        }
    }
}

@Composable
private fun CategoryBrowseRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    testTag: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .testTag(testTag),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 8.dp, horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(22.dp),
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Icon(
                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ExtractionWarningsCard(
    warnings: List<ExtractionWarning>,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, statusColors.caution.copy(alpha = 0.5f)),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("detail_warnings_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.detail_warnings_title, warnings.size),
                icon = Icons.Filled.WarningAmber,
            )
            warnings.forEach { warning ->
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = statusColors.cautionContainer.copy(alpha = 0.4f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = warning.title,
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = warning.detail,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}
