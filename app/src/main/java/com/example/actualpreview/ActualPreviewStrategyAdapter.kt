package com.example.actualpreview

import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import java.io.File

interface ActualPreviewStrategyAdapter {
    val strategyType: ExecutionStrategyType
    fun evaluateAvailability(report: ActualCompatibilityReport?): StrategyAvailability
}

data class VirtualEnvironmentProbeResult(
    val isAvailable: Boolean,
    val providerName: String,
    val statusBadge: String,
    val summary: String,
    val feasibilityNote: String,
)

interface VirtualEnvironmentProvider {
    val providerId: String
    val providerName: String
    fun probeDeviceSupport(): VirtualEnvironmentProbeResult
}

/**
 * Default non-rooted stock Android probe: honestly reports that no Play-compliant, actively
 * maintained embedded virtual Android OS SDK exists for arbitrary third-party APKs inside
 * an unprivileged user-space app.
 */
class StockAndroidNoVirtualEnvProvider : VirtualEnvironmentProvider {
    override val providerId: String = "stock_android_none"
    override val providerName: String = "No Embedded Virtual Android Runtime Available"

    override fun probeDeviceSupport(): VirtualEnvironmentProbeResult = VirtualEnvironmentProbeResult(
        isAvailable = false,
        providerName = providerName,
        statusBadge = "Unavailable",
        summary = "Isolated in-app virtual Android containerization is unavailable on standard non-rooted devices.",
        feasibilityNote = MANDATORY_FEASIBILITY_NOTE,
    )

    companion object {
        const val MANDATORY_FEASIBILITY_NOTE: String =
            "Feasibility Gate (Strategy B): Standard non-rooted Android (API 24–36) has no Play-compliant, actively maintained SDK capable of safely virtualizing arbitrary third-party APKs inside another app's process. " +
                "Container engines such as VirtualApp/BlackBox/Box64-style user-space Binder proxies rely on hidden framework APIs, break across Android 12–16 ART/Binder changes, bypass SELinux/sandbox isolation boundaries, and carry restrictive/abandoned maintenance status. " +
                "APK Inspector Studio preserves this pluggable provider interface without simulating or faking virtual execution."
    }
}

class AndroidPackageInstallLaunchAdapter : ActualPreviewStrategyAdapter {
    override val strategyType: ExecutionStrategyType = ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH

    override fun evaluateAvailability(report: ActualCompatibilityReport?): StrategyAvailability {
        if (report == null) {
            return StrategyAvailability(
                strategy = strategyType,
                available = false,
                title = "Strategy A: Android Install & Launch",
                statusBadge = "Pending Check",
                summary = "Run pre-launch compatibility verification to inspect SDK, ABI, signing, and split bundle readiness.",
            )
        }
        val blocking = report.blockingReasons
        return if (blocking.isEmpty()) {
            val detail = when {
                report.canLaunchInstalledTarget ->
                    "Target package is installed with matching signing certificate and ready to launch as a separate Android app."
                !report.canRequestPackageInstalls ->
                    "Compatible for ${report.splitSetStatus.label}. Enable \"Install unknown apps\" for APK Inspector Studio, then review consent to install."
                else ->
                    "Compatible (${report.splitSetStatus.label}, ${report.installableApkCount} APK file(s)). Requires explicit user consent and Android system install confirmation."
            }
            StrategyAvailability(
                strategy = strategyType,
                available = true,
                title = "Strategy A: Android Install & Launch",
                statusBadge = if (report.installedPackagePresent) "Installed & Ready" else "Supported",
                summary = detail,
            )
        } else {
            StrategyAvailability(
                strategy = strategyType,
                available = false,
                title = "Strategy A: Android Install & Launch",
                statusBadge = "Blocked",
                summary = blocking.first().detail,
            )
        }
    }
}

class IsolatedVirtualEnvironmentAdapter(
    private val provider: VirtualEnvironmentProvider = StockAndroidNoVirtualEnvProvider(),
) : ActualPreviewStrategyAdapter {
    override val strategyType: ExecutionStrategyType = ExecutionStrategyType.ISOLATED_VIRTUAL_ENVIRONMENT

    override fun evaluateAvailability(report: ActualCompatibilityReport?): StrategyAvailability {
        val probe = provider.probeDeviceSupport()
        return StrategyAvailability(
            strategy = strategyType,
            available = probe.isAvailable,
            title = "Strategy B: Isolated Virtual Environment",
            statusBadge = probe.statusBadge,
            summary = probe.summary,
            feasibilityNote = probe.feasibilityNote,
        )
    }
}

class UnsupportedFallbackAdapter : ActualPreviewStrategyAdapter {
    override val strategyType: ExecutionStrategyType = ExecutionStrategyType.UNSUPPORTED

    override fun evaluateAvailability(report: ActualCompatibilityReport?): StrategyAvailability {
        val isBlocked = report?.hasBlockingIssues == true
        return StrategyAvailability(
            strategy = strategyType,
            available = true,
            title = "Strategy C: Static & Reconstructed Fallback",
            statusBadge = if (isBlocked) "Active Fallback" else "Always Available",
            summary = if (isBlocked) {
                "Device or APK restrictions block safe live launch (${report?.blockingReasons?.firstOrNull()?.title ?: "Incompatible"}). Use Reconstructed Preview or Code Explorer without executing target code."
            } else {
                "If live execution is unsupported or declined, Reconstructed Preview and static Code Explorer remain fully available."
            },
        )
    }
}

class ActualPreviewCoordinator(
    private val storageManager: WorkspaceStorageManager,
    private val platformBridge: ActualPreviewPlatformBridge,
    private val compatibilityAnalyzer: CompatibilityAnalyzer,
    private val virtualEnvironmentProvider: VirtualEnvironmentProvider = StockAndroidNoVirtualEnvProvider(),
) {
    private val strategyA = AndroidPackageInstallLaunchAdapter()
    private val strategyB = IsolatedVirtualEnvironmentAdapter(virtualEnvironmentProvider)
    private val strategyC = UnsupportedFallbackAdapter()

    fun evaluateStrategies(report: ActualCompatibilityReport?): List<StrategyAvailability> =
        listOf(
            strategyA.evaluateAvailability(report),
            strategyB.evaluateAvailability(report),
            strategyC.evaluateAvailability(report),
        )

    fun buildConsentRequest(report: ActualCompatibilityReport): InstallConsentRequest? {
        if (!report.canInstallOrUpdate) return null
        val pkg = report.packageName ?: return null
        val versionLabel = buildString {
            append(report.versionName ?: "Unknown")
            if (report.versionCode != null) {
                append(" (${report.versionCode})")
            }
        }
        return InstallConsentRequest(
            packageName = pkg,
            appLabel = report.appLabel,
            versionLabel = versionLabel,
            signingCertSha256 = report.signingCertSha256,
            installableArtifactCount = report.installableApkCount,
            totalBytes = report.storageRequiredBytes / 2L,
            requestedPermissions = report.requestedPermissions,
            isSameSignerUpdate = report.installedPackagePresent &&
                report.signatureConflictStatus == SignatureConflictStatus.MATCHING_SIGNATURE,
            splitSetStatus = report.splitSetStatus,
        )
    }

    fun startConsentedInstall(
        project: InspectorProject,
        report: ActualCompatibilityReport,
    ): InstallCommitResult {
        if (!report.canInstallOrUpdate) {
            val reason = report.blockingReasons.firstOrNull()?.detail
                ?: "Target APK is blocked by pre-launch compatibility checks."
            return InstallCommitResult.Failed(reason)
        }
        val projectDirResult = storageManager.resolveProjectWorkingDirectory(project.id.value)
        val projectDir = (projectDirResult as? AppResult.Success)?.value
            ?: return InstallCommitResult.Failed("App-private project directory is unavailable.")

        val apkFiles = report.installableRelativePaths.mapNotNull { relPath ->
            val resolved = SafePathValidator.resolveSafeChild(projectDir, relPath)
            (resolved as? AppResult.Success)?.value?.takeIf { it.exists() && it.isFile }
        }
        if (apkFiles.size != report.installableRelativePaths.size || apkFiles.isEmpty()) {
            return InstallCommitResult.Failed("One or more staged APK artifacts are missing on disk.")
        }

        return platformBridge.commitPackageInstallerSession(
            projectId = project.id,
            packageName = report.packageName,
            apkFiles = apkFiles,
        )
    }

    fun launchInstalledTarget(report: ActualCompatibilityReport): LaunchTargetResult {
        if (!report.canLaunchInstalledTarget) {
            return LaunchTargetResult.Failed(
                report.blockingReasons.firstOrNull()?.detail
                    ?: "Target package is not installed with a matching signing certificate.",
            )
        }
        val pkg = report.packageName
            ?: return LaunchTargetResult.Failed("Target package name is unknown.")
        return platformBridge.launchTargetApp(pkg)
    }

    fun refreshObservableLifecycleState(
        report: ActualCompatibilityReport,
        previousSession: ActualPreviewSessionRecord?,
        nowEpochMs: Long = System.currentTimeMillis(),
    ): ActualSessionLifecycleState {
        if (report.hasBlockingIssues) {
            return ActualSessionLifecycleState.UNSUPPORTED
        }
        val pkg = report.packageName ?: return ActualSessionLifecycleState.UNSUPPORTED
        val observable = platformBridge.observeTargetRuntimeStatus(pkg)

        if (previousSession?.state == ActualSessionLifecycleState.SESSION_ENDED &&
            observable == ObservableProcessStatus.NOT_INSTALLED
        ) {
            return ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION
        }

        return when (observable) {
            ObservableProcessStatus.NOT_INSTALLED -> {
                if (previousSession?.state == ActualSessionLifecycleState.INSTALLING) {
                    ActualSessionLifecycleState.INSTALLING
                } else {
                    ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION
                }
            }

            ObservableProcessStatus.INSTALLED_FOREGROUND_OBSERVED -> {
                ActualSessionLifecycleState.LAUNCHED_OBSERVED
            }

            ObservableProcessStatus.INSTALLED_NOT_FOREGROUND,
            ObservableProcessStatus.INSTALLED_FOREGROUND_UNOBSERVABLE -> {
                when (previousSession?.state) {
                    ActualSessionLifecycleState.SESSION_ENDED -> ActualSessionLifecycleState.SESSION_ENDED
                    ActualSessionLifecycleState.LAUNCH_REQUESTED -> {
                        // On modern Android, cross-app foreground processes are not directly readable via ActivityManager;
                        // once launch was requested and the user returns to the inspector, report Ready rather than
                        // keeping a stale "running" assumption unless recently observed.
                        val recentLaunch = (nowEpochMs - (previousSession.lastLaunchRequestedAtEpochMs ?: 0L)) in 0L..120_000L
                        if (recentLaunch && observable == ObservableProcessStatus.INSTALLED_FOREGROUND_OBSERVED) {
                            ActualSessionLifecycleState.LAUNCHED_OBSERVED
                        } else {
                            ActualSessionLifecycleState.READY
                        }
                    }

                    ActualSessionLifecycleState.LAUNCHED_OBSERVED -> {
                        // Never assume target process is still running on resume when not demonstrably foreground.
                        ActualSessionLifecycleState.READY
                    }

                    else -> ActualSessionLifecycleState.READY
                }
            }
        }
    }

    fun resolveProjectApkArtifacts(
        projectId: com.example.core.model.ProjectId,
        artifacts: List<ProjectArtifact>,
    ): List<File> {
        val dir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as? AppResult.Success)?.value
            ?: return emptyList()
        return artifacts.mapNotNull { art ->
            (SafePathValidator.resolveSafeChild(dir, art.relativePrivatePath) as? AppResult.Success)?.value
        }
    }
}
