package com.example.domain.repositories

import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.data.database.SearchIndexEntryEntity
import com.example.explorer.ExplorerBookmark
import com.example.explorer.ExplorerPreferences
import com.example.explorer.ExplorerRecentEntry
import com.example.explorer.search.RecentSearchRecord
import com.example.explorer.search.SearchIndexMeta
import com.example.explorer.search.SearchMatchMode
import com.example.explorer.search.SearchResultItem
import com.example.explorer.search.SearchScope
import kotlinx.coroutines.flow.Flow

interface ExplorerRepository {
    fun observeSearchIndexMeta(projectId: ProjectId): Flow<SearchIndexMeta?>
    fun observeBookmarks(projectId: ProjectId): Flow<List<ExplorerBookmark>>
    fun observeRecentItems(projectId: ProjectId, limit: Int = 30): Flow<List<ExplorerRecentEntry>>
    fun observeRecentSearches(projectId: ProjectId, limit: Int = 20): Flow<List<RecentSearchRecord>>
    fun observeProjectState(projectId: ProjectId): Flow<ExplorerPreferences?>

    suspend fun getSearchIndexMeta(projectId: ProjectId): AppResult<SearchIndexMeta?>
    suspend fun replaceSearchIndex(
        projectId: ProjectId,
        meta: SearchIndexMeta,
        entries: List<SearchIndexEntryEntity>,
    ): AppResult<Unit>

    suspend fun querySearchEntriesByLike(
        projectId: ProjectId,
        scopes: List<SearchScope>,
        dexFilter: String?,
        likePattern: String,
        limit: Int,
        offset: Int,
    ): AppResult<List<SearchIndexEntryEntity>>

    suspend fun scanSearchEntriesSlice(
        projectId: ProjectId,
        scopes: List<SearchScope>,
        dexFilter: String?,
        limit: Int,
        offset: Int,
    ): AppResult<List<SearchIndexEntryEntity>>

    suspend fun saveBookmark(bookmark: ExplorerBookmark): AppResult<Unit>
    suspend fun removeBookmark(projectId: ProjectId, bookmarkId: String): AppResult<Unit>
    suspend fun recordRecentItem(entry: ExplorerRecentEntry): AppResult<Unit>
    suspend fun recordRecentSearch(search: RecentSearchRecord): AppResult<Unit>
    suspend fun clearRecentSearches(projectId: ProjectId): AppResult<Unit>

    suspend fun getProjectState(projectId: ProjectId): AppResult<ExplorerPreferences?>
    suspend fun saveProjectState(state: ExplorerPreferences): AppResult<Unit>
}
