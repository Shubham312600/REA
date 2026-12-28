import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DurableJobWorker,
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  classifyJobError,
  computeRetryBackoffMs,
} from '../../server/multiAgent/index.ts';

function createMockInvoker(text: string) {
  return async () => ({
    ok: true as const,
    text,
    steps: [],
    durationMs: 5,
    credentialSource: 'role_key' as const,
  });
}

describe('Batch 3: Durable Background Worker, Leases & Recovery', () => {
  it('classifies transient vs permanent errors and computes bounded jittered backoff', () => {
    const quota = classifyJobError(new Error('429 RESOURCE_EXHAUSTED Retry-After: 12'));
    assert.equal(quota.retryable, true);
    assert.equal(quota.retryAfterMs, 12_000);

    const outage = classifyJobError(new Error('503 Service Unavailable ECONNRESET'));
    assert.equal(outage.retryable, true);

    const auth = classifyJobError(new Error('403 PERMISSION_DENIED API_KEY_INVALID'));
    assert.equal(auth.retryable, false);

    const b1 = computeRetryBackoffMs({ attemptCount: 1, baseMs: 1000, maxMs: 30_000, randomFn: () => 0 });
    const b2 = computeRetryBackoffMs({ attemptCount: 2, baseMs: 1000, maxMs: 30_000, randomFn: () => 1 });
    assert.equal(b1, 500);
    assert.equal(b2, 2000);

    const bQuota = computeRetryBackoffMs({
      attemptCount: 1,
      baseMs: 1000,
      maxMs: 30_000,
      retryAfterMs: 12_000,
      randomFn: () => 0.5,
    });
    assert.equal(bQuota, 12_000);
  });

  it('enqueues idempotently and executes jobs through completion without double-claiming', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      agentInvoker: createMockInvoker('{"summary":"Verified cleanly."}'),
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Summarize manifest permissions',
        projectId: 'proj_1',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const workerA = new DurableJobWorker(orch, { workerId: 'worker_a', pollIntervalMs: 500 });
    const workerB = new DurableJobWorker(orch, { workerId: 'worker_b', pollIntervalMs: 500 });

    const job1 = await workerA.enqueueRunJob({
      runId: created.run.id,
      ownerId: 'owner_1',
      workspaceId: 'proj_1',
      jobType: 'execute_run',
      idempotencyKey: `run:${created.run.id}:exec`,
      wakeNow: false,
    });
    const jobDup = await workerB.enqueueRunJob({
      runId: created.run.id,
      ownerId: 'owner_1',
      workspaceId: 'proj_1',
      jobType: 'execute_run',
      idempotencyKey: `run:${created.run.id}:exec`,
      wakeNow: false,
    });
    assert.equal(jobDup.id, job1.id);

    // Concurrent claim attempt: strictly ONE worker gets the lease
    const [claimedA, claimedB] = await Promise.all([
      workerA.tick(),
      workerB.tick(),
    ]);
    assert.equal(claimedA + claimedB, 1);

    await Promise.all([workerA.waitForIdle(), workerB.waitForIdle()]);

    const finalJob = await store.getJob(job1.id);
    assert.equal(finalJob?.status, 'completed');
    assert.equal(finalJob?.leaseOwner, null);
    assert.equal(finalJob?.attemptCount, 1);
  });

  it('recovers an expired crashed-worker lease from checkpoint and dead-letters after maxAttempts', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      agentInvoker: createMockInvoker('{"summary":"Recovered after crash."}'),
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Inspect APK after worker crash',
        projectId: 'proj_1',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    // Seed a crashed worker lease that already expired
    await store.enqueueJob({
      id: 'job_crashed_1',
      runId: created.run.id,
      ownerId: 'owner_1',
      workspaceId: 'proj_1',
      jobType: 'execute_run',
      status: 'running',
      currentAgent: 'lead',
      currentStep: 'Crashed mid-task',
      attemptCount: 1,
      maxAttempts: 3,
      nextAttemptAt: '2026-12-28T00:00:00.000Z',
      leaseOwner: 'dead_worker_1',
      leaseExpiresAt: '2026-12-28T00:01:00.000Z',
      heartbeatAt: '2026-12-28T00:00:30.000Z',
      checkpointId: null,
      cancelRequested: false,
      idempotencyKey: null,
      lastError: null,
      result: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:30.000Z',
      completedAt: null,
    });

    // Also seed an exhausted crashed job that must dead-letter
    await store.enqueueJob({
      id: 'job_exhausted_1',
      runId: created.run.id,
      ownerId: 'owner_1',
      workspaceId: 'proj_1',
      jobType: 'execute_run',
      status: 'running',
      currentAgent: 'developer',
      currentStep: 'Exhausted retries',
      attemptCount: 3,
      maxAttempts: 3,
      nextAttemptAt: '2026-12-28T00:00:00.000Z',
      leaseOwner: 'dead_worker_2',
      leaseExpiresAt: '2026-12-28T00:01:00.000Z',
      heartbeatAt: '2026-12-28T00:00:30.000Z',
      checkpointId: null,
      cancelRequested: false,
      idempotencyKey: null,
      lastError: null,
      result: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:30.000Z',
      completedAt: null,
    });

    const recovery = await store.recoverExpiredJobs('2026-12-28T01:00:00.000Z');
    assert.equal(recovery.requeued, 1);
    assert.equal(recovery.deadLettered, 1);
    assert.equal((await store.getJob('job_exhausted_1'))?.status, 'dead_letter');
    assert.equal((await store.getJob('job_crashed_1'))?.status, 'queued');

    const worker2 = new DurableJobWorker(orch, { workerId: 'worker_recovery', pollIntervalMs: 500 });
    const claimed = await worker2.tick();
    assert.equal(claimed, 1);
    await worker2.waitForIdle();

    const completed = await store.getJob('job_crashed_1');
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.attemptCount, 2);
  });

  it('transitions quota-paused jobs to retry_wait and releases leases cleanly', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      agentInvoker: async () => ({
        ok: false as const,
        code: 'RESOURCE_EXHAUSTED',
        message: 'Quota reached',
        retryable: true,
        retryAfterSeconds: 30,
      }),
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Analyze APK with quota hit',
        projectId: 'proj_1',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const worker = new DurableJobWorker(orch, { workerId: 'worker_quota', pollIntervalMs: 500 });
    const job = await worker.enqueueRunJob({
      runId: created.run.id,
      ownerId: 'owner_1',
      workspaceId: 'proj_1',
      jobType: 'execute_run',
      wakeNow: false,
    });
    await worker.tick();
    await worker.waitForIdle();

    const pausedJob = await store.getJob(job.id);
    assert.equal(pausedJob?.status, 'retry_wait');
    assert.equal(pausedJob?.leaseOwner, null);
    assert.ok(pausedJob?.nextAttemptAt);
  });

  it('cancels queued jobs cleanly and prevents execution', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      agentInvoker: createMockInvoker('{"summary":"Should not run."}'),
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Cancel before execution',
        projectId: 'proj_1',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const worker = new DurableJobWorker(orch, { workerId: 'worker_cancel', pollIntervalMs: 500 });
    const job = await worker.enqueueRunJob({
      runId: created.run.id,
      ownerId: 'owner_1',
      workspaceId: 'proj_1',
      jobType: 'execute_run',
      wakeNow: false,
    });
    const cancelledCount = await worker.cancelRunJobs(created.run.id);
    assert.equal(cancelledCount, 1);
    assert.equal((await store.getJob(job.id))?.status, 'cancelled');

    const claimed = await worker.tick();
    assert.equal(claimed, 0);
  });

  it('ships idempotent SQL migration 004 for ai_jobs with cascade FK and unique idempotency index', () => {
    const sqlPath = resolve(
      process.cwd(),
      'server/multiAgent/store/migrations/004_worker_jobs_and_leases.sql',
    );
    const sql = readFileSync(sqlPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS ai_jobs/i);
    assert.match(sql, /ON DELETE CASCADE/i);
    assert.match(sql, /lease_owner/i);
    assert.match(sql, /lease_expires_at/i);
    assert.match(sql, /heartbeat_at/i);
    assert.match(sql, /cancel_requested/i);
    assert.match(sql, /UNIQUE INDEX IF NOT EXISTS uq_ai_jobs_idempotency/i);
  });
});
