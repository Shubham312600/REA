package com.aistudio.apkinspector.vkmqtr.plugins

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * On-device APK builder plugin providing:
 * - Honest dependency probing (`checkToolchain`) for embedded JVM/NDK tools.
 * - Real pure-JVM 4-byte & 16 KiB zipalign (`zipAlignApk`) strictly scoped under
 *   `rea_workspace/projects/<projectId>/builds/<snapshotId>/`.
 * - Fail-closed entry points for `assembleSmali`, `compileResources`, and `signApk`
 *   when embedded `smali`, `aapt2`, or `apksig` artifacts are not bundled.
 *
 * Security invariants:
 * - Zero shell/process execution (`ProcessBuilder` and `Runtime.exec` are forbidden).
 * - Zero root privileges required.
 * - Never accepts arbitrary absolute host paths or signing secrets from JavaScript.
 */
@CapacitorPlugin(name = "ReaApkBuilder")
class ReaApkBuilderPlugin : Plugin() {

    private val buildExecutor = Executors.newSingleThreadExecutor()
    private val safeIdRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
    private val maxRelativePathLength = 256

    private fun workspaceRoot(): File {
        val dir = File(context.filesDir, "rea_workspace")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun isSafeId(value: String): Boolean =
        safeIdRegex.matches(value) && !value.contains("..")

    private fun resolveScopedBuildFile(projectId: String, snapshotId: String, relativeName: String): File? {
        if (!isSafeId(projectId) || !isSafeId(snapshotId)) return null
        if (relativeName.isBlank() || relativeName.length > maxRelativePathLength) return null
        if (relativeName.startsWith("/") || relativeName.startsWith("\\") || relativeName.contains("\\")) return null
        val segments = relativeName.split('/').filter { it.isNotEmpty() }
        if (segments.isEmpty() || segments.any { it == "." || it == ".." }) return null

        val root = workspaceRoot().canonicalFile
        val buildDir = File(root, "projects/$projectId/builds/$snapshotId").canonicalFile
        if (!buildDir.path.startsWith(root.path + File.separator)) return null
        val target = File(buildDir, segments.joinToString(File.separator)).canonicalFile
        if (!target.path.startsWith(buildDir.path + File.separator)) return null
        return target
    }

    private fun hasClass(className: String): Boolean = try {
        Class.forName(className, false, javaClass.classLoader)
        true
    } catch (_: Throwable) {
        false
    }

    private fun hasNativeLib(fileName: String): Boolean = try {
        val dir = context.applicationInfo.nativeLibraryDir ?: return false
        val f = File(dir, fileName)
        f.exists() && f.isFile && f.canRead()
    } catch (_: Throwable) {
        false
    }

    private fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @PluginMethod
    fun checkToolchain(call: PluginCall) {
        try {
            val zipOk = hasClass("java.util.zip.ZipOutputStream")
            val smaliOk = hasClass("org.jf.smali.Smali") || hasClass("com.android.tools.smali.smali.Smali")
            val aapt2Ok = hasNativeLib("libaapt2.so")
            val apksigOk = hasClass("com.android.apksig.ApkSigner") && hasClass("com.android.apksig.ApkVerifier")
            val fullLocalBuildReady = zipOk && smaliOk && aapt2Ok && apksigOk

            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaApkBuilder")
                    put("pluginVersion", PLUGIN_VERSION)
                    put("zipPackReady", zipOk)
                    put("zipAlignReady", true)
                    put("smaliReady", smaliOk)
                    put("aapt2Ready", aapt2Ok)
                    put("apksigReady", apksigOk)
                    put("fullLocalBuildReady", fullLocalBuildReady)
                    put("rootRequired", false)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("TOOLCHAIN_CHECK_FAILED: ${err.javaClass.simpleName}", "PROBE_FAILED")
        }
    }

    /**
     * Pure-JVM 4-byte & 16 KiB zipalign writing uncompressed entry padding using
     * Android TLV extra tag `0xd935` inside the isolated build snapshot directory.
     */
    @PluginMethod
    fun zipAlignApk(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val inputName = call.getString("inputRelativePath")?.trim() ?: ""
        val outputName = call.getString("outputRelativePath")?.trim() ?: ""
        val align16Kb = call.getBoolean("alignNative16Kb", true) ?: true

        val inputFile = resolveScopedBuildFile(projectId, snapshotId, inputName) ?: run {
            call.reject("Invalid scoped inputRelativePath.", "INVALID_INPUT")
            return
        }
        val outputFile = resolveScopedBuildFile(projectId, snapshotId, outputName) ?: run {
            call.reject("Invalid scoped outputRelativePath.", "INVALID_INPUT")
            return
        }
        if (!inputFile.exists() || !inputFile.isFile) {
            call.reject("Input APK does not exist inside build snapshot.", "INVALID_INPUT")
            return
        }

        buildExecutor.execute {
            try {
                val inputBytes = inputFile.readBytes()
                val buf = ByteBuffer.wrap(inputBytes).order(ByteOrder.LITTLE_ENDIAN)
                val eocdOffset = findEocdOffset(inputBytes)
                if (eocdOffset < 0) {
                    call.reject("Input APK is missing valid EOCD header.", "CORRUPT_ARCHIVE")
                    return@execute
                }
                val entryCount = buf.getShort(eocdOffset + 10).toInt() and 0xffff
                val cdSize = buf.getInt(eocdOffset + 12)
                val cdOffset = buf.getInt(eocdOffset + 16)
                if (cdOffset < 0 || cdOffset + cdSize > inputBytes.size) {
                    call.reject("Central directory out of bounds.", "CORRUPT_ARCHIVE")
                    return@execute
                }

                data class CdRecord(val raw: ByteArray, val localOffset: Int, val name: String, val method: Int, val compSize: Int)
                val records = ArrayList<CdRecord>(entryCount)
                var pos = cdOffset
                repeat(entryCount) {
                    if (pos + 46 > cdOffset + cdSize || buf.getInt(pos) != 0x02014b50) {
                        call.reject("Malformed central directory entry.", "CORRUPT_ARCHIVE")
                        return@execute
                    }
                    val method = buf.getShort(pos + 10).toInt() and 0xffff
                    val compSize = buf.getInt(pos + 20)
                    val nameLen = buf.getShort(pos + 28).toInt() and 0xffff
                    val extraLen = buf.getShort(pos + 30).toInt() and 0xffff
                    val commentLen = buf.getShort(pos + 32).toInt() and 0xffff
                    val localOff = buf.getInt(pos + 42)
                    val recLen = 46 + nameLen + extraLen + commentLen
                    val name = String(inputBytes, pos + 46, nameLen, Charsets.UTF_8)
                    val raw = inputBytes.copyOfRange(pos, pos + recLen)
                    records.add(CdRecord(raw, localOff, name, method, compSize))
                    pos += recLen
                }
                records.sortBy { it.localOffset }

                outputFile.parentFile?.mkdirs()
                val tmpOut = File(outputFile.parentFile, ".${outputFile.name}.tmp")
                var writeOffset = 0
                var alignedStoredCount = 0
                var paddingAdded = 0
                val cdOut = ByteArrayOutputStream()

                FileOutputStream(tmpOut).use { fos ->
                    for (rec in records) {
                        val lOff = rec.localOffset
                        val lNameLen = buf.getShort(lOff + 26).toInt() and 0xffff
                        val lExtraLen = buf.getShort(lOff + 28).toInt() and 0xffff
                        val nameBytes = inputBytes.copyOfRange(lOff + 30, lOff + 30 + lNameLen)
                        val rawExtra = inputBytes.copyOfRange(lOff + 30 + lNameLen, lOff + 30 + lNameLen + lExtraLen)
                        val payloadStart = lOff + 30 + lNameLen + lExtraLen
                        val payload = inputBytes.copyOfRange(payloadStart, payloadStart + rec.compSize)

                        var extraToWrite = rawExtra
                        if (rec.method == 0) {
                            alignedStoredCount += 1
                            val alignment = if (rec.name.startsWith("lib/") && rec.name.endsWith(".so")) {
                                if (align16Kb) 16384 else 4096
                            } else {
                                4
                            }
                            val baseDataOff = writeOffset + 30 + lNameLen + rawExtra.size
                            val rem = baseDataOff % alignment
                            val padNeed = if (rem == 0) 0 else alignment - rem
                            if (padNeed > 0) {
                                paddingAdded += padNeed
                                val pad = ByteArray(padNeed)
                                if (padNeed >= 4) {
                                    val pv = ByteBuffer.wrap(pad).order(ByteOrder.LITTLE_ENDIAN)
                                    pv.putShort(0, 0xd935.toShort())
                                    pv.putShort(2, (padNeed - 4).toShort())
                                }
                                extraToWrite = rawExtra + pad
                            }
                        }

                        val lh = inputBytes.copyOfRange(lOff, lOff + 30)
                        ByteBuffer.wrap(lh).order(ByteOrder.LITTLE_ENDIAN).putShort(28, extraToWrite.size.toShort())

                        val newLocalOff = writeOffset
                        fos.write(lh)
                        fos.write(nameBytes)
                        fos.write(extraToWrite)
                        fos.write(payload)
                        writeOffset += lh.size + nameBytes.size + extraToWrite.size + payload.size

                        val newCd = rec.raw.copyOf()
                        ByteBuffer.wrap(newCd).order(ByteOrder.LITTLE_ENDIAN).putInt(42, newLocalOff)
                        cdOut.write(newCd)
                    }

                    val newCdBytes = cdOut.toByteArray()
                    val eocd = ByteBuffer.allocate(22).order(ByteOrder.LITTLE_ENDIAN)
                    eocd.putInt(0x06054b50)
                    eocd.putShort(0)
                    eocd.putShort(0)
                    eocd.putShort(records.size.toShort())
                    eocd.putShort(records.size.toShort())
                    eocd.putInt(newCdBytes.size)
                    eocd.putInt(writeOffset)
                    eocd.putShort(0)
                    fos.write(newCdBytes)
                    fos.write(eocd.array())
                    fos.flush()
                    fos.fd.sync()
                }

                if (!tmpOut.renameTo(outputFile)) {
                    tmpOut.copyTo(outputFile, overwrite = true)
                    tmpOut.delete()
                }

                call.resolve(
                    JSObject().apply {
                        put("aligned", true)
                        put("alignNative16Kb", align16Kb)
                        put("alignedStoredCount", alignedStoredCount)
                        put("paddingBytesAdded", paddingAdded)
                        put("outputRelativePath", outputName)
                        put("byteSize", outputFile.length())
                        put("sha256Hex", sha256Hex(outputFile))
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("ZIPALIGN_FAILED: ${err.javaClass.simpleName}", "ALIGN_FAILED")
            }
        }
    }

    private fun findEocdOffset(bytes: ByteArray): Int {
        val minOff = maxOf(0, bytes.size - 65557)
        for (i in bytes.size - 22 downTo minOff) {
            if (bytes[i] == 0x50.toByte() &&
                bytes[i + 1] == 0x4b.toByte() &&
                bytes[i + 2] == 0x05.toByte() &&
                bytes[i + 3] == 0x06.toByte()
            ) {
                return i
            }
        }
        return -1
    }

    @PluginMethod
    fun assembleSmali(call: PluginCall) {
        call.reject(
            "Embedded smali/dexlib2 assembler is not bundled in this Android build yet.",
            "TOOLCHAIN_DEPENDENCY_MISSING",
        )
    }

    @PluginMethod
    fun compileResources(call: PluginCall) {
        call.reject(
            "ABI-matched NDK aapt2 resource compiler is not bundled in this Android build yet.",
            "TOOLCHAIN_DEPENDENCY_MISSING",
        )
    }

    @PluginMethod
    fun signApk(call: PluginCall) {
        call.reject(
            "Google apksig signer dependency is not bundled in this Android build yet.",
            "TOOLCHAIN_DEPENDENCY_MISSING",
        )
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("checkToolchain")
                put("zipAlignApk")
                put("assembleSmali")
                put("compileResources")
                put("signApk")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaApkBuilder")
                    put("pluginVersion", PLUGIN_VERSION)
                    put("contractVersion", 1)
                    put("state", "READY")
                    put("safeMessage", "Native zipalign ready; smali/aapt2/apksig report honest missing-dependency status until bundled.")
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("ReaApkBuilder health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }

    override fun handleOnDestroy() {
        buildExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    companion object {
        private const val PLUGIN_VERSION = "1.0.0"
    }
}
