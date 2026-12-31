package com.aistudio.apkinspector.vkmqtr.plugins

import android.content.Context
import android.os.Build
import com.getcapacitor.JSObject
import java.io.File
import java.util.UUID

/**
 * Kotlin JNI bridge to the Android-compatible native `librea_aapt2.so` library.
 *
 * Truth invariants:
 * - Never equates file presence with readiness.
 * - Reports layered readiness states backed by actual `System.loadLibrary("rea_aapt2")`,
 *   JNI initialization, and runtime compile/link self-tests in an isolated temporary directory.
 * - Never substitutes a host executable or fakes success.
 */
object ReaAapt2Bridge {

    private const val LIB_BASE_NAME = "rea_aapt2"
    private const val LIB_FILE_NAME = "librea_aapt2.so"
    private val SUPPORTED_ABIS = setOf("arm64-v8a", "armeabi-v7a", "x86_64")

    @Volatile
    private var cachedLoadAttempted = false

    @Volatile
    private var cachedLibraryLoaded = false

    @Volatile
    private var cachedLoadError: String? = null

    @Volatile
    private var cachedSelfTestJson: JSObject? = null

    @JvmStatic
    private external fun nativeInitialize(): Boolean

    @JvmStatic
    private external fun nativeGetVersion(): String

    @JvmStatic
    private external fun nativeCancel(operationId: String): Boolean

    @JvmStatic
    private external fun nativeCompile(
        workspaceRoot: String,
        operationId: String,
        inputFiles: Array<String>,
        resourceRoot: String,
        outputDirectory: String,
        pseudoLocalize: Boolean,
        timeoutMs: Long,
    ): String

    @JvmStatic
    private external fun nativeLink(
        workspaceRoot: String,
        operationId: String,
        compiledResourceFiles: Array<String>,
        manifest: String,
        androidJar: String,
        outputApk: String,
        packageId: Int,
        minSdk: Int,
        targetSdk: Int,
        timeoutMs: Long,
    ): String

    @JvmStatic
    private external fun nativeSelfTest(tempWorkspaceRoot: String): String

    private fun primaryAbi(): String =
        Build.SUPPORTED_ABIS.firstOrNull()?.trim().takeUnless { it.isNullOrEmpty() } ?: "unknown"

    private fun hasPackagedLibrary(context: Context): Boolean = try {
        val dir = context.applicationInfo.nativeLibraryDir ?: return false
        val target = File(dir, LIB_FILE_NAME)
        target.exists() && target.isFile && target.canRead()
    } catch (_: Throwable) {
        false
    }

    @Synchronized
    private fun ensureLibraryLoaded(): Boolean {
        if (cachedLoadAttempted) return cachedLibraryLoaded
        cachedLoadAttempted = true
        return try {
            System.loadLibrary(LIB_BASE_NAME)
            cachedLibraryLoaded = true
            cachedLoadError = null
            true
        } catch (err: UnsatisfiedLinkError) {
            cachedLibraryLoaded = false
            cachedLoadError = err.message?.take(240) ?: "UnsatisfiedLinkError"
            false
        } catch (err: Throwable) {
            cachedLibraryLoaded = false
            cachedLoadError = err.javaClass.simpleName
            false
        }
    }

    private fun buildStatusObject(
        state: String,
        packagedForDeviceAbi: Boolean,
        libraryLoadable: Boolean,
        jniInitialized: Boolean,
        compileSelfTestPassed: Boolean,
        linkSelfTestPassed: Boolean,
        version: String?,
        abi: String?,
        failureCode: String?,
        message: String,
    ): JSObject = JSObject().apply {
        put("state", state)
        put("packagedForDeviceAbi", packagedForDeviceAbi)
        put("libraryLoadable", libraryLoadable)
        put("jniInitialized", jniInitialized)
        put("compileSelfTestPassed", compileSelfTestPassed)
        put("linkSelfTestPassed", linkSelfTestPassed)
        put("localResourceCompileReady", compileSelfTestPassed)
        put("localResourceLinkReady", linkSelfTestPassed)
        put("version", version ?: JSONObjectNull)
        put("abi", abi ?: JSONObjectNull)
        put("failureCode", failureCode ?: JSONObjectNull)
        put("message", message)
    }

    private val JSONObjectNull = org.json.JSONObject.NULL

    @Synchronized
    fun runSelfTest(context: Context, forceRerun: Boolean = false): JSObject {
        if (!forceRerun) {
            cachedSelfTestJson?.let { return it }
        }
        val abi = primaryAbi()
        if (!SUPPORTED_ABIS.contains(abi)) {
            val res = buildStatusObject(
                state = "UNSUPPORTED_ABI",
                packagedForDeviceAbi = false,
                libraryLoadable = false,
                jniInitialized = false,
                compileSelfTestPassed = false,
                linkSelfTestPassed = false,
                version = null,
                abi = abi,
                failureCode = "AAPT2_UNSUPPORTED_ABI",
                message = "Device ABI '$abi' is not in the supported AAPT2 ABI matrix (arm64-v8a, armeabi-v7a, x86_64).",
            )
            cachedSelfTestJson = res
            return res
        }

        val packaged = hasPackagedLibrary(context)
        if (!packaged) {
            val res = buildStatusObject(
                state = "NOT_PACKAGED",
                packagedForDeviceAbi = false,
                libraryLoadable = false,
                jniInitialized = false,
                compileSelfTestPassed = false,
                linkSelfTestPassed = false,
                version = null,
                abi = abi,
                failureCode = "AAPT2_NOT_PACKAGED",
                message = "Android-compatible librea_aapt2.so is not packaged for ABI '$abi'.",
            )
            cachedSelfTestJson = res
            return res
        }

        if (!ensureLibraryLoaded()) {
            val res = buildStatusObject(
                state = "LIBRARY_LOAD_FAILED",
                packagedForDeviceAbi = true,
                libraryLoadable = false,
                jniInitialized = false,
                compileSelfTestPassed = false,
                linkSelfTestPassed = false,
                version = null,
                abi = abi,
                failureCode = "AAPT2_LIBRARY_LOAD_FAILED",
                message = "Packaged librea_aapt2.so could not be loaded: ${cachedLoadError ?: "linker error"}.",
            )
            cachedSelfTestJson = res
            return res
        }

        val tempDir = File(context.cacheDir, "rea_aapt2_selftest_${UUID.randomUUID().toString().take(8)}")
        return try {
            tempDir.mkdirs()
            val raw = nativeSelfTest(tempDir.canonicalPath)
            val json = org.json.JSONObject(raw)
            val jniInit = json.optBoolean("jniInitialized", false)
            val compileOk = json.optBoolean("compilePassed", false)
            val linkOk = json.optBoolean("linkPassed", false)
            val failureCode = json.optString("failureCode").takeIf { it.isNotBlank() && it != "null" }
            val version = json.optString("version").takeIf { it.isNotBlank() && it != "null" }
            val msg = json.optString("message", "AAPT2 self-test completed.")
            val state = when {
                !jniInit -> "JNI_INITIALIZATION_FAILED"
                failureCode == "AAPT2_NOT_PACKAGED" -> "NOT_PACKAGED"
                failureCode == "AAPT2_BACKEND_NOT_LINKED" -> "BACKEND_NOT_LINKED"
                failureCode == "AAPT2_REVISION_MISMATCH" -> "REVISION_MISMATCH"
                compileOk && linkOk -> "LOCAL_RESOURCE_TOOLCHAIN_READY"
                compileOk && !linkOk -> "LINK_SELF_TEST_FAILED"
                else -> "COMPILE_SELF_TEST_FAILED"
            }
            val res = buildStatusObject(
                state = state,
                packagedForDeviceAbi = failureCode != "AAPT2_NOT_PACKAGED",
                libraryLoadable = true,
                jniInitialized = jniInit,
                compileSelfTestPassed = compileOk,
                linkSelfTestPassed = linkOk,
                version = version,
                abi = abi,
                failureCode = failureCode,
                message = msg,
            )
            cachedSelfTestJson = res
            res
        } catch (err: Throwable) {
            val res = buildStatusObject(
                state = "JNI_INITIALIZATION_FAILED",
                packagedForDeviceAbi = true,
                libraryLoadable = true,
                jniInitialized = false,
                compileSelfTestPassed = false,
                linkSelfTestPassed = false,
                version = null,
                abi = abi,
                failureCode = "AAPT2_JNI_INIT_FAILED",
                message = "AAPT2 JNI self-test failed: ${err.javaClass.simpleName}.",
            )
            cachedSelfTestJson = res
            res
        } finally {
            try {
                tempDir.deleteRecursively()
            } catch (_: Throwable) {
                // Ignore temp cleanup errors.
            }
        }
    }

    fun compile(
        context: Context,
        workspaceRoot: File,
        operationId: String,
        inputFiles: Array<String>,
        resourceRoot: String,
        outputDirectory: String,
        pseudoLocalize: Boolean,
        timeoutMs: Long,
    ): org.json.JSONObject {
        val status = runSelfTest(context)
        if (!status.optBoolean("localResourceCompileReady", false)) {
            return org.json.JSONObject().apply {
                put("success", false)
                put("operationId", operationId)
                put("stage", "COMPILE")
                put("errorCode", status.optString("failureCode", "AAPT2_BACKEND_NOT_LINKED"))
                put("message", status.optString("message", "On-device AAPT2 compile backend is not ready."))
                put("diagnostics", org.json.JSONArray())
                put("outputFiles", org.json.JSONArray())
                put("durationMs", 0L)
                put("version", status.opt("version") ?: org.json.JSONObject.NULL)
                put("abi", status.optString("abi", primaryAbi()))
                put("cancellationRequested", false)
            }
        }
        return org.json.JSONObject(
            nativeCompile(
                workspaceRoot.canonicalPath,
                operationId,
                inputFiles,
                resourceRoot,
                outputDirectory,
                pseudoLocalize,
                timeoutMs,
            ),
        )
    }

    fun link(
        context: Context,
        workspaceRoot: File,
        operationId: String,
        compiledResourceFiles: Array<String>,
        manifest: String,
        androidJar: String,
        outputApk: String,
        packageId: Int,
        minSdk: Int,
        targetSdk: Int,
        timeoutMs: Long,
    ): org.json.JSONObject {
        val status = runSelfTest(context)
        if (!status.optBoolean("localResourceLinkReady", false)) {
            return org.json.JSONObject().apply {
                put("success", false)
                put("operationId", operationId)
                put("stage", "LINK")
                put("errorCode", status.optString("failureCode", "AAPT2_BACKEND_NOT_LINKED"))
                put("message", status.optString("message", "On-device AAPT2 link backend is not ready."))
                put("diagnostics", org.json.JSONArray())
                put("outputFiles", org.json.JSONArray())
                put("durationMs", 0L)
                put("version", status.opt("version") ?: org.json.JSONObject.NULL)
                put("abi", status.optString("abi", primaryAbi()))
                put("cancellationRequested", false)
            }
        }
        return org.json.JSONObject(
            nativeLink(
                workspaceRoot.canonicalPath,
                operationId,
                compiledResourceFiles,
                manifest,
                androidJar,
                outputApk,
                packageId,
                minSdk,
                targetSdk,
                timeoutMs,
            ),
        )
    }

    fun cancel(context: Context, operationId: String): Boolean {
        if (!hasPackagedLibrary(context) || !ensureLibraryLoaded()) return false
        return try {
            nativeCancel(operationId)
        } catch (_: Throwable) {
            false
        }
    }
}
