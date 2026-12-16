package com.example.features.explorer

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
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
import com.example.core.model.ProjectId
import com.example.core.model.ThemeMode
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalDecompilerRepository
import com.example.data.repositories.LocalExplorerRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.decompiler.BuiltInPureKotlinDecompilerProvider
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompilerLimits
import com.example.decompiler.DecompilerProviderRegistry
import com.example.decompiler.DexAndResourceFixtureBuilder
import com.example.domain.usecases.BuildExplorerCatalogUseCase
import com.example.domain.usecases.ClearRecentSearchesUseCase
import com.example.domain.usecases.ExecuteExplorerSearchUseCase
import com.example.domain.usecases.LoadExplorerDocumentUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveDecompiledDexUnitsUseCase
import com.example.domain.usecases.ObserveExplorerBookmarksUseCase
import com.example.domain.usecases.ObserveExplorerRecentsUseCase
import com.example.domain.usecases.ObserveExplorerStateUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRecentSearchesUseCase
import com.example.domain.usecases.ObserveSearchIndexMetaUseCase
import com.example.domain.usecases.RecordExplorerRecentUseCase
import com.example.domain.usecases.SaveExplorerStateUseCase
import com.example.domain.usecases.ToggleExplorerBookmarkUseCase
import com.example.explorer.ExplorerDocumentLoader
import com.example.explorer.search.ExplorerSearchEngine
import com.example.explorer.search.ExplorerSearchIndexer
import com.example.extraction.ApkExtractionEngine
import com.example.ui.theme.ApkInspectorTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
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
class CodeExplorerUiTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var fixtureDir: File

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
        fixtureDir = File(context.cacheDir, "explorer_ui_fixtures_${System.nanoTime()}").apply { mkdirs() }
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

    private fun createPopulatedViewModel(): ExplorerViewModel {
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
        val explorerRepo = LocalExplorerRepository(
            database = database,
            explorerDao = database.explorerDao(),
            logger = logger,
            dispatchers = dispatchers,
        )

        val apkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "ui_explorer.apk"),
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.uiexplorer"),
                "resources.arsc" to DexAndResourceFixtureBuilder.buildRichResourcesArsc("com.example.uiexplorer"),
                "res/layout/activity_main.xml" to DexAndResourceFixtureBuilder.buildBinaryLayoutXml(),
                "classes.dex" to DexAndResourceFixtureBuilder.buildDex(
                    classes = listOf(
                        DexAndResourceFixtureBuilder.ClassSpec(
                            descriptor = "Lcom/example/uiexplorer/MainActivity;",
                            sourceFileName = "MainActivity.java",
                            methods = listOf(
                                DexAndResourceFixtureBuilder.MethodSpec(
                                    name = "renderGreeting",
                                    returnType = "V",
                                    debugStartLine = 25,
                                ),
                            ),
                        ),
                        DexAndResourceFixtureBuilder.ClassSpec(
                            descriptor = "Lcom/example/uiexplorer/net/SessionManager;",
                            sourceFileName = "SessionManager.java",
                            methods = listOf(
                                DexAndResourceFixtureBuilder.MethodSpec(
                                    name = "refreshAuthToken",
                                    returnType = "Z",
                                    debugStartLine = null,
                                ),
                            ),
                        ),
                    ),
                ),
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
        val decompEngine = DecompilationEngine(
            providerRegistry = DecompilerProviderRegistry(listOf(BuiltInPureKotlinDecompilerProvider())),
            storageManager = storageManager,
            safSourceAccess = saf,
            projectRepository = projectRepo,
            decompilerRepository = decompilerRepo,
            logger = logger,
            dispatchers = dispatchers,
        )
        val docLoader = ExplorerDocumentLoader(storageManager, decompEngine, dispatchers)
        val indexer = ExplorerSearchIndexer(explorerRepo, decompEngine, storageManager, dispatchers)
        val searchEngine = ExplorerSearchEngine(indexer, explorerRepo, dispatchers)

        val projectId = runBlocking {
            val imp = importEngine.importDocument("content://fake/ui_explorer.apk", SecurityLimits())
            assertTrue(imp is AppResult.Success)
            val pid = (imp as AppResult.Success).value.project.id
            val ext = extractionEngine.extractProject(pid, SecurityLimits())
            assertTrue(ext is AppResult.Success)
            val dec = decompEngine.decompileProject(pid, DecompilerLimits())
            assertTrue(dec is AppResult.Success)
            pid
        }

        return ExplorerViewModel(
            projectId = projectId,
            observeProjects = ObserveProjectsUseCase(projectRepo),
            observeLatestExtractionReport = ObserveLatestExtractionReportUseCase(projectRepo),
            observeExtractedArtifacts = ObserveExtractedArtifactsUseCase(projectRepo),
            observeLatestUsableDecompilationJob = ObserveLatestUsableDecompilationJobUseCase(decompilerRepo),
            observeDecompiledDexUnits = ObserveDecompiledDexUnitsUseCase(decompilerRepo),
            observeDecompiledClasses = ObserveDecompiledClassesUseCase(decompilerRepo),
            observeDecodedResources = ObserveDecodedResourcesUseCase(decompilerRepo),
            observeExplorerBookmarks = ObserveExplorerBookmarksUseCase(explorerRepo),
            toggleExplorerBookmark = ToggleExplorerBookmarkUseCase(explorerRepo),
            observeExplorerRecents = ObserveExplorerRecentsUseCase(explorerRepo),
            recordExplorerRecent = RecordExplorerRecentUseCase(explorerRepo),
            observeRecentSearches = ObserveRecentSearchesUseCase(explorerRepo),
            clearRecentSearches = ClearRecentSearchesUseCase(explorerRepo),
            observeExplorerState = ObserveExplorerStateUseCase(explorerRepo),
            saveExplorerState = SaveExplorerStateUseCase(explorerRepo),
            observeSearchIndexMeta = ObserveSearchIndexMetaUseCase(explorerRepo),
            buildExplorerCatalog = BuildExplorerCatalogUseCase(docLoader),
            loadExplorerDocument = LoadExplorerDocumentUseCase(docLoader),
            executeExplorerSearch = ExecuteExplorerSearchUseCase(searchEngine),
        )
    }

    @Test
    @Config(sdk = [36], qualifiers = "w411dp-h891dp-port")
    fun `compact explorer opens drawer, bookmarks class, switches to Smali, and navigates from search results`() {
        val viewModel = createPopulatedViewModel()

        composeTestRule.setContent {
            ApkInspectorTheme(themeMode = ThemeMode.DARK) {
                CodeExplorerScreen(
                    viewModel = viewModel,
                    onNavigateBack = {},
                    onOpenDecompiler = {},
                )
            }
        }

        waitForTag("explorer_compact_layout")
        waitForTag("explorer_code_lines_list")

        // Bookmark current document
        composeTestRule.onNodeWithTag("explorer_bookmark_button").performClick()
        composeTestRule.waitForIdle()

        // Switch Java-like <-> Smali format
        composeTestRule.onNodeWithTag("explorer_format_chip_SMALI").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("Smali Bytecode Disassembly (classes.dex)").assertIsDisplayed()

        // Open package browser drawer & verify package tree appears
        composeTestRule.onNodeWithTag("explorer_open_drawer_button").performClick()
        waitForTag("explorer_package_tree_list")
        composeTestRule.onNodeWithTag("explorer_pkg_row_pkg:com").assertIsDisplayed()

        // Check Bookmarks sub-tab shows saved bookmark and tapping it navigates & closes drawer
        composeTestRule.onNodeWithTag("explorer_browser_tab_BOOKMARKS").performClick()
        waitForTag("explorer_bookmarks_list")
        composeTestRule.onNodeWithText("Class • classes.dex").assertIsDisplayed()
        composeTestRule.onNodeWithText("Class • classes.dex").performClick()
        composeTestRule.waitForIdle()
        waitForTag("explorer_code_lines_list")

        // Open Search pane from compact bottom bar
        composeTestRule.onNodeWithTag("explorer_compact_tab_search").performClick()
        waitForTag("explorer_search_input")

        composeTestRule.onNodeWithTag("explorer_search_input").performTextInput("refreshAuthToken")
        composeTestRule.onNodeWithTag("explorer_search_input").performImeAction()

        waitForTag("explorer_search_results_list")
        composeTestRule.onNodeWithTag("explorer_search_count_label").assertIsDisplayed()
        composeTestRule.onAllNodesWithText("com.example.uiexplorer.net.SessionManager")[0].assertIsDisplayed()

        // Tapping search result opens SessionManager in viewer
        composeTestRule.onAllNodesWithText("com.example.uiexplorer.net.SessionManager")[0].performClick()
        waitForTag("explorer_code_lines_list")
    }

    @Test
    @Config(sdk = [36], qualifiers = "w840dp-h480dp-land")
    fun `wide explorer shows side-by-side multi-pane browser, viewer, details and switches left pane to search`() {
        val viewModel = createPopulatedViewModel()

        composeTestRule.setContent {
            ApkInspectorTheme(themeMode = ThemeMode.DARK) {
                CodeExplorerScreen(
                    viewModel = viewModel,
                    onNavigateBack = {},
                    onOpenDecompiler = {},
                )
            }
        }

        waitForTag("explorer_wide_layout")
        waitForTag("explorer_package_tree_list")
        waitForTag("explorer_code_lines_list")
        waitForTag("explorer_wide_details_pane")

        // Switch wide left panel to Search
        composeTestRule.onNodeWithTag("explorer_wide_mode_search").performClick()
        waitForTag("explorer_search_input")

        // Toggle details panel off and back on
        composeTestRule.onNodeWithTag("explorer_details_toggle_button").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("explorer_details_toggle_button").performClick()
        waitForTag("explorer_wide_details_pane")
    }
}
