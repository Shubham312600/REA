/**
 * Spec 7.1 — Project Intelligence Graph.
 *
 * Reuses existing parser outputs (manifest, call-graph classes/methods/edges,
 * resources, dependencies, API references, and AnalysisFinding records) with
 * zero duplicate parsing engine. Every edge carries an explicit source or
 * inferred provenance label and source location.
 */

import type { AnalysisFinding } from './analysisFindings';

export const INTELLIGENCE_NODE_KINDS = [
  'apk_package',
  'module_dex',
  'class',
  'method',
  'field',
  'resource_layout',
  'resource_id',
  'asset',
  'native_lib',
  'manifest_component',
  'permission',
  'intent_deeplink',
  'api_reference',
  'dependency',
  'build_artifact',
  'finding',
] as const;

export type IntelligenceNodeKind = (typeof INTELLIGENCE_NODE_KINDS)[number];

export type IntelligenceEdgeProvenance =
  | 'EXTRACTED'
  | 'INFERRED'
  | 'DYNAMIC'
  | 'AI_HYPOTHESIZED';

const PROVENANCE_RANK: Record<IntelligenceEdgeProvenance, number> = {
  AI_HYPOTHESIZED: 1,
  INFERRED: 2,
  DYNAMIC: 3,
  EXTRACTED: 4,
};

export interface IntelligenceNode {
  id: string;
  kind: IntelligenceNodeKind;
  label: string;
  sourceLocation: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface IntelligenceEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  provenance: IntelligenceEdgeProvenance;
  sourceLocation: string;
}

export interface ProjectIntelligenceGraph {
  projectId: string;
  packageName: string;
  nodes: IntelligenceNode[];
  edges: IntelligenceEdge[];
  extractedEdgeCount: number;
  inferredEdgeCount: number;
  dynamicEdgeCount?: number;
  aiHypothesizedEdgeCount?: number;
  updatedAtIso: string;
}

export interface IntelligenceGraphBuildInput {
  projectId: string;
  packageName: string;
  dexModules?: readonly { name: string; sourceLocation: string }[];
  classes?: readonly { name: string; dexName?: string; sourceLocation: string }[];
  methods?: readonly { id: string; className: string; signature: string; sourceLocation: string }[];
  fields?: readonly { id: string; className: string; name: string; descriptor?: string; sourceLocation: string }[];
  calls?: readonly { fromMethodId: string; toMethodId: string; provenance: IntelligenceEdgeProvenance; sourceLocation: string }[];
  resources?: readonly { path: string; kind?: string }[];
  resourceIds?: readonly { idHex: string; name: string; type?: string; sourceLocation: string }[];
  assets?: readonly { path: string; sizeBytes?: number }[];
  nativeLibs?: readonly { path: string; abi?: string; sourceLocation: string }[];
  buildArtifacts?: readonly { id: string; label: string; sha256?: string; sourceLocation: string }[];
  manifestComponents?: readonly { name: string; componentType: string; exported?: boolean; sourceLocation: string }[];
  permissions?: readonly { name: string; sourceLocation: string }[];
  intents?: readonly { value: string; componentName?: string; sourceLocation: string }[];
  apiReferences?: readonly { urlOrSymbol: string; callerId?: string; provenance?: IntelligenceEdgeProvenance; sourceLocation: string }[];
  dependencies?: readonly { name: string; version?: string; sourceLocation: string }[];
  findings?: readonly AnalysisFinding[];
  nowIso?: string;
}

function normalizeId(kind: IntelligenceNodeKind, rawKey: string): string {
  const cleaned = rawKey.trim().toLowerCase().replace(/[^a-z0-9._:/$-]+/g, '_');
  return `${kind}:${cleaned || 'unknown'}`;
}

function recomputeCounts(nodes: IntelligenceNode[], edges: IntelligenceEdge[]) {
  let extractedEdgeCount = 0;
  let inferredEdgeCount = 0;
  let dynamicEdgeCount = 0;
  let aiHypothesizedEdgeCount = 0;
  for (const edge of edges) {
    if (edge.provenance === 'EXTRACTED') extractedEdgeCount += 1;
    else if (edge.provenance === 'DYNAMIC') dynamicEdgeCount += 1;
    else if (edge.provenance === 'AI_HYPOTHESIZED') aiHypothesizedEdgeCount += 1;
    else inferredEdgeCount += 1;
  }
  return {
    nodes,
    edges,
    extractedEdgeCount,
    inferredEdgeCount,
    dynamicEdgeCount,
    aiHypothesizedEdgeCount,
  };
}

export function buildProjectIntelligenceGraph(
  input: IntelligenceGraphBuildInput,
): ProjectIntelligenceGraph {
  const base: ProjectIntelligenceGraph = {
    projectId: input.projectId,
    packageName: input.packageName,
    nodes: [],
    edges: [],
    extractedEdgeCount: 0,
    inferredEdgeCount: 0,
    updatedAtIso: input.nowIso ?? new Date().toISOString(),
  };

  const pkgNode: IntelligenceNode = {
    id: normalizeId('apk_package', input.packageName),
    kind: 'apk_package',
    label: input.packageName,
    sourceLocation: 'AndroidManifest.xml',
  };

  const nodesToAdd: IntelligenceNode[] = [pkgNode];
  const edgesToAdd: IntelligenceEdge[] = [];

  for (const dex of input.dexModules ?? []) {
    const id = normalizeId('module_dex', dex.name);
    nodesToAdd.push({ id, kind: 'module_dex', label: dex.name, sourceLocation: dex.sourceLocation });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:contains`,
      from: pkgNode.id,
      to: id,
      relation: 'contains',
      provenance: 'EXTRACTED',
      sourceLocation: dex.sourceLocation,
    });
  }

  for (const cls of input.classes ?? []) {
    const id = normalizeId('class', cls.name);
    nodesToAdd.push({ id, kind: 'class', label: cls.name, sourceLocation: cls.sourceLocation });
    const parentId = cls.dexName ? normalizeId('module_dex', cls.dexName) : pkgNode.id;
    edgesToAdd.push({
      id: `edge:${parentId}->${id}:defines_class`,
      from: parentId,
      to: id,
      relation: 'defines_class',
      provenance: 'EXTRACTED',
      sourceLocation: cls.sourceLocation,
    });
  }

  for (const method of input.methods ?? []) {
    const id = normalizeId('method', method.id);
    const clsId = normalizeId('class', method.className);
    nodesToAdd.push({ id, kind: 'method', label: method.signature, sourceLocation: method.sourceLocation });
    edgesToAdd.push({
      id: `edge:${clsId}->${id}:defines_method`,
      from: clsId,
      to: id,
      relation: 'defines_method',
      provenance: 'EXTRACTED',
      sourceLocation: method.sourceLocation,
    });
  }

  for (const field of input.fields ?? []) {
    const id = normalizeId('field', field.id);
    const clsId = normalizeId('class', field.className);
    nodesToAdd.push({
      id,
      kind: 'field',
      label: field.descriptor ? `${field.name}:${field.descriptor}` : field.name,
      sourceLocation: field.sourceLocation,
    });
    edgesToAdd.push({
      id: `edge:${clsId}->${id}:defines_field`,
      from: clsId,
      to: id,
      relation: 'defines_field',
      provenance: 'EXTRACTED',
      sourceLocation: field.sourceLocation,
    });
  }

  for (const call of input.calls ?? []) {
    const fromId = normalizeId('method', call.fromMethodId);
    const toId = normalizeId('method', call.toMethodId);
    edgesToAdd.push({
      id: `edge:${fromId}->${toId}:calls`,
      from: fromId,
      to: toId,
      relation: 'calls',
      provenance: call.provenance,
      sourceLocation: call.sourceLocation,
    });
  }

  for (const res of input.resources ?? []) {
    const id = normalizeId('resource_layout', res.path);
    nodesToAdd.push({
      id,
      kind: 'resource_layout',
      label: res.path,
      sourceLocation: res.path,
      metadata: res.kind ? { resourceKind: res.kind } : undefined,
    });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:packages_resource`,
      from: pkgNode.id,
      to: id,
      relation: 'packages_resource',
      provenance: 'EXTRACTED',
      sourceLocation: res.path,
    });
  }

  for (const rid of input.resourceIds ?? []) {
    const id = normalizeId('resource_id', rid.idHex);
    nodesToAdd.push({
      id,
      kind: 'resource_id',
      label: rid.name,
      sourceLocation: rid.sourceLocation,
      metadata: rid.type ? { resourceType: rid.type, idHex: rid.idHex } : { idHex: rid.idHex },
    });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:declares_resource_id`,
      from: pkgNode.id,
      to: id,
      relation: 'declares_resource_id',
      provenance: 'EXTRACTED',
      sourceLocation: rid.sourceLocation,
    });
  }

  for (const asset of input.assets ?? []) {
    const id = normalizeId('asset', asset.path);
    nodesToAdd.push({
      id,
      kind: 'asset',
      label: asset.path,
      sourceLocation: asset.path,
      metadata: typeof asset.sizeBytes === 'number' ? { sizeBytes: asset.sizeBytes } : undefined,
    });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:packages_asset`,
      from: pkgNode.id,
      to: id,
      relation: 'packages_asset',
      provenance: 'EXTRACTED',
      sourceLocation: asset.path,
    });
  }

  for (const lib of input.nativeLibs ?? []) {
    const id = normalizeId('native_lib', lib.path);
    nodesToAdd.push({
      id,
      kind: 'native_lib',
      label: lib.path,
      sourceLocation: lib.sourceLocation,
      metadata: lib.abi ? { abi: lib.abi } : undefined,
    });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:loads_native_lib`,
      from: pkgNode.id,
      to: id,
      relation: 'loads_native_lib',
      provenance: 'EXTRACTED',
      sourceLocation: lib.sourceLocation,
    });
  }

  for (const art of input.buildArtifacts ?? []) {
    const id = normalizeId('build_artifact', art.id);
    nodesToAdd.push({
      id,
      kind: 'build_artifact',
      label: art.label,
      sourceLocation: art.sourceLocation,
      metadata: art.sha256 ? { sha256: art.sha256 } : undefined,
    });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:builds_artifact`,
      from: pkgNode.id,
      to: id,
      relation: 'builds_artifact',
      provenance: 'EXTRACTED',
      sourceLocation: art.sourceLocation,
    });
  }

  for (const comp of input.manifestComponents ?? []) {
    const id = normalizeId('manifest_component', comp.name);
    nodesToAdd.push({
      id,
      kind: 'manifest_component',
      label: comp.name,
      sourceLocation: comp.sourceLocation,
      metadata: {
        componentType: comp.componentType,
        exported: Boolean(comp.exported),
      },
    });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:declares_component`,
      from: pkgNode.id,
      to: id,
      relation: 'declares_component',
      provenance: 'EXTRACTED',
      sourceLocation: comp.sourceLocation,
    });
  }

  for (const perm of input.permissions ?? []) {
    const id = normalizeId('permission', perm.name);
    nodesToAdd.push({ id, kind: 'permission', label: perm.name, sourceLocation: perm.sourceLocation });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:requests_permission`,
      from: pkgNode.id,
      to: id,
      relation: 'requests_permission',
      provenance: 'EXTRACTED',
      sourceLocation: perm.sourceLocation,
    });
  }

  for (const intent of input.intents ?? []) {
    const id = normalizeId('intent_deeplink', intent.value);
    nodesToAdd.push({ id, kind: 'intent_deeplink', label: intent.value, sourceLocation: intent.sourceLocation });
    const ownerId = intent.componentName
      ? normalizeId('manifest_component', intent.componentName)
      : pkgNode.id;
    edgesToAdd.push({
      id: `edge:${ownerId}->${id}:handles_intent`,
      from: ownerId,
      to: id,
      relation: 'handles_intent',
      provenance: 'EXTRACTED',
      sourceLocation: intent.sourceLocation,
    });
  }

  for (const api of input.apiReferences ?? []) {
    const id = normalizeId('api_reference', api.urlOrSymbol);
    nodesToAdd.push({ id, kind: 'api_reference', label: api.urlOrSymbol, sourceLocation: api.sourceLocation });
    const fromId = api.callerId ? normalizeId('method', api.callerId) : pkgNode.id;
    edgesToAdd.push({
      id: `edge:${fromId}->${id}:references_api`,
      from: fromId,
      to: id,
      relation: 'references_api',
      provenance: api.provenance ?? 'INFERRED',
      sourceLocation: api.sourceLocation,
    });
  }

  for (const dep of input.dependencies ?? []) {
    const label = dep.version ? `${dep.name}:${dep.version}` : dep.name;
    const id = normalizeId('dependency', label);
    nodesToAdd.push({ id, kind: 'dependency', label, sourceLocation: dep.sourceLocation });
    edgesToAdd.push({
      id: `edge:${pkgNode.id}->${id}:depends_on`,
      from: pkgNode.id,
      to: id,
      relation: 'depends_on',
      provenance: 'EXTRACTED',
      sourceLocation: dep.sourceLocation,
    });
  }

  for (const finding of input.findings ?? []) {
    const firstEv = finding.evidence[0];
    const sourceLocation = firstEv?.path ?? firstEv?.artifactId ?? `finding:${finding.id}`;
    const id = normalizeId('finding', finding.id);
    nodesToAdd.push({
      id,
      kind: 'finding',
      label: finding.title,
      sourceLocation,
      metadata: {
        severity: finding.severity,
        status: finding.status,
      },
    });
    const targetId = firstEv?.symbol ? normalizeId('class', firstEv.symbol) : pkgNode.id;
    edgesToAdd.push({
      id: `edge:${id}->${targetId}:evidences`,
      from: id,
      to: targetId,
      relation: 'evidences',
      provenance: finding.status === 'CONFIRMED' ? 'EXTRACTED' : 'INFERRED',
      sourceLocation,
    });
  }

  return upsertIntelligenceNodesAndEdges(base, nodesToAdd, edgesToAdd, input.nowIso);
}

export function upsertIntelligenceNodesAndEdges(
  graph: ProjectIntelligenceGraph,
  newNodes: readonly IntelligenceNode[],
  newEdges: readonly IntelligenceEdge[],
  nowIso = new Date().toISOString(),
): ProjectIntelligenceGraph {
  const nodeMap = new Map<string, IntelligenceNode>();
  for (const n of graph.nodes) nodeMap.set(n.id, n);
  for (const n of newNodes) nodeMap.set(n.id, n);

  const edgeMap = new Map<string, IntelligenceEdge>();
  for (const e of graph.edges) edgeMap.set(e.id, e);
  for (const e of newEdges) {
    if (!e.sourceLocation.trim()) continue;
    const prev = edgeMap.get(e.id);
    // Never let lower-confidence inferred/AI edges overwrite confirmed extracted/dynamic edges.
    if (prev && PROVENANCE_RANK[prev.provenance] > PROVENANCE_RANK[e.provenance]) {
      continue;
    }
    edgeMap.set(e.id, e);
  }

  const counts = recomputeCounts([...nodeMap.values()], [...edgeMap.values()]);
  return {
    ...graph,
    ...counts,
    updatedAtIso: nowIso,
  };
}

export function searchIntelligenceNodes(
  graph: ProjectIntelligenceGraph,
  query: string,
  kinds?: readonly IntelligenceNodeKind[],
): IntelligenceNode[] {
  const q = query.trim().toLowerCase();
  const kindSet = kinds && kinds.length > 0 ? new Set(kinds) : null;
  return graph.nodes.filter((n) => {
    if (kindSet && !kindSet.has(n.kind)) return false;
    if (!q) return true;
    return (
      n.label.toLowerCase().includes(q) ||
      n.id.toLowerCase().includes(q) ||
      n.sourceLocation.toLowerCase().includes(q)
    );
  });
}

export function filterIntelligenceGraph(
  graph: ProjectIntelligenceGraph,
  options: {
    kinds?: readonly IntelligenceNodeKind[];
    provenance?: IntelligenceEdgeProvenance;
  },
): ProjectIntelligenceGraph {
  const kindSet = options.kinds && options.kinds.length > 0 ? new Set(options.kinds) : null;
  const nodes = kindSet ? graph.nodes.filter((n) => kindSet.has(n.kind)) : [...graph.nodes];
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => {
    if (options.provenance && e.provenance !== options.provenance) return false;
    return nodeIds.has(e.from) && nodeIds.has(e.to);
  });
  return {
    ...graph,
    ...recomputeCounts(nodes, edges),
  };
}

export function findIntelligencePath(
  graph: ProjectIntelligenceGraph,
  fromNodeId: string,
  toNodeId: string,
): { found: boolean; nodeIds: string[]; edges: IntelligenceEdge[] } {
  if (fromNodeId === toNodeId) {
    return { found: true, nodeIds: [fromNodeId], edges: [] };
  }
  const adj = new Map<string, IntelligenceEdge[]>();
  for (const edge of graph.edges) {
    if (!adj.has(edge.from)) adj.set(edge.from, []);
    adj.get(edge.from)!.push(edge);
  }
  const visited = new Set<string>([fromNodeId]);
  const queue: { nodeId: string; pathNodes: string[]; pathEdges: IntelligenceEdge[] }[] = [
    { nodeId: fromNodeId, pathNodes: [fromNodeId], pathEdges: [] },
  ];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const outEdges = adj.get(cur.nodeId) ?? [];
    for (const edge of outEdges) {
      if (visited.has(edge.to)) continue;
      const nextNodes = [...cur.pathNodes, edge.to];
      const nextEdges = [...cur.pathEdges, edge];
      if (edge.to === toNodeId) {
        return { found: true, nodeIds: nextNodes, edges: nextEdges };
      }
      visited.add(edge.to);
      queue.push({ nodeId: edge.to, pathNodes: nextNodes, pathEdges: nextEdges });
    }
  }
  return { found: false, nodeIds: [], edges: [] };
}

export function resolveNodeInspectorTarget(node: IntelligenceNode): {
  screen: 'PROJECT_DASHBOARD' | 'DECOMPILER' | 'EXPLORER' | 'ADVANCED_TOOLS';
  location: string;
} {
  switch (node.kind) {
    case 'class':
    case 'method':
    case 'field':
    case 'module_dex':
      return { screen: 'DECOMPILER', location: node.sourceLocation };
    case 'resource_layout':
    case 'resource_id':
    case 'asset':
      return { screen: 'EXPLORER', location: node.sourceLocation };
    case 'finding':
    case 'permission':
    case 'manifest_component':
    case 'intent_deeplink':
    case 'api_reference':
    case 'dependency':
    case 'native_lib':
      return { screen: 'ADVANCED_TOOLS', location: node.sourceLocation };
    case 'build_artifact':
    case 'apk_package':
    default:
      return { screen: 'PROJECT_DASHBOARD', location: node.sourceLocation };
  }
}
