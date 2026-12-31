import type { CallGraphModel } from '../../../src/core/models.ts';
import type { RebuildStage } from '../../../src/engines/rebuildPipelineEngine.ts';
import type {
  IntelligenceEdgeProvenance,
  ProjectIntelligenceGraph,
} from '../../../src/features/analysis/projectIntelligenceGraph.ts';
import {
  buildRepoDependencyGraph,
  classifyRepoFileLayer,
  type RepoDependencyGraph,
  type RepoFileLayer,
} from './graphFusion.ts';
import { normalizeSafeRepoPath, type RepositoryIndexRecord, type StoredRepoSymbol } from './scanner.ts';

export type ImpactRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface ImpactedFileRef {
  filePath: string;
  layer: RepoFileLayer;
  hopDistance: number;
  viaPath: string[];
  provenance: IntelligenceEdgeProvenance;
}

export interface ChangeImpactReport {
  repoKey: string;
  baseRevision: string | null;
  indexRevision: number | null;
  indexStatus: RepositoryIndexRecord['status'] | 'missing';
  riskLevel: ImpactRiskLevel;
  riskReasons: string[];
  directlyModifiedFiles: string[];
  directlyModifiedSymbols: Array<{
    filePath: string;
    symbolName: string;
    symbolKind: string;
    lineNumber: number;
  }>;
  upstreamCallers: ImpactedFileRef[];
  downstreamDependencies: ImpactedFileRef[];
  apiContractConsumers: string[];
  databaseContractConsumers: string[];
  uiTouchpoints: string[];
  nativeBridgeTouchpoints: string[];
  affectedBuildTargets: string[];
  affectedTests: string[];
  migrationAndCompatImplications: string[];
  uncertainOrUnindexedDeps: string[];
  suggestedValidationPlan: string[];
  rollbackCheckpoint: {
    baseRevision: string | null;
    revertScopePaths: string[];
    hasIrreversibleMigrationRisk: boolean;
    note: string;
  };
  disclosures: string[];
}

const RISK_ORDER: Record<ImpactRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

function raiseRisk(current: ImpactRiskLevel, target: ImpactRiskLevel): ImpactRiskLevel {
  return RISK_ORDER[target] > RISK_ORDER[current] ? target : current;
}

function traverseGraph(
  startPaths: readonly string[],
  adjacency: ReadonlyMap<string, Array<{ target: string; provenance: IntelligenceEdgeProvenance }>>,
  layerByPath: ReadonlyMap<string, RepoFileLayer>,
  maxHops: number,
  maxResults = 150,
): ImpactedFileRef[] {
  const startSet = new Set(startPaths);
  const visited = new Set<string>(startPaths);
  const queue: Array<{ path: string; hop: number; via: string[]; prov: IntelligenceEdgeProvenance }> =
    startPaths.map((p) => ({ path: p, hop: 0, via: [p], prov: 'EXTRACTED' }));
  const results: ImpactedFileRef[] = [];

  while (queue.length > 0 && results.length < maxResults) {
    const cur = queue.shift()!;
    if (cur.hop >= maxHops) continue;
    const neighbors = adjacency.get(cur.path) ?? [];
    for (const edge of neighbors) {
      if (visited.has(edge.target)) continue;
      visited.add(edge.target);
      const nextHop = cur.hop + 1;
      const nextVia = [...cur.via, edge.target];
      const nextProv: IntelligenceEdgeProvenance =
        cur.prov === 'INFERRED' || edge.provenance === 'INFERRED'
          ? 'INFERRED'
          : cur.prov === 'DYNAMIC' || edge.provenance === 'DYNAMIC'
            ? 'DYNAMIC'
            : 'EXTRACTED';
      if (!startSet.has(edge.target)) {
        results.push({
          filePath: edge.target,
          layer: layerByPath.get(edge.target) ?? classifyRepoFileLayer(edge.target),
          hopDistance: nextHop,
          viaPath: nextVia,
          provenance: nextProv,
        });
      }
      queue.push({ path: edge.target, hop: nextHop, via: nextVia, prov: nextProv });
    }
  }

  return results.sort((a, b) => a.hopDistance - b.hopDistance || a.filePath.localeCompare(b.filePath));
}

function isApiContractFile(filePath: string): boolean {
  const l = filePath.toLowerCase();
  return (
    l.includes('router.ts') ||
    l.includes('workforcecontracts.ts') ||
    l.includes('featureflags.ts') ||
    l.includes('server.ts') ||
    l.includes('/api/')
  );
}

function isDatabaseContractFile(filePath: string): boolean {
  const l = filePath.toLowerCase();
  return l.endsWith('.sql') || l.includes('src/db/schema.ts') || l.includes('/migrations/');
}

function isSecurityOrReleaseCriticalFile(filePath: string): boolean {
  const l = filePath.toLowerCase();
  return (
    l.includes('security.ts') ||
    l.includes('redact.ts') ||
    l.includes('firestore.rules') ||
    l.includes('androidmanifest.xml') ||
    l.includes('toolpolicy.ts') ||
    l.includes('.github/workflows/')
  );
}

/**
 * Spec 28.2.4 — Conservative Change Impact Analysis.
 * Escalates risk and widens validation whenever index coverage is stale, partial,
 * or missing, or when dependency/migration/security/native boundaries are touched.
 */
export function analyzeChangeImpact(input: {
  repoKey: string;
  changedPaths: readonly string[];
  symbols: readonly StoredRepoSymbol[];
  index?: RepositoryIndexRecord | null;
  repoGraph?: RepoDependencyGraph;
  projectGraph?: ProjectIntelligenceGraph | null;
  callGraph?: CallGraphModel | null;
  maxHops?: number;
}): ChangeImpactReport {
  const maxHops = Math.max(1, Math.min(8, Math.floor(input.maxHops ?? 4)));
  const indexStatus = input.index?.status ?? 'missing';
  const baseRevision = input.index?.baseRevision ?? null;
  const indexRevision = input.index?.indexRevision ?? null;

  const normalizedChanged = Array.from(
    new Set(
      input.changedPaths
        .map((p) => normalizeSafeRepoPath(p))
        .filter((p): p is string => Boolean(p)),
    ),
  ).sort();

  const graph =
    input.repoGraph ??
    buildRepoDependencyGraph({
      repoKey: input.repoKey,
      indexRevision,
      symbols: input.symbols,
      indexedFilePaths: input.index ? Object.keys(input.index.fileHashes) : [],
    });

  const forwardAdj = new Map<string, Array<{ target: string; provenance: IntelligenceEdgeProvenance }>>();
  const reverseAdj = new Map<string, Array<{ target: string; provenance: IntelligenceEdgeProvenance }>>();
  const layerByPath = new Map<string, RepoFileLayer>();

  for (const node of graph.nodes) {
    layerByPath.set(node.filePath, node.layer);
  }
  for (const edge of graph.edges) {
    const fwd = forwardAdj.get(edge.fromFile) ?? [];
    fwd.push({ target: edge.toFile, provenance: edge.provenance });
    forwardAdj.set(edge.fromFile, fwd);

    const rev = reverseAdj.get(edge.toFile) ?? [];
    rev.push({ target: edge.fromFile, provenance: edge.provenance });
    reverseAdj.set(edge.toFile, rev);
  }

  const changedSet = new Set(normalizedChanged);
  const directlyModifiedSymbols = input.symbols
    .filter((s) => changedSet.has(s.filePath))
    .slice(0, 200)
    .map((s) => ({
      filePath: s.filePath,
      symbolName: s.symbolName,
      symbolKind: s.symbolKind,
      lineNumber: s.lineNumber,
    }));

  const upstreamCallers = traverseGraph(normalizedChanged, reverseAdj, layerByPath, maxHops);
  const downstreamDependencies = traverseGraph(normalizedChanged, forwardAdj, layerByPath, maxHops);

  const allTouchedPaths = Array.from(
    new Set([
      ...normalizedChanged,
      ...upstreamCallers.map((u) => u.filePath),
      ...downstreamDependencies.map((d) => d.filePath),
    ]),
  ).sort();

  const apiContractConsumers = allTouchedPaths.filter((p) => isApiContractFile(p));
  const databaseContractConsumers = allTouchedPaths.filter((p) => isDatabaseContractFile(p));
  const uiTouchpoints = allTouchedPaths.filter((p) => classifyRepoFileLayer(p) === 'ui');
  const nativeBridgeTouchpoints = allTouchedPaths.filter(
    (p) => classifyRepoFileLayer(p) === 'native_android',
  );
  const affectedTests = allTouchedPaths.filter((p) => classifyRepoFileLayer(p) === 'test');

  const affectedBuildTargetsSet = new Set<string>();
  if (allTouchedPaths.some((p) => p.endsWith('.ts') || p.endsWith('.tsx') || p.endsWith('.js'))) {
    affectedBuildTargetsSet.add('web_vite_build');
    affectedBuildTargetsSet.add('typescript_typecheck');
  }
  if (allTouchedPaths.some((p) => p.startsWith('server/') || p === 'server.ts')) {
    affectedBuildTargetsSet.add('express_server_runtime');
  }
  if (nativeBridgeTouchpoints.length > 0) {
    affectedBuildTargetsSet.add('android_gradle_apk_build');
  }
  if (databaseContractConsumers.length > 0) {
    affectedBuildTargetsSet.add('postgres_schema_migrations');
  }

  const migrationAndCompatImplications: string[] = [];
  const hasSqlMigration = normalizedChanged.some((p) => p.endsWith('.sql'));
  const hasSchemaEdit = normalizedChanged.some((p) => p.toLowerCase().includes('src/db/schema.ts'));
  if (hasSqlMigration) {
    migrationAndCompatImplications.push(
      'SQL migration modified or added; verify additive-only safety and rollback instructions.',
    );
  }
  if (hasSchemaEdit && !hasSqlMigration) {
    migrationAndCompatImplications.push(
      'Drizzle schema changed without a matching SQL migration in the changed file list.',
    );
  }
  if (apiContractConsumers.length > 0) {
    migrationAndCompatImplications.push(
      `API/contract surface touched (${apiContractConsumers.length} file(s)); check backward compatibility and feature-flag defaults.`,
    );
  }
  if (nativeBridgeTouchpoints.length > 0) {
    migrationAndCompatImplications.push(
      'Android/native bridge touched; Kotlin compilation, Shizuku 13.1.5 Maven resolution, and Android 12–16 device tests require external verification.',
    );
  }
  if (normalizedChanged.some((p) => p.toLowerCase().includes('package.json'))) {
    migrationAndCompatImplications.push(
      'package.json changed; ensure version parity across release policy files and lockfile.',
    );
  }

  const uncertainOrUnindexedDeps: string[] = [];
  const disclosures: string[] = [...graph.disclosures];

  if (indexStatus === 'missing') {
    uncertainOrUnindexedDeps.push('Repository index is missing; impact analysis has zero symbol coverage.');
    disclosures.push('No repository index exists yet for this repoKey; risk escalated conservatively.');
  } else if (indexStatus === 'stale') {
    uncertainOrUnindexedDeps.push(
      `Repository index is stale (baseRevision=${baseRevision ?? 'unknown'}); changed dependencies may be missing.`,
    );
  } else if (indexStatus === 'partial') {
    uncertainOrUnindexedDeps.push(
      'Repository index is partial; some files were skipped, oversized, or partially parsed.',
    );
  }

  for (const path of normalizedChanged) {
    const knownNode = graph.nodes.find((n) => n.filePath === path);
    if (!knownNode) {
      uncertainOrUnindexedDeps.push(`Changed file "${path}" is not present in the current repository index.`);
    } else if (knownNode.hasPartialParse) {
      uncertainOrUnindexedDeps.push(`Changed file "${path}" was only partially parsed.`);
    }
  }

  for (const unresolved of graph.unresolvedImports) {
    if (
      unresolved.kind === 'unresolved_relative' &&
      (changedSet.has(unresolved.fromFile) ||
        upstreamCallers.some((u) => u.filePath === unresolved.fromFile))
    ) {
      uncertainOrUnindexedDeps.push(
        `Unresolved relative import "${unresolved.rawImport}" from "${unresolved.fromFile}".`,
      );
    }
  }

  if (input.callGraph?.provenance.hasIncompleteReachability) {
    uncertainOrUnindexedDeps.push(
      'APK call graph reports incomplete reachability (reflection, native JNI, or unresolved dispatch).',
    );
  }

  if (input.projectGraph && input.projectGraph.inferredEdgeCount > 0) {
    disclosures.push(
      `Project intelligence graph contains ${input.projectGraph.inferredEdgeCount} inferred edge(s) requiring verification.`,
    );
  }

  let riskLevel: ImpactRiskLevel = 'low';
  const riskReasons: string[] = [];

  if (upstreamCallers.length >= 6 || allTouchedPaths.length >= 12) {
    riskLevel = raiseRisk(riskLevel, 'high');
    riskReasons.push(`Wide blast radius (${upstreamCallers.length} upstream caller(s), ${allTouchedPaths.length} impacted file(s)).`);
  } else if (upstreamCallers.length >= 2 || allTouchedPaths.length >= 5) {
    riskLevel = raiseRisk(riskLevel, 'medium');
    riskReasons.push(`Moderate blast radius (${upstreamCallers.length} upstream caller(s)).`);
  }

  if (normalizedChanged.some((p) => isSecurityOrReleaseCriticalFile(p))) {
    riskLevel = raiseRisk(riskLevel, 'critical');
    riskReasons.push('Security, redaction, policy, rules, or CI release file directly modified.');
  }
  if (hasSqlMigration || hasSchemaEdit) {
    riskLevel = raiseRisk(riskLevel, 'high');
    riskReasons.push('Database schema or SQL migration boundary touched.');
  }
  if (nativeBridgeTouchpoints.length > 0) {
    riskLevel = raiseRisk(riskLevel, 'high');
    riskReasons.push('Android/native bridge files touched (requires external Gradle/device validation).');
  }
  if (apiContractConsumers.length > 0) {
    riskLevel = raiseRisk(riskLevel, 'medium');
    riskReasons.push('API or contract definition touched.');
  }
  if (indexStatus === 'missing' || indexStatus === 'stale' || indexStatus === 'partial') {
    riskLevel = raiseRisk(riskLevel, indexStatus === 'missing' ? 'high' : 'medium');
    riskReasons.push(`Incomplete index status ("${indexStatus}") triggers conservative risk escalation.`);
  }
  if (uncertainOrUnindexedDeps.length > 0) {
    riskLevel = raiseRisk(riskLevel, 'medium');
    riskReasons.push(`${uncertainOrUnindexedDeps.length} uncertain or unindexed dependency note(s) detected.`);
  }
  if (riskReasons.length === 0) {
    riskReasons.push('Limited local blast radius with no critical boundary files detected.');
  }

  const suggestedValidationPlan: string[] = [];
  if (affectedTests.length > 0) {
    suggestedValidationPlan.push(`Run impacted test file(s): ${affectedTests.slice(0, 8).join(', ')}.`);
  }
  suggestedValidationPlan.push('Run unit tests (npm run test), TypeScript check (tsc --noEmit), and ESLint.');
  if (riskLevel === 'high' || riskLevel === 'critical' || uncertainOrUnindexedDeps.length > 0) {
    suggestedValidationPlan.push('Widen validation: run full regression suite, production build, and independent reviewer gate.');
  }
  if (apiContractConsumers.length > 0) {
    suggestedValidationPlan.push('Verify feature-flag defaults remain false and legacy routes remain backward-compatible.');
  }
  if (databaseContractConsumers.length > 0) {
    suggestedValidationPlan.push('Confirm migration is additive-only with explicit rollback notes and checksum integrity.');
  }
  if (nativeBridgeTouchpoints.length > 0) {
    suggestedValidationPlan.push('Run external Android Gradle/Kotlin compilation and physical Android 12–16 acceptance checks.');
  }
  if (uiTouchpoints.length > 0) {
    suggestedValidationPlan.push('Verify rendered UI on desktop and mobile viewports in dark and light themes.');
  }

  const uniqueUncertain = Array.from(new Set(uncertainOrUnindexedDeps)).slice(0, 50);

  return {
    repoKey: input.repoKey,
    baseRevision,
    indexRevision,
    indexStatus,
    riskLevel,
    riskReasons,
    directlyModifiedFiles: normalizedChanged,
    directlyModifiedSymbols,
    upstreamCallers,
    downstreamDependencies,
    apiContractConsumers,
    databaseContractConsumers,
    uiTouchpoints,
    nativeBridgeTouchpoints,
    affectedBuildTargets: Array.from(affectedBuildTargetsSet).sort(),
    affectedTests,
    migrationAndCompatImplications,
    uncertainOrUnindexedDeps: uniqueUncertain,
    suggestedValidationPlan,
    rollbackCheckpoint: {
      baseRevision,
      revertScopePaths: normalizedChanged,
      hasIrreversibleMigrationRisk: hasSqlMigration,
      note: hasSqlMigration
        ? 'SQL migration touched; ensure down/rollback guidance is verified before applying to shared databases.'
        : baseRevision
          ? `Revert scoped paths against base revision "${baseRevision}".`
          : 'No base revision recorded; create an explicit git checkpoint before applying edits.',
    },
    disclosures: Array.from(new Set(disclosures)).slice(0, 30),
  };
}

export type ApkEntryChangeCategory =
  | 'manifest'
  | 'resources'
  | 'arsc'
  | 'smali'
  | 'dex'
  | 'native_lib'
  | 'assets'
  | 'meta_inf'
  | 'other';

export interface ApkImpactClosureInput {
  changedPaths: readonly string[];
  mode: 'clean' | 'incremental';
  hasSigningProfileChange?: boolean;
  hasToolchainChange?: boolean;
  entryDependentsByPath?: Readonly<Record<string, readonly string[]>>;
}

export interface ApkImpactClosureReport {
  mode: 'clean' | 'incremental';
  directlyChangedPaths: string[];
  transitiveImpactedPaths: string[];
  allImpactedPaths: string[];
  categoriesTouched: ApkEntryChangeCategory[];
  rejectedUnsafePaths: string[];
  stagesToRun: RebuildStage[];
  stagesToReuse: RebuildStage[];
  invalidationReasons: string[];
  requiresNative16KbAlignmentCheck: boolean;
  riskLevel: ImpactRiskLevel;
}

const APK_REBUILD_STAGE_ORDER: ReadonlyArray<RebuildStage> = [
  'VALIDATE_PROJECT',
  'VALIDATE_EDITS',
  'RECONSTRUCT_STAGING',
  'COMPILE_RESOURCES',
  'ASSEMBLE_SMALI',
  'PACKAGE_APK',
  'ALIGN_APK',
  'SIGN_APK',
  'VERIFY_OUTPUT',
  'COMPARE_AND_REPORT',
];

function classifyApkEntryChange(filePath: string): ApkEntryChangeCategory {
  const lower = filePath.toLowerCase();
  if (lower === 'androidmanifest.xml' || lower.endsWith('/androidmanifest.xml')) {
    return 'manifest';
  }
  if (lower === 'resources.arsc' || lower.endsWith('/resources.arsc')) {
    return 'arsc';
  }
  if (lower.startsWith('res/')) {
    return 'resources';
  }
  if (lower.startsWith('smali') || lower.endsWith('.smali')) {
    return 'smali';
  }
  if (/^classes\d*\.dex$/.test(lower) || lower.endsWith('.dex')) {
    return 'dex';
  }
  if (lower.startsWith('lib/') || lower.endsWith('.so')) {
    return 'native_lib';
  }
  if (lower.startsWith('assets/')) {
    return 'assets';
  }
  if (lower.startsWith('meta-inf/')) {
    return 'meta_inf';
  }
  return 'other';
}

function addStages(target: Set<RebuildStage>, stages: ReadonlyArray<RebuildStage>): void {
  for (const stage of stages) {
    target.add(stage);
  }
}

/**
 * Pure APK rebuild impact closure analyzer.
 * Expands directly changed APK entry paths via optional dependency edges using
 * cycle-safe BFS, classifies affected entry categories, and maps them to the
 * minimal safe subset of canonical rebuild stages to execute vs reuse.
 */
export function analyzeApkRebuildImpactClosure(
  input: ApkImpactClosureInput,
): ApkImpactClosureReport {
  const rejectedUnsafePaths: string[] = [];
  const directSet = new Set<string>();

  for (const rawPath of input.changedPaths) {
    const normalized = normalizeSafeRepoPath(rawPath);
    if (!normalized) {
      rejectedUnsafePaths.push(rawPath);
      continue;
    }
    directSet.add(normalized);
  }

  const directlyChangedPaths = Array.from(directSet).sort();

  const normalizedDeps = new Map<string, string[]>();
  if (input.entryDependentsByPath) {
    for (const [rawSource, rawTargets] of Object.entries(input.entryDependentsByPath)) {
      const source = normalizeSafeRepoPath(rawSource);
      if (!source) continue;
      const targets: string[] = [];
      for (const rawTarget of rawTargets) {
        const target = normalizeSafeRepoPath(rawTarget);
        if (target) targets.push(target);
      }
      if (targets.length > 0) {
        normalizedDeps.set(source, targets);
      }
    }
  }

  // Cycle-safe BFS across reverse dependents to compute full transitive impact.
  const visited = new Set<string>(directlyChangedPaths);
  const queue: string[] = [...directlyChangedPaths];
  const transitiveSet = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    const dependents = normalizedDeps.get(current) ?? [];
    for (const dep of dependents) {
      if (visited.has(dep)) continue;
      visited.add(dep);
      if (!directSet.has(dep)) {
        transitiveSet.add(dep);
      }
      queue.push(dep);
    }
  }

  const transitiveImpactedPaths = Array.from(transitiveSet).sort();
  const allImpactedPaths = Array.from(visited).sort();

  const categorySet = new Set<ApkEntryChangeCategory>();
  for (const entryPath of allImpactedPaths) {
    categorySet.add(classifyApkEntryChange(entryPath));
  }
  const categoriesTouched = Array.from(categorySet).sort() as ApkEntryChangeCategory[];

  const rerunSet = new Set<RebuildStage>();
  const invalidationReasons: string[] = [];
  let riskLevel: ImpactRiskLevel = 'low';
  let requiresNative16KbAlignmentCheck = false;

  if (input.mode === 'clean') {
    addStages(rerunSet, APK_REBUILD_STAGE_ORDER);
    invalidationReasons.push('Clean build mode forces all 10 pipeline stages to execute.');
    riskLevel = raiseRisk(riskLevel, 'high');
  }

  if (input.hasToolchainChange) {
    addStages(rerunSet, APK_REBUILD_STAGE_ORDER);
    invalidationReasons.push('Toolchain identity or version changed; full rebuild required.');
    riskLevel = raiseRisk(riskLevel, 'high');
  }

  if (categorySet.has('manifest')) {
    addStages(rerunSet, [
      'COMPILE_RESOURCES',
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    invalidationReasons.push('AndroidManifest.xml changed; resource linking, repackaging, alignment, signing, and verification required.');
    riskLevel = raiseRisk(riskLevel, 'critical');
  }

  if (categorySet.has('arsc') || categorySet.has('resources')) {
    addStages(rerunSet, [
      'COMPILE_RESOURCES',
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    invalidationReasons.push('Resource XML or resources.arsc changed; COMPILE_RESOURCES and downstream packaging stages invalidated.');
    riskLevel = raiseRisk(riskLevel, categorySet.has('arsc') ? 'high' : 'medium');
  }

  if (categorySet.has('smali') || categorySet.has('dex')) {
    addStages(rerunSet, [
      'ASSEMBLE_SMALI',
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    invalidationReasons.push('Smali or DEX entry changed; ASSEMBLE_SMALI and downstream packaging stages invalidated.');
    riskLevel = raiseRisk(riskLevel, 'medium');
  }

  if (categorySet.has('native_lib')) {
    addStages(rerunSet, [
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    requiresNative16KbAlignmentCheck = true;
    invalidationReasons.push('Native shared library (.so) changed; repackaging and 4-byte / 16 KiB alignment verification required.');
    riskLevel = raiseRisk(riskLevel, 'high');
  }

  if (categorySet.has('assets')) {
    addStages(rerunSet, [
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    invalidationReasons.push('Asset entry changed; resource linking and smali assembly skipped, starting at PACKAGE_APK.');
  }

  if (categorySet.has('meta_inf')) {
    addStages(rerunSet, [
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    invalidationReasons.push('META-INF entry changed; legacy signatures must be stripped, repackaged, and re-signed.');
    riskLevel = raiseRisk(riskLevel, 'medium');
  }

  if (categorySet.has('other')) {
    addStages(rerunSet, [
      'RECONSTRUCT_STAGING',
      'COMPILE_RESOURCES',
      'ASSEMBLE_SMALI',
      'PACKAGE_APK',
      'ALIGN_APK',
      'SIGN_APK',
      'VERIFY_OUTPUT',
      'COMPARE_AND_REPORT',
    ]);
    invalidationReasons.push('Unclassified APK entry changed; conservatively rerunning staging, compile, assemble, and packaging stages.');
    riskLevel = raiseRisk(riskLevel, 'medium');
  }

  if (input.hasSigningProfileChange) {
    addStages(rerunSet, ['SIGN_APK', 'VERIFY_OUTPUT', 'COMPARE_AND_REPORT']);
    invalidationReasons.push('Signing profile changed; SIGN_APK, VERIFY_OUTPUT, and COMPARE_AND_REPORT must rerun.');
    riskLevel = raiseRisk(riskLevel, 'medium');
  }

  if (allImpactedPaths.length >= 10) {
    riskLevel = raiseRisk(riskLevel, 'high');
    invalidationReasons.push(`Wide transitive APK impact closure (${allImpactedPaths.length} entries).`);
  }

  if (invalidationReasons.length === 0) {
    invalidationReasons.push('No APK entries or signing/toolchain inputs changed; all stages are cache-eligible.');
  }

  const stagesToRun = APK_REBUILD_STAGE_ORDER.filter((stage) => rerunSet.has(stage));
  const stagesToReuse = APK_REBUILD_STAGE_ORDER.filter((stage) => !rerunSet.has(stage));

  return {
    mode: input.mode,
    directlyChangedPaths,
    transitiveImpactedPaths,
    allImpactedPaths,
    categoriesTouched,
    rejectedUnsafePaths,
    stagesToRun,
    stagesToReuse,
    invalidationReasons,
    requiresNative16KbAlignmentCheck,
    riskLevel,
  };
}

