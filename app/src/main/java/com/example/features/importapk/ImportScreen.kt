package com.example.features.importapk

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.FolderZip
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Launch
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.UploadFile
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.apk.ApkImportResult
import com.example.apk.ImportProgress
import com.example.apk.ImportStage
import com.example.apk.ImportWarning
import com.example.apk.StorageOutcome
import com.example.core.common.AppError
import com.example.core.model.ValidationStatus
import com.example.core.security.SecurityLimits
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.components.formatByteSize
import com.example.ui.components.validationStatusBadgeColors
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ImportScreen(
    viewModel: ImportViewModel,
    onNavigateBack: () -> Unit,
    onNavigateToWorkspace: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenProjectDetail: (com.example.core.model.ProjectId) -> Unit = {},
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    @Suppress("DEPRECATION")
    val clipboardManager = LocalClipboardManager.current
    val copiedShaMessage = stringResource(R.string.import_sha_copied)

    val documentPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            viewModel.startImport(uri.toString())
        }
    }

    val launchDocumentPicker = {
        documentPickerLauncher.launch(arrayOf("*/*"))
    }

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .testTag("import_screen"),
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = stringResource(R.string.import_header_title),
                            style = MaterialTheme.typography.titleLarge,
                        )
                        Text(
                            text = stringResource(R.string.import_header_subtitle),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                },
                navigationIcon = {
                    IconButton(
                        onClick = {
                            viewModel.cancelActiveImport()
                            onNavigateBack()
                        },
                        modifier = Modifier.testTag("import_back_button"),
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
        AnimatedContent(
            targetState = uiState.phase,
            label = "import_phase_transition",
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) { phase ->
            when (phase) {
                ImportPhase.Ready -> ReadyImportContent(
                    limits = uiState.activeLimits,
                    onSelectFile = launchDocumentPicker,
                )

                is ImportPhase.InProgress -> InProgressImportContent(
                    progress = phase.progress,
                    onCancel = viewModel::cancelActiveImport,
                )

                is ImportPhase.Succeeded -> SuccessImportContent(
                    result = phase.result,
                    onCopySha256 = { sha ->
                        clipboardManager.setText(AnnotatedString(sha))
                        scope.launch { snackbarHostState.showSnackbar(copiedShaMessage) }
                    },
                    onOpenInWorkspace = {
                        viewModel.openImportedProject(phase.result.project.id, onNavigateToWorkspace)
                    },
                    onOpenDetails = {
                        onOpenProjectDetail(phase.result.project.id)
                    },
                    onImportAnother = {
                        viewModel.resetToReady()
                        launchDocumentPicker()
                    },
                )

                is ImportPhase.Cancelled -> CancelledImportContent(
                    storageOutcome = phase.storageOutcome,
                    canRetry = phase.lastUriString != null,
                    onRetry = viewModel::retryLastImport,
                    onSelectAnother = launchDocumentPicker,
                )

                is ImportPhase.Failed -> FailedImportContent(
                    error = phase.error,
                    storageOutcome = phase.storageOutcome,
                    canRetryLastUri = phase.canRetryLastUri && phase.lastUriString != null,
                    onRetryLastUri = viewModel::retryLastImport,
                    onSelectAnother = launchDocumentPicker,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReadyImportContent(
    limits: SecurityLimits,
    onSelectFile: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("import_ready_state"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "intake_card") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Surface(
                            shape = MaterialTheme.shapes.medium,
                            color = MaterialTheme.colorScheme.primaryContainer,
                        ) {
                            Icon(
                                imageVector = Icons.Filled.FolderZip,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onPrimaryContainer,
                                modifier = Modifier
                                    .padding(10.dp)
                                    .size(24.dp),
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = stringResource(R.string.import_ready_title),
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = stringResource(R.string.import_ready_body),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        StatusChip(
                            label = ".apk",
                            contentColor = statusColors.ready,
                            containerColor = statusColors.readyContainer,
                        )
                        StatusChip(
                            label = ".apks (Split Bundle)",
                            contentColor = statusColors.ready,
                            containerColor = statusColors.readyContainer,
                        )
                        StatusChip(
                            label = ".xapk (Container)",
                            contentColor = statusColors.ready,
                            containerColor = statusColors.readyContainer,
                        )
                    }

                    Button(
                        onClick = onSelectFile,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .testTag("import_select_file_button"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.UploadFile,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.size(8.dp))
                        Text(text = stringResource(R.string.import_action_select_file))
                    }
                }
            }
        }

        item(key = "storage_strategy_card") {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    SectionHeader(
                        title = stringResource(R.string.import_storage_strategy_title),
                        icon = Icons.Filled.Storage,
                    )
                    Text(
                        text = stringResource(R.string.import_storage_strategy_body),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        item(key = "active_limits_card") {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SectionHeader(
                        title = stringResource(R.string.import_active_limits_title),
                        icon = Icons.Filled.Security,
                    )
                    ImportMetaRow(
                        label = stringResource(R.string.settings_limit_max_apk_label),
                        value = SecurityLimits.formatMegabytes(limits.maxApkSizeBytes),
                    )
                    ImportMetaRow(
                        label = stringResource(R.string.settings_limit_max_entries_label),
                        value = "${limits.maxExtractedEntries} entries",
                    )
                    ImportMetaRow(
                        label = stringResource(R.string.settings_limit_max_extract_label),
                        value = SecurityLimits.formatMegabytes(limits.maxTotalExtractedBytes),
                    )
                    ImportMetaRow(
                        label = stringResource(R.string.settings_limit_max_ratio_label),
                        value = "${limits.maxCompressionRatio.toInt()}:1",
                    )
                }
            }
        }
    }
}

@Composable
private fun InProgressImportContent(
    progress: ImportProgress,
    onCancel: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("import_progress_state"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 18.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item(key = "progress_card") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = progress.stage.label,
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "${progress.progressPercent.coerceIn(0, 100)}%",
                            style = MaterialTheme.typography.labelLarge.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }

                    LinearProgressIndicator(
                        progress = { (progress.progressPercent.coerceIn(0, 100)) / 100f },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(8.dp),
                    )

                    progress.fileName?.let { name ->
                        Text(
                            text = name,
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    Text(
                        text = progress.detail,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    if (progress.bytesProcessed > 0L) {
                        val sizeText = if (progress.totalBytes != null && progress.totalBytes > 0L) {
                            "${formatByteSize(progress.bytesProcessed)} / ${formatByteSize(progress.totalBytes)}"
                        } else {
                            formatByteSize(progress.bytesProcessed)
                        }
                        Text(
                            text = sizeText,
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }

                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                    ImportStage.entries.forEach { stage ->
                        val isCurrent = stage == progress.stage
                        val isCompleted = stage.ordinal < progress.stage.ordinal
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                imageVector = if (isCompleted) Icons.Filled.CheckCircle else Icons.Filled.Info,
                                contentDescription = null,
                                tint = when {
                                    isCompleted -> LocalWorkstationStatusColors.current.ready
                                    isCurrent -> MaterialTheme.colorScheme.primary
                                    else -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                                },
                                modifier = Modifier.size(16.dp),
                            )
                            Text(
                                text = stage.label,
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (isCurrent || isCompleted) {
                                    MaterialTheme.colorScheme.onSurface
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
                                },
                            )
                        }
                    }

                    OutlinedButton(
                        onClick = onCancel,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("import_cancel_button"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Cancel,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.size(8.dp))
                        Text(text = stringResource(R.string.import_action_cancel))
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SuccessImportContent(
    result: ApkImportResult,
    onCopySha256: (String) -> Unit,
    onOpenInWorkspace: () -> Unit,
    onOpenDetails: () -> Unit,
    onImportAnother: () -> Unit,
) {
    val summary = result.validationSummary
    val project = result.project
    val (statusFg, statusBg) = validationStatusBadgeColors(summary.validationStatus)
    val sha256 = project.fileMetadata.sha256Hex.orEmpty()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("import_success_state"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "validation_banner") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, statusFg.copy(alpha = 0.45f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("import_validation_banner"),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            imageVector = if (summary.validationStatus == ValidationStatus.VALID) {
                                Icons.Filled.CheckCircle
                            } else {
                                Icons.Filled.WarningAmber
                            },
                            contentDescription = null,
                            tint = statusFg,
                            modifier = Modifier.size(26.dp),
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = project.name,
                                style = MaterialTheme.typography.titleLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = summary.packageName ?: project.fileMetadata.displayName,
                                style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                                color = MaterialTheme.colorScheme.primary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        StatusChip(
                            label = summary.validationStatus.label,
                            contentColor = statusFg,
                            containerColor = statusBg,
                        )
                    }

                    StorageOutcomeCard(storageOutcome = result.storageOutcome)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Button(
                            onClick = onOpenInWorkspace,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .testTag("import_open_workspace_button"),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Launch,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.size(6.dp))
                            Text(text = stringResource(R.string.import_action_open_workspace))
                        }
                        FilledTonalButton(
                            onClick = onOpenDetails,
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("import_open_details_button"),
                        ) {
                            Text(text = stringResource(R.string.import_action_extract_details))
                        }
                    }

                    OutlinedButton(
                        onClick = onImportAnother,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("import_another_button"),
                    ) {
                        Text(text = stringResource(R.string.import_action_import_another))
                    }
                }
            }
        }

        item(key = "metadata_summary_card") {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("import_metadata_summary_card"),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SectionHeader(
                        title = stringResource(R.string.import_section_metadata),
                        icon = Icons.Filled.Info,
                    )
                    ImportMetaRow(label = "File Name", value = project.fileMetadata.displayName)
                    ImportMetaRow(label = "Container Type", value = summary.containerType.label)
                    ImportMetaRow(label = "File Size", value = formatByteSize(project.fileMetadata.byteSize))
                    ImportMetaRow(
                        label = "Package Name",
                        value = summary.packageName ?: stringResource(R.string.projects_meta_package_unknown),
                    )
                    ImportMetaRow(
                        label = "Version",
                        value = formatVersionDisplay(summary.versionName, summary.versionCode),
                    )
                    ImportMetaRow(
                        label = "SDK Targets",
                        value = formatSdkRange(summary.minSdkVersion, summary.targetSdkVersion),
                    )
                    summary.appLabel?.let { label ->
                        ImportMetaRow(label = "App Label", value = label)
                    }
                    ImportMetaRow(label = "DEX Files", value = summary.dexCount.toString())
                    ImportMetaRow(
                        label = "Archive Entries",
                        value = "${summary.totalArchiveEntries} (${formatByteSize(summary.totalUncompressedBytes)} unpacked)",
                    )
                    ImportMetaRow(
                        label = "Private Copy",
                        value = project.internalSourceCopyPath ?: "Not stored",
                    )

                    if (summary.nativeAbis.isNotEmpty()) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Text(
                            text = "Native ABIs",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            summary.nativeAbis.forEach { abi ->
                                StatusChip(
                                    label = abi,
                                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                    dotColor = null,
                                )
                            }
                        }
                    }

                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "SHA-256 Digest",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = sha256,
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        IconButton(
                            onClick = { onCopySha256(sha256) },
                            modifier = Modifier.testTag("import_copy_sha_button"),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.ContentCopy,
                                contentDescription = stringResource(R.string.import_cd_copy_sha),
                            )
                        }
                    }
                }
            }
        }

        if (summary.splits.isNotEmpty()) {
            item(key = "splits_card") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("import_splits_card"),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SectionHeader(
                            title = stringResource(R.string.import_section_splits, summary.splits.size),
                            icon = Icons.Filled.FolderZip,
                        )
                        summary.splits.forEach { split ->
                            Surface(
                                shape = MaterialTheme.shapes.small,
                                color = MaterialTheme.colorScheme.surfaceContainer,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.padding(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = split.splitIdentifier,
                                            style = MaterialTheme.typography.labelLarge.copy(fontFamily = JetBrainsMonoFontFamily),
                                            color = MaterialTheme.colorScheme.onSurface,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${formatByteSize(split.byteSize)} • ${split.dexCount} DEX" +
                                                if (split.nativeAbis.isNotEmpty()) " • ${split.nativeAbis.joinToString()}" else "",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    StatusChip(
                                        label = split.artifactType.label,
                                        contentColor = MaterialTheme.colorScheme.primary,
                                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                                        dotColor = null,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (summary.warnings.isNotEmpty()) {
            item(key = "warnings_card") {
                WarningsListCard(warnings = summary.warnings)
            }
        }
    }
}

@Composable
private fun WarningsListCard(warnings: List<ImportWarning>) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, statusColors.caution.copy(alpha = 0.5f)),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("import_warnings_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.import_section_warnings, warnings.size),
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
                        verticalArrangement = Arrangement.spacedBy(3.dp),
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

@Composable
private fun CancelledImportContent(
    storageOutcome: StorageOutcome,
    canRetry: Boolean,
    onRetry: () -> Unit,
    onSelectAnother: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("import_cancelled_state"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "cancelled_card") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Cancel,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(26.dp),
                        )
                        Text(
                            text = stringResource(R.string.import_cancelled_title),
                            style = MaterialTheme.typography.titleLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }

                    Text(
                        text = stringResource(R.string.import_cancelled_body),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    StorageOutcomeCard(storageOutcome = storageOutcome)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (canRetry) {
                            FilledTonalButton(
                                onClick = onRetry,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("import_retry_button"),
                            ) {
                                Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(text = stringResource(R.string.action_retry))
                            }
                        }
                        Button(
                            onClick = onSelectAnother,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .testTag("import_select_another_button"),
                        ) {
                            Text(text = stringResource(R.string.import_action_select_another))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FailedImportContent(
    error: AppError,
    storageOutcome: StorageOutcome,
    canRetryLastUri: Boolean,
    onRetryLastUri: () -> Unit,
    onSelectAnother: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("import_error_state"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "error_card") {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.55f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.ErrorOutline,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.error,
                                modifier = Modifier.size(26.dp),
                            )
                            Text(
                                text = stringResource(R.string.import_failed_title),
                                style = MaterialTheme.typography.titleLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                        StatusChip(
                            label = error.diagnosticId,
                            contentColor = MaterialTheme.colorScheme.onErrorContainer,
                            containerColor = MaterialTheme.colorScheme.errorContainer,
                            dotColor = null,
                        )
                    }

                    Text(
                        text = error.userMessage,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )

                    Text(
                        text = "Category: ${error.category.name.replace('_', ' ')}",
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    StorageOutcomeCard(storageOutcome = storageOutcome)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (canRetryLastUri) {
                            FilledTonalButton(
                                onClick = onRetryLastUri,
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                                    .testTag("import_retry_button"),
                            ) {
                                Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.size(6.dp))
                                Text(text = stringResource(R.string.action_retry))
                            }
                        }
                        Button(
                            onClick = onSelectAnother,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .testTag("import_select_another_button"),
                        ) {
                            Text(text = stringResource(R.string.import_action_select_another))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StorageOutcomeCard(storageOutcome: StorageOutcome) {
    val statusColors = LocalWorkstationStatusColors.current
    val (fg, bg) = when (storageOutcome) {
        StorageOutcome.COPIED_WITH_SOURCE_REFERENCE,
        StorageOutcome.COPIED_ONLY,
        -> statusColors.ready to statusColors.readyContainer
        StorageOutcome.REJECTED_NO_COPY_KEPT -> MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
    }
    Surface(
        shape = MaterialTheme.shapes.small,
        color = bg.copy(alpha = 0.55f),
        border = BorderStroke(1.dp, fg.copy(alpha = 0.35f)),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("import_storage_outcome_card"),
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(
                text = storageOutcome.label,
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = storageOutcome.detail,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ImportMetaRow(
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
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(end = 12.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private fun formatVersionDisplay(versionName: String?, versionCode: Long?): String = when {
    !versionName.isNullOrBlank() && versionCode != null -> "$versionName ($versionCode)"
    !versionName.isNullOrBlank() -> versionName
    versionCode != null -> "code $versionCode"
    else -> "Unknown"
}

private fun formatSdkRange(minSdk: Int?, targetSdk: Int?): String {
    val minText = minSdk?.let { "min $it" } ?: "min ?"
    val targetText = targetSdk?.let { "target $it" } ?: "target ?"
    return "$minText • $targetText"
}
