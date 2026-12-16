package com.example.explorer

import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompilerOutputFormat
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactRecord

enum class ExplorerDocumentKind(val label: String) {
    CLASS("Class"),
    MANIFEST("Manifest"),
    XML_RESOURCE("Decoded XML"),
    TEXT_RESOURCE_OR_ASSET("Text Resource / Asset"),
    RESOURCE_TABLE("Resource Table"),
}

enum class ExplorerFormat(val label: String, val extensionBadge: String) {
    JAVA_LIKE_RECONSTRUCTED("Java-like (Reconstructed)", ".java (reconstructed)"),
    SMALI("Smali", ".smali"),
    DECODED_XML("Decoded XML", ".xml"),
    TEXT_RAW("Text / Summary", ".txt"),
    RESOURCE_TABLE("Resource Table", "resources.arsc"),
    ;

    fun toDecompilerFormat(): DecompilerOutputFormat = when (this) {
        JAVA_LIKE_RECONSTRUCTED -> DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED
        SMALI -> DecompilerOutputFormat.SMALI
        DECODED_XML -> DecompilerOutputFormat.DECODED_XML
        RESOURCE_TABLE -> DecompilerOutputFormat.RESOURCE_TABLE
        TEXT_RAW -> DecompilerOutputFormat.RESOURCE_TABLE
    }
}

data class ExplorerDocumentRef(
    val documentId: String,
    val projectId: ProjectId,
    val kind: ExplorerDocumentKind,
    val title: String,
    val subtitle: String,
    val packageName: String? = null,
    val originalDescriptor: String? = null,
    val dexFileName: String? = null,
    val availableFormats: List<ExplorerFormat>,
    val defaultFormat: ExplorerFormat,
    val classRecord: DecompiledClassRecord? = null,
    val resourceEntry: DecodedResourceEntry? = null,
    val extractedArtifact: ExtractedArtifactRecord? = null,
    val isIncompleteOrApproximate: Boolean = false,
    val statusWarnings: List<String> = emptyList(),
)

data class ExplorerLoadedDocument(
    val documentRef: ExplorerDocumentRef,
    val format: ExplorerFormat,
    val lines: List<String>,
    val rawText: String,
    val hasMeaningfulLineNumbers: Boolean,
    val gutterTitle: String,
    val gutterLabels: List<String?>,
    val isIncompleteOrApproximate: Boolean,
    val bannerTitle: String? = null,
    val bannerBody: String? = null,
    val warnings: List<String> = emptyList(),
    /** 0-based line indices keyed by stable symbol ID (method stableId, field descriptor, component name, etc.). */
    val symbolLineIndices: Map<String, Int> = emptyMap(),
    val crossLinks: List<ExplorerNavLink> = emptyList(),
    val truncated: Boolean = false,
)

enum class ExplorerNavLinkKind(val label: String) {
    CLASS_REFERENCE("Referenced Class"),
    MANIFEST_COMPONENT("Manifest Component"),
    RESOURCE_REFERENCE("Resource"),
}

data class ExplorerNavLink(
    val id: String,
    val kind: ExplorerNavLinkKind,
    val label: String,
    val detail: String,
    val targetDocumentId: String?,
    val targetFormat: ExplorerFormat? = null,
    val targetSymbolId: String? = null,
    val targetLineNumber: Int? = null,
    val isResolvable: Boolean = targetDocumentId != null,
)

data class PackageTreeNode(
    val nodeId: String,
    val segmentName: String,
    val fullPackageName: String,
    val isFallbackGroup: Boolean = false,
    val fallbackReason: String? = null,
    val children: List<PackageTreeNode> = emptyList(),
    val classes: List<DecompiledClassRecord> = emptyList(),
    val totalClassCount: Int = 0,
    val dexOrigins: List<String> = emptyList(),
)

sealed interface FlatTreeItem {
    val itemId: String
    val depth: Int

    data class PackageRow(
        override val itemId: String,
        override val depth: Int,
        val node: PackageTreeNode,
        val isExpanded: Boolean,
    ) : FlatTreeItem

    data class ClassRow(
        override val itemId: String,
        override val depth: Int,
        val classRecord: DecompiledClassRecord,
        val documentId: String,
    ) : FlatTreeItem
}

enum class ExplorerBookmarkType(val label: String) {
    CLASS("Class"),
    METHOD("Method"),
    RESOURCE("Resource"),
    MANIFEST("Manifest"),
    FILE("File"),
}

data class ExplorerBookmark(
    val bookmarkId: String,
    val projectId: ProjectId,
    val targetType: ExplorerBookmarkType,
    val documentId: String,
    val symbolId: String? = null,
    val title: String,
    val subtitle: String,
    val dexOrigin: String? = null,
    val format: ExplorerFormat? = null,
    val lineNumber: Int? = null,
    val createdAtEpochMs: Long,
)

enum class ExplorerRecentType(val label: String) {
    FILE("File"),
    SYMBOL("Symbol"),
}

data class ExplorerRecentEntry(
    val entryId: String,
    val projectId: ProjectId,
    val entryType: ExplorerRecentType,
    val documentId: String,
    val symbolId: String? = null,
    val title: String,
    val subtitle: String,
    val dexOrigin: String? = null,
    val format: ExplorerFormat? = null,
    val lineNumber: Int? = null,
    val visitedAtEpochMs: Long,
)

data class ExplorerPreferences(
    val projectId: ProjectId,
    val lastDocumentId: String? = null,
    val lastFormat: ExplorerFormat = ExplorerFormat.JAVA_LIKE_RECONSTRUCTED,
    val lastSymbolId: String? = null,
    val expandedPackageIds: Set<String> = emptySet(),
    val fontSizeSp: Int = 12,
    val wordWrap: Boolean = false,
    val showLineNumbers: Boolean = true,
    val showDetailsPanel: Boolean = true,
)

data class BreadcrumbSegment(
    val id: String,
    val label: String,
    val packageId: String? = null,
    val documentId: String? = null,
    val symbolId: String? = null,
)

data class ExplorerDocumentCatalog(
    val documentsById: Map<String, ExplorerDocumentRef>,
    val classDocumentsByClassId: Map<String, ExplorerDocumentRef>,
    val classDocumentsByDescriptor: Map<String, ExplorerDocumentRef>,
    val classDocumentsByDisplayName: Map<String, ExplorerDocumentRef>,
    val xmlDocumentsByEntryId: Map<String, ExplorerDocumentRef>,
    val manifestDocument: ExplorerDocumentRef?,
    val resourceTableDocument: ExplorerDocumentRef?,
    val textArtifactDocuments: List<ExplorerDocumentRef>,
    val decodedManifest: DecodedManifestDocument?,
)
