package com.example.actualpreview

import android.content.Context
import android.content.Intent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.SavedStateHandle
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.apk.StorageCapacityProvider
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AnalysisJobState
import com.example.core.model.ApkContainerType
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ProjectId
import com.example.core.model.SessionType
import com.example.core.model.ValidationStatus
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalActualPreviewRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.data.repositories.LocalSettingsRepository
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
import com.example.domain.usecases.ObserveSelectedProjectIdUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.RefreshObservableActualSessionUseCase
import com.example.domain.usecases.SaveActualPreviewScreenshotUseCase
import com.example.domain.usecases.SaveActualPreviewSessionUseCase
import com.example.domain.usecases.StartConsentedInstallUseCase
import com.example.extraction.DecodedApplicationInfo
import com.example.extraction.DecodedComponentInfo
import com.example.extraction.DecodedIntentFilter
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractionReport
import com.example.extraction.ExtractionStatus
import com.example.extraction.ManifestDecodeStatus
import com.example.extraction.StructuredManifestDecoder
import com.example.features.actualpreview.ActualPreviewScreen
import com.example.features.actualpreview.ActualPreviewViewModel
import com.example.features.workspace.WorkspaceScreen
import com.example.features.workspace.WorkspaceViewModel
import com.example.preview.PreviewEngine
import com.example.ui.theme.ApkInspectorTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ActualPreviewUiTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private lateinit var context: Context
    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var platformBridge: UiTestPlatformBridge

    private val dispatchers = object : DispatcherProvider {
        override val main: CoroutineDispatcher = Dispatchers.Main
        override val io: CoroutineDispatcher = Dispatchers.IO
        override val default: CoroutineDispatcher = Dispatchers.Default
    }

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        storageManager = WorkspaceStorageManager(context)
        storageManager.clearAllWorkspaces()
        database = Room.inMemoryDatabaseBuilder(context, ApkInspectorDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        platformBridge = UiTestPlatformBridge()
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
    }

    private fun waitForTag(tag: String, timeoutMillis: Long = 8_000L) {
        composeTestRule.waitUntil(timeoutMillis = timeoutMillis) {
            ShadowLooper.idleMainLooper()
            composeTestRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        composeTestRule.waitForIdle()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `compact ActualPreviewScreen shows compatibility report, consent dialog gate, and Strategy B feasibility note`() {
        val vm = seedProjectAndViewModel(projectId = "ui_compact_proj")

        composeTestRule.setContent {
            ApkInspectorTheme {
                ActualPreviewScreen(
                    viewModel = vm,
                    onNavigateBack = {},
                    onOpenReconstructedPreview = {},
                    onOpenExplorer = {},
                )
            }
        }

        waitForTag("actual_preview_compact_layout")
        composeTestRule.onNodeWithTag("actual_preview_truthfulness_banner").assertIsDisplayed()
        composeTestRule.onNodeWithTag("actual_compatibility_report_card").assertIsDisplayed()

        // Tap Review & Install to open explicit consent dialog without committing immediately
        composeTestRule.onNodeWithTag("actual_review_install_button").performScrollTo().performClick()
        waitForTag("actual_install_consent_dialog")
        composeTestRule.onNode(
            hasText("com.demo.actualui", substring = true) and hasAnyAncestor(isDialog()),
        ).assertIsDisplayed()
        composeTestRule.onNode(
            hasText("AA:BB:CC:11:22", substring = true) and hasAnyAncestor(isDialog()),
        ).performScrollTo().assertIsDisplayed()
        composeTestRule.onNode(
            hasText("android.permission.CAMERA", substring = true) and hasAnyAncestor(isDialog()),
        ).performScrollTo().assertIsDisplayed()
        assertEquals(0, platformBridge.committedInstalls)

        // Cancel consent dialog -> still 0 commits
        composeTestRule.onNodeWithTag("actual_consent_cancel_button").performClick()
        composeTestRule.waitForIdle()
        assertEquals(0, platformBridge.committedInstalls)

        // Open Strategy B feasibility dialog
        composeTestRule.onNodeWithTag("actual_strategy_b_feasibility_button").performScrollTo().performClick()
        waitForTag("actual_strategy_b_feasibility_dialog")
        composeTestRule.onNodeWithTag("actual_feasibility_dialog_close").performClick()
        composeTestRule.waitForIdle()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w960dp-h720dp-land")
    fun `wide ActualPreviewScreen shows split layout, signature conflict banner, and screenshot strip`() {
        platformBridge.installedSnapshots["com.demo.actualui"] = InstalledPackageSnapshot(
            packageName = "com.demo.actualui",
            versionCode = 12L,
            versionName = "1.2",
            signingCertSha256s = listOf("FF:EE:DD:CC"),
            hasLaunchIntent = true,
        )

        val vm = seedProjectAndViewModel(projectId = "ui_wide_proj", seedScreenshot = true)
        var openedReconstructed = false
        var openedExplorer = false

        composeTestRule.setContent {
            ApkInspectorTheme {
                ActualPreviewScreen(
                    viewModel = vm,
                    onNavigateBack = {},
                    onOpenReconstructedPreview = { openedReconstructed = true },
                    onOpenExplorer = { openedExplorer = true },
                )
            }
        }

        waitForTag("actual_preview_wide_layout")
        composeTestRule.onNodeWithTag("actual_signature_conflict_banner").assertIsDisplayed()
        composeTestRule.onNodeWithTag("actual_multiwindow_guidance_card").performScrollTo().assertIsDisplayed()
        composeTestRule.onNodeWithTag("actual_screenshot_strip").performScrollTo().assertIsDisplayed()

        composeTestRule.onNodeWithTag("actual_open_reconstructed_button").performScrollTo().performClick()
        composeTestRule.onNodeWithTag("actual_open_explorer_button").performScrollTo().performClick()
        assertTrue(openedReconstructed)
        assertTrue(openedExplorer)
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `workspace Actual Preview mode card navigates to ActualPreviewScreen`() {
        val projectIdStr = "ws_actual_proj"
        seedProjectAndViewModel(projectId = projectIdStr)
        val logger = LocalAppLogger(storageManager.diagnosticsRoot)
        val projectRepo = LocalProjectRepository(
            database = database,
            projectDao = database.projectDao(),
            projectArtifactDao = database.projectArtifactDao(),
            analysisJobDao = database.analysisJobDao(),
            activityEventDao = database.activityEventDao(),
            storageManager = storageManager,
            logger = logger,
            dispatchers = dispatchers,
        )
        val actualRepo = LocalActualPreviewRepository(database, logger, dispatchers)
        val settingsRepo = LocalSettingsRepository(context, logger)
        runBlocking { settingsRepo.setSelectedProjectId(ProjectId(projectIdStr)) }

        val workspaceVm = WorkspaceViewModel(
            savedStateHandle = SavedStateHandle(),
            observeProjectsUseCase = ObserveProjectsUseCase(projectRepo),
            observeSelectedProjectIdUseCase = ObserveSelectedProjectIdUseCase(settingsRepo),
            observeSettingsUseCase = ObserveSettingsUseCase(settingsRepo),
            observeActualPreviewSessionUseCase = ObserveActualPreviewSessionUseCase(actualRepo),
        )
        var actualNavigatedProjectId: String? = null

        composeTestRule.setContent {
            ApkInspectorTheme {
                WorkspaceScreen(
                    viewModel = workspaceVm,
                    onNavigateToProjects = {},
                    onOpenActualPreview = { pid -> actualNavigatedProjectId = pid.value },
                )
            }
        }

        waitForTag("workspace_actual_preview_card")
        composeTestRule.onNodeWithTag("workspace_open_actual_preview_button").performClick()
        assertEquals(projectIdStr, actualNavigatedProjectId)
    }

    private fun seedProjectAndViewModel(
        projectId: String,
        seedScreenshot: Boolean = false,
    ): ActualPreviewViewModel {
        val logger = LocalAppLogger(storageManager.diagnosticsRoot)
        val projectRepo = LocalProjectRepository(
            database = database,
            projectDao = database.projectDao(),
            projectArtifactDao = database.projectArtifactDao(),
            analysisJobDao = database.analysisJobDao(),
            activityEventDao = database.activityEventDao(),
            storageManager = storageManager,
            logger = logger,
            dispatchers = dispatchers,
        )
        val actualRepo = LocalActualPreviewRepository(database, logger, dispatchers)
        val previewEngine = PreviewEngine(storageManager, dispatchers)

        runBlocking<Unit> {
            val pid = ProjectId(projectId)
            val dir = (storageManager.resolveProjectWorkingDirectory(projectId) as AppResult.Success).value
            dir.mkdirs()
            File(dir, "source.apk").writeBytes(byteArrayOf(0x50, 0x4B, 0x03, 0x04))
            File(dir, "extracted/v1/manifest").mkdirs()
            val manifest = DecodedManifestDocument(
                packageName = "com.demo.actualui",
                versionName = "2.0.1",
                versionCode = 20L,
                minSdkVersion = 24,
                targetSdkVersion = 36,
                compileSdkVersion = 36,
                sharedUserId = null,
                splitName = null,
                application = DecodedApplicationInfo(label = "Actual Preview Demo"),
                permissions = listOf("android.permission.INTERNET", "android.permission.CAMERA"),
                customPermissions = emptyList(),
                usesFeatures = emptyList(),
                activities = listOf(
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
                ),
                services = emptyList(),
                receivers = emptyList(),
                providers = emptyList(),
                metaData = emptyList(),
                unknownElements = emptyList(),
                unknownManifestAttributes = emptyMap(),
                warnings = emptyList(),
                limitations = emptyList(),
            )
            File(dir, "extracted/v1/manifest/decoded_manifest.json").writeText(
                StructuredManifestDecoder.toJsonString(manifest),
                Charsets.UTF_8,
            )

            projectRepo.saveImportedProject(
                project = InspectorProject(
                    id = pid,
                    name = "Actual Preview Demo",
                    packageNameHint = "com.demo.actualui",
                    versionName = "2.0.1",
                    versionCode = 20L,
                    minSdkVersion = 24,
                    targetSdkVersion = 36,
                    internalSourceCopyPath = "source.apk",
                    analysisStatus = ProjectAnalysisStatus.INDEXED,
                    fileMetadata = ImportedFileMetadata(
                        displayName = "actual_demo.apk",
                        byteSize = 4096L,
                        mimeType = "application/vnd.android.package-archive",
                        sha256Hex = "aabbcc",
                        sourceUriReference = "content://actual_demo.apk",
                        importedAtEpochMs = 1_000L,
                    ),
                    workspaceRelativePath = "workspaces/$projectId",
                    validationStatus = ValidationStatus.VALID,
                    latestExtractionVersion = 1,
                    latestExtractionStatus = ExtractionStatus.COMPLETED,
                    createdAtEpochMs = 1_000L,
                    lastOpenedAtEpochMs = 1_000L,
                ),
                artifacts = listOf(
                    ProjectArtifact(
                        artifactId = "base_$projectId",
                        projectId = pid,
                        artifactType = ProjectArtifactType.BASE_APK,
                        relativePrivatePath = "source.apk",
                        sha256Hex = "aabbcc",
                        byteSize = 4L,
                        splitIdentifier = "base",
                    ),
                ),
                importSession = AnalysisJobRecord(
                    jobId = "imp_$projectId",
                    projectId = pid,
                    projectName = "Actual Preview Demo",
                    sessionType = SessionType.STATIC_ANALYSIS,
                    jobType = "IMPORT",
                    state = AnalysisJobState.Succeeded(1_000L),
                    createdAtEpochMs = 1_000L,
                    updatedAtEpochMs = 1_000L,
                ),
                activityDetail = "Imported actual_demo.apk",
            )
            database.extractionReportDao().upsertReport(
                com.example.data.database.ExtractionReportEntity.fromDomain(
                    ExtractionReport(
                        reportId = "rep_$projectId",
                        projectId = pid,
                        extractionVersion = 1,
                        status = ExtractionStatus.COMPLETED,
                        manifestDecodeStatus = ManifestDecodeStatus.DECODED,
                        dexCount = 1,
                        dexTotalBytes = 100L,
                        resourceCount = 0,
                        resourceTotalBytes = 0L,
                        assetCount = 0,
                        assetTotalBytes = 0L,
                        nativeLibCount = 0,
                        nativeLibTotalBytes = 0L,
                        nativeAbis = emptyList(),
                        unknownNativeAbis = emptyList(),
                        otherEntryCount = 0,
                        unknownEntryCount = 0,
                        totalExtractedArtifacts = 1,
                        totalExtractedBytes = 100L,
                        warnings = emptyList(),
                        manifestSummaryJsonPath = "extracted/v1/manifest/decoded_manifest.json",
                        reportJsonPath = null,
                        durationMs = 10L,
                        startedAtEpochMs = 1_000L,
                        completedAtEpochMs = 1_010L,
                    ),
                ),
            )

            if (seedScreenshot) {
                val shotFile = File(dir, "actual_preview/screenshots/shot_seed_1.png")
                shotFile.parentFile?.mkdirs()
                shotFile.writeBytes(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47))
                actualRepo.saveScreenshot(
                    ActualPreviewScreenshotRecord(
                        screenshotId = "shot_seed_1",
                        projectId = pid,
                        sessionStateAtCapture = "READY",
                        source = ScreenshotSource.PHOTO_PICKER,
                        relativePrivatePath = "actual_preview/screenshots/shot_seed_1.png",
                        widthPx = 720,
                        heightPx = 1280,
                        byteSize = 4L,
                        capturedAtEpochMs = 2_000L,
                    ),
                )
            }
        }

        val analyzer = CompatibilityAnalyzer(storageManager, platformBridge)
        val coordinator = ActualPreviewCoordinator(storageManager, platformBridge, analyzer)
        val screenshotCaptureManager = ScreenshotCaptureManager(context, storageManager, dispatchers)

        return ActualPreviewViewModel(
            projectId = ProjectId(projectId),
            observeProjectsUseCase = ObserveProjectsUseCase(projectRepo),
            observeProjectArtifactsUseCase = ObserveProjectArtifactsUseCase(projectRepo),
            observeLatestExtractionReportUseCase = ObserveLatestExtractionReportUseCase(projectRepo),
            observeExtractedArtifactsUseCase = ObserveExtractedArtifactsUseCase(projectRepo),
            observeActualPreviewSessionUseCase = ObserveActualPreviewSessionUseCase(actualRepo),
            observeActualPreviewScreenshotsUseCase = ObserveActualPreviewScreenshotsUseCase(actualRepo),
            loadPreviewDecodedManifestUseCase = LoadPreviewDecodedManifestUseCase(previewEngine),
            analyzeCompatibilityUseCase = AnalyzeActualPreviewCompatibilityUseCase(
                analyzer = analyzer,
                storageManager = storageManager,
                storageCapacityProvider = StorageCapacityProvider { 500_000_000L },
            ),
            evaluateStrategiesUseCase = EvaluateActualPreviewStrategiesUseCase(coordinator),
            buildConsentUseCase = BuildActualInstallConsentUseCase(coordinator),
            startConsentedInstallUseCase = StartConsentedInstallUseCase(coordinator),
            launchTargetAppUseCase = LaunchActualTargetAppUseCase(coordinator),
            refreshObservableSessionUseCase = RefreshObservableActualSessionUseCase(coordinator),
            saveSessionUseCase = SaveActualPreviewSessionUseCase(actualRepo),
            saveScreenshotUseCase = SaveActualPreviewScreenshotUseCase(actualRepo),
            screenshotCaptureManager = screenshotCaptureManager,
            projectRepository = projectRepo,
        )
    }

    private class UiTestPlatformBridge : ActualPreviewPlatformBridge {
        var committedInstalls: Int = 0
        val installedSnapshots = mutableMapOf<String, InstalledPackageSnapshot>()

        override fun deviceSdkInt(): Int = 36
        override fun deviceSupportedAbis(): List<String> = listOf("arm64-v8a", "x86_64")
        override fun canRequestPackageInstalls(): Boolean = true
        override fun buildUnknownSourcesSettingsIntent(): Intent = Intent("test.unknown")
        override fun buildAppInfoSettingsIntent(packageName: String): Intent = Intent("test.appinfo")
        override fun inspectInstalledPackage(packageName: String): InstalledPackageSnapshot? = installedSnapshots[packageName]
        override fun extractArchiveSigningSha256(apkFile: File): String = "AA:BB:CC:11:22"

        override fun inspectMultiWindowSupport(
            manifest: DecodedManifestDocument?,
            isHostInMultiWindowMode: Boolean,
            screenWidthDp: Int,
        ): MultiWindowAssessment = MultiWindowAssessment(
            supported = true,
            statusLabel = if (screenWidthDp >= 600) "Multi-Window Eligible" else "Compact Screen",
            explanation = "Side-by-side placement test guidance.",
        )

        override fun observeTargetRuntimeStatus(packageName: String): ObservableProcessStatus =
            if (installedSnapshots.containsKey(packageName)) {
                ObservableProcessStatus.INSTALLED_NOT_FOREGROUND
            } else {
                ObservableProcessStatus.NOT_INSTALLED
            }

        override fun commitPackageInstallerSession(
            projectId: ProjectId,
            packageName: String?,
            apkFiles: List<File>,
        ): InstallCommitResult {
            committedInstalls++
            return InstallCommitResult.Submitted(99)
        }

        override fun launchTargetApp(packageName: String): LaunchTargetResult = LaunchTargetResult.Launched
    }
}
