package com.example.apk

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.ApkContainerType
import com.example.core.model.ProjectArtifactType
import com.example.core.model.ValidationStatus
import com.example.core.security.SafePathValidator
import com.example.core.security.SecurityLimits
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Locale

/**
 * Validates .apk, .apks (split APK bundles), and .xapk containers strictly offline without
 * installing, loading, or executing any APK code.
 */
object ApkContainerValidator {

    private const val MAX_MANIFEST_BYTES = 16 * 1024 * 1024
    private const val MAX_RESOURCES_ARSC_IN_MEMORY_BYTES = 8 * 1024 * 1024
    private const val MAX_XAPK_MANIFEST_JSON_BYTES = 1 * 1024 * 1024
    private val DEX_FILE_REGEX = Regex("^classes([2-9]|[1-9][0-9]+)?\\.dex$")
    private val NATIVE_LIB_REGEX = Regex("^lib/([^/]+)/.+\\.so$")
    private val DEX_MAGIC = byteArrayOf(0x64, 0x65, 0x78, 0x0A) // "dex\n"

    fun detectContainerTypeFromName(displayName: String): ApkContainerType {
        val lower = displayName.trim().lowercase(Locale.US)
        return when {
            lower.endsWith(".apk") -> ApkContainerType.APK
            lower.endsWith(".apks") -> ApkContainerType.APKS
            lower.endsWith(".xapk") -> ApkContainerType.XAPK
            else -> ApkContainerType.UNKNOWN
        }
    }

    suspend fun validateContainer(
        stagedFile: File,
        displayName: String,
        stagingSplitsDir: File,
        sandboxRoot: File,
        limits: SecurityLimits,
    ): AppResult<ApkValidationSummary> {
        val containerType = detectContainerTypeFromName(displayName)
        if (containerType == ApkContainerType.UNKNOWN) {
            return AppResult.Failure(
                AppError.UnsupportedFile(
                    userMessage = "Unsupported file type \"$displayName\". Supported formats are .apk, .apks, and .xapk.",
                    technicalDetail = "unsupported_extension:$displayName",
                ),
            )
        }

        // Verify non-empty & valid ZIP magic before dispatching
        val magicResult = SafeArchiveScanner.hasZipMagic(stagedFile)
        if (magicResult is AppResult.Failure) return magicResult
        if (!(magicResult as AppResult.Success).value) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "File signature mismatch: \"$displayName\" is not a valid ZIP-based Android package.",
                    technicalDetail = "mismatched_signature_for_${containerType.name}",
                ),
            )
        }

        return when (containerType) {
            ApkContainerType.APK -> validateSingleApkContainer(stagedFile, sandboxRoot, limits)
            ApkContainerType.APKS -> validateSplitBundleContainer(
                containerType = ApkContainerType.APKS,
                bundleFile = stagedFile,
                stagingSplitsDir = stagingSplitsDir,
                sandboxRoot = sandboxRoot,
                limits = limits,
            )
            ApkContainerType.XAPK -> validateSplitBundleContainer(
                containerType = ApkContainerType.XAPK,
                bundleFile = stagedFile,
                stagingSplitsDir = stagingSplitsDir,
                sandboxRoot = sandboxRoot,
                limits = limits,
            )
            ApkContainerType.UNKNOWN -> AppResult.Failure(
                AppError.UnsupportedFile(
                    userMessage = "Unsupported container format.",
                    technicalDetail = "unknown_container_type",
                ),
            )
        }
    }

    private suspend fun validateSingleApkContainer(
        apkFile: File,
        sandboxRoot: File,
        limits: SecurityLimits,
    ): AppResult<ApkValidationSummary> {
        val inspectionResult = inspectSingleApk(apkFile, sandboxRoot, limits, isSplitMember = false)
        if (inspectionResult is AppResult.Failure) return inspectionResult
        val inspection = (inspectionResult as AppResult.Success).value

        val status = if (inspection.warnings.isEmpty()) {
            ValidationStatus.VALID
        } else {
            ValidationStatus.VALID_WITH_WARNINGS
        }

        return AppResult.Success(
            ApkValidationSummary(
                containerType = ApkContainerType.APK,
                validationStatus = status,
                packageName = inspection.manifest.packageName,
                versionName = inspection.manifest.versionName,
                versionCode = inspection.manifest.versionCode,
                minSdkVersion = inspection.manifest.minSdkVersion,
                targetSdkVersion = inspection.manifest.targetSdkVersion,
                appLabel = inspection.manifest.appLabel,
                dexCount = inspection.dexCount,
                nativeAbis = inspection.nativeAbis,
                hasResourcesArsc = inspection.hasResourcesArsc,
                totalArchiveEntries = inspection.entryCount,
                totalUncompressedBytes = inspection.totalUncompressedBytes,
                splits = emptyList(),
                warnings = inspection.warnings,
            ),
        )
    }

    private suspend fun validateSplitBundleContainer(
        containerType: ApkContainerType,
        bundleFile: File,
        stagingSplitsDir: File,
        sandboxRoot: File,
        limits: SecurityLimits,
    ): AppResult<ApkValidationSummary> {
        stagingSplitsDir.mkdirs()

        val extractedApks = ArrayList<ExtractedInnerApk>()
        val warnings = ArrayList<ImportWarning>()
        var xapkManifestJsonBytes: ByteArray? = null
        var hasRootAndroidManifest = false
        var obbCount = 0

        val scanResult = SafeArchiveScanner.scanArchive(
            archiveFile = bundleFile,
            sandboxRoot = sandboxRoot,
            limits = limits,
        ) { entryName, stream ->
            val lowerName = entryName.lowercase(Locale.US)
            when {
                entryName == "AndroidManifest.xml" -> {
                    hasRootAndroidManifest = true
                    AppResult.Success(Unit)
                }

                containerType == ApkContainerType.XAPK && entryName == "manifest.json" -> {
                    val bytes = SafeArchiveScanner.readBoundedBytes(stream, MAX_XAPK_MANIFEST_JSON_BYTES)
                        ?: return@scanArchive AppResult.Failure(
                            AppError.ResourceLimitExceeded(
                                userMessage = "XAPK manifest.json exceeds the 1 MB safety limit.",
                                technicalDetail = "xapk_manifest_json_too_large",
                            ),
                        )
                    xapkManifestJsonBytes = bytes
                    AppResult.Success(Unit)
                }

                lowerName.endsWith(".obb") -> {
                    obbCount++
                    AppResult.Success(Unit)
                }

                lowerName.endsWith(".apk") -> {
                    val safeLeaf = sanitizeSplitFilename(
                        index = extractedApks.size,
                        rawEntryName = entryName,
                    )
                    val targetPathResult = SafePathValidator.resolveSafeChild(
                        rootDirectory = stagingSplitsDir,
                        untrustedRelativePath = safeLeaf,
                        limits = limits,
                    )
                    if (targetPathResult is AppResult.Failure) return@scanArchive targetPathResult
                    val targetFile = (targetPathResult as AppResult.Success).value

                    val digest = MessageDigest.getInstance("SHA-256")
                    val buffer = ByteArray(16 * 1024)
                    var writtenBytes = 0L
                    FileOutputStream(targetFile).use { out ->
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val n = stream.read(buffer)
                            if (n == -1) break
                            digest.update(buffer, 0, n)
                            out.write(buffer, 0, n)
                            writtenBytes += n
                        }
                    }

                    extractedApks.add(
                        ExtractedInnerApk(
                            archiveEntryName = entryName,
                            stagedFile = targetFile,
                            safeFileName = safeLeaf,
                            sha256Hex = digest.digest().toHexString(),
                            byteSize = writtenBytes,
                        ),
                    )
                    AppResult.Success(Unit)
                }

                else -> AppResult.Success(Unit)
            }
        }

        if (scanResult is AppResult.Failure) return scanResult
        val outerReport = (scanResult as AppResult.Success).value
        warnings.addAll(outerReport.warnings)

        if (extractedApks.isEmpty()) {
            val detailMsg = if (hasRootAndroidManifest) {
                "This file looks like a single APK rather than a ${containerType.label} bundle. Rename it to .apk to import as a single package."
            } else {
                "${containerType.label} archive contains no nested .apk files."
            }
            return AppResult.Failure(
                AppError.UnsupportedFile(
                    userMessage = detailMsg,
                    technicalDetail = "no_nested_apks_in_${containerType.name}",
                ),
            )
        }

        // Parse optional XAPK manifest.json (strictly informational; never trust paths for writes)
        val xapkMeta = if (containerType == ApkContainerType.XAPK) {
            val parsedXapk = parseXapkManifestJson(xapkManifestJsonBytes)
            if (parsedXapk is AppResult.Failure) return parsedXapk
            (parsedXapk as AppResult.Success).value
        } else {
            null
        }

        if (containerType == ApkContainerType.XAPK && xapkManifestJsonBytes == null) {
            warnings.add(
                ImportWarning(
                    code = "XAPK_MISSING_MANIFEST_JSON",
                    title = "XAPK manifest.json absent",
                    detail = "Contained APKs were validated directly without an outer manifest.json descriptor.",
                ),
            )
        }

        if (obbCount > 0) {
            warnings.add(
                ImportWarning(
                    code = "XAPK_OBB_NOT_UNPACKED",
                    title = "OBB expansion file(s) detected ($obbCount)",
                    detail = "Expansion (.obb) payloads are retained inside the archived source copy and are not extracted or installed.",
                ),
            )
        }

        // Validate every contained APK separately
        val validatedSplits = ArrayList<SplitApkMetadata>(extractedApks.size)
        var totalEntries = outerReport.entryCount
        var totalUncompressed = outerReport.totalUncompressedBytes
        val allAbis = sortedSetOf<String>()
        var combinedDexCount = 0
        var baseInspection: SingleApkInspection? = null
        var baseSplitCount = 0

        for (inner in extractedApks) {
            currentCoroutineContext().ensureActive()
            val innerResult = inspectSingleApk(
                apkFile = inner.stagedFile,
                sandboxRoot = sandboxRoot,
                limits = limits,
                isSplitMember = true,
            )
            if (innerResult is AppResult.Failure) {
                return AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Contained APK \"${inner.archiveEntryName}\" failed validation: ${innerResult.error.userMessage}",
                        technicalDetail = "inner_apk_invalid:${inner.archiveEntryName}:${innerResult.error.technicalDetail}",
                    ),
                )
            }
            val innerInspection = (innerResult as AppResult.Success).value
            totalEntries += innerInspection.entryCount
            totalUncompressed += innerInspection.totalUncompressedBytes
            combinedDexCount += innerInspection.dexCount
            allAbis.addAll(innerInspection.nativeAbis)

            val budgetCheck = limits.validateExtractionBudget(totalEntries, totalUncompressed)
            if (budgetCheck is AppResult.Failure) return budgetCheck

            val leafName = inner.archiveEntryName.substringAfterLast('/').lowercase(Locale.US)
            val xapkDeclaredId = xapkMeta?.splitIdByEntryName?.get(inner.archiveEntryName)
                ?: xapkMeta?.splitIdByEntryName?.get(leafName)

            val classification = classifySplit(
                leafName = leafName,
                manifest = innerInspection.manifest,
                xapkDeclaredId = xapkDeclaredId,
            )

            if (classification.artifactType == ProjectArtifactType.BASE_APK) {
                baseSplitCount++
                baseInspection = innerInspection
                warnings.addAll(innerInspection.warnings)
            } else {
                // Keep non-base warnings only for structural anomalies (not missing DEX/resources which are normal in config splits)
                innerInspection.warnings
                    .filter { it.code != "MISSING_DEX_FILE" && it.code != "MISSING_RESOURCES_ARSC" }
                    .forEach { warnings.add(it) }
            }

            validatedSplits.add(
                SplitApkMetadata(
                    splitIdentifier = classification.splitIdentifier,
                    artifactType = classification.artifactType,
                    archiveEntryName = inner.archiveEntryName,
                    relativePrivatePath = "splits/${inner.safeFileName}",
                    sha256Hex = inner.sha256Hex,
                    byteSize = inner.byteSize,
                    manifest = innerInspection.manifest,
                    dexCount = innerInspection.dexCount,
                    nativeAbis = innerInspection.nativeAbis,
                ),
            )
        }

        if (baseSplitCount == 0 || baseInspection == null) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "${containerType.label} archive is missing a required base APK.",
                    technicalDetail = "missing_base_apk_in_${containerType.name}",
                ),
            )
        }

        if (baseSplitCount > 1) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "${containerType.label} archive contains multiple conflicting base APKs ($baseSplitCount found).",
                    technicalDetail = "multiple_base_apks=$baseSplitCount",
                ),
            )
        }

        val basePackage = baseInspection.manifest.packageName
        val baseVersionCode = baseInspection.manifest.versionCode

        // Cross-split consistency checks
        for (split in validatedSplits) {
            val splitPackage = split.manifest.packageName
            if (basePackage != null && splitPackage != null && splitPackage != basePackage) {
                return AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Conflicting package names inside ${containerType.label}: base is \"$basePackage\" but split \"${split.splitIdentifier}\" declares \"$splitPackage\".",
                        technicalDetail = "split_package_conflict:$basePackage!=$splitPackage",
                    ),
                )
            }
            val splitVersionCode = split.manifest.versionCode
            if (baseVersionCode != null && splitVersionCode != null && splitVersionCode != baseVersionCode) {
                return AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Conflicting versionCode inside ${containerType.label}: base is $baseVersionCode but split \"${split.splitIdentifier}\" declares $splitVersionCode.",
                        technicalDetail = "split_version_conflict:$baseVersionCode!=$splitVersionCode",
                    ),
                )
            }
        }

        if (xapkMeta != null && xapkMeta.packageName != null && basePackage != null && xapkMeta.packageName != basePackage) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "XAPK manifest.json package \"${xapkMeta.packageName}\" conflicts with base APK package \"$basePackage\".",
                    technicalDetail = "xapk_manifest_package_conflict",
                ),
            )
        }

        val resolvedLabel = baseInspection.manifest.appLabel ?: xapkMeta?.appName
        val status = if (warnings.isEmpty()) {
            ValidationStatus.VALID
        } else {
            ValidationStatus.VALID_WITH_WARNINGS
        }

        return AppResult.Success(
            ApkValidationSummary(
                containerType = containerType,
                validationStatus = status,
                packageName = basePackage,
                versionName = baseInspection.manifest.versionName ?: xapkMeta?.versionName,
                versionCode = baseVersionCode ?: xapkMeta?.versionCode,
                minSdkVersion = baseInspection.manifest.minSdkVersion,
                targetSdkVersion = baseInspection.manifest.targetSdkVersion,
                appLabel = resolvedLabel,
                dexCount = combinedDexCount,
                nativeAbis = allAbis.toList(),
                hasResourcesArsc = baseInspection.hasResourcesArsc,
                totalArchiveEntries = totalEntries,
                totalUncompressedBytes = totalUncompressed,
                splits = validatedSplits,
                warnings = warnings,
            ),
        )
    }

    private suspend fun inspectSingleApk(
        apkFile: File,
        sandboxRoot: File,
        limits: SecurityLimits,
        isSplitMember: Boolean,
    ): AppResult<SingleApkInspection> {
        var manifestBytes: ByteArray? = null
        var resourcesArscBytes: ByteArray? = null
        var hasResourcesArsc = false
        var validDexCount = 0
        var invalidDexCount = 0
        var nestedApkCount = 0
        val nativeAbis = sortedSetOf<String>()

        val scanResult = SafeArchiveScanner.scanArchive(
            archiveFile = apkFile,
            sandboxRoot = sandboxRoot,
            limits = limits,
        ) { entryName, stream ->
            when {
                entryName == "AndroidManifest.xml" -> {
                    val bytes = SafeArchiveScanner.readBoundedBytes(stream, MAX_MANIFEST_BYTES)
                        ?: return@scanArchive AppResult.Failure(
                            AppError.ResourceLimitExceeded(
                                userMessage = "AndroidManifest.xml exceeds the 16 MB parser safety cap.",
                                technicalDetail = "manifest_too_large",
                            ),
                        )
                    manifestBytes = bytes
                    AppResult.Success(Unit)
                }

                entryName == "resources.arsc" -> {
                    hasResourcesArsc = true
                    // Only buffer small resources.arsc files for label resolution; skip large tables safely
                    resourcesArscBytes = SafeArchiveScanner.readBoundedBytes(stream, MAX_RESOURCES_ARSC_IN_MEMORY_BYTES)
                    AppResult.Success(Unit)
                }

                DEX_FILE_REGEX.matches(entryName) -> {
                    val header = ByteArray(4)
                    val read = stream.read(header)
                    if (read == 4 && header.contentEquals(DEX_MAGIC)) {
                        validDexCount++
                    } else {
                        invalidDexCount++
                    }
                    AppResult.Success(Unit)
                }

                else -> {
                    NATIVE_LIB_REGEX.matchEntire(entryName)?.let { match ->
                        nativeAbis.add(match.groupValues[1])
                    }
                    if (entryName.lowercase(Locale.US).endsWith(".apk")) {
                        nestedApkCount++
                    }
                    AppResult.Success(Unit)
                }
            }
        }

        if (scanResult is AppResult.Failure) return scanResult
        val report = (scanResult as AppResult.Success).value
        val warnings = ArrayList<ImportWarning>(report.warnings)

        val rawManifest = manifestBytes
        if (rawManifest == null) {
            val message = if (!isSplitMember && nestedApkCount > 0) {
                "Archive has no root AndroidManifest.xml and contains $nestedApkCount nested APK(s). Import split bundles as .apks or .xapk."
            } else {
                "APK is missing a required AndroidManifest.xml file."
            }
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = message,
                    technicalDetail = "missing_android_manifest",
                ),
            )
        }

        val manifestResult = BinaryManifestParser.parse(rawManifest, resourcesArscBytes)
        if (manifestResult is AppResult.Failure) return manifestResult
        val manifest = (manifestResult as AppResult.Success).value

        if (manifest.packageName.isNullOrBlank()) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml does not declare a valid package name.",
                    technicalDetail = "missing_package_name",
                ),
            )
        }

        if (invalidDexCount > 0) {
            warnings.add(
                ImportWarning(
                    code = "INVALID_DEX_HEADER",
                    title = "Unrecognized DEX header ($invalidDexCount file(s))",
                    detail = "One or more classes*.dex entries did not begin with the standard DEX magic signature.",
                ),
            )
        }

        val isConfigOrFeatureSplit = isSplitMember && !manifest.splitName.isNullOrBlank()
        if (validDexCount == 0 && !isConfigOrFeatureSplit) {
            warnings.add(
                ImportWarning(
                    code = "MISSING_DEX_FILE",
                    title = "No DEX bytecode files found",
                    detail = "No valid classes*.dex file was detected. This may be a resource-only or unusual package.",
                ),
            )
        }

        if (!hasResourcesArsc && !isConfigOrFeatureSplit) {
            warnings.add(
                ImportWarning(
                    code = "MISSING_RESOURCES_ARSC",
                    title = "resources.arsc is absent",
                    detail = "The compiled resource table is missing; resource-backed labels and strings may be unavailable.",
                ),
            )
        }

        return AppResult.Success(
            SingleApkInspection(
                manifest = manifest,
                dexCount = validDexCount,
                nativeAbis = nativeAbis.toList(),
                hasResourcesArsc = hasResourcesArsc,
                entryCount = report.entryCount,
                totalUncompressedBytes = report.totalUncompressedBytes,
                warnings = warnings,
            ),
        )
    }

    private fun parseXapkManifestJson(bytes: ByteArray?): AppResult<XapkManifestInfo?> {
        if (bytes == null) return AppResult.Success(null)
        return try {
            val json = JSONObject(String(bytes, Charsets.UTF_8))
            val packageName = json.optString("package_name").takeIf { it.isNotBlank() }
            val versionName = json.optString("version_name").takeIf { it.isNotBlank() }
            val versionCode = when {
                json.has("version_code") -> json.optString("version_code").toLongOrNull()
                else -> null
            }
            val appName = json.optString("name").takeIf { it.isNotBlank() }
            val splitMap = HashMap<String, String>()
            val splitArray = json.optJSONArray("split_apks")
            if (splitArray != null) {
                for (i in 0 until splitArray.length()) {
                    val obj = splitArray.optJSONObject(i) ?: continue
                    val id = obj.optString("id").takeIf { it.isNotBlank() } ?: continue
                    val file = obj.optString("file").takeIf { it.isNotBlank() } ?: continue
                    // Stored purely as a lookup key against already-validated archive entries, never as an output path
                    splitMap[file] = id
                    splitMap[file.substringAfterLast('/')] = id
                }
            }
            AppResult.Success(
                XapkManifestInfo(
                    packageName = packageName,
                    versionName = versionName,
                    versionCode = versionCode,
                    appName = appName,
                    splitIdByEntryName = splitMap,
                ),
            )
        } catch (ex: JSONException) {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "XAPK manifest.json is corrupt or invalid JSON.",
                    technicalDetail = ex.javaClass.simpleName,
                    cause = ex,
                ),
            )
        }
    }

    private fun classifySplit(
        leafName: String,
        manifest: ExtractedManifestMetadata,
        xapkDeclaredId: String?,
    ): SplitClassification {
        val declaredSplit = manifest.splitName
        if (declaredSplit.isNullOrBlank()) {
            val isExplicitConfigFilename = leafName.startsWith("split_config.") ||
                leafName.startsWith("config.") ||
                (xapkDeclaredId != null && xapkDeclaredId.startsWith("config."))
            return if (isExplicitConfigFilename) {
                val id = xapkDeclaredId ?: leafName.removeSuffix(".apk")
                SplitClassification(id, ProjectArtifactType.CONFIG_SPLIT_APK)
            } else {
                SplitClassification(xapkDeclaredId ?: "base", ProjectArtifactType.BASE_APK)
            }
        }
        val lowerSplit = declaredSplit.lowercase(Locale.US)
        return if (lowerSplit.startsWith("config.") || lowerSplit.contains(".config.")) {
            SplitClassification(declaredSplit, ProjectArtifactType.CONFIG_SPLIT_APK)
        } else {
            SplitClassification(declaredSplit, ProjectArtifactType.FEATURE_SPLIT_APK)
        }
    }

    private fun sanitizeSplitFilename(index: Int, rawEntryName: String): String {
        val leaf = rawEntryName.substringAfterLast('/').removeSuffix(".apk")
        val cleaned = leaf.replace(Regex("[^a-zA-Z0-9._-]"), "_").take(48).ifBlank { "member" }
        return String.format(Locale.US, "split_%03d_%s.apk", index, cleaned)
    }

    private fun ByteArray.toHexString(): String =
        joinToString(separator = "") { byte -> "%02x".format(Locale.US, byte.toInt() and 0xFF) }

    private data class SingleApkInspection(
        val manifest: ExtractedManifestMetadata,
        val dexCount: Int,
        val nativeAbis: List<String>,
        val hasResourcesArsc: Boolean,
        val entryCount: Int,
        val totalUncompressedBytes: Long,
        val warnings: List<ImportWarning>,
    )

    private data class ExtractedInnerApk(
        val archiveEntryName: String,
        val stagedFile: File,
        val safeFileName: String,
        val sha256Hex: String,
        val byteSize: Long,
    )

    private data class XapkManifestInfo(
        val packageName: String?,
        val versionName: String?,
        val versionCode: Long?,
        val appName: String?,
        val splitIdByEntryName: Map<String, String>,
    )

    private data class SplitClassification(
        val splitIdentifier: String,
        val artifactType: ProjectArtifactType,
    )
}
