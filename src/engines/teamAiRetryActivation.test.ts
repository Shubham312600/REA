import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { transitionRunStatus } from '../features/ai/multiAgent/stateMachine.ts';
import { createEmptyTaskTiming } from '../features/ai/multiAgent/agentRegistry.ts';
import type { TaskRecord } from '../features/ai/multiAgent/types.ts';

describe('Team AI instant retry activation', () => {
  it('allows PARTIAL and FAILED runs to reopen to EXECUTING while keeping COMPLETED and CANCELLED terminal', () => {
    assert.equal(transitionRunStatus('PARTIAL', 'EXECUTING', 'orchestrator').ok, true);
    assert.equal(transitionRunStatus('FAILED', 'EXECUTING', 'orchestrator').ok, true);
    assert.equal(transitionRunStatus('COMPLETED', 'EXECUTING', 'orchestrator').ok, false);
    assert.equal(transitionRunStatus('CANCELLED', 'EXECUTING', 'orchestrator').ok, false);
  });

  it('reopens a PARTIAL run on retryTask, clears completedAt/lastError, allows >5 manual retries, and executes immediately', async () => {
    const store = new InMemoryMultiAgentStore();
    let providerCalls = 0;
    const orchestrator = new MultiAgentOrchestrator({
      store,
      agentInvoker: async ({ agentId }) => {
        providerCalls += 1;
        return {
          ok: true as const,
          agentId,
          model: 'mock-model',
          credentialSource: 'shared_fallback' as const,
          text: 'Compiled, aligned, signed, and verified successfully.',
          durationMs: 5,
          allowedToolsSent: [],
          steps: [],
        };
      },
    });

    const created = await orchestrator.createRun({
      ownerId: 'owner-1',
      request: {
        input: 'Compile the APK',
        projectId: 'proj-1',
        autonomyLevel: 2,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const runId = created.run.id;
    const nowIso = new Date().toISOString();
    // Simulate a finished PARTIAL run with a FAILED task that already hit maxAttempts=5.
    await store.updateRun(runId, {
      status: 'PARTIAL',
      completedAt: nowIso,
      updatedAt: nowIso,
    });
    const failedTask: TaskRecord = {
      taskId: 'task_dev_compile',
      runId,
      projectId: 'proj-1',
      title: 'Compile, Align, Sign & Verify APK',
      objective: 'Build the APK via Codespace',
      assignedAgent: 'developer',
      priority: 1,
      dependsOn: [],
      status: 'FAILED',
      inputEvidenceIds: [],
      outputEvidenceIds: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      attemptCount: 5,
      maxAttempts: 5,
      timeoutAt: null,
      requiresApproval: false,
      readOnly: true,
      lastError: 'Command failed: apktool b',
      timing: {
        ...createEmptyTaskTiming(nowIso),
        attemptCount: 5,
        completedAt: nowIso,
      },
    };
    await store.upsertTasks([failedTask]);

    const retried = await orchestrator.retryTask({
      ownerId: 'owner-1',
      runId,
      taskId: 'task_dev_compile',
      nowIso,
    });
    assert.equal(retried.ok, true);
    if (!retried.ok) return;
    assert.equal(retried.task.status, 'READY');
    assert.equal(retried.task.maxAttempts, 6);
    assert.equal(retried.task.lastError, undefined);
    assert.equal(retried.task.timing.completedAt, null);
    assert.equal(retried.run.status, 'EXECUTING');
    assert.equal(retried.run.completedAt, null);

    // Calling executeRun immediately must claim and run the task instead of breaking on terminal status.
    const execRes = await orchestrator.executeRun({
      ownerId: 'owner-1',
      runId,
      nowIso,
      maxIterations: 4,
    });
    assert.equal(execRes.ok, true);
    if (!execRes.ok) return;
    assert.ok(providerCalls >= 1, 'expected retried task to invoke provider immediately');
    const refreshedTask = await store.getTask(runId, 'task_dev_compile');
    assert.notEqual(refreshedTask?.status, 'READY');
  });

  it('rejects retryTask on COMPLETED and CANCELLED runs', async () => {
    const store = new InMemoryMultiAgentStore();
    const orchestrator = new MultiAgentOrchestrator({ store });
    const created = await orchestrator.createRun({
      ownerId: 'owner-2',
      request: { input: 'Test immutable guard', projectId: null, autonomyLevel: 1, agentMode: 'single' },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const nowIso = new Date().toISOString();
    await store.upsertTasks([
      {
        taskId: 'task_fail',
        runId: created.run.id,
        projectId: null,
        title: 'Task',
        objective: 'Obj',
        assignedAgent: 'developer',
        priority: 1,
        dependsOn: [],
        status: 'FAILED',
        inputEvidenceIds: [],
        outputEvidenceIds: [],
        createdAt: nowIso,
        updatedAt: nowIso,
        attemptCount: 1,
        maxAttempts: 2,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: true,
        timing: createEmptyTaskTiming(nowIso),
      },
    ]);

    for (const status of ['COMPLETED', 'CANCELLED'] as const) {
      await store.updateRun(created.run.id, { status, completedAt: nowIso });
      const res = await orchestrator.retryTask({
        ownerId: 'owner-2',
        runId: created.run.id,
        taskId: 'task_fail',
      });
      assert.equal(res.ok, false);
    }
  });

  it('restarts the live poller and optimistically activates UI on Retry click', () => {
    const ui = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.match(ui, /setPollRestartNonce\(\(n\) => n \+ 1\)/);
    assert.match(ui, /\[activeRunId, pollRestartNonce\]/);
    assert.match(ui, /Retrying task now/);
    assert.equal(/Task queued for retry\./.test(ui), false);
  });
});
