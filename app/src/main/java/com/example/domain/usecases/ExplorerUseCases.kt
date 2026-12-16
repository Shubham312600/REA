package com.example.domain.usecases

import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.domain.repositories.ExplorerRepository
import com.example.explorer.ExplorerBookmark
import com.example.explorer.ExplorerDocumentCatalog
import com.example.explorer.ExplorerDocumentLoader
import com.example.explorer.ExplorerDocumentRef
import com.example.explorer.ExplorerFormat
import com.example.explorer.ExplorerLoadedDocument
import com.example.explorer.ExplorerPreferences
import com.example.explorer.ExplorerRecentEntry
import com.example.explorer.search.ExplorerSearchEngine
import com.example.explorer.search.ExplorerSearchIndexer
import com.example.explorer.search.RecentSearchRecord
import com.example.explorer.search.SearchIndexMeta
import com.example.explorer.search.SearchQuery
import com.example.explorer.search.SearchUiState
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.flow.Flow

class BuildExplorerCatalogUseCase(
    private val loader: ExplorerDocumentLoader,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        extractionReport: ExtractionReport?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
    ): ExplorerDocumentCatalog = loader.buildCatalog(
        projectId = projectId,
        extractionReport = extractionReport,
        extractedArtifacts = extractedArtifacts,
        classes = classes,
        resources = resources,
    )
}

class LoadExplorerDocumentUseCase(
    private val loader: ExplorerDocumentLoader,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        docRef: ExplorerDocumentRef,
        requestedFormat: ExplorerFormat,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
    ): AppResult<ExplorerLoadedDocument> = loader.loadDocument(
        projectId = projectId,
        docRef = docRef,
        requestedFormat = requestedFormat,
        catalog = catalog,
        resources = resources,
    )
}

class EnsureExplorerSearchIndexUseCase(
    private val indexer: ExplorerSearchIndexer,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        extractionReport: ExtractionReport?,
        decompilationJob: DecompilationJobRecord?,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog,
        onProgress: (SearchUiState.Indexing) -> Unit = {},
    ): AppResult<SearchIndexMeta> = indexer.ensureIndexBuilt(
        projectId = projectId,
        extractionReport = extractionReport,
        decompilationJob = decompilationJob,
        classes = classes,
        resources = resources,
        catalog = catalog,
        onProgress = onProgress,
    )
}

class ExecuteExplorerSearchUseCase(
    private val searchEngine: ExplorerSearchEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        query: SearchQuery,
        extractionReport: ExtractionReport?,
        decompilationJob: DecompilationJobRecord?,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog,
        recordRecent: Boolean = true,
        onProgress: (SearchUiState) -> Unit = {},
    ): SearchUiState = searchEngine.search(
        projectId = projectId,
        query = query,
        extractionReport = extractionReport,
        decompilationJob = decompilationJob,
        classes = classes,
        resources = resources,
        catalog = catalog,
        recordRecent = recordRecent,
        onProgress = onProgress,
    )
}

class ObserveExplorerBookmarksUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<List<ExplorerBookmark>> =
        explorerRepository.observeBookmarks(projectId)
}

class ToggleExplorerBookmarkUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    suspend fun add(bookmark: ExplorerBookmark): AppResult<Unit> =
        explorerRepository.saveBookmark(bookmark)

    suspend fun remove(projectId: ProjectId, bookmarkId: String): AppResult<Unit> =
        explorerRepository.removeBookmark(projectId, bookmarkId)
}

class ObserveExplorerRecentsUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    operator fun invoke(projectId: ProjectId, limit: Int = 30): Flow<List<ExplorerRecentEntry>> =
        explorerRepository.observeRecentItems(projectId, limit)
}

class RecordExplorerRecentUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    suspend operator fun invoke(entry: ExplorerRecentEntry): AppResult<Unit> =
        explorerRepository.recordRecentItem(entry)
}

class ObserveRecentSearchesUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    operator fun invoke(projectId: ProjectId, limit: Int = 20): Flow<List<RecentSearchRecord>> =
        explorerRepository.observeRecentSearches(projectId, limit)
}

class ClearRecentSearchesUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    suspend operator fun invoke(projectId: ProjectId): AppResult<Unit> =
        explorerRepository.clearRecentSearches(projectId)
}

class ObserveExplorerStateUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<ExplorerPreferences?> =
        explorerRepository.observeProjectState(projectId)
}

class SaveExplorerStateUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    suspend operator fun invoke(state: ExplorerPreferences): AppResult<Unit> =
        explorerRepository.saveProjectState(state)
}

class ObserveSearchIndexMetaUseCase(
    private val explorerRepository: ExplorerRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<SearchIndexMeta?> =
        explorerRepository.observeSearchIndexMeta(projectId)
}
