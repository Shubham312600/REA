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

    @Test
    fun `persists Room v6 search index, bookmarks, recents, state and cascades delete cleanly`() = runTest {
        val explorerDao = database.explorerDao()
        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_exp_001",
                name = "Explorer Test App",
                packageNameHint = "com.example.explorer",
                versionName = "1.5",
                versionCode = 6L,
                fileDisplayName = "explorer.apk",
                fileByteSize = 64_000L,
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "eef123",
                sourceUriReference = "content://fake/explorer.apk",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_exp_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )

        explorerDao.upsertSearchIndexMeta(
            SearchIndexMetaEntity(
                projectId = "proj_exp_001",
                indexFingerprint = "fp_1",
                schemaVersion = 1,
                extractionVersion = 1,
                decompilationJobId = "djob_1",
                decompilationCacheKey = "ck_1",
                providerId = "builtin_pure_kotlin_dex",
                providerVersion = "1.0.0",
                totalEntries = 1,
                buildDurationMs = 12L,
                builtAtEpochMs = 1_700_000_030_000L,
            ),
        )
        explorerDao.insertSearchIndexEntries(
            listOf(
                SearchIndexEntryEntity(
                    projectId = "proj_exp_001",
                    scope = "CLASS_PACKAGE",
                    documentId = "class:c1",
                    documentKind = "CLASS",
                    targetFormat = "JAVA_LIKE_RECONSTRUCTED",
                    classOrFileLabel = "com.example.explorer.MainActivity",
                    packageName = "com.example.explorer",
                    contextLabel = "public",
                    dexOrigin = "classes.dex",
                    visibility = "PUBLIC",
                    symbolId = null,
                    lineNumber = null,
                    locationLabel = "classes.dex",
                    locationResolvable = false,
                    searchableText = "com.example.explorer.MainActivity",
                    searchableLower = "com.example.explorer.mainactivity",
                    snippet = "public class com.example.explorer.MainActivity",
                ),
            ),
        )
        explorerDao.upsertBookmark(
            ExplorerBookmarkEntity(
                bookmarkId = "bm_1",
                projectId = "proj_exp_001",
                targetType = "CLASS",
                documentId = "class:c1",
                symbolId = null,
                title = "MainActivity",
                subtitle = "com.example.explorer.MainActivity",
                dexOrigin = "classes.dex",
                format = "JAVA_LIKE_RECONSTRUCTED",
                lineNumber = null,
                createdAtEpochMs = 1_700_000_030_100L,
            ),
        )
        explorerDao.upsertRecentItem(
            ExplorerRecentItemEntity(
                entryId = "rec_1",
                projectId = "proj_exp_001",
                entryType = "FILE",
                documentId = "class:c1",
                symbolId = null,
                title = "MainActivity",
                subtitle = "com.example.explorer.MainActivity",
                dexOrigin = "classes.dex",
                format = "JAVA_LIKE_RECONSTRUCTED",
                lineNumber = null,
                visitedAtEpochMs = 1_700_000_030_200L,
            ),
        )
        explorerDao.upsertRecentSearch(
            RecentSearchEntity(
                searchId = "srch_1",
                projectId = "proj_exp_001",
                queryText = "MainActivity",
                scopesCsv = "CLASS_PACKAGE",
                matchMode = "SUBSTRING",
                caseSensitive = false,
                resultCount = 1,
                executedAtEpochMs = 1_700_000_030_300L,
            ),
        )
        explorerDao.upsertProjectState(
            ExplorerProjectStateEntity(
                projectId = "proj_exp_001",
                lastDocumentId = "class:c1",
                lastFormat = "SMALI",
                lastSymbolId = "m1",
                expandedPackagesJson = "[\"pkg:com\",\"pkg:com.example\"]",
                fontSizeSp = 14,
                wordWrap = true,
                showLineNumbers = true,
                showDetailsPanel = false,
                updatedAtEpochMs = 1_700_000_030_400L,
            ),
        )

        assertEquals(1, explorerDao.getSearchIndexMeta("proj_exp_001")?.totalEntries)
        assertEquals(
            1,
            explorerDao.queryIndexByLike("proj_exp_001", listOf("CLASS_PACKAGE"), null, "%mainactivity%", 10, 0).size,
        )
        assertEquals(1, explorerDao.observeBookmarks("proj_exp_001").first().size)
        assertEquals(1, explorerDao.observeRecentItems("proj_exp_001", 10).first().size)
        assertEquals(1, explorerDao.observeRecentSearches("proj_exp_001", 10).first().size)
        assertEquals(14, explorerDao.getProjectState("proj_exp_001")?.fontSizeSp)

        // Verify cascade deletion removes all Explorer rows for project
        projectDao.deleteProjectById("proj_exp_001")
        assertNull(explorerDao.getSearchIndexMeta("proj_exp_001"))
        assertEquals(0, explorerDao.scanIndexSlice("proj_exp_001", listOf("CLASS_PACKAGE"), null, 10, 0).size)
        assertEquals(0, explorerDao.observeBookmarks("proj_exp_001").first().size)
        assertEquals(0, explorerDao.observeRecentItems("proj_exp_001", 10).first().size)
        assertEquals(0, explorerDao.observeRecentSearches("proj_exp_001", 10).first().size)
        assertNull(explorerDao.getProjectState("proj_exp_001"))
    }

    @Test
    fun `migration 5 to 6 creates all explorer and search tables preserving v5 data`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dbName = "migration_v5_to_v6_test_${System.nanoTime()}.db"
        val dbFile = context.getDatabasePath(dbName)
        try {
            val helper = androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory().create(
                androidx.sqlite.db.SupportSQLiteOpenHelper.Configuration.builder(context)
                    .name(dbName)
                    .callback(object : androidx.sqlite.db.SupportSQLiteOpenHelper.Callback(5) {
                        override fun onCreate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                            db.execSQL(
                                """
                                CREATE TABLE IF NOT EXISTS projects (
                                    id TEXT NOT NULL PRIMARY KEY,
                                    name TEXT NOT NULL,
                                    package_name_hint TEXT,
                                    version_name TEXT,
                                    version_code INTEGER,
                                    analysis_status TEXT NOT NULL,
                                    file_display_name TEXT NOT NULL,
                                    file_byte_size INTEGER NOT NULL,
                                    file_mime_type TEXT NOT NULL,
                                    file_sha256_hex TEXT,
                                    source_uri_reference TEXT NOT NULL,
                                    imported_at_epoch_ms INTEGER NOT NULL,
                                    workspace_relative_path TEXT NOT NULL,
                                    is_split_bundle INTEGER NOT NULL,
                                    split_count INTEGER NOT NULL,
                                    validation_status TEXT NOT NULL,
                                    validation_warnings_json TEXT NOT NULL,
                                    latest_extraction_version INTEGER NOT NULL,
                                    latest_extraction_status TEXT,
                                    manifest_decode_status TEXT,
                                    created_at_epoch_ms INTEGER NOT NULL,
                                    last_opened_at_epoch_ms INTEGER NOT NULL
                                )
                                """.trimIndent(),
                            )
                            db.execSQL(
                                """
                                INSERT INTO projects (
                                    id, name, package_name_hint, version_name, version_code, analysis_status,
                                    file_display_name, file_byte_size, file_mime_type, file_sha256_hex,
                                    source_uri_reference, imported_at_epoch_ms, workspace_relative_path,
                                    is_split_bundle, split_count, validation_status, validation_warnings_json,
                                    latest_extraction_version, latest_extraction_status, manifest_decode_status,
                                    created_at_epoch_ms, last_opened_at_epoch_ms
                                ) VALUES (
                                    'mig_proj_1', 'Migrated App', 'com.mig', '1.0', 1, 'EXTRACTED',
                                    'mig.apk', 1000, 'application/vnd.android.package-archive', 'abcd',
                                    'content://mig', 1000, 'workspaces/mig_proj_1',
                                    0, 1, 'VALID', '[]', 1, 'COMPLETED', 'DECODED', 1000, 1000
                                )
                                """.trimIndent(),
                            )
                        }

                        override fun onUpgrade(db: androidx.sqlite.db.SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                    })
                    .build(),
            )
            val writableDb = helper.writableDatabase
            ApkInspectorDatabase.MIGRATION_5_6.migrate(writableDb)

            // Verify existing v5 project survives & all 6 new tables accept reads/writes
            val cursor = writableDb.query("SELECT name FROM projects WHERE id = 'mig_proj_1'")
            assertEquals(true, cursor.moveToFirst())
            assertEquals("Migrated App", cursor.getString(0))
            cursor.close()

            val tablesCursor = writableDb.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('search_index_meta','search_index_entries','explorer_bookmarks','explorer_recent_items','recent_searches','explorer_project_state')",
            )
            assertEquals(6, tablesCursor.count)
            tablesCursor.close()
            writableDb.close()
            helper.close()
        } finally {
            dbFile.delete()
        }
    }

    @Test
    fun `persists Room v7 preview session preferences and cascades delete cleanly`() = runTest {
        val previewDao = database.previewDao()
        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_prev_001",
                name = "Preview Test App",
                packageNameHint = "com.example.preview",
                versionName = "1.6",
                versionCode = 7L,
                fileDisplayName = "preview.apk",
                fileByteSize = 48_000L,
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "cafe1234",
                sourceUriReference = "content://fake/preview.apk",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_prev_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )

        val prefs = com.example.preview.PreviewSessionPreferences(
            projectId = com.example.core.model.ProjectId("proj_prev_001"),
            deviceProfile = com.example.preview.DevicePreviewProfile(
                sizeCategory = com.example.preview.PreviewSizeCategory.EXPANDED,
                orientation = com.example.preview.PreviewOrientation.LANDSCAPE,
                densityBucket = com.example.preview.PreviewDensityBucket.XXHDPI,
                apiLevelProfile = com.example.preview.PreviewApiProfile.API_35,
                localeTag = "fr",
                viewportWidthDp = 1024,
                viewportHeightDp = 720,
            ),
            lastScreenId = "screen_act_MainActivity",
            lastLayoutPath = "extracted/v1/res/layout/activity_main.xml",
            zoomScale = 1.25f,
            showHierarchyBounds = false,
            diagnosticsSummary = listOf("UNSUPPORTED_WIDGET: WebView"),
            updatedAtEpochMs = 1_700_000_050_000L,
        )
        previewDao.upsertSession(PreviewSessionEntity.fromDomain(prefs))

        val loaded = previewDao.observeSession("proj_prev_001").first()?.toDomain()
        assertEquals("fr", loaded?.deviceProfile?.localeTag)
        assertEquals(com.example.preview.PreviewDensityBucket.XXHDPI, loaded?.deviceProfile?.densityBucket)
        assertEquals(com.example.preview.PreviewOrientation.LANDSCAPE, loaded?.deviceProfile?.orientation)
        assertEquals("screen_act_MainActivity", loaded?.lastScreenId)
        assertEquals(1.25f, loaded?.zoomScale)
        assertEquals(false, loaded?.showHierarchyBounds)

        projectDao.deleteProjectById("proj_prev_001")
        assertNull(previewDao.getSession("proj_prev_001"))
    }

    @Test
    fun `migration 6 to 7 creates preview_sessions table preserving existing projects`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dbName = "migration_v6_to_v7_test_${System.nanoTime()}.db"
        val dbFile = context.getDatabasePath(dbName)
        try {
            val helper = androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory().create(
                androidx.sqlite.db.SupportSQLiteOpenHelper.Configuration.builder(context)
                    .name(dbName)
                    .callback(object : androidx.sqlite.db.SupportSQLiteOpenHelper.Callback(6) {
                        override fun onCreate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                            db.execSQL(
                                """
                                CREATE TABLE IF NOT EXISTS projects (
                                    id TEXT NOT NULL PRIMARY KEY,
                                    name TEXT NOT NULL,
                                    package_name_hint TEXT,
                                    version_name TEXT,
                                    version_code INTEGER,
                                    analysis_status TEXT NOT NULL,
                                    file_display_name TEXT NOT NULL,
                                    file_byte_size INTEGER NOT NULL,
                                    file_mime_type TEXT NOT NULL,
                                    file_sha256_hex TEXT,
                                    source_uri_reference TEXT NOT NULL,
                                    imported_at_epoch_ms INTEGER NOT NULL,
                                    workspace_relative_path TEXT NOT NULL,
                                    is_split_bundle INTEGER NOT NULL,
                                    split_count INTEGER NOT NULL,
                                    validation_status TEXT NOT NULL,
                                    validation_warnings_json TEXT NOT NULL,
                                    latest_extraction_version INTEGER NOT NULL,
                                    latest_extraction_status TEXT,
                                    manifest_decode_status TEXT,
                                    created_at_epoch_ms INTEGER NOT NULL,
                                    last_opened_at_epoch_ms INTEGER NOT NULL
                                )
                                """.trimIndent(),
                            )
                            db.execSQL(
                                """
                                INSERT INTO projects (
                                    id, name, package_name_hint, version_name, version_code, analysis_status,
                                    file_display_name, file_byte_size, file_mime_type, file_sha256_hex,
                                    source_uri_reference, imported_at_epoch_ms, workspace_relative_path,
                                    is_split_bundle, split_count, validation_status, validation_warnings_json,
                                    latest_extraction_version, latest_extraction_status, manifest_decode_status,
                                    created_at_epoch_ms, last_opened_at_epoch_ms
                                ) VALUES (
                                    'mig_v6_proj_1', 'Migrated V6 App', 'com.mig.v6', '1.5', 6, 'EXTRACTED',
                                    'mig6.apk', 1200, 'application/vnd.android.package-archive', 'abcd',
                                    'content://mig6', 1000, 'workspaces/mig_v6_proj_1',
                                    0, 1, 'VALID', '[]', 1, 'COMPLETED', 'DECODED', 1000, 1000
                                )
                                """.trimIndent(),
                            )
                        }

                        override fun onUpgrade(db: androidx.sqlite.db.SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                    })
                    .build(),
            )
            val writableDb = helper.writableDatabase
            ApkInspectorDatabase.MIGRATION_6_7.migrate(writableDb)

            val cursor = writableDb.query("SELECT name FROM projects WHERE id = 'mig_v6_proj_1'")
            assertEquals(true, cursor.moveToFirst())
            assertEquals("Migrated V6 App", cursor.getString(0))
            cursor.close()

            val tableCursor = writableDb.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='preview_sessions'",
            )
            assertEquals(1, tableCursor.count)
            tableCursor.close()
            writableDb.close()
            helper.close()
        } finally {
            dbFile.delete()
        }
    }

    @Test
    fun `persists Room v8 actual preview session and screenshots and cascades delete cleanly`() = runTest {
        val actualDao = database.actualPreviewDao()
        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_act_001",
                name = "Actual Preview App",
                packageNameHint = "com.example.actual",
                versionName = "1.7",
                versionCode = 8L,
                fileDisplayName = "actual.apk",
                fileByteSize = 96_000L,
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "beef1234",
                sourceUriReference = "content://fake/actual.apk",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_act_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )

        val session = com.example.actualpreview.ActualPreviewSessionRecord(
            projectId = com.example.core.model.ProjectId("proj_act_001"),
            strategyType = com.example.actualpreview.ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH,
            state = com.example.actualpreview.ActualSessionLifecycleState.READY,
            targetPackageName = "com.example.actual",
            isTargetInstalled = true,
            installedVersionCode = 8L,
            signingSha256 = "AA:BB:CC:DD",
            lastFailureReason = null,
            lastInstallRequestedAtEpochMs = 1_700_000_060_000L,
            lastLaunchRequestedAtEpochMs = null,
            lastObservedAtEpochMs = 1_700_000_061_000L,
            updatedAtEpochMs = 1_700_000_061_000L,
        )
        actualDao.upsertSession(ActualPreviewSessionEntity.fromDomain(session))

        val shot = com.example.actualpreview.ActualPreviewScreenshotRecord(
            screenshotId = "shot_001",
            projectId = com.example.core.model.ProjectId("proj_act_001"),
            sessionStateAtCapture = "READY",
            source = com.example.actualpreview.ScreenshotSource.PHOTO_PICKER,
            relativePrivatePath = "actual_preview/screenshots/shot_001.png",
            widthPx = 1080,
            heightPx = 1920,
            byteSize = 42_000L,
            capturedAtEpochMs = 1_700_000_062_000L,
        )
        actualDao.insertScreenshot(ActualPreviewScreenshotEntity.fromDomain(shot))

        val loadedSession = actualDao.observeSession("proj_act_001").first()?.toDomain()
        assertEquals(com.example.actualpreview.ActualSessionLifecycleState.READY, loadedSession?.state)
        assertEquals("com.example.actual", loadedSession?.targetPackageName)
        assertEquals("AA:BB:CC:DD", loadedSession?.signingSha256)

        val loadedShots = actualDao.observeScreenshots("proj_act_001").first().map { it.toDomain() }
        assertEquals(1, loadedShots.size)
        assertEquals(com.example.actualpreview.ScreenshotSource.PHOTO_PICKER, loadedShots.first().source)
        assertEquals(1080, loadedShots.first().widthPx)

        projectDao.deleteProjectById("proj_act_001")
        assertNull(actualDao.getSession("proj_act_001"))
        assertEquals(0, actualDao.observeScreenshots("proj_act_001").first().size)
    }

    @Test
    fun `migration 7 to 8 creates actual preview tables preserving v7 data`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dbName = "migration_v7_to_v8_test_${System.nanoTime()}.db"
        val dbFile = context.getDatabasePath(dbName)
        try {
            val helper = androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory().create(
                androidx.sqlite.db.SupportSQLiteOpenHelper.Configuration.builder(context)
                    .name(dbName)
                    .callback(object : androidx.sqlite.db.SupportSQLiteOpenHelper.Callback(7) {
                        override fun onCreate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                            db.execSQL(
                                """
                                CREATE TABLE IF NOT EXISTS projects (
                                    id TEXT NOT NULL PRIMARY KEY,
                                    name TEXT NOT NULL,
                                    package_name_hint TEXT,
                                    version_name TEXT,
                                    version_code INTEGER,
                                    analysis_status TEXT NOT NULL,
                                    file_display_name TEXT NOT NULL,
                                    file_byte_size INTEGER NOT NULL,
                                    file_mime_type TEXT NOT NULL,
                                    file_sha256_hex TEXT,
                                    source_uri_reference TEXT NOT NULL,
                                    imported_at_epoch_ms INTEGER NOT NULL,
                                    workspace_relative_path TEXT NOT NULL,
                                    is_split_bundle INTEGER NOT NULL,
                                    split_count INTEGER NOT NULL,
                                    validation_status TEXT NOT NULL,
                                    validation_warnings_json TEXT NOT NULL,
                                    latest_extraction_version INTEGER NOT NULL,
                                    latest_extraction_status TEXT,
                                    manifest_decode_status TEXT,
                                    created_at_epoch_ms INTEGER NOT NULL,
                                    last_opened_at_epoch_ms INTEGER NOT NULL
                                )
                                """.trimIndent(),
                            )
                            db.execSQL(
                                """
                                INSERT INTO projects (
                                    id, name, package_name_hint, version_name, version_code, analysis_status,
                                    file_display_name, file_byte_size, file_mime_type, file_sha256_hex,
                                    source_uri_reference, imported_at_epoch_ms, workspace_relative_path,
                                    is_split_bundle, split_count, validation_status, validation_warnings_json,
                                    latest_extraction_version, latest_extraction_status, manifest_decode_status,
                                    created_at_epoch_ms, last_opened_at_epoch_ms
                                ) VALUES (
                                    'mig_v7_proj_1', 'Migrated V7 App', 'com.mig.v7', '1.6', 7, 'EXTRACTED',
                                    'mig7.apk', 1500, 'application/vnd.android.package-archive', 'efgh',
                                    'content://mig7', 1000, 'workspaces/mig_v7_proj_1',
                                    0, 1, 'VALID', '[]', 1, 'COMPLETED', 'DECODED', 1000, 1000
                                )
                                """.trimIndent(),
                            )
                        }

                        override fun onUpgrade(db: androidx.sqlite.db.SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                    })
                    .build(),
            )
            val writableDb = helper.writableDatabase
            ApkInspectorDatabase.MIGRATION_7_8.migrate(writableDb)

            val cursor = writableDb.query("SELECT name FROM projects WHERE id = 'mig_v7_proj_1'")
            assertEquals(true, cursor.moveToFirst())
            assertEquals("Migrated V7 App", cursor.getString(0))
            cursor.close()

            val tablesCursor = writableDb.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('actual_preview_sessions','actual_preview_screenshots')",
            )
            assertEquals(2, tablesCursor.count)
            tablesCursor.close()
            writableDb.close()
            helper.close()
        } finally {
            dbFile.delete()
        }
    }

    @Test
    fun `persists Room v9 runtime sessions and events, enforces quota, and cascades delete cleanly`() = runTest {
        val runtimeDao = database.runtimeInstrumentationDao()
        projectDao.upsertProject(
            ProjectEntity(
                id = "proj_rt_001",
                name = "Runtime Test App",
                packageNameHint = "com.example.runtime",
                versionName = "1.8",
                versionCode = 9L,
                fileDisplayName = "runtime.apk",
                fileByteSize = 100_000L,
                fileMimeType = "application/vnd.android.package-archive",
                fileSha256Hex = "cafe0009",
                sourceUriReference = "content://fake/runtime.apk",
                importedAtEpochMs = 1_700_000_000_000L,
                workspaceRelativePath = "workspaces/proj_rt_001",
                createdAtEpochMs = 1_700_000_000_000L,
                lastOpenedAtEpochMs = 1_700_000_000_000L,
            ),
        )

        val session = com.example.runtime.InstrumentationSessionRecord(
            sessionId = "rt_sess_001",
            projectId = com.example.core.model.ProjectId("proj_rt_001"),
            providerId = "os_session_telemetry",
            providerName = "Android OS Session Telemetry",
            providerVersion = "1.0.0",
            mode = com.example.runtime.InstrumentationMode.OS_SESSION_TELEMETRY,
            targetPackageName = "com.example.runtime",
            state = com.example.runtime.RuntimeSessionState.ACTIVE,
            supportsPauseResume = true,
            enabledCategories = listOf(com.example.runtime.RuntimeEventCategory.SESSION_LIFECYCLE),
            totalObservedEvents = 5L,
            totalDroppedEvents = 1L,
            startedAtEpochMs = 1_700_000_070_000L,
            updatedAtEpochMs = 1_700_000_071_000L,
        )
        runtimeDao.upsertSession(RuntimeSessionEntity.fromDomain(session))

        val batch = (1..15).map { idx ->
            RuntimeEventEntity.fromDomain(
                com.example.runtime.RuntimeEvent(
                    eventId = "ev_$idx",
                    sessionId = "rt_sess_001",
                    projectId = com.example.core.model.ProjectId("proj_rt_001"),
                    sequenceNumber = idx.toLong(),
                    monotonicNanos = 1_000_000L + idx * 100L,
                    wallClockEpochMs = 1_700_000_070_000L + idx * 10L,
                    packageName = "com.example.runtime",
                    processId = 1234,
                    threadName = "main",
                    category = com.example.runtime.RuntimeEventCategory.SESSION_LIFECYCLE,
                    classOrComponent = "MainActivity",
                    methodOrAction = "tick_$idx",
                    durationMicros = 50L,
                    exceptionType = null,
                    sanitizedDetail = "Detail $idx",
                    providerId = "os_session_telemetry",
                    providerVersion = "1.0.0",
                    provenance = com.example.runtime.RuntimeProvenance.OBSERVED,
                    droppedSincePrevious = 0L,
                    diagnosticFlags = listOf(com.example.runtime.RuntimeDiagnosticFlag.NONE),
                ),
            )
        }
        val pruned = runtimeDao.insertEventsWithQuota("proj_rt_001", batch, maxEventsForProject = 10)
        assertEquals(5, pruned)
        assertEquals(10, runtimeDao.countEventsForProject("proj_rt_001"))

        val remaining = runtimeDao.getAllEventsForProject("proj_rt_001").map { it.toDomain() }
        assertEquals(6L, remaining.first().sequenceNumber)
        assertEquals(15L, remaining.last().sequenceNumber)

        val loadedSession = runtimeDao.getLatestSessionForProject("proj_rt_001")?.toDomain()
        assertEquals(com.example.runtime.RuntimeSessionState.ACTIVE, loadedSession?.state)

        projectDao.deleteProjectById("proj_rt_001")
        assertNull(runtimeDao.getLatestSessionForProject("proj_rt_001"))
        assertEquals(0, runtimeDao.countEventsForProject("proj_rt_001"))
    }

    @Test
    fun `migration 8 to 9 creates runtime instrumentation tables preserving v8 data`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dbName = "migration_v8_to_v9_test_${System.nanoTime()}.db"
        val dbFile = context.getDatabasePath(dbName)
        try {
            val helper = androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory().create(
                androidx.sqlite.db.SupportSQLiteOpenHelper.Configuration.builder(context)
                    .name(dbName)
                    .callback(object : androidx.sqlite.db.SupportSQLiteOpenHelper.Callback(8) {
                        override fun onCreate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                            db.execSQL(
                                """
                                CREATE TABLE IF NOT EXISTS projects (
                                    id TEXT NOT NULL PRIMARY KEY,
                                    name TEXT NOT NULL,
                                    package_name_hint TEXT,
                                    version_name TEXT,
                                    version_code INTEGER,
                                    analysis_status TEXT NOT NULL,
                                    file_display_name TEXT NOT NULL,
                                    file_byte_size INTEGER NOT NULL,
                                    file_mime_type TEXT NOT NULL,
                                    file_sha256_hex TEXT,
                                    source_uri_reference TEXT NOT NULL,
                                    imported_at_epoch_ms INTEGER NOT NULL,
                                    workspace_relative_path TEXT NOT NULL,
                                    is_split_bundle INTEGER NOT NULL,
                                    split_count INTEGER NOT NULL,
                                    validation_status TEXT NOT NULL,
                                    validation_warnings_json TEXT NOT NULL,
                                    latest_extraction_version INTEGER NOT NULL,
                                    latest_extraction_status TEXT,
                                    manifest_decode_status TEXT,
                                    created_at_epoch_ms INTEGER NOT NULL,
                                    last_opened_at_epoch_ms INTEGER NOT NULL
                                )
                                """.trimIndent(),
                            )
                            db.execSQL(
                                """
                                INSERT INTO projects (
                                    id, name, package_name_hint, version_name, version_code, analysis_status,
                                    file_display_name, file_byte_size, file_mime_type, file_sha256_hex,
                                    source_uri_reference, imported_at_epoch_ms, workspace_relative_path,
                                    is_split_bundle, split_count, validation_status, validation_warnings_json,
                                    latest_extraction_version, latest_extraction_status, manifest_decode_status,
                                    created_at_epoch_ms, last_opened_at_epoch_ms
                                ) VALUES (
                                    'mig_v8_proj_1', 'Migrated V8 App', 'com.mig.v8', '1.7', 8, 'EXTRACTED',
                                    'mig8.apk', 1800, 'application/vnd.android.package-archive', 'abcd',
                                    'content://mig8', 1000, 'workspaces/mig_v8_proj_1',
                                    0, 1, 'VALID', '[]', 1, 'COMPLETED', 'DECODED', 1000, 1000
                                )
                                """.trimIndent(),
                            )
                        }

                        override fun onUpgrade(db: androidx.sqlite.db.SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                    })
                    .build(),
            )
            val writableDb = helper.writableDatabase
            ApkInspectorDatabase.MIGRATION_8_9.migrate(writableDb)

            val cursor = writableDb.query("SELECT name FROM projects WHERE id = 'mig_v8_proj_1'")
            assertEquals(true, cursor.moveToFirst())
            assertEquals("Migrated V8 App", cursor.getString(0))
            cursor.close()

            val tablesCursor = writableDb.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('runtime_sessions','runtime_events')",
            )
            assertEquals(2, tablesCursor.count)
            tablesCursor.close()
            writableDb.close()
            helper.close()
        } finally {
            dbFile.delete()
        }
    }
}


