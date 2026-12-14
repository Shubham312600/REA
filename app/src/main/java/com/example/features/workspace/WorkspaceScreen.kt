package com.example.features.workspace

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Android
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.core.model.InspectorProject
import com.example.core.model.WorkspaceLayoutMode
import com.example.ui.components.FeatureUnavailableNotice
import com.example.ui.components.StatusChip
import com.example.ui.components.WorkspacePanel
import com.example.ui.components.formatByteSize
import com.example.ui.components.validationStatusBadgeColors
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun WorkspaceScreen(
    viewModel: WorkspaceViewModel,
    onNavigateToProjects: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenProjectDetail: (com.example.core.model.ProjectId) -> Unit = {},
    onOpenDecompiler: (com.example.core.model.ProjectId) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .testTag("workspace_screen"),
    ) {
        val isLandscapeSplit = maxWidth >= 600.dp || maxWidth > maxHeight

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            WorkspaceTopBar(
                state = state,
                isLandscape = isLandscapeSplit,
                onSwitchProject = onNavigateToProjects,
                onSelectPortraitMode = viewModel::setPortraitLayoutMode,
                onAdjustSplit = viewModel::adjustSplitRatio,
            )

            val selectedProject = state.selectedProject
            if (selectedProject == null) {
                CompactNoProjectBanner(
                    onChooseProject = onNavigateToProjects,
                )
            } else if (!isLandscapeSplit) {
                CompactSelectedProjectMetaBar(
                    project = selectedProject,
                    onOpenDetails = { onOpenProjectDetail(selectedProject.id) },
                )
            }

            if (isLandscapeSplit) {
                LandscapeWorkspaceBody(
                    state = state,
                    onSelectPreviewMode = viewModel::selectPreviewMode,
                    onAdjustSplit = viewModel::adjustSplitRatio,
                    onToggleExecution = viewModel::toggleExecutionExpanded,
                    onOpenDecompiler = onOpenDecompiler,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("workspace_landscape_layout"),
                )
            } else {
                PortraitWorkspaceBody(
                    state = state,
                    onSelectTab = viewModel::selectTab,
                    onSelectPreviewMode = viewModel::selectPreviewMode,
                    onToggleExecution = viewModel::toggleExecutionExpanded,
                    onOpenDecompiler = onOpenDecompiler,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("workspace_portrait_layout"),
                )
            }
        }
    }
}

@Composable
private fun CompactNoProjectBanner(
    onChooseProject: () -> Unit,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("workspace_no_project_empty_state"),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.FolderOpen,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(20.dp),
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.workspace_no_project_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = stringResource(R.string.workspace_no_project_body),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            TextButton(
                onClick = onChooseProject,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("workspace_choose_project_button"),
            ) {
                Text(text = stringResource(R.string.workspace_go_to_projects))
            }
        }
    }
}

@Composable
private fun CompactSelectedProjectMetaBar(
    project: InspectorProject,
    onOpenDetails: () -> Unit,
) {
    val (valFg, valBg) = validationStatusBadgeColors(project.validationStatus)
    val metaDetails = buildList {
        add(project.containerType.label)
        project.versionName?.let { ver ->
            add(if (project.versionCode != null) "v$ver (${project.versionCode})" else "v$ver")
        }
        if (project.minSdkVersion != null || project.targetSdkVersion != null) {
            add("SDK ${project.minSdkVersion ?: "?"}→${project.targetSdkVersion ?: "?"}")
        }
        if (project.dexCount > 0) add("${project.dexCount} DEX")
        if (project.splitCount > 0) add("${project.splitCount} splits")
        if (project.latestExtractionVersion > 0) add("Extracted v${project.latestExtractionVersion}")
        if (project.nativeAbis.isNotEmpty()) add(project.nativeAbis.joinToString(", "))
        add(formatByteSize(project.fileMetadata.byteSize))
    }.joinToString(" • ")

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("workspace_project_metadata_strip"),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = metaDetails,
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(modifier = Modifier.size(8.dp))
                StatusChip(
                    label = project.validationStatus.label,
                    contentColor = valFg,
                    containerColor = valBg,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                project.fileMetadata.sha256Hex?.takeIf { it.isNotBlank() }?.let { sha ->
                    Text(
                        text = "SHA-256: ${sha.take(20)}…",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } ?: Spacer(modifier = Modifier.weight(1f))
                TextButton(
                    onClick = onOpenDetails,
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("workspace_project_detail_button"),
                ) {
                    Text(text = stringResource(R.string.workspace_open_project_detail))
                }
            }
        }
    }
}

@Composable
private fun WorkspaceTopBar(
    state: WorkspaceUiState,
    isLandscape: Boolean,
    onSwitchProject: () -> Unit,
    onSelectPortraitMode: (WorkspaceLayoutMode) -> Unit,
    onAdjustSplit: (Float) -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (isLandscape) {
            // Single compact toolbar row in landscape to preserve vertical panel height
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.Android,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = state.selectedProject?.name ?: stringResource(R.string.workspace_header_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                StatusChip(
                    label = stringResource(R.string.workspace_not_running_badge),
                    contentColor = statusColors.ready,
                    containerColor = statusColors.readyContainer,
                    leadingIcon = Icons.Filled.Security,
                )
                SplitRatioControls(
                    splitRatio = state.splitRatio,
                    onAdjustSplit = onAdjustSplit,
                )
                if (state.selectedProject != null) {
                    TextButton(
                        onClick = onSwitchProject,
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("workspace_switch_project_button"),
                    ) {
                        Text(text = stringResource(R.string.workspace_change_project))
                    }
                }
            }
        } else {
            Column(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Android,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(20.dp),
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = state.selectedProject?.name ?: stringResource(R.string.workspace_header_title),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        state.selectedProject?.let { project ->
                            Text(
                                text = project.packageNameHint ?: project.fileMetadata.displayName,
                                style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    StatusChip(
                        label = stringResource(R.string.workspace_not_running_badge),
                        contentColor = statusColors.ready,
                        containerColor = statusColors.readyContainer,
                        leadingIcon = Icons.Filled.Security,
                    )
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val splitSelected = state.shouldUseSplitInPortrait()
                    FilterChip(
                        selected = !splitSelected,
                        onClick = { onSelectPortraitMode(WorkspaceLayoutMode.COMPACT_TABS) },
                        label = { Text(stringResource(R.string.workspace_layout_tabs)) },
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("workspace_mode_compact_tabs"),
                    )
                    FilterChip(
                        selected = splitSelected,
                        onClick = { onSelectPortraitMode(WorkspaceLayoutMode.SPLIT_PANELS) },
                        label = { Text(stringResource(R.string.workspace_layout_split)) },
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("workspace_mode_split_panels"),
                    )
                    if (splitSelected) {
                        SplitRatioControls(
                            splitRatio = state.splitRatio,
                            onAdjustSplit = onAdjustSplit,
                        )
                    }
                    if (state.selectedProject != null) {
                        FilledTonalButton(
                            onClick = onSwitchProject,
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("workspace_switch_project_button"),
                        ) {
                            Text(text = stringResource(R.string.workspace_change_project))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SplitRatioControls(
    splitRatio: Float,
    onAdjustSplit: (Float) -> Unit,
) {
    val percent = (splitRatio * 100).toInt()
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(
            onClick = { onAdjustSplit(-0.10f) },
            enabled = splitRatio > WorkspaceViewModel.MIN_SPLIT_RATIO + 0.01f,
            modifier = Modifier.testTag("workspace_split_decrease"),
        ) {
            Icon(
                imageVector = Icons.Filled.Remove,
                contentDescription = stringResource(R.string.workspace_split_narrow),
            )
        }
        Text(
            text = "$percent/${100 - percent}",
            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        IconButton(
            onClick = { onAdjustSplit(0.10f) },
            enabled = splitRatio < WorkspaceViewModel.MAX_SPLIT_RATIO - 0.01f,
            modifier = Modifier.testTag("workspace_split_increase"),
        ) {
            Icon(
                imageVector = Icons.Filled.Add,
                contentDescription = stringResource(R.string.workspace_split_widen),
            )
        }
    }
}

@Composable
private fun PortraitWorkspaceBody(
    state: WorkspaceUiState,
    onSelectTab: (WorkspaceTab) -> Unit,
    onSelectPreviewMode: (PreviewMode) -> Unit,
    onToggleExecution: () -> Unit,
    onOpenDecompiler: (com.example.core.model.ProjectId) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (!state.shouldUseSplitInPortrait()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val tabs = listOf(
                    WorkspaceTab.ACTUAL_PREVIEW to stringResource(R.string.workspace_tab_actual_preview),
                    WorkspaceTab.RECONSTRUCTED_PREVIEW to stringResource(R.string.workspace_tab_reconstructed_preview),
                    WorkspaceTab.CODE to stringResource(R.string.workspace_tab_code),
                    WorkspaceTab.EXECUTION to stringResource(R.string.workspace_tab_execution),
                )
                tabs.forEach { (tab, label) ->
                    FilterChip(
                        selected = state.activeTab == tab,
                        onClick = { onSelectTab(tab) },
                        label = { Text(text = label) },
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("workspace_tab_${tab.name.lowercase()}"),
                    )
                }
            }

            when (state.activeTab) {
                WorkspaceTab.ACTUAL_PREVIEW -> PreviewPanelCard(
                    previewMode = PreviewMode.ACTUAL,
                    onSelectPreviewMode = onSelectPreviewMode,
                )
                WorkspaceTab.RECONSTRUCTED_PREVIEW -> PreviewPanelCard(
                    previewMode = PreviewMode.RECONSTRUCTED,
                    onSelectPreviewMode = onSelectPreviewMode,
                )
                WorkspaceTab.CODE -> CodePanelCard(
                    state = state,
                    onOpenDecompiler = onOpenDecompiler,
                )
                WorkspaceTab.EXECUTION -> ExecutionPanelCard(
                    isExpanded = true,
                    collapsible = false,
                    onToggleExpand = {},
                )
            }
        } else {
            PreviewPanelCard(
                previewMode = state.previewMode,
                onSelectPreviewMode = onSelectPreviewMode,
                modifier = Modifier.heightIn(min = (150 + (state.splitRatio * 100)).dp),
            )
            CodePanelCard(
                state = state,
                onOpenDecompiler = onOpenDecompiler,
                modifier = Modifier.heightIn(min = (140 + ((1f - state.splitRatio) * 90)).dp),
            )
            ExecutionPanelCard(
                isExpanded = state.isExecutionExpanded,
                collapsible = true,
                onToggleExpand = onToggleExecution,
            )
        }
        Spacer(modifier = Modifier.height(8.dp))
    }
}

@Composable
private fun LandscapeWorkspaceBody(
    state: WorkspaceUiState,
    onSelectPreviewMode: (PreviewMode) -> Unit,
    onAdjustSplit: (Float) -> Unit,
    onToggleExecution: () -> Unit,
    onOpenDecompiler: (com.example.core.model.ProjectId) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(
                modifier = Modifier
                    .weight(state.splitRatio)
                    .fillMaxHeight()
                    .verticalScroll(rememberScrollState()),
            ) {
                PreviewPanelCard(
                    previewMode = state.previewMode,
                    onSelectPreviewMode = onSelectPreviewMode,
                )
            }

            Box(
                modifier = Modifier
                    .width(12.dp)
                    .fillMaxHeight()
                    .pointerInput(Unit) {
                        detectHorizontalDragGestures { _, dragAmount ->
                            onAdjustSplit(dragAmount / 800f)
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    modifier = Modifier
                        .width(4.dp)
                        .height(44.dp)
                        .background(
                            color = MaterialTheme.colorScheme.outline,
                            shape = MaterialTheme.shapes.small,
                        ),
                )
            }

            Box(
                modifier = Modifier
                    .weight(1f - state.splitRatio)
                    .fillMaxHeight()
                    .verticalScroll(rememberScrollState()),
            ) {
                CodePanelCard(
                    state = state,
                    onOpenDecompiler = onOpenDecompiler,
                )
            }
        }

        ExecutionPanelCard(
            isExpanded = state.isExecutionExpanded,
            collapsible = true,
            onToggleExpand = onToggleExecution,
        )
    }
}

@Composable
private fun PreviewPanelCard(
    previewMode: PreviewMode,
    onSelectPreviewMode: (PreviewMode) -> Unit,
    modifier: Modifier = Modifier,
) {
    WorkspacePanel(
        title = stringResource(R.string.workspace_panel_preview_title),
        icon = if (previewMode == PreviewMode.ACTUAL) Icons.Filled.PhoneAndroid else Icons.Filled.Layers,
        statusLabel = stringResource(R.string.workspace_not_implemented_badge),
        modifier = modifier.testTag("workspace_preview_panel"),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = previewMode == PreviewMode.ACTUAL,
                onClick = { onSelectPreviewMode(PreviewMode.ACTUAL) },
                label = { Text(stringResource(R.string.workspace_tab_actual_preview)) },
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .testTag("workspace_preview_mode_actual"),
            )
            FilterChip(
                selected = previewMode == PreviewMode.RECONSTRUCTED,
                onClick = { onSelectPreviewMode(PreviewMode.RECONSTRUCTED) },
                label = { Text(stringResource(R.string.workspace_tab_reconstructed_preview)) },
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .testTag("workspace_preview_mode_reconstructed"),
            )
        }

        val noticeTitle = if (previewMode == PreviewMode.ACTUAL) {
            stringResource(R.string.workspace_tab_actual_preview)
        } else {
            stringResource(R.string.workspace_tab_reconstructed_preview)
        }
        val noticeBody = if (previewMode == PreviewMode.ACTUAL) {
            stringResource(R.string.workspace_actual_preview_notice)
        } else {
            stringResource(R.string.workspace_reconstructed_preview_notice)
        }

        FeatureUnavailableNotice(
            title = noticeTitle,
            description = noticeBody,
            icon = if (previewMode == PreviewMode.ACTUAL) Icons.Filled.PhoneAndroid else Icons.Filled.Layers,
        )
    }
}

@Composable
private fun CodePanelCard(
    state: WorkspaceUiState,
    onOpenDecompiler: (com.example.core.model.ProjectId) -> Unit,
    modifier: Modifier = Modifier,
) {
    val selectedProject = state.selectedProject
    val job = state.latestDecompilationJob
    val badge = when {
        job != null -> job.status.label
        selectedProject != null -> stringResource(R.string.status_ready)
        else -> stringResource(R.string.workspace_not_implemented_badge)
    }

    WorkspacePanel(
        title = stringResource(R.string.workspace_panel_code_title),
        icon = Icons.Filled.Code,
        statusLabel = badge,
        modifier = modifier.testTag("workspace_code_panel"),
    ) {
        if (selectedProject == null) {
            FeatureUnavailableNotice(
                title = stringResource(R.string.workspace_panel_code_title),
                description = stringResource(R.string.workspace_code_not_run_notice),
                icon = Icons.Filled.Code,
            )
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (job != null) {
                    Text(
                        text = "Reconstructed / Decompiled (Not Original Source) • ${job.totalDexCount} DEX • ${job.decompiledClassCount}/${job.totalClassCount} classes • ${job.totalMethodCount} methods • ${job.decodedResourceCount} resources",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    if (state.decompiledClassesPreview.isNotEmpty()) {
                        state.decompiledClassesPreview.forEach { cls ->
                            Surface(
                                shape = MaterialTheme.shapes.small,
                                color = MaterialTheme.colorScheme.surfaceContainer,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = "${cls.effectiveDisplayName}  [${cls.dexFileName}]",
                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                )
                            }
                        }
                    }
                } else {
                    Text(
                        text = stringResource(R.string.workspace_code_not_run_notice),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                FilledTonalButton(
                    onClick = { onOpenDecompiler(selectedProject.id) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("workspace_open_decompiler_button"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Code,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.size(6.dp))
                    Text(text = stringResource(R.string.workspace_open_decompiler))
                }
            }
        }
    }
}

@Composable
private fun ExecutionPanelCard(
    isExpanded: Boolean,
    collapsible: Boolean,
    onToggleExpand: () -> Unit,
    modifier: Modifier = Modifier,
) {
    WorkspacePanel(
        title = stringResource(R.string.workspace_panel_execution_title),
        icon = Icons.Filled.Terminal,
        statusLabel = stringResource(R.string.workspace_not_implemented_badge),
        collapsible = collapsible,
        isExpanded = isExpanded,
        onToggleExpand = onToggleExpand,
        modifier = modifier.testTag("workspace_execution_panel"),
    ) {
        FeatureUnavailableNotice(
            title = stringResource(R.string.workspace_panel_execution_title),
            description = stringResource(R.string.workspace_execution_notice),
            icon = Icons.Filled.Terminal,
        )
    }
}
