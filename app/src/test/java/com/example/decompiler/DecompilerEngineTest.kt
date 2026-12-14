package com.example.decompiler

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
import com.example.data.repositories.LocalProjectRepository
import com.example.extraction.ApkExtractionEngine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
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
class DecompilerEngineTest {

    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var logger: LocalAppLogger
    private lateinit var projectRepository: LocalProjectRepository
    private lateinit var decompilerRepository: LocalDecompilerRepository
    private lateinit var extractionEngine: ApkExtractionEngine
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
        extractionEngine = ApkExtractionEngine(
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
        fixtureDir = File(context.cacheDir, "decompiler_test_fixtures_${System.nanoTime()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun importAndExtractApk(
        apkName: String,
        entries: List<Pair<String, ByteArray>>,
    ): ProjectId = runBlocking {
        val apkFile = ApkFixtureBuilder.writeZipFixture(File(fixtureDir, apkName), entries)
        val saf = fakeSaf(apkFile)
        val importEngine = ApkImportEngine(
            safSourceAccess = saf,
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { 2L * 1024L * 1024L * 1024L },
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
        val imported = importEngine.importDocument("content://fake/$apkName", SecurityLimits())
        assertTrue("Import failed: $imported", imported is AppResult.Success)
        val projectId = (imported as AppResult.Success).value.project.id
        val extracted = extractionEngine.extractProject(projectId, SecurityLimits())
        assertTrue("Extraction failed: $extracted", extracted is AppResult.Success)
        projectId
    }

    private fun fakeSaf(file: File): SafSourceAccess = object : SafSourceAccess {
        override fun inspectAndAcquireReadPermission(uriString: String) = AppResult.Success(
            SourceDocumentMetadata(
                uriString = uriString,
                displayName = file.name,
                reportedByteSize = file.length(),
                mimeType = "text/plain",
                persistablePermissionGranted = true,
            ),
        )

        override fun openInputStream(uriString: String): AppResult<InputStream> =
            AppResult.Success(FileInputStream(file))
    }

    private fun buildEngine(
        safSourceAccess: SafSourceAccess? = null,
        provider: DecompilerProvider = BuiltInPureKotlinDecompilerProvider(),
    ): DecompilationEngine {
        val saf = safSourceAccess ?: object : SafSourceAccess {
            override fun inspectAndAcquireReadPermission(uriString: String) =
                AppResult.Success(SourceDocumentMetadata(uriString, "mapping.txt", 0L, "text/plain", false))

            override fun openInputStream(uriString: String): AppResult<InputStream> =
                error("No SAF file configured")
        }
        return DecompilationEngine(
            providerRegistry = DecompilerProviderRegistry(listOf(provider)),
            projectRepository = projectRepository,
            decompilerRepository = decompilerRepository,
            storageManager = storageManager,
            safSourceAccess = saf,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    @Test
    fun `1 single-DEX valid APK produces reconstructed Java-like with disclaimer, Smali, and real debug line numbers`() = runBlocking {
        val dexBytes = DexAndResourceFixtureBuilder.buildSampleDex(
            classDescriptor = "Lcom/example/sample/Greeter;",
            sourceFileName = "Greeter.java",
            version = "035",
            includeLineNumbers = true,
        )
        val projectId = importAndExtractApk(
            apkName = "single_dex.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.sample"),
                "resources.arsc" to DexAndResourceFixtureBuilder.buildRichResourcesArsc("com.example.sample"),
                "classes.dex" to dexBytes,
            ),
        )

        val engine = buildEngine()
        val result = engine.decompileProject(projectId)
        assertTrue("Decompile failed: $result", result is AppResult.Success)
        val exec = (result as AppResult.Success).value

        assertEquals(DecompilationStatus.COMPLETED, exec.job.status)
        assertTrue(exec.job.allClassesSucceeded)
        assertEquals(1, exec.dexUnits.size)
        assertEquals("035", exec.dexUnits.first().dexVersion)
        assertEquals(1, exec.classes.size)

        val cls = exec.classes.first()
        assertEquals("Lcom/example/sample/Greeter;", cls.descriptor)
        assertEquals("com.example.sample.Greeter", cls.displayName)
        assertEquals("classes.dex", cls.dexFileName)
        assertTrue("Expected real debug line numbers", cls.hasLineNumbers)
        assertEquals(1, cls.methods.size)
        assertTrue(cls.methods.first().lineMappings.any { it.sourceLine == 42 })

        val javaDoc = engine.loadSourceDocument(projectId, cls, DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED)
        assertTrue(javaDoc is AppResult.Success)
        val javaText = (javaDoc as AppResult.Success).value.content
        assertTrue("Java-like output must carry non-original-source disclaimer", javaText.contains("NOT ORIGINAL SOURCE"))
        assertTrue("Java-like output must preserve DEX origin", javaText.contains("classes.dex"))
        assertTrue("Java-like output must include computeScore", javaText.contains("computeScore"))

        val smaliDoc = engine.loadSourceDocument(projectId, cls, DecompilerOutputFormat.SMALI)
        assertTrue(smaliDoc is AppResult.Success)
        val smaliText = (smaliDoc as AppResult.Success).value.content
        assertTrue(smaliText.contains(".class public Lcom/example/sample/Greeter;"))
        assertTrue(smaliText.contains(".line 42"))
        assertTrue(smaliText.contains("const/4"))
    }

    @Test
    fun `2 multidex APK discovers classes across classes dex and classes2 dex preserving DEX origin`() = runBlocking {
        val dex1 = DexAndResourceFixtureBuilder.buildSampleDex(
            classDescriptor = "Lcom/example/multi/PrimaryFeature;",
            version = "035",
        )
        val dex2 = DexAndResourceFixtureBuilder.buildSampleDex(
            classDescriptor = "Lcom/example/multi/SecondaryFeature;",
            version = "039",
        )
        val projectId = importAndExtractApk(
            apkName = "multidex.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.multi"),
                "classes.dex" to dex1,
                "classes2.dex" to dex2,
            ),
        )

        val engine = buildEngine()
        val result = engine.decompileProject(projectId)
        assertTrue(result is AppResult.Success)
        val exec = (result as AppResult.Success).value

        assertEquals(DecompilationStatus.COMPLETED, exec.job.status)
        assertEquals(2, exec.dexUnits.size)
        assertEquals(2, exec.classes.size)
        val byDex = exec.classes.associateBy { it.dexFileName }
        assertEquals("Lcom/example/multi/PrimaryFeature;", byDex["classes.dex"]?.descriptor)
        assertEquals("Lcom/example/multi/SecondaryFeature;", byDex["classes2.dex"]?.descriptor)
    }

    @Test
    fun `3 obfuscated APK reports obfuscation honestly without mapping and applies opt-in R8 ProGuard mapping cleanly`() = runBlocking {
        val obfDex = DexAndResourceFixtureBuilder.buildDex(
            version = "038",
            classes = listOf(
                DexAndResourceFixtureBuilder.ClassSpec(
                    descriptor = "La/b;",
                    sourceFileName = null,
                    fields = listOf(DexAndResourceFixtureBuilder.FieldSpec(name = "c", typeDescriptor = "I")),
                    methods = listOf(
                        DexAndResourceFixtureBuilder.MethodSpec(
                            name = "a",
                            returnType = "V",
                            instructions = shortArrayOf(0x000e),
                            debugStartLine = null, // no debug line info!
                        ),
                    ),
                ),
            ),
        )
        val projectId = importAndExtractApk(
            apkName = "obfuscated.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.obf"),
                "classes.dex" to obfDex,
            ),
        )

        val mappingFile = File(fixtureDir, "mapping.txt").apply {
            writeText(
                """
                com.example.obf.PaymentVault -> a.b:
                    int balance -> c
                    void clearCache() -> a
                """.trimIndent(),
            )
        }
        val engine = buildEngine(safSourceAccess = fakeSaf(mappingFile))

        // First run WITHOUT mapping
        val firstRun = engine.decompileProject(projectId)
        assertTrue(firstRun is AppResult.Success)
        val unmapped = (firstRun as AppResult.Success).value
        val obfCls = unmapped.classes.single()
        assertTrue("Short obfuscated class must trigger heuristic", obfCls.isObfuscatedHeuristic)
        assertFalse("Absent debug info must NOT invent line numbers", obfCls.hasLineNumbers)
        assertEquals(null, obfCls.mappedDisplayName)

        val unmappedJava = (engine.loadSourceDocument(projectId, obfCls, DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED) as AppResult.Success).value.content
        assertTrue(unmappedJava.contains("Line numbers: absent in DEX debug info"))
        assertTrue(unmappedJava.contains("Short/obfuscated identifiers detected"))

        // Import mapping (stored inactive by default)
        val importedMap = engine.importMappingFile(projectId, "content://fake/mapping.txt")
        assertTrue(importedMap is AppResult.Success)
        val mapRecord = (importedMap as AppResult.Success).value
        assertFalse("Imported mapping must NOT auto-activate", mapRecord.isActive)
        assertEquals(1, mapRecord.classMappingCount)
        assertEquals(2, mapRecord.memberMappingCount)

        // Explicitly opt in
        decompilerRepository.setActiveMapping(projectId, mapRecord.mappingId)

        // Re-run: cache key changes because active mapping changed!
        val secondRun = engine.decompileProject(projectId)
        assertTrue(secondRun is AppResult.Success)
        val mapped = (secondRun as AppResult.Success).value
        assertFalse("Activating mapping must invalidate cache key", mapped.loadedFromCache)
        assertNotEquals(unmapped.job.cacheKey, mapped.job.cacheKey)
        val mappedCls = mapped.classes.single()
        assertEquals("com.example.obf.PaymentVault", mappedCls.mappedDisplayName)
        assertEquals("La/b;", mappedCls.descriptor) // original descriptor preserved
        assertEquals("clearCache", mappedCls.methods.single().mappedName)
    }

    @Test
    fun `4 partially unsupported bytecode finishes as PARTIALLY_COMPLETED with visible diagnostic while keeping valid methods`() = runBlocking {
        val partialDex = DexAndResourceFixtureBuilder.buildPartiallyUnsupportedDex()
        val projectId = importAndExtractApk(
            apkName = "partial_dex.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.partial"),
                "classes.dex" to partialDex,
            ),
        )

        val engine = buildEngine()
        val result = engine.decompileProject(projectId)
        assertTrue(result is AppResult.Success)
        val exec = (result as AppResult.Success).value

        assertEquals(DecompilationStatus.PARTIALLY_COMPLETED, exec.job.status)
        assertFalse(exec.job.allClassesSucceeded)
        assertTrue(exec.job.diagnostics.any { it.code == "UNSUPPORTED_BYTECODE" })

        val cls = exec.classes.single()
        assertTrue(cls.isPartialOrApproximate)
        assertEquals(2, cls.methods.size)
        val smali = (engine.loadSourceDocument(projectId, cls, DecompilerOutputFormat.SMALI) as AppResult.Success).value.content
        assertTrue(smali.contains("UNSUPPORTED_OPCODE"))
        assertTrue("Valid method should still be disassembled", smali.contains("validMethod"))
    }

    @Test
    fun `5 malformed DEX fails gracefully with structured diagnostic and no crash`() = runBlocking {
        // Put invalid DEX bytes (valid enough magic prefix? No, corrupt endian/header so extraction indexes it as DEX)
        val badDex = ByteArray(128).also {
            "dex\n035\u0000".toByteArray(Charsets.US_ASCII).copyInto(it, 0)
            // endian_tag left 0x00000000 -> invalid endian
        }
        val projectId = importAndExtractApk(
            apkName = "malformed_dex.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.bad"),
                "classes.dex" to badDex,
            ),
        )

        val engine = buildEngine()
        val result = engine.decompileProject(projectId)
        assertTrue(result is AppResult.Success)
        val exec = (result as AppResult.Success).value
        assertEquals(DecompilationStatus.FAILED, exec.job.status)
        assertFalse(exec.job.allClassesSucceeded)
        assertTrue(exec.job.diagnostics.any { it.code == "DEX_INVALID_ENDIAN" })
    }

    @Test
    fun `6 decodes resources arsc and binary XML preserves unknown resource ID separates assets and keeps extracted files immutable`() = runBlocking {
        val dexBytes = DexAndResourceFixtureBuilder.buildSampleDex()
        val arscBytes = DexAndResourceFixtureBuilder.buildRichResourcesArsc("com.example.resapp")
        val layoutXml = DexAndResourceFixtureBuilder.buildBinaryLayoutXml()
        val badXml = byteArrayOf(0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08)
        val assetBytes = "arbitrary-asset-not-resource".toByteArray()

        val projectId = importAndExtractApk(
            apkName = "resources_app.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.resapp"),
                "resources.arsc" to arscBytes,
                "classes.dex" to dexBytes,
                "res/layout/activity_main.xml" to layoutXml,
                "res/xml/corrupt.xml" to badXml,
                "assets/config.xml" to assetBytes,
            ),
        )

        // Snapshot extracted files BEFORE decompilation to verify byte-for-byte immutability
        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as AppResult.Success).value
        val extractedRoot = File(projectDir, "extracted/v1")
        val extractedDexBefore = File(extractedRoot, "dex/classes.dex").readBytes()
        val extractedArscBefore = File(extractedRoot, "resources/resources.arsc").readBytes()

        val engine = buildEngine()
        val result = engine.decompileProject(projectId)
        assertTrue(result is AppResult.Success)
        val exec = (result as AppResult.Success).value

        // Verify string, color, dimension, style, unknown resource preserved
        val byName = exec.resources.associateBy { "${it.typeName}/${it.entryName}" }
        assertEquals("Inspector Fixture", byName["string/app_name"]?.valuePreview)
        assertEquals("#FF00D4FF", byName["color/accent_cyan"]?.valuePreview)
        assertEquals("16dp", byName["dimen/card_padding"]?.valuePreview)
        assertNotNull(byName["style/AppTheme"])
        val unknown = byName["custom/unknown_entry"]
        assertNotNull("Unknown resource type must be preserved", unknown)
        assertTrue(unknown!!.isUnknownOrUnsupported)
        assertTrue(unknown.resourceIdHex.startsWith("0x7f"))

        // Verify binary layout XML decoded with resolved @string/app_name reference
        val layoutEntry = exec.resources.firstOrNull { it.sourceRelativePath?.endsWith("activity_main.xml") == true }
        assertNotNull(layoutEntry)
        val decodedXml = engine.loadDecodedXmlText(projectId, layoutEntry!!)
        assertTrue(decodedXml is AppResult.Success)
        val xmlContent = (decodedXml as AppResult.Success).value
        assertTrue(xmlContent.contains("<LinearLayout"))
        assertTrue(xmlContent.contains("@string/app_name"))

        // Verify assets/ was NEVER misclassified as a decoded Android resource
        assertTrue(exec.resources.none { it.sourceRelativePath?.contains("assets/") == true })

        // Verify corrupt XML surfaced as warning/unknown without crashing
        assertTrue(exec.job.diagnostics.any { it.code == "BINARY_XML_DECODE_FAILED" })

        // Verify immutable extracted files are byte-for-byte unchanged
        assertArrayEquals(extractedDexBefore, File(extractedRoot, "dex/classes.dex").readBytes())
        assertArrayEquals(extractedArscBefore, File(extractedRoot, "resources/resources.arsc").readBytes())
    }

    @Test
    fun `7 deterministic caching hits cache on identical inputs and bypasses when forceRerun is true`() = runBlocking {
        val projectId = importAndExtractApk(
            apkName = "cache_demo.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.cache"),
                "classes.dex" to DexAndResourceFixtureBuilder.buildSampleDex(),
            ),
        )
        val engine = buildEngine()

        val first = (engine.decompileProject(projectId) as AppResult.Success).value
        assertFalse(first.loadedFromCache)

        val second = (engine.decompileProject(projectId) as AppResult.Success).value
        assertTrue("Second identical run must load from cache", second.loadedFromCache)
        assertEquals(first.job.jobId, second.job.jobId)

        val forced = (engine.decompileProject(projectId, forceRerun = true) as AppResult.Success).value
        assertFalse("forceRerun=true must execute fresh decompilation", forced.loadedFromCache)
        assertNotEquals(first.job.jobId, forced.job.jobId)
    }

    @Test
    fun `8 enforces class count limit and cancellation cleans staging without corrupting prior valid cache`() = runBlocking {
        val multiClassDex = DexAndResourceFixtureBuilder.buildDex(
            version = "035",
            classes = (1..5).map { idx ->
                DexAndResourceFixtureBuilder.ClassSpec(
                    descriptor = "Lcom/example/lim/Class$idx;",
                    methods = listOf(DexAndResourceFixtureBuilder.MethodSpec(name = "run")),
                )
            },
        )
        val projectId = importAndExtractApk(
            apkName = "limits_cancel.apk",
            entries = listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildRichBinaryManifest("com.example.lim"),
                "classes.dex" to multiClassDex,
            ),
        )

        // 1) Enforce maxClassCount = 2 -> PARTIALLY_COMPLETED with LIMIT_CLASS_COUNT
        val engine = buildEngine()
        val limited = (engine.decompileProject(projectId, limits = DecompilerLimits(maxClassCount = 2)) as AppResult.Success).value
        assertEquals(DecompilationStatus.PARTIALLY_COMPLETED, limited.job.status)
        assertEquals(2, limited.classes.size)
        assertTrue(limited.job.diagnostics.any { it.code == "LIMIT_CLASS_COUNT" })

        // 2) Run a full valid decompile first so a valid cache exists
        val valid = (engine.decompileProject(projectId) as AppResult.Success).value
        assertEquals(DecompilationStatus.COMPLETED, valid.job.status)
        assertEquals(5, valid.classes.size)

        // 3) Simulate a mid-run cancellation using a cancelling provider
        val cancellingProvider = object : DecompilerProvider by BuiltInPureKotlinDecompilerProvider() {
            override suspend fun decompile(
                request: DecompileRequest,
                onProgress: (DecompileProgress) -> Unit,
            ): DecompileResult {
                // Write a partial file into staging to verify cleanup
                File(request.stagingOutputDir, "partial_temp.java").writeText("// temp")
                throw CancellationException("User cancelled")
            }
        }
        val cancelEngine = buildEngine(provider = cancellingProvider)
        var cancelled = false
        try {
            cancelEngine.decompileProject(projectId, forceRerun = true)
        } catch (_: CancellationException) {
            cancelled = true
        }
        assertTrue("CancellationException should propagate after cleanup", cancelled)

        // Verify no leftover .staging_* dirs
        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as AppResult.Success).value
        val decompiledParent = File(projectDir, "decompiled")
        val stagingDirs = decompiledParent.listFiles { f: File -> f.name.startsWith(".staging_") }.orEmpty()
        assertEquals("Staging dir must be cleaned up on cancellation", 0, stagingDirs.size)

        // Verify previous valid cached output is still intact and loadable
        val latestUsable = decompilerRepository.observeLatestUsableJob(projectId).first()
        assertNotNull(latestUsable)
        assertEquals(valid.job.jobId, latestUsable!!.jobId)
        val reloaded = engine.loadSourceDocument(projectId, valid.classes.first(), DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED)
        assertTrue("Previous cached files must remain uncorrupted", reloaded is AppResult.Success)
    }
}
