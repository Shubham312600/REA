import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RepositoryIndexService,
  buildRepoDependencyGraph,
  fuseRepoGraphWithProjectIntelligence,
  analyzeChangeImpact,
  retrieveBoundedRepoContext,
  detectArchitectureDrift,
} from '../../server/multiAgent/repoIntelligence/index.ts';
import { buildAgentTurnContext } from '../../server/multiAgent/contextBuilder.ts';
import { buildProjectIntelligenceGraph } from '../features/analysis/projectIntelligenceGraph.ts';
import type { RunRecord, TaskRecord } from '../features/ai/multiAgent/index.ts';

function makeSampleService() {
  const svc = new RepositoryIndexService();
  svc.indexFiles({
    ownerId: 'owner_a',
    repoKey: 'repo:main',
    projectId: 'proj_1',
    baseRevision: 'rev_100',
    files: [
      {
        path: 'src/core/types.ts',
        content: `export interface AppConfig { name: string; }`,
      },
      {
        path: 'src/core/service.ts',
        content: [
          `import { AppConfig } from './types';`,
          `import { missingDep } from './does_not_exist';`,
          `export function loadService(cfg: AppConfig) { return cfg.name; }`,
          `export function LEGACY_helper() { return missingDep; }`,
        ].join('\n'),
      },
      {
        path: 'src/components/Dashboard.tsx',
        content: [
          `import { loadService } from '../core/service';`,
          `import { serverSecretFn } from '../../server/internal/secret';`,
          `export function Dashboard() { return loadService({ name: 'x' }) + serverSecretFn(); }`,
        ].join('\n'),
      },
      {
        path: 'server/internal/secret.ts',
        content: `export function serverSecretFn() { return 'ok'; }`,
      },
      {
        path: 'server/api/router.ts',
        content: [
          `import { loadService } from '../../src/core/service';`,
          `export function routeHandler() { return loadService({ name: 'api' }); }`,
        ].join('\n'),
      },
      {
        path: 'src/cycle/a.ts',
        content: `import { funcB } from './b';\nexport function funcA() { return funcB(); }`,
      },
      {
        path: 'src/cycle/b.ts',
        content: `import { funcA } from './a';\nexport function funcB() { return funcA(); }`,
      },
      {
        path: 'src/dup/one.ts',
        content: `export function computeDigest(x: string) { return x; }`,
      },
      {
        path: 'src/dup/two.ts',
        content: `export function computeDigest(x: string) { return x; }`,
      },
      {
        path: 'src/engines/service.test.ts',
        content: `import { loadService } from '../core/service';\nexport const runCheck = () => loadService({ name: 't' });`,
      },
      {
        path: 'server/migrations/011_example.sql',
        content: `CREATE TABLE IF NOT EXISTS sample_items (id TEXT PRIMARY KEY);`,
      },
      {
        path: 'android/app/build.gradle',
        content: `implementation 'dev.rikka.shizuku:api:13.1.5'`,
      },
      {
        path: 'android/wear/build.gradle',
        content: `implementation 'dev.rikka.shizuku:api:13.1.0'`,
      },
    ],
  });
  return svc;
}

describe('Workforce Batch 5: Intelligence Graph Fusion, Change Impact & Bounded Context Retrieval', () => {
  it('builds a deterministic file dependency graph and separates unresolved relative imports', () => {
    const svc = makeSampleService();
    const graph = svc.buildDependencyGraph('owner_a', 'repo:main');

    assert.ok(graph.nodes.length >= 12);
    assert.ok(
      graph.edges.some((e) => e.fromFile === 'src/core/service.ts' && e.toFile === 'src/core/types.ts'),
    );
    assert.ok(
      graph.edges.some((e) => e.fromFile === 'src/components/Dashboard.tsx' && e.toFile === 'src/core/service.ts'),
    );
    assert.ok(
      graph.unresolvedImports.some(
        (u) => u.fromFile === 'src/core/service.ts' && u.rawImport === './does_not_exist' && u.kind === 'unresolved_relative',
      ),
    );
    assert.ok(graph.disclosures.some((d) => d.includes('could not be resolved')));

    // Owner isolation check
    const emptyOther = svc.buildDependencyGraph('owner_b', 'repo:main');
    assert.equal(emptyOther.nodes.length, 0);
    assert.equal(emptyOther.edges.length, 0);
  });

  it('fuses repository graph projections cleanly into existing ProjectIntelligenceGraph', () => {
    const svc = makeSampleService();
    const baseProjectGraph = buildProjectIntelligenceGraph({
      projectId: 'proj_1',
      packageName: 'com.example.rea',
      classes: [{ name: 'com.example.rea.MainActivity', sourceLocation: 'MainActivity.kt' }],
    });

    const fused = svc.fuseWithProjectGraph({
      ownerId: 'owner_a',
      repoKey: 'repo:main',
      projectId: 'proj_1',
      packageName: 'com.example.rea',
      existingProjectGraph: baseProjectGraph,
    });

    assert.ok(fused.fusedRepoNodeCount >= 12);
    assert.ok(fused.fusedRepoEdgeCount >= 5);
    assert.ok(fused.graph.nodes.length > baseProjectGraph.nodes.length);
    assert.ok(fused.graph.nodes.some((n) => n.label === 'com.example.rea.MainActivity'));
    assert.ok(fused.graph.nodes.some((n) => n.sourceLocation === 'src/core/service.ts'));
    assert.ok(fused.graph.extractedEdgeCount > 0);
  });

  it('computes conservative change impact with upstream callers, boundaries, and risk escalation', () => {
    const svc = makeSampleService();
    const report = svc.analyzeImpact({
      ownerId: 'owner_a',
      repoKey: 'repo:main',
      changedPaths: ['src/core/types.ts'],
    });

    assert.equal(report.baseRevision, 'rev_100');
    assert.ok(report.upstreamCallers.some((u) => u.filePath === 'src/core/service.ts' && u.hopDistance === 1));
    assert.ok(report.upstreamCallers.some((u) => u.filePath === 'src/components/Dashboard.tsx' && u.hopDistance === 2));
    assert.ok(report.uiTouchpoints.includes('src/components/Dashboard.tsx'));
    assert.ok(report.apiContractConsumers.includes('server/api/router.ts'));
    assert.ok(report.affectedTests.includes('src/engines/service.test.ts'));
    assert.ok(report.uncertainOrUnindexedDeps.some((d) => d.includes('./does_not_exist')));
    assert.ok(report.riskLevel === 'medium' || report.riskLevel === 'high' || report.riskLevel === 'critical');

    // SQL migration + missing index escalate conservatively
    const sqlReport = svc.analyzeImpact({
      ownerId: 'owner_a',
      repoKey: 'repo:main',
      changedPaths: ['server/migrations/011_example.sql'],
    });
    assert.equal(sqlReport.rollbackCheckpoint.hasIrreversibleMigrationRisk, true);
    assert.ok(sqlReport.riskLevel === 'high' || sqlReport.riskLevel === 'critical');

    const missingReport = analyzeChangeImpact({
      repoKey: 'repo:none',
      changedPaths: ['src/core/security.ts'],
      symbols: [],
      index: null,
    });
    assert.equal(missingReport.indexStatus, 'missing');
    assert.equal(missingReport.riskLevel, 'critical');
  });

  it('retrieves bounded, secret-redacted context and integrates into buildAgentTurnContext', () => {
    const svc = makeSampleService();
    const ctx = svc.retrieveContext({
      ownerId: 'owner_a',
      repoKey: 'repo:main',
      query: 'loadService AppConfig',
      focusPaths: ['src/core/service.ts'],
      maxChars: 420,
      maxItems: 10,
    });

    assert.ok(ctx.items.length > 0);
    assert.ok(ctx.charCount <= 420);
    assert.equal(ctx.items[0]?.filePath, 'src/core/service.ts');
    assert.ok(ctx.contextBlock.includes('loadService'));

    const run: RunRecord = {
      id: 'run_1',
      ownerId: 'owner_a',
      projectId: 'proj_1',
      userRequest: 'Inspect loadService impact',
      status: 'running',
      autonomyLevel: 'L1',
      activeAgents: ['reviewer'],
      budget: {
        maxTasks: 10,
        maxTurnsPerTask: 4,
        maxTotalTurns: 20,
        maxToolCalls: 20,
        maxWallTimeMs: 60000,
        maxRetries: 2,
      },
      turnsUsed: 1,
      toolCallsUsed: 0,
      retriesUsed: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as RunRecord;

    const task: TaskRecord = {
      taskId: 'task_1',
      runId: 'run_1',
      ownerId: 'owner_a',
      title: 'Review service',
      objective: 'Verify loadService contracts',
      assignedAgent: 'reviewer',
      status: 'running',
      readOnly: true,
      dependsOn: [],
      priority: 1,
      attempt: 1,
      maxAttempts: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as TaskRecord;

    const built = buildAgentTurnContext({
      agentId: 'reviewer',
      run,
      task,
      evidenceRecords: [],
      inboxMessages: [],
      repoContext: {
        block: ctx.contextBlock,
        indexRevision: ctx.indexRevision,
        status: ctx.indexStatus,
        omittedCount: ctx.omittedCount,
      },
    });
    assert.ok(built.contextText.includes('## Repository Context'));
    assert.ok(built.contextText.includes('Independence Notice'));
    assert.equal(built.hasDirectArtifactEvidence, false);

    // Direct helper smoke check with stale index
    const staleSymbols = svc.getAllSymbolsForIndex('owner_a', 'repo:main');
    const idx = svc.getIndex('owner_a', 'repo:main')!;
    const staleCtx = retrieveBoundedRepoContext({
      repoKey: 'repo:main',
      query: 'loadService',
      symbols: staleSymbols,
      index: { ...idx, status: 'stale' },
      repoGraph: buildRepoDependencyGraph({ repoKey: 'repo:main', indexRevision: idx.indexRevision, symbols: staleSymbols }),
    });
    assert.equal(staleCtx.isStale, true);
    assert.ok(staleCtx.disclosures.some((d) => d.includes('stale')));
  });

  it('detects circular deps, prohibited direction, duplicates, stale markers, and Gradle divergence as proposals only', () => {
    const svc = makeSampleService();
    const drift = svc.detectDrift({
      ownerId: 'owner_a',
      repoKey: 'repo:main',
      maxCouplingThreshold: 4,
    });

    assert.ok(drift.summary.circularDependencies >= 1);
    assert.ok(drift.summary.prohibitedDirections >= 1);
    assert.ok(drift.summary.nearDuplicateSymbols >= 1);
    assert.ok(drift.summary.staleAdapters >= 1);
    assert.ok(drift.summary.dependencyDivergences >= 1);
    assert.ok(drift.findings.every((f) => f.requiresHumanReview === true && f.autoActionAllowed === false));

    // Confirm fusion helper direct call handles empty call graph gracefully
    const fusedEmpty = fuseRepoGraphWithProjectIntelligence({
      projectId: 'proj_empty',
      packageName: 'com.example.empty',
      repoGraph: buildRepoDependencyGraph({ repoKey: 'repo:empty', indexRevision: null, symbols: [] }),
    });
    assert.equal(fusedEmpty.fusedRepoNodeCount, 0);

    // Direct drift call on empty repo returns zero findings safely
    const emptyDrift = detectArchitectureDrift({ repoKey: 'repo:empty', symbols: [] });
    assert.equal(emptyDrift.summary.totalFindings, 0);
  });
});
