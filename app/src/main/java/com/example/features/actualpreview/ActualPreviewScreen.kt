package com.example.features.actualpreview

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.FolderOff
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.actualpreview.ActualCompatibilityReport
import com.example.actualpreview.AndroidActualPreviewPlatformBridge
import com.example.ui.components.EmptyState
import com.example.ui.components.LoadingIndicator
import com.example.ui.theme.JetBrainsMonoFontFamily

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ActualPreviewScreen(
    viewModel: ActualPreviewViewModel,
    onNavigateBack: () -> Unit,
    onOpenReconstructedPreview: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenRuntimeMonitor: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    val platformBridge = remember(context) { AndroidActualPreviewPlatformBridge(context) }

    LaunchedEffect(state.transientNotice) {
        state.transientNotice?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeNotice()
        }
    }

    val systemConfirmLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult(),
    ) {
        viewModel.onSystemConfirmActivityResult()
    }

    LaunchedEffect(state.pendingSystemConfirmIntent) {
        val confirmIntent = state.pendingSystemConfirmIntent ?: return@LaunchedEffect
        viewModel.consumeSystemConfirmIntent()
        runCatching {
            systemConfirmLauncher.launch(confirmIntent)
        }.onFailure {
            viewModel.onSystemConfirmActivityResult()
        }
    }

    val photoPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        if (uri != null) {
            viewModel.importScreenshotFromPicker(uri)
        }
    }

    val mediaProjectionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            viewModel.startConsentedMediaProjection(result.resultCode, data)
        } else {
            viewModel.onMediaProjectionCancelled("Screen capture request was declined or cancelled.")
        }
    }

    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            mediaProjectionLauncher.launch(viewModel.createMediaProjectionConsentIntent())
        } else {
            viewModel.onMediaProjectionCancelled(
                "Notification permission is required to show the active screen capture indicator on Android 13+.",
            )
        }
    }

    fun startConsentedCaptureFlow() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }
        mediaProjectionLauncher.launch(viewModel.createMediaProjectionConsentIntent())
    }

    BackHandler(enabled = state.pendingConsentRequest != null || state.selectedFeasibilityStrategy != null) {
        if (state.pendingConsentRequest != null) {
            viewModel.dismissInstallConsent()
        } else if (state.selectedFeasibilityStrategy != null) {
            viewModel.dismissFeasibilityDialog()
        }
    }

    state.pendingConsentRequest?.let { consent ->
        InstallConsentConfirmationDialog(
            consent = consent,
            onConfirmInstall = viewModel::confirmAndStartInstall,
            onDismiss = viewModel::dismissInstallConsent,
        )
    }

    state.selectedFeasibilityStrategy?.let { strategy ->
        FeasibilityNoteDialog(
            strategy = strategy,
            onDismiss = viewModel::dismissFeasibilityDialog,
        )
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .testTag("actual_preview_screen"),
    ) {
        val isWide = maxWidth >= 600.dp
        val currentWidthDp = maxWidth.value.toInt()
        val isHostMultiWindow = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            activity?.isInMultiWindowMode == true
        } else {
            false
        }

        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
            viewModel.refreshOnResume(
                isHostInMultiWindowMode = isHostMultiWindow,
                screenWidthDp = currentWidthDp,
            )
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
                                modifier = Modifier.testTag("actual_preview_back_button"),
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
                                    text = stringResource(R.string.actual_preview_screen_title),
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = state.project?.packageNameHint
                                        ?: state.project?.name
                                        ?: stringResource(R.string.actual_preview_screen_title),
                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        },
                        actions = {
                            IconButton(
                                onClick = {
                                    viewModel.runCompatibilityCheck(
                                        isHostInMultiWindowMode = isHostMultiWindow,
                                        screenWidthDp = currentWidthDp,
                                    )
                                },
                                modifier = Modifier.testTag("actual_preview_recheck_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Refresh,
                                    contentDescription = stringResource(R.string.actual_preview_recheck),
                                )
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                    )
                    ActualPreviewTruthfulnessBanner(lifecycleState = state.lifecycleState)
                    if (state.isEvaluatingCompatibility) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    }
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

                else -> {
                    val report = state.compatibilityReport
                    if (report == null) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(innerPadding),
                            contentAlignment = Alignment.Center,
                        ) {
                            LoadingIndicator(caption = stringResource(R.string.actual_preview_checking_caption))
                        }
                    } else if (isWide) {
                        WideActualPreviewBody(
                            state = state,
                            report = report,
                            onShowFeasibilityNote = viewModel::openFeasibilityDialog,
                            onRecheckCompatibility = {
                                viewModel.runCompatibilityCheck(isHostMultiWindow, currentWidthDp)
                            },
                            onGrantInstallPermission = {
                                runCatching { context.startActivity(platformBridge.buildUnknownSourcesSettingsIntent()) }
                            },
                            onRequestInstallConsent = viewModel::requestInstallConsent,
                            onLaunchTargetApp = viewModel::launchTargetApp,
                            onOpenAppInfo = { pkg ->
                                runCatching { context.startActivity(platformBridge.buildAppInfoSettingsIntent(pkg)) }
                            },
                            onEndSession = viewModel::endSession,
                            onOpenReconstructedPreview = onOpenReconstructedPreview,
                            onOpenExplorer = onOpenExplorer,
                            onOpenRuntimeMonitor = onOpenRuntimeMonitor,
                            onImportFromPicker = {
                                photoPickerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                                )
                            },
                            onCaptureWithMediaProjection = ::startConsentedCaptureFlow,
                            resolveScreenshotFile = viewModel::resolveScreenshotFile,
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(innerPadding)
                                .testTag("actual_preview_wide_layout"),
                        )
                    } else {
                        CompactActualPreviewBody(
                            state = state,
                            report = report,
                            onShowFeasibilityNote = viewModel::openFeasibilityDialog,
                            onRecheckCompatibility = {
                                viewModel.runCompatibilityCheck(isHostMultiWindow, currentWidthDp)
                            },
                            onGrantInstallPermission = {
                                runCatching { context.startActivity(platformBridge.buildUnknownSourcesSettingsIntent()) }
                            },
                            onRequestInstallConsent = viewModel::requestInstallConsent,
                            onLaunchTargetApp = viewModel::launchTargetApp,
                            onOpenAppInfo = { pkg ->
                                runCatching { context.startActivity(platformBridge.buildAppInfoSettingsIntent(pkg)) }
                            },
                            onEndSession = viewModel::endSession,
                            onOpenReconstructedPreview = onOpenReconstructedPreview,
                            onOpenExplorer = onOpenExplorer,
                            onOpenRuntimeMonitor = onOpenRuntimeMonitor,
                            onImportFromPicker = {
                                photoPickerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                                )
                            },
                            onCaptureWithMediaProjection = ::startConsentedCaptureFlow,
                            resolveScreenshotFile = viewModel::resolveScreenshotFile,
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(innerPadding)
                                .testTag("actual_preview_compact_layout"),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun CompactActualPreviewBody(
    state: ActualPreviewUiState,
    report: ActualCompatibilityReport,
    onShowFeasibilityNote: (com.example.actualpreview.StrategyAvailability) -> Unit,
    onRecheckCompatibility: () -> Unit,
    onGrantInstallPermission: () -> Unit,
    onRequestInstallConsent: () -> Unit,
    onLaunchTargetApp: () -> Unit,
    onOpenAppInfo: (String) -> Unit,
    onEndSession: () -> Unit,
    onOpenReconstructedPreview: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenRuntimeMonitor: () -> Unit,
    onImportFromPicker: () -> Unit,
    onCaptureWithMediaProjection: () -> Unit,
    resolveScreenshotFile: (String) -> java.io.File?,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SessionLifecycleAndControlsCard(
            report = report,
            sessionRecord = state.sessionRecord,
            lifecycleState = state.lifecycleState,
            onRecheckCompatibility = onRecheckCompatibility,
            onGrantInstallPermission = onGrantInstallPermission,
            onRequestInstallConsent = onRequestInstallConsent,
            onLaunchTargetApp = onLaunchTargetApp,
            onOpenAppInfo = onOpenAppInfo,
            onEndSession = onEndSession,
            onOpenReconstructedPreview = onOpenReconstructedPreview,
            onOpenExplorer = onOpenExplorer,
            onOpenRuntimeMonitor = onOpenRuntimeMonitor,
        )
        CompatibilityReportCard(report = report)
        StrategySelectionSection(
            strategies = state.strategies,
            recommendedStrategy = report.recommendedStrategy,
            onShowFeasibilityNote = onShowFeasibilityNote,
        )
        MultiWindowGuidanceCard(report = report)
        ScreenshotCaptureCard(
            screenshots = state.screenshots,
            isCapturing = state.isCapturingScreenshot,
            resolveFile = resolveScreenshotFile,
            onImportFromPicker = onImportFromPicker,
            onCaptureWithMediaProjection = onCaptureWithMediaProjection,
        )
        Spacer(modifier = Modifier.height(12.dp))
    }
}

@Composable
private fun WideActualPreviewBody(
    state: ActualPreviewUiState,
    report: ActualCompatibilityReport,
    onShowFeasibilityNote: (com.example.actualpreview.StrategyAvailability) -> Unit,
    onRecheckCompatibility: () -> Unit,
    onGrantInstallPermission: () -> Unit,
    onRequestInstallConsent: () -> Unit,
    onLaunchTargetApp: () -> Unit,
    onOpenAppInfo: (String) -> Unit,
    onEndSession: () -> Unit,
    onOpenReconstructedPreview: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenRuntimeMonitor: () -> Unit,
    onImportFromPicker: () -> Unit,
    onCaptureWithMediaProjection: () -> Unit,
    resolveScreenshotFile: (String) -> java.io.File?,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier
                .weight(0.52f)
                .fillMaxHeight()
                .verticalScroll(rememberScrollState())
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            CompatibilityReportCard(report = report)
            StrategySelectionSection(
                strategies = state.strategies,
                recommendedStrategy = report.recommendedStrategy,
                onShowFeasibilityNote = onShowFeasibilityNote,
            )
        }
        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(
            modifier = Modifier
                .weight(0.48f)
                .fillMaxHeight()
                .verticalScroll(rememberScrollState())
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SessionLifecycleAndControlsCard(
                report = report,
                sessionRecord = state.sessionRecord,
                lifecycleState = state.lifecycleState,
                onRecheckCompatibility = onRecheckCompatibility,
                onGrantInstallPermission = onGrantInstallPermission,
                onRequestInstallConsent = onRequestInstallConsent,
                onLaunchTargetApp = onLaunchTargetApp,
                onOpenAppInfo = onOpenAppInfo,
                onEndSession = onEndSession,
                onOpenReconstructedPreview = onOpenReconstructedPreview,
                onOpenExplorer = onOpenExplorer,
                onOpenRuntimeMonitor = onOpenRuntimeMonitor,
            )
            MultiWindowGuidanceCard(report = report)
            ScreenshotCaptureCard(
                screenshots = state.screenshots,
                isCapturing = state.isCapturingScreenshot,
                resolveFile = resolveScreenshotFile,
                onImportFromPicker = onImportFromPicker,
                onCaptureWithMediaProjection = onCaptureWithMediaProjection,
            )
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
