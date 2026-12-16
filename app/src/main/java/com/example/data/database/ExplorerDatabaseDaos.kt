package com.example.data.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ExplorerDao {

    // Search index meta
    @Query("SELECT * FROM search_index_meta WHERE project_id = :projectId LIMIT 1")
    suspend fun getSearchIndexMeta(projectId: String): SearchIndexMetaEntity?

    @Query("SELECT * FROM search_index_meta WHERE project_id = :projectId LIMIT 1")
    fun observeSearchIndexMeta(projectId: String): Flow<SearchIndexMetaEntity?>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSearchIndexMeta(meta: SearchIndexMetaEntity)

    // Search index entries
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertSearchIndexEntries(entries: List<SearchIndexEntryEntity>)

    @Query("DELETE FROM search_index_entries WHERE project_id = :projectId")
    suspend fun deleteSearchIndexEntriesForProject(projectId: String)

    @Query("DELETE FROM search_index_meta WHERE project_id = :projectId")
    suspend fun deleteSearchIndexMetaForProject(projectId: String)

    @Query(
        """
        SELECT * FROM search_index_entries
        WHERE project_id = :projectId
          AND scope IN (:scopes)
          AND (:dexFilter IS NULL OR dex_origin = :dexFilter)
          AND searchable_lower LIKE :likePattern ESCAPE '\'
        ORDER BY id ASC
        LIMIT :limit OFFSET :offset
        """,
    )
    suspend fun queryIndexByLike(
        projectId: String,
        scopes: List<String>,
        dexFilter: String?,
        likePattern: String,
        limit: Int,
        offset: Int,
    ): List<SearchIndexEntryEntity>

    @Query(
        """
        SELECT * FROM search_index_entries
        WHERE project_id = :projectId
          AND scope IN (:scopes)
          AND (:dexFilter IS NULL OR dex_origin = :dexFilter)
        ORDER BY id ASC
        LIMIT :limit OFFSET :offset
        """,
    )
    suspend fun scanIndexSlice(
        projectId: String,
        scopes: List<String>,
        dexFilter: String?,
        limit: Int,
        offset: Int,
    ): List<SearchIndexEntryEntity>

    // Bookmarks
    @Query("SELECT * FROM explorer_bookmarks WHERE project_id = :projectId ORDER BY created_at_epoch_ms DESC")
    fun observeBookmarks(projectId: String): Flow<List<ExplorerBookmarkEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertBookmark(bookmark: ExplorerBookmarkEntity)

    @Query("DELETE FROM explorer_bookmarks WHERE project_id = :projectId AND bookmark_id = :bookmarkId")
    suspend fun deleteBookmark(projectId: String, bookmarkId: String)

    // Recent files & symbols
    @Query("SELECT * FROM explorer_recent_items WHERE project_id = :projectId ORDER BY visited_at_epoch_ms DESC LIMIT :limit")
    fun observeRecentItems(projectId: String, limit: Int = 30): Flow<List<ExplorerRecentItemEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRecentItem(item: ExplorerRecentItemEntity)

    @Query("DELETE FROM explorer_recent_items WHERE project_id = :projectId AND entry_id NOT IN (SELECT entry_id FROM explorer_recent_items WHERE project_id = :projectId ORDER BY visited_at_epoch_ms DESC LIMIT :keepCount)")
    suspend fun trimRecentItems(projectId: String, keepCount: Int = 40)

    // Recent searches
    @Query("SELECT * FROM recent_searches WHERE project_id = :projectId ORDER BY executed_at_epoch_ms DESC LIMIT :limit")
    fun observeRecentSearches(projectId: String, limit: Int = 20): Flow<List<RecentSearchEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRecentSearch(search: RecentSearchEntity)

    @Query("DELETE FROM recent_searches WHERE project_id = :projectId")
    suspend fun clearRecentSearches(projectId: String)

    // Explorer project state & display preferences
    @Query("SELECT * FROM explorer_project_state WHERE project_id = :projectId LIMIT 1")
    fun observeProjectState(projectId: String): Flow<ExplorerProjectStateEntity?>

    @Query("SELECT * FROM explorer_project_state WHERE project_id = :projectId LIMIT 1")
    suspend fun getProjectState(projectId: String): ExplorerProjectStateEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertProjectState(state: ExplorerProjectStateEntity)

    @Query("DELETE FROM explorer_project_state WHERE project_id = :projectId")
    suspend fun deleteProjectState(projectId: String)

    // Clear all helper
    @Query("DELETE FROM search_index_entries")
    suspend fun clearAllSearchIndexEntries()

    @Query("DELETE FROM search_index_meta")
    suspend fun clearAllSearchIndexMeta()

    @Query("DELETE FROM explorer_bookmarks")
    suspend fun clearAllBookmarks()

    @Query("DELETE FROM explorer_recent_items")
    suspend fun clearAllRecentItems()

    @Query("DELETE FROM recent_searches")
    suspend fun clearAllRecentSearches()

    @Query("DELETE FROM explorer_project_state")
    suspend fun clearAllProjectStates()
}
