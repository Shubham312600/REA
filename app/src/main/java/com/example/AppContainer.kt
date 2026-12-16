package com.example

import android.content.Context
import com.example.actualpreview.ActualPreviewCoordinator
import com.example.actualpreview.ActualPreviewPlatformBridge
import com.example.actualpreview.AndroidActualPreviewPlatformBridge
import com.example.actualpreview.CompatibilityAnalyzer
import com.example.actualpreview.ScreenshotCaptureManager
import com.example.actualpreview.StockAndroidNoVirtualEnvProvider
import com.example.actualpreview.VirtualEnvironmentProvider
import com.example.apk.AndroidSafSourceAccess
import com.example.apk.AndroidStorageCapacityProvider
import com.example.apk.ApkImportEngine
import com.example.apk.SafSourceAccess
import com.example.apk.StorageCapacityProvider
import com.example.core.common.DefaultDispatcherProvider
import com.example.core.common.DispatcherProvider
import com.example.core.logging.AppLogger
import com.example.core.logging.LocalAppLogger
import com.example.core.permissions.AndroidCapabilityInspector
import com.example.core.permissions.CapabilityInspector
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ApkInspectorDatabase
import com.example.data.repositories.LocalActualPreviewRepository
import com.example.data.repositories.LocalDecompilerRepository
import com.example.data.repositories.LocalDiagnosticsRepository
import com.example.data.repositories.LocalExplorerRepository
import com.example.data.repositories.LocalPreviewRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.data.repositories.LocalRuntimeInstrumentationRepository
import com.example.data.repositories.LocalSettingsRepository
import com.example.decompiler.BuiltInPureKotlinDecompilerProvider
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompilerProviderRegistry
import com.example.domain.repositories.ActualPreviewRepository
import com.example.domain.repositories.DecompilerRepository
import com.example.domain.repositories.DiagnosticsRepository
import com.example.domain.repositories.ExplorerRepository
import com.example.domain.repositories.PreviewRepository
import com.example.domain.repositories.ProjectRepository
import com.example.domain.repositories.RuntimeInstrumentationRepository
import com.example.domain.repositories.SettingsRepository
import com.example.domain.usecases.AnalyzeActualPreviewCompatibilityUseCase
import com.example.domain.usecases.BuildActualInstallConsentUseCase
import com.example.domain.usecases.BuildExplorerCatalogUseCase
import com.example.domain.usecases.BuildPreviewBundleUseCase
import com.example.domain.usecases.BuildRuntimeConsentRequestUseCase
import com.example.domain.usecases.ClearAllLocalDataUseCase
import com.example.domain.usecases.ClearRecentSearchesUseCase
import com.example.domain.usecases.ClearRuntimeTracesUseCase
import com.example.domain.usecases.DecompileProjectUseCase
import com.example.domain.usecases.DeleteProjectUseCase
import com.example.domain.usecases.DeleteProjectWorkingDataUseCase
import com.example.domain.usecases.DiscoverPreviewScreensUseCase
import com.example.domain.usecases.EnsureExplorerSearchIndexUseCase
import com.example.domain.usecases.EvaluateActualPreviewStrategiesUseCase
import com.example.domain.usecases.ExecuteExplorerSearchUseCase
import com.example.domain.usecases.ExportRuntimeTracesUseCase
import com.example.domain.usecases.ExtractApkUseCase
import com.example.domain.usecases.ImportApkUseCase
import com.example.domain.usecases.ImportMappingFileUseCase
import com.example.domain.usecases.LaunchActualTargetAppUseCase
import com.example.domain.usecases.LoadDecodedXmlUseCase
import com.example.domain.usecases.LoadDecompiledSourceUseCase
import com.example.domain.usecases.LoadExplorerDocumentUseCase
import com.example.domain.usecases.LoadPreviewDecodedManifestUseCase
import com.example.domain.usecases.NegotiateRuntimeCapabilitiesUseCase
import com.example.domain.usecases.ObserveActualPreviewScreenshotsUseCase
import com.example.domain.usecases.ObserveActualPreviewSessionUseCase
import com.example.domain.usecases.ObserveAllSessionsUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveDecompiledDexUnitsUseCase
import com.example.domain.usecases.ObserveExplorerBookmarksUseCase
import com.example.domain.usecases.ObserveExplorerRecentsUseCase
import com.example.domain.usecases.ObserveExplorerStateUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestDecompilationJobUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveLiveCollectorSnapshotUseCase
import com.example.domain.usecases.ObserveMappingFilesUseCase
import com.example.domain.usecases.ObservePreviewSessionUseCase
import com.example.domain.usecases.ObserveProjectArtifactsUseCase
import com.example.domain.usecases.ObserveProjectCountUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRecentActivityUseCase
import com.example.domain.usecases.ObserveRecentSearchesUseCase
import com.example.domain.usecases.ObserveRuntimeEventsUseCase
import com.example.domain.usecases.ObserveRuntimeSessionsUseCase
import com.example.domain.usecases.ObserveSearchIndexMetaUseCase
import com.example.domain.usecases.ObserveSelectedProjectIdUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.PauseRuntimeInstrumentationUseCase
import com.example.domain.usecases.ReconcileRuntimeSessionsUseCase
import com.example.domain.usecases.RecordExplorerRecentUseCase
import com.example.domain.usecases.RefreshObservableActualSessionUseCase
import com.example.domain.usecases.RemoveProjectFromListUseCase
import com.example.domain.usecases.RenameProjectUseCase
import com.example.domain.usecases.ResumeRuntimeInstrumentationUseCase
import com.example.domain.usecases.RunDiagnosticsSelfCheckUseCase
import com.example.domain.usecases.SaveActualPreviewScreenshotUseCase
import com.example.domain.usecases.SaveActualPreviewSessionUseCase
import com.example.domain.usecases.SaveExplorerStateUseCase
import com.example.domain.usecases.SavePreviewSessionUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import com.example.domain.usecases.SetActiveMappingUseCase
import com.example.domain.usecases.StartConsentedInstallUseCase
import com.example.domain.usecases.StartRuntimeInstrumentationUseCase
import com.example.domain.usecases.StopRuntimeInstrumentationUseCase
import com.example.domain.usecases.ToggleExplorerBookmarkUseCase
import com.example.domain.usecases.UpdateLoggingSettingsUseCase
import com.example.domain.usecases.UpdateSecurityPresetUseCase
import com.example.domain.usecases.UpdateThemeModeUseCase
import com.example.domain.usecases.UpdateWorkspaceLayoutUseCase
import com.example.domain.usecases.VerifyExtractionIntegrityUseCase
import com.example.explorer.ExplorerDocumentLoader
import com.example.explorer.search.ExplorerSearchEngine
import com.example.explorer.search.ExplorerSearchIndexer
import com.example.extraction.ApkExtractionEngine
import com.example.preview.PreviewEngine
import com.example.runtime.AuthorizedDebugTargetProbeProvider
import com.example.runtime.BoundedRuntimeCollector
import com.example.runtime.OsSessionTelemetryProvider
import com.example.runtime.RuntimeInstrumentationCoordinator
import com.example.runtime.RuntimeTraceExporter

/**
 * Simple, constructor-injected dependency container avoiding unnecessary DI framework overhead
 * while keeping every feature ViewModel, importer, and repository cleanly testable.
 */
interface AppContainer {
    val dispatchers: DispatcherProvider
    val storageManager: WorkspaceStorageManager
    val safSourceAccess: SafSourceAccess
    val storageCapacityProvider: StorageCapacityProvider
    val logger: AppLogger
    val capabilityInspector: CapabilityInspector
    val projectRepository: ProjectRepository
    val decompilerRepository: DecompilerRepository
    val explorerRepository: ExplorerRepository
    val previewRepository: PreviewRepository
    val settingsRepository: SettingsRepository
    val diagnosticsRepository: DiagnosticsRepository
    val apkImportEngine: ApkImportEngine
    val apkExtractionEngine: ApkExtractionEngine
    val decompilerProviderRegistry: DecompilerProviderRegistry
    val decompilationEngine: DecompilationEngine
    val explorerDocumentLoader: ExplorerDocumentLoader
    val explorerSearchIndexer: ExplorerSearchIndexer
    val explorerSearchEngine: ExplorerSearchEngine
    val previewEngine: PreviewEngine

    val importApkUseCase: ImportApkUseCase
    val extractApkUseCase: ExtractApkUseCase
    val verifyExtractionIntegrityUseCase: VerifyExtractionIntegrityUseCase
    val decompileProjectUseCase: DecompileProjectUseCase
    val loadDecompiledSourceUseCase: LoadDecompiledSourceUseCase
    val loadDecodedXmlUseCase: LoadDecodedXmlUseCase
    val importMappingFileUseCase: ImportMappingFileUseCase
    val setActiveMappingUseCase: SetActiveMappingUseCase
    val observeLatestDecompilationJobUseCase: ObserveLatestDecompilationJobUseCase
    val observeLatestUsableDecompilationJobUseCase: ObserveLatestUsableDecompilationJobUseCase
    val observeDecompiledDexUnitsUseCase: ObserveDecompiledDexUnitsUseCase
    val observeDecompiledClassesUseCase: ObserveDecompiledClassesUseCase
    val observeDecodedResourcesUseCase: ObserveDecodedResourcesUseCase
    val observeMappingFilesUseCase: ObserveMappingFilesUseCase
    val observeLatestExtractionReportUseCase: ObserveLatestExtractionReportUseCase
    val observeExtractedArtifactsUseCase: ObserveExtractedArtifactsUseCase
    val observeProjectArtifactsUseCase: ObserveProjectArtifactsUseCase
    val observeProjectsUseCase: ObserveProjectsUseCase
    val observeProjectCountUseCase: ObserveProjectCountUseCase
    val observeAllSessionsUseCase: ObserveAllSessionsUseCase
    val observeRecentActivityUseCase: ObserveRecentActivityUseCase
    val renameProjectUseCase: RenameProjectUseCase
    val removeProjectFromListUseCase: RemoveProjectFromListUseCase
    val deleteProjectWorkingDataUseCase: DeleteProjectWorkingDataUseCase
    val deleteProjectUseCase: DeleteProjectUseCase
    val selectWorkspaceProjectUseCase: SelectWorkspaceProjectUseCase
    val observeSelectedProjectIdUseCase: ObserveSelectedProjectIdUseCase
    val clearAllLocalDataUseCase: ClearAllLocalDataUseCase
    val observeSettingsUseCase: ObserveSettingsUseCase
    val updateThemeModeUseCase: UpdateThemeModeUseCase
    val updateWorkspaceLayoutUseCase: UpdateWorkspaceLayoutUseCase
    val updateLoggingSettingsUseCase: UpdateLoggingSettingsUseCase
    val updateSecurityPresetUseCase: UpdateSecurityPresetUseCase
    val runDiagnosticsSelfCheckUseCase: RunDiagnosticsSelfCheckUseCase

    val buildExplorerCatalogUseCase: BuildExplorerCatalogUseCase
    val loadExplorerDocumentUseCase: LoadExplorerDocumentUseCase
    val ensureExplorerSearchIndexUseCase: EnsureExplorerSearchIndexUseCase
    val executeExplorerSearchUseCase: ExecuteExplorerSearchUseCase
    val observeExplorerBookmarksUseCase: ObserveExplorerBookmarksUseCase
    val toggleExplorerBookmarkUseCase: ToggleExplorerBookmarkUseCase
    val observeExplorerRecentsUseCase: ObserveExplorerRecentsUseCase
    val recordExplorerRecentUseCase: RecordExplorerRecentUseCase
    val observeRecentSearchesUseCase: ObserveRecentSearchesUseCase
    val clearRecentSearchesUseCase: ClearRecentSearchesUseCase
    val observeExplorerStateUseCase: ObserveExplorerStateUseCase
    val saveExplorerStateUseCase: SaveExplorerStateUseCase
    val observeSearchIndexMetaUseCase: ObserveSearchIndexMetaUseCase

    val observePreviewSessionUseCase: ObservePreviewSessionUseCase
    val savePreviewSessionUseCase: SavePreviewSessionUseCase
    val discoverPreviewScreensUseCase: DiscoverPreviewScreensUseCase
    val loadPreviewDecodedManifestUseCase: LoadPreviewDecodedManifestUseCase
    val buildPreviewBundleUseCase: BuildPreviewBundleUseCase

    val actualPreviewPlatformBridge: ActualPreviewPlatformBridge
    val actualPreviewVirtualEnvironmentProvider: VirtualEnvironmentProvider
    val actualPreviewCompatibilityAnalyzer: CompatibilityAnalyzer
    val actualPreviewCoordinator: ActualPreviewCoordinator
    val actualPreviewRepository: ActualPreviewRepository
    val screenshotCaptureManager: ScreenshotCaptureManager

    val observeActualPreviewSessionUseCase: ObserveActualPreviewSessionUseCase
    val saveActualPreviewSessionUseCase: SaveActualPreviewSessionUseCase
    val observeActualPreviewScreenshotsUseCase: ObserveActualPreviewScreenshotsUseCase
    val saveActualPreviewScreenshotUseCase: SaveActualPreviewScreenshotUseCase
    val analyzeActualPreviewCompatibilityUseCase: AnalyzeActualPreviewCompatibilityUseCase
    val evaluateActualPreviewStrategiesUseCase: EvaluateActualPreviewStrategiesUseCase
    val buildActualInstallConsentUseCase: BuildActualInstallConsentUseCase
    val startConsentedInstallUseCase: StartConsentedInstallUseCase
    val launchActualTargetAppUseCase: LaunchActualTargetAppUseCase
    val refreshObservableActualSessionUseCase: RefreshObservableActualSessionUseCase

    val runtimeInstrumentationRepository: RuntimeInstrumentationRepository
    val boundedRuntimeCollector: BoundedRuntimeCollector
    val runtimeInstrumentationCoordinator: RuntimeInstrumentationCoordinator
    val runtimeTraceExporter: RuntimeTraceExporter

    val observeRuntimeSessionsUseCase: ObserveRuntimeSessionsUseCase
    val observeRuntimeEventsUseCase: ObserveRuntimeEventsUseCase
    val observeLiveCollectorSnapshotUseCase: ObserveLiveCollectorSnapshotUseCase
    val negotiateRuntimeCapabilitiesUseCase: NegotiateRuntimeCapabilitiesUseCase
    val buildRuntimeConsentRequestUseCase: BuildRuntimeConsentRequestUseCase
    val startRuntimeInstrumentationUseCase: StartRuntimeInstrumentationUseCase
    val pauseRuntimeInstrumentationUseCase: PauseRuntimeInstrumentationUseCase
    val resumeRuntimeInstrumentationUseCase: ResumeRuntimeInstrumentationUseCase
    val stopRuntimeInstrumentationUseCase: StopRuntimeInstrumentationUseCase
    val reconcileRuntimeSessionsUseCase: ReconcileRuntimeSessionsUseCase
    val clearRuntimeTracesUseCase: ClearRuntimeTracesUseCase
    val exportRuntimeTracesUseCase: ExportRuntimeTracesUseCase
}

class DefaultAppContainer(
    private val appContext: Context,
) : AppContainer {

    override val dispatchers: DispatcherProvider = DefaultDispatcherProvider()

    override val storageManager: WorkspaceStorageManager by lazy {
        WorkspaceStorageManager(appContext)
    }

    override val safSourceAccess: SafSourceAccess by lazy {
        AndroidSafSourceAccess(appContext)
    }

    override val storageCapacityProvider: StorageCapacityProvider by lazy {
        AndroidStorageCapacityProvider()
    }

    override val logger: AppLogger by lazy {
        LocalAppLogger(diagnosticsDirectory = storageManager.diagnosticsRoot)
    }

    override val capabilityInspector: CapabilityInspector by lazy {
        AndroidCapabilityInspector(appContext)
    }

    private val database: ApkInspectorDatabase by lazy {
        ApkInspectorDatabase.create(appContext)
    }

    override val projectRepository: ProjectRepository by lazy {
        LocalProjectRepository(
            database = database,
            projectDao = database.projectDao(),
            projectArtifactDao = database.projectArtifactDao(),
            analysisJobDao = database.analysisJobDao(),
            activityEventDao = database.activityEventDao(),
            storageManager = storageManager,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val settingsRepository: SettingsRepository by lazy {
        LocalSettingsRepository(
            context = appContext,
            logger = logger,
        )
    }

    override val diagnosticsRepository: DiagnosticsRepository by lazy {
        LocalDiagnosticsRepository(logger = logger)
    }

    override val apkImportEngine: ApkImportEngine by lazy {
        ApkImportEngine(
            safSourceAccess = safSourceAccess,
            storageManager = storageManager,
            storageCapacityProvider = storageCapacityProvider,
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val apkExtractionEngine: ApkExtractionEngine by lazy {
        ApkExtractionEngine(
            storageManager = storageManager,
            storageCapacityProvider = storageCapacityProvider,
            projectRepository = projectRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val decompilerRepository: DecompilerRepository by lazy {
        LocalDecompilerRepository(
            database = database,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val decompilerProviderRegistry: DecompilerProviderRegistry by lazy {
        DecompilerProviderRegistry(
            providers = listOf(BuiltInPureKotlinDecompilerProvider()),
            defaultProviderId = BuiltInPureKotlinDecompilerProvider.PROVIDER_ID,
        )
    }

    override val decompilationEngine: DecompilationEngine by lazy {
        DecompilationEngine(
            providerRegistry = decompilerProviderRegistry,
            storageManager = storageManager,
            safSourceAccess = safSourceAccess,
            projectRepository = projectRepository,
            decompilerRepository = decompilerRepository,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val explorerRepository: ExplorerRepository by lazy {
        LocalExplorerRepository(
            database = database,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val explorerDocumentLoader: ExplorerDocumentLoader by lazy {
        ExplorerDocumentLoader(
            storageManager = storageManager,
            decompilationEngine = decompilationEngine,
            dispatchers = dispatchers,
        )
    }

    override val explorerSearchIndexer: ExplorerSearchIndexer by lazy {
        ExplorerSearchIndexer(
            explorerRepository = explorerRepository,
            decompilationEngine = decompilationEngine,
            storageManager = storageManager,
            dispatchers = dispatchers,
        )
    }

    override val explorerSearchEngine: ExplorerSearchEngine by lazy {
        ExplorerSearchEngine(
            searchIndexer = explorerSearchIndexer,
            explorerRepository = explorerRepository,
            dispatchers = dispatchers,
        )
    }

    override val previewRepository: PreviewRepository by lazy {
        LocalPreviewRepository(
            database = database,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val previewEngine: PreviewEngine by lazy {
        PreviewEngine(
            storageManager = storageManager,
            dispatchers = dispatchers,
        )
    }

    override val importApkUseCase: ImportApkUseCase by lazy {
        ImportApkUseCase(apkImportEngine)
    }

    override val extractApkUseCase: ExtractApkUseCase by lazy {
        ExtractApkUseCase(apkExtractionEngine)
    }

    override val verifyExtractionIntegrityUseCase: VerifyExtractionIntegrityUseCase by lazy {
        VerifyExtractionIntegrityUseCase(apkExtractionEngine)
    }

    override val decompileProjectUseCase: DecompileProjectUseCase by lazy {
        DecompileProjectUseCase(decompilationEngine)
    }

    override val loadDecompiledSourceUseCase: LoadDecompiledSourceUseCase by lazy {
        LoadDecompiledSourceUseCase(decompilationEngine)
    }

    override val loadDecodedXmlUseCase: LoadDecodedXmlUseCase by lazy {
        LoadDecodedXmlUseCase(decompilationEngine)
    }

    override val importMappingFileUseCase: ImportMappingFileUseCase by lazy {
        ImportMappingFileUseCase(decompilationEngine)
    }

    override val setActiveMappingUseCase: SetActiveMappingUseCase by lazy {
        SetActiveMappingUseCase(decompilerRepository)
    }

    override val observeLatestDecompilationJobUseCase: ObserveLatestDecompilationJobUseCase by lazy {
        ObserveLatestDecompilationJobUseCase(decompilerRepository)
    }

    override val observeLatestUsableDecompilationJobUseCase: ObserveLatestUsableDecompilationJobUseCase by lazy {
        ObserveLatestUsableDecompilationJobUseCase(decompilerRepository)
    }

    override val observeDecompiledDexUnitsUseCase: ObserveDecompiledDexUnitsUseCase by lazy {
        ObserveDecompiledDexUnitsUseCase(decompilerRepository)
    }

    override val observeDecompiledClassesUseCase: ObserveDecompiledClassesUseCase by lazy {
        ObserveDecompiledClassesUseCase(decompilerRepository)
    }

    override val observeDecodedResourcesUseCase: ObserveDecodedResourcesUseCase by lazy {
        ObserveDecodedResourcesUseCase(decompilerRepository)
    }

    override val observeMappingFilesUseCase: ObserveMappingFilesUseCase by lazy {
        ObserveMappingFilesUseCase(decompilerRepository)
    }

    override val observeLatestExtractionReportUseCase: ObserveLatestExtractionReportUseCase by lazy {
        ObserveLatestExtractionReportUseCase(projectRepository)
    }

    override val observeExtractedArtifactsUseCase: ObserveExtractedArtifactsUseCase by lazy {
        ObserveExtractedArtifactsUseCase(projectRepository)
    }

    override val observeProjectArtifactsUseCase: ObserveProjectArtifactsUseCase by lazy {
        ObserveProjectArtifactsUseCase(projectRepository)
    }

    override val observeProjectsUseCase: ObserveProjectsUseCase by lazy {
        ObserveProjectsUseCase(projectRepository)
    }

    override val observeProjectCountUseCase: ObserveProjectCountUseCase by lazy {
        ObserveProjectCountUseCase(projectRepository)
    }

    override val observeAllSessionsUseCase: ObserveAllSessionsUseCase by lazy {
        ObserveAllSessionsUseCase(projectRepository)
    }

    override val observeRecentActivityUseCase: ObserveRecentActivityUseCase by lazy {
        ObserveRecentActivityUseCase(projectRepository)
    }

    override val renameProjectUseCase: RenameProjectUseCase by lazy {
        RenameProjectUseCase(projectRepository)
    }

    override val removeProjectFromListUseCase: RemoveProjectFromListUseCase by lazy {
        RemoveProjectFromListUseCase(projectRepository, settingsRepository)
    }

    override val deleteProjectWorkingDataUseCase: DeleteProjectWorkingDataUseCase by lazy {
        DeleteProjectWorkingDataUseCase(projectRepository)
    }

    override val deleteProjectUseCase: DeleteProjectUseCase by lazy {
        DeleteProjectUseCase(projectRepository)
    }

    override val selectWorkspaceProjectUseCase: SelectWorkspaceProjectUseCase by lazy {
        SelectWorkspaceProjectUseCase(projectRepository, settingsRepository)
    }

    override val observeSelectedProjectIdUseCase: ObserveSelectedProjectIdUseCase by lazy {
        ObserveSelectedProjectIdUseCase(settingsRepository)
    }

    override val clearAllLocalDataUseCase: ClearAllLocalDataUseCase by lazy {
        ClearAllLocalDataUseCase(projectRepository, settingsRepository, diagnosticsRepository)
    }

    override val observeSettingsUseCase: ObserveSettingsUseCase by lazy {
        ObserveSettingsUseCase(settingsRepository)
    }

    override val updateThemeModeUseCase: UpdateThemeModeUseCase by lazy {
        UpdateThemeModeUseCase(settingsRepository, projectRepository)
    }

    override val updateWorkspaceLayoutUseCase: UpdateWorkspaceLayoutUseCase by lazy {
        UpdateWorkspaceLayoutUseCase(settingsRepository, projectRepository)
    }

    override val updateLoggingSettingsUseCase: UpdateLoggingSettingsUseCase by lazy {
        UpdateLoggingSettingsUseCase(settingsRepository)
    }

    override val updateSecurityPresetUseCase: UpdateSecurityPresetUseCase by lazy {
        UpdateSecurityPresetUseCase(settingsRepository, projectRepository)
    }

    override val runDiagnosticsSelfCheckUseCase: RunDiagnosticsSelfCheckUseCase by lazy {
        RunDiagnosticsSelfCheckUseCase(diagnosticsRepository, projectRepository)
    }

    override val buildExplorerCatalogUseCase: BuildExplorerCatalogUseCase by lazy {
        BuildExplorerCatalogUseCase(explorerDocumentLoader)
    }

    override val loadExplorerDocumentUseCase: LoadExplorerDocumentUseCase by lazy {
        LoadExplorerDocumentUseCase(explorerDocumentLoader)
    }

    override val ensureExplorerSearchIndexUseCase: EnsureExplorerSearchIndexUseCase by lazy {
        EnsureExplorerSearchIndexUseCase(explorerSearchIndexer)
    }

    override val executeExplorerSearchUseCase: ExecuteExplorerSearchUseCase by lazy {
        ExecuteExplorerSearchUseCase(explorerSearchEngine)
    }

    override val observeExplorerBookmarksUseCase: ObserveExplorerBookmarksUseCase by lazy {
        ObserveExplorerBookmarksUseCase(explorerRepository)
    }

    override val toggleExplorerBookmarkUseCase: ToggleExplorerBookmarkUseCase by lazy {
        ToggleExplorerBookmarkUseCase(explorerRepository)
    }

    override val observeExplorerRecentsUseCase: ObserveExplorerRecentsUseCase by lazy {
        ObserveExplorerRecentsUseCase(explorerRepository)
    }

    override val recordExplorerRecentUseCase: RecordExplorerRecentUseCase by lazy {
        RecordExplorerRecentUseCase(explorerRepository)
    }

    override val observeRecentSearchesUseCase: ObserveRecentSearchesUseCase by lazy {
        ObserveRecentSearchesUseCase(explorerRepository)
    }

    override val clearRecentSearchesUseCase: ClearRecentSearchesUseCase by lazy {
        ClearRecentSearchesUseCase(explorerRepository)
    }

    override val observeExplorerStateUseCase: ObserveExplorerStateUseCase by lazy {
        ObserveExplorerStateUseCase(explorerRepository)
    }

    override val saveExplorerStateUseCase: SaveExplorerStateUseCase by lazy {
        SaveExplorerStateUseCase(explorerRepository)
    }

    override val observeSearchIndexMetaUseCase: ObserveSearchIndexMetaUseCase by lazy {
        ObserveSearchIndexMetaUseCase(explorerRepository)
    }

    override val observePreviewSessionUseCase: ObservePreviewSessionUseCase by lazy {
        ObservePreviewSessionUseCase(previewRepository)
    }

    override val savePreviewSessionUseCase: SavePreviewSessionUseCase by lazy {
        SavePreviewSessionUseCase(previewRepository)
    }

    override val discoverPreviewScreensUseCase: DiscoverPreviewScreensUseCase by lazy {
        DiscoverPreviewScreensUseCase(previewEngine)
    }

    override val loadPreviewDecodedManifestUseCase: LoadPreviewDecodedManifestUseCase by lazy {
        LoadPreviewDecodedManifestUseCase(previewEngine)
    }

    override val buildPreviewBundleUseCase: BuildPreviewBundleUseCase by lazy {
        BuildPreviewBundleUseCase(previewEngine)
    }

    override val actualPreviewPlatformBridge: ActualPreviewPlatformBridge by lazy {
        AndroidActualPreviewPlatformBridge(appContext)
    }

    override val actualPreviewVirtualEnvironmentProvider: VirtualEnvironmentProvider by lazy {
        StockAndroidNoVirtualEnvProvider()
    }

    override val actualPreviewCompatibilityAnalyzer: CompatibilityAnalyzer by lazy {
        CompatibilityAnalyzer(
            storageManager = storageManager,
            platformBridge = actualPreviewPlatformBridge,
        )
    }

    override val actualPreviewCoordinator: ActualPreviewCoordinator by lazy {
        ActualPreviewCoordinator(
            storageManager = storageManager,
            platformBridge = actualPreviewPlatformBridge,
            compatibilityAnalyzer = actualPreviewCompatibilityAnalyzer,
            virtualEnvironmentProvider = actualPreviewVirtualEnvironmentProvider,
        )
    }

    override val actualPreviewRepository: ActualPreviewRepository by lazy {
        LocalActualPreviewRepository(
            database = database,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val screenshotCaptureManager: ScreenshotCaptureManager by lazy {
        ScreenshotCaptureManager(
            context = appContext,
            storageManager = storageManager,
            dispatchers = dispatchers,
        )
    }

    override val observeActualPreviewSessionUseCase: ObserveActualPreviewSessionUseCase by lazy {
        ObserveActualPreviewSessionUseCase(actualPreviewRepository)
    }

    override val saveActualPreviewSessionUseCase: SaveActualPreviewSessionUseCase by lazy {
        SaveActualPreviewSessionUseCase(actualPreviewRepository)
    }

    override val observeActualPreviewScreenshotsUseCase: ObserveActualPreviewScreenshotsUseCase by lazy {
        ObserveActualPreviewScreenshotsUseCase(actualPreviewRepository)
    }

    override val saveActualPreviewScreenshotUseCase: SaveActualPreviewScreenshotUseCase by lazy {
        SaveActualPreviewScreenshotUseCase(actualPreviewRepository)
    }

    override val analyzeActualPreviewCompatibilityUseCase: AnalyzeActualPreviewCompatibilityUseCase by lazy {
        AnalyzeActualPreviewCompatibilityUseCase(
            analyzer = actualPreviewCompatibilityAnalyzer,
            storageManager = storageManager,
            storageCapacityProvider = storageCapacityProvider,
        )
    }

    override val evaluateActualPreviewStrategiesUseCase: EvaluateActualPreviewStrategiesUseCase by lazy {
        EvaluateActualPreviewStrategiesUseCase(actualPreviewCoordinator)
    }

    override val buildActualInstallConsentUseCase: BuildActualInstallConsentUseCase by lazy {
        BuildActualInstallConsentUseCase(actualPreviewCoordinator)
    }

    override val startConsentedInstallUseCase: StartConsentedInstallUseCase by lazy {
        StartConsentedInstallUseCase(actualPreviewCoordinator)
    }

    override val launchActualTargetAppUseCase: LaunchActualTargetAppUseCase by lazy {
        LaunchActualTargetAppUseCase(actualPreviewCoordinator)
    }

    override val refreshObservableActualSessionUseCase: RefreshObservableActualSessionUseCase by lazy {
        RefreshObservableActualSessionUseCase(actualPreviewCoordinator)
    }

    override val runtimeInstrumentationRepository: RuntimeInstrumentationRepository by lazy {
        LocalRuntimeInstrumentationRepository(
            database = database,
            logger = logger,
            dispatchers = dispatchers,
        )
    }

    override val boundedRuntimeCollector: BoundedRuntimeCollector by lazy {
        BoundedRuntimeCollector(
            repository = runtimeInstrumentationRepository,
            dispatchers = dispatchers,
            logger = logger,
        )
    }

    override val runtimeInstrumentationCoordinator: RuntimeInstrumentationCoordinator by lazy {
        RuntimeInstrumentationCoordinator(
            providers = listOf(
                OsSessionTelemetryProvider(
                    context = appContext,
                    platformBridge = actualPreviewPlatformBridge,
                    ioDispatcher = dispatchers.io,
                ),
                AuthorizedDebugTargetProbeProvider(
                    context = appContext,
                    platformBridge = actualPreviewPlatformBridge,
                    ioDispatcher = dispatchers.io,
                ),
            ),
            collector = boundedRuntimeCollector,
            repository = runtimeInstrumentationRepository,
        )
    }

    override val runtimeTraceExporter: RuntimeTraceExporter by lazy {
        RuntimeTraceExporter(
            context = appContext,
            dispatchers = dispatchers,
        )
    }

    override val observeRuntimeSessionsUseCase: ObserveRuntimeSessionsUseCase by lazy {
        ObserveRuntimeSessionsUseCase(runtimeInstrumentationRepository)
    }

    override val observeRuntimeEventsUseCase: ObserveRuntimeEventsUseCase by lazy {
        ObserveRuntimeEventsUseCase(runtimeInstrumentationRepository)
    }

    override val observeLiveCollectorSnapshotUseCase: ObserveLiveCollectorSnapshotUseCase by lazy {
        ObserveLiveCollectorSnapshotUseCase(boundedRuntimeCollector)
    }

    override val negotiateRuntimeCapabilitiesUseCase: NegotiateRuntimeCapabilitiesUseCase by lazy {
        NegotiateRuntimeCapabilitiesUseCase(runtimeInstrumentationCoordinator)
    }

    override val buildRuntimeConsentRequestUseCase: BuildRuntimeConsentRequestUseCase by lazy {
        BuildRuntimeConsentRequestUseCase(runtimeInstrumentationCoordinator)
    }

    override val startRuntimeInstrumentationUseCase: StartRuntimeInstrumentationUseCase by lazy {
        StartRuntimeInstrumentationUseCase(runtimeInstrumentationCoordinator)
    }

    override val pauseRuntimeInstrumentationUseCase: PauseRuntimeInstrumentationUseCase by lazy {
        PauseRuntimeInstrumentationUseCase(runtimeInstrumentationCoordinator)
    }

    override val resumeRuntimeInstrumentationUseCase: ResumeRuntimeInstrumentationUseCase by lazy {
        ResumeRuntimeInstrumentationUseCase(runtimeInstrumentationCoordinator)
    }

    override val stopRuntimeInstrumentationUseCase: StopRuntimeInstrumentationUseCase by lazy {
        StopRuntimeInstrumentationUseCase(runtimeInstrumentationCoordinator)
    }

    override val reconcileRuntimeSessionsUseCase: ReconcileRuntimeSessionsUseCase by lazy {
        ReconcileRuntimeSessionsUseCase(runtimeInstrumentationCoordinator)
    }

    override val clearRuntimeTracesUseCase: ClearRuntimeTracesUseCase by lazy {
        ClearRuntimeTracesUseCase(runtimeInstrumentationRepository)
    }

    override val exportRuntimeTracesUseCase: ExportRuntimeTracesUseCase by lazy {
        ExportRuntimeTracesUseCase(
            repository = runtimeInstrumentationRepository,
            exporter = runtimeTraceExporter,
        )
    }
}
