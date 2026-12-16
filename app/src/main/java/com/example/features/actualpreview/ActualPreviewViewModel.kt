package com.example.features.actualpreview

import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.actualpreview.ActualCompatibilityReport
import com.example.actualpreview.ActualPreviewInstallBus
import com.example.actualpreview.ActualPreviewScreenshotRecord
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.actualpreview.ActualSessionLifecycleState
import com.example.actualpreview.ExecutionStrategyType
import com.example.actualpreview.InstallCommitResult
import com.example.actualpreview.InstallConsentRequest
import com.example.actualpreview.LaunchTargetResult
import com.example.actualpreview.MediaProjectionCaptureBus
import com.example.actualpreview.MediaProjectionCaptureEvent
import com.example.actualpreview.PackageInstallBusEvent
import com.example.actualpreview.ScreenshotCaptureManager
import com.example.actualpreview.ScreenshotSource
import com.example.actualpreview.StrategyAvailability
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectId
import com.example.domain.repositories.ProjectRepository
import com.example.domain.usecases.AnalyzeActualPreviewCompatibilityUseCase
import com.example.domain.usecases.BuildActualInstallConsentUseCase
import com.example.domain.usecases.EvaluateActualPreviewStrategiesUseCase
import com.example.domain.usecases.LaunchActualTargetAppUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.ObserveActualPreviewScreenshotsUseCase
import com.example.domain.usecases.ObserveActualPreviewSessionUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveProjectArtifactsUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.RefreshObservableActualSessionUseCase
import com.example.domain.usecases.SaveActualPreviewScreenshotUseCase
import com.example.domain.usecases.SaveActualPreviewSessionUseCase
import com.example.domain.usecases.StartConsentedInstallUseCase
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.File

data class ActualPreviewUiState(
    val isLoading: Boolean = true,
    val isEvaluatingCompatibility: Boolean = false,
    val project: InspectorProject? = null,
    val compatibilityReport: ActualCompatibilityReport? = null,
    val strategies: List<StrategyAvailability> = emptyList(),
    val sessionRecord: ActualPreviewSessionRecord? = null,
    val lifecycleState: ActualSessionLifecycleState = ActualSessionLifecycleState.NOT_PREPARED,
    val screenshots: List<ActualPreviewScreenshotRecord> = emptyList(),
    val pendingConsentRequest: InstallConsentRequest? = null,
    val pendingSystemConfirmIntent: Intent? = null,
    val selectedFeasibilityStrategy: StrategyAvailability? = null,
    val transientNotice: String? = null,
    val isCapturingScreenshot: Boolean = false,
    val hasRequestedLaunchNotice: Boolean = false,
) {
    val activeStrategy: StrategyAvailability?
        get() {
            val rec = compatibilityReport?.recommendedStrategy ?: sessionRecord?.strategyType
            return strategies.firstOrNull { it.strategy == rec } ?: strategies.firstOrNull()
        }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ActualPreviewViewModel(
    private val projectId: ProjectId,
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeProjectArtifactsUseCase: ObserveProjectArtifactsUseCase,
    observeLatestExtractionReportUseCase: ObserveLatestExtractionReportUseCase,
    observeExtractedArtifactsUseCase: ObserveExtractedArtifactsUseCase,
    observeActualPreviewSessionUseCase: ObserveActualPreviewSessionUseCase,
    observeActualPreviewScreenshotsUseCase: ObserveActualPreviewScreenshotsUseCase,
    private val loadPreviewDecodedManifestUseCase: LoadPreviewDecodedManifestUseCase,
    private val analyzeCompatibilityUseCase: AnalyzeActualPreviewCompatibilityUseCase,
    private val evaluateStrategiesUseCase: EvaluateActualPreviewStrategiesUseCase,
    private val buildConsentUseCase: BuildActualInstallConsentUseCase,
    private val startConsentedInstallUseCase: StartConsentedInstallUseCase,
    private val launchTargetAppUseCase: LaunchActualTargetAppUseCase,
    private val refreshObservableSessionUseCase: RefreshObservableActualSessionUseCase,
    private val saveSessionUseCase: SaveActualPreviewSessionUseCase,
    private val saveScreenshotUseCase: SaveActualPreviewScreenshotUseCase,
    private val screenshotCaptureManager: ScreenshotCaptureManager,
    private val projectRepository: ProjectRepository,
) : ViewModel() {

    private val isEvaluating = MutableStateFlow(false)
    private val compatibilityReport = MutableStateFlow<ActualCompatibilityReport?>(null)
    private val strategies = MutableStateFlow<List<StrategyAvailability>>(emptyList())
    private val pendingConsent = MutableStateFlow<InstallConsentRequest?>(null)
    private val pendingConfirmIntent = MutableStateFlow<Intent?>(null)
    private val selectedFeasibility = MutableStateFlow<StrategyAvailability?>(null)
    private val transientNotice = MutableStateFlow<String?>(null)
    private val isCapturing = MutableStateFlow(false)

    private var latestProject: InspectorProject? = null
    private var latestArtifacts: List<ProjectArtifact> = emptyList()
    private var latestManifest: DecodedManifestDocument? = null
    private var latestPersistedSession: ActualPreviewSessionRecord? = null
    private var pendingCaptureOutput: Pair<String, File>? = null
    private var lastHostMultiWindow: Boolean = false
    private var lastScreenWidthDp: Int = 411

    private val projectSliceFlow = observeProjectsUseCase().flatMapLatest { projects ->
        val project = projects.firstOrNull { it.id == projectId }
        if (project == null) {
            flowOf(ProjectBundle(null, emptyList(), null, emptyList()))
        } else {
            val reportFlow = observeLatestExtractionReportUseCase(projectId)
            val artifactsFlow = observeProjectArtifactsUseCase(projectId)
            val extractedFlow = reportFlow.flatMapLatest { report ->
                if (report == null) {
                    flowOf(emptyList())
                } else {
                    observeExtractedArtifactsUseCase(projectId, report.extractionVersion)
                }
            }
            combine(artifactsFlow, reportFlow, extractedFlow) { arts, report, extArts ->
                ProjectBundle(project, arts, report, extArts)
            }
        }
    }

    private val controlSliceFlow = combine(
        isEvaluating,
        compatibilityReport,
        strategies,
        pendingConsent,
        pendingConfirmIntent,
    ) { evaluating, report, strats, consent, confirmIntent ->
        ControlSlice(evaluating, report, strats, consent, confirmIntent)
    }

    private val auxSliceFlow = combine(
        selectedFeasibility,
        transientNotice,
        isCapturing,
    ) { feasibility, notice, capturing ->
        AuxSlice(feasibility, notice, capturing)
    }

    val uiState: StateFlow<ActualPreviewUiState> = combine(
        projectSliceFlow,
        observeActualPreviewSessionUseCase(projectId),
        observeActualPreviewScreenshotsUseCase(projectId),
        controlSliceFlow,
        auxSliceFlow,
    ) { bundle, session, shots, controls, aux ->
        val effectiveState = when {
            controls.isEvaluating -> ActualSessionLifecycleState.COMPATIBILITY_CHECKING
            session != null -> session.state
            controls.report != null -> {
                if (controls.report.hasBlockingIssues) {
                    ActualSessionLifecycleState.UNSUPPORTED
                } else if (controls.report.canLaunchInstalledTarget) {
                    ActualSessionLifecycleState.READY
                } else {
                    ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION
                }
            }
            else -> ActualSessionLifecycleState.NOT_PREPARED
        }

        ActualPreviewUiState(
            isLoading = false,
            isEvaluatingCompatibility = controls.isEvaluating,
            project = bundle.project,
            compatibilityReport = controls.report,
            strategies = controls.strategies.ifEmpty { evaluateStrategiesUseCase(controls.report) },
            sessionRecord = session,
            lifecycleState = effectiveState,
            screenshots = shots,
            pendingConsentRequest = controls.consent,
            pendingSystemConfirmIntent = controls.confirmIntent,
            selectedFeasibilityStrategy = aux.feasibility,
            transientNotice = aux.notice,
            isCapturingScreenshot = aux.capturing,
            hasRequestedLaunchNotice = effectiveState == ActualSessionLifecycleState.LAUNCH_REQUESTED,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = ActualPreviewUiState(),
    )

    init {
        viewModelScope.launch {
            projectSliceFlow.collectLatest { bundle ->
                latestProject = bundle.project
                latestArtifacts = bundle.artifacts
                latestManifest = if (bundle.project != null && bundle.extractionReport != null) {
                    loadPreviewDecodedManifestUseCase(
                        projectId = projectId,
                        extractionReport = bundle.extractionReport,
                        extractedArtifacts = bundle.extractedArtifacts,
                    )
                } else {
                    null
                }
                if (bundle.project != null && compatibilityReport.value == null) {
                    runCompatibilityEvaluation(
                        isHostInMultiWindowMode = lastHostMultiWindow,
                        screenWidthDp = lastScreenWidthDp,
                        reconcileObservableState = true,
                    )
                }
            }
        }

        viewModelScope.launch {
            observeActualPreviewSessionUseCase(projectId).collectLatest { session ->
                latestPersistedSession = session
            }
        }

        viewModelScope.launch {
            ActualPreviewInstallBus.events.collect { event ->
                if (event.projectId != projectId.value) return@collect
                handlePackageInstallEvent(event)
            }
        }

        viewModelScope.launch {
            MediaProjectionCaptureBus.events.collect { event ->
                if (event.projectId != projectId.value) return@collect
                handleMediaProjectionEvent(event)
            }
        }
    }

    fun runCompatibilityCheck(
        isHostInMultiWindowMode: Boolean,
        screenWidthDp: Int,
    ) {
        lastHostMultiWindow = isHostInMultiWindowMode
        lastScreenWidthDp = screenWidthDp
        viewModelScope.launch {
            runCompatibilityEvaluation(
                isHostInMultiWindowMode = isHostInMultiWindowMode,
                screenWidthDp = screenWidthDp,
                reconcileObservableState = true,
            )
        }
    }

    fun refreshOnResume(
        isHostInMultiWindowMode: Boolean,
        screenWidthDp: Int,
    ) {
        lastHostMultiWindow = isHostInMultiWindowMode
        lastScreenWidthDp = screenWidthDp
        viewModelScope.launch {
            runCompatibilityEvaluation(
                isHostInMultiWindowMode = isHostInMultiWindowMode,
                screenWidthDp = screenWidthDp,
                reconcileObservableState = true,
            )
        }
    }

    fun requestInstallConsent() {
        val report = compatibilityReport.value ?: return
        val req = buildConsentUseCase(report)
        if (req == null) {
            transientNotice.value = report.blockingReasons.firstOrNull()?.detail
                ?: "Installation is blocked by compatibility or signature rules."
            return
        }
        pendingConsent.value = req
    }

    fun dismissInstallConsent() {
        pendingConsent.value = null
    }

    fun confirmAndStartInstall() {
        val project = latestProject ?: return
        val report = compatibilityReport.value ?: return
        pendingConsent.value = null

        viewModelScope.launch {
            val now = System.currentTimeMillis()
            val installingSession = ActualPreviewSessionRecord(
                projectId = projectId,
                strategyType = ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
                state = ActualSessionLifecycleState.INSTALLING,
                targetPackageName = report.packageName,
                isTargetInstalled = report.installedPackagePresent,
                installedVersionCode = report.installedVersionCode,
                signingSha256 = report.signingCertSha256,
                lastFailureReason = null,
                lastInstallRequestedAtEpochMs = now,
                lastLaunchRequestedAtEpochMs = latestPersistedSession?.lastLaunchRequestedAtEpochMs,
                lastObservedAtEpochMs = now,
                updatedAtEpochMs = now,
            )
            saveSessionUseCase(installingSession)

            when (val commitResult = startConsentedInstallUseCase(project, report)) {
                is InstallCommitResult.Submitted -> {
                    projectRepository.recordActivity(
                        actionTitle = "Actual Preview Install Requested",
                        detail = "Staged ${report.installableApkCount} APK file(s) for ${report.packageName ?: project.name} via PackageInstaller.",
                    )
                }

                is InstallCommitResult.Failed -> {
                    val failedSession = installingSession.copy(
                        state = ActualSessionLifecycleState.INSTALL_FAILED,
                        lastFailureReason = commitResult.userMessage,
                        updatedAtEpochMs = System.currentTimeMillis(),
                    )
                    saveSessionUseCase(failedSession)
                    transientNotice.value = commitResult.userMessage
                }
            }
        }
    }

    fun consumeSystemConfirmIntent() {
        pendingConfirmIntent.value = null
    }

    fun onSystemConfirmActivityResult() {
        refreshOnResume(lastHostMultiWindow, lastScreenWidthDp)
    }

    fun launchTargetApp() {
        val report = compatibilityReport.value ?: return
        viewModelScope.launch {
            val now = System.currentTimeMillis()
            when (val result = launchTargetAppUseCase(report)) {
                LaunchTargetResult.Launched -> {
                    val session = ActualPreviewSessionRecord(
                        projectId = projectId,
                        strategyType = ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
                        state = ActualSessionLifecycleState.LAUNCH_REQUESTED,
                        targetPackageName = report.packageName,
                        isTargetInstalled = true,
                        installedVersionCode = report.installedVersionCode,
                        signingSha256 = report.signingCertSha256,
                        lastFailureReason = null,
                        lastInstallRequestedAtEpochMs = latestPersistedSession?.lastInstallRequestedAtEpochMs,
                        lastLaunchRequestedAtEpochMs = now,
                        lastObservedAtEpochMs = now,
                        updatedAtEpochMs = now,
                    )
                    saveSessionUseCase(session)
                    projectRepository.recordActivity(
                        actionTitle = "Actual Preview Launch Requested",
                        detail = "Launched installed app ${report.packageName ?: report.appLabel.orEmpty()} as a separate Android application.",
                    )
                }

                LaunchTargetResult.NoLauncherActivity -> {
                    val msg = "Target package has no LAUNCHER MAIN activity and cannot be started directly."
                    saveFailureState(report, msg)
                }

                is LaunchTargetResult.Failed -> {
                    val msg = "Launch failed: ${result.reason}"
                    saveFailureState(report, msg)
                }
            }
        }
    }

    fun endSession() {
        val report = compatibilityReport.value
        val existing = latestPersistedSession
        viewModelScope.launch {
            val now = System.currentTimeMillis()
            saveSessionUseCase(
                ActualPreviewSessionRecord(
                    projectId = projectId,
                    strategyType = existing?.strategyType
                        ?: report?.recommendedStrategy
                        ?: ExecutionStrategyType.UNSUPPORTED,
                    state = ActualSessionLifecycleState.SESSION_ENDED,
                    targetPackageName = report?.packageName ?: existing?.targetPackageName,
                    isTargetInstalled = report?.installedPackagePresent ?: existing?.isTargetInstalled ?: false,
                    installedVersionCode = report?.installedVersionCode ?: existing?.installedVersionCode,
                    signingSha256 = report?.signingCertSha256 ?: existing?.signingSha256,
                    lastFailureReason = null,
                    lastInstallRequestedAtEpochMs = existing?.lastInstallRequestedAtEpochMs,
                    lastLaunchRequestedAtEpochMs = existing?.lastLaunchRequestedAtEpochMs,
                    lastObservedAtEpochMs = now,
                    updatedAtEpochMs = now,
                ),
            )
            transientNotice.value = "Preview session ended. Target app installation (if any) was left untouched."
        }
    }

    fun importScreenshotFromPicker(uri: Uri) {
        viewModelScope.launch {
            val currentState = uiState.value.lifecycleState.name
            when (val res = screenshotCaptureManager.importFromPhotoPicker(projectId, uri, currentState)) {
                is AppResult.Success -> {
                    saveScreenshotUseCase(res.value)
                    transientNotice.value = "Screenshot attached from Photo Picker."
                }
                is AppResult.Failure -> {
                    transientNotice.value = res.error.userMessage
                }
            }
        }
    }

    fun createMediaProjectionConsentIntent(): Intent =
        screenshotCaptureManager.createMediaProjectionConsentIntent()

    fun startConsentedMediaProjection(resultCode: Int, data: Intent) {
        viewModelScope.launch {
            when (val prep = screenshotCaptureManager.prepareMediaProjectionOutputPath(projectId)) {
                is AppResult.Success -> {
                    pendingCaptureOutput = prep.value
                    isCapturing.value = true
                    screenshotCaptureManager.launchMediaProjectionService(
                        projectId = projectId,
                        outputFile = prep.value.second,
                        resultCode = resultCode,
                        resultData = data,
                    )
                }
                is AppResult.Failure -> {
                    transientNotice.value = prep.error.userMessage
                }
            }
        }
    }

    fun onMediaProjectionCancelled(reason: String) {
        isCapturing.value = false
        pendingCaptureOutput = null
        transientNotice.value = reason
    }

    fun resolveScreenshotFile(relativePath: String): File? =
        screenshotCaptureManager.resolveScreenshotFile(projectId, relativePath)

    fun openFeasibilityDialog(strategy: StrategyAvailability) {
        selectedFeasibility.value = strategy
    }

    fun dismissFeasibilityDialog() {
        selectedFeasibility.value = null
    }

    fun consumeNotice() {
        transientNotice.value = null
    }

    private suspend fun runCompatibilityEvaluation(
        isHostInMultiWindowMode: Boolean,
        screenWidthDp: Int,
        reconcileObservableState: Boolean,
    ) {
        val project = latestProject ?: return
        isEvaluating.value = true
        try {
            val report = analyzeCompatibilityUseCase(
                project = project,
                artifacts = latestArtifacts,
                decodedManifest = latestManifest,
                isHostInMultiWindowMode = isHostInMultiWindowMode,
                screenWidthDp = screenWidthDp,
            )
            compatibilityReport.value = report
            strategies.value = evaluateStrategiesUseCase(report)

            if (reconcileObservableState) {
                val previous = latestPersistedSession
                // Avoid overwriting an active INSTALLING state unless installation resolved
                if (previous?.state != ActualSessionLifecycleState.INSTALLING || report.installedPackagePresent) {
                    val refreshedState = refreshObservableSessionUseCase(report, previous)
                    val now = System.currentTimeMillis()
                    saveSessionUseCase(
                        ActualPreviewSessionRecord(
                            projectId = projectId,
                            strategyType = report.recommendedStrategy,
                            state = refreshedState,
                            targetPackageName = report.packageName,
                            isTargetInstalled = report.installedPackagePresent,
                            installedVersionCode = report.installedVersionCode,
                            signingSha256 = report.signingCertSha256,
                            lastFailureReason = if (refreshedState == ActualSessionLifecycleState.INSTALL_FAILED) {
                                previous?.lastFailureReason
                            } else {
                                null
                            },
                            lastInstallRequestedAtEpochMs = previous?.lastInstallRequestedAtEpochMs,
                            lastLaunchRequestedAtEpochMs = previous?.lastLaunchRequestedAtEpochMs,
                            lastObservedAtEpochMs = now,
                            updatedAtEpochMs = now,
                        ),
                    )
                }
            }
        } finally {
            isEvaluating.value = false
        }
    }

    private suspend fun handlePackageInstallEvent(event: PackageInstallBusEvent) {
        val report = compatibilityReport.value
        val existing = latestPersistedSession
        val now = System.currentTimeMillis()
        when (event) {
            is PackageInstallBusEvent.ConfirmationRequired -> {
                pendingConfirmIntent.value = event.confirmIntent
            }

            is PackageInstallBusEvent.Succeeded -> {
                saveSessionUseCase(
                    ActualPreviewSessionRecord(
                        projectId = projectId,
                        strategyType = ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
                        state = ActualSessionLifecycleState.READY,
                        targetPackageName = event.packageName ?: report?.packageName,
                        isTargetInstalled = true,
                        installedVersionCode = report?.versionCode,
                        signingSha256 = report?.signingCertSha256,
                        lastFailureReason = null,
                        lastInstallRequestedAtEpochMs = existing?.lastInstallRequestedAtEpochMs ?: now,
                        lastLaunchRequestedAtEpochMs = existing?.lastLaunchRequestedAtEpochMs,
                        lastObservedAtEpochMs = now,
                        updatedAtEpochMs = now,
                    ),
                )
                transientNotice.value = "Target APK installed. Tap Launch Target App to open it."
                runCompatibilityEvaluation(lastHostMultiWindow, lastScreenWidthDp, reconcileObservableState = true)
            }

            is PackageInstallBusEvent.Cancelled -> {
                saveSessionUseCase(
                    ActualPreviewSessionRecord(
                        projectId = projectId,
                        strategyType = report?.recommendedStrategy ?: ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
                        state = if (report?.installedPackagePresent == true) {
                            ActualSessionLifecycleState.READY
                        } else {
                            ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION
                        },
                        targetPackageName = report?.packageName,
                        isTargetInstalled = report?.installedPackagePresent ?: false,
                        installedVersionCode = report?.installedVersionCode,
                        signingSha256 = report?.signingCertSha256,
                        lastFailureReason = event.message,
                        lastInstallRequestedAtEpochMs = existing?.lastInstallRequestedAtEpochMs,
                        lastLaunchRequestedAtEpochMs = existing?.lastLaunchRequestedAtEpochMs,
                        lastObservedAtEpochMs = now,
                        updatedAtEpochMs = now,
                    ),
                )
                transientNotice.value = event.message
            }

            is PackageInstallBusEvent.Failed -> {
                saveSessionUseCase(
                    ActualPreviewSessionRecord(
                        projectId = projectId,
                        strategyType = report?.recommendedStrategy ?: ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
                        state = ActualSessionLifecycleState.INSTALL_FAILED,
                        targetPackageName = event.packageName ?: report?.packageName,
                        isTargetInstalled = report?.installedPackagePresent ?: false,
                        installedVersionCode = report?.installedVersionCode,
                        signingSha256 = report?.signingCertSha256,
                        lastFailureReason = event.message,
                        lastInstallRequestedAtEpochMs = existing?.lastInstallRequestedAtEpochMs,
                        lastLaunchRequestedAtEpochMs = existing?.lastLaunchRequestedAtEpochMs,
                        lastObservedAtEpochMs = now,
                        updatedAtEpochMs = now,
                    ),
                )
                transientNotice.value = event.message
            }
        }
    }

    private suspend fun handleMediaProjectionEvent(event: MediaProjectionCaptureEvent) {
        isCapturing.value = false
        when (event) {
            is MediaProjectionCaptureEvent.Captured -> {
                val pending = pendingCaptureOutput
                pendingCaptureOutput = null
                val outFile = File(event.outputFilePath)
                val shotId = pending?.first ?: outFile.nameWithoutExtension
                val record = ActualPreviewScreenshotRecord(
                    screenshotId = shotId,
                    projectId = projectId,
                    sessionStateAtCapture = uiState.value.lifecycleState.name,
                    source = ScreenshotSource.MEDIA_PROJECTION,
                    relativePrivatePath = "${ScreenshotCaptureManager.SCREENSHOTS_REL_DIR}/${outFile.name}",
                    widthPx = event.widthPx,
                    heightPx = event.heightPx,
                    byteSize = outFile.length(),
                    capturedAtEpochMs = System.currentTimeMillis(),
                )
                saveScreenshotUseCase(record)
                transientNotice.value = "Captured consented MediaProjection screenshot."
            }

            is MediaProjectionCaptureEvent.Failed -> {
                pendingCaptureOutput = null
                transientNotice.value = event.reason
            }
        }
    }

    private suspend fun saveFailureState(report: ActualCompatibilityReport, reason: String) {
        val now = System.currentTimeMillis()
        val existing = latestPersistedSession
        saveSessionUseCase(
            ActualPreviewSessionRecord(
                projectId = projectId,
                strategyType = report.recommendedStrategy,
                state = ActualSessionLifecycleState.INSTALL_FAILED,
                targetPackageName = report.packageName,
                isTargetInstalled = report.installedPackagePresent,
                installedVersionCode = report.installedVersionCode,
                signingSha256 = report.signingCertSha256,
                lastFailureReason = reason,
                lastInstallRequestedAtEpochMs = existing?.lastInstallRequestedAtEpochMs,
                lastLaunchRequestedAtEpochMs = existing?.lastLaunchRequestedAtEpochMs,
                lastObservedAtEpochMs = now,
                updatedAtEpochMs = now,
            ),
        )
        transientNotice.value = reason
    }

    private data class ProjectBundle(
        val project: InspectorProject?,
        val artifacts: List<ProjectArtifact>,
        val extractionReport: ExtractionReport?,
        val extractedArtifacts: List<ExtractedArtifactRecord>,
    )

    private data class ControlSlice(
        val isEvaluating: Boolean,
        val report: ActualCompatibilityReport?,
        val strategies: List<StrategyAvailability>,
        val consent: InstallConsentRequest?,
        val confirmIntent: Intent?,
    )

    private data class AuxSlice(
        val feasibility: StrategyAvailability?,
        val notice: String?,
        val capturing: Boolean,
    )

    companion object {
        fun factory(
            container: AppContainer,
            projectId: ProjectId,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T {
                return ActualPreviewViewModel(
                    projectId = projectId,
                    observeProjectsUseCase = container.observeProjectsUseCase,
                    observeProjectArtifactsUseCase = container.observeProjectArtifactsUseCase,
                    observeLatestExtractionReportUseCase = container.observeLatestExtractionReportUseCase,
                    observeExtractedArtifactsUseCase = container.observeExtractedArtifactsUseCase,
                    observeActualPreviewSessionUseCase = container.observeActualPreviewSessionUseCase,
                    observeActualPreviewScreenshotsUseCase = container.observeActualPreviewScreenshotsUseCase,
                    loadPreviewDecodedManifestUseCase = container.loadPreviewDecodedManifestUseCase,
                    analyzeCompatibilityUseCase = container.analyzeActualPreviewCompatibilityUseCase,
                    evaluateStrategiesUseCase = container.evaluateActualPreviewStrategiesUseCase,
                    buildConsentUseCase = container.buildActualInstallConsentUseCase,
                    startConsentedInstallUseCase = container.startConsentedInstallUseCase,
                    launchTargetAppUseCase = container.launchActualTargetAppUseCase,
                    refreshObservableSessionUseCase = container.refreshObservableActualSessionUseCase,
                    saveSessionUseCase = container.saveActualPreviewSessionUseCase,
                    saveScreenshotUseCase = container.saveActualPreviewScreenshotUseCase,
                    screenshotCaptureManager = container.screenshotCaptureManager,
                    projectRepository = container.projectRepository,
                ) as T
            }
        }
    }
}
