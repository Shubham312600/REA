package com.example.data.database

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import com.example.actualpreview.ActualPreviewScreenshotRecord
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.actualpreview.ActualSessionLifecycleState
import com.example.actualpreview.ExecutionStrategyType
import com.example.actualpreview.ScreenshotSource
import com.example.core.model.ProjectId

@Entity(
    tableName = "actual_preview_sessions",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
)
data class ActualPreviewSessionEntity(
    @PrimaryKey
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "strategy_type")
    val strategyType: String,
    @ColumnInfo(name = "lifecycle_state")
    val lifecycleState: String,
    @ColumnInfo(name = "target_package_name")
    val targetPackageName: String?,
    @ColumnInfo(name = "is_target_installed")
    val isTargetInstalled: Boolean,
    @ColumnInfo(name = "installed_version_code")
    val installedVersionCode: Long?,
    @ColumnInfo(name = "signing_sha256")
    val signingSha256: String?,
    @ColumnInfo(name = "last_failure_reason")
    val lastFailureReason: String?,
    @ColumnInfo(name = "last_install_requested_at_epoch_ms")
    val lastInstallRequestedAtEpochMs: Long?,
    @ColumnInfo(name = "last_launch_requested_at_epoch_ms")
    val lastLaunchRequestedAtEpochMs: Long?,
    @ColumnInfo(name = "last_observed_at_epoch_ms")
    val lastObservedAtEpochMs: Long?,
    @ColumnInfo(name = "updated_at_epoch_ms")
    val updatedAtEpochMs: Long,
) {
    fun toDomain(): ActualPreviewSessionRecord = ActualPreviewSessionRecord(
        projectId = ProjectId(projectId),
        strategyType = runCatching { ExecutionStrategyType.valueOf(strategyType) }
            .getOrDefault(ExecutionStrategyType.UNSUPPORTED),
        state = runCatching { ActualSessionLifecycleState.valueOf(lifecycleState) }
            .getOrDefault(ActualSessionLifecycleState.NOT_PREPARED),
        targetPackageName = targetPackageName,
        isTargetInstalled = isTargetInstalled,
        installedVersionCode = installedVersionCode,
        signingSha256 = signingSha256,
        lastFailureReason = lastFailureReason,
        lastInstallRequestedAtEpochMs = lastInstallRequestedAtEpochMs,
        lastLaunchRequestedAtEpochMs = lastLaunchRequestedAtEpochMs,
        lastObservedAtEpochMs = lastObservedAtEpochMs,
        updatedAtEpochMs = updatedAtEpochMs,
    )

    companion object {
        fun fromDomain(record: ActualPreviewSessionRecord): ActualPreviewSessionEntity =
            ActualPreviewSessionEntity(
                projectId = record.projectId.value,
                strategyType = record.strategyType.name,
                lifecycleState = record.state.name,
                targetPackageName = record.targetPackageName,
                isTargetInstalled = record.isTargetInstalled,
                installedVersionCode = record.installedVersionCode,
                signingSha256 = record.signingSha256,
                lastFailureReason = record.lastFailureReason,
                lastInstallRequestedAtEpochMs = record.lastInstallRequestedAtEpochMs,
                lastLaunchRequestedAtEpochMs = record.lastLaunchRequestedAtEpochMs,
                lastObservedAtEpochMs = record.lastObservedAtEpochMs,
                updatedAtEpochMs = record.updatedAtEpochMs,
            )
    }
}

@Entity(
    tableName = "actual_preview_screenshots",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["project_id", "captured_at_epoch_ms"]),
    ],
)
data class ActualPreviewScreenshotEntity(
    @PrimaryKey
    @ColumnInfo(name = "screenshot_id")
    val screenshotId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "session_state_at_capture")
    val sessionStateAtCapture: String,
    @ColumnInfo(name = "capture_source")
    val captureSource: String,
    @ColumnInfo(name = "relative_private_path")
    val relativePrivatePath: String,
    @ColumnInfo(name = "width_px")
    val widthPx: Int,
    @ColumnInfo(name = "height_px")
    val heightPx: Int,
    @ColumnInfo(name = "byte_size")
    val byteSize: Long,
    @ColumnInfo(name = "captured_at_epoch_ms")
    val capturedAtEpochMs: Long,
) {
    fun toDomain(): ActualPreviewScreenshotRecord = ActualPreviewScreenshotRecord(
        screenshotId = screenshotId,
        projectId = ProjectId(projectId),
        sessionStateAtCapture = sessionStateAtCapture,
        source = runCatching { ScreenshotSource.valueOf(captureSource) }
            .getOrDefault(ScreenshotSource.PHOTO_PICKER),
        relativePrivatePath = relativePrivatePath,
        widthPx = widthPx,
        heightPx = heightPx,
        byteSize = byteSize,
        capturedAtEpochMs = capturedAtEpochMs,
    )

    companion object {
        fun fromDomain(record: ActualPreviewScreenshotRecord): ActualPreviewScreenshotEntity =
            ActualPreviewScreenshotEntity(
                screenshotId = record.screenshotId,
                projectId = record.projectId.value,
                sessionStateAtCapture = record.sessionStateAtCapture,
                captureSource = record.source.name,
                relativePrivatePath = record.relativePrivatePath,
                widthPx = record.widthPx,
                heightPx = record.heightPx,
                byteSize = record.byteSize,
                capturedAtEpochMs = record.capturedAtEpochMs,
            )
    }
}
