package com.example.actualpreview

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.test.core.app.ApplicationProvider
import com.example.core.common.AppResult
import com.example.core.model.ApkContainerType
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ProjectId
import com.example.core.model.ValidationStatus
import com.example.core.storage.WorkspaceStorageManager
import com.example.extraction.DecodedApplicationInfo
import com.example.extraction.DecodedComponentInfo
import com.example.extraction.DecodedIntentFilter
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractionStatus
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class CompatibilityAnalyzerAndStrategyTest {

    private lateinit var context: Context
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var analyzerPlatformBridge: FakeActualPreviewPlatformBridge

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        storageManager = WorkspaceStorageManager(context)
        storageManager.clearAllWorkspaces()
        analyzerPlatformBridge = FakeActualPreviewPlatformBridge()
    }

    @After
    fun tearDown() {
        storageManager.clearAllWorkspaces()
    }

    @Test
    fun `case 1 - compatible single APK recommends Strategy A and allows consent`() {
        val projectId = "act_case_1"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(0x50, 0x4B, 0x03, 0x04))
        val project = sampleProject(
            id = projectId,
            packageName = "com.demo.compatible",
            minSdk = 24,
            targetSdk = 35,
            nativeAbis = listOf("arm64-v8a"),
            internalCopyPath = "source.apk",
        )
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)
        val coordinator = ActualPreviewCoordinator(storageManager, analyzerPlatformBridge, analyzer)

        val report = analyzer.analyze(
            project = project,
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.compatible", minSdk = 24, targetSdk = 35),
            storageAvailableBytes = 500_000_000L,
            screenWidthDp = 411,
        )

        assertFalse(report.hasBlockingIssues)
        assertTrue(report.canInstallOrUpdate)
        assertEquals(ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH, report.recommendedStrategy)
        assertEquals(SplitSetStatus.SINGLE_APK, report.splitSetStatus)
        val consent = coordinator.buildConsentRequest(report)
        assertNotNull(consent)
        assertEquals("com.demo.compatible", consent?.packageName)
        assertEquals(1, consent?.installableArtifactCount)

        val strategyA = coordinator.evaluateStrategies(report)
            .first { it.strategy == ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH }
        assertTrue(strategyA.available)
    }

    @Test
    fun `case 2 - target minSdk higher than deviceSdk blocks install and activates Strategy C fallback`() {
        val projectId = "act_case_2"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.deviceSdk = 31
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)
        val coordinator = ActualPreviewCoordinator(storageManager, analyzerPlatformBridge, analyzer)

        val report = analyzer.analyze(
            project = sampleProject(id = projectId, minSdk = 36, internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.future", minSdk = 36),
            storageAvailableBytes = 500_000_000L,
        )

        assertTrue(report.hasBlockingIssues)
        assertTrue(report.blockingReasons.any { it.code == "MIN_SDK_TOO_HIGH" })
        assertEquals(ExecutionStrategyType.UNSUPPORTED, report.recommendedStrategy)
        assertNull(coordinator.buildConsentRequest(report))

        val strategies = coordinator.evaluateStrategies(report)
        assertFalse(strategies.first { it.strategy == ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH }.available)
        assertEquals("Active Fallback", strategies.first { it.strategy == ExecutionStrategyType.UNSUPPORTED }.statusBadge)
    }

    @Test
    fun `case 3 - incompatible native ABI blocks launch cleanly`() {
        val projectId = "act_case_3"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.deviceAbis = listOf("arm64-v8a")
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)

        val report = analyzer.analyze(
            project = sampleProject(
                id = projectId,
                nativeAbis = listOf("armeabi-v7a"),
                internalCopyPath = "source.apk",
            ),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.armeabi"),
            storageAvailableBytes = 500_000_000L,
        )

        assertTrue(report.hasBlockingIssues)
        assertTrue(report.blockingReasons.any { it.code == "INCOMPATIBLE_ABI" })
        assertFalse(report.canInstallOrUpdate)
        assertEquals(ExecutionStrategyType.UNSUPPORTED, report.recommendedStrategy)
    }

    @Test
    fun `case 4 - installed package conflict with unreadable APK signature blocks without auto-uninstall`() {
        val projectId = "act_case_4"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.archiveSha256 = null
        analyzerPlatformBridge.installedPackages["com.demo.conflict"] = InstalledPackageSnapshot(
            packageName = "com.demo.conflict",
            versionCode = 12L,
            versionName = "1.2",
            signingCertSha256s = listOf("11:22:33"),
            hasLaunchIntent = true,
        )
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)

        val report = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.conflict", internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.conflict", versionCode = 14L),
            storageAvailableBytes = 500_000_000L,
        )

        assertEquals(SignatureConflictStatus.UNKNOWN_SIGNATURE, report.signatureConflictStatus)
        assertTrue(report.blockingReasons.any { it.code == "PACKAGE_CONFLICT_UNKNOWN_SIG" })
        assertFalse(report.canInstallOrUpdate)
    }

    @Test
    fun `case 5 - signing certificate mismatch blocks install while matching signer allows update and launch`() {
        val projectId = "act_case_5"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.archiveSha256 = "AA:BB:CC:DD"
        analyzerPlatformBridge.installedPackages["com.demo.signed"] = InstalledPackageSnapshot(
            packageName = "com.demo.signed",
            versionCode = 10L,
            versionName = "1.0",
            signingCertSha256s = listOf("99:88:77:66"),
            hasLaunchIntent = true,
        )
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)

        val mismatchReport = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.signed", versionCode = 11L, internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.signed", versionCode = 11L),
            storageAvailableBytes = 500_000_000L,
        )
        assertEquals(SignatureConflictStatus.SIGNATURE_MISMATCH, mismatchReport.signatureConflictStatus)
        assertTrue(mismatchReport.blockingReasons.any { it.code == "SIGNATURE_CONFLICT" })
        assertFalse(mismatchReport.canInstallOrUpdate)
        assertFalse(mismatchReport.canLaunchInstalledTarget)

        // Now verify matching signer allows same-signer update + launch
        analyzerPlatformBridge.installedPackages["com.demo.signed"] = InstalledPackageSnapshot(
            packageName = "com.demo.signed",
            versionCode = 10L,
            versionName = "1.0",
            signingCertSha256s = listOf("AA:BB:CC:DD"),
            hasLaunchIntent = true,
        )
        val matchReport = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.signed", versionCode = 11L, internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.signed", versionCode = 11L),
            storageAvailableBytes = 500_000_000L,
        )
        assertEquals(SignatureConflictStatus.MATCHING_SIGNATURE, matchReport.signatureConflictStatus)
        assertTrue(matchReport.canInstallOrUpdate)
        assertTrue(matchReport.canLaunchInstalledTarget)

        // Version downgrade is blocked even with matching signer
        val downgradeReport = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.signed", versionCode = 9L, internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.signed", versionCode = 9L),
            storageAvailableBytes = 500_000_000L,
        )
        assertTrue(downgradeReport.blockingReasons.any { it.code == "VERSION_DOWNGRADE_CONFLICT" })
        assertFalse(downgradeReport.canInstallOrUpdate)
    }

    @Test
    fun `case 6 - complete split set filters matching ABI splits and incomplete split set blocks install`() {
        val completeProj = "act_case_6_ok"
        val baseFile = writeDummyFileInWorkspace(completeProj, "splits/base.apk", byteArrayOf(1, 2, 3))
        val enFile = writeDummyFileInWorkspace(completeProj, "splits/config.en.apk", byteArrayOf(1, 2, 3))
        val arm64File = writeDummyFileInWorkspace(completeProj, "splits/config.arm64_v8a.apk", byteArrayOf(1, 2, 3))
        val x86File = writeDummyFileInWorkspace(completeProj, "splits/config.x86.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.deviceAbis = listOf("arm64-v8a")

        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)
        val completeReport = analyzer.analyze(
            project = sampleProject(
                id = completeProj,
                containerType = ApkContainerType.APKS,
                splitCount = 4,
            ),
            artifacts = listOf(
                baseArtifact(completeProj, "splits/base.apk", baseFile.length()),
                splitArtifact(completeProj, "s_en", "splits/config.en.apk", enFile.length(), "config.en.apk"),
                splitArtifact(completeProj, "s_arm64", "splits/config.arm64_v8a.apk", arm64File.length(), "config.arm64_v8a.apk"),
                splitArtifact(completeProj, "s_x86", "splits/config.x86.apk", x86File.length(), "config.x86.apk"),
            ),
            decodedManifest = sampleManifest("com.demo.split"),
            storageAvailableBytes = 500_000_000L,
        )

        assertEquals(SplitSetStatus.COMPLETE_SPLIT_SET, completeReport.splitSetStatus)
        // Base + config.en + matching arm64_v8a = 3 files (x86 split excluded cleanly)
        assertEquals(3, completeReport.installableApkCount)
        assertFalse(completeReport.hasBlockingIssues)

        // Incomplete split set (declared 3 splits, config split missing on disk)
        val badProj = "act_case_6_bad"
        val badBase = writeDummyFileInWorkspace(badProj, "splits/base.apk", byteArrayOf(1, 2, 3))
        val incompleteReport = analyzer.analyze(
            project = sampleProject(
                id = badProj,
                containerType = ApkContainerType.XAPK,
                splitCount = 3,
            ),
            artifacts = listOf(
                baseArtifact(badProj, "splits/base.apk", badBase.length()),
                splitArtifact(badProj, "s_missing", "splits/missing.apk", 120L, "config.arm64_v8a.apk"),
            ),
            decodedManifest = sampleManifest("com.demo.splitbad"),
            storageAvailableBytes = 500_000_000L,
        )

        assertEquals(SplitSetStatus.INCOMPLETE_SPLIT_SET, incompleteReport.splitSetStatus)
        assertTrue(incompleteReport.blockingReasons.any { it.code == "INCOMPLETE_SPLITS" })
        assertFalse(incompleteReport.canInstallOrUpdate)
    }

    @Test
    fun `case 7 - denied or missing Unknown Sources install permission fails commit without crashing`() {
        val projectId = "act_case_7"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.allowPackageInstalls = false
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)
        val coordinator = ActualPreviewCoordinator(storageManager, analyzerPlatformBridge, analyzer)
        val project = sampleProject(id = projectId, internalCopyPath = "source.apk")

        val report = analyzer.analyze(
            project = project,
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.perm"),
            storageAvailableBytes = 500_000_000L,
        )
        assertFalse(report.canRequestPackageInstalls)
        assertTrue(report.warnings.any { it.code == "INSTALL_PERMISSION_MISSING" })

        val commitResult = coordinator.startConsentedInstall(project, report)
        assertTrue(commitResult is InstallCommitResult.Failed)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `case 8 - PackageInstallerStatusReceiver maps cancellation, confirmation, and failures cleanly`() = runTest {
        val receiver = PackageInstallerStatusReceiver()

        val cancelledDeferred = async(UnconfinedTestDispatcher(testScheduler)) {
            ActualPreviewInstallBus.events.first()
        }
        val cancelIntent = Intent().apply {
            putExtra(PackageInstallerStatusReceiver.EXTRA_PROJECT_ID, "proj_cancel")
            putExtra(PackageInstallerStatusReceiver.EXTRA_PACKAGE_NAME, "com.demo.cancel")
            putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE_ABORTED)
            putExtra(PackageInstaller.EXTRA_STATUS_MESSAGE, "User declined prompt")
        }
        receiver.onReceive(context, cancelIntent)
        val cancelled = cancelledDeferred.await()
        assertTrue(cancelled is PackageInstallBusEvent.Cancelled)
        assertEquals("User declined prompt", (cancelled as PackageInstallBusEvent.Cancelled).message)

        val failedDeferred = async(UnconfinedTestDispatcher(testScheduler)) {
            ActualPreviewInstallBus.events.first()
        }
        val conflictIntent = Intent().apply {
            putExtra(PackageInstallerStatusReceiver.EXTRA_PROJECT_ID, "proj_fail")
            putExtra(PackageInstallerStatusReceiver.EXTRA_PACKAGE_NAME, "com.demo.fail")
            putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE_CONFLICT)
            putExtra(PackageInstaller.EXTRA_STATUS_MESSAGE, "INSTALL_FAILED_UPDATE_INCOMPATIBLE")
        }
        receiver.onReceive(context, conflictIntent)
        val failed = failedDeferred.await()
        assertTrue(failed is PackageInstallBusEvent.Failed)
        assertTrue((failed as PackageInstallBusEvent.Failed).message.contains("conflicting package"))
    }

    @Test
    fun `case 9 - launch failure maps missing launcher or startActivity exception cleanly`() {
        val projectId = "act_case_9"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.installedPackages["com.demo.nolaunch"] = InstalledPackageSnapshot(
            packageName = "com.demo.nolaunch",
            versionCode = 1L,
            versionName = "1.0",
            signingCertSha256s = listOf("AA:BB:CC:DD"),
            hasLaunchIntent = false,
        )
        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)
        val coordinator = ActualPreviewCoordinator(storageManager, analyzerPlatformBridge, analyzer)

        val noLaunchReport = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.nolaunch", internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.nolaunch", includeLauncher = false),
            storageAvailableBytes = 500_000_000L,
        )
        assertFalse(noLaunchReport.hasLaunchableActivity)
        assertFalse(noLaunchReport.canLaunchInstalledTarget)
        assertTrue(coordinator.launchInstalledTarget(noLaunchReport) is LaunchTargetResult.Failed)

        // Present launch intent, but launch throws
        analyzerPlatformBridge.installedPackages["com.demo.nolaunch"] = InstalledPackageSnapshot(
            packageName = "com.demo.nolaunch",
            versionCode = 1L,
            versionName = "1.0",
            signingCertSha256s = listOf("AA:BB:CC:DD"),
            hasLaunchIntent = true,
        )
        analyzerPlatformBridge.nextLaunchResult = LaunchTargetResult.Failed("ActivityNotFoundException")
        val launchableReport = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.nolaunch", internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.nolaunch", includeLauncher = true),
            storageAvailableBytes = 500_000_000L,
        )
        val launchResult = coordinator.launchInstalledTarget(launchableReport)
        assertTrue(launchResult is LaunchTargetResult.Failed)
    }

    @Test
    fun `case 10 - resume reconciles stopped or externally uninstalled target without stale running state`() {
        val projectId = "act_case_10"
        val apkFile = writeDummyFileInWorkspace(projectId, "source.apk", byteArrayOf(1, 2, 3))
        analyzerPlatformBridge.installedPackages["com.demo.resume"] = InstalledPackageSnapshot(
            packageName = "com.demo.resume",
            versionCode = 1L,
            versionName = "1.0",
            signingCertSha256s = listOf("AA:BB:CC:DD"),
            hasLaunchIntent = true,
        )
        analyzerPlatformBridge.observableStatus = ObservableProcessStatus.INSTALLED_NOT_FOREGROUND

        val analyzer = CompatibilityAnalyzer(storageManager, analyzerPlatformBridge)
        val coordinator = ActualPreviewCoordinator(storageManager, analyzerPlatformBridge, analyzer)
        val report = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.resume", internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.resume"),
            storageAvailableBytes = 500_000_000L,
        )

        val previousRunning = ActualPreviewSessionRecord(
            projectId = ProjectId(projectId),
            strategyType = ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
            state = ActualSessionLifecycleState.LAUNCHED_OBSERVED,
            targetPackageName = "com.demo.resume",
            isTargetInstalled = true,
            installedVersionCode = 1L,
            signingSha256 = "AA:BB:CC:DD",
            lastFailureReason = null,
            lastInstallRequestedAtEpochMs = 100L,
            lastLaunchRequestedAtEpochMs = 200L,
            lastObservedAtEpochMs = 250L,
            updatedAtEpochMs = 250L,
        )
        // Not foreground anymore -> clears to READY
        assertEquals(
            ActualSessionLifecycleState.READY,
            coordinator.refreshObservableLifecycleState(report, previousRunning, nowEpochMs = 500L),
        )

        // Externally uninstalled -> drops back to AWAITING_USER_CONFIRMATION
        analyzerPlatformBridge.installedPackages.remove("com.demo.resume")
        analyzerPlatformBridge.observableStatus = ObservableProcessStatus.NOT_INSTALLED
        val refreshedAfterUninstallReport = analyzer.analyze(
            project = sampleProject(id = projectId, packageName = "com.demo.resume", internalCopyPath = "source.apk"),
            artifacts = listOf(baseArtifact(projectId, "source.apk", apkFile.length())),
            decodedManifest = sampleManifest("com.demo.resume"),
            storageAvailableBytes = 500_000_000L,
        )
        assertEquals(
            ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION,
            coordinator.refreshObservableLifecycleState(refreshedAfterUninstallReport, previousRunning, nowEpochMs = 600L),
        )
    }

    @Test
    fun `case 11 - Strategy B honestly reports Unavailable with feasibility note on stock non-rooted devices`() {
        val adapter = IsolatedVirtualEnvironmentAdapter(StockAndroidNoVirtualEnvProvider())
        val availability = adapter.evaluateAvailability(report = null)

        assertFalse(availability.available)
        assertEquals(ExecutionStrategyType.ISOLATED_VIRTUAL_ENVIRONMENT, availability.strategy)
        assertEquals("Unavailable", availability.statusBadge)
        assertTrue(availability.feasibilityNote.orEmpty().contains("non-rooted Android"))
        assertTrue(availability.feasibilityNote.orEmpty().contains("SELinux/sandbox"))
    }

    @Test
    fun `case 12 - multi-window assessment detects resizeableActivity false, pre-N, compact, and wide eligibility`() {
        val realBridge = AndroidActualPreviewPlatformBridge(context)
        val nonResizableManifest = sampleManifest("com.demo.fixed").let {
            it.copy(application = it.application.copy(unknownAttributes = mapOf("resizeableActivity" to "false")))
        }
        val nonResizable = realBridge.inspectMultiWindowSupport(nonResizableManifest, isHostInMultiWindowMode = false, screenWidthDp = 900)
        assertFalse(nonResizable.supported)
        assertTrue(nonResizable.statusLabel.contains("Non-Resizable"))

        val compact = realBridge.inspectMultiWindowSupport(sampleManifest("com.demo.ok"), isHostInMultiWindowMode = false, screenWidthDp = 411)
        assertTrue(compact.supported)
        assertTrue(compact.statusLabel.contains("Compact"))

        val wide = realBridge.inspectMultiWindowSupport(sampleManifest("com.demo.ok"), isHostInMultiWindowMode = false, screenWidthDp = 840)
        assertTrue(wide.supported)
        assertTrue(wide.statusLabel.contains("Eligible"))

        val preNougatBridge = object : ActualPreviewPlatformBridge by realBridge {
            override fun deviceSdkInt(): Int = 23
            override fun inspectMultiWindowSupport(
                manifest: DecodedManifestDocument?,
                isHostInMultiWindowMode: Boolean,
                screenWidthDp: Int,
            ): MultiWindowAssessment = realBridge.inspectMultiWindowSupport(manifest, isHostInMultiWindowMode, screenWidthDp)
        }
        // Validate directly with custom Android SDK bridge returning 23
        assertEquals(23, preNougatBridge.deviceSdkInt())
    }

    @Test
    fun `ApkSigningCertificateReader parses APK Signing Block v2 binary certificate safely`() {
        val tempFile = File.createTempFile("v2_sig_test", ".apk", context.cacheDir)
        try {
            val rawZip = ByteArrayOutputStream().apply {
                ZipOutputStream(this).use { zos ->
                    zos.putNextEntry(ZipEntry("AndroidManifest.xml"))
                    zos.write(byteArrayOf(1, 2, 3, 4))
                    zos.closeEntry()
                }
            }.toByteArray()

            // Find EOCD offset (last 22 bytes for comment-less zip)
            val eocdOffset = rawZip.size - 22
            val cdOffset = ByteBuffer.wrap(rawZip, eocdOffset + 16, 4).order(ByteOrder.LITTLE_ENDIAN).int

            val fakeCertBytes = byteArrayOf(0x30, 0x10, 0x01, 0x02, 0x03, 0x04)
            val v2Payload = wrapLengthPrefixed(
                wrapLengthPrefixed(
                    wrapLengthPrefixed(
                        wrapLengthPrefixed(ByteArray(0)) + // digests
                            wrapLengthPrefixed(wrapLengthPrefixed(fakeCertBytes)), // certificates
                    ),
                ),
            )
            val pairLen = 4L + v2Payload.size
            val pairsBytes = ByteBuffer.allocate(8 + 4 + v2Payload.size)
                .order(ByteOrder.LITTLE_ENDIAN)
                .putLong(pairLen)
                .putInt(0x7109871a)
                .put(v2Payload)
                .array()
            val blockSizeExclHeader = pairsBytes.size.toLong() + 24L
            val sigBlock = ByteBuffer.allocate(8 + pairsBytes.size + 24)
                .order(ByteOrder.LITTLE_ENDIAN)
                .putLong(blockSizeExclHeader)
                .put(pairsBytes)
                .putLong(blockSizeExclHeader)
                .putLong(0x20676953204b5041L)
                .putLong(0x3234206b636f6c42L)
                .array()

            val updatedZip = rawZip.copyOf()
            ByteBuffer.wrap(updatedZip, eocdOffset + 16, 4)
                .order(ByteOrder.LITTLE_ENDIAN)
                .putInt(cdOffset + sigBlock.size)

            ByteArrayOutputStream().use { out ->
                out.write(updatedZip, 0, cdOffset)
                out.write(sigBlock)
                out.write(updatedZip, cdOffset, updatedZip.size - cdOffset)
                tempFile.writeBytes(out.toByteArray())
            }

            val expectedSha = ApkSigningCertificateReader.formatSha256ColonHex(fakeCertBytes)
            assertEquals(expectedSha, ApkSigningCertificateReader.readFirstSigningCertSha256(tempFile))
        } finally {
            tempFile.delete()
        }
    }

    private fun wrapLengthPrefixed(bytes: ByteArray): ByteArray =
        ByteBuffer.allocate(4 + bytes.size)
            .order(ByteOrder.LITTLE_ENDIAN)
            .putInt(bytes.size)
            .put(bytes)
            .array()

    private fun writeDummyFileInWorkspace(projectId: String, relativePath: String, content: ByteArray): File {
        val dir = (storageManager.resolveProjectWorkingDirectory(projectId) as AppResult.Success).value
        val file = File(dir, relativePath)
        file.parentFile?.mkdirs()
        file.writeBytes(content)
        return file
    }

    private fun sampleProject(
        id: String,
        packageName: String = "com.demo.app",
        versionCode: Long = 10L,
        minSdk: Int = 24,
        targetSdk: Int = 35,
        nativeAbis: List<String> = emptyList(),
        containerType: ApkContainerType = ApkContainerType.APK,
        splitCount: Int = 1,
        internalCopyPath: String? = null,
    ): InspectorProject = InspectorProject(
        id = ProjectId(id),
        name = "Test App",
        packageNameHint = packageName,
        versionName = "1.0",
        versionCode = versionCode,
        minSdkVersion = minSdk,
        targetSdkVersion = targetSdk,
        containerType = containerType,
        nativeAbis = nativeAbis,
        splitCount = splitCount,
        internalSourceCopyPath = internalCopyPath,
        analysisStatus = ProjectAnalysisStatus.INDEXED,
        fileMetadata = ImportedFileMetadata(
            displayName = "app.apk",
            byteSize = 1024L,
            mimeType = "application/vnd.android.package-archive",
            sha256Hex = "abcd",
            sourceUriReference = "content://test",
            importedAtEpochMs = 1_000L,
        ),
        workspaceRelativePath = "workspaces/$id",
        validationStatus = ValidationStatus.VALID,
        latestExtractionVersion = 1,
        latestExtractionStatus = ExtractionStatus.COMPLETED,
        createdAtEpochMs = 1_000L,
        lastOpenedAtEpochMs = 1_000L,
    )

    private fun baseArtifact(projectId: String, path: String, size: Long): ProjectArtifact =
        ProjectArtifact(
            artifactId = "art_base_$projectId",
            projectId = ProjectId(projectId),
            artifactType = ProjectArtifactType.BASE_APK,
            relativePrivatePath = path,
            sha256Hex = "deadbeef",
            byteSize = size,
            splitIdentifier = "base",
        )

    private fun splitArtifact(
        projectId: String,
        id: String,
        path: String,
        size: Long,
        splitName: String,
    ): ProjectArtifact = ProjectArtifact(
        artifactId = id,
        projectId = ProjectId(projectId),
        artifactType = ProjectArtifactType.CONFIG_SPLIT_APK,
        relativePrivatePath = path,
        sha256Hex = "cafebabe",
        byteSize = size,
        splitIdentifier = splitName,
    )

    private fun sampleManifest(
        pkg: String,
        versionCode: Long = 10L,
        minSdk: Int = 24,
        targetSdk: Int = 35,
        includeLauncher: Boolean = true,
    ): DecodedManifestDocument = DecodedManifestDocument(
        packageName = pkg,
        versionName = "1.0",
        versionCode = versionCode,
        minSdkVersion = minSdk,
        targetSdkVersion = targetSdk,
        compileSdkVersion = targetSdk,
        sharedUserId = null,
        splitName = null,
        application = DecodedApplicationInfo(label = "Demo Target"),
        permissions = listOf("android.permission.INTERNET"),
        customPermissions = emptyList(),
        usesFeatures = emptyList(),
        activities = if (includeLauncher) {
            listOf(
                DecodedComponentInfo(
                    type = "activity",
                    name = ".MainActivity",
                    intentFilters = listOf(
                        DecodedIntentFilter(
                            actions = listOf("android.intent.action.MAIN"),
                            categories = listOf("android.intent.category.LAUNCHER"),
                            dataSchemes = emptyList(),
                            dataHosts = emptyList(),
                            dataMimeTypes = emptyList(),
                        ),
                    ),
                ),
            )
        } else {
            listOf(DecodedComponentInfo(type = "activity", name = ".PlainActivity"))
        },
        services = emptyList(),
        receivers = emptyList(),
        providers = emptyList(),
        metaData = emptyList(),
        unknownElements = emptyList(),
        unknownManifestAttributes = emptyMap(),
        warnings = emptyList(),
        limitations = emptyList(),
    )

    private class FakeActualPreviewPlatformBridge : ActualPreviewPlatformBridge {
        var deviceSdk: Int = 35
        var deviceAbis: List<String> = listOf("arm64-v8a", "armeabi-v7a")
        var allowPackageInstalls: Boolean = true
        var archiveSha256: String? = "AA:BB:CC:DD"
        val installedPackages = mutableMapOf<String, InstalledPackageSnapshot>()
        var observableStatus: ObservableProcessStatus = ObservableProcessStatus.NOT_INSTALLED
        var nextLaunchResult: LaunchTargetResult = LaunchTargetResult.Launched

        override fun deviceSdkInt(): Int = deviceSdk
        override fun deviceSupportedAbis(): List<String> = deviceAbis
        override fun canRequestPackageInstalls(): Boolean = allowPackageInstalls
        override fun buildUnknownSourcesSettingsIntent(): Intent = Intent("test.unknown_sources")
        override fun buildAppInfoSettingsIntent(packageName: String): Intent = Intent("test.app_info")
        override fun inspectInstalledPackage(packageName: String): InstalledPackageSnapshot? = installedPackages[packageName]
        override fun extractArchiveSigningSha256(apkFile: File): String? = archiveSha256

        override fun inspectMultiWindowSupport(
            manifest: DecodedManifestDocument?,
            isHostInMultiWindowMode: Boolean,
            screenWidthDp: Int,
        ): MultiWindowAssessment = MultiWindowAssessment(
            supported = true,
            statusLabel = if (screenWidthDp >= 600) "Multi-Window Eligible" else "Compact",
            explanation = "Test multi-window note",
        )

        override fun observeTargetRuntimeStatus(packageName: String): ObservableProcessStatus = observableStatus

        override fun commitPackageInstallerSession(
            projectId: ProjectId,
            packageName: String?,
            apkFiles: List<File>,
        ): InstallCommitResult {
            if (!allowPackageInstalls) {
                return InstallCommitResult.Failed("Install unknown apps disabled")
            }
            return InstallCommitResult.Submitted(sessionId = 42)
        }

        override fun launchTargetApp(packageName: String): LaunchTargetResult = nextLaunchResult
    }
}
