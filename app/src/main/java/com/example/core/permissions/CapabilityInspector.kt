package com.example.core.permissions

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import com.example.core.security.SecurityPolicy
import java.io.File

enum class CapabilityCategory {
    STATIC_ANALYSIS,
    STORAGE_AND_PERMISSIONS,
    RUNTIME_ISOLATION,
}

enum class CapabilityStatus {
    READY,
    NOT_REQUIRED,
    PLANNED_PART_02,
    ISOLATED,
    UNAVAILABLE,
}

data class CapabilityItem(
    val id: String,
    val title: String,
    val summary: String,
    val category: CapabilityCategory,
    val status: CapabilityStatus,
)

data class PermissionAuditRecord(
    val permissionName: String,
    val isRequested: Boolean,
    val rationale: String,
)

interface CapabilityInspector {
    fun inspectCapabilities(): List<CapabilityItem>
    fun inspectPermissionAudit(): List<PermissionAuditRecord>
}

class AndroidCapabilityInspector(
    private val context: Context,
) : CapabilityInspector {

    override fun inspectCapabilities(): List<CapabilityItem> {
        val safAvailable = isSafAvailable()
        val privateStorageReady = context.filesDir.exists() && context.filesDir.canWrite()
        val rootBinaryPresent = detectOptionalRootPresence()

        return listOf(
            CapabilityItem(
                id = "cap_saf",
                title = "Storage Access Framework (SAF)",
                summary = if (safAvailable) {
                    "System document picker available for read-only APK intake and log export without broad storage permissions."
                } else {
                    "System document picker intent unavailable in this environment."
                },
                category = CapabilityCategory.STORAGE_AND_PERMISSIONS,
                status = if (safAvailable) CapabilityStatus.READY else CapabilityStatus.UNAVAILABLE,
            ),
            CapabilityItem(
                id = "cap_private_storage",
                title = "App-Private Workspace Sandbox",
                summary = if (privateStorageReady) {
                    "Isolated internal workspace ready for working copies and canonical path validation."
                } else {
                    "Internal app-private directory is not writable."
                },
                category = CapabilityCategory.STORAGE_AND_PERMISSIONS,
                status = if (privateStorageReady) CapabilityStatus.READY else CapabilityStatus.UNAVAILABLE,
            ),
            CapabilityItem(
                id = "cap_apk_import",
                title = "APK / APKS / XAPK Intake & Validation",
                summary = "Streaming SAF import, SHA-256 verification, zip-bomb/traversal defense, split validation, and binary AndroidManifest metadata extraction are active.",
                category = CapabilityCategory.STATIC_ANALYSIS,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_extraction_engine",
                title = "Incremental Artifact Extraction Engine",
                summary = "Safe versioned extraction of Manifest (raw + structured decode), multi-DEX, resources, assets, native libraries, and artifact registry indexing are active.",
                category = CapabilityCategory.STATIC_ANALYSIS,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_decompiler_engine",
                title = "DEX Decompilation, Smali & Resource Decoder",
                summary = "Pluggable pure-Kotlin DEX parser, Smali disassembler, reconstructed Java-like viewer, ARSC/binary XML decoder, and opt-in R8 mapping support are active.",
                category = CapabilityCategory.STATIC_ANALYSIS,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_code_explorer",
                title = "Code Explorer & Indexed Search",
                summary = "Hierarchical package tree, Smali/Java-like/XML/Manifest viewer, cross-navigation links, bookmarks, recents, and project-scoped indexed search are active.",
                category = CapabilityCategory.STATIC_ANALYSIS,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_static_engine",
                title = "Reconstructed UI Preview Engine",
                summary = "Static layout IR compiler, qualifier-aware resource resolver, bounded asset decoders, device profiles, and evidence inspection are active without target APK execution.",
                category = CapabilityCategory.STATIC_ANALYSIS,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_actual_preview",
                title = "Actual App Preview Engine",
                summary = "Consent-gated PackageInstaller launch (single & split APKs), signing/ABI/SDK guardrails, observable resume recovery, and Photo Picker / optional MediaProjection screenshots.",
                category = CapabilityCategory.RUNTIME_ISOLATION,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_runtime_instrumentation",
                title = "Runtime Instrumentation Engine",
                summary = "Capability-gated OS session telemetry and authorized debug/self-test probe collection with bounded drop accounting and automatic privacy redaction. Release APK method hooks remain honestly marked unavailable.",
                category = CapabilityCategory.RUNTIME_ISOLATION,
                status = CapabilityStatus.READY,
            ),
            CapabilityItem(
                id = "cap_runtime_isolation",
                title = "Untrusted Code Execution Guard",
                summary = "Imported APKs are never auto-installed, silently replaced on signature mismatch, or dynamically loaded into the inspector process.",
                category = CapabilityCategory.RUNTIME_ISOLATION,
                status = CapabilityStatus.ISOLATED,
            ),
            CapabilityItem(
                id = "cap_optional_root",
                title = "Optional Root / Privileged Mode",
                summary = if (rootBinaryPresent) {
                    "Root binary detected on device, but privileged access is disabled and never required."
                } else {
                    "Standard unprivileged Android device. Root is never required for core analysis."
                },
                category = CapabilityCategory.RUNTIME_ISOLATION,
                status = CapabilityStatus.NOT_REQUIRED,
            ),
        )
    }

    override fun inspectPermissionAudit(): List<PermissionAuditRecord> {
        val declaredPermissions = getDeclaredManifestPermissions()
        return listOf(
            PermissionAuditRecord(
                permissionName = "READ_EXTERNAL_STORAGE / MANAGE_EXTERNAL_STORAGE",
                isRequested = declaredPermissions.any {
                    it.endsWith("READ_EXTERNAL_STORAGE") || it.endsWith("MANAGE_EXTERNAL_STORAGE")
                },
                rationale = "Not requested. User files and screenshots use Storage Access Framework and Android Photo Picker.",
            ),
            PermissionAuditRecord(
                permissionName = "QUERY_ALL_PACKAGES",
                isRequested = declaredPermissions.any { it.endsWith("QUERY_ALL_PACKAGES") },
                rationale = "Not requested. Package checks use targeted MAIN/LAUNCHER <queries> declarations only.",
            ),
            PermissionAuditRecord(
                permissionName = "REQUEST_INSTALL_PACKAGES",
                isRequested = declaredPermissions.any { it.endsWith("REQUEST_INSTALL_PACKAGES") },
                rationale = "Declared for user-confirmed Actual App Preview installation via Android PackageInstaller. Auto-install remains prohibited (${!SecurityPolicy.AUTO_INSTALL_ALLOWED}).",
            ),
            PermissionAuditRecord(
                permissionName = "FOREGROUND_SERVICE_MEDIA_PROJECTION",
                isRequested = declaredPermissions.any { it.endsWith("FOREGROUND_SERVICE_MEDIA_PROJECTION") },
                rationale = "Declared strictly for optional user-consented single-frame screenshot capture during Actual App Preview.",
            ),
            PermissionAuditRecord(
                permissionName = "PACKAGE_USAGE_STATS / READ_LOGS",
                isRequested = declaredPermissions.any {
                    it.endsWith("PACKAGE_USAGE_STATS") || it.endsWith("READ_LOGS")
                },
                rationale = "Not requested. Cross-app usage/system log scraping is avoided; deeper probes require an authorized debug/self-test target.",
            ),
            PermissionAuditRecord(
                permissionName = "BIND_ACCESSIBILITY_SERVICE",
                isRequested = declaredPermissions.any { it.endsWith("BIND_ACCESSIBILITY_SERVICE") },
                rationale = "Prohibited. Accessibility APIs are never used to bypass cross-app sandboxing.",
            ),
        )
    }

    private fun isSafAvailable(): Boolean {
        val openIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        val createIntent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "text/plain"
        }
        val pm = context.packageManager
        return openIntent.resolveActivity(pm) != null || createIntent.resolveActivity(pm) != null
    }

    private fun detectOptionalRootPresence(): Boolean {
        val commonPaths = listOf("/system/bin/su", "/system/xbin/su", "/sbin/su")
        return commonPaths.any { path -> runCatching { File(path).exists() }.getOrDefault(false) }
    }

    private fun getDeclaredManifestPermissions(): Set<String> {
        return runCatching {
            val packageInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()),
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.GET_PERMISSIONS,
                )
            }
            packageInfo.requestedPermissions?.toSet().orEmpty()
        }.getOrDefault(emptySet())
    }
}
