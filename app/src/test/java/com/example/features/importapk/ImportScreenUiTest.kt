package com.example.features.importapk

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.apk.ApkFixtureBuilder
import com.example.apk.ApkImportEngine
import com.example.apk.SafSourceAccess
import com.example.apk.SourceDocumentMetadata
import com.example.apk.StorageCapacityProvider
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.AppSettings
import com.example.core.model.ProjectId
import com.example.core.model.SecurityLimitPreset
import com.example.core.model.ThemeMode
import com.example.core.model.WorkspaceLayoutMode
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalProjectRepository
import com.example.domain.repositories.SettingsRepository
import com.example.domain.usecases.ImportApkUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import com.example.ui.theme.ApkInspectorTheme
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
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
class ImportScreenUiTest {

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
        fixtureDir = File(context.cacheDir, "import_ui_fixtures_${System.nanoTime()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun waitForTag(tag: String, timeoutMillis: Long = 5_000L) {
        composeTestRule.waitUntil(timeoutMillis = timeoutMillis) {
            composeTestRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `import screen shows validation summary warnings storage outcome and opens project in workspace`() {
        val apkFile = File(fixtureDir, "ui_demo.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.uidemo",
                    versionName = "1.0.0",
                    versionCode = 10,
                    appLabel = "UI Demo App",
                    dexCount = 0, // triggers non-fatal warning so warning list renders too
                    includeResourcesArsc = true,
                ),
            )
        }
        val fakeSaf = object : SafSourceAccess {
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

        val viewModel = buildViewModel(fakeSaf)
        var openedWorkspace = false

        composeTestRule.setContent {
            ApkInspectorTheme(themeMode = ThemeMode.DARK) {
                ImportScreen(
                    viewModel = viewModel,
                    onNavigateBack = {},
                    onNavigateToWorkspace = { openedWorkspace = true },
                )
            }
        }

        waitForTag("import_ready_state")
        composeTestRule.onNodeWithTag("import_select_file_button").assertIsDisplayed()

        // Trigger import directly with simulated SAF URI
        viewModel.startImport("content://fake/ui_demo.apk")

        waitForTag("import_success_state")
        composeTestRule.onNodeWithTag("import_validation_banner").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_storage_outcome_card").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_metadata_summary_card").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_success_state")
            .performScrollToNode(hasTestTag("import_warnings_card"))
        composeTestRule.onNodeWithTag("import_warnings_card").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_success_state")
            .performScrollToNode(hasTestTag("import_validation_banner"))
        composeTestRule.onNodeWithTag("import_open_workspace_button").performClick()
        composeTestRule.waitUntil(timeoutMillis = 5_000L) {
            ShadowLooper.idleMainLooper()
            openedWorkspace
        }

        assertTrue("Expected Open in Workspace callback to fire", openedWorkspace)
    }

    @Test
    fun `import screen displays clear error diagnostic ID and working retry button on failure`() {
        var failFirst = true
        val apkFile = File(fixtureDir, "retry_demo.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.retry"))
        }
        val flakySaf = object : SafSourceAccess {
            override fun inspectAndAcquireReadPermission(uriString: String): AppResult<SourceDocumentMetadata> {
                if (failFirst) {
                    failFirst = false
                    return AppResult.Failure(
                        AppError.StorageUnavailable("Temporary storage provider timeout."),
                    )
                }
                return AppResult.Success(
                    SourceDocumentMetadata(
                        uriString = uriString,
                        displayName = apkFile.name,
                        reportedByteSize = apkFile.length(),
                        mimeType = "application/vnd.android.package-archive",
                        persistablePermissionGranted = true,
                    ),
                )
            }

            override fun openInputStream(uriString: String): AppResult<InputStream> =
                AppResult.Success(FileInputStream(apkFile))
        }

        val viewModel = buildViewModel(flakySaf)

        composeTestRule.setContent {
            ApkInspectorTheme(themeMode = ThemeMode.DARK) {
                ImportScreen(
                    viewModel = viewModel,
                    onNavigateBack = {},
                    onNavigateToWorkspace = {},
                )
            }
        }

        waitForTag("import_ready_state")
        viewModel.startImport("content://fake/retry_demo.apk")

        waitForTag("import_error_state")
        composeTestRule.onNodeWithTag("import_storage_outcome_card").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_retry_button").performClick()

        waitForTag("import_success_state")
        composeTestRule.onNodeWithTag("import_validation_banner").assertIsDisplayed()
    }

    private fun buildViewModel(safSourceAccess: SafSourceAccess): ImportViewModel {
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
        val engine = ApkImportEngine(
            safSourceAccess = safSourceAccess,
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = repository,
            logger = logger,
            dispatchers = dispatchers,
        )
        return ImportViewModel(
            importApkUseCase = ImportApkUseCase(engine),
            selectWorkspaceProjectUseCase = SelectWorkspaceProjectUseCase(repository, settingsRepo),
            observeSettingsUseCase = ObserveSettingsUseCase(settingsRepo),
        )
    }
}
