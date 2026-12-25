package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * User-confirmed Android PackageInstaller session plugin (single APK or split set).
 * Security invariants:
 * - Never executes shell commands (no `pm install`).
 * - Accepts only canonical files inside app-private `rea_workspace`.
 * - Distinguishes `SUBMITTED_PENDING_USER` from `CONFIRMED_INSTALLED` via PackageManager.
 */
@CapacitorPlugin(name = "ReaPackageInstaller")
class ReaPackageInstallerPlugin : Plugin() {

    private val ioExecutor = Executors.newSingleThreadExecutor()

    private fun resolveWorkspaceApk(relativePath: String): File? {
        if (relativePath.isBlank() || relativePath.startsWith("/") || relativePath.contains("\\")) return null
        val segments = relativePath.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty() || segments.any { it == "." || it == ".." }) return null
        val root = File(context.filesDir, "rea_workspace").canonicalFile
        val target = File(root, segments.joinToString(File.separator)).canonicalFile
        if (!target.path.startsWith(root.path + File.separator)) return null
        if (!target.exists() || !target.isFile || !target.name.endsWith(".apk", ignoreCase = true)) return null
        return target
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
            }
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

        val apkFiles = mutableListOf<File>()
        for (i in 0 until pathsArr.length()) {
            val rel = pathsArr.optString(i, "")
            val resolved = resolveWorkspaceApk(rel) ?: run {
                call.reject("Rejected invalid or missing APK path at index $i.", "INVALID_INPUT")
                return
            }
            apkFiles.add(resolved)
        }

        ioExecutor.execute {
            val installer = context.packageManager.packageInstaller
            var sessionId = -1
            try {
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                val totalSize = apkFiles.sumOf { it.length() }
                params.setSize(totalSize)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
                }

                sessionId = installer.createSession(params)
                installer.openSession(sessionId).use { session ->
                    val buffer = ByteArray(64 * 1024)
                    apkFiles.forEachIndexed { idx, file ->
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
                    }
                    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                    } else {
                        PendingIntent.FLAG_UPDATE_CURRENT
                    }
                    val pending = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags)
                    session.commit(pending.intentSender)
                }

                call.resolve(
                    JSObject().apply {
                        put("sessionId", sessionId)
                        put("status", "SUBMITTED_PENDING_USER")
                        put("splitCount", apkFiles.size)
                        put("confirmedInstalled", false)
                        put("note", "Session committed to Android PackageInstaller. Confirm installation via PackageManager after user approval.")
                    }
                )
            } catch (err: Exception) {
                if (sessionId >= 0) {
                    try { installer.abandonSession(sessionId) } catch (_: Exception) {}
                }
                call.reject("PackageInstaller session failed: ${err.javaClass.simpleName}", "INSTALL_FAILURE")
            }
        }
    }

    @PluginMethod
    fun verifyInstalledPackage(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim() ?: ""
        if (packageName.isEmpty() || !Regex("^[A-Za-z0-9._]+$").matches(packageName)) {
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
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            val certSha256 = extractFirstCertSha256(info)

            call.resolve(
                JSObject().apply {
                    put("installed", true)
                    put("packageName", info.packageName)
                    put("versionName", info.versionName ?: "unknown")
                    put("versionCode", versionCode)
                    put("signingCertSha256", certSha256)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (_: PackageManager.NameNotFoundException) {
            call.resolve(
                JSObject().apply {
                    put("installed", false)
                    put("packageName", packageName)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        }
    }

    private fun extractFirstCertSha256(info: android.content.pm.PackageInfo): String? {
        val sigBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo ?: return null
            val sigs = if (signingInfo.hasMultipleSigners()) {
                signingInfo.apkContentsSigners
            } else {
                signingInfo.signingCertificateHistory
            }
            sigs?.firstOrNull()?.toByteArray()
        } else {
            @Suppress("DEPRECATION")
            info.signatures?.firstOrNull()?.toByteArray()
        } ?: return null

        return MessageDigest.getInstance("SHA-256")
            .digest(sigBytes)
            .joinToString("") { "%02x".format(it) }
    }

    override fun handleOnDestroy() {
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }
}
