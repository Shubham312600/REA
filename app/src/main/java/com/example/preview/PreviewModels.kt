package com.example.preview

import android.graphics.Bitmap
import com.example.core.model.ProjectId

enum class PreviewEvidenceSource(val label: String, val isInferred: Boolean = false) {
    DECODED_XML_LAYOUT("Decoded XML Layout"),
    RESOURCE_TABLE_VALUE("Resource Table Value"),
    MANIFEST_METADATA("Manifest Metadata"),
    STATIC_CODE_REFERENCE("Static Code Reference"),
    INFERRED_RELATIONSHIP("Inferred Relationship", isInferred = true),
    UNSUPPORTED_OR_UNKNOWN("Unsupported or Unknown"),
}

enum class ScreenLinkConfidence(val label: String) {
    HIGH("High Confidence"),
    MEDIUM("Moderate Match"),
    INFERRED("Inferred Match"),
}

enum class PreviewSizeCategory(
    val label: String,
    val defaultWidthDp: Int,
    val defaultHeightDp: Int,
) {
    COMPACT("Compact Phone", 360, 780),
    MEDIUM("Foldable / Medium", 680, 900),
    EXPANDED("Tablet / Expanded", 1024, 720),
}

enum class PreviewDensityBucket(
    val qualifierName: String,
    val dpi: Int,
    val scaleFactor: Float,
) {
    MDPI("mdpi", 160, 1.0f),
    HDPI("hdpi", 240, 1.5f),
    XHDPI("xhdpi", 320, 2.0f),
    XXHDPI("xxhdpi", 480, 3.0f),
    XXXHDPI("xxxhdpi", 640, 4.0f),
}

enum class PreviewOrientation(val label: String, val qualifierName: String) {
    PORTRAIT("Portrait", "port"),
    LANDSCAPE("Landscape", "land"),
}

enum class PreviewApiProfile(val apiLevel: Int, val label: String) {
    API_26(26, "API 26 (8.0)"),
    API_31(31, "API 31 (12)"),
    API_35(35, "API 35 (15)"),
    ;

    companion object {
        fun fromApiLevel(level: Int): PreviewApiProfile =
            entries.firstOrNull { it.apiLevel == level } ?: API_35
    }
}

data class DevicePreviewProfile(
    val sizeCategory: PreviewSizeCategory = PreviewSizeCategory.COMPACT,
    val viewportWidthDp: Int = PreviewSizeCategory.COMPACT.defaultWidthDp,
    val viewportHeightDp: Int = PreviewSizeCategory.COMPACT.defaultHeightDp,
    val densityBucket: PreviewDensityBucket = PreviewDensityBucket.XHDPI,
    val orientation: PreviewOrientation = PreviewOrientation.PORTRAIT,
    val apiLevelProfile: PreviewApiProfile = PreviewApiProfile.API_35,
    val localeTag: String = "default",
) {
    val effectiveWidthDp: Int
        get() = when (orientation) {
            PreviewOrientation.PORTRAIT -> minOf(viewportWidthDp, viewportHeightDp).coerceAtLeast(240)
            PreviewOrientation.LANDSCAPE -> maxOf(viewportWidthDp, viewportHeightDp).coerceAtLeast(320)
        }

    val effectiveHeightDp: Int
        get() = when (orientation) {
            PreviewOrientation.PORTRAIT -> maxOf(viewportWidthDp, viewportHeightDp).coerceAtLeast(360)
            PreviewOrientation.LANDSCAPE -> minOf(viewportWidthDp, viewportHeightDp).coerceAtLeast(240)
        }

    val qualifierSummary: String
        get() = buildString {
            append("${effectiveWidthDp}x${effectiveHeightDp}dp")
            append(" • ${densityBucket.qualifierName}")
            append(" • ${orientation.qualifierName}")
            append(" • API ${apiLevelProfile.apiLevel}")
            if (localeTag != "default") append(" • $localeTag")
        }
}

enum class PreviewScreenSourceType(val label: String) {
    MANIFEST_LINKED("Manifest Activity"),
    LAYOUT_XML_ONLY("Layout XML"),
}

data class DiscoveredPreviewScreen(
    val screenId: String,
    val displayTitle: String,
    val subtitle: String,
    val sourceType: PreviewScreenSourceType,
    val activityClassName: String? = null,
    val activityDocumentId: String? = null,
    val isLauncherActivity: Boolean = false,
    val layoutName: String,
    val layoutArtifactPath: String,
    val layoutDocumentId: String? = null,
    val confidence: ScreenLinkConfidence,
    val evidenceSources: List<PreviewEvidenceSource>,
    val evidenceDetail: String,
    val variantPaths: List<String> = listOf(layoutArtifactPath),
    val linkedTargetScreenIds: List<String> = emptyList(),
)

enum class PreviewWidgetKind(val label: String) {
    ROOT_SCREEN("Screen Root"),
    LINEAR_LAYOUT("LinearLayout"),
    FRAME_LAYOUT("FrameLayout"),
    CONSTRAINT_LAYOUT("ConstraintLayout"),
    RELATIVE_LAYOUT("RelativeLayout"),
    SCROLL_VIEW("ScrollView"),
    HORIZONTAL_SCROLL_VIEW("HorizontalScrollView"),
    CARD_VIEW("CardView"),
    TOOLBAR("Toolbar"),
    BOTTOM_NAV("BottomNavigationView"),
    TEXT_VIEW("TextView"),
    BUTTON("Button"),
    IMAGE_VIEW("ImageView"),
    EDIT_TEXT("EditText"),
    CHECK_BOX("CheckBox"),
    SWITCH("Switch"),
    RADIO_BUTTON("RadioButton"),
    PROGRESS_BAR("ProgressBar"),
    RECYCLER_VIEW("RecyclerView"),
    LIST_VIEW("ListView"),
    VIEW_DIVIDER("View / Divider"),
    INCLUDE("Include"),
    MERGE("Merge"),
    UNSUPPORTED("Unsupported View"),
}

sealed interface PreviewSizeSpec {
    data object MatchParent : PreviewSizeSpec
    data object WrapContent : PreviewSizeSpec
    data class FixedDp(val dp: Float) : PreviewSizeSpec
    data object Unspecified : PreviewSizeSpec
}

data class PreviewEdgeInsets(
    val leftDp: Float = 0f,
    val topDp: Float = 0f,
    val rightDp: Float = 0f,
    val bottomDp: Float = 0f,
)

enum class PreviewVisibility {
    VISIBLE,
    INVISIBLE,
    GONE,
}

data class PreviewLayoutParams(
    val width: PreviewSizeSpec = PreviewSizeSpec.WrapContent,
    val height: PreviewSizeSpec = PreviewSizeSpec.WrapContent,
    val weight: Float = 0f,
    val padding: PreviewEdgeInsets = PreviewEdgeInsets(),
    val margin: PreviewEdgeInsets = PreviewEdgeInsets(),
    val orientationVertical: Boolean = true,
    val gravity: String? = null,
    val constraintSummary: String? = null,
    val alignEndOrRight: Boolean = false,
    val centerHorizontal: Boolean = false,
    val centerVertical: Boolean = false,
    val minWidthDp: Float? = null,
    val minHeightDp: Float? = null,
)

data class PreviewPropertyBinding(
    val attributeName: String,
    val rawValue: String,
    val resolvedValue: String,
    val evidenceSource: PreviewEvidenceSource,
    val targetDocumentId: String? = null,
    val targetLabel: String? = null,
    val isMissing: Boolean = false,
    val isApproximated: Boolean = false,
)

data class PreviewInferredNavigation(
    val actionLabel: String,
    val targetScreenId: String?,
    val targetClassName: String?,
    val targetDocumentId: String?,
    val evidenceSource: PreviewEvidenceSource,
    val disclaimer: String,
)

data class PreviewIrNode(
    val nodeId: String,
    val parentId: String?,
    val xmlTag: String,
    val xmlLineNumber: Int?,
    val sourceXmlPath: String,
    val sourceDocumentId: String?,
    val widgetKind: PreviewWidgetKind,
    val idAttribute: String? = null,
    val resourceIdHex: String? = null,
    val layoutParams: PreviewLayoutParams = PreviewLayoutParams(),
    val text: String? = null,
    val hint: String? = null,
    val textSizeSp: Float? = null,
    val textColorArgb: Long? = null,
    val isBold: Boolean = false,
    val isItalic: Boolean = false,
    val maxLines: Int? = null,
    val backgroundColorArgb: Long? = null,
    val backgroundAssetKey: String? = null,
    val imageAssetKey: String? = null,
    val tintColorArgb: Long? = null,
    val cornerRadiusDp: Float? = null,
    val elevationDp: Float? = null,
    val checked: Boolean = false,
    val enabled: Boolean = true,
    val alpha: Float = 1f,
    val visibility: PreviewVisibility = PreviewVisibility.VISIBLE,
    val sampleItemCount: Int = 3,
    val itemLayoutReference: String? = null,
    val menuItems: List<String> = emptyList(),
    val bindings: List<PreviewPropertyBinding> = emptyList(),
    val primaryEvidence: PreviewEvidenceSource = PreviewEvidenceSource.DECODED_XML_LAYOUT,
    val inferredNavigation: PreviewInferredNavigation? = null,
    val unsupportedReason: String? = null,
    val isApproximated: Boolean = false,
    val approximationNote: String? = null,
    val children: List<PreviewIrNode> = emptyList(),
)

enum class PreviewDiagnosticSeverity(val label: String) {
    INFO("Info"),
    WARNING("Warning"),
    ERROR("Error"),
}

data class PreviewDiagnostic(
    val id: String,
    val severity: PreviewDiagnosticSeverity,
    val code: String,
    val nodeId: String? = null,
    val xmlTag: String? = null,
    val message: String,
    val detail: String? = null,
)

enum class PreviewShapeKind {
    RECTANGLE,
    OVAL,
    LINE,
    RING,
}

data class PreviewVectorPath(
    val pathData: String,
    val fillColorArgb: Long? = null,
    val strokeColorArgb: Long? = null,
    val strokeWidth: Float = 0f,
    val fillAlpha: Float = 1f,
)

sealed interface PreviewAsset {
    val assetKey: String
    val qualifier: String
    val evidenceSource: PreviewEvidenceSource

    data class Raster(
        override val assetKey: String,
        override val qualifier: String,
        override val evidenceSource: PreviewEvidenceSource,
        val originalWidthPx: Int,
        val originalHeightPx: Int,
        val sampledWidthPx: Int,
        val sampledHeightPx: Int,
        val sampleSize: Int,
        val bitmap: Bitmap,
    ) : PreviewAsset

    data class Shape(
        override val assetKey: String,
        override val qualifier: String,
        override val evidenceSource: PreviewEvidenceSource,
        val shapeKind: PreviewShapeKind,
        val fillColorArgb: Long? = null,
        val gradientStartArgb: Long? = null,
        val gradientEndArgb: Long? = null,
        val strokeColorArgb: Long? = null,
        val strokeWidthDp: Float = 0f,
        val cornerRadiusDp: Float = 0f,
    ) : PreviewAsset

    data class Selector(
        override val assetKey: String,
        override val qualifier: String,
        override val evidenceSource: PreviewEvidenceSource,
        val stateCount: Int,
        val resolvedDefault: PreviewAsset?,
    ) : PreviewAsset

    data class Vector(
        override val assetKey: String,
        override val qualifier: String,
        override val evidenceSource: PreviewEvidenceSource,
        val viewportWidth: Float,
        val viewportHeight: Float,
        val tintColorArgb: Long? = null,
        val paths: List<PreviewVectorPath>,
    ) : PreviewAsset

    data class ColorValue(
        override val assetKey: String,
        override val qualifier: String,
        override val evidenceSource: PreviewEvidenceSource,
        val argb: Long,
    ) : PreviewAsset

    data class Missing(
        override val assetKey: String,
        override val qualifier: String = "unresolved",
        override val evidenceSource: PreviewEvidenceSource = PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN,
        val requestedReference: String,
        val reason: String,
    ) : PreviewAsset
}

data class PreviewSessionPreferences(
    val projectId: ProjectId,
    val deviceProfile: DevicePreviewProfile = DevicePreviewProfile(),
    val lastScreenId: String? = null,
    val lastLayoutPath: String? = null,
    val zoomScale: Float = 1.0f,
    val showHierarchyBounds: Boolean = true,
    val diagnosticsSummary: List<String> = emptyList(),
    val updatedAtEpochMs: Long = 0L,
)

data class PreviewBundleResult(
    val screen: DiscoveredPreviewScreen,
    val resolvedLayoutPath: String,
    val resolvedLayoutQualifier: String,
    val rootNode: PreviewIrNode?,
    val nodeIndex: Map<String, PreviewIrNode>,
    val parentIndex: Map<String, String?>,
    val assets: Map<String, PreviewAsset>,
    val diagnostics: List<PreviewDiagnostic>,
    val availableLocales: List<String>,
    val rawXmlText: String?,
    val parseErrorMessage: String? = null,
)
