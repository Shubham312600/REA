package com.example.data.database

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import com.example.core.model.ProjectId
import com.example.explorer.ExplorerBookmark
import com.example.explorer.ExplorerBookmarkType
import com.example.explorer.ExplorerDocumentKind
import com.example.explorer.ExplorerFormat
import com.example.explorer.ExplorerPreferences
import com.example.explorer.ExplorerRecentEntry
import com.example.explorer.ExplorerRecentType
import com.example.explorer.search.RecentSearchRecord
import com.example.explorer.search.SearchIndexMeta
import com.example.explorer.search.SearchMatchMode
import com.example.explorer.search.SearchResultItem
import com.example.explorer.search.SearchScope
import org.json.JSONArray

@Entity(
    tableName = "search_index_meta",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
)
data class SearchIndexMetaEntity(
    @PrimaryKey
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "index_fingerprint")
    val indexFingerprint: String,
    @ColumnInfo(name = "schema_version")
    val schemaVersion: Int,
    @ColumnInfo(name = "extraction_version")
    val extractionVersion: Int,
    @ColumnInfo(name = "decompilation_job_id")
    val decompilationJobId: String?,
    @ColumnInfo(name = "decompilation_cache_key")
    val decompilationCacheKey: String?,
    @ColumnInfo(name = "provider_id")
    val providerId: String?,
    @ColumnInfo(name = "provider_version")
    val providerVersion: String?,
    @ColumnInfo(name = "total_entries")
    val totalEntries: Int,
    @ColumnInfo(name = "build_duration_ms")
    val buildDurationMs: Long,
    @ColumnInfo(name = "built_at_epoch_ms")
    val builtAtEpochMs: Long,
) {
    fun toDomain(): SearchIndexMeta = SearchIndexMeta(
        projectId = ProjectId(projectId),
        indexFingerprint = indexFingerprint,
        schemaVersion = schemaVersion,
        extractionVersion = extractionVersion,
        decompilationJobId = decompilationJobId,
        decompilationCacheKey = decompilationCacheKey,
        providerId = providerId,
        providerVersion = providerVersion,
        totalEntries = totalEntries,
        buildDurationMs = buildDurationMs,
        builtAtEpochMs = builtAtEpochMs,
    )

    companion object {
        fun fromDomain(meta: SearchIndexMeta): SearchIndexMetaEntity = SearchIndexMetaEntity(
            projectId = meta.projectId.value,
            indexFingerprint = meta.indexFingerprint,
            schemaVersion = meta.schemaVersion,
            extractionVersion = meta.extractionVersion,
            decompilationJobId = meta.decompilationJobId,
            decompilationCacheKey = meta.decompilationCacheKey,
            providerId = meta.providerId,
            providerVersion = meta.providerVersion,
            totalEntries = meta.totalEntries,
            buildDurationMs = meta.buildDurationMs,
            builtAtEpochMs = meta.builtAtEpochMs,
        )
    }
}

@Entity(
    tableName = "search_index_entries",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["project_id", "scope"]),
        Index(value = ["project_id", "searchable_lower"]),
        Index(value = ["project_id", "dex_origin"]),
    ],
)
data class SearchIndexEntryEntity(
    @PrimaryKey(autoGenerate = true)
    @ColumnInfo(name = "id")
    val id: Long = 0L,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "scope")
    val scope: String,
    @ColumnInfo(name = "document_id")
    val documentId: String,
    @ColumnInfo(name = "document_kind")
    val documentKind: String,
    @ColumnInfo(name = "target_format")
    val targetFormat: String,
    @ColumnInfo(name = "class_or_file_label")
    val classOrFileLabel: String,
    @ColumnInfo(name = "package_name")
    val packageName: String?,
    @ColumnInfo(name = "context_label")
    val contextLabel: String?,
    @ColumnInfo(name = "dex_origin")
    val dexOrigin: String?,
    @ColumnInfo(name = "visibility")
    val visibility: String,
    @ColumnInfo(name = "symbol_id")
    val symbolId: String?,
    @ColumnInfo(name = "line_number")
    val lineNumber: Int?,
    @ColumnInfo(name = "location_label")
    val locationLabel: String,
    @ColumnInfo(name = "location_resolvable")
    val locationResolvable: Boolean,
    @ColumnInfo(name = "searchable_text")
    val searchableText: String,
    @ColumnInfo(name = "searchable_lower")
    val searchableLower: String,
    @ColumnInfo(name = "snippet")
    val snippet: String,
) {
    fun toResultItem(): SearchResultItem = SearchResultItem(
        resultId = "res_$id",
        scope = runCatching { SearchScope.valueOf(scope) }.getOrDefault(SearchScope.CLASS_PACKAGE),
        documentId = documentId,
        documentKind = runCatching { ExplorerDocumentKind.valueOf(documentKind) }
            .getOrDefault(ExplorerDocumentKind.CLASS),
        targetFormat = runCatching { ExplorerFormat.valueOf(targetFormat) }
            .getOrDefault(ExplorerFormat.JAVA_LIKE_RECONSTRUCTED),
        matchedText = searchableText,
        snippet = snippet,
        classOrFileLabel = classOrFileLabel,
        packageName = packageName,
        contextLabel = contextLabel,
        dexOrigin = dexOrigin,
        visibility = visibility.takeIf { it != "NONE" },
        symbolId = symbolId,
        lineNumber = lineNumber,
        locationLabel = locationLabel,
        locationResolvable = locationResolvable,
    )
}

@Entity(
    tableName = "explorer_bookmarks",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["project_id", "created_at_epoch_ms"])],
)
data class ExplorerBookmarkEntity(
    @PrimaryKey
    @ColumnInfo(name = "bookmark_id")
    val bookmarkId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "target_type")
    val targetType: String,
    @ColumnInfo(name = "document_id")
    val documentId: String,
    @ColumnInfo(name = "symbol_id")
    val symbolId: String?,
    @ColumnInfo(name = "title")
    val title: String,
    @ColumnInfo(name = "subtitle")
    val subtitle: String,
    @ColumnInfo(name = "dex_origin")
    val dexOrigin: String?,
    @ColumnInfo(name = "format")
    val format: String?,
    @ColumnInfo(name = "line_number")
    val lineNumber: Int?,
    @ColumnInfo(name = "created_at_epoch_ms")
    val createdAtEpochMs: Long,
) {
    fun toDomain(): ExplorerBookmark = ExplorerBookmark(
        bookmarkId = bookmarkId,
        projectId = ProjectId(projectId),
        targetType = runCatching { ExplorerBookmarkType.valueOf(targetType) }
            .getOrDefault(ExplorerBookmarkType.CLASS),
        documentId = documentId,
        symbolId = symbolId,
        title = title,
        subtitle = subtitle,
        dexOrigin = dexOrigin,
        format = format?.let { runCatching { ExplorerFormat.valueOf(it) }.getOrNull() },
        lineNumber = lineNumber,
        createdAtEpochMs = createdAtEpochMs,
    )

    companion object {
        fun fromDomain(bookmark: ExplorerBookmark): ExplorerBookmarkEntity = ExplorerBookmarkEntity(
            bookmarkId = bookmark.bookmarkId,
            projectId = bookmark.projectId.value,
            targetType = bookmark.targetType.name,
            documentId = bookmark.documentId,
            symbolId = bookmark.symbolId,
            title = bookmark.title,
            subtitle = bookmark.subtitle,
            dexOrigin = bookmark.dexOrigin,
            format = bookmark.format?.name,
            lineNumber = bookmark.lineNumber,
            createdAtEpochMs = bookmark.createdAtEpochMs,
        )
    }
}

@Entity(
    tableName = "explorer_recent_items",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["project_id", "visited_at_epoch_ms"])],
)
data class ExplorerRecentItemEntity(
    @PrimaryKey
    @ColumnInfo(name = "entry_id")
    val entryId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "entry_type")
    val entryType: String,
    @ColumnInfo(name = "document_id")
    val documentId: String,
    @ColumnInfo(name = "symbol_id")
    val symbolId: String?,
    @ColumnInfo(name = "title")
    val title: String,
    @ColumnInfo(name = "subtitle")
    val subtitle: String,
    @ColumnInfo(name = "dex_origin")
    val dexOrigin: String?,
    @ColumnInfo(name = "format")
    val format: String?,
    @ColumnInfo(name = "line_number")
    val lineNumber: Int?,
    @ColumnInfo(name = "visited_at_epoch_ms")
    val visitedAtEpochMs: Long,
) {
    fun toDomain(): ExplorerRecentEntry = ExplorerRecentEntry(
        entryId = entryId,
        projectId = ProjectId(projectId),
        entryType = runCatching { ExplorerRecentType.valueOf(entryType) }
            .getOrDefault(ExplorerRecentType.FILE),
        documentId = documentId,
        symbolId = symbolId,
        title = title,
        subtitle = subtitle,
        dexOrigin = dexOrigin,
        format = format?.let { runCatching { ExplorerFormat.valueOf(it) }.getOrNull() },
        lineNumber = lineNumber,
        visitedAtEpochMs = visitedAtEpochMs,
    )

    companion object {
        fun fromDomain(entry: ExplorerRecentEntry): ExplorerRecentItemEntity = ExplorerRecentItemEntity(
            entryId = entry.entryId,
            projectId = entry.projectId.value,
            entryType = entry.entryType.name,
            documentId = entry.documentId,
            symbolId = entry.symbolId,
            title = entry.title,
            subtitle = entry.subtitle,
            dexOrigin = entry.dexOrigin,
            format = entry.format?.name,
            lineNumber = entry.lineNumber,
            visitedAtEpochMs = entry.visitedAtEpochMs,
        )
    }
}

@Entity(
    tableName = "recent_searches",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["project_id", "executed_at_epoch_ms"])],
)
data class RecentSearchEntity(
    @PrimaryKey
    @ColumnInfo(name = "search_id")
    val searchId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "query_text")
    val queryText: String,
    @ColumnInfo(name = "scopes_csv")
    val scopesCsv: String,
    @ColumnInfo(name = "match_mode")
    val matchMode: String,
    @ColumnInfo(name = "case_sensitive")
    val caseSensitive: Boolean,
    @ColumnInfo(name = "result_count")
    val resultCount: Int,
    @ColumnInfo(name = "executed_at_epoch_ms")
    val executedAtEpochMs: Long,
) {
    fun toDomain(): RecentSearchRecord = RecentSearchRecord(
        searchId = searchId,
        projectId = ProjectId(projectId),
        queryText = queryText,
        scopes = scopesCsv.split(',').mapNotNull { token ->
            runCatching { SearchScope.valueOf(token.trim()) }.getOrNull()
        }.toSet().ifEmpty { SearchScope.entries.toSet() },
        matchMode = runCatching { SearchMatchMode.valueOf(matchMode) }.getOrDefault(SearchMatchMode.SUBSTRING),
        caseSensitive = caseSensitive,
        resultCount = resultCount,
        executedAtEpochMs = executedAtEpochMs,
    )

    companion object {
        fun fromDomain(record: RecentSearchRecord): RecentSearchEntity = RecentSearchEntity(
            searchId = record.searchId,
            projectId = record.projectId.value,
            queryText = record.queryText,
            scopesCsv = record.scopes.joinToString(",") { it.name },
            matchMode = record.matchMode.name,
            caseSensitive = record.caseSensitive,
            resultCount = record.resultCount,
            executedAtEpochMs = record.executedAtEpochMs,
        )
    }
}

@Entity(
    tableName = "explorer_project_state",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
)
data class ExplorerProjectStateEntity(
    @PrimaryKey
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "last_document_id")
    val lastDocumentId: String?,
    @ColumnInfo(name = "last_format")
    val lastFormat: String,
    @ColumnInfo(name = "last_symbol_id")
    val lastSymbolId: String?,
    @ColumnInfo(name = "expanded_packages_json")
    val expandedPackagesJson: String,
    @ColumnInfo(name = "font_size_sp")
    val fontSizeSp: Int,
    @ColumnInfo(name = "word_wrap")
    val wordWrap: Boolean,
    @ColumnInfo(name = "show_line_numbers")
    val showLineNumbers: Boolean,
    @ColumnInfo(name = "show_details_panel")
    val showDetailsPanel: Boolean,
    @ColumnInfo(name = "updated_at_epoch_ms")
    val updatedAtEpochMs: Long,
) {
    fun toDomain(): ExplorerPreferences {
        val expanded = runCatching {
            val arr = JSONArray(expandedPackagesJson)
            buildSet {
                for (i in 0 until arr.length()) {
                    val v = arr.optString(i)
                    if (v.isNotEmpty()) add(v)
                }
            }
        }.getOrDefault(emptySet())

        return ExplorerPreferences(
            projectId = ProjectId(projectId),
            lastDocumentId = lastDocumentId,
            lastFormat = runCatching { ExplorerFormat.valueOf(lastFormat) }
                .getOrDefault(ExplorerFormat.JAVA_LIKE_RECONSTRUCTED),
            lastSymbolId = lastSymbolId,
            expandedPackageIds = expanded,
            fontSizeSp = fontSizeSp.coerceIn(10, 20),
            wordWrap = wordWrap,
            showLineNumbers = showLineNumbers,
            showDetailsPanel = showDetailsPanel,
        )
    }

    companion object {
        fun fromDomain(prefs: ExplorerPreferences, updatedAtEpochMs: Long = System.currentTimeMillis()): ExplorerProjectStateEntity =
            ExplorerProjectStateEntity(
                projectId = prefs.projectId.value,
                lastDocumentId = prefs.lastDocumentId,
                lastFormat = prefs.lastFormat.name,
                lastSymbolId = prefs.lastSymbolId,
                expandedPackagesJson = JSONArray(prefs.expandedPackageIds.take(400).toList()).toString(),
                fontSizeSp = prefs.fontSizeSp.coerceIn(10, 20),
                wordWrap = prefs.wordWrap,
                showLineNumbers = prefs.showLineNumbers,
                showDetailsPanel = prefs.showDetailsPanel,
                updatedAtEpochMs = updatedAtEpochMs,
            )
    }
}
