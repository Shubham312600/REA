package com.example.preview

import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.core.storage.WorkspaceStorageManager
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompiledClassRecord
import com.example.explorer.ExplorerDocumentCatalog
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.extraction.StructuredManifestDecoder
import kotlinx.coroutines.withContext

/**
 * Coordinates screen discovery, qualifier-aware resource resolution, bounded asset loading,
 * and safe XML-to-IR compilation for Part 07 Reconstructed Preview.
 */
class PreviewEngine(
    private val storageManager: WorkspaceStorageManager,
    private val dispatchers: DispatcherProvider,
) {
    private val assetLoader = SafePreviewAssetLoader(storageManager)
    private val discoveryEngine = ScreenDiscoveryEngine(storageManager, dispatchers)
    private val irCompiler = LayoutIrCompiler(storageManager, assetLoader)

    suspend fun loadDecodedManifest(
        projectId: ProjectId,
        extractionReport: ExtractionReport?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
    ): DecodedManifestDocument? = withContext(dispatchers.io) {
        val projectDir = (storageManager.resolveProjectWorkingDirectory(projectId.value) as? AppResult.Success)?.value
            ?: return@withContext null
        val summaryPath = extractionReport?.manifestSummaryJsonPath
        if (!summaryPath.isNullOrBlank()) {
            val summaryFile = (com.example.core.security.SafePathValidator.resolveSafeChild(projectDir, summaryPath) as? AppResult.Success)?.value
            if (summaryFile != null && summaryFile.isFile) {
                com.example.explorer.ExplorerDocumentLoader.parseDecodedManifestJson(
                    summaryFile.readText(Charsets.UTF_8),
                )?.let { return@withContext it }
            }
        }
        val manifestArt = extractedArtifacts.firstOrNull {
            it.category == com.example.extraction.ExtractedArtifactCategory.MANIFEST
        } ?: return@withContext null
        val manifestFile = (com.example.core.security.SafePathValidator.resolveSafeChild(projectDir, manifestArt.safeRelativeOutputPath) as? AppResult.Success)?.value
            ?: return@withContext null
        if (!manifestFile.isFile) return@withContext null
        (StructuredManifestDecoder.decode(manifestFile.readBytes()) as? AppResult.Success)?.value
    }

    suspend fun discoverScreens(
        projectId: ProjectId,
        decodedManifest: DecodedManifestDocument?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog?,
    ): List<DiscoveredPreviewScreen> = discoveryEngine.discoverScreens(
        projectId = projectId,
        decodedManifest = decodedManifest,
        extractedArtifacts = extractedArtifacts,
        classes = classes,
        resources = resources,
        catalog = catalog,
    )

    suspend fun buildPreviewBundle(
        projectId: ProjectId,
        screen: DiscoveredPreviewScreen,
        profile: DevicePreviewProfile,
        allScreens: List<DiscoveredPreviewScreen>,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog?,
    ): PreviewBundleResult = withContext(dispatchers.io) {
        val xmlDocsByEntryId = catalog?.xmlDocumentsByEntryId?.mapValues { it.value.documentId }.orEmpty()
        val resolver = QualifierResourceResolver(
            resources = resources,
            extractedArtifacts = extractedArtifacts,
            xmlDocumentIdsByEntryId = xmlDocsByEntryId,
            resourceTableDocumentId = catalog?.resourceTableDocument?.documentId,
        )
        val idToName = LinkedHashMap<Int, String>()
        resources.forEach { entry ->
            val rawHex = entry.resourceIdHex.removePrefix("0x").removePrefix("0X")
            val intId = rawHex.toLongOrNull(16)?.toInt()
            if (intId != null) {
                idToName.putIfAbsent(intId, "@${entry.typeName}/${entry.entryName}")
            }
        }

        irCompiler.compileLayout(
            projectIdValue = projectId.value,
            screen = screen,
            profile = profile,
            resolver = resolver,
            allScreens = allScreens,
            resourceIdToName = idToName,
        )
    }
}
