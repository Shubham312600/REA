import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EditTransactionManager,
  LeaseManager,
  WorkspaceManager,
  threeWayMergeText,
  validatePatchStack,
} from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';

describe('Batch 12 — Edit Transaction Manager, Patch Stacking & Three-Way Merge', () => {
  it('merges non-overlapping edits cleanly and flags overlapping conflicts without silent overwrite', () => {
    const base = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'].join('\n');
    const ours = ['line 1 ours', 'line 2', 'line 3', 'line 4', 'line 5'].join('\n');
    const theirs = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5 theirs'].join('\n');

    const auto = threeWayMergeText({ base, ours, theirs });
    assert.equal(auto.ok, true);
    assert.equal(auto.hasConflict, false);
    assert.equal(auto.strategy, 'auto_merged');
    assert.equal(
      auto.mergedText,
      ['line 1 ours', 'line 2', 'line 3', 'line 4', 'line 5 theirs'].join('\n'),
    );

    // Same line modified differently -> explicit conflict hunk
    const conflictOurs = ['line 1', 'line 2 A', 'line 3'].join('\n');
    const conflictTheirs = ['line 1', 'line 2 B', 'line 3'].join('\n');
    const conflictBase = ['line 1', 'line 2', 'line 3'].join('\n');

    const clash = threeWayMergeText({
      base: conflictBase,
      ours: conflictOurs,
      theirs: conflictTheirs,
    });
    assert.equal(clash.ok, false);
    assert.equal(clash.hasConflict, true);
    assert.equal(clash.strategy, 'conflict');
    assert.equal(clash.conflicts.length, 1);
    assert.ok(clash.mergedText.includes('<<<<<<< ours'));
    assert.ok(clash.mergedText.includes('>>>>>>> theirs'));
  });

  it('validates acyclic dependent patch stacks and rejects cycles', () => {
    const ok = validatePatchStack([
      { txId: 'tx_2', parentTxId: 'tx_1' },
      { txId: 'tx_1', parentTxId: null },
      { txId: 'tx_3', parentTxId: 'tx_2' },
    ]);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.deepEqual(ok.orderedTxIds, ['tx_1', 'tx_2', 'tx_3']);
    }

    const cycle = validatePatchStack([
      { txId: 'tx_a', parentTxId: 'tx_b' },
      { txId: 'tx_b', parentTxId: 'tx_a' },
    ]);
    assert.equal(cycle.ok, false);
  });

  it('enforces fencing tokens, links ai_code_changesets, commits atomically, and rolls back cleanly', async () => {
    const store = new InMemoryMultiAgentStore();
    const workspaces = new WorkspaceManager();
    const leases = new LeaseManager();
    const txMgr = new EditTransactionManager(store, workspaces, leases);

    const filePath = 'src/core/config.ts';
    const initialContent = ['export const A = 1;', 'export const B = 2;', 'export const C = 3;'].join('\n');
    txMgr.seedIntegrationFile('owner-1', 'proj-1', filePath, initialContent);

    const lease = leases.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1',
      workerId: 'w-1',
      resourcePath: filePath,
      baseRevision: 'rev_0',
    });
    assert.equal(lease.ok, true);
    if (!lease.ok) return;

    const ws = workspaces.createWorkspace({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1',
      workerId: 'w-1',
      baseRevision: 'rev_0',
    });
    assert.equal(ws.ok, true);
    if (!ws.ok) return;

    // Worker edits line C while head independently moved line A -> clean 3-way merge
    workspaces.stageFileOverlay({
      ownerId: 'owner-1',
      workspaceId: ws.workspace.workspaceId,
      filePath,
      content: ['export const A = 1;', 'export const B = 2;', 'export const C = 30;'].join('\n'),
    });
    txMgr.seedIntegrationFile(
      'owner-1',
      'proj-1',
      filePath,
      ['export const A = 10;', 'export const B = 2;', 'export const C = 3;'].join('\n'),
    );

    // Wrong fencing token rejected immediately
    const badFence = await txMgr.submitTransaction({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1',
      workerId: 'w-1',
      workspaceId: ws.workspace.workspaceId,
      fencingToken: 999,
      baseFiles: { [filePath]: initialContent },
    });
    assert.equal(badFence.ok, false);
    if (!badFence.ok) assert.equal(badFence.code, 'STALE_FENCING_TOKEN');

    // Valid fencing token merges cleanly and persists linked ai_code_changesets record
    const sub = await txMgr.submitTransaction({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-1',
      workerId: 'w-1',
      workspaceId: ws.workspace.workspaceId,
      fencingToken: lease.lease.fencingToken,
      baseFiles: { [filePath]: initialContent },
    });
    assert.equal(sub.ok, true);
    if (!sub.ok) return;
    assert.equal(
      sub.transaction.mergedFiles[filePath],
      ['export const A = 10;', 'export const B = 2;', 'export const C = 30;'].join('\n'),
    );
    const savedCs = await store.getCodeChangeset(sub.changeset.id, 'owner-1');
    assert.equal(savedCs?.status, 'validation');

    // Commit applies atomically and updates changeset to review
    const committed = await txMgr.commitTransaction({
      ownerId: 'owner-1',
      txId: sub.transaction.txId,
    });
    assert.equal(committed.ok, true);
    assert.equal(
      txMgr.getIntegrationFile('owner-1', 'proj-1', filePath),
      ['export const A = 10;', 'export const B = 2;', 'export const C = 30;'].join('\n'),
    );
    assert.equal((await store.getCodeChangeset(sub.changeset.id, 'owner-1'))?.status, 'review');

    // Rollback restores exact pre-commit content and marks changeset rolled_back
    const rolled = await txMgr.rollbackTransaction({
      ownerId: 'owner-1',
      txId: sub.transaction.txId,
      reason: 'Regression detected in post-merge test.',
    });
    assert.equal(rolled.ok, true);
    assert.equal(
      txMgr.getIntegrationFile('owner-1', 'proj-1', filePath),
      ['export const A = 10;', 'export const B = 2;', 'export const C = 3;'].join('\n'),
    );
    assert.equal((await store.getCodeChangeset(sub.changeset.id, 'owner-1'))?.status, 'rolled_back');

    // Owner isolation
    assert.equal(txMgr.getTransaction('owner-2', sub.transaction.txId), null);
  });

  it('rejects conflicting transaction submission without silently overwriting head', async () => {
    const store = new InMemoryMultiAgentStore();
    const workspaces = new WorkspaceManager();
    const leases = new LeaseManager();
    const txMgr = new EditTransactionManager(store, workspaces, leases);

    const filePath = 'src/conflict.ts';
    const base = 'export const X = 1;\n';
    txMgr.seedIntegrationFile('owner-1', 'proj-1', filePath, 'export const X = 2;\n');

    const lease = leases.acquireLease({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-c',
      workerId: 'w-c',
      resourcePath: filePath,
      baseRevision: 'rev_0',
    });
    const ws = workspaces.createWorkspace({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-c',
      workerId: 'w-c',
      baseRevision: 'rev_0',
    });
    assert.equal(lease.ok && ws.ok, true);
    if (!lease.ok || !ws.ok) return;

    workspaces.stageFileOverlay({
      ownerId: 'owner-1',
      workspaceId: ws.workspace.workspaceId,
      filePath,
      content: 'export const X = 999;\n',
    });

    const clash = await txMgr.submitTransaction({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      taskId: 't-c',
      workerId: 'w-c',
      workspaceId: ws.workspace.workspaceId,
      fencingToken: lease.lease.fencingToken,
      baseFiles: { [filePath]: base },
    });
    assert.equal(clash.ok, false);
    if (!clash.ok) {
      assert.equal(clash.code, 'MERGE_CONFLICT');
      assert.equal(clash.transaction?.status, 'conflict');
    }
    // Head remains untouched
    assert.equal(txMgr.getIntegrationFile('owner-1', 'proj-1', filePath), 'export const X = 2;\n');
  });

  it('exposes Batch 12 transaction and merge routes on MultiAgentRouter', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('GET /workforce/transactions'));
    assert.ok(routes.includes('POST /workforce/transactions/submit'));
    assert.ok(routes.includes('POST /workforce/transactions/:txId/commit'));
    assert.ok(routes.includes('POST /workforce/transactions/:txId/rollback'));
    assert.ok(routes.includes('POST /workforce/merge/three-way'));
  });
});
