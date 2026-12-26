package com.aistudio.apkinspector.vkmqtr.services

import android.content.Context
import android.os.Build
import android.os.IBinder
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import rikka.shizuku.ShizukuBinderWrapper
import rikka.shizuku.SystemServiceHelper
import java.util.concurrent.atomic.AtomicReference

/**
 * Pure typed support module for ReaShizukuPlugin:
 * - Mirrors TypeScript OPERATION_REGISTRY (fixed 8 allowlisted ops, zero shell strings).
 * - Mirrors TypeScript executionRedaction.ts rules for bounded logcat and audit args.
 * - Provides an optional typed log-reader hook (no READ_LOGS permission, no shell spawning).
 * - Wraps typed hidden ActivityManager binder calls via ShizukuBinderWrapper and fails
 *   honestly with UNSUPPORTED_ON_DEVICE when blocked by Android version, OEM, or SELinux.
 */

enum class ShizukuOperationConfirmation {
    NONE,
    EXPLICIT_CONFIRM,
    STRONG_CONFIRM,
}

data class ReaShizukuOperationSpec(
    val id: String,
    val capabilityId: String,
    val minMode: String,
    val confirmation: ShizukuOperationConfirmation,
    val disabledByDefault: Boolean,
    val maxTimeoutMs: Int,
    val maxResponseBytes: Int,
    val supportsCancellation: Boolean,
    val allowedKeys: Set<String>,
    val defaultEvidenceType: String,
)

object ReaShizukuOperationRegistry {
    const val MAX_LOGCAT_LINES = 200
    const val DEFAULT_LOGCAT_LINES = 100
    const val MAX_LOGCAT_BYTES = 128 * 1024
    const val MAX_LOG_LINE_LENGTH = 2048
    const val MAX_LAUNCHER_APPS = 250

    val PACKAGE_NAME_RE = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
    val COMPONENT_CLASS_RE = Regex("^\\.?[A-Za-z][A-Za-z0-9_.$]{0,200}$")
    val LOG_LEVELS = setOf("V", "D", "I", "W", "E", "F")

    private val FORBIDDEN_PAYLOAD_KEYS = setOf(
        "command",
        "shell",
        "script",
        "cmd",
        "rawcommand",
        "raw_command",
        "exec",
        "args",
        "argv",
        "password",
        "passwd",
        "secret",
        "token",
        "accesstoken",
        "access_token",
        "refreshtoken",
        "refresh_token",
        "apikey",
        "api_key",
        "cookie",
        "authorization",
        "otp",
        "pin",
        "passcode",
        "rootpassword",
        "magiskpassword",
        "keystore",
        "keystorebase64",
        "privatekey",
        "private_key",
    )

    val SPECS: Map<String, ReaShizukuOperationSpec> = linkedMapOf(
        "PACKAGE_LIST_LAUNCHER_VISIBLE" to ReaShizukuOperationSpec(
            id = "PACKAGE_LIST_LAUNCHER_VISIBLE",
            capabilityId = "PACKAGE_LIST_LAUNCHER",
            minMode = "STANDARD",
            confirmation = ShizukuOperationConfirmation.NONE,
            disabledByDefault = false,
            maxTimeoutMs = 10_000,
            maxResponseBytes = 256 * 1024,
            supportsCancellation = true,
            allowedKeys = setOf("includeSystem"),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
        "PACKAGE_GET_DETAILS" to ReaShizukuOperationSpec(
            id = "PACKAGE_GET_DETAILS",
            capabilityId = "PACKAGE_DETAILS_READ",
            minMode = "STANDARD",
            confirmation = ShizukuOperationConfirmation.NONE,
            disabledByDefault = false,
            maxTimeoutMs = 8_000,
            maxResponseBytes = 64 * 1024,
            supportsCancellation = true,
            allowedKeys = setOf("packageName"),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
        "PACKAGE_INSTALL_STATUS" to ReaShizukuOperationSpec(
            id = "PACKAGE_INSTALL_STATUS",
            capabilityId = "PACKAGE_INSTALL_STATUS",
            minMode = "STANDARD",
            confirmation = ShizukuOperationConfirmation.NONE,
            disabledByDefault = false,
            maxTimeoutMs = 8_000,
            maxResponseBytes = 32 * 1024,
            supportsCancellation = false,
            allowedKeys = setOf("sessionId"),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
        "PACKAGE_FORCE_STOP_SELECTED" to ReaShizukuOperationSpec(
            id = "PACKAGE_FORCE_STOP_SELECTED",
            capabilityId = "PACKAGE_FORCE_STOP",
            minMode = "SHIZUKU_ADB",
            confirmation = ShizukuOperationConfirmation.EXPLICIT_CONFIRM,
            disabledByDefault = false,
            maxTimeoutMs = 10_000,
            maxResponseBytes = 16 * 1024,
            supportsCancellation = false,
            allowedKeys = setOf("packageName"),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
        "PACKAGE_CLEAR_DATA_SELECTED" to ReaShizukuOperationSpec(
            id = "PACKAGE_CLEAR_DATA_SELECTED",
            capabilityId = "PACKAGE_CLEAR_DATA",
            minMode = "SHIZUKU_ADB",
            confirmation = ShizukuOperationConfirmation.STRONG_CONFIRM,
            disabledByDefault = true,
            maxTimeoutMs = 15_000,
            maxResponseBytes = 16 * 1024,
            supportsCancellation = false,
            allowedKeys = setOf("packageName"),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
        "LOGCAT_READ_BOUNDED" to ReaShizukuOperationSpec(
            id = "LOGCAT_READ_BOUNDED",
            capabilityId = "LOGCAT_READ_BOUNDED",
            minMode = "SHIZUKU_ADB",
            confirmation = ShizukuOperationConfirmation.EXPLICIT_CONFIRM,
            disabledByDefault = false,
            maxTimeoutMs = 10_000,
            maxResponseBytes = MAX_LOGCAT_BYTES,
            supportsCancellation = true,
            allowedKeys = setOf("packageName", "maxLines", "minLevel"),
            defaultEvidenceType = "OBSERVED_TARGET_APP",
        ),
        "DEVICE_COMPONENT_STATE_READ" to ReaShizukuOperationSpec(
            id = "DEVICE_COMPONENT_STATE_READ",
            capabilityId = "DEVICE_COMPONENT_STATE_READ",
            minMode = "SHIZUKU_ADB",
            confirmation = ShizukuOperationConfirmation.NONE,
            disabledByDefault = false,
            maxTimeoutMs = 8_000,
            maxResponseBytes = 64 * 1024,
            supportsCancellation = true,
            allowedKeys = setOf("packageName", "componentClass"),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
        "DEVICE_RESOURCE_SNAPSHOT" to ReaShizukuOperationSpec(
            id = "DEVICE_RESOURCE_SNAPSHOT",
            capabilityId = "DEVICE_RESOURCE_SNAPSHOT",
            minMode = "STANDARD",
            confirmation = ShizukuOperationConfirmation.NONE,
            disabledByDefault = false,
            maxTimeoutMs = 5_000,
            maxResponseBytes = 32 * 1024,
            supportsCancellation = false,
            allowedKeys = emptySet(),
            defaultEvidenceType = "OBSERVED_DEVICE",
        ),
    )

    fun containsForbiddenKey(obj: JSObject?): String? {
        if (obj == null) return null
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (FORBIDDEN_PAYLOAD_KEYS.contains(key.lowercase())) {
                return key
            }
            val childObj = obj.optJSONObject(key)
            if (childObj != null) {
                val nested = containsForbiddenKey(JSObject.fromJSONObject(childObj))
                if (nested != null) return nested
            }
        }
        return null
    }

    fun findUnexpectedKey(obj: JSObject?, allowed: Set<String>): String? {
        if (obj == null) return null
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (!allowed.contains(key)) return key
        }
        return null
    }

    fun isValidPackageName(value: String?): Boolean =
        value != null && PACKAGE_NAME_RE.matches(value.trim())

    fun isValidComponentClass(value: String?): Boolean =
        value != null && COMPONENT_CLASS_RE.matches(value.trim())

    fun buildStrongConfirmPhrase(operationId: String, packageName: String): String =
        if (operationId == "PACKAGE_CLEAR_DATA_SELECTED") "CLEAR DATA $packageName" else ""

    fun toJsArray(): JSArray = JSArray().apply {
        for (spec in SPECS.values) {
            put(
                JSObject().apply {
                    put("id", spec.id)
                    put("capabilityId", spec.capabilityId)
                    put("minMode", spec.minMode)
                    put("confirmation", spec.confirmation.name)
                    put("disabledByDefault", spec.disabledByDefault)
                    put("maxTimeoutMs", spec.maxTimeoutMs)
                    put("maxResponseBytes", spec.maxResponseBytes)
                    put("supportsCancellation", spec.supportsCancellation)
                    put("defaultEvidenceType", spec.defaultEvidenceType)
                },
            )
        }
    }
}

data class RawLogcatLine(
    val timestamp: String,
    val level: String,
    val tag: String,
    val message: String,
    val pid: Int? = null,
)

data class RedactedTextResult(
    val text: String,
    val redacted: Boolean,
    val redactionCount: Int,
)

/**
 * Mirrors TypeScript executionRedaction.ts rules before any target-app text or log
 * leaves the native Kotlin layer.
 */
object ReaShizukuLogcatSanitizer {
    private val CONTROL_CHARS_RE = Regex("[\\u0000-\\u0008\\u000B-\\u001F\\u007F]")
    private val BEARER_RE = Regex("\\bBearer\\s+[A-Za-z0-9._~+/=-]{6,}", RegexOption.IGNORE_CASE)
    private val JWT_RE = Regex("\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{4,}\\b")
    private val API_KEY_RE = Regex("\\b(?:AIza[0-9A-Za-z\\-_]{20,}|AKIA[0-9A-Z]{16}|sk_(?:live|test)_[0-9A-Za-z]{12,}|ghp_[0-9A-Za-z]{20,})\\b")
    private val KV_SECRET_RE = Regex(
        "\\b(password|passwd|pwd|secret|token|access_token|refresh_token|apikey|api_key|authorization|cookie|set-cookie|pin|passcode|otp|cvv|cvc|ssn|pairingcode|pairing_code)\\s*([:=])\\s*(\"[^\"]*\"|'[^']*'|\\S+)",
        RegexOption.IGNORE_CASE,
    )
    private val OTP_PHRASE_RE = Regex(
        "\\b((?:otp|one[- ]time(?: password| passcode| code)?|verification code|auth(?:entication)? code|2fa code|security code)\\s*(?:is|:|=|-)?\\s*)(\\d{4,8})\\b",
        RegexOption.IGNORE_CASE,
    )
    private val EMAIL_RE = Regex("\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b")
    private val PAYMENT_CARD_RE = Regex("\\b(?:\\d[ -]?){13,19}\\b")
    private val PHONE_RE = Regex("(?<!\\w)(?:\\+\\d{1,3}[\\s.-]?)?(?:\\(\\d{2,4}\\)[\\s.-]?\\d{3,4}[\\s.-]?\\d{4}|\\d{3}[\\s.-]\\d{3}[\\s.-]\\d{4}|\\+\\d{1,3}[\\s.-]\\d{6,12})(?!\\w)")

    fun redactText(raw: String, maxLength: Int = ReaShizukuOperationRegistry.MAX_LOG_LINE_LENGTH): RedactedTextResult {
        var current = raw
        var count = 0

        fun apply(regex: Regex, transform: (MatchResult) -> CharSequence) {
            current = regex.replace(current) { match ->
                count += 1
                transform(match)
            }
        }

        apply(CONTROL_CHARS_RE) { "" }
        apply(BEARER_RE) { "Bearer [REDACTED]" }
        apply(JWT_RE) { "[REDACTED_JWT]" }
        apply(API_KEY_RE) { "[REDACTED_KEY]" }
        apply(KV_SECRET_RE) { m -> "${m.groupValues[1]}${m.groupValues[2]}[REDACTED]" }
        apply(OTP_PHRASE_RE) { m -> "${m.groupValues[1]}[REDACTED_OTP]" }
        apply(EMAIL_RE) { "[REDACTED_EMAIL]" }
        apply(PAYMENT_CARD_RE) { "[REDACTED_CARD]" }
        apply(PHONE_RE) { "[REDACTED_PHONE]" }

        val limit = maxLength.coerceAtLeast(16)
        if (current.length > limit) {
            current = current.substring(0, limit - 1) + "…"
        }
        return RedactedTextResult(
            text = current,
            redacted = count > 0 || current != raw,
            redactionCount = count,
        )
    }

    fun sanitizeArgsForAudit(args: JSObject?): JSObject {
        val out = JSObject()
        if (args == null) return out
        val keys = args.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = args.opt(k)
            if (v is String) {
                out.put(k, redactText(v, maxLength = 256).text)
            } else if (v is Number || v is Boolean) {
                out.put(k, v)
            } else {
                out.put(k, "[REDACTED]")
            }
        }
        return out
    }

    private fun levelRank(level: String): Int = when (level.uppercase()) {
        "V" -> 0
        "D" -> 1
        "I" -> 2
        "W" -> 3
        "E" -> 4
        "F" -> 5
        else -> 0
    }

    fun buildBoundedBatch(
        packageName: String,
        lines: List<RawLogcatLine>,
        maxLines: Int,
        minLevel: String?,
    ): JSObject {
        val safeMaxLines = maxLines.coerceIn(1, ReaShizukuOperationRegistry.MAX_LOGCAT_LINES)
        val minRank = if (minLevel != null) levelRank(minLevel) else 0
        val entries = JSArray()
        var totalBytes = 0
        var droppedLines = 0
        var truncated = false
        var redactionCount = 0
        var emitted = 0

        for (line in lines) {
            if (levelRank(line.level) < minRank) continue
            if (emitted >= safeMaxLines) {
                droppedLines += 1
                truncated = true
                continue
            }
            val safeTag = redactText(line.tag, maxLength = 96)
            val safeMsg = redactText(line.message, maxLength = ReaShizukuOperationRegistry.MAX_LOG_LINE_LENGTH)
            val entryBytes = (line.timestamp.length + safeTag.text.length + safeMsg.text.length + 64)
            if (totalBytes + entryBytes > ReaShizukuOperationRegistry.MAX_LOGCAT_BYTES) {
                droppedLines += 1
                truncated = true
                continue
            }
            totalBytes += entryBytes
            redactionCount += safeTag.redactionCount + safeMsg.redactionCount
            emitted += 1

            entries.put(
                JSObject().apply {
                    put("timestamp", line.timestamp.take(40))
                    put("level", line.level.uppercase().take(1))
                    put("tag", safeTag.text)
                    put("message", safeMsg.text)
                    put("pid", line.pid ?: JSObject.NULL)
                    put("redacted", safeTag.redacted || safeMsg.redacted)
                },
            )
        }

        return JSObject().apply {
            put("packageName", packageName)
            put("entries", entries)
            put("lineCount", emitted)
            put("droppedLines", droppedLines)
            put("truncated", truncated)
            put("totalBytes", totalBytes)
            put("redactionCount", redactionCount)
            put("maxLines", safeMaxLines)
            put("maxBytes", ReaShizukuOperationRegistry.MAX_LOGCAT_BYTES)
            put("evidenceType", "OBSERVED_TARGET_APP")
        }
    }
}

/**
 * Optional typed reader interface for a bound Shizuku UserService.
 * Keeps logcat reading free of arbitrary shell strings and broad READ_LOGS permissions.
 */
interface ReaShizukuLogReader {
    fun readPackageLogs(
        packageName: String,
        targetUid: Int?,
        maxLines: Int,
        minLevel: String?,
    ): List<RawLogcatLine>
}

object ReaShizukuLogReaderHolder {
    private val readerRef = AtomicReference<ReaShizukuLogReader?>(null)

    fun attach(reader: ReaShizukuLogReader) {
        readerRef.set(reader)
    }

    fun clear() {
        readerRef.set(null)
    }

    fun get(): ReaShizukuLogReader? = readerRef.get()
}

data class HiddenBinderOutcome(
    val ok: Boolean,
    val reasonCode: String,
    val safeMessage: String,
)

/**
 * Typed Shizuku binder calls for selected-package management.
 * Zero shell command strings; fails honestly when Android API, OEM, or SELinux denies access.
 */
object ReaShizukuHiddenApiBridge {
    private fun getWrappedActivityManager(): Any? {
        val rawBinder: IBinder = SystemServiceHelper.getSystemService("activity") ?: return null
        val wrapped = ShizukuBinderWrapper(rawBinder)
        val stubClass = Class.forName("android.app.IActivityManager\$Stub")
        val asInterface = stubClass.getMethod("asInterface", IBinder::class.java)
        return asInterface.invoke(null, wrapped)
    }

    private fun currentUserId(): Int = android.os.Process.myUserHandle().hashCode()

    fun forceStopPackage(packageName: String): HiddenBinderOutcome {
        return try {
            val am = getWrappedActivityManager()
                ?: return HiddenBinderOutcome(
                    ok = false,
                    reasonCode = "UNSUPPORTED_ON_DEVICE",
                    safeMessage = "ActivityManager binder is unavailable via Shizuku on this device.",
                )
            val method = am.javaClass.getMethod(
                "forceStopPackage",
                String::class.java,
                Int::class.javaPrimitiveType,
            )
            method.invoke(am, packageName, currentUserId())
            HiddenBinderOutcome(
                ok = true,
                reasonCode = "OK",
                safeMessage = "Force-stop dispatched via typed Shizuku ActivityManager binder.",
            )
        } catch (err: SecurityException) {
            HiddenBinderOutcome(
                ok = false,
                reasonCode = "SHIZUKU_AUTH_REQUIRED",
                safeMessage = "Shizuku backend lacks permission to force-stop $packageName (${err.javaClass.simpleName}).",
            )
        } catch (_: ReflectiveOperationException) {
            HiddenBinderOutcome(
                ok = false,
                reasonCode = "UNSUPPORTED_ON_DEVICE",
                safeMessage = "Typed forceStopPackage API is unavailable on Android SDK ${Build.VERSION.SDK_INT}.",
            )
        } catch (err: Exception) {
            HiddenBinderOutcome(
                ok = false,
                reasonCode = "UNSUPPORTED_ON_DEVICE",
                safeMessage = "Force-stop could not be completed (${err.javaClass.simpleName}).",
            )
        }
    }

    fun clearApplicationData(context: Context, packageName: String): HiddenBinderOutcome {
        return try {
            val am = getWrappedActivityManager()
                ?: return HiddenBinderOutcome(
                    ok = false,
                    reasonCode = "UNSUPPORTED_ON_DEVICE",
                    safeMessage = "ActivityManager binder is unavailable via Shizuku on this device.",
                )
            // Keep probe honest across Android versions; never falsely report success if API signature differs.
            val observerClass = Class.forName("android.content.pm.IPackageDataObserver")
            val method = am.javaClass.methods.firstOrNull {
                it.name == "clearApplicationUserData" && it.parameterTypes.size >= 3
            } ?: return HiddenBinderOutcome(
                ok = false,
                reasonCode = "UNSUPPORTED_ON_DEVICE",
                safeMessage = "Typed clearApplicationUserData API is unavailable on Android SDK ${Build.VERSION.SDK_INT}.",
            )
            val result = when (method.parameterTypes.size) {
                4 -> method.invoke(am, packageName, false, null, currentUserId())
                3 -> method.invoke(am, packageName, observerClass.cast(null), currentUserId())
                else -> false
            }
            val succeeded = result as? Boolean ?: false
            if (succeeded) {
                HiddenBinderOutcome(
                    ok = true,
                    reasonCode = "OK",
                    safeMessage = "Clear-data dispatched via typed Shizuku ActivityManager binder for $packageName.",
                )
            } else {
                HiddenBinderOutcome(
                    ok = false,
                    reasonCode = "UNSUPPORTED_ON_DEVICE",
                    safeMessage = "Android denied clear-data for $packageName under current Shizuku identity.",
                )
            }
        } catch (err: SecurityException) {
            HiddenBinderOutcome(
                ok = false,
                reasonCode = "SHIZUKU_AUTH_REQUIRED",
                safeMessage = "Shizuku backend lacks permission to clear data for $packageName (${err.javaClass.simpleName}).",
            )
        } catch (_: ReflectiveOperationException) {
            HiddenBinderOutcome(
                ok = false,
                reasonCode = "UNSUPPORTED_ON_DEVICE",
                safeMessage = "Typed clearApplicationUserData API is unavailable on Android SDK ${Build.VERSION.SDK_INT}.",
            )
        } catch (err: Exception) {
            HiddenBinderOutcome(
                ok = false,
                reasonCode = "UNSUPPORTED_ON_DEVICE",
                safeMessage = "Clear-data could not be completed (${err.javaClass.simpleName}).",
            )
        }
    }
}
