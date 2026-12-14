package com.example.features.projects

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FolderSpecial
import androidx.compose.material.icons.filled.GridView
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material.icons.filled.ViewAgenda
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectSortOrder
import com.example.core.security.SecurityLimits
import com.example.ui.components.ConfirmActionDialog
import com.example.ui.components.EmptyState
import com.example.ui.components.ErrorBanner
import com.example.ui.components.FeatureUnavailableDialog
import com.example.ui.components.LoadingIndicator
import com.example.ui.components.ProjectCard
import com.example.ui.components.SearchBar
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun ProjectsScreen(
    viewModel: ProjectsViewModel,
    onNavigateToImport: () -> Unit,
    onNavigateToWorkspace: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenProjectDetail: (com.example.core.model.ProjectId) -> Unit = {},
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }

    when (val state = uiState) {
        ProjectsUiState.Loading -> {
            Box(
                modifier = modifier
                    .fillMaxSize()
                    .testTag("projects_loading"),
                contentAlignment = Alignment.Center,
            ) {
                LoadingIndicator()
            }
        }

        is ProjectsUiState.Content -> {
            LaunchedEffect(state.statusMessage) {
                state.statusMessage?.let { message ->
                    snackbarHostState.showSnackbar(message)
                    viewModel.consumeStatusMessage()
                }
            }

            ProjectsDialogs(
                dialogState = state.dialogState,
                onDismiss = viewModel::dismissDialog,
                onUpdateRenameDraft = viewModel::updateRenameDraft,
                onConfirmRename = viewModel::confirmRename,
                onConfirmRemove = viewModel::confirmRemoveFromList,
                onConfirmDeleteWorking = viewModel::confirmDeleteWorkingData,
            )

            Scaffold(
                modifier = modifier.fillMaxSize(),
                containerColor = MaterialTheme.colorScheme.background,
                snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
            ) { innerPadding ->
                ProjectsContent(
                    state = state,
                    onSearchChange = viewModel::onSearchQueryChanged,
                    onSortSelected = viewModel::onSortOrderSelected,
                    onToggleGridMode = viewModel::onToggleGridMode,
                    onImportClick = onNavigateToImport,
                    onOpenProject = { project ->
                        viewModel.onOpenProject(project.id, onNavigateToWorkspace)
                    },
                    onOpenProjectDetails = { project ->
                        onOpenProjectDetail(project.id)
                    },
                    onRenameProject = viewModel::requestRename,
                    onRemoveFromList = viewModel::requestRemoveFromList,
                    onDeleteWorkingData = viewModel::requestDeleteWorkingData,
                    onDismissError = viewModel::dismissError,
                    modifier = Modifier.padding(innerPadding),
                )
            }
        }
    }
}

@Composable
private fun ProjectsDialogs(
    dialogState: ProjectDialogState,
    onDismiss: () -> Unit,
    onUpdateRenameDraft: (String) -> Unit,
    onConfirmRename: () -> Unit,
    onConfirmRemove: (com.example.core.model.ProjectId) -> Unit,
    onConfirmDeleteWorking: (com.example.core.model.ProjectId) -> Unit,
) {
    when (dialogState) {
        ProjectDialogState.None -> Unit
        ProjectDialogState.ImportUnavailable -> {
            FeatureUnavailableDialog(
                title = stringResource(R.string.home_import_unavailable_title),
                body = stringResource(R.string.home_import_unavailable_body),
                onDismiss = onDismiss,
                testTag = "projects_import_unavailable_dialog",
            )
        }

        is ProjectDialogState.Rename -> {
            AlertDialog(
                onDismissRequest = onDismiss,
                title = { Text(text = stringResource(R.string.projects_rename_dialog_title)) },
                text = {
                    OutlinedTextField(
                        value = dialogState.draftName,
                        onValueChange = onUpdateRenameDraft,
                        singleLine = true,
                        label = { Text(stringResource(R.string.projects_rename_label)) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("projects_rename_input"),
                    )
                },
                confirmButton = {
                    TextButton(
                        onClick = onConfirmRename,
                        enabled = dialogState.draftName.isNotBlank(),
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("projects_rename_save_button"),
                    ) {
                        Text(text = stringResource(R.string.action_save))
                    }
                },
                dismissButton = {
                    TextButton(onClick = onDismiss) {
                        Text(text = stringResource(R.string.action_cancel))
                    }
                },
            )
        }

        is ProjectDialogState.ConfirmRemoveFromList -> {
            ConfirmActionDialog(
                title = stringResource(R.string.projects_remove_confirm_title),
                body = "${dialogState.project.name}\n\n${stringResource(R.string.projects_remove_confirm_body)}",
                confirmLabel = stringResource(R.string.projects_action_remove_list),
                onConfirm = { onConfirmRemove(dialogState.project.id) },
                onDismiss = onDismiss,
                confirmTestTag = "projects_confirm_remove_button",
            )
        }

        is ProjectDialogState.ConfirmDeleteWorkingData -> {
            ConfirmActionDialog(
                title = stringResource(R.string.projects_delete_working_confirm_title),
                body = "${dialogState.project.name}\n\n${stringResource(R.string.projects_delete_working_confirm_body)}",
                confirmLabel = stringResource(R.string.projects_action_delete_working),
                onConfirm = { onConfirmDeleteWorking(dialogState.project.id) },
                onDismiss = onDismiss,
                confirmTestTag = "projects_confirm_delete_working_button",
            )
        }
    }
}

@Composable
private fun ProjectsContent(
    state: ProjectsUiState.Content,
    onSearchChange: (String) -> Unit,
    onSortSelected: (ProjectSortOrder) -> Unit,
    onToggleGridMode: () -> Unit,
    onImportClick: () -> Unit,
    onOpenProject: (InspectorProject) -> Unit,
    onOpenProjectDetails: (InspectorProject) -> Unit,
    onRenameProject: (InspectorProject) -> Unit,
    onRemoveFromList: (InspectorProject) -> Unit,
    onDeleteWorkingData: (InspectorProject) -> Unit,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (state.isGridMode && state.visibleProjects.isNotEmpty()) {
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 164.dp),
            modifier = modifier
                .fillMaxSize()
                .testTag("projects_screen"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "header_controls", span = { GridItemSpan(maxLineSpan) }) {
                ProjectsHeaderAndControls(
                    state = state,
                    onSearchChange = onSearchChange,
                    onSortSelected = onSortSelected,
                    onToggleGridMode = onToggleGridMode,
                    onImportClick = onImportClick,
                    onDismissError = onDismissError,
                )
            }
            items(items = state.visibleProjects, key = { it.id.value }) { project ->
                ProjectCard(
                    project = project,
                    onOpen = { onOpenProject(project) },
                    onOpenDetails = { onOpenProjectDetails(project) },
                    onRename = { onRenameProject(project) },
                    onRemoveFromList = { onRemoveFromList(project) },
                    onDeleteWorkingData = { onDeleteWorkingData(project) },
                    compactGridMode = true,
                )
            }
        }
    } else {
        LazyColumn(
            modifier = modifier
                .fillMaxSize()
                .testTag("projects_screen"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "header_controls") {
                ProjectsHeaderAndControls(
                    state = state,
                    onSearchChange = onSearchChange,
                    onSortSelected = onSortSelected,
                    onToggleGridMode = onToggleGridMode,
                    onImportClick = onImportClick,
                    onDismissError = onDismissError,
                )
            }

            if (state.allProjectCount == 0) {
                item(key = "projects_empty_state") {
                    EmptyState(
                        icon = Icons.Filled.FolderSpecial,
                        title = stringResource(R.string.projects_empty_title),
                        body = stringResource(R.string.projects_empty_body),
                        modifier = Modifier.testTag("projects_empty_state"),
                        action = {
                            Button(
                                onClick = onImportClick,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("projects_import_apk_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.UploadFile,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(modifier = Modifier.size(8.dp))
                                Text(text = stringResource(R.string.home_import_primary_action))
                            }
                        },
                    )
                }
            } else if (state.visibleProjects.isEmpty()) {
                item(key = "projects_search_empty") {
                    EmptyState(
                        icon = Icons.Filled.SearchOff,
                        title = stringResource(R.string.projects_search_empty_title),
                        body = stringResource(R.string.projects_search_empty_body),
                        modifier = Modifier.testTag("projects_search_empty_state"),
                    )
                }
            } else {
                items(items = state.visibleProjects, key = { it.id.value }) { project ->
                    ProjectCard(
                        project = project,
                        onOpen = { onOpenProject(project) },
                        onOpenDetails = { onOpenProjectDetails(project) },
                        onRename = { onRenameProject(project) },
                        onRemoveFromList = { onRemoveFromList(project) },
                        onDeleteWorkingData = { onDeleteWorkingData(project) },
                        compactGridMode = false,
                    )
                }
            }
        }
    }
}

@Composable
private fun ProjectsHeaderAndControls(
    state: ProjectsUiState.Content,
    onSearchChange: (String) -> Unit,
    onSortSelected: (ProjectSortOrder) -> Unit,
    onToggleGridMode: () -> Unit,
    onImportClick: () -> Unit,
    onDismissError: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.projects_header_title),
                    style = MaterialTheme.typography.headlineMedium,
                    color = MaterialTheme.colorScheme.onBackground,
                )
                Text(
                    text = stringResource(R.string.projects_header_subtitle),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (state.allProjectCount > 0) {
                Button(
                    onClick = onImportClick,
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("projects_header_import_button"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.UploadFile,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(modifier = Modifier.size(6.dp))
                    Text(text = stringResource(R.string.home_import_primary_action))
                }
            }
        }

        state.activeError?.let { error ->
            ErrorBanner(error = error, onDismiss = onDismissError)
        }

        SearchBar(
            query = state.searchQuery,
            onQueryChange = onSearchChange,
            placeholder = stringResource(R.string.projects_search_placeholder),
            testTag = "projects_search_bar",
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val sorts = listOf(
                ProjectSortOrder.RECENTLY_ADDED to stringResource(R.string.projects_sort_recent),
                ProjectSortOrder.NAME to stringResource(R.string.projects_sort_name),
                ProjectSortOrder.SIZE to stringResource(R.string.projects_sort_size),
            )
            sorts.forEach { (order, label) ->
                FilterChip(
                    selected = state.sortOrder == order,
                    onClick = { onSortSelected(order) },
                    label = { Text(text = label) },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("projects_sort_${order.name.lowercase()}"),
                )
            }

            FilledTonalIconButton(
                onClick = onToggleGridMode,
                modifier = Modifier
                    .size(48.dp)
                    .testTag("projects_layout_toggle_button"),
            ) {
                Icon(
                    imageVector = if (state.isGridMode) Icons.Filled.ViewAgenda else Icons.Filled.GridView,
                    contentDescription = if (state.isGridMode) {
                        stringResource(R.string.projects_toggle_list)
                    } else {
                        stringResource(R.string.projects_toggle_grid)
                    },
                )
            }
        }

        Surface(
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceContainer,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.Storage,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = state.storageSummary?.workspacePathLabel ?: stringResource(R.string.projects_workspace_dir_label),
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = "Cap: ${SecurityLimits.formatMegabytes(state.securityLimits.maxApkSizeBytes)} APK • ${state.allProjectCount} indexed",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                StatusChip(
                    label = stringResource(R.string.status_ready),
                    contentColor = statusColors.ready,
                    containerColor = statusColors.readyContainer,
                )
            }
        }
    }
}
