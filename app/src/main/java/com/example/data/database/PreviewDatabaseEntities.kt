package com.example.data.database

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.PrimaryKey
import com.example.core.model.ProjectId
import com.example.preview.DevicePreviewProfile
import com.example.preview.PreviewApiProfile
import com.example.preview.PreviewDensityBucket
import com.example.preview.PreviewOrientation
import com.example.preview.PreviewSessionPreferences
import com.example.preview.PreviewSizeCategory
import org.json.JSONArray

@Entity(
    tableName = "preview_sessions",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
)
data class PreviewSessionEntity(
    @PrimaryKey
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "size_category")
    val sizeCategory: String,
    @ColumnInfo(name = "viewport_width_dp")
    val viewportWidthDp: Int,
    @ColumnInfo(name = "viewport_height_dp")
    val viewportHeightDp: Int,
    @ColumnInfo(name = "density_bucket")
    val densityBucket: String,
    @ColumnInfo(name = "orientation")
    val orientation: String,
    @ColumnInfo(name = "api_level_profile")
    val apiLevelProfile: Int,
    @ColumnInfo(name = "locale_tag")
    val localeTag: String,
    @ColumnInfo(name = "last_screen_id")
    val lastScreenId: String?,
    @ColumnInfo(name = "last_layout_path")
    val lastLayoutPath: String?,
    @ColumnInfo(name = "zoom_scale")
    val zoomScale: Float,
    @ColumnInfo(name = "show_hierarchy_bounds")
    val showHierarchyBounds: Boolean,
    @ColumnInfo(name = "diagnostics_summary_json")
    val diagnosticsSummaryJson: String,
    @ColumnInfo(name = "updated_at_epoch_ms")
    val updatedAtEpochMs: Long,
) {
    fun toDomain(): PreviewSessionPreferences {
        val cat = runCatching { PreviewSizeCategory.valueOf(sizeCategory) }
            .getOrDefault(PreviewSizeCategory.COMPACT)
        val density = runCatching { PreviewDensityBucket.valueOf(densityBucket) }
            .getOrDefault(PreviewDensityBucket.XHDPI)
        val orient = runCatching { PreviewOrientation.valueOf(orientation) }
            .getOrDefault(PreviewOrientation.PORTRAIT)
        val api = PreviewApiProfile.fromApiLevel(apiLevelProfile)
        val diagList = runCatching {
            val arr = JSONArray(diagnosticsSummaryJson)
            List(arr.length()) { idx -> arr.optString(idx) }.filter { it.isNotEmpty() }
        }.getOrDefault(emptyList())

        return PreviewSessionPreferences(
            projectId = ProjectId(projectId),
            deviceProfile = DevicePreviewProfile(
                sizeCategory = cat,
                viewportWidthDp = viewportWidthDp.coerceIn(240, 1600),
                viewportHeightDp = viewportHeightDp.coerceIn(320, 1600),
                densityBucket = density,
                orientation = orient,
                apiLevelProfile = api,
                localeTag = localeTag.ifBlank { "default" },
            ),
            lastScreenId = lastScreenId,
            lastLayoutPath = lastLayoutPath,
            zoomScale = zoomScale.coerceIn(0.5f, 2.5f),
            showHierarchyBounds = showHierarchyBounds,
            diagnosticsSummary = diagList,
            updatedAtEpochMs = updatedAtEpochMs,
        )
    }

    companion object {
        fun fromDomain(prefs: PreviewSessionPreferences): PreviewSessionEntity =
            PreviewSessionEntity(
                projectId = prefs.projectId.value,
                sizeCategory = prefs.deviceProfile.sizeCategory.name,
                viewportWidthDp = prefs.deviceProfile.viewportWidthDp,
                viewportHeightDp = prefs.deviceProfile.viewportHeightDp,
                densityBucket = prefs.deviceProfile.densityBucket.name,
                orientation = prefs.deviceProfile.orientation.name,
                apiLevelProfile = prefs.deviceProfile.apiLevelProfile.apiLevel,
                localeTag = prefs.deviceProfile.localeTag,
                lastScreenId = prefs.lastScreenId,
                lastLayoutPath = prefs.lastLayoutPath,
                zoomScale = prefs.zoomScale.coerceIn(0.5f, 2.5f),
                showHierarchyBounds = prefs.showHierarchyBounds,
                diagnosticsSummaryJson = JSONArray(prefs.diagnosticsSummary.take(40)).toString(),
                updatedAtEpochMs = prefs.updatedAtEpochMs,
            )
    }
}
