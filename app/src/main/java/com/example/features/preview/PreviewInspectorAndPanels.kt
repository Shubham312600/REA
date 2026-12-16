package com.example.features.preview

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Android
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.ScreenRotation
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.preview.DevicePreviewProfile
import com.example.preview.DiscoveredPreviewScreen
import com.example.preview.PreviewApiProfile
import com.example.preview.PreviewAsset
import com.example.preview.PreviewBundleResult
import com.example.preview.PreviewDensityBucket
import com.example.preview.PreviewDiagnosticSeverity
import com.example.preview.PreviewEvidenceSource
import com.example.preview.PreviewIrNode
import com.example.preview.PreviewOrientation
import com.example.preview.PreviewScreenSourceType
import com.example.preview.PreviewSizeCategory
import com.example.ui.components.EmptyState
import com.example.ui.components.StatusChip
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ScreenPickerPanel(
    screens: List<DiscoveredPreviewScreen>,
    selectedScreenId: String?,
    onSelectScreen: (DiscoveredPreviewScreen) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("preview_screen_picker_list"),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(screens, key = { it.screenId }) { screen ->
            val selected = screen.screenId == selectedScreenId
            Surface(
                onClick = { onSelectScreen(screen) },
                shape = MaterialTheme.shapes.medium,
                color = if (selected) {
                    MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.48f)
                } else {
                    MaterialTheme.colorScheme.surfaceContainerLow
                },
                border = BorderStroke(
                    width = if (selected) 1.5.dp else 1.dp,
                    color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("preview_screen_item_${screen.screenId}"),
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
                        Icon(
                            imageVector = when {
                                screen.isLauncherActivity -> Icons.Filled.Star
                                screen.sourceType == PreviewScreenSourceType.MANIFEST_LINKED -> Icons.Filled.Android
                                else -> Icons.Filled.Description
                            },
                            contentDescription = null,
                            tint = if (screen.isLauncherActivity) statusColors.ready else MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = screen.displayTitle,
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        StatusChip(
                            label = if (screen.sourceType == PreviewScreenSourceType.MANIFEST_LINKED) {
                                screen.confidence.label
                            } else {
                                "XML"
                            },
                            contentColor = if (screen.confidence.name == "INFERRED") {
                                statusColors.caution
                            } else {
                                statusColors.info
                            },
                            containerColor = if (screen.confidence.name == "INFERRED") {
                                statusColors.cautionContainer
                            } else {
                                statusColors.infoContainer
                            },
                            dotColor = null,
                        )
                    }
                    Text(
                        text = screen.subtitle,
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = screen.evidenceDetail,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DeviceProfileControlsPanel(
    profile: DevicePreviewProfile,
    availableLocales: List<String>,
    showHierarchyBounds: Boolean,
    zoomScale: Float,
    onUpdateProfile: (DevicePreviewProfile) -> Unit,
    onToggleHierarchyBounds: (Boolean) -> Unit,
    onUpdateZoom: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("preview_profile_controls_panel"),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Surface(
            shape = MaterialTheme.shapes.small,
            color = statusColors.infoContainer.copy(alpha = 0.55f),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = "These controls adjust static layout reconstruction only and do not replicate live device runtime rendering.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(10.dp),
            )
        }

        Text(
            text = "Screen Size Category",
            style = MaterialTheme.typography.titleSmall,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            PreviewSizeCategory.entries.forEach { cat ->
                FilterChip(
                    selected = profile.sizeCategory == cat,
                    onClick = {
                        onUpdateProfile(
                            profile.copy(
                                sizeCategory = cat,
                                viewportWidthDp = cat.defaultWidthDp,
                                viewportHeightDp = cat.defaultHeightDp,
                            ),
                        )
                    },
                    label = { Text("${cat.label} (${cat.defaultWidthDp}x${cat.defaultHeightDp})") },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("preview_profile_size_${cat.name.lowercase()}"),
                )
            }
        }

        Text(
            text = "Orientation",
            style = MaterialTheme.typography.titleSmall,
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            PreviewOrientation.entries.forEach { orient ->
                FilterChip(
                    selected = profile.orientation == orient,
                    onClick = { onUpdateProfile(profile.copy(orientation = orient)) },
                    leadingIcon = {
                        Icon(
                            imageVector = if (orient == PreviewOrientation.PORTRAIT) {
                                Icons.Filled.PhoneAndroid
                            } else {
                                Icons.Filled.ScreenRotation
                            },
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                    },
                    label = { Text(orient.label) },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("preview_profile_orient_${orient.name.lowercase()}"),
                )
            }
        }

        Text(
            text = "Density Bucket",
            style = MaterialTheme.typography.titleSmall,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            PreviewDensityBucket.entries.forEach { bucket ->
                FilterChip(
                    selected = profile.densityBucket == bucket,
                    onClick = { onUpdateProfile(profile.copy(densityBucket = bucket)) },
                    label = { Text("${bucket.qualifierName} (${bucket.dpi}dpi)") },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("preview_profile_density_${bucket.qualifierName}"),
                )
            }
        }

        Text(
            text = "API Level Profile",
            style = MaterialTheme.typography.titleSmall,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            PreviewApiProfile.entries.forEach { api ->
                FilterChip(
                    selected = profile.apiLevelProfile == api,
                    onClick = { onUpdateProfile(profile.copy(apiLevelProfile = api)) },
                    label = { Text(api.label) },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("preview_profile_api_${api.apiLevel}"),
                )
            }
        }

        Text(
            text = "Resource Locale",
            style = MaterialTheme.typography.titleSmall,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            availableLocales.forEach { locale ->
                FilterChip(
                    selected = profile.localeTag == locale,
                    onClick = { onUpdateProfile(profile.copy(localeTag = locale)) },
                    label = { Text(if (locale == "default") "Default" else locale) },
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .testTag("preview_profile_locale_$locale"),
                )
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Highlight Hierarchy Bounds",
                    style = MaterialTheme.typography.titleSmall,
                )
                Text(
                    text = "Show parent/child container outlines around selected node.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Switch(
                checked = showHierarchyBounds,
                onCheckedChange = onToggleHierarchyBounds,
                modifier = Modifier.testTag("preview_toggle_hierarchy_bounds"),
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Zoom: ${(zoomScale * 100).toInt()}%",
                style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                modifier = Modifier.weight(1f),
            )
            OutlinedButton(
                onClick = { onUpdateZoom((zoomScale - 0.25f).coerceAtLeast(0.5f)) },
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_zoom_out_button"),
            ) { Text("-") }
            OutlinedButton(
                onClick = { onUpdateZoom(1.0f) },
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_zoom_reset_button"),
            ) { Text("100%") }
            OutlinedButton(
                onClick = { onUpdateZoom((zoomScale + 0.25f).coerceAtMost(2.5f)) },
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("preview_zoom_in_button"),
            ) { Text("+") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ElementInspectorPanel(
    bundle: PreviewBundleResult?,
    selectedNode: PreviewIrNode?,
    onSelectNode: (String) -> Unit,
    onOpenInExplorer: (documentId: String) -> Unit,
    onNavigateInferredScreen: (screenId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current

    if (bundle == null || selectedNode == null) {
        EmptyState(
            icon = Icons.Filled.TouchApp,
            title = "Select Any Preview Element",
            body = "Tap a container, text, button, or image in the reconstructed canvas to inspect its source XML, resolved resources, parent/child hierarchy, and evidence provenance.",
            modifier = modifier.testTag("preview_inspector_empty"),
        )
        return
    }

    val ancestorChain = buildAncestorChain(selectedNode, bundle.nodeIndex)

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("preview_element_inspector"),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "header") {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = selectedNode.widgetKind.label,
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        EvidenceBadge(selectedNode.primaryEvidence)
                    }
                    Text(
                        text = buildString {
                            append("<${selectedNode.xmlTag}>")
                            selectedNode.xmlLineNumber?.let { append(" • line $it") }
                        },
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.primary,
                    )
                    selectedNode.idAttribute?.let { idAttr ->
                        Text(
                            text = buildString {
                                append("ID: $idAttr")
                                selectedNode.resourceIdHex?.let { append(" ($it)") }
                            },
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        text = "Source: ${selectedNode.sourceXmlPath}",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    selectedNode.sourceDocumentId?.let { docId ->
                        Button(
                            onClick = { onOpenInExplorer(docId) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("preview_open_in_explorer_button"),
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Open in Code Explorer")
                        }
                    }

                    bundle.screen.activityDocumentId?.let { actDocId ->
                        OutlinedButton(
                            onClick = { onOpenInExplorer(actDocId) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("preview_open_activity_in_explorer_button"),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Code,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Open Linked Activity Class")
                        }
                    }
                }
            }
        }

        if (selectedNode.unsupportedReason != null || selectedNode.approximationNote != null) {
            item(key = "limitations") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = statusColors.cautionContainer.copy(alpha = 0.55f),
                    border = BorderStroke(1.dp, statusColors.caution),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("preview_inspector_limitation_card"),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = selectedNode.unsupportedReason ?: selectedNode.approximationNote.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "Runtime behavior requires Actual App Preview (Part 08).",
                            style = MaterialTheme.typography.labelSmall,
                            color = statusColors.caution,
                        )
                    }
                }
            }
        }

        selectedNode.inferredNavigation?.let { nav ->
            item(key = "inferred_nav") {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = statusColors.cautionContainer.copy(alpha = 0.45f),
                    border = BorderStroke(1.dp, statusColors.caution.copy(alpha = 0.7f)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("preview_inferred_interaction_card"),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            StatusChip(
                                label = "Inferred Interaction",
                                contentColor = statusColors.caution,
                                containerColor = statusColors.cautionContainer,
                            )
                            EvidenceBadge(nav.evidenceSource)
                        }
                        Text(
                            text = nav.disclaimer,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        nav.targetScreenId?.let { targetId ->
                            FilledTonalButton(
                                onClick = { onNavigateInferredScreen(targetId) },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("preview_follow_inferred_link_button"),
                            ) {
                                Text(nav.actionLabel)
                            }
                        }
                    }
                }
            }
        }

        item(key = "hierarchy") {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("preview_inspector_hierarchy_card"),
            ) {
                Column(
                    modifier = Modifier.padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "Parent & Child Hierarchy",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        ancestorChain.forEach { anc ->
                            FilterChip(
                                selected = anc.nodeId == selectedNode.nodeId,
                                onClick = { onSelectNode(anc.nodeId) },
                                label = {
                                    Text(
                                        text = anc.xmlTag.substringAfterLast('.'),
                                        maxLines = 1,
                                    )
                                },
                                modifier = Modifier
                                    .heightIn(min = 48.dp)
                                    .testTag("preview_hierarchy_crumb_${anc.nodeId}"),
                            )
                        }
                    }
                    if (selectedNode.children.isNotEmpty()) {
                        Text(
                            text = "Direct Children (${selectedNode.children.size})",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            selectedNode.children.forEach { child ->
                                FilterChip(
                                    selected = false,
                                    onClick = { onSelectNode(child.nodeId) },
                                    label = {
                                        Text(
                                            text = child.idAttribute?.substringAfterLast('/')
                                                ?: child.xmlTag.substringAfterLast('.'),
                                            maxLines = 1,
                                        )
                                    },
                                    modifier = Modifier
                                        .heightIn(min = 48.dp)
                                        .testTag("preview_hierarchy_child_${child.nodeId}"),
                                )
                            }
                        }
                    }
                }
            }
        }

        item(key = "properties_header") {
            Text(
                text = "Resolved Properties & Evidence (${selectedNode.bindings.size})",
                style = MaterialTheme.typography.titleSmall,
            )
        }

        items(selectedNode.bindings, key = { "${it.attributeName}_${it.rawValue}" }) { binding ->
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(
                    width = 1.dp,
                    color = if (binding.isMissing) statusColors.caution else MaterialTheme.colorScheme.outlineVariant,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .then(
                        if (binding.targetDocumentId != null) {
                            Modifier.clickable { onOpenInExplorer(binding.targetDocumentId) }
                        } else {
                            Modifier
                        },
                    ),
            ) {
                Column(
                    modifier = Modifier.padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = binding.attributeName,
                            style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.primary,
                        )
                        EvidenceBadge(binding.evidenceSource)
                    }
                    Text(
                        text = "${binding.rawValue}  →  ${binding.resolvedValue}",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = if (binding.isMissing) statusColors.caution else MaterialTheme.colorScheme.onSurface,
                    )
                    if (binding.targetDocumentId != null) {
                        Text(
                            text = "Tap to open referenced artifact in Explorer",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.tertiary,
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DiagnosticsAndXmlPanel(
    bundle: PreviewBundleResult?,
    showRawXml: Boolean,
    onToggleRawXml: (Boolean) -> Unit,
    onSelectDiagnosticNode: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    if (bundle == null) {
        EmptyState(
            icon = Icons.Filled.Info,
            title = "No Diagnostics Recorded",
            body = "Select a screen or layout to inspect missing resources, unsupported views, and decoded XML.",
            modifier = modifier,
        )
        return
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(12.dp)
            .testTag("preview_diagnostics_panel"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = !showRawXml,
                onClick = { onToggleRawXml(false) },
                label = { Text("Diagnostics (${bundle.diagnostics.size})") },
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .testTag("preview_diag_tab_issues"),
            )
            FilterChip(
                selected = showRawXml,
                onClick = { onToggleRawXml(true) },
                label = { Text("Raw XML") },
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .testTag("preview_diag_tab_raw_xml"),
            )
        }

        if (showRawXml) {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLowest,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("preview_raw_xml_viewer"),
            ) {
                val xmlText = bundle.rawXmlText ?: "Raw XML unavailable for ${bundle.resolvedLayoutPath}."
                val lines = xmlText.lines()
                LazyColumn(
                    contentPadding = PaddingValues(10.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    items(lines.indices.toList()) { idx ->
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = (idx + 1).toString().padStart(3, ' '),
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = lines[idx],
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
            }
        } else {
            val missingCount = bundle.assets.values.count { it is PreviewAsset.Missing }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                StatusChip(
                    label = "${bundle.nodeIndex.size} IR Nodes",
                    contentColor = statusColors.ready,
                    containerColor = statusColors.readyContainer,
                    leadingIcon = Icons.Filled.Layers,
                )
                StatusChip(
                    label = "$missingCount Missing Assets",
                    contentColor = if (missingCount > 0) statusColors.caution else statusColors.ready,
                    containerColor = if (missingCount > 0) statusColors.cautionContainer else statusColors.readyContainer,
                )
            }

            if (bundle.diagnostics.isEmpty()) {
                EmptyState(
                    icon = Icons.Filled.Verified,
                    title = "No Structural Issues Detected",
                    body = "All layout tags and referenced resources in this file resolved cleanly under the current preview profile.",
                )
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(bundle.diagnostics, key = { it.id }) { diag ->
                        val isErr = diag.severity == PreviewDiagnosticSeverity.ERROR
                        Surface(
                            onClick = { diag.nodeId?.let(onSelectDiagnosticNode) },
                            shape = MaterialTheme.shapes.small,
                            color = if (isErr) {
                                MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f)
                            } else {
                                statusColors.cautionContainer.copy(alpha = 0.45f)
                            },
                            border = BorderStroke(
                                1.dp,
                                if (isErr) MaterialTheme.colorScheme.error else statusColors.caution,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("preview_diagnostic_card_${diag.code}"),
                        ) {
                            Column(
                                modifier = Modifier.padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Icon(
                                        imageVector = if (isErr) Icons.Filled.ErrorOutline else Icons.Filled.WarningAmber,
                                        contentDescription = null,
                                        tint = if (isErr) MaterialTheme.colorScheme.error else statusColors.caution,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Text(
                                        text = diag.code,
                                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                                Text(
                                    text = diag.message,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                diag.detail?.let { detail ->
                                    Text(
                                        text = detail,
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
    }
}

@Composable
fun EvidenceBadge(
    evidenceSource: PreviewEvidenceSource,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val (fg, bg) = when (evidenceSource) {
        PreviewEvidenceSource.DECODED_XML_LAYOUT,
        PreviewEvidenceSource.RESOURCE_TABLE_VALUE,
        PreviewEvidenceSource.STATIC_CODE_REFERENCE,
        PreviewEvidenceSource.MANIFEST_METADATA,
        -> statusColors.ready to statusColors.readyContainer

        PreviewEvidenceSource.INFERRED_RELATIONSHIP,
        PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN,
        -> statusColors.caution to statusColors.cautionContainer
    }
    StatusChip(
        label = evidenceSource.label,
        contentColor = fg,
        containerColor = bg,
        dotColor = null,
        modifier = modifier,
    )
}

private fun buildAncestorChain(
    node: PreviewIrNode,
    nodeIndex: Map<String, PreviewIrNode>,
): List<PreviewIrNode> {
    val list = mutableListOf<PreviewIrNode>()
    var current: PreviewIrNode? = node
    var guard = 0
    while (current != null && guard < 32) {
        list.add(0, current)
        current = current.parentId?.let { nodeIndex[it] }
        guard++
    }
    return list
}
