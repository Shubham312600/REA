package com.example.features.decompiler

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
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
import com.example.data.repositories.LocalDecompilerRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.decompiler.BuiltInPureKotlinDecompilerProvider
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompilerProviderRegistry
import com.example.decompiler.DexAndResourceFixtureBuilder
import com.example.domain.repositories.SettingsRepository
import com.example.domain.usecases.DecompileProjectUseCase
import com.example.domain.usecases.ImportMappingFileUseCase
import com.example.domain.usecases.LoadDecodedXmlUseCase
import com.example.domain.usecases.LoadDecompiledSourceUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveDecompiledDexUnitsUseCase
import com.example.domain.usecases.ObserveLatestDecompilationJobUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveMappingFilesUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SetActiveMappingUseCase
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
class DecompilerUiTest {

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
        fixtureDir = File(context.cacheDir, "decompiler_ui_fixtures_${System.nanoTime()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun waitForTag(tag: String, timeoutMillis: Long = 8_000L) {
        composeTestRule.waitUntil(timeoutMillis = timeoutMillis) {
            ShadowLooper.idleMainLooper()
            composeTestRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `decompiler screen runs pipeline displays DEX summary, code viewer disclaimer, search, jump to smali, and resources`() {
        val dispatchers = object : DispatcherProvider {
            override val main: CoroutineDispatcher = Dispatchers.Main
            override val io: CoroutineDispatcher = Dispatchers.IO
            override val default: CoroutineDispatcher = Dispatchers.Default
        }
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
            decompilerDao = database.decompilerDao(),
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
            override suspend fun setSelectedProjectId(projectId: ProjectId?) = AppResult.Success(Unit)
        }

        // Import & extract a real APK fixture with DEX + resources.arsc + binary XML
        val apkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "ui_decompile.apk"),
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.uidecomp"),
                "resources.arsc" to DexAndResourceFixtureBuilder.buildRichResourcesArsc("com.example.uidecomp"),
                "classes.dex" to DexAndResourceFixtureBuilder.buildSampleDex(
                    classDescriptor = "Lcom/example/uidecomp/Greeter;",
                    sourceFileName = "Greeter.java",
                ),
                "res/layout/activity_main.xml" to DexAndResourceFixtureBuilder.buildBinaryLayoutXml(),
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
            projectRepository = projectRepo,
            logger = logger,
            dispatchers = dispatchers,
        )
        val extractionEngine = ApkExtractionEngine(
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = projectRepo,
            logger = logger,
            dispatchers = dispatchers,
        )
        val projectId = runBlocking {
            val imp = importEngine.importDocument("content://fake/ui_decompile.apk", SecurityLimits())
            assertTrue(imp is AppResult.Success)
            val id = (imp as AppResult.Success).value.project.id
            val ext = extractionEngine.extractProject(id, SecurityLimits())
            assertTrue(ext is AppResult.Success)
            id
        }

        val decompEngine = DecompilationEngine(
            providerRegistry = DecompilerProviderRegistry(listOf(BuiltInPureKotlinDecompilerProvider())),
            projectRepository = projectRepo,
            decompilerRepository = decompilerRepo,
            storageManager = storageManager,
            safSourceAccess = saf,
            logger = logger,
            dispatchers = dispatchers,
        )
        val viewModel = DecompilerViewModel(
            projectId = projectId,
            observeProjectsUseCase = ObserveProjectsUseCase(projectRepo),
            observeSettingsUseCase = ObserveSettingsUseCase(settingsRepo),
            observeLatestDecompilationJobUseCase = ObserveLatestDecompilationJobUseCase(decompilerRepo),
            observeLatestUsableDecompilationJobUseCase = ObserveLatestUsableDecompilationJobUseCase(decompilerRepo),
            observeDecompiledDexUnitsUseCase = ObserveDecompiledDexUnitsUseCase(decompilerRepo),
            observeDecompiledClassesUseCase = ObserveDecompiledClassesUseCase(decompilerRepo),
            observeDecodedResourcesUseCase = ObserveDecodedResourcesUseCase(decompilerRepo),
            observeMappingFilesUseCase = ObserveMappingFilesUseCase(decompilerRepo),
            decompileProjectUseCase = DecompileProjectUseCase(decompEngine),
            loadDecompiledSourceUseCase = LoadDecompiledSourceUseCase(decompEngine),
            loadDecodedXmlUseCase = LoadDecodedXmlUseCase(decompEngine),
            importMappingFileUseCase = ImportMappingFileUseCase(decompEngine),
            setActiveMappingUseCase = SetActiveMappingUseCase(decompilerRepo),
        )

        composeTestRule.setContent {
            ApkInspectorTheme(themeMode = ThemeMode.DARK) {
                DecompilerScreen(
                    viewModel = viewModel,
                    onNavigateBack = {},
                )
            }
        }

        // Run Decompiler on Status tab
        waitForTag("decompiler_run_button")
        composeTestRule.onNodeWithTag("decompiler_run_button").performClick()

        // Wait for DEX summary & completeness badge
        waitForTag("decompiler_dex_summary_card")
        composeTestRule.onNodeWithTag("decompiler_completeness_badge").assertIsDisplayed()

        // Switch to Code Viewer tab
        composeTestRule.onNodeWithTag("decompiler_tab_code").performClick()
        waitForTag("decompiler_reconstructed_banner")
        composeTestRule.onNodeWithTag("decompiler_reconstructed_banner").assertIsDisplayed()

        // Scroll to and verify code surface header
        composeTestRule.onNodeWithTag("decompiler_code_viewer")
            .performScrollToNode(hasTestTag("decompiler_code_surface"))
        composeTestRule.onNodeWithTag("decompiler_code_surface").assertIsDisplayed()

        // In-class search (pinned above the code viewer list)
        composeTestRule.onNodeWithTag("decompiler_in_class_search_input").performTextInput("computeScore")
        waitForTag("decompiler_search_match_counter")
        composeTestRule.onNodeWithTag("decompiler_search_match_counter").assertIsDisplayed()

        // Jump to Smali for method computeScore
        composeTestRule.onNodeWithTag("decompiler_code_viewer")
            .performScrollToNode(hasTestTag("decompiler_method_smali_computeScore"))
        composeTestRule.onNodeWithTag("decompiler_method_smali_computeScore").performClick()
        composeTestRule.waitForIdle()

        // Switch to Resources tab and verify decoded entries
        composeTestRule.onNodeWithTag("decompiler_tab_resources").performClick()
        waitForTag("decompiler_resources_list")
        composeTestRule.onNodeWithTag("decompiler_resources_list")
            .performScrollToNode(hasTestTag("decompiler_resource_row_app_name"))
        composeTestRule.onNodeWithTag("decompiler_resource_row_app_name").assertIsDisplayed()
    }
}
