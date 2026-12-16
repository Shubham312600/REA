package com.example.features.explorer

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.R
import com.example.ui.components.LoadingIndicator
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CodeExplorerScreen(
    viewModel: ExplorerViewModel,
    onNavigateBack: () -> Unit,
    onOpenDecompiler: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenPreview: (documentId: String) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    val copiedDescMsg = stringResource(R.string.decompiler_copied_descriptor)

    LaunchedEffect(state.transientNotice) {
        state.transientNotice?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeNotice()
        }
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .testTag("code_explorer_screen"),
    ) {
        val isWide = maxWidth >= 600.dp

        if (!isWide && (drawerState.isOpen || state.compactPane != ExplorerCompactPane.VIEWER)) {
            BackHandler {
                if (drawerState.isOpen) {
                    scope.launch { drawerState.close() }
                } else {
                    viewModel.selectCompactPane(ExplorerCompactPane.VIEWER)
                }
            }
        }

        val screenContent: @Composable () -> Unit = {
            Scaffold(
                modifier = Modifier.fillMaxSize(),
                containerColor = MaterialTheme.colorScheme.background,
                snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
                topBar = {
                    TopAppBar(
                        navigationIcon = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                IconButton(
                                    onClick = onNavigateBack,
                                    modifier = Modifier.testTag("explorer_back_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                        contentDescription = stringResource(R.string.cd_navigate_back),
                                    )
                                }
                                if (!isWide) {
                                    IconButton(
                                        onClick = { scope.launch { drawerState.open() } },
                                        modifier = Modifier.testTag("explorer_open_drawer_button"),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Filled.Menu,
                                            contentDescription = stringResource(R.string.explorer_cd_open_drawer),
                                        )
                                    }
                                }
                            }
                        },
                        title = {
                            Column {
                                Text(
                                    text = state.activeDocumentRef?.title
                                        ?: stringResource(R.string.explorer_screen_title),
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = state.project?.name
                                        ?: stringResource(R.string.explorer_screen_title),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                    )
                },
                bottomBar = {
                    if (!isWide) {
                        NavigationBar(
                            modifier = Modifier
                                .navigationBarsPadding()
                                .testTag("explorer_compact_bottom_bar"),
                        ) {
                            NavigationBarItem(
                                selected = false,
                                onClick = { scope.launch { drawerState.open() } },
                                icon = { Icon(Icons.Filled.FolderOpen, contentDescription = null) },
                                label = { Text(stringResource(R.string.explorer_tab_browser), maxLines = 1) },
                                modifier = Modifier.testTag("explorer_compact_tab_browser"),
                            )
                            NavigationBarItem(
                                selected = state.compactPane == ExplorerCompactPane.VIEWER,
                                onClick = { viewModel.selectCompactPane(ExplorerCompactPane.VIEWER) },
                                icon = { Icon(Icons.Filled.Code, contentDescription = null) },
                                label = { Text(stringResource(R.string.explorer_tab_code), maxLines = 1) },
                                modifier = Modifier.testTag("explorer_compact_tab_viewer"),
                            )
                            NavigationBarItem(
                                selected = state.compactPane == ExplorerCompactPane.SEARCH,
                                onClick = { viewModel.selectCompactPane(ExplorerCompactPane.SEARCH) },
                                icon = { Icon(Icons.Filled.Search, contentDescription = null) },
                                label = { Text(stringResource(R.string.explorer_tab_search), maxLines = 1) },
                                modifier = Modifier.testTag("explorer_compact_tab_search"),
                            )
                            NavigationBarItem(
                                selected = state.compactPane == ExplorerCompactPane.DETAILS,
                                onClick = { viewModel.selectCompactPane(ExplorerCompactPane.DETAILS) },
                                icon = { Icon(Icons.Filled.Info, contentDescription = null) },
                                label = { Text(stringResource(R.string.explorer_tab_details), maxLines = 1) },
                                modifier = Modifier.testTag("explorer_compact_tab_details"),
                            )
                        }
                    }
                },
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                ) {
                    if (state.isLoading) {
                        LoadingIndicator(
                            caption = "Loading project artifacts…",
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else if (isWide) {
                        WideExplorerBody(
                            state = state,
                            showDetails = state.showDetailsPanel,
                            viewModel = viewModel,
                            onOpenDecompiler = onOpenDecompiler,
                            onOpenPreview = onOpenPreview,
                            onCopyDescriptor = { desc ->
                                clipboard.setText(AnnotatedString(desc))
                            },
                            onCopiedText = { msg ->
                                scope.launch { snackbarHostState.showSnackbar(msg) }
                            },
                            copiedDescMessage = copiedDescMsg,
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag("explorer_wide_layout"),
                        )
                    } else {
                        CompactExplorerBody(
                            state = state,
                            viewModel = viewModel,
                            onOpenPreview = onOpenPreview,
                            onCopyDescriptor = { desc ->
                                clipboard.setText(AnnotatedString(desc))
                                scope.launch { snackbarHostState.showSnackbar(copiedDescMsg) }
                            },
                            onCopiedText = { msg ->
                                scope.launch { snackbarHostState.showSnackbar(msg) }
                            },
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag("explorer_compact_layout"),
                        )
                    }
                }
            }
        }

        if (isWide) {
            screenContent()
        } else {
            ModalNavigationDrawer(
                drawerState = drawerState,
                drawerContent = {
                    ModalDrawerSheet(
                        modifier = Modifier
                            .widthIn(max = 320.dp)
                            .testTag("explorer_navigation_drawer"),
                    ) {
                        ExplorerNavigationPane(
                            state = state,
                            onSelectBrowserTab = viewModel::selectBrowserTab,
                            onSelectDexFilter = viewModel::setTreeDexFilter,
                            onTogglePackage = viewModel::togglePackageExpanded,
                            onCollapseAll = viewModel::collapseAllPackages,
                            onSelectDocument = { docId ->
                                viewModel.selectDocument(docId)
                                scope.launch { drawerState.close() }
                            },
                            onOpenBookmark = { bm ->
                                viewModel.openBookmark(bm)
                                scope.launch { drawerState.close() }
                            },
                            onRemoveBookmark = viewModel::removeBookmark,
                            onOpenRecent = { rec ->
                                viewModel.openRecent(rec)
                                scope.launch { drawerState.close() }
                            },
                            onOpenDecompiler = {
                                scope.launch { drawerState.close() }
                                onOpenDecompiler()
                            },
                        )
                    }
                },
                content = screenContent,
            )
        }
    }
}

@Composable
private fun CompactExplorerBody(
    state: ExplorerUiState,
    viewModel: ExplorerViewModel,
    onOpenPreview: (String) -> Unit,
    onCopyDescriptor: (String) -> Unit,
    onCopiedText: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier) {
        when (state.compactPane) {
            ExplorerCompactPane.VIEWER -> ExplorerCodePane(
                state = state,
                showDetailsToggle = false,
                onSwitchFormat = viewModel::switchFormat,
                onBreadcrumbClick = { seg ->
                    seg.documentId?.let { docId ->
                        viewModel.selectDocument(docId, symbolId = seg.symbolId)
                    }
                },
                onToggleBookmark = viewModel::toggleBookmarkForCurrentDocument,
                onToggleInDocFind = { viewModel.toggleInDocFind() },
                onInDocFindQueryChange = viewModel::updateInDocFindQuery,
                onStepInDocFind = viewModel::stepInDocFind,
                onUpdateDisplayPrefs = { f, w, l, d ->
                    viewModel.updateDisplayPreferences(f, w, l, d)
                },
                onCopiedMessage = onCopiedText,
                onPreviewLayout = onOpenPreview,
            )

            ExplorerCompactPane.SEARCH -> ExplorerSearchPane(
                state = state,
                onQueryChange = viewModel::updateSearchQueryText,
                onExecuteSearch = viewModel::executeSearchNow,
                onCancelSearch = viewModel::cancelSearch,
                onToggleScope = viewModel::toggleSearchScope,
                onSelectAllScopes = viewModel::selectAllSearchScopes,
                onSelectMatchMode = viewModel::setSearchMatchMode,
                onToggleCaseSensitive = viewModel::toggleSearchCaseSensitive,
                onSelectDexFilter = viewModel::setSearchDexFilter,
                onChangePackagePrefix = viewModel::setSearchPackagePrefix,
                onSelectArtifactFilter = viewModel::setSearchArtifactFilter,
                onSelectVisibilityFilter = viewModel::setSearchVisibilityFilter,
                onLoadMore = viewModel::loadMoreSearchResults,
                onApplyRecentSearch = viewModel::applyRecentSearch,
                onClearRecentSearches = viewModel::clearSearchHistory,
                onOpenResult = viewModel::openSearchResult,
            )

            ExplorerCompactPane.DETAILS -> ExplorerDetailsPane(
                state = state,
                onJumpToSymbol = viewModel::jumpToSymbol,
                onBookmarkMethod = viewModel::bookmarkMethod,
                onOpenNavLink = viewModel::openNavLink,
                onCopyDescriptor = onCopyDescriptor,
            )
        }
    }
}

@Composable
private fun WideExplorerBody(
    state: ExplorerUiState,
    showDetails: Boolean,
    viewModel: ExplorerViewModel,
    onOpenDecompiler: () -> Unit,
    onOpenPreview: (String) -> Unit,
    onCopyDescriptor: (String) -> Unit,
    onCopiedText: (String) -> Unit,
    copiedDescMessage: String,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier.fillMaxSize()) {
        // Left Pane: Toggle between Package/Resources/Bookmarks/Recents Browser and Indexed Search
        Column(
            modifier = Modifier
                .weight(0.30f)
                .fillMaxHeight(),
        ) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainer,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    FilterChip(
                        selected = state.wideLeftMode == ExplorerWideLeftMode.BROWSER,
                        onClick = { viewModel.selectWideLeftMode(ExplorerWideLeftMode.BROWSER) },
                        modifier = Modifier.testTag("explorer_wide_mode_browser"),
                        leadingIcon = { Icon(Icons.Filled.FolderOpen, contentDescription = null) },
                        label = { Text(stringResource(R.string.explorer_tab_browser)) },
                    )
                    FilterChip(
                        selected = state.wideLeftMode == ExplorerWideLeftMode.SEARCH,
                        onClick = { viewModel.selectWideLeftMode(ExplorerWideLeftMode.SEARCH) },
                        modifier = Modifier.testTag("explorer_wide_mode_search"),
                        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                        label = { Text(stringResource(R.string.explorer_tab_search)) },
                    )
                }
            }
            Box(modifier = Modifier.weight(1f)) {
                if (state.wideLeftMode == ExplorerWideLeftMode.BROWSER) {
                    ExplorerNavigationPane(
                        state = state,
                        onSelectBrowserTab = viewModel::selectBrowserTab,
                        onSelectDexFilter = viewModel::setTreeDexFilter,
                        onTogglePackage = viewModel::togglePackageExpanded,
                        onCollapseAll = viewModel::collapseAllPackages,
                        onSelectDocument = { docId -> viewModel.selectDocument(docId) },
                        onOpenBookmark = viewModel::openBookmark,
                        onRemoveBookmark = viewModel::removeBookmark,
                        onOpenRecent = viewModel::openRecent,
                        onOpenDecompiler = onOpenDecompiler,
                    )
                } else {
                    ExplorerSearchPane(
                        state = state,
                        onQueryChange = viewModel::updateSearchQueryText,
                        onExecuteSearch = viewModel::executeSearchNow,
                        onCancelSearch = viewModel::cancelSearch,
                        onToggleScope = viewModel::toggleSearchScope,
                        onSelectAllScopes = viewModel::selectAllSearchScopes,
                        onSelectMatchMode = viewModel::setSearchMatchMode,
                        onToggleCaseSensitive = viewModel::toggleSearchCaseSensitive,
                        onSelectDexFilter = viewModel::setSearchDexFilter,
                        onChangePackagePrefix = viewModel::setSearchPackagePrefix,
                        onSelectArtifactFilter = viewModel::setSearchArtifactFilter,
                        onSelectVisibilityFilter = viewModel::setSearchVisibilityFilter,
                        onLoadMore = viewModel::loadMoreSearchResults,
                        onApplyRecentSearch = viewModel::applyRecentSearch,
                        onClearRecentSearches = viewModel::clearSearchHistory,
                        onOpenResult = viewModel::openSearchResult,
                    )
                }
            }
        }

        VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // Center Pane: Code & Document Viewer
        ExplorerCodePane(
            state = state,
            showDetailsToggle = true,
            onSwitchFormat = viewModel::switchFormat,
            onBreadcrumbClick = { seg ->
                seg.documentId?.let { docId ->
                    viewModel.selectDocument(docId, symbolId = seg.symbolId)
                }
            },
            onToggleBookmark = viewModel::toggleBookmarkForCurrentDocument,
            onToggleInDocFind = { viewModel.toggleInDocFind() },
            onInDocFindQueryChange = viewModel::updateInDocFindQuery,
            onStepInDocFind = viewModel::stepInDocFind,
            onUpdateDisplayPrefs = { f, w, l, d ->
                viewModel.updateDisplayPreferences(f, w, l, d)
            },
            onCopiedMessage = onCopiedText,
            onPreviewLayout = onOpenPreview,
            modifier = Modifier
                .weight(if (showDetails) 0.45f else 0.70f)
                .fillMaxHeight(),
        )

        // Optional Right Pane: Symbol & Cross-Navigation Details
        if (showDetails) {
            VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            ExplorerDetailsPane(
                state = state,
                onJumpToSymbol = viewModel::jumpToSymbol,
                onBookmarkMethod = viewModel::bookmarkMethod,
                onOpenNavLink = viewModel::openNavLink,
                onCopyDescriptor = { desc ->
                    onCopyDescriptor(desc)
                    onCopiedText(copiedDescMessage)
                },
                modifier = Modifier
                    .weight(0.25f)
                    .fillMaxHeight()
                    .testTag("explorer_wide_details_pane"),
            )
        }
    }
}
