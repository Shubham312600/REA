package com.example.data.database

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.SessionType
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ApkInspectorDatabaseTest {

    private lateinit var database: ApkInspectorDatabase
    private lateinit var projectDao: ProjectDao
    private lateinit var analysisJobDao: AnalysisJobDao
    private lateinit var activityEventDao: ActivityEventDao

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        database = Room.inMemoryDatabaseBuilder(context, ApkInspectorDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        projectDao = database.projectDao()
        analysisJobDao = database.analysisJobDao()
        activityEventDao = database.activityEventDao()
    }

    @After
    fun tearDown() {
        database.close()
    }

    @Test
    fun `inserts, renames, observes sessions, and cascades delete cleanly`() = runTest {
        val project = ProjectEntity(
            id = "proj_001",
            name = "Sample Workspace",
            packageNameHint = "com.example.sample",
            versionName = "2.4.1",
            analysisStatus = ProjectAnalysisStatus.INDEXED.name,
            fileDisplayName = "sample.apk",
            fileByteSize = 12_345_678L,
            fileMimeType = "application/vnd.android.package-archive",
            fileSha256Hex = null,
            sourceUriReference = "saf://readonly",
            importedAtEpochMs = 1_700_000_000_000L,
            workspaceRelativePath = "proj_001",
            createdAtEpochMs = 1_700_000_000_000L,
            lastOpenedAtEpochMs = 1_700_000_000_000L,
        )
        projectDao.upsertProject(project)
        projectDao.renameProject("proj_001", "Renamed Workspace", 1_700_000_005_000L)

        val loaded = projectDao.getProjectById("proj_001")?.toDomain()
        assertEquals("Renamed Workspace", loaded?.name)
        assertEquals("2.4.1", loaded?.versionName)
        assertEquals(ProjectAnalysisStatus.INDEXED, loaded?.analysisStatus)

        val job = AnalysisJobEntity(
            jobId = "job_001",
            projectId = "proj_001",
            sessionType = SessionType.STATIC_ANALYSIS.name,
            jobType = "METADATA_INDEX",
            stateCode = "QUEUED",
            progressPercent = 0,
            stageLabel = "Pending",
            errorDiagnosticId = null,
            errorMessage = null,
            createdAtEpochMs = 1_700_000_000_000L,
            updatedAtEpochMs = 1_700_000_000_000L,
        )
        analysisJobDao.upsertJob(job)

        assertEquals(1, projectDao.observeProjectCount().first())
        assertEquals(1, analysisJobDao.observeAllJobs().first().size)
        assertEquals(1, analysisJobDao.observeJobsForProject("proj_001").first().size)

        projectDao.deleteProjectById("proj_001")

        assertNull(projectDao.getProjectById("proj_001"))
        assertEquals(0, projectDao.observeProjectCount().first())
        assertEquals(0, analysisJobDao.observeJobsForProject("proj_001").first().size)
    }

    @Test
    fun `records and clears real application activity events`() = runTest {
        activityEventDao.insertEvent(
            ActivityEventEntity(
                actionTitle = "Theme Updated",
                detail = "Switched to Light mode.",
                timestampEpochMs = 1_700_000_000_000L,
            ),
        )
        assertEquals(1, activityEventDao.observeRecentActivity(10).first().size)

        activityEventDao.clearAllEvents()
        assertEquals(0, activityEventDao.observeRecentActivity(10).first().size)
    }

    @Test
    fun `persists project artifacts and cascades delete when project is removed`() = runTest {
        val artifactDao = database.projectArtifactDao()
        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_art_001",
                name = "Split Bundle",
                packageNameHint = "com.example.split",
                versionName = "1.0",
                versionCode = 10L,
                fileDisplayName = "bundle.apks",
                fileByteSize = 512_000L,
                fileMimeType = "application/octet-stream",
                fileSha256Hex = "abc123",
                sourceUriReference = "content://fake/bundle.apks",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_art_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )
        artifactDao.insertArtifacts(
            listOf(
                ProjectArtifactEntity(
                    artifactId = "art_1",
                    projectId = "proj_art_001",
                    artifactType = "BASE_APK",
                    relativePrivatePath = "splits/split_000_base.apk",
                    sha256Hex = "deadbeef",
                    byteSize = 250_000L,
                    splitIdentifier = "base",
                ),
            ),
        )
        assertEquals(1, artifactDao.observeArtifactsForProject("proj_art_001").first().size)

        projectDao.deleteProjectById("proj_art_001")
        assertEquals(0, artifactDao.observeArtifactsForProject("proj_art_001").first().size)
    }

    @Test
    fun `persists extraction reports and extracted artifacts and cascades delete cleanly`() = runTest {
        val reportDao = database.extractionReportDao()
        val extractedDao = database.extractedArtifactDao()

        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_ext_001",
                name = "Extract Test App",
                packageNameHint = "com.example.extract",
                versionName = "1.0",
                versionCode = 1L,
                fileDisplayName = "extract.apk",
                fileByteSize = 100_000L,
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "112233",
                sourceUriReference = "content://fake/extract.apk",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_ext_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )

        reportDao.upsertReport(
            ExtractionReportEntity(
                reportId = "rep_001",
                projectId = "proj_ext_001",
                extractionVersion = 1,
                status = "COMPLETED",
                manifestDecodeStatus = "DECODED",
                dexCount = 2,
                dexTotalBytes = 4096L,
                resourceCount = 5,
                resourceTotalBytes = 8192L,
                assetCount = 1,
                assetTotalBytes = 512L,
                nativeLibCount = 1,
                nativeLibTotalBytes = 1024L,
                nativeAbisCsv = "arm64-v8a",
                unknownNativeAbisCsv = "",
                otherEntryCount = 1,
                unknownEntryCount = 0,
                totalExtractedArtifacts = 11,
                totalExtractedBytes = 14_336L,
                warningsJson = "[]",
                manifestSummaryJsonPath = "extracted/v1/manifest/decoded_manifest.json",
                reportJsonPath = "extracted/v1/extraction_report.json",
                errorDiagnosticId = null,
                errorMessage = null,
                durationMs = 42L,
                startedAtEpochMs = 1_700_000_010_000L,
                completedAtEpochMs = 1_700_000_010_042L,
            ),
        )

        extractedDao.insertArtifacts(
            listOf(
                ExtractedArtifactEntity(
                    artifactId = "ext_dex_1",
                    projectId = "proj_ext_001",
                    extractionVersion = 1,
                    category = "DEX",
                    subcategory = "dex_primary",
                    originalEntryPath = "classes.dex",
                    safeRelativeOutputPath = "extracted/v1/dex/classes.dex",
                    byteSize = 2048L,
                    sha256Hex = "aabbcc",
                    extractionStatus = "EXTRACTED",
                    decoderStatus = "DEX_MAGIC_VERIFIED",
                    warningsJson = "[]",
                    createdAtEpochMs = 1_700_000_010_010L,
                ),
            ),
        )

        assertEquals(1, reportDao.observeLatestReport("proj_ext_001").first()?.extractionVersion)
        assertEquals(1, extractedDao.observeArtifactsForVersion("proj_ext_001", 1).first().size)

        projectDao.deleteProjectById("proj_ext_001")
        assertNull(reportDao.observeLatestReport("proj_ext_001").first())
        assertEquals(0, extractedDao.observeArtifactsForVersion("proj_ext_001", 1).first().size)
    }

    @Test
    fun `persists Room v5 decompiler jobs, dex units, classes, resources, and mappings and cascades delete cleanly`() = runTest {
        val decompilerDao = database.decompilerDao()
        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_dec_001",
                name = "Decompiler Test App",
                packageNameHint = "com.example.decomp",
                versionName = "1.0",
                versionCode = 1L,
                fileDisplayName = "decomp.apk",
                fileByteSize = 64_000L,
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "aabbcc",
                sourceUriReference = "content://fake/decomp.apk",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_dec_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )

        decompilerDao.upsertJob(
            DecompilationJobEntity(
                jobId = "djob_001",
                projectId = "proj_dec_001",
                extractionVersion = 1,
                cacheKey = "cache_key_v5",
                providerId = "builtin_pure_kotlin_dex",
                providerVersion = "1.0.0",
                status = "COMPLETED",
                allClassesSucceeded = true,
                totalDexCount = 1,
                totalClassCount = 1,
                decompiledClassCount = 1,
                failedClassCount = 0,
                totalMethodCount = 1,
                decodedResourceCount = 1,
                unsupportedResourceCount = 0,
                activeMappingId = null,
                activeMappingName = null,
                outputRelativeRoot = "decompiled/cache_key_v5",
                elapsedMs = 15L,
                diagnosticsJson = "[]",
                startedAtEpochMs = 1_700_000_020_000L,
                completedAtEpochMs = 1_700_000_020_015L,
            ),
        )
        decompilerDao.insertDexUnits(
            listOf(
                DecompiledDexUnitEntity(
                    unitId = "djob_001_dex_0",
                    jobId = "djob_001",
                    projectId = "proj_dec_001",
                    dexFileName = "classes.dex",
                    dexVersion = "035",
                    sha256Hex = "deadbeef",
                    byteSize = 1024L,
                    classCount = 1,
                    methodCount = 1,
                    decompiledClassCount = 1,
                    failedClassCount = 0,
                    status = "COMPLETED",
                    warningCount = 0,
                ),
            ),
        )
        decompilerDao.insertClasses(
            listOf(
                DecompiledClassEntity(
                    stableId = "djob_001_cls_0",
                    jobId = "djob_001",
                    projectId = "proj_dec_001",
                    dexFileName = "classes.dex",
                    descriptor = "Lcom/example/decomp/Main;",
                    displayName = "com.example.decomp.Main",
                    mappedDisplayName = null,
                    packageName = "com.example.decomp",
                    accessFlags = 1,
                    accessSummary = "public",
                    superClassDescriptor = "Ljava/lang/Object;",
                    interfacesJson = "[]",
                    sourceFileName = "Main.java",
                    isObfuscatedHeuristic = false,
                    hasLineNumbers = true,
                    isPartialOrApproximate = false,
                    methodCount = 1,
                    fieldCount = 0,
                    javaRelativePath = "decompiled/cache_key_v5/java/classes.dex/com/example/decomp/Main.java",
                    smaliRelativePath = "decompiled/cache_key_v5/smali/classes.dex/com/example/decomp/Main.smali",
                    fieldsJson = "[]",
                    methodsJson = "[]",
                    diagnosticsJson = "[]",
                ),
            ),
        )
        decompilerDao.insertResources(
            listOf(
                DecodedResourceEntity(
                    entryId = "djob_001_res_0",
                    jobId = "djob_001",
                    projectId = "proj_dec_001",
                    resourceIdHex = "0x7f010000",
                    packageName = "com.example.decomp",
                    typeName = "string",
                    entryName = "app_name",
                    resourceCategory = "STRING",
                    configQualifier = "default",
                    valuePreview = "Decomp",
                    rawValueType = "TYPE_STRING",
                    isUnknownOrUnsupported = false,
                    decodedXmlRelativePath = null,
                    sourceRelativePath = "extracted/v1/resources/resources.arsc",
                    warningsJson = "[]",
                ),
            ),
        )
        decompilerDao.upsertMappingFile(
            MappingFileEntity(
                mappingId = "map_001",
                projectId = "proj_dec_001",
                displayName = "mapping.txt",
                sha256Hex = "123456",
                byteSize = 128L,
                relativePrivatePath = "mappings/123456.txt",
                classMappingCount = 1,
                memberMappingCount = 2,
                isActive = false,
                importedAtEpochMs = 1_700_000_021_000L,
            ),
        )

        assertEquals("djob_001", decompilerDao.observeLatestJob("proj_dec_001").first()?.jobId)
        assertEquals(1, decompilerDao.observeDexUnitsForJob("djob_001").first().size)
        assertEquals(1, decompilerDao.observeClassesForJob("djob_001").first().size)
        assertEquals(1, decompilerDao.observeResourcesForJob("djob_001").first().size)
        assertEquals(1, decompilerDao.observeMappingFiles("proj_dec_001").first().size)

        projectDao.deleteProjectById("proj_dec_001")
        assertNull(decompilerDao.observeLatestJob("proj_dec_001").first())
        assertEquals(0, decompilerDao.observeDexUnitsForJob("djob_001").first().size)
        assertEquals(0, decompilerDao.observeClassesForJob("djob_001").first().size)
        assertEquals(0, decompilerDao.observeResourcesForJob("djob_001").first().size)
        assertEquals(0, decompilerDao.observeMappingFiles("proj_dec_001").first().size)
    }
}
