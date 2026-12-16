package com.example.features.projectdetail

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.apk.ApkFixtureBuilder
import com.example.apk.ApkImportEngine
import com.example.apk.SafSourceAccess
import com.example.apk.SourceDocumentMetadata
import com.example.apk.StorageCapacityProvider
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.AppSettings
import com.example.core.model.ProjectId
import com.example.core.model.SecurityLimitPreset
import com.example.core.model.ThemeMode
import com.example.core.model.WorkspaceLayoutMode
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalProjectRepository
import com.example.domain.repositories.SettingsRepository
import com.example.domain.usecases.ExtractApkUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import com.example.domain.usecases.VerifyExtractionIntegrityUseCase
import com.example.extraction.ApkExtractionEngine
import com.example.ui.theme.ApkInspectorTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.io.File
import java.io.FileInputStream
import java.io.InputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ProjectDetailUiTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var fixtureDir: File

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        storageManager = WorkspaceStorageManager(context)
        storageManager.clearAllWorkspaces()
        database = Room.inMemoryDatabaseBuilder(context, ApkInspectorDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        fixtureDir = File(context.cacheDir, "detail_ui_fixtures_${System.nanoTime()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun waitForTag(tag: String, timeoutMillis: Long = 5_000L) {
        composeTestRule.waitUntil(timeoutMillis = timeoutMillis) {
            ShadowLooper.idleMainLooper()
            composeTestRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `project detail runs extraction displays categories manifest overview warnings and browses artifacts`() {
        val dispatchers = object : DispatcherProvider {
            override val main: CoroutineDispatcher = Dispatchers.Main
            override val io: CoroutineDispatcher = Dispatchers.IO
            override val default: CoroutineDispatcher = Dispatchers.Default
        }
        val logger = LocalAppLogger(storageManager.diagnosticsRoot)
        val repository = LocalProjectRepository(
            database = database,
            projectDao = database.projectDao(),
            projectArtifactDao = database.projectArtifactDao(),
            analysisJobDao = database.analysisJobDao(),
            activityEventDao = database.activityEventDao(),
            storageManager = storageManager,
            logger = logger,
            dispatchers = dispatchers,
        )
        val settingsRepo = object : SettingsRepository {
            private val settings = MutableStateFlow(AppSettings())
            private val selectedId = MutableStateFlow<ProjectId?>(null)
            override fun observeSettings(): Flow<AppSettings> = settings
            override fun observeSelectedProjectId(): Flow<ProjectId?> = selectedId
            override suspend fun setThemeMode(themeMode: ThemeMode) = AppResult.Success(Unit)
            override suspend fun setDefaultWorkspaceLayout(layoutMode: WorkspaceLayoutMode) = AppResult.Success(Unit)
            override suspend fun setLoggingEnabled(enabled: Boolean) = AppResult.Success(Unit)
            override suspend fun setMinimumLogLevel(level: com.example.core.logging.LogLevel) = AppResult.Success(Unit)
            override suspend fun setSecurityLimitPreset(preset: SecurityLimitPreset) = AppResult.Success(Unit)
            override suspend fun setSelectedProjectId(projectId: ProjectId?): AppResult<Unit> {
                selectedId.value = projectId
                return AppResult.Success(Unit)
            }
        }

        // Import a real fixture APK first
        val apkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "detail_demo.apk"),
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest(packageName = "com.example.detaildemo"),
                "resources.arsc" to ApkFixtureBuilder.minimalResourcesArsc("Detail Demo"),
                "classes.dex" to ApkFixtureBuilder.validDexBytes(),
                "classes2.dex" to ApkFixtureBuilder.validDexBytes(),
                "res/drawable/icon.png" to byteArrayOf(1, 2, 3, 4),
                "assets/info.txt" to "hello".toByteArray(),
                "lib/arm64-v8a/libcore.so" to byteArrayOf(0x7F, 0x45, 0x4C, 0x46),
                "lib/unknown-abi/libodd.so" to byteArrayOf(0x7F, 0x45, 0x4C, 0x46),
            ),
        )
        val saf = object : SafSourceAccess {
            override fun inspectAndAcquireReadPermission(uriString: String) = AppResult.Success(
                SourceDocumentMetadata(
                    uriString = uriString,
                    displayName = apkFile.name,
                    reportedByteSize = apkFile.length(),
                    mimeType = "application/vnd.android.package-archive",
                    persistablePermissionGranted = true,
                ),
            )

            override fun openInputStream(uriString: String): AppResult<InputStream> =
                AppResult.Success(FileInputStream(apkFile))
        }
        val importEngine = ApkImportEngine(
            safSourceAccess = saf,
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = repository,
            logger = logger,
            dispatchers = dispatchers,
        )
        val imported = runBlocking {
            importEngine.importDocument("content://fake/detail_demo.apk", SecurityLimits())
        }
        assertTrue(imported is AppResult.Success)
        val projectId = (imported as AppResult.Success).value.project.id

        val extractionEngine = ApkExtractionEngine(
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = repository,
            logger = logger,
            dispatchers = dispatchers,
        )
        val viewModel = ProjectDetailViewModel(
            projectId = projectId,
            observeProjectsUseCase = ObserveProjectsUseCase(repository),
            observeLatestExtractionReportUseCase = ObserveLatestExtractionReportUseCase(repository),
            observeExtractedArtifactsUseCase = ObserveExtractedArtifactsUseCase(repository),
            observeSettingsUseCase = ObserveSettingsUseCase(settingsRepo),
            extractApkUseCase = ExtractApkUseCase(extractionEngine),
            verifyExtractionIntegrityUseCase = VerifyExtractionIntegrityUseCase(extractionEngine),
            selectWorkspaceProjectUseCase = SelectWorkspaceProjectUseCase(repository, settingsRepo),
            storageManager = storageManager,
        )

        composeTestRule.setContent {
            ApkInspectorTheme(themeMode = ThemeMode.DARK) {
                ProjectDetailScreen(
                    viewModel = viewModel,
                    onNavigateBack = {},
                    onNavigateToWorkspace = {},
                )
            }
        }

        waitForTag("detail_extract_action_button")
        composeTestRule.onNodeWithTag("detail_extract_action_button").performClick()

        // Wait for extraction to complete, then scroll LazyColumn to categories card
        waitForTag("detail_open_artifacts_button")
        composeTestRule.onNodeWithTag("project_detail_summary")
            .performScrollToNode(hasTestTag("detail_categories_card"))
        listOf(
            "detail_category_dex",
            "detail_category_resources",
            "detail_category_assets",
            "detail_category_native",
        ).forEach { tag ->
            composeTestRule.onNodeWithTag(tag)
                .performScrollTo()
                .assertIsDisplayed()
        }

        // Scroll to verify decoded manifest card and warnings card (unknown-abi triggers warning)
        composeTestRule.onNodeWithTag("project_detail_summary")
            .performScrollToNode(hasTestTag("detail_decoded_manifest_card"))
        composeTestRule.onNodeWithTag("detail_decoded_manifest_card").assertIsDisplayed()

        composeTestRule.onNodeWithTag("project_detail_summary")
            .performScrollToNode(hasTestTag("detail_warnings_card"))
        composeTestRule.onNodeWithTag("detail_warnings_card").assertIsDisplayed()

        // Open browsable artifact list by tapping DEX category
        composeTestRule.onNodeWithTag("project_detail_summary")
            .performScrollToNode(hasTestTag("detail_categories_card"))
        composeTestRule.onNodeWithTag("detail_category_dex")
            .performScrollTo()
            .performClick()

        waitForTag("artifact_browser_list")
        composeTestRule.onNodeWithTag("artifact_filter_dex").assertIsDisplayed()
        composeTestRule.onNodeWithTag("artifact_browser_search").assertIsDisplayed()
    }
}
