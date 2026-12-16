package com.example.features.actualpreview

import android.graphics.BitmapFactory
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.InstallMobile
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.ScreenshotMonitor
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Splitscreen
import androidx.compose.material.icons.filled.StopCircle
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.actualpreview.ActualCompatibilityReport
import com.example.actualpreview.ActualPreviewScreenshotRecord
import com.example.actualpreview.ActualPreviewSessionRecord
import com.example.actualpreview.ActualSessionLifecycleState
import com.example.actualpreview.CompatibilitySeverity
import com.example.actualpreview.ExecutionStrategyType
import com.example.actualpreview.InstallConsentRequest
import com.example.actualpreview.SignatureConflictStatus
import com.example.actualpreview.StrategyAvailability
import com.example.ui.components.SectionHeader
import com.example.ui.components.StatusChip
import com.example.ui.components.formatByteSize
import com.example.ui.theme.JetBrainsMonoFontFamily
import com.example.ui.theme.LocalWorkstationStatusColors
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
internal fun ActualPreviewTruthfulnessBanner(
    lifecycleState: ActualSessionLifecycleState,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val (badgeFg, badgeBg) = sessionStateColors(lifecycleState)
    Surface(
        color = statusColors.cautionContainer,
        border = BorderStroke(1.dp, statusColors.caution.copy(alpha = 0.45f)),
        modifier = modifier
            .fillMaxWidth()
            .testTag("actual_preview_truthfulness_banner"),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.PhoneAndroid,
                contentDescription = null,
                tint = statusColors.caution,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = stringResource(R.string.actual_preview_truthfulness_banner),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            StatusChip(
                label = lifecycleState.label,
                contentColor = badgeFg,
                containerColor = badgeBg,
                modifier = Modifier.testTag("actual_session_state_chip"),
            )
        }
    }
}

@Composable
internal fun StrategySelectionSection(
    strategies: List<StrategyAvailability>,
    recommendedStrategy: ExecutionStrategyType?,
    onShowFeasibilityNote: (StrategyAvailability) -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.actual_preview_strategies_title),
                icon = Icons.Filled.Security,
            )
            strategies.forEach { item ->
                val isSelected = item.strategy == recommendedStrategy
                val borderColor = when {
                    isSelected && item.strategy != ExecutionStrategyType.UNSUPPORTED -> statusColors.ready
                    isSelected && item.strategy == ExecutionStrategyType.UNSUPPORTED -> MaterialTheme.colorScheme.error
                    else -> MaterialTheme.colorScheme.outlineVariant
                }
                val (badgeFg, badgeBg) = when {
                    item.strategy == ExecutionStrategyType.ISOLATED_VIRTUAL_ENVIRONMENT && !item.available ->
                        statusColors.caution to statusColors.cautionContainer
                    item.strategy == ExecutionStrategyType.UNSUPPORTED && isSelected ->
                        MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
                    item.available ->
                        statusColors.ready to statusColors.readyContainer
                    else ->
                        MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
                }
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    border = BorderStroke(if (isSelected) 1.5.dp else 1.dp, borderColor.copy(alpha = 0.65f)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("actual_strategy_card_${item.strategy.name.lowercase(Locale.US)}"),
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
                                text = item.title,
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            StatusChip(
                                label = item.statusBadge,
                                contentColor = badgeFg,
                                containerColor = badgeBg,
                                dotColor = null,
                            )
                        }
                        Text(
                            text = item.summary,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (item.feasibilityNote != null) {
                            TextButton(
                                onClick = { onShowFeasibilityNote(item) },
                                modifier = Modifier
                                    .heightIn(min = 48.dp)
                                    .testTag("actual_strategy_b_feasibility_button"),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Info,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(text = stringResource(R.string.actual_preview_read_feasibility_note))
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CompatibilityReportCard(
    report: ActualCompatibilityReport,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(
            width = 1.dp,
            color = if (report.hasBlockingIssues) {
                MaterialTheme.colorScheme.error.copy(alpha = 0.6f)
            } else {
                statusColors.ready.copy(alpha = 0.5f)
            },
        ),
        modifier = modifier
            .fillMaxWidth()
            .testTag("actual_compatibility_report_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.actual_preview_compat_title),
                icon = Icons.Filled.VerifiedUser,
            )

            if (report.signatureConflictStatus == SignatureConflictStatus.SIGNATURE_MISMATCH ||
                report.signatureConflictStatus == SignatureConflictStatus.UNKNOWN_SIGNATURE && report.installedPackagePresent
            ) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.errorContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("actual_signature_conflict_banner"),
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Block,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.error,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = stringResource(R.string.actual_preview_sig_conflict_warning),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                    }
                }
            }

            MetaKeyValueLine("Package ID", report.packageName ?: "Unknown")
            MetaKeyValueLine(
                "Version",
                buildString {
                    append(report.versionName ?: "Unknown")
                    if (report.versionCode != null) append(" (${report.versionCode})")
                },
            )
            MetaKeyValueLine(
                "SDK Target / Device",
                "min ${report.minSdk ?: "Unknown"} • target ${report.targetSdk ?: "Unknown"} • device API ${report.deviceSdkInt}",
            )
            MetaKeyValueLine(
                "Native ABIs",
                (report.apkAbis.takeIf { it.isNotEmpty() }?.joinToString(", ") ?: "Pure Dalvik (No native libs)") +
                    " | Device: ${report.deviceSupportedAbis.joinToString(", ")}",
            )
            MetaKeyValueLine(
                "Signing SHA-256",
                report.signingCertSha256 ?: "Unknown (unsigned or unreadable)",
            )
            MetaKeyValueLine(
                "Package Set",
                "${report.splitSetStatus.label} (${report.installableApkCount} APK file(s), ${formatByteSize(report.storageRequiredBytes / 2L)})",
            )
            MetaKeyValueLine(
                "Installed State",
                if (report.installedPackagePresent) {
                    "Installed (v${report.installedVersionCode ?: "?"}) • ${report.signatureConflictStatus.label}"
                } else {
                    "Not installed on device"
                },
            )

            if (report.issues.isNotEmpty()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                report.issues.forEach { issue ->
                    val (fg, bg) = when (issue.severity) {
                        CompatibilitySeverity.BLOCKING ->
                            MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer
                        CompatibilitySeverity.WARNING ->
                            statusColors.caution to statusColors.cautionContainer
                        CompatibilitySeverity.INFO ->
                            statusColors.info to statusColors.infoContainer
                    }
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = bg.copy(alpha = 0.5f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = issue.title,
                                style = MaterialTheme.typography.labelMedium,
                                color = fg,
                            )
                            Text(
                                text = issue.detail,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Text(
                text = "Requested Permissions (${report.requestedPermissions.size})",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
            if (report.requestedPermissions.isEmpty()) {
                Text(
                    text = "None detected in decoded manifest (or extraction not yet run).",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    report.requestedPermissions.take(24).forEach { perm ->
                        StatusChip(
                            label = perm.substringAfterLast('.'),
                            contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                            containerColor = MaterialTheme.colorScheme.secondaryContainer,
                            dotColor = null,
                        )
                    }
                    if (report.requestedPermissions.size > 24) {
                        StatusChip(
                            label = "+${report.requestedPermissions.size - 24} more",
                            contentColor = statusColors.info,
                            containerColor = statusColors.infoContainer,
                            dotColor = null,
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun SessionLifecycleAndControlsCard(
    report: ActualCompatibilityReport,
    sessionRecord: ActualPreviewSessionRecord?,
    lifecycleState: ActualSessionLifecycleState,
    onRecheckCompatibility: () -> Unit,
    onGrantInstallPermission: () -> Unit,
    onRequestInstallConsent: () -> Unit,
    onLaunchTargetApp: () -> Unit,
    onOpenAppInfo: (String) -> Unit,
    onEndSession: () -> Unit,
    onOpenReconstructedPreview: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenRuntimeMonitor: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("actual_session_controls_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.actual_preview_session_title),
                icon = Icons.Filled.PlayArrow,
            )

            Text(
                text = when (lifecycleState) {
                    ActualSessionLifecycleState.NOT_PREPARED ->
                        "Run compatibility evaluation to inspect package installation and launch options."
                    ActualSessionLifecycleState.COMPATIBILITY_CHECKING ->
                        "Evaluating manifest, ABIs, split completeness, signing digest, and installed package state…"
                    ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION ->
                        "Target package is compatible and ready for your explicit consent to install via Android PackageInstaller."
                    ActualSessionLifecycleState.INSTALLING ->
                        "Staging APK artifacts in Android PackageInstaller. Confirm the system prompt to complete installation."
                    ActualSessionLifecycleState.INSTALL_FAILED ->
                        sessionRecord?.lastFailureReason ?: "Installation or launch did not complete."
                    ActualSessionLifecycleState.READY ->
                        "Target APK is installed with a matching signing certificate and ready to launch as a separate Android app."
                    ActualSessionLifecycleState.LAUNCH_REQUESTED ->
                        "Launch intent dispatched to Android. Returning to APK Inspector Studio will re-verify observable package state."
                    ActualSessionLifecycleState.LAUNCHED_OBSERVED ->
                        "Target package observed in foreground during active check. State re-verifies automatically on resume."
                    ActualSessionLifecycleState.SESSION_ENDED ->
                        "Actual App Preview session ended. Any installed target package was left untouched."
                    ActualSessionLifecycleState.UNSUPPORTED ->
                        report.blockingReasons.firstOrNull()?.detail
                            ?: "Target APK or device configuration cannot be installed or launched safely."
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            sessionRecord?.let { rec ->
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        MetaKeyValueLine("Observable Package", rec.targetPackageName ?: "Unknown")
                        rec.lastInstallRequestedAtEpochMs?.let { ts ->
                            MetaKeyValueLine("Last Install Action", formatTimestamp(ts))
                        }
                        rec.lastLaunchRequestedAtEpochMs?.let { ts ->
                            MetaKeyValueLine("Last Launch Intent", formatTimestamp(ts))
                        }
                        rec.lastObservedAtEpochMs?.let { ts ->
                            MetaKeyValueLine("Last Verified", formatTimestamp(ts))
                        }
                        rec.lastFailureReason?.takeIf { it.isNotBlank() }?.let { err ->
                            Text(
                                text = "Outcome Note: $err",
                                style = MaterialTheme.typography.labelSmall,
                                color = statusColors.caution,
                            )
                        }
                    }
                }
            }

            if (report.canInstallOrUpdate && !report.installedPackagePresent && !report.canRequestPackageInstalls) {
                FilledTonalButton(
                    onClick = onGrantInstallPermission,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("actual_grant_install_permission_button"),
                ) {
                    Icon(Icons.Filled.Settings, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.actual_preview_grant_unknown_sources))
                }
            }

            if (report.canInstallOrUpdate) {
                Button(
                    onClick = onRequestInstallConsent,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("actual_review_install_button"),
                ) {
                    Icon(Icons.Filled.InstallMobile, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = if (report.installedPackagePresent) {
                            stringResource(R.string.actual_preview_review_update)
                        } else {
                            stringResource(R.string.actual_preview_review_install)
                        },
                    )
                }
            }

            if (report.canLaunchInstalledTarget) {
                Button(
                    onClick = onLaunchTargetApp,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = statusColors.ready,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("actual_launch_app_button"),
                ) {
                    Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.actual_preview_launch_target))
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onRecheckCompatibility,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("actual_recheck_inline_button"),
                ) {
                    Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.actual_preview_recheck))
                }
                if (lifecycleState != ActualSessionLifecycleState.NOT_PREPARED &&
                    lifecycleState != ActualSessionLifecycleState.SESSION_ENDED
                ) {
                    OutlinedButton(
                        onClick = onEndSession,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .testTag("actual_end_session_button"),
                    ) {
                        Icon(Icons.Filled.StopCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.actual_preview_end_session))
                    }
                }
            }

            val pkg = report.packageName
            if (report.installedPackagePresent && !pkg.isNullOrBlank()) {
                TextButton(
                    onClick = { onOpenAppInfo(pkg) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("actual_open_app_info_button"),
                ) {
                    Icon(Icons.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.actual_preview_open_app_info))
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Text(
                text = stringResource(R.string.actual_preview_static_fallback_caption),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilledTonalButton(
                    onClick = onOpenReconstructedPreview,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("actual_open_reconstructed_button"),
                ) {
                    Icon(Icons.Filled.Layers, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.workspace_tab_reconstructed_preview),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                FilledTonalButton(
                    onClick = onOpenExplorer,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("actual_open_explorer_button"),
                ) {
                    Icon(Icons.Filled.Code, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.explorer_open_action),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            FilledTonalButton(
                onClick = onOpenRuntimeMonitor,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("actual_open_runtime_monitor_button"),
            ) {
                Icon(Icons.Filled.Security, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text(stringResource(R.string.runtime_monitor_open_action))
            }
        }
    }
}

@Composable
internal fun MultiWindowGuidanceCard(
    report: ActualCompatibilityReport,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    val mw = report.multiWindowAssessment
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("actual_multiwindow_guidance_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Splitscreen,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = stringResource(R.string.actual_preview_multiwindow_title),
                        style = MaterialTheme.typography.titleSmall,
                    )
                }
                StatusChip(
                    label = mw.statusLabel,
                    contentColor = if (mw.supported) statusColors.info else statusColors.caution,
                    containerColor = if (mw.supported) statusColors.infoContainer else statusColors.cautionContainer,
                    dotColor = null,
                )
            }
            Text(
                text = mw.explanation,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = stringResource(R.string.actual_preview_return_guidance),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}

@Composable
internal fun ScreenshotCaptureCard(
    screenshots: List<ActualPreviewScreenshotRecord>,
    isCapturing: Boolean,
    resolveFile: (String) -> File?,
    onImportFromPicker: () -> Unit,
    onCaptureWithMediaProjection: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val statusColors = LocalWorkstationStatusColors.current
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .testTag("actual_screenshots_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SectionHeader(
                title = stringResource(R.string.actual_preview_screenshots_title),
                icon = Icons.Filled.ScreenshotMonitor,
            )
            Text(
                text = stringResource(R.string.actual_preview_screenshots_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilledTonalButton(
                    onClick = onImportFromPicker,
                    enabled = !isCapturing,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("actual_import_screenshot_button"),
                ) {
                    Icon(Icons.Filled.AddPhotoAlternate, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = stringResource(R.string.actual_preview_import_screenshot),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                OutlinedButton(
                    onClick = onCaptureWithMediaProjection,
                    enabled = !isCapturing,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("actual_capture_screen_button"),
                ) {
                    Icon(Icons.Filled.ScreenshotMonitor, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = if (isCapturing) {
                            stringResource(R.string.actual_preview_capturing)
                        } else {
                            stringResource(R.string.actual_preview_capture_screen)
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            if (screenshots.isEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = stringResource(R.string.actual_preview_screenshots_empty),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            } else {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .testTag("actual_screenshot_strip"),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    screenshots.forEach { shot ->
                        ScreenshotThumbnailTile(
                            record = shot,
                            file = resolveFile(shot.relativePrivatePath),
                            badgeColor = statusColors.info,
                            badgeContainer = statusColors.infoContainer,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ScreenshotThumbnailTile(
    record: ActualPreviewScreenshotRecord,
    file: File?,
    badgeColor: androidx.compose.ui.graphics.Color,
    badgeContainer: androidx.compose.ui.graphics.Color,
) {
    val bitmap = remember(file?.absolutePath, record.byteSize) {
        file?.takeIf { it.exists() }?.let { f ->
            runCatching {
                val opts = BitmapFactory.Options().apply { inSampleSize = 2 }
                BitmapFactory.decodeFile(f.absolutePath, opts)?.asImageBitmap()
            }.getOrNull()
        }
    }

    Surface(
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .width(156.dp)
            .testTag("actual_screenshot_item_${record.screenshotId}"),
    ) {
        Column(
            modifier = Modifier.padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(112.dp),
                contentAlignment = Alignment.Center,
            ) {
                if (bitmap != null) {
                    Image(
                        bitmap = bitmap,
                        contentDescription = "Captured screenshot from ${record.source.label}",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    Icon(
                        imageVector = Icons.Filled.ScreenshotMonitor,
                        contentDescription = "Screenshot placeholder",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(32.dp),
                    )
                }
            }
            StatusChip(
                label = record.source.label,
                contentColor = badgeColor,
                containerColor = badgeContainer,
                dotColor = null,
            )
            Text(
                text = "${record.widthPx}x${record.heightPx} • ${formatTimestamp(record.capturedAtEpochMs)}",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
internal fun InstallConsentConfirmationDialog(
    consent: InstallConsentRequest,
    onConfirmInstall: () -> Unit,
    onDismiss: () -> Unit,
) {
    val statusColors = LocalWorkstationStatusColors.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                text = if (consent.isSameSignerUpdate) {
                    stringResource(R.string.actual_consent_dialog_title_update)
                } else {
                    stringResource(R.string.actual_consent_dialog_title_install)
                },
            )
        },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = stringResource(R.string.actual_consent_dialog_subtitle),
                    style = MaterialTheme.typography.bodySmall,
                    color = statusColors.caution,
                )
                MetaKeyValueLine("Package", consent.packageName)
                MetaKeyValueLine("Version", consent.versionLabel)
                MetaKeyValueLine("Bundle", "${consent.splitSetStatus.label} (${consent.installableArtifactCount} file(s))")
                MetaKeyValueLine("Size", formatByteSize(consent.totalBytes))
                MetaKeyValueLine("Signing SHA-256", consent.signingCertSha256 ?: "Unknown")
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Text(
                    text = "Requested Permissions (${consent.requestedPermissions.size})",
                    style = MaterialTheme.typography.labelMedium,
                )
                if (consent.requestedPermissions.isEmpty()) {
                    Text(
                        text = "None detected in decoded manifest.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    consent.requestedPermissions.take(16).forEach { perm ->
                        Text(
                            text = "• $perm",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (consent.requestedPermissions.size > 16) {
                        Text(
                            text = "…plus ${consent.requestedPermissions.size - 16} additional permission(s)",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = onConfirmInstall,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("actual_consent_confirm_button"),
            ) {
                Icon(Icons.Filled.CheckCircle, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text(stringResource(R.string.actual_consent_confirm_action))
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("actual_consent_cancel_button"),
            ) {
                Text(stringResource(R.string.action_cancel))
            }
        },
        modifier = Modifier.testTag("actual_install_consent_dialog"),
    )
}

@Composable
internal fun FeasibilityNoteDialog(
    strategy: StrategyAvailability,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(strategy.title) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = strategy.summary,
                    style = MaterialTheme.typography.bodySmall,
                )
                strategy.feasibilityNote?.let { note ->
                    Text(
                        text = note,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .testTag("actual_feasibility_dialog_close"),
            ) {
                Text(stringResource(R.string.action_close))
            }
        },
        modifier = Modifier.testTag("actual_strategy_b_feasibility_dialog"),
    )
}

@Composable
private fun MetaKeyValueLine(
    label: String,
    value: String,
) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = JetBrainsMonoFontFamily),
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun sessionStateColors(
    state: ActualSessionLifecycleState,
): Pair<androidx.compose.ui.graphics.Color, androidx.compose.ui.graphics.Color> {
    val statusColors = LocalWorkstationStatusColors.current
    return when (state) {
        ActualSessionLifecycleState.READY,
        ActualSessionLifecycleState.LAUNCHED_OBSERVED,
        -> statusColors.ready to statusColors.readyContainer

        ActualSessionLifecycleState.COMPATIBILITY_CHECKING,
        ActualSessionLifecycleState.AWAITING_USER_CONFIRMATION,
        ActualSessionLifecycleState.INSTALLING,
        ActualSessionLifecycleState.LAUNCH_REQUESTED,
        -> statusColors.caution to statusColors.cautionContainer

        ActualSessionLifecycleState.INSTALL_FAILED,
        ActualSessionLifecycleState.UNSUPPORTED,
        -> MaterialTheme.colorScheme.error to MaterialTheme.colorScheme.errorContainer

        ActualSessionLifecycleState.NOT_PREPARED,
        ActualSessionLifecycleState.SESSION_ENDED,
        -> statusColors.info to statusColors.infoContainer
    }
}

private fun formatTimestamp(epochMs: Long): String {
    val formatter = SimpleDateFormat("HH:mm:ss", Locale.US)
    return formatter.format(Date(epochMs))
}
