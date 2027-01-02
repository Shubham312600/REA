import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApprovalService } from '../features/ai/multiAgent/approvalService.ts';
import { DEFAULT_RUN_BUDGET, aggregateRunTiming } from '../features/ai/multiAgent/index.ts';
import { EvidenceStore } from '../../server/multiAgent/evidenceStore.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { CentralToolBroker } from '../../server/multiAgent/toolBroker.ts';

describe('Per-attempt tool budget reset on retry (v2.2.21)', () => {
  it('allows a retried task to use a fresh per-task tool budget while still enforcing limits within the attempt', async () => {
    const store = new InMemoryMultiAgentStore();
    const t0 = '2027-01-02T03:00:00.000Z';
    const t1 = '2027-01-02T03:05:00.000Z';
    await store.createRun({
      id: 'run_budget_retry',
      ownerId: 'owner_1',
      projectId: 'proj_1',
      status: 'EXECUTING',
      userRequest: 'Compile APK',
      autonomyLevel: 2,
      agentMode: 'single',
      modelName: 'gemini-3.5-flash-lite',
      preferences: {
        includeResearch: false,
        includeIndependentReview: false,
        runAvailableTests: false,
      },
      budget: {
        ...DEFAULT_RUN_BUDGET,
        maxToolCallsPerTask: 2,
        maxToolCallsPerRun: 10,
      },
      timing: aggregateRunTiming('run_budget_retry', t0, null, [], t0),
      finalSummary: null,
      createdAt: t0,
      updatedAt: t0,
      completedAt: null,
      lastCheckpointId: null,
    });
    await store.upsertTasks([
      {
        taskId: 'task_dev_compile',
        runId: 'run_budget_retry',
        projectId: 'proj_1',
        title: 'Compile APK',
        objective: 'Compile via native tools',
        assignedAgent: 'lead',
        priority: 'normal',
        dependsOn: [],
        status: 'RUNNING',
        inputEvidenceIds: [],
        outputEvidenceIds: [],
        createdAt: t0,
        updatedAt: t0,
        attemptCount: 1,
        maxAttempts: 5,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: true,
        timing: {
          createdAt: t0,
          queuedAt: t0,
          startedAt: t0,
          completedAt: null,
          queueWaitMs: 0,
          activeDurationMs: 0,
          pausedDurationMs: 0,
          totalElapsedMs: 0,
          attemptCount: 1,
          lastHeartbeatAt: t0,
        },
      },
    ]);

    const broker = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());
    const r1 = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_budget_retry',
      taskId: 'task_dev_compile',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2027-01-02T03:00:10.000Z',
    });
    const r2 = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_budget_retry',
      taskId: 'task_dev_compile',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2027-01-02T03:00:20.000Z',
    });
    assert.equal(r1.status, 'PENDING_CLIENT_EXECUTION');
    assert.equal(r2.status, 'PENDING_CLIENT_EXECUTION');

    // Attempt 1 is now exhausted (2/2)
    const blocked = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_budget_retry',
      taskId: 'task_dev_compile',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2027-01-02T03:00:30.000Z',
    });
    assert.equal(blocked.status, 'DENIED');
    if (blocked.status === 'DENIED') {
      assert.equal(blocked.code, 'TASK_TOOL_BUDGET_EXCEEDED');
    }

    // Retry resets queuedAt to t1 and advances attemptCount to 2
    await store.updateTask('run_budget_retry', 'task_dev_compile', {
      attemptCount: 2,
      timing: {
        createdAt: t0,
        queuedAt: t1,
        startedAt: t1,
        completedAt: null,
        queueWaitMs: 0,
        activeDurationMs: 0,
        pausedDurationMs: 0,
        totalElapsedMs: 0,
        attemptCount: 2,
        lastHeartbeatAt: t1,
      },
      updatedAt: t1,
    });

    // Attempt 2 gets a fresh budget (0/2 -> 1/2 -> 2/2 -> blocked at 3rd)
    const a2r1 = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_budget_retry',
      taskId: 'task_dev_compile',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2027-01-02T03:05:10.000Z',
    });
    const a2r2 = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_budget_retry',
      taskId: 'task_dev_compile',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2027-01-02T03:05:20.000Z',
    });
    assert.equal(a2r1.status, 'PENDING_CLIENT_EXECUTION');
    assert.equal(a2r2.status, 'PENDING_CLIENT_EXECUTION');

    const a2Blocked = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_budget_retry',
      taskId: 'task_dev_compile',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2027-01-02T03:05:30.000Z',
    });
    assert.equal(a2Blocked.status, 'DENIED');
    assert.ok(DEFAULT_RUN_BUDGET.maxToolCallsPerTask >= 60);
    assert.ok(DEFAULT_RUN_BUDGET.maxToolCallsPerRun >= 300);
  });
});
