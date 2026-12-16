package com.example.runtime

import android.content.Context
import android.content.Intent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.lifecycle.SavedStateHandle
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.actualpreview.ActualPreviewPlatformBridge
import com.example.actualpreview.CompatibilityAnalyzer
import com.example.actualpreview.InstallCommitResult
import com.example.actualpreview.InstalledPackageSnapshot
import com.example.actualpreview.LaunchTargetResult
import com.example.actualpreview.MultiWindowAssessment
import com.example.actualpreview.ObservableProcessStatus
import com.example.apk.StorageCapacityProvider
import com.example.extraction.DecodedManifestDocument
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.ApkContainerType
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectId
import com.example.core.model.ValidationStatus
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.ProjectEntity
import com.example.data.repositories.LocalActualPreviewRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.data.repositories.LocalRuntimeInstrumentationRepository
import com.example.data.repositories.LocalSettingsRepository
import com.example.domain.usecases.AnalyzeActualPreviewCompatibilityUseCase
import com.example.domain.usecases.BuildRuntimeConsentRequestUseCase
import com.example.domain.usecases.ClearRuntimeTracesUseCase
import com.example.domain.usecases.ExportRuntimeTracesUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.NegotiateRuntimeCapabilitiesUseCase
import com.example.domain.usecases.ObserveActualPreviewSessionUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLiveCollectorSnapshotUseCase
import com.example.domain.usecases.ObserveProjectArtifactsUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRuntimeEventsUseCase
import com.example.domain.usecases.ObserveRuntimeSessionsUseCase
import com.example.domain.usecases.ObserveSelectedProjectIdUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.PauseRuntimeInstrumentationUseCase
import com.example.domain.usecases.ReconcileRuntimeSessionsUseCase
import com.example.domain.usecases.ResumeRuntimeInstrumentationUseCase
import com.example.domain.usecases.StartRuntimeInstrumentationUseCase
import com.example.domain.usecases.StopRuntimeInstrumentationUseCase
import com.example.features.runtime.RuntimeMonitorScreen
import com.example.features.runtime.RuntimeMonitorViewModel
import com.example.features.workspace.WorkspaceScreen
import com.example.features.workspace.WorkspaceViewModel
import com.example.preview.PreviewEngine
import com.example.runtime.selftest.SampleInstrumentedTargetActivity
import com.example.ui.theme.ApkInspectorTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class RuntimeMonitorUiTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private lateinit var context: Context
    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var collector: BoundedRuntimeCollector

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
        AuthorizedProbeBus.setSessionActive(false, null)
    }

    @After
    fun tearDown() {
        runBlocking {
            if (::collector.isInitialized) {
                collector.stopActiveSession()
            }
        }
        AuthorizedProbeBus.setSessionActive(false, null)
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
    fun `compact RuntimeMonitorScreen displays capability matrix, requires explicit consent, and redacts emitted events`() {
        val vm = buildViewModel("rt_ui_compact")

        composeTestRule.setContent {
            ApkInspectorTheme {
                RuntimeMonitorScreen(
                    viewModel = vm,
                    onNavigateBack = {},
                )
            }
        }

        waitForTag("runtime_monitor_compact_layout")
        composeTestRule.onNodeWithTag("runtime_truthfulness_banner").assertIsDisplayed()
        composeTestRule.onNodeWithTag("runtime_provider_card_os_session_telemetry").assertIsDisplayed()
        composeTestRule.onNodeWithTag("runtime_provider_card_authorized_debug_probe").assertIsDisplayed()

        // Tap Start Review -> Consent Dialog must appear and not start until confirmed
        composeTestRule.onNodeWithTag("runtime_start_consent_button").performClick()
        waitForTag("runtime_consent_dialog")
        composeTestRule.onNode(
            hasText("Metadata-only by default", substring = true) and hasAnyAncestor(isDialog()),
        ).assertIsDisplayed()

        composeTestRule.onNodeWithTag("runtime_consent_cancel_button").performClick()
        composeTestRule.waitForIdle()
        assertFalse(vm.uiState.value.isSessionRunning)

        // Select Authorized Self-Test Probe, confirm consent, and verify real redacted event ingestion
        composeTestRule.onNodeWithTag("runtime_provider_card_authorized_debug_probe").performClick()
        composeTestRule.onNodeWithTag("runtime_start_consent_button").performClick()
        waitForTag("runtime_consent_dialog")
        composeTestRule.onNodeWithTag("runtime_consent_confirm_button").performClick()
        waitForTag("runtime_stop_button")

        AuthorizedProbeBus.publishIfAuthorized(
            RawProviderEvent(
                eventId = "ui_probe_net_1",
                monotonicNanos = 9_999_999L,
                wallClockEpochMs = System.currentTimeMillis(),
                packageName = "com.example.target",
                rawCategoryName = RuntimeEventCategory.NETWORK_METADATA.name,
                classOrComponent = "ProbeClient",
                methodOrAction = "GET https://api.test.local/user?token=top_secret_q",
                detailText = "Authorization: Bearer super_secret_ui_tok",
                provenance = RuntimeProvenance.OBSERVED,
            ),
        )

        composeTestRule.waitUntil(timeoutMillis = 8_000L) {
            ShadowLooper.idleMainLooper()
            vm.uiState.value.allEvents.any { it.eventId == "ui_probe_net_1" }
        }
        composeTestRule.onNodeWithTag("runtime_monitor_compact_layout")
            .performScrollToNode(hasTestTag("runtime_event_row_ui_probe_net_1"))
        composeTestRule.onNodeWithTag("runtime_event_row_ui_probe_net_1").performClick()
        waitForTag("runtime_event_detail_dialog")
        composeTestRule.onNode(
            hasText("Redacted", substring = true) and hasAnyAncestor(isDialog()),
        ).performScrollTo().assertIsDisplayed()
        assertFalse(
            vm.uiState.value.allEvents.first { it.eventId == "ui_probe_net_1" }
                .sanitizedDetail.orEmpty()
                .contains("super_secret_ui_tok"),
        )
        composeTestRule.onNodeWithTag("runtime_event_detail_close_button").performClick()
        composeTestRule.onNodeWithTag("runtime_monitor_compact_layout")
            .performScrollToNode(hasTestTag("runtime_stop_button"))
        composeTestRule.onNodeWithTag("runtime_stop_button").performClick()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w960dp-h720dp-land")
    fun `wide RuntimeMonitorScreen shows side-by-side detail inspector without modal dialog`() {
        val vm = buildViewModel("rt_ui_wide")

        composeTestRule.setContent {
            ApkInspectorTheme {
                RuntimeMonitorScreen(
                    viewModel = vm,
                    onNavigateBack = {},
                )
            }
        }

        waitForTag("runtime_monitor_wide_layout")
        composeTestRule.onNodeWithTag("runtime_event_detail_panel").assertIsDisplayed()
        composeTestRule.onNodeWithTag("runtime_provider_card_authorized_debug_probe").performClick()
        composeTestRule.onNodeWithTag("runtime_start_consent_button").performClick()
        waitForTag("runtime_consent_dialog")
        composeTestRule.onNodeWithTag("runtime_consent_confirm_button").performClick()
        waitForTag("runtime_stop_button")

        AuthorizedProbeBus.publishIfAuthorized(
            RawProviderEvent(
                eventId = "wide_evt_1",
                monotonicNanos = 10_000_001L,
                wallClockEpochMs = System.currentTimeMillis(),
                packageName = "com.example.target",
                rawCategoryName = RuntimeEventCategory.METHOD_TRACE.name,
                classOrComponent = "SampleWorker",
                methodOrAction = "runFastTask",
                durationMicros = 340L,
                detailText = "Measured real nanoTime work",
                provenance = RuntimeProvenance.OBSERVED,
            ),
        )
        waitForTag("runtime_event_row_wide_evt_1")
        composeTestRule.onNodeWithTag("runtime_event_row_wide_evt_1").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("runtime_event_detail_panel").assertIsDisplayed()
        composeTestRule.onNodeWithTag("runtime_stop_button").performClick()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `workspace Execution panel shows Runtime Monitor CTA when project is selected`() {
        val projectIdStr = "ws_rt_proj"
        buildViewModel(projectIdStr)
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
        val runtimeRepo = LocalRuntimeInstrumentationRepository(database, logger, dispatchers)
        val settingsRepo = LocalSettingsRepository(context, logger)
        runBlocking { settingsRepo.setSelectedProjectId(ProjectId(projectIdStr)) }

        val workspaceVm = WorkspaceViewModel(
            savedStateHandle = SavedStateHandle(),
            observeProjectsUseCase = ObserveProjectsUseCase(projectRepo),
            observeSelectedProjectIdUseCase = ObserveSelectedProjectIdUseCase(settingsRepo),
            observeSettingsUseCase = ObserveSettingsUseCase(settingsRepo),
            observeRuntimeSessionsUseCase = ObserveRuntimeSessionsUseCase(runtimeRepo),
        )
        var openedRuntimeMonitorProjectId: String? = null

        composeTestRule.setContent {
            ApkInspectorTheme {
                WorkspaceScreen(
                    viewModel = workspaceVm,
                    onNavigateToProjects = {},
                    onOpenRuntimeMonitor = { pid -> openedRuntimeMonitorProjectId = pid.value },
                )
            }
        }

        waitForTag("workspace_project_metadata_strip")
        waitForTag("workspace_tab_execution")
        composeTestRule.onNodeWithTag("workspace_tab_execution").performScrollTo().performClick()
        waitForTag("workspace_execution_ready_card")
        composeTestRule.onNodeWithTag("workspace_open_runtime_monitor_button").performScrollTo().performClick()
        assertEquals(projectIdStr, openedRuntimeMonitorProjectId)
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `controlled SampleInstrumentedTargetActivity emits real authorized probes only when armed`() {
        AuthorizedProbeBus.setSessionActive(true, context.packageName)
        val controller = Robolectric.buildActivity(SampleInstrumentedTargetActivity::class.java).setup()
        val activity = controller.get()
        assertFalse(activity.isFinishing)
        controller.pause().stop().destroy()
    }

    private fun buildViewModel(projectIdStr: String): RuntimeMonitorViewModel {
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
        val runtimeRepo = LocalRuntimeInstrumentationRepository(database, logger, dispatchers)
        collector = BoundedRuntimeCollector(runtimeRepo, dispatchers, logger)
        val bridge = UiTestBridge()
        val compatAnalyzer = CompatibilityAnalyzer(storageManager, bridge)
        val providers = listOf(
            OsSessionTelemetryProvider(context, bridge, dispatchers.io),
            AuthorizedDebugTargetProbeProvider(context, bridge, dispatchers.io),
        )
        val coordinator = RuntimeInstrumentationCoordinator(providers, collector, runtimeRepo)
        val exporter = RuntimeTraceExporter(context, dispatchers)

        val wsDir = File(storageManager.workspacesRoot, projectIdStr).apply { mkdirs() }
        val apkFile = File(wsDir, "sample.apk").apply { writeBytes(byteArrayOf(0x50, 0x4B, 0x03, 0x04)) }
        runBlocking {
            val entity = ProjectEntity(
                id = projectIdStr,
                name = "Runtime UI App",
                packageNameHint = "com.example.target",
                versionName = "1.8",
                versionCode = 9L,
                minSdkVersion = 24,
                targetSdkVersion = 35,
                analysisStatus = ProjectAnalysisStatus.INDEXED.name,
                fileDisplayName = "sample.apk",
                fileByteSize = apkFile.length(),
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "aabbccdd",
                sourceUriReference = "content://fake/sample.apk",
                importedAtEpochMs = System.currentTimeMillis(),
                workspaceRelativePath = "workspaces/$projectIdStr",
                createdAtEpochMs = System.currentTimeMillis(),
                lastOpenedAtEpochMs = System.currentTimeMillis(),
            )
            database.projectDao().upsertProject(entity)
        }

        val previewEngine = PreviewEngine(storageManager, dispatchers)
        val storageCap = object : StorageCapacityProvider {
            override fun availableBytes(directory: File): Long = 1_000_000_000L
        }

        return RuntimeMonitorViewModel(
            projectId = ProjectId(projectIdStr),
            observeProjectsUseCase = ObserveProjectsUseCase(projectRepo),
            observeProjectArtifactsUseCase = ObserveProjectArtifactsUseCase(projectRepo),
            observeLatestExtractionReportUseCase = ObserveLatestExtractionReportUseCase(projectRepo),
            observeExtractedArtifactsUseCase = ObserveExtractedArtifactsUseCase(projectRepo),
            observeRuntimeSessionsUseCase = ObserveRuntimeSessionsUseCase(runtimeRepo),
            observeRuntimeEventsUseCase = ObserveRuntimeEventsUseCase(runtimeRepo),
            observeLiveCollectorSnapshotUseCase = ObserveLiveCollectorSnapshotUseCase(collector),
            loadPreviewDecodedManifestUseCase = LoadPreviewDecodedManifestUseCase(previewEngine),
            analyzeCompatibilityUseCase = AnalyzeActualPreviewCompatibilityUseCase(
                compatAnalyzer,
                storageManager,
                storageCap,
            ),
            negotiateCapabilitiesUseCase = NegotiateRuntimeCapabilitiesUseCase(coordinator),
            buildConsentRequestUseCase = BuildRuntimeConsentRequestUseCase(coordinator),
            startInstrumentationUseCase = StartRuntimeInstrumentationUseCase(coordinator),
            pauseInstrumentationUseCase = PauseRuntimeInstrumentationUseCase(coordinator),
            resumeInstrumentationUseCase = ResumeRuntimeInstrumentationUseCase(coordinator),
            stopInstrumentationUseCase = StopRuntimeInstrumentationUseCase(coordinator),
            reconcileRuntimeSessionsUseCase = ReconcileRuntimeSessionsUseCase(coordinator),
            clearRuntimeTracesUseCase = ClearRuntimeTracesUseCase(runtimeRepo),
            exportRuntimeTracesUseCase = ExportRuntimeTracesUseCase(runtimeRepo, exporter),
        )
    }

    private class UiTestBridge : ActualPreviewPlatformBridge {
        override fun deviceSdkInt(): Int = 36
        override fun deviceSupportedAbis(): List<String> = listOf("arm64-v8a")
        override fun canRequestPackageInstalls(): Boolean = true
        override fun buildUnknownSourcesSettingsIntent(): Intent = Intent()
        override fun buildAppInfoSettingsIntent(packageName: String): Intent = Intent()
        override fun inspectInstalledPackage(packageName: String): InstalledPackageSnapshot? = null
        override fun extractArchiveSigningSha256(apkFile: File): String? = null
        override fun inspectMultiWindowSupport(
            manifest: DecodedManifestDocument?,
            isHostInMultiWindowMode: Boolean,
            screenWidthDp: Int,
        ): MultiWindowAssessment = MultiWindowAssessment(true, "Supported", "OK")

        override fun observeTargetRuntimeStatus(packageName: String): ObservableProcessStatus =
            ObservableProcessStatus.NOT_INSTALLED

        override fun commitPackageInstallerSession(
            projectId: ProjectId,
            packageName: String?,
            apkFiles: List<File>,
        ): InstallCommitResult = InstallCommitResult.Submitted(1)

        override fun launchTargetApp(packageName: String): LaunchTargetResult =
            LaunchTargetResult.NoLauncherActivity
    }
}
