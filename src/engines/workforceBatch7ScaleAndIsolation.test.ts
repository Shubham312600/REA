import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  EditTransactionManager,
  LeaseManager,
  WorkspaceManager,
  scanRepositoryIncremental,
  type RepoFileInput,
} from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import {
  WORKFORCE_FEATURE_FLAG_ENV_VARS,
  WORKFORCE_FEATURE_FLAG_KEYS,
} from '../features/ai/multiAgent/featureFlags.ts';

function buildSyntheticRepoFiles(count: number): RepoFileInput[] {
  const files: RepoFileInput[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const dir = `src/mod_${Math.floor(i / 100)}`;
    const bucket = i % 10;
    if (bucket < 5) {
      files[i] = {
        path: `${dir}/service_${i}.ts`,
        content: `import { helper } from './helper';\nexport function runService${i}(x: number) { return x + ${i}; }\n`,
      };
    } else if (bucket < 7) {
      files[i] = {
        path: `${dir}/Plugin${i}.kt`,
        content: `package com.rea.mod\nclass Plugin${i} {\n  fun run() {}\n}\n`,
      };
    } else if (bucket < 8) {
      files[i] = {
        path: `${dir}/layout_${i}.xml`,
        content: `<resources><string name="label_${i}">Item ${i}</string></resources>`,
      };
    } else if (bucket < 9) {
      files[i] = {
        path: `${dir}/migration_${i}.sql`,
        content: `CREATE TABLE IF NOT EXISTS t_${i} (id text PRIMARY KEY);`,
      };
    } else {
      files[i] = {
        path: `${dir}/README_${i}.md`,
        content: `# Module ${i}\n## Overview\n`,
      };
    }
  }
  return files;
}

describe('Workforce Batch 7 — 20,000-File Scale Benchmark', () => {
  it('cold-indexes 20,000 mixed-language files and incrementally re-parses only a 5-file delta', () => {
    const totalFiles = 20_000;
    const baseFiles = buildSyntheticRepoFiles(totalFiles);

    const coldStart = performance.now();
    const first = scanRepositoryIncremental({
      ownerId: 'bench-owner',
      repoKey: 'github:bench/rea-20k',
      projectId: 'proj-bench',
      baseRevision: 'rev_cold',
      files: baseFiles,
    });
    const coldMs = performance.now() - coldStart;

    assert.equal(first.index.stats.indexedFiles, totalFiles);
    assert.equal(first.index.stats.reparsedFiles, totalFiles);
    assert.equal(first.index.stats.skippedIgnored, 0);
    assert.ok(first.index.stats.totalSymbols >= totalFiles);
    assert.ok(coldMs < 30_000, `Expected 20k cold index under 30s, measured ${coldMs.toFixed(1)}ms`);

    // Modify 5 files out of 20,000
    const deltaFiles = baseFiles.slice();
    const modifiedIndices = [0, 4_000, 9_500, 14_200, 19_999];
    for (const idx of modifiedIndices) {
      const orig = deltaFiles[idx]!;
      deltaFiles[idx] = {
        path: orig.path,
        content: `${orig.content}\n// delta update ${idx}\n`,
      };
    }

    const incStart = performance.now();
    const second = scanRepositoryIncremental({
      ownerId: 'bench-owner',
      repoKey: 'github:bench/rea-20k',
      projectId: 'proj-bench',
      baseRevision: 'rev_delta',
      files: deltaFiles,
      previousIndex: first.index,
      previousSymbols: first.symbols,
    });
    const incMs = performance.now() - incStart;

    assert.equal(second.index.indexRevision, 2);
    assert.equal(second.index.stats.indexedFiles, totalFiles);
    assert.equal(second.index.stats.unchangedFiles, totalFiles - 5);
    assert.equal(second.index.stats.reparsedFiles, 5);
    assert.equal(second.changedPaths.length, 5);
    assert.equal(second.removedPaths.length, 0);
    assert.ok(
      incMs < coldMs,
      `Expected incremental 5-file delta (${incMs.toFixed(1)}ms) to be faster than cold 20k scan (${coldMs.toFixed(1)}ms)`,
    );
  });
});

describe('Workforce Batch 7 — Lease/Fencing Race, Restart Monotonicity & Tenant Isolation', () => {
  it('allows exactly one winner under 50-way contention and isolates owners/projects', async () => {
    const lm = new LeaseManager();
    const t0 = Date.parse('2026-12-29T10:00:00.000Z');

    const attempts = await Promise.all(
      Array.from({ length: 50 }, (_, idx) =>
        Promise.resolve().then(() =>
          lm.acquireLease({
            ownerId: 'owner-A',
            projectId: 'proj-1',
            taskId: `task-${idx}`,
            workerId: `worker-${idx}`,
            resourceType: 'file',
            resourcePath: 'server/multiAgent/orchestrator.ts',
            baseRevision: 'rev_100',
            ttlMs: 30_000,
            nowMs: t0,
          }),
        ),
      ),
    );

    const winners = attempts.filter((r) => r.ok);
    const conflicts = attempts.filter((r) => !r.ok && r.code === 'LEASE_CONFLICT');
    assert.equal(winners.length, 1);
    assert.equal(conflicts.length, 49);

    const winningLease = winners[0]!.ok ? winners[0]!.lease : null;
    assert.ok(winningLease);
    assert.equal(winningLease.fencingToken, 1);

    // Same file path in a DIFFERENT owner or DIFFERENT project MUST NOT collide
    const otherOwner = lm.acquireLease({
      ownerId: 'owner-B',
      projectId: 'proj-1',
      taskId: 't-other-owner',
      workerId: 'w-b',
      resourceType: 'file',
      resourcePath: 'server/multiAgent/orchestrator.ts',
      baseRevision: 'rev_100',
      nowMs: t0,
    });
    const otherProject = lm.acquireLease({
      ownerId: 'owner-A',
      projectId: 'proj-2',
      taskId: 't-other-proj',
      workerId: 'w-p2',
      resourceType: 'file',
      resourcePath: 'server/multiAgent/orchestrator.ts',
      baseRevision: 'rev_100',
      nowMs: t0,
    });
    assert.equal(otherOwner.ok && otherProject.ok, true);

    // Cross-owner renew/release/list isolation
    assert.equal(
      lm.renewLease({
        ownerId: 'owner-B',
        leaseId: winningLease.leaseId,
        workerId: winningLease.workerId,
        fencingToken: winningLease.fencingToken,
        nowMs: t0 + 1000,
      }).ok,
      false,
    );
    assert.equal(
      lm.releaseLease({
        ownerId: 'owner-B',
        leaseId: winningLease.leaseId,
      }).ok,
      false,
    );
    assert.equal(lm.listLeases({ ownerId: 'owner-B', projectId: 'proj-1' }).length, 1);

    // Module-level lease blocks nested file & symbol acquisitions until released
    const modLease = lm.acquireLease({
      ownerId: 'owner-A',
      projectId: 'proj-3',
      taskId: 't-mod',
      workerId: 'w-mod',
      resourceType: 'module',
      resourcePath: 'server/multiAgent',
      baseRevision: 'rev_100',
      nowMs: t0,
    });
    assert.equal(modLease.ok, true);
    if (!modLease.ok) return;
    assert.equal(
      lm.acquireLease({
        ownerId: 'owner-A',
        projectId: 'proj-3',
        taskId: 't-child',
        workerId: 'w-child',
        resourceType: 'symbol',
        resourcePath: 'server/multiAgent/router.ts',
        symbolName: 'createMultiAgentRouter',
        baseRevision: 'rev_100',
        nowMs: t0,
      }).ok,
      false,
    );
    assert.equal(
      lm.releaseLease({
        ownerId: 'owner-A',
        leaseId: modLease.lease.leaseId,
        workerId: 'w-mod',
        fencingToken: modLease.lease.fencingToken,
      }).ok,
      true,
    );
    assert.equal(
      lm.acquireLease({
        ownerId: 'owner-A',
        projectId: 'proj-3',
        taskId: 't-child',
        workerId: 'w-child',
        resourceType: 'symbol',
        resourcePath: 'server/multiAgent/router.ts',
        symbolName: 'createMultiAgentRouter',
        baseRevision: 'rev_100',
        nowMs: t0,
      }).ok,
      true,
    );
  });

  it('maintains strictly monotonic fencing tokens across 10 expiry cycles, restarts, and edit transactions', async () => {
    const store = new InMemoryMultiAgentStore();
    const lm = new LeaseManager(store);
    const wm = new WorkspaceManager(store);

    let nowMs = Date.parse('2026-12-29T12:00:00.000Z');
    const seenTokens: number[] = [];

    for (let gen = 1; gen <= 10; gen++) {
      const acq = lm.acquireLease({
        ownerId: 'owner-race',
        projectId: 'proj-race',
        taskId: `t-gen-${gen}`,
        workerId: `w-gen-${gen}`,
        resourceType: 'file',
        resourcePath: 'src/core/security.ts',
        baseRevision: 'rev_1',
        ttlMs: 5_000,
        nowMs,
      });
      assert.equal(acq.ok, true);
      if (!acq.ok) return;
      assert.equal(acq.lease.fencingToken, gen);
      seenTokens.push(acq.lease.fencingToken);

      // Every prior generation's token must be rejected
      for (let stale = 1; stale < gen; stale++) {
        assert.equal(
          lm.validateFencingToken({
            ownerId: 'owner-race',
            projectId: 'proj-race',
            workerId: `w-gen-${stale}`,
            resourcePath: 'src/core/security.ts',
            fencingToken: stale,
            nowMs,
          }).ok,
          false,
        );
      }

      if (gen < 10) {
        nowMs += 6_000; // expire current lease
      }
    }
    assert.deepEqual(seenTokens, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    await lm.flushPendingWrites();

    // Restart recovery: hydrated LeaseManager MUST issue token 11, never reset to 1
    const lmRestarted = new LeaseManager(store);
    await lmRestarted.hydrateFromStore('owner-race');
    nowMs += 6_000; // expire gen 10
    const gen11 = lmRestarted.acquireLease({
      ownerId: 'owner-race',
      projectId: 'proj-race',
      taskId: 't-gen-11',
      workerId: 'w-gen-11',
      resourceType: 'file',
      resourcePath: 'src/core/security.ts',
      baseRevision: 'rev_1',
      ttlMs: 30_000,
      nowMs,
    });
    assert.equal(gen11.ok, true);
    if (!gen11.ok) return;
    assert.equal(gen11.lease.fencingToken, 11);

    // EditTransactionManager must reject stale fencing token and cross-owner commits
    const wsRes = wm.createWorkspace({
      ownerId: 'owner-race',
      projectId: 'proj-race',
      taskId: 't-gen-11',
      workerId: 'w-gen-11',
      baseRevision: 'rev_1',
    });
    assert.equal(wsRes.ok, true);
    if (!wsRes.ok) return;
    const staged = wm.stageFileOverlay({
      ownerId: 'owner-race',
      workspaceId: wsRes.workspace.workspaceId,
      filePath: 'src/core/security.ts',
      content: 'export const ok = true;\n',
    });
    assert.equal(staged.ok, true);

    const txRestarted = new EditTransactionManager(store, wm, lmRestarted);
    const staleTx = await txRestarted.submitTransaction({
      ownerId: 'owner-race',
      projectId: 'proj-race',
      taskId: 't-gen-11',
      workerId: 'w-gen-11',
      workspaceId: wsRes.workspace.workspaceId,
      fencingToken: 10,
      nowMs,
    });
    assert.equal(staleTx.ok, false);
    if (!staleTx.ok) assert.equal(staleTx.code, 'STALE_FENCING_TOKEN');

    const crossOwnerTx = await txRestarted.submitTransaction({
      ownerId: 'owner-intruder',
      projectId: 'proj-race',
      taskId: 't-gen-11',
      workerId: 'w-gen-11',
      workspaceId: wsRes.workspace.workspaceId,
      fencingToken: 11,
      nowMs,
    });
    assert.equal(crossOwnerTx.ok, false);
    if (!crossOwnerTx.ok) assert.equal(crossOwnerTx.code, 'WORKSPACE_NOT_FOUND');

    const validTx = await txRestarted.submitTransaction({
      ownerId: 'owner-race',
      projectId: 'proj-race',
      taskId: 't-gen-11',
      workerId: 'w-gen-11',
      workspaceId: wsRes.workspace.workspaceId,
      fencingToken: 11,
      nowMs,
    });
    assert.equal(validTx.ok, true);
  });
});

describe('Workforce Batch 7 — Deployment Feature Flag Parity', () => {
  it('declares all REA_FF_* flags safely disabled by default in render.yaml and .env.example', () => {
    const renderYaml = fs.readFileSync(path.resolve(process.cwd(), 'render.yaml'), 'utf8');
    const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
    const deployDoc = fs.readFileSync(
      path.resolve(process.cwd(), 'docs/RENDER_BACKEND_DEPLOY.md'),
      'utf8',
    );

    for (const key of WORKFORCE_FEATURE_FLAG_KEYS) {
      const envVar = WORKFORCE_FEATURE_FLAG_ENV_VARS[key];
      assert.match(
        renderYaml,
        new RegExp(`key:\\s*${envVar}\\s*\\n\\s*value:\\s*"false"`),
        `Expected ${envVar} defaulted to "false" in render.yaml`,
      );
      assert.ok(
        envExample.includes(`${envVar}=false`),
        `Expected ${envVar}=false documented in .env.example`,
      );
      assert.ok(
        deployDoc.includes(envVar),
        `Expected ${envVar} documented in docs/RENDER_BACKEND_DEPLOY.md`,
      );
    }
    assert.ok(deployDoc.includes('016_war_room_alerts_and_read_models'));
  });
});
