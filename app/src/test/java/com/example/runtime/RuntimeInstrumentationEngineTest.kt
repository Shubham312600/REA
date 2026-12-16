package com.example.runtime

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.actualpreview.ActualCompatibilityReport
import com.example.actualpreview.ActualPreviewPlatformBridge
import com.example.actualpreview.CompatibilityIssue
import com.example.actualpreview.CompatibilitySeverity
import com.example.actualpreview.ExecutionStrategyType
import com.example.actualpreview.InstallCommitResult
import com.example.actualpreview.InstalledPackageSnapshot
import com.example.actualpreview.LaunchTargetResult
import com.example.actualpreview.MultiWindowAssessment
import com.example.actualpreview.ObservableProcessStatus
import com.example.actualpreview.SignatureConflictStatus
import com.example.actualpreview.SplitSetStatus
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.logging.LocalAppLogger
import com.example.core.model.ApkContainerType
import com.example.core.model.ImportedFileMetadata
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectId
import com.example.core.model.ValidationStatus
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.ProjectEntity
import com.example.data.repositories.LocalRuntimeInstrumentationRepository
import com.example.extraction.DecodedApplicationInfo
import com.example.extraction.DecodedManifestDocument
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class RuntimeInstrumentationEngineTest {

    private lateinit var context: Context
    private lateinit var database: ApkInspectorDatabase
    private lateinit var storageManager: WorkspaceStorageManager
    private lateinit var logger: LocalAppLogger
    private lateinit var repository: LocalRuntimeInstrumentationRepository
    private lateinit var collector: BoundedRuntimeCollector
    private lateinit var bridge: EngineFakePlatformBridge

    private val dispatchers = object : DispatcherProvider {
        override val main: CoroutineDispatcher = Dispatchers.Main
        override val io: CoroutineDispatcher = Dispatchers.IO
        override val default: CoroutineDispatcher = Dispatchers.Default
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
        repository = LocalRuntimeInstrumentationRepository(database, logger, dispatchers)
        collector = BoundedRuntimeCollector(repository, dispatchers, logger)
        bridge = EngineFakePlatformBridge()
    }

    @After
    fun tearDown() {
        runBlocking {
            collector.stopActiveSession()
        }
        database.close()
        storageManager.clearAllWorkspaces()
    }

    @Test
    fun `case 1 - provider unavailable and release APK deep probes remain honestly unavailable`() = runBlocking {
        val osProvider = OsSessionTelemetryProvider(context, bridge)
        val probeProvider = AuthorizedDebugTargetProbeProvider(context, bridge)
        val project = seedProject("rt_case_1", "com.thirdparty.release", minSdk = 24)
        val releaseManifest = DecodedManifestDocument(
            packageName = "com.thirdparty.release",
            versionName = "1.0",
            versionCode = 1L,
            minSdkVersion = 24,
            targetSdkVersion = 35,
            compileSdkVersion = 35,
            sharedUserId = null,
            splitName = null,
            application = DecodedApplicationInfo(debuggable = false),
            permissions = emptyList(),
            customPermissions = emptyList(),
            usesFeatures = emptyList(),
            activities = emptyList(),
            services = emptyList(),
            receivers = emptyList(),
            providers = emptyList(),
            metaData = emptyList(),
            unknownElements = emptyList(),
            unknownManifestAttributes = emptyMap(),
            warnings = emptyList(),
            limitations = emptyList(),
        )

        val osCaps = osProvider.negotiateCapabilities(project, null, releaseManifest)
        assertTrue(osCaps.isAvailable)
        assertEquals(
            RuntimeProvenance.OBSERVED,
            osCaps.categoryMatrix.first { it.category == RuntimeEventCategory.SESSION_LIFECYCLE }.provenance,
        )
        listOf(
            RuntimeEventCategory.METHOD_TRACE,
            RuntimeEventCategory.EXCEPTION,
            RuntimeEventCategory.NETWORK_METADATA,
            RuntimeEventCategory.FILE_DATABASE_METADATA,
            RuntimeEventCategory.UI_CALLBACK,
            RuntimeEventCategory.CUSTOM_PROBE,
        ).forEach { cat ->
            assertEquals(
                "Expected $cat to be UNAVAILABLE for release APK OS telemetry",
                RuntimeProvenance.UNAVAILABLE,
                osCaps.categoryMatrix.first { it.category == cat }.provenance,
            )
        }

        val probeCaps = probeProvider.negotiateCapabilities(project, null, releaseManifest)
        assertFalse(probeCaps.isTargetDebuggable)
        assertTrue(probeCaps.unsupportedReasons.any { it.contains("debuggable=false") })
    }

    @Test
    fun `case 2 - coordinator blocks session start when required permission is denied`() = runBlocking {
        val project = seedProject("rt_case_2", "com.demo.perm", minSdk = 24)
        val deniedProvider = FakeTestProvider(
            providerId = "perm_gated_provider",
            capsFactory = { proj ->
                InstrumentationCapabilities(
                    providerId = "perm_gated_provider",
                    providerName = "Perm Gated",
                    providerVersion = "1.0",
                    mode = InstrumentationMode.OS_SESSION_TELEMETRY,
                    isAvailable = true,
                    supportsPauseResume = false,
                    requiresDebuggableTarget = false,
                    requiresRoot = false,
                    targetPackageName = proj.packageNameHint,
                    isTargetDebuggable = false,
                    categoryMatrix = listOf(
                        CategoryCapability(
                            RuntimeEventCategory.SESSION_LIFECYCLE,
                            RuntimeProvenance.OBSERVED,
                            "Session check",
                        ),
                    ),
                    permissionRequirements = listOf(
                        InstrumentationPermissionRequirement(
                            permissionName = "android.permission.FAKE_REQUIRED_GATE",
                            isGranted = false,
                            isRequired = true,
                            rationale = "Test missing required permission.",
                        ),
                    ),
                    unsupportedReasons = emptyList(),
                    feasibilitySummary = "Requires explicit permission.",
                )
            },
        )
        val coordinator = RuntimeInstrumentationCoordinator(listOf(deniedProvider), collector, repository)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, setOf(RuntimeEventCategory.SESSION_LIFECYCLE))!!

        val res = coordinator.startSession(project, caps, consent)
        assertTrue(res.isFailure)
        assertTrue(res.exceptionOrNull()?.message?.contains("FAKE_REQUIRED_GATE") == true)
        assertNull(repository.getLatestSessionForProject(project.id))
    }

    @Test
    fun `case 3 - unsupported Android minSdk or ABI disables OS telemetry cleanly`() = runBlocking {
        bridge.deviceSdk = 29
        val osProvider = OsSessionTelemetryProvider(context, bridge)
        val project = seedProject("rt_case_3", "com.demo.sdk35", minSdk = 35)
        val compat = ActualCompatibilityReport(
            projectId = project.id,
            packageName = "com.demo.sdk35",
            appLabel = "SDK 35 Demo",
            versionName = "1.0",
            versionCode = 1L,
            minSdk = 35,
            targetSdk = 35,
            deviceSdkInt = 29,
            requestedPermissions = emptyList(),
            apkAbis = listOf("riscv64"),
            deviceSupportedAbis = listOf("arm64-v8a"),
            signingCertSha256 = "AA",
            splitSetStatus = SplitSetStatus.SINGLE_APK,
            installableApkCount = 1,
            installableRelativePaths = listOf("base.apk"),
            missingSplitDetails = emptyList(),
            installedPackagePresent = false,
            installedVersionCode = null,
            installedSigningSha256 = null,
            signatureConflictStatus = SignatureConflictStatus.NOT_INSTALLED,
            canRequestPackageInstalls = true,
            hasLaunchableActivity = true,
            multiWindowAssessment = MultiWindowAssessment(true, "Supported", "OK"),
            storageRequiredBytes = 1024L,
            storageAvailableBytes = 100_000_000L,
            issues = listOf(
                CompatibilityIssue(
                    code = "INCOMPATIBLE_ABI",
                    title = "ABI mismatch",
                    detail = "No matching ABI",
                    severity = CompatibilitySeverity.BLOCKING,
                ),
            ),
            recommendedStrategy = ExecutionStrategyType.UNSUPPORTED,
            checkedAtEpochMs = 1_700_000_000_000L,
        )
        val caps = osProvider.negotiateCapabilities(project, compat, null)
        assertFalse(caps.isAvailable)
        assertTrue(caps.unsupportedReasons.any { it.contains("minSdk") })
        assertTrue(caps.unsupportedReasons.any { it.contains("ABI") })
        assertTrue(caps.supportedCategories.isEmpty())
    }

    @Test
    fun `case 4 - target process exit mid-session updates session to TARGET_EXITED cleanly`() = runBlocking {
        val project = seedProject("rt_case_4", "com.demo.exit")
        lateinit var triggerExit: (String) -> Unit
        val provider = FakeTestProvider(
            capsFactory = { standardFakeCaps(it) },
            onStart = { _, emitEvent, _, onExit ->
                triggerExit = onExit
                emitEvent(
                    RawProviderEvent(
                        monotonicNanos = 10_000L,
                        wallClockEpochMs = 1_700_000_000_100L,
                        packageName = "com.demo.exit",
                        rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                        methodOrAction = "targetEnteredForeground",
                    ),
                )
            },
        )
        val coordinator = RuntimeInstrumentationCoordinator(listOf(provider), collector, repository)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, caps.supportedCategories)!!

        coordinator.startSession(project, caps, consent)
        delay(80L)
        triggerExit("Target process exited with code 0.")

        withTimeout(3_000L) {
            while (repository.getLatestSessionForProject(project.id)?.state != RuntimeSessionState.TARGET_EXITED) {
                delay(25L)
            }
        }
        val latest = repository.getLatestSessionForProject(project.id)!!
        assertEquals(RuntimeSessionState.TARGET_EXITED, latest.state)
        assertNotNull(latest.endedAtEpochMs)
        assertTrue(latest.lastFailureReason?.contains("code 0") == true)
    }

    @Test
    fun `case 5 - collector burst overload accounts dropped events accurately without blocking`() = runBlocking {
        val project = seedProject("rt_case_5", "com.demo.burst")
        val latch = CountDownLatch(1)
        lateinit var emitFn: (RawProviderEvent) -> Unit
        val provider = FakeTestProvider(
            capsFactory = { standardFakeCaps(it) },
            onStart = { _, emitEvent, _, _ ->
                emitFn = emitEvent
                latch.countDown()
            },
        )
        val slowGateRepo = SlowAppendRepositoryDecorator(repository, delayMsPerBatch = 120L)
        val boundedCollector = BoundedRuntimeCollector(slowGateRepo, dispatchers, logger)
        val coordinator = RuntimeInstrumentationCoordinator(listOf(provider), boundedCollector, slowGateRepo)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, caps.supportedCategories)!!

        coordinator.startSession(project, caps, consent, queueCapacity = 16)
        assertTrue(latch.await(2, TimeUnit.SECONDS))

        // Synchronously burst 200 events into a 16-capacity bounded channel while persistence batch stalls 120ms
        for (i in 1..200) {
            emitFn(
                RawProviderEvent(
                    monotonicNanos = 1_000L + i,
                    wallClockEpochMs = 1_700_000_000_000L + i,
                    packageName = "com.demo.burst",
                    rawCategoryName = RuntimeEventCategory.CUSTOM_PROBE.name,
                    methodOrAction = "burst_$i",
                ),
            )
        }
        delay(100L)
        coordinator.stopSession()

        val latest = repository.getLatestSessionForProject(project.id)!!
        val storedEvents = repository.getAllEventsForProject(project.id)
        assertTrue("Expected totalDroppedEvents > 0, got ${latest.totalDroppedEvents}", latest.totalDroppedEvents > 0L)
        assertEquals(200L, latest.totalObservedEvents + latest.totalDroppedEvents)
        assertTrue(
            storedEvents.any { RuntimeDiagnosticFlag.DROPPED_OVERFLOW_SUMMARY in it.diagnosticFlags },
        )
    }

    @Test
    fun `case 6 and 7 - malformed payloads, duplicate timestamps, and out-of-order timestamps recover cleanly`() = runBlocking {
        val project = seedProject("rt_case_67", "com.demo.malformed")
        lateinit var emitFn: (RawProviderEvent) -> Unit
        val provider = FakeTestProvider(
            capsFactory = { standardFakeCaps(it) },
            onStart = { _, emitEvent, _, _ -> emitFn = emitEvent },
        )
        val coordinator = RuntimeInstrumentationCoordinator(listOf(provider), collector, repository)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, caps.supportedCategories)!!

        coordinator.startSession(project, caps, consent)
        // 1. Completely malformed event: unknown category, negative duration, blank action, blank pkg, negative clocks
        emitFn(
            RawProviderEvent(
                monotonicNanos = -5L,
                wallClockEpochMs = 0L,
                packageName = " ",
                rawCategoryName = "BOGUS_UNKNOWN_CAT",
                methodOrAction = "  ",
                durationMicros = -999L,
                detailText = "bad payload",
            ),
        )
        // 2. Clean anchor timestamp
        emitFn(
            RawProviderEvent(
                monotonicNanos = 50_000L,
                wallClockEpochMs = 1_700_000_010_000L,
                packageName = "com.demo.malformed",
                rawCategoryName = RuntimeEventCategory.METHOD_TRACE.name,
                methodOrAction = "anchorMethod",
                durationMicros = 120L,
            ),
        )
        // 3. Duplicate monotonic timestamp
        emitFn(
            RawProviderEvent(
                monotonicNanos = 50_000L,
                wallClockEpochMs = 1_700_000_010_005L,
                packageName = "com.demo.malformed",
                rawCategoryName = RuntimeEventCategory.METHOD_TRACE.name,
                methodOrAction = "duplicateTimestampMethod",
            ),
        )
        // 4. Out-of-order monotonic timestamp
        emitFn(
            RawProviderEvent(
                monotonicNanos = 45_000L,
                wallClockEpochMs = 1_700_000_010_010L,
                packageName = "com.demo.malformed",
                rawCategoryName = RuntimeEventCategory.METHOD_TRACE.name,
                methodOrAction = "outOfOrderMethod",
            ),
        )

        delay(150L)
        coordinator.stopSession()

        val events = repository.getAllEventsForProject(project.id)
        assertEquals(4, events.size)

        val malformed = events.first { it.methodOrAction == "malformed_action_recovered" }
        assertEquals(RuntimeEventCategory.CUSTOM_PROBE, malformed.category)
        assertEquals("com.demo.malformed", malformed.packageName)
        assertNull(malformed.durationMicros)
        assertTrue(RuntimeDiagnosticFlag.MALFORMED_PAYLOAD_RECOVERED in malformed.diagnosticFlags)

        val dup = events.first { it.methodOrAction == "duplicateTimestampMethod" }
        assertTrue(RuntimeDiagnosticFlag.DUPLICATE_TIMESTAMP in dup.diagnosticFlags)

        val ooo = events.first { it.methodOrAction == "outOfOrderMethod" }
        assertTrue(RuntimeDiagnosticFlag.OUT_OF_ORDER_TIMESTAMP in ooo.diagnosticFlags)
    }

    @Test
    fun `case 8 - session cancellation and restart cleanly resets handles and sequence counters`() = runBlocking {
        val project = seedProject("rt_case_8", "com.demo.restart")
        var stopCallCount = 0
        val provider = FakeTestProvider(
            capsFactory = { standardFakeCaps(it) },
            onStart = { _, emitEvent, _, _ ->
                emitEvent(
                    RawProviderEvent(
                        monotonicNanos = 100L,
                        wallClockEpochMs = 1_700_000_000_000L,
                        packageName = "com.demo.restart",
                        rawCategoryName = RuntimeEventCategory.SESSION_LIFECYCLE.name,
                        methodOrAction = "startTick",
                    ),
                )
            },
            onStop = { stopCallCount += 1 },
        )
        val coordinator = RuntimeInstrumentationCoordinator(listOf(provider), collector, repository)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, caps.supportedCategories)!!

        val first = coordinator.startSession(project, caps, consent).getOrThrow()
        delay(80L)
        val second = coordinator.startSession(project, caps, consent).getOrThrow()
        delay(80L)
        coordinator.stopSession()

        assertFalse(first.sessionId == second.sessionId)
        assertEquals(2, stopCallCount)
        val eventsForSecond = repository.getAllEventsForProject(project.id).filter { it.sessionId == second.sessionId }
        assertEquals(1L, eventsForSecond.first().sequenceNumber)
    }

    @Test
    fun `case 9 - inspector process death recovery transitions stale active session to INTERRUPTED`() = runBlocking {
        val project = seedProject("rt_case_9", "com.demo.recovery")
        val staleActive = InstrumentationSessionRecord(
            sessionId = "rt_orphaned_1",
            projectId = project.id,
            providerId = OsSessionTelemetryProvider.PROVIDER_ID,
            providerName = "Android OS Session Telemetry",
            providerVersion = "1.0.0",
            mode = InstrumentationMode.OS_SESSION_TELEMETRY,
            targetPackageName = "com.demo.recovery",
            state = RuntimeSessionState.ACTIVE,
            supportsPauseResume = true,
            enabledCategories = listOf(RuntimeEventCategory.SESSION_LIFECYCLE),
            totalObservedEvents = 4L,
            totalDroppedEvents = 0L,
            startedAtEpochMs = 1_700_000_000_000L,
            updatedAtEpochMs = 1_700_000_001_000L,
        )
        repository.saveSession(staleActive)

        val coordinator = RuntimeInstrumentationCoordinator(emptyList(), collector, repository)
        coordinator.reconcileAfterProcessRestartOrResume(project.id)

        val reconciled = repository.getLatestSessionForProject(project.id)!!
        assertEquals(RuntimeSessionState.INTERRUPTED, reconciled.state)
        assertNotNull(reconciled.endedAtEpochMs)
        assertTrue(reconciled.lastFailureReason?.contains("restarted") == true)
    }

    @Test
    fun `case 10 - privacy redactor scrubs tokens, cookies, passwords, query strings, emails in DB and JSONL export`() = runBlocking {
        val project = seedProject("rt_case_10", "com.demo.privacy")
        lateinit var emitFn: (RawProviderEvent) -> Unit
        val provider = FakeTestProvider(
            capsFactory = { standardFakeCaps(it) },
            onStart = { _, emitEvent, _, _ -> emitFn = emitEvent },
        )
        val coordinator = RuntimeInstrumentationCoordinator(listOf(provider), collector, repository)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, caps.supportedCategories)!!

        coordinator.startSession(project, caps, consent)
        emitFn(
            RawProviderEvent(
                monotonicNanos = 2_000L,
                wallClockEpochMs = 1_700_000_020_000L,
                packageName = "com.demo.privacy",
                rawCategoryName = RuntimeEventCategory.NETWORK_METADATA.name,
                classOrComponent = "AuthHttpClient",
                methodOrAction = "POST https://api.service.test/login?token=abcSecret123&mode=fast",
                detailText = "Authorization: Bearer secret_bearer_999 | Cookie: sid=xyz123 | password=mySecretPass! | email=alice@example.com | jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signaturePart",
            ),
        )
        delay(120L)
        coordinator.stopSession()

        val events = repository.getAllEventsForProject(project.id)
        assertEquals(1, events.size)
        val stored = events.first()
        assertTrue(RuntimeDiagnosticFlag.PRIVACY_REDACTED in stored.diagnosticFlags)
        val combinedStored = "${stored.methodOrAction} ${stored.sanitizedDetail}"
        assertFalse(combinedStored.contains("secret_bearer_999"))
        assertFalse(combinedStored.contains("abcSecret123"))
        assertFalse(combinedStored.contains("xyz123"))
        assertFalse(combinedStored.contains("mySecretPass"))
        assertFalse(combinedStored.contains("alice@example.com"))
        assertFalse(combinedStored.contains("signaturePart"))

        val exportFile = File(context.cacheDir, "test_export_${System.nanoTime()}.jsonl")
        try {
            val exporter = RuntimeTraceExporter(context, dispatchers)
            val sessions = listOf(repository.getLatestSessionForProject(project.id)!!)
            val exportRes = exporter.exportSanitizedJsonlToUri(
                destinationUri = Uri.fromFile(exportFile),
                projectName = project.name,
                sessions = sessions,
                events = events,
            )
            assertTrue(exportRes is AppResult.Success)
            val exportedText = exportFile.readText()
            assertTrue(exportedText.contains("TRACE_HEADER"))
            assertTrue(exportedText.contains("SESSION_SUMMARY"))
            assertTrue(exportedText.contains("RUNTIME_EVENT"))
            assertFalse(exportedText.contains("secret_bearer_999"))
            assertFalse(exportedText.contains("mySecretPass"))
            assertFalse(exportedText.contains("alice@example.com"))
        } finally {
            exportFile.delete()
        }
    }

    @Test
    fun `case 11 - storage quota cap trims oldest events and clearTracesForProject wipes all traces`() = runBlocking {
        val project = seedProject("rt_case_11", "com.demo.quota")
        lateinit var emitFn: (RawProviderEvent) -> Unit
        val provider = FakeTestProvider(
            capsFactory = { standardFakeCaps(it) },
            onStart = { _, emitEvent, _, _ -> emitFn = emitEvent },
        )
        val coordinator = RuntimeInstrumentationCoordinator(listOf(provider), collector, repository)
        val caps = coordinator.negotiateCapabilities(project, null, null).first()
        val consent = coordinator.buildConsentRequest(project, caps, caps.supportedCategories, storageQuotaEvents = 12)!!

        coordinator.startSession(project, caps, consent)
        for (i in 1..25) {
            emitFn(
                RawProviderEvent(
                    monotonicNanos = 1_000L + i,
                    wallClockEpochMs = 1_700_000_030_000L + i,
                    packageName = "com.demo.quota",
                    rawCategoryName = RuntimeEventCategory.METHOD_TRACE.name,
                    methodOrAction = "call_$i",
                ),
            )
        }
        delay(200L)
        coordinator.stopSession()

        val events = repository.getAllEventsForProject(project.id)
        assertEquals(12, events.size)
        assertEquals("call_14", events.first().methodOrAction)
        assertEquals("call_25", events.last().methodOrAction)

        val clearRes = repository.clearTracesForProject(project.id)
        assertTrue(clearRes is AppResult.Success)
        assertNull(repository.getLatestSessionForProject(project.id))
        assertTrue(repository.getAllEventsForProject(project.id).isEmpty())
    }

    private suspend fun seedProject(
        id: String,
        packageName: String,
        minSdk: Int = 24,
    ): InspectorProject {
        val entity = ProjectEntity(
            id = id,
            name = "Test $id",
            packageNameHint = packageName,
            versionName = "1.0",
            versionCode = 1L,
            minSdkVersion = minSdk,
            targetSdkVersion = 35,
            analysisStatus = ProjectAnalysisStatus.INDEXED.name,
            fileDisplayName = "$id.apk",
            fileByteSize = 10_000L,
            fileMimeType = "application/vnd.android.package-archive",
            fileSha256Hex = "abcd1234",
            sourceUriReference = "content://fake/$id.apk",
            importedAtEpochMs = 1_700_000_000_000L,
            workspaceRelativePath = "workspaces/$id",
            createdAtEpochMs = 1_700_000_000_000L,
            lastOpenedAtEpochMs = 1_700_000_000_000L,
        )
        database.projectDao().upsertProject(entity)
        return entity.toDomain()
    }

    private fun standardFakeCaps(project: InspectorProject) = InstrumentationCapabilities(
        providerId = "fake_probe_provider",
        providerName = "Fake Probe Provider",
        providerVersion = "1.0.0",
        mode = InstrumentationMode.AUTHORIZED_DEBUG_PROBE,
        isAvailable = true,
        supportsPauseResume = true,
        requiresDebuggableTarget = false,
        requiresRoot = false,
        targetPackageName = project.packageNameHint,
        isTargetDebuggable = true,
        categoryMatrix = RuntimeEventCategory.entries.map {
            CategoryCapability(it, RuntimeProvenance.OBSERVED, "Fake test capability")
        },
        permissionRequirements = emptyList(),
        unsupportedReasons = emptyList(),
        feasibilitySummary = "Test ready",
    )

    private class FakeTestProvider(
        override val providerId: String = "fake_probe_provider",
        override val providerName: String = "Fake Probe Provider",
        override val providerVersion: String = "1.0.0",
        private val capsFactory: (InspectorProject) -> InstrumentationCapabilities,
        private val onStart: (
            InstrumentationRequest,
            (RawProviderEvent) -> Unit,
            (InstrumentationDiagnostic) -> Unit,
            (String) -> Unit,
        ) -> Unit = { _, _, _, _ -> },
        private val onStop: () -> Unit = {},
    ) : InstrumentationProvider {
        override fun negotiateCapabilities(
            project: InspectorProject,
            compatibilityReport: ActualCompatibilityReport?,
            decodedManifest: DecodedManifestDocument?,
        ): InstrumentationCapabilities = capsFactory(project)

        override fun startCollection(
            request: InstrumentationRequest,
            emitEvent: (RawProviderEvent) -> Unit,
            emitDiagnostic: (InstrumentationDiagnostic) -> Unit,
            onTargetExited: (String) -> Unit,
        ): ProviderSessionHandle {
            onStart(request, emitEvent, emitDiagnostic, onTargetExited)
            return object : ProviderSessionHandle {
                override val supportsPauseResume: Boolean = true
                override fun pause() = Unit
                override fun resume() = Unit
                override fun stop() = onStop()
            }
        }
    }

    private class SlowAppendRepositoryDecorator(
        private val delegate: com.example.domain.repositories.RuntimeInstrumentationRepository,
        private val delayMsPerBatch: Long,
    ) : com.example.domain.repositories.RuntimeInstrumentationRepository by delegate {
        override suspend fun appendEventsBatch(
            projectId: ProjectId,
            events: List<RuntimeEvent>,
            maxEventsForProject: Int,
        ): AppResult<Int> {
            delay(delayMsPerBatch)
            return delegate.appendEventsBatch(projectId, events, maxEventsForProject)
        }
    }

    private class EngineFakePlatformBridge : ActualPreviewPlatformBridge {
        var deviceSdk: Int = 35
        override fun deviceSdkInt(): Int = deviceSdk
        override fun deviceSupportedAbis(): List<String> = listOf("arm64-v8a", "armeabi-v7a")
        override fun canRequestPackageInstalls(): Boolean = true
        override fun buildUnknownSourcesSettingsIntent(): Intent = Intent()
        override fun buildAppInfoSettingsIntent(packageName: String): Intent = Intent()
        override fun inspectInstalledPackage(packageName: String): InstalledPackageSnapshot? = null
        override fun extractArchiveSigningSha256(apkFile: File): String? = null
        override fun inspectMultiWindowSupport(
            manifest: DecodedManifestDocument?,
            isHostInMultiWindowMode: Boolean,
            screenWidthDp: Int,
        ): MultiWindowAssessment = MultiWindowAssessment(true, "Supported", "OK")

        override fun observeTargetRuntimeStatus(packageName: String): ObservableProcessStatus =
            ObservableProcessStatus.NOT_INSTALLED

        override fun commitPackageInstallerSession(
            projectId: ProjectId,
            packageName: String?,
            apkFiles: List<File>,
        ): InstallCommitResult = InstallCommitResult.Submitted(1)

        override fun launchTargetApp(packageName: String): LaunchTargetResult =
            LaunchTargetResult.NoLauncherActivity
    }
}
