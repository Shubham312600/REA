package com.example.features.preview

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BrokenImage
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckBoxOutlineBlank
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.RadioButtonChecked
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.ViewList
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.PathParser
import com.example.preview.DevicePreviewProfile
import com.example.preview.PreviewAsset
import com.example.preview.PreviewBundleResult
import com.example.preview.PreviewEdgeInsets
import com.example.preview.PreviewIrNode
import com.example.preview.PreviewSizeSpec
import com.example.preview.PreviewVisibility
import com.example.preview.PreviewWidgetKind
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors

/**
 * Interactive blueprint canvas that safely renders a PreviewIrNode tree inside a framed
 * synthetic device viewport without executing any target APK code.
 */
@Composable
fun ReconstructedPreviewCanvas(
    bundle: PreviewBundleResult,
    profile: DevicePreviewProfile,
    zoomScale: Float,
    selectedNodeId: String?,
    showHierarchyBounds: Boolean,
    onSelectNode: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val gridColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.28f)
    val selectedNode = selectedNodeId?.let { bundle.nodeIndex[it] }
    val relatedParentId = selectedNode?.parentId
    val relatedChildIds = remember(selectedNode) {
        selectedNode?.children?.map { it.nodeId }?.toSet().orEmpty()
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surfaceContainerLowest)
            .drawBehind {
                val stepPx = 20.dp.toPx()
                var x = 0f
                while (x < size.width) {
                    drawLine(
                        color = gridColor,
                        start = Offset(x, 0f),
                        end = Offset(x, size.height),
                        strokeWidth = 1f,
                    )
                    x += stepPx
                }
                var y = 0f
                while (y < size.height) {
                    drawLine(
                        color = gridColor,
                        start = Offset(0f, y),
                        end = Offset(size.width, y),
                        strokeWidth = 1f,
                    )
                    y += stepPx
                }
            }
            .testTag("preview_blueprint_canvas"),
    ) {
        val availWidth = (maxWidth - 24.dp).coerceAtLeast(220.dp)
        val availHeight = (maxHeight - 24.dp).coerceAtLeast(260.dp)
        val fitScale = minOf(
            availWidth.value / profile.effectiveWidthDp.toFloat(),
            availHeight.value / profile.effectiveHeightDp.toFloat(),
            1f,
        ).coerceIn(0.4f, 1f)

        val displayWidth = (profile.effectiveWidthDp * fitScale * zoomScale).dp
        val displayHeight = (profile.effectiveHeightDp * fitScale * zoomScale).dp

        val hScroll = rememberScrollState()
        val vScroll = rememberScrollState()

        Box(
            modifier = Modifier
                .fillMaxSize()
                .horizontalScroll(hScroll)
                .verticalScroll(vScroll)
                .padding(12.dp),
            contentAlignment = Alignment.TopCenter,
        ) {
            SyntheticDeviceFrame(
                profile = profile,
                resolvedLayoutQualifier = bundle.resolvedLayoutQualifier,
                displayWidth = displayWidth,
                displayHeight = displayHeight,
            ) {
                val root = bundle.rootNode
                if (root == null) {
                    MalformedLayoutFallbackCard(
                        parseError = bundle.parseErrorMessage ?: "Unable to parse layout IR.",
                    )
                } else {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState()),
                    ) {
                        RenderIrNode(
                            node = root,
                            assets = bundle.assets,
                            selectedNodeId = selectedNodeId,
                            relatedParentId = relatedParentId,
                            relatedChildIds = relatedChildIds,
                            showHierarchyBounds = showHierarchyBounds,
                            onSelectNode = onSelectNode,
                            parentIsMatchWidth = true,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SyntheticDeviceFrame(
    profile: DevicePreviewProfile,
    resolvedLayoutQualifier: String,
    displayWidth: Dp,
    displayHeight: Dp,
    content: @Composable () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val dashedBorderColor = statusColors.info.copy(alpha = 0.72f)

    Box(
        modifier = Modifier
            .width(displayWidth)
            .height(displayHeight.coerceAtLeast(240.dp))
            .clip(RoundedCornerShape(18.dp))
            .background(Color(0xFFFDFDFF))
            .drawBehind {
                drawRoundRect(
                    color = dashedBorderColor,
                    cornerRadius = androidx.compose.ui.geometry.CornerRadius(18.dp.toPx()),
                    style = Stroke(
                        width = 2.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 8f), 0f),
                    ),
                )
            }
            .padding(2.dp)
            .testTag("preview_synthetic_device_frame"),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Synthetic non-executing header bar (distinct from real OS status bar)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(statusColors.infoContainer)
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Layers,
                        contentDescription = null,
                        tint = statusColors.info,
                        modifier = Modifier.size(13.dp),
                    )
                    Text(
                        text = "RECONSTRUCTED",
                        style = MaterialTheme.typography.labelSmall.copy(
                            fontFamily = JetBrainsMonoFontFamily,
                            fontWeight = FontWeight.Bold,
                        ),
                        color = statusColors.info,
                    )
                }
                Text(
                    text = "${profile.effectiveWidthDp}x${profile.effectiveHeightDp}dp • ${profile.densityBucket.qualifierName} • $resolvedLayoutQualifier",
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                    color = statusColors.info,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            ) {
                content()
            }
        }
    }
}

@Composable
private fun MalformedLayoutFallbackCard(parseError: String) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.errorContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
        modifier = Modifier
            .fillMaxWidth()
            .padding(16.dp)
            .testTag("preview_malformed_xml_fallback"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.WarningAmber,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.error,
                )
                Text(
                    text = "Layout Reconstruction Halted",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                )
            }
            Text(
                text = parseError,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                text = "Open the Issues & XML panel to inspect the raw decoded layout XML safely.",
                style = MaterialTheme.typography.labelSmall,
                color = statusColors.caution,
            )
        }
    }
}

@Composable
private fun RenderIrNode(
    node: PreviewIrNode,
    assets: Map<String, PreviewAsset>,
    selectedNodeId: String?,
    relatedParentId: String?,
    relatedChildIds: Set<String>,
    showHierarchyBounds: Boolean,
    onSelectNode: (String) -> Unit,
    parentIsMatchWidth: Boolean = false,
) {
    if (node.visibility == PreviewVisibility.GONE) return

    val isSelected = node.nodeId == selectedNodeId
    val isRelated = showHierarchyBounds && (node.nodeId == relatedParentId || node.nodeId in relatedChildIds)
    val selectionColor = MaterialTheme.colorScheme.primary
    val relatedColor = MaterialTheme.colorScheme.tertiary

    val bgAsset = node.backgroundAssetKey?.let { assets[it] }
    val imageAsset = node.imageAssetKey?.let { assets[it] }

    val baseModifier = Modifier
        .applySizeSpec(node.layoutParams.width, node.layoutParams.height, parentIsMatchWidth)
        .applyMargins(node.layoutParams.margin)
        .alpha(if (node.visibility == PreviewVisibility.INVISIBLE) 0.25f else node.alpha)
        .applyNodeBackground(node, bgAsset)
        .clickable { onSelectNode(node.nodeId) }
        .then(
            when {
                isSelected -> Modifier.border(2.dp, selectionColor, RoundedCornerShape(4.dp))
                isRelated -> Modifier.border(1.dp, relatedColor.copy(alpha = 0.85f), RoundedCornerShape(4.dp))
                showHierarchyBounds -> Modifier.border(0.5.dp, Color(0x2864748B), RoundedCornerShape(2.dp))
                else -> Modifier
            },
        )
        .applyPadding(node.layoutParams.padding)
        .testTag("preview_ir_node_${node.nodeId}")

    when (node.widgetKind) {
        PreviewWidgetKind.LINEAR_LAYOUT -> RenderLinearLayout(
            node = node,
            modifier = baseModifier,
            assets = assets,
            selectedNodeId = selectedNodeId,
            relatedParentId = relatedParentId,
            relatedChildIds = relatedChildIds,
            showHierarchyBounds = showHierarchyBounds,
            onSelectNode = onSelectNode,
        )

        PreviewWidgetKind.FRAME_LAYOUT,
        PreviewWidgetKind.INCLUDE,
        PreviewWidgetKind.MERGE,
        PreviewWidgetKind.ROOT_SCREEN,
        -> Box(modifier = baseModifier) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                node.children.forEach { child ->
                    RenderIrNode(
                        node = child,
                        assets = assets,
                        selectedNodeId = selectedNodeId,
                        relatedParentId = relatedParentId,
                        relatedChildIds = relatedChildIds,
                        showHierarchyBounds = showHierarchyBounds,
                        onSelectNode = onSelectNode,
                        parentIsMatchWidth = node.layoutParams.width == PreviewSizeSpec.MatchParent,
                    )
                }
            }
        }

        PreviewWidgetKind.CARD_VIEW -> Surface(
            shape = RoundedCornerShape((node.cornerRadiusDp ?: 12f).dp),
            color = node.backgroundColorArgb?.let { Color(it.toInt()) } ?: Color(0xFFFFFFFF),
            shadowElevation = (node.elevationDp ?: 2f).coerceIn(0f, 8f).dp,
            border = BorderStroke(1.dp, Color(0xFFE2E8F0)),
            modifier = baseModifier,
        ) {
            Column(
                modifier = Modifier.padding(4.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                node.children.forEach { child ->
                    RenderIrNode(
                        node = child,
                        assets = assets,
                        selectedNodeId = selectedNodeId,
                        relatedParentId = relatedParentId,
                        relatedChildIds = relatedChildIds,
                        showHierarchyBounds = showHierarchyBounds,
                        onSelectNode = onSelectNode,
                    )
                }
            }
        }

        PreviewWidgetKind.CONSTRAINT_LAYOUT,
        PreviewWidgetKind.RELATIVE_LAYOUT,
        -> RenderConstraintOrRelativeApproximation(
            node = node,
            modifier = baseModifier,
            assets = assets,
            selectedNodeId = selectedNodeId,
            relatedParentId = relatedParentId,
            relatedChildIds = relatedChildIds,
            showHierarchyBounds = showHierarchyBounds,
            onSelectNode = onSelectNode,
        )

        PreviewWidgetKind.SCROLL_VIEW -> Column(
            modifier = baseModifier
                .then(
                    if (node.layoutParams.height !is PreviewSizeSpec.FixedDp) {
                        Modifier.heightIn(max = 360.dp)
                    } else {
                        Modifier
                    },
                )
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            node.children.forEach { child ->
                RenderIrNode(
                    node = child,
                    assets = assets,
                    selectedNodeId = selectedNodeId,
                    relatedParentId = relatedParentId,
                    relatedChildIds = relatedChildIds,
                    showHierarchyBounds = showHierarchyBounds,
                    onSelectNode = onSelectNode,
                )
            }
        }

        PreviewWidgetKind.HORIZONTAL_SCROLL_VIEW -> Row(
            modifier = baseModifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            node.children.forEach { child ->
                RenderIrNode(
                    node = child,
                    assets = assets,
                    selectedNodeId = selectedNodeId,
                    relatedParentId = relatedParentId,
                    relatedChildIds = relatedChildIds,
                    showHierarchyBounds = showHierarchyBounds,
                    onSelectNode = onSelectNode,
                )
            }
        }

        PreviewWidgetKind.TOOLBAR -> RenderToolbar(node, imageAsset, baseModifier)

        PreviewWidgetKind.BOTTOM_NAV -> RenderBottomNavigation(node, baseModifier)

        PreviewWidgetKind.TEXT_VIEW -> Text(
            text = node.text ?: node.hint ?: node.idAttribute ?: "<TextView>",
            color = node.textColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF1E293B),
            fontSize = (node.textSizeSp ?: 14f).coerceIn(9f, 40f).sp,
            fontWeight = if (node.isBold) FontWeight.Bold else FontWeight.Normal,
            fontStyle = if (node.isItalic) FontStyle.Italic else FontStyle.Normal,
            maxLines = node.maxLines ?: Int.MAX_VALUE,
            overflow = TextOverflow.Ellipsis,
            modifier = baseModifier,
        )

        PreviewWidgetKind.BUTTON -> Surface(
            shape = RoundedCornerShape((node.cornerRadiusDp ?: 8f).dp),
            color = node.backgroundColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF5B3FD9),
            modifier = baseModifier.heightIn(min = 38.dp),
        ) {
            Box(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                if (imageAsset != null && node.text.isNullOrBlank()) {
                    RenderPreviewAsset(imageAsset, node.tintColorArgb, Modifier.size(22.dp))
                } else {
                    Text(
                        text = node.text ?: node.idAttribute?.substringAfterLast('/') ?: "Button",
                        color = node.textColorArgb?.let { Color(it.toInt()) } ?: Color.White,
                        fontSize = (node.textSizeSp ?: 13f).coerceIn(10f, 24f).sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        PreviewWidgetKind.EDIT_TEXT -> Surface(
            shape = RoundedCornerShape(6.dp),
            color = node.backgroundColorArgb?.let { Color(it.toInt()) } ?: Color(0xFFF8FAFC),
            border = BorderStroke(1.dp, Color(0xFF94A3B8)),
            modifier = baseModifier.heightIn(min = 40.dp),
        ) {
            Box(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(
                    text = node.text ?: node.hint ?: "Input field",
                    color = if (node.text != null) {
                        node.textColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF0F172A)
                    } else {
                        Color(0xFF64748B)
                    },
                    fontSize = (node.textSizeSp ?: 13f).sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        PreviewWidgetKind.CHECK_BOX -> Row(
            modifier = baseModifier,
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                imageVector = if (node.checked) Icons.Filled.CheckBox else Icons.Filled.CheckBoxOutlineBlank,
                contentDescription = null,
                tint = if (node.checked) Color(0xFF5B3FD9) else Color(0xFF475569),
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = node.text ?: "CheckBox",
                color = node.textColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF1E293B),
                fontSize = (node.textSizeSp ?: 13f).sp,
            )
        }

        PreviewWidgetKind.SWITCH -> Row(
            modifier = baseModifier,
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            if (!node.text.isNullOrBlank()) {
                Text(
                    text = node.text,
                    color = node.textColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF1E293B),
                    fontSize = (node.textSizeSp ?: 13f).sp,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Spacer(modifier = Modifier.width(8.dp))
            }
            Box(
                modifier = Modifier
                    .width(36.dp)
                    .height(20.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (node.checked) Color(0xFF5B3FD9) else Color(0xFFCBD5E1))
                    .padding(2.dp),
                contentAlignment = if (node.checked) Alignment.CenterEnd else Alignment.CenterStart,
            ) {
                Box(
                    modifier = Modifier
                        .size(16.dp)
                        .clip(CircleShape)
                        .background(Color.White),
                )
            }
        }

        PreviewWidgetKind.RADIO_BUTTON -> Row(
            modifier = baseModifier,
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                imageVector = if (node.checked) Icons.Filled.RadioButtonChecked else Icons.Filled.RadioButtonUnchecked,
                contentDescription = null,
                tint = if (node.checked) Color(0xFF5B3FD9) else Color(0xFF475569),
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = node.text ?: "RadioButton",
                color = node.textColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF1E293B),
                fontSize = (node.textSizeSp ?: 13f).sp,
            )
        }

        PreviewWidgetKind.PROGRESS_BAR -> Box(
            modifier = baseModifier.heightIn(min = 16.dp),
            contentAlignment = Alignment.Center,
        ) {
            LinearProgressIndicator(
                progress = { 0.45f },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp),
            )
        }

        PreviewWidgetKind.IMAGE_VIEW -> Box(
            modifier = baseModifier.defaultMinImageBounds(node),
            contentAlignment = Alignment.Center,
        ) {
            if (imageAsset != null) {
                RenderPreviewAsset(
                    asset = imageAsset,
                    tintColorArgb = node.tintColorArgb,
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = Color(0xFFE2E8F0),
                    modifier = Modifier.size(36.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Filled.BrokenImage,
                            contentDescription = "Missing or unset image source",
                            tint = Color(0xFF64748B),
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
        }

        PreviewWidgetKind.RECYCLER_VIEW,
        PreviewWidgetKind.LIST_VIEW,
        -> RenderListPlaceholder(node, baseModifier)

        PreviewWidgetKind.VIEW_DIVIDER -> Box(
            modifier = baseModifier
                .then(
                    if (node.backgroundColorArgb == null && node.backgroundAssetKey == null) {
                        Modifier.background(Color(0xFFCBD5E1))
                    } else {
                        Modifier
                    },
                )
                .heightIn(min = 1.dp),
        )

        PreviewWidgetKind.UNSUPPORTED -> RenderUnsupportedPlaceholder(node, baseModifier)
    }
}

@Composable
private fun RenderLinearLayout(
    node: PreviewIrNode,
    modifier: Modifier,
    assets: Map<String, PreviewAsset>,
    selectedNodeId: String?,
    relatedParentId: String?,
    relatedChildIds: Set<String>,
    showHierarchyBounds: Boolean,
    onSelectNode: (String) -> Unit,
) {
    if (node.layoutParams.orientationVertical) {
        Column(
            modifier = modifier,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            node.children.forEach { child ->
                RenderLinearChildVertical(
                    child = child,
                    assets = assets,
                    selectedNodeId = selectedNodeId,
                    relatedParentId = relatedParentId,
                    relatedChildIds = relatedChildIds,
                    showHierarchyBounds = showHierarchyBounds,
                    onSelectNode = onSelectNode,
                )
            }
        }
    } else {
        Row(
            modifier = modifier,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            node.children.forEach { child ->
                RenderLinearChildHorizontal(
                    child = child,
                    assets = assets,
                    selectedNodeId = selectedNodeId,
                    relatedParentId = relatedParentId,
                    relatedChildIds = relatedChildIds,
                    showHierarchyBounds = showHierarchyBounds,
                    onSelectNode = onSelectNode,
                )
            }
        }
    }
}

@Composable
private fun ColumnScope.RenderLinearChildVertical(
    child: PreviewIrNode,
    assets: Map<String, PreviewAsset>,
    selectedNodeId: String?,
    relatedParentId: String?,
    relatedChildIds: Set<String>,
    showHierarchyBounds: Boolean,
    onSelectNode: (String) -> Unit,
) {
    val boxMod = if (child.layoutParams.weight > 0f) {
        Modifier.weight(child.layoutParams.weight.coerceIn(0.1f, 10f), fill = false)
    } else {
        Modifier
    }
    Box(modifier = boxMod) {
        RenderIrNode(
            node = child,
            assets = assets,
            selectedNodeId = selectedNodeId,
            relatedParentId = relatedParentId,
            relatedChildIds = relatedChildIds,
            showHierarchyBounds = showHierarchyBounds,
            onSelectNode = onSelectNode,
            parentIsMatchWidth = true,
        )
    }
}

@Composable
private fun RowScope.RenderLinearChildHorizontal(
    child: PreviewIrNode,
    assets: Map<String, PreviewAsset>,
    selectedNodeId: String?,
    relatedParentId: String?,
    relatedChildIds: Set<String>,
    showHierarchyBounds: Boolean,
    onSelectNode: (String) -> Unit,
) {
    val boxMod = if (child.layoutParams.weight > 0f) {
        Modifier.weight(child.layoutParams.weight.coerceIn(0.1f, 10f))
    } else {
        Modifier
    }
    Box(modifier = boxMod) {
        RenderIrNode(
            node = child,
            assets = assets,
            selectedNodeId = selectedNodeId,
            relatedParentId = relatedParentId,
            relatedChildIds = relatedChildIds,
            showHierarchyBounds = showHierarchyBounds,
            onSelectNode = onSelectNode,
            parentIsMatchWidth = false,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RenderConstraintOrRelativeApproximation(
    node: PreviewIrNode,
    modifier: Modifier,
    assets: Map<String, PreviewAsset>,
    selectedNodeId: String?,
    relatedParentId: String?,
    relatedChildIds: Set<String>,
    showHierarchyBounds: Boolean,
    onSelectNode: (String) -> Unit,
) {
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        node.children.forEach { child ->
            val align = when {
                child.layoutParams.centerHorizontal -> Alignment.CenterHorizontally
                child.layoutParams.alignEndOrRight -> Alignment.End
                else -> Alignment.Start
            }
            Box(
                modifier = Modifier.fillMaxWidth(),
                contentAlignment = when (align) {
                    Alignment.CenterHorizontally -> Alignment.Center
                    Alignment.End -> Alignment.CenterEnd
                    else -> Alignment.CenterStart
                },
            ) {
                RenderIrNode(
                    node = child,
                    assets = assets,
                    selectedNodeId = selectedNodeId,
                    relatedParentId = relatedParentId,
                    relatedChildIds = relatedChildIds,
                    showHierarchyBounds = showHierarchyBounds,
                    onSelectNode = onSelectNode,
                    parentIsMatchWidth = true,
                )
            }
        }
    }
}

@Composable
private fun RenderToolbar(
    node: PreviewIrNode,
    navAsset: PreviewAsset?,
    modifier: Modifier,
) {
    Surface(
        color = node.backgroundColorArgb?.let { Color(it.toInt()) } ?: Color(0xFF5B3FD9),
        shadowElevation = 2.dp,
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (navAsset != null) {
                RenderPreviewAsset(navAsset, node.tintColorArgb, Modifier.size(20.dp))
            } else {
                Icon(
                    imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(18.dp),
                )
            }
            Text(
                text = node.text ?: "App Toolbar",
                color = node.textColorArgb?.let { Color(it.toInt()) } ?: Color.White,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (node.menuItems.isNotEmpty()) {
                Text(
                    text = "${node.menuItems.size} menu",
                    fontSize = 10.sp,
                    color = Color.White.copy(alpha = 0.85f),
                )
            }
        }
    }
}

@Composable
private fun RenderBottomNavigation(
    node: PreviewIrNode,
    modifier: Modifier,
) {
    val items = node.menuItems.ifEmpty { listOf("Home", "Explore", "Settings") }
    Surface(
        color = node.backgroundColorArgb?.let { Color(it.toInt()) } ?: Color(0xFFF1F5F9),
        border = BorderStroke(1.dp, Color(0xFFCBD5E1)),
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items.forEachIndexed { idx, title ->
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        modifier = Modifier
                            .size(14.dp)
                            .clip(CircleShape)
                            .background(if (idx == 0) Color(0xFF5B3FD9) else Color(0xFF94A3B8)),
                    )
                    Text(
                        text = title,
                        fontSize = 10.sp,
                        color = if (idx == 0) Color(0xFF5B3FD9) else Color(0xFF475569),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun RenderListPlaceholder(
    node: PreviewIrNode,
    modifier: Modifier,
) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = Color(0xFFF8FAFC),
        border = BorderStroke(1.dp, Color(0xFFCBD5E1)),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.ViewList,
                    contentDescription = null,
                    tint = Color(0xFF5B3FD9),
                    modifier = Modifier.size(15.dp),
                )
                Text(
                    text = buildString {
                        append(node.widgetKind.label)
                        node.itemLayoutReference?.let { append(" • $it") }
                    },
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color(0xFF334155),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            repeat(node.sampleItemCount.coerceIn(1, 4)) { rowIdx ->
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = Color.White,
                    border = BorderStroke(0.5.dp, Color(0xFFE2E8F0)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "Static List Slot #${rowIdx + 1} (adapter data requires runtime)",
                        fontSize = 11.sp,
                        color = Color(0xFF64748B),
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun RenderUnsupportedPlaceholder(
    node: PreviewIrNode,
    modifier: Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = statusColors.cautionContainer.copy(alpha = 0.85f),
        border = BorderStroke(1.dp, statusColors.caution),
        modifier = modifier
            .fillMaxWidth()
            .testTag("preview_unsupported_node_${node.nodeId}"),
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
                    imageVector = Icons.Filled.WarningAmber,
                    contentDescription = null,
                    tint = statusColors.caution,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = "Unsupported: <${node.xmlTag}>",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color(0xFF1E293B),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                text = node.unsupportedReason ?: "Unsupported construct in static Reconstructed Preview.",
                fontSize = 11.sp,
                color = Color(0xFF334155),
            )
            if (node.children.isNotEmpty()) {
                Text(
                    text = "${node.children.size} nested XML child node(s) preserved in inspector tree.",
                    fontSize = 10.sp,
                    color = Color(0xFF475569),
                )
            }
        }
    }
}

@Composable
private fun RenderPreviewAsset(
    asset: PreviewAsset,
    tintColorArgb: Long?,
    modifier: Modifier = Modifier,
) {
    when (asset) {
        is PreviewAsset.Raster -> {
            val imageBitmap = remember(asset.assetKey) { asset.bitmap.asImageBitmap() }
            Image(
                bitmap = imageBitmap,
                contentDescription = asset.assetKey,
                contentScale = ContentScale.Fit,
                colorFilter = tintColorArgb?.let { ColorFilter.tint(Color(it.toInt())) },
                modifier = modifier,
            )
        }

        is PreviewAsset.Vector -> {
            val parsedPaths = remember(asset.assetKey) {
                asset.paths.mapNotNull { vp ->
                    runCatching {
                        PathParser.createPathFromPathData(vp.pathData)?.asComposePath()?.let { vp to it }
                    }.getOrNull()
                }
            }
            Canvas(modifier = modifier.defaultMinSizeForVector()) {
                val sx = size.width / asset.viewportWidth.coerceAtLeast(1f)
                val sy = size.height / asset.viewportHeight.coerceAtLeast(1f)
                scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) {
                    parsedPaths.forEach { (vp, path) ->
                        val fill = asset.tintColorArgb ?: tintColorArgb ?: vp.fillColorArgb
                        if (fill != null) {
                            drawPath(
                                path = path,
                                color = Color(fill.toInt()).copy(alpha = vp.fillAlpha),
                            )
                        }
                        if (vp.strokeColorArgb != null && vp.strokeWidth > 0f) {
                            drawPath(
                                path = path,
                                color = Color(vp.strokeColorArgb.toInt()),
                                style = Stroke(width = vp.strokeWidth),
                            )
                        }
                    }
                }
            }
        }

        is PreviewAsset.Shape -> {
            Box(
                modifier = modifier
                    .defaultMinSizeForVector()
                    .applyShapeAsset(asset),
            )
        }

        is PreviewAsset.Selector -> {
            val inner = asset.resolvedDefault
            if (inner != null) {
                RenderPreviewAsset(inner, tintColorArgb, modifier)
            } else {
                MissingAssetBadge(asset.assetKey, "Empty selector", modifier)
            }
        }

        is PreviewAsset.ColorValue -> Box(
            modifier = modifier
                .defaultMinSizeForVector()
                .background(Color(asset.argb.toInt())),
        )

        is PreviewAsset.Missing -> MissingAssetBadge(asset.requestedReference, asset.reason, modifier)
    }
}

@Composable
private fun MissingAssetBadge(
    ref: String,
    reason: String,
    modifier: Modifier = Modifier,
) {
    Surface(
        shape = RoundedCornerShape(6.dp),
        color = Color(0xFFFEF3C7),
        border = BorderStroke(1.dp, Color(0xFFD97706)),
        modifier = modifier.padding(2.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.BrokenImage,
                contentDescription = reason,
                tint = Color(0xFFB45309),
                modifier = Modifier.size(14.dp),
            )
            Text(
                text = "Missing: $ref",
                fontSize = 10.sp,
                color = Color(0xFF92400E),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private fun Modifier.defaultMinSizeForVector(): Modifier =
    this.widthIn(min = 24.dp).heightIn(min = 24.dp)

private fun Modifier.defaultMinImageBounds(node: PreviewIrNode): Modifier {
    val hasFixedW = node.layoutParams.width is PreviewSizeSpec.FixedDp
    val hasFixedH = node.layoutParams.height is PreviewSizeSpec.FixedDp
    return this
        .then(if (!hasFixedW) Modifier.widthIn(min = 32.dp) else Modifier)
        .then(if (!hasFixedH) Modifier.heightIn(min = 32.dp) else Modifier)
}

private fun Modifier.applySizeSpec(
    widthSpec: PreviewSizeSpec,
    heightSpec: PreviewSizeSpec,
    parentIsMatchWidth: Boolean,
): Modifier {
    var mod = this
    mod = when (widthSpec) {
        PreviewSizeSpec.MatchParent -> mod.fillMaxWidth()
        is PreviewSizeSpec.FixedDp -> mod.width(widthSpec.dp.coerceIn(1f, 800f).dp)
        PreviewSizeSpec.WrapContent, PreviewSizeSpec.Unspecified -> {
            if (parentIsMatchWidth) mod else mod
        }
    }
    mod = when (heightSpec) {
        is PreviewSizeSpec.FixedDp -> mod.height(heightSpec.dp.coerceIn(1f, 1200f).dp)
        else -> mod
    }
    return mod
}

private fun Modifier.applyMargins(margins: PreviewEdgeInsets): Modifier =
    this.padding(
        start = margins.leftDp.coerceIn(0f, 64f).dp,
        top = margins.topDp.coerceIn(0f, 64f).dp,
        end = margins.rightDp.coerceIn(0f, 64f).dp,
        bottom = margins.bottomDp.coerceIn(0f, 64f).dp,
    )

private fun Modifier.applyPadding(padding: PreviewEdgeInsets): Modifier =
    this.padding(
        start = padding.leftDp.coerceIn(0f, 64f).dp,
        top = padding.topDp.coerceIn(0f, 64f).dp,
        end = padding.rightDp.coerceIn(0f, 64f).dp,
        bottom = padding.bottomDp.coerceIn(0f, 64f).dp,
    )

private fun Modifier.applyNodeBackground(
    node: PreviewIrNode,
    bgAsset: PreviewAsset?,
): Modifier {
    node.backgroundColorArgb?.let { argb ->
        val shape = RoundedCornerShape((node.cornerRadiusDp ?: 0f).coerceIn(0f, 32f).dp)
        return this.clip(shape).background(Color(argb.toInt()), shape)
    }
    return when (bgAsset) {
        is PreviewAsset.Shape -> this.applyShapeAsset(bgAsset)
        is PreviewAsset.Selector -> (bgAsset.resolvedDefault as? PreviewAsset.Shape)?.let { this.applyShapeAsset(it) }
            ?: (bgAsset.resolvedDefault as? PreviewAsset.ColorValue)?.let { this.background(Color(it.argb.toInt())) }
            ?: this
        is PreviewAsset.ColorValue -> this.background(Color(bgAsset.argb.toInt()))
        else -> this
    }
}

private fun Modifier.applyShapeAsset(shapeAsset: PreviewAsset.Shape): Modifier {
    val cornerShape = if (shapeAsset.shapeKind == com.example.preview.PreviewShapeKind.OVAL) {
        CircleShape
    } else {
        RoundedCornerShape(shapeAsset.cornerRadiusDp.coerceIn(0f, 36f).dp)
    }
    var mod = this.clip(cornerShape)
    if (shapeAsset.gradientStartArgb != null && shapeAsset.gradientEndArgb != null) {
        mod = mod.background(
            brush = Brush.verticalGradient(
                listOf(
                    Color(shapeAsset.gradientStartArgb.toInt()),
                    Color(shapeAsset.gradientEndArgb.toInt()),
                ),
            ),
            shape = cornerShape,
        )
    } else if (shapeAsset.fillColorArgb != null) {
        mod = mod.background(Color(shapeAsset.fillColorArgb.toInt()), cornerShape)
    }
    if (shapeAsset.strokeColorArgb != null && shapeAsset.strokeWidthDp > 0f) {
        mod = mod.border(
            width = shapeAsset.strokeWidthDp.coerceIn(0.5f, 8f).dp,
            color = Color(shapeAsset.strokeColorArgb.toInt()),
            shape = cornerShape,
        )
    }
    return mod
}
