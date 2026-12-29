import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { WorkerPoolManager } from '../../server/multiAgent/workerPoolManager.ts';
import { buildAgentTurnContext } from '../../server/multiAgent/contextBuilder.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import {
  DEFAULT_RUN_BUDGET,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';

describe('Workforce Batch 3 — Reusable Worker Pool & Safety Caps', () => {
  it('seeds 6 reusable worker capacities (4 floating + 2 specialist) and all 12 role profiles idempotently', async () => {
    const store = new InMemoryMultiAgentStore();
    const pool = new WorkerPoolManager(store);

    const first = await pool.ensurePoolForOwner('owner_1');
    const second = await pool.ensurePoolForOwner('owner_1');
    assert.equal(first.length, 6);
    assert.equal(second.length, 6);
    assert.equal(first.filter((w) => w.poolKind === 'floating').length, 4);
    assert.equal(first.filter((w) => w.poolKind === 'department_specialist').length, 2);
    assert.equal((await store.listRoleProfiles()).length, 12);

    // Role pool stays isolated per owner
    assert.equal((await store.listWorkers({ ownerId: 'owner_2' })).length, 0);
  });

  it('enforces per-department cap (8) and global ceiling (20) under concurrent acquires', async () => {
    const store = new InMemoryMultiAgentStore();
    const pool = new WorkerPoolManager(store);
    await pool.ensurePoolForOwner('owner_cap');

    // Acquire 10 concurrent developer/backend tasks -> max 8 allowed in developer dept
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        pool.acquireWorker({
          ownerId: 'owner_cap',
          runId: 'run_cap',
          taskId: `task_dev_${idx}`,
          roleId: 'backend',
          allowDynamicScale: true,
        }),
      ),
    );
    const succeeded = results.filter((r) => r.ok);
    const denied = results.filter((r) => !r.ok);
    assert.equal(succeeded.length, 8);
    assert.equal(denied.length, 2);
    for (const d of denied) {
      if (!d.ok) assert.equal(d.code, 'DEPARTMENT_CAPACITY_CEILING');
    }

    // Fill remaining departments up to global ceiling of 20
    const research = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        pool.acquireWorker({
          ownerId: 'owner_cap',
          runId: 'run_cap',
          taskId: `task_res_${idx}`,
          roleId: 'repository_explorer',
          allowDynamicScale: true,
        }),
      ),
    );
    assert.equal(research.filter((r) => r.ok).length, 6);

    const testing = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        pool.acquireWorker({
          ownerId: 'owner_cap',
          runId: 'run_cap',
          taskId: `task_test_${idx}`,
          roleId: 'unit_integration_testing',
          allowDynamicScale: true,
        }),
      ),
    );
    // 8 + 6 = 14 active, only 6 slots remain before hard ceiling 20
    assert.equal(testing.filter((r) => r.ok).length, 6);
    const blockedGlobal = testing.filter((r) => !r.ok);
    assert.equal(blockedGlobal.length, 2);
    for (const b of blockedGlobal) {
      if (!b.ok) assert.equal(b.code, 'GLOBAL_CAPACITY_CEILING');
    }
  });

  it('rejects pool sizes configured above the hard ceiling of 20', () => {
    const store = new InMemoryMultiAgentStore();
    assert.throws(
      () => new WorkerPoolManager(store, { maxConcurrentWorkers: 25 }),
      /Invalid workforce sizing/,
    );
  });
});

describe('Workforce Batch 3 — Zero-Leak Context Reset & Stale Heartbeat Recovery', () => {
  it('wipes private task context and bumps contextEpoch on release/reassignment', async () => {
    const store = new InMemoryMultiAgentStore();
    const pool = new WorkerPoolManager(store);

    const acq1 = await pool.acquireWorker({
      ownerId: 'owner_iso',
      runId: 'run_A',
      taskId: 'task_A',
      roleId: 'frontend',
    });
    assert.equal(acq1.ok, true);
    if (!acq1.ok) return;

    const epoch1 = acq1.worker.contextEpoch;
    pool.setWorkerPrivateContext(acq1.worker.workerId, {
      contextEpoch: epoch1,
      runId: 'run_A',
      taskId: 'task_A',
      ephemeralNotes: ['private note from Task A', 'token=abc123'],
      temporaryKeys: { tempToken: 'must-be-stripped' },
    });

    const loaded1 = pool.getWorkerPrivateContext(acq1.worker.workerId, epoch1);
    assert.ok(loaded1);
    assert.equal(Object.keys(loaded1.temporaryKeys).length, 0);

    // Reject stale release from wrong epoch
    const staleRel = await pool.releaseWorker({
      ownerId: 'owner_iso',
      workerId: acq1.worker.workerId,
      expectedContextEpoch: epoch1 - 1,
    });
    assert.equal(staleRel.ok, false);
    if (!staleRel.ok) assert.equal(staleRel.code, 'STALE_CONTEXT_EPOCH');

    // Valid release wipes context and increments epoch
    const rel = await pool.releaseWorker({
      ownerId: 'owner_iso',
      workerId: acq1.worker.workerId,
      expectedContextEpoch: epoch1,
      finalStatus: 'completed',
    });
    assert.equal(rel.ok, true);
    if (!rel.ok) return;
    assert.equal(rel.wipedPrivateContext, true);
    assert.equal(rel.worker.presenceState, 'idle');
    assert.equal(rel.worker.contextEpoch, epoch1 + 1);
    assert.equal(pool.getWorkerPrivateContext(acq1.worker.workerId, epoch1), null);
    assert.equal(pool.getWorkerPrivateContext(acq1.worker.workerId, rel.worker.contextEpoch), null);

    // Reassign to Task B -> zero Task A leakage
    const acq2 = await pool.acquireWorker({
      ownerId: 'owner_iso',
      runId: 'run_B',
      taskId: 'task_B',
      roleId: 'backend',
    });
    assert.equal(acq2.ok, true);
    if (!acq2.ok) return;
    assert.ok(acq2.worker.contextEpoch > epoch1);
    assert.equal(pool.getWorkerPrivateContext(acq2.worker.workerId, acq2.worker.contextEpoch), null);
  });

  it('transitions stale workers to recovering/offline and rejects stale heartbeats', async () => {
    const store = new InMemoryMultiAgentStore();
    const pool = new WorkerPoolManager(store);
    const baseMs = Date.parse('2026-12-29T00:00:00.000Z');
    const baseIso = new Date(baseMs).toISOString();

    const acq1 = await pool.acquireWorker({
      ownerId: 'owner_hb',
      runId: 'run_hb',
      taskId: 'task_1',
      roleId: 'code_architecture_review',
      nowIso: baseIso,
    });
    const acq2 = await pool.acquireWorker({
      ownerId: 'owner_hb',
      runId: 'run_hb',
      taskId: 'task_2',
      roleId: 'unit_integration_testing',
      nowIso: new Date(baseMs - 250_000).toISOString(),
    });
    assert.equal(acq1.ok && acq2.ok, true);
    if (!acq1.ok || !acq2.ok) return;

    const reclaim = await pool.reclaimStaleWorkers('owner_hb', {
      staleAfterMs: 90_000,
      offlineAfterMs: 300_000,
      nowMs: baseMs + 120_000,
    });

    assert.equal(reclaim.recovered.length, 1);
    assert.equal(reclaim.recovered[0]!.workerId, acq1.worker.workerId);
    assert.equal(reclaim.recovered[0]!.presenceState, 'recovering');
    assert.equal(reclaim.markedOffline.length, 1);
    assert.equal(reclaim.markedOffline[0]!.workerId, acq2.worker.workerId);
    assert.equal(reclaim.markedOffline[0]!.presenceState, 'offline');
    assert.equal(reclaim.failedAssignments, 2);

    // Late heartbeat carrying old epoch is rejected
    const staleHb = await pool.recordHeartbeat({
      ownerId: 'owner_hb',
      workerId: acq1.worker.workerId,
      expectedContextEpoch: acq1.worker.contextEpoch,
      nowIso: new Date(baseMs + 130_000).toISOString(),
    });
    assert.equal(staleHb.ok, false);
    if (!staleHb.ok) assert.equal(staleHb.code, 'STALE_CONTEXT_EPOCH');
  });

  it('exposes workerPool on MultiAgentOrchestrator and includes workerIsolation header in contextBuilder', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    assert.ok(orchestrator.workerPool instanceof WorkerPoolManager);

    const now = new Date().toISOString();
    const run: RunRecord = {
      id: 'run_ctx',
      ownerId: 'owner_ctx',
      projectId: 'proj_1',
      status: 'EXECUTING',
      userRequest: 'Verify isolation header',
      autonomyLevel: 1,
      agentMode: 'multi',
      modelName: 'test-model',
      preferences: { includeResearch: true, includeIndependentReview: true, runAvailableTests: true },
      budget: DEFAULT_RUN_BUDGET,
      timing: createEmptyRunTimingSummary('run_ctx'),
      finalSummary: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastCheckpointId: null,
    };
    const task: TaskRecord = {
      taskId: 'task_ctx',
      runId: 'run_ctx',
      projectId: 'proj_1',
      title: 'Check header',
      objective: 'Verify worker isolation context header',
      assignedAgent: 'developer',
      priority: 'normal',
      dependsOn: [],
      status: 'RUNNING',
      inputEvidenceIds: [],
      outputEvidenceIds: [],
      createdAt: now,
      updatedAt: now,
      attemptCount: 1,
      maxAttempts: 2,
      timeoutAt: null,
      requiresApproval: false,
      readOnly: true,
      timing: createEmptyTaskTiming(now),
    };
    const built = buildAgentTurnContext({
      agentId: 'developer',
      run,
      task,
      evidenceRecords: [],
      inboxMessages: [],
      workerIsolation: {
        workerId: 'wrk_owner_float_1',
        department: 'developer',
        roleId: 'backend',
        contextEpoch: 4,
      },
    });
    assert.match(built.contextText, /Worker Slot: wrk_owner_float_1 \(developer\/backend, contextEpoch=4\)/);
  });
});
