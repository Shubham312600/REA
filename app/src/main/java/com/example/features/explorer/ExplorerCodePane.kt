package com.example.features.explorer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.FindInPage
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.decompiler.DecompiledMethodMetadata
import com.example.explorer.BreadcrumbSegment
import com.example.explorer.ExplorerDocumentKind
import com.example.explorer.ExplorerFormat
import com.example.explorer.ExplorerLoadedDocument
import com.example.explorer.ExplorerNavLink
import com.example.features.decompiler.CodeSyntaxHighlighter
import com.example.ui.components.EmptyState
import com.example.ui.components.ErrorBanner
import com.example.ui.components.LoadingIndicator
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalSyntaxHighlightColors
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun ExplorerCodePane(
    state: ExplorerUiState,
    showDetailsToggle: Boolean,
    onSwitchFormat: (ExplorerFormat) -> Unit,
    onBreadcrumbClick: (BreadcrumbSegment) -> Unit,
    onToggleBookmark: () -> Unit,
    onToggleInDocFind: () -> Unit,
    onInDocFindQueryChange: (String) -> Unit,
    onStepInDocFind: (Int) -> Unit,
    onUpdateDisplayPrefs: (Int, Boolean, Boolean, Boolean) -> Unit,
    onCopiedMessage: (String) -> Unit,
    modifier: Modifier = Modifier,
    onPreviewLayout: (documentId: String) -> Unit = {},
) {
    var prefsOpen by rememberSaveable { mutableStateOf(false) }
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    val copiedTextMsg = stringResource(R.string.explorer_copied_text)
    val listState = rememberLazyListState()
    val horizontalScrollState = rememberScrollState()
    val syntaxColors = LocalSyntaxHighlightColors.current
    val statusColors = LocalWorkstationStatusColors.current

    LaunchedEffect(state.scrollTriggerToken) {
        val target = state.targetZeroBasedLine
        val total = state.loadedDocument?.lines?.size ?: 0
        if (target != null && target in 0 until total) {
            listState.animateScrollToItem(target)
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surfaceContainerLowest)
            .onPreviewKeyEvent { keyEvent ->
                if (keyEvent.type == KeyEventType.KeyDown && keyEvent.isCtrlPressed && keyEvent.key == Key.F) {
                    onToggleInDocFind()
                    true
                } else {
                    false
                }
            },
    ) {
        // Breadcrumbs + Actions toolbar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceContainer)
                .padding(horizontal = 8.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                state.breadcrumbs.forEachIndexed { idx, seg ->
                    if (idx > 0) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        text = seg.label,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = if (idx == state.breadcrumbs.lastIndex) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (idx == state.breadcrumbs.lastIndex) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        modifier = Modifier
                            .clickable(enabled = seg.documentId != null || seg.packageId != null) {
                                onBreadcrumbClick(seg)
                            }
                            .padding(horizontal = 4.dp, vertical = 8.dp),
                    )
                }
            }

            IconButton(
                onClick = onToggleBookmark,
                enabled = state.loadedDocument != null,
                modifier = Modifier.testTag("explorer_bookmark_button"),
            ) {
                Icon(
                    imageVector = if (state.isCurrentDocumentBookmarked) Icons.Filled.Bookmark else Icons.Filled.BookmarkBorder,
                    contentDescription = stringResource(R.string.explorer_cd_toggle_bookmark),
                    tint = if (state.isCurrentDocumentBookmarked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            IconButton(
                onClick = onToggleInDocFind,
                enabled = state.loadedDocument != null,
                modifier = Modifier.testTag("explorer_find_toggle_button"),
            ) {
                Icon(
                    imageVector = Icons.Filled.FindInPage,
                    contentDescription = stringResource(R.string.explorer_cd_toggle_find),
                    tint = if (state.isInDocFindOpen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            IconButton(
                onClick = {
                    state.loadedDocument?.let { doc ->
                        clipboard.setText(AnnotatedString(doc.rawText))
                        onCopiedMessage(copiedTextMsg)
                    }
                },
                enabled = state.loadedDocument != null,
                modifier = Modifier.testTag("explorer_copy_doc_button"),
            ) {
                Icon(
                    imageVector = Icons.Filled.ContentCopy,
                    contentDescription = stringResource(R.string.decompiler_copy_code),
                )
            }

            IconButton(
                onClick = { prefsOpen = !prefsOpen },
                modifier = Modifier.testTag("explorer_display_prefs_button"),
            ) {
                Icon(
                    imageVector = Icons.Filled.Tune,
                    contentDescription = stringResource(R.string.explorer_cd_display_prefs),
                    tint = if (prefsOpen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (showDetailsToggle) {
                IconButton(
                    onClick = {
                        onUpdateDisplayPrefs(
                            state.fontSizeSp,
                            state.wordWrap,
                            state.showLineNumbers,
                            !state.showDetailsPanel,
                        )
                    },
                    modifier = Modifier.testTag("explorer_details_toggle_button"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Info,
                        contentDescription = stringResource(R.string.explorer_cd_toggle_details),
                        tint = if (state.showDetailsPanel) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        // Format switcher chips + Reconstructed Preview link for layout XMLs
        val availableFormats = state.activeDocumentRef?.availableFormats.orEmpty()
        val activeDocRef = state.activeDocumentRef
        val isLayoutXml = activeDocRef != null &&
            activeDocRef.kind == ExplorerDocumentKind.XML_RESOURCE &&
            (activeDocRef.subtitle.contains("res/layout", ignoreCase = true) ||
                activeDocRef.documentId.contains("layout", ignoreCase = true))
        if (availableFormats.isNotEmpty() || isLayoutXml) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceContainerLow)
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                availableFormats.forEach { fmt ->
                    FilterChip(
                        selected = state.activeFormat == fmt,
                        onClick = { onSwitchFormat(fmt) },
                        modifier = Modifier.testTag("explorer_format_chip_${fmt.name}"),
                        label = { Text(fmt.label) },
                    )
                }
                if (isLayoutXml && activeDocRef != null) {
                    FilterChip(
                        selected = false,
                        onClick = { onPreviewLayout(activeDocRef.documentId) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Filled.Layers,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                        },
                        label = { Text(stringResource(R.string.explorer_preview_layout_action)) },
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("explorer_preview_layout_button"),
                    )
                }
                state.loadedDocument?.let { doc ->
                    StatusChip(
                        label = if (doc.hasMeaningfulLineNumbers) doc.gutterTitle else "No source lines",
                        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        // Display Preferences inline panel
        if (prefsOpen) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 4.dp)
                    .testTag("explorer_display_prefs_panel"),
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                shape = MaterialTheme.shapes.small,
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Font ${state.fontSizeSp}sp", style = MaterialTheme.typography.labelMedium)
                        IconButton(
                            onClick = {
                                onUpdateDisplayPrefs(
                                    (state.fontSizeSp - 1).coerceAtLeast(10),
                                    state.wordWrap,
                                    state.showLineNumbers,
                                    state.showDetailsPanel,
                                )
                            },
                        ) {
                            Icon(Icons.Filled.Remove, contentDescription = "Decrease font size")
                        }
                        IconButton(
                            onClick = {
                                onUpdateDisplayPrefs(
                                    (state.fontSizeSp + 1).coerceAtMost(20),
                                    state.wordWrap,
                                    state.showLineNumbers,
                                    state.showDetailsPanel,
                                )
                            },
                        ) {
                            Icon(Icons.Filled.Add, contentDescription = "Increase font size")
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Wrap", style = MaterialTheme.typography.labelMedium)
                        Switch(
                            checked = state.wordWrap,
                            onCheckedChange = { wrap ->
                                onUpdateDisplayPrefs(state.fontSizeSp, wrap, state.showLineNumbers, state.showDetailsPanel)
                            },
                            modifier = Modifier.testTag("explorer_pref_wrap_switch"),
                        )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Gutter", style = MaterialTheme.typography.labelMedium)
                        Switch(
                            checked = state.showLineNumbers,
                            onCheckedChange = { gutter ->
                                onUpdateDisplayPrefs(state.fontSizeSp, state.wordWrap, gutter, state.showDetailsPanel)
                            },
                            modifier = Modifier.testTag("explorer_pref_gutter_switch"),
                        )
                    }
                }
            }
        }

        // In-Document Find Bar
        if (state.isInDocFindOpen) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 4.dp)
                    .testTag("explorer_find_bar"),
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                shape = MaterialTheme.shapes.small,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    OutlinedTextField(
                        value = state.inDocFindQuery,
                        onValueChange = onInDocFindQueryChange,
                        placeholder = { Text(stringResource(R.string.explorer_in_doc_find_hint)) },
                        singleLine = true,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("explorer_find_input"),
                    )
                    if (state.inDocFindQuery.isNotEmpty()) {
                        val counter = if (state.inDocMatchZeroLines.isEmpty()) {
                            "0/0"
                        } else {
                            "${state.inDocActiveMatchIdx + 1}/${state.inDocMatchZeroLines.size}"
                        }
                        Text(
                            text = counter,
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.padding(horizontal = 4.dp),
                        )
                    }
                    IconButton(
                        onClick = { onStepInDocFind(-1) },
                        enabled = state.inDocMatchZeroLines.isNotEmpty(),
                    ) {
                        Icon(Icons.Filled.KeyboardArrowUp, contentDescription = "Previous match")
                    }
                    IconButton(
                        onClick = { onStepInDocFind(1) },
                        enabled = state.inDocMatchZeroLines.isNotEmpty(),
                    ) {
                        Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "Next match")
                    }
                    IconButton(onClick = onToggleInDocFind) {
                        Icon(Icons.Filled.Close, contentDescription = "Close find")
                    }
                }
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // Document Body States
        when {
            state.isLoadingDocument -> {
                LoadingIndicator(
                    caption = "Loading document…",
                    modifier = Modifier.fillMaxSize(),
                )
            }

            state.documentError != null -> {
                Box(modifier = Modifier.fillMaxSize().padding(16.dp)) {
                    ErrorBanner(
                        error = state.documentError,
                        onDismiss = {},
                    )
                }
            }

            state.loadedDocument == null -> {
                EmptyState(
                    icon = Icons.Filled.Info,
                    title = "Select a Class, Manifest, or Resource",
                    body = "Use the package browser or Search tab to inspect decompiled Java-like code, Smali, XMLs, or resources.",
                    modifier = Modifier.fillMaxSize().padding(24.dp),
                )
            }

            else -> {
                val doc = state.loadedDocument
                // Banner notice (honest reconstruction / absent line numbers / warnings)
                if (doc.bannerTitle != null) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        color = if (doc.isIncompleteOrApproximate) {
                            statusColors.cautionContainer.copy(alpha = 0.72f)
                        } else {
                            statusColors.infoContainer.copy(alpha = 0.65f)
                        },
                        shape = MaterialTheme.shapes.small,
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                imageVector = if (doc.isIncompleteOrApproximate) Icons.Filled.WarningAmber else Icons.Filled.Info,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                                tint = if (doc.isIncompleteOrApproximate) statusColors.caution else statusColors.info,
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = doc.bannerTitle,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (doc.isIncompleteOrApproximate) statusColors.caution else statusColors.info,
                                )
                                doc.bannerBody?.let { body ->
                                    Text(
                                        text = body,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                            }
                        }
                    }
                }

                // Code viewport
                val activeHighlightLine = state.targetZeroBasedLine
                val findHighlightLines = remember(state.inDocMatchZeroLines) {
                    state.inDocMatchZeroLines.toSet()
                }
                val decompilerFormat = doc.format.toDecompilerFormat()

                val codeContent: @Composable () -> Unit = {
                    SelectionContainer {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag("explorer_code_lines_list"),
                            contentPadding = PaddingValues(vertical = 8.dp),
                        ) {
                            itemsIndexed(
                                items = doc.lines,
                                key = { idx, _ -> idx },
                            ) { zeroIdx, lineText ->
                                val isTarget = zeroIdx == activeHighlightLine || zeroIdx in findHighlightLines
                                val gutterText = if (state.showLineNumbers && doc.hasMeaningfulLineNumbers) {
                                    doc.gutterLabels.getOrNull(zeroIdx) ?: ""
                                } else {
                                    null
                                }
                                val highlighted = remember(lineText, decompilerFormat, state.inDocFindQuery, syntaxColors) {
                                    CodeSyntaxHighlighter.highlightLine(
                                        line = lineText,
                                        format = decompilerFormat,
                                        colors = syntaxColors,
                                        searchQuery = state.inDocFindQuery,
                                    )
                                }
                                Row(
                                    modifier = Modifier
                                        .then(if (state.wordWrap) Modifier.fillMaxWidth() else Modifier.widthIn(min = 600.dp))
                                        .background(
                                            if (isTarget) {
                                                syntaxColors.searchMatchBackground.copy(alpha = 0.45f)
                                            } else {
                                                MaterialTheme.colorScheme.surfaceContainerLowest
                                            },
                                        )
                                        .padding(horizontal = 8.dp, vertical = 1.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    if (gutterText != null) {
                                        Text(
                                            text = gutterText,
                                            style = MaterialTheme.typography.labelSmall.copy(
                                                fontFamily = JetBrainsMonoFontFamily,
                                                fontSize = (state.fontSizeSp - 1).coerceAtLeast(9).sp,
                                            ),
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            textAlign = TextAlign.End,
                                            modifier = Modifier
                                                .width(68.dp)
                                                .padding(end = 10.dp),
                                            maxLines = 1,
                                        )
                                    }
                                    Text(
                                        text = highlighted,
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            fontFamily = JetBrainsMonoFontFamily,
                                            fontSize = state.fontSizeSp.sp,
                                            lineHeight = (state.fontSizeSp + 6).sp,
                                        ),
                                        softWrap = state.wordWrap,
                                    )
                                }
                            }
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                ) {
                    if (state.wordWrap) {
                        codeContent()
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .horizontalScroll(horizontalScrollState),
                        ) {
                            codeContent()
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ExplorerDetailsPane(
    state: ExplorerUiState,
    onJumpToSymbol: (String) -> Unit,
    onBookmarkMethod: (DecompiledMethodMetadata) -> Unit,
    onOpenNavLink: (ExplorerNavLink) -> Unit,
    onCopyDescriptor: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val doc = state.loadedDocument
    val docRef = state.activeDocumentRef
    Surface(
        modifier = modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        if (docRef == null || doc == null) {
            EmptyState(
                icon = Icons.Filled.Info,
                title = "No Symbol Details",
                body = "Open a class, manifest, or resource to inspect descriptors, methods, fields, and cross-links.",
                modifier = Modifier.fillMaxSize().padding(16.dp),
            )
            return@Surface
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .testTag("explorer_details_list"),
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item(key = "header") {
                Surface(
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    shape = MaterialTheme.shapes.small,
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = docRef.title,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = docRef.subtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        docRef.originalDescriptor?.let { desc ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = desc,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = JetBrainsMonoFontFamily,
                                    modifier = Modifier.weight(1f),
                                )
                                IconButton(
                                    onClick = { onCopyDescriptor(desc) },
                                    modifier = Modifier.testTag("explorer_copy_descriptor_button"),
                                ) {
                                    Icon(
                                        imageVector = Icons.Filled.ContentCopy,
                                        contentDescription = stringResource(R.string.decompiler_copy_descriptor),
                                    )
                                }
                            }
                        }
                        docRef.classRecord?.let { cls ->
                            Text(
                                text = "Access: ${cls.accessSummary} • DEX: ${cls.dexFileName}",
                                style = MaterialTheme.typography.labelSmall,
                            )
                            cls.superClassDescriptor?.let { sup ->
                                Text(
                                    text = "Extends: $sup",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = JetBrainsMonoFontFamily,
                                )
                            }
                            if (!cls.hasLineNumbers) {
                                Text(
                                    text = "Note: DEX debug_info_item missing; Java-like line numbers are not fabricated.",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = LocalWorkstationStatusColors.current.caution,
                                )
                            }
                        }
                    }
                }
            }

            // Cross-links
            if (doc.crossLinks.isNotEmpty()) {
                item(key = "links_header") {
                    Text(
                        text = "Cross-Navigation (${doc.crossLinks.size})",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(doc.crossLinks, key = { it.id }) { link ->
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = link.isResolvable) { onOpenNavLink(link) }
                            .testTag("explorer_nav_link_${link.id}"),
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
                                imageVector = Icons.Filled.Link,
                                contentDescription = null,
                                tint = if (link.isResolvable) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(18.dp),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = link.label,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = link.detail,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }

            // Class Methods
            val methods = docRef.classRecord?.methods.orEmpty()
            if (methods.isNotEmpty()) {
                item(key = "methods_header") {
                    Text(
                        text = "Methods (${methods.size})",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(methods, key = { it.stableId }) { method ->
                    val isSelected = state.selectedSymbolId == method.stableId
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onJumpToSymbol(method.stableId) }
                            .testTag("explorer_method_item_${method.stableId}"),
                        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f) else MaterialTheme.colorScheme.surface,
                        border = BorderStroke(
                            1.dp,
                            if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        ),
                        shape = MaterialTheme.shapes.small,
                    ) {
                        Row(
                            modifier = Modifier.padding(start = 10.dp, top = 6.dp, bottom = 6.dp, end = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${method.effectiveName}(${method.parameterTypes.joinToString(", ")})",
                                    style = MaterialTheme.typography.bodySmall,
                                    fontFamily = JetBrainsMonoFontFamily,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = "${method.accessSummary} -> ${method.returnType} • @0x${method.codeOffset.toString(16).padStart(4, '0')}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            IconButton(
                                onClick = { onBookmarkMethod(method) },
                                modifier = Modifier.testTag("explorer_bookmark_method_${method.stableId}"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.BookmarkBorder,
                                    contentDescription = "Bookmark method ${method.effectiveName}",
                                )
                            }
                        }
                    }
                }
            }

            // Class Fields
            val fields = docRef.classRecord?.fields.orEmpty()
            if (fields.isNotEmpty()) {
                item(key = "fields_header") {
                    Text(
                        text = "Fields (${fields.size})",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(fields, key = { "fld_${it.name}_${it.descriptor}" }) { field ->
                    Surface(
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        shape = MaterialTheme.shapes.small,
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(10.dp),
                        ) {
                            Text(
                                text = "${field.mappedName ?: field.name}: ${field.typeName}",
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = JetBrainsMonoFontFamily,
                                fontWeight = FontWeight.Medium,
                            )
                            Text(
                                text = "${field.accessSummary} • ${field.descriptor}${field.initialValue?.let { " = $it" } ?: ""}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}
