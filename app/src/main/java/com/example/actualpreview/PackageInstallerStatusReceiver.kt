package com.example.actualpreview

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.content.IntentCompat
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

sealed interface PackageInstallBusEvent {
    val projectId: String
    val packageName: String?

    data class ConfirmationRequired(
        override val projectId: String,
        override val packageName: String?,
        val confirmIntent: Intent,
    ) : PackageInstallBusEvent

    data class Succeeded(
        override val projectId: String,
        override val packageName: String?,
    ) : PackageInstallBusEvent

    data class Cancelled(
        override val projectId: String,
        override val packageName: String?,
        val message: String,
    ) : PackageInstallBusEvent

    data class Failed(
        override val projectId: String,
        override val packageName: String?,
        val statusCode: Int,
        val message: String,
    ) : PackageInstallBusEvent
}

object ActualPreviewInstallBus {
    private val _events = MutableSharedFlow<PackageInstallBusEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<PackageInstallBusEvent> = _events.asSharedFlow()

    fun emit(event: PackageInstallBusEvent) {
        _events.tryEmit(event)
    }
}

class PackageInstallerStatusReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val projectId = intent.getStringExtra(EXTRA_PROJECT_ID).orEmpty()
        val packageName = intent.getStringExtra(EXTRA_PACKAGE_NAME)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val statusMessage = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = IntentCompat.getParcelableExtra(
                    intent,
                    Intent.EXTRA_INTENT,
                    Intent::class.java,
                )
                if (confirmIntent != null) {
                    ActualPreviewInstallBus.emit(
                        PackageInstallBusEvent.ConfirmationRequired(
                            projectId = projectId,
                            packageName = packageName,
                            confirmIntent = confirmIntent,
                        ),
                    )
                } else {
                    ActualPreviewInstallBus.emit(
                        PackageInstallBusEvent.Failed(
                            projectId = projectId,
                            packageName = packageName,
                            statusCode = status,
                            message = "Android requested user confirmation, but no confirmation intent was provided.",
                        ),
                    )
                }
            }

            PackageInstaller.STATUS_SUCCESS -> {
                ActualPreviewInstallBus.emit(
                    PackageInstallBusEvent.Succeeded(
                        projectId = projectId,
                        packageName = packageName,
                    ),
                )
            }

            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                ActualPreviewInstallBus.emit(
                    PackageInstallBusEvent.Cancelled(
                        projectId = projectId,
                        packageName = packageName,
                        message = statusMessage.ifBlank { "Installation cancelled by user." },
                    ),
                )
            }

            else -> {
                val mappedMessage = when (status) {
                    PackageInstaller.STATUS_FAILURE_CONFLICT ->
                        "Installation blocked due to a conflicting package or signature ($statusMessage)."
                    PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                        "Package is incompatible with this device ($statusMessage)."
                    PackageInstaller.STATUS_FAILURE_STORAGE ->
                        "Insufficient device storage for installation ($statusMessage)."
                    PackageInstaller.STATUS_FAILURE_BLOCKED ->
                        "Installation was blocked by system policy ($statusMessage)."
                    PackageInstaller.STATUS_FAILURE_INVALID ->
                        "APK archive or split bundle was rejected as invalid ($statusMessage)."
                    else -> statusMessage.ifBlank { "Package installation failed (code $status)." }
                }
                ActualPreviewInstallBus.emit(
                    PackageInstallBusEvent.Failed(
                        projectId = projectId,
                        packageName = packageName,
                        statusCode = status,
                        message = mappedMessage,
                    ),
                )
            }
        }
    }

    companion object {
        const val EXTRA_PROJECT_ID = "extra_actual_preview_project_id"
        const val EXTRA_PACKAGE_NAME = "extra_actual_preview_package_name"
    }
}
