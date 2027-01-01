package com.aistudio.apkinspector.vkmqtr.plugins

import com.android.apksig.ApkSigner
import com.android.apksig.ApkVerifier
import com.android.tools.smali.baksmali.Baksmali
import com.android.tools.smali.baksmali.BaksmaliOptions
import com.android.tools.smali.dexlib2.DexFileFactory
import com.android.tools.smali.dexlib2.Opcodes
import com.android.tools.smali.smali.Smali
import com.android.tools.smali.smali.SmaliOptions
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.KeyStoreException
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Arrays
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors
import java.util.zip.CRC32
import java.util.zip.Deflater
import java.util.zip.Inflater
import java.util.zip.ZipFile
import javax.security.auth.x500.X500Principal

/**
 * On-device APK builder plugin providing:
 * - Honest capability probing (`checkToolchain`) for bundled JVM libraries & optional native `libaapt2.so`.
 * - Pure-JVM 4-byte & 16 KiB zipalign (`zipAlignApk`) using Android TLV extra tag `0xd935`.
 * - Real pure-JVM Smali assembly (`assembleSmali`) & DEX disassembly (`disassembleDex`) via Google's
 *   `com.android.tools.smali` (`smali`, `smali-baksmali`, `smali-dexlib2`).
 * - Real pure-JVM APK signing (`signApk`) & independent verification (`verifyApk`) via Google's
 *   `com.android.tools.build:apksig` (`ApkSigner` + `ApkVerifier`), supporting `ANDROID_KEYSTORE`
 *   and ephemeral user-supplied keystore files with immediate `char[]` password zeroing.
 * - Real JNI bridge wiring (`ReaAapt2Bridge`) for `compileResources`, `linkResources`,
 *   `selfTestAapt2`, and `cancelAapt2Operation` backed by runtime self-tests rather than file presence.
 *   Reports honest `AAPT2_NOT_PACKAGED` until an ABI-matched `librea_aapt2.so` linked against AOSP AAPT2
 *   is packaged.
 *
 * Security invariants:
 * - Zero shell/process execution (`ProcessBuilder` and `Runtime.exec` are forbidden).
 * - Zero root privileges required.
 * - Strict path confinement under `rea_workspace/projects/<projectId>/builds/<snapshotId>/`.
 * - Never logs, persists, or returns keystore passwords or private keys.
 */
@CapacitorPlugin(name = "ReaApkBuilder")
class ReaApkBuilderPlugin : Plugin() {

    private val buildExecutor = Executors.newSingleThreadExecutor()
    private val safeIdRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
    private val safeAliasRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$")
    private val safeDexNameRegex = Regex("^classes([2-9]|[1-9][0-9]+)?\\.dex$")
    private val maxRelativePathLength = 256
    private val maxSmaliInputs = 512
    private val maxImportKeystoreBytes = 256 * 1024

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

    private fun certSha256Hex(cert: X509Certificate): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(cert.encoded)
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun hasValidDexHeader(file: File): Boolean {
        if (!file.exists() || !file.isFile || file.length() < 112L) return false
        return try {
            FileInputStream(file).use { input ->
                val magic = ByteArray(4)
                if (input.read(magic) != 4) return false
                magic[0] == 'd'.code.toByte() &&
                    magic[1] == 'e'.code.toByte() &&
                    magic[2] == 'x'.code.toByte() &&
                    magic[3] == '\n'.code.toByte()
            }
        } catch (_: Exception) {
            false
        }
    }

    @PluginMethod
    fun checkToolchain(call: PluginCall) {
        try {
            val zipOk = hasClass("java.util.zip.ZipOutputStream")
            val smaliOk = hasClass("com.android.tools.smali.smali.Smali")
            val baksmaliOk = hasClass("com.android.tools.smali.baksmali.Baksmali")
            val aapt2Status = ReaAapt2Bridge.runSelfTest(context)
            val aapt2CompileOk = aapt2Status.optBoolean("localResourceCompileReady", false)
            val aapt2LinkOk = aapt2Status.optBoolean("localResourceLinkReady", false)
            val aapt2Ok = aapt2CompileOk && aapt2LinkOk
            val apksigOk = hasClass("com.android.apksig.ApkSigner") && hasClass("com.android.apksig.ApkVerifier")
            val dexAndSignReady = zipOk && smaliOk && baksmaliOk && apksigOk
            val fullLocalBuildReady = dexAndSignReady && aapt2Ok

            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaApkBuilder")
                    put("pluginVersion", PLUGIN_VERSION)
                    put("zipPackReady", zipOk)
                    put("zipAlignReady", true)
                    put("smaliReady", smaliOk)
                    put("baksmaliReady", baksmaliOk)
                    put("aapt2Ready", aapt2Ok)
                    put("aapt2", aapt2Status)
                    put("apksigReady", apksigOk)
                    put("dexAndSignReady", dexAndSignReady)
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

    private fun isSafeZipEntryName(name: String): Boolean {
        if (name.isBlank() || name.length > 512) return false
        if (name.startsWith("/") || name.startsWith("\\") || name.contains("\\") || name.contains("\u0000")) return false
        val segments = name.split('/')
        return segments.none { it == "." || it == ".." }
    }

    private fun mustBeStoredEntry(name: String): Boolean =
        name == "resources.arsc" || (name.startsWith("lib/") && name.endsWith(".so"))

    private fun isStaleSignatureEntry(name: String): Boolean {
        val lower = name.lowercase(Locale.ROOT)
        if (!lower.startsWith("meta-inf/")) return false
        return lower == "meta-inf/manifest.mf" ||
            lower.endsWith(".sf") ||
            lower.endsWith(".rsa") ||
            lower.endsWith(".dsa") ||
            lower.endsWith(".ec")
    }

    private fun isResourceOverlayEntry(name: String): Boolean =
        name == "AndroidManifest.xml" || name == "resources.arsc" || name.startsWith("res/")

    private fun crc32Unsigned(data: ByteArray): Long {
        val crc = CRC32()
        crc.update(data)
        return crc.value
    }

    private fun rawDeflateBytes(raw: ByteArray): ByteArray {
        val deflater = Deflater(6, true)
        return try {
            deflater.setInput(raw)
            deflater.finish()
            val out = ByteArrayOutputStream(maxOf(64, raw.size / 2))
            val buf = ByteArray(16 * 1024)
            while (!deflater.finished()) {
                val n = deflater.deflate(buf)
                if (n <= 0) break
                out.write(buf, 0, n)
            }
            out.toByteArray()
        } finally {
            deflater.end()
        }
    }

    private fun rawInflateBytes(compressed: ByteArray): ByteArray {
        val inflater = Inflater(true)
        return try {
            inflater.setInput(compressed)
            val out = ByteArrayOutputStream(maxOf(64, compressed.size * 2))
            val buf = ByteArray(16 * 1024)
            while (!inflater.finished()) {
                val n = inflater.inflate(buf)
                if (n == 0) {
                    if (inflater.needsInput() || inflater.needsDictionary()) break
                } else {
                    out.write(buf, 0, n)
                }
            }
            out.toByteArray()
        } finally {
            inflater.end()
        }
    }

    private data class RawZipEntry(
        val name: String,
        val versionMadeBy: Int,
        val versionNeeded: Int,
        val flags: Int,
        val method: Int,
        val modTime: Int,
        val modDate: Int,
        val crc32: Long,
        val compSize: Long,
        val uncompSize: Long,
        val internalAttr: Int,
        val externalAttr: Int,
        val localOffset: Int,
        val extra: ByteArray,
        val payload: ByteArray,
    )

    private fun parseRawZipEntries(bytes: ByteArray): List<RawZipEntry>? {
        val eocdOffset = findEocdOffset(bytes)
        if (eocdOffset < 0) return null
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val entryCount = buf.getShort(eocdOffset + 10).toInt() and 0xffff
        val cdSize = buf.getInt(eocdOffset + 12).toLong() and 0xffffffffL
        val cdOffset = buf.getInt(eocdOffset + 16).toLong() and 0xffffffffL
        if (entryCount == 0xffff || cdSize == 0xffffffffL || cdOffset == 0xffffffffL) return null
        if (cdOffset + cdSize > bytes.size.toLong()) return null

        val result = ArrayList<RawZipEntry>(entryCount)
        var pos = cdOffset.toInt()
        val cdEnd = (cdOffset + cdSize).toInt()
        repeat(entryCount) {
            if (pos + 46 > cdEnd || buf.getInt(pos) != 0x02014b50) return null
            val versionMadeBy = buf.getShort(pos + 4).toInt() and 0xffff
            val versionNeeded = buf.getShort(pos + 6).toInt() and 0xffff
            val flags = buf.getShort(pos + 8).toInt() and 0xffff
            val method = buf.getShort(pos + 10).toInt() and 0xffff
            val modTime = buf.getShort(pos + 12).toInt() and 0xffff
            val modDate = buf.getShort(pos + 14).toInt() and 0xffff
            val crc = buf.getInt(pos + 16).toLong() and 0xffffffffL
            val compSize = buf.getInt(pos + 20).toLong() and 0xffffffffL
            val uncompSize = buf.getInt(pos + 24).toLong() and 0xffffffffL
            val nameLen = buf.getShort(pos + 28).toInt() and 0xffff
            val extraLen = buf.getShort(pos + 30).toInt() and 0xffff
            val commentLen = buf.getShort(pos + 32).toInt() and 0xffff
            val internalAttr = buf.getShort(pos + 36).toInt() and 0xffff
            val externalAttr = buf.getInt(pos + 38)
            val localOff = buf.getInt(pos + 42)
            if (pos + 46 + nameLen + extraLen + commentLen > cdEnd) return null
            if (localOff < 0 || localOff + 30 > bytes.size || buf.getInt(localOff) != 0x04034b50) return null
            if (compSize == 0xffffffffL || uncompSize == 0xffffffffL) return null

            val name = String(bytes, pos + 46, nameLen, Charsets.UTF_8)
            if (!isSafeZipEntryName(name)) return null
            val lNameLen = buf.getShort(localOff + 26).toInt() and 0xffff
            val lExtraLen = buf.getShort(localOff + 28).toInt() and 0xffff
            val payloadStart = localOff + 30 + lNameLen + lExtraLen
            val payloadEnd = payloadStart.toLong() + compSize
            if (payloadEnd > bytes.size.toLong()) return null
            val lExtra = bytes.copyOfRange(localOff + 30 + lNameLen, payloadStart)
            val payload = bytes.copyOfRange(payloadStart, payloadEnd.toInt())
            result.add(
                RawZipEntry(
                    name = name,
                    versionMadeBy = versionMadeBy,
                    versionNeeded = versionNeeded,
                    flags = flags,
                    method = method,
                    modTime = modTime,
                    modDate = modDate,
                    crc32 = crc,
                    compSize = compSize,
                    uncompSize = uncompSize,
                    internalAttr = internalAttr,
                    externalAttr = externalAttr,
                    localOffset = localOff,
                    extra = lExtra,
                    payload = payload,
                )
            )
            pos += 46 + nameLen + extraLen + commentLen
        }
        return result
    }

    private fun buildEntryForWrite(
        name: String,
        rawBytes: ByteArray,
        method: Int,
        modTime: Int = 0,
        modDate: Int = 0x5421,
        versionMadeBy: Int = 20,
        versionNeeded: Int = 20,
        internalAttr: Int = 0,
        externalAttr: Int = 0,
    ): RawZipEntry {
        val targetMethod = if (mustBeStoredEntry(name)) 0 else method
        val crc = crc32Unsigned(rawBytes)
        val payload = if (targetMethod == 8) rawDeflateBytes(rawBytes) else rawBytes
        return RawZipEntry(
            name = name,
            versionMadeBy = versionMadeBy,
            versionNeeded = versionNeeded,
            flags = 0x0800, // UTF-8 filename, no data descriptor
            method = targetMethod,
            modTime = modTime,
            modDate = modDate,
            crc32 = crc,
            compSize = payload.size.toLong(),
            uncompSize = rawBytes.size.toLong(),
            internalAttr = internalAttr,
            externalAttr = externalAttr,
            localOffset = 0,
            extra = ByteArray(0),
            payload = payload,
        )
    }

    private fun stripAlignmentPaddingExtra(extra: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(extra.size)
        val buf = ByteBuffer.wrap(extra).order(ByteOrder.LITTLE_ENDIAN)
        var i = 0
        while (i + 4 <= extra.size) {
            val tag = buf.getShort(i).toInt() and 0xffff
            val len = buf.getShort(i + 2).toInt() and 0xffff
            if (i + 4 + len > extra.size) break
            if (tag != 0xd935) {
                out.write(extra, i, 4 + len)
            }
            i += 4 + len
        }
        return out.toByteArray()
    }

    /**
     * Pure-JVM method-preserving, multidex-capable APK packager with optional
     * `aapt2 link` resource overlay, stale signature stripping, and single-pass
     * 4-byte / 16 KiB `0xd935` alignment.
     */
    @PluginMethod
    fun packageApk(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val baseApkRel = call.getString("baseApkRelativePath")?.trim() ?: ""
        val outputRel = call.getString("outputRelativePath")?.trim() ?: ""
        val overlayApkRel = call.getString("overlayApkRelativePath")?.trim()?.takeIf { it.isNotEmpty() }
        val stripStale = call.getBoolean("stripStaleSignatures", true) ?: true
        val align16Kb = call.getBoolean("alignNative16Kb", true) ?: true
        val dexEntriesArr = call.getArray("dexEntries")

        val baseApkFile = resolveScopedBuildFile(projectId, snapshotId, baseApkRel) ?: run {
            call.reject("Invalid scoped baseApkRelativePath.", "INVALID_INPUT")
            return
        }
        val outputFile = resolveScopedBuildFile(projectId, snapshotId, outputRel) ?: run {
            call.reject("Invalid scoped outputRelativePath.", "INVALID_INPUT")
            return
        }
        val overlayFile = if (overlayApkRel != null) {
            resolveScopedBuildFile(projectId, snapshotId, overlayApkRel) ?: run {
                call.reject("Invalid scoped overlayApkRelativePath.", "INVALID_INPUT")
                return
            }
        } else {
            null
        }
        if (!baseApkFile.exists() || !baseApkFile.isFile) {
            call.reject("Base APK does not exist inside build snapshot.", "INVALID_INPUT")
            return
        }

        data class DexInputSpec(val entryName: String, val file: File, val expectedSha256: String?)
        val dexSpecs = ArrayList<DexInputSpec>()
        if (dexEntriesArr != null && dexEntriesArr.length() > 0) {
            if (dexEntriesArr.length() > 64) {
                call.reject("Too many DEX entries supplied (max 64).", "INVALID_INPUT")
                return
            }
            for (i in 0 until dexEntriesArr.length()) {
                val obj = dexEntriesArr.optJSONObject(i) ?: run {
                    call.reject("Malformed dexEntries item at index $i.", "INVALID_INPUT")
                    return
                }
                val entryName = obj.optString("entryName", "").trim()
                val rel = obj.optString("relativePath", "").trim()
                val expectedSha = obj.optString("expectedSha256", "").trim().lowercase(Locale.ROOT).takeIf { it.isNotEmpty() }
                if (!safeDexNameRegex.matches(entryName)) {
                    call.reject("Unsafe DEX entry name at index $i: $entryName", "INVALID_INPUT")
                    return
                }
                val dexFile = resolveScopedBuildFile(projectId, snapshotId, rel) ?: run {
                    call.reject("Invalid scoped DEX relativePath at index $i.", "INVALID_INPUT")
                    return
                }
                dexSpecs.add(DexInputSpec(entryName, dexFile, expectedSha))
            }
        }

        buildExecutor.execute {
            try {
                val baseEntries = parseRawZipEntries(baseApkFile.readBytes()) ?: run {
                    call.reject("Base APK is corrupt, ZIP64, or contains unsafe entry names.", "CORRUPT_ARCHIVE")
                    return@execute
                }

                val entriesByName = LinkedHashMap<String, RawZipEntry>(baseEntries.size + dexSpecs.size)
                var strippedCount = 0
                for (entry in baseEntries) {
                    if (stripStale && isStaleSignatureEntry(entry.name)) {
                        strippedCount += 1
                        continue
                    }
                    // Repair compressed resources.arsc or lib/**/*.so entries to mandatory STORED.
                    if (mustBeStoredEntry(entry.name) && entry.method != 0) {
                        val inflated = rawInflateBytes(entry.payload)
                        entriesByName[entry.name] = buildEntryForWrite(
                            name = entry.name,
                            rawBytes = inflated,
                            method = 0,
                            modTime = entry.modTime,
                            modDate = entry.modDate,
                            versionMadeBy = entry.versionMadeBy,
                            versionNeeded = entry.versionNeeded,
                            internalAttr = entry.internalAttr,
                            externalAttr = entry.externalAttr,
                        )
                    } else {
                        entriesByName[entry.name] = entry
                    }
                }

                val replacedEntries = ArrayList<String>()
                val addedEntries = ArrayList<String>()
                var overlayApplied = false

                if (overlayFile != null) {
                    if (!overlayFile.exists() || !overlayFile.isFile) {
                        call.reject("Overlay resource APK does not exist inside build snapshot.", "INVALID_INPUT")
                        return@execute
                    }
                    val overlayEntries = parseRawZipEntries(overlayFile.readBytes()) ?: run {
                        call.reject("Overlay resource APK is corrupt or contains unsafe entries.", "CORRUPT_ARCHIVE")
                        return@execute
                    }
                    for (ov in overlayEntries) {
                        if (!isResourceOverlayEntry(ov.name)) continue
                        val normalized = if (mustBeStoredEntry(ov.name) && ov.method != 0) {
                            buildEntryForWrite(
                                name = ov.name,
                                rawBytes = rawInflateBytes(ov.payload),
                                method = 0,
                                modTime = ov.modTime,
                                modDate = ov.modDate,
                            )
                        } else {
                            ov
                        }
                        if (entriesByName.containsKey(ov.name)) {
                            replacedEntries.add(ov.name)
                        } else {
                            addedEntries.add(ov.name)
                        }
                        entriesByName[ov.name] = normalized
                        overlayApplied = true
                    }
                }

                val dexNamesWritten = ArrayList<String>()
                for (spec in dexSpecs) {
                    if (!hasValidDexHeader(spec.file)) {
                        call.reject("DEX entry ${spec.entryName} is missing or has invalid magic.", "INVALID_DEX")
                        return@execute
                    }
                    if (spec.expectedSha256 != null) {
                        val actualSha = sha256Hex(spec.file).lowercase(Locale.ROOT)
                        if (actualSha != spec.expectedSha256) {
                            call.reject("DEX entry ${spec.entryName} SHA-256 mismatch.", "HASH_MISMATCH")
                            return@execute
                        }
                    }
                    val existing = entriesByName[spec.entryName]
                    val targetMethod = existing?.method ?: 8
                    val rawDex = spec.file.readBytes()
                    entriesByName[spec.entryName] = buildEntryForWrite(
                        name = spec.entryName,
                        rawBytes = rawDex,
                        method = targetMethod,
                        modTime = existing?.modTime ?: 0,
                        modDate = existing?.modDate ?: 0x5421,
                    )
                    if (existing != null) replacedEntries.add(spec.entryName) else addedEntries.add(spec.entryName)
                    dexNamesWritten.add(spec.entryName)
                }

                outputFile.parentFile?.mkdirs()
                val tmpOut = File(outputFile.parentFile, ".${outputFile.name}.tmp")
                var writeOffset = 0
                var alignedStoredCount = 0
                var paddingAdded = 0
                var resourcesArscStored = true
                var nativeLibsAllStored = true
                val cdOut = ByteArrayOutputStream()

                FileOutputStream(tmpOut).use { fos ->
                    for (entry in entriesByName.values) {
                        if (entry.name == "resources.arsc" && entry.method != 0) resourcesArscStored = false
                        if (entry.name.startsWith("lib/") && entry.name.endsWith(".so") && entry.method != 0) {
                            nativeLibsAllStored = false
                        }

                        val nameBytes = entry.name.toByteArray(Charsets.UTF_8)
                        val cleanExtra = stripAlignmentPaddingExtra(entry.extra)
                        var extraToWrite = cleanExtra

                        if (entry.method == 0) {
                            alignedStoredCount += 1
                            val alignment = if (entry.name.startsWith("lib/") && entry.name.endsWith(".so")) {
                                if (align16Kb) 16384 else 4096
                            } else {
                                4
                            }
                            val baseDataOff = writeOffset + 30 + nameBytes.size + cleanExtra.size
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
                                extraToWrite = cleanExtra + pad
                            }
                        }

                        // Always clear data-descriptor bit (0x0008) because exact CRC/sizes are written in LFH.
                        val cleanFlags = (entry.flags and 0x0008.inv()) or 0x0800
                        val newLocalOff = writeOffset

                        val lfh = ByteBuffer.allocate(30).order(ByteOrder.LITTLE_ENDIAN).apply {
                            putInt(0x04034b50)
                            putShort(entry.versionNeeded.toShort())
                            putShort(cleanFlags.toShort())
                            putShort(entry.method.toShort())
                            putShort(entry.modTime.toShort())
                            putShort(entry.modDate.toShort())
                            putInt(entry.crc32.toInt())
                            putInt(entry.compSize.toInt())
                            putInt(entry.uncompSize.toInt())
                            putShort(nameBytes.size.toShort())
                            putShort(extraToWrite.size.toShort())
                        }.array()

                        fos.write(lfh)
                        fos.write(nameBytes)
                        fos.write(extraToWrite)
                        fos.write(entry.payload)
                        writeOffset += lfh.size + nameBytes.size + extraToWrite.size + entry.payload.size

                        val cd = ByteBuffer.allocate(46).order(ByteOrder.LITTLE_ENDIAN).apply {
                            putInt(0x02014b50)
                            putShort(entry.versionMadeBy.toShort())
                            putShort(entry.versionNeeded.toShort())
                            putShort(cleanFlags.toShort())
                            putShort(entry.method.toShort())
                            putShort(entry.modTime.toShort())
                            putShort(entry.modDate.toShort())
                            putInt(entry.crc32.toInt())
                            putInt(entry.compSize.toInt())
                            putInt(entry.uncompSize.toInt())
                            putShort(nameBytes.size.toShort())
                            putShort(0) // no padding extra in central directory
                            putShort(0) // comment length
                            putShort(0) // disk number
                            putShort(entry.internalAttr.toShort())
                            putInt(entry.externalAttr)
                            putInt(newLocalOff)
                        }.array()
                        cdOut.write(cd)
                        cdOut.write(nameBytes)
                    }

                    val cdBytes = cdOut.toByteArray()
                    val eocd = ByteBuffer.allocate(22).order(ByteOrder.LITTLE_ENDIAN).apply {
                        putInt(0x06054b50)
                        putShort(0)
                        putShort(0)
                        putShort(entriesByName.size.toShort())
                        putShort(entriesByName.size.toShort())
                        putInt(cdBytes.size)
                        putInt(writeOffset)
                        putShort(0)
                    }.array()
                    fos.write(cdBytes)
                    fos.write(eocd)
                    fos.flush()
                    fos.fd.sync()
                }

                if (!tmpOut.renameTo(outputFile)) {
                    tmpOut.copyTo(outputFile, overwrite = true)
                    tmpOut.delete()
                }

                call.resolve(
                    JSObject().apply {
                        put("packaged", true)
                        put("outputRelativePath", outputRel)
                        put("byteSize", outputFile.length())
                        put("sha256Hex", sha256Hex(outputFile))
                        put("entryCount", entriesByName.size)
                        put("replacedEntries", JSArray().apply { replacedEntries.forEach { put(it) } })
                        put("addedEntries", JSArray().apply { addedEntries.forEach { put(it) } })
                        put("strippedSignatureEntries", strippedCount)
                        put("overlayApplied", overlayApplied)
                        put("aligned", true)
                        put("alignNative16Kb", align16Kb)
                        put("alignedStoredCount", alignedStoredCount)
                        put("paddingBytesAdded", paddingAdded)
                        put("resourcesArscStored", resourcesArscStored)
                        put("nativeLibsAllStored", nativeLibsAllStored)
                        put("dexEntryNames", JSArray().apply { dexNamesWritten.forEach { put(it) } })
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("PACKAGE_APK_FAILED: ${err.message?.take(200) ?: err.javaClass.simpleName}", "PACKAGE_FAILED")
            }
        }
    }

    /**
     * Assembles scoped `.smali` files or directories into a DEX binary using
     * Google's pure-JVM `com.android.tools.smali.smali.Smali` assembler.
     */
    @PluginMethod
    fun assembleSmali(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val outputDexName = call.getString("outputDexRelativePath")?.trim() ?: "classes.dex"
        val smaliDirName = call.getString("smaliDirRelativePath")?.trim()
        val smaliPathsArr = call.getArray("smaliRelativePaths")
        val apiLevel = (call.getInt("apiLevel") ?: 26).coerceIn(14, 36)

        val outputFile = resolveScopedBuildFile(projectId, snapshotId, outputDexName) ?: run {
            call.reject("Invalid scoped outputDexRelativePath.", "INVALID_INPUT")
            return
        }

        val inputFiles = mutableListOf<String>()
        var discoveredSmaliCount = 0
        if (!smaliDirName.isNullOrBlank()) {
            val dir = resolveScopedBuildFile(projectId, snapshotId, smaliDirName) ?: run {
                call.reject("Invalid scoped smaliDirRelativePath.", "INVALID_INPUT")
                return
            }
            if (!dir.exists() || !dir.isDirectory) {
                call.reject("Smali directory \"$smaliDirName\" does not exist inside build snapshot.", "INVALID_INPUT")
                return
            }
            dir.walkTopDown().forEach { if (it.isFile && it.name.endsWith(".smali", ignoreCase = true)) discoveredSmaliCount += 1 }
            if (discoveredSmaliCount == 0) {
                call.reject("Smali directory \"$smaliDirName\" contains zero .smali files.", "INVALID_INPUT")
                return
            }
            inputFiles.add(dir.absolutePath)
        } else if (smaliPathsArr != null && smaliPathsArr.length() > 0) {
            if (smaliPathsArr.length() > maxSmaliInputs) {
                call.reject("Smali input count exceeds limit ($maxSmaliInputs).", "INVALID_INPUT")
                return
            }
            for (i in 0 until smaliPathsArr.length()) {
                val rel = smaliPathsArr.optString(i, "").trim()
                if (!rel.endsWith(".smali", ignoreCase = true)) {
                    call.reject("Non-Smali input rejected at index $i.", "INVALID_INPUT")
                    return
                }
                val resolved = resolveScopedBuildFile(projectId, snapshotId, rel) ?: run {
                    call.reject("Invalid scoped Smali path at index $i.", "INVALID_INPUT")
                    return
                }
                if (!resolved.exists() || !resolved.isFile) {
                    call.reject("Smali file \"$rel\" missing inside build snapshot at index $i.", "INVALID_INPUT")
                    return
                }
                inputFiles.add(resolved.absolutePath)
                discoveredSmaliCount += 1
            }
        } else {
            call.reject("Provide smaliDirRelativePath or smaliRelativePaths.", "INVALID_INPUT")
            return
        }

        buildExecutor.execute {
            try {
                outputFile.parentFile?.mkdirs()
                val tmpDex = File(outputFile.parentFile, ".${outputFile.name}.tmp")
                if (tmpDex.exists()) tmpDex.delete()

                val options = SmaliOptions()
                options.apiLevel = apiLevel
                options.outputDexFile = tmpDex.absolutePath
                options.jobs = maxOf(1, minOf(Runtime.getRuntime().availableProcessors(), 4))

                val ok = Smali.assemble(options, inputFiles)
                val tmpExists = tmpDex.exists()
                val tmpLen = if (tmpExists) tmpDex.length() else 0L
                val magicOk = tmpExists && hasValidDexHeader(tmpDex)
                if (!ok || !magicOk) {
                    tmpDex.delete()
                    call.reject(
                        "Smali assembly failed (ok=$ok, smaliCount=$discoveredSmaliCount, apiLevel=$apiLevel, tmpExists=$tmpExists, tmpBytes=$tmpLen, dexMagicValid=$magicOk).",
                        "SMALI_ASSEMBLY_FAILED"
                    )
                    return@execute
                }

                if (!tmpDex.renameTo(outputFile)) {
                    tmpDex.copyTo(outputFile, overwrite = true)
                    tmpDex.delete()
                }

                call.resolve(
                    JSObject().apply {
                        put("assembled", true)
                        put("apiLevel", apiLevel)
                        put("outputDexRelativePath", outputDexName)
                        put("byteSize", outputFile.length())
                        put("sha256Hex", sha256Hex(outputFile))
                        put("dexMagicValid", true)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("SMALI_ASSEMBLY_FAILED: ${err.message?.take(240) ?: err.javaClass.simpleName}", "SMALI_ASSEMBLY_FAILED")
            }
        }
    }

    /**
     * Disassembles a scoped `.dex` file into `.smali` sources using Google's
     * pure-JVM `com.android.tools.smali.baksmali.Baksmali`.
     */
    @PluginMethod
    fun disassembleDex(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val inputDexName = call.getString("inputDexRelativePath")?.trim() ?: ""
        val outputDirName = call.getString("outputDirRelativePath")?.trim() ?: "smali"
        val apiLevel = (call.getInt("apiLevel") ?: 26).coerceIn(14, 36)
        val classesArr = call.getArray("classes")

        if (inputDexName.endsWith(".apk", ignoreCase = true)) {
            call.reject(
                "Received APK path \"$inputDexName\" instead of a DEX entry. Pass \"staging/classes.dex\" (or \"classes2.dex\", etc.).",
                "INVALID_DEX"
            )
            return
        }
        val inputDex = resolveScopedBuildFile(projectId, snapshotId, inputDexName) ?: run {
            call.reject("Invalid scoped inputDexRelativePath.", "INVALID_INPUT")
            return
        }
        val outputDir = resolveScopedBuildFile(projectId, snapshotId, outputDirName) ?: run {
            call.reject("Invalid scoped outputDirRelativePath.", "INVALID_INPUT")
            return
        }
        if (!inputDex.exists()) {
            // If a plain DEX entry (e.g., classes.dex or staging/classes2.dex) wasn't extracted yet,
            // extract that single entry safely from staging/base.apk before running baksmali.
            val dexEntryName = inputDexName.removePrefix("staging/")
            val isSafeDexEntry = Regex("^classes[0-9]*\\.dex$").matches(dexEntryName)
            val baseApk = resolveScopedBuildFile(projectId, snapshotId, "staging/base.apk")
            if (isSafeDexEntry && baseApk != null && baseApk.exists() && baseApk.isFile) {
                try {
                    val maxDexBytes = 128L * 1024L * 1024L
                    ZipFile(baseApk).use { zip ->
                        val entry = zip.getEntry(dexEntryName)
                        if (entry != null && !entry.isDirectory) {
                            inputDex.parentFile?.mkdirs()
                            val tmp = File(inputDex.parentFile, ".${inputDex.name}.tmp")
                            var totalCopied = 0L
                            zip.getInputStream(entry).use { stream ->
                                FileOutputStream(tmp).use { out ->
                                    val buf = ByteArray(64 * 1024)
                                    while (true) {
                                        val read = stream.read(buf)
                                        if (read <= 0) break
                                        totalCopied += read
                                        if (totalCopied > maxDexBytes) {
                                            throw IllegalStateException("DEX entry exceeds 128 MiB extraction limit.")
                                        }
                                        out.write(buf, 0, read)
                                    }
                                    out.fd.sync()
                                }
                            }
                            if (!tmp.renameTo(inputDex)) {
                                tmp.copyTo(inputDex, overwrite = true)
                                tmp.delete()
                            }
                        }
                    }
                } catch (extractErr: Exception) {
                    call.reject(
                        "Failed extracting \"$dexEntryName\" from staging/base.apk: ${extractErr.message?.take(180) ?: extractErr.javaClass.simpleName}",
                        "INVALID_DEX"
                    )
                    return
                }
            }
        }
        if (!inputDex.exists() || !inputDex.isFile) {
            call.reject(
                "DEX file \"$inputDexName\" does not exist in snapshot (stage or extract it from staging/base.apk first).",
                "INVALID_DEX"
            )
            return
        }
        if (!hasValidDexHeader(inputDex)) {
            call.reject(
                "Input file \"$inputDexName\" (${inputDex.length()} bytes) does not have a valid DEX header.",
                "INVALID_DEX"
            )
            return
        }

        val classFilter: List<String>? = if (classesArr != null && classesArr.length() > 0) {
            (0 until minOf(classesArr.length(), maxSmaliInputs))
                .map { classesArr.optString(it, "").trim() }
                .filter { it.startsWith("L") && it.endsWith(";") }
                .takeIf { it.isNotEmpty() }
        } else {
            null
        }

        buildExecutor.execute {
            try {
                outputDir.mkdirs()
                val dexFile = DexFileFactory.loadDexFile(inputDex, Opcodes.forApi(apiLevel))
                val options = BaksmaliOptions()
                options.apiLevel = apiLevel
                val jobs = maxOf(1, minOf(Runtime.getRuntime().availableProcessors(), 4))
                val ok = Baksmali.disassembleDexFile(dexFile, outputDir, jobs, options, classFilter)
                if (!ok) {
                    call.reject("Baksmali disassembly reported errors.", "BAKSMALI_FAILED")
                    return@execute
                }
                var smaliCount = 0
                outputDir.walkTopDown().forEach { if (it.isFile && it.name.endsWith(".smali")) smaliCount += 1 }
                call.resolve(
                    JSObject().apply {
                        put("disassembled", true)
                        put("apiLevel", apiLevel)
                        put("outputDirRelativePath", outputDirName)
                        put("smaliFileCount", smaliCount)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("BAKSMALI_FAILED: ${err.message?.take(240) ?: err.javaClass.simpleName}", "BAKSMALI_FAILED")
            }
        }
    }

    /**
     * Reads a bounded UTF-8 text file (max 2 MiB) strictly inside
     * `rea_workspace/projects/<projectId>/builds/<snapshotId>/` (used to hydrate
     * full Google `baksmali` `.smali` output back into the editor and AI viewer).
     */
    @PluginMethod
    fun readBuildTextFile(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val relativePath = call.getString("relativePath")?.trim() ?: ""
        val target = resolveScopedBuildFile(projectId, snapshotId, relativePath) ?: run {
            call.reject("Invalid scoped relativePath.", "INVALID_INPUT")
            return
        }
        buildExecutor.execute {
            try {
                if (!target.exists() || !target.isFile) {
                    call.reject("Requested build file does not exist.", "FILE_NOT_FOUND")
                    return@execute
                }
                val maxBytes = 2L * 1024L * 1024L
                if (target.length() > maxBytes) {
                    call.reject("Build text file exceeds 2 MiB read limit.", "PAYLOAD_TOO_LARGE")
                    return@execute
                }
                val content = target.readText(Charsets.UTF_8)
                call.resolve(
                    JSObject().apply {
                        put("read", true)
                        put("relativePath", relativePath)
                        put("content", content)
                        put("byteSize", target.length())
                        put("sha256Hex", sha256Hex(target))
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("Failed reading build text file: ${err.javaClass.simpleName}", "READ_FAILED")
            }
        }
    }

    /**
     * Compiles Android XML/resource files via the real native `ReaAapt2Bridge` JNI boundary.
     * Validates workspace confinement, executes on `buildExecutor`, checks output files exist
     * and are non-empty, and preserves stable `AAPT2_*` error codes on failure.
     */
    @PluginMethod
    fun compileResources(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val operationId = call.getString("operationId")?.trim() ?: "aapt2_compile_${System.currentTimeMillis()}"
        val resourceRoot = call.getString("resourceRoot")?.trim() ?: "res"
        val outputDirectory = call.getString("outputDirectory")?.trim() ?: "compiled_res"
        val pseudoLocalize = call.getBoolean("pseudoLocalize", false) ?: false
        val timeoutMs = (call.getDouble("timeoutMs")?.toLong() ?: 120_000L).coerceIn(1_000L, 600_000L)
        val inputArr = call.getArray("inputFiles")

        if (!isSafeId(projectId) || !isSafeId(snapshotId)) {
            call.reject("Invalid projectId or snapshotId.", "AAPT2_INPUT_INVALID")
            return
        }
        if (inputArr == null || inputArr.length() == 0) {
            call.reject("inputFiles must contain at least one scoped resource file.", "AAPT2_INPUT_INVALID")
            return
        }
        val buildRoot = resolveScopedBuildFile(projectId, snapshotId, outputDirectory)?.let {
            File(workspaceRoot().canonicalFile, "projects/$projectId/builds/$snapshotId").canonicalFile
        } ?: run {
            call.reject("Invalid scoped outputDirectory.", "AAPT2_INPUT_INVALID")
            return
        }

        val inputList = ArrayList<String>(inputArr.length())
        for (i in 0 until inputArr.length()) {
            val rel = inputArr.optString(i, "").trim()
            if (resolveScopedBuildFile(projectId, snapshotId, rel) == null) {
                call.reject("Input resource path rejected at index $i.", "AAPT2_INPUT_INVALID")
                return
            }
            inputList.add(rel)
        }

        buildExecutor.execute {
            val res = ReaAapt2Bridge.compile(
                context = context,
                workspaceRoot = buildRoot,
                operationId = operationId,
                inputFiles = inputList.toTypedArray(),
                resourceRoot = resourceRoot,
                outputDirectory = outputDirectory,
                pseudoLocalize = pseudoLocalize,
                timeoutMs = timeoutMs,
            )
            if (!res.optBoolean("success", false)) {
                val errCode = res.optString("errorCode", "AAPT2_COMPILE_FAILED").ifBlank { "AAPT2_COMPILE_FAILED" }
                val message = res.optString("message", "On-device AAPT2 compile failed.")
                call.reject(message, errCode)
                return@execute
            }

            val outFilesArr = res.optJSONArray("outputFiles") ?: org.json.JSONArray()
            if (outFilesArr.length() == 0) {
                call.reject("AAPT2 compile returned no compiled .flat outputs.", "AAPT2_OUTPUT_INVALID")
                return@execute
            }
            val verifiedFiles = JSArray()
            val hashes = JSObject()
            for (i in 0 until outFilesArr.length()) {
                val rel = outFilesArr.optString(i, "")
                val f = resolveScopedBuildFile(projectId, snapshotId, rel)
                if (f == null || !f.exists() || !f.isFile || f.length() == 0L) {
                    call.reject("Compiled output failed validation: $rel", "AAPT2_OUTPUT_INVALID")
                    return@execute
                }
                verifiedFiles.put(rel)
                hashes.put(rel, sha256Hex(f))
            }

            call.resolve(
                JSObject().apply {
                    put("success", true)
                    put("operationId", res.optString("operationId", operationId))
                    put("stage", "COMPILE")
                    put("outputDirectory", outputDirectory)
                    put("compiledFiles", verifiedFiles)
                    put("outputSha256s", hashes)
                    put("diagnostics", res.optJSONArray("diagnostics") ?: org.json.JSONArray())
                    put("durationMs", res.optLong("durationMs", 0L))
                    put("version", res.optString("version", "unknown"))
                    put("abi", res.optString("abi", "unknown"))
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        }
    }

    /**
     * Links compiled `.flat` resource artifacts with `AndroidManifest.xml` and `android.jar`
     * via the real native `ReaAapt2Bridge` JNI boundary.
     */
    @PluginMethod
    fun linkResources(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val operationId = call.getString("operationId")?.trim() ?: "aapt2_link_${System.currentTimeMillis()}"
        val manifest = call.getString("manifest")?.trim() ?: ""
        val androidJar = call.getString("androidJar")?.trim() ?: ""
        val outputApk = call.getString("outputApk")?.trim() ?: "resources.ap_"
        val packageId = (call.getInt("packageId") ?: 127).coerceIn(1, 127)
        val minSdk = (call.getInt("minSdk") ?: 23).coerceIn(14, 36)
        val targetSdk = (call.getInt("targetSdk") ?: 35).coerceIn(minSdk, 36)
        val timeoutMs = (call.getDouble("timeoutMs")?.toLong() ?: 120_000L).coerceIn(1_000L, 600_000L)
        val compiledArr = call.getArray("compiledResourceFiles")

        if (!isSafeId(projectId) || !isSafeId(snapshotId)) {
            call.reject("Invalid projectId or snapshotId.", "AAPT2_INPUT_INVALID")
            return
        }
        if (compiledArr == null || compiledArr.length() == 0) {
            call.reject("compiledResourceFiles must be non-empty.", "AAPT2_INPUT_INVALID")
            return
        }
        if (
            resolveScopedBuildFile(projectId, snapshotId, manifest) == null ||
            resolveScopedBuildFile(projectId, snapshotId, androidJar) == null
        ) {
            call.reject("Invalid scoped manifest or androidJar path.", "AAPT2_INPUT_INVALID")
            return
        }
        val outFile = resolveScopedBuildFile(projectId, snapshotId, outputApk) ?: run {
            call.reject("Invalid scoped outputApk path.", "AAPT2_INPUT_INVALID")
            return
        }
        val buildRoot = File(workspaceRoot().canonicalFile, "projects/$projectId/builds/$snapshotId").canonicalFile

        val compiledList = ArrayList<String>(compiledArr.length())
        for (i in 0 until compiledArr.length()) {
            val rel = compiledArr.optString(i, "").trim()
            if (resolveScopedBuildFile(projectId, snapshotId, rel) == null) {
                call.reject("Compiled resource path rejected at index $i.", "AAPT2_INPUT_INVALID")
                return
            }
            compiledList.add(rel)
        }

        buildExecutor.execute {
            val res = ReaAapt2Bridge.link(
                context = context,
                workspaceRoot = buildRoot,
                operationId = operationId,
                compiledResourceFiles = compiledList.toTypedArray(),
                manifest = manifest,
                androidJar = androidJar,
                outputApk = outputApk,
                packageId = packageId,
                minSdk = minSdk,
                targetSdk = targetSdk,
                timeoutMs = timeoutMs,
            )
            if (!res.optBoolean("success", false)) {
                val errCode = res.optString("errorCode", "AAPT2_LINK_FAILED").ifBlank { "AAPT2_LINK_FAILED" }
                val message = res.optString("message", "On-device AAPT2 link failed.")
                call.reject(message, errCode)
                return@execute
            }
            if (!outFile.exists() || !outFile.isFile || outFile.length() == 0L) {
                call.reject("AAPT2 link output is missing or empty.", "AAPT2_OUTPUT_INVALID")
                return@execute
            }
            call.resolve(
                JSObject().apply {
                    put("success", true)
                    put("operationId", res.optString("operationId", operationId))
                    put("stage", "LINK")
                    put("outputApk", outputApk)
                    put("byteSize", outFile.length())
                    put("sha256Hex", sha256Hex(outFile))
                    put("diagnostics", res.optJSONArray("diagnostics") ?: org.json.JSONArray())
                    put("durationMs", res.optLong("durationMs", 0L))
                    put("version", res.optString("version", "unknown"))
                    put("abi", res.optString("abi", "unknown"))
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        }
    }

    @PluginMethod
    fun selfTestAapt2(call: PluginCall) {
        buildExecutor.execute {
            val force = call.getBoolean("forceRerun", true) ?: true
            call.resolve(ReaAapt2Bridge.runSelfTest(context, forceRerun = force))
        }
    }

    @PluginMethod
    fun cancelAapt2Operation(call: PluginCall) {
        val opId = call.getString("operationId")?.trim() ?: ""
        if (!isSafeId(opId)) {
            call.reject("Invalid operationId.", "AAPT2_INPUT_INVALID")
            return
        }
        val requested = ReaAapt2Bridge.cancel(context, opId)
        call.resolve(
            JSObject().apply {
                put("operationId", opId)
                put("cancellationRequested", requested)
                put(
                    "message",
                    if (requested) {
                        "Cancellation requested; active native AAPT2 call may finish before outputs are discarded."
                    } else {
                        "Unable to register cancellation because native AAPT2 library is unavailable."
                    },
                )
                put("evidenceType", "OBSERVED_DEVICE")
            }
        )
    }

    /**
     * Signs a scoped APK using Google's official pure-JVM `com.android.apksig.ApkSigner`
     * and immediately verifies the signed output with `ApkVerifier`.
     *
     * Custody modes:
     * - `ANDROID_KEYSTORE`: loads private key & cert chain directly from OS AndroidKeyStore (no passwords).
     * - `USER_KEYSTORE_FILE`: loads a PKCS12/JKS file inside the scoped build snapshot using ephemeral
     *   passwords immediately zeroed in memory inside a `finally` block.
     */
    @PluginMethod
    fun signApk(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val inputName = call.getString("inputRelativePath")?.trim() ?: ""
        val outputName = call.getString("outputRelativePath")?.trim() ?: ""
        val custodyMode = call.getString("custodyMode")?.trim()?.uppercase() ?: "ANDROID_KEYSTORE"
        val keyAlias = call.getString("keyAlias")?.trim() ?: ""
        val keystoreRel = call.getString("keystoreRelativePath")?.trim()
        val rawStorePass = call.getString("storePassword")
        val rawKeyPass = call.getString("keyPassword")
        val v1Enabled = call.getBoolean("v1SigningEnabled", true) ?: true
        val v2Enabled = call.getBoolean("v2SigningEnabled", true) ?: true
        val v3Enabled = call.getBoolean("v3SigningEnabled", true) ?: true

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
        if (keyAlias.isBlank() || keyAlias.length > 128) {
            call.reject("A valid keyAlias is required for APK signing.", "INVALID_INPUT")
            return
        }

        val storePassChars: CharArray? = rawStorePass?.toCharArray()
        val keyPassChars: CharArray? = rawKeyPass?.toCharArray() ?: storePassChars?.copyOf()

        buildExecutor.execute {
            try {
                val keyStore: KeyStore
                val privateKey: PrivateKey
                val certChain: List<X509Certificate>

                when (custodyMode) {
                    "ANDROID_KEYSTORE" -> {
                        keyStore = KeyStore.getInstance("AndroidKeyStore")
                        keyStore.load(null)
                        val entry = keyStore.getKey(keyAlias, null) as? PrivateKey
                            ?: run {
                                call.reject("Keystore alias not found or not a private signing key.", "KEYSTORE_ALIAS_MISSING")
                                return@execute
                            }
                        privateKey = entry
                        certChain = keyStore.getCertificateChain(keyAlias)
                            ?.filterIsInstance<X509Certificate>()
                            ?: emptyList()
                    }
                    "USER_KEYSTORE_FILE" -> {
                        if (keystoreRel.isNullOrBlank()) {
                            call.reject("keystoreRelativePath is required for USER_KEYSTORE_FILE mode.", "INVALID_INPUT")
                            return@execute
                        }
                        val ksFile = resolveScopedBuildFile(projectId, snapshotId, keystoreRel) ?: run {
                            call.reject("Invalid scoped keystoreRelativePath.", "INVALID_INPUT")
                            return@execute
                        }
                        if (!ksFile.exists() || !ksFile.isFile) {
                            call.reject("Keystore file not found inside build snapshot.", "KEYSTORE_MISSING")
                            return@execute
                        }
                        if (storePassChars == null || storePassChars.isEmpty()) {
                            call.reject("Ephemeral storePassword is required to unlock user keystore.", "INVALID_INPUT")
                            return@execute
                        }
                        val ksType = if (ksFile.name.endsWith(".jks", ignoreCase = true)) "JKS" else "PKCS12"
                        keyStore = try {
                            KeyStore.getInstance(ksType)
                        } catch (_: KeyStoreException) {
                            call.reject(
                                "Keystore format $ksType is not supported by this Android runtime. Convert to PKCS12 (.p12/.pfx).",
                                "KEYSTORE_FORMAT_UNSUPPORTED",
                            )
                            return@execute
                        }
                        FileInputStream(ksFile).use { fis ->
                            keyStore.load(fis, storePassChars)
                        }
                        val entry = keyStore.getKey(keyAlias, keyPassChars) as? PrivateKey
                            ?: run {
                                call.reject("Keystore alias not found or key password invalid.", "KEYSTORE_ALIAS_MISSING")
                                return@execute
                            }
                        privateKey = entry
                        certChain = keyStore.getCertificateChain(keyAlias)
                            ?.filterIsInstance<X509Certificate>()
                            ?: emptyList()
                    }
                    else -> {
                        call.reject("Unsupported signing custodyMode.", "INVALID_INPUT")
                        return@execute
                    }
                }

                if (certChain.isEmpty()) {
                    call.reject("Selected signing alias has no X.509 certificate chain.", "CERT_CHAIN_MISSING")
                    return@execute
                }

                outputFile.parentFile?.mkdirs()
                val tmpOut = File(outputFile.parentFile, ".${outputFile.name}.tmp")
                if (tmpOut.exists()) tmpOut.delete()

                val signerConfig = ApkSigner.SignerConfig.Builder(
                    keyAlias,
                    privateKey,
                    certChain,
                ).build()

                ApkSigner.Builder(listOf(signerConfig))
                    .setInputApk(inputFile)
                    .setOutputApk(tmpOut)
                    .setV1SigningEnabled(v1Enabled)
                    .setV2SigningEnabled(v2Enabled)
                    .setV3SigningEnabled(v3Enabled)
                    .build()
                    .sign()

                val verifyResult = ApkVerifier.Builder(tmpOut).build().verify()
                if (!verifyResult.isVerified) {
                    tmpOut.delete()
                    call.reject("Signed APK failed independent ApkVerifier check.", "SIGNATURE_VERIFICATION_FAILED")
                    return@execute
                }

                if (!tmpOut.renameTo(outputFile)) {
                    tmpOut.copyTo(outputFile, overwrite = true)
                    tmpOut.delete()
                }

                val schemes = JSArray().apply {
                    if (verifyResult.isVerifiedUsingV1Scheme) put("v1")
                    if (verifyResult.isVerifiedUsingV2Scheme) put("v2")
                    if (verifyResult.isVerifiedUsingV3Scheme) put("v3")
                    if (verifyResult.isVerifiedUsingV31Scheme) put("v3.1")
                }
                val firstCert = verifyResult.signerCertificates.firstOrNull()
                call.resolve(
                    JSObject().apply {
                        put("signed", true)
                        put("verifiedIndependently", true)
                        put("custodyMode", custodyMode)
                        put("outputRelativePath", outputName)
                        put("byteSize", outputFile.length())
                        put("sha256Hex", sha256Hex(outputFile))
                        put("signerCertSha256", firstCert?.let { certSha256Hex(it) } ?: "")
                        put("schemesApplied", schemes)
                        put("originalPrivateKeyRecoverable", false)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("SIGN_APK_FAILED: ${err.javaClass.simpleName}", "SIGN_FAILED")
            } finally {
                if (storePassChars != null) Arrays.fill(storePassChars, '\u0000')
                if (keyPassChars != null) Arrays.fill(keyPassChars, '\u0000')
            }
        }
    }

    /**
     * Independently verifies an APK signature using Google's `ApkVerifier`.
     */
    @PluginMethod
    fun verifyApk(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val targetName = call.getString("targetRelativePath")?.trim() ?: ""

        val targetFile = resolveScopedBuildFile(projectId, snapshotId, targetName) ?: run {
            call.reject("Invalid scoped targetRelativePath.", "INVALID_INPUT")
            return
        }
        if (!targetFile.exists() || !targetFile.isFile) {
            call.reject("Target APK does not exist inside build snapshot.", "INVALID_INPUT")
            return
        }

        buildExecutor.execute {
            try {
                val res = ApkVerifier.Builder(targetFile).build().verify()
                val schemes = JSArray().apply {
                    if (res.isVerifiedUsingV1Scheme) put("v1")
                    if (res.isVerifiedUsingV2Scheme) put("v2")
                    if (res.isVerifiedUsingV3Scheme) put("v3")
                    if (res.isVerifiedUsingV31Scheme) put("v3.1")
                }
                val certHex = res.signerCertificates.firstOrNull()?.let { certSha256Hex(it) }
                call.resolve(
                    JSObject().apply {
                        put("verified", res.isVerified)
                        put("signerCertSha256", certHex ?: "")
                        put("schemesApplied", schemes)
                        put("errorCount", res.errors.size)
                        put("warningCount", res.warnings.size)
                        put("byteSize", targetFile.length())
                        put("sha256Hex", sha256Hex(targetFile))
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("VERIFY_APK_FAILED: ${err.javaClass.simpleName}", "VERIFY_FAILED")
            }
        }
    }

    private fun formatIsoUtc(date: Date): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(date)
    }

    private fun buildAliasMetadata(ks: KeyStore, alias: String): JSObject {
        val isPrivateKey = try {
            ks.isKeyEntry(alias)
        } catch (_: Exception) {
            false
        }
        val cert = try {
            ks.getCertificate(alias) as? X509Certificate
        } catch (_: Exception) {
            null
        }
        return JSObject().apply {
            put("alias", alias)
            put("isPrivateKey", isPrivateKey)
            put("hasCertificate", cert != null)
            put("subjectDn", cert?.subjectX500Principal?.name ?: "")
            put("issuerDn", cert?.issuerX500Principal?.name ?: "")
            put("notBeforeIso", cert?.notBefore?.let { formatIsoUtc(it) } ?: "")
            put("notAfterIso", cert?.notAfter?.let { formatIsoUtc(it) } ?: "")
            put("certSha256", cert?.let { certSha256Hex(it) } ?: "")
            put("algorithm", cert?.publicKey?.algorithm ?: "")
        }
    }

    /**
     * Lists signing key aliases and public certificate metadata from either OS `AndroidKeyStore`
     * or an ephemeral user-supplied PKCS12/JKS keystore inside the scoped build snapshot.
     * Passwords are held only as `CharArray` for this call and zeroed in `finally`.
     */
    @PluginMethod
    fun listKeystoreAliases(call: PluginCall) {
        val custodyMode = call.getString("custodyMode")?.trim()?.uppercase(Locale.ROOT) ?: "ANDROID_KEYSTORE"
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val keystoreRel = call.getString("keystoreRelativePath")?.trim()
        val storePassChars: CharArray? = call.getString("storePassword")?.toCharArray()

        buildExecutor.execute {
            try {
                val ks: KeyStore
                val keystoreType: String
                when (custodyMode) {
                    "ANDROID_KEYSTORE" -> {
                        ks = KeyStore.getInstance("AndroidKeyStore")
                        ks.load(null)
                        keystoreType = "AndroidKeyStore"
                    }
                    "USER_KEYSTORE_FILE" -> {
                        if (keystoreRel.isNullOrBlank()) {
                            call.reject("keystoreRelativePath is required for USER_KEYSTORE_FILE mode.", "INVALID_INPUT")
                            return@execute
                        }
                        val ksFile = resolveScopedBuildFile(projectId, snapshotId, keystoreRel) ?: run {
                            call.reject("Invalid scoped keystoreRelativePath.", "INVALID_INPUT")
                            return@execute
                        }
                        if (!ksFile.exists() || !ksFile.isFile) {
                            call.reject("Keystore file not found inside build snapshot.", "KEYSTORE_MISSING")
                            return@execute
                        }
                        if (storePassChars == null || storePassChars.isEmpty()) {
                            call.reject("Ephemeral storePassword is required to inspect user keystore.", "INVALID_INPUT")
                            return@execute
                        }
                        keystoreType = if (ksFile.name.endsWith(".jks", ignoreCase = true)) "JKS" else "PKCS12"
                        ks = try {
                            KeyStore.getInstance(keystoreType)
                        } catch (_: KeyStoreException) {
                            call.reject(
                                "Keystore format $keystoreType is not supported by this Android runtime. Convert to PKCS12 (.p12/.pfx).",
                                "KEYSTORE_FORMAT_UNSUPPORTED",
                            )
                            return@execute
                        }
                        FileInputStream(ksFile).use { fis ->
                            ks.load(fis, storePassChars)
                        }
                    }
                    else -> {
                        call.reject("Unsupported keystore custodyMode.", "INVALID_INPUT")
                        return@execute
                    }
                }

                val aliases = JSArray()
                val enumAliases = ks.aliases()
                while (enumAliases.hasMoreElements()) {
                    val alias = enumAliases.nextElement()
                    aliases.put(buildAliasMetadata(ks, alias))
                }
                call.resolve(
                    JSObject().apply {
                        put("custodyMode", custodyMode)
                        put("keystoreType", keystoreType)
                        put("aliases", aliases)
                        put("originalPrivateKeyRecoverable", false)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("LIST_KEYSTORE_ALIASES_FAILED: ${err.javaClass.simpleName}", "KEYSTORE_READ_FAILED")
            } finally {
                if (storePassChars != null) Arrays.fill(storePassChars, '\u0000')
            }
        }
    }

    /**
     * Generates a non-exportable signing keypair and self-signed X.509 certificate
     * directly inside OS `AndroidKeyStore`.
     */
    @PluginMethod
    fun generateKeystoreKey(call: PluginCall) {
        val keyAlias = call.getString("keyAlias")?.trim() ?: ""
        val rawAlg = call.getString("algorithm")?.trim()?.uppercase(Locale.ROOT) ?: "RSA"
        val requestedSize = call.getInt("keySize") ?: if (rawAlg == "EC") 256 else 2048
        val validityDays = (call.getInt("validityDays") ?: 365).coerceIn(1, 3650)
        val rawCn = call.getString("commonName")?.trim().orEmpty()
        val overwrite = call.getBoolean("overwrite", false) ?: false

        if (!safeAliasRegex.matches(keyAlias)) {
            call.reject("keyAlias must be 2-64 characters matching [A-Za-z0-9._-].", "INVALID_INPUT")
            return
        }
        val algorithm = when (rawAlg) {
            "RSA" -> KeyProperties.KEY_ALGORITHM_RSA
            "EC" -> KeyProperties.KEY_ALGORITHM_EC
            else -> {
                call.reject("Unsupported key algorithm (use RSA or EC).", "INVALID_INPUT")
                return
            }
        }
        val keySize = if (algorithm == KeyProperties.KEY_ALGORITHM_RSA) {
            if (requestedSize in listOf(2048, 3072, 4096)) requestedSize else 2048
        } else {
            256
        }
        val safeCn = rawCn.replace(Regex("[^A-Za-z0-9 ._-]"), "").trim().take(64).ifBlank { "REA Local Signing" }

        buildExecutor.execute {
            try {
                val ks = KeyStore.getInstance("AndroidKeyStore")
                ks.load(null)
                if (ks.containsAlias(keyAlias)) {
                    if (!overwrite) {
                        call.reject("Keystore alias already exists.", "ALIAS_ALREADY_EXISTS")
                        return@execute
                    }
                    ks.deleteEntry(keyAlias)
                }

                val now = Date()
                val notAfter = Date(now.time + validityDays.toLong() * 86_400_000L)
                val serial = BigInteger(64, SecureRandom()).abs().add(BigInteger.ONE)
                val specBuilder = KeyGenParameterSpec.Builder(
                    keyAlias,
                    KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
                )
                    .setKeySize(keySize)
                    .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA512)
                    .setCertificateSubject(X500Principal("CN=$safeCn"))
                    .setCertificateSerialNumber(serial)
                    .setCertificateNotBefore(now)
                    .setCertificateNotAfter(notAfter)

                if (algorithm == KeyProperties.KEY_ALGORITHM_RSA) {
                    specBuilder.setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                }

                val generator = KeyPairGenerator.getInstance(algorithm, "AndroidKeyStore")
                generator.initialize(specBuilder.build())
                generator.generateKeyPair()

                val refreshed = KeyStore.getInstance("AndroidKeyStore")
                refreshed.load(null)
                val cert = refreshed.getCertificate(keyAlias) as? X509Certificate
                if (cert == null) {
                    call.reject("Generated alias is missing its X.509 certificate.", "KEY_GENERATION_FAILED")
                    return@execute
                }
                call.resolve(
                    JSObject().apply {
                        put("generated", true)
                        put("custodyMode", "ANDROID_KEYSTORE")
                        put("keyAlias", keyAlias)
                        put("algorithm", rawAlg)
                        put("keySize", keySize)
                        put("subjectDn", cert.subjectX500Principal.name)
                        put("certSha256", certSha256Hex(cert))
                        put("notBeforeIso", formatIsoUtc(cert.notBefore))
                        put("notAfterIso", formatIsoUtc(cert.notAfter))
                        put("originalPrivateKeyRecoverable", false)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("KEY_GENERATION_FAILED: ${err.javaClass.simpleName}", "KEY_GENERATION_FAILED")
            }
        }
    }

    /**
     * Validates and imports a user-supplied PKCS12 (.p12/.pfx) or JKS (.jks) keystore
     * into the scoped build snapshot `keystores/` directory. The storePassword is used
     * strictly in memory to verify the file and zeroed in `finally` — never persisted.
     */
    @PluginMethod
    fun importKeystoreFile(call: PluginCall) {
        val projectId = call.getString("projectId")?.trim() ?: ""
        val snapshotId = call.getString("snapshotId")?.trim() ?: ""
        val sourceRel = call.getString("sourceRelativePath")?.trim()?.takeIf { it.isNotEmpty() }
        val dataBase64 = call.getString("dataBase64")?.trim()?.takeIf { it.isNotEmpty() }
        val rawTargetName = call.getString("targetFileName")?.trim().orEmpty()
        val storePassChars: CharArray? = call.getString("storePassword")?.toCharArray()

        if (!isSafeId(projectId) || !isSafeId(snapshotId)) {
            if (storePassChars != null) Arrays.fill(storePassChars, '\u0000')
            call.reject("Invalid projectId or snapshotId.", "INVALID_INPUT")
            return
        }
        if (storePassChars == null || storePassChars.isEmpty()) {
            call.reject("Ephemeral storePassword is required to validate imported keystore.", "INVALID_INPUT")
            return
        }
        if (sourceRel == null && dataBase64 == null) {
            Arrays.fill(storePassChars, '\u0000')
            call.reject("Provide sourceRelativePath or dataBase64.", "INVALID_INPUT")
            return
        }

        val fallbackName = sourceRel?.substringAfterLast('/') ?: "imported.p12"
        val cleanName = rawTargetName.ifBlank { fallbackName }
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
            .take(80)
        val lowerName = cleanName.lowercase(Locale.ROOT)
        if (!lowerName.endsWith(".p12") && !lowerName.endsWith(".pfx") && !lowerName.endsWith(".jks")) {
            Arrays.fill(storePassChars, '\u0000')
            call.reject("Keystore filename must end with .p12, .pfx, or .jks.", "INVALID_INPUT")
            return
        }

        val destRel = "keystores/$cleanName"
        val destFile = resolveScopedBuildFile(projectId, snapshotId, destRel) ?: run {
            Arrays.fill(storePassChars, '\u0000')
            call.reject("Invalid scoped destination keystore path.", "INVALID_INPUT")
            return
        }
        val sourceFile = if (sourceRel != null) {
            resolveScopedBuildFile(projectId, snapshotId, sourceRel) ?: run {
                Arrays.fill(storePassChars, '\u0000')
                call.reject("Invalid scoped sourceRelativePath.", "INVALID_INPUT")
                return
            }
        } else {
            null
        }

        buildExecutor.execute {
            try {
                val rawBytes: ByteArray = if (sourceFile != null) {
                    if (!sourceFile.exists() || !sourceFile.isFile) {
                        call.reject("Source keystore file does not exist inside build snapshot.", "KEYSTORE_MISSING")
                        return@execute
                    }
                    if (sourceFile.length() > maxImportKeystoreBytes.toLong()) {
                        call.reject("Keystore file exceeds 256 KiB import limit.", "PAYLOAD_TOO_LARGE")
                        return@execute
                    }
                    sourceFile.readBytes()
                } else {
                    val decoded = try {
                        android.util.Base64.decode(dataBase64!!, android.util.Base64.DEFAULT)
                    } catch (_: IllegalArgumentException) {
                        call.reject("Invalid base64 keystore payload.", "INVALID_INPUT")
                        return@execute
                    }
                    if (decoded.isEmpty() || decoded.size > maxImportKeystoreBytes) {
                        call.reject("Keystore payload size out of allowed bounds (1..262144 bytes).", "PAYLOAD_TOO_LARGE")
                        return@execute
                    }
                    decoded
                }

                val keystoreType = if (lowerName.endsWith(".jks")) "JKS" else "PKCS12"
                val ks = try {
                    KeyStore.getInstance(keystoreType)
                } catch (_: KeyStoreException) {
                    call.reject(
                        "Keystore format $keystoreType is not supported by this Android runtime. Convert to PKCS12 (.p12/.pfx).",
                        "KEYSTORE_FORMAT_UNSUPPORTED",
                    )
                    return@execute
                }
                ByteArrayInputStream(rawBytes).use { bis ->
                    ks.load(bis, storePassChars)
                }

                val aliases = JSArray()
                var privateKeyCount = 0
                val enumAliases = ks.aliases()
                while (enumAliases.hasMoreElements()) {
                    val alias = enumAliases.nextElement()
                    val meta = buildAliasMetadata(ks, alias)
                    if (meta.optBoolean("isPrivateKey", false)) privateKeyCount += 1
                    aliases.put(meta)
                }
                if (privateKeyCount == 0) {
                    call.reject("Keystore contains no private signing key entries.", "KEYSTORE_ALIAS_MISSING")
                    return@execute
                }

                destFile.parentFile?.mkdirs()
                val tmpDest = File(destFile.parentFile, ".${destFile.name}.tmp")
                FileOutputStream(tmpDest).use { fos ->
                    fos.write(rawBytes)
                    fos.flush()
                    fos.fd.sync()
                }
                if (!tmpDest.renameTo(destFile)) {
                    tmpDest.copyTo(destFile, overwrite = true)
                    tmpDest.delete()
                }

                call.resolve(
                    JSObject().apply {
                        put("imported", true)
                        put("custodyMode", "USER_KEYSTORE_FILE")
                        put("keystoreRelativePath", destRel)
                        put("keystoreType", keystoreType)
                        put("byteSize", destFile.length())
                        put("sha256Hex", sha256Hex(destFile))
                        put("aliases", aliases)
                        put("originalPrivateKeyRecoverable", false)
                        put("evidenceType", "OBSERVED_DEVICE")
                    }
                )
            } catch (err: Exception) {
                call.reject("IMPORT_KEYSTORE_FAILED: ${err.javaClass.simpleName}", "KEYSTORE_IMPORT_FAILED")
            } finally {
                if (storePassChars != null) Arrays.fill(storePassChars, '\u0000')
            }
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("checkToolchain")
                put("zipAlignApk")
                put("packageApk")
                put("assembleSmali")
                put("disassembleDex")
                put("readBuildTextFile")
                put("compileResources")
                put("linkResources")
                put("selfTestAapt2")
                put("cancelAapt2Operation")
                put("listKeystoreAliases")
                put("generateKeystoreKey")
                put("importKeystoreFile")
                put("signApk")
                put("verifyApk")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaApkBuilder")
                    put("pluginVersion", PLUGIN_VERSION)
                    put("contractVersion", 4)
                    put("state", "READY")
                    put("safeMessage", "Native packageApk, zipalign, smali/baksmali, dual keystore management, apksig, and readBuildTextFile ready; AAPT2 compile/link use real ReaAapt2Bridge JNI self-tests.")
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
        private const val PLUGIN_VERSION = "2.1.0"
    }
}
