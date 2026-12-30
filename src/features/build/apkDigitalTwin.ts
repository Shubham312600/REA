/**
 * APK Digital Twin extending the canonical `ProjectIntelligenceGraph`.
 */

import {
  buildProjectIntelligenceGraph,
  type IntelligenceEdge,
  type IntelligenceGraphBuildInput,
  type IntelligenceNode,
  type IntelligenceNodeKind,
  type ProjectIntelligenceGraph,
} from '../analysis/projectIntelligenceGraph';
import type { ApkInventoryReport } from './apkInventory';

export interface ApkDigitalTwinSummary {
  nodeCount: number;
  edgeCount: number;
  extractedEdgeCount: number;
  inferredEdgeCount: number;
  dexCount: number;
  nativeAbiCount: number;
  resourceCount: number;
  manifestComponentCount: number;
  countsByKind: Partial<Record<IntelligenceNodeKind, number>>;
}

export interface ApkDigitalTwin {
  projectId: string;
  packageName: string;
  sourceApkSha256: string;
  inventoryDigestSha256: string;
  dexPaths: ReadonlyArray<string>;
  nativeAbis: ReadonlyArray<string>;
  buildEntryCount: number;
  totalUncompressedBytes: number;
  graph: ProjectIntelligenceGraph;
  entryNodeIdsByPath: Record<string, string>;
  summary: ApkDigitalTwinSummary;
  createdAtIso: string;
}

export interface BuildApkDigitalTwinInput {
  projectId: string;
  packageName: string;
  inventory: ApkInventoryReport;
  classes?: IntelligenceGraphBuildInput['classes'];
  methods?: IntelligenceGraphBuildInput['methods'];
  calls?: IntelligenceGraphBuildInput['calls'];
  manifestComponents?: IntelligenceGraphBuildInput['manifestComponents'];
  permissions?: IntelligenceGraphBuildInput['permissions'];
  intents?: IntelligenceGraphBuildInput['intents'];
  apiReferences?: IntelligenceGraphBuildInput['apiReferences'];
  dependencies?: IntelligenceGraphBuildInput['dependencies'];
  findings?: IntelligenceGraphBuildInput['findings'];
  nowIso?: string;
}

export interface DigitalTwinDependentHit {
  node: IntelligenceNode;
  hopDistance: number;
  viaEdge: IntelligenceEdge;
}

export interface ApkDigitalTwinDiff {
  dexCountDelta: number;
  addedAbis: string[];
  removedAbis: string[];
  addedNodeIds: string[];
  removedNodeIds: string[];
  uncompressedBytesDelta: number;
}

export function buildApkDigitalTwin(input: BuildApkDigitalTwinInput): ApkDigitalTwin {
  const nowIso = input.nowIso ?? new Date().toISOString();

  const dexModules = input.inventory.dexPaths.map((dexPath) => ({
    name: dexPath,
    sourceLocation: dexPath,
  }));

  const resources = input.inventory.entries
    .filter((e) => e.category === 'RES_XML' || e.category === 'RES_ASSET' || e.category === 'ASSET')
    .map((e) => ({
      path: e.normalizedPath,
      kind: e.category,
    }));

  const nativeDeps = input.inventory.entries
    .filter((e) => e.category === 'NATIVE_LIB')
    .map((e) => ({
      name: e.normalizedPath,
      version: e.abi ?? 'unknown-abi',
      sourceLocation: e.normalizedPath,
    }));

  const mergedDeps = [...(input.dependencies ?? []), ...nativeDeps];

  const graph = buildProjectIntelligenceGraph({
    projectId: input.projectId,
    packageName: input.packageName,
    dexModules,
    classes: input.classes,
    methods: input.methods,
    calls: input.calls,
    resources,
    manifestComponents: input.manifestComponents,
    permissions: input.permissions,
    intents: input.intents,
    apiReferences: input.apiReferences,
    dependencies: mergedDeps,
    findings: input.findings,
    nowIso,
  });

  const entryNodeIdsByPath: Record<string, string> = {};
  for (const node of graph.nodes) {
    if (node.sourceLocation) {
      entryNodeIdsByPath[node.sourceLocation] = node.id;
    }
  }

  const countsByKind: Partial<Record<IntelligenceNodeKind, number>> = {};
  for (const node of graph.nodes) {
    countsByKind[node.kind] = (countsByKind[node.kind] ?? 0) + 1;
  }

  return {
    projectId: input.projectId,
    packageName: input.packageName,
    sourceApkSha256: input.inventory.apkSha256,
    inventoryDigestSha256: input.inventory.inventoryDigestSha256,
    dexPaths: [...input.inventory.dexPaths],
    nativeAbis: [...input.inventory.nativeAbis],
    buildEntryCount: input.inventory.entryCount,
    totalUncompressedBytes: input.inventory.totalUncompressedBytes,
    graph,
    entryNodeIdsByPath,
    summary: {
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      extractedEdgeCount: graph.extractedEdgeCount,
      inferredEdgeCount: graph.inferredEdgeCount,
      dexCount: input.inventory.dexPaths.length,
      nativeAbiCount: input.inventory.nativeAbis.length,
      resourceCount: resources.length,
      manifestComponentCount: (input.manifestComponents ?? []).length,
      countsByKind,
    },
    createdAtIso: nowIso,
  };
}

export function queryDigitalTwinDependents(
  twin: ApkDigitalTwin,
  startNodeId: string,
  maxDepth = 3,
): DigitalTwinDependentHit[] {
  const nodeById = new Map(twin.graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, IntelligenceEdge[]>();
  for (const edge of twin.graph.edges) {
    const list = adj.get(edge.from) ?? [];
    list.push(edge);
    adj.set(edge.from, list);
  }

  const visited = new Set<string>([startNodeId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: startNodeId, depth: 0 }];
  const hits: DigitalTwinDependentHit[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= maxDepth) continue;
    for (const edge of adj.get(current.id) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      const targetNode = nodeById.get(edge.to);
      if (targetNode) {
        hits.push({ node: targetNode, hopDistance: current.depth + 1, viaEdge: edge });
      }
      queue.push({ id: edge.to, depth: current.depth + 1 });
    }
  }

  return hits;
}

export function diffApkDigitalTwins(
  baseline: ApkDigitalTwin,
  candidate: ApkDigitalTwin,
): ApkDigitalTwinDiff {
  const baseAbis = new Set(baseline.nativeAbis);
  const candAbis = new Set(candidate.nativeAbis);
  const addedAbis = candidate.nativeAbis.filter((a) => !baseAbis.has(a)).sort();
  const removedAbis = baseline.nativeAbis.filter((a) => !candAbis.has(a)).sort();

  const baseNodes = new Set(baseline.graph.nodes.map((n) => n.id));
  const candNodes = new Set(candidate.graph.nodes.map((n) => n.id));
  const addedNodeIds = [...candNodes].filter((id) => !baseNodes.has(id)).sort();
  const removedNodeIds = [...baseNodes].filter((id) => !candNodes.has(id)).sort();

  return {
    dexCountDelta: candidate.summary.dexCount - baseline.summary.dexCount,
    addedAbis,
    removedAbis,
    addedNodeIds,
    removedNodeIds,
    uncompressedBytesDelta: candidate.totalUncompressedBytes - baseline.totalUncompressedBytes,
  };
}
