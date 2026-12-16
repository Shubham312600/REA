package com.example.features.preview

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.dp
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.AnalysisJobState
import com.example.core.model.ApkContainerType
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectId
import com.example.core.model.SessionType
import com.example.core.model.ValidationStatus
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalDecompilerRepository
import com.example.data.repositories.LocalPreviewRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.decompiler.BuiltInPureKotlinDecompilerProvider
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompilationStatus
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompilerProviderRegistry
import com.example.domain.usecases.BuildExplorerCatalogUseCase
import com.example.domain.usecases.BuildPreviewBundleUseCase
import com.example.domain.usecases.DiscoverPreviewScreensUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObservePreviewSessionUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.SavePreviewSessionUseCase
import com.example.explorer.ExplorerDocumentLoader
import com.example.extraction.ArtifactExtractionStatus
import com.example.extraction.DecodedApplicationInfo
import com.example.extraction.DecodedComponentInfo
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.extraction.ExtractionStatus
import com.example.extraction.ManifestDecodeStatus
import com.example.features.workspace.WorkspaceScreen
import com.example.features.workspace.WorkspaceViewModel
import com.example.preview.PreviewEngine
import com.example.ui.theme.ApkInspectorTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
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
class ReconstructedPreviewUiTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager

    private val dispatchers = object : DispatcherProvider {
        override val main: CoroutineDispatcher = Dispatchers.Main
        override val io: CoroutineDispatcher = Dispatchers.IO
        override val default: CoroutineDispatcher = Dispatchers.Default
    }

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        storageManager = WorkspaceStorageManager(context)
        storageManager.clearAllWorkspaces()
        database = Room.inMemoryDatabaseBuilder(context, ApkInspectorDatabase::class.java)
            .allowMainThreadQueries()
            .build()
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

    private fun seedProjectAndCreateViewModel(projectIdStr: String = "prev_ui_proj"): PreviewViewModel {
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
        val decompilerRepo = LocalDecompilerRepository(
            database = database,
            logger = logger,
            dispatchers = dispatchers,
        )
        val previewRepo = LocalPreviewRepository(database = database, logger = logger, dispatchers = dispatchers)
        val previewEngine = PreviewEngine(storageManager, dispatchers)
        val decompEngine = com.example.decompiler.DecompilationEngine(
            providerRegistry = DecompilerProviderRegistry(
                listOf(BuiltInPureKotlinDecompilerProvider()),
                BuiltInPureKotlinDecompilerProvider.PROVIDER_ID,
            ),
            storageManager = storageManager,
            safSourceAccess = object : com.example.apk.SafSourceAccess {
                override fun inspectAndAcquireReadPermission(uriString: String) = error("unused")
                override fun openInputStream(uriString: String) = error("unused")
            },
            projectRepository = projectRepo,
            decompilerRepository = decompilerRepo,
            logger = logger,
            dispatchers = dispatchers,
        )
        val docLoader = ExplorerDocumentLoader(storageManager, decompEngine, dispatchers)

        runBlocking<Unit> {
            val pid = ProjectId(projectIdStr)
            val dir = (storageManager.resolveProjectWorkingDirectory(projectIdStr) as AppResult.Success).value
            File(dir, "extracted/v1/manifest").mkdirs()
            val manifestDoc = DecodedManifestDocument(
                packageName = "com.demo.preview",
                versionName = "1.0",
                versionCode = 1L,
                minSdkVersion = 24,
                targetSdkVersion = 36,
                compileSdkVersion = 36,
                sharedUserId = null,
                splitName = null,
                application = DecodedApplicationInfo(label = "Preview Demo"),
                permissions = emptyList(),
                customPermissions = emptyList(),
                usesFeatures = emptyList(),
                activities = listOf(
                    DecodedComponentInfo(type = "activity", name = ".MainActivity"),
                    DecodedComponentInfo(type = "activity", name = ".DetailActivity"),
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
                com.example.extraction.StructuredManifestDecoder.toJsonString(manifestDoc),
                Charsets.UTF_8,
            )
            File(dir, "extracted/v1/res/layout").mkdirs()
            File(dir, "extracted/v1/res/layout/activity_main.xml").writeText(
                """
                <LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
                    android:id="@+id/root_box"
                    android:orientation="vertical"
                    android:padding="12dp">
                    <TextView
                        android:id="@+id/hero_title"
                        android:text="@string/hero_heading"
                        android:textStyle="bold" />
                    <WebView
                        android:id="@+id/embedded_web" />
                    <Button
                        android:id="@+id/go_detail_btn"
                        android:text="Open Details" />
                </LinearLayout>
                """.trimIndent(),
                Charsets.UTF_8,
            )
            File(dir, "extracted/v1/res/layout/activity_detail.xml").writeText(
                """<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"><TextView android:id="@+id/detail_lbl" android:text="Detail Screen"/></LinearLayout>""",
                Charsets.UTF_8,
            )
            File(dir, "decompiled/c1").mkdirs()
            File(dir, "decompiled/c1/MainActivity.java").writeText(
                """public class MainActivity { void onCreate() { setContentView(0x7f0e0001); startActivity(DetailActivity.class); } }""",
                Charsets.UTF_8,
            )

            projectRepo.saveImportedProject(
                project = InspectorProject(
                    id = pid,
                    name = "Preview Demo APK",
                    packageNameHint = "com.demo.preview",
                    versionName = "1.0",
                    versionCode = 1L,
                    containerType = ApkContainerType.APK,
                    analysisStatus = ProjectAnalysisStatus.INDEXED,
                    fileMetadata = ImportedFileMetadata(
                        displayName = "demo.apk",
                        byteSize = 10_000L,
                        mimeType = "application/vnd.android.package-archive",
                        sha256Hex = "abcd",
                        sourceUriReference = "content://demo.apk",
                        importedAtEpochMs = 1_000L,
                    ),
                    workspaceRelativePath = "workspaces/$projectIdStr",
                    validationStatus = ValidationStatus.VALID,
                    latestExtractionVersion = 1,
                    latestExtractionStatus = ExtractionStatus.COMPLETED,
                    createdAtEpochMs = 1_000L,
                    lastOpenedAtEpochMs = 1_000L,
                ),
                artifacts = emptyList(),
                importSession = AnalysisJobRecord(
                    jobId = "imp_$projectIdStr",
                    projectId = pid,
                    projectName = "Preview Demo APK",
                    sessionType = SessionType.STATIC_ANALYSIS,
                    jobType = "APK_IMPORT",
                    state = AnalysisJobState.Succeeded(1_000L),
                    createdAtEpochMs = 1_000L,
                    updatedAtEpochMs = 1_000L,
                ),
                activityDetail = "Imported demo.apk",
            )
            projectRepo.saveExtractionOutcome(
                report = ExtractionReport(
                    reportId = "rep_prev_1",
                    projectId = pid,
                    extractionVersion = 1,
                    status = ExtractionStatus.COMPLETED,
                    manifestDecodeStatus = ManifestDecodeStatus.DECODED,
                    dexCount = 1,
                    resourceCount = 2,
                    totalExtractedArtifacts = 2,
                    totalExtractedBytes = 1024L,
                    manifestSummaryJsonPath = "extracted/v1/manifest/decoded_manifest.json",
                    startedAtEpochMs = 1_000L,
                    completedAtEpochMs = 1_050L,
                ),
                artifacts = listOf(
                    ExtractedArtifactRecord(
                        artifactId = "art_layout_main",
                        projectId = pid,
                        extractionVersion = 1,
                        category = ExtractedArtifactCategory.RESOURCE,
                        subcategory = "res_layout",
                        originalEntryPath = "res/layout/activity_main.xml",
                        safeRelativeOutputPath = "extracted/v1/res/layout/activity_main.xml",
                        byteSize = 400L,
                        sha256Hex = "11",
                        extractionStatus = ArtifactExtractionStatus.EXTRACTED,
                        decoderStatus = "DECODED",
                        createdAtEpochMs = 1_000L,
                    ),
                    ExtractedArtifactRecord(
                        artifactId = "art_layout_detail",
                        projectId = pid,
                        extractionVersion = 1,
                        category = ExtractedArtifactCategory.RESOURCE,
                        subcategory = "res_layout",
                        originalEntryPath = "res/layout/activity_detail.xml",
                        safeRelativeOutputPath = "extracted/v1/res/layout/activity_detail.xml",
                        byteSize = 200L,
                        sha256Hex = "22",
                        extractionStatus = ArtifactExtractionStatus.EXTRACTED,
                        decoderStatus = "DECODED",
                        createdAtEpochMs = 1_000L,
                    ),
                ),
                extractionJob = AnalysisJobRecord(
                    jobId = "ext_$projectIdStr",
                    projectId = pid,
                    projectName = "Preview Demo APK",
                    sessionType = SessionType.STATIC_ANALYSIS,
                    jobType = "APK_EXTRACTION",
                    state = AnalysisJobState.Succeeded(1_050L),
                    createdAtEpochMs = 1_000L,
                    updatedAtEpochMs = 1_050L,
                ),
                updateProjectLatestVersion = true,
                activityDetail = "Extracted test workspace",
            )

            decompilerRepo.saveDecompilationOutcome(
                job = DecompilationJobRecord(
                    jobId = "djob_prev_1",
                    projectId = pid,
                    extractionVersion = 1,
                    cacheKey = "ck_prev_1",
                    providerId = BuiltInPureKotlinDecompilerProvider.PROVIDER_ID,
                    providerVersion = "1.0.0",
                    status = DecompilationStatus.COMPLETED,
                    allClassesSucceeded = true,
                    totalDexCount = 1,
                    totalClassCount = 1,
                    decompiledClassCount = 1,
                    failedClassCount = 0,
                    totalMethodCount = 1,
                    decodedResourceCount = 3,
                    unsupportedResourceCount = 0,
                    outputRelativeRoot = "decompiled/c1",
                    elapsedMs = 10L,
                    startedAtEpochMs = 1_000L,
                    completedAtEpochMs = 1_010L,
                ),
                dexUnits = emptyList(),
                classes = listOf(
                    DecompiledClassRecord(
                        stableId = "cls_main",
                        projectId = pid,
                        jobId = "djob_prev_1",
                        dexFileName = "classes.dex",
                        descriptor = "Lcom/demo/preview/MainActivity;",
                        displayName = "com.demo.preview.MainActivity",
                        mappedDisplayName = null,
                        packageName = "com.demo.preview",
                        accessFlags = 1,
                        accessSummary = "public",
                        superClassDescriptor = "Landroid/app/Activity;",
                        interfaceDescriptors = emptyList(),
                        sourceFileName = "MainActivity.java",
                        isObfuscatedHeuristic = false,
                        hasLineNumbers = true,
                        isPartialOrApproximate = false,
                        methodCount = 1,
                        fieldCount = 0,
                        javaRelativePath = "decompiled/c1/MainActivity.java",
                        smaliRelativePath = "decompiled/c1/MainActivity.smali",
                    ),
                ),
                resources = listOf(
                    DecodedResourceEntry(
                        entryId = "res_l_main",
                        projectId = pid,
                        jobId = "djob_prev_1",
                        resourceIdHex = "0x7f0e0001",
                        packageName = "com.demo.preview",
                        typeName = "layout",
                        entryName = "activity_main",
                        resourceCategory = DecodedResourceType.XML_FILE,
                        configQualifier = "default",
                        valuePreview = "res/layout/activity_main.xml",
                        rawValueType = "TYPE_STRING",
                        isUnknownOrUnsupported = false,
                        decodedXmlRelativePath = "extracted/v1/res/layout/activity_main.xml",
                        sourceRelativePath = "extracted/v1/resources/resources.arsc",
                    ),
                    DecodedResourceEntry(
                        entryId = "res_str_en",
                        projectId = pid,
                        jobId = "djob_prev_1",
                        resourceIdHex = "0x7f0a0001",
                        packageName = "com.demo.preview",
                        typeName = "string",
                        entryName = "hero_heading",
                        resourceCategory = DecodedResourceType.STRING,
                        configQualifier = "default",
                        valuePreview = "Static Dashboard",
                        rawValueType = "TYPE_STRING",
                        isUnknownOrUnsupported = false,
                        decodedXmlRelativePath = null,
                        sourceRelativePath = "extracted/v1/resources/resources.arsc",
                    ),
                    DecodedResourceEntry(
                        entryId = "res_str_fr",
                        projectId = pid,
                        jobId = "djob_prev_1",
                        resourceIdHex = "0x7f0a0001",
                        packageName = "com.demo.preview",
                        typeName = "string",
                        entryName = "hero_heading",
                        resourceCategory = DecodedResourceType.STRING,
                        configQualifier = "fr",
                        valuePreview = "Tableau Statique",
                        rawValueType = "TYPE_STRING",
                        isUnknownOrUnsupported = false,
                        decodedXmlRelativePath = null,
                        sourceRelativePath = "extracted/v1/resources/resources.arsc",
                    ),
                ),
                analysisJob = AnalysisJobRecord(
                    jobId = "dec_$projectIdStr",
                    projectId = pid,
                    projectName = "Preview Demo APK",
                    sessionType = SessionType.STATIC_ANALYSIS,
                    jobType = "DECOMPILATION",
                    state = AnalysisJobState.Succeeded(1_010L),
                    createdAtEpochMs = 1_000L,
                    updatedAtEpochMs = 1_010L,
                ),
                activityTitle = "Decompilation Completed",
                activityDetail = "Decompiled test workspace",
            )
        }

        return PreviewViewModel(
            projectId = ProjectId(projectIdStr),
            initialDocumentId = null,
            observeProjects = ObserveProjectsUseCase(projectRepo),
            observeLatestExtractionReport = ObserveLatestExtractionReportUseCase(projectRepo),
            observeExtractedArtifacts = ObserveExtractedArtifactsUseCase(projectRepo),
            observeLatestUsableDecompilationJob = ObserveLatestUsableDecompilationJobUseCase(decompilerRepo),
            observeDecompiledClasses = ObserveDecompiledClassesUseCase(decompilerRepo),
            observeDecodedResources = ObserveDecodedResourcesUseCase(decompilerRepo),
            observePreviewSession = ObservePreviewSessionUseCase(previewRepo),
            savePreviewSession = SavePreviewSessionUseCase(previewRepo),
            buildExplorerCatalog = BuildExplorerCatalogUseCase(docLoader),
            loadPreviewDecodedManifest = LoadPreviewDecodedManifestUseCase(previewEngine),
            discoverPreviewScreens = DiscoverPreviewScreensUseCase(previewEngine),
            buildPreviewBundle = BuildPreviewBundleUseCase(previewEngine),
        )
    }

    @Test
    @Config(sdk = [36], qualifiers = "w960dp-h720dp-land")
    fun `renders reconstructed preview on wide viewport, switches locale, inspects node, and deep-links to Explorer`() {
        val viewModel = seedProjectAndCreateViewModel()
        var openedDocId: String? = null

        composeTestRule.setContent {
            ApkInspectorTheme {
                Box(modifier = Modifier.width(960.dp).height(720.dp)) {
                    ReconstructedPreviewScreen(
                        viewModel = viewModel,
                        onNavigateBack = {},
                        onOpenInExplorer = { docId -> openedDocId = docId },
                        onOpenDecompiler = {},
                    )
                }
            }
        }

        waitForTag("preview_wide_layout")
        waitForTag("preview_synthetic_device_frame")

        composeTestRule.onNodeWithTag("preview_truthfulness_banner").assertIsDisplayed()
        composeTestRule.onNodeWithText("Static Dashboard").assertIsDisplayed()

        // Open Reconstructed vs Actual comparison dialog
        composeTestRule.onNodeWithTag("preview_mode_info_button").performClick()
        waitForTag("preview_mode_comparison_dialog")
        composeTestRule.onNodeWithTag("preview_mode_dialog_close").performClick()
        composeTestRule.waitForIdle()

        // Switch device profile locale to "fr" and verify layout updates dynamically
        composeTestRule.onNodeWithTag("preview_wide_left_profile").performClick()
        waitForTag("preview_profile_locale_fr")
        composeTestRule.onNodeWithTag("preview_profile_locale_fr").performScrollTo().performClick()
        composeTestRule.waitUntil(timeoutMillis = 5_000L) {
            ShadowLooper.idleMainLooper()
            viewModel.uiState.value.deviceProfile.localeTag == "fr"
        }
        composeTestRule.onNodeWithText("Tableau Statique").assertIsDisplayed()

        // Tap the Button node to inspect its properties, Inferred Interaction card, and Explorer deep-link
        val buttonNode = viewModel.uiState.value.bundle!!.nodeIndex.values.first { it.idAttribute == "@+id/go_detail_btn" }
        composeTestRule.onNodeWithTag("preview_ir_node_${buttonNode.nodeId}").performClick()
        waitForTag("preview_element_inspector")
        composeTestRule.onNodeWithTag("preview_open_in_explorer_button").performClick()
        assertEquals("xml:res_l_main", openedDocId)
        composeTestRule.onNodeWithTag("preview_element_inspector")
            .performScrollToNode(hasTestTag("preview_inferred_interaction_card"))
        composeTestRule.onNodeWithTag("preview_inferred_interaction_card").assertIsDisplayed()

        // Check Diagnostics & Raw XML view
        composeTestRule.onNodeWithTag("preview_wide_right_diagnostics").performClick()
        waitForTag("preview_diagnostic_card_UNSUPPORTED_WIDGET")
        composeTestRule.onNodeWithTag("preview_diag_tab_raw_xml").performClick()
        waitForTag("preview_raw_xml_viewer")
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `renders compact viewport tabs without scroll crash and shows unsupported WebView notice`() {
        val viewModel = seedProjectAndCreateViewModel("prev_compact_proj")

        composeTestRule.setContent {
            ApkInspectorTheme {
                Box(modifier = Modifier.width(411.dp).height(891.dp)) {
                    ReconstructedPreviewScreen(
                        viewModel = viewModel,
                        onNavigateBack = {},
                        onOpenInExplorer = {},
                        onOpenDecompiler = {},
                    )
                }
            }
        }

        waitForTag("preview_compact_layout")
        waitForTag("preview_synthetic_device_frame")

        composeTestRule.onNodeWithText("Static Dashboard").assertIsDisplayed()
        composeTestRule.onNodeWithTag("preview_tab_screens").performClick()
        waitForTag("preview_screen_picker_list")
        composeTestRule.onNodeWithTag("preview_tab_diagnostics").performClick()
        waitForTag("preview_diagnostic_card_UNSUPPORTED_WIDGET")
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `workspace distinguishes ready Reconstructed Preview from unavailable Actual Preview`() {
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
        val settingsRepo = com.example.data.repositories.LocalSettingsRepository(
            context = ApplicationProvider.getApplicationContext(),
            logger = logger,
        )
        val pid = ProjectId("ws_prev_proj")
        runBlocking<Unit> {
            projectRepo.saveImportedProject(
                project = InspectorProject(
                    id = pid,
                    name = "Workspace Preview Test",
                    packageNameHint = "com.ws.test",
                    versionName = "1.0",
                    versionCode = 1L,
                    containerType = ApkContainerType.APK,
                    analysisStatus = ProjectAnalysisStatus.INDEXED,
                    fileMetadata = ImportedFileMetadata(
                        displayName = "ws.apk",
                        byteSize = 5000L,
                        mimeType = "application/vnd.android.package-archive",
                        sha256Hex = "1122",
                        sourceUriReference = "content://ws.apk",
                        importedAtEpochMs = 1L,
                    ),
                    workspaceRelativePath = "workspaces/ws_prev_proj",
                    validationStatus = ValidationStatus.VALID,
                    latestExtractionVersion = 1,
                    latestExtractionStatus = ExtractionStatus.COMPLETED,
                    createdAtEpochMs = 1L,
                    lastOpenedAtEpochMs = 1L,
                ),
                artifacts = emptyList(),
                importSession = AnalysisJobRecord(
                    jobId = "imp_ws_prev",
                    projectId = pid,
                    projectName = "Workspace Preview Test",
                    sessionType = SessionType.STATIC_ANALYSIS,
                    jobType = "APK_IMPORT",
                    state = AnalysisJobState.Succeeded(1L),
                    createdAtEpochMs = 1L,
                    updatedAtEpochMs = 1L,
                ),
                activityDetail = "Imported ws.apk",
            )
            settingsRepo.setSelectedProjectId(pid)
        }

        val vm = WorkspaceViewModel(
            savedStateHandle = androidx.lifecycle.SavedStateHandle(),
            observeProjectsUseCase = ObserveProjectsUseCase(projectRepo),
            observeSelectedProjectIdUseCase = com.example.domain.usecases.ObserveSelectedProjectIdUseCase(settingsRepo),
            observeSettingsUseCase = com.example.domain.usecases.ObserveSettingsUseCase(settingsRepo),
        )

        var openedPreviewFor: ProjectId? = null
        composeTestRule.setContent {
            ApkInspectorTheme {
                Box(modifier = Modifier.width(411.dp).height(891.dp)) {
                    WorkspaceScreen(
                        viewModel = vm,
                        onNavigateToProjects = {},
                        onOpenReconstructedPreview = { openedPreviewFor = it },
                    )
                }
            }
        }

        waitForTag("workspace_preview_panel")
        // Actual preview remains unavailable; switch to Reconstructed Preview mode
        composeTestRule.onNodeWithTag("workspace_preview_mode_reconstructed").performClick()
        waitForTag("workspace_open_reconstructed_preview_button")
        composeTestRule.onNodeWithTag("workspace_open_reconstructed_preview_button")
            .performScrollTo()
            .performClick()
        composeTestRule.waitForIdle()
        assertEquals(pid, openedPreviewFor)
    }
}
