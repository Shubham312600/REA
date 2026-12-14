package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Android
import androidx.compose.material.icons.filled.CleaningServices
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Launch
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.core.model.InspectorProject
import com.example.ui.theme.JetBrainsMonoFontFamily

@Composable
fun ProjectCard(
    project: InspectorProject,
    onOpen: () -> Unit,
    onRename: () -> Unit,
    onRemoveFromList: () -> Unit,
    onDeleteWorkingData: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenDetails: (() -> Unit)? = null,
    compactGridMode: Boolean = false,
) {
    var menuExpanded by remember { mutableStateOf(false) }
    val (valFg, valBg) = validationStatusBadgeColors(project.validationStatus)
    val packageText = project.packageNameHint ?: stringResource(R.string.projects_meta_package_unknown)
    val versionText = when {
        !project.versionName.isNullOrBlank() && project.versionCode != null -> "v${project.versionName} (${project.versionCode})"
        !project.versionName.isNullOrBlank() -> "v${project.versionName}"
        project.versionCode != null -> "code ${project.versionCode}"
        else -> stringResource(R.string.projects_meta_version_unknown)
    }
    val importDateText = remember(project.fileMetadata.importedAtEpochMs) {
        formatTimestamp(project.fileMetadata.importedAtEpochMs)
    }
    val technicalMetaLine = buildList {
        if (project.latestExtractionVersion > 0) add("Extracted v${project.latestExtractionVersion}")
        if (project.dexCount > 0) add("${project.dexCount} DEX")
        if (project.splitCount > 0) add("${project.splitCount} splits")
        if (project.nativeAbis.isNotEmpty()) add(project.nativeAbis.joinToString(", "))
        if (project.minSdkVersion != null || project.targetSdkVersion != null) {
            add("SDK ${project.minSdkVersion ?: "?"}→${project.targetSdkVersion ?: "?"}")
        }
    }.joinToString(" • ")

    Surface(
        onClick = onOpen,
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("project_card_${project.id.value}"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Icon(
                        imageVector = Icons.Filled.Android,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier
                            .padding(8.dp)
                            .size(20.dp),
                    )
                }

                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = project.name,
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = packageText,
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Box {
                    IconButton(
                        onClick = { menuExpanded = true },
                        modifier = Modifier.testTag("project_menu_${project.id.value}"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.MoreVert,
                            contentDescription = stringResource(R.string.projects_action_more),
                        )
                    }
                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = { menuExpanded = false },
                    ) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.projects_action_open)) },
                            leadingIcon = { Icon(Icons.Filled.Launch, contentDescription = null) },
                            onClick = {
                                menuExpanded = false
                                onOpen()
                            },
                            modifier = Modifier.testTag("project_action_open_${project.id.value}"),
                        )
                        if (onOpenDetails != null) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.projects_action_details)) },
                                leadingIcon = { Icon(Icons.Filled.Inventory2, contentDescription = null) },
                                onClick = {
                                    menuExpanded = false
                                    onOpenDetails()
                                },
                                modifier = Modifier.testTag("project_action_details_${project.id.value}"),
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.projects_action_rename)) },
                            leadingIcon = { Icon(Icons.Filled.Edit, contentDescription = null) },
                            onClick = {
                                menuExpanded = false
                                onRename()
                            },
                            modifier = Modifier.testTag("project_action_rename_${project.id.value}"),
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.projects_action_delete_working)) },
                            leadingIcon = { Icon(Icons.Filled.CleaningServices, contentDescription = null) },
                            onClick = {
                                menuExpanded = false
                                onDeleteWorkingData()
                            },
                            modifier = Modifier.testTag("project_action_delete_working_${project.id.value}"),
                        )
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = stringResource(R.string.projects_action_remove_list),
                                    color = MaterialTheme.colorScheme.error,
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    Icons.Filled.DeleteOutline,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.error,
                                )
                            },
                            onClick = {
                                menuExpanded = false
                                onRemoveFromList()
                            },
                            modifier = Modifier.testTag("project_action_remove_${project.id.value}"),
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StatusChip(
                    label = project.containerType.label,
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    dotColor = null,
                )
                StatusChip(
                    label = project.validationStatus.label,
                    contentColor = valFg,
                    containerColor = valBg,
                )
                if (!compactGridMode) {
                    Text(
                        text = "$versionText • ${formatByteSize(project.fileMetadata.byteSize)}",
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            if (technicalMetaLine.isNotEmpty() && !compactGridMode) {
                Text(
                    text = technicalMetaLine,
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Text(
                text = if (compactGridMode) {
                    "$versionText • ${formatByteSize(project.fileMetadata.byteSize)}"
                } else {
                    "${project.fileMetadata.displayName} • $importDateText"
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )

            if (!compactGridMode) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                ) {
                    if (onOpenDetails != null) {
                        OutlinedButton(
                            onClick = onOpenDetails,
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .testTag("project_details_button_${project.id.value}"),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.Inventory2,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.size(6.dp))
                            Text(text = stringResource(R.string.projects_action_details))
                        }
                    }
                    FilledTonalButton(
                        onClick = onOpen,
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .testTag("project_open_button_${project.id.value}"),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Launch,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.size(6.dp))
                        Text(text = stringResource(R.string.projects_action_open))
                    }
                }
            }
        }
    }
}
