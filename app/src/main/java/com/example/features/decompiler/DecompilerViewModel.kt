package com.example.features.decompiler

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.AppContainer
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.model.InspectorProject
import com.example.core.model.ProjectId
import com.example.core.model.SecurityLimitPreset
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompilationStatus
import com.example.decompiler.DecompileProgress
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompiledMethodMetadata
import com.example.decompiler.DecompiledSourceDocument
import com.example.decompiler.DecompilerCapabilities
import com.example.decompiler.DecompilerLimits
import com.example.decompiler.DecompilerOutputFormat
import com.example.decompiler.DecompilerVersionInfo
import com.example.decompiler.DexUnitSummary
import com.example.decompiler.MappingFileRecord
import com.example.domain.usecases.DecompileProjectUseCase
import com.example.domain.usecases.ImportMappingFileUseCase
import com.example.domain.usecases.LoadDecodedXmlUseCase
import com.example.domain.usecases.LoadDecompiledSourceUseCase
import com.example.domain.usecases.ObserveDecodedResourcesUseCase
import com.example.domain.usecases.ObserveDecompiledClassesUseCase
import com.example.domain.usecases.ObserveDecompiledDexUnitsUseCase
import com.example.domain.usecases.ObserveLatestDecompilationJobUseCase
import com.example.domain.usecases.ObserveLatestUsableDecompilationJobUseCase
import com.example.domain.usecases.ObserveMappingFilesUseCase
import com.example.domain.usecases.ObserveProjectsUseCase
import com.example.domain.usecases.ObserveSettingsUseCase
import com.example.domain.usecases.SetActiveMappingUseCase
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

enum class DecompilerTab {
    OVERVIEW,
    CODE,
    RESOURCES,
    MAPPINGS,
}

enum class ResourceFilter(val label: String) {
    ALL("All"),
    STRINGS("Strings"),
    COLORS("Colors"),
    DIMENSIONS("Dimensions"),
    STYLES_THEMES("Styles & Themes"),
    ARRAYS("Arrays"),
    XML("Decoded XML"),
    UNKNOWN("Unknown"),
}

data class DecompilerUiState(
    val isLoading: Boolean = true,
    val project: InspectorProject? = null,
    val securityPreset: SecurityLimitPreset = SecurityLimitPreset.STANDARD,
    val providerInfo: DecompilerVersionInfo? = null,
    val providerCapabilities: DecompilerCapabilities? = null,
    val activeTab: DecompilerTab = DecompilerTab.OVERVIEW,
    val latestJob: DecompilationJobRecord? = null,
    val usableJob: DecompilationJobRecord? = null,
    val liveProgress: DecompileProgress? = null,
    val dexUnits: List<DexUnitSummary> = emptyList(),
    val classes: List<DecompiledClassRecord> = emptyList(),
    val resources: List<DecodedResourceEntry> = emptyList(),
    val mappingFiles: List<MappingFileRecord> = emptyList(),
    val selectedDexFilter: String? = null,
    val selectedClassId: String? = null,
    val codeFormat: DecompilerOutputFormat = DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED,
    val loadedDocument: DecompiledSourceDocument? = null,
    val targetLineNumber: Int? = null,
    val scrollTriggerToken: Int = 0,
    val inClassSearchQuery: String = "",
    val matchingLineNumbers: List<Int> = emptyList(),
    val activeSearchMatchIndex: Int = 0,
    val resourceFilter: ResourceFilter = ResourceFilter.ALL,
    val selectedXmlResource: DecodedResourceEntry? = null,
    val loadedXmlText: String? = null,
    val activeError: AppError? = null,
    val transientNotice: String? = null,
) {
    val isRunning: Boolean
        get() = liveProgress?.status?.isActive == true

    val effectiveStatus: DecompilationStatus?
        get() = liveProgress?.status ?: latestJob?.status

    val selectedClass: DecompiledClassRecord?
        get() = selectedClassId?.let { id -> classes.firstOrNull { it.stableId == id } }
            ?: filteredClasses.firstOrNull()

    val filteredClasses: List<DecompiledClassRecord>
        get() = if (selectedDexFilter == null) {
            classes
        } else {
            classes.filter { it.dexFileName == selectedDexFilter }
        }

    val filteredResources: List<DecodedResourceEntry>
        get() = when (resourceFilter) {
            ResourceFilter.ALL -> resources
            ResourceFilter.STRINGS -> resources.filter { it.resourceCategory == DecodedResourceType.STRING }
            ResourceFilter.COLORS -> resources.filter { it.resourceCategory == DecodedResourceType.COLOR }
            ResourceFilter.DIMENSIONS -> resources.filter { it.resourceCategory == DecodedResourceType.DIMENSION }
            ResourceFilter.STYLES_THEMES -> resources.filter {
                it.resourceCategory == DecodedResourceType.STYLE || it.resourceCategory == DecodedResourceType.THEME
            }
            ResourceFilter.ARRAYS -> resources.filter { it.resourceCategory == DecodedResourceType.ARRAY }
            ResourceFilter.XML -> resources.filter { it.resourceCategory == DecodedResourceType.XML_FILE }
            ResourceFilter.UNKNOWN -> resources.filter { it.isUnknownOrUnsupported || it.resourceCategory == DecodedResourceType.UNKNOWN }
        }
}

@OptIn(ExperimentalCoroutinesApi::class)
class DecompilerViewModel(
    private val projectId: ProjectId,
    observeProjectsUseCase: ObserveProjectsUseCase,
    observeSettingsUseCase: ObserveSettingsUseCase,
    observeLatestDecompilationJobUseCase: ObserveLatestDecompilationJobUseCase,
    observeLatestUsableDecompilationJobUseCase: ObserveLatestUsableDecompilationJobUseCase,
    observeDecompiledDexUnitsUseCase: ObserveDecompiledDexUnitsUseCase,
    observeDecompiledClassesUseCase: ObserveDecompiledClassesUseCase,
    observeDecodedResourcesUseCase: ObserveDecodedResourcesUseCase,
    observeMappingFilesUseCase: ObserveMappingFilesUseCase,
    private val decompileProjectUseCase: DecompileProjectUseCase,
    private val loadDecompiledSourceUseCase: LoadDecompiledSourceUseCase,
    private val loadDecodedXmlUseCase: LoadDecodedXmlUseCase,
    private val importMappingFileUseCase: ImportMappingFileUseCase,
    private val setActiveMappingUseCase: SetActiveMappingUseCase,
) : ViewModel() {

    private val activeProvider = decompileProjectUseCase.activeProvider()

    private val activeTab = MutableStateFlow(DecompilerTab.OVERVIEW)
    private val liveProgress = MutableStateFlow<DecompileProgress?>(null)
    private val selectedDexFilter = MutableStateFlow<String?>(null)
    private val selectedClassId = MutableStateFlow<String?>(null)
    private val codeFormat = MutableStateFlow(DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED)
    private val loadedDocument = MutableStateFlow<DecompiledSourceDocument?>(null)
    private val targetLineNumber = MutableStateFlow<Int?>(null)
    private val scrollTriggerToken = MutableStateFlow(0)
    private val inClassSearchQuery = MutableStateFlow("")
    private val activeSearchMatchIndex = MutableStateFlow(0)
    private val resourceFilter = MutableStateFlow(ResourceFilter.ALL)
    private val selectedXmlResource = MutableStateFlow<DecodedResourceEntry?>(null)
    private val loadedXmlText = MutableStateFlow<String?>(null)
    private val activeError = MutableStateFlow<AppError?>(null)
    private val transientNotice = MutableStateFlow<String?>(null)

    private var decompileJob: Job? = null

    private val latestJobFlow = observeLatestDecompilationJobUseCase(projectId)
    private val usableJobFlow = observeLatestUsableDecompilationJobUseCase(projectId)
    private val dexUnitsFlow = usableJobFlow.flatMapLatest { job ->
        if (job != null) observeDecompiledDexUnitsUseCase(job.jobId) else flowOf(emptyList())
    }
    private val classesFlow = usableJobFlow.flatMapLatest { job ->
        if (job != null) observeDecompiledClassesUseCase(job.jobId) else flowOf(emptyList())
    }
    private val resourcesFlow = usableJobFlow.flatMapLatest { job ->
        if (job != null) observeDecodedResourcesUseCase(job.jobId) else flowOf(emptyList())
    }
    private val mappingsFlow = observeMappingFilesUseCase(projectId)

    private val viewerStateFlow = combine(
        activeTab,
        selectedDexFilter,
        selectedClassId,
        codeFormat,
        loadedDocument,
        targetLineNumber,
        scrollTriggerToken,
        inClassSearchQuery,
        activeSearchMatchIndex,
    ) { vals ->
        val doc = vals[4] as DecompiledSourceDocument?
        val query = vals[7] as String
        val matches = computeSearchMatchLines(doc?.content, query)
        val rawIdx = vals[8] as Int
        val clampedIdx = if (matches.isEmpty()) 0 else rawIdx.coerceIn(0, matches.lastIndex)
        ViewerSlice(
            tab = vals[0] as DecompilerTab,
            dexFilter = vals[1] as String?,
            classId = vals[2] as String?,
            format = vals[3] as DecompilerOutputFormat,
            doc = doc,
            targetLine = vals[5] as Int?,
            scrollToken = vals[6] as Int,
            searchQuery = query,
            matchLines = matches,
            matchIndex = clampedIdx,
        )
    }

    private val resourceUiFlow = combine(
        resourceFilter,
        selectedXmlResource,
        loadedXmlText,
        activeError,
        transientNotice,
    ) { filter, xmlRes, xmlText, err, notice ->
        ResourceAndMessageSlice(filter, xmlRes, xmlText, err, notice)
    }

    val uiState: StateFlow<DecompilerUiState> = combine(
        observeProjectsUseCase(),
        observeSettingsUseCase(),
        latestJobFlow,
        usableJobFlow,
        liveProgress,
        dexUnitsFlow,
        classesFlow,
        resourcesFlow,
        mappingsFlow,
        viewerStateFlow,
        resourceUiFlow,
    ) { vals ->
        @Suppress("UNCHECKED_CAST")
        val projects = vals[0] as List<InspectorProject>
        val settings = vals[1] as com.example.core.model.AppSettings
        val latest = vals[2] as DecompilationJobRecord?
        val usable = vals[3] as DecompilationJobRecord?
        val progress = vals[4] as DecompileProgress?
        @Suppress("UNCHECKED_CAST")
        val dexUnits = vals[5] as List<DexUnitSummary>
        @Suppress("UNCHECKED_CAST")
        val classes = vals[6] as List<DecompiledClassRecord>
        @Suppress("UNCHECKED_CAST")
        val resources = vals[7] as List<DecodedResourceEntry>
        @Suppress("UNCHECKED_CAST")
        val mappings = vals[8] as List<MappingFileRecord>
        val viewer = vals[9] as ViewerSlice
        val resSlice = vals[10] as ResourceAndMessageSlice

        val project = projects.firstOrNull { it.id == projectId }
        DecompilerUiState(
            isLoading = false,
            project = project,
            securityPreset = settings.securityLimitPreset,
            providerInfo = activeProvider.versionInfo,
            providerCapabilities = activeProvider.capabilities,
            activeTab = viewer.tab,
            latestJob = latest,
            usableJob = usable,
            liveProgress = progress,
            dexUnits = dexUnits,
            classes = classes,
            resources = resources,
            mappingFiles = mappings,
            selectedDexFilter = viewer.dexFilter,
            selectedClassId = viewer.classId,
            codeFormat = viewer.format,
            loadedDocument = viewer.doc,
            targetLineNumber = viewer.targetLine,
            scrollTriggerToken = viewer.scrollToken,
            inClassSearchQuery = viewer.searchQuery,
            matchingLineNumbers = viewer.matchLines,
            activeSearchMatchIndex = viewer.matchIndex,
            resourceFilter = resSlice.filter,
            selectedXmlResource = resSlice.xmlResource,
            loadedXmlText = resSlice.xmlText,
            activeError = resSlice.error,
            transientNotice = resSlice.notice,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000L),
        initialValue = DecompilerUiState(
            providerInfo = activeProvider.versionInfo,
            providerCapabilities = activeProvider.capabilities,
        ),
    )

    fun startDecompilation(forceRerun: Boolean = false) {
        if (decompileJob?.isActive == true) return
        activeError.value = null
        transientNotice.value = null
        val preset = uiState.value.securityPreset
        val limits = DecompilerLimits.fromPreset(preset)

        decompileJob = viewModelScope.launch {
            val outcome = decompileProjectUseCase(
                projectId = projectId,
                limits = limits,
                forceRerun = forceRerun,
                onProgress = { prog -> liveProgress.value = prog },
            )
            when (outcome) {
                is AppResult.Success -> {
                    liveProgress.value = null
                    val firstClass = outcome.value.classes.firstOrNull()
                    if (firstClass != null) {
                        selectClass(firstClass)
                    }
                    if (outcome.value.loadedFromCache) {
                        transientNotice.value = "Loaded cached decompilation output (no unchanged stages rerun)."
                    }
                }
                is AppResult.Failure -> {
                    liveProgress.value = null
                    activeError.value = outcome.error
                }
            }
        }
    }

    fun cancelDecompilation() {
        decompileJob?.cancel()
        decompileJob = null
        liveProgress.value = null
    }

    fun selectTab(tab: DecompilerTab) {
        activeTab.value = tab
        if (tab == DecompilerTab.CODE && loadedDocument.value == null) {
            uiState.value.selectedClass?.let { selectClass(it) }
        }
    }

    fun selectDexFilter(dexFileName: String?) {
        selectedDexFilter.value = dexFileName
    }

    fun selectClass(classRecord: DecompiledClassRecord, format: DecompilerOutputFormat = codeFormat.value, jumpLine: Int? = null) {
        selectedClassId.value = classRecord.stableId
        codeFormat.value = format
        inClassSearchQuery.value = ""
        activeSearchMatchIndex.value = 0
        viewModelScope.launch {
            when (val res = loadDecompiledSourceUseCase(projectId, classRecord, format)) {
                is AppResult.Success -> {
                    loadedDocument.value = res.value
                    targetLineNumber.value = jumpLine ?: 1
                    scrollTriggerToken.value = scrollTriggerToken.value + 1
                }
                is AppResult.Failure -> {
                    activeError.value = res.error
                }
            }
        }
    }

    fun switchCodeFormat(format: DecompilerOutputFormat) {
        if (codeFormat.value == format && loadedDocument.value?.format == format) return
        val current = uiState.value.selectedClass ?: return
        selectClass(current, format = format)
    }

    fun jumpToMethod(method: DecompiledMethodMetadata, inSmali: Boolean) {
        val current = uiState.value.selectedClass ?: return
        val targetFormat = if (inSmali) DecompilerOutputFormat.SMALI else codeFormat.value
        val line = if (targetFormat == DecompilerOutputFormat.SMALI) method.smaliLineStart else method.javaLineStart
        if (loadedDocument.value?.classId == current.stableId && loadedDocument.value?.format == targetFormat) {
            targetLineNumber.value = line
            scrollTriggerToken.value = scrollTriggerToken.value + 1
        } else {
            selectClass(current, format = targetFormat, jumpLine = line)
        }
    }

    fun onSearchQueryChanged(query: String) {
        inClassSearchQuery.value = query
        activeSearchMatchIndex.value = 0
        val matches = computeSearchMatchLines(loadedDocument.value?.content, query)
        if (matches.isNotEmpty()) {
            targetLineNumber.value = matches.first()
            scrollTriggerToken.value = scrollTriggerToken.value + 1
        }
    }

    fun stepSearchMatch(delta: Int) {
        val matches = uiState.value.matchingLineNumbers
        if (matches.isEmpty()) return
        val next = (uiState.value.activeSearchMatchIndex + delta).mod(matches.size)
        activeSearchMatchIndex.value = next
        targetLineNumber.value = matches[next]
        scrollTriggerToken.value = scrollTriggerToken.value + 1
    }

    fun selectResourceFilter(filter: ResourceFilter) {
        resourceFilter.value = filter
    }

    fun openXmlPreview(resource: DecodedResourceEntry) {
        viewModelScope.launch {
            when (val res = loadDecodedXmlUseCase(projectId, resource)) {
                is AppResult.Success -> {
                    selectedXmlResource.value = resource
                    loadedXmlText.value = res.value
                }
                is AppResult.Failure -> activeError.value = res.error
            }
        }
    }

    fun closeXmlPreview() {
        selectedXmlResource.value = null
        loadedXmlText.value = null
    }

    fun importMappingFromUri(uriString: String) {
        activeError.value = null
        viewModelScope.launch {
            when (val res = importMappingFileUseCase(projectId, uriString)) {
                is AppResult.Success -> {
                    transientNotice.value =
                        "Imported ${res.value.displayName} (${res.value.classMappingCount} classes). Enable it explicitly to apply on next decompilation."
                }
                is AppResult.Failure -> activeError.value = res.error
            }
        }
    }

    fun toggleMappingActive(mapping: MappingFileRecord, enable: Boolean) {
        viewModelScope.launch {
            val targetId = if (enable) mapping.mappingId else null
            when (val res = setActiveMappingUseCase(projectId, targetId)) {
                is AppResult.Success -> {
                    transientNotice.value = if (enable) {
                        "Activated ${mapping.displayName}. Run Decompiler to generate remapped view."
                    } else {
                        "Deactivated R8/ProGuard mapping. Run Decompiler to inspect raw descriptors."
                    }
                }
                is AppResult.Failure -> activeError.value = res.error
            }
        }
    }

    fun dismissError() {
        activeError.value = null
    }

    fun dismissNotice() {
        transientNotice.value = null
    }

    private fun computeSearchMatchLines(content: String?, query: String): List<Int> {
        if (content.isNullOrEmpty() || query.isBlank()) return emptyList()
        val lower = query.lowercase()
        val matches = mutableListOf<Int>()
        content.lineSequence().forEachIndexed { idx, line ->
            if (line.lowercase().contains(lower)) {
                matches += idx + 1 // 1-based line number
            }
        }
        return matches
    }

    private data class ViewerSlice(
        val tab: DecompilerTab,
        val dexFilter: String?,
        val classId: String?,
        val format: DecompilerOutputFormat,
        val doc: DecompiledSourceDocument?,
        val targetLine: Int?,
        val scrollToken: Int,
        val searchQuery: String,
        val matchLines: List<Int>,
        val matchIndex: Int,
    )

    private data class ResourceAndMessageSlice(
        val filter: ResourceFilter,
        val xmlResource: DecodedResourceEntry?,
        val xmlText: String?,
        val error: AppError?,
        val notice: String?,
    )

    companion object {
        fun factory(container: AppContainer, projectId: ProjectId): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    return DecompilerViewModel(
                        projectId = projectId,
                        observeProjectsUseCase = container.observeProjectsUseCase,
                        observeSettingsUseCase = container.observeSettingsUseCase,
                        observeLatestDecompilationJobUseCase = container.observeLatestDecompilationJobUseCase,
                        observeLatestUsableDecompilationJobUseCase = container.observeLatestUsableDecompilationJobUseCase,
                        observeDecompiledDexUnitsUseCase = container.observeDecompiledDexUnitsUseCase,
                        observeDecompiledClassesUseCase = container.observeDecompiledClassesUseCase,
                        observeDecodedResourcesUseCase = container.observeDecodedResourcesUseCase,
                        observeMappingFilesUseCase = container.observeMappingFilesUseCase,
                        decompileProjectUseCase = container.decompileProjectUseCase,
                        loadDecompiledSourceUseCase = container.loadDecompiledSourceUseCase,
                        loadDecodedXmlUseCase = container.loadDecodedXmlUseCase,
                        importMappingFileUseCase = container.importMappingFileUseCase,
                        setActiveMappingUseCase = container.setActiveMappingUseCase,
                    ) as T
                }
            }
    }
}
