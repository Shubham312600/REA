package com.example.runtime

import android.os.SystemClock
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.AppLogger
import com.example.core.logging.LogLevel
import com.example.domain.repositories.RuntimeInstrumentationRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

data class LiveCollectorSnapshot(
    val activeSession: InstrumentationSessionRecord? = null,
    val totalObservedEvents: Long = 0L,
    val totalDroppedEvents: Long = 0L,
    val lastDiagnostics: List<InstrumentationDiagnostic> = emptyList(),
)

/**
 * Off-UI-thread bounded runtime event collection pipeline:
 * 1. Bounded Channel ingestion with non-blocking backpressure + atomic drop accounting
 * 2. Schema validation & malformed event recovery
 * 3. Monotonic & duplicate timestamp verification
 * 4. Synchronous [PrivacyRedactor] metadata sanitization
 * 5. Micro-batched persistence to Room & storage quota enforcement
 */
class BoundedRuntimeCollector(
    private val repository: RuntimeInstrumentationRepository,
    private val dispatchers: DispatcherProvider,
    private val logger: AppLogger,
) {
    private val collectorScope = CoroutineScope(SupervisorJob() + dispatchers.io)
    private val _liveSnapshot = MutableStateFlow(LiveCollectorSnapshot())
    val liveSnapshot: StateFlow<LiveCollectorSnapshot> = _liveSnapshot.asStateFlow()

    @Volatile
    private var activeChannel: Channel<RawProviderEvent>? = null

    @Volatile
    private var activeProviderHandle: ProviderSessionHandle? = null

    @Volatile
    private var consumerJob: Job? = null

    @Volatile
    private var activeRequest: InstrumentationRequest? = null

    @Volatile
    private var activeSessionRecord: InstrumentationSessionRecord? = null

    private val sequenceCounter = AtomicLong(0L)
    private val observedCounter = AtomicLong(0L)
    private val totalDroppedCounter = AtomicLong(0L)
    private val droppedSinceAccepted = AtomicLong(0L)
    private val acceptingEvents = AtomicBoolean(false)
    private val isStopInProgress = AtomicBoolean(false)

    @Volatile
    private var lastMonotonicNanos: Long = -1L

    @Volatile
    private var lastWallClockMs: Long = -1L

    private val recentDiagnostics = ArrayDeque<InstrumentationDiagnostic>(MAX_DIAGNOSTICS)

    suspend fun startSession(
        provider: InstrumentationProvider,
        capabilities: InstrumentationCapabilities,
        request: InstrumentationRequest,
    ): InstrumentationSessionRecord {
        stopActiveSession(terminalState = RuntimeSessionState.STOPPED, reason = "Replaced by new session")

        acceptingEvents.set(true)
        isStopInProgress.set(false)
        sequenceCounter.set(0L)
        observedCounter.set(0L)
        totalDroppedCounter.set(0L)
        droppedSinceAccepted.set(0L)
        lastMonotonicNanos = -1L
        lastWallClockMs = -1L
        synchronized(recentDiagnostics) { recentDiagnostics.clear() }

        val now = System.currentTimeMillis()
        val initialSession = InstrumentationSessionRecord(
            sessionId = request.sessionId,
            projectId = request.projectId,
            providerId = provider.providerId,
            providerName = provider.providerName,
            providerVersion = provider.providerVersion,
            mode = request.mode,
            targetPackageName = request.targetPackageName,
            state = RuntimeSessionState.ACTIVE,
            supportsPauseResume = capabilities.supportsPauseResume,
            enabledCategories = request.enabledCategories.toList().sortedBy { it.ordinal },
            totalObservedEvents = 0L,
            totalDroppedEvents = 0L,
            startedAtEpochMs = now,
            updatedAtEpochMs = now,
        )
        activeRequest = request
        activeSessionRecord = initialSession
        repository.saveSession(initialSession)
        _liveSnapshot.value = LiveCollectorSnapshot(
            activeSession = initialSession,
            totalObservedEvents = 0L,
            totalDroppedEvents = 0L,
            lastDiagnostics = emptyList(),
        )

        val queueCap = request.queueCapacity.coerceIn(16, 4096)
        val channel = Channel<RawProviderEvent>(capacity = queueCap)
        activeChannel = channel

        val handle = provider.startCollection(
            request = request,
            emitEvent = { raw -> enqueueRawEvent(raw, channel, request) },
            emitDiagnostic = { diag -> recordDiagnostic(diag) },
            onTargetExited = { exitReason ->
                collectorScope.launch {
                    stopActiveSession(
                        terminalState = RuntimeSessionState.TARGET_EXITED,
                        reason = exitReason,
                    )
                }
            },
        )
        activeProviderHandle = handle

        consumerJob = collectorScope.launch {
            drainAndPersistLoop(
                channel = channel,
                provider = provider,
                request = request,
            )
        }
        return initialSession
    }

    private fun enqueueRawEvent(
        raw: RawProviderEvent,
        channel: Channel<RawProviderEvent>,
        request: InstrumentationRequest,
    ) {
        if (!acceptingEvents.get()) return
        // Category filter gate before queuing
        val parsedCat = parseCategoryOrNull(raw.rawCategoryName)
        if (parsedCat != null && request.enabledCategories.isNotEmpty() && parsedCat !in request.enabledCategories) {
            return
        }
        val result = channel.trySend(raw)
        if (result.isFailure) {
            val totalDropped = totalDroppedCounter.incrementAndGet()
            droppedSinceAccepted.incrementAndGet()
            activeSessionRecord = activeSessionRecord?.copy(
                totalDroppedEvents = totalDropped,
                updatedAtEpochMs = System.currentTimeMillis(),
            )
            _liveSnapshot.value = _liveSnapshot.value.copy(
                activeSession = activeSessionRecord,
                totalDroppedEvents = totalDropped,
            )
        }
    }

    private suspend fun drainAndPersistLoop(
        channel: Channel<RawProviderEvent>,
        provider: InstrumentationProvider,
        request: InstrumentationRequest,
    ) {
        val batch = ArrayList<RuntimeEvent>(BATCH_SIZE)
        while (coroutineContext.isActive) {
            val first = channel.receiveCatching().getOrNull() ?: break
            normalizeEvent(first, provider, request)?.let { batch.add(it) }

            while (batch.size < BATCH_SIZE) {
                val next = channel.tryReceive().getOrNull() ?: break
                normalizeEvent(next, provider, request)?.let { batch.add(it) }
            }

            if (batch.isNotEmpty()) {
                flushBatch(batch, request)
                batch.clear()
            }
        }
        // Final drain of remaining buffered items
        while (true) {
            val remaining = channel.tryReceive().getOrNull() ?: break
            normalizeEvent(remaining, provider, request)?.let { batch.add(it) }
            if (batch.size >= BATCH_SIZE) {
                flushBatch(batch, request)
                batch.clear()
            }
        }
        if (batch.isNotEmpty()) {
            flushBatch(batch, request)
            batch.clear()
        }
        // If events were dropped right at the tail after the last accepted event, emit one summary record
        val tailDrops = droppedSinceAccepted.getAndSet(0L)
        if (tailDrops > 0L) {
            val summary = RuntimeEvent(
                eventId = "drop_summary_${UUID.randomUUID()}",
                sessionId = request.sessionId,
                projectId = request.projectId,
                sequenceNumber = sequenceCounter.incrementAndGet(),
                monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                wallClockEpochMs = System.currentTimeMillis(),
                packageName = request.targetPackageName,
                processId = null,
                threadName = null,
                category = RuntimeEventCategory.SESSION_LIFECYCLE,
                classOrComponent = "BoundedRuntimeCollector",
                methodOrAction = "overflowDropSummary",
                durationMicros = null,
                exceptionType = null,
                sanitizedDetail = "$tailDrops trailing event(s) dropped due to collector backpressure.",
                providerId = provider.providerId,
                providerVersion = provider.providerVersion,
                provenance = RuntimeProvenance.SAMPLED,
                droppedSincePrevious = tailDrops,
                diagnosticFlags = listOf(RuntimeDiagnosticFlag.DROPPED_OVERFLOW_SUMMARY),
            )
            flushBatch(listOf(summary), request)
        }
    }

    internal fun normalizeEvent(
        raw: RawProviderEvent,
        provider: InstrumentationProvider,
        request: InstrumentationRequest,
    ): RuntimeEvent? {
        val flags = ArrayList<RuntimeDiagnosticFlag>()
        val parsedCat = parseCategoryOrNull(raw.rawCategoryName)
        val effectiveCategory = if (parsedCat != null) {
            parsedCat
        } else {
            flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
            recordDiagnostic(
                InstrumentationDiagnostic(
                    code = "MALFORMED_CATEGORY",
                    severity = "WARNING",
                    message = "Provider emitted unknown category '${raw.rawCategoryName}'.",
                ),
            )
            RuntimeEventCategory.CUSTOM_PROBE
        }

        if (request.enabledCategories.isNotEmpty() && effectiveCategory !in request.enabledCategories) {
            return null
        }

        val cleanPackage = raw.packageName?.takeIf { it.isNotBlank() } ?: run {
            flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
            request.targetPackageName
        }

        val effectiveMono = if (raw.monotonicNanos > 0L) {
            if (lastMonotonicNanos > 0L) {
                if (raw.monotonicNanos == lastMonotonicNanos) {
                    flags += RuntimeDiagnosticFlag.DUPLICATE_TIMESTAMP
                } else if (raw.monotonicNanos < lastMonotonicNanos) {
                    flags += RuntimeDiagnosticFlag.OUT_OF_ORDER_TIMESTAMP
                }
            }
            lastMonotonicNanos = maxOf(lastMonotonicNanos, raw.monotonicNanos)
            raw.monotonicNanos
        } else {
            flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
            SystemClock.elapsedRealtimeNanos()
        }

        val effectiveWall = if (raw.wallClockEpochMs > 0L) {
            raw.wallClockEpochMs
        } else {
            flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
            System.currentTimeMillis()
        }

        lastWallClockMs = maxOf(lastWallClockMs, effectiveWall)

        val safeDuration = when {
            raw.durationMicros == null -> null
            raw.durationMicros < 0L -> {
                flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
                null
            }
            else -> raw.durationMicros
        }

        val sanitizedDetail = PrivacyRedactor.sanitize(raw.detailText)
        val sanitizedMethod = PrivacyRedactor.sanitize(raw.methodOrAction)
        val sanitizedClass = PrivacyRedactor.sanitize(raw.classOrComponent)
        val sanitizedException = PrivacyRedactor.sanitize(raw.exceptionType)
        val sanitizedDexFile = raw.dexFileName?.trim()?.takeIf { it.isNotBlank() && it.length <= 128 }
        val sanitizedMethodDesc = raw.methodDescriptor?.trim()?.takeIf { it.startsWith("(") && it.length <= 256 }

        val safeDexMethodIndex = when {
            raw.dexMethodIndex == null -> null
            raw.dexMethodIndex < 0 -> {
                flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
                null
            }
            else -> raw.dexMethodIndex
        }
        val safeInstructionOffset = when {
            raw.instructionOffset == null -> null
            raw.instructionOffset < 0 -> {
                flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
                null
            }
            else -> raw.instructionOffset
        }
        val safeSourceLineHint = when {
            raw.sourceLineHint == null -> null
            raw.sourceLineHint <= 0 -> {
                flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
                null
            }
            else -> raw.sourceLineHint
        }
        val safeTargetVersionCode = raw.targetPackageVersionCode?.takeIf { it > 0L }

        if (sanitizedDetail.wasRedacted ||
            sanitizedMethod.wasRedacted ||
            sanitizedClass.wasRedacted ||
            sanitizedException.wasRedacted
        ) {
            flags += RuntimeDiagnosticFlag.PRIVACY_REDACTED
        }

        val actionText = sanitizedMethod.sanitizedText?.takeIf { it.isNotBlank() } ?: run {
            flags += RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED
            "malformed_action_recovered"
        }

        if (raw.isSampled || raw.provenance == RuntimeProvenance.SAMPLED) {
            flags += RuntimeDiagnosticFlag.SAMPLED_BY_POLICY
        }

        val dropsBeforeThis = droppedSinceAccepted.getAndSet(0L)
        if (dropsBeforeThis > 0L) {
            flags += RuntimeDiagnosticFlag.DROPPED_OVERFLOW_SUMMARY
        }

        val seq = sequenceCounter.incrementAndGet()
        observedCounter.incrementAndGet()

        return RuntimeEvent(
            eventId = raw.eventId?.takeIf { it.isNotBlank() } ?: "evt_${request.sessionId}_$seq",
            schemaVersion = RuntimeEvent.CURRENT_SCHEMA_VERSION,
            sessionId = request.sessionId,
            projectId = request.projectId,
            sequenceNumber = seq,
            monotonicNanos = effectiveMono,
            wallClockEpochMs = effectiveWall,
            packageName = cleanPackage,
            targetPackageVersionCode = safeTargetVersionCode,
            processId = raw.processId,
            threadName = raw.threadName?.take(48),
            category = effectiveCategory,
            classOrComponent = sanitizedClass.sanitizedText,
            methodOrAction = actionText,
            dexFileName = sanitizedDexFile,
            dexMethodIndex = safeDexMethodIndex,
            methodDescriptor = sanitizedMethodDesc,
            instructionOffset = safeInstructionOffset,
            sourceLineHint = safeSourceLineHint,
            durationMicros = safeDuration,
            exceptionType = sanitizedException.sanitizedText,
            sanitizedDetail = sanitizedDetail.sanitizedText,
            providerId = provider.providerId,
            providerVersion = provider.providerVersion,
            provenance = raw.provenance,
            droppedSincePrevious = dropsBeforeThis,
            diagnosticFlags = if (flags.isEmpty()) listOf(RuntimeDiagnosticFlag.NONE) else flags.distinct(),
            providerDiagnosticsNote = PrivacyRedactor.sanitize(raw.providerDiagnosticsNote).sanitizedText,
        )
    }

    private suspend fun flushBatch(
        events: List<RuntimeEvent>,
        request: InstrumentationRequest,
    ) {
        val appendResult = repository.appendEventsBatch(
            projectId = request.projectId,
            events = events,
            maxEventsForProject = request.maxStoredEventsPerProject,
        )
        if (appendResult is AppResult.Success && appendResult.value > 0) {
            recordDiagnostic(
                InstrumentationDiagnostic(
                    code = "STORAGE_QUOTA_TRIMMED",
                    severity = "INFO",
                    message = "Pruned ${appendResult.value} older trace event(s) to enforce ${request.maxStoredEventsPerProject}-event project quota.",
                ),
            )
        } else if (appendResult is AppResult.Failure) {
            logger.logError(TAG, appendResult.error)
        }

        val current = activeSessionRecord?.copy(
            totalObservedEvents = observedCounter.get(),
            totalDroppedEvents = totalDroppedCounter.get(),
            updatedAtEpochMs = System.currentTimeMillis(),
            diagnosticsSummary = snapshotDiagnosticsText(),
        )
        if (current != null) {
            activeSessionRecord = current
            repository.saveSession(current)
            _liveSnapshot.value = _liveSnapshot.value.copy(
                activeSession = current,
                totalObservedEvents = observedCounter.get(),
                totalDroppedEvents = totalDroppedCounter.get(),
                lastDiagnostics = synchronized(recentDiagnostics) { recentDiagnostics.toList() },
            )
        }
    }

    suspend fun pauseSession() {
        val handle = activeProviderHandle ?: return
        if (!handle.supportsPauseResume) return
        handle.pause()
        val updated = activeSessionRecord?.copy(
            state = RuntimeSessionState.PAUSED,
            updatedAtEpochMs = System.currentTimeMillis(),
        ) ?: return
        activeSessionRecord = updated
        repository.saveSession(updated)
        _liveSnapshot.value = _liveSnapshot.value.copy(activeSession = updated)
    }

    suspend fun resumeSession() {
        val handle = activeProviderHandle ?: return
        if (!handle.supportsPauseResume) return
        handle.resume()
        val updated = activeSessionRecord?.copy(
            state = RuntimeSessionState.ACTIVE,
            updatedAtEpochMs = System.currentTimeMillis(),
        ) ?: return
        activeSessionRecord = updated
        repository.saveSession(updated)
        _liveSnapshot.value = _liveSnapshot.value.copy(activeSession = updated)
    }

    suspend fun stopActiveSession(
        terminalState: RuntimeSessionState = RuntimeSessionState.STOPPED,
        reason: String? = null,
    ) {
        if (!isStopInProgress.compareAndSet(false, true)) return
        val session = activeSessionRecord
        val handle = activeProviderHandle
        val channel = activeChannel
        val job = consumerJob

        if (session != null && !session.state.isTerminalState()) {
            val stopping = session.copy(
                state = RuntimeSessionState.STOPPING,
                updatedAtEpochMs = System.currentTimeMillis(),
            )
            activeSessionRecord = stopping
            repository.saveSession(stopping)
        }

        runCatching { handle?.stop() }
        acceptingEvents.set(false)
        channel?.close()
        runCatching { job?.join() }

        activeProviderHandle = null
        activeChannel = null
        consumerJob = null

        if (session != null) {
            val now = System.currentTimeMillis()
            val finalRecord = session.copy(
                state = terminalState,
                totalObservedEvents = observedCounter.get(),
                totalDroppedEvents = totalDroppedCounter.get(),
                updatedAtEpochMs = now,
                endedAtEpochMs = now,
                lastFailureReason = reason,
                diagnosticsSummary = snapshotDiagnosticsText(),
            )
            activeSessionRecord = finalRecord
            repository.saveSession(finalRecord)
            _liveSnapshot.value = LiveCollectorSnapshot(
                activeSession = finalRecord,
                totalObservedEvents = observedCounter.get(),
                totalDroppedEvents = totalDroppedCounter.get(),
                lastDiagnostics = synchronized(recentDiagnostics) { recentDiagnostics.toList() },
            )
        }
        logger.log(LogLevel.INFO, TAG, "Stopped instrumentation session id=${session?.sessionId} state=$terminalState")
    }

    private fun recordDiagnostic(diag: InstrumentationDiagnostic) {
        synchronized(recentDiagnostics) {
            if (recentDiagnostics.size >= MAX_DIAGNOSTICS) {
                recentDiagnostics.removeFirst()
            }
            recentDiagnostics.addLast(diag)
        }
        _liveSnapshot.value = _liveSnapshot.value.copy(
            lastDiagnostics = synchronized(recentDiagnostics) { recentDiagnostics.toList() },
        )
    }

    private fun snapshotDiagnosticsText(): List<String> = synchronized(recentDiagnostics) {
        recentDiagnostics.map { "${it.code}: ${it.message}" }
    }

    private fun parseCategoryOrNull(raw: String): RuntimeEventCategory? =
        runCatching { RuntimeEventCategory.valueOf(raw.trim().uppercase()) }.getOrNull()

    private fun RuntimeSessionState.isTerminalState(): Boolean =
        this == RuntimeSessionState.STOPPED ||
            this == RuntimeSessionState.TARGET_EXITED ||
            this == RuntimeSessionState.INTERRUPTED ||
            this == RuntimeSessionState.FAILED ||
            this == RuntimeSessionState.UNSUPPORTED

    companion object {
        private const val TAG = "BoundedRuntimeCollector"
        private const val BATCH_SIZE = 40
        private const val MAX_DIAGNOSTICS = 25
    }
}
