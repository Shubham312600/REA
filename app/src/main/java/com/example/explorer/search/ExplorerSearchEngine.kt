package com.example.explorer.search

import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.data.database.SearchIndexEntryEntity
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.domain.repositories.ExplorerRepository
import com.example.explorer.ExplorerDocumentCatalog
import com.example.explorer.ExplorerDocumentKind
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.util.UUID
import java.util.regex.PatternSyntaxException

/**
 * Executes cancellable, indexed, multi-scope search queries with paging, safe regex validation,
 * case sensitivity, match modes, and explicit truncation/error reporting.
 */
class ExplorerSearchEngine(
    private val searchIndexer: ExplorerSearchIndexer,
    private val explorerRepository: ExplorerRepository,
    private val dispatchers: DispatcherProvider,
) {

    suspend fun search(
        projectId: ProjectId,
        query: SearchQuery,
        extractionReport: ExtractionReport?,
        decompilationJob: DecompilationJobRecord?,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog,
        recordRecent: Boolean = true,
        onProgress: (SearchUiState) -> Unit = {},
    ): SearchUiState = withContext(dispatchers.default) {
        val trimmed = query.text.trim()
        if (trimmed.isEmpty()) {
            return@withContext SearchUiState.Idle
        }
        val activeScopes = query.scopes.ifEmpty { SearchScope.entries.toSet() }

        // Compile & validate regex safely BEFORE querying or saving recent history
        val compiledRegex: Regex? = if (query.matchMode == SearchMatchMode.REGEX) {
            when (val regexCheck = compileSafeRegex(trimmed, query.caseSensitive)) {
                is RegexValidationResult.Invalid -> {
                    return@withContext SearchUiState.Failed(
                        userMessage = regexCheck.userMessage,
                        technicalDetail = regexCheck.technicalDetail,
                    )
                }
                is RegexValidationResult.Valid -> regexCheck.regex
            }
        } else {
            null
        }

        // Ensure index is fresh for this project's extraction & decompilation version
        val metaRes = searchIndexer.ensureIndexBuilt(
            projectId = projectId,
            extractionReport = extractionReport,
            decompilationJob = decompilationJob,
            classes = classes,
            resources = resources,
            catalog = catalog,
            onProgress = onProgress,
        )
        if (metaRes is AppResult.Failure) {
            return@withContext SearchUiState.Failed(
                userMessage = metaRes.error.userMessage,
                technicalDetail = metaRes.error.technicalDetail,
            )
        }

        onProgress(SearchUiState.Searching(trimmed))
        val searchStartMs = System.currentTimeMillis()
        val deadlineEpochMs = searchStartMs + SEARCH_DEADLINE_MS

        val collected = ArrayList<SearchResultItem>(query.pageLimit.coerceAtLeast(SearchQuery.DEFAULT_PAGE_SIZE))
        var scannedCount = 0
        var truncatedByCap = false
        var truncationReason: String? = null
        var dbOffset = 0
        val batchSize = 300
        val scopeList = activeScopes.toList()
        val dexFilter = query.dexFilter?.takeIf { it.isNotBlank() }

        try {
            while (true) {
                currentCoroutineContext().ensureActive()
                if (System.currentTimeMillis() > deadlineEpochMs) {
                    truncatedByCap = true
                    truncationReason = "Search time budget (${SEARCH_DEADLINE_MS}ms) reached; showing partial matches."
                    break
                }
                if (scannedCount >= SearchQuery.MAX_INDEXED_MATCH_SCAN) {
                    truncatedByCap = true
                    truncationReason = "Result scan cap (${SearchQuery.MAX_INDEXED_MATCH_SCAN}) reached; refine filters for exact coverage."
                    break
                }

                val batchRes = if (query.matchMode == SearchMatchMode.REGEX) {
                    explorerRepository.scanSearchEntriesSlice(
                        projectId = projectId,
                        scopes = scopeList,
                        dexFilter = dexFilter,
                        limit = batchSize,
                        offset = dbOffset,
                    )
                } else {
                    explorerRepository.querySearchEntriesByLike(
                        projectId = projectId,
                        scopes = scopeList,
                        dexFilter = dexFilter,
                        likePattern = buildSqlLikePattern(trimmed),
                        limit = batchSize,
                        offset = dbOffset,
                    )
                }

                val batch = when (batchRes) {
                    is AppResult.Success -> batchRes.value
                    is AppResult.Failure -> {
                        return@withContext SearchUiState.Failed(
                            userMessage = batchRes.error.userMessage,
                            technicalDetail = batchRes.error.technicalDetail,
                        )
                    }
                }
                if (batch.isEmpty()) break

                for (entity in batch) {
                    currentCoroutineContext().ensureActive()
                    scannedCount++
                    if (matchesFiltersAndMode(entity, query, trimmed, compiledRegex)) {
                        collected += entity.toResultItem()
                        if (collected.size >= SearchQuery.MAX_INDEXED_MATCH_SCAN) {
                            truncatedByCap = true
                            truncationReason = "Showing up to ${SearchQuery.MAX_INDEXED_MATCH_SCAN} matches; narrow scope or package prefix."
                            break
                        }
                    }
                }

                if (truncatedByCap || batch.size < batchSize) break
                dbOffset += batch.size
            }
        } catch (ce: CancellationException) {
            throw ce
        }

        val elapsedMs = (System.currentTimeMillis() - searchStartMs).coerceAtLeast(1L)

        // Only persist successful non-empty queries into recent searches (never transient failures)
        if (recordRecent) {
            explorerRepository.recordRecentSearch(
                RecentSearchRecord(
                    searchId = "${projectId.value}_${trimmed.lowercase()}_${query.matchMode.name}_${query.caseSensitive}".let {
                        UUID.nameUUIDFromBytes(it.toByteArray()).toString()
                    },
                    projectId = projectId,
                    queryText = trimmed,
                    scopes = activeScopes,
                    matchMode = query.matchMode,
                    caseSensitive = query.caseSensitive,
                    resultCount = collected.size,
                    executedAtEpochMs = System.currentTimeMillis(),
                ),
            )
        }

        return@withContext if (collected.isEmpty()) {
            SearchUiState.NoResults(
                queryText = trimmed,
                elapsedMs = elapsedMs,
            )
        } else {
            val cappedPage = collected.take(query.pageLimit)
            SearchUiState.Results(
                queryText = trimmed,
                items = cappedPage,
                totalMatchedCount = collected.size,
                hasMore = collected.size > cappedPage.size,
                isPartialTruncated = truncatedByCap,
                truncationReason = truncationReason,
                elapsedMs = elapsedMs,
            )
        }
    }

    private fun matchesFiltersAndMode(
        entity: SearchIndexEntryEntity,
        query: SearchQuery,
        trimmed: String,
        compiledRegex: Regex?,
    ): Boolean {
        // Package prefix filter
        val pkgPrefix = query.packagePrefixFilter.trim()
        if (pkgPrefix.isNotEmpty()) {
            val entityPkg = entity.packageName.orEmpty()
            if (!entityPkg.startsWith(pkgPrefix, ignoreCase = !query.caseSensitive)) {
                return false
            }
        }

        // Artifact type filter
        when (query.artifactFilter) {
            SearchArtifactFilter.ALL -> Unit
            SearchArtifactFilter.CLASS -> if (entity.documentKind != ExplorerDocumentKind.CLASS.name) return false
            SearchArtifactFilter.MANIFEST -> if (entity.documentKind != ExplorerDocumentKind.MANIFEST.name) return false
            SearchArtifactFilter.RESOURCE -> {
                if (entity.documentKind != ExplorerDocumentKind.XML_RESOURCE.name &&
                    entity.documentKind != ExplorerDocumentKind.RESOURCE_TABLE.name &&
                    entity.documentKind != ExplorerDocumentKind.TEXT_RESOURCE_OR_ASSET.name
                ) {
                    return false
                }
            }
        }

        // Visibility filter
        if (query.visibilityFilter != SearchVisibilityFilter.ALL) {
            if (entity.visibility != query.visibilityFilter.name) return false
        }

        val candidate = entity.searchableText
        return when (query.matchMode) {
            SearchMatchMode.SUBSTRING -> candidate.contains(trimmed, ignoreCase = !query.caseSensitive)
            SearchMatchMode.PREFIX -> {
                candidate.startsWith(trimmed, ignoreCase = !query.caseSensitive) ||
                    candidate.split(' ', '.', '/').any { token ->
                        token.startsWith(trimmed, ignoreCase = !query.caseSensitive)
                    }
            }
            SearchMatchMode.EXACT -> {
                candidate.equals(trimmed, ignoreCase = !query.caseSensitive) ||
                    candidate.split(' ', '\t').any { token ->
                        token.equals(trimmed, ignoreCase = !query.caseSensitive)
                    }
            }
            SearchMatchMode.REGEX -> compiledRegex?.containsMatchIn(candidate) == true
        }
    }

    private fun buildSqlLikePattern(raw: String): String {
        val escaped = raw.lowercase()
            .replace("\\", "\\\\")
            .replace("%", "\\%")
            .replace("_", "\\_")
        return "%$escaped%"
    }

    companion object {
        private const val SEARCH_DEADLINE_MS = 1_500L
        private const val MAX_REGEX_LENGTH = 128

        private val NESTED_QUANTIFIER_REGEX = Regex("""(\+|\*|\{\d+,?\d*\})\s*\)\s*(\+|\*|\?|\{\d+,?\d*\})""")

        fun compileSafeRegex(pattern: String, caseSensitive: Boolean): RegexValidationResult {
            if (pattern.length > MAX_REGEX_LENGTH) {
                return RegexValidationResult.Invalid(
                    userMessage = "Regex pattern is too long (max $MAX_REGEX_LENGTH characters).",
                    technicalDetail = "regex_too_long=${pattern.length}",
                )
            }
            if (NESTED_QUANTIFIER_REGEX.containsMatchIn(pattern)) {
                return RegexValidationResult.Invalid(
                    userMessage = "Regex rejected: nested quantifiers like (.*)* may cause catastrophic backtracking.",
                    technicalDetail = "unsafe_nested_quantifier",
                )
            }
            return try {
                val options = if (caseSensitive) emptySet() else setOf(RegexOption.IGNORE_CASE)
                RegexValidationResult.Valid(Regex(pattern, options))
            } catch (e: PatternSyntaxException) {
                RegexValidationResult.Invalid(
                    userMessage = "Invalid regular expression: ${e.description ?: "syntax error"}.",
                    technicalDetail = e.message,
                )
            } catch (e: IllegalArgumentException) {
                RegexValidationResult.Invalid(
                    userMessage = "Invalid regular expression pattern.",
                    technicalDetail = e.message,
                )
            }
        }
    }

    sealed interface RegexValidationResult {
        data class Valid(val regex: Regex) : RegexValidationResult
        data class Invalid(val userMessage: String, val technicalDetail: String?) : RegexValidationResult
    }
}
