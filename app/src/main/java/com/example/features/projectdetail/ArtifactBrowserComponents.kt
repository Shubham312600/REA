package com.example.features.projectdetail

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.extraction.ArtifactExtractionStatus
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionStatus
import com.example.ui.components.EmptyState
import com.example.ui.components.SearchBar
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.components.formatByteSize
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

@Composable
fun extractionStatusBadgeColors(status: ExtractionStatus?): Pair<androidx.compose.ui.graphics.Color, androidx.compose.ui.graphics.Color> {
    val statusColors = LocalWorkstationStatusColors.current
    return when (status) {
        ExtractionStatus.COMPLETED -> statusColors.ready to statusColors.readyContainer
        ExtractionStatus.COMPLETED_WITH_WARNINGS -> statusColors.caution to statusColors.cautionContainer
        ExtractionStatus.QUEUED,
        ExtractionStatus.PREPARING,
        ExtractionStatus.EXTRACTING,
        ExtractionStatus.VERIFYING,
        -> MaterialTheme.colorScheme.primary to MaterialTheme.colorScheme.primaryContainer
        ExtractionStatus.CANCELLED -> MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surfaceVariant
        ExtractionStatus.FAILED -> MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
        null -> MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surfaceVariant
    }
}

@Composable
fun ArtifactBrowserView(
    state: ProjectDetailUiState,
    onSelectCategory: (ArtifactCategoryFilter) -> Unit,
    onSearchQueryChange: (String) -> Unit,
    onCopySha256: (String) -> Unit,
    onBackToSummary: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BackHandler(onBack = onBackToSummary)

    val filtered = state.filteredArtifacts

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("artifact_browser_list"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "browser_controls") {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Info,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = stringResource(R.string.detail_browser_part05_note),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                SearchBar(
                    query = state.artifactSearchQuery,
                    onQueryChange = onSearchQueryChange,
                    placeholder = stringResource(R.string.detail_browser_search_placeholder),
                    testTag = "artifact_browser_search",
                )

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ArtifactCategoryFilter.entries.forEach { filter ->
                        val count = state.artifacts.count { filter.matches(it.category) }
                        FilterChip(
                            selected = state.selectedCategoryFilter == filter,
                            onClick = { onSelectCategory(filter) },
                            label = { Text("${filter.label} ($count)") },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("artifact_filter_${filter.name.lowercase()}"),
                        )
                    }
                }
            }
        }

        if (filtered.isEmpty()) {
            item(key = "browser_empty") {
                EmptyState(
                    icon = Icons.Filled.FolderOpen,
                    title = stringResource(R.string.detail_browser_empty_title),
                    body = stringResource(R.string.detail_browser_empty_body),
                    modifier = Modifier.testTag("artifact_browser_empty"),
                )
            }
        } else {
            items(items = filtered, key = { it.artifactId }) { artifact ->
                ExtractedArtifactRowCard(
                    artifact = artifact,
                    onCopySha256 = onCopySha256,
                )
            }
        }
    }
}

@Composable
private fun ExtractedArtifactRowCard(
    artifact: ExtractedArtifactRecord,
    onCopySha256: (String) -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val hasWarnings = artifact.warnings.isNotEmpty() || artifact.extractionStatus == ArtifactExtractionStatus.EXTRACTED_WITH_WARNINGS

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(
            width = 1.dp,
            color = if (hasWarnings) statusColors.caution.copy(alpha = 0.5f) else MaterialTheme.colorScheme.outlineVariant,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("artifact_item_${artifact.artifactId}"),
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
                    text = artifact.originalEntryPath,
                    style = MaterialTheme.typography.titleSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(modifier = Modifier.size(8.dp))
                Text(
                    text = formatByteSize(artifact.byteSize),
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.primary,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StatusChip(
                    label = artifact.category.label,
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    dotColor = null,
                )
                artifact.subcategory?.takeIf { it.isNotBlank() }?.let { sub ->
                    StatusChip(
                        label = sub,
                        contentColor = MaterialTheme.colorScheme.primary,
                        containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f),
                        dotColor = null,
                    )
                }
                artifact.decoderStatus?.takeIf { it.isNotBlank() }?.let { dec ->
                    StatusChip(
                        label = dec,
                        contentColor = if (hasWarnings) statusColors.caution else statusColors.ready,
                        containerColor = if (hasWarnings) statusColors.cautionContainer else statusColors.readyContainer,
                        dotColor = null,
                    )
                }
            }

            Text(
                text = "Private path: ${artifact.safeRelativeOutputPath}",
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "SHA-256: ${artifact.sha256Hex.take(24)}…",
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = { onCopySha256(artifact.sha256Hex) },
                    modifier = Modifier.testTag("artifact_copy_sha_${artifact.artifactId}"),
                ) {
                    Icon(
                        imageVector = Icons.Filled.ContentCopy,
                        contentDescription = stringResource(R.string.import_cd_copy_sha),
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            if (artifact.warnings.isNotEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = statusColors.cautionContainer.copy(alpha = 0.4f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(8.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Icon(
                            imageVector = Icons.Filled.WarningAmber,
                            contentDescription = null,
                            tint = statusColors.caution,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = artifact.warnings.joinToString("\n"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DecodedManifestSummaryCard(
    manifest: DecodedManifestDocument,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("detail_decoded_manifest_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.detail_manifest_structured_title),
                icon = Icons.Filled.Description,
            )

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                StatusChip(
                    label = "${manifest.permissions.size} permissions",
                    contentColor = MaterialTheme.colorScheme.primary,
                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                    dotColor = null,
                )
                StatusChip(
                    label = "${manifest.activities.size} activities",
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    dotColor = null,
                )
                StatusChip(
                    label = "${manifest.services.size} services",
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    dotColor = null,
                )
                StatusChip(
                    label = "${manifest.receivers.size} receivers",
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    dotColor = null,
                )
                StatusChip(
                    label = "${manifest.providers.size} providers",
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    dotColor = null,
                )
                manifest.application.debuggable?.let { dbg ->
                    StatusChip(
                        label = if (dbg) "debuggable=true" else "debuggable=false",
                        contentColor = if (dbg) statusColors.caution else statusColors.ready,
                        containerColor = if (dbg) statusColors.cautionContainer else statusColors.readyContainer,
                        dotColor = null,
                    )
                }
                manifest.application.allowBackup?.let { backup ->
                    StatusChip(
                        label = "allowBackup=$backup",
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                        dotColor = null,
                    )
                }
            }

            if (manifest.permissions.isNotEmpty()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(
                    text = stringResource(R.string.detail_manifest_permissions_label),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                manifest.permissions.take(6).forEach { perm ->
                    Text(
                        text = "• $perm",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (manifest.permissions.size > 6) {
                    Text(
                        text = "+ ${manifest.permissions.size - 6} more in decoded_manifest.json",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }

            val allComponents = manifest.activities + manifest.services + manifest.receivers + manifest.providers
            if (allComponents.isNotEmpty()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(
                    text = stringResource(R.string.detail_manifest_components_label),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                allComponents.take(5).forEach { comp ->
                    val exportedText = comp.exported?.let { " • exported=$it" } ?: ""
                    val actionsCount = comp.intentFilters.sumOf { it.actions.size }
                    val intentText = if (actionsCount > 0) " • $actionsCount action(s)" else ""
                    Text(
                        text = "[${comp.type}] ${comp.name}$exportedText$intentText",
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            if (manifest.limitations.isNotEmpty()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(
                    text = manifest.limitations.first(),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
