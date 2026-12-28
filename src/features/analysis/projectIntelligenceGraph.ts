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
  'resource_layout',
  'manifest_component',
  'permission',
  'intent_deeplink',
  'api_reference',
  'dependency',
  'finding',
] as const;

export type IntelligenceNodeKind = (typeof INTELLIGENCE_NODE_KINDS)[number];

export type IntelligenceEdgeProvenance = 'EXTRACTED' | 'INFERRED';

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
  updatedAtIso: string;
}

export interface IntelligenceGraphBuildInput {
  projectId: string;
  packageName: string;
  dexModules?: readonly { name: string; sourceLocation: string }[];
  classes?: readonly { name: string; dexName?: string; sourceLocation: string }[];
  methods?: readonly { id: string; className: string; signature: string; sourceLocation: string }[];
  calls?: readonly { fromMethodId: string; toMethodId: string; provenance: IntelligenceEdgeProvenance; sourceLocation: string }[];
  resources?: readonly { path: string; kind?: string }[];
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
  for (const edge of edges) {
    if (edge.provenance === 'EXTRACTED') extractedEdgeCount += 1;
    else inferredEdgeCount += 1;
  }
  return { nodes, edges, extractedEdgeCount, inferredEdgeCount };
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
    case 'module_dex':
      return { screen: 'DECOMPILER', location: node.sourceLocation };
    case 'resource_layout':
      return { screen: 'EXPLORER', location: node.sourceLocation };
    case 'finding':
    case 'permission':
    case 'manifest_component':
    case 'intent_deeplink':
    case 'api_reference':
    case 'dependency':
      return { screen: 'ADVANCED_TOOLS', location: node.sourceLocation };
    case 'apk_package':
    default:
      return { screen: 'PROJECT_DASHBOARD', location: node.sourceLocation };
  }
}
