package com.example.runtime

import com.example.actualpreview.ActualCompatibilityReport
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.domain.repositories.RuntimeInstrumentationRepository
import com.example.extraction.DecodedManifestDocument
import java.util.UUID

class RuntimeInstrumentationCoordinator(
    private val providers: List<InstrumentationProvider>,
    private val collector: BoundedRuntimeCollector,
    private val repository: RuntimeInstrumentationRepository,
) {
    fun negotiateCapabilities(
        project: InspectorProject,
        compatibilityReport: ActualCompatibilityReport?,
        decodedManifest: DecodedManifestDocument?,
    ): List<InstrumentationCapabilities> =
        providers.map { it.negotiateCapabilities(project, compatibilityReport, decodedManifest) }

    fun findProvider(providerId: String): InstrumentationProvider? =
        providers.firstOrNull { it.providerId == providerId }

    fun buildConsentRequest(
        project: InspectorProject,
        capabilities: InstrumentationCapabilities,
        selectedCategories: Set<RuntimeEventCategory>,
        storageQuotaEvents: Int = InstrumentationRequest.DEFAULT_MAX_EVENTS_PER_PROJECT,
    ): RuntimeConsentRequest? {
        if (!capabilities.isAvailable) return null
        val allowed = selectedCategories.intersect(capabilities.supportedCategories)
        if (allowed.isEmpty()) return null
        return RuntimeConsentRequest(
            projectId = project.id,
            targetPackageName = capabilities.targetPackageName ?: project.packageNameHint ?: "unknown",
            capabilities = capabilities,
            mode = capabilities.mode,
            enabledCategories = allowed,
            redactionGuarantee = "Metadata-only by default: Bearer/JWT tokens, cookies, passwords, emails, and query strings are automatically redacted prior to persistence.",
            storageQuotaEvents = storageQuotaEvents,
        )
    }

    suspend fun startSession(
        project: InspectorProject,
        capabilities: InstrumentationCapabilities,
        consentRequest: RuntimeConsentRequest,
        queueCapacity: Int = InstrumentationRequest.DEFAULT_QUEUE_CAPACITY,
    ): Result<InstrumentationSessionRecord> {
        val provider = findProvider(capabilities.providerId)
            ?: return Result.failure(IllegalStateException("Provider '${capabilities.providerId}' is not registered."))
        if (!capabilities.isAvailable) {
            return Result.failure(
                IllegalStateException(
                    capabilities.unsupportedReasons.firstOrNull()
                        ?: "Selected instrumentation mode is unavailable on this device/target.",
                ),
            )
        }
        val missingRequired = capabilities.permissionRequirements.firstOrNull { it.isRequired && !it.isGranted }
        if (missingRequired != null) {
            return Result.failure(
                IllegalStateException("Required permission missing: ${missingRequired.permissionName}. ${missingRequired.rationale}"),
            )
        }

        val sessionId = "rt_${UUID.randomUUID().toString().take(12)}"
        val request = InstrumentationRequest(
            sessionId = sessionId,
            projectId = project.id,
            targetPackageName = consentRequest.targetPackageName,
            mode = consentRequest.mode,
            enabledCategories = consentRequest.enabledCategories,
            queueCapacity = queueCapacity,
            maxStoredEventsPerProject = consentRequest.storageQuotaEvents,
            launchSelfTestTarget = capabilities.providerId == AuthorizedDebugTargetProbeProvider.PROVIDER_ID,
        )
        val started = collector.startSession(provider, capabilities, request)
        return Result.success(started)
    }

    suspend fun pauseSession() = collector.pauseSession()

    suspend fun resumeSession() = collector.resumeSession()

    suspend fun stopSession(
        terminalState: RuntimeSessionState = RuntimeSessionState.STOPPED,
        reason: String? = null,
    ) = collector.stopActiveSession(terminalState = terminalState, reason = reason)

    /**
     * Reconciles persisted session status against live in-memory collector state so
     * inspector process death never leaves a phantom ACTIVE/PAUSED status.
     */
    suspend fun reconcileAfterProcessRestartOrResume(projectId: ProjectId) {
        val liveSession = collector.liveSnapshot.value.activeSession
        val persistedLatest = repository.getLatestSessionForProject(projectId) ?: return
        val wasPersistedActive = persistedLatest.state == RuntimeSessionState.ACTIVE ||
            persistedLatest.state == RuntimeSessionState.PAUSED ||
            persistedLatest.state == RuntimeSessionState.STOPPING

        if (wasPersistedActive && liveSession?.sessionId != persistedLatest.sessionId) {
            val now = System.currentTimeMillis()
            val interrupted = persistedLatest.copy(
                state = RuntimeSessionState.INTERRUPTED,
                updatedAtEpochMs = now,
                endedAtEpochMs = now,
                lastFailureReason = "Inspector process terminated or restarted while session was active; trace collection ended safely.",
            )
            repository.saveSession(interrupted)
        }
    }
}
