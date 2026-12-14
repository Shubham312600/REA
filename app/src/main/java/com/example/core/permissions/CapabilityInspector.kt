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
                id = "cap_static_engine",
                title = "Full Code Explorer & Reconstructed UI Preview",
                summary = "Project-wide code search explorer (Part 06) and reconstructed UI previews are planned for upcoming parts.",
                category = CapabilityCategory.STATIC_ANALYSIS,
                status = CapabilityStatus.PLANNED_PART_02,
            ),
            CapabilityItem(
                id = "cap_runtime_isolation",
                title = "Untrusted Code Execution Guard",
                summary = "Imported APKs are never installed, executed, or dynamically loaded into the inspector process.",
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
                rationale = "Not requested. User files are accessed strictly through Android Storage Access Framework.",
            ),
            PermissionAuditRecord(
                permissionName = "INTERNET",
                isRequested = declaredPermissions.any { it.endsWith("INTERNET") },
                rationale = "Not requested in Part 01. Core workstation operates 100% offline with zero telemetry.",
            ),
            PermissionAuditRecord(
                permissionName = "REQUEST_INSTALL_PACKAGES",
                isRequested = declaredPermissions.any { it.endsWith("REQUEST_INSTALL_PACKAGES") },
                rationale = "Not requested. Auto-install of untrusted APKs is prohibited (${!SecurityPolicy.AUTO_INSTALL_ALLOWED}).",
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
