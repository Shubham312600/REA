import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LeaseManager, WorkspaceManager } from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';

describe('Batch 11 — Isolated Workspaces, File/Symbol Leases & Fencing Tokens', () => {
  it('isolates staged overlays per worker, blocks traversal, and preserves unsubmitted patches', () => {
    const wm = new WorkspaceManager();
    const a = wm.createWorkspace({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1',
      workerId: 'w-a',
      baseRevision: 'rev_100',
    });
    const b = wm.createWorkspace({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-2',
      workerId: 'w-b',
      baseRevision: 'rev_100',
    });
    assert.equal(a.ok && b.ok, true);
    if (!a.ok || !b.ok) return;

    // Block absolute and traversal paths
    assert.equal(
      wm.stageFileOverlay({
        ownerId: 'owner-1',
        workspaceId: a.workspace.workspaceId,
        filePath: '/etc/passwd',
        content: 'bad',
      }).ok,
      false,
    );
    assert.equal(
      wm.stageFileOverlay({
        ownerId: 'owner-1',
        workspaceId: a.workspace.workspaceId,
        filePath: '../secret.ts',
        content: 'bad',
      }).ok,
      false,
    );

    // Worker A stages change; Worker B does NOT see it
    const staged = wm.stageFileOverlay({
      ownerId: 'owner-1',
      workspaceId: a.workspace.workspaceId,
      filePath: './src/feature/service.ts',
      content: 'export const v = 2;\n',
    });
    assert.equal(staged.ok, true);
    assert.equal(
      wm.getStagedFile('owner-1', a.workspace.workspaceId, 'src/feature/service.ts'),
      'export const v = 2;\n',
    );
    assert.equal(
      wm.getStagedFile('owner-1', b.workspace.workspaceId, 'src/feature/service.ts'),
      null,
    );
    // Owner isolation
    assert.equal(wm.getWorkspace('owner-2', a.workspace.workspaceId), null);

    // Preserving unsubmitted overlay keeps staged content intact & blocks further writes
    const preserved = wm.preserveUnsubmittedPatch({
      ownerId: 'owner-1',
      workspaceId: a.workspace.workspaceId,
      note: 'Worker crashed; preserve overlay for reassignment.',
    });
    assert.equal(preserved.ok, true);
    if (preserved.ok) assert.equal(preserved.workspace.status, 'preserved');
    assert.equal(
      wm.stageFileOverlay({
        ownerId: 'owner-1',
        workspaceId: a.workspace.workspaceId,
        filePath: 'src/feature/service.ts',
        content: 'late write',
      }).ok,
      false,
    );
    assert.equal(
      wm.getStagedFile('owner-1', a.workspace.workspaceId, 'src/feature/service.ts'),
      'export const v = 2;\n',
    );
  });

  it('enforces exclusive file/symbol/module conflict rules and monotonic fencing tokens', () => {
    const lm = new LeaseManager();
    const t0 = Date.parse('2026-06-01T10:00:00.000Z');

    const fileLease = lm.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1',
      workerId: 'w-1',
      resourceType: 'file',
      resourcePath: 'server/multiAgent/router.ts',
      baseRevision: 'rev_10',
      ttlMs: 10_000,
      nowMs: t0,
    });
    assert.equal(fileLease.ok, true);
    if (!fileLease.ok) return;
    assert.equal(fileLease.lease.fencingToken, 1);

    // Narrower symbol lease on same file MUST conflict with active file lease
    const symConflict = lm.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-2',
      workerId: 'w-2',
      resourceType: 'symbol',
      resourcePath: 'server/multiAgent/router.ts',
      symbolName: 'createMultiAgentRouter',
      baseRevision: 'rev_10',
      nowMs: t0 + 1_000,
    });
    assert.equal(symConflict.ok, false);
    if (!symConflict.ok) assert.equal(symConflict.code, 'LEASE_CONFLICT');

    // Non-overlapping symbol leases in another file succeed concurrently
    const symA = lm.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-3',
      workerId: 'w-2',
      resourceType: 'symbol',
      resourcePath: 'src/app/utils.ts',
      symbolName: 'formatDate',
      baseRevision: 'rev_10',
      nowMs: t0 + 1_000,
    });
    const symB = lm.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-4',
      workerId: 'w-3',
      resourceType: 'symbol',
      resourcePath: 'src/app/utils.ts',
      symbolName: 'parseNumber',
      baseRevision: 'rev_10',
      nowMs: t0 + 1_000,
    });
    assert.equal(symA.ok && symB.ok, true);

    // Expired lease CANNOT be renewed by stale worker
    const expiredRenew = lm.renewLease({
      ownerId: 'owner-1',
      leaseId: fileLease.lease.leaseId,
      workerId: 'w-1',
      fencingToken: fileLease.lease.fencingToken,
      nowMs: t0 + 15_000,
    });
    assert.equal(expiredRenew.ok, false);
    if (!expiredRenew.ok) assert.equal(expiredRenew.code, 'LEASE_NOT_ACTIVE');

    // Reassigning after expiry increments fencingToken monotonically (1 -> 2)
    const reassigned = lm.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1-retry',
      workerId: 'w-2',
      resourceType: 'file',
      resourcePath: 'server/multiAgent/router.ts',
      baseRevision: 'rev_10',
      ttlMs: 20_000,
      nowMs: t0 + 16_000,
    });
    assert.equal(reassigned.ok, true);
    if (!reassigned.ok) return;
    assert.equal(reassigned.lease.fencingToken, 2);

    // Stale worker w-1 (token=1) rejected; new holder w-2 (token=2) accepted
    assert.equal(
      lm.validateFencingToken({
        ownerId: 'owner-1',
        projectId: 'proj-1',
        workerId: 'w-1',
        resourcePath: 'server/multiAgent/router.ts',
        fencingToken: 1,
        nowMs: t0 + 17_000,
      }).ok,
      false,
    );
    assert.equal(
      lm.validateFencingToken({
        ownerId: 'owner-1',
        projectId: 'proj-1',
        workerId: 'w-2',
        resourcePath: 'server/multiAgent/router.ts',
        fencingToken: 2,
        nowMs: t0 + 17_000,
      }).ok,
      true,
    );

    // Stale fencing token cannot release newer lease
    assert.equal(
      lm.releaseLease({
        ownerId: 'owner-1',
        leaseId: reassigned.lease.leaseId,
        fencingToken: 1,
      }).ok,
      false,
    );

    // Reconcile sweeps remaining expired symbol leases
    const swept = lm.reconcileExpiredLeases('owner-1', t0 + 120_000);
    assert.equal(swept.length, 3);
  });

  it('exposes Batch 11 workspace and lease routes on MultiAgentRouter', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('GET /workforce/workspaces'));
    assert.ok(routes.includes('POST /workforce/workspaces'));
    assert.ok(routes.includes('POST /workforce/workspaces/:workspaceId/stage'));
    assert.ok(routes.includes('POST /workforce/workspaces/:workspaceId/archive'));
    assert.ok(routes.includes('GET /workforce/leases'));
    assert.ok(routes.includes('POST /workforce/leases/acquire'));
    assert.ok(routes.includes('POST /workforce/leases/:leaseId/renew'));
    assert.ok(routes.includes('POST /workforce/leases/:leaseId/release'));
    assert.ok(routes.includes('POST /workforce/leases/reconcile'));
  });
});
