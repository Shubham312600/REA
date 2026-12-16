package com.example.explorer

import com.example.decompiler.DecompiledClassRecord

/**
 * Builds a deterministic hierarchical package tree exclusively from actual [DecompiledClassRecord]s.
 * Preserves original DEX descriptors and isolates empty or malformed descriptors in safe fallback groups.
 */
object PackageTreeBuilder {

    const val DEFAULT_PACKAGE_NODE_ID = "pkg:__default__"
    const val DEFAULT_PACKAGE_LABEL = "(default package)"
    const val INVALID_DESCRIPTOR_NODE_ID = "pkg:__invalid__"
    const val INVALID_DESCRIPTOR_LABEL = "(invalid descriptor)"

    private val VALID_CLASS_DESCRIPTOR = Regex("""^L[^\s;]+;$""")

    fun classDocumentId(classStableId: String): String = "class:$classStableId"

    fun buildTree(
        classes: List<DecompiledClassRecord>,
        dexFilter: String? = null,
    ): List<PackageTreeNode> {
        val filtered = if (dexFilter == null) classes else classes.filter { it.dexFileName == dexFilter }
        if (filtered.isEmpty()) return emptyList()

        val rootMutable = MutablePackageNode(
            nodeId = "pkg:__root__",
            segmentName = "",
            fullPackageName = "",
        )
        val defaultPkgClasses = mutableListOf<DecompiledClassRecord>()
        val invalidClasses = mutableListOf<DecompiledClassRecord>()

        for (cls in filtered) {
            val classification = classifyPackage(cls)
            when (classification) {
                is PackageClassification.Invalid -> invalidClasses += cls
                is PackageClassification.DefaultPackage -> defaultPkgClasses += cls
                is PackageClassification.Valid -> {
                    var cursor = rootMutable
                    val acc = StringBuilder()
                    for (seg in classification.segments) {
                        if (acc.isNotEmpty()) acc.append('.')
                        acc.append(seg)
                        val fullPkg = acc.toString()
                        cursor = cursor.children.getOrPut(seg) {
                            MutablePackageNode(
                                nodeId = "pkg:$fullPkg",
                                segmentName = seg,
                                fullPackageName = fullPkg,
                            )
                        }
                    }
                    cursor.classes += cls
                }
            }
        }

        val result = mutableListOf<PackageTreeNode>()
        result += rootMutable.children.values
            .sortedBy { it.segmentName.lowercase() }
            .map { it.toImmutable() }

        if (defaultPkgClasses.isNotEmpty()) {
            val sorted = defaultPkgClasses.sortedBy { it.effectiveDisplayName.lowercase() }
            result += PackageTreeNode(
                nodeId = DEFAULT_PACKAGE_NODE_ID,
                segmentName = DEFAULT_PACKAGE_LABEL,
                fullPackageName = "",
                isFallbackGroup = true,
                fallbackReason = "Classes without a Java package declaration in DEX.",
                children = emptyList(),
                classes = sorted,
                totalClassCount = sorted.size,
                dexOrigins = sorted.map { it.dexFileName }.distinct().sorted(),
            )
        }

        if (invalidClasses.isNotEmpty()) {
            val sorted = invalidClasses.sortedBy { it.descriptor.lowercase() }
            result += PackageTreeNode(
                nodeId = INVALID_DESCRIPTOR_NODE_ID,
                segmentName = INVALID_DESCRIPTOR_LABEL,
                fullPackageName = INVALID_DESCRIPTOR_LABEL,
                isFallbackGroup = true,
                fallbackReason = "Classes whose DEX descriptor or package syntax could not be validated cleanly.",
                children = emptyList(),
                classes = sorted,
                totalClassCount = sorted.size,
                dexOrigins = sorted.map { it.dexFileName }.distinct().sorted(),
            )
        }

        return result
    }

    fun flattenVisibleTree(
        roots: List<PackageTreeNode>,
        expandedPackageIds: Set<String>,
    ): List<FlatTreeItem> {
        if (roots.isEmpty()) return emptyList()
        val out = ArrayList<FlatTreeItem>(roots.size * 4)

        fun visit(node: PackageTreeNode, depth: Int) {
            val expanded = node.nodeId in expandedPackageIds
            out += FlatTreeItem.PackageRow(
                itemId = "row_${node.nodeId}",
                depth = depth,
                node = node,
                isExpanded = expanded,
            )
            if (expanded) {
                node.children.forEach { child -> visit(child, depth + 1) }
                node.classes.forEach { cls ->
                    out += FlatTreeItem.ClassRow(
                        itemId = "row_cls_${cls.stableId}",
                        depth = depth + 1,
                        classRecord = cls,
                        documentId = classDocumentId(cls.stableId),
                    )
                }
            }
        }

        roots.forEach { visit(it, 0) }
        return out
    }

    fun buildPackageBreadcrumbs(fullPackageName: String): List<BreadcrumbSegment> {
        if (fullPackageName.isBlank()) {
            return listOf(
                BreadcrumbSegment(
                    id = "bc_default_pkg",
                    label = DEFAULT_PACKAGE_LABEL,
                    packageId = DEFAULT_PACKAGE_NODE_ID,
                ),
            )
        }
        if (fullPackageName == INVALID_DESCRIPTOR_LABEL) {
            return listOf(
                BreadcrumbSegment(
                    id = "bc_invalid_pkg",
                    label = INVALID_DESCRIPTOR_LABEL,
                    packageId = INVALID_DESCRIPTOR_NODE_ID,
                ),
            )
        }
        val parts = fullPackageName.split('.').filter { it.isNotEmpty() }
        val acc = StringBuilder()
        return parts.mapIndexed { idx, part ->
            if (idx > 0) acc.append('.')
            acc.append(part)
            val full = acc.toString()
            BreadcrumbSegment(
                id = "bc_pkg_$full",
                label = part,
                packageId = "pkg:$full",
            )
        }
    }

    private fun classifyPackage(cls: DecompiledClassRecord): PackageClassification {
        val desc = cls.descriptor
        if (!VALID_CLASS_DESCRIPTOR.matches(desc) || desc.any { it.isISOControl() }) {
            return PackageClassification.Invalid
        }
        val displayPkg = cls.effectiveDisplayName.substringBeforeLast('.', "")
            .ifBlank { cls.packageName }
            .trim()
        if (displayPkg.isEmpty()) {
            return PackageClassification.DefaultPackage
        }
        if (displayPkg.startsWith('.') || displayPkg.endsWith('.') || displayPkg.contains("..")) {
            return PackageClassification.Invalid
        }
        val segments = displayPkg.split('.')
        val invalidSegment = segments.any { seg ->
            seg.isEmpty() || seg.any { ch -> ch.isWhitespace() || ch.isISOControl() || ch == '/' || ch == '\\' || ch == ';' }
        }
        return if (invalidSegment) {
            PackageClassification.Invalid
        } else {
            PackageClassification.Valid(segments)
        }
    }

    private sealed interface PackageClassification {
        data object DefaultPackage : PackageClassification
        data object Invalid : PackageClassification
        data class Valid(val segments: List<String>) : PackageClassification
    }

    private class MutablePackageNode(
        val nodeId: String,
        val segmentName: String,
        val fullPackageName: String,
    ) {
        val children = LinkedHashMap<String, MutablePackageNode>()
        val classes = mutableListOf<DecompiledClassRecord>()

        fun toImmutable(): PackageTreeNode {
            val childNodes = children.values
                .sortedBy { it.segmentName.lowercase() }
                .map { it.toImmutable() }
            val sortedClasses = classes.sortedBy { it.effectiveDisplayName.lowercase() }
            val totalClasses = sortedClasses.size + childNodes.sumOf { it.totalClassCount }
            val dexSet = LinkedHashSet<String>()
            sortedClasses.forEach { dexSet += it.dexFileName }
            childNodes.forEach { dexSet += it.dexOrigins }
            return PackageTreeNode(
                nodeId = nodeId,
                segmentName = segmentName,
                fullPackageName = fullPackageName,
                isFallbackGroup = false,
                children = childNodes,
                classes = sortedClasses,
                totalClassCount = totalClasses,
                dexOrigins = dexSet.sorted(),
            )
        }
    }
}
