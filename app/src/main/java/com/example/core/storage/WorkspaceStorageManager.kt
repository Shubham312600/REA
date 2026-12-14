package com.example.core.storage

import android.content.Context
import android.net.Uri
import android.os.StatFs
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.flatMap
import com.example.core.common.runCatchingAppResult
import com.example.core.model.WorkspaceStorageSummary
import com.example.core.security.SafePathValidator
import com.example.core.security.SecurityLimits
import java.io.File

/**
 * Controls all app-private workspace and diagnostics file locations.
 * Never requests broad storage permissions; user-chosen exports use Android SAF URIs.
 */
class WorkspaceStorageManager(
    private val context: Context,
) {
    val workspacesRoot: File
        get() = File(context.filesDir, "workspaces").apply { mkdirs() }

    val diagnosticsRoot: File
        get() = File(context.filesDir, "diagnostics").apply { mkdirs() }

    fun getStorageSummary(): AppResult<WorkspaceStorageSummary> = runCatchingAppResult(
        errorMapper = { throwable ->
            AppError.StorageUnavailable(
                userMessage = "App-private storage could not be inspected.",
                technicalDetail = throwable.javaClass.simpleName,
                cause = throwable,
            )
        },
    ) {
        val root = workspacesRoot
        val diagRoot = diagnosticsRoot
        val statFs = StatFs(root.absolutePath)
        val availableBytes = statFs.availableBytes
        val usedWorkspaceBytes = calculateDirectoryBytes(root)
        val usedDiagnosticsBytes = calculateDirectoryBytes(diagRoot)
        WorkspaceStorageSummary(
            workspacePathLabel = "app-private/workspaces",
            availableBytes = availableBytes,
            usedWorkspaceBytes = usedWorkspaceBytes,
            usedDiagnosticsBytes = usedDiagnosticsBytes,
            isWritable = root.exists() && root.canWrite(),
        )
    }

    fun resolveProjectWorkingDirectory(
        projectId: String,
        limits: SecurityLimits = SecurityLimits(),
    ): AppResult<File> {
        return SafePathValidator.sanitizeProjectSegment(projectId).flatMap { safeSegment ->
            SafePathValidator.resolveSafeChild(workspacesRoot, safeSegment, limits)
        }
    }

    fun deleteProjectWorkspace(projectId: String): AppResult<Unit> {
        return resolveProjectWorkingDirectory(projectId).flatMap { dir ->
            runCatchingAppResult(
                errorMapper = { throwable ->
                    AppError.StorageUnavailable(
                        userMessage = "Failed to remove local workspace directory.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    )
                },
            ) {
                if (dir.exists()) {
                    dir.deleteRecursively()
                }
            }
        }
    }

    fun clearAllWorkspaces(): AppResult<Unit> = runCatchingAppResult(
        errorMapper = { throwable ->
            AppError.StorageUnavailable(
                userMessage = "Failed to clear app-private workspace directories.",
                technicalDetail = throwable.javaClass.simpleName,
                cause = throwable,
            )
        },
    ) {
        val root = workspacesRoot
        root.listFiles()?.forEach { child ->
            child.deleteRecursively()
        }
        Unit
    }

    fun writeTextToSafUri(uri: Uri, content: String): AppResult<Unit> {
        return runCatchingAppResult(
            errorMapper = { throwable ->
                when (throwable) {
                    is SecurityException -> AppError.PermissionDenied(
                        userMessage = "Storage Access Framework write permission was denied.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    )

                    else -> AppError.StorageUnavailable(
                        userMessage = "Unable to write exported diagnostic logs to the selected destination.",
                        technicalDetail = throwable.javaClass.simpleName,
                        cause = throwable,
                    )
                }
            },
        ) {
            val stream = context.contentResolver.openOutputStream(uri, "wt")
                ?: throw IllegalStateException("Null output stream for SAF URI")
            stream.bufferedWriter(Charsets.UTF_8).use { writer ->
                writer.write(content)
            }
        }
    }

    private fun calculateDirectoryBytes(dir: File): Long {
        if (!dir.exists()) return 0L
        return dir.walkTopDown()
            .filter { it.isFile }
            .sumOf { it.length() }
    }
}
