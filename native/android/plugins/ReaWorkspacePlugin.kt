package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.StatFs
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * App-private streaming workspace with free-space preflight, canonical safe-path
 * validation, chunked SHA-256 hashing, and SAF export. Never accepts arbitrary
 * absolute filesystem paths from JavaScript.
 */
@CapacitorPlugin(name = "ReaWorkspace")
class ReaWorkspacePlugin : Plugin() {

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val maxRelativePathLength = 256
    private val minFreeBufferBytes = 32L * 1024L * 1024L

    private fun workspaceRoot(): File {
        val dir = File(context.filesDir, "rea_workspace")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun resolveSafeChild(relativePath: String): File? {
        if (relativePath.isBlank() || relativePath.length > maxRelativePathLength) return null
        if (relativePath.startsWith("/") || relativePath.startsWith("\\") || relativePath.contains("\\")) {
            return null
        }
        if (relativePath.any { it.code < 0x20 }) return null
        val segments = relativePath.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty() || segments.any { it == "." || it == ".." }) return null
        if (segments.size > 16) return null

        val root = workspaceRoot().canonicalFile
        val target = File(root, segments.joinToString(File.separator)).canonicalFile
        val rootPrefix = root.path + File.separator
        if (!target.path.startsWith(rootPrefix)) return null
        return target
    }

    @PluginMethod
    fun getStorageStatus(call: PluginCall) {
        ioExecutor.execute {
            try {
                val root = workspaceRoot()
                val stat = StatFs(root.absolutePath)
                val availableBytes = stat.availableBlocksLong * stat.blockSizeLong
                val usedBytes = computeDirSize(root)
                call.resolve(
                    JSObject().apply {
                        put("availableBytes", availableBytes)
                        put("usedWorkspaceBytes", usedBytes)
                        put("minFreeBufferBytes", minFreeBufferBytes)
                        put("hasSufficientSpace", availableBytes >= minFreeBufferBytes)
                        put("isWritable", root.canWrite())
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Workspace storage inspection failed: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    @PluginMethod
    fun sha256WorkspaceFile(call: PluginCall) {
        val rel = call.getString("relativePath") ?: ""
        val target = resolveSafeChild(rel) ?: run {
            call.reject("Invalid or unsafe workspace relative path.", "INVALID_INPUT")
            return
        }
        ioExecutor.execute {
            if (!target.exists() || !target.isFile) {
                call.reject("Workspace file not found.", "INVALID_INPUT")
                return@execute
            }
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                val buf = ByteArray(64 * 1024)
                var total = 0L
                FileInputStream(target).use { input ->
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        digest.update(buf, 0, read)
                        total += read
                    }
                }
                val hex = digest.digest().joinToString("") { "%02x".format(it) }
                call.resolve(
                    JSObject().apply {
                        put("relativePath", rel)
                        put("byteSize", total)
                        put("sha256Hex", hex)
                    }
                )
            } catch (err: Exception) {
                call.reject("SHA-256 hashing failed: ${err.javaClass.simpleName}", "INTERNAL")
            }
        }
    }

    @PluginMethod
    fun exportWorkspaceFile(call: PluginCall) {
        val rel = call.getString("relativePath") ?: ""
        val fileName = (call.getString("suggestedFileName") ?: "export.bin").take(128)
        val mimeType = (call.getString("mimeType") ?: "application/octet-stream").take(128)
        val target = resolveSafeChild(rel) ?: run {
            call.reject("Invalid or unsafe workspace relative path.", "INVALID_INPUT")
            return
        }
        if (!target.exists() || !target.isFile) {
            call.reject("Workspace file does not exist.", "INVALID_INPUT")
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, fileName)
        }
        startActivityForResult(call, intent, "handleExportResult")
    }

    @ActivityCallback
    private fun handleExportResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (result.resultCode != Activity.RESULT_OK) {
            call.reject("Export cancelled by user.", "CANCELLED")
            return
        }
        val destUri: Uri = result.data?.data ?: run {
            call.reject("No destination URI selected.", "INVALID_INPUT")
            return
        }
        val rel = call.getString("relativePath") ?: ""
        val source = resolveSafeChild(rel) ?: run {
            call.reject("Invalid workspace relative path.", "INVALID_INPUT")
            return
        }
        ioExecutor.execute {
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                var bytesWritten = 0L
                val buf = ByteArray(64 * 1024)
                val out = context.contentResolver.openOutputStream(destUri) ?: run {
                    call.reject("Unable to open destination URI for writing.", "STORAGE_UNAVAILABLE")
                    return@execute
                }
                out.use { stream ->
                    FileInputStream(source).use { input ->
                        while (true) {
                            val read = input.read(buf)
                            if (read <= 0) break
                            digest.update(buf, 0, read)
                            stream.write(buf, 0, read)
                            bytesWritten += read
                        }
                    }
                    stream.flush()
                }
                call.resolve(
                    JSObject().apply {
                        put("exported", true)
                        put("destinationUri", destUri.toString())
                        put("byteSize", bytesWritten)
                        put("sha256Hex", digest.digest().joinToString("") { "%02x".format(it) })
                    }
                )
            } catch (err: Exception) {
                call.reject("Export failed: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    private fun computeDirSize(dir: File): Long {
        var total = 0L
        val children = dir.listFiles() ?: return 0L
        for (child in children) {
            total += if (child.isDirectory) computeDirSize(child) else child.length()
        }
        return total
    }

    override fun handleOnDestroy() {
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }
}
