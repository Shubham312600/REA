import { buildRepoDependencyGraph, classifyRepoFileLayer, type RepoDependencyGraph } from './graphFusion.ts';
import type { RepositoryIndexRecord, StoredRepoSymbol } from './scanner.ts';

export type ArchitectureDriftKind =
  | 'circular_dependency'
  | 'prohibited_direction'
  | 'high_coupling'
  | 'near_duplicate_symbol'
  | 'unused_export_candidate'
  | 'stale_flag_or_adapter_candidate'
  | 'dependency_divergence';

export interface ArchitectureDriftFinding {
  id: string;
  kind: ArchitectureDriftKind;
  severity: 'info' | 'low' | 'medium' | 'high';
  title: string;
  evidence: string;
  affectedPaths: string[];
  proposal: string;
  requiresHumanReview: true;
  autoActionAllowed: false;
}

export interface ArchitectureDriftReport {
  repoKey: string;
  indexRevision: number | null;
  indexStatus: RepositoryIndexRecord['status'] | 'missing';
  findings: ArchitectureDriftFinding[];
  summary: {
    totalFindings: number;
    circularDependencies: number;
    prohibitedDirections: number;
    highCouplingHotspots: number;
    nearDuplicateSymbols: number;
    unusedCandidates: number;
    staleAdapters: number;
    dependencyDivergences: number;
  };
  disclosures: string[];
}

function isBarrelOrEntry(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() ?? lower;
  return (
    base === 'index.ts' ||
    base === 'index.tsx' ||
    base === 'main.tsx' ||
    base === 'app.tsx' ||
    base === 'server.ts' ||
    base === 'router.ts' ||
    lower.endsWith('.d.ts') ||
    lower.endsWith('.sql') ||
    lower.endsWith('.md') ||
    lower.endsWith('.json') ||
    lower.endsWith('.gradle') ||
    lower.endsWith('.gradle.kts')
  );
}

function findCycles(edges: RepoDependencyGraph['edges'], maxCycles = 25): string[][] {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.fromFile) ?? [];
    list.push(e.toFile);
    adj.set(e.fromFile, list);
  }
  for (const [, list] of adj) list.sort();

  const seenCanonical = new Set<string>();
  const cycles: string[][] = [];
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  const canonicalize = (cycle: string[]): string => {
    const body = cycle.slice(0, -1);
    if (body.length === 0) return '';
    let best = body.join('->');
    for (let i = 1; i < body.length; i++) {
      const rot = [...body.slice(i), ...body.slice(0, i)].join('->');
      if (rot < best) best = rot;
    }
    return best;
  };

  const dfs = (node: string) => {
    if (cycles.length >= maxCycles) return;
    state.set(node, 1);
    stack.push(node);

    for (const next of adj.get(node) ?? []) {
      const st = state.get(next) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(next);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), next];
          const key = canonicalize(cycle);
          if (key && !seenCanonical.has(key)) {
            seenCanonical.add(key);
            cycles.push(cycle);
          }
        }
      } else if (st === 0) {
        dfs(next);
      }
      if (cycles.length >= maxCycles) break;
    }

    stack.pop();
    state.set(node, 2);
  };

  for (const node of Array.from(adj.keys()).sort()) {
    if ((state.get(node) ?? 0) === 0) dfs(node);
    if (cycles.length >= maxCycles) break;
  }

  return cycles;
}

/**
 * Spec 28.2.5 — Architecture Drift & Code Health Detector.
 * All outputs are strictly evidence-backed proposals requiring human review;
 * never emits automatic deletion instructions.
 */
export function detectArchitectureDrift(input: {
  repoKey: string;
  symbols: readonly StoredRepoSymbol[];
  index?: RepositoryIndexRecord | null;
  repoGraph?: RepoDependencyGraph;
  maxCouplingThreshold?: number;
}): ArchitectureDriftReport {
  const indexStatus = input.index?.status ?? 'missing';
  const indexRevision = input.index?.indexRevision ?? null;
  const couplingThreshold = Math.max(4, Math.min(80, Math.floor(input.maxCouplingThreshold ?? 12)));

  const graph =
    input.repoGraph ??
    buildRepoDependencyGraph({
      repoKey: input.repoKey,
      indexRevision,
      symbols: input.symbols,
      indexedFilePaths: input.index ? Object.keys(input.index.fileHashes) : [],
    });

  const findings: ArchitectureDriftFinding[] = [];
  const disclosures: string[] = [
    ...graph.disclosures,
    'Drift findings are review proposals based on lexical indexing, not automatic deletion instructions.',
  ];
  if (indexStatus === 'missing' || indexStatus === 'stale') {
    disclosures.push(
      `Index status is "${indexStatus}"; unused or coupling candidates may have false positives.`,
    );
  }

  let seq = 0;
  const pushFinding = (f: Omit<ArchitectureDriftFinding, 'id' | 'requiresHumanReview' | 'autoActionAllowed'>) => {
    if (findings.length >= 150) return;
    seq += 1;
    findings.push({
      id: `drift_${seq}`,
      ...f,
      requiresHumanReview: true,
      autoActionAllowed: false,
    });
  };

  // 1. Circular dependencies
  const cycles = findCycles(graph.edges);
  for (const cycle of cycles) {
    pushFinding({
      kind: 'circular_dependency',
      severity: 'medium',
      title: `Circular dependency (${cycle.length - 1} files)`,
      evidence: cycle.join(' -> '),
      affectedPaths: Array.from(new Set(cycle)),
      proposal: 'Extract shared types or contracts into a lower-level module to break the cycle.',
    });
  }

  // 2. Prohibited dependency direction (client/UI must not import server implementation)
  for (const edge of graph.edges) {
    const fromLayer = classifyRepoFileLayer(edge.fromFile);
    const toLayer = classifyRepoFileLayer(edge.toFile);
    if ((fromLayer === 'ui' || fromLayer === 'client_core') && toLayer === 'server') {
      pushFinding({
        kind: 'prohibited_direction',
        severity: 'high',
        title: `Client module imports server module`,
        evidence: `"${edge.fromFile}" (${fromLayer}) imports "${edge.toFile}" (${toLayer}) via "${edge.rawImport}".`,
        affectedPaths: [edge.fromFile, edge.toFile],
        proposal: 'Move shared contracts/types into src/ or call the server through authenticated HTTP API routes.',
      });
    }
  }

  // 3. High coupling (fan-out / fan-in)
  const fanOut = new Map<string, number>();
  const fanIn = new Map<string, number>();
  for (const e of graph.edges) {
    fanOut.set(e.fromFile, (fanOut.get(e.fromFile) ?? 0) + 1);
    fanIn.set(e.toFile, (fanIn.get(e.toFile) ?? 0) + 1);
  }
  for (const node of graph.nodes) {
    const outCount = fanOut.get(node.filePath) ?? 0;
    const inCount = fanIn.get(node.filePath) ?? 0;
    if (outCount >= couplingThreshold || inCount >= couplingThreshold) {
      pushFinding({
        kind: 'high_coupling',
        severity: outCount >= couplingThreshold * 2 || inCount >= couplingThreshold * 2 ? 'high' : 'medium',
        title: `High coupling hotspot (${node.filePath})`,
        evidence: `fanIn=${inCount}, fanOut=${outCount} (threshold=${couplingThreshold}).`,
        affectedPaths: [node.filePath],
        proposal: 'Consider splitting responsibilities or introducing a narrow facade interface after review.',
      });
    }
  }

  // 4. Near-duplicate symbol definitions across unrelated non-test source files
  const declFilesByKey = new Map<string, Set<string>>();
  for (const sym of input.symbols) {
    if (
      sym.symbolKind !== 'function' &&
      sym.symbolKind !== 'class' &&
      sym.symbolKind !== 'interface'
    ) {
      continue;
    }
    if (sym.symbolName.length < 6) continue;
    const layer = classifyRepoFileLayer(sym.filePath);
    if (layer === 'test' || layer === 'docs') continue;
    const key = `${sym.symbolKind}:${sym.symbolName.toLowerCase()}`;
    const set = declFilesByKey.get(key) ?? new Set<string>();
    set.add(sym.filePath);
    declFilesByKey.set(key, set);
  }
  for (const [key, files] of declFilesByKey) {
    if (files.size >= 2) {
      const sortedFiles = Array.from(files).sort();
      pushFinding({
        kind: 'near_duplicate_symbol',
        severity: 'low',
        title: `Duplicate symbol declaration: ${key}`,
        evidence: `Declared in ${sortedFiles.length} files: ${sortedFiles.slice(0, 5).join(', ')}.`,
        affectedPaths: sortedFiles.slice(0, 10),
        proposal: 'Review whether these definitions diverged unintentionally or represent distinct scoped contracts.',
      });
    }
  }

  // 5. Unused / unreachable file candidates (conservative: no inbound edges, non-entry, non-test)
  for (const node of graph.nodes) {
    if (
      node.layer === 'test' ||
      node.layer === 'docs' ||
      node.layer === 'config' ||
      node.layer === 'database' ||
      isBarrelOrEntry(node.filePath)
    ) {
      continue;
    }
    if (node.symbolCount > 0 && (fanIn.get(node.filePath) ?? 0) === 0) {
      pushFinding({
        kind: 'unused_export_candidate',
        severity: 'info',
        title: `Unreferenced module candidate: ${node.filePath}`,
        evidence: `0 inbound import edges found inside current index (${node.symbolCount} symbol(s)). May still be loaded dynamically or from outside the index.`,
        affectedPaths: [node.filePath],
        proposal: 'Verify dynamic imports, entrypoints, and external callers before considering removal.',
      });
    }
  }

  // 6. Stale flags / legacy compatibility adapters
  for (const sym of input.symbols) {
    if (/(?:\bdeprecated\b|\blegacy_|\bcompatadapter\b|\bold_)/i.test(`${sym.symbolName} ${sym.signature}`)) {
      pushFinding({
        kind: 'stale_flag_or_adapter_candidate',
        severity: 'low',
        title: `Legacy/compatibility marker in ${sym.symbolName}`,
        evidence: `${sym.filePath}:${sym.lineNumber} — ${sym.signature.slice(0, 120)}`,
        affectedPaths: [sym.filePath],
        proposal: 'Confirm whether this compatibility adapter or deprecated symbol is still required.',
      });
    }
  }

  // 7. Gradle dependency version divergence (e.g., same group:artifact at two versions)
  const gradleVersions = new Map<string, Set<string>>();
  const gradleFiles = new Map<string, Set<string>>();
  for (const sym of input.symbols) {
    if (sym.symbolKind !== 'gradle_dep') continue;
    const parts = sym.symbolName.split(':');
    if (parts.length < 3) continue;
    const coord = `${parts[0]}:${parts[1]}`;
    const ver = parts[2]!;
    const vSet = gradleVersions.get(coord) ?? new Set<string>();
    vSet.add(ver);
    gradleVersions.set(coord, vSet);
    const fSet = gradleFiles.get(coord) ?? new Set<string>();
    fSet.add(sym.filePath);
    gradleFiles.set(coord, fSet);
  }
  for (const [coord, versions] of gradleVersions) {
    if (versions.size >= 2) {
      pushFinding({
        kind: 'dependency_divergence',
        severity: 'medium',
        title: `Gradle dependency version divergence: ${coord}`,
        evidence: `Multiple versions declared: ${Array.from(versions).sort().join(', ')}.`,
        affectedPaths: Array.from(gradleFiles.get(coord) ?? []).sort(),
        proposal: 'Align dependency versions across Gradle modules to avoid runtime classpath conflicts.',
      });
    }
  }

  const countByKind = (kind: ArchitectureDriftKind) =>
    findings.filter((f) => f.kind === kind).length;

  return {
    repoKey: input.repoKey,
    indexRevision,
    indexStatus,
    findings,
    summary: {
      totalFindings: findings.length,
      circularDependencies: countByKind('circular_dependency'),
      prohibitedDirections: countByKind('prohibited_direction'),
      highCouplingHotspots: countByKind('high_coupling'),
      nearDuplicateSymbols: countByKind('near_duplicate_symbol'),
      unusedCandidates: countByKind('unused_export_candidate'),
      staleAdapters: countByKind('stale_flag_or_adapter_candidate'),
      dependencyDivergences: countByKind('dependency_divergence'),
    },
    disclosures: Array.from(new Set(disclosures)),
  };
}
