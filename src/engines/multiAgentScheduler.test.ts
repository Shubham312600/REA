import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RUN_BUDGET,
  claimNextReadyTasks,
  createEmptyTaskTiming,
  detectStuckLoop,
  evaluateRunTimeLimit,
  findDependencyCycle,
  reclaimExpiredLeases,
  renewLease,
  transitionRunStatus,
  transitionTaskStatus,
  validatePlanForExecution,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';

function makeTask(partial: Partial<TaskRecord> & Pick<TaskRecord, 'taskId' | 'assignedAgent'>): TaskRecord {
  const createdAt = partial.createdAt ?? '2026-12-27T10:00:00.000Z';
  return {
    runId: 'run_1',
    projectId: 'proj_1',
    title: partial.taskId,
    objective: `Do ${partial.taskId}`,
    priority: 'normal',
    dependsOn: [],
    status: 'QUEUED',
    inputEvidenceIds: [],
    outputEvidenceIds: [],
    createdAt,
    updatedAt: createdAt,
    attemptCount: 0,
    maxAttempts: 2,
    timeoutAt: null,
    requiresApproval: false,
    readOnly: true,
    timing: createEmptyTaskTiming(createdAt),
    ...partial,
  };
}

describe('Multi-Agent Batch 4: State Machine, Plan Validator & Long-Run Scheduler', () => {
  it('enforces orchestrator-only run transitions and terminal immutability', () => {
    assert.equal(transitionRunStatus('CREATED', 'PLANNING', 'lead').ok, false);
    assert.equal(transitionRunStatus('CREATED', 'PLANNING', 'orchestrator').ok, true);
    assert.equal(transitionRunStatus('CREATED', 'COMPLETED', 'orchestrator').ok, false);
    assert.equal(transitionRunStatus('COMPLETED', 'EXECUTING', 'orchestrator').ok, false);
    assert.equal(transitionRunStatus('PAUSED', 'EXECUTING', 'orchestrator').ok, true);

    assert.equal(transitionTaskStatus('QUEUED', 'READY').ok, true);
    assert.equal(transitionTaskStatus('COMPLETED', 'RUNNING').ok, false);
    assert.equal(transitionTaskStatus('FAILED', 'READY').ok, true);
  });

  it('detects dependency cycles and computes deterministic topological order', () => {
    const cyclic = [
      { taskId: 'a', agent: 'developer' as const, title: 'a', objective: 'a', dependsOn: ['c'], priority: 'normal' as const, readOnly: true },
      { taskId: 'b', agent: 'reviewer' as const, title: 'b', objective: 'b', dependsOn: ['a'], priority: 'normal' as const, readOnly: true },
      { taskId: 'c', agent: 'testing' as const, title: 'c', objective: 'c', dependsOn: ['b'], priority: 'normal' as const, readOnly: true },
    ];
    const cycle = findDependencyCycle(cyclic);
    assert.ok(cycle);
    assert.equal(cycle!.length, 4);

    const badPlan = validatePlanForExecution(
      { runId: 'run_1', goal: 'Test', projectId: 'proj_1', tasks: cyclic },
      { expectedRunId: 'run_1', autonomyLevel: 1, budget: DEFAULT_RUN_BUDGET },
    );
    assert.equal(badPlan.ok, false);

    const validPlan = validatePlanForExecution(
      {
        runId: 'run_1',
        goal: 'Analyze and test',
        projectId: 'proj_1',
        tasks: [
          { taskId: 't_review', agent: 'reviewer', title: 'Review', objective: 'Review findings', dependsOn: ['t_inspect'], priority: 'normal', readOnly: true },
          { taskId: 't_inspect', agent: 'developer', title: 'Inspect', objective: 'Inspect APK', dependsOn: [], priority: 'high', readOnly: true },
          { taskId: 't_research', agent: 'research', title: 'Research', objective: 'Check APIs', dependsOn: [], priority: 'normal', readOnly: true },
        ],
      },
      { expectedRunId: 'run_1', autonomyLevel: 1, budget: DEFAULT_RUN_BUDGET },
    );
    assert.equal(validPlan.ok, true);
    if (validPlan.ok) {
      assert.ok(
        validPlan.executionOrder.indexOf('t_inspect') < validPlan.executionOrder.indexOf('t_review'),
      );
    }

    // Mutating task forbidden at autonomy level 1 or on read-only reviewer
    const badMut = validatePlanForExecution(
      {
        runId: 'run_1',
        goal: 'Mutate',
        projectId: 'proj_1',
        tasks: [
          { taskId: 't1', agent: 'reviewer', title: 'Edit', objective: 'Edit XML', dependsOn: [], priority: 'normal', readOnly: false },
        ],
      },
      { expectedRunId: 'run_1', autonomyLevel: 2, budget: DEFAULT_RUN_BUDGET },
    );
    assert.equal(badMut.ok, false);
  });

  it('schedules ready tasks by priority, enforces concurrency, and supports waived dependencies', () => {
    const tasks = [
      makeTask({ taskId: 't_low', assignedAgent: 'research', priority: 'low' }),
      makeTask({ taskId: 't_crit', assignedAgent: 'developer', priority: 'critical' }),
      makeTask({ taskId: 't_high', assignedAgent: 'testing', priority: 'high' }),
      makeTask({ taskId: 't_blocked', assignedAgent: 'reviewer', priority: 'critical', dependsOn: ['t_crit'] }),
      makeTask({ taskId: 't_extra', assignedAgent: 'lead', priority: 'normal' }),
    ];

    const batch = claimNextReadyTasks({
      tasks,
      activeLeases: [],
      budget: { maxConcurrentAgents: 2, heartbeatLeaseMs: 60_000 },
      nowMs: 1_000,
      workerId: 'worker_1',
    });
    assert.deepEqual(
      batch.claimed.map((t) => t.taskId),
      ['t_crit', 't_high'],
    );
    assert.equal(batch.newLeases.length, 2);

    // Explicitly waiving t_crit unblocks t_blocked
    const waivedBatch = claimNextReadyTasks({
      tasks,
      activeLeases: batch.newLeases.slice(0, 1),
      budget: { maxConcurrentAgents: 2, heartbeatLeaseMs: 60_000 },
      nowMs: 2_000,
      workerId: 'worker_1',
      waivedTaskIds: new Set(['t_crit']),
    });
    assert.deepEqual(
      waivedBatch.claimed.map((t) => t.taskId),
      ['t_blocked'],
    );
  });

  it('allows multi-hour runs without wall-clock kill, renews/reclaims leases, and catches stuck loops', () => {
    const sixHoursMs = 6 * 60 * 60 * 1000;
    const unlimited = evaluateRunTimeLimit({
      startedAtMs: 0,
      pausedTotalMs: 10_000,
      nowMs: sixHoursMs,
      maxRunDurationMs: null,
    });
    assert.equal(unlimited.exceeded, false);
    assert.equal(unlimited.activeElapsedMs, sixHoursMs - 10_000);

    const capped = evaluateRunTimeLimit({
      startedAtMs: 0,
      pausedTotalMs: 0,
      nowMs: 600_000,
      maxRunDurationMs: 300_000,
    });
    assert.equal(capped.exceeded, true);

    const lease = {
      taskId: 't1',
      workerId: 'w1',
      leasedAtMs: 1_000,
      heartbeatAtMs: 1_000,
      expiresAtMs: 61_000,
    };
    const renewed = renewLease(lease, 50_000, 60_000);
    assert.equal(renewed.expiresAtMs, 110_000);

    const split = reclaimExpiredLeases([lease, renewed], 80_000);
    assert.equal(split.expired.length, 1);
    assert.equal(split.active.length, 1);

    assert.equal(
      detectStuckLoop({ recentFailureSignatures: ['ERR_A', 'ERR_B', 'ERR_A'] }).stuck,
      false,
    );
    const stuck = detectStuckLoop({ recentFailureSignatures: ['ERR_A', 'ERR_A', 'ERR_A'] });
    assert.equal(stuck.stuck, true);
  });
});
