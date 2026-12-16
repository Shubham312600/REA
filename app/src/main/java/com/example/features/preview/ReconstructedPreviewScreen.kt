package com.example.features.preview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ViewQuilt
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.VerticalDivider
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
import com.example.R
import com.example.ui.components.EmptyState
import com.example.ui.components.LoadingIndicator
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReconstructedPreviewScreen(
    viewModel: PreviewViewModel,
    onNavigateBack: () -> Unit,
    onOpenInExplorer: (documentId: String?) -> Unit,
    onOpenDecompiler: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val statusColors = LocalWorkstationStatusColors.current

    LaunchedEffect(state.transientNotice) {
        state.transientNotice?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeNotice()
        }
    }

    if (state.showActualPreviewComparisonDialog) {
        AlertDialog(
            onDismissRequest = { viewModel.setActualPreviewDialogVisible(false) },
            title = { Text(stringResource(R.string.preview_mode_comparison_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(R.string.preview_mode_reconstructed_explainer),
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Text(
                        text = stringResource(R.string.preview_mode_actual_explainer),
                        style = MaterialTheme.typography.bodySmall,
                        color = statusColors.caution,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = { viewModel.setActualPreviewDialogVisible(false) },
                    modifier = Modifier.testTag("preview_mode_dialog_close"),
                ) {
                    Text(stringResource(R.string.action_close))
                }
            },
            modifier = Modifier.testTag("preview_mode_comparison_dialog"),
        )
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .testTag("reconstructed_preview_screen"),
    ) {
        val isWide = maxWidth >= 600.dp

        if (!isWide && state.compactPane != PreviewCompactPane.CANVAS) {
            BackHandler {
                viewModel.selectCompactPane(PreviewCompactPane.CANVAS)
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
                                modifier = Modifier.testTag("preview_back_button"),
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
                                    text = state.selectedScreen?.displayTitle
                                        ?: stringResource(R.string.preview_screen_title),
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = state.project?.name ?: stringResource(R.string.preview_screen_title),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        },
                        actions = {
                            IconButton(
                                onClick = { viewModel.setActualPreviewDialogVisible(true) },
                                modifier = Modifier.testTag("preview_mode_info_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Info,
                                    contentDescription = stringResource(R.string.preview_cd_mode_info),
                                )
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                    )

                    // Persistent Mode Truthfulness Strip (distinct from Actual App Preview)
                    Surface(
                        color = statusColors.infoContainer,
                        border = BorderStroke(1.dp, statusColors.info.copy(alpha = 0.35f)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("preview_truthfulness_banner"),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Layers,
                                contentDescription = null,
                                tint = statusColors.info,
                                modifier = Modifier.size(16.dp),
                            )
                            Text(
                                text = stringResource(R.string.preview_truthfulness_banner_text),
                                style = MaterialTheme.typography.labelMedium,
                                color = statusColors.info,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            StatusChip(
                                label = state.deviceProfile.densityBucket.qualifierName,
                                contentColor = statusColors.info,
                                containerColor = MaterialTheme.colorScheme.surface,
                                dotColor = null,
                            )
                        }
                    }

                    if (state.isCompiling) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    }
                }
            },
            bottomBar = {
                if (!isWide && state.discoveredScreens.isNotEmpty()) {
                    NavigationBar(
                        modifier = Modifier
                            .navigationBarsPadding()
                            .testTag("preview_compact_bottom_bar"),
                    ) {
                        NavigationBarItem(
                            selected = state.compactPane == PreviewCompactPane.CANVAS,
                            onClick = { viewModel.selectCompactPane(PreviewCompactPane.CANVAS) },
                            icon = { Icon(Icons.Filled.PhoneAndroid, contentDescription = null) },
                            label = { Text("Preview", maxLines = 1) },
                            modifier = Modifier.testTag("preview_tab_canvas"),
                        )
                        NavigationBarItem(
                            selected = state.compactPane == PreviewCompactPane.SCREENS,
                            onClick = { viewModel.selectCompactPane(PreviewCompactPane.SCREENS) },
                            icon = { Icon(Icons.AutoMirrored.Filled.ViewQuilt, contentDescription = null) },
                            label = { Text("Screens", maxLines = 1) },
                            modifier = Modifier.testTag("preview_tab_screens"),
                        )
                        NavigationBarItem(
                            selected = state.compactPane == PreviewCompactPane.PROFILE,
                            onClick = { viewModel.selectCompactPane(PreviewCompactPane.PROFILE) },
                            icon = { Icon(Icons.Filled.Tune, contentDescription = null) },
                            label = { Text("Device", maxLines = 1) },
                            modifier = Modifier.testTag("preview_tab_profile"),
                        )
                        NavigationBarItem(
                            selected = state.compactPane == PreviewCompactPane.INSPECTOR,
                            onClick = { viewModel.selectCompactPane(PreviewCompactPane.INSPECTOR) },
                            icon = { Icon(Icons.Filled.Build, contentDescription = null) },
                            label = { Text("Inspect", maxLines = 1) },
                            modifier = Modifier.testTag("preview_tab_inspector"),
                        )
                        NavigationBarItem(
                            selected = state.compactPane == PreviewCompactPane.DIAGNOSTICS,
                            onClick = { viewModel.selectCompactPane(PreviewCompactPane.DIAGNOSTICS) },
                            icon = { Icon(Icons.Filled.WarningAmber, contentDescription = null) },
                            label = {
                                val count = state.bundle?.diagnostics?.size ?: 0
                                Text(if (count > 0) "Issues($count)" else "XML", maxLines = 1)
                            },
                            modifier = Modifier.testTag("preview_tab_diagnostics"),
                        )
                    }
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                when {
                    state.isLoading -> LoadingIndicator(
                        caption = stringResource(R.string.preview_loading_caption),
                        modifier = Modifier.fillMaxSize(),
                    )

                    state.discoveredScreens.isEmpty() -> PreviewNoLayoutsEmptyState(
                        hasExtraction = state.extractionReport != null,
                        onOpenDecompiler = onOpenDecompiler,
                        onOpenExplorer = { onOpenInExplorer(null) },
                    )

                    isWide -> WidePreviewBody(
                        state = state,
                        viewModel = viewModel,
                        onOpenInExplorer = onOpenInExplorer,
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("preview_wide_layout"),
                    )

                    else -> CompactPreviewBody(
                        state = state,
                        viewModel = viewModel,
                        onOpenInExplorer = onOpenInExplorer,
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("preview_compact_layout"),
                    )
                }
            }
        }
    }
}

@Composable
private fun PreviewNoLayoutsEmptyState(
    hasExtraction: Boolean,
    onOpenDecompiler: () -> Unit,
    onOpenExplorer: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(20.dp)
            .testTag("preview_empty_state"),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        EmptyState(
            icon = Icons.Filled.Layers,
            title = if (hasExtraction) {
                stringResource(R.string.preview_empty_layouts_title)
            } else {
                stringResource(R.string.preview_needs_extraction_title)
            },
            body = if (hasExtraction) {
                stringResource(R.string.preview_empty_layouts_body)
            } else {
                stringResource(R.string.preview_needs_extraction_body)
            },
        )
        Spacer(modifier = Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TextButton(
                onClick = onOpenDecompiler,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_empty_open_decompiler"),
            ) {
                Icon(Icons.Filled.Code, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text(stringResource(R.string.workspace_open_decompiler))
            }
            TextButton(
                onClick = onOpenExplorer,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_empty_open_explorer"),
            ) {
                Text(stringResource(R.string.explorer_open_action))
            }
        }
    }
}

@Composable
private fun CompactPreviewBody(
    state: PreviewUiState,
    viewModel: PreviewViewModel,
    onOpenInExplorer: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bundle = state.bundle
    Box(modifier = modifier.fillMaxSize()) {
        when (state.compactPane) {
            PreviewCompactPane.CANVAS -> {
                if (bundle == null) {
                    LoadingIndicator(
                        caption = stringResource(R.string.preview_compiling_layout),
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    Column(modifier = Modifier.fillMaxSize()) {
                        CompactCanvasControlStrip(
                            state = state,
                            onZoomOut = { viewModel.updateZoomScale(state.zoomScale - 0.25f) },
                            onZoomIn = { viewModel.updateZoomScale(state.zoomScale + 0.25f) },
                            onOpenInspector = { viewModel.selectCompactPane(PreviewCompactPane.INSPECTOR) },
                        )
                        ReconstructedPreviewCanvas(
                            bundle = bundle,
                            profile = state.deviceProfile,
                            zoomScale = state.zoomScale,
                            selectedNodeId = state.selectedNodeId,
                            showHierarchyBounds = state.showHierarchyBounds,
                            onSelectNode = { nodeId -> viewModel.selectNode(nodeId, openInspectorOnCompact = false) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }

            PreviewCompactPane.SCREENS -> ScreenPickerPanel(
                screens = state.discoveredScreens,
                selectedScreenId = state.selectedScreen?.screenId,
                onSelectScreen = viewModel::selectScreen,
                modifier = Modifier.fillMaxSize(),
            )

            PreviewCompactPane.PROFILE -> DeviceProfileControlsPanel(
                profile = state.deviceProfile,
                availableLocales = bundle?.availableLocales ?: listOf("default"),
                showHierarchyBounds = state.showHierarchyBounds,
                zoomScale = state.zoomScale,
                onUpdateProfile = viewModel::updateDeviceProfile,
                onToggleHierarchyBounds = viewModel::setShowHierarchyBounds,
                onUpdateZoom = viewModel::updateZoomScale,
                modifier = Modifier.fillMaxSize(),
            )

            PreviewCompactPane.INSPECTOR -> ElementInspectorPanel(
                bundle = bundle,
                selectedNode = state.selectedNode,
                onSelectNode = { nodeId -> viewModel.selectNode(nodeId) },
                onOpenInExplorer = { docId -> onOpenInExplorer(docId) },
                onNavigateInferredScreen = viewModel::selectScreenById,
                modifier = Modifier.fillMaxSize(),
            )

            PreviewCompactPane.DIAGNOSTICS -> DiagnosticsAndXmlPanel(
                bundle = bundle,
                showRawXml = state.showRawXmlInDiagnostics,
                onToggleRawXml = viewModel::toggleRawXmlInDiagnostics,
                onSelectDiagnosticNode = { nodeId -> viewModel.selectNode(nodeId, openInspectorOnCompact = true) },
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

@Composable
private fun CompactCanvasControlStrip(
    state: PreviewUiState,
    onZoomOut: () -> Unit,
    onZoomIn: () -> Unit,
    onOpenInspector: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = state.selectedNode?.let { "<${it.xmlTag.substringAfterLast('.')}>" } ?: "Tap node",
                style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            TextButton(
                onClick = onZoomOut,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_canvas_zoom_out"),
            ) { Text("-") }
            Text(
                text = "${(state.zoomScale * 100).toInt()}%",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
            )
            TextButton(
                onClick = onZoomIn,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_canvas_zoom_in"),
            ) { Text("+") }
            TextButton(
                onClick = onOpenInspector,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_canvas_open_inspector"),
            ) { Text("Inspect") }
        }
    }
}

@Composable
private fun WidePreviewBody(
    state: PreviewUiState,
    viewModel: PreviewViewModel,
    onOpenInExplorer: (String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bundle = state.bundle
    Row(modifier = modifier.fillMaxSize()) {
        // Left Rail: Screen Discovery & Device Profile
        Column(
            modifier = Modifier
                .weight(0.27f)
                .fillMaxHeight(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip(
                    selected = state.wideLeftTab == PreviewWideLeftTab.SCREENS,
                    onClick = { viewModel.selectWideLeftTab(PreviewWideLeftTab.SCREENS) },
                    label = { Text("Screens (${state.discoveredScreens.size})") },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("preview_wide_left_screens"),
                )
                FilterChip(
                    selected = state.wideLeftTab == PreviewWideLeftTab.PROFILE,
                    onClick = { viewModel.selectWideLeftTab(PreviewWideLeftTab.PROFILE) },
                    label = { Text("Profile") },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("preview_wide_left_profile"),
                )
            }
            Box(modifier = Modifier.weight(1f)) {
                when (state.wideLeftTab) {
                    PreviewWideLeftTab.SCREENS -> ScreenPickerPanel(
                        screens = state.discoveredScreens,
                        selectedScreenId = state.selectedScreen?.screenId,
                        onSelectScreen = viewModel::selectScreen,
                    )
                    PreviewWideLeftTab.PROFILE -> DeviceProfileControlsPanel(
                        profile = state.deviceProfile,
                        availableLocales = bundle?.availableLocales ?: listOf("default"),
                        showHierarchyBounds = state.showHierarchyBounds,
                        zoomScale = state.zoomScale,
                        onUpdateProfile = viewModel::updateDeviceProfile,
                        onToggleHierarchyBounds = viewModel::setShowHierarchyBounds,
                        onUpdateZoom = viewModel::updateZoomScale,
                    )
                }
            }
        }

        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // Center Blueprint Canvas
        Box(
            modifier = Modifier
                .weight(0.43f)
                .fillMaxHeight(),
        ) {
            if (bundle == null) {
                LoadingIndicator(
                    caption = stringResource(R.string.preview_compiling_layout),
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                ReconstructedPreviewCanvas(
                    bundle = bundle,
                    profile = state.deviceProfile,
                    zoomScale = state.zoomScale,
                    selectedNodeId = state.selectedNodeId,
                    showHierarchyBounds = state.showHierarchyBounds,
                    onSelectNode = { nodeId -> viewModel.selectNode(nodeId) },
                )
            }
        }

        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // Right Pane: Element Inspector & Diagnostics/Raw XML
        Column(
            modifier = Modifier
                .weight(0.30f)
                .fillMaxHeight(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip(
                    selected = state.wideRightTab == PreviewWideRightTab.INSPECTOR,
                    onClick = { viewModel.selectWideRightTab(PreviewWideRightTab.INSPECTOR) },
                    label = { Text("Inspector") },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("preview_wide_right_inspector"),
                )
                FilterChip(
                    selected = state.wideRightTab == PreviewWideRightTab.DIAGNOSTICS,
                    onClick = { viewModel.selectWideRightTab(PreviewWideRightTab.DIAGNOSTICS) },
                    label = { Text("Issues/XML") },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("preview_wide_right_diagnostics"),
                )
            }
            Box(modifier = Modifier.weight(1f)) {
                when (state.wideRightTab) {
                    PreviewWideRightTab.INSPECTOR -> ElementInspectorPanel(
                        bundle = bundle,
                        selectedNode = state.selectedNode,
                        onSelectNode = { nodeId -> viewModel.selectNode(nodeId) },
                        onOpenInExplorer = { docId -> onOpenInExplorer(docId) },
                        onNavigateInferredScreen = viewModel::selectScreenById,
                    )
                    PreviewWideRightTab.DIAGNOSTICS -> DiagnosticsAndXmlPanel(
                        bundle = bundle,
                        showRawXml = state.showRawXmlInDiagnostics,
                        onToggleRawXml = viewModel::toggleRawXmlInDiagnostics,
                        onSelectDiagnosticNode = { nodeId -> viewModel.selectNode(nodeId) },
                    )
                }
            }
        }
    }
}
