package com.example.features.decompiler

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompiledMethodMetadata
import com.example.decompiler.DecompilerOutputFormat
import com.example.ui.components.EmptyState
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalSyntaxHighlightColors
import com.example.ui.theme.LocalWorkstationStatusColors

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DecompilerCodeViewer(
    state: DecompilerUiState,
    onSelectDexFilter: (String?) -> Unit,
    onSelectClass: (DecompiledClassRecord) -> Unit,
    onSwitchFormat: (DecompilerOutputFormat) -> Unit,
    onJumpToMethod: (DecompiledMethodMetadata, Boolean) -> Unit,
    onSearchQueryChange: (String) -> Unit,
    onStepSearch: (Int) -> Unit,
    onCopyCode: (String) -> Unit,
    onCopyDescriptor: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val syntaxColors = LocalSyntaxHighlightColors.current
    val listState = rememberLazyListState()

    val selectedClass = state.selectedClass
    val document = state.loadedDocument
    val lines = remember(document?.content) {
        document?.content?.lines().orEmpty()
    }
    val highlightedLineSet = remember(state.matchingLineNumbers) {
        state.matchingLineNumbers.toSet()
    }

    val headerItemCount = remember(state.dexUnits.size > 1, selectedClass != null) {
        1 + // honesty banner
            (if (state.dexUnits.size > 1) 1 else 0) +
            1 + // class selector
            (if (selectedClass != null) 1 else 0) +
            1 // code surface header
    }

    LaunchedEffect(state.scrollTriggerToken, state.targetLineNumber, lines.size, headerItemCount) {
        val target = state.targetLineNumber
        if (target != null && target > 1 && lines.isNotEmpty()) {
            val zeroBased = (target - 1).coerceIn(0, lines.lastIndex)
            listState.animateScrollToItem(headerItemCount + zeroBased)
        }
    }

    if (state.classes.isEmpty()) {
        Box(
            modifier = modifier
                .fillMaxSize()
                .padding(16.dp),
            contentAlignment = Alignment.Center,
        ) {
            EmptyState(
                icon = Icons.Filled.Code,
                title = stringResource(R.string.decompiler_empty_code_title),
                body = stringResource(R.string.decompiler_empty_code_body),
            )
        }
        return
    }

    Column(modifier = modifier.fillMaxSize()) {
        // Pinned in-class search bar so typing and Prev/Next arrows stay visible while jumping through code
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            OutlinedTextField(
                value = state.inClassSearchQuery,
                onValueChange = onSearchQueryChange,
                singleLine = true,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Filled.Search,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                },
                placeholder = {
                    Text(
                        text = stringResource(R.string.decompiler_search_in_class_hint),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                modifier = Modifier
                    .weight(1f)
                    .testTag("decompiler_in_class_search_input"),
            )
            if (state.inClassSearchQuery.isNotBlank()) {
                val matchCount = state.matchingLineNumbers.size
                val matchText = if (matchCount == 0) {
                    "0/0"
                } else {
                    "${state.activeSearchMatchIndex + 1}/$matchCount"
                }
                Text(
                    text = matchText,
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.testTag("decompiler_search_match_counter"),
                )
                IconButton(
                    onClick = { onStepSearch(-1) },
                    enabled = matchCount > 0,
                    modifier = Modifier.testTag("decompiler_search_prev_button"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.KeyboardArrowUp,
                        contentDescription = "Previous match",
                    )
                }
                IconButton(
                    onClick = { onStepSearch(1) },
                    enabled = matchCount > 0,
                    modifier = Modifier.testTag("decompiler_search_next_button"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.KeyboardArrowDown,
                        contentDescription = "Next match",
                    )
                }
            }
        }

        SelectionContainer(modifier = Modifier.weight(1f).fillMaxWidth()) {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("decompiler_code_viewer"),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
            // 1. Prominent honesty banner
            item(key = "honesty_banner") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = statusColors.cautionContainer.copy(alpha = 0.55f),
                    border = BorderStroke(1.dp, statusColors.caution.copy(alpha = 0.65f)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("decompiler_reconstructed_banner"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.WarningAmber,
                            contentDescription = null,
                            tint = statusColors.caution,
                            modifier = Modifier.size(18.dp),
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = stringResource(R.string.decompiler_reconstructed_banner_title),
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = document?.disclaimerBanner
                                    ?: stringResource(R.string.decompiler_reconstructed_banner_body),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }

            // 2. Multidex filter bar (when more than one DEX exists)
            if (state.dexUnits.size > 1) {
                item(key = "dex_filter_bar") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        FilterChip(
                            selected = state.selectedDexFilter == null,
                            onClick = { onSelectDexFilter(null) },
                            label = { Text("All DEX (${state.classes.size})") },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("decompiler_dex_filter_all"),
                        )
                        state.dexUnits.forEach { unit ->
                            FilterChip(
                                selected = state.selectedDexFilter == unit.dexFileName,
                                onClick = { onSelectDexFilter(unit.dexFileName) },
                                label = { Text("${unit.dexFileName} (${unit.classCount})") },
                                modifier = Modifier
                                    .heightIn(min = 48.dp)
                                    .testTag("decompiler_dex_filter_${unit.dexFileName}"),
                            )
                        }
                    }
                }
            }

            // 3. Class selector strip
            item(key = "class_selector") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .testTag("decompiler_class_selector_row"),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    state.filteredClasses.forEach { cls ->
                        val isSelected = cls.stableId == selectedClass?.stableId
                        FilterChip(
                            selected = isSelected,
                            onClick = { onSelectClass(cls) },
                            label = {
                                Text(
                                    text = cls.simpleName,
                                    fontFamily = JetBrainsMonoFontFamily,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("decompiler_class_chip_${cls.simpleName}"),
                        )
                    }
                }
            }

            // 4. Selected class metadata, format toggle & methods outline
            if (selectedClass != null) {
                item(key = "class_meta_card") {
                    Surface(
                        shape = MaterialTheme.shapes.medium,
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = selectedClass.effectiveDisplayName,
                                        style = MaterialTheme.typography.titleSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                        color = MaterialTheme.colorScheme.onSurface,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = "${selectedClass.dexFileName} • ${selectedClass.descriptor}",
                                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                IconButton(
                                    onClick = { onCopyDescriptor(selectedClass.descriptor) },
                                    modifier = Modifier.testTag("decompiler_copy_descriptor_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.ContentCopy,
                                        contentDescription = stringResource(R.string.decompiler_copy_descriptor),
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }

                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                if (selectedClass.mappedDisplayName != null) {
                                    StatusChip(
                                        label = "Mapping Applied",
                                        contentColor = MaterialTheme.colorScheme.primary,
                                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                                        dotColor = null,
                                    )
                                }
                                if (selectedClass.isObfuscatedHeuristic) {
                                    StatusChip(
                                        label = "Obfuscated Heuristic",
                                        contentColor = statusColors.caution,
                                        containerColor = statusColors.cautionContainer,
                                        dotColor = null,
                                    )
                                }
                                if (!selectedClass.hasLineNumbers) {
                                    StatusChip(
                                        label = "No Debug Line Numbers",
                                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                        dotColor = null,
                                    )
                                }
                                if (selectedClass.isPartialOrApproximate) {
                                    StatusChip(
                                        label = "Partial / Approximate",
                                        contentColor = statusColors.caution,
                                        containerColor = statusColors.cautionContainer,
                                        dotColor = null,
                                    )
                                }
                                selectedClass.sourceFileName?.let { src ->
                                    StatusChip(
                                        label = ".source $src",
                                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                        dotColor = null,
                                    )
                                }
                            }

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                FilterChip(
                                    selected = state.codeFormat == DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED,
                                    onClick = { onSwitchFormat(DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED) },
                                    label = { Text(stringResource(R.string.decompiler_format_java)) },
                                    modifier = Modifier
                                        .heightIn(min = 48.dp)
                                        .testTag("decompiler_format_java_chip"),
                                )
                                FilterChip(
                                    selected = state.codeFormat == DecompilerOutputFormat.SMALI,
                                    onClick = { onSwitchFormat(DecompilerOutputFormat.SMALI) },
                                    label = { Text(stringResource(R.string.decompiler_format_smali)) },
                                    modifier = Modifier
                                        .heightIn(min = 48.dp)
                                        .testTag("decompiler_format_smali_chip"),
                                )
                                OutlinedButton(
                                    onClick = { document?.content?.let(onCopyCode) },
                                    enabled = document != null,
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                    modifier = Modifier
                                        .heightIn(min = 48.dp)
                                        .testTag("decompiler_copy_code_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.ContentCopy,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(modifier = Modifier.size(4.dp))
                                    Text(text = stringResource(R.string.decompiler_copy_code))
                                }
                            }

                            if (selectedClass.methods.isNotEmpty()) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(
                                        text = "Methods (${selectedClass.methods.size}) — tap to jump, or jump directly to Smali",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .horizontalScroll(rememberScrollState()),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        selectedClass.methods.forEach { method ->
                                            Surface(
                                                shape = MaterialTheme.shapes.small,
                                                color = MaterialTheme.colorScheme.surfaceContainer,
                                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                            ) {
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    modifier = Modifier.padding(start = 6.dp, end = 2.dp),
                                                ) {
                                                    TextButton(
                                                        onClick = { onJumpToMethod(method, false) },
                                                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                                                        modifier = Modifier
                                                            .heightIn(min = 48.dp)
                                                            .testTag("decompiler_method_jump_${method.effectiveName}"),
                                                    ) {
                                                        Text(
                                                            text = "${method.effectiveName}()",
                                                            style = MaterialTheme.typography.labelMedium.copy(
                                                                fontFamily = JetBrainsMonoFontFamily,
                                                            ),
                                                        )
                                                    }
                                                    TextButton(
                                                        onClick = { onJumpToMethod(method, true) },
                                                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                                                        modifier = Modifier
                                                            .heightIn(min = 48.dp)
                                                            .testTag("decompiler_method_smali_${method.effectiveName}"),
                                                    ) {
                                                        Text(
                                                            text = stringResource(R.string.decompiler_jump_to_smali),
                                                            style = MaterialTheme.typography.labelSmall,
                                                            color = MaterialTheme.colorScheme.tertiary,
                                                        )
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 5. Code surface header
            item(key = "code_surface_header") {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("decompiler_code_surface"),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${state.codeFormat.label} • ${lines.size} lines",
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = if (state.codeFormat == DecompilerOutputFormat.SMALI) ".smali" else ".java (reconstructed)",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            }

            // 7. Syntax-highlighted code lines
            if (lines.isEmpty()) {
                item(key = "empty_code") {
                    Text(
                        text = "Select a class to load decompiled output.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            } else {
                itemsIndexed(
                    items = lines,
                    key = { idx, _ -> "${document?.classId}_${document?.format}_$idx" },
                ) { idx, rawLine ->
                    val lineNumber = idx + 1
                    val isTarget = state.targetLineNumber == lineNumber
                    val isMatch = lineNumber in highlightedLineSet
                    val rowBg = when {
                        isTarget -> MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.35f)
                        isMatch -> syntaxColors.searchMatchBackground.copy(alpha = 0.20f)
                        else -> MaterialTheme.colorScheme.surfaceContainerLowest
                    }
                    val annotated = remember(rawLine, state.codeFormat, syntaxColors, state.inClassSearchQuery) {
                        CodeSyntaxHighlighter.highlightLine(
                            line = rawLine,
                            format = state.codeFormat,
                            colors = syntaxColors,
                            searchQuery = state.inClassSearchQuery,
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(rowBg)
                            .padding(horizontal = 8.dp, vertical = 1.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Text(
                            text = lineNumber.toString().padStart(4, ' '),
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontFamily = JetBrainsMonoFontFamily,
                                fontSize = 11.sp,
                                fontWeight = if (isTarget) FontWeight.Bold else FontWeight.Normal,
                            ),
                            color = if (isTarget) {
                                MaterialTheme.colorScheme.primary
                            } else {
                                syntaxColors.comment
                            },
                            modifier = Modifier
                                .widthIn(min = 38.dp)
                                .padding(end = 10.dp),
                        )
                        Text(
                            text = annotated,
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontFamily = JetBrainsMonoFontFamily,
                                fontSize = 12.sp,
                                lineHeight = 17.sp,
                            ),
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (lineNumber == lines.size) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                    }
                }
            }
        }
        }
    }
}
