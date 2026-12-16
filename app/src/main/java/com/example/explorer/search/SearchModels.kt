package com.example.explorer.search

import com.example.core.model.ProjectId
import com.example.explorer.ExplorerDocumentKind
import com.example.explorer.ExplorerFormat

enum class SearchScope(val label: String, val shortLabel: String) {
    CLASS_PACKAGE("Classes & Packages", "Classes"),
    METHOD_DESCRIPTOR("Methods & Descriptors", "Methods"),
    FIELD_NAME("Fields", "Fields"),
    STRING_CONSTANT("String Constants", "Strings"),
    RESOURCE_NAME_VALUE("Resources (Names & Values)", "Resources"),
    MANIFEST_COMPONENT("Manifest Components", "Manifest"),
    DECOMPILED_TEXT("Decompiled Java-like Text", "Java-like"),
    SMALI_TEXT("Smali Text", "Smali"),
}

enum class SearchMatchMode(val label: String) {
    SUBSTRING("Contains"),
    PREFIX("Starts with"),
    EXACT("Exact"),
    REGEX("Regex"),
}

enum class SearchVisibilityFilter(val label: String) {
    ALL("Any Visibility"),
    PUBLIC("public"),
    PROTECTED("protected"),
    PRIVATE("private"),
    PACKAGE_PRIVATE("package-private"),
}

enum class SearchArtifactFilter(val label: String) {
    ALL("All Types"),
    CLASS("Classes"),
    MANIFEST("Manifest"),
    RESOURCE("Resources & XML"),
}

data class SearchQuery(
    val text: String,
    val scopes: Set<SearchScope> = SearchScope.entries.toSet(),
    val matchMode: SearchMatchMode = SearchMatchMode.SUBSTRING,
    val caseSensitive: Boolean = false,
    val dexFilter: String? = null,
    val packagePrefixFilter: String = "",
    val artifactFilter: SearchArtifactFilter = SearchArtifactFilter.ALL,
    val visibilityFilter: SearchVisibilityFilter = SearchVisibilityFilter.ALL,
    val pageLimit: Int = DEFAULT_PAGE_SIZE,
) {
    companion object {
        const val DEFAULT_PAGE_SIZE = 60
        const val MAX_INDEXED_MATCH_SCAN = 2_500
    }
}

data class SearchResultItem(
    val resultId: String,
    val scope: SearchScope,
    val documentId: String,
    val documentKind: ExplorerDocumentKind,
    val targetFormat: ExplorerFormat,
    val matchedText: String,
    val snippet: String,
    val classOrFileLabel: String,
    val packageName: String?,
    val contextLabel: String?,
    val dexOrigin: String?,
    val visibility: String?,
    val symbolId: String?,
    /** 1-based line number strictly when resolvable; null when exact line metadata is absent. */
    val lineNumber: Int?,
    val locationLabel: String,
    val locationResolvable: Boolean,
)

data class RecentSearchRecord(
    val searchId: String,
    val projectId: ProjectId,
    val queryText: String,
    val scopes: Set<SearchScope>,
    val matchMode: SearchMatchMode,
    val caseSensitive: Boolean,
    val resultCount: Int,
    val executedAtEpochMs: Long,
)

data class SearchIndexMeta(
    val projectId: ProjectId,
    val indexFingerprint: String,
    val schemaVersion: Int,
    val extractionVersion: Int,
    val decompilationJobId: String?,
    val decompilationCacheKey: String?,
    val providerId: String?,
    val providerVersion: String?,
    val totalEntries: Int,
    val buildDurationMs: Long,
    val builtAtEpochMs: Long,
)

sealed interface SearchUiState {
    data object Idle : SearchUiState

    data class Indexing(
        val stageLabel: String,
        val processedUnits: Int,
        val totalUnits: Int,
    ) : SearchUiState {
        val progressFraction: Float?
            get() = if (totalUnits > 0) (processedUnits.toFloat() / totalUnits.toFloat()).coerceIn(0f, 1f) else null
    }

    data class Searching(
        val queryText: String,
    ) : SearchUiState

    data class Results(
        val queryText: String,
        val items: List<SearchResultItem>,
        val totalMatchedCount: Int,
        val hasMore: Boolean,
        val isPartialTruncated: Boolean,
        val truncationReason: String? = null,
        val elapsedMs: Long,
    ) : SearchUiState

    data class NoResults(
        val queryText: String,
        val elapsedMs: Long,
    ) : SearchUiState

    data class Failed(
        val userMessage: String,
        val technicalDetail: String? = null,
    ) : SearchUiState
}
