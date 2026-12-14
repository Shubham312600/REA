package com.example

import android.content.Context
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
import com.example.data.repositories.LocalDecompilerRepository
import com.example.data.repositories.LocalDiagnosticsRepository
import com.example.data.repositories.LocalProjectRepository
import com.example.data.repositories.LocalSettingsRepository
import com.example.decompiler.BuiltInPureKotlinDecompilerProvider
import com.example.decompiler.DecompilationEngine
import com.example.decompiler.DecompilerProviderRegistry
import com.example.domain.repositories.DecompilerRepository
import com.example.domain.repositories.DiagnosticsRepository
import com.example.domain.repositories.ProjectRepository
import com.example.domain.repositories.SettingsRepository
import com.example.domain.usecases.ClearAllLocalDataUseCase
import com.example.domain.usecases.DecompileProjectUseCase
import com.example.domain.usecases.DeleteProjectUseCase
import com.example.domain.usecases.DeleteProjectWorkingDataUseCase
import com.example.domain.usecases.ExtractApkUseCase
import com.example.domain.usecases.ImportApkUseCase
import com.example.domain.usecases.ImportMappingFileUseCase
import com.example.domain.usecases.LoadDecodedXmlUseCase
import com.example.domain.usecases.LoadDecompiledSourceUseCase
import com.example.domain.usecases.ObserveAllSessionsUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveDecompiledDexUnitsUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestDecompilationJobUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveMappingFilesUseCase
import com.example.domain.usecases.ObserveProjectArtifactsUseCase
import com.example.domain.usecases.ObserveProjectCountUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRecentActivityUseCase
import com.example.domain.usecases.ObserveSelectedProjectIdUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.RemoveProjectFromListUseCase
import com.example.domain.usecases.RenameProjectUseCase
import com.example.domain.usecases.RunDiagnosticsSelfCheckUseCase
import com.example.domain.usecases.SelectWorkspaceProjectUseCase
import com.example.domain.usecases.SetActiveMappingUseCase
import com.example.domain.usecases.UpdateLoggingSettingsUseCase
import com.example.domain.usecases.UpdateSecurityPresetUseCase
import com.example.domain.usecases.UpdateThemeModeUseCase
import com.example.domain.usecases.UpdateWorkspaceLayoutUseCase
import com.example.domain.usecases.VerifyExtractionIntegrityUseCase
import com.example.extraction.ApkExtractionEngine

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
    val settingsRepository: SettingsRepository
    val diagnosticsRepository: DiagnosticsRepository
    val apkImportEngine: ApkImportEngine
    val apkExtractionEngine: ApkExtractionEngine
    val decompilerProviderRegistry: DecompilerProviderRegistry
    val decompilationEngine: DecompilationEngine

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
}
