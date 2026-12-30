import {
  buildProjectIntelligenceGraph,
  upsertIntelligenceNodesAndEdges,
  type IntelligenceEdge,
  type IntelligenceEdgeProvenance,
  type IntelligenceNode,
  type ProjectIntelligenceGraph,
} from '../analysis/projectIntelligenceGraph';
import type { ApkInventory } from './apkInventory';

export interface ApkDigitalTwinSummary {
  nodeCount: number;
  edgeCount: number;
  extractedEdgeCount: number;
  inferredEdgeCount: number;
  dynamicEdgeCount: number;
  aiHypothesizedEdgeCount: number;
  dexCount: number;
  nativeAbiCount: number;
  resourceCount: number;
  manifestComponentCount: number;
  totalUncompressedBytes: number;
}

export interface ApkDigitalTwin {
  projectId: string;
  packageName: string;
  graph: ProjectIntelligenceGraph;
  inventoryDigestSha256: string;
  nativeAbis: string[];
  entryNodeIdsByPath: Record<string, string>;
  summary: ApkDigitalTwinSummary;
  builtAtIso: string;
}

export interface ApkDigitalTwinDiff {
  dexCountDelta: number;
  uncompressedBytesDelta: number;
  addedAbis: string[];
  removedAbis: string[];
  addedNodeIds: string[];
  removedNodeIds: string[];
}

export interface ApkDigitalTwinInput {
  projectId: string;
  packageName: string;
  inventory: ApkInventory;
  classes?: Array<{ name: string; dexName: string; sourceLocation: string }>;
  methods?: Array<{ id: string; className: string; signature: string; sourceLocation: string }>;
  fields?: Array<{ id: string; className: string; name: string; descriptor?: string; sourceLocation: string }>;
  buildArtifacts?: Array<{ id: string; label: string; sha256?: string; sourceLocation: string }>;
  calls?: Array<{
    fromMethodId: string;
    toMethodId: string;
    provenance: IntelligenceEdgeProvenance;
    sourceLocation: string;
  }>;
  manifestComponents?: Array<{
    name: string;
    componentType: 'activity' | 'service' | 'receiver' | 'provider';
    exported: boolean;
    sourceLocation: string;
  }>;
  nowIso?: string;
}

export function buildApkDigitalTwin(input: ApkDigitalTwinInput): ApkDigitalTwin {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const inv = input.inventory;
  const dexModules = inv.dexPaths.map((p) => ({ name: p, sourceLocation: p }));
  const layouts = inv.entries
    .filter((e) => e.category === 'RES_XML' || e.category === 'RES_ASSET')
    .map((e) => ({ name: e.normalizedPath, sourceLocation: e.normalizedPath }));

  const baseGraph = buildProjectIntelligenceGraph({
    projectId: input.projectId,
    packageName: input.packageName,
    dexModules,
    classes: (input.classes ?? []).map((c) => ({
      name: c.name,
      dexName: c.dexName,
      sourceLocation: c.sourceLocation,
    })),
    methods: (input.methods ?? []).map((m) => ({
      id: m.id,
      className: m.className,
      signature: m.signature,
      sourceLocation: m.sourceLocation,
    })),
    fields: (input.fields ?? []).map((f) => ({
      id: f.id,
      className: f.className,
      name: f.name,
      descriptor: f.descriptor,
      sourceLocation: f.sourceLocation,
    })),
    buildArtifacts: (input.buildArtifacts ?? []).map((a) => ({
      id: a.id,
      label: a.label,
      sha256: a.sha256,
      sourceLocation: a.sourceLocation,
    })),
    calls: (input.calls ?? []).map((c) => ({
      fromMethodId: c.fromMethodId,
      toMethodId: c.toMethodId,
      provenance: c.provenance,
      sourceLocation: c.sourceLocation,
    })),
    resources: layouts.map((l) => ({ path: l.sourceLocation, kind: 'layout' })),
    manifestComponents: (input.manifestComponents ?? []).map((c) => ({
      name: c.name,
      componentType: c.componentType,
      exported: c.exported,
      sourceLocation: c.sourceLocation,
    })),
    nowIso,
  });

  const extraNodes: IntelligenceNode[] = [];
  const extraEdges: IntelligenceEdge[] = [];
  const entryNodeIdsByPath: Record<string, string> = {};
  const pkgNodeId = `pkg:${input.packageName}`;

  for (const node of baseGraph.nodes) {
    if (node.kind === 'module_dex' && node.sourceLocation) {
      entryNodeIdsByPath[node.sourceLocation] = node.id;
    } else if (node.kind === 'resource_layout' && node.sourceLocation) {
      entryNodeIdsByPath[node.sourceLocation] = node.id;
    }
  }

  for (const entry of inv.entries) {
    if (entryNodeIdsByPath[entry.normalizedPath]) continue;
    const nodeId = `entry:${entry.normalizedPath}`;
    entryNodeIdsByPath[entry.normalizedPath] = nodeId;
    const kind: IntelligenceNode['kind'] =
      entry.category === 'DEX'
        ? 'module_dex'
        : entry.category === 'NATIVE_LIB'
          ? 'native_lib'
          : entry.category === 'ASSET'
            ? 'asset'
            : entry.category === 'RESOURCES_ARSC'
              ? 'resource_id'
              : entry.category === 'MANIFEST'
                ? 'manifest_component'
                : 'resource_layout';

    extraNodes.push({
      id: nodeId,
      kind,
      label: entry.normalizedPath,
      sourceLocation: entry.normalizedPath,
      metadata: {
        category: entry.category,
        uncompressedSize: entry.uncompressedSize,
        compressionMethod: entry.compressionMethod,
        ...(entry.abi ? { abi: entry.abi } : {}),
      },
    });
    extraEdges.push({
      id: `edge:contains:${pkgNodeId}->${nodeId}`,
      from: pkgNodeId,
      to: nodeId,
      relation: 'contains',
      provenance: 'EXTRACTED',
      sourceLocation: entry.normalizedPath,
    });
  }

  // Ensure class & method traversal edges link cleanly from DEX entry nodes.
  for (const cls of input.classes ?? []) {
    const dexId = entryNodeIdsByPath[cls.dexName];
    const clsNode = baseGraph.nodes.find((n) => n.kind === 'class' && n.label === cls.name);
    if (dexId && clsNode) {
      extraEdges.push({
        id: `edge:defines:${dexId}->${clsNode.id}`,
        from: dexId,
        to: clsNode.id,
        relation: 'defines_class',
        provenance: 'EXTRACTED',
        sourceLocation: cls.sourceLocation,
      });
    }
  }

  const graph = upsertIntelligenceNodesAndEdges(baseGraph, extraNodes, extraEdges, nowIso);
  const totalUncompressedBytes = inv.entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
  const resourceCount = inv.entries.filter(
    (e) =>
      e.category === 'RESOURCES_ARSC' ||
      e.category === 'RES_XML' ||
      e.category === 'RES_ASSET',
  ).length;

  return {
    projectId: input.projectId,
    packageName: input.packageName,
    graph,
    inventoryDigestSha256: inv.inventoryDigestSha256,
    nativeAbis: [...inv.nativeAbis],
    entryNodeIdsByPath,
    summary: {
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      extractedEdgeCount: graph.extractedEdgeCount,
      inferredEdgeCount: graph.inferredEdgeCount,
      dynamicEdgeCount: graph.dynamicEdgeCount ?? 0,
      aiHypothesizedEdgeCount: graph.aiHypothesizedEdgeCount ?? 0,
      dexCount: inv.dexPaths.length,
      nativeAbiCount: inv.nativeAbis.length,
      resourceCount,
      manifestComponentCount: (input.manifestComponents ?? []).length,
      totalUncompressedBytes,
    },
    builtAtIso: nowIso,
  };
}

export function queryDigitalTwinDependents(
  twin: ApkDigitalTwin,
  startNodeId: string,
  maxDepth = 3,
): Array<{ node: IntelligenceNode; depth: number; provenance: IntelligenceEdgeProvenance }> {
  const nodeById = new Map(twin.graph.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, IntelligenceEdge[]>();
  for (const edge of twin.graph.edges) {
    const bucket = outgoing.get(edge.from) ?? [];
    bucket.push(edge);
    outgoing.set(edge.from, bucket);
  }

  const visited = new Set<string>([startNodeId]);
  const queue: Array<{ id: string; depth: number; provenance: IntelligenceEdgeProvenance }> = [
    { id: startNodeId, depth: 0, provenance: 'EXTRACTED' },
  ];
  const results: Array<{ node: IntelligenceNode; depth: number; provenance: IntelligenceEdgeProvenance }> = [];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.depth >= maxDepth) continue;
    for (const edge of outgoing.get(cur.id) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      const targetNode = nodeById.get(edge.to);
      if (targetNode) {
        results.push({ node: targetNode, depth: cur.depth + 1, provenance: edge.provenance });
      }
      queue.push({ id: edge.to, depth: cur.depth + 1, provenance: edge.provenance });
    }
  }

  return results;
}

export function diffApkDigitalTwins(
  baseline: ApkDigitalTwin,
  candidate: ApkDigitalTwin,
): ApkDigitalTwinDiff {
  const baseAbis = new Set(baseline.nativeAbis);
  const candAbis = new Set(candidate.nativeAbis);
  const addedAbis = [...candAbis].filter((a) => !baseAbis.has(a)).sort();
  const removedAbis = [...baseAbis].filter((a) => !candAbis.has(a)).sort();

  const baseNodes = new Set(baseline.graph.nodes.map((n) => n.id));
  const candNodes = new Set(candidate.graph.nodes.map((n) => n.id));
  const addedNodeIds = [...candNodes].filter((id) => !baseNodes.has(id)).sort();
  const removedNodeIds = [...baseNodes].filter((id) => !candNodes.has(id)).sort();

  return {
    dexCountDelta: candidate.summary.dexCount - baseline.summary.dexCount,
    uncompressedBytesDelta:
      candidate.summary.totalUncompressedBytes - baseline.summary.totalUncompressedBytes,
    addedAbis,
    removedAbis,
    addedNodeIds,
    removedNodeIds,
  };
}
