package com.example.features.explorer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material.icons.filled.UnfoldLess
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.explorer.ExplorerBookmark
import com.example.explorer.ExplorerDocumentCatalog
import com.example.explorer.ExplorerDocumentRef
import com.example.explorer.ExplorerRecentEntry
import com.example.explorer.FlatTreeItem
import com.example.ui.components.EmptyState
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ExplorerNavigationPane(
    state: ExplorerUiState,
    onSelectBrowserTab: (ExplorerBrowserTab) -> Unit,
    onSelectDexFilter: (String?) -> Unit,
    onTogglePackage: (String) -> Unit,
    onCollapseAll: () -> Unit,
    onSelectDocument: (String) -> Unit,
    onOpenBookmark: (ExplorerBookmark) -> Unit,
    onRemoveBookmark: (String) -> Unit,
    onOpenRecent: (ExplorerRecentEntry) -> Unit,
    onOpenDecompiler: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            PrimaryScrollableTabRow(
                selectedTabIndex = state.browserTab.ordinal,
                edgePadding = 8.dp,
                containerColor = MaterialTheme.colorScheme.surfaceContainer,
            ) {
                ExplorerBrowserTab.entries.forEach { tab ->
                    val labelRes = when (tab) {
                        ExplorerBrowserTab.PACKAGES -> R.string.explorer_subtab_tree
                        ExplorerBrowserTab.RESOURCES -> R.string.explorer_subtab_files
                        ExplorerBrowserTab.BOOKMARKS -> R.string.explorer_subtab_bookmarks
                        ExplorerBrowserTab.RECENTS -> R.string.explorer_subtab_recents
                    }
                    Tab(
                        selected = state.browserTab == tab,
                        onClick = { onSelectBrowserTab(tab) },
                        modifier = Modifier.testTag("explorer_browser_tab_${tab.name}"),
                        text = {
                            Text(
                                text = stringResource(labelRes),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                    )
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            when (state.browserTab) {
                ExplorerBrowserTab.PACKAGES -> PackageTreePanel(
                    state = state,
                    onSelectDexFilter = onSelectDexFilter,
                    onTogglePackage = onTogglePackage,
                    onCollapseAll = onCollapseAll,
                    onSelectDocument = onSelectDocument,
                    onOpenDecompiler = onOpenDecompiler,
                )

                ExplorerBrowserTab.RESOURCES -> ResourcesCatalogPanel(
                    catalog = state.catalog,
                    activeDocumentId = state.activeDocumentRef?.documentId,
                    onSelectDocument = onSelectDocument,
                )

                ExplorerBrowserTab.BOOKMARKS -> BookmarksPanel(
                    bookmarks = state.bookmarks,
                    onOpenBookmark = onOpenBookmark,
                    onRemoveBookmark = onRemoveBookmark,
                )

                ExplorerBrowserTab.RECENTS -> RecentsPanel(
                    recents = state.recents,
                    onOpenRecent = onOpenRecent,
                )
            }
        }
    }
}

@Composable
private fun PackageTreePanel(
    state: ExplorerUiState,
    onSelectDexFilter: (String?) -> Unit,
    onTogglePackage: (String) -> Unit,
    onCollapseAll: () -> Unit,
    onSelectDocument: (String) -> Unit,
    onOpenDecompiler: () -> Unit,
) {
    if (state.classes.isEmpty()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            EmptyState(
                icon = Icons.Filled.Code,
                title = stringResource(R.string.explorer_no_decompilation_title),
                body = stringResource(R.string.explorer_no_decompilation_body),
            )
            Spacer(modifier = Modifier.height(12.dp))
            Button(
                onClick = onOpenDecompiler,
                modifier = Modifier.testTag("explorer_open_decompiler_button"),
            ) {
                Text(stringResource(R.string.explorer_open_decompiler_cta))
            }
        }
        return
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip(
                    selected = state.selectedDexTreeFilter == null,
                    onClick = { onSelectDexFilter(null) },
                    label = { Text("All (${state.classes.size})") },
                )
                state.dexUnits.forEach { unit ->
                    FilterChip(
                        selected = state.selectedDexTreeFilter == unit.dexFileName,
                        onClick = { onSelectDexFilter(unit.dexFileName) },
                        label = { Text("${unit.dexFileName} (${unit.classCount})") },
                    )
                }
            }
            IconButton(
                onClick = onCollapseAll,
                modifier = Modifier.testTag("explorer_collapse_all_button"),
            ) {
                Icon(
                    imageVector = Icons.Filled.UnfoldLess,
                    contentDescription = "Collapse all packages",
                )
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .testTag("explorer_package_tree_list"),
            contentPadding = PaddingValues(vertical = 6.dp, horizontal = 6.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            items(
                items = state.visibleTreeItems,
                key = { it.itemId },
            ) { row ->
                when (row) {
                    is FlatTreeItem.PackageRow -> PackageRowItem(
                        row = row,
                        onToggle = { onTogglePackage(row.node.nodeId) },
                    )
                    is FlatTreeItem.ClassRow -> ClassRowItem(
                        row = row,
                        isSelected = state.activeDocumentRef?.documentId == row.documentId,
                        onClick = { onSelectDocument(row.documentId) },
                    )
                }
            }
        }
    }
}

@Composable
private fun PackageRowItem(
    row: FlatTreeItem.PackageRow,
    onToggle: () -> Unit,
) {
    val node = row.node
    val indent = (row.depth * 14).dp
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onToggle)
            .testTag("explorer_pkg_row_${node.nodeId}"),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = MaterialTheme.shapes.small,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 6.dp + indent, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = if (row.isExpanded) Icons.Filled.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = if (row.isExpanded) "Collapse ${node.segmentName}" else "Expand ${node.segmentName}",
                modifier = Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.width(4.dp))
            Icon(
                imageVector = if (node.isFallbackGroup) {
                    Icons.Filled.WarningAmber
                } else if (row.isExpanded) {
                    Icons.Filled.FolderOpen
                } else {
                    Icons.Filled.Folder
                },
                contentDescription = null,
                modifier = Modifier.size(18.dp),
                tint = if (node.isFallbackGroup) {
                    LocalWorkstationStatusColors.current.caution
                } else {
                    MaterialTheme.colorScheme.primary
                },
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = node.segmentName,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(modifier = Modifier.width(6.dp))
            StatusChip(
                label = node.totalClassCount.toString(),
                containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ClassRowItem(
    row: FlatTreeItem.ClassRow,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    val cls = row.classRecord
    val indent = (row.depth * 14).dp
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .testTag("explorer_class_row_${cls.stableId}"),
        color = if (isSelected) {
            MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.72f)
        } else {
            MaterialTheme.colorScheme.surfaceContainerLowest
        },
        border = if (isSelected) BorderStroke(1.dp, MaterialTheme.colorScheme.primary) else null,
        shape = MaterialTheme.shapes.small,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 10.dp + indent, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = Icons.Filled.Code,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.tertiary,
            )
            Spacer(modifier = Modifier.width(8.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = cls.simpleName,
                    style = MaterialTheme.typography.bodyMedium,
                    fontFamily = JetBrainsMonoFontFamily,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${cls.dexFileName} • ${cls.methodCount}m / ${cls.fieldCount}f",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (cls.isPartialOrApproximate) {
                StatusChip(
                    label = "Approx",
                    containerColor = statusColors.cautionContainer,
                    contentColor = statusColors.caution,
                )
            }
        }
    }
}

@Composable
private fun ResourcesCatalogPanel(
    catalog: ExplorerDocumentCatalog?,
    activeDocumentId: String?,
    onSelectDocument: (String) -> Unit,
) {
    if (catalog == null) return
    val docs = buildList {
        catalog.manifestDocument?.let { add(it) }
        catalog.resourceTableDocument?.let { add(it) }
        addAll(catalog.xmlDocumentsByEntryId.values)
        addAll(catalog.textArtifactDocuments)
    }
    if (docs.isEmpty()) {
        EmptyState(
            icon = Icons.Filled.Description,
            title = "No Decoded Resources or Manifest",
            body = "Extract and decompile the APK to inspect AndroidManifest.xml, decoded XMLs, and resources.arsc.",
            modifier = Modifier.fillMaxSize().padding(16.dp),
        )
        return
    }
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("explorer_resources_list"),
        contentPadding = PaddingValues(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        items(docs, key = { it.documentId }) { doc ->
            DocumentCatalogRow(
                doc = doc,
                isSelected = doc.documentId == activeDocumentId,
                onClick = { onSelectDocument(doc.documentId) },
            )
        }
    }
}

@Composable
private fun DocumentCatalogRow(
    doc: ExplorerDocumentRef,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .testTag("explorer_doc_row_${doc.documentId}"),
        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f) else MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            1.dp,
            if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
        ),
        shape = MaterialTheme.shapes.small,
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = if (doc.kind == com.example.explorer.ExplorerDocumentKind.RESOURCE_TABLE) {
                    Icons.Filled.TableChart
                } else {
                    Icons.Filled.Description
                },
                contentDescription = null,
                tint = MaterialTheme.colorScheme.secondary,
                modifier = Modifier.size(20.dp),
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = doc.title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = doc.subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            StatusChip(
                label = doc.kind.label,
                containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun BookmarksPanel(
    bookmarks: List<ExplorerBookmark>,
    onOpenBookmark: (ExplorerBookmark) -> Unit,
    onRemoveBookmark: (String) -> Unit,
) {
    if (bookmarks.isEmpty()) {
        EmptyState(
            icon = Icons.Filled.Bookmark,
            title = stringResource(R.string.explorer_empty_bookmarks_title),
            body = stringResource(R.string.explorer_empty_bookmarks_body),
            modifier = Modifier.fillMaxSize().padding(16.dp),
        )
        return
    }
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("explorer_bookmarks_list"),
        contentPadding = PaddingValues(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        items(bookmarks, key = { it.bookmarkId }) { bm ->
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onOpenBookmark(bm) }
                    .testTag("explorer_bookmark_item_${bm.bookmarkId}"),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                shape = MaterialTheme.shapes.small,
            ) {
                Row(
                    modifier = Modifier.padding(start = 10.dp, top = 6.dp, bottom = 6.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = Icons.Filled.Bookmark,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = bm.title,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "${bm.targetType.label}${bm.dexOrigin?.let { " • $it" } ?: ""}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    IconButton(
                        onClick = { onRemoveBookmark(bm.bookmarkId) },
                        modifier = Modifier.testTag("explorer_remove_bookmark_${bm.bookmarkId}"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.DeleteOutline,
                            contentDescription = "Remove bookmark ${bm.title}",
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RecentsPanel(
    recents: List<ExplorerRecentEntry>,
    onOpenRecent: (ExplorerRecentEntry) -> Unit,
) {
    if (recents.isEmpty()) {
        EmptyState(
            icon = Icons.Filled.History,
            title = stringResource(R.string.explorer_empty_recents_title),
            body = stringResource(R.string.explorer_empty_recents_body),
            modifier = Modifier.fillMaxSize().padding(16.dp),
        )
        return
    }
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("explorer_recents_list"),
        contentPadding = PaddingValues(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        items(recents, key = { it.entryId }) { rec ->
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onOpenRecent(rec) }
                    .testTag("explorer_recent_item_${rec.entryId}"),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                shape = MaterialTheme.shapes.small,
            ) {
                Row(
                    modifier = Modifier.padding(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.History,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.size(18.dp),
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = rec.title,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "${rec.entryType.label} • ${rec.subtitle}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}
