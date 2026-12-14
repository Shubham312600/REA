package com.example.apk

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.ApkContainerType
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ValidationStatus
import com.example.core.security.SecurityLimits
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalProjectRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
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
import java.security.MessageDigest
import java.util.Locale
import java.util.zip.Deflater

/**
 * Verifies all 14+ Part 03 fixture scenarios end-to-end through ApkImportEngine,
 * SafeArchiveScanner, BinaryManifestParser, ApkContainerValidator, WorkspaceStorageManager,
 * and Room v3 persistence. Never installs or executes any fixture APK.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ApkImportAndValidationTest {

    private lateinit var context: Context
    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var repository: LocalProjectRepository
    private lateinit var logger: LocalAppLogger
    private lateinit var fixtureDir: File
    private lateinit var fakeSaf: FakeSafSourceAccess
    private var simulatedFreeBytes: Long = 2L * 1024L * 1024L * 1024L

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
        fixtureDir = File(context.cacheDir, "part03_fixtures_${System.nanoTime()}").apply { mkdirs() }
        fakeSaf = FakeSafSourceAccess()
        simulatedFreeBytes = 2L * 1024L * 1024L * 1024L
    }

    @After
    fun tearDown() {
        database.close()
        storageManager.clearAllWorkspaces()
        fixtureDir.deleteRecursively()
    }

    private fun createEngine(): ApkImportEngine = ApkImportEngine(
        safSourceAccess = fakeSaf,
        storageManager = storageManager,
        storageCapacityProvider = StorageCapacityProvider { simulatedFreeBytes },
        projectRepository = repository,
        logger = logger,
        dispatchers = testDispatchers,
    )

    // Fixture 1: Small valid APK (+ reproducible SHA-256, original immutability, resource label, Room persistence)
    @Test
    fun `fixture 01 - imports small valid APK extracts metadata calculates reproducible SHA-256 and persists`() = runTest {
        val apkBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.acme.inspector.sample",
            versionName = "3.4.0",
            versionCode = 304,
            minSdk = 26,
            targetSdk = 36,
            appLabel = null,
            appLabelResourceId = 0x7f010000,
            arscLabel = "Acme Sample App",
            dexCount = 1,
        )
        val file = File(fixtureDir, "acme_sample.apk").apply { writeBytes(apkBytes) }
        val expectedSha = sha256Hex(apkBytes)
        val uri = fakeSaf.registerFile(file, persistable = true)

        val firstOutcome = createEngine().importDocument(uri, SecurityLimits())
        assertTrue("Expected success but got $firstOutcome", firstOutcome is AppResult.Success)
        val imported = (firstOutcome as AppResult.Success).value

        assertEquals(ApkContainerType.APK, imported.validationSummary.containerType)
        assertEquals(ValidationStatus.VALID, imported.validationSummary.validationStatus)
        assertEquals("com.acme.inspector.sample", imported.validationSummary.packageName)
        assertEquals("3.4.0", imported.validationSummary.versionName)
        assertEquals(304L, imported.validationSummary.versionCode)
        assertEquals(26, imported.validationSummary.minSdkVersion)
        assertEquals(36, imported.validationSummary.targetSdkVersion)
        assertEquals("Acme Sample App", imported.validationSummary.appLabel)
        assertEquals(1, imported.validationSummary.dexCount)
        assertEquals(expectedSha, imported.project.fileMetadata.sha256Hex)
        assertEquals(StorageOutcome.COPIED_WITH_SOURCE_REFERENCE, imported.storageOutcome)

        // Verify original source file was NEVER modified
        assertArrayEquals(apkBytes, file.readBytes())

        // Verify Room persistence & reproducible SHA-256 on second import
        val storedProjects = repository.observeProjects().first()
        assertEquals(1, storedProjects.size)
        assertEquals("com.acme.inspector.sample", storedProjects.first().packageNameHint)
        val storedArtifacts = repository.observeProjectArtifacts(imported.project.id).first()
        assertEquals(2, storedArtifacts.size) // BASE_APK + EXTRACTED_METADATA
        assertTrue(storedArtifacts.any { it.artifactType == ProjectArtifactType.BASE_APK && it.sha256Hex == expectedSha })
        assertEquals(1, repository.observeAllSessions().first().size)

        // Private copy exists on disk
        val projectDir = (storageManager.resolveProjectWorkingDirectory(imported.project.id.value) as AppResult.Success).value
        val privateCopy = File(projectDir, imported.project.internalSourceCopyPath!!)
        assertTrue(privateCopy.exists())
        assertEquals(expectedSha, sha256Hex(privateCopy.readBytes()))

        // Second import produces identical SHA-256
        val secondOutcome = createEngine().importDocument(uri, SecurityLimits()) as AppResult.Success
        assertEquals(expectedSha, secondOutcome.value.project.fileMetadata.sha256Hex)
    }

    // Fixture 2: Multi-DEX APK
    @Test
    fun `fixture 02 - imports multi-DEX APK and counts all valid DEX files accurately`() = runTest {
        val apkBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.multidex",
            versionName = "2.0.0",
            versionCode = 20,
            appLabel = "MultiDex Demo",
            dexCount = 3,
        )
        val file = File(fixtureDir, "multidex.apk").apply { writeBytes(apkBytes) }
        val uri = fakeSaf.registerFile(file)

        val result = createEngine().importDocument(uri, SecurityLimits()) as AppResult.Success
        assertEquals(3, result.value.validationSummary.dexCount)
        assertEquals(3, result.value.project.dexCount)
        assertEquals(ValidationStatus.VALID, result.value.validationSummary.validationStatus)
    }

    // Fixture 3: APK with native libraries
    @Test
    fun `fixture 03 - imports APK with native libraries and extracts sorted native ABIs`() = runTest {
        val apkBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.nativeapp",
            versionName = "1.5.0",
            versionCode = 15,
            appLabel = "Native Demo",
            nativeAbis = listOf("x86_64", "arm64-v8a", "armeabi-v7a"),
        )
        val file = File(fixtureDir, "native_libs.apk").apply { writeBytes(apkBytes) }
        val uri = fakeSaf.registerFile(file)

        val result = createEngine().importDocument(uri, SecurityLimits()) as AppResult.Success
        assertEquals(
            listOf("arm64-v8a", "armeabi-v7a", "x86_64"),
            result.value.validationSummary.nativeAbis,
        )
        assertEquals(
            listOf("arm64-v8a", "armeabi-v7a", "x86_64"),
            result.value.project.nativeAbis,
        )
    }

    // Fixture 4: Split APK archive (.apks) + missing base & conflicting package rejection
    @Test
    fun `fixture 04 - validates APKS split bundle records split artifacts and rejects missing base or conflicts`() = runTest {
        val baseBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.bundle",
            versionName = "4.0.0",
            versionCode = 400,
            minSdk = 24,
            targetSdk = 35,
            appLabel = "Bundle App",
            dexCount = 2,
        )
        val abiSplitBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.bundle",
            versionName = "4.0.0",
            versionCode = 400,
            splitName = "config.arm64_v8a",
            dexCount = 0,
            nativeAbis = listOf("arm64-v8a"),
            includeResourcesArsc = false,
        )
        val featureSplitBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.bundle",
            versionName = "4.0.0",
            versionCode = 400,
            splitName = "feature_scanner",
            dexCount = 1,
            includeResourcesArsc = false,
        )
        val apksFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "bundle_release.apks"),
            listOf(
                "splits/base-master.apk" to baseBytes,
                "splits/split_config.arm64_v8a.apk" to abiSplitBytes,
                "splits/feature_scanner.apk" to featureSplitBytes,
            ),
        )
        val uri = fakeSaf.registerFile(apksFile)

        val outcome = createEngine().importDocument(uri, SecurityLimits())
        assertTrue("Expected APKS success, got $outcome", outcome is AppResult.Success)
        val imported = (outcome as AppResult.Success).value

        assertEquals(ApkContainerType.APKS, imported.validationSummary.containerType)
        assertEquals("com.example.bundle", imported.validationSummary.packageName)
        assertEquals(400L, imported.validationSummary.versionCode)
        assertEquals(3, imported.validationSummary.dexCount) // 2 base + 1 feature split
        assertEquals(listOf("arm64-v8a"), imported.validationSummary.nativeAbis)
        assertEquals(3, imported.validationSummary.splits.size)

        val splitTypes = imported.validationSummary.splits.map { it.artifactType }.toSet()
        assertTrue(ProjectArtifactType.BASE_APK in splitTypes)
        assertTrue(ProjectArtifactType.CONFIG_SPLIT_APK in splitTypes)
        assertTrue(ProjectArtifactType.FEATURE_SPLIT_APK in splitTypes)

        // Verify persisted artifacts include source archive + 3 splits + metadata summary = 5
        val savedArtifacts = repository.observeProjectArtifacts(imported.project.id).first()
        assertEquals(5, savedArtifacts.size)

        // Missing base APK must fail cleanly
        val noBaseFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "no_base.apks"),
            listOf("split_config.arm64_v8a.apk" to abiSplitBytes),
        )
        val noBaseOutcome = createEngine().importDocument(fakeSaf.registerFile(noBaseFile), SecurityLimits())
        assertTrue(noBaseOutcome is AppResult.Failure)
        assertTrue((noBaseOutcome as AppResult.Failure).error.userMessage.contains("missing a required base APK", ignoreCase = true))

        // Conflicting package name across splits must fail cleanly
        val conflictingSplit = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.evil.other",
            versionName = "4.0.0",
            versionCode = 400,
            splitName = "config.arm64_v8a",
            dexCount = 0,
            includeResourcesArsc = false,
        )
        val conflictFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "conflict.apks"),
            listOf("base.apk" to baseBytes, "split_config.arm64_v8a.apk" to conflictingSplit),
        )
        val conflictOutcome = createEngine().importDocument(fakeSaf.registerFile(conflictFile), SecurityLimits())
        assertTrue(conflictOutcome is AppResult.Failure)
        assertTrue((conflictOutcome as AppResult.Failure).error.userMessage.contains("Conflicting package names", ignoreCase = true))
    }

    // Fixture 5: Valid supported XAPK fixture (with manifest.json + splits + safe path handling)
    @Test
    fun `fixture 05 - validates supported XAPK container and ignores untrusted paths in manifest json`() = runTest {
        val baseBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.xapkdemo",
            versionName = "5.1.0",
            versionCode = 510,
            minSdk = 24,
            targetSdk = 36,
            appLabel = "XAPK Demo",
            dexCount = 1,
        )
        val splitBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.xapkdemo",
            versionName = "5.1.0",
            versionCode = 510,
            splitName = "config.arm64_v8a",
            dexCount = 0,
            nativeAbis = listOf("arm64-v8a"),
            includeResourcesArsc = false,
        )
        val manifestJson = """
            {
              "xapk_version": 2,
              "package_name": "com.example.xapkdemo",
              "name": "XAPK Demo",
              "version_code": "510",
              "version_name": "5.1.0",
              "split_apks": [
                { "file": "com.example.xapkdemo.apk", "id": "base" },
                { "file": "config.arm64_v8a.apk", "id": "config.arm64_v8a" }
              ]
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val xapkFile = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "xapk_demo.xapk"),
            listOf(
                "manifest.json" to manifestJson,
                "com.example.xapkdemo.apk" to baseBytes,
                "config.arm64_v8a.apk" to splitBytes,
                "Android/obb/com.example.xapkdemo/main.510.com.example.xapkdemo.obb" to byteArrayOf(1, 2, 3, 4),
            ),
        )
        val outcome = createEngine().importDocument(fakeSaf.registerFile(xapkFile), SecurityLimits())
        assertTrue("Expected XAPK success, got $outcome", outcome is AppResult.Success)
        val imported = (outcome as AppResult.Success).value

        assertEquals(ApkContainerType.XAPK, imported.validationSummary.containerType)
        assertEquals(ValidationStatus.VALID_WITH_WARNINGS, imported.validationSummary.validationStatus)
        assertEquals("com.example.xapkdemo", imported.validationSummary.packageName)
        assertEquals(2, imported.validationSummary.splits.size)
        assertTrue(imported.validationSummary.warnings.any { it.code == "XAPK_OBB_NOT_UNPACKED" })
        // Verify all stored relative private paths are strictly sanitized under source/ splits/ metadata/
        assertTrue(imported.artifacts.all { !it.relativePrivatePath.contains("..") && !it.relativePrivatePath.startsWith("/") })
    }

    // Fixture 6: Corrupt ZIP
    @Test
    fun `fixture 06 - rejects corrupt ZIP cleanly without leaving temporary files`() = runTest {
        val corruptBytes = byteArrayOf(0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x7F, 0x7F, 0x7F, 0x00, 0x01)
        val file = File(fixtureDir, "corrupt.apk").apply { writeBytes(corruptBytes) }
        val outcome = createEngine().importDocument(fakeSaf.registerFile(file), SecurityLimits())

        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.InvalidInput)
        assertWorkspaceAndDbClean()
    }

    // Fixture 7: Empty file
    @Test
    fun `fixture 07 - rejects empty zero-byte file cleanly`() = runTest {
        val emptyFile = File(fixtureDir, "empty.apk").apply { writeBytes(ByteArray(0)) }
        val outcome = createEngine().importDocument(fakeSaf.registerFile(emptyFile), SecurityLimits())

        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.InvalidInput)
        assertWorkspaceAndDbClean()
    }

    // Fixture 8: Wrong extension & mismatched file signature
    @Test
    fun `fixture 08 - rejects unsupported extension and mismatched non-ZIP signature`() = runTest {
        val wrongExtFile = File(fixtureDir, "notes.txt").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes())
        }
        val extOutcome = createEngine().importDocument(fakeSaf.registerFile(wrongExtFile), SecurityLimits())
        assertTrue(extOutcome is AppResult.Failure)
        assertTrue((extOutcome as AppResult.Failure).error is AppError.UnsupportedFile)

        val fakeApkFile = File(fixtureDir, "not_really_an_apk.apk").apply {
            writeText("This is plain text pretending to be an APK")
        }
        val sigOutcome = createEngine().importDocument(fakeSaf.registerFile(fakeApkFile), SecurityLimits())
        assertTrue(sigOutcome is AppResult.Failure)
        assertTrue((sigOutcome as AppResult.Failure).error is AppError.InvalidInput)
        assertWorkspaceAndDbClean()
    }

    // Fixture 9: ZIP path traversal attempt
    @Test
    fun `fixture 09 - rejects ZIP path traversal entries before extracting anything`() = runTest {
        val manifest = ApkFixtureBuilder.buildBinaryManifest()
        val traversalApk = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "traversal.apk"),
            listOf(
                "AndroidManifest.xml" to manifest,
                "../../evil_escape.txt" to "pwned".toByteArray(),
            ),
        )
        val outcome = createEngine().importDocument(fakeSaf.registerFile(traversalApk), SecurityLimits())
        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.InvalidInput)
        assertTrue(outcome.error.userMessage.contains("traversal", ignoreCase = true))
        assertWorkspaceAndDbClean()
    }

    // Fixture 10: Excessive entry count
    @Test
    fun `fixture 10 - rejects archive exceeding configured maximum entry count`() = runTest {
        val manifest = ApkFixtureBuilder.buildBinaryManifest()
        val entries = mutableListOf("AndroidManifest.xml" to manifest)
        for (i in 1..25) {
            entries.add("assets/file_$i.txt" to "x".toByteArray())
        }
        val manyEntriesApk = ApkFixtureBuilder.writeZipFixture(File(fixtureDir, "many_entries.apk"), entries)
        val tightLimits = SecurityLimits(maxExtractedEntries = 10)

        val outcome = createEngine().importDocument(fakeSaf.registerFile(manyEntriesApk), tightLimits)
        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.ResourceLimitExceeded)
        assertWorkspaceAndDbClean()
    }

    // Fixture 11: Excessive decompressed size & high compression-ratio zip bomb
    @Test
    fun `fixture 11 - rejects excessive decompressed size and zip-bomb compression ratio`() = runTest {
        val manifest = ApkFixtureBuilder.buildBinaryManifest()
        val highlyCompressiblePayload = ByteArray(256 * 1024) { 0x41 } // 256 KB of 'A' compresses to ~300 bytes (>500:1 ratio)
        val bombApk = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "zip_bomb.apk"),
            listOf(
                "AndroidManifest.xml" to manifest,
                "assets/bomb.bin" to highlyCompressiblePayload,
            ),
            compressionLevel = Deflater.BEST_COMPRESSION,
        )

        // 11a: Rejects via total decompressed size limit
        val sizeCapOutcome = createEngine().importDocument(
            fakeSaf.registerFile(bombApk),
            SecurityLimits(maxTotalExtractedBytes = 64L * 1024L, maxCompressionRatio = 10_000.0),
        )
        assertTrue(sizeCapOutcome is AppResult.Failure)
        assertTrue((sizeCapOutcome as AppResult.Failure).error is AppError.ResourceLimitExceeded)

        // 11b: Rejects via compression ratio limit even when total byte budget is generous
        val ratioCapOutcome = createEngine().importDocument(
            fakeSaf.registerFile(bombApk),
            SecurityLimits(
                maxTotalExtractedBytes = 50L * 1024L * 1024L,
                maxCompressionRatio = 25.0,
                minCompressionRatioCheckBytes = 32L * 1024L,
            ),
        )
        assertTrue(ratioCapOutcome is AppResult.Failure)
        assertTrue((ratioCapOutcome as AppResult.Failure).error is AppError.ResourceLimitExceeded)
        assertWorkspaceAndDbClean()
    }

    // Fixture 12: Missing AndroidManifest.xml
    @Test
    fun `fixture 12 - rejects APK missing AndroidManifest xml`() = runTest {
        val noManifestApk = ApkFixtureBuilder.writeZipFixture(
            File(fixtureDir, "no_manifest.apk"),
            listOf("classes.dex" to ApkFixtureBuilder.validDexBytes()),
        )
        val outcome = createEngine().importDocument(fakeSaf.registerFile(noManifestApk), SecurityLimits())
        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.InvalidInput)
        assertTrue(outcome.error.userMessage.contains("AndroidManifest.xml", ignoreCase = true))
        assertWorkspaceAndDbClean()
    }

    // Fixture 13: Revoked URI permission
    @Test
    fun `fixture 13 - handles revoked SAF URI permission gracefully`() = runTest {
        val uri = fakeSaf.registerRevokedUri("content://com.android.externalstorage/revoked.apk")
        val outcome = createEngine().importDocument(uri, SecurityLimits())
        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.PermissionDenied)
        assertWorkspaceAndDbClean()
    }

    // Fixture 14: Low-storage failure
    @Test
    fun `fixture 14 - rejects import cleanly when available device storage is below safety buffer`() = runTest {
        simulatedFreeBytes = 1024L // Only 1 KB free
        val file = File(fixtureDir, "valid_low_disk.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes())
        }
        val outcome = createEngine().importDocument(fakeSaf.registerFile(file), SecurityLimits())
        assertTrue(outcome is AppResult.Failure)
        assertTrue((outcome as AppResult.Failure).error is AppError.StorageUnavailable)
        assertTrue(outcome.error.userMessage.contains("storage", ignoreCase = true))
        assertWorkspaceAndDbClean()
    }

    // Extra reliability test: Cancellation cleans up temporary staging files and commits zero rows
    @Test
    fun `cancellation mid-import removes all temporary staging files and writes zero DB records`() = runTest {
        val file = File(fixtureDir, "cancel_me.apk").apply {
            writeBytes(ApkFixtureBuilder.buildValidApkBytes())
        }
        val uri = fakeSaf.registerFile(file, slowChunkDelayMs = 40L)
        val engine = ApkImportEngine(
            safSourceAccess = fakeSaf,
            storageManager = storageManager,
            storageCapacityProvider = StorageCapacityProvider { simulatedFreeBytes },
            projectRepository = repository,
            logger = logger,
            dispatchers = object : DispatcherProvider {
                override val main: CoroutineDispatcher = Dispatchers.Default
                override val io: CoroutineDispatcher = Dispatchers.IO
                override val default: CoroutineDispatcher = Dispatchers.Default
            },
        )

        var sawCancellation = false
        val job = async {
            try {
                engine.importDocument(uri, SecurityLimits())
            } catch (_: CancellationException) {
                sawCancellation = true
                null
            }
        }
        delay(20L)
        job.cancel()
        job.join()

        assertTrue(sawCancellation || job.isCancelled)
        assertWorkspaceAndDbClean()
    }

    // Extra test: Unusual APK without resources.arsc or DEX succeeds with clear warnings
    @Test
    fun `unusual APK missing optional resources arsc and DEX imports with non-fatal warnings`() = runTest {
        val unusualBytes = ApkFixtureBuilder.buildValidApkBytes(
            packageName = "com.example.resourceonly",
            versionName = "0.9",
            versionCode = 9,
            appLabel = "Unusual Pack",
            dexCount = 0,
            includeResourcesArsc = false,
        )
        val file = File(fixtureDir, "unusual.apk").apply { writeBytes(unusualBytes) }
        val outcome = createEngine().importDocument(fakeSaf.registerFile(file, persistable = false), SecurityLimits())

        assertTrue(outcome is AppResult.Success)
        val imported = (outcome as AppResult.Success).value
        assertEquals(ValidationStatus.VALID_WITH_WARNINGS, imported.validationSummary.validationStatus)
        assertEquals(StorageOutcome.COPIED_ONLY, imported.storageOutcome)
        assertTrue(imported.validationSummary.warnings.any { it.code == "MISSING_DEX_FILE" })
        assertTrue(imported.validationSummary.warnings.any { it.code == "MISSING_RESOURCES_ARSC" })
        assertNotNull(imported.project.warningsSummary)
    }

    private suspend fun assertWorkspaceAndDbClean() {
        assertEquals(0, repository.observeProjectCount().first())
        val leftoverDirs = storageManager.workspacesRoot.listFiles().orEmpty()
        assertFalse(
            "Expected zero leftover workspace folders, found ${leftoverDirs.map { it.name }}",
            leftoverDirs.isNotEmpty(),
        )
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256")
            .digest(bytes)
            .joinToString("") { "%02x".format(Locale.US, it.toInt() and 0xFF) }

    private class FakeSafSourceAccess : SafSourceAccess {
        private data class Entry(
            val file: File?,
            val persistable: Boolean,
            val revoked: Boolean,
            val slowChunkDelayMs: Long,
        )

        private val entries = HashMap<String, Entry>()

        fun registerFile(
            file: File,
            persistable: Boolean = true,
            slowChunkDelayMs: Long = 0L,
        ): String {
            val uri = "content://fake.saf/${file.name}_${entries.size}"
            entries[uri] = Entry(file = file, persistable = persistable, revoked = false, slowChunkDelayMs = slowChunkDelayMs)
            return uri
        }

        fun registerRevokedUri(uri: String): String {
            entries[uri] = Entry(file = null, persistable = false, revoked = true, slowChunkDelayMs = 0L)
            return uri
        }

        override fun inspectAndAcquireReadPermission(uriString: String): AppResult<SourceDocumentMetadata> {
            val entry = entries[uriString]
                ?: return AppResult.Failure(AppError.StorageUnavailable("Document missing"))
            if (entry.revoked) {
                return AppResult.Failure(
                    AppError.PermissionDenied("Read permission for the selected file was revoked."),
                )
            }
            val f = entry.file!!
            return AppResult.Success(
                SourceDocumentMetadata(
                    uriString = uriString,
                    displayName = f.name,
                    reportedByteSize = f.length(),
                    mimeType = "application/vnd.android.package-archive",
                    persistablePermissionGranted = entry.persistable,
                ),
            )
        }

        override fun openInputStream(uriString: String): AppResult<InputStream> {
            val entry = entries[uriString]
                ?: return AppResult.Failure(AppError.StorageUnavailable("Document missing"))
            if (entry.revoked) {
                return AppResult.Failure(AppError.PermissionDenied("Permission revoked."))
            }
            val raw = FileInputStream(entry.file!!)
            if (entry.slowChunkDelayMs <= 0L) {
                return AppResult.Success(raw)
            }
            val slowed = object : InputStream() {
                override fun read(): Int {
                    Thread.sleep(entry.slowChunkDelayMs)
                    return raw.read()
                }

                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    Thread.sleep(entry.slowChunkDelayMs)
                    return raw.read(b, off, minOf(len, 128))
                }

                override fun close() = raw.close()
            }
            return AppResult.Success(slowed)
        }
    }
}
