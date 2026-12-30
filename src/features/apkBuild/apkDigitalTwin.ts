/**
 * APK Digital Twin extending `ProjectIntelligenceGraph` with deterministic APK inventory entries,
 * native ABIs, fields, resource IDs, assets, build artifacts, and twin diffing.
 */

import {
  buildProjectIntelligenceGraph,
  type IntelligenceGraphBuildInput,
  type IntelligenceNode,
  type ProjectIntelligenceGraph,
} from '../analysis/projectIntelligenceGraph';
import type { ApkInventorySuccess } from './apkInventory';

export interface ApkDigitalTwinSummary {
  dexCount: number;
  nativeAbiCount: number;
  resourceCount: number;
  manifestComponentCount: number;
  extractedEdgeCount: number;
  inferredEdgeCount: number;
  dynamicEdgeCount: number;
  aiHypothesizedEdgeCount: number;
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
}

export interface BuildApkDigitalTwinInput {
  projectId: string;
  packageName: string;
  inventory: ApkInventorySuccess;
  classes?: IntelligenceGraphBuildInput['classes'];
  methods?: IntelligenceGraphBuildInput['methods'];
  fields?: IntelligenceGraphBuildInput['fields'];
  calls?: IntelligenceGraphBuildInput['calls'];
  manifestComponents?: IntelligenceGraphBuildInput['manifestComponents'];
  permissions?: IntelligenceGraphBuildInput['permissions'];
  buildArtifacts?: IntelligenceGraphBuildInput['buildArtifacts'];
  nowIso?: string;
}

export function buildApkDigitalTwin(input: BuildApkDigitalTwinInput): ApkDigitalTwin {
  const dexModules = input.inventory.dexPaths.map((dexPath) => ({
    name: dexPath,
    sourceLocation: dexPath,
  }));
  const resources: { path: string; kind?: string }[] = [];
  const resourceIds: { idHex: string; name: string; type?: string; sourceLocation: string }[] = [];
  const assets: { path: string; sizeBytes?: number }[] = [];
  const nativeLibs: { path: string; abi?: string; sourceLocation: string }[] = [];

  for (const entry of input.inventory.entries) {
    if (entry.category === 'RESOURCES_ARSC') {
      resources.push({ path: entry.normalizedPath, kind: 'arsc' });
      resourceIds.push({
        idHex: '0x7f000000',
        name: entry.normalizedPath,
        type: 'table',
        sourceLocation: entry.normalizedPath,
      });
    } else if (entry.category === 'RES_XML' || entry.category === 'RES_OTHER') {
      resources.push({ path: entry.normalizedPath, kind: entry.category.toLowerCase() });
    } else if (entry.category === 'ASSET') {
      assets.push({ path: entry.normalizedPath, sizeBytes: entry.uncompressedSize });
    } else if (entry.category === 'NATIVE_LIB') {
      nativeLibs.push({
        path: entry.normalizedPath,
        abi: entry.abi ?? undefined,
        sourceLocation: entry.normalizedPath,
      });
    }
  }

  const graph = buildProjectIntelligenceGraph({
    projectId: input.projectId,
    packageName: input.packageName,
    dexModules,
    classes: input.classes,
    methods: input.methods,
    fields: input.fields,
    calls: input.calls,
    resources,
    resourceIds,
    assets,
    nativeLibs,
    manifestComponents: input.manifestComponents,
    permissions: input.permissions,
    buildArtifacts: input.buildArtifacts,
    nowIso: input.nowIso,
  });

  const entryNodeIdsByPath: Record<string, string> = {};
  for (const node of graph.nodes) {
    if (
      node.kind === 'module_dex' ||
      node.kind === 'resource_layout' ||
      node.kind === 'asset' ||
      node.kind === 'native_lib'
    ) {
      entryNodeIdsByPath[node.label] = node.id;
    }
  }

  return {
    projectId: input.projectId,
    packageName: input.packageName,
    graph,
    inventoryDigestSha256: input.inventory.inventoryDigestSha256,
    nativeAbis: [...input.inventory.nativeAbis],
    entryNodeIdsByPath,
    summary: {
      dexCount: input.inventory.dexPaths.length,
      nativeAbiCount: input.inventory.nativeAbis.length,
      resourceCount: resources.length,
      manifestComponentCount: input.manifestComponents?.length ?? 0,
      extractedEdgeCount: graph.extractedEdgeCount,
      inferredEdgeCount: graph.inferredEdgeCount,
      dynamicEdgeCount: graph.dynamicEdgeCount ?? 0,
      aiHypothesizedEdgeCount: graph.aiHypothesizedEdgeCount ?? 0,
      totalUncompressedBytes: input.inventory.totalUncompressedBytes,
    },
  };
}

export function queryDigitalTwinDependents(
  twin: ApkDigitalTwin,
  startNodeId: string,
  maxDepth = 3,
): Array<{ node: IntelligenceNode; depth: number }> {
  const nodeById = new Map(twin.graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const edge of twin.graph.edges) {
    const list = adj.get(edge.from) ?? [];
    list.push(edge.to);
    adj.set(edge.from, list);
  }

  const visited = new Set<string>([startNodeId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: startNodeId, depth: 0 }];
  const out: Array<{ node: IntelligenceNode; depth: number }> = [];

  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr.depth >= maxDepth) continue;
    for (const nextId of adj.get(curr.id) ?? []) {
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      const node = nodeById.get(nextId);
      if (node) out.push({ node, depth: curr.depth + 1 });
      queue.push({ id: nextId, depth: curr.depth + 1 });
    }
  }

  return out;
}

export interface ApkDigitalTwinDiff {
  dexCountDelta: number;
  addedAbis: string[];
  removedAbis: string[];
  addedNodeIds: string[];
  removedNodeIds: string[];
  uncompressedBytesDelta: number;
}

export function diffApkDigitalTwins(
  baseline: ApkDigitalTwin,
  candidate: ApkDigitalTwin,
): ApkDigitalTwinDiff {
  const baseAbis = new Set(baseline.nativeAbis);
  const candAbis = new Set(candidate.nativeAbis);
  const baseNodes = new Set(baseline.graph.nodes.map((n) => n.id));
  const candNodes = new Set(candidate.graph.nodes.map((n) => n.id));

  return {
    dexCountDelta: candidate.summary.dexCount - baseline.summary.dexCount,
    addedAbis: [...candAbis].filter((a) => !baseAbis.has(a)).sort(),
    removedAbis: [...baseAbis].filter((a) => !candAbis.has(a)).sort(),
    addedNodeIds: [...candNodes].filter((id) => !baseNodes.has(id)).sort(),
    removedNodeIds: [...baseNodes].filter((id) => !candNodes.has(id)).sort(),
    uncompressedBytesDelta:
      candidate.summary.totalUncompressedBytes - baseline.summary.totalUncompressedBytes,
  };
}
