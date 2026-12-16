package com.example.data.repositories

import androidx.room.withTransaction
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.logging.LogLevel
import com.example.core.model.ActivityEventRecord
import com.example.core.model.AnalysisJobRecord
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectAnalysisStatus
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectId
import com.example.core.model.ProjectLifecycleState
import com.example.core.storage.WorkspaceStorageManager
import com.example.data.database.ActivityEventDao
import com.example.data.database.ActivityEventEntity
import com.example.data.database.AnalysisJobDao
import com.example.data.database.AnalysisJobEntity
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.ExtractedArtifactDao
import com.example.data.database.ExtractedArtifactEntity
import com.example.data.database.ExtractionReportDao
import com.example.data.database.ExtractionReportEntity
import com.example.data.database.ProjectArtifactDao
import com.example.data.database.ProjectArtifactEntity
import com.example.data.database.ProjectDao
import com.example.data.database.ProjectEntity
import com.example.domain.repositories.ProjectRepository
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class LocalProjectRepository(
    private val database: ApkInspectorDatabase,
    private val projectDao: ProjectDao,
    private val projectArtifactDao: ProjectArtifactDao,
    private val analysisJobDao: AnalysisJobDao,
    private val activityEventDao: ActivityEventDao,
    private val storageManager: WorkspaceStorageManager,
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
    private val extractedArtifactDao: ExtractedArtifactDao = database.extractedArtifactDao(),
    private val extractionReportDao: ExtractionReportDao = database.extractionReportDao(),
) : ProjectRepository {

    override fun observeProjects(): Flow<List<InspectorProject>> =
        projectDao.observeAllProjects().map { entities -> entities.map { it.toDomain() } }

    override fun observeProjectCount(): Flow<Int> = projectDao.observeProjectCount()

    override fun observeAllSessions(): Flow<List<AnalysisJobRecord>> = combine(
        analysisJobDao.observeAllJobs(),
        projectDao.observeAllProjects(),
    ) { jobs, projects ->
        val projectNames = projects.associate { it.id to it.name }
        jobs.map { entity -> entity.toDomain(projectName = projectNames[entity.projectId]) }
    }

    override fun observeJobsForProject(projectId: ProjectId): Flow<List<AnalysisJobRecord>> =
        analysisJobDao.observeJobsForProject(projectId.value).map { list -> list.map { it.toDomain() } }

    override fun observeProjectArtifacts(projectId: ProjectId): Flow<List<ProjectArtifact>> =
        projectArtifactDao.observeArtifactsForProject(projectId.value).map { list -> list.map { it.toDomain() } }

    override fun observeLatestExtractionReport(projectId: ProjectId): Flow<ExtractionReport?> =
        extractionReportDao.observeLatestReport(projectId.value).map { it?.toDomain() }

    override fun observeExtractionReports(projectId: ProjectId): Flow<List<ExtractionReport>> =
        extractionReportDao.observeAllReportsForProject(projectId.value).map { list -> list.map { it.toDomain() } }

    override fun observeExtractedArtifacts(
        projectId: ProjectId,
        extractionVersion: Int,
    ): Flow<List<ExtractedArtifactRecord>> =
        extractedArtifactDao.observeArtifactsForVersion(projectId.value, extractionVersion)
            .map { list -> list.map { it.toDomain() } }

    override fun observeRecentActivity(limit: Int): Flow<List<ActivityEventRecord>> =
        activityEventDao.observeRecentActivity(limit).map { list -> list.map { it.toDomain() } }

    override suspend fun getProject(projectId: ProjectId): AppResult<InspectorProject?> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not load project record from local database.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                projectDao.getProjectById(projectId.value)?.toDomain()
            }
        }

    override suspend fun getProjectArtifacts(projectId: ProjectId): AppResult<List<ProjectArtifact>> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not load project artifacts from local database.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                projectArtifactDao.getArtifactsForProject(projectId.value).map { it.toDomain() }
            }
        }

    override suspend fun getExtractedArtifacts(
        projectId: ProjectId,
        extractionVersion: Int,
    ): AppResult<List<ExtractedArtifactRecord>> = withContext(dispatchers.io) {
        runCatchingAppResult(
            errorMapper = { throwable ->
                AppError.StorageUnavailable(
                    userMessage = "Could not load extracted artifact registry from local database.",
                    technicalDetail = throwable.javaClass.simpleName,
                    cause = throwable,
                ).also { logger.logError(TAG, it) }
            },
        ) {
            extractedArtifactDao.getArtifactsForVersion(projectId.value, extractionVersion)
                .map { it.toDomain() }
        }
    }

    override suspend fun saveProject(project: InspectorProject): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not save project record to local database.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                projectDao.upsertProject(ProjectEntity.fromDomain(project))
                logger.log(LogLevel.INFO, TAG, "Indexed local project record id=${project.id.value}")
            }
        }

    override suspend fun saveImportedProject(
        project: InspectorProject,
        artifacts: List<ProjectArtifact>,
        importSession: AnalysisJobRecord,
        activityDetail: String,
    ): AppResult<Unit> = withContext(dispatchers.io) {
        runCatchingAppResult(
            errorMapper = { throwable ->
                AppError.StorageUnavailable(
                    userMessage = "Failed to save imported project and artifact records to the local database.",
                    technicalDetail = throwable.javaClass.simpleName,
                    cause = throwable,
                ).also { logger.logError(TAG, it) }
            },
        ) {
            database.withTransaction {
                projectDao.upsertProject(ProjectEntity.fromDomain(project))
                if (artifacts.isNotEmpty()) {
                    projectArtifactDao.insertArtifacts(artifacts.map { ProjectArtifactEntity.fromDomain(it) })
                }
                analysisJobDao.upsertJob(AnalysisJobEntity.fromDomain(importSession))
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = "APK Imported",
                        detail = activityDetail,
                        timestampEpochMs = project.createdAtEpochMs,
                    ),
                )
            }
            logger.log(
                LogLevel.INFO,
                TAG,
                "Saved imported project id=${project.id.value} with ${artifacts.size} artifact(s)",
            )
        }
    }

    override suspend fun saveExtractionOutcome(
        report: ExtractionReport,
        artifacts: List<ExtractedArtifactRecord>,
        extractionJob: AnalysisJobRecord,
        updateProjectLatestVersion: Boolean,
        activityDetail: String,
    ): AppResult<Unit> = withContext(dispatchers.io) {
        runCatchingAppResult(
            errorMapper = { throwable ->
                AppError.StorageUnavailable(
                    userMessage = "Failed to persist extraction report and artifact registry to the local database.",
                    technicalDetail = throwable.javaClass.simpleName,
                    cause = throwable,
                ).also { logger.logError(TAG, it) }
            },
        ) {
            database.withTransaction {
                extractionReportDao.upsertReport(ExtractionReportEntity.fromDomain(report))
                if (artifacts.isNotEmpty()) {
                    extractedArtifactDao.insertArtifacts(artifacts.map { ExtractedArtifactEntity.fromDomain(it) })
                }
                if (updateProjectLatestVersion) {
                    projectDao.updateExtractionState(
                        projectId = report.projectId.value,
                        extractionStatus = report.status.name,
                        latestVersion = report.extractionVersion,
                        analysisStatus = ProjectAnalysisStatus.INDEXED.name,
                    )
                } else {
                    projectDao.updateExtractionStatusOnly(
                        projectId = report.projectId.value,
                        extractionStatus = report.status.name,
                    )
                }
                analysisJobDao.upsertJob(AnalysisJobEntity.fromDomain(extractionJob))
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = if (updateProjectLatestVersion) "APK Extracted" else "Extraction ${report.status.label}",
                        detail = activityDetail,
                        timestampEpochMs = report.completedAtEpochMs ?: report.startedAtEpochMs,
                    ),
                )
            }
            logger.log(
                LogLevel.INFO,
                TAG,
                "Persisted extraction report=${report.reportId} status=${report.status.name} version=v${report.extractionVersion} artifacts=${artifacts.size}",
            )
        }
    }

    override suspend fun renameProject(projectId: ProjectId, newName: String): AppResult<Unit> =
        withContext(dispatchers.io) {
            val trimmed = newName.trim()
            if (trimmed.isEmpty() || trimmed.length > 80) {
                return@withContext AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Project name must be between 1 and 80 characters.",
                        technicalDetail = "invalid_project_name_length",
                    ),
                )
            }
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not rename local project record.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                val now = System.currentTimeMillis()
                projectDao.renameProject(projectId.value, trimmed, now)
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = "Project Renamed",
                        detail = "Updated project label to \"$trimmed\".",
                        timestampEpochMs = now,
                    ),
                )
                logger.log(LogLevel.INFO, TAG, "Renamed project id=${projectId.value}")
            }
        }

    override suspend fun touchProjectOpened(projectId: ProjectId): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult {
                projectDao.touchProjectOpened(projectId.value, System.currentTimeMillis())
            }
        }

    override suspend fun removeProjectFromList(projectId: ProjectId): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not remove project from the local project index.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                val existingName = projectDao.getProjectById(projectId.value)?.name ?: projectId.value
                projectDao.deleteProjectById(projectId.value)
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = "Project Removed",
                        detail = "Removed \"$existingName\" from the project list (original APK untouched).",
                        timestampEpochMs = System.currentTimeMillis(),
                    ),
                )
                logger.log(LogLevel.INFO, TAG, "Removed project entry id=${projectId.value} from list")
            }
        }

    override suspend fun deleteProjectWorkingData(projectId: ProjectId): AppResult<Unit> =
        withContext(dispatchers.io) {
            val storageOutcome = storageManager.deleteProjectWorkspace(projectId.value)
            if (storageOutcome is AppResult.Failure) {
                logger.logError(TAG, storageOutcome.error)
                return@withContext storageOutcome
            }
            runCatchingAppResult {
                val existingName = projectDao.getProjectById(projectId.value)?.name ?: projectId.value
                projectDao.markWorkingDataCleared(
                    projectId = projectId.value,
                    state = ProjectLifecycleState.WORKING_DATA_CLEARED.name,
                )
                projectArtifactDao.deleteArtifactsForProject(projectId.value)
                extractedArtifactDao.deleteArtifactsForProject(projectId.value)
                extractionReportDao.deleteReportsForProject(projectId.value)
                database.decompilerDao().deleteJobsForProject(projectId.value)
                database.decompilerDao().deleteMappingsForProject(projectId.value)
                database.explorerDao().deleteSearchIndexEntriesForProject(projectId.value)
                database.explorerDao().deleteSearchIndexMetaForProject(projectId.value)
                database.explorerDao().deleteProjectState(projectId.value)
                database.previewDao().deleteSessionForProject(projectId.value)
                database.actualPreviewDao().deleteScreenshotsForProject(projectId.value)
                database.actualPreviewDao().deleteSessionForProject(projectId.value)
                database.runtimeInstrumentationDao().deleteEventsForProject(projectId.value)
                database.runtimeInstrumentationDao().deleteSessionsForProject(projectId.value)
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = "Working Data Deleted",
                        detail = "Cleared app-private working copy for \"$existingName\". Original source file untouched.",
                        timestampEpochMs = System.currentTimeMillis(),
                    ),
                )
                logger.log(LogLevel.INFO, TAG, "Deleted app-private working data for id=${projectId.value}")
            }
        }

    override suspend fun deleteProject(projectId: ProjectId): AppResult<Unit> =
        withContext(dispatchers.io) {
            val storageOutcome = storageManager.deleteProjectWorkspace(projectId.value)
            if (storageOutcome is AppResult.Failure) {
                logger.logError(TAG, storageOutcome.error)
                return@withContext storageOutcome
            }
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not delete project record from local database.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                projectDao.deleteProjectById(projectId.value)
                logger.log(LogLevel.INFO, TAG, "Removed local project record id=${projectId.value}")
            }
        }

    override suspend fun recordActivity(actionTitle: String, detail: String): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult {
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = actionTitle,
                        detail = detail,
                        timestampEpochMs = System.currentTimeMillis(),
                    ),
                )
            }
        }

    override suspend fun clearAllLocalData(): AppResult<Unit> =
        withContext(dispatchers.io) {
            val storageResult = storageManager.clearAllWorkspaces()
            if (storageResult is AppResult.Failure) {
                logger.logError(TAG, storageResult.error)
                return@withContext storageResult
            }
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Could not clear local database records.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    ).also { logger.logError(TAG, it) }
                },
            ) {
                database.explorerDao().clearAllSearchIndexEntries()
                database.explorerDao().clearAllSearchIndexMeta()
                database.explorerDao().clearAllBookmarks()
                database.explorerDao().clearAllRecentItems()
                database.explorerDao().clearAllRecentSearches()
                database.explorerDao().clearAllProjectStates()
                database.previewDao().clearAllSessions()
                database.actualPreviewDao().clearAllScreenshots()
                database.actualPreviewDao().clearAllSessions()
                database.runtimeInstrumentationDao().clearAllEvents()
                database.runtimeInstrumentationDao().clearAllSessions()
                database.decompilerDao().clearAllDecompilationJobs()
                database.decompilerDao().clearAllMappings()
                extractedArtifactDao.clearAllExtractedArtifacts()
                extractionReportDao.clearAllReports()
                projectArtifactDao.clearAllArtifacts()
                analysisJobDao.clearAllJobs()
                projectDao.clearAllProjects()
                activityEventDao.clearAllEvents()
                activityEventDao.insertEvent(
                    ActivityEventEntity(
                        actionTitle = "Local Data Cleared",
                        detail = "Cleared indexed projects, sessions, working files, and diagnostic logs.",
                        timestampEpochMs = System.currentTimeMillis(),
                    ),
                )
                logger.log(LogLevel.INFO, TAG, "Cleared all local workstation data by user confirmation")
            }
        }

    companion object {
        private const val TAG = "ProjectRepository"
    }
}
