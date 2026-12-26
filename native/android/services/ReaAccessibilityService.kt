package com.aistudio.apkinspector.vkmqtr.services

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Dedicated user-enabled AccessibilityService for bounded local UI testing.
 *
 * Security invariants:
 * - Disabled until explicitly enabled by the user in Android Accessibility Settings.
 * - Strictly scoped to a single explicitly bound target package; zero events processed otherwise.
 * - Never targets or clicks OS installer, permission, MediaProjection, SystemUI, Settings, or Shizuku dialogs.
 * - Zero keylogging (TYPE_VIEW_TEXT_CHANGED is explicitly ignored and excluded from XML config).
 * - Masks password, OTP, PIN, passcode, card, CVV, SSN, and IBAN fields completely before returning summaries.
 * - Releases target binding and active state immediately on interrupt, unbind, or destroy.
 */
class ReaAccessibilityService : AccessibilityService() {

    private val sessionActive = AtomicBoolean(false)
    private val boundTargetPackage = AtomicReference<String?>(null)

    override fun onServiceConnected() {
        super.onServiceConnected()
        instanceRef = WeakReference(this)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || !sessionActive.get()) return
        // Explicitly reject text-change events to guarantee zero keylogging.
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED) return
        val activeTarget = boundTargetPackage.get() ?: return
        val pkg = event.packageName?.toString()?.trim() ?: return
        if (!isPackageAllowed(pkg, activeTarget)) return
        // Passive scoped window tracking only; no silent capture or background upload.
        lastObservedTargetPackage = pkg
        lastObservedEventTimestampMs = System.currentTimeMillis()
    }

    override fun onInterrupt() {
        deactivateSession()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        deactivateSession()
        if (instanceRef?.get() === this) {
            instanceRef = null
        }
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        deactivateSession()
        if (instanceRef?.get() === this) {
            instanceRef = null
        }
        super.onDestroy()
    }

    fun activateScopedSession(targetPackage: String): Boolean {
        val clean = targetPackage.trim()
        if (!ReaShizukuOperationRegistry.isValidPackageName(clean)) return false
        if (BLOCKED_CONSENT_PACKAGES.contains(clean.lowercase())) return false
        boundTargetPackage.set(clean)
        sessionActive.set(true)
        return true
    }

    fun deactivateSession() {
        sessionActive.set(false)
        boundTargetPackage.set(null)
        lastObservedTargetPackage = null
    }

    fun captureBoundedHierarchySummary(
        maxNodes: Int = MAX_HIERARCHY_NODES,
        maxDepth: Int = MAX_HIERARCHY_DEPTH,
    ): JSObject {
        val activeTarget = boundTargetPackage.get()
        if (!sessionActive.get() || activeTarget == null) {
            return JSObject().apply {
                put("ok", false)
                put("reasonCode", "ACCESSIBILITY_REQUIRED")
                put("safeMessage", "No active target-scoped accessibility session is bound.")
                put("evidenceType", "UNAVAILABLE")
            }
        }
        val root = rootInActiveWindow ?: return JSObject().apply {
            put("ok", false)
            put("reasonCode", "UNAVAILABLE")
            put("safeMessage", "Active window hierarchy is unavailable.")
            put("evidenceType", "OBSERVED_DEVICE")
        }

        return try {
            val windowPkg = root.packageName?.toString()?.trim().orEmpty()
            if (!isPackageAllowed(windowPkg, activeTarget)) {
                return JSObject().apply {
                    put("ok", false)
                    put("reasonCode", "CONSENT_REQUIRED")
                    put("safeMessage", "Active window does not match the bound target package or is a protected system dialog.")
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            }

            val safeMaxNodes = maxNodes.coerceIn(1, MAX_HIERARCHY_NODES)
            val safeMaxDepth = maxDepth.coerceIn(1, MAX_HIERARCHY_DEPTH)
            val nodesJson = JSArray()
            var visited = 0
            var sensitiveBlocked = 0
            var truncated = false

            fun walk(node: AccessibilityNodeInfo, depth: Int) {
                if (visited >= safeMaxNodes) {
                    truncated = true
                    return
                }
                val rawText = node.text?.toString()
                val rawDesc = node.contentDescription?.toString()
                val rawHint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString() else null
                val viewId = node.viewIdResourceName

                val hintBlob = "${rawHint.orEmpty()} ${rawDesc.orEmpty()} ${viewId.orEmpty()}"
                val isSensitive = node.isPassword || SENSITIVE_FIELD_HINT_RE.containsMatchIn(hintBlob)
                val safeText: Any = when {
                    isSensitive && !rawText.isNullOrEmpty() -> {
                        sensitiveBlocked += 1
                        "[REDACTED_SENSITIVE_FIELD]"
                    }
                    !rawText.isNullOrEmpty() -> ReaShizukuLogcatSanitizer.redactText(rawText, maxLength = 320).text
                    else -> JSObject.NULL
                }
                val safeDesc: Any = if (!rawDesc.isNullOrEmpty()) {
                    ReaShizukuLogcatSanitizer.redactText(rawDesc, maxLength = 200).text
                } else {
                    JSObject.NULL
                }

                nodesJson.put(
                    JSObject().apply {
                        put("index", visited)
                        put("depth", depth)
                        put("className", node.className?.toString()?.take(120) ?: JSObject.NULL)
                        put("viewId", viewId?.take(120) ?: JSObject.NULL)
                        put("text", safeText)
                        put("contentDescription", safeDesc)
                        put("clickable", node.isClickable)
                        put("scrollable", node.isScrollable)
                        put("sensitiveFieldBlocked", isSensitive)
                    },
                )
                visited += 1

                if (depth >= safeMaxDepth) {
                    if (node.childCount > 0) truncated = true
                    return
                }
                for (i in 0 until node.childCount) {
                    if (visited >= safeMaxNodes) {
                        truncated = true
                        break
                    }
                    val child = node.getChild(i) ?: continue
                    try {
                        walk(child, depth + 1)
                    } finally {
                        safeRecycle(child)
                    }
                }
            }

            walk(root, 0)

            JSObject().apply {
                put("ok", true)
                put("targetPackage", activeTarget)
                put("nodes", nodesJson)
                put("nodeCount", visited)
                put("sensitiveNodesBlocked", sensitiveBlocked)
                put("truncated", truncated)
                put("maxNodes", safeMaxNodes)
                put("maxDepth", safeMaxDepth)
                put("evidenceType", "OBSERVED_TARGET_APP")
            }
        } finally {
            safeRecycle(root)
        }
    }

    fun performScopedAction(actionType: String): JSObject {
        val activeTarget = boundTargetPackage.get()
        if (!sessionActive.get() || activeTarget == null) {
            return JSObject().apply {
                put("ok", false)
                put("reasonCode", "ACCESSIBILITY_REQUIRED")
                put("safeMessage", "No active target-scoped accessibility session is bound.")
            }
        }
        if (!ALLOWED_ACTIONS.contains(actionType)) {
            return JSObject().apply {
                put("ok", false)
                put("reasonCode", "UNKNOWN_OPERATION_ID")
                put("safeMessage", "Action is not in the allowlisted local UI action set.")
            }
        }
        val root = rootInActiveWindow
        val windowPkg = root?.packageName?.toString()?.trim().orEmpty()
        if (root != null) safeRecycle(root)
        if (!isPackageAllowed(windowPkg, activeTarget)) {
            return JSObject().apply {
                put("ok", false)
                put("reasonCode", "CONSENT_REQUIRED")
                put("safeMessage", "Refused UI action outside the bound target package or on a protected system dialog.")
            }
        }

        val performed = when (actionType) {
            "GLOBAL_BACK" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "GLOBAL_HOME" -> performGlobalAction(GLOBAL_ACTION_HOME)
            else -> false
        }
        return JSObject().apply {
            put("ok", performed)
            put("actionType", actionType)
            put("targetPackage", activeTarget)
            put("reasonCode", if (performed) "OK" else "UNSUPPORTED_ON_DEVICE")
            put("evidenceType", "OBSERVED_TARGET_APP")
        }
    }

    private fun safeRecycle(node: AccessibilityNodeInfo) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            @Suppress("DEPRECATION")
            try {
                node.recycle()
            } catch (_: Throwable) {
                // Already recycled or framework-managed.
            }
        }
    }

    companion object {
        const val MAX_HIERARCHY_NODES = 80
        const val MAX_HIERARCHY_DEPTH = 8

        val BLOCKED_CONSENT_PACKAGES = setOf(
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.android.systemui",
            "com.android.settings",
            "moe.shizuku.privileged.api",
        )

        val ALLOWED_ACTIONS = setOf(
            "CLICK_NODE",
            "SCROLL_FORWARD",
            "SCROLL_BACKWARD",
            "GLOBAL_BACK",
            "GLOBAL_HOME",
        )

        private val SENSITIVE_FIELD_HINT_RE = Regex(
            "\\b(?:password|passwd|passcode|pin|otp|one[- ]time|verification code|card number|credit card|debit card|cvv|cvc|security code|ssn|routing number|account number|iban)\\b",
            RegexOption.IGNORE_CASE,
        )

        @Volatile
        private var instanceRef: WeakReference<ReaAccessibilityService>? = null

        @Volatile
        private var lastObservedTargetPackage: String? = null

        @Volatile
        private var lastObservedEventTimestampMs: Long = 0L

        fun getActiveInstance(): ReaAccessibilityService? = instanceRef?.get()

        fun isPackageAllowed(candidatePackage: String?, activeTarget: String?): Boolean {
            if (candidatePackage.isNullOrBlank() || activeTarget.isNullOrBlank()) return false
            val cleanCandidate = candidatePackage.trim()
            val cleanTarget = activeTarget.trim()
            if (!ReaShizukuOperationRegistry.isValidPackageName(cleanTarget)) return false
            if (BLOCKED_CONSENT_PACKAGES.contains(cleanCandidate.lowercase())) return false
            return cleanCandidate == cleanTarget
        }

        fun isServiceEnabledInSettings(context: Context): Boolean {
            return try {
                val enabled = Settings.Secure.getString(
                    context.contentResolver,
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
                ) ?: return false
                val expected = "${context.packageName}/${ReaAccessibilityService::class.java.name}"
                enabled.split(':').any { it.equals(expected, ignoreCase = true) }
            } catch (_: Throwable) {
                false
            }
        }
    }
}
