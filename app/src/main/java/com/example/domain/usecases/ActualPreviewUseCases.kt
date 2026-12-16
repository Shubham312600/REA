package com.example.domain.usecases

import com.example.actualpreview.ActualCompatibilityReport
import com.example.actualpreview.ActualPreviewCoordinator
import com.example.actualpreview.ActualPreviewScreenshotRecord
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.actualpreview.ActualSessionLifecycleState
import com.example.actualpreview.CompatibilityAnalyzer
import com.example.actualpreview.InstallCommitResult
import com.example.actualpreview.InstallConsentRequest
import com.example.actualpreview.LaunchTargetResult
import com.example.actualpreview.StrategyAvailability
import com.example.apk.StorageCapacityProvider
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectId
import com.example.core.storage.WorkspaceStorageManager
import com.example.domain.repositories.ActualPreviewRepository
import com.example.extraction.DecodedManifestDocument
import kotlinx.coroutines.flow.Flow

class ObserveActualPreviewSessionUseCase(
    private val repository: ActualPreviewRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<ActualPreviewSessionRecord?> =
        repository.observeSession(projectId)
}

class SaveActualPreviewSessionUseCase(
    private val repository: ActualPreviewRepository,
) {
    suspend operator fun invoke(session: ActualPreviewSessionRecord): AppResult<Unit> =
        repository.saveSession(session)
}

class ObserveActualPreviewScreenshotsUseCase(
    private val repository: ActualPreviewRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<List<ActualPreviewScreenshotRecord>> =
        repository.observeScreenshots(projectId)
}

class SaveActualPreviewScreenshotUseCase(
    private val repository: ActualPreviewRepository,
) {
    suspend operator fun invoke(screenshot: ActualPreviewScreenshotRecord): AppResult<Unit> =
        repository.saveScreenshot(screenshot)
}

class AnalyzeActualPreviewCompatibilityUseCase(
    private val analyzer: CompatibilityAnalyzer,
    private val storageManager: WorkspaceStorageManager,
    private val storageCapacityProvider: StorageCapacityProvider,
) {
    operator fun invoke(
        project: InspectorProject,
        artifacts: List<ProjectArtifact>,
        decodedManifest: DecodedManifestDocument?,
        isHostInMultiWindowMode: Boolean = false,
        screenWidthDp: Int = 411,
    ): ActualCompatibilityReport {
        val availableBytes = runCatching {
            storageCapacityProvider.availableBytes(storageManager.workspacesRoot)
        }.getOrDefault(0L)
        return analyzer.analyze(
            project = project,
            artifacts = artifacts,
            decodedManifest = decodedManifest,
            storageAvailableBytes = availableBytes,
            isHostInMultiWindowMode = isHostInMultiWindowMode,
            screenWidthDp = screenWidthDp,
        )
    }
}

class EvaluateActualPreviewStrategiesUseCase(
    private val coordinator: ActualPreviewCoordinator,
) {
    operator fun invoke(report: ActualCompatibilityReport?): List<StrategyAvailability> =
        coordinator.evaluateStrategies(report)
}

class BuildActualInstallConsentUseCase(
    private val coordinator: ActualPreviewCoordinator,
) {
    operator fun invoke(report: ActualCompatibilityReport): InstallConsentRequest? =
        coordinator.buildConsentRequest(report)
}

class StartConsentedInstallUseCase(
    private val coordinator: ActualPreviewCoordinator,
) {
    operator fun invoke(
        project: InspectorProject,
        report: ActualCompatibilityReport,
    ): InstallCommitResult = coordinator.startConsentedInstall(project, report)
}

class LaunchActualTargetAppUseCase(
    private val coordinator: ActualPreviewCoordinator,
) {
    operator fun invoke(report: ActualCompatibilityReport): LaunchTargetResult =
        coordinator.launchInstalledTarget(report)
}

class RefreshObservableActualSessionUseCase(
    private val coordinator: ActualPreviewCoordinator,
) {
    operator fun invoke(
        report: ActualCompatibilityReport,
        previousSession: ActualPreviewSessionRecord?,
    ): ActualSessionLifecycleState =
        coordinator.refreshObservableLifecycleState(report, previousSession)
}
