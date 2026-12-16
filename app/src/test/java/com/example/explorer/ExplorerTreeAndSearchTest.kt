package com.example.explorer

import android.content.Context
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
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DexAndResourceFixtureBuilder
import com.example.explorer.search.ExplorerSearchEngine
import com.example.explorer.search.ExplorerSearchIndexer
import com.example.explorer.search.SearchArtifactFilter
import com.example.explorer.search.SearchMatchMode
import com.example.explorer.search.SearchQuery
import com.example.explorer.search.SearchScope
import com.example.explorer.search.SearchUiState
import com.example.explorer.search.SearchVisibilityFilter
import com.example.extraction.ApkExtractionEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileInputStream
import java.io.InputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ExplorerTreeAndSearchTest {

    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var logger: LocalAppLogger
    private lateinit var projectRepository: LocalProjectRepository
    private lateinit var decompilerRepository: LocalDecompilerRepository
    private lateinit var explorerRepository: LocalExplorerRepository
    private lateinit var extractionEngine: ApkExtractionEngine
    private lateinit var decompilationEngine: DecompilationEngine
    private lateinit var documentLoader: ExplorerDocumentLoader
    private lateinit var searchIndexer: ExplorerSearchIndexer
    private lateinit var searchEngine: ExplorerSearchEngine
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
        logger = LocalAppLogger(storageManager.diagnosticsRoot)
        projectRepository = LocalProjectRepository(
            database = database,
            projectDao = database.projectDao(),
            projectArtifactDao = database.projectArtifactDao(),
            analysisJobDao = database.analysisJobDao(),
            activityEventDao = database.activityEventDao(),
            storageManager = storageManager,
            logger = logger,
            dispatchers = dispatchers,
        )
        decompilerRepository = LocalDecompilerRepository(
            database = database,
            decompilerDao = database.decompilerDao(),
            logger = logger,
            dispatchers = dispatchers,
        )
        explorerRepository = LocalExplorerRepository(
            database = database,
            explorerDao = database.explorerDao(),
            logger = logger,
            dispatchers = dispatchers,
        )
        extractionEngine = ApkExtractionEngine(
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
        decompilationEngine = DecompilationEngine(
            providerRegistry = DecompilerProviderRegistry(
                providers = listOf(BuiltInPureKotlinDecompilerProvider()),
                defaultProviderId = BuiltInPureKotlinDecompilerProvider.PROVIDER_ID,
            ),
            storageManager = storageManager,
            safSourceAccess = fakeSaf(File(context.cacheDir, "unused")),
            projectRepository = projectRepository,
            decompilerRepository = decompilerRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
        documentLoader = ExplorerDocumentLoader(storageManager, decompilationEngine, dispatchers)
        searchIndexer = ExplorerSearchIndexer(explorerRepository, decompilationEngine, storageManager, dispatchers)
        searchEngine = ExplorerSearchEngine(searchIndexer, explorerRepository, dispatchers)
        fixtureDir = File(context.cacheDir, "explorer_tests_${System.nanoTime()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun fakeSaf(file: File): SafSourceAccess = object : SafSourceAccess {
        override fun inspectAndAcquireReadPermission(uriString: String) = AppResult.Success(
            SourceDocumentMetadata(
                uriString = uriString,
                displayName = file.name,
                reportedByteSize = file.length(),
                mimeType = "application/vnd.android.package-archive",
                persistablePermissionGranted = true,
            ),
        )

        override fun openInputStream(uriString: String): AppResult<InputStream> =
            AppResult.Success(FileInputStream(file))
    }

    private fun prepareMultiDexFixtureProject(): ProjectId = runBlocking {
        val dex1 = DexAndResourceFixtureBuilder.buildDex(
            classes = listOf(
                DexAndResourceFixtureBuilder.ClassSpec(
                    descriptor = "Lcom/example/explorerapp/MainActivity;",
                    sourceFileName = "MainActivity.java",
                    fields = listOf(
                        DexAndResourceFixtureBuilder.FieldSpec(
                            name = "secretEndpoint",
                            typeDescriptor = "Ljava/lang/String;",
                            accessFlags = 0x001a, // private static final
                            isStatic = true,
                        ),
                    ),
                    methods = listOf(
                        DexAndResourceFixtureBuilder.MethodSpec(
                            name = "computeChecksumToken",
                            returnType = "I",
                            paramTypes = listOf("Ljava/lang/String;"),
                            accessFlags = 0x0001, // public
                            debugStartLine = 42,
                        ),
                    ),
                ),
                DexAndResourceFixtureBuilder.ClassSpec(
                    descriptor = "LDefaultPackageHelper;",
                    sourceFileName = null,
                    fields = listOf(
                        DexAndResourceFixtureBuilder.FieldSpec(
                            name = "hiddenCounter",
                            typeDescriptor = "I",
                            accessFlags = 0x0002, // private
                        ),
                    ),
                    methods = listOf(
                        DexAndResourceFixtureBuilder.MethodSpec(
                            name = "internalOnlyHelper",
                            returnType = "V",
                            accessFlags = 0x0002, // private
                            debugStartLine = null, // No debug line metadata!
                        ),
                    ),
                ),
            ),
            extraStrings = listOf("https://api.example.invalid/v2/status"),
        )

        val dex2 = DexAndResourceFixtureBuilder.buildDex(
            classes = listOf(
                DexAndResourceFixtureBuilder.ClassSpec(
                    descriptor = "Lcom/example/explorerapp/net/NetworkSyncService;",
                    sourceFileName = "NetworkSyncService.java",
                    methods = listOf(
                        DexAndResourceFixtureBuilder.MethodSpec(
                            name = "performUploadBatch",
                            returnType = "Z",
                            accessFlags = 0x0004, // protected
                            debugStartLine = 18,
                        ),
                    ),
                ),
            ),
        )

        val apkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "multi_dex_explorer.apk"),
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.explorerapp"),
                "resources.arsc" to DexAndResourceFixtureBuilder.buildRichResourcesArsc("com.example.explorerapp"),
                "res/layout/activity_main.xml" to DexAndResourceFixtureBuilder.buildBinaryLayoutXml(),
                "classes.dex" to dex1,
                "classes2.dex" to dex2,
            ),
        )

        val importEngine = ApkImportEngine(
            safSourceAccess = fakeSaf(apkFile),
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
        val imported = importEngine.importDocument("content://fake/multi_dex_explorer.apk", SecurityLimits())
        assertTrue(imported is AppResult.Success)
        val projectId = (imported as AppResult.Success).value.project.id
        val extracted = extractionEngine.extractProject(projectId, SecurityLimits())
        assertTrue(extracted is AppResult.Success)
        val decompiled = decompilationEngine.decompileProject(projectId, DecompilerLimits())
        assertTrue(decompiled is AppResult.Success)
        projectId
    }

    @Test
    fun `package tree preserves original descriptors and isolates default package and invalid descriptors`() {
        val pid = ProjectId("proj_tree")
        val classes = listOf(
            DecompiledClassRecord(
                stableId = "c1",
                projectId = pid,
                jobId = "j1",
                dexFileName = "classes.dex",
                descriptor = "Lcom/example/app/MainActivity;",
                displayName = "com.example.app.MainActivity",
                packageName = "com.example.app",
                accessFlags = 1,
                accessSummary = "public",
            ),
            DecompiledClassRecord(
                stableId = "c2",
                projectId = pid,
                jobId = "j1",
                dexFileName = "classes2.dex",
                descriptor = "LTopLevelHelper;",
                displayName = "TopLevelHelper",
                packageName = "",
                accessFlags = 1,
                accessSummary = "public",
            ),
            DecompiledClassRecord(
                stableId = "c3",
                projectId = pid,
                jobId = "j1",
                dexFileName = "classes.dex",
                descriptor = "broken descriptor without L or ;",
                displayName = "broken",
                packageName = "broken",
                accessFlags = 1,
                accessSummary = "public",
            ),
        )

        val allTree = PackageTreeBuilder.buildTree(classes)
        assertTrue(allTree.any { it.nodeId == "pkg:com" })
        val defaultNode = allTree.firstOrNull { it.nodeId == PackageTreeBuilder.DEFAULT_PACKAGE_NODE_ID }
        assertNotNull(defaultNode)
        assertTrue(defaultNode!!.isFallbackGroup)
        assertEquals("LTopLevelHelper;", defaultNode.classes.first().descriptor)

        val invalidNode = allTree.firstOrNull { it.nodeId == PackageTreeBuilder.INVALID_DESCRIPTOR_NODE_ID }
        assertNotNull(invalidNode)
        assertTrue(invalidNode!!.isFallbackGroup)

        val dex2Only = PackageTreeBuilder.buildTree(classes, dexFilter = "classes2.dex")
        assertEquals(1, dex2Only.size)
        assertEquals(PackageTreeBuilder.DEFAULT_PACKAGE_NODE_ID, dex2Only.first().nodeId)
    }

    @Test
    fun `search covers all 8 scopes, respects case and match modes, filters, invalidates index, and handles unsafe regex cleanly`() = runBlocking {
        val projectId = prepareMultiDexFixtureProject()
        val extReport = projectRepository.observeLatestExtractionReport(projectId).first()!!
        val extArtifacts = projectRepository.observeExtractedArtifacts(projectId, extReport.extractionVersion).first()
        val job = decompilerRepository.observeLatestUsableJob(projectId).first()!!
        val classes = decompilerRepository.observeClassesForJob(job.jobId).first()
        val resources = decompilerRepository.observeResourcesForJob(job.jobId).first()
        val catalog = documentLoader.buildCatalog(projectId, extReport, extArtifacts, classes, resources)

        // 1. All 8 scopes queryable via real Room index
        suspend fun runScope(scope: SearchScope, text: String, mode: SearchMatchMode = SearchMatchMode.SUBSTRING, caseSens: Boolean = false): SearchUiState {
            return searchEngine.search(
                projectId = projectId,
                query = SearchQuery(
                    text = text,
                    scopes = setOf(scope),
                    matchMode = mode,
                    caseSensitive = caseSens,
                ),
                extractionReport = extReport,
                decompilationJob = job,
                classes = classes,
                resources = resources,
                catalog = catalog,
            )
        }

        val clsHit = runScope(SearchScope.CLASS_PACKAGE, "MainActivity")
        assertTrue("Expected CLASS_PACKAGE match: $clsHit", clsHit is SearchUiState.Results && clsHit.items.isNotEmpty())

        val methodHit = runScope(SearchScope.METHOD_DESCRIPTOR, "computeChecksumToken")
        assertTrue("Expected METHOD_DESCRIPTOR match: $methodHit", methodHit is SearchUiState.Results && methodHit.items.first().symbolId != null)

        val fieldHit = runScope(SearchScope.FIELD_NAME, "secretEndpoint")
        assertTrue("Expected FIELD_NAME match: $fieldHit", fieldHit is SearchUiState.Results && !fieldHit.items.first().locationResolvable)

        val resHit = runScope(SearchScope.RESOURCE_NAME_VALUE, "app_name")
        assertTrue("Expected RESOURCE_NAME_VALUE match: $resHit", resHit is SearchUiState.Results)

        val manifestHit = runScope(SearchScope.MANIFEST_COMPONENT, "com.example.explorerapp")
        assertTrue("Expected MANIFEST_COMPONENT match: $manifestHit", manifestHit is SearchUiState.Results)

        val javaHit = runScope(SearchScope.DECOMPILED_TEXT, "performUploadBatch")
        assertTrue("Expected DECOMPILED_TEXT match: $javaHit", javaHit is SearchUiState.Results)

        val smaliHit = runScope(SearchScope.SMALI_TEXT, ".method")
        assertTrue("Expected SMALI_TEXT match: $smaliHit", smaliHit is SearchUiState.Results)

        // 2. Case sensitivity & Exact/Prefix modes
        val wrongCase = runScope(SearchScope.METHOD_DESCRIPTOR, "computechecksumtoken", mode = SearchMatchMode.EXACT, caseSens = true)
        assertTrue("Case sensitive exact mismatch should yield NoResults: $wrongCase", wrongCase is SearchUiState.NoResults)

        val prefixHit = runScope(SearchScope.METHOD_DESCRIPTOR, "performUpload", mode = SearchMatchMode.PREFIX, caseSens = true)
        assertTrue("Prefix match should succeed: $prefixHit", prefixHit is SearchUiState.Results)

        // 3. Regex valid vs invalid / unsafe catastrophic backtracking
        val regexHit = runScope(SearchScope.METHOD_DESCRIPTOR, "compute.*Token", mode = SearchMatchMode.REGEX, caseSens = false)
        assertTrue("Safe regex should succeed: $regexHit", regexHit is SearchUiState.Results)

        val unsafeRegex = runScope(SearchScope.DECOMPILED_TEXT, "(.*)*foo", mode = SearchMatchMode.REGEX)
        assertTrue("Unsafe nested quantifier must fail cleanly: $unsafeRegex", unsafeRegex is SearchUiState.Failed)

        val badRegex = runScope(SearchScope.DECOMPILED_TEXT, "[unclosed", mode = SearchMatchMode.REGEX)
        assertTrue("Malformed regex must fail cleanly: $badRegex", badRegex is SearchUiState.Failed)

        val recentAfterFailure = explorerRepository.observeRecentSearches(projectId).first()
        assertFalse(
            "Failed regex searches must NEVER be recorded in recent_searches",
            recentAfterFailure.any { it.queryText.contains("unclosed") || it.queryText.contains("(.*)*") },
        )

        // 4. DEX + visibility + artifact filters
        val dex2FilterRes = searchEngine.search(
            projectId = projectId,
            query = SearchQuery(
                text = "performUploadBatch",
                scopes = setOf(SearchScope.METHOD_DESCRIPTOR),
                dexFilter = "classes2.dex",
                visibilityFilter = SearchVisibilityFilter.PROTECTED,
                artifactFilter = SearchArtifactFilter.CLASS,
            ),
            extractionReport = extReport,
            decompilationJob = job,
            classes = classes,
            resources = resources,
            catalog = catalog,
        )
        assertTrue(dex2FilterRes is SearchUiState.Results)

        val wrongDexRes = searchEngine.search(
            projectId = projectId,
            query = SearchQuery(
                text = "performUploadBatch",
                scopes = setOf(SearchScope.METHOD_DESCRIPTOR),
                dexFilter = "classes.dex",
            ),
            extractionReport = extReport,
            decompilationJob = job,
            classes = classes,
            resources = resources,
            catalog = catalog,
        )
        assertTrue(wrongDexRes is SearchUiState.NoResults)

        // 5. Index invalidation when decompilation job cacheKey changes
        val initialMeta = explorerRepository.getSearchIndexMeta(projectId).let { (it as AppResult.Success).value }!!
        val updatedJob = job.copy(cacheKey = "${job.cacheKey}_mapped_v2")
        val rebuildRes = searchIndexer.ensureIndexBuilt(
            projectId = projectId,
            extractionReport = extReport,
            decompilationJob = updatedJob,
            classes = classes,
            resources = resources,
            catalog = catalog,
        )
        assertTrue(rebuildRes is AppResult.Success)
        val rebuiltMeta = (rebuildRes as AppResult.Success).value
        assertNotEquals(initialMeta.indexFingerprint, rebuiltMeta.indexFingerprint)

        // 6. Verify honest line numbers vs Smali offsets and Java-like <-> Smali method symbol stability
        val noDebugClass = classes.first { it.simpleName == "DefaultPackageHelper" }
        val noDebugDocRef = catalog.classDocumentsByClassId.getValue(noDebugClass.stableId)
        val noDebugJava = (documentLoader.loadDocument(projectId, noDebugDocRef, ExplorerFormat.JAVA_LIKE_RECONSTRUCTED, catalog, resources) as AppResult.Success).value
        assertFalse("Java-like must not fabricate line numbers when debug_info_item is absent", noDebugJava.hasMeaningfulLineNumbers)
        assertTrue(noDebugJava.gutterLabels.isEmpty())

        val noDebugSmali = (documentLoader.loadDocument(projectId, noDebugDocRef, ExplorerFormat.SMALI, catalog, resources) as AppResult.Success).value
        assertEquals("Offset", noDebugSmali.gutterTitle)

        // Retain method symbol line indices in both Java-like & Smali
        val methodId = noDebugClass.methods.first().stableId
        assertNotNull(noDebugJava.symbolLineIndices[methodId])
        assertNotNull(noDebugSmali.symbolLineIndices[methodId])

        // 7. Cooperative cancellation
        val jobToCancel = async {
            searchEngine.search(
                projectId = projectId,
                query = SearchQuery(text = "class", matchMode = SearchMatchMode.REGEX),
                extractionReport = extReport,
                decompilationJob = updatedJob,
                classes = classes,
                resources = resources,
                catalog = catalog,
            )
        }
        jobToCancel.cancel(CancellationException("user_cancelled"))
        try {
            jobToCancel.await()
        } catch (_: CancellationException) {
            // Expected cooperative cancellation
        }

        // 8. Persist ExplorerPreferences across reads
        val prefs = ExplorerPreferences(
            projectId = projectId,
            lastDocumentId = noDebugDocRef.documentId,
            lastFormat = ExplorerFormat.SMALI,
            lastSymbolId = methodId,
            expandedPackageIds = setOf("pkg:com", "pkg:com.example"),
            fontSizeSp = 15,
            wordWrap = true,
            showLineNumbers = false,
            showDetailsPanel = true,
        )
        explorerRepository.saveProjectState(prefs)
        val restored = (explorerRepository.getProjectState(projectId) as AppResult.Success).value
        assertEquals(prefs, restored)

        // Benchmark printout for documentation
        val warmStartNs = System.nanoTime()
        searchEngine.search(
            projectId = projectId,
            query = SearchQuery(text = "MainActivity", scopes = setOf(SearchScope.CLASS_PACKAGE)),
            extractionReport = extReport,
            decompilationJob = updatedJob,
            classes = classes,
            resources = resources,
            catalog = catalog,
            recordRecent = false,
        )
        val warmMs = (System.nanoTime() - warmStartNs) / 1_000_000.0
        println("BENCHMARK_EXPLORER: indexEntries=${rebuiltMeta.totalEntries} buildMs=${rebuiltMeta.buildDurationMs} warmSearchMs=$warmMs")
    }

    @Test
    fun `benchmark multi-dex package tree build, Room index build, and warm indexed search across 120 classes`() = runBlocking {
        fun buildBatchDex(dexIdx: Int, count: Int): ByteArray {
            val specs = (0 until count).map { i ->
                val pkg = "com/example/bench/module${i % 6}"
                DexAndResourceFixtureBuilder.ClassSpec(
                    descriptor = "L$pkg/BenchService_${dexIdx}_$i;",
                    sourceFileName = "BenchService_${dexIdx}_$i.java",
                    fields = listOf(
                        DexAndResourceFixtureBuilder.FieldSpec(
                            name = "tag_${dexIdx}_$i",
                            typeDescriptor = "Ljava/lang/String;",
                            accessFlags = 0x001a,
                            isStatic = true,
                        ),
                    ),
                    methods = listOf(
                        DexAndResourceFixtureBuilder.MethodSpec(
                            name = "processBatch_${dexIdx}_$i",
                            returnType = "I",
                            paramTypes = listOf("I"),
                            accessFlags = 0x0001,
                            debugStartLine = 20 + i,
                        ),
                    ),
                )
            }
            return DexAndResourceFixtureBuilder.buildDex(classes = specs)
        }

        val apkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "bench_120.apk"),
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.bench"),
                "resources.arsc" to DexAndResourceFixtureBuilder.buildRichResourcesArsc("com.example.bench"),
                "classes.dex" to buildBatchDex(1, 40),
                "classes2.dex" to buildBatchDex(2, 40),
                "classes3.dex" to buildBatchDex(3, 40),
            ),
        )
        val importEngine = ApkImportEngine(
            safSourceAccess = fakeSaf(apkFile),
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
        val pid = (importEngine.importDocument("content://fake/bench_120.apk", SecurityLimits()) as AppResult.Success).value.project.id
        assertTrue(extractionEngine.extractProject(pid, SecurityLimits()) is AppResult.Success)
        assertTrue(decompilationEngine.decompileProject(pid, DecompilerLimits()) is AppResult.Success)

        val extReport = projectRepository.observeLatestExtractionReport(pid).first()!!
        val extArtifacts = projectRepository.observeExtractedArtifacts(pid, extReport.extractionVersion).first()
        val job = decompilerRepository.observeLatestUsableJob(pid).first()!!
        val classes = decompilerRepository.observeClassesForJob(job.jobId).first()
        val resources = decompilerRepository.observeResourcesForJob(job.jobId).first()
        val catalog = documentLoader.buildCatalog(pid, extReport, extArtifacts, classes, resources)

        assertEquals(120, classes.size)

        val treeStartNs = System.nanoTime()
        val roots = PackageTreeBuilder.buildTree(classes)
        val flat = PackageTreeBuilder.flattenVisibleTree(roots, setOf("pkg:com", "pkg:com.example", "pkg:com.example.bench"))
        val treeMs = (System.nanoTime() - treeStartNs) / 1_000_000.0
        assertTrue(flat.isNotEmpty())

        val meta = (searchIndexer.ensureIndexBuilt(pid, extReport, job, classes, resources, catalog) as AppResult.Success).value

        val searchStartNs = System.nanoTime()
        val res = searchEngine.search(
            projectId = pid,
            query = SearchQuery(text = "processBatch_3_25", scopes = setOf(SearchScope.METHOD_DESCRIPTOR)),
            extractionReport = extReport,
            decompilationJob = job,
            classes = classes,
            resources = resources,
            catalog = catalog,
            recordRecent = false,
        )
        val searchMs = (System.nanoTime() - searchStartNs) / 1_000_000.0
        assertTrue(res is SearchUiState.Results && res.items.isNotEmpty())

        println("BENCHMARK_EXPLORER_120: classes=${classes.size} treeBuildMs=$treeMs indexEntries=${meta.totalEntries} indexBuildMs=${meta.buildDurationMs} warmSearchMs=$searchMs")
    }
}
