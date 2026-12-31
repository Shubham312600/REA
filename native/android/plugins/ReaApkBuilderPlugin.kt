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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.util.Arrays
import java.util.concurrent.Executors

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
    private val maxRelativePathLength = 256
    private val maxSmaliInputs = 512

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
        if (!smaliDirName.isNullOrBlank()) {
            val dir = resolveScopedBuildFile(projectId, snapshotId, smaliDirName) ?: run {
                call.reject("Invalid scoped smaliDirRelativePath.", "INVALID_INPUT")
                return
            }
            if (!dir.exists() || !dir.isDirectory) {
                call.reject("Smali directory does not exist inside build snapshot.", "INVALID_INPUT")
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
                    call.reject("Smali file missing inside build snapshot at index $i.", "INVALID_INPUT")
                    return
                }
                inputFiles.add(resolved.absolutePath)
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
                if (!ok || !hasValidDexHeader(tmpDex)) {
                    tmpDex.delete()
                    call.reject("Smali assembly failed or produced an invalid DEX header.", "SMALI_ASSEMBLY_FAILED")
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

        val inputDex = resolveScopedBuildFile(projectId, snapshotId, inputDexName) ?: run {
            call.reject("Invalid scoped inputDexRelativePath.", "INVALID_INPUT")
            return
        }
        val outputDir = resolveScopedBuildFile(projectId, snapshotId, outputDirName) ?: run {
            call.reject("Invalid scoped outputDirRelativePath.", "INVALID_INPUT")
            return
        }
        if (!hasValidDexHeader(inputDex)) {
            call.reject("Input file is missing or not a valid DEX binary.", "INVALID_DEX")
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
                        keyStore = KeyStore.getInstance(ksType)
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

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val supported = JSArray().apply {
                put("checkToolchain")
                put("zipAlignApk")
                put("assembleSmali")
                put("disassembleDex")
                put("readBuildTextFile")
                put("compileResources")
                put("linkResources")
                put("selfTestAapt2")
                put("cancelAapt2Operation")
                put("signApk")
                put("verifyApk")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaApkBuilder")
                    put("pluginVersion", PLUGIN_VERSION)
                    put("contractVersion", 3)
                    put("state", "READY")
                    put("safeMessage", "Native zipalign, smali/baksmali, apksig, and readBuildTextFile ready; AAPT2 compile/link use real ReaAapt2Bridge JNI self-tests.")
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
        private const val PLUGIN_VERSION = "2.0.0"
    }
}
