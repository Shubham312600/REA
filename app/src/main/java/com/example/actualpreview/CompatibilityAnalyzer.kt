package com.example.actualpreview

import com.example.core.common.AppResult
import com.example.core.model.ApkContainerType
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectArtifact
import com.example.core.model.ProjectArtifactType
import com.example.core.security.SafePathValidator
import com.example.core.storage.WorkspaceStorageManager
import com.example.extraction.DecodedManifestDocument
import java.io.File
import java.util.Locale

class CompatibilityAnalyzer(
    private val storageManager: WorkspaceStorageManager,
    private val platformBridge: ActualPreviewPlatformBridge,
) {

    fun analyze(
        project: InspectorProject,
        artifacts: List<ProjectArtifact>,
        decodedManifest: DecodedManifestDocument?,
        storageAvailableBytes: Long,
        isHostInMultiWindowMode: Boolean = false,
        screenWidthDp: Int = 411,
        nowEpochMs: Long = System.currentTimeMillis(),
    ): ActualCompatibilityReport {
        val issues = ArrayList<CompatibilityIssue>()
        val deviceSdk = platformBridge.deviceSdkInt()
        val deviceAbis = platformBridge.deviceSupportedAbis()

        val projectDirResult = storageManager.resolveProjectWorkingDirectory(project.id.value)
        val projectDir = (projectDirResult as? AppResult.Success)?.value

        val resolvedFiles = resolveInstallableApkFiles(
            project = project,
            artifacts = artifacts,
            projectDir = projectDir,
            deviceSupportedAbis = deviceAbis,
        )

        val packageName = decodedManifest?.packageName?.takeIf { it.isNotBlank() }
            ?: project.packageNameHint?.takeIf { it.isNotBlank() }
        val appLabel = decodedManifest?.application?.label ?: project.appLabel ?: project.name
        val versionName = decodedManifest?.versionName ?: project.versionName
        val versionCode = decodedManifest?.versionCode ?: project.versionCode
        val minSdk = decodedManifest?.minSdkVersion ?: project.minSdkVersion
        val targetSdk = decodedManifest?.targetSdkVersion ?: project.targetSdkVersion
        val requestedPermissions = decodedManifest?.permissions?.distinct().orEmpty()

        if (packageName == null) {
            issues += CompatibilityIssue(
                code = "MISSING_PACKAGE_ID",
                title = "Package Identity Unknown",
                detail = "Could not determine target Android package name from the APK manifest.",
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        if (resolvedFiles.installableFiles.isEmpty()) {
            issues += CompatibilityIssue(
                code = "NO_INSTALLABLE_APK",
                title = "No Installable APK Working Copy",
                detail = "App-private workspace does not contain an intact base APK file. Re-import or restore working data first.",
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        if (resolvedFiles.splitStatus == SplitSetStatus.INCOMPLETE_SPLIT_SET) {
            issues += CompatibilityIssue(
                code = "INCOMPLETE_SPLITS",
                title = "Incomplete Split APK Set",
                detail = resolvedFiles.missingSplitDetails.joinToString("; ")
                    .ifBlank { "Mandatory base or configuration split APK files are missing." },
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        val standaloneSplitName = decodedManifest?.splitName?.takeIf { it.isNotBlank() }
        if (standaloneSplitName != null && project.containerType == ApkContainerType.APK) {
            issues += CompatibilityIssue(
                code = "LONE_SPLIT_APK",
                title = "Standalone Split Requires Base APK",
                detail = "This archive declares split=\"$standaloneSplitName\" and cannot be installed standalone without its base APK.",
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        if (minSdk != null && minSdk > deviceSdk) {
            issues += CompatibilityIssue(
                code = "MIN_SDK_TOO_HIGH",
                title = "Requires Newer Android Version",
                detail = "Target APK requires Android API $minSdk+, while this device runs API $deviceSdk.",
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        val effectiveApkAbis = (project.nativeAbis + resolvedFiles.detectedSplitAbis)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()

        if (effectiveApkAbis.isNotEmpty() && effectiveApkAbis.none { it in deviceAbis }) {
            issues += CompatibilityIssue(
                code = "INCOMPATIBLE_ABI",
                title = "Incompatible Native ABI",
                detail = "APK native libraries target [${effectiveApkAbis.joinToString(", ")}], which is incompatible with device ABIs [${deviceAbis.joinToString(", ")}].",
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        val baseApkFile = resolvedFiles.baseApkFile
        val apkSigningSha256 = baseApkFile?.let { file ->
            platformBridge.extractArchiveSigningSha256(file)
        }

        if (apkSigningSha256 == null && resolvedFiles.installableFiles.isNotEmpty()) {
            issues += CompatibilityIssue(
                code = "SIGNING_UNKNOWN",
                title = "Signing Certificate Unknown",
                detail = "No readable v1/v2/v3 signing certificate was found. Unsigned or corrupted APKs will be rejected by Android PackageInstaller.",
                severity = CompatibilitySeverity.WARNING,
            )
        }

        val installedSnapshot = packageName?.let { platformBridge.inspectInstalledPackage(it) }
        val signatureStatus = when {
            installedSnapshot == null -> SignatureConflictStatus.NOT_INSTALLED
            apkSigningSha256 == null -> {
                issues += CompatibilityIssue(
                    code = "PACKAGE_CONFLICT_UNKNOWN_SIG",
                    title = "Package Already Installed (Signature Unverified)",
                    detail = "Package '$packageName' is already installed (v${installedSnapshot.versionCode}), and the imported APK's signing certificate could not be verified. Existing app will NOT be uninstalled.",
                    severity = CompatibilitySeverity.BLOCKING,
                )
                SignatureConflictStatus.UNKNOWN_SIGNATURE
            }

            apkSigningSha256 in installedSnapshot.signingCertSha256s -> {
                if (versionCode != null && versionCode < installedSnapshot.versionCode) {
                    issues += CompatibilityIssue(
                        code = "VERSION_DOWNGRADE_CONFLICT",
                        title = "Version Downgrade Blocked by Android",
                        detail = "Installed package '$packageName' is versionCode ${installedSnapshot.versionCode}, newer than imported versionCode $versionCode.",
                        severity = CompatibilitySeverity.BLOCKING,
                    )
                } else {
                    issues += CompatibilityIssue(
                        code = "INSTALLED_SAME_SIGNER",
                        title = "Installed Package Matches Signing Certificate",
                        detail = "Package '$packageName' (v${installedSnapshot.versionCode}) is already installed with a matching signing digest.",
                        severity = CompatibilitySeverity.INFO,
                    )
                }
                SignatureConflictStatus.MATCHING_SIGNATURE
            }

            else -> {
                issues += CompatibilityIssue(
                    code = "SIGNATURE_CONFLICT",
                    title = "Signing Certificate Conflict",
                    detail = "Package '$packageName' is already installed on this device with a different signing certificate. APK Inspector Studio will never automatically uninstall or replace your existing app.",
                    severity = CompatibilitySeverity.BLOCKING,
                )
                SignatureConflictStatus.SIGNATURE_MISMATCH
            }
        }

        val canRequestInstall = platformBridge.canRequestPackageInstalls()
        if (installedSnapshot == null && !canRequestInstall) {
            issues += CompatibilityIssue(
                code = "INSTALL_PERMISSION_MISSING",
                title = "\"Install Unknown Apps\" Disabled",
                detail = "Grant \"Install unknown apps\" permission for APK Inspector Studio in Android Settings before launching the system installer.",
                severity = CompatibilitySeverity.WARNING,
            )
        }

        if (decodedManifest == null) {
            issues += CompatibilityIssue(
                code = "MANIFEST_NOT_EXTRACTED",
                title = "Detailed Manifest Not Yet Extracted",
                detail = "Run Artifact Extraction on Project Detail to list every requested permission and launcher activity prior to installation.",
                severity = CompatibilitySeverity.INFO,
            )
        }

        val manifestHasLauncher = decodedManifest?.activities?.any { act ->
            act.intentFilters.any { filter ->
                filter.actions.contains("android.intent.action.MAIN") &&
                    (filter.categories.contains("android.intent.category.LAUNCHER") ||
                        filter.categories.contains("android.intent.category.LEANBACK_LAUNCHER"))
            }
        }
        val hasLaunchableActivity = installedSnapshot?.hasLaunchIntent
            ?: manifestHasLauncher
            ?: true
        if (!hasLaunchableActivity) {
            issues += CompatibilityIssue(
                code = "NO_LAUNCHER_ACTIVITY",
                title = "No Launcher Entry Activity",
                detail = "This package does not declare a standard LAUNCHER MAIN activity, so direct app launch may fail after install.",
                severity = CompatibilitySeverity.WARNING,
            )
        }

        val installBytes = resolvedFiles.installableFiles.sumOf { it.length().coerceAtLeast(0L) }
        val storageRequired = (installBytes * 2L).coerceAtLeast(0L)
        if (storageAvailableBytes > 0L && storageRequired > 0L && storageAvailableBytes < storageRequired) {
            issues += CompatibilityIssue(
                code = "LOW_STORAGE",
                title = "Insufficient Device Storage",
                detail = "Installation staging requires approximately ${storageRequired / (1024 * 1024)} MB free.",
                severity = CompatibilitySeverity.BLOCKING,
            )
        }

        val multiWindow = platformBridge.inspectMultiWindowSupport(
            manifest = decodedManifest,
            isHostInMultiWindowMode = isHostInMultiWindowMode,
            screenWidthDp = screenWidthDp,
        )

        val effectiveSplitStatus = if (standaloneSplitName != null && project.containerType == ApkContainerType.APK) {
            SplitSetStatus.INCOMPLETE_SPLIT_SET
        } else {
            resolvedFiles.splitStatus
        }

        val hasBlocking = issues.any { it.severity == CompatibilitySeverity.BLOCKING }
        val recommendedStrategy = if (hasBlocking) {
            ExecutionStrategyType.UNSUPPORTED
        } else {
            ExecutionStrategyType.ANDROID_PACKAGE_INSTALL_LAUNCH
        }

        return ActualCompatibilityReport(
            projectId = project.id,
            packageName = packageName,
            appLabel = appLabel,
            versionName = versionName,
            versionCode = versionCode,
            minSdk = minSdk,
            targetSdk = targetSdk,
            deviceSdkInt = deviceSdk,
            requestedPermissions = requestedPermissions,
            apkAbis = effectiveApkAbis,
            deviceSupportedAbis = deviceAbis,
            signingCertSha256 = apkSigningSha256,
            splitSetStatus = effectiveSplitStatus,
            installableApkCount = resolvedFiles.installableFiles.size,
            installableRelativePaths = resolvedFiles.installableRelativePaths,
            missingSplitDetails = resolvedFiles.missingSplitDetails,
            installedPackagePresent = installedSnapshot != null,
            installedVersionCode = installedSnapshot?.versionCode,
            installedSigningSha256 = installedSnapshot?.signingCertSha256s?.firstOrNull(),
            signatureConflictStatus = signatureStatus,
            canRequestPackageInstalls = canRequestInstall,
            hasLaunchableActivity = hasLaunchableActivity,
            multiWindowAssessment = multiWindow,
            storageRequiredBytes = storageRequired,
            storageAvailableBytes = storageAvailableBytes,
            issues = issues,
            recommendedStrategy = recommendedStrategy,
            checkedAtEpochMs = nowEpochMs,
        )
    }

    private data class ResolvedApkSet(
        val baseApkFile: File?,
        val installableFiles: List<File>,
        val installableRelativePaths: List<String>,
        val splitStatus: SplitSetStatus,
        val missingSplitDetails: List<String>,
        val detectedSplitAbis: List<String>,
    )

    private fun resolveInstallableApkFiles(
        project: InspectorProject,
        artifacts: List<ProjectArtifact>,
        projectDir: File?,
        deviceSupportedAbis: List<String>,
    ): ResolvedApkSet {
        if (projectDir == null) {
            return ResolvedApkSet(
                baseApkFile = null,
                installableFiles = emptyList(),
                installableRelativePaths = emptyList(),
                splitStatus = SplitSetStatus.INCOMPLETE_SPLIT_SET,
                missingSplitDetails = listOf("Project workspace root could not be resolved."),
                detectedSplitAbis = emptyList(),
            )
        }

        val missingDetails = ArrayList<String>()
        val baseArtifact = artifacts.firstOrNull { it.artifactType == ProjectArtifactType.BASE_APK }
        val splitArtifacts = artifacts.filter {
            it.artifactType == ProjectArtifactType.CONFIG_SPLIT_APK ||
                it.artifactType == ProjectArtifactType.FEATURE_SPLIT_APK
        }

        fun resolveSafeFile(relativePath: String): File? {
            val res = SafePathValidator.resolveSafeChild(projectDir, relativePath)
            val file = (res as? AppResult.Success)?.value
            return file?.takeIf { it.exists() && it.isFile }
        }

        if (project.containerType == ApkContainerType.APK && splitArtifacts.isEmpty()) {
            val rel = baseArtifact?.relativePrivatePath
                ?: project.internalSourceCopyPath?.takeIf { it.lowercase(Locale.US).endsWith(".apk") }
            val file = rel?.let(::resolveSafeFile)
            return if (file != null) {
                ResolvedApkSet(
                    baseApkFile = file,
                    installableFiles = listOf(file),
                    installableRelativePaths = listOf(rel),
                    splitStatus = SplitSetStatus.SINGLE_APK,
                    missingSplitDetails = emptyList(),
                    detectedSplitAbis = emptyList(),
                )
            } else {
                ResolvedApkSet(
                    baseApkFile = null,
                    installableFiles = emptyList(),
                    installableRelativePaths = emptyList(),
                    splitStatus = SplitSetStatus.INCOMPLETE_SPLIT_SET,
                    missingSplitDetails = listOf("Base APK file is missing from app-private storage."),
                    detectedSplitAbis = emptyList(),
                )
            }
        }

        // Split container (.apks / .xapk) or multi-split APK project
        val baseFile = baseArtifact?.let { resolveSafeFile(it.relativePrivatePath) }
        if (baseArtifact == null || baseFile == null) {
            missingDetails += "Missing base APK inside split container."
        }

        val validSplits = ArrayList<Pair<ProjectArtifact, File>>()
        val abiSplitCandidates = ArrayList<Pair<String, File>>()
        val nonAbiSplits = ArrayList<Pair<ProjectArtifact, File>>()

        for (split in splitArtifacts) {
            val resolved = resolveSafeFile(split.relativePrivatePath)
            if (resolved == null) {
                missingDetails += "Split file missing on disk: ${split.splitIdentifier ?: split.relativePrivatePath}"
            } else {
                validSplits += split to resolved
                val detectedAbi = detectAbiFromSplitName(split.splitIdentifier ?: resolved.name)
                if (detectedAbi != null) {
                    abiSplitCandidates += detectedAbi to resolved
                } else {
                    nonAbiSplits += split to resolved
                }
            }
        }

        if (project.splitCount > 0 && validSplits.size + (if (baseFile != null) 1 else 0) < project.splitCount) {
            missingDetails += "Expected ${project.splitCount} APK split(s), but only ${validSplits.size + (if (baseFile != null) 1 else 0)} valid file(s) exist."
        }

        if (splitArtifacts.isEmpty() && project.containerType != ApkContainerType.APK && project.splitCount > 1) {
            missingDetails += "Split archive recorded ${project.splitCount} splits, but no split APK artifacts are available."
        }

        // Select matching ABI split(s) when ABI config splits are present so PackageInstaller receives device-compatible splits
        val selectedAbiFiles = if (abiSplitCandidates.isNotEmpty()) {
            val matched = abiSplitCandidates.filter { (abi, _) -> abi in deviceSupportedAbis }.map { it.second }
            if (matched.isEmpty()) {
                val presentAbis = abiSplitCandidates.map { it.first }.distinct()
                missingDetails += "Split bundle only includes native ABI split(s) [${presentAbis.joinToString(", ")}], none compatible with [${deviceSupportedAbis.joinToString(", ")}]."
            }
            matched
        } else {
            emptyList()
        }

        val orderedInstallFiles = buildList {
            if (baseFile != null) add(baseFile)
            nonAbiSplits.forEach { add(it.second) }
            selectedAbiFiles.forEach { add(it) }
        }
        val orderedRelPaths = buildList {
            if (baseArtifact != null && baseFile != null) add(baseArtifact.relativePrivatePath)
            nonAbiSplits.forEach { add(it.first.relativePrivatePath) }
            if (abiSplitCandidates.isNotEmpty()) {
                splitArtifacts.filter { art ->
                    val abi = detectAbiFromSplitName(art.splitIdentifier ?: art.relativePrivatePath)
                    abi != null && abi in deviceSupportedAbis
                }.forEach { add(it.relativePrivatePath) }
            }
        }

        val splitStatus = if (missingDetails.isEmpty() && baseFile != null) {
            if (validSplits.isEmpty() && project.containerType == ApkContainerType.APK) {
                SplitSetStatus.SINGLE_APK
            } else {
                SplitSetStatus.COMPLETE_SPLIT_SET
            }
        } else {
            SplitSetStatus.INCOMPLETE_SPLIT_SET
        }

        return ResolvedApkSet(
            baseApkFile = baseFile,
            installableFiles = orderedInstallFiles,
            installableRelativePaths = orderedRelPaths,
            splitStatus = splitStatus,
            missingSplitDetails = missingDetails,
            detectedSplitAbis = abiSplitCandidates.map { it.first }.distinct(),
        )
    }

    private fun detectAbiFromSplitName(rawName: String): String? {
        val lower = rawName.lowercase(Locale.US)
        return when {
            "arm64_v8a" in lower || "arm64-v8a" in lower -> "arm64-v8a"
            "armeabi_v7a" in lower || "armeabi-v7a" in lower -> "armeabi-v7a"
            "armeabi" in lower -> "armeabi"
            "x86_64" in lower -> "x86_64"
            Regex("(^|[._-])x86([._-]|$)").containsMatchIn(lower) -> "x86"
            else -> null
        }
    }
}
