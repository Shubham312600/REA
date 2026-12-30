package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.StatFs
import android.provider.Settings
import com.aistudio.apkinspector.vkmqtr.receivers.ReaPackageInstallerReceiver
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.zip.ZipFile

/**
 * User-confirmed Android PackageInstaller session plugin (single APK, split set, .apks/.xapk).
 * Security invariants:
 * - Never executes shell commands (no `pm install`).
 * - Accepts only canonical files inside app-private `rea_workspace` (and project-scoped when projectId provided).
 * - Rejects duplicate paths, path traversal, oversized/zip-bomb archives, and >64 splits.
 * - Verifies cross-split packageName, versionCode, and full sorted multi-signer SHA-256 sets before session creation.
 * - Optionally verifies staged file SHA-256 against caller-supplied expected digest before writing session.
 * - Distinguishes `SUBMITTED_PENDING_USER` from `CONFIRMED_INSTALLED` via PackageManager.
 */
@CapacitorPlugin(name = "ReaPackageInstaller")
class ReaPackageInstallerPlugin : Plugin() {

    private val ioExecutor = Executors.newSingleThreadExecutor()

    private data class SplitApkMeta(
        val relativePath: String,
        val file: File,
        val packageName: String,
        val versionCode: Long,
        val versionName: String?,
        val signingCertSha256s: List<String>,
        val hasMultipleSigners: Boolean,
    )

    private data class SplitCoherenceOutcome(
        val coherent: Boolean,
        val reasonCode: String,
        val safeMessage: String,
        val base: SplitApkMeta?,
        val splits: List<SplitApkMeta>,
    )

    private fun recordDiagnostic(
        operation: String,
        statusCode: String,
        reasonCode: String?,
        safeMessage: String,
        sessionId: Int? = null,
    ) {
        lastOperationDiagnostic = OperationDiagnosticRecord(
            operation = operation,
            statusCode = statusCode,
            reasonCode = reasonCode,
            safeMessage = safeMessage.take(200),
            sessionId = sessionId,
            timestampMs = System.currentTimeMillis(),
        )
    }

    override fun load() {
        super.load()
        activeInstance = WeakReference(this)
    }

    private fun isSafeId(value: String): Boolean =
        value.isNotEmpty() && SAFE_ID_RE.matches(value)

    private fun isSafeRelativeEntryPath(entryName: String): Boolean {
        if (entryName.isBlank() || entryName.startsWith("/") || entryName.contains("\\") || entryName.contains('\u0000')) {
            return false
        }
        val segments = entryName.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." }) return false
        return true
    }

    private fun resolveWorkspaceFile(
        relativePath: String,
        projectId: String?,
        allowedExtensions: Set<String>,
    ): File? {
        if (!isSafeRelativeEntryPath(relativePath)) return null
        val segments = relativePath.split('/')
        if (!projectId.isNullOrBlank()) {
            if (!isSafeId(projectId)) return null
            if (segments.size < 3 || segments[0] != "projects" || segments[1] != projectId) return null
        }
        val root = File(context.filesDir, "rea_workspace").canonicalFile
        val target = File(root, segments.joinToString(File.separator)).canonicalFile
        if (!target.path.startsWith(root.path + File.separator)) return null
        if (!target.exists() || !target.isFile) return null
        val ext = target.extension.lowercase()
        if (!allowedExtensions.contains(ext)) return null
        return target
    }

    private fun resolveWorkspaceApk(relativePath: String, projectId: String?): File? =
        resolveWorkspaceFile(relativePath, projectId, setOf("apk"))

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun extractAllCertSha256s(info: PackageInfo): Pair<List<String>, Boolean> {
        val md = MessageDigest.getInstance("SHA-256")
        val rawCerts: List<ByteArray>
        val hasMultipleSigners: Boolean
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo ?: return Pair(emptyList(), false)
            hasMultipleSigners = signingInfo.hasMultipleSigners()
            val sigs = if (hasMultipleSigners) {
                signingInfo.apkContentsSigners
            } else {
                signingInfo.signingCertificateHistory
            }
            rawCerts = sigs?.map { it.toByteArray() } ?: emptyList()
        } else {
            @Suppress("DEPRECATION")
            val sigs = info.signatures
            hasMultipleSigners = (sigs?.size ?: 0) > 1
            rawCerts = sigs?.map { it.toByteArray() } ?: emptyList()
        }
        val digests = rawCerts
            .map { bytes ->
                md.reset()
                md.digest(bytes).joinToString("") { "%02x".format(it) }
            }
            .distinct()
            .sorted()
        return Pair(digests, hasMultipleSigners)
    }

    private fun extractVersionCode(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }

    private fun inspectArchiveSplitSet(resolvedEntries: List<Pair<String, File>>): SplitCoherenceOutcome {
        if (resolvedEntries.isEmpty()) {
            return SplitCoherenceOutcome(
                coherent = false,
                reasonCode = "INVALID_INPUT",
                safeMessage = "No APK entries were provided for split coherence check.",
                base = null,
                splits = emptyList(),
            )
        }
        if (resolvedEntries.size > MAX_SPLIT_APK_COUNT) {
            return SplitCoherenceOutcome(
                coherent = false,
                reasonCode = "SPLIT_APK_MISMATCH",
                safeMessage = "Split count (${resolvedEntries.size}) exceeds safe maximum of $MAX_SPLIT_APK_COUNT.",
                base = null,
                splits = emptyList(),
            )
        }

        val pm = context.packageManager
        val sigFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNATURES
        }

        val metas = mutableListOf<SplitApkMeta>()
        for ((rel, file) in resolvedEntries) {
            val archiveInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageArchiveInfo(file.absolutePath, PackageManager.PackageInfoFlags.of(sigFlags.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageArchiveInfo(file.absolutePath, sigFlags)
            } ?: return SplitCoherenceOutcome(
                coherent = false,
                reasonCode = "INVALID_INPUT",
                safeMessage = "Unable to parse APK metadata for $rel.",
                base = null,
                splits = metas,
            )

            val pkgName = archiveInfo.packageName?.trim().orEmpty()
            if (!PACKAGE_NAME_RE.matches(pkgName)) {
                return SplitCoherenceOutcome(
                    coherent = false,
                    reasonCode = "INVALID_PACKAGE_NAME",
                    safeMessage = "Invalid package name declared in $rel.",
                    base = null,
                    splits = metas,
                )
            }
            val (digests, multi) = extractAllCertSha256s(archiveInfo)
            metas.add(
                SplitApkMeta(
                    relativePath = rel,
                    file = file,
                    packageName = pkgName,
                    versionCode = extractVersionCode(archiveInfo),
                    versionName = archiveInfo.versionName,
                    signingCertSha256s = digests,
                    hasMultipleSigners = multi,
                ),
            )
        }

        val base = metas.first()
        for (meta in metas.drop(1)) {
            if (meta.packageName != base.packageName) {
                return SplitCoherenceOutcome(
                    coherent = false,
                    reasonCode = "SPLIT_APK_MISMATCH",
                    safeMessage = "Split APKs declare conflicting package names (${base.packageName} vs ${meta.packageName}).",
                    base = base,
                    splits = metas,
                )
            }
            if (meta.versionCode != base.versionCode) {
                return SplitCoherenceOutcome(
                    coherent = false,
                    reasonCode = "SPLIT_APK_MISMATCH",
                    safeMessage = "Split APKs declare conflicting version codes (${base.versionCode} vs ${meta.versionCode}).",
                    base = base,
                    splits = metas,
                )
            }
            if (meta.signingCertSha256s != base.signingCertSha256s) {
                return SplitCoherenceOutcome(
                    coherent = false,
                    reasonCode = "SPLIT_APK_MISMATCH",
                    safeMessage = "Split APKs have mismatched signing certificate sets.",
                    base = base,
                    splits = metas,
                )
            }
        }

        return SplitCoherenceOutcome(
            coherent = true,
            reasonCode = "OK",
            safeMessage = if (metas.size == 1) {
                "Single APK metadata and signer digest verified."
            } else {
                "All ${metas.size} splits share matching package, versionCode, and signing certificate set."
            },
            base = base,
            splits = metas,
        )
    }

    @PluginMethod
    fun checkInstallPermission(call: PluginCall) {
        val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
        call.resolve(
            JSObject().apply {
                put("canRequestPackageInstalls", allowed)
                put("requiresSettingsIntent", !allowed)
            },
        )
    }

    @PluginMethod
    fun openUnknownSourcesSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }
        call.resolve(JSObject().apply { put("opened", true) })
    }

    @PluginMethod
    fun stageSafeSplitArchive(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim().orEmpty()
        val archiveRel = call.getString("archiveRelativePath")?.trim().orEmpty()
        if (!isSafeId(projectId)) {
            call.reject("A valid projectId is required for split archive staging.", "INVALID_INPUT")
            return
        }
        val archiveFile = resolveWorkspaceFile(archiveRel, projectId, ALLOWED_ARCHIVE_EXTENSIONS)
        if (archiveFile == null) {
            call.reject("Archive path is invalid, out-of-scope, missing, or unsupported.", "INVALID_INPUT")
            return
        }

        ioExecutor.execute {
            val stem = archiveFile.nameWithoutExtension.replace(Regex("[^A-Za-z0-9._-]"), "_").take(64).ifEmpty { "bundle" }
            val workspaceRoot = File(context.filesDir, "rea_workspace").canonicalFile
            val stageDir = File(workspaceRoot, "projects${File.separator}$projectId${File.separator}splits${File.separator}$stem").canonicalFile
            if (!stageDir.path.startsWith(workspaceRoot.path + File.separator)) {
                call.reject("Computed staging directory escaped app-private workspace.", "INVALID_INPUT")
                return@execute
            }

            try {
                if (stageDir.exists()) stageDir.deleteRecursively()
                stageDir.mkdirs()

                val stagedEntries = mutableListOf<Pair<String, File>>()
                val seenNames = HashSet<String>()
                var entryCount = 0
                var totalBytes = 0L

                ZipFile(archiveFile).use { zip ->
                    val entries = zip.entries()
                    while (entries.hasMoreElements()) {
                        val entry = entries.nextElement()
                        entryCount += 1
                        if (entryCount > MAX_ARCHIVE_ENTRY_COUNT) {
                            throw IllegalArgumentException("Archive exceeds safe entry count limit ($MAX_ARCHIVE_ENTRY_COUNT).")
                        }
                        if (entry.isDirectory) continue
                        val name = entry.name
                        if (!isSafeRelativeEntryPath(name)) {
                            throw IllegalArgumentException("Rejected unsafe archive entry path.")
                        }
                        val lower = name.lowercase()
                        if (!seenNames.add(lower)) {
                            throw IllegalArgumentException("Rejected duplicate archive entry name.")
                        }
                        if (!lower.endsWith(".apk")) {
                            continue
                        }
                        if (stagedEntries.size >= MAX_SPLIT_APK_COUNT) {
                            throw IllegalArgumentException("Split APK count exceeds safe maximum ($MAX_SPLIT_APK_COUNT).")
                        }

                        val safeFlatName = name.substringAfterLast('/')
                        val outFile = File(stageDir, safeFlatName).canonicalFile
                        if (!outFile.path.startsWith(stageDir.path + File.separator) || outFile.exists()) {
                            throw IllegalArgumentException("Rejected colliding or escaping APK output path.")
                        }

                        val compressed = entry.compressedSize.coerceAtLeast(1L)
                        var entryBytes = 0L
                        val buffer = ByteArray(64 * 1024)
                        zip.getInputStream(entry).use { input ->
                            FileOutputStream(outFile).use { output ->
                                while (true) {
                                    val read = input.read(buffer)
                                    if (read <= 0) break
                                    entryBytes += read
                                    totalBytes += read
                                    if (entryBytes > MAX_SINGLE_SPLIT_BYTES || totalBytes > MAX_TOTAL_ARCHIVE_BYTES) {
                                        throw IllegalArgumentException("Archive exceeds safe extracted size limit.")
                                    }
                                    if (entry.compressedSize > 0 && entryBytes > compressed * MAX_EXPANSION_RATIO) {
                                        throw IllegalArgumentException("Archive entry exceeded safe expansion ratio.")
                                    }
                                    output.write(buffer, 0, read)
                                }
                            }
                        }
                        val relPath = "projects/$projectId/splits/$stem/$safeFlatName"
                        stagedEntries.add(relPath to outFile)
                    }
                }

                if (stagedEntries.isEmpty()) {
                    stageDir.deleteRecursively()
                    call.reject("Archive contains no extractable APK splits.", "SPLIT_FORMAT_UNSUPPORTED")
                    return@execute
                }

                val coherence = inspectArchiveSplitSet(stagedEntries)
                if (!coherence.coherent) {
                    stageDir.deleteRecursively()
                    call.reject(coherence.safeMessage, coherence.reasonCode)
                    return@execute
                }

                val arr = JSArray().apply {
                    stagedEntries.forEach { (rel, _) -> put(rel) }
                }
                val signers = JSArray().apply {
                    coherence.base?.signingCertSha256s?.forEach { put(it) }
                }
                call.resolve(
                    JSObject().apply {
                        put("stagedRelativePaths", arr)
                        put("splitCount", stagedEntries.size)
                        put("totalBytes", totalBytes)
                        put("packageName", coherence.base?.packageName ?: JSObject.NULL)
                        put("versionCode", coherence.base?.versionCode ?: JSObject.NULL)
                        put("versionName", coherence.base?.versionName ?: JSObject.NULL)
                        put("signingCertSha256", coherence.base?.signingCertSha256s?.firstOrNull() ?: JSObject.NULL)
                        put("signingCertSha256s", signers)
                        put("hasMultipleSigners", coherence.base?.hasMultipleSigners ?: false)
                        put("coherent", true)
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
            } catch (err: Exception) {
                stageDir.deleteRecursively()
                call.reject("Split archive staging failed: ${err.message ?: err.javaClass.simpleName}", "INVALID_INPUT")
            }
        }
    }

    @PluginMethod
    fun inspectSplitSetCoherence(call: PluginCall) {
        val pathsArr = call.getArray("apkRelativePaths")
        if (pathsArr == null || pathsArr.length() == 0) {
            call.reject("Provide at least one workspace APK path.", "INVALID_INPUT")
            return
        }
        if (pathsArr.length() > MAX_SPLIT_APK_COUNT) {
            call.reject("Split count exceeds safe maximum of $MAX_SPLIT_APK_COUNT.", "SPLIT_APK_MISMATCH")
            return
        }
        val projectId = call.getString("projectId")?.trim()?.takeIf { it.isNotEmpty() }
        val resolvedEntries = mutableListOf<Pair<String, File>>()
        val seenRel = HashSet<String>()
        val seenCanon = HashSet<String>()

        for (i in 0 until pathsArr.length()) {
            val rel = pathsArr.optString(i, "")
            if (!seenRel.add(rel.lowercase())) {
                call.reject("Duplicate split APK relative path at index $i.", "INVALID_INPUT")
                return
            }
            val resolved = resolveWorkspaceApk(rel, projectId) ?: run {
                call.reject("Rejected invalid, out-of-scope, or missing APK path at index $i.", "INVALID_INPUT")
                return
            }
            if (!seenCanon.add(resolved.path)) {
                call.reject("Duplicate canonical APK file at index $i.", "INVALID_INPUT")
                return
            }
            resolvedEntries.add(rel to resolved)
        }

        ioExecutor.execute {
            val outcome = inspectArchiveSplitSet(resolvedEntries)
            val splitsJson = JSArray()
            for (meta in outcome.splits) {
                val sArr = JSArray().apply { meta.signingCertSha256s.forEach { put(it) } }
                splitsJson.put(
                    JSObject().apply {
                        put("relativePath", meta.relativePath)
                        put("packageName", meta.packageName)
                        put("versionCode", meta.versionCode)
                        put("versionName", meta.versionName ?: JSObject.NULL)
                        put("signingCertSha256s", sArr)
                        put("hasMultipleSigners", meta.hasMultipleSigners)
                    },
                )
            }
            val baseSigners = JSArray().apply {
                outcome.base?.signingCertSha256s?.forEach { put(it) }
            }
            call.resolve(
                JSObject().apply {
                    put("coherent", outcome.coherent)
                    put("reasonCode", outcome.reasonCode)
                    put("safeMessage", outcome.safeMessage)
                    put("splitCount", resolvedEntries.size)
                    put("packageName", outcome.base?.packageName ?: JSObject.NULL)
                    put("versionCode", outcome.base?.versionCode ?: JSObject.NULL)
                    put("signingCertSha256", outcome.base?.signingCertSha256s?.firstOrNull() ?: JSObject.NULL)
                    put("signingCertSha256s", baseSigners)
                    put("hasMultipleSigners", outcome.base?.hasMultipleSigners ?: false)
                    put("splits", splitsJson)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        }
    }

    @PluginMethod
    fun commitWorkspaceInstallSession(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            call.reject("Unknown-sources install permission is not granted.", "PERMISSION_DENIED")
            return
        }

        val pathsArr = call.getArray("apkRelativePaths")
        if (pathsArr == null || pathsArr.length() == 0) {
            call.reject("Provide at least one validated workspace APK path.", "INVALID_INPUT")
            return
        }
        if (pathsArr.length() > MAX_SPLIT_APK_COUNT) {
            call.reject("Split count (${pathsArr.length()}) exceeds safe maximum of $MAX_SPLIT_APK_COUNT.", "SPLIT_APK_MISMATCH")
            return
        }

        val projectId = call.getString("projectId")?.trim()?.takeIf { it.isNotEmpty() }
        val expectedShaMap = call.getObject("expectedSha256s")

        val resolvedEntries = mutableListOf<Pair<String, File>>()
        val seenRel = HashSet<String>()
        val seenCanon = HashSet<String>()
        for (i in 0 until pathsArr.length()) {
            val rel = pathsArr.optString(i, "")
            if (!seenRel.add(rel.lowercase())) {
                call.reject("Rejected duplicate split APK path at index $i.", "INVALID_INPUT")
                return
            }
            val resolved = resolveWorkspaceApk(rel, projectId) ?: run {
                call.reject("Rejected invalid, out-of-scope, or missing APK path at index $i.", "INVALID_INPUT")
                return
            }
            if (!seenCanon.add(resolved.path)) {
                call.reject("Rejected duplicate canonical APK file at index $i.", "INVALID_INPUT")
                return
            }
            resolvedEntries.add(rel to resolved)
        }

        ioExecutor.execute {
            val installer = context.packageManager.packageInstaller
            var sessionId = -1
            try {
                // Re-verify expected SHA-256 digests before creating an OS install session.
                for ((rel, file) in resolvedEntries) {
                    val expected = expectedShaMap?.optString(rel, "")?.trim()?.lowercase()
                    if (!expected.isNullOrEmpty()) {
                        val actual = computeFileSha256(file)
                        if (actual != expected) {
                            call.reject(
                                "Staged APK digest mismatch before install session creation.",
                                "INTEGRITY_MISMATCH",
                            )
                            return@execute
                        }
                    }
                }

                // Enforce cross-split package, versionCode, and full multi-signer coherence before OS install.
                val coherence = inspectArchiveSplitSet(resolvedEntries)
                if (!coherence.coherent || coherence.base == null) {
                    recordDiagnostic(
                        operation = "commitWorkspaceInstallSession",
                        statusCode = "REJECTED",
                        reasonCode = coherence.reasonCode,
                        safeMessage = coherence.safeMessage,
                    )
                    call.reject(coherence.safeMessage, coherence.reasonCode)
                    return@execute
                }

                val totalSize = resolvedEntries.sumOf { it.second.length() }
                if (totalSize <= 0L) {
                    call.reject("Staged APK payload is empty.", "INVALID_INPUT")
                    return@execute
                }

                val availBytes = StatFs(context.filesDir.absolutePath).availableBytes
                if (availBytes < totalSize + MIN_INSTALL_RESERVE_BYTES) {
                    call.reject(
                        "Insufficient internal storage for PackageInstaller session.",
                        "INSUFFICIENT_STORAGE",
                    )
                    return@execute
                }

                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                params.setSize(totalSize)
                params.setAppPackageName(coherence.base.packageName)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
                }

                sessionId = installer.createSession(params)
                installer.openSession(sessionId).use { session ->
                    val buffer = ByteArray(64 * 1024)
                    resolvedEntries.forEachIndexed { idx, (_, file) ->
                        val splitName = if (idx == 0) "base.apk" else "split_${idx}.apk"
                        session.openWrite(splitName, 0, file.length()).use { out ->
                            FileInputStream(file).use { input ->
                                while (true) {
                                    val read = input.read(buffer)
                                    if (read <= 0) break
                                    out.write(buffer, 0, read)
                                }
                            }
                            session.fsync(out)
                        }
                    }

                    val callbackIntent = Intent("${context.packageName}.REA_INSTALL_STATUS").apply {
                        setPackage(context.packageName)
                        setClass(context, ReaPackageInstallerReceiver::class.java)
                    }
                    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                    } else {
                        PendingIntent.FLAG_UPDATE_CURRENT
                    }
                    val pending = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags)
                    session.commit(pending.intentSender)
                }

                val signers = JSArray().apply {
                    coherence.base.signingCertSha256s.forEach { put(it) }
                }
                recordDiagnostic(
                    operation = "commitWorkspaceInstallSession",
                    statusCode = "SUBMITTED_PENDING_USER",
                    reasonCode = null,
                    safeMessage = "Session committed to Android PackageInstaller awaiting user confirmation.",
                    sessionId = sessionId,
                )
                call.resolve(
                    JSObject().apply {
                        put("sessionId", sessionId)
                        put("status", "SUBMITTED_PENDING_USER")
                        put("splitCount", resolvedEntries.size)
                        put("packageName", coherence.base.packageName)
                        put("versionCode", coherence.base.versionCode)
                        put("signingCertSha256", coherence.base.signingCertSha256s.firstOrNull() ?: JSObject.NULL)
                        put("signingCertSha256s", signers)
                        put("confirmedInstalled", false)
                        put("note", "Session committed to Android PackageInstaller. Confirm installation via PackageManager after user approval.")
                    },
                )
            } catch (err: Exception) {
                if (sessionId >= 0) {
                    try { installer.abandonSession(sessionId) } catch (_: Exception) {}
                }
                recordDiagnostic(
                    operation = "commitWorkspaceInstallSession",
                    statusCode = "FAILED",
                    reasonCode = "INSTALL_FAILURE",
                    safeMessage = "PackageInstaller session failed: ${err.javaClass.simpleName}",
                    sessionId = if (sessionId >= 0) sessionId else null,
                )
                call.reject("PackageInstaller session failed: ${err.javaClass.simpleName}", "INSTALL_FAILURE")
            }
        }
    }

    @PluginMethod
    fun getInstallSessionStatus(call: PluginCall) {
        val sessionId = call.getInt("sessionId") ?: -1
        if (sessionId < 0) {
            call.reject("Provide a valid sessionId.", "INVALID_INPUT")
            return
        }
        val prefs = context.getSharedPreferences(ReaPackageInstallerReceiver.PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString("session_$sessionId", null)
        val hasIntent = pendingConfirmIntents.containsKey(sessionId)
        val activeInfo = try {
            context.packageManager.packageInstaller.getSessionInfo(sessionId)
        } catch (_: Exception) {
            null
        }

        if (raw == null) {
            call.resolve(
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("found", activeInfo != null)
                    put("statusCode", if (activeInfo != null) "PENDING_USER_ACTION" else "UNKNOWN")
                    put("isActive", activeInfo != null)
                    put("progress", activeInfo?.progress ?: 0f)
                    put("hasPendingConfirmationIntent", hasIntent)
                },
            )
            return
        }

        val obj = JSONObject(raw)
        call.resolve(
            JSObject().apply {
                put("sessionId", sessionId)
                put("found", true)
                put("statusCode", obj.optString("statusCode", "UNKNOWN"))
                if (obj.has("message")) put("message", obj.optString("message"))
                put("isActive", activeInfo != null)
                put("progress", activeInfo?.progress ?: 0f)
                put("hasPendingConfirmationIntent", hasIntent || obj.optBoolean("hasPendingConfirmationIntent", false))
                put("updatedAtMs", obj.optLong("updatedAtMs", 0L))
            },
        )
    }

    @PluginMethod
    fun launchPendingConfirmation(call: PluginCall) {
        val sessionId = call.getInt("sessionId") ?: -1
        if (sessionId < 0) {
            call.reject("Provide a valid sessionId.", "INVALID_INPUT")
            return
        }
        val confirmIntent = pendingConfirmIntents[sessionId]
        if (confirmIntent == null) {
            call.resolve(
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("launched", false)
                    put("reason", "Confirmation intent is no longer cached in memory.")
                },
            )
            return
        }
        try {
            val hostActivity = activity
            if (hostActivity != null && !hostActivity.isFinishing) {
                hostActivity.startActivity(confirmIntent)
            } else {
                confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(confirmIntent)
            }
            call.resolve(
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("launched", true)
                },
            )
        } catch (err: Exception) {
            call.reject("Unable to launch Android confirmation dialog: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        }
    }

    @PluginMethod
    fun abandonInstallSession(call: PluginCall) {
        val sessionId = call.getInt("sessionId") ?: -1
        if (sessionId < 0) {
            call.reject("Provide a valid sessionId.", "INVALID_INPUT")
            return
        }
        clearPendingConfirmationIntent(sessionId)
        try {
            context.packageManager.packageInstaller.abandonSession(sessionId)
            call.resolve(JSObject().apply { put("sessionId", sessionId); put("abandoned", true) })
        } catch (_: SecurityException) {
            call.reject("Session cannot be abandoned (already committed or not owned).", "PERMISSION_DENIED")
        } catch (err: Exception) {
            call.resolve(JSObject().apply { put("sessionId", sessionId); put("abandoned", false); put("note", err.javaClass.simpleName) })
        }
    }

    @PluginMethod
    fun listActiveSessions(call: PluginCall) {
        val sessions = JSArray()
        try {
            for (info in context.packageManager.packageInstaller.mySessions) {
                sessions.put(
                    JSObject().apply {
                        put("sessionId", info.sessionId)
                        put("appPackageName", info.appPackageName ?: "")
                        put("progress", info.progress)
                        put("active", info.isActive)
                        put("hasPendingConfirmationIntent", pendingConfirmIntents.containsKey(info.sessionId))
                    },
                )
            }
        } catch (_: Exception) {
            // Return empty list truthfully if PackageInstaller query is restricted.
        }
        call.resolve(JSObject().apply { put("sessions", sessions) })
    }

    @PluginMethod
    fun verifyInstalledPackage(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim() ?: ""
        if (!PACKAGE_NAME_RE.matches(packageName)) {
            call.reject("Invalid Android package name.", "INVALID_INPUT")
            return
        }
        try {
            val pm = context.packageManager
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageManager.GET_SIGNING_CERTIFICATES
            } else {
                @Suppress("DEPRECATION")
                PackageManager.GET_SIGNATURES
            }
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, flags)
            }
            val versionCode = extractVersionCode(info)
            val (certSha256s, hasMultipleSigners) = extractAllCertSha256s(info)
            val certArray = JSArray().apply { certSha256s.forEach { put(it) } }

            call.resolve(
                JSObject().apply {
                    put("installed", true)
                    put("packageName", info.packageName)
                    put("versionName", info.versionName ?: "unknown")
                    put("versionCode", versionCode)
                    put("signingCertSha256", certSha256s.firstOrNull() ?: JSObject.NULL)
                    put("signingCertSha256s", certArray)
                    put("hasMultipleSigners", hasMultipleSigners)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (_: PackageManager.NameNotFoundException) {
            call.resolve(
                JSObject().apply {
                    put("installed", false)
                    put("packageName", packageName)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        }
    }

    @PluginMethod
    fun launchInstalledPackage(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim() ?: ""
        if (!PACKAGE_NAME_RE.matches(packageName)) {
            recordDiagnostic("launchInstalledPackage", "REJECTED", "INVALID_INPUT", "Invalid Android package name.")
            call.reject("Invalid Android package name.", "INVALID_INPUT")
            return
        }
        val requestedActivity = call.getString("activityName")?.trim()?.takeIf { it.isNotEmpty() }
        if (requestedActivity != null && !Regex("^\\.?[A-Za-z][A-Za-z0-9_.$]*$").matches(requestedActivity)) {
            recordDiagnostic("launchInstalledPackage", "REJECTED", "INVALID_INPUT", "Invalid optional activity name.")
            call.reject("Invalid optional activity name.", "INVALID_INPUT")
            return
        }
        try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
            if (info.applicationInfo?.enabled == false) {
                recordDiagnostic("launchInstalledPackage", "BLOCKED", "APP_DISABLED", "Package is installed but disabled.")
                call.resolve(
                    JSObject().apply {
                        put("launched", false)
                        put("packageName", packageName)
                        put("reasonCode", "APP_DISABLED")
                        put("note", "Package is installed but currently disabled by the user or device policy.")
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
                return
            }

            val launchIntent: Intent = if (requestedActivity != null) {
                val fqClass = if (requestedActivity.startsWith(".")) {
                    packageName + requestedActivity
                } else {
                    requestedActivity
                }
                val targetComponent = android.content.ComponentName(packageName, fqClass)
                val activityInfo = try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        pm.getActivityInfo(targetComponent, PackageManager.ComponentInfoFlags.of(0))
                    } else {
                        @Suppress("DEPRECATION")
                        pm.getActivityInfo(targetComponent, 0)
                    }
                } catch (_: PackageManager.NameNotFoundException) {
                    recordDiagnostic("launchInstalledPackage", "BLOCKED", "ACTIVITY_NOT_FOUND", "Requested activity was not found in target package.")
                    call.resolve(
                        JSObject().apply {
                            put("launched", false)
                            put("packageName", packageName)
                            put("reasonCode", "ACTIVITY_NOT_FOUND")
                            put("note", "Requested activity does not exist in this installed package.")
                            put("evidenceType", "OBSERVED_DEVICE")
                        },
                    )
                    return
                }
                if (!activityInfo.exported || !activityInfo.enabled) {
                    recordDiagnostic("launchInstalledPackage", "BLOCKED", "ACTIVITY_NOT_EXPORTED", "Requested activity is not exported or is disabled.")
                    call.resolve(
                        JSObject().apply {
                            put("launched", false)
                            put("packageName", packageName)
                            put("reasonCode", "ACTIVITY_NOT_EXPORTED")
                            put("note", "Only exported, enabled activities may be launched directly.")
                            put("evidenceType", "OBSERVED_DEVICE")
                        },
                    )
                    return
                }
                Intent(Intent.ACTION_MAIN).apply {
                    setClassName(packageName, fqClass)
                }
            } else {
                // Strictly resolve explicit launcher intent via PackageManager; never accept arbitrary extras from JS.
                val resolved = pm.getLaunchIntentForPackage(packageName)
                if (resolved == null) {
                    recordDiagnostic("launchInstalledPackage", "BLOCKED", "NO_LAUNCHER_ACTIVITY", "Package declares no launchable main activity.")
                    call.resolve(
                        JSObject().apply {
                            put("launched", false)
                            put("packageName", packageName)
                            put("reasonCode", "NO_LAUNCHER_ACTIVITY")
                            put("note", "Package is installed but declares no launchable main activity.")
                            put("evidenceType", "OBSERVED_DEVICE")
                        },
                    )
                    return
                }
                resolved
            }

            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val componentName = launchIntent.component?.flattenToShortString()
            val hostActivity = activity
            if (hostActivity != null && !hostActivity.isFinishing) {
                hostActivity.startActivity(launchIntent)
            } else {
                context.startActivity(launchIntent)
            }
            recordDiagnostic("launchInstalledPackage", "LAUNCH_REQUESTED", null, "Launch intent dispatched via PackageManager.")
            call.resolve(
                JSObject().apply {
                    put("launched", true)
                    put("packageName", packageName)
                    put("componentName", componentName ?: JSObject.NULL)
                    put("evidenceType", "OBSERVED_DEVICE")
                    put("note", "Launch requested via PackageManager; does not prove app rendered correctly.")
                },
            )
        } catch (_: PackageManager.NameNotFoundException) {
            recordDiagnostic("launchInstalledPackage", "BLOCKED", "PACKAGE_NOT_FOUND", "Package not installed or hidden by visibility rules.")
            call.resolve(
                JSObject().apply {
                    put("launched", false)
                    put("packageName", packageName)
                    put("reasonCode", "PACKAGE_NOT_FOUND")
                    put("note", "Package is not installed or is hidden by Android package visibility rules.")
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: SecurityException) {
            recordDiagnostic("launchInstalledPackage", "FAILED", "PERMISSION_DENIED", "Android denied launching package: ${err.javaClass.simpleName}")
            call.reject("Android denied launching this package: ${err.javaClass.simpleName}", "PERMISSION_DENIED")
        } catch (err: android.content.ActivityNotFoundException) {
            recordDiagnostic("launchInstalledPackage", "FAILED", "LAUNCH_FAILED", "Activity not found during launch.")
            call.reject("Launcher activity could not be opened: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        } catch (err: Exception) {
            recordDiagnostic("launchInstalledPackage", "FAILED", "LAUNCH_FAILED", "Launch failed: ${err.javaClass.simpleName}")
            call.reject("Unable to launch verified package: ${err.javaClass.simpleName}", "LAUNCH_FAILED")
        }
    }

    /**
     * Pre-flight verification for a rebuilt APK or split set before prompting PackageInstaller.
     * Strictly read-only: never opens an install session, never auto-installs, and rejects any
     * candidate lacking `verificationInstallable == true` or matching SHA-256 digests.
     */
    @PluginMethod
    fun prepareVerifiedBuildInstall(call: PluginCall) {
        val verificationInstallable = call.getBoolean("verificationInstallable") ?: false
        if (!verificationInstallable) {
            recordDiagnostic(
                operation = "prepareVerifiedBuildInstall",
                statusCode = "REJECTED",
                reasonCode = "UNVERIFIED_BUILD_REJECTED",
                safeMessage = "Refused to prepare install for an unsigned or unverified build candidate.",
            )
            call.reject(
                "Unsigned or unverified builds cannot be prepared for installation.",
                "UNVERIFIED_BUILD_REJECTED",
            )
            return
        }

        val projectId = call.getString("projectId")?.trim().orEmpty()
        if (!isSafeId(projectId)) {
            call.reject("A valid projectId is required for verified build install pre-flight.", "INVALID_INPUT")
            return
        }
        val pathsArr = call.getArray("apkRelativePaths")
        if (pathsArr == null || pathsArr.length() == 0) {
            call.reject("Provide at least one staged APK relative path.", "INVALID_INPUT")
            return
        }
        if (pathsArr.length() > MAX_SPLIT_APK_COUNT) {
            call.reject("Split count (${pathsArr.length()}) exceeds safe maximum of $MAX_SPLIT_APK_COUNT.", "SPLIT_APK_MISMATCH")
            return
        }

        val expectedShaMap = call.getObject("expectedSha256s")
        val baselineCert = call.getString("baselineCertSha256")?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val buildId = call.getString("buildId")?.trim()?.takeIf { isSafeId(it) }

        val resolvedEntries = mutableListOf<Pair<String, File>>()
        val seenRel = HashSet<String>()
        val seenCanon = HashSet<String>()
        for (i in 0 until pathsArr.length()) {
            val rel = pathsArr.optString(i, "")
            if (!seenRel.add(rel.lowercase())) {
                call.reject("Duplicate APK relative path at index $i.", "INVALID_INPUT")
                return
            }
            val resolved = resolveWorkspaceApk(rel, projectId) ?: run {
                call.reject("Rejected invalid, out-of-scope, or missing APK path at index $i.", "INVALID_INPUT")
                return
            }
            if (!seenCanon.add(resolved.path)) {
                call.reject("Duplicate canonical APK file at index $i.", "INVALID_INPUT")
                return
            }
            resolvedEntries.add(rel to resolved)
        }

        ioExecutor.execute {
            try {
                for ((rel, file) in resolvedEntries) {
                    val expected = expectedShaMap?.optString(rel, "")?.trim()?.lowercase()
                    if (expected.isNullOrEmpty() || !SHA256_HEX_RE.matches(expected)) {
                        call.reject(
                            "A valid 64-character expectedSha256 digest is required for $rel.",
                            "INTEGRITY_MISMATCH",
                        )
                        return@execute
                    }
                    val actual = computeFileSha256(file)
                    if (actual != expected) {
                        recordDiagnostic(
                            operation = "prepareVerifiedBuildInstall",
                            statusCode = "REJECTED",
                            reasonCode = "INTEGRITY_MISMATCH",
                            safeMessage = "Staged APK digest mismatch during verified build pre-flight.",
                        )
                        call.reject(
                            "Staged APK digest mismatch before install prompt.",
                            "INTEGRITY_MISMATCH",
                        )
                        return@execute
                    }
                }

                val coherence = inspectArchiveSplitSet(resolvedEntries)
                if (!coherence.coherent || coherence.base == null) {
                    recordDiagnostic(
                        operation = "prepareVerifiedBuildInstall",
                        statusCode = "REJECTED",
                        reasonCode = coherence.reasonCode,
                        safeMessage = coherence.safeMessage,
                    )
                    call.reject(coherence.safeMessage, coherence.reasonCode)
                    return@execute
                }

                val totalBytes = resolvedEntries.sumOf { it.second.length() }
                val availBytes = StatFs(context.filesDir.absolutePath).availableBytes
                val storageOk = totalBytes > 0L && availBytes >= (totalBytes + MIN_INSTALL_RESERVE_BYTES)
                val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.packageManager.canRequestPackageInstalls()
                } else {
                    true
                }

                var installedVersionCode: Long? = null
                var installedSigners: List<String> = emptyList()
                try {
                    val pm = context.packageManager
                    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        PackageManager.GET_SIGNING_CERTIFICATES
                    } else {
                        @Suppress("DEPRECATION")
                        PackageManager.GET_SIGNATURES
                    }
                    val installedInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        pm.getPackageInfo(coherence.base.packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
                    } else {
                        @Suppress("DEPRECATION")
                        pm.getPackageInfo(coherence.base.packageName, flags)
                    }
                    installedVersionCode = extractVersionCode(installedInfo)
                    installedSigners = extractAllCertSha256s(installedInfo).first
                } catch (_: PackageManager.NameNotFoundException) {
                    // Package is not currently installed; clean fresh install candidate.
                }

                val candidatePrimaryCert = coherence.base.signingCertSha256s.firstOrNull()
                val installedPrimaryCert = installedSigners.firstOrNull()
                val signerMismatch =
                    (installedSigners.isNotEmpty() && installedSigners != coherence.base.signingCertSha256s) ||
                        (baselineCert != null && candidatePrimaryCert != null && baselineCert != candidatePrimaryCert)
                val downgradeDetected =
                    installedVersionCode != null && coherence.base.versionCode < installedVersionCode
                val requiresUninstallFirst = signerMismatch || downgradeDetected
                val ready = storageOk && canInstall

                val signersArr = JSArray().apply {
                    coherence.base.signingCertSha256s.forEach { put(it) }
                }
                val installedSignersArr = JSArray().apply {
                    installedSigners.forEach { put(it) }
                }

                recordDiagnostic(
                    operation = "prepareVerifiedBuildInstall",
                    statusCode = if (ready) "READY_FOR_USER_PROMPT" else "BLOCKED",
                    reasonCode = when {
                        !canInstall -> "UNKNOWN_SOURCES_PERMISSION_REQUIRED"
                        !storageOk -> "INSUFFICIENT_STORAGE"
                        else -> null
                    },
                    safeMessage = if (ready) {
                        "Verified build passed pre-flight checks; awaiting explicit user install confirmation."
                    } else {
                        "Verified build pre-flight found missing install permission or insufficient storage."
                    },
                )

                call.resolve(
                    JSObject().apply {
                        put("readyToPromptInstall", ready)
                        put("buildId", buildId ?: JSObject.NULL)
                        put("packageName", coherence.base.packageName)
                        put("candidateVersionCode", coherence.base.versionCode)
                        put("installedVersionCode", installedVersionCode ?: JSObject.NULL)
                        put("candidateSignerCertSha256", candidatePrimaryCert ?: JSObject.NULL)
                        put("candidateSignerCertSha256s", signersArr)
                        put("installedSignerCertSha256", installedPrimaryCert ?: JSObject.NULL)
                        put("installedSignerCertSha256s", installedSignersArr)
                        put("splitCount", resolvedEntries.size)
                        put("totalBytes", totalBytes)
                        put("availableBytes", availBytes)
                        put("storageOk", storageOk)
                        put("canRequestPackageInstalls", canInstall)
                        put("signerMismatch", signerMismatch)
                        put("downgradeDetected", downgradeDetected)
                        put("requiresUninstallFirst", requiresUninstallFirst)
                        put("requiresUserConfirmation", true)
                        put("autoInstalled", false)
                        put("evidenceType", "OBSERVED_DEVICE")
                    },
                )
            } catch (err: Exception) {
                call.reject(
                    "Verified build install pre-flight failed: ${err.javaClass.simpleName}",
                    "PREFLIGHT_FAILED",
                )
            }
        }
    }

    @PluginMethod
    fun getCapabilities(call: PluginCall) {
        val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
        val installerAvailable = try {
            context.packageManager.packageInstaller != null
        } catch (_: Exception) {
            false
        }
        call.resolve(
            JSObject().apply {
                put("pluginId", "ReaPackageInstaller")
                put("pluginVersion", "1.6.0")
                put("contractVersion", 1)
                put("androidApiLevel", Build.VERSION.SDK_INT)
                put("packageInstallerAvailable", installerAvailable)
                put("canRequestPackageInstalls", canInstall)
                put("canInstallApk", installerAvailable && canInstall)
                put("canInstallSplitSet", installerAvailable && canInstall)
                put("canExtractSplitArchive", true)
                put("supportsMultiSignerVerification", true)
                put("maxSplitApkCount", MAX_SPLIT_APK_COUNT)
                put("canLaunchInstalledPackage", true)
                put("canObserveInstallStatus", installerAvailable)
                put("canCaptureScreen", false)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun getLastOperationDiagnostics(call: PluginCall) {
        val diag = lastOperationDiagnostic
        if (diag == null) {
            call.resolve(
                JSObject().apply {
                    put("hasDiagnostic", false)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
            return
        }
        call.resolve(
            JSObject().apply {
                put("hasDiagnostic", true)
                put("operation", diag.operation)
                put("statusCode", diag.statusCode)
                if (diag.reasonCode != null) put("reasonCode", diag.reasonCode)
                put("safeMessage", diag.safeMessage)
                if (diag.sessionId != null) put("sessionId", diag.sessionId)
                put("timestampMs", diag.timestampMs)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.packageManager.canRequestPackageInstalls()
            } else {
                true
            }
            val installerAvailable = try {
                context.packageManager.packageInstaller != null
            } catch (_: Exception) {
                false
            }
            val state = when {
                !installerAvailable -> "UNAVAILABLE"
                !canInstall -> "PERMISSION_REQUIRED"
                else -> "READY"
            }
            val supported = JSArray().apply {
                put("checkInstallPermission")
                put("openUnknownSourcesSettings")
                put("stageSafeSplitArchive")
                put("inspectSplitSetCoherence")
                put("commitWorkspaceInstallSession")
                put("getInstallSessionStatus")
                put("launchPendingConfirmation")
                put("abandonInstallSession")
                put("listActiveSessions")
                put("verifyInstalledPackage")
                put("launchInstalledPackage")
                put("prepareVerifiedBuildInstall")
                put("getCapabilities")
                put("getLastOperationDiagnostics")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaPackageInstaller")
                    put("pluginVersion", "1.6.0")
                    put("contractVersion", 1)
                    put("state", state)
                    if (!installerAvailable) {
                        put("reasonCode", "INSTALLER_UNAVAILABLE")
                    } else if (!canInstall) {
                        put("reasonCode", "UNKNOWN_SOURCES_PERMISSION_REQUIRED")
                    }
                    put(
                        "safeMessage",
                        when (state) {
                            "READY" -> "Android PackageInstaller is available and install permission is granted."
                            "PERMISSION_REQUIRED" -> "Unknown-sources install permission must be granted in Android settings before installing APKs."
                            else -> "Android PackageInstaller service is unavailable on this device."
                        },
                    )
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                },
            )
        } catch (err: Exception) {
            call.reject("ReaPackageInstaller health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    override fun handleOnDestroy() {
        if (activeInstance?.get() === this) {
            activeInstance = null
        }
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    private fun emitStatusEvent(
        sessionId: Int,
        statusCode: String,
        message: String?,
        hasPendingConfirmationIntent: Boolean,
        updatedAtMs: Long,
    ) {
        val data = JSObject().apply {
            put("sessionId", sessionId)
            put("statusCode", statusCode)
            if (!message.isNullOrBlank()) put("message", message)
            put("hasPendingConfirmationIntent", hasPendingConfirmationIntent)
            put("updatedAtMs", updatedAtMs)
        }
        notifyListeners("installStatus", data)
    }

    companion object {
        private val PACKAGE_NAME_RE = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
        private val SAFE_ID_RE = Regex("^[A-Za-z0-9._-]+$")
        private val SHA256_HEX_RE = Regex("^[a-f0-9]{64}$")
        private const val MAX_SPLIT_APK_COUNT = 64
        private const val MAX_ARCHIVE_ENTRY_COUNT = 128
        private const val MAX_SINGLE_SPLIT_BYTES = 512L * 1024L * 1024L
        private const val MAX_TOTAL_ARCHIVE_BYTES = 1536L * 1024L * 1024L
        private const val MAX_EXPANSION_RATIO = 20L
        private const val MIN_INSTALL_RESERVE_BYTES = 64L * 1024L * 1024L
        private val ALLOWED_ARCHIVE_EXTENSIONS = setOf("apks", "xapk", "zip")

        private data class OperationDiagnosticRecord(
            val operation: String,
            val statusCode: String,
            val reasonCode: String?,
            val safeMessage: String,
            val sessionId: Int?,
            val timestampMs: Long,
        )

        @Volatile
        private var lastOperationDiagnostic: OperationDiagnosticRecord? = null
        private val pendingConfirmIntents = ConcurrentHashMap<Int, Intent>()
        @Volatile
        private var activeInstance: WeakReference<ReaPackageInstallerPlugin>? = null

        fun cachePendingConfirmationIntent(sessionId: Int, intent: Intent) {
            pendingConfirmIntents[sessionId] = intent
        }

        fun clearPendingConfirmationIntent(sessionId: Int) {
            pendingConfirmIntents.remove(sessionId)
        }

        fun onInstallStatusReceived(
            sessionId: Int,
            statusCode: String,
            message: String?,
            hasPendingConfirmationIntent: Boolean,
            updatedAtMs: Long,
        ) {
            val instance = activeInstance?.get() ?: return
            instance.emitStatusEvent(
                sessionId = sessionId,
                statusCode = statusCode,
                message = message,
                hasPendingConfirmationIntent = hasPendingConfirmationIntent,
                updatedAtMs = updatedAtMs,
            )
        }
    }
}
