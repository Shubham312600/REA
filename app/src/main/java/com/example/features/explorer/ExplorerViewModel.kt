package com.example.features.explorer

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompiledMethodMetadata
import com.example.decompiler.DexUnitSummary
import com.example.domain.usecases.BuildExplorerCatalogUseCase
import com.example.domain.usecases.ClearRecentSearchesUseCase
import com.example.domain.usecases.ExecuteExplorerSearchUseCase
import com.example.domain.usecases.LoadExplorerDocumentUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveDecompiledDexUnitsUseCase
import com.example.domain.usecases.ObserveExplorerBookmarksUseCase
import com.example.domain.usecases.ObserveExplorerRecentsUseCase
import com.example.domain.usecases.ObserveExplorerStateUseCase
import com.example.domain.usecases.ObserveExtractedArtifactsUseCase
import com.example.domain.usecases.ObserveLatestExtractionReportUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveRecentSearchesUseCase
import com.example.domain.usecases.ObserveSearchIndexMetaUseCase
import com.example.domain.usecases.RecordExplorerRecentUseCase
import com.example.domain.usecases.SaveExplorerStateUseCase
import com.example.domain.usecases.ToggleExplorerBookmarkUseCase
import com.example.explorer.BreadcrumbSegment
import com.example.explorer.ExplorerBookmark
import com.example.explorer.ExplorerBookmarkType
import com.example.explorer.ExplorerDocumentCatalog
import com.example.explorer.ExplorerDocumentKind
import com.example.explorer.ExplorerDocumentLoader
import com.example.explorer.ExplorerDocumentRef
import com.example.explorer.ExplorerFormat
import com.example.explorer.ExplorerLoadedDocument
import com.example.explorer.ExplorerNavLink
import com.example.explorer.ExplorerPreferences
import com.example.explorer.ExplorerRecentEntry
import com.example.explorer.ExplorerRecentType
import com.example.explorer.FlatTreeItem
import com.example.explorer.PackageTreeBuilder
import com.example.explorer.PackageTreeNode
import com.example.explorer.search.RecentSearchRecord
import com.example.explorer.search.SearchArtifactFilter
import com.example.explorer.search.SearchIndexMeta
import com.example.explorer.search.SearchMatchMode
import com.example.explorer.search.SearchQuery
import com.example.explorer.search.SearchResultItem
import com.example.explorer.search.SearchScope
import com.example.explorer.search.SearchUiState
import com.example.explorer.search.SearchVisibilityFilter
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class ExplorerCompactPane {
    VIEWER,
    SEARCH,
    DETAILS,
}

enum class ExplorerBrowserTab {
    PACKAGES,
    RESOURCES,
    BOOKMARKS,
    RECENTS,
}

enum class ExplorerWideLeftMode {
    BROWSER,
    SEARCH,
}

data class ExplorerUiState(
    val isLoading: Boolean = true,
    val project: InspectorProject? = null,
    val extractionReport: ExtractionReport? = null,
    val usableDecompilationJob: DecompilationJobRecord? = null,
    val dexUnits: List<DexUnitSummary> = emptyList(),
    val classes: List<DecompiledClassRecord> = emptyList(),
    val resources: List<DecodedResourceEntry> = emptyList(),
    val catalog: ExplorerDocumentCatalog? = null,
    val packageTreeRoots: List<PackageTreeNode> = emptyList(),
    val visibleTreeItems: List<FlatTreeItem> = emptyList(),
    val selectedDexTreeFilter: String? = null,
    val expandedPackageIds: Set<String> = emptySet(),
    val activeDocumentRef: ExplorerDocumentRef? = null,
    val loadedDocument: ExplorerLoadedDocument? = null,
    val isLoadingDocument: Boolean = false,
    val documentError: AppError? = null,
    val activeFormat: ExplorerFormat = ExplorerFormat.JAVA_LIKE_RECONSTRUCTED,
    val selectedSymbolId: String? = null,
    val targetZeroBasedLine: Int? = null,
    val scrollTriggerToken: Int = 0,
    val breadcrumbs: List<BreadcrumbSegment> = emptyList(),
    val bookmarks: List<ExplorerBookmark> = emptyList(),
    val recents: List<ExplorerRecentEntry> = emptyList(),
    val recentSearches: List<RecentSearchRecord> = emptyList(),
    val searchIndexMeta: SearchIndexMeta? = null,
    val searchQuery: SearchQuery = SearchQuery(text = ""),
    val searchUiState: SearchUiState = SearchUiState.Idle,
    val isInDocFindOpen: Boolean = false,
    val inDocFindQuery: String = "",
    val inDocMatchZeroLines: List<Int> = emptyList(),
    val inDocActiveMatchIdx: Int = 0,
    val fontSizeSp: Int = 12,
    val wordWrap: Boolean = false,
    val showLineNumbers: Boolean = true,
    val showDetailsPanel: Boolean = true,
    val compactPane: ExplorerCompactPane = ExplorerCompactPane.VIEWER,
    val browserTab: ExplorerBrowserTab = ExplorerBrowserTab.PACKAGES,
    val wideLeftMode: ExplorerWideLeftMode = ExplorerWideLeftMode.BROWSER,
    val transientNotice: String? = null,
) {
    val isCurrentDocumentBookmarked: Boolean
        get() {
            val docId = activeDocumentRef?.documentId ?: return false
            return bookmarks.any { it.documentId == docId && it.symbolId == null }
        }
}

private data class ExplorerProjectDataBundle(
    val project: InspectorProject?,
    val extractionReport: ExtractionReport?,
    val extractedArtifacts: List<ExtractedArtifactRecord>,
    val usableJob: DecompilationJobRecord?,
    val dexUnits: List<DexUnitSummary>,
    val classes: List<DecompiledClassRecord>,
    val resources: List<DecodedResourceEntry>,
    val bookmarks: List<ExplorerBookmark>,
    val recents: List<ExplorerRecentEntry>,
    val recentSearches: List<RecentSearchRecord>,
    val indexMeta: SearchIndexMeta?,
)

private data class ExplorerLocalMutableState(
    val selectedDocumentId: String? = null,
    val activeFormat: ExplorerFormat = ExplorerFormat.JAVA_LIKE_RECONSTRUCTED,
    val selectedSymbolId: String? = null,
    val targetZeroBasedLine: Int? = null,
    val scrollTriggerToken: Int = 0,
    val selectedDexTreeFilter: String? = null,
    val expandedPackageIds: Set<String> = emptySet(),
    val loadedDocument: ExplorerLoadedDocument? = null,
    val isLoadingDocument: Boolean = false,
    val documentError: AppError? = null,
    val searchQuery: SearchQuery = SearchQuery(text = ""),
    val searchUiState: SearchUiState = SearchUiState.Idle,
    val isInDocFindOpen: Boolean = false,
    val inDocFindQuery: String = "",
    val inDocMatchZeroLines: List<Int> = emptyList(),
    val inDocActiveMatchIdx: Int = 0,
    val fontSizeSp: Int = 12,
    val wordWrap: Boolean = false,
    val showLineNumbers: Boolean = true,
    val showDetailsPanel: Boolean = true,
    val compactPane: ExplorerCompactPane = ExplorerCompactPane.VIEWER,
    val browserTab: ExplorerBrowserTab = ExplorerBrowserTab.PACKAGES,
    val wideLeftMode: ExplorerWideLeftMode = ExplorerWideLeftMode.BROWSER,
    val transientNotice: String? = null,
)

@OptIn(ExperimentalCoroutinesApi::class)
class ExplorerViewModel(
    private val projectId: ProjectId,
    private val initialDocumentId: String? = null,
    observeProjects: ObserveProjectsUseCase,
    observeLatestExtractionReport: ObserveLatestExtractionReportUseCase,
    observeExtractedArtifacts: ObserveExtractedArtifactsUseCase,
    observeLatestUsableDecompilationJob: ObserveLatestUsableDecompilationJobUseCase,
    observeDecompiledDexUnits: ObserveDecompiledDexUnitsUseCase,
    observeDecompiledClasses: ObserveDecompiledClassesUseCase,
    observeDecodedResources: ObserveDecodedResourcesUseCase,
    observeExplorerBookmarks: ObserveExplorerBookmarksUseCase,
    private val toggleExplorerBookmark: ToggleExplorerBookmarkUseCase,
    observeExplorerRecents: ObserveExplorerRecentsUseCase,
    private val recordExplorerRecent: RecordExplorerRecentUseCase,
    observeRecentSearches: ObserveRecentSearchesUseCase,
    private val clearRecentSearches: ClearRecentSearchesUseCase,
    private val observeExplorerState: ObserveExplorerStateUseCase,
    private val saveExplorerState: SaveExplorerStateUseCase,
    observeSearchIndexMeta: ObserveSearchIndexMetaUseCase,
    private val buildExplorerCatalog: BuildExplorerCatalogUseCase,
    private val loadExplorerDocument: LoadExplorerDocumentUseCase,
    private val executeExplorerSearch: ExecuteExplorerSearchUseCase,
) : ViewModel() {

    private val localState = MutableStateFlow(ExplorerLocalMutableState())
    private val catalogFlow = MutableStateFlow<ExplorerDocumentCatalog?>(null)
    private var latestBundle: ExplorerProjectDataBundle? = null
    private var initialStateRestored = false
    private var loadDocumentJob: Job? = null
    private var searchJob: Job? = null
    private var searchDebounceJob: Job? = null

    private val decompilationArtifactsFlow = observeLatestUsableDecompilationJob(projectId)
        .flatMapLatest { job ->
            if (job == null) {
                flowOf(Triple(emptyList<DexUnitSummary>(), emptyList<DecompiledClassRecord>(), emptyList<DecodedResourceEntry>()))
            } else {
                combine(
                    observeDecompiledDexUnits(job.jobId),
                    observeDecompiledClasses(job.jobId),
                    observeDecodedResources(job.jobId),
                ) { dexUnits, classes, resources ->
                    Triple(dexUnits, classes, resources)
                }
            }
        }

    private val extractionPairFlow = observeLatestExtractionReport(projectId)
        .flatMapLatest { report ->
            if (report == null) {
                flowOf(null to emptyList())
            } else {
                observeExtractedArtifacts(projectId, report.extractionVersion)
                    .flatMapLatest { artifacts -> flowOf(report to artifacts) }
            }
        }

    private val projectDataFlow = combine(
        combine(
            observeProjects(),
            extractionPairFlow,
            observeLatestUsableDecompilationJob(projectId),
            decompilationArtifactsFlow,
        ) { projects, (extReport, extArtifacts), job, (dexUnits, classes, resources) ->
            val project = projects.firstOrNull { it.id == projectId }
            ExplorerProjectDataBundle(
                project = project,
                extractionReport = extReport,
                extractedArtifacts = extArtifacts,
                usableJob = job,
                dexUnits = dexUnits,
                classes = classes,
                resources = resources,
                bookmarks = emptyList(),
                recents = emptyList(),
                recentSearches = emptyList(),
                indexMeta = null,
            )
        },
        observeExplorerBookmarks(projectId),
        observeExplorerRecents(projectId),
        observeRecentSearches(projectId),
        observeSearchIndexMeta(projectId),
    ) { base, bookmarks, recents, recentSearches, indexMeta ->
        base.copy(
            bookmarks = bookmarks,
            recents = recents,
            recentSearches = recentSearches,
            indexMeta = indexMeta,
        )
    }

    init {
        viewModelScope.launch {
            val saved = observeExplorerState(projectId).first()
            if (saved != null && !initialStateRestored) {
                initialStateRestored = true
                localState.update { cur ->
                    cur.copy(
                        selectedDocumentId = initialDocumentId ?: saved.lastDocumentId,
                        activeFormat = saved.lastFormat,
                        selectedSymbolId = saved.lastSymbolId,
                        expandedPackageIds = saved.expandedPackageIds,
                        fontSizeSp = saved.fontSizeSp,
                        wordWrap = saved.wordWrap,
                        showLineNumbers = saved.showLineNumbers,
                        showDetailsPanel = saved.showDetailsPanel,
                    )
                }
            } else if (!initialStateRestored) {
                initialStateRestored = true
                if (initialDocumentId != null) {
                    localState.update { it.copy(selectedDocumentId = initialDocumentId) }
                }
            }
        }

        viewModelScope.launch {
            projectDataFlow.collect { bundle ->
                latestBundle = bundle
                val catalog = buildExplorerCatalog(
                    projectId = projectId,
                    extractionReport = bundle.extractionReport,
                    extractedArtifacts = bundle.extractedArtifacts,
                    classes = bundle.classes,
                    resources = bundle.resources,
                )
                catalogFlow.value = catalog

                val curLocal = localState.value
                val currentDocStillValid = curLocal.selectedDocumentId?.let { catalog.documentsById[it] }
                if (currentDocStillValid == null && catalog.documentsById.isNotEmpty()) {
                    val defaultDoc = catalog.classDocumentsByClassId.values.firstOrNull()
                        ?: catalog.manifestDocument
                        ?: catalog.resourceTableDocument
                        ?: catalog.documentsById.values.firstOrNull()
                    if (defaultDoc != null) {
                        val fmt = if (curLocal.activeFormat in defaultDoc.availableFormats) {
                            curLocal.activeFormat
                        } else {
                            defaultDoc.defaultFormat
                        }
                        openDocumentInternal(
                            docRef = defaultDoc,
                            format = fmt,
                            symbolId = curLocal.selectedSymbolId,
                            targetLineOneBased = null,
                            catalog = catalog,
                            resources = bundle.resources,
                            recordVisit = false,
                        )
                    }
                } else if (currentDocStillValid != null && curLocal.loadedDocument == null && !curLocal.isLoadingDocument) {
                    val fmt = if (curLocal.activeFormat in currentDocStillValid.availableFormats) {
                        curLocal.activeFormat
                    } else {
                        currentDocStillValid.defaultFormat
                    }
                    openDocumentInternal(
                        docRef = currentDocStillValid,
                        format = fmt,
                        symbolId = curLocal.selectedSymbolId,
                        targetLineOneBased = null,
                        catalog = catalog,
                        resources = bundle.resources,
                        recordVisit = false,
                    )
                }
            }
        }
    }

    val uiState: StateFlow<ExplorerUiState> = combine(
        projectDataFlow,
        catalogFlow,
        localState,
    ) { bundle, catalog, local ->
        val treeRoots = PackageTreeBuilder.buildTree(
            classes = bundle.classes,
            dexFilter = local.selectedDexTreeFilter,
        )
        val flatTree = PackageTreeBuilder.flattenVisibleTree(
            roots = treeRoots,
            expandedPackageIds = local.expandedPackageIds,
        )
        val activeDocRef = local.selectedDocumentId?.let { catalog?.documentsById?.get(it) }
        val breadcrumbs = buildBreadcrumbs(activeDocRef, local.selectedSymbolId)
        ExplorerUiState(
            isLoading = bundle.project == null && catalog == null,
            project = bundle.project,
            extractionReport = bundle.extractionReport,
            usableDecompilationJob = bundle.usableJob,
            dexUnits = bundle.dexUnits,
            classes = bundle.classes,
            resources = bundle.resources,
            catalog = catalog,
            packageTreeRoots = treeRoots,
            visibleTreeItems = flatTree,
            selectedDexTreeFilter = local.selectedDexTreeFilter,
            expandedPackageIds = local.expandedPackageIds,
            activeDocumentRef = activeDocRef,
            loadedDocument = local.loadedDocument,
            isLoadingDocument = local.isLoadingDocument,
            documentError = local.documentError,
            activeFormat = local.activeFormat,
            selectedSymbolId = local.selectedSymbolId,
            targetZeroBasedLine = local.targetZeroBasedLine,
            scrollTriggerToken = local.scrollTriggerToken,
            breadcrumbs = breadcrumbs,
            bookmarks = bundle.bookmarks,
            recents = bundle.recents,
            recentSearches = bundle.recentSearches,
            searchIndexMeta = bundle.indexMeta,
            searchQuery = local.searchQuery,
            searchUiState = local.searchUiState,
            isInDocFindOpen = local.isInDocFindOpen,
            inDocFindQuery = local.inDocFindQuery,
            inDocMatchZeroLines = local.inDocMatchZeroLines,
            inDocActiveMatchIdx = local.inDocActiveMatchIdx,
            fontSizeSp = local.fontSizeSp,
            wordWrap = local.wordWrap,
            showLineNumbers = local.showLineNumbers,
            showDetailsPanel = local.showDetailsPanel,
            compactPane = local.compactPane,
            browserTab = local.browserTab,
            wideLeftMode = local.wideLeftMode,
            transientNotice = local.transientNotice,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = ExplorerUiState(),
    )

    fun selectCompactPane(pane: ExplorerCompactPane) {
        localState.update { it.copy(compactPane = pane) }
    }

    fun selectBrowserTab(tab: ExplorerBrowserTab) {
        localState.update { it.copy(browserTab = tab) }
    }

    fun selectWideLeftMode(mode: ExplorerWideLeftMode) {
        localState.update { it.copy(wideLeftMode = mode) }
    }

    fun setTreeDexFilter(dexFileName: String?) {
        localState.update { it.copy(selectedDexTreeFilter = dexFileName) }
    }

    fun togglePackageExpanded(nodeId: String) {
        localState.update { cur ->
            val updated = cur.expandedPackageIds.toMutableSet()
            if (!updated.add(nodeId)) {
                updated.remove(nodeId)
            }
            cur.copy(expandedPackageIds = updated)
        }
        persistExplorerPreferences()
    }

    fun collapseAllPackages() {
        localState.update { it.copy(expandedPackageIds = emptySet()) }
        persistExplorerPreferences()
    }

    fun expandPackageChainFor(packageName: String?) {
        val ids = LinkedHashSet<String>(localState.value.expandedPackageIds)
        if (packageName.isNullOrBlank()) {
            ids += PackageTreeBuilder.DEFAULT_PACKAGE_NODE_ID
        } else {
            val parts = packageName.split('.').filter { it.isNotEmpty() }
            val acc = StringBuilder()
            parts.forEachIndexed { index, part ->
                if (index > 0) acc.append('.')
                acc.append(part)
                ids += "pkg:$acc"
            }
        }
        localState.update { it.copy(expandedPackageIds = ids) }
        persistExplorerPreferences()
    }

    fun selectDocument(
        documentId: String,
        preferredFormat: ExplorerFormat? = null,
        symbolId: String? = null,
        targetLineOneBased: Int? = null,
        switchToViewerOnCompact: Boolean = true,
    ) {
        val catalog = catalogFlow.value ?: return
        val docRef = catalog.documentsById[documentId] ?: return
        val bundle = latestBundle ?: return
        val format = if (preferredFormat != null && preferredFormat in docRef.availableFormats) {
            preferredFormat
        } else {
            docRef.defaultFormat
        }
        if (docRef.kind == ExplorerDocumentKind.CLASS) {
            expandPackageChainFor(docRef.packageName)
        }
        if (switchToViewerOnCompact) {
            localState.update { it.copy(compactPane = ExplorerCompactPane.VIEWER) }
        }
        openDocumentInternal(
            docRef = docRef,
            format = format,
            symbolId = symbolId,
            targetLineOneBased = targetLineOneBased,
            catalog = catalog,
            resources = bundle.resources,
            recordVisit = true,
        )
    }

    fun switchFormat(newFormat: ExplorerFormat) {
        val catalog = catalogFlow.value ?: return
        val bundle = latestBundle ?: return
        val docRef = localState.value.selectedDocumentId?.let { catalog.documentsById[it] } ?: return
        if (newFormat !in docRef.availableFormats) return

        // Retain currently selected method symbol across Java-like <-> Smali switch
        val retainedSymbolId = localState.value.selectedSymbolId
        openDocumentInternal(
            docRef = docRef,
            format = newFormat,
            symbolId = retainedSymbolId,
            targetLineOneBased = null,
            catalog = catalog,
            resources = bundle.resources,
            recordVisit = false,
        )
    }

    fun jumpToSymbol(symbolId: String) {
        val loaded = localState.value.loadedDocument ?: return
        val docRef = loaded.documentRef
        val zeroLine = loaded.symbolLineIndices[symbolId]
        localState.update { cur ->
            cur.copy(
                selectedSymbolId = symbolId,
                targetZeroBasedLine = zeroLine ?: cur.targetZeroBasedLine,
                scrollTriggerToken = if (zeroLine != null) cur.scrollTriggerToken + 1 else cur.scrollTriggerToken,
                compactPane = ExplorerCompactPane.VIEWER,
            )
        }
        val method = docRef.classRecord?.methods?.firstOrNull { it.stableId == symbolId }
        if (method != null) {
            viewModelScope.launch {
                recordExplorerRecent(
                    ExplorerRecentEntry(
                        entryId = "${projectId.value}:sym:${method.stableId}",
                        projectId = projectId,
                        entryType = ExplorerRecentType.SYMBOL,
                        documentId = docRef.documentId,
                        symbolId = method.stableId,
                        title = "${docRef.title}.${method.effectiveName}()",
                        subtitle = method.descriptor,
                        dexOrigin = docRef.dexFileName,
                        format = localState.value.activeFormat,
                        lineNumber = if (loaded.hasMeaningfulLineNumbers && zeroLine != null) zeroLine + 1 else null,
                        visitedAtEpochMs = System.currentTimeMillis(),
                    ),
                )
            }
        }
        persistExplorerPreferences()
    }

    fun openNavLink(link: ExplorerNavLink) {
        if (!link.isResolvable || link.targetDocumentId == null) {
            localState.update { it.copy(transientNotice = "Target ${link.label} is not present in extracted/decompiled workspace.") }
            return
        }
        selectDocument(
            documentId = link.targetDocumentId,
            preferredFormat = link.targetFormat,
            symbolId = link.targetSymbolId,
            targetLineOneBased = link.targetLineNumber,
        )
    }

    fun toggleBookmarkForCurrentDocument() {
        val loaded = localState.value.loadedDocument ?: return
        val docRef = loaded.documentRef
        val bookmarkId = "${projectId.value}:${docRef.documentId}"
        val existing = latestBundle?.bookmarks?.firstOrNull { it.bookmarkId == bookmarkId }
        viewModelScope.launch {
            if (existing != null) {
                toggleExplorerBookmark.remove(projectId, bookmarkId)
                localState.update { it.copy(transientNotice = "Removed ${docRef.title} from bookmarks.") }
            } else {
                val targetType = when (docRef.kind) {
                    ExplorerDocumentKind.CLASS -> ExplorerBookmarkType.CLASS
                    ExplorerDocumentKind.MANIFEST -> ExplorerBookmarkType.MANIFEST
                    ExplorerDocumentKind.XML_RESOURCE, ExplorerDocumentKind.RESOURCE_TABLE -> ExplorerBookmarkType.RESOURCE
                    ExplorerDocumentKind.TEXT_RESOURCE_OR_ASSET -> ExplorerBookmarkType.FILE
                }
                toggleExplorerBookmark.add(
                    ExplorerBookmark(
                        bookmarkId = bookmarkId,
                        projectId = projectId,
                        targetType = targetType,
                        documentId = docRef.documentId,
                        symbolId = null,
                        title = docRef.title,
                        subtitle = docRef.subtitle,
                        dexOrigin = docRef.dexFileName,
                        format = loaded.format,
                        lineNumber = null,
                        createdAtEpochMs = System.currentTimeMillis(),
                    ),
                )
                localState.update { it.copy(transientNotice = "Bookmarked ${docRef.title}.") }
            }
        }
    }

    fun bookmarkMethod(method: DecompiledMethodMetadata) {
        val docRef = localState.value.loadedDocument?.documentRef ?: return
        val bookmarkId = "${projectId.value}:${docRef.documentId}:${method.stableId}"
        val existing = latestBundle?.bookmarks?.firstOrNull { it.bookmarkId == bookmarkId }
        viewModelScope.launch {
            if (existing != null) {
                toggleExplorerBookmark.remove(projectId, bookmarkId)
                localState.update { it.copy(transientNotice = "Removed ${method.effectiveName}() bookmark.") }
            } else {
                toggleExplorerBookmark.add(
                    ExplorerBookmark(
                        bookmarkId = bookmarkId,
                        projectId = projectId,
                        targetType = ExplorerBookmarkType.METHOD,
                        documentId = docRef.documentId,
                        symbolId = method.stableId,
                        title = "${docRef.title}.${method.effectiveName}()",
                        subtitle = method.descriptor,
                        dexOrigin = docRef.dexFileName,
                        format = localState.value.activeFormat,
                        lineNumber = if (docRef.classRecord?.hasLineNumbers == true) method.javaLineStart else null,
                        createdAtEpochMs = System.currentTimeMillis(),
                    ),
                )
                localState.update { it.copy(transientNotice = "Bookmarked ${method.effectiveName}().") }
            }
        }
    }

    fun removeBookmark(bookmarkId: String) {
        viewModelScope.launch {
            toggleExplorerBookmark.remove(projectId, bookmarkId)
        }
    }

    fun openBookmark(bookmark: ExplorerBookmark) {
        selectDocument(
            documentId = bookmark.documentId,
            preferredFormat = bookmark.format,
            symbolId = bookmark.symbolId,
            targetLineOneBased = bookmark.lineNumber,
        )
    }

    fun openRecent(recent: ExplorerRecentEntry) {
        selectDocument(
            documentId = recent.documentId,
            preferredFormat = recent.format,
            symbolId = recent.symbolId,
            targetLineOneBased = recent.lineNumber,
        )
    }

    fun toggleInDocFind(forceOpen: Boolean? = null) {
        localState.update { cur ->
            val next = forceOpen ?: !cur.isInDocFindOpen
            if (!next) {
                cur.copy(
                    isInDocFindOpen = false,
                    inDocFindQuery = "",
                    inDocMatchZeroLines = emptyList(),
                    inDocActiveMatchIdx = 0,
                )
            } else {
                cur.copy(isInDocFindOpen = true)
            }
        }
    }

    fun updateInDocFindQuery(query: String) {
        val lines = localState.value.loadedDocument?.lines.orEmpty()
        val matches = if (query.isBlank()) {
            emptyList()
        } else {
            val qLower = query.lowercase()
            lines.mapIndexedNotNull { idx, line ->
                if (line.lowercase().contains(qLower)) idx else null
            }
        }
        val firstMatch = matches.firstOrNull()
        localState.update { cur ->
            cur.copy(
                inDocFindQuery = query,
                inDocMatchZeroLines = matches,
                inDocActiveMatchIdx = 0,
                targetZeroBasedLine = firstMatch ?: cur.targetZeroBasedLine,
                scrollTriggerToken = if (firstMatch != null) cur.scrollTriggerToken + 1 else cur.scrollTriggerToken,
            )
        }
    }

    fun stepInDocFind(delta: Int) {
        val cur = localState.value
        val matches = cur.inDocMatchZeroLines
        if (matches.isEmpty()) return
        val nextIdx = ((cur.inDocActiveMatchIdx + delta) % matches.size + matches.size) % matches.size
        val targetLine = matches[nextIdx]
        localState.update {
            it.copy(
                inDocActiveMatchIdx = nextIdx,
                targetZeroBasedLine = targetLine,
                scrollTriggerToken = it.scrollTriggerToken + 1,
            )
        }
    }

    fun updateDisplayPreferences(
        fontSizeSp: Int = localState.value.fontSizeSp,
        wordWrap: Boolean = localState.value.wordWrap,
        showLineNumbers: Boolean = localState.value.showLineNumbers,
        showDetailsPanel: Boolean = localState.value.showDetailsPanel,
    ) {
        localState.update {
            it.copy(
                fontSizeSp = fontSizeSp.coerceIn(10, 20),
                wordWrap = wordWrap,
                showLineNumbers = showLineNumbers,
                showDetailsPanel = showDetailsPanel,
            )
        }
        persistExplorerPreferences()
    }

    fun updateSearchQueryText(text: String) {
        localState.update { cur ->
            cur.copy(
                searchQuery = cur.searchQuery.copy(
                    text = text,
                    pageLimit = SearchQuery.DEFAULT_PAGE_SIZE,
                ),
            )
        }
        searchDebounceJob?.cancel()
        if (text.isBlank()) {
            searchJob?.cancel()
            localState.update { it.copy(searchUiState = SearchUiState.Idle) }
            return
        }
        searchDebounceJob = viewModelScope.launch {
            delay(280L)
            executeSearchInternal(recordRecent = true)
        }
    }

    fun executeSearchNow() {
        searchDebounceJob?.cancel()
        executeSearchInternal(recordRecent = true)
    }

    fun cancelSearch() {
        searchDebounceJob?.cancel()
        searchJob?.cancel()
        localState.update { it.copy(searchUiState = SearchUiState.Idle) }
    }

    fun toggleSearchScope(scope: SearchScope) {
        localState.update { cur ->
            val current = cur.searchQuery.scopes.toMutableSet()
            if (scope in current) {
                if (current.size > 1) current.remove(scope)
            } else {
                current.add(scope)
            }
            cur.copy(searchQuery = cur.searchQuery.copy(scopes = current, pageLimit = SearchQuery.DEFAULT_PAGE_SIZE))
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun selectAllSearchScopes() {
        localState.update { cur ->
            cur.copy(
                searchQuery = cur.searchQuery.copy(
                    scopes = SearchScope.entries.toSet(),
                    pageLimit = SearchQuery.DEFAULT_PAGE_SIZE,
                ),
            )
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun setSearchMatchMode(mode: SearchMatchMode) {
        localState.update {
            it.copy(searchQuery = it.searchQuery.copy(matchMode = mode, pageLimit = SearchQuery.DEFAULT_PAGE_SIZE))
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun toggleSearchCaseSensitive() {
        localState.update {
            it.copy(
                searchQuery = it.searchQuery.copy(
                    caseSensitive = !it.searchQuery.caseSensitive,
                    pageLimit = SearchQuery.DEFAULT_PAGE_SIZE,
                ),
            )
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun setSearchDexFilter(dexFileName: String?) {
        localState.update {
            it.copy(searchQuery = it.searchQuery.copy(dexFilter = dexFileName, pageLimit = SearchQuery.DEFAULT_PAGE_SIZE))
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun setSearchPackagePrefix(prefix: String) {
        localState.update {
            it.copy(searchQuery = it.searchQuery.copy(packagePrefixFilter = prefix, pageLimit = SearchQuery.DEFAULT_PAGE_SIZE))
        }
    }

    fun setSearchArtifactFilter(filter: SearchArtifactFilter) {
        localState.update {
            it.copy(searchQuery = it.searchQuery.copy(artifactFilter = filter, pageLimit = SearchQuery.DEFAULT_PAGE_SIZE))
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun setSearchVisibilityFilter(filter: SearchVisibilityFilter) {
        localState.update {
            it.copy(searchQuery = it.searchQuery.copy(visibilityFilter = filter, pageLimit = SearchQuery.DEFAULT_PAGE_SIZE))
        }
        if (localState.value.searchQuery.text.isNotBlank()) executeSearchNow()
    }

    fun loadMoreSearchResults() {
        localState.update {
            it.copy(
                searchQuery = it.searchQuery.copy(
                    pageLimit = it.searchQuery.pageLimit + SearchQuery.DEFAULT_PAGE_SIZE,
                ),
            )
        }
        executeSearchInternal(recordRecent = false)
    }

    fun applyRecentSearch(record: RecentSearchRecord) {
        localState.update { cur ->
            cur.copy(
                searchQuery = cur.searchQuery.copy(
                    text = record.queryText,
                    scopes = record.scopes,
                    matchMode = record.matchMode,
                    caseSensitive = record.caseSensitive,
                    pageLimit = SearchQuery.DEFAULT_PAGE_SIZE,
                ),
            )
        }
        executeSearchInternal(recordRecent = true)
    }

    fun clearSearchHistory() {
        viewModelScope.launch {
            clearRecentSearches(projectId)
            localState.update { it.copy(transientNotice = "Cleared search history for this project.") }
        }
    }

    fun openSearchResult(item: SearchResultItem) {
        val exactLine = if (item.locationResolvable) item.lineNumber else null
        selectDocument(
            documentId = item.documentId,
            preferredFormat = item.targetFormat,
            symbolId = item.symbolId,
            targetLineOneBased = exactLine,
            switchToViewerOnCompact = true,
        )
        if (!item.locationResolvable) {
            localState.update {
                it.copy(
                    transientNotice = "Opened ${item.classOrFileLabel} (${item.locationLabel}). Exact source line unavailable.",
                )
            }
        }
    }

    fun consumeNotice() {
        localState.update { it.copy(transientNotice = null) }
    }

    private fun executeSearchInternal(recordRecent: Boolean) {
        val bundle = latestBundle ?: return
        val catalog = catalogFlow.value ?: return
        val query = localState.value.searchQuery
        if (query.text.isBlank()) {
            localState.update { it.copy(searchUiState = SearchUiState.Idle) }
            return
        }
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            val resultState = executeExplorerSearch(
                projectId = projectId,
                query = query,
                extractionReport = bundle.extractionReport,
                decompilationJob = bundle.usableJob,
                classes = bundle.classes,
                resources = bundle.resources,
                catalog = catalog,
                recordRecent = recordRecent,
                onProgress = { intermediate ->
                    localState.update { it.copy(searchUiState = intermediate) }
                },
            )
            localState.update { it.copy(searchUiState = resultState) }
        }
    }

    private fun openDocumentInternal(
        docRef: ExplorerDocumentRef,
        format: ExplorerFormat,
        symbolId: String?,
        targetLineOneBased: Int?,
        catalog: ExplorerDocumentCatalog,
        resources: List<DecodedResourceEntry>,
        recordVisit: Boolean,
    ) {
        loadDocumentJob?.cancel()
        localState.update { cur ->
            cur.copy(
                selectedDocumentId = docRef.documentId,
                activeFormat = format,
                selectedSymbolId = symbolId,
                isLoadingDocument = true,
                documentError = null,
            )
        }
        loadDocumentJob = viewModelScope.launch {
            when (
                val res = loadExplorerDocument(
                    projectId = projectId,
                    docRef = docRef,
                    requestedFormat = format,
                    catalog = catalog,
                    resources = resources,
                )
            ) {
                is AppResult.Success -> {
                    val doc = res.value
                    val resolvedZeroLine = when {
                        targetLineOneBased != null && doc.hasMeaningfulLineNumbers ->
                            (targetLineOneBased - 1).coerceIn(0, (doc.lines.size - 1).coerceAtLeast(0))
                        symbolId != null -> doc.symbolLineIndices[symbolId]
                        else -> null
                    }
                    localState.update { cur ->
                        cur.copy(
                            loadedDocument = doc,
                            isLoadingDocument = false,
                            documentError = null,
                            targetZeroBasedLine = resolvedZeroLine,
                            scrollTriggerToken = if (resolvedZeroLine != null) cur.scrollTriggerToken + 1 else cur.scrollTriggerToken,
                            inDocMatchZeroLines = emptyList(),
                            inDocActiveMatchIdx = 0,
                        )
                    }
                    if (recordVisit) {
                        recordExplorerRecent(
                            ExplorerRecentEntry(
                                entryId = "${projectId.value}:doc:${docRef.documentId}",
                                projectId = projectId,
                                entryType = ExplorerRecentType.FILE,
                                documentId = docRef.documentId,
                                symbolId = symbolId,
                                title = docRef.title,
                                subtitle = docRef.subtitle,
                                dexOrigin = docRef.dexFileName,
                                format = doc.format,
                                lineNumber = targetLineOneBased,
                                visitedAtEpochMs = System.currentTimeMillis(),
                            ),
                        )
                    }
                    persistExplorerPreferences()
                }
                is AppResult.Failure -> {
                    localState.update {
                        it.copy(
                            isLoadingDocument = false,
                            documentError = res.error,
                        )
                    }
                }
            }
        }
    }

    private fun buildBreadcrumbs(
        docRef: ExplorerDocumentRef?,
        symbolId: String?,
    ): List<BreadcrumbSegment> {
        val list = mutableListOf<BreadcrumbSegment>()
        if (docRef == null) return list
        when (docRef.kind) {
            ExplorerDocumentKind.CLASS -> {
                list += PackageTreeBuilder.buildPackageBreadcrumbs(docRef.packageName.orEmpty())
                list += BreadcrumbSegment(
                    id = "bc_doc_${docRef.documentId}",
                    label = docRef.title,
                    documentId = docRef.documentId,
                )
                if (symbolId != null) {
                    val m = docRef.classRecord?.methods?.firstOrNull { it.stableId == symbolId }
                    if (m != null) {
                        list += BreadcrumbSegment(
                            id = "bc_sym_${m.stableId}",
                            label = "${m.effectiveName}()",
                            documentId = docRef.documentId,
                            symbolId = m.stableId,
                        )
                    }
                }
            }
            ExplorerDocumentKind.MANIFEST -> {
                list += BreadcrumbSegment(id = "bc_root_res", label = "Manifest")
                list += BreadcrumbSegment(id = "bc_doc_manifest", label = docRef.title, documentId = docRef.documentId)
            }
            ExplorerDocumentKind.XML_RESOURCE -> {
                list += BreadcrumbSegment(id = "bc_root_xml", label = "res/xml")
                list += BreadcrumbSegment(id = "bc_doc_${docRef.documentId}", label = docRef.title, documentId = docRef.documentId)
            }
            ExplorerDocumentKind.RESOURCE_TABLE -> {
                list += BreadcrumbSegment(id = "bc_root_arsc", label = "resources.arsc", documentId = docRef.documentId)
            }
            ExplorerDocumentKind.TEXT_RESOURCE_OR_ASSET -> {
                list += BreadcrumbSegment(id = "bc_root_asset", label = "Assets & Files")
                list += BreadcrumbSegment(id = "bc_doc_${docRef.documentId}", label = docRef.title, documentId = docRef.documentId)
            }
        }
        return list
    }

    private fun persistExplorerPreferences() {
        val cur = localState.value
        viewModelScope.launch {
            saveExplorerState(
                ExplorerPreferences(
                    projectId = projectId,
                    lastDocumentId = cur.selectedDocumentId,
                    lastFormat = cur.activeFormat,
                    lastSymbolId = cur.selectedSymbolId,
                    expandedPackageIds = cur.expandedPackageIds,
                    fontSizeSp = cur.fontSizeSp,
                    wordWrap = cur.wordWrap,
                    showLineNumbers = cur.showLineNumbers,
                    showDetailsPanel = cur.showDetailsPanel,
                ),
            )
        }
    }

    override fun onCleared() {
        searchDebounceJob?.cancel()
        searchJob?.cancel()
        loadDocumentJob?.cancel()
        super.onCleared()
    }

    companion object {
        fun factory(
            container: AppContainer,
            projectId: ProjectId,
            initialDocumentId: String? = null,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ExplorerViewModel(
                projectId = projectId,
                initialDocumentId = initialDocumentId,
                observeProjects = container.observeProjectsUseCase,
                observeLatestExtractionReport = container.observeLatestExtractionReportUseCase,
                observeExtractedArtifacts = container.observeExtractedArtifactsUseCase,
                observeLatestUsableDecompilationJob = container.observeLatestUsableDecompilationJobUseCase,
                observeDecompiledDexUnits = container.observeDecompiledDexUnitsUseCase,
                observeDecompiledClasses = container.observeDecompiledClassesUseCase,
                observeDecodedResources = container.observeDecodedResourcesUseCase,
                observeExplorerBookmarks = container.observeExplorerBookmarksUseCase,
                toggleExplorerBookmark = container.toggleExplorerBookmarkUseCase,
                observeExplorerRecents = container.observeExplorerRecentsUseCase,
                recordExplorerRecent = container.recordExplorerRecentUseCase,
                observeRecentSearches = container.observeRecentSearchesUseCase,
                clearRecentSearches = container.clearRecentSearchesUseCase,
                observeExplorerState = container.observeExplorerStateUseCase,
                saveExplorerState = container.saveExplorerStateUseCase,
                observeSearchIndexMeta = container.observeSearchIndexMetaUseCase,
                buildExplorerCatalog = container.buildExplorerCatalogUseCase,
                loadExplorerDocument = container.loadExplorerDocumentUseCase,
                executeExplorerSearch = container.executeExplorerSearchUseCase,
            ) as T
        }
    }
}
