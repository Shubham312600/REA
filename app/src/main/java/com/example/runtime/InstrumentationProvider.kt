package com.example.runtime

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build
import android.os.SystemClock
import com.example.actualpreview.ActualCompatibilityReport
import com.example.actualpreview.ActualPreviewInstallBus
import com.example.actualpreview.ActualPreviewPlatformBridge
import com.example.actualpreview.ObservableProcessStatus
import com.example.actualpreview.PackageInstallBusEvent
import com.example.core.model.InspectorProject
import com.example.extraction.DecodedManifestDocument
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

interface ProviderSessionHandle {
    val supportsPauseResume: Boolean
    fun pause()
    fun resume()
    fun stop()
}

interface InstrumentationProvider {
    val providerId: String
    val providerName: String
    val providerVersion: String

    fun negotiateCapabilities(
        project: InspectorProject,
        compatibilityReport: ActualCompatibilityReport?,
        decodedManifest: DecodedManifestDocument?,
    ): InstrumentationCapabilities

    fun startCollection(
        request: InstrumentationRequest,
        emitEvent: (RawProviderEvent) -> Unit,
        emitDiagnostic: (InstrumentationDiagnostic) -> Unit,
        onTargetExited: (String) -> Unit,
    ): ProviderSessionHandle
}

/**
 * Authorized local probe bus used strictly by the built-in controlled Sample Target (and
 * authorized debug-target test fixtures) when the user explicitly starts a session.
 */
object AuthorizedProbeBus {
    private val activeSessionId = AtomicBoolean(false)
    private val listeners = java.util.concurrent.CopyOnWriteArraySet<(RawProviderEvent) -> Unit>()
    private val _events = MutableSharedFlow<RawProviderEvent>(extraBufferCapacity = 256)
    val events: SharedFlow<RawProviderEvent> = _events.asSharedFlow()

    @Volatile
    var currentAuthorizedPackage: String? = null
        private set

    fun setSessionActive(active: Boolean, targetPackage: String?) {
        currentAuthorizedPackage = if (active) targetPackage else null
        activeSessionId.set(active)
    }

    fun isSessionActive(): Boolean = activeSessionId.get()

    fun addListener(listener: (RawProviderEvent) -> Unit) {
        listeners.add(listener)
    }

    fun removeListener(listener: (RawProviderEvent) -> Unit) {
        listeners.remove(listener)
    }

    fun publishIfAuthorized(event: RawProviderEvent): Boolean {
        if (!activeSessionId.get()) return false
        listeners.forEach { listener -> runCatching { listener(event) } }
        return _events.tryEmit(event)
    }
}

/**
 * Provider 1: Permitted OS Session Telemetry.
 * Works on any compatible target package (API 24-36) using supported PackageInstaller &
 * PackageManager / ActivityManager observation APIs. Never infers or fabricates internal hooks.
 */
class OsSessionTelemetryProvider(
    private val context: Context,
    private val platformBridge: ActualPreviewPlatformBridge,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : InstrumentationProvider {

    override val providerId: String = PROVIDER_ID
    override val providerName: String = "Android OS Session Telemetry"
    override val providerVersion: String = "1.0.0"

    override fun negotiateCapabilities(
        project: InspectorProject,
        compatibilityReport: ActualCompatibilityReport?,
        decodedManifest: DecodedManifestDocument?,
    ): InstrumentationCapabilities {
        val pkg = decodedManifest?.packageName?.takeIf { it.isNotBlank() }
            ?: compatibilityReport?.packageName
            ?: project.packageNameHint
        val isDebuggableManifest = decodedManifest?.application?.debuggable == true
        val minSdk = decodedManifest?.minSdkVersion ?: project.minSdkVersion
        val sdkSupported = minSdk == null || minSdk <= platformBridge.deviceSdkInt()
        val abiSupported = compatibilityReport?.blockingReasons?.none { it.code == "INCOMPATIBLE_ABI" } ?: true
        val isAvailable = !pkg.isNullOrBlank() && sdkSupported && abiSupported

        val unsupportedReasons = buildList {
            if (pkg.isNullOrBlank()) add("Target package name could not be determined.")
            if (!sdkSupported) add("Target minSdk ($minSdk) exceeds device API ${platformBridge.deviceSdkInt()}.")
            if (!abiSupported) add("Target native ABIs are incompatible with this device.")
        }

        val matrix = listOf(
            CategoryCapability(
                category = RuntimeEventCategory.SESSION_LIFECYCLE,
                provenance = if (isAvailable) RuntimeProvenance.OBSERVED else RuntimeProvenance.UNAVAILABLE,
                detail = if (isAvailable) {
                    "Observes PackageInstaller status, installed state, and permitted process checks on API ${platformBridge.deviceSdkInt()}."
                } else {
                    "Requires valid package identity and compatible SDK/ABI."
                },
            ),
            CategoryCapability(
                category = RuntimeEventCategory.METHOD_TRACE,
                provenance = RuntimeProvenance.UNAVAILABLE,
                detail = "Cross-app method tracing is blocked by Android SELinux/sandbox isolation for release APKs on non-rooted devices.",
            ),
            CategoryCapability(
                category = RuntimeEventCategory.EXCEPTION,
                provenance = RuntimeProvenance.UNAVAILABLE,
                detail = "Cross-process uncaught exception streams are not readable without root/ADB or an authorized debug probe.",
            ),
            CategoryCapability(
                category = RuntimeEventCategory.NETWORK_METADATA,
                provenance = RuntimeProvenance.UNAVAILABLE,
                detail = "Network payloads/sockets of external apps are isolated; APK Inspector Studio never injects VPN/MITM proxies implicitly.",
            ),
            CategoryCapability(
                category = RuntimeEventCategory.FILE_DATABASE_METADATA,
                provenance = RuntimeProvenance.UNAVAILABLE,
                detail = "External app private storage (/data/data/<pkg>) is sandboxed and unreadable.",
            ),
            CategoryCapability(
                category = RuntimeEventCategory.UI_CALLBACK,
                provenance = RuntimeProvenance.UNAVAILABLE,
                detail = "UI hierarchy callbacks of unrelated apps are unavailable without prohibited Accessibility Services.",
            ),
            CategoryCapability(
                category = RuntimeEventCategory.CUSTOM_PROBE,
                provenance = RuntimeProvenance.UNAVAILABLE,
                detail = "Custom probes require the Authorized Debug Probe or Built-In Self-Test Target.",
            ),
        )

        return InstrumentationCapabilities(
            providerId = providerId,
            providerName = providerName,
            providerVersion = providerVersion,
            mode = InstrumentationMode.OS_SESSION_TELEMETRY,
            isAvailable = isAvailable,
            supportsPauseResume = true,
            requiresDebuggableTarget = false,
            requiresRoot = false,
            targetPackageName = pkg,
            isTargetDebuggable = isDebuggableManifest,
            categoryMatrix = matrix,
            permissionRequirements = listOf(
                InstrumentationPermissionRequirement(
                    permissionName = "Targeted <queries> (LAUNCHER)",
                    isGranted = true,
                    isRequired = true,
                    rationale = "Checks install and launch readiness without QUERY_ALL_PACKAGES.",
                ),
            ),
            unsupportedReasons = unsupportedReasons,
            feasibilitySummary = "Stock Android allows permitted OS install/launch/process lifecycle telemetry only. Method-level and internal probes are disabled for non-debuggable third-party APKs.",
        )
    }

    override fun startCollection(
        request: InstrumentationRequest,
        emitEvent: (RawProviderEvent) -> Unit,
        emitDiagnostic: (InstrumentationDiagnostic) -> Unit,
        onTargetExited: (String) -> Unit,
    ): ProviderSessionHandle {
        val paused = AtomicBoolean(false)
        val stopped = AtomicBoolean(false)
        val scope = CoroutineScope(SupervisorJob() + ioDispatcher)

        emitEvent(
            RawProviderEvent(
                eventId = "os_start_${UUID.randomUUID()}",
                monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                wallClockEpochMs = System.currentTimeMillis(),
                packageName = request.targetPackageName,
                rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                classOrComponent = "OsSessionTelemetryProvider",
                methodOrAction = "sessionStarted",
                detailText = "Monitoring permitted OS lifecycle events for ${request.targetPackageName}.",
                provenance = RuntimeProvenance.OBSERVED,
            ),
        )

        val jobs = mutableListOf<Job>()

        jobs += scope.launch {
            ActualPreviewInstallBus.events.collect { busEvent ->
                if (stopped.get() || paused.get()) return@collect
                if (busEvent.projectId != request.projectId.value &&
                    busEvent.packageName != request.targetPackageName
                ) {
                    return@collect
                }
                val action = when (busEvent) {
                    is PackageInstallBusEvent.ConfirmationRequired -> "installConfirmationRequired"
                    is PackageInstallBusEvent.Succeeded -> "installSucceeded"
                    is PackageInstallBusEvent.Cancelled -> "installCancelled"
                    is PackageInstallBusEvent.Failed -> "installFailed"
                }
                val detail = when (busEvent) {
                    is PackageInstallBusEvent.ConfirmationRequired -> "System package installer prompt presented."
                    is PackageInstallBusEvent.Succeeded -> "Target package installed cleanly."
                    is PackageInstallBusEvent.Cancelled -> busEvent.message
                    is PackageInstallBusEvent.Failed -> busEvent.message
                }
                emitEvent(
                    RawProviderEvent(
                        eventId = "os_pkg_${UUID.randomUUID()}",
                        monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                        wallClockEpochMs = System.currentTimeMillis(),
                        packageName = busEvent.packageName ?: request.targetPackageName,
                        rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                        classOrComponent = "PackageInstaller",
                        methodOrAction = action,
                        detailText = detail,
                        provenance = RuntimeProvenance.OBSERVED,
                    ),
                )
            }
        }

        jobs += scope.launch {
            var lastStatus: ObservableProcessStatus? = null
            val interval = request.samplingIntervalMs.coerceAtLeast(1_000L)
            while (isActive && !stopped.get()) {
                if (!paused.get()) {
                    val status = platformBridge.observeTargetRuntimeStatus(request.targetPackageName)
                    if (status != lastStatus) {
                        val wasForeground = lastStatus == ObservableProcessStatus.INSTALLED_FOREGROUND_OBSERVED
                        lastStatus = status
                        emitEvent(
                            RawProviderEvent(
                                eventId = "os_proc_${UUID.randomUUID()}",
                                monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                                wallClockEpochMs = System.currentTimeMillis(),
                                packageName = request.targetPackageName,
                                rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                                classOrComponent = "PackageAndProcessObserver",
                                methodOrAction = "state:${status.name.lowercase(Locale.US)}",
                                detailText = "Observed status transition -> ${status.name}",
                                provenance = if (status == ObservableProcessStatus.INSTALLED_FOREGROUND_OBSERVED ||
                                    status == ObservableProcessStatus.NOT_INSTALLED
                                ) {
                                    RuntimeProvenance.OBSERVED
                                } else {
                                    RuntimeProvenance.SAMPLED
                                },
                                isSampled = status == ObservableProcessStatus.INSTALLED_NOT_FOREGROUND ||
                                    status == ObservableProcessStatus.INSTALLED_FOREGROUND_UNOBSERVABLE,
                            ),
                        )
                        if (wasForeground && status == ObservableProcessStatus.INSTALLED_NOT_FOREGROUND) {
                            onTargetExited("Observed foreground process left active state.")
                        }
                    }
                }
                delay(interval)
            }
        }

        return object : ProviderSessionHandle {
            override val supportsPauseResume: Boolean = true
            override fun pause() {
                paused.set(true)
            }

            override fun resume() {
                paused.set(false)
            }

            override fun stop() {
                if (stopped.compareAndSet(false, true)) {
                    emitEvent(
                        RawProviderEvent(
                            eventId = "os_stop_${UUID.randomUUID()}",
                            monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                            wallClockEpochMs = System.currentTimeMillis(),
                            packageName = request.targetPackageName,
                            rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                            classOrComponent = "OsSessionTelemetryProvider",
                            methodOrAction = "sessionStopped",
                            detailText = "OS telemetry session stopped by user.",
                            provenance = RuntimeProvenance.OBSERVED,
                        ),
                    )
                    jobs.forEach { it.cancel() }
                }
            }
        }
    }

    companion object {
        const val PROVIDER_ID = "os_session_telemetry"
    }
}

/**
 * Provider 2: Authorized Debug-Target & Controlled Self-Test Probe.
 * Emits real method/UI/exception/I/O/probe telemetry strictly for our built-in authorized
 * controlled sample target (or explicitly debuggable builds configured with the probe channel),
 * while refusing unprivileged injection into arbitrary release APKs.
 */
class AuthorizedDebugTargetProbeProvider(
    private val context: Context,
    private val platformBridge: ActualPreviewPlatformBridge,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : InstrumentationProvider {

    override val providerId: String = PROVIDER_ID
    override val providerName: String = "Authorized Debug / Self-Test Probe"
    override val providerVersion: String = "1.0.0"

    override fun negotiateCapabilities(
        project: InspectorProject,
        compatibilityReport: ActualCompatibilityReport?,
        decodedManifest: DecodedManifestDocument?,
    ): InstrumentationCapabilities {
        val pkg = decodedManifest?.packageName?.takeIf { it.isNotBlank() }
            ?: compatibilityReport?.packageName
            ?: project.packageNameHint
        val isHostSelfPackage = pkg == context.packageName
        val isManifestDebuggable = decodedManifest?.application?.debuggable == true
        val installedInfo = pkg?.let { p ->
            runCatching {
                @Suppress("DEPRECATION")
                context.packageManager.getApplicationInfo(p, 0)
            }.getOrNull()
        }
        val isInstalledDebuggable = (installedInfo?.flags?.and(ApplicationInfo.FLAG_DEBUGGABLE) ?: 0) != 0
        val isDebuggable = isManifestDebuggable || isInstalledDebuggable || isHostSelfPackage

        // Deeper cross-app method hooking is unavailable for third-party APKs on non-rooted Android;
        // full multi-category probe telemetry IS available for the controlled in-app Self-Test Target.
        val selfTestReady = true
        val supportsExternalDebugTarget = isDebuggable && !isHostSelfPackage

        val unsupportedReasons = buildList {
            if (!isDebuggable) {
                add("Target package '${pkg ?: "unknown"}' is not debuggable (android:debuggable=false); arbitrary release APKs cannot be method-hooked on stock Android.")
            } else if (supportsExternalDebugTarget) {
                add("External debuggable package '$pkg' runs in its own OS UID; deeper method probes require integrating the authorized probe SDK or running the Built-In Self-Test Target.")
            }
        }

        val probeProvenance = if (selfTestReady) RuntimeProvenance.OBSERVED else RuntimeProvenance.UNAVAILABLE

        val matrix = RuntimeEventCategory.entries.map { category ->
            CategoryCapability(
                category = category,
                provenance = probeProvenance,
                detail = when (category) {
                    RuntimeEventCategory.SESSION_LIFECYCLE -> "Observes authorized self-test session start, pause, resume, and exit."
                    RuntimeEventCategory.METHOD_TRACE -> "Measures actual execution duration via System.nanoTime() on controlled probe calls (unavailable for external release APKs)."
                    RuntimeEventCategory.EXCEPTION -> "Captures real caught exceptions inside the controlled probe target."
                    RuntimeEventCategory.NETWORK_METADATA -> "Records sanitized HTTP method/host/status metadata with automatic secret redaction."
                    RuntimeEventCategory.FILE_DATABASE_METADATA -> "Records app-private cache I/O byte counts and measured latencies."
                    RuntimeEventCategory.UI_CALLBACK -> "Observes real Compose/Activity lifecycle callbacks from SampleInstrumentedTargetActivity."
                    RuntimeEventCategory.CUSTOM_PROBE -> "Captures explicit user-triggered probes and burst overload stress tests."
                },
            )
        }

        return InstrumentationCapabilities(
            providerId = providerId,
            providerName = providerName,
            providerVersion = providerVersion,
            mode = InstrumentationMode.SELF_TEST_TARGET,
            isAvailable = selfTestReady,
            supportsPauseResume = true,
            requiresDebuggableTarget = true,
            requiresRoot = false,
            targetPackageName = pkg ?: context.packageName,
            isTargetDebuggable = isDebuggable,
            categoryMatrix = matrix,
            permissionRequirements = listOf(
                InstrumentationPermissionRequirement(
                    permissionName = "No extra OS permissions",
                    isGranted = true,
                    isRequired = false,
                    rationale = "Runs inside APK Inspector Studio's authorized non-exported Sample Target without Accessibility, root, or external app tampering.",
                ),
            ),
            unsupportedReasons = unsupportedReasons,
            feasibilitySummary = if (isDebuggable) {
                "Controlled debug-probe channel ready for authorized Self-Test Target; external release APKs remain restricted by Android sandbox."
            } else {
                "Target APK is release-signed/non-debuggable. Use Built-In Self-Test Target for deep probe verification or OS Session Telemetry for target lifecycle."
            },
        )
    }

    override fun startCollection(
        request: InstrumentationRequest,
        emitEvent: (RawProviderEvent) -> Unit,
        emitDiagnostic: (InstrumentationDiagnostic) -> Unit,
        onTargetExited: (String) -> Unit,
    ): ProviderSessionHandle {
        val paused = AtomicBoolean(false)
        val stopped = AtomicBoolean(false)

        val listener: (RawProviderEvent) -> Unit = { event ->
            if (!stopped.get() && !paused.get()) {
                emitEvent(event)
            }
        }
        AuthorizedProbeBus.addListener(listener)
        AuthorizedProbeBus.setSessionActive(true, request.targetPackageName)

        emitEvent(
            RawProviderEvent(
                eventId = "dbg_start_${UUID.randomUUID()}",
                monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                wallClockEpochMs = System.currentTimeMillis(),
                packageName = request.targetPackageName,
                processId = android.os.Process.myPid(),
                threadName = Thread.currentThread().name,
                rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                classOrComponent = "AuthorizedDebugTargetProbeProvider",
                methodOrAction = "probeChannelOpened",
                detailText = "Authorized probe session armed for ${request.targetPackageName} (API ${Build.VERSION.SDK_INT}).",
                provenance = RuntimeProvenance.OBSERVED,
            ),
        )

        return object : ProviderSessionHandle {
            override val supportsPauseResume: Boolean = true
            override fun pause() {
                paused.set(true)
            }

            override fun resume() {
                paused.set(false)
            }

            override fun stop() {
                if (stopped.compareAndSet(false, true)) {
                    AuthorizedProbeBus.setSessionActive(false, null)
                    AuthorizedProbeBus.removeListener(listener)
                    emitEvent(
                        RawProviderEvent(
                            eventId = "dbg_stop_${UUID.randomUUID()}",
                            monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                            wallClockEpochMs = System.currentTimeMillis(),
                            packageName = request.targetPackageName,
                            processId = android.os.Process.myPid(),
                            threadName = Thread.currentThread().name,
                            rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                            classOrComponent = "AuthorizedDebugTargetProbeProvider",
                            methodOrAction = "probeChannelClosed",
                            detailText = "Authorized probe session stopped.",
                            provenance = RuntimeProvenance.OBSERVED,
                        ),
                    )
                }
            }
        }
    }

    companion object {
        const val PROVIDER_ID = "authorized_debug_probe"
    }
}
