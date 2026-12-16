package com.example.domain.usecases

import com.example.core.common.AppResult
import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompiledClassRecord
import com.example.domain.repositories.PreviewRepository
import com.example.explorer.ExplorerDocumentCatalog
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord
import com.example.extraction.ExtractionReport
import com.example.preview.DevicePreviewProfile
import com.example.preview.DiscoveredPreviewScreen
import com.example.preview.PreviewBundleResult
import com.example.preview.PreviewEngine
import com.example.preview.PreviewSessionPreferences
import kotlinx.coroutines.flow.Flow

class ObservePreviewSessionUseCase(
    private val repository: PreviewRepository,
) {
    operator fun invoke(projectId: ProjectId): Flow<PreviewSessionPreferences?> =
        repository.observeSessionPreferences(projectId)
}

class SavePreviewSessionUseCase(
    private val repository: PreviewRepository,
) {
    suspend operator fun invoke(preferences: PreviewSessionPreferences): AppResult<Unit> =
        repository.saveSessionPreferences(preferences)
}

class DiscoverPreviewScreensUseCase(
    private val previewEngine: PreviewEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        decodedManifest: DecodedManifestDocument?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        classes: List<DecompiledClassRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog?,
    ): List<DiscoveredPreviewScreen> = previewEngine.discoverScreens(
        projectId = projectId,
        decodedManifest = decodedManifest,
        extractedArtifacts = extractedArtifacts,
        classes = classes,
        resources = resources,
        catalog = catalog,
    )
}

class LoadPreviewDecodedManifestUseCase(
    private val previewEngine: PreviewEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        extractionReport: ExtractionReport?,
        extractedArtifacts: List<ExtractedArtifactRecord>,
    ): DecodedManifestDocument? = previewEngine.loadDecodedManifest(
        projectId = projectId,
        extractionReport = extractionReport,
        extractedArtifacts = extractedArtifacts,
    )
}

class BuildPreviewBundleUseCase(
    private val previewEngine: PreviewEngine,
) {
    suspend operator fun invoke(
        projectId: ProjectId,
        screen: DiscoveredPreviewScreen,
        profile: DevicePreviewProfile,
        allScreens: List<DiscoveredPreviewScreen>,
        extractedArtifacts: List<ExtractedArtifactRecord>,
        resources: List<DecodedResourceEntry>,
        catalog: ExplorerDocumentCatalog?,
    ): PreviewBundleResult = previewEngine.buildPreviewBundle(
        projectId = projectId,
        screen = screen,
        profile = profile,
        allScreens = allScreens,
        extractedArtifacts = extractedArtifacts,
        resources = resources,
        catalog = catalog,
    )
}
