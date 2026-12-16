package com.example.data.repositories

import androidx.room.withTransaction
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import com.example.core.logging.AppLogger
import com.example.core.model.ProjectId
import com.example.data.database.ApkInspectorDatabase
import com.example.data.database.ExplorerBookmarkEntity
import com.example.data.database.ExplorerDao
import com.example.data.database.ExplorerProjectStateEntity
import com.example.data.database.ExplorerRecentItemEntity
import com.example.data.database.RecentSearchEntity
import com.example.data.database.SearchIndexEntryEntity
import com.example.data.database.SearchIndexMetaEntity
import com.example.domain.repositories.ExplorerRepository
import com.example.explorer.ExplorerBookmark
import com.example.explorer.ExplorerPreferences
import com.example.explorer.ExplorerRecentEntry
import com.example.explorer.search.RecentSearchRecord
import com.example.explorer.search.SearchIndexMeta
import com.example.explorer.search.SearchScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class LocalExplorerRepository(
    private val database: ApkInspectorDatabase,
    private val explorerDao: ExplorerDao = database.explorerDao(),
    private val logger: AppLogger,
    private val dispatchers: DispatcherProvider,
) : ExplorerRepository {

    override fun observeSearchIndexMeta(projectId: ProjectId): Flow<SearchIndexMeta?> =
        explorerDao.observeSearchIndexMeta(projectId.value).map { it?.toDomain() }

    override fun observeBookmarks(projectId: ProjectId): Flow<List<ExplorerBookmark>> =
        explorerDao.observeBookmarks(projectId.value).map { list -> list.map { it.toDomain() } }

    override fun observeRecentItems(projectId: ProjectId, limit: Int): Flow<List<ExplorerRecentEntry>> =
        explorerDao.observeRecentItems(projectId.value, limit).map { list -> list.map { it.toDomain() } }

    override fun observeRecentSearches(projectId: ProjectId, limit: Int): Flow<List<RecentSearchRecord>> =
        explorerDao.observeRecentSearches(projectId.value, limit).map { list -> list.map { it.toDomain() } }

    override fun observeProjectState(projectId: ProjectId): Flow<ExplorerPreferences?> =
        explorerDao.observeProjectState(projectId.value).map { it?.toDomain() }

    override suspend fun getSearchIndexMeta(projectId: ProjectId): AppResult<SearchIndexMeta?> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.getSearchIndexMeta(projectId.value)?.toDomain()
            }
        }

    override suspend fun replaceSearchIndex(
        projectId: ProjectId,
        meta: SearchIndexMeta,
        entries: List<SearchIndexEntryEntity>,
    ): AppResult<Unit> = withContext(dispatchers.io) {
        runCatchingAppResult(errorMapper = ::mapStorageError) {
            database.withTransaction {
                explorerDao.deleteSearchIndexEntriesForProject(projectId.value)
                entries.chunked(400).forEach { batch ->
                    explorerDao.insertSearchIndexEntries(batch)
                }
                explorerDao.upsertSearchIndexMeta(SearchIndexMetaEntity.fromDomain(meta))
            }
        }
    }

    override suspend fun querySearchEntriesByLike(
        projectId: ProjectId,
        scopes: List<SearchScope>,
        dexFilter: String?,
        likePattern: String,
        limit: Int,
        offset: Int,
    ): AppResult<List<SearchIndexEntryEntity>> = withContext(dispatchers.io) {
        if (scopes.isEmpty()) return@withContext AppResult.Success(emptyList())
        runCatchingAppResult(errorMapper = ::mapStorageError) {
            explorerDao.queryIndexByLike(
                projectId = projectId.value,
                scopes = scopes.map { it.name },
                dexFilter = dexFilter,
                likePattern = likePattern,
                limit = limit,
                offset = offset,
            )
        }
    }

    override suspend fun scanSearchEntriesSlice(
        projectId: ProjectId,
        scopes: List<SearchScope>,
        dexFilter: String?,
        limit: Int,
        offset: Int,
    ): AppResult<List<SearchIndexEntryEntity>> = withContext(dispatchers.io) {
        if (scopes.isEmpty()) return@withContext AppResult.Success(emptyList())
        runCatchingAppResult(errorMapper = ::mapStorageError) {
            explorerDao.scanIndexSlice(
                projectId = projectId.value,
                scopes = scopes.map { it.name },
                dexFilter = dexFilter,
                limit = limit,
                offset = offset,
            )
        }
    }

    override suspend fun saveBookmark(bookmark: ExplorerBookmark): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.upsertBookmark(ExplorerBookmarkEntity.fromDomain(bookmark))
            }
        }

    override suspend fun removeBookmark(projectId: ProjectId, bookmarkId: String): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.deleteBookmark(projectId.value, bookmarkId)
            }
        }

    override suspend fun recordRecentItem(entry: ExplorerRecentEntry): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                database.withTransaction {
                    explorerDao.upsertRecentItem(ExplorerRecentItemEntity.fromDomain(entry))
                    explorerDao.trimRecentItems(entry.projectId.value, keepCount = 40)
                }
            }
        }

    override suspend fun recordRecentSearch(search: RecentSearchRecord): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.upsertRecentSearch(RecentSearchEntity.fromDomain(search))
            }
        }

    override suspend fun clearRecentSearches(projectId: ProjectId): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.clearRecentSearches(projectId.value)
            }
        }

    override suspend fun getProjectState(projectId: ProjectId): AppResult<ExplorerPreferences?> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.getProjectState(projectId.value)?.toDomain()
            }
        }

    override suspend fun saveProjectState(state: ExplorerPreferences): AppResult<Unit> =
        withContext(dispatchers.io) {
            runCatchingAppResult(errorMapper = ::mapStorageError) {
                explorerDao.upsertProjectState(ExplorerProjectStateEntity.fromDomain(state))
            }
        }

    private fun mapStorageError(throwable: Throwable): AppError =
        AppError.StorageUnavailable(
            userMessage = "Could not persist or query Code Explorer data in local database.",
            technicalDetail = throwable.javaClass.simpleName,
            cause = throwable,
        ).also { logger.logError(TAG, it) }

    companion object {
        private const val TAG = "ExplorerRepository"
    }
}
