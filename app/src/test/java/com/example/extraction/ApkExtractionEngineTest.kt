package com.example.extraction

import android.content.Context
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
import com.example.core.model.InspectorProject
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalProjectRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.Deflater

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ApkExtractionEngineTest {

    private lateinit var context: Context
    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var logger: LocalAppLogger
    private lateinit var repository: LocalProjectRepository
    private lateinit var fixtureDir: File

    private val testDispatchers = object : DispatcherProvider {
        override val main: CoroutineDispatcher = Dispatchers.Unconfined
        override val io: CoroutineDispatcher = Dispatchers.Unconfined
        override val default: CoroutineDispatcher = Dispatchers.Unconfined
    }

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        storageManager = WorkspaceStorageManager(context)
        storageManager.clearAllWorkspaces()
        logger = LocalAppLogger(storageManager.diagnosticsRoot)
        database = Room.inMemoryDatabaseBuilder(context, ApkInspectorDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        repository = LocalProjectRepository(
            database = database,
            projectDao = database.projectDao(),
            projectArtifactDao = database.projectArtifactDao(),
            analysisJobDao = database.analysisJobDao(),
            activityEventDao = database.activityEventDao(),
            storageManager = storageManager,
            logger = logger,
            dispatchers = testDispatchers,
        )
        fixtureDir = File(context.cacheDir, "extraction_fixtures_${System.nanoTime()}").apply { mkdirs() }
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun buildImportEngine(
        sourceFile: File,
        availableBytes: Long = 2L * 1024L * 1024L * 1024L,
    ): ApkImportEngine {
        val saf = object : SafSourceAccess {
            override fun inspectAndAcquireReadPermission(uriString: String) = AppResult.Success(
                SourceDocumentMetadata(
                    uriString = uriString,
                    displayName = sourceFile.name,
                    reportedByteSize = sourceFile.length(),
                    mimeType = "application/vnd.android.package-archive",
                    persistablePermissionGranted = true,
                ),
            )

            override fun openInputStream(uriString: String): AppResult<InputStream> =
                AppResult.Success(FileInputStream(sourceFile))
        }
        return ApkImportEngine(
            safSourceAccess = saf,
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { availableBytes },
            projectRepository = repository,
            logger = logger,
            dispatchers = testDispatchers,
        )
    }

    private fun buildExtractionEngine(
        availableBytesProvider: () -> Long = { 2L * 1024L * 1024L * 1024L },
    ): ApkExtractionEngine = ApkExtractionEngine(
        storageManager = storageManager,
        storageCapacityProvider = StorageCapacityProvider { availableBytesProvider() },
        projectRepository = repository,
        logger = logger,
        dispatchers = testDispatchers,
    )

    private suspend fun importFixtureProject(
        apkFile: File,
        limits: SecurityLimits = SecurityLimits(),
    ): InspectorProject {
        val importResult = buildImportEngine(apkFile).importDocument("content://fixture/${apkFile.name}", limits)
        assertTrue("Fixture import must succeed: $importResult", importResult is AppResult.Success)
        return (importResult as AppResult.Success).value.project
    }

    @Test
    fun `01 extracts single-DEX APK preserving raw manifest bytes and decoding rich structured manifest`() = runBlocking {
        val richManifest = ApkFixtureBuilder.buildRichBinaryManifest(
            packageName = "com.example.single",
            versionName = "3.1.0",
            versionCode = 310,
            debuggable = true,
            allowBackup = false,
        )
        val dexBytes = ApkFixtureBuilder.validDexBytes()
        val apkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "single_dex.apk"),
            listOf(
                "AndroidManifest.xml" to richManifest,
                "resources.arsc" to ApkFixtureBuilder.minimalResourcesArsc("Single App"),
                "classes.dex" to dexBytes,
                "META-INF/MANIFEST.MF" to "Manifest-Version: 1.0\n".toByteArray(),
            ),
        )

        val project = importFixtureProject(apkFile)
        val observedStatuses = ArrayList<ExtractionStatus>()
        val result = buildExtractionEngine().extractProject(project.id) { progress ->
            observedStatuses.add(progress.status)
        }

        assertTrue("Expected extraction success, got $result", result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(ExtractionStatus.COMPLETED, extracted.report.status)
        assertEquals(ManifestDecodeStatus.DECODED, extracted.report.manifestDecodeStatus)
        assertEquals(1, extracted.report.dexCount)
        assertEquals(1, extracted.report.resourceCount)
        assertEquals(1, extracted.report.otherEntryCount)
        assertTrue(observedStatuses.containsAll(listOf(ExtractionStatus.QUEUED, ExtractionStatus.PREPARING, ExtractionStatus.EXTRACTING, ExtractionStatus.VERIFYING)))

        // Verify original binary manifest bytes are preserved verbatim
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val rawManifestOut = File(projectDir, "extracted/v1/manifest/AndroidManifest.xml")
        assertTrue(rawManifestOut.exists())
        assertArrayEquals(richManifest, rawManifestOut.readBytes())

        // Verify decoded manifest JSON and structured fields
        val decoded = extracted.decodedManifest
        assertNotNull(decoded)
        assertEquals("com.example.single", decoded!!.packageName)
        assertEquals(true, decoded.application.debuggable)
        assertEquals(false, decoded.application.allowBackup)
        assertEquals(listOf("android.permission.ACCESS_NETWORK_STATE", "android.permission.CAMERA"), decoded.permissions)
        assertEquals(1, decoded.activities.size)
        assertEquals(listOf("android.intent.action.MAIN"), decoded.activities.first().intentFilters.first().actions)
        assertEquals(1, decoded.services.size)
        assertEquals(1, decoded.receivers.size)
        assertEquals(1, decoded.providers.size)
        assertTrue(decoded.metaData.any { it.name == "com.example.build.channel" && it.value == "offline-release" })
        assertTrue(decoded.unknownElements.contains("custom-vendor-tag"))
        assertEquals("oem-preserved", decoded.unknownManifestAttributes["customVendorFlag"])
        assertTrue(File(projectDir, "extracted/v1/manifest/decoded_manifest.json").exists())
        assertTrue(File(projectDir, "extracted/v1/extraction_report.json").exists())

        // Verify DEX bytes preserved verbatim
        val dexOut = File(projectDir, "extracted/v1/dex/classes.dex")
        assertArrayEquals(dexBytes, dexOut.readBytes())
        println("PERF single_dex: ${extracted.report.durationMs} ms (${extracted.report.totalExtractedArtifacts} artifacts)")
    }

    @Test
    fun `02 extracts multi-DEX APK with 12 numbered DEX files without fixed maximum`() = runBlocking {
        val apkFile = File(fixtureDir, "multi_dex_12.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.multidex",
                    dexCount = 12,
                ),
            )
        }

        val project = importFixtureProject(apkFile)
        val result = buildExtractionEngine().extractProject(project.id)

        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(12, extracted.report.dexCount)
        val dexArtifacts = extracted.artifacts.filter { it.category == ExtractedArtifactCategory.DEX }
        assertEquals(12, dexArtifacts.size)
        assertTrue(dexArtifacts.any { it.originalEntryPath == "classes.dex" })
        assertTrue(dexArtifacts.any { it.originalEntryPath == "classes2.dex" })
        assertTrue(dexArtifacts.any { it.originalEntryPath == "classes12.dex" })
        assertTrue(dexArtifacts.all { it.decoderStatus == "DEX_MAGIC_VERIFIED" })
        println("PERF multi_dex_12: ${extracted.report.durationMs} ms (${extracted.report.dexCount} DEX)")
    }

    @Test
    fun `03 extracts APK with large resource tree preserving full relative hierarchy`() = runBlocking {
        val resourceEntries = ArrayList<Pair<String, ByteArray>>()
        val dirs = listOf(
            "res/drawable-mdpi",
            "res/drawable-xhdpi",
            "res/mipmap-xxxhdpi",
            "res/xml",
            "res/raw",
            "res/values-en",
            "res/font",
        )
        for ((dirIdx, dir) in dirs.withIndex()) {
            for (i in 1..10) {
                resourceEntries.add("$dir/item_${dirIdx}_$i.dat" to ByteArray(256) { ((i + dirIdx) and 0xFF).toByte() })
            }
        }
        val apkFile = File(fixtureDir, "large_res_tree.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.resheavy",
                    extraEntries = resourceEntries,
                ),
            )
        }

        val project = importFixtureProject(apkFile)
        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        // 70 res/ files + 1 resources.arsc = 71 resource artifacts
        assertEquals(71, extracted.report.resourceCount)
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        assertTrue(File(projectDir, "extracted/v1/resources/resources.arsc").exists())
        assertTrue(File(projectDir, "extracted/v1/resources/res/drawable-xhdpi/item_1_5.dat").exists())
        assertTrue(File(projectDir, "extracted/v1/resources/res/font/item_6_10.dat").exists())
        assertTrue(File(projectDir, "extracted/v1/resources/res/mipmap-xxxhdpi/item_2_1.dat").exists())
        println("PERF large_res_tree (71 res): ${extracted.report.durationMs} ms (${extracted.report.totalExtractedBytes} bytes)")
    }

    @Test
    fun `04 extracts APK with nested assets tree preserving relative paths without executing content`() = runBlocking {
        val apkFile = File(fixtureDir, "with_assets.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.assets",
                    extraEntries = listOf(
                        "assets/web/index.html" to "<html><script>alert(1)</script></html>".toByteArray(),
                        "assets/config/nested/settings.json" to "{\"mode\":\"offline\"}".toByteArray(),
                        "assets/shaders/main.glsl" to "void main() {}".toByteArray(),
                    ),
                ),
            )
        }

        val project = importFixtureProject(apkFile)
        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(3, extracted.report.assetCount)
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        assertTrue(File(projectDir, "extracted/v1/assets/web/index.html").exists())
        assertTrue(File(projectDir, "extracted/v1/assets/config/nested/settings.json").exists())
        assertTrue(File(projectDir, "extracted/v1/assets/shaders/main.glsl").exists())
    }

    @Test
    fun `05 extracts native libraries across multiple ABIs and detects unknown ABI without rejecting APK`() = runBlocking {
        val apkFile = File(fixtureDir, "multi_abi_native.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.nativeapp",
                    nativeAbis = listOf("arm64-v8a", "armeabi-v7a", "x86_64"),
                    extraEntries = listOf(
                        "lib/custom-oem-abi/libvendor.so" to byteArrayOf(0x7F, 0x45, 0x4C, 0x46, 0x01, 0x02),
                    ),
                ),
            )
        }

        val project = importFixtureProject(apkFile)
        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(ExtractionStatus.COMPLETED_WITH_WARNINGS, extracted.report.status)
        assertEquals(4, extracted.report.nativeLibCount)
        assertEquals(listOf("arm64-v8a", "armeabi-v7a", "custom-oem-abi", "x86_64"), extracted.report.nativeAbis)
        assertEquals(listOf("custom-oem-abi"), extracted.report.unknownNativeAbis)
        assertTrue(extracted.report.warnings.any { it.code == "UNKNOWN_ABI_FOLDER" })
    }

    @Test
    fun `06 classifies unknown archive entries safely with warning`() = runBlocking {
        val apkFile = File(fixtureDir, "unknown_entries.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.unknowns",
                    extraEntries = listOf(
                        "custom_vendor_blob.bin" to byteArrayOf(1, 2, 3, 4, 5),
                        "weird/nested/payload.xyz" to "mystery".toByteArray(),
                    ),
                ),
            )
        }

        val project = importFixtureProject(apkFile)
        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(ExtractionStatus.COMPLETED_WITH_WARNINGS, extracted.report.status)
        assertEquals(2, extracted.report.unknownEntryCount)
        assertTrue(extracted.report.warnings.any { it.code == "UNKNOWN_ARCHIVE_ENTRY" })
        val unknownArtifacts = extracted.artifacts.filter { it.category == ExtractedArtifactCategory.UNKNOWN_OR_UNSUPPORTED }
        assertEquals(2, unknownArtifacts.size)
    }

    @Test
    fun `07 preserves duplicate entry names separately without overwriting and deduplicates identical metadata`() = runBlocking {
        val apkFile = ApkFixtureBuilder.writeRawStoredZipAllowingDuplicates(
            File(fixtureDir, "duplicates.apk"),
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildBinaryManifest(packageName = "com.example.dups"),
                "classes.dex" to ApkFixtureBuilder.validDexBytes(),
                "assets/config.txt" to "first-copy".toByteArray(),
                "assets/config.txt" to "second-different-copy".toByteArray(),
                "META-INF/CERT.SF" to "identical-meta".toByteArray(),
                "META-INF/CERT.SF" to "identical-meta".toByteArray(),
            ),
        )

        val project = importFixtureProject(apkFile)
        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(ExtractionStatus.COMPLETED_WITH_WARNINGS, extracted.report.status)

        val assetCopies = extracted.artifacts.filter { it.category == ExtractedArtifactCategory.ASSET }
        assertEquals("Both duplicate asset entries must be preserved", 2, assetCopies.size)
        assertTrue(assetCopies.any { it.safeRelativeOutputPath.endsWith("assets/config.txt") })
        assertTrue(assetCopies.any { it.safeRelativeOutputPath.endsWith("assets/config__dup2.txt") })

        val metaCopies = extracted.artifacts.filter { it.originalEntryPath == "META-INF/CERT.SF" }
        assertEquals("Identical metadata duplicate should be deduplicated", 1, metaCopies.size)
        assertTrue(extracted.report.warnings.any { it.code == "DUPLICATE_ARCHIVE_ENTRY" })
        assertTrue(extracted.report.warnings.any { it.code == "DUPLICATE_METADATA_SKIPPED" })
    }

    @Test
    fun `08 rejects path traversal attempt even if working copy is tampered post-import`() = runBlocking {
        val validApk = File(fixtureDir, "clean_before_tamper.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.traversal"))
        }
        val project = importFixtureProject(validApk)

        // Replace private source copy with a traversal archive to prove extraction independently revalidates paths
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val sourceCopy = File(projectDir, project.internalSourceCopyPath!!)
        ApkFixtureBuilder.writeZipFixture(
            sourceCopy,
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildBinaryManifest(packageName = "com.example.traversal"),
                "../../escaped.txt" to "evil".toByteArray(),
            ),
        )

        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue("Expected failure on path traversal, got $result", result is AppResult.Failure)
        assertTrue((result as AppResult.Failure).error is AppError.InvalidInput)
        assertFalse(File(projectDir.parentFile, "escaped.txt").exists())
        assertEquals(0, database.extractedArtifactDao().getAllArtifactsForProject(project.id.value).size)
    }

    @Test
    fun `09 rejects absolute path and drive prefix attempts during extraction`() = runBlocking {
        val validApk = File(fixtureDir, "clean_before_abs.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.abspath"))
        }
        val project = importFixtureProject(validApk)
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val sourceCopy = File(projectDir, project.internalSourceCopyPath!!)

        ApkFixtureBuilder.writeZipFixture(
            sourceCopy,
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildBinaryManifest(packageName = "com.example.abspath"),
                "/etc/passwd" to "root:x:0:0".toByteArray(),
            ),
        )

        val absResult = buildExtractionEngine().extractProject(project.id)
        assertTrue("Expected absolute path rejection", absResult is AppResult.Failure)
        assertTrue((absResult as AppResult.Failure).error is AppError.InvalidInput)

        // Also test Windows drive prefix
        ApkFixtureBuilder.writeZipFixture(
            sourceCopy,
            listOf(
                "AndroidManifest.xml" to ApkFixtureBuilder.buildBinaryManifest(packageName = "com.example.abspath"),
                "C:/Windows/system.ini" to "evil".toByteArray(),
            ),
        )
        val driveResult = buildExtractionEngine().extractProject(project.id)
        assertTrue("Expected drive prefix rejection", driveResult is AppResult.Failure)
        assertTrue((driveResult as AppResult.Failure).error is AppError.InvalidInput)
    }

    @Test
    fun `10 rejects excessive decompressed size during extraction and cleans staging`() = runBlocking {
        val bigPayload = ByteArray(150 * 1024).also { java.util.Random(42L).nextBytes(it) }
        val apkFile = File(fixtureDir, "oversized_extract.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.oversize",
                    extraEntries = listOf("assets/large.bin" to bigPayload),
                ),
            )
        }
        val project = importFixtureProject(apkFile)

        val tightLimits = SecurityLimits(
            maxTotalExtractedBytes = 64L * 1024L,
            maxSingleEntryBytes = 64L * 1024L,
        )
        val result = buildExtractionEngine().extractProject(project.id, limits = tightLimits)
        assertTrue("Expected ResourceLimitExceeded, got $result", result is AppResult.Failure)
        assertTrue((result as AppResult.Failure).error is AppError.ResourceLimitExceeded)

        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val extractedDir = File(projectDir, "extracted")
        assertTrue(
            "Staging directories must be cleaned after failure",
            extractedDir.listFiles()?.none { it.name.startsWith(ExtractionPlanner.STAGING_PREFIX) } ?: true,
        )
        assertEquals(0, database.extractedArtifactDao().getAllArtifactsForProject(project.id.value).size)
    }

    @Test
    fun `11 supports cancellation mid-extraction with guaranteed staging cleanup`() = runBlocking {
        val extraEntries = (1..30).map { i -> "assets/chunk_$i.bin" to ByteArray(4096) { i.toByte() } }
        val apkFile = File(fixtureDir, "cancel_mid.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.cancel",
                    extraEntries = extraEntries,
                ),
            )
        }
        val project = importFixtureProject(apkFile)

        var sawCancellation = false
        val job = launch {
            try {
                buildExtractionEngine().extractProject(project.id) { progress ->
                    if (progress.status == ExtractionStatus.EXTRACTING && progress.processedEntries >= 3) {
                        this@launch.cancel("User cancelled extraction")
                    }
                }
            } catch (_: CancellationException) {
                sawCancellation = true
            }
        }
        job.join()

        assertTrue("Expected extraction coroutine to cancel cleanly", sawCancellation)
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val extractedDir = File(projectDir, "extracted")
        assertTrue(
            "No staging directory may remain after cancellation",
            extractedDir.listFiles()?.none { it.name.startsWith(ExtractionPlanner.STAGING_PREFIX) } ?: true,
        )
        assertFalse("v1 directory must not exist after cancellation", File(extractedDir, "v1").exists())
        assertEquals(0, database.extractedArtifactDao().getAllArtifactsForProject(project.id.value).size)
        val latestReport = repository.observeLatestExtractionReport(project.id).first()
        assertEquals(ExtractionStatus.CANCELLED, latestReport?.status)
    }

    @Test
    fun `12 fails cleanly on pre-flight and mid-extraction low storage`() = runBlocking {
        val extraEntries = (1..40).map { i -> "assets/blob_$i.bin" to ByteArray(1024) { i.toByte() } }
        val apkFile = File(fixtureDir, "low_storage.apk").apply {
            writeBytes(
                ApkFixtureBuilder.buildValidApkBytes(
                    packageName = "com.example.lowspace",
                    extraEntries = extraEntries,
                ),
            )
        }
        val project = importFixtureProject(apkFile)

        // Pre-flight low storage
        val preflightFail = buildExtractionEngine { 1024L }.extractProject(project.id)
        assertTrue(preflightFail is AppResult.Failure)
        assertTrue((preflightFail as AppResult.Failure).error is AppError.StorageUnavailable)

        // Mid-extraction low storage (first call passes pre-flight, second call drops below buffer)
        val calls = AtomicInteger(0)
        val midFail = buildExtractionEngine {
            if (calls.getAndIncrement() == 0) 500L * 1024L * 1024L else 1024L
        }.extractProject(project.id)
        assertTrue("Expected mid-extraction low-storage failure, got $midFail", midFail is AppResult.Failure)
        assertTrue((midFail as AppResult.Failure).error is AppError.StorageUnavailable)
        assertEquals(0, database.extractedArtifactDao().getAllArtifactsForProject(project.id.value).size)
    }

    @Test
    fun `13 recovers cleanly from interrupted extraction staging folder`() = runBlocking {
        val apkFile = File(fixtureDir, "interrupted_recovery.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.recover"))
        }
        val project = importFixtureProject(apkFile)

        // Simulate a crashed prior extraction leaving behind a partial staging folder
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val staleStaging = File(projectDir, "extracted/${ExtractionPlanner.STAGING_PREFIX}1_crashed").apply {
            mkdirs()
            File(this, "partial.part").writeText("incomplete")
        }
        assertTrue(staleStaging.exists())

        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue(result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertFalse("Stale staging dir must be removed", staleStaging.exists())
        assertTrue(extracted.report.warnings.any { it.code == "STALE_STAGING_CLEANED" })
        assertTrue(File(projectDir, "extracted/v1/dex/classes.dex").exists())
    }

    @Test
    fun `14 re-extraction creates versioned v2 snapshot without overwriting v1`() = runBlocking {
        val apkFile = File(fixtureDir, "versioned_extract.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.versioned"))
        }
        val project = importFixtureProject(apkFile)
        val engine = buildExtractionEngine()

        val first = engine.extractProject(project.id)
        assertTrue(first is AppResult.Success)
        assertEquals(1, (first as AppResult.Success).value.report.extractionVersion)

        val second = engine.extractProject(project.id)
        assertTrue(second is AppResult.Success)
        assertEquals(2, (second as AppResult.Success).value.report.extractionVersion)

        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        assertTrue("v1 directory must remain intact", File(projectDir, "extracted/v1/dex/classes.dex").exists())
        assertTrue("v2 directory must exist alongside v1", File(projectDir, "extracted/v2/dex/classes.dex").exists())

        val updatedProject = (repository.getProject(project.id) as AppResult.Success).value
        assertEquals(2, updatedProject?.latestExtractionVersion)
    }

    @Test
    fun `15 verifies artifact SHA-256 hashes and detects missing or tampered files`() = runBlocking {
        val apkFile = File(fixtureDir, "hash_verify.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.hashverify"))
        }
        val project = importFixtureProject(apkFile)
        val engine = buildExtractionEngine()
        assertTrue(engine.extractProject(project.id) is AppResult.Success)

        val cleanVerify = engine.verifyProjectExtractionIntegrity(project.id, verifySha256 = true)
        assertTrue(cleanVerify is AppResult.Success)
        val cleanReport = (cleanVerify as AppResult.Success).value
        assertTrue(cleanReport.isHealthy)
        assertEquals(cleanReport.totalRegistered, cleanReport.verifiedFiles)

        // Tamper with extracted DEX bytes and verify hash check catches it
        val projectDir = (storageManager.resolveProjectWorkingDirectory(project.id.value) as AppResult.Success).value
        val dexFile = File(projectDir, "extracted/v1/dex/classes.dex")
        val original = dexFile.readBytes()
        original[original.lastIndex] = (original.last().toInt() xor 0xFF).toByte()
        dexFile.writeBytes(original)

        val tamperedVerify = engine.verifyProjectExtractionIntegrity(project.id, verifySha256 = true)
        assertTrue(tamperedVerify is AppResult.Success)
        val tamperedReport = (tamperedVerify as AppResult.Success).value
        assertFalse(tamperedReport.isHealthy)
        assertTrue(tamperedReport.mismatchedPaths.contains("extracted/v1/dex/classes.dex"))
    }

    @Test
    fun `16 preserves database and filesystem consistency when subsequent extraction fails`() = runBlocking {
        val apkFile = File(fixtureDir, "consistency.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes(packageName = "com.example.consistent"))
        }
        val project = importFixtureProject(apkFile)
        val engine = buildExtractionEngine()

        // v1 succeeds
        val v1 = engine.extractProject(project.id)
        assertTrue(v1 is AppResult.Success)
        val v1Count = (v1 as AppResult.Success).value.artifacts.size

        // v2 fails due to tight entry-count limit
        val v2 = engine.extractProject(project.id, limits = SecurityLimits(maxExtractedEntries = 1))
        assertTrue(v2 is AppResult.Failure)

        // Project must still point to intact v1 version with zero dangling v2 artifact rows
        val updatedProject = (repository.getProject(project.id) as AppResult.Success).value!!
        assertEquals(1, updatedProject.latestExtractionVersion)
        assertEquals(v1Count, (repository.getExtractedArtifacts(project.id, 1) as AppResult.Success).value.size)
        assertEquals(0, (repository.getExtractedArtifacts(project.id, 2) as AppResult.Success).value.size)

        val integrity = (engine.verifyProjectExtractionIntegrity(project.id, verifySha256 = true) as AppResult.Success).value
        assertTrue("v1 files and DB must stay completely consistent after v2 failure", integrity.isHealthy)
    }

    @Test
    fun `17 extracts split APKS bundle base and config splits into versioned tree`() = runBlocking {
        val baseApk = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.splitbundle",
            versionCode = 50,
            dexCount = 2,
        )
        val abiSplit = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.splitbundle",
            versionCode = 50,
            splitName = "config.arm64_v8a",
            dexCount = 0,
            nativeAbis = listOf("arm64-v8a"),
            includeResourcesArsc = false,
        )
        val apksFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "bundle.apks"),
            listOf(
                "splits/base-master.apk" to baseApk,
                "splits/base-arm64_v8a.apk" to abiSplit,
            ),
            compressionLevel = Deflater.DEFAULT_COMPRESSION,
        )

        val project = importFixtureProject(apksFile)
        val result = buildExtractionEngine().extractProject(project.id)
        assertTrue("Expected split APKS extraction success, got $result", result is AppResult.Success)
        val extracted = (result as AppResult.Success).value
        assertEquals(2, extracted.report.dexCount)
        assertEquals(1, extracted.report.nativeLibCount)
        assertEquals(listOf("arm64-v8a"), extracted.report.nativeAbis)
    }
}
