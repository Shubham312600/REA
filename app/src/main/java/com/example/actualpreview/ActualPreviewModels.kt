package com.example.actualpreview

import com.example.core.model.ProjectId

enum class ExecutionStrategyType(val label: String) {
    ANDROID_PACKAGE_INSTALL_LAUNCH("Strategy A: Android Install & Launch"),
    ISOLATED_VIRTUAL_ENVIRONMENT("Strategy B: Isolated Virtual Environment"),
    UNSUPPORTED("Strategy C: Unsupported / Blocked"),
}

enum class ActualSessionLifecycleState(val label: String) {
    NOT_PREPARED("Not Prepared"),
    COMPATIBILITY_CHECKING("Checking Compatibility"),
    AWAITING_USER_CONFIRMATION("Awaiting User Confirmation"),
    INSTALLING("Installing"),
    INSTALL_FAILED("Install Failed"),
    READY("Ready"),
    LAUNCH_REQUESTED("Launch Requested"),
    LAUNCHED_OBSERVED("Launched / Observed"),
    SESSION_ENDED("Session Ended"),
    UNSUPPORTED("Unsupported"),
    ;

    val isTerminalOrStopped: Boolean
        get() = this == SESSION_ENDED || this == UNSUPPORTED || this == INSTALL_FAILED
}

enum class SignatureConflictStatus(val label: String) {
    NOT_INSTALLED("Not Installed"),
    MATCHING_SIGNATURE("Matching Signer"),
    SIGNATURE_MISMATCH("Signature Conflict"),
    UNKNOWN_SIGNATURE("Signature Unknown"),
}

enum class SplitSetStatus(val label: String) {
    SINGLE_APK("Single APK"),
    COMPLETE_SPLIT_SET("Complete Split Set"),
    INCOMPLETE_SPLIT_SET("Incomplete Split Set"),
}

enum class ScreenshotSource(val label: String) {
    PHOTO_PICKER("Photo Picker"),
    MEDIA_PROJECTION("MediaProjection"),
}

enum class CompatibilitySeverity {
    BLOCKING,
    WARNING,
    INFO,
}

data class CompatibilityIssue(
    val code: String,
    val title: String,
    val detail: String,
    val severity: CompatibilitySeverity,
)

data class MultiWindowAssessment(
    val supported: Boolean,
    val statusLabel: String,
    val explanation: String,
)

data class InstalledPackageSnapshot(
    val packageName: String,
    val versionCode: Long,
    val versionName: String?,
    val signingCertSha256s: List<String>,
    val hasLaunchIntent: Boolean,
    val isCurrentlyInForeground: Boolean? = null,
)

data class ActualCompatibilityReport(
    val projectId: ProjectId,
    val packageName: String?,
    val appLabel: String?,
    val versionName: String?,
    val versionCode: Long?,
    val minSdk: Int?,
    val targetSdk: Int?,
    val deviceSdkInt: Int,
    val requestedPermissions: List<String>,
    val apkAbis: List<String>,
    val deviceSupportedAbis: List<String>,
    val signingCertSha256: String?,
    val splitSetStatus: SplitSetStatus,
    val installableApkCount: Int,
    val installableRelativePaths: List<String>,
    val missingSplitDetails: List<String>,
    val installedPackagePresent: Boolean,
    val installedVersionCode: Long?,
    val installedSigningSha256: String?,
    val signatureConflictStatus: SignatureConflictStatus,
    val canRequestPackageInstalls: Boolean,
    val hasLaunchableActivity: Boolean,
    val multiWindowAssessment: MultiWindowAssessment,
    val storageRequiredBytes: Long,
    val storageAvailableBytes: Long,
    val issues: List<CompatibilityIssue>,
    val recommendedStrategy: ExecutionStrategyType,
    val checkedAtEpochMs: Long,
) {
    val hasBlockingIssues: Boolean
        get() = issues.any { it.severity == CompatibilitySeverity.BLOCKING }

    val blockingReasons: List<CompatibilityIssue>
        get() = issues.filter { it.severity == CompatibilitySeverity.BLOCKING }

    val warnings: List<CompatibilityIssue>
        get() = issues.filter { it.severity == CompatibilitySeverity.WARNING }

    val canInstallOrUpdate: Boolean
        get() = !hasBlockingIssues &&
            installableApkCount > 0 &&
            signatureConflictStatus != SignatureConflictStatus.SIGNATURE_MISMATCH

    val canLaunchInstalledTarget: Boolean
        get() = !hasBlockingIssues &&
            installedPackagePresent &&
            signatureConflictStatus == SignatureConflictStatus.MATCHING_SIGNATURE &&
            hasLaunchableActivity
}

data class StrategyAvailability(
    val strategy: ExecutionStrategyType,
    val available: Boolean,
    val title: String,
    val statusBadge: String,
    val summary: String,
    val feasibilityNote: String? = null,
)

data class InstallConsentRequest(
    val packageName: String,
    val appLabel: String?,
    val versionLabel: String,
    val signingCertSha256: String?,
    val installableArtifactCount: Int,
    val totalBytes: Long,
    val requestedPermissions: List<String>,
    val isSameSignerUpdate: Boolean,
    val splitSetStatus: SplitSetStatus,
)

data class ActualPreviewSessionRecord(
    val projectId: ProjectId,
    val strategyType: ExecutionStrategyType,
    val state: ActualSessionLifecycleState,
    val targetPackageName: String?,
    val isTargetInstalled: Boolean,
    val installedVersionCode: Long?,
    val signingSha256: String?,
    val lastFailureReason: String?,
    val lastInstallRequestedAtEpochMs: Long?,
    val lastLaunchRequestedAtEpochMs: Long?,
    val lastObservedAtEpochMs: Long?,
    val updatedAtEpochMs: Long,
)

data class ActualPreviewScreenshotRecord(
    val screenshotId: String,
    val projectId: ProjectId,
    val sessionStateAtCapture: String,
    val source: ScreenshotSource,
    val relativePrivatePath: String,
    val widthPx: Int,
    val heightPx: Int,
    val byteSize: Long,
    val capturedAtEpochMs: Long,
)
