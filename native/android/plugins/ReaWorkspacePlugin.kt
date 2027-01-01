package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.StatFs
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * App-private streaming workspace with SAF-to-workspace atomic staging,
 * dual-pass SHA-256 verification, cancellation, journal recovery, quarantine,
 * scoped project deletion, and SAF export.
 *
 * Security invariants:
 * - Never accepts arbitrary absolute filesystem paths from JavaScript.
 * - Accepts only `content://` URIs for streaming staging.
 * - Uses canonical prefix checks for every workspace file access.
 */
@CapacitorPlugin(name = "ReaWorkspace")
class ReaWorkspacePlugin : Plugin() {

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val cancelledOperations = ConcurrentHashMap.newKeySet<String>()
    private val maxRelativePathLength = 256
    private val minFreeBufferBytes = 32L * 1024L * 1024L
    private val defaultMaxStageBytes = 512L * 1024L * 1024L
    private val safeIdRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")

    private fun workspaceRoot(): File {
        val dir = File(context.filesDir, "rea_workspace")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun ensureSubdir(name: String): File {
        val dir = File(workspaceRoot(), name)
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun isSafeId(value: String): Boolean =
        safeIdRegex.matches(value) && !value.contains("..")

    private fun sanitizeFileName(raw: String): String {
        val cleaned = raw
            .replace('/', '_')
            .replace('\\', '_')
            .replace("..", ".")
            .filter { it.code >= 0x20 && it.code != 0x7f }
            .trim()
        val safe = cleaned.replace(Regex("[^A-Za-z0-9._-]"), "_").take(96)
        return if (safe.isBlank() || safe == "." || safe == "..") "artifact.bin" else safe
    }

    private fun resolveSafeChild(relativePath: String): File? {
        if (relativePath.isBlank() || relativePath.length > maxRelativePathLength) return null
        if (relativePath.startsWith("/") || relativePath.startsWith("\\") || relativePath.contains("\\")) {
            return null
        }
        if (relativePath.any { it.code < 0x20 || it.code == 0x7f }) return null
        val segments = relativePath.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty() || segments.any { it == "." || it == ".." }) return null
        if (segments.size > 16) return null

        val root = workspaceRoot().canonicalFile
        val target = File(root, segments.joinToString(File.separator)).canonicalFile
        val rootPrefix = root.path + File.separator
        if (!target.path.startsWith(rootPrefix)) return null
        return target
    }

    private fun writeFileAtomic(target: File, content: String) {
        val parent = target.parentFile ?: return
        if (!parent.exists()) parent.mkdirs()
        val tmp = File(parent, ".${target.name}.${UUID.randomUUID()}.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(content.toByteArray(Charsets.UTF_8))
            out.flush()
            out.fd.sync()
        }
        if (!tmp.renameTo(target)) {
            tmp.copyTo(target, overwrite = true)
            tmp.delete()
        }
    }

    private fun writeJournalEntry(
        projectId: String,
        operationId: String,
        stage: String,
        artifactId: String,
        tempRel: String,
        finalRel: String,
        expectedSha256: String?,
        expectedSizeBytes: Long?,
        errorCode: String? = null,
        safeMessage: String? = null
    ) {
        val journalDir = File(ensureSubdir("projects/$projectId"), "journal")
        if (!journalDir.exists()) journalDir.mkdirs()
        val entry = JSONObject().apply {
            put("operationId", operationId)
            put("operationType", "STAGE_IMPORT")
            put("projectId", projectId)
            put("artifactId", artifactId)
            put("tempRelativePath", tempRel)
            put("finalRelativePath", finalRel)
            if (expectedSha256 != null) put("expectedSha256", expectedSha256)
            if (expectedSizeBytes != null) put("expectedSizeBytes", expectedSizeBytes)
            put("lastStage", stage)
            put("updatedAtMs", System.currentTimeMillis())
            if (errorCode != null) put("errorCode", errorCode)
            if (safeMessage != null) put("safeMessage", safeMessage)
        }
        writeFileAtomic(File(journalDir, "$operationId.json"), entry.toString())
    }

    private fun quarantineFile(source: File, projectId: String, reasonCode: String, safeMessage: String): String? {
        if (!source.exists()) return null
        val qDir = ensureSubdir("quarantine")
        val id = "q_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(8)}"
        val qTarget = File(qDir, "${id}_${sanitizeFileName(source.name)}")
        val moved = source.renameTo(qTarget) || run {
            try {
                source.copyTo(qTarget, overwrite = true)
                source.delete()
                true
            } catch (_: Exception) {
                false
            }
        }
        if (!moved) return null
        val meta = JSONObject().apply {
            put("id", id)
            put("projectId", projectId)
            put("originalName", source.name)
            put("quarantineRelativePath", "quarantine/${qTarget.name}")
            put("reasonCode", reasonCode)
            put("safeMessage", safeMessage)
            put("quarantinedAtMs", System.currentTimeMillis())
            put("sizeBytes", qTarget.length())
        }
        writeFileAtomic(File(qDir, "$id.meta.json"), meta.toString())
        return "quarantine/${qTarget.name}"
    }

    private fun computeSha256(file: File): Pair<Long, String> {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        var total = 0L
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
                total += read
            }
        }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return Pair(total, hex)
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
    fun cancelStage(call: PluginCall) {
        val opId = call.getString("operationId")?.trim() ?: ""
        if (!isSafeId(opId)) {
            call.reject("Invalid operationId.", "INVALID_INPUT")
            return
        }
        cancelledOperations.add(opId)
        call.resolve(JSObject().apply { put("cancellationRequested", true); put("operationId", opId) })
    }

    @PluginMethod
    fun stageDocument(call: PluginCall) {
        val rawUri = call.getString("uri")?.trim() ?: ""
        val projectId = call.getString("projectId")?.trim() ?: ""
        val artifactId = call.getString("artifactId")?.trim() ?: ""
        val displayName = sanitizeFileName(call.getString("displayName") ?: "package.apk")
        val operationId = (call.getString("operationId")?.trim() ?: "op_${UUID.randomUUID().toString().replace("-", "").take(12)}")
        val maxBytes = (call.getDouble("expectedMaxBytes")?.toLong() ?: defaultMaxStageBytes)
            .coerceIn(1024L, 2L * 1024L * 1024L * 1024L)

        if (!rawUri.startsWith("content://")) {
            call.reject("Only Android content:// URIs are accepted for staging.", "INVALID_INPUT")
            return
        }
        if (!isSafeId(projectId) || !isSafeId(artifactId) || !isSafeId(operationId)) {
            call.reject("Invalid projectId, artifactId, or operationId.", "INVALID_INPUT")
            return
        }

        val tempRel = "temp/${projectId}_${artifactId}_${operationId}.part"
        val finalRel = "projects/$projectId/artifacts/${artifactId}_$displayName"
        val tempFile = resolveSafeChild(tempRel) ?: run {
            call.reject("Failed to resolve safe temp staging path.", "INVALID_INPUT")
            return
        }
        val finalFile = resolveSafeChild(finalRel) ?: run {
            call.reject("Failed to resolve safe artifact staging path.", "INVALID_INPUT")
            return
        }

        ioExecutor.execute {
            try {
                val root = workspaceRoot()
                val stat = StatFs(root.absolutePath)
                val availableBytes = stat.availableBlocksLong * stat.blockSizeLong
                if (availableBytes < minFreeBufferBytes) {
                    call.reject("Insufficient internal storage buffer to stage artifact safely.", "STORAGE_UNAVAILABLE")
                    return@execute
                }

                tempFile.parentFile?.mkdirs()
                finalFile.parentFile?.mkdirs()

                writeJournalEntry(projectId, operationId, "STARTED", artifactId, tempRel, finalRel, null, null)

                val uri = Uri.parse(rawUri)
                val inputStream = context.contentResolver.openInputStream(uri) ?: run {
                    writeJournalEntry(projectId, operationId, "FAILED", artifactId, tempRel, finalRel, null, null, "URI_GRANT_REVOKED", "Unable to open selected content URI.")
                    call.reject("Unable to open selected content URI.", "URI_GRANT_REVOKED")
                    return@execute
                }

                val digest = MessageDigest.getInstance("SHA-256")
                val buf = ByteArray(64 * 1024)
                var copiedBytes = 0L

                inputStream.use { input ->
                    FileOutputStream(tempFile).use { out ->
                        while (true) {
                            if (cancelledOperations.remove(operationId)) {
                                throw InterruptedException("STAGE_CANCELLED")
                            }
                            val read = input.read(buf)
                            if (read <= 0) break
                            copiedBytes += read
                            if (copiedBytes > maxBytes) {
                                throw IllegalStateException("PAYLOAD_TOO_LARGE")
                            }
                            val freeNow = StatFs(root.absolutePath).availableBlocksLong * StatFs(root.absolutePath).blockSizeLong
                            if (freeNow < minFreeBufferBytes / 2) {
                                throw IllegalStateException("STORAGE_EXHAUSTED")
                            }
                            digest.update(buf, 0, read)
                            out.write(buf, 0, read)
                        }
                        out.flush()
                        out.fd.sync()
                    }
                }

                if (copiedBytes <= 0L) {
                    tempFile.delete()
                    writeJournalEntry(projectId, operationId, "FAILED", artifactId, tempRel, finalRel, null, 0L, "TRUNCATED_ARCHIVE", "Selected document was empty.")
                    call.reject("Selected document is empty (0 bytes).", "INVALID_INPUT")
                    return@execute
                }

                val expectedSha = digest.digest().joinToString("") { "%02x".format(it) }
                writeJournalEntry(projectId, operationId, "TEMP_SYNCED", artifactId, tempRel, finalRel, expectedSha, copiedBytes)

                // Atomic promote from temp to project-scoped artifacts dir
                if (!tempFile.renameTo(finalFile)) {
                    tempFile.copyTo(finalFile, overwrite = true)
                    tempFile.delete()
                }
                writeJournalEntry(projectId, operationId, "RENAMED", artifactId, tempRel, finalRel, expectedSha, copiedBytes)

                // Independent second-pass verification
                val (verifiedSize, verifiedSha) = computeSha256(finalFile)
                if (verifiedSize != copiedBytes || !verifiedSha.equals(expectedSha, ignoreCase = true)) {
                    val qPath = quarantineFile(
                        finalFile,
                        projectId,
                        "HASH_MISMATCH",
                        "Post-rename SHA-256 verification mismatch."
                    )
                    writeJournalEntry(
                        projectId,
                        operationId,
                        "QUARANTINED",
                        artifactId,
                        qPath ?: tempRel,
                        finalRel,
                        expectedSha,
                        copiedBytes,
                        "HASH_MISMATCH",
                        "Staged artifact hash verification failed and file was quarantined."
                    )
                    call.reject("Staged file integrity verification failed (SHA-256 mismatch); file quarantined.", "HASH_MISMATCH")
                    return@execute
                }

                writeJournalEntry(projectId, operationId, "MANIFEST_COMMITTED", artifactId, tempRel, finalRel, verifiedSha, verifiedSize)
                call.resolve(
                    JSObject().apply {
                        put("projectId", projectId)
                        put("artifactId", artifactId)
                        put("operationId", operationId)
                        put("relativePath", finalRel)
                        put("sizeBytes", verifiedSize)
                        put("sha256", verifiedSha)
                        put("stagingState", "READY")
                        put("integrity", "VERIFIED")
                        put("verifiedAtMs", System.currentTimeMillis())
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (_: InterruptedException) {
                if (tempFile.exists()) tempFile.delete()
                writeJournalEntry(projectId, operationId, "FAILED", artifactId, tempRel, finalRel, null, null, "STAGE_CANCELLED", "Staging cancelled by user.")
                call.reject("Staging cancelled by user.", "CANCELLED")
            } catch (err: IllegalStateException) {
                if (tempFile.exists()) {
                    quarantineFile(tempFile, projectId, err.message ?: "PARTIAL_WRITE", "Staging aborted before completion.")
                }
                val code = when (err.message) {
                    "PAYLOAD_TOO_LARGE" -> "PAYLOAD_TOO_LARGE"
                    "STORAGE_EXHAUSTED" -> "STORAGE_UNAVAILABLE"
                    else -> "INTERNAL"
                }
                writeJournalEntry(projectId, operationId, "QUARANTINED", artifactId, tempRel, finalRel, null, null, code, "Staging stopped safely.")
                call.reject("Staging aborted safely: ${err.message}", code)
            } catch (err: Exception) {
                if (tempFile.exists()) {
                    quarantineFile(tempFile, projectId, "PARTIAL_WRITE", "Staging failed unexpectedly.")
                }
                writeJournalEntry(projectId, operationId, "FAILED", artifactId, tempRel, finalRel, null, null, "INTERNAL", "Staging failed: ${err.javaClass.simpleName}")
                call.reject("Staging failed: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    @PluginMethod
    fun recoverWorkspaceJournal(call: PluginCall) {
        ioExecutor.execute {
            try {
                val projectsDir = ensureSubdir("projects")
                var completed = 0
                var quarantined = 0
                var failed = 0
                val actions = JSArray()

                val projectDirs = projectsDir.listFiles { f -> f.isDirectory } ?: emptyArray()
                for (pDir in projectDirs) {
                    val journalDir = File(pDir, "journal")
                    if (!journalDir.exists()) continue
                    val files = journalDir.listFiles { f -> f.isFile && f.name.endsWith(".json") } ?: continue
                    for (jf in files) {
                        val entry = try {
                            JSONObject(jf.readText(Charsets.UTF_8))
                        } catch (_: Exception) {
                            failed += 1
                            continue
                        }
                        val lastStage = entry.optString("lastStage", "")
                        if (lastStage == "MANIFEST_COMMITTED" || lastStage == "QUARANTINED" || lastStage == "FAILED") {
                            continue
                        }
                        val opId = entry.optString("operationId", jf.nameWithoutExtension)
                        val projectId = entry.optString("projectId", pDir.name)
                        val finalRel = entry.optString("finalRelativePath", "")
                        val tempRel = entry.optString("tempRelativePath", "")
                        val expectedSha = entry.optString("expectedSha256", "")
                        val expectedSize = entry.optLong("expectedSizeBytes", -1L)

                        val finalFile = if (finalRel.isNotBlank()) resolveSafeChild(finalRel) else null
                        if (finalFile != null && finalFile.exists() && expectedSha.isNotBlank() && expectedSize >= 0L) {
                            val (actualSize, actualSha) = computeSha256(finalFile)
                            if (actualSize == expectedSize && actualSha.equals(expectedSha, ignoreCase = true)) {
                                entry.put("lastStage", "MANIFEST_COMMITTED")
                                entry.put("updatedAtMs", System.currentTimeMillis())
                                writeFileAtomic(jf, entry.toString())
                                completed += 1
                                actions.put(JSObject().apply {
                                    put("operationId", opId)
                                    put("projectId", projectId)
                                    put("decision", "COMPLETE")
                                })
                                continue
                            } else {
                                quarantineFile(finalFile, projectId, "HASH_MISMATCH", "Recovered file failed SHA-256 verification.")
                                entry.put("lastStage", "QUARANTINED")
                                entry.put("errorCode", "HASH_MISMATCH")
                                writeFileAtomic(jf, entry.toString())
                                quarantined += 1
                                actions.put(JSObject().apply {
                                    put("operationId", opId)
                                    put("projectId", projectId)
                                    put("decision", "QUARANTINE_TEMP")
                                })
                                continue
                            }
                        }

                        val tempFile = if (tempRel.isNotBlank()) resolveSafeChild(tempRel) else null
                        if (tempFile != null && tempFile.exists()) {
                            quarantineFile(tempFile, projectId, "PARTIAL_WRITE", "Incomplete temp artifact quarantined on recovery.")
                            entry.put("lastStage", "QUARANTINED")
                            entry.put("errorCode", "PARTIAL_WRITE")
                            writeFileAtomic(jf, entry.toString())
                            quarantined += 1
                            actions.put(JSObject().apply {
                                put("operationId", opId)
                                put("projectId", projectId)
                                put("decision", "QUARANTINE_TEMP")
                            })
                        } else {
                            entry.put("lastStage", "FAILED")
                            entry.put("errorCode", "MISSING_ARTIFACT")
                            writeFileAtomic(jf, entry.toString())
                            failed += 1
                            actions.put(JSObject().apply {
                                put("operationId", opId)
                                put("projectId", projectId)
                                put("decision", "MARK_FAILED")
                            })
                        }
                    }
                }

                call.resolve(
                    JSObject().apply {
                        put("completed", completed)
                        put("quarantined", quarantined)
                        put("failed", failed)
                        put("actions", actions)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Workspace journal recovery failed: ${err.javaClass.simpleName}", "INTERNAL")
            }
        }
    }

    @PluginMethod
    fun listQuarantineEntries(call: PluginCall) {
        ioExecutor.execute {
            try {
                val qDir = ensureSubdir("quarantine")
                val entries = JSArray()
                val metas = qDir.listFiles { f -> f.isFile && f.name.endsWith(".meta.json") } ?: emptyArray()
                for (mf in metas) {
                    try {
                        val json = JSONObject(mf.readText(Charsets.UTF_8))
                        entries.put(JSObject().apply {
                            put("id", json.optString("id"))
                            put("projectId", json.optString("projectId"))
                            put("quarantineRelativePath", json.optString("quarantineRelativePath"))
                            put("reasonCode", json.optString("reasonCode"))
                            put("safeMessage", json.optString("safeMessage"))
                            put("sizeBytes", json.optLong("sizeBytes", 0L))
                            put("quarantinedAtMs", json.optLong("quarantinedAtMs", 0L))
                        })
                    } catch (_: Exception) {
                        continue
                    }
                }
                call.resolve(JSObject().apply {
                    put("entries", entries)
                    put("evidenceType", "OBSERVED_DEVICE")
                })
            } catch (err: Exception) {
                call.reject("Failed to list quarantine entries: ${err.javaClass.simpleName}", "INTERNAL")
            }
        }
    }

    @PluginMethod
    fun deleteProjectScoped(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        if (!isSafeId(projectId)) {
            call.reject("Invalid projectId.", "INVALID_INPUT")
            return
        }
        val targetDir = resolveSafeChild("projects/$projectId") ?: run {
            call.reject("Project path escaped workspace boundary.", "INVALID_INPUT")
            return
        }
        ioExecutor.execute {
            val deleted = if (targetDir.exists()) targetDir.deleteRecursively() else true
            call.resolve(JSObject().apply {
                put("projectId", projectId)
                put("deleted", deleted)
                put("evidenceType", "OBSERVED_DEVICE")
            })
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
                val (total, hex) = computeSha256(target)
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
        val fileName = sanitizeFileName(call.getString("suggestedFileName") ?: "export.bin")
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

    private fun writeBuildJournalEntry(
        projectId: String,
        operationId: String,
        operationType: String,
        snapshotId: String,
        stage: String,
        finalRel: String,
        safeMessage: String
    ) {
        val journalDir = File(ensureSubdir("projects/$projectId"), "journal")
        if (!journalDir.exists()) journalDir.mkdirs()
        val entry = JSONObject().apply {
            put("operationId", operationId)
            put("operationType", operationType)
            put("projectId", projectId)
            put("artifactId", snapshotId)
            put("finalRelativePath", finalRel)
            put("lastStage", stage)
            put("updatedAtMs", System.currentTimeMillis())
            put("safeMessage", safeMessage)
        }
        writeFileAtomic(File(journalDir, "$operationId.json"), entry.toString())
    }

    /**
     * Prepares an isolated build snapshot directory tree strictly under
     * `projects/<projectId>/builds/<snapshotId>/` without modifying `artifacts/`.
     */
    @PluginMethod
    fun prepareBuildSnapshotDir(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        if (!isSafeId(projectId) || !isSafeId(snapshotId)) {
            call.reject("Invalid projectId or snapshotId.", "INVALID_INPUT")
            return
        }
        val rootRel = "projects/$projectId/builds/$snapshotId"
        resolveSafeChild(rootRel) ?: run {
            call.reject("Build snapshot path escaped workspace boundary.", "INVALID_INPUT")
            return
        }

        ioExecutor.execute {
            try {
                val stat = StatFs(context.filesDir.absolutePath)
                val availableBytes = stat.availableBlocksLong * stat.blockSizeLong
                if (availableBytes < minFreeBufferBytes) {
                    call.reject("Insufficient internal storage for build snapshot.", "STORAGE_EXHAUSTED")
                    return@execute
                }

                val subdirs = listOf("staging", "out", "checkpoints", "reports", "tmp")
                for (sub in subdirs) {
                    val dir = resolveSafeChild("$rootRel/$sub") ?: run {
                        call.reject("Snapshot subdirectory escaped workspace boundary.", "INVALID_INPUT")
                        return@execute
                    }
                    if (!dir.exists() && !dir.mkdirs()) {
                        call.reject("Failed to create snapshot directory: $sub", "STORAGE_UNAVAILABLE")
                        return@execute
                    }
                }

                writeBuildJournalEntry(
                    projectId = projectId,
                    operationId = "snap_${snapshotId}_created",
                    operationType = "BUILD_SNAPSHOT_CREATE",
                    snapshotId = snapshotId,
                    stage = "VERIFIED",
                    finalRel = "$rootRel/staging",
                    safeMessage = "Isolated build snapshot directory initialized."
                )

                call.resolve(
                    JSObject().apply {
                        put("created", true)
                        put("projectId", projectId)
                        put("snapshotId", snapshotId)
                        put("rootRelativePath", rootRel)
                        put("stagingRelativePath", "$rootRel/staging")
                        put("outputRelativePath", "$rootRel/out")
                        put("checkpointsRelativePath", "$rootRel/checkpoints")
                        put("reportsRelativePath", "$rootRel/reports")
                        put("tempRelativePath", "$rootRel/tmp")
                        put("availableBytes", availableBytes)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Failed to prepare build snapshot: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    /**
     * Deletes a single isolated build snapshot subtree strictly under
     * `projects/<projectId>/builds/<snapshotId>/`. Original `artifacts/` are never touched.
     */
    @PluginMethod
    fun cleanupBuildSnapshot(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        if (!isSafeId(projectId) || !isSafeId(snapshotId)) {
            call.reject("Invalid projectId or snapshotId.", "INVALID_INPUT")
            return
        }
        val buildsRel = "projects/$projectId/builds"
        val rootRel = "$buildsRel/$snapshotId"
        val buildsRoot = resolveSafeChild(buildsRel) ?: run {
            call.reject("Builds directory escaped workspace boundary.", "INVALID_INPUT")
            return
        }
        val snapshotRoot = resolveSafeChild(rootRel) ?: run {
            call.reject("Build snapshot path escaped workspace boundary.", "INVALID_INPUT")
            return
        }
        if (!snapshotRoot.canonicalPath.startsWith(buildsRoot.canonicalPath + File.separator)) {
            call.reject("Refusing to delete outside isolated builds directory.", "INVALID_INPUT")
            return
        }

        ioExecutor.execute {
            try {
                val existed = snapshotRoot.exists()
                val freedBytes = if (existed) computeDirSize(snapshotRoot) else 0L
                val deleted = if (existed) snapshotRoot.deleteRecursively() else true

                writeBuildJournalEntry(
                    projectId = projectId,
                    operationId = "snap_${snapshotId}_cleanup",
                    operationType = "BUILD_SNAPSHOT_CLEANUP",
                    snapshotId = snapshotId,
                    stage = if (deleted) "MANIFEST_COMMITTED" else "FAILED",
                    finalRel = rootRel,
                    safeMessage = if (deleted) "Isolated build snapshot cleaned up." else "Failed to remove snapshot directory."
                )

                call.resolve(
                    JSObject().apply {
                        put("deleted", deleted)
                        put("existed", existed)
                        put("relativePath", rootRel)
                        put("freedBytes", freedBytes)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Failed to clean up build snapshot: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    /**
     * Writes a bounded base64 chunk strictly into `projects/<projectId>/builds/<snapshotId>/staging/<relativePath>`
     * with offset-verified resume support. Rejects traversal, symlink escapes, chunks > 512 KiB,
     * and offset mismatches without ever touching original `artifacts/`.
     */
    private val snapshotWriteLock = Any()

    /**
     * Reads a non-negative integral numeric argument from Capacitor's PluginCall.
     *
     * Capacitor's `PluginCall.getLong(name)` only accepts `instanceof Long`, whereas
     * Android's `org.json.JSONObject` parses JS numbers in [-2^31, 2^31-1] (including 0
     * and every chunk offset below 2 GiB) as `java.lang.Integer`. This helper accepts
     * Long, Int, Short, Byte, and finite integral Double/Float values within JS safe
     * integer range while strictly rejecting strings, booleans, fractions, NaN/Inf,
     * and negative values.
     */
    private fun parseNonNegativeLongArg(call: PluginCall, name: String): Long? {
        val raw = call.data.opt(name) ?: return null
        if (raw === org.json.JSONObject.NULL) return null
        return when (raw) {
            is Long -> if (raw >= 0L) raw else null
            is Int -> if (raw >= 0) raw.toLong() else null
            is Short -> if (raw >= 0) raw.toLong() else null
            is Byte -> if (raw >= 0) raw.toLong() else null
            is Double -> if (
                raw.isFinite() &&
                raw >= 0.0 &&
                raw <= 9_007_199_254_740_991.0 &&
                raw % 1.0 == 0.0
            ) {
                raw.toLong()
            } else {
                null
            }
            is Float -> if (
                raw.isFinite() &&
                raw >= 0.0f &&
                raw.toDouble() <= 9_007_199_254_740_991.0 &&
                raw % 1.0f == 0.0f
            ) {
                raw.toLong()
            } else {
                null
            }
            else -> null
        }
    }

    @PluginMethod
    fun writeBuildSnapshotChunk(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val relPathRaw = call.getString("relativePath")?.trim() ?: ""
        val dataBase64 = call.getString("dataBase64") ?: ""
        val rawOffset = call.data.opt("offsetBytes")
        val offsetBytes = parseNonNegativeLongArg(call, "offsetBytes")
        val isFinal = call.getBoolean("isFinal") ?: false
        val expectedFinalSha256 = call.getString("expectedSha256")?.trim()?.lowercase()

        if (!isSafeId(projectId) || !isSafeId(snapshotId)) {
            call.reject("Invalid projectId or snapshotId.", "INVALID_INPUT")
            return
        }
        val cleanRel = relPathRaw.replace('\\', '/')
        if (
            cleanRel.isEmpty() ||
            cleanRel.length > 512 ||
            cleanRel.startsWith("/") ||
            cleanRel.contains("\u0000") ||
            cleanRel.split('/').any { it.isEmpty() || it == "." || it == ".." }
        ) {
            call.reject("Invalid snapshot staging relativePath.", "INVALID_INPUT")
            return
        }
        if (rawOffset == null || rawOffset === org.json.JSONObject.NULL) {
            call.reject("offsetBytes is required and must be >= 0.", "INVALID_INPUT")
            return
        }
        if (offsetBytes == null || offsetBytes < 0L) {
            call.reject("offsetBytes must be >= 0.", "INVALID_INPUT")
            return
        }
        if (
            !expectedFinalSha256.isNullOrEmpty() &&
            !Regex("^[a-f0-9]{64}$").matches(expectedFinalSha256)
        ) {
            call.reject("expectedSha256 must be a 64-character hex digest.", "INVALID_INPUT")
            return
        }
        if (dataBase64.isEmpty()) {
            call.reject("dataBase64 chunk must be non-empty.", "INVALID_INPUT")
            return
        }

        val maxChunkBytes = 512 * 1024
        val decodedChunk = try {
            android.util.Base64.decode(dataBase64, android.util.Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            call.reject("Invalid base64 chunk payload.", "INVALID_INPUT")
            return
        }
        if (decodedChunk.size > maxChunkBytes) {
            call.reject("Chunk exceeds 512 KiB maximum.", "PAYLOAD_TOO_LARGE")
            return
        }

        val stagingRel = "projects/$projectId/builds/$snapshotId/staging"
        val targetRel = "$stagingRel/$cleanRel"
        val stagingRoot = resolveSafeChild(stagingRel) ?: run {
            call.reject("Snapshot staging root escaped workspace boundary.", "INVALID_INPUT")
            return
        }
        val targetFile = resolveSafeChild(targetRel) ?: run {
            call.reject("Chunk target path escaped workspace boundary.", "INVALID_INPUT")
            return
        }

        ioExecutor.execute {
            try {
                if (!stagingRoot.exists() && !stagingRoot.mkdirs()) {
                    call.reject("Failed to create snapshot staging directory.", "STORAGE_UNAVAILABLE")
                    return@execute
                }
                if (!targetFile.canonicalPath.startsWith(stagingRoot.canonicalPath + File.separator)) {
                    call.reject("Refusing chunk write outside snapshot staging root.", "INVALID_INPUT")
                    return@execute
                }
                val parentDir = targetFile.parentFile
                if (parentDir != null && !parentDir.exists() && !parentDir.mkdirs()) {
                    call.reject("Failed to create parent staging directory.", "STORAGE_UNAVAILABLE")
                    return@execute
                }

                val resolvedResult = synchronized(snapshotWriteLock) {
                    val currentLen = if (targetFile.exists()) targetFile.length() else 0L
                    if (offsetBytes != currentLen) {
                        call.reject(
                            "Chunk offset mismatch (expected=$currentLen, got=$offsetBytes). Resume from currentOffsetBytes.",
                            "OFFSET_MISMATCH"
                        )
                        return@synchronized null
                    }

                    val usableSpace = parentDir?.usableSpace ?: 0L
                    if (usableSpace > 0L && usableSpace < decodedChunk.size.toLong()) {
                        call.reject(
                            "Insufficient storage space for snapshot chunk write.",
                            "INSUFFICIENT_STORAGE"
                        )
                        return@synchronized null
                    }

                    java.io.FileOutputStream(targetFile, offsetBytes > 0L).use { out ->
                        out.write(decodedChunk)
                        out.fd.sync()
                    }

                    val newSize = targetFile.length()
                    var verifiedDigest: String? = null
                    if (isFinal) {
                        val computedDigest = computeSha256(targetFile).second
                        verifiedDigest = computedDigest
                        if (!expectedFinalSha256.isNullOrEmpty() && !computedDigest.equals(expectedFinalSha256, ignoreCase = true)) {
                            targetFile.delete()
                            call.reject("Final snapshot file SHA-256 mismatch.", "HASH_MISMATCH")
                            return@synchronized null
                        }
                        writeBuildJournalEntry(
                            projectId = projectId,
                            operationId = "snap_${snapshotId}_chunk_final",
                            operationType = "BUILD_SNAPSHOT_CREATE",
                            snapshotId = snapshotId,
                            stage = "VERIFIED",
                            finalRel = targetRel,
                            safeMessage = "Chunked snapshot overlay verified ($newSize bytes)."
                        )
                    }
                    Pair(newSize, verifiedDigest)
                } ?: return@execute
                val newSize = resolvedResult.first
                val verifiedDigest = resolvedResult.second

                call.resolve(
                    JSObject().apply {
                        put("written", true)
                        put("relativePath", targetRel)
                        put("bytesWritten", decodedChunk.size)
                        put("currentOffsetBytes", newSize)
                        put("finalized", isFinal)
                        if (verifiedDigest != null) put("sha256Hex", verifiedDigest)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Failed writing snapshot chunk: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    private val allowedSnapshotScopes = setOf("staging", "out", "reports", "checkpoints")

    private fun resolveScopedSnapshotTarget(
        projectId: String,
        snapshotId: String,
        scopeRaw: String?,
        relPathRaw: String,
        allowRoot: Boolean = false,
    ): Pair<File, File>? {
        if (!isSafeId(projectId) || !isSafeId(snapshotId)) return null
        val scope = (scopeRaw?.trim()?.lowercase() ?: "staging").ifEmpty { "staging" }
        if (scope !in allowedSnapshotScopes) return null
        val scopeRel = "projects/$projectId/builds/$snapshotId/$scope"
        val scopeRoot = resolveSafeChild(scopeRel) ?: return null
        val cleanRel = relPathRaw.trim().replace('\\', '/')
        if (cleanRel.isEmpty()) {
            return if (allowRoot) Pair(scopeRoot, scopeRoot) else null
        }
        if (
            cleanRel.length > 512 ||
            cleanRel.startsWith("/") ||
            cleanRel.contains("\u0000") ||
            cleanRel.split('/').any { it.isEmpty() || it == "." || it == ".." }
        ) {
            return null
        }
        val target = resolveSafeChild("$scopeRel/$cleanRel") ?: return null
        if (!target.canonicalPath.startsWith(scopeRoot.canonicalPath + File.separator)) return null
        return Pair(scopeRoot, target)
    }

    /**
     * Reads a bounded chunk (<= 512 KiB) from a file strictly scoped under
     * `projects/<projectId>/builds/<snapshotId>/<scope>/<relativePath>` where
     * `scope` is one of `staging`, `out`, `reports`, or `checkpoints`.
     * Returns base64 payload, offset, totalBytes, isFinal, and sha256Hex on final chunk.
     */
    @PluginMethod
    fun readBuildSnapshotChunk(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val scope = call.getString("scope")
        val relPath = call.getString("relativePath") ?: ""
        val rawReadOffset = call.data.opt("offsetBytes")
        val offsetBytes = if (rawReadOffset == null || rawReadOffset === org.json.JSONObject.NULL) {
            0L
        } else {
            parseNonNegativeLongArg(call, "offsetBytes") ?: run {
                call.reject("offsetBytes must be >= 0.", "INVALID_INPUT")
                return
            }
        }
        val maxChunkBytes = (call.getInt("maxChunkBytes") ?: (512 * 1024))
            .coerceIn(1024, 512 * 1024)

        if (offsetBytes < 0L) {
            call.reject("offsetBytes must be >= 0.", "INVALID_INPUT")
            return
        }
        val resolved = resolveScopedSnapshotTarget(projectId, snapshotId, scope, relPath) ?: run {
            call.reject("Invalid scoped snapshot read path.", "INVALID_INPUT")
            return
        }
        val targetFile = resolved.second
        val normalizedRel = relPath.trim().replace('\\', '/')

        ioExecutor.execute {
            try {
                if (!targetFile.exists() || !targetFile.isFile) {
                    call.reject("Requested snapshot file does not exist.", "FILE_NOT_FOUND")
                    return@execute
                }
                val totalBytes = targetFile.length()
                if (offsetBytes > totalBytes) {
                    call.reject(
                        "Chunk read offset out of bounds (offset=$offsetBytes, total=$totalBytes).",
                        "OFFSET_MISMATCH"
                    )
                    return@execute
                }
                val toRead = minOf(maxChunkBytes.toLong(), totalBytes - offsetBytes).toInt()
                val buf = ByteArray(toRead)
                var totalRead = 0
                if (toRead > 0) {
                    java.io.RandomAccessFile(targetFile, "r").use { raf ->
                        raf.seek(offsetBytes)
                        while (totalRead < toRead) {
                            val n = raf.read(buf, totalRead, toRead - totalRead)
                            if (n <= 0) break
                            totalRead += n
                        }
                    }
                }
                val slice = if (totalRead == buf.size) buf else buf.copyOf(totalRead)
                val nextOffset = offsetBytes + totalRead.toLong()
                val isFinal = nextOffset >= totalBytes
                val sha256Hex = if (isFinal) computeSha256(targetFile).second else null

                call.resolve(
                    JSObject().apply {
                        put("read", true)
                        put("relativePath", normalizedRel)
                        put("dataBase64", android.util.Base64.encodeToString(slice, android.util.Base64.NO_WRAP))
                        put("offsetBytes", offsetBytes)
                        put("bytesRead", totalRead)
                        put("totalBytes", totalBytes)
                        put("isFinal", isFinal)
                        if (sha256Hex != null) put("sha256Hex", sha256Hex)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Failed reading snapshot chunk: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    /**
     * Lists files strictly inside `projects/<projectId>/builds/<snapshotId>/<scope>/`
     * with bounded pagination (`limit <= 500`, `offset >= 0`) and optional relative prefix filter.
     */
    @PluginMethod
    fun listBuildSnapshotFiles(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val scopeRaw = call.getString("scope")
        val scope = (scopeRaw?.trim()?.lowercase() ?: "staging").ifEmpty { "staging" }
        val prefix = (call.getString("prefix") ?: "").trim().replace('\\', '/').trimStart('/')
        val limit = (call.getInt("limit") ?: 200).coerceIn(1, 500)
        val offset = (call.getInt("offset") ?: 0).coerceAtLeast(0)

        if (prefix.split('/').any { it == ".." }) {
            call.reject("Invalid prefix filter.", "INVALID_INPUT")
            return
        }
        val resolved = resolveScopedSnapshotTarget(projectId, snapshotId, scope, "", allowRoot = true) ?: run {
            call.reject("Invalid scoped snapshot listing parameters.", "INVALID_INPUT")
            return
        }
        val scopeRoot = resolved.first

        ioExecutor.execute {
            try {
                if (!scopeRoot.exists() || !scopeRoot.isDirectory) {
                    call.resolve(
                        JSObject().apply {
                            put("scope", scope)
                            put("files", JSArray())
                            put("totalCount", 0)
                            put("offset", offset)
                            put("limit", limit)
                            put("hasMore", false)
                            put("evidenceType", "OBSERVED_DEVICE")
                        }
                    )
                    return@execute
                }
                val rootPrefix = scopeRoot.canonicalPath + File.separator
                val matches = ArrayList<Triple<String, Long, Long>>()
                scopeRoot.walkTopDown().forEach { f ->
                    if (!f.isFile) return@forEach
                    val canon = f.canonicalPath
                    if (!canon.startsWith(rootPrefix)) return@forEach
                    val rel = canon.removePrefix(rootPrefix).replace(File.separatorChar, '/')
                    if (prefix.isNotEmpty() && !rel.startsWith(prefix)) return@forEach
                    matches.add(Triple(rel, f.length(), f.lastModified()))
                }
                matches.sortBy { it.first }
                val totalCount = matches.size
                val pageEnd = minOf(totalCount, offset + limit)
                val filesArr = JSArray()
                if (offset < pageEnd) {
                    for (idx in offset until pageEnd) {
                        val (rel, size, mtime) = matches[idx]
                        filesArr.put(
                            JSObject().apply {
                                put("relativePath", rel)
                                put("byteSize", size)
                                put("lastModifiedMs", mtime)
                            }
                        )
                    }
                }
                call.resolve(
                    JSObject().apply {
                        put("scope", scope)
                        put("files", filesArr)
                        put("totalCount", totalCount)
                        put("offset", offset)
                        put("limit", limit)
                        put("hasMore", pageEnd < totalCount)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Failed listing snapshot files: ${err.javaClass.simpleName}", "STORAGE_UNAVAILABLE")
            }
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val root = File(context.filesDir, "rea_workspace")
            val exists = root.exists()
            val writable = if (exists) root.canWrite() else context.filesDir.canWrite()
            val supported = JSArray().apply {
                put("getStorageStatus")
                put("stageDocument")
                put("cancelStage")
                put("recoverWorkspaceJournal")
                put("listQuarantineEntries")
                put("deleteProjectScoped")
                put("sha256WorkspaceFile")
                put("exportWorkspaceFile")
                put("prepareBuildSnapshotDir")
                put("writeBuildSnapshotChunk")
                put("readBuildSnapshotChunk")
                put("listBuildSnapshotFiles")
                put("cleanupBuildSnapshot")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaWorkspace")
                    put("pluginVersion", "1.4.0")
                    put("contractVersion", 1)
                    put("state", if (writable) "READY" else "DEGRADED")
                    put(
                        "safeMessage",
                        if (writable) {
                            if (exists) "App-private workspace is readable and writable with atomic staging, chunked snapshot readback & journal recovery."
                            else "App-private files directory is writable (workspace initializes on first import)."
                        } else {
                            "App-private storage is not writable."
                        }
                    )
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("ReaWorkspace health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    override fun handleOnDestroy() {
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }
}
