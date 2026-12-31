import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DurableJobWorker,
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  type AgentTurnInvoker,
} from '../../server/multiAgent/index.ts';

function createDeterministicInvoker(
  overrides?: Partial<Record<string, () => ReturnType<AgentTurnInvoker>>>,
): AgentTurnInvoker {
  return async ({ agentId }) => {
    const custom = overrides?.[agentId];
    if (custom) return custom();
    const text =
      agentId === 'reviewer'
        ? JSON.stringify({
            decision: 'APPROVE',
            summary: 'Verified independently.',
            findings: [],
            checksPerformed: ['Read manifest'],
            checksNotPerformed: [],
          })
        : agentId === 'testing'
          ? JSON.stringify({
              status: 'PASSED',
              tests: [{ name: 'Static diagnostics', status: 'PASSED', evidence: '0 errors' }],
              regressions: [],
              remainingRisks: [],
            })
          : `${agentId} completed analysis with evidence.`;
    return {
      ok: true,
      agentId,
      model: 'gemini-3.5-flash-lite',
      credentialSource: 'shared_fallback',
      text,
      steps: [],
      durationMs: 15,
      allowedToolsSent: [],
    };
  };
}

describe('Workforce Live Integration Batch 3: Orchestrator & Durable Worker', () => {
  it('keeps zero Workforce V2 side effects when REA_FF_WORKFORCE_V2 is explicitly disabled', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      env: { REA_FF_WORKFORCE_V2: 'false' },
      agentInvoker: createDeterministicInvoker(),
    });

    const created = await orch.createRun({
      ownerId: 'owner_off',
      request: {
        input: 'Fix exported activity issue, check Android 14 compatibility, review and verify with tests',
        projectId: 'proj_off',
        autonomyLevel: 2,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    await orch.evidenceStore.record({
      runId: created.run.id,
      taskId: null,
      agentId: 'reviewer',
      evidenceType: 'ARTIFACT_READ',
      sourceTool: 'read_working_copy_file',
      sourceReference: 'AndroidManifest.xml',
      summary: 'Direct read before approval.',
      payload: { path: 'AndroidManifest.xml' },
      confidence: 'HIGH',
    });

    const executed = await orch.executeRun({ ownerId: 'owner_off', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;
    assert.equal(executed.snapshot.run.status, 'COMPLETED');

    assert.equal((await store.listWorkforceTasks({ ownerId: 'owner_off' })).length, 0);
    assert.equal((await store.listWorkforceOutboxEvents({ ownerId: 'owner_off' })).length, 0);
    assert.equal((await store.listLayeredMemories({ ownerId: 'owner_off' })).length, 0);
    assert.equal((await store.listPresenceHeartbeats({ ownerId: 'owner_off' })).length, 0);
    assert.equal((await store.listWarRoomAlerts({ ownerId: 'owner_off' })).length, 0);
  });

  it('mirrors run tasks, emits outbox events, records heartbeats & layered memory, and hydrates on restart when REA_FF_WORKFORCE_V2=true', async () => {
    const store = new InMemoryMultiAgentStore();
    const env = { REA_FF_WORKFORCE_V2: 'true' };
    const orch1 = new MultiAgentOrchestrator({
      store,
      env,
      workerId: 'orch_node_1',
      agentInvoker: createDeterministicInvoker(),
    });

    const created = await orch1.createRun({
      ownerId: 'owner_on',
      request: {
        input: 'Fix exported activity issue, check Android 14 compatibility, review and verify with tests',
        projectId: 'proj_on',
        autonomyLevel: 2,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    await orch1.evidenceStore.record({
      runId: created.run.id,
      taskId: null,
      agentId: 'reviewer',
      evidenceType: 'ARTIFACT_READ',
      sourceTool: 'read_working_copy_file',
      sourceReference: 'AndroidManifest.xml',
      summary: 'Direct read before approval.',
      payload: { path: 'AndroidManifest.xml' },
      confidence: 'HIGH',
    });

    const executed = await orch1.executeRun({ ownerId: 'owner_on', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;
    assert.equal(executed.snapshot.run.status, 'COMPLETED');

    const persistedTasks = await store.listWorkforceTasks({ ownerId: 'owner_on' });
    assert.equal(persistedTasks.length, executed.snapshot.tasks.length);
    assert.ok(persistedTasks.every((t) => t.taskId.startsWith(`${created.run.id}:`)));
    assert.ok(persistedTasks.every((t) => t.status === 'COMPLETED'));

    const outbox = await store.listWorkforceOutboxEvents({ ownerId: 'owner_on' });
    const eventTypes = new Set(outbox.map((e) => e.eventType));
    assert.ok(eventTypes.has('RUN_PLAN_VALIDATED'));
    assert.ok(eventTypes.has('RUN_FINALIZED'));
    assert.ok(outbox.some((e) => e.eventType.startsWith('RUN_STATUS_')));

    const memories = await store.listLayeredMemories({ ownerId: 'owner_on', projectId: 'proj_on' });
    const summaryMem = memories.find((m) => m.key === `run:${created.run.id}:summary`);
    assert.ok(summaryMem);
    assert.equal(summaryMem.memoryClass, 'task');

    const heartbeats = await store.listPresenceHeartbeats({ ownerId: 'owner_on', projectId: 'proj_on' });
    const states = new Set(heartbeats.map((h) => h.presenceState));
    assert.ok(states.has('busy'));
    assert.ok(states.has('idle'));

    // Restart simulation: hydrate into a brand new orchestrator instance
    const orch2 = new MultiAgentOrchestrator({
      store,
      env,
      workerId: 'orch_node_2',
      agentInvoker: createDeterministicInvoker(),
    });
    const hydrated = await orch2.hydrateWorkforceState('owner_on');
    assert.equal(hydrated.tasks, persistedTasks.length);
    assert.ok(hydrated.outboxEvents >= outbox.length);
    assert.ok(hydrated.layeredMemories >= 1);
  });

  it('records deduplicated alerts on task failure and cancels mirrored tasks + releases active leases on cancelRun', async () => {
    const store = new InMemoryMultiAgentStore();
    const env = {
      REA_FF_WORKFORCE_V2: 'true',
      REA_FF_ISOLATED_WORKSPACES: 'true',
    };
    const orch = new MultiAgentOrchestrator({
      store,
      env,
      agentInvoker: createDeterministicInvoker({
        developer: async () => ({
          ok: false,
          agentId: 'developer',
          model: 'gemini-3.5-flash-lite',
          error: 'Simulated developer failure',
          retryable: false,
          durationMs: 10,
          allowedToolsSent: [],
          steps: [],
        }),
      }),
    });

    // 1. Failure alert test
    const failRun = await orch.createRun({
      ownerId: 'owner_fail',
      request: {
        input: 'Refactor parser and add unit tests',
        projectId: 'proj_fail',
        autonomyLevel: 2,
        agentMode: 'multi',
      },
    });
    assert.equal(failRun.ok, true);
    if (!failRun.ok) return;

    const failExec = await orch.executeRun({ ownerId: 'owner_fail', runId: failRun.run.id });
    assert.equal(failExec.ok, true);
    const failAlerts = await store.listWarRoomAlerts({ ownerId: 'owner_fail', projectId: 'proj_fail' });
    assert.ok(failAlerts.some((a) => a.dedupKey.startsWith(`task-failed:${failRun.run.id}:`)));
    assert.ok(failAlerts.some((a) => a.category === 'tool_failure'));

    // 2. Cancel + lease release test
    const cancelRun = await orch.createRun({
      ownerId: 'owner_cancel',
      request: {
        input: 'Inspect manifest and permissions',
        projectId: 'proj_cancel',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(cancelRun.ok, true);
    if (!cancelRun.ok) return;

    const nowIso = new Date().toISOString();
    const wfTaskId = `${cancelRun.run.id}:t_1`;
    await store.upsertTasks([
      {
        runId: cancelRun.run.id,
        taskId: 't_1',
        title: 'Inspect manifest',
        objective: 'Check permissions',
        assignedAgent: 'lead',
        dependsOn: [],
        requiredTools: [],
        approvalRequired: false,
        priority: 1,
        status: 'READY',
        retryCount: 0,
        maxRetries: 1,
        reviewCycle: 0,
        assignedWorkerId: null,
        leaseExpiresAt: null,
        lastError: null,
        resultSummary: null,
        timing: {
          startedAt: null,
          completedAt: null,
          activeDurationMs: 0,
          pausedDurationMs: 0,
          totalDurationMs: 0,
          lastPausedAt: null,
          attemptCount: 0,
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ]);
    orch.allocator.registerTaskTree(
      'owner_cancel',
      [
        {
          taskId: wfTaskId,
          ownerId: 'owner_cancel',
          runId: cancelRun.run.id,
          roleId: 'integration',
          title: 'Inspect manifest',
          objective: 'Check permissions',
          priority: 1,
          dependsOn: [],
        },
      ],
      nowIso,
    );
    const leaseRes = orch.leases.acquireLease({
      ownerId: 'owner_cancel',
      projectId: 'proj_cancel',
      workerId: 'worker_cancel_1',
      taskId: wfTaskId,
      resourcePath: 'AndroidManifest.xml',
      baseRevision: 'rev-1',
      ttlMs: 30_000,
    });
    assert.equal(leaseRes.ok, true);

    const cancelled = await orch.cancelRun({ ownerId: 'owner_cancel', runId: cancelRun.run.id });
    assert.equal(cancelled.ok, true);
    await orch.flushWorkforceState();

    const mirrored = (await store.listWorkforceTasks({ ownerId: 'owner_cancel' })).find(
      (t) => t.taskId === wfTaskId,
    );
    assert.equal(mirrored?.status, 'CANCELLED');

    const activeLeases = (
      await store.listWorkerFileLeases({ ownerId: 'owner_cancel', projectId: 'proj_cancel' })
    ).filter((l) => l.status === 'active');
    assert.equal(activeLeases.length, 0);

    const cancelEvents = await store.listWorkforceOutboxEvents({ ownerId: 'owner_cancel' });
    assert.ok(cancelEvents.some((e) => e.eventType === 'RUN_CANCELLED'));
  });

  it('reconciles expired leases with alerts/events in runMaintenance and dead-letters non-retryable jobs with critical alert', async () => {
    const store = new InMemoryMultiAgentStore();
    const env = {
      REA_FF_WORKFORCE_V2: 'true',
      REA_FF_ISOLATED_WORKSPACES: 'true',
    };
    const orch = new MultiAgentOrchestrator({
      store,
      env,
      agentInvoker: createDeterministicInvoker(),
    });
    const worker = new DurableJobWorker(orch, {
      workerId: 'worker_maint_1',
      pollIntervalMs: 500,
      leaseDurationMs: 10_000,
    });

    // Enqueue and execute a run so the worker tracks (ownerId -> projectId)
    const runRes = await orch.createRun({
      ownerId: 'owner_worker',
      request: {
        input: 'Quick manifest summary',
        projectId: 'proj_worker',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(runRes.ok, true);
    if (!runRes.ok) return;

    await worker.enqueueRunJob({
      runId: runRes.run.id,
      ownerId: 'owner_worker',
      workspaceId: 'proj_worker',
      jobType: 'execute_run',
      wakeNow: false,
    });
    assert.equal(await worker.tick(), 1);
    await worker.waitForIdle();

    // Acquire a short-TTL lease and expire it via deterministic future timestamp
    const t0 = Date.parse('2026-12-29T10:00:00.000Z');
    const lease = orch.leases.acquireLease({
      ownerId: 'owner_worker',
      projectId: 'proj_worker',
      workerId: 'worker_maint_1',
      taskId: `${runRes.run.id}:t_lease`,
      resourcePath: 'src/MainActivity.java',
      baseRevision: 'rev-1',
      ttlMs: 1_000,
      nowMs: t0,
    });
    assert.equal(lease.ok, true);
    if (!lease.ok) return;

    const futureIso = new Date(t0 + 60_000).toISOString();
    const maint = await worker.runMaintenance(futureIso);
    assert.equal(maint.expiredLeases, 1);

    const persistedLeases = await store.listWorkerFileLeases({
      ownerId: 'owner_worker',
      projectId: 'proj_worker',
    });
    const expiredLease = persistedLeases.find((l) => l.leaseId === lease.lease.leaseId);
    assert.equal(expiredLease?.status, 'expired');

    const alertsAfterMaint = await store.listWarRoomAlerts({
      ownerId: 'owner_worker',
      projectId: 'proj_worker',
    });
    assert.ok(
      alertsAfterMaint.some(
        (a) => a.category === 'lease_expiry' && a.sourceId === lease.lease.leaseId,
      ),
    );

    const outboxAfterMaint = await store.listWorkforceOutboxEvents({ ownerId: 'owner_worker' });
    assert.ok(outboxAfterMaint.some((e) => e.eventType === 'LEASE_EXPIRED'));

    const workerHeartbeats = (
      await store.listPresenceHeartbeats({ ownerId: 'owner_worker', projectId: 'proj_worker' })
    ).filter((h) => h.nodeType === 'worker' && h.workerId === 'worker_maint_1');
    assert.ok(workerHeartbeats.length >= 1);

    // Dead-letter test: job pointing at missing run fails non-retryably -> dead_letter + critical worker_crash alert
    const missingJob = await worker.enqueueRunJob({
      runId: 'run_does_not_exist',
      ownerId: 'owner_worker',
      workspaceId: 'proj_worker',
      jobType: 'execute_run',
      maxAttempts: 1,
      wakeNow: false,
    });
    assert.equal(await worker.tick(), 1);
    await worker.waitForIdle();

    const finalMissingJob = await store.getJob(missingJob.id);
    assert.equal(finalMissingJob?.status, 'dead_letter');

    const alertsAfterDL = await store.listWarRoomAlerts({
      ownerId: 'owner_worker',
      projectId: 'proj_worker',
    });
    assert.ok(
      alertsAfterDL.some(
        (a) =>
          a.category === 'worker_crash' &&
          a.severity === 'critical' &&
          a.sourceId === missingJob.id,
      ),
    );
    const outboxAfterDL = await store.listWorkforceOutboxEvents({ ownerId: 'owner_worker' });
    assert.ok(outboxAfterDL.some((e) => e.eventType === 'JOB_DEAD_LETTERED'));
  });
});
