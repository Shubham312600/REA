import {
  buildProjectIntelligenceGraph,
  upsertIntelligenceNodesAndEdges,
  type IntelligenceEdge,
  type IntelligenceEdgeProvenance,
  type IntelligenceNode,
  type ProjectIntelligenceGraph,
} from '../../../src/features/analysis/projectIntelligenceGraph.ts';
import type { CallGraphModel } from '../../../src/engines/callGraphEngine.ts';
import type { StoredRepoSymbol } from './scanner.ts';
import type { SupportedRepoLanguage } from './parser.ts';

export type RepoFileLayer =
  | 'ui'
  | 'client_core'
  | 'server'
  | 'database'
  | 'native_android'
  | 'config'
  | 'docs'
  | 'test'
  | 'other';

export interface RepoGraphNode {
  filePath: string;
  language: SupportedRepoLanguage;
  layer: RepoFileLayer;
  symbolCount: number;
  symbolNames: string[];
  hasPartialParse: boolean;
  imports: string[];
}

export interface RepoGraphEdge {
  fromFile: string;
  toFile: string;
  rawImport: string;
  provenance: IntelligenceEdgeProvenance;
}

export interface UnresolvedRepoImport {
  fromFile: string;
  rawImport: string;
  kind: 'external_package' | 'unresolved_relative' | 'gradle_dependency';
}

export interface RepoDependencyGraph {
  repoKey: string;
  indexRevision: number | null;
  nodes: RepoGraphNode[];
  edges: RepoGraphEdge[];
  unresolvedImports: UnresolvedRepoImport[];
  disclosures: string[];
}

const RESOLVABLE_EXTENSIONS = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.kt',
  '.java',
  '.json',
  '/index.ts',
  '/index.tsx',
  '/index.js',
];

export function classifyRepoFileLayer(filePath: string): RepoFileLayer {
  const lower = filePath.toLowerCase();
  if (
    lower.endsWith('.test.ts') ||
    lower.endsWith('.test.tsx') ||
    lower.endsWith('.spec.ts') ||
    lower.includes('/tests/') ||
    lower.includes('/__tests__/')
  ) {
    return 'test';
  }
  if (lower.endsWith('.sql') || lower.includes('src/db/') || lower.includes('/migrations/')) {
    return 'database';
  }
  if (
    lower.endsWith('.kt') ||
    lower.endsWith('.java') ||
    lower.endsWith('.gradle') ||
    lower.endsWith('.gradle.kts') ||
    lower.endsWith('androidmanifest.xml') ||
    lower.includes('/android/') ||
    lower.includes('localexecution')
  ) {
    return 'native_android';
  }
  if (lower.startsWith('server/') || lower === 'server.ts') {
    return 'server';
  }
  if (lower.endsWith('.md') || lower.startsWith('docs/')) {
    return 'docs';
  }
  if (
    lower.endsWith('.json') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.yaml') ||
    lower.includes('vite.config') ||
    lower.includes('tsconfig')
  ) {
    return 'config';
  }
  if (lower.endsWith('.tsx') || lower.includes('/components/') || lower.includes('/screens/')) {
    return 'ui';
  }
  if (lower.startsWith('src/')) {
    return 'client_core';
  }
  return 'other';
}

function resolvePosixPath(fromFile: string, specifier: string): string {
  const parts = fromFile.split('/');
  parts.pop(); // directory
  for (const seg of specifier.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function resolveRelativeImport(
  fromFile: string,
  rawImport: string,
  indexedFiles: ReadonlySet<string>,
): string | null {
  const candidateBase = resolvePosixPath(fromFile, rawImport);
  if (!candidateBase) return null;

  for (const ext of RESOLVABLE_EXTENSIONS) {
    const candidate = `${candidateBase}${ext}`;
    if (indexedFiles.has(candidate)) return candidate;
  }

  // Handle TypeScript ESM .js -> .ts specifier mapping
  if (candidateBase.endsWith('.js') || candidateBase.endsWith('.jsx')) {
    const swapped = candidateBase.endsWith('.js')
      ? `${candidateBase.slice(0, -3)}.ts`
      : `${candidateBase.slice(0, -4)}.tsx`;
    if (indexedFiles.has(swapped)) return swapped;
  }

  return null;
}

/**
 * Builds a deterministic file-level dependency graph from indexed repository symbols.
 * Separates resolved internal edges from unresolved relative / external imports truthfully.
 */
export function buildRepoDependencyGraph(input: {
  repoKey: string;
  indexRevision: number | null;
  symbols: readonly StoredRepoSymbol[];
  indexedFilePaths?: readonly string[];
}): RepoDependencyGraph {
  const filesMap = new Map<string, RepoGraphNode>();
  const disclosures: string[] = [];

  for (const sym of input.symbols) {
    let node = filesMap.get(sym.filePath);
    if (!node) {
      node = {
        filePath: sym.filePath,
        language: sym.language,
        layer: classifyRepoFileLayer(sym.filePath),
        symbolCount: 0,
        symbolNames: [],
        hasPartialParse: false,
        imports: [],
      };
      filesMap.set(sym.filePath, node);
    }
    node.symbolCount += 1;
    if (node.symbolNames.length < 120 && !node.symbolNames.includes(sym.symbolName)) {
      node.symbolNames.push(sym.symbolName);
    }
    if (sym.parseStatus === 'partial') node.hasPartialParse = true;
    for (const imp of sym.imports) {
      if (!node.imports.includes(imp)) node.imports.push(imp);
    }
  }

  for (const path of input.indexedFilePaths ?? []) {
    if (!filesMap.has(path)) {
      filesMap.set(path, {
        filePath: path,
        language: 'unknown',
        layer: classifyRepoFileLayer(path),
        symbolCount: 0,
        symbolNames: [],
        hasPartialParse: false,
        imports: [],
      });
    }
  }

  const allPaths = new Set(filesMap.keys());
  const kotlinClassToFile = new Map<string, string>();
  for (const sym of input.symbols) {
    if (
      (sym.language === 'kotlin' || sym.language === 'java') &&
      (sym.symbolKind === 'class' || sym.symbolKind === 'interface' || sym.symbolKind === 'enum')
    ) {
      kotlinClassToFile.set(sym.symbolName, sym.filePath);
    }
  }

  const edges: RepoGraphEdge[] = [];
  const edgeSeen = new Set<string>();
  const unresolvedImports: UnresolvedRepoImport[] = [];

  const sortedNodes = [...filesMap.values()].sort((a, b) => a.filePath.localeCompare(b.filePath));
  let partialFiles = 0;

  for (const node of sortedNodes) {
    if (node.hasPartialParse) partialFiles += 1;
    for (const rawImport of node.imports) {
      if (node.language === 'gradle') {
        unresolvedImports.push({ fromFile: node.filePath, rawImport, kind: 'gradle_dependency' });
        continue;
      }

      if (rawImport.startsWith('./') || rawImport.startsWith('../')) {
        const resolved = resolveRelativeImport(node.filePath, rawImport, allPaths);
        if (resolved && resolved !== node.filePath) {
          const key = `${node.filePath}->${resolved}`;
          if (!edgeSeen.has(key)) {
            edgeSeen.add(key);
            edges.push({
              fromFile: node.filePath,
              toFile: resolved,
              rawImport,
              provenance: 'EXTRACTED',
            });
          }
        } else if (!resolved) {
          unresolvedImports.push({
            fromFile: node.filePath,
            rawImport,
            kind: 'unresolved_relative',
          });
        }
        continue;
      }

      if (node.language === 'kotlin' || node.language === 'java') {
        const shortName = rawImport.split('.').pop() ?? '';
        const targetFile = kotlinClassToFile.get(shortName);
        if (targetFile && targetFile !== node.filePath) {
          const key = `${node.filePath}->${targetFile}`;
          if (!edgeSeen.has(key)) {
            edgeSeen.add(key);
            edges.push({
              fromFile: node.filePath,
              toFile: targetFile,
              rawImport,
              provenance: 'INFERRED',
            });
          }
          continue;
        }
      }

      unresolvedImports.push({
        fromFile: node.filePath,
        rawImport,
        kind: 'external_package',
      });
    }
  }

  const unresolvedRelativeCount = unresolvedImports.filter((u) => u.kind === 'unresolved_relative').length;
  if (unresolvedRelativeCount > 0) {
    disclosures.push(
      `${unresolvedRelativeCount} relative import(s) could not be resolved inside the indexed file set; dependency coverage may be incomplete.`,
    );
  }
  if (partialFiles > 0) {
    disclosures.push(
      `${partialFiles} indexed file(s) had partial lexical parses; graph edges from those files may be incomplete.`,
    );
  }

  return {
    repoKey: input.repoKey,
    indexRevision: input.indexRevision,
    nodes: sortedNodes,
    edges,
    unresolvedImports,
    disclosures,
  };
}

/**
 * Projects repository index symbols/edges onto the existing ProjectIntelligenceGraph
 * without duplicating APK intelligence graph engines or losing provenance labels.
 */
export function fuseRepoGraphWithProjectIntelligence(input: {
  projectId: string;
  packageName: string;
  repoGraph: RepoDependencyGraph;
  existingProjectGraph?: ProjectIntelligenceGraph | null;
  callGraph?: CallGraphModel | null;
  nowIso?: string;
}): {
  graph: ProjectIntelligenceGraph;
  fusedRepoNodeCount: number;
  fusedRepoEdgeCount: number;
  callGraphReachabilityIncomplete: boolean;
  disclosures: string[];
} {
  const baseGraph =
    input.existingProjectGraph ??
    buildProjectIntelligenceGraph({
      projectId: input.projectId,
      packageName: input.packageName,
      nowIso: input.nowIso,
    });

  const newNodes: IntelligenceNode[] = [];
  const newEdges: IntelligenceEdge[] = [];

  for (const node of input.repoGraph.nodes) {
    const kind =
      node.layer === 'native_android'
        ? 'class'
        : node.layer === 'config'
          ? 'dependency'
          : 'api_reference';
    const nodeId = `${kind}:repo_${node.filePath.toLowerCase().replace(/[^a-z0-9._:/$-]+/g, '_')}`;
    newNodes.push({
      id: nodeId,
      kind,
      label: node.filePath,
      sourceLocation: node.filePath,
      metadata: {
        source: 'repo_index',
        layer: node.layer,
        language: node.language,
        symbolCount: node.symbolCount,
        partial: node.hasPartialParse,
      },
    });
  }

  const nodeIdByPath = new Map<string, string>();
  for (let i = 0; i < input.repoGraph.nodes.length; i++) {
    nodeIdByPath.set(input.repoGraph.nodes[i]!.filePath, newNodes[i]!.id);
  }

  for (const edge of input.repoGraph.edges) {
    const fromId = nodeIdByPath.get(edge.fromFile);
    const toId = nodeIdByPath.get(edge.toFile);
    if (!fromId || !toId) continue;
    newEdges.push({
      id: `edge:${fromId}->${toId}:imports`,
      from: fromId,
      to: toId,
      relation: 'imports',
      provenance: edge.provenance,
      sourceLocation: edge.fromFile,
    });
  }

  const fused = upsertIntelligenceNodesAndEdges(baseGraph, newNodes, newEdges, input.nowIso);
  const callGraphIncomplete = Boolean(input.callGraph?.provenance.hasIncompleteReachability);
  const disclosures = [...input.repoGraph.disclosures];
  if (callGraphIncomplete && input.callGraph) {
    disclosures.push(
      ...input.callGraph.provenance.limitations.slice(0, 5),
    );
  }

  return {
    graph: fused,
    fusedRepoNodeCount: newNodes.length,
    fusedRepoEdgeCount: newEdges.length,
    callGraphReachabilityIncomplete: callGraphIncomplete,
    disclosures,
  };
}
