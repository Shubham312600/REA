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
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.explorer.search.RecentSearchRecord
import com.example.explorer.search.SearchArtifactFilter
import com.example.explorer.search.SearchMatchMode
import com.example.explorer.search.SearchResultItem
import com.example.explorer.search.SearchScope
import com.example.explorer.search.SearchUiState
import com.example.explorer.search.SearchVisibilityFilter
import com.example.ui.components.EmptyState
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun ExplorerSearchPane(
    state: ExplorerUiState,
    onQueryChange: (String) -> Unit,
    onExecuteSearch: () -> Unit,
    onCancelSearch: () -> Unit,
    onToggleScope: (SearchScope) -> Unit,
    onSelectAllScopes: () -> Unit,
    onSelectMatchMode: (SearchMatchMode) -> Unit,
    onToggleCaseSensitive: () -> Unit,
    onSelectDexFilter: (String?) -> Unit,
    onChangePackagePrefix: (String) -> Unit,
    onSelectArtifactFilter: (SearchArtifactFilter) -> Unit,
    onSelectVisibilityFilter: (SearchVisibilityFilter) -> Unit,
    onLoadMore: () -> Unit,
    onApplyRecentSearch: (RecentSearchRecord) -> Unit,
    onClearRecentSearches: () -> Unit,
    onOpenResult: (SearchResultItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    var filtersExpanded by rememberSaveable { mutableStateOf(false) }

    Surface(
        modifier = modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Search input bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedTextField(
                    value = state.searchQuery.text,
                    onValueChange = onQueryChange,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("explorer_search_input"),
                    placeholder = {
                        Text(
                            text = stringResource(R.string.explorer_search_hint),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { onExecuteSearch() }),
                    leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                    trailingIcon = {
                        if (state.searchQuery.text.isNotEmpty()) {
                            IconButton(
                                onClick = { onQueryChange("") },
                                modifier = Modifier.testTag("explorer_search_clear_button"),
                            ) {
                                Icon(Icons.Filled.Close, contentDescription = "Clear search query")
                            }
                        }
                    },
                )
                IconButton(
                    onClick = { filtersExpanded = !filtersExpanded },
                    modifier = Modifier.testTag("explorer_search_filters_toggle"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.FilterList,
                        contentDescription = "Toggle search filters",
                        tint = if (filtersExpanded) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            // 8 Search Scopes
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FilterChip(
                    selected = state.searchQuery.scopes.size == SearchScope.entries.size,
                    onClick = onSelectAllScopes,
                    modifier = Modifier.testTag("explorer_scope_chip_ALL"),
                    label = { Text("All Scopes") },
                )
                SearchScope.entries.forEach { scope ->
                    FilterChip(
                        selected = scope in state.searchQuery.scopes,
                        onClick = { onToggleScope(scope) },
                        modifier = Modifier.testTag("explorer_scope_chip_${scope.name}"),
                        label = { Text(scope.shortLabel) },
                    )
                }
            }

            // Match mode & case sensitivity row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SearchMatchMode.entries.forEach { mode ->
                    FilterChip(
                        selected = state.searchQuery.matchMode == mode,
                        onClick = { onSelectMatchMode(mode) },
                        modifier = Modifier.testTag("explorer_match_mode_${mode.name}"),
                        label = { Text(mode.label) },
                    )
                }
                FilterChip(
                    selected = state.searchQuery.caseSensitive,
                    onClick = onToggleCaseSensitive,
                    modifier = Modifier.testTag("explorer_case_toggle"),
                    label = { Text("Case") },
                )
            }

            // Expandable filter drawer
            if (filtersExpanded) {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    shape = MaterialTheme.shapes.small,
                ) {
                    Column(
                        modifier = Modifier.padding(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        OutlinedTextField(
                            value = state.searchQuery.packagePrefixFilter,
                            onValueChange = onChangePackagePrefix,
                            label = { Text("Package prefix (e.g. com.example)") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(onSearch = { onExecuteSearch() }),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("explorer_filter_package_input"),
                        )
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            FilterChip(
                                selected = state.searchQuery.dexFilter == null,
                                onClick = { onSelectDexFilter(null) },
                                label = { Text("All DEX") },
                            )
                            state.dexUnits.forEach { unit ->
                                FilterChip(
                                    selected = state.searchQuery.dexFilter == unit.dexFileName,
                                    onClick = { onSelectDexFilter(unit.dexFileName) },
                                    label = { Text(unit.dexFileName) },
                                )
                            }
                        }
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            SearchArtifactFilter.entries.forEach { af ->
                                FilterChip(
                                    selected = state.searchQuery.artifactFilter == af,
                                    onClick = { onSelectArtifactFilter(af) },
                                    label = { Text(af.label) },
                                )
                            }
                        }
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            SearchVisibilityFilter.entries.forEach { vf ->
                                FilterChip(
                                    selected = state.searchQuery.visibilityFilter == vf,
                                    onClick = { onSelectVisibilityFilter(vf) },
                                    label = { Text(vf.label) },
                                )
                            }
                        }
                    }
                }
            }

            // Recent searches chips
            if (state.recentSearches.isNotEmpty() && state.searchUiState is SearchUiState.Idle) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Recent",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        state.recentSearches.take(10).forEach { rec ->
                            SuggestionChip(
                                onClick = { onApplyRecentSearch(rec) },
                                label = { Text("${rec.queryText} (${rec.resultCount})") },
                            )
                        }
                    }
                    TextButton(onClick = onClearRecentSearches) {
                        Text("Clear")
                    }
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            // Search State Body
            when (val searchState = state.searchUiState) {
                is SearchUiState.Idle -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        EmptyState(
                            icon = Icons.Filled.Search,
                            title = stringResource(R.string.explorer_search_idle_title),
                            body = stringResource(R.string.explorer_search_idle_body),
                        )
                        state.searchIndexMeta?.let { meta ->
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = "Indexed ${meta.totalEntries} entries in ${meta.buildDurationMs} ms",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }

                is SearchUiState.Indexing -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(20.dp)
                            .testTag("explorer_search_indexing"),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = stringResource(R.string.explorer_indexing_label),
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = searchState.stageLabel,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        val frac = searchState.progressFraction
                        if (frac != null) {
                            LinearProgressIndicator(progress = { frac }, modifier = Modifier.fillMaxWidth())
                        } else {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        }
                        Spacer(modifier = Modifier.height(12.dp))
                        OutlinedButton(
                            onClick = onCancelSearch,
                            modifier = Modifier.testTag("explorer_search_cancel_button"),
                        ) {
                            Text("Cancel")
                        }
                    }
                }

                is SearchUiState.Searching -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(20.dp)
                            .testTag("explorer_search_running"),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        CircularProgressIndicator()
                        Spacer(modifier = Modifier.height(10.dp))
                        Text("Searching \"${searchState.queryText}\"…")
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedButton(onClick = onCancelSearch) {
                            Text("Cancel")
                        }
                    }
                }

                is SearchUiState.Failed -> {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp)
                            .testTag("explorer_search_error"),
                        color = MaterialTheme.colorScheme.errorContainer,
                        shape = MaterialTheme.shapes.medium,
                    ) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Text(
                                text = "Search Failed",
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = searchState.userMessage,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                        }
                    }
                }

                is SearchUiState.NoResults -> {
                    EmptyState(
                        icon = Icons.Filled.SearchOff,
                        title = stringResource(R.string.explorer_search_no_results_title),
                        body = "${stringResource(R.string.explorer_search_no_results_body)} (${searchState.elapsedMs} ms)",
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(16.dp)
                            .testTag("explorer_search_no_results"),
                    )
                }

                is SearchUiState.Results -> {
                    SearchResultsList(
                        resultsState = searchState,
                        onOpenResult = onOpenResult,
                        onLoadMore = onLoadMore,
                    )
                }
            }
        }
    }
}

@Composable
private fun SearchResultsList(
    resultsState: SearchUiState.Results,
    onOpenResult: (SearchResultItem) -> Unit,
    onLoadMore: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = "${resultsState.totalMatchedCount} matches (${resultsState.elapsedMs} ms)",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.testTag("explorer_search_count_label"),
            )
            if (resultsState.isPartialTruncated) {
                StatusChip(
                    label = "Partial / Capped",
                    containerColor = statusColors.cautionContainer,
                    contentColor = statusColors.caution,
                )
            }
        }
        resultsState.truncationReason?.let { reason ->
            Text(
                text = reason,
                style = MaterialTheme.typography.labelSmall,
                color = statusColors.caution,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 2.dp),
            )
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .testTag("explorer_search_results_list"),
            contentPadding = PaddingValues(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            items(resultsState.items, key = { it.resultId }) { item ->
                SearchResultCard(
                    item = item,
                    onClick = { onOpenResult(item) },
                )
            }
            if (resultsState.hasMore) {
                item(key = "load_more") {
                    Button(
                        onClick = onLoadMore,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp)
                            .testTag("explorer_search_load_more"),
                    ) {
                        Text("Load More Results")
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchResultCard(
    item: SearchResultItem,
    onClick: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .testTag("explorer_search_result_${item.resultId}"),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shape = MaterialTheme.shapes.small,
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                StatusChip(
                    label = item.scope.shortLabel,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                )
                item.dexOrigin?.let { dex ->
                    StatusChip(
                        label = dex,
                        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
                StatusChip(
                    label = item.locationLabel,
                    containerColor = if (item.locationResolvable) statusColors.infoContainer else statusColors.cautionContainer,
                    contentColor = if (item.locationResolvable) statusColors.info else statusColors.caution,
                )
            }
            Text(
                text = item.classOrFileLabel,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            item.contextLabel?.let { ctx ->
                Text(
                    text = ctx,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                text = item.snippet,
                style = MaterialTheme.typography.bodySmall,
                fontFamily = JetBrainsMonoFontFamily,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (!item.locationResolvable) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.WarningAmber,
                        contentDescription = null,
                        modifier = Modifier.size(14.dp),
                        tint = statusColors.caution,
                    )
                    Text(
                        text = "Opens file cleanly (exact source line unavailable)",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}
