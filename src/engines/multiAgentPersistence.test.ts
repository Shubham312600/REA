import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_RUN_BUDGET,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import {
  InMemoryMultiAgentStore,
  createMultiAgentStore,
} from '../../server/multiAgent/store/index.ts';

function makeRun(id: string, ownerId: string, status: RunRecord['status'] = 'EXECUTING'): RunRecord {
  const now = '2026-12-27T10:00:00.000Z';
  return {
    id,
    ownerId,
    projectId: 'proj_1',
    status,
    userRequest: 'Analyze APK with apiKey=AIzaSySecretKeyValue123456789',
    autonomyLevel: 1,
    agentMode: 'multi',
    modelName: 'gemini-3.5-flash-lite',
    preferences: {
      includeResearch: true,
      includeIndependentReview: true,
      runAvailableTests: true,
    },
    budget: { ...DEFAULT_RUN_BUDGET },
    timing: createEmptyRunTimingSummary(id),
    finalSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    lastCheckpointId: null,
  };
}

function makeTask(runId: string, taskId: string): TaskRecord {
  const now = '2026-12-27T10:00:00.000Z';
  return {
    taskId,
    runId,
    projectId: 'proj_1',
    title: taskId,
    objective: 'Inspect manifest',
    assignedAgent: 'developer',
    priority: 'normal',
    dependsOn: [],
    status: 'READY',
    inputEvidenceIds: [],
    outputEvidenceIds: [],
    createdAt: now,
    updatedAt: now,
    attemptCount: 0,
    maxAttempts: 2,
    timeoutAt: null,
    requiresApproval: false,
    readOnly: true,
    timing: createEmptyTaskTiming(now),
  };
}

describe('Multi-Agent Batch 5: Persistence Layer & PostgreSQL Schema', () => {
  it('clearly reports non-durable memory mode and redacts secrets before storage', async () => {
    const store = createMultiAgentStore({});
    const info = store.getInfo();
    assert.equal(info.mode, 'memory');
    assert.equal(info.durable, false);

    const saved = await store.createRun(makeRun('run_1', 'user_a'));
    assert.ok(!saved.userRequest.includes('AIzaSySecretKeyValue123456789'));

    const ev = await store.appendEvidence({
      id: 'ev_1',
      runId: 'run_1',
      taskId: 't1',
      agentId: 'developer',
      evidenceType: 'TOOL_OUTPUT',
      sourceTool: 'search_code',
      sourceReference: 'res/values/strings.xml',
      contentHash: 'abc123',
      summary: 'Found token=ghp_123456789012345678901234',
      redactedPayload: { password: 'plain_password', safe: 'ok' },
      createdAt: '2026-12-27T10:00:00.000Z',
    });
    assert.ok(!ev.summary.includes('ghp_123456789012345678901234'));
    assert.equal((ev.redactedPayload as Record<string, unknown>).password, '[REDACTED]');
    assert.equal((ev.redactedPayload as Record<string, unknown>).safe, 'ok');
  });

  it('enforces owner isolation and cascading delete across all 7 entities', async () => {
    const store = new InMemoryMultiAgentStore();
    await store.createRun(makeRun('run_a', 'user_a'));
    await store.createRun(makeRun('run_b', 'user_b'));

    assert.equal(await store.getRun('run_a', 'user_b'), null);
    assert.equal((await store.listRuns('user_a')).length, 1);

    await store.upsertTasks([makeTask('run_a', 't1')]);
    await store.appendMessage({
      messageId: 'm1',
      runId: 'run_a',
      taskId: 't1',
      fromAgent: 'lead',
      toAgent: 'developer',
      messageType: 'TASK_ASSIGNED',
      createdAt: '2026-12-27T10:00:00.000Z',
      payload: { note: 'go' },
    });
    await store.upsertApproval({
      id: 'ap1',
      runId: 'run_a',
      taskId: 't1',
      actionType: 'GIT_WRITE',
      actionSummary: 'Push',
      requestedByAgent: 'developer',
      status: 'PENDING',
      approvedByUser: null,
      createdAt: '2026-12-27T10:00:00.000Z',
      decidedAt: null,
    });
    await store.appendEvent({
      id: 'evt_1',
      runId: 'run_a',
      taskId: 't1',
      agentId: 'lead',
      eventType: 'RUN_STARTED',
      safePayload: {},
      createdAt: '2026-12-27T10:00:00.000Z',
    });
    await store.saveCheckpoint({
      id: 'cp_1',
      runId: 'run_a',
      checkpointNumber: 1,
      state: { step: 1 },
      createdAt: '2026-12-27T10:00:00.000Z',
    });

    // Wrong owner cannot delete
    assert.equal(await store.deleteRun('run_a', 'user_b'), false);
    assert.equal(await store.deleteRun('run_a', 'user_a'), true);

    assert.equal((await store.listTasks('run_a')).length, 0);
    assert.equal((await store.listMessages('run_a')).length, 0);
    assert.equal((await store.listApprovals('run_a')).length, 0);
    assert.equal((await store.listEvents('run_a')).length, 0);
    assert.equal(await store.getLatestCheckpoint('run_a'), null);
  });

  it('supports cursor-based event polling, checkpoint ordering, resumable lookup, and safe pruning', async () => {
    const store = new InMemoryMultiAgentStore({ maxRunsPerOwner: 5 });
    await store.createRun(makeRun('run_active', 'user_a', 'PAUSED'));
    for (let i = 1; i <= 6; i++) {
      await store.createRun({
        ...makeRun(`run_done_${i}`, 'user_a', 'COMPLETED'),
        updatedAt: new Date(Date.parse('2026-12-27T01:00:00.000Z') + i * 60_000).toISOString(),
      });
    }

    const resumable = await store.listResumableRuns();
    assert.deepEqual(resumable.map((r) => r.id), ['run_active']);
    assert.equal((await store.listRuns('user_a')).length, 5);

    await store.appendEvent({ id: 'e1', runId: 'run_active', taskId: null, agentId: 'lead', eventType: 'A', safePayload: {}, createdAt: '2026-12-27T10:00:00.000Z' });
    await store.appendEvent({ id: 'e2', runId: 'run_active', taskId: null, agentId: 'lead', eventType: 'B', safePayload: {}, createdAt: '2026-12-27T10:00:01.000Z' });
    await store.appendEvent({ id: 'e3', runId: 'run_active', taskId: null, agentId: 'lead', eventType: 'C', safePayload: {}, createdAt: '2026-12-27T10:00:02.000Z' });

    const sinceE1 = await store.listEvents('run_active', 'e1');
    assert.deepEqual(sinceE1.map((e) => e.id), ['e2', 'e3']);

    await store.saveCheckpoint({ id: 'cp_2', runId: 'run_active', checkpointNumber: 2, state: { n: 2 }, createdAt: '2026-12-27T10:00:02.000Z' });
    await store.saveCheckpoint({ id: 'cp_1', runId: 'run_active', checkpointNumber: 1, state: { n: 1 }, createdAt: '2026-12-27T10:00:01.000Z' });
    assert.equal((await store.getLatestCheckpoint('run_active'))?.id, 'cp_2');
  });

  it('ships an idempotent PostgreSQL migration with all 7 tables, cascades, leases, and timing JSON', () => {
    const sql = readFileSync('server/multiAgent/store/migrations/001_multi_agent.sql', 'utf8');
    for (const table of [
      'ai_runs',
      'ai_tasks',
      'ai_messages',
      'ai_evidence',
      'ai_approvals',
      'ai_agent_events',
      'ai_checkpoints',
    ]) {
      assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
    }
    assert.match(sql, /ON DELETE CASCADE/);
    assert.match(sql, /timing_json/);
    assert.match(sql, /lease_expires_at/);
    assert.match(sql, /arguments_digest/);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS/);
  });
});
