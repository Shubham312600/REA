package com.example.domain.usecases

import android.net.Uri
import com.example.actualpreview.ActualCompatibilityReport
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.domain.repositories.RuntimeInstrumentationRepository
import com.example.extraction.DecodedManifestDocument
import com.example.runtime.BoundedRuntimeCollector
import com.example.runtime.InstrumentationCapabilities
import com.example.runtime.InstrumentationSessionRecord
import com.example.runtime.LiveCollectorSnapshot
import com.example.runtime.RuntimeConsentRequest
import com.example.runtime.RuntimeEvent
import com.example.runtime.RuntimeEventCategory
import com.example.runtime.RuntimeInstrumentationCoordinator
import com.example.runtime.RuntimeSessionState
import com.example.runtime.RuntimeTraceExporter
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

class ObserveRuntimeSessionsUseCase(
    private val repository: RuntimeInstrumentationRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<List<InstrumentationSessionRecord>> =
        repository.observeSessionsForProject(projectId)
}

class ObserveRuntimeEventsUseCase(
    private val repository: RuntimeInstrumentationRepository,
) {
    operator fun invoke(projectId: ProjectId, limit: Int = 500): Flow<List<RuntimeEvent>> =
        repository.observeEventsForProject(projectId, limit)
}

class ObserveLiveCollectorSnapshotUseCase(
    private val collector: BoundedRuntimeCollector,
) {
    operator fun invoke(): StateFlow<LiveCollectorSnapshot> = collector.liveSnapshot
}

class NegotiateRuntimeCapabilitiesUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    operator fun invoke(
        project: InspectorProject,
        compatibilityReport: ActualCompatibilityReport?,
        decodedManifest: DecodedManifestDocument?,
    ): List<InstrumentationCapabilities> =
        coordinator.negotiateCapabilities(project, compatibilityReport, decodedManifest)
}

class BuildRuntimeConsentRequestUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    operator fun invoke(
        project: InspectorProject,
        capabilities: InstrumentationCapabilities,
        selectedCategories: Set<RuntimeEventCategory>,
    ): RuntimeConsentRequest? =
        coordinator.buildConsentRequest(project, capabilities, selectedCategories)
}

class StartRuntimeInstrumentationUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    suspend operator fun invoke(
        project: InspectorProject,
        capabilities: InstrumentationCapabilities,
        consentRequest: RuntimeConsentRequest,
    ): Result<InstrumentationSessionRecord> =
        coordinator.startSession(project, capabilities, consentRequest)
}

class PauseRuntimeInstrumentationUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    suspend operator fun invoke() = coordinator.pauseSession()
}

class ResumeRuntimeInstrumentationUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    suspend operator fun invoke() = coordinator.resumeSession()
}

class StopRuntimeInstrumentationUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    suspend operator fun invoke(
        terminalState: RuntimeSessionState = RuntimeSessionState.STOPPED,
        reason: String? = null,
    ) = coordinator.stopSession(terminalState, reason)
}

class ReconcileRuntimeSessionsUseCase(
    private val coordinator: RuntimeInstrumentationCoordinator,
) {
    suspend operator fun invoke(projectId: ProjectId) =
        coordinator.reconcileAfterProcessRestartOrResume(projectId)
}

class ClearRuntimeTracesUseCase(
    private val repository: RuntimeInstrumentationRepository,
) {
    suspend operator fun invoke(projectId: ProjectId): AppResult<Unit> =
        repository.clearTracesForProject(projectId)
}

class ExportRuntimeTracesUseCase(
    private val repository: RuntimeInstrumentationRepository,
    private val exporter: RuntimeTraceExporter,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        projectName: String,
        destinationUri: Uri,
        sessions: List<InstrumentationSessionRecord>,
    ): AppResult<Int> {
        val events = repository.getAllEventsForProject(projectId)
        return exporter.exportSanitizedJsonlToUri(
            destinationUri = destinationUri,
            projectName = projectName,
            sessions = sessions,
            events = events,
        )
    }
}
