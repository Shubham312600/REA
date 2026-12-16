package com.example.actualpreview

import android.app.ActivityManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.example.core.model.ProjectId
import com.example.extraction.DecodedManifestDocument
import java.io.File
import java.io.FileInputStream

sealed interface InstallCommitResult {
    data class Submitted(val sessionId: Int) : InstallCommitResult
    data class Failed(val userMessage: String) : InstallCommitResult
}

sealed interface LaunchTargetResult {
    data object Launched : LaunchTargetResult
    data object NoLauncherActivity : LaunchTargetResult
    data class Failed(val reason: String) : LaunchTargetResult
}

enum class ObservableProcessStatus {
    NOT_INSTALLED,
    INSTALLED_FOREGROUND_OBSERVED,
    INSTALLED_NOT_FOREGROUND,
    INSTALLED_FOREGROUND_UNOBSERVABLE,
}

interface ActualPreviewPlatformBridge {
    fun deviceSdkInt(): Int
    fun deviceSupportedAbis(): List<String>
    fun canRequestPackageInstalls(): Boolean
    fun buildUnknownSourcesSettingsIntent(): Intent
    fun buildAppInfoSettingsIntent(packageName: String): Intent
    fun inspectInstalledPackage(packageName: String): InstalledPackageSnapshot?
    fun extractArchiveSigningSha256(apkFile: File): String?
    fun inspectMultiWindowSupport(
        manifest: DecodedManifestDocument?,
        isHostInMultiWindowMode: Boolean,
        screenWidthDp: Int,
    ): MultiWindowAssessment
    fun observeTargetRuntimeStatus(packageName: String): ObservableProcessStatus
    fun commitPackageInstallerSession(
        projectId: ProjectId,
        packageName: String?,
        apkFiles: List<File>,
    ): InstallCommitResult
    fun launchTargetApp(packageName: String): LaunchTargetResult
}

class AndroidActualPreviewPlatformBridge(
    private val context: Context,
) : ActualPreviewPlatformBridge {

    override fun deviceSdkInt(): Int = Build.VERSION.SDK_INT

    override fun deviceSupportedAbis(): List<String> = Build.SUPPORTED_ABIS.toList()

    override fun canRequestPackageInstalls(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(false)
        } else {
            true
        }
    }

    override fun buildUnknownSourcesSettingsIntent(): Intent {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        } else {
            Intent(Settings.ACTION_SECURITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    override fun buildAppInfoSettingsIntent(packageName: String): Intent {
        return Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:$packageName"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    override fun inspectInstalledPackage(packageName: String): InstalledPackageSnapshot? {
        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNATURES
        }

        val info = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, flags)
            }
        }.getOrNull() ?: return null

        val digests = extractSigningDigests(info)
        val launchIntent = runCatching { pm.getLaunchIntentForPackage(packageName) }.getOrNull()
        val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }

        return InstalledPackageSnapshot(
            packageName = packageName,
            versionCode = versionCode,
            versionName = info.versionName,
            signingCertSha256s = digests,
            hasLaunchIntent = launchIntent != null,
            isCurrentlyInForeground = null,
        )
    }

    override fun extractArchiveSigningSha256(apkFile: File): String? {
        if (!apkFile.exists() || !apkFile.isFile) return null
        ApkSigningCertificateReader.readFirstSigningCertSha256(apkFile)?.let { return it }

        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNATURES
        }
        val archiveInfo = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    PackageManager.PackageInfoFlags.of(flags.toLong()),
                )
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageArchiveInfo(apkFile.absolutePath, flags)
            }
        }.getOrNull() ?: return null
        return extractSigningDigests(archiveInfo).firstOrNull()
    }

    override fun inspectMultiWindowSupport(
        manifest: DecodedManifestDocument?,
        isHostInMultiWindowMode: Boolean,
        screenWidthDp: Int,
    ): MultiWindowAssessment {
        val sdk = deviceSdkInt()
        val resizeableRaw = manifest?.application?.unknownAttributes
            ?.entries
            ?.firstOrNull { it.key.equals("resizeableActivity", ignoreCase = true) }
            ?.value
            ?: manifest?.activities
                ?.firstOrNull { act ->
                    act.intentFilters.any { it.actions.contains("android.intent.action.MAIN") }
                }
                ?.unknownAttributes
                ?.entries
                ?.firstOrNull { it.key.equals("resizeableActivity", ignoreCase = true) }
                ?.value
        val explicitlyNonResizable = resizeableRaw.equals("false", ignoreCase = true)
        val hasMinWidth = screenWidthDp >= 600
        val osMultiWindowAvailable = sdk >= Build.VERSION_CODES.N

        return when {
            !osMultiWindowAvailable -> MultiWindowAssessment(
                supported = false,
                statusLabel = "Unsupported (Android < 7.0)",
                explanation = "Split-screen multi-window requires Android 7.0 (API 24) or higher.",
            )

            explicitlyNonResizable -> MultiWindowAssessment(
                supported = false,
                statusLabel = "Target Declares Non-Resizable",
                explanation = "The target manifest sets android:resizeableActivity=\"false\". Side-by-side multi-window depends on OEM force-resizable overrides.",
            )

            !hasMinWidth && !isHostInMultiWindowMode -> MultiWindowAssessment(
                supported = true,
                statusLabel = "Compact Screen (OS Split-Screen Optional)",
                explanation = "Android multi-window may still work manually via the Recents split-screen menu, depending on OEM policy, screen size (${screenWidthDp}dp), and target activity flags.",
            )

            else -> MultiWindowAssessment(
                supported = true,
                statusLabel = if (isHostInMultiWindowMode) "Active Multi-Window Mode" else "Multi-Window Eligible",
                explanation = "Screen width (${screenWidthDp}dp) and API $sdk support side-by-side manual placement, subject to OEM behavior and target resizeableActivity settings.",
            )
        }
    }

    override fun observeTargetRuntimeStatus(packageName: String): ObservableProcessStatus {
        val snapshot = inspectInstalledPackage(packageName) ?: return ObservableProcessStatus.NOT_INSTALLED
        if (!snapshot.hasLaunchIntent) {
            return ObservableProcessStatus.INSTALLED_FOREGROUND_UNOBSERVABLE
        }
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            ?: return ObservableProcessStatus.INSTALLED_FOREGROUND_UNOBSERVABLE
        val runningProcesses = runCatching { am.runningAppProcesses }.getOrNull()
        if (runningProcesses.isNullOrEmpty()) {
            // Android restricts cross-app runningAppProcesses visibility on modern releases without privileged permissions.
            return ObservableProcessStatus.INSTALLED_FOREGROUND_UNOBSERVABLE
        }
        val matchingProcess = runningProcesses.firstOrNull { proc ->
            proc.processName == packageName || proc.pkgList?.contains(packageName) == true
        } ?: return ObservableProcessStatus.INSTALLED_NOT_FOREGROUND

        return if (matchingProcess.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND) {
            ObservableProcessStatus.INSTALLED_FOREGROUND_OBSERVED
        } else {
            ObservableProcessStatus.INSTALLED_NOT_FOREGROUND
        }
    }

    override fun commitPackageInstallerSession(
        projectId: ProjectId,
        packageName: String?,
        apkFiles: List<File>,
    ): InstallCommitResult {
        if (apkFiles.isEmpty()) {
            return InstallCommitResult.Failed("No installable APK artifacts are available for this project.")
        }
        val missingFile = apkFiles.firstOrNull { !it.exists() || !it.isFile }
        if (missingFile != null) {
            return InstallCommitResult.Failed("Required APK artifact is missing on disk: ${missingFile.name}")
        }
        if (!canRequestPackageInstalls()) {
            return InstallCommitResult.Failed(
                "\"Install unknown apps\" permission is not enabled for APK Inspector Studio.",
            )
        }

        val packageInstaller = context.packageManager.packageInstaller
        var session: PackageInstaller.Session? = null
        return try {
            val totalBytes = apkFiles.sumOf { it.length().coerceAtLeast(0L) }
            val params = PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL,
            ).apply {
                if (!packageName.isNullOrBlank()) {
                    setAppPackageName(packageName)
                }
                if (totalBytes > 0L) {
                    setSize(totalBytes)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
                }
            }

            val sessionId = packageInstaller.createSession(params)
            session = packageInstaller.openSession(sessionId)

            apkFiles.forEachIndexed { index, file ->
                val splitEntryName = if (index == 0) {
                    "base_${file.name}"
                } else {
                    "split_${index}_${file.name}"
                }
                val fileSize = file.length()
                session.openWrite(splitEntryName, 0L, fileSize).use { out ->
                    FileInputStream(file).use { input ->
                        input.copyTo(out)
                    }
                    session.fsync(out)
                }
            }

            val callbackIntent = Intent(context, PackageInstallerStatusReceiver::class.java).apply {
                putExtra(PackageInstallerStatusReceiver.EXTRA_PROJECT_ID, projectId.value)
                putExtra(PackageInstallerStatusReceiver.EXTRA_PACKAGE_NAME, packageName)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val statusPendingIntent = PendingIntent.getBroadcast(
                context,
                sessionId,
                callbackIntent,
                flags,
            )

            session.commit(statusPendingIntent.intentSender)
            session.close()
            session = null
            InstallCommitResult.Submitted(sessionId = sessionId)
        } catch (sec: SecurityException) {
            runCatching { session?.abandon() }
            InstallCommitResult.Failed("Installation permission rejected by Android (${sec.message ?: "SecurityException"}). Target APK was not installed.")
        } catch (t: Throwable) {
            runCatching { session?.abandon() }
            InstallCommitResult.Failed("PackageInstaller failed to stage APK set: ${t.message ?: t.javaClass.simpleName}")
        }
    }

    override fun launchTargetApp(packageName: String): LaunchTargetResult {
        val pm = context.packageManager
        val launchIntent = runCatching { pm.getLaunchIntentForPackage(packageName) }.getOrNull()
            ?: return LaunchTargetResult.NoLauncherActivity
        return runCatching {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(launchIntent)
            LaunchTargetResult.Launched
        }.getOrElse { error ->
            LaunchTargetResult.Failed(error.message ?: error.javaClass.simpleName)
        }
    }

    private fun extractSigningDigests(info: PackageInfo): List<String> {
        val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo
            if (signingInfo == null) {
                emptyArray()
            } else if (signingInfo.hasMultipleSigners()) {
                signingInfo.apkContentsSigners ?: emptyArray()
            } else {
                signingInfo.signingCertificateHistory ?: emptyArray()
            }
        } else {
            @Suppress("DEPRECATION")
            info.signatures ?: emptyArray()
        }
        return signers.mapNotNull { sig ->
            runCatching { ApkSigningCertificateReader.formatSha256ColonHex(sig.toByteArray()) }.getOrNull()
        }.distinct()
    }
}
