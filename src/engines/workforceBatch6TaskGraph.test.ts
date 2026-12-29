import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildHierarchicalTaskSummary,
  computeChildRollupStatus,
  computeFairAgedPriorityScore,
  planParentCancellation,
  validateTaskHierarchy,
  type WorkforceTaskNode,
} from '../features/ai/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { WorkerPoolManager } from '../../server/multiAgent/workerPoolManager.ts';
import { ProviderHealthTracker } from '../../server/multiAgent/providerHealth.ts';
import { DynamicTaskAllocator } from '../../server/multiAgent/dynamicAllocator.ts';

function makeAllocator() {
  const store = new InMemoryMultiAgentStore();
  const pool = new WorkerPoolManager(store);
  const health = new ProviderHealthTracker();
  const allocator = new DynamicTaskAllocator(pool, health);
  return { store, pool, health, allocator };
}

describe('Workforce Batch 6: Hierarchical Parent/Child Task Graph & Dynamic Fair Scheduler', () => {
  it('validates parent/child hierarchy and rejects cycles, missing parents, and self-dependencies', () => {
    assert.equal(
      validateTaskHierarchy([
        { taskId: 'root', parentTaskId: null, dependsOn: [] },
        { taskId: 'child_a', parentTaskId: 'root', dependsOn: [] },
        { taskId: 'child_b', parentTaskId: 'root', dependsOn: ['child_a'] },
      ]).ok,
      true,
    );

    const selfParent = validateTaskHierarchy([{ taskId: 't1', parentTaskId: 't1', dependsOn: [] }]);
    assert.equal(selfParent.ok, false);
    assert.ok(selfParent.errors.some((e) => e.includes('own parent')));

    const parentCycle = validateTaskHierarchy([
      { taskId: 'a', parentTaskId: 'b', dependsOn: [] },
      { taskId: 'b', parentTaskId: 'a', dependsOn: [] },
    ]);
    assert.equal(parentCycle.ok, false);
    assert.ok(parentCycle.errors.some((e) => e.includes('cycle')));

    const depCycle = validateTaskHierarchy([
      { taskId: 'x', parentTaskId: null, dependsOn: ['y'] },
      { taskId: 'y', parentTaskId: null, dependsOn: ['x'] },
    ]);
    assert.equal(depCycle.ok, false);
    assert.ok(depCycle.errors.some((e) => e.includes('Dependency cycle')));

    const missingParent = validateTaskHierarchy([{ taskId: 'orphan', parentTaskId: 'ghost', dependsOn: [] }]);
    assert.equal(missingParent.ok, false);
    assert.ok(missingParent.errors.some((e) => e.includes('missing parent')));
  });

  it('prevents parent completion while children remain incomplete or failed', () => {
    const { allocator } = makeAllocator();
    const reg = allocator.registerTaskTree('owner_1', [
      {
        taskId: 'parent_1',
        ownerId: 'owner_1',
        runId: 'run_1',
        roleId: 'backend',
        title: 'Implement feature',
        objective: 'Deliver backend + tests',
      },
      {
        taskId: 'child_1',
        ownerId: 'owner_1',
        runId: 'run_1',
        parentTaskId: 'parent_1',
        roleId: 'unit_integration_testing',
        title: 'Write unit tests',
        objective: 'Cover endpoints',
      },
    ]);
    assert.equal(reg.ok, true);
    if (reg.ok) {
      assert.equal(reg.summary.rootTaskIds.includes('parent_1'), true);
      assert.deepEqual(reg.summary.childrenByParent['parent_1'], ['child_1']);
      assert.equal(reg.summary.depthByTaskId['child_1'], 1);
    }

    const blockedComplete = allocator.transitionTaskStatus({
      ownerId: 'owner_1',
      taskId: 'parent_1',
      nextStatus: 'COMPLETED',
    });
    assert.equal(blockedComplete.ok, false);
    if (!blockedComplete.ok) {
      assert.equal(blockedComplete.code, 'INCOMPLETE_CHILDREN');
    }

    assert.equal(
      computeChildRollupStatus(
        { taskId: 'parent_1', status: 'WAITING_FOR_AGENT' },
        [{ taskId: 'child_1', status: 'FAILED' }],
      ).suggestedStatus,
      'BLOCKED',
    );

    const completeChild = allocator.transitionTaskStatus({
      ownerId: 'owner_1',
      taskId: 'child_1',
      nextStatus: 'COMPLETED',
    });
    assert.equal(completeChild.ok, true);

    const completeParent = allocator.transitionTaskStatus({
      ownerId: 'owner_1',
      taskId: 'parent_1',
      nextStatus: 'COMPLETED',
    });
    assert.equal(completeParent.ok, true);
  });

  it('prevents starvation via wait-time aging and fairness penalties across runs', () => {
    const nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    const freshHigh = computeFairAgedPriorityScore(
      {
        priority: 'high',
        enqueuedAt: '2026-12-29T10:00:00.000Z',
        runId: 'run_busy',
        preemptCount: 0,
      },
      nowMs,
      { activeCountForRun: 3 },
    );
    const agedLow = computeFairAgedPriorityScore(
      {
        priority: 'low',
        enqueuedAt: '2026-12-29T09:30:00.000Z', // waited 30 minutes
        runId: 'run_quiet',
        preemptCount: 0,
      },
      nowMs,
      { activeCountForRun: 0 },
    );
    assert.ok(agedLow > freshHigh, `expected aged low (${agedLow}) > contended fresh high (${freshHigh})`);
  });

  it('schedules tasks onto reusable workers, isolates quota cooldowns per agent, and checkpoints on preemption', async () => {
    const { pool, health, allocator } = makeAllocator();
    const nowMs = Date.parse('2026-12-29T10:00:00.000Z');

    allocator.registerTaskTree(
      'owner_1',
      [
        {
          taskId: 't_dev',
          ownerId: 'owner_1',
          runId: 'run_1',
          roleId: 'backend',
          title: 'API change',
          objective: 'Update route',
          priority: 'high',
        },
        {
          taskId: 't_rev',
          ownerId: 'owner_1',
          runId: 'run_1',
          roleId: 'code_architecture_review',
          title: 'Review API',
          objective: 'Check contract',
          priority: 'normal',
        },
      ],
      new Date(nowMs).toISOString(),
    );

    // Put developer parent agent in quota cooldown; reviewer must still schedule!
    health.recordOutcome({
      agentId: 'developer',
      ok: false,
      model: 'gemini-test',
      durationMs: 250,
      quotaPaused: true,
      retryAfterSeconds: 120,
      nowMs,
    });

    const tick = await allocator.scheduleNext({
      ownerId: 'owner_1',
      maxAssignments: 4,
      nowMs,
    });

    assert.equal(tick.throttled, true);
    assert.equal(tick.assigned.length, 1);
    assert.equal(tick.assigned[0]?.taskId, 't_rev');
    assert.ok(tick.skipped.some((s) => s.taskId === 't_dev' && s.reason.includes('quota cooldown')));

    const assignedWorkerId = tick.assigned[0]!.workerId;
    pool.setWorkerPrivateContext(assignedWorkerId, {
      contextEpoch: 1,
      runId: 'run_1',
      taskId: 't_rev',
      ephemeralNotes: ['sensitive note'],
      temporaryKeys: { temp: 'should-strip' },
    });

    // Preempt & checkpoint must save summary, reset worker private context, and re-queue task
    const preempted = await allocator.preemptAndCheckpointTask({
      ownerId: 'owner_1',
      taskId: 't_rev',
      checkpointSummary: 'Reviewed 2/3 files; API contract pending final check.',
      nowIso: new Date(nowMs + 5000).toISOString(),
    });
    assert.equal(preempted.ok, true);
    if (preempted.ok) {
      assert.equal(preempted.task.status, 'READY');
      assert.equal(preempted.task.preemptCount, 1);
      assert.equal(preempted.releasedWorkerId, assignedWorkerId);
      assert.equal(pool.getWorkerPrivateContext(assignedWorkerId, 1), null);
    }
  });

  it('cancels parent subtree and releases assigned workers safely', async () => {
    const { allocator } = makeAllocator();
    const nowIso = '2026-12-29T10:00:00.000Z';
    allocator.registerTaskTree(
      'owner_1',
      [
        {
          taskId: 'p_root',
          ownerId: 'owner_1',
          runId: 'run_c',
          roleId: 'backend',
          title: 'Root task',
          objective: 'Coordinate',
        },
        {
          taskId: 'p_child',
          ownerId: 'owner_1',
          runId: 'run_c',
          parentTaskId: 'p_root',
          roleId: 'unit_integration_testing',
          title: 'Child task',
          objective: 'Test',
        },
        {
          taskId: 'p_grand',
          ownerId: 'owner_1',
          runId: 'run_c',
          parentTaskId: 'p_child',
          roleId: 'repository_explorer',
          title: 'Grandchild task',
          objective: 'Search',
        },
      ],
      nowIso,
    );

    await allocator.scheduleNext({ ownerId: 'owner_1', maxAssignments: 3, nowMs: Date.parse(nowIso) });
    const cancelled = await allocator.cancelTaskSubtree({
      ownerId: 'owner_1',
      taskId: 'p_root',
      reason: 'User cancelled parent.',
    });
    assert.equal(cancelled.ok, true);
    if (cancelled.ok) {
      assert.deepEqual(cancelled.cancelledTaskIds.sort(), ['p_child', 'p_grand', 'p_root']);
      assert.equal(cancelled.releasedWorkerIds.length, 3);
    }

    // Owner isolation check
    const crossOwner = await allocator.cancelTaskSubtree({
      ownerId: 'owner_2',
      taskId: 'p_root',
    });
    assert.equal(crossOwner.ok, false);

    // Pure helpers sanity check
    const summary = buildHierarchicalTaskSummary(allocator.listTasks({ ownerId: 'owner_1' }));
    assert.equal(summary.readyTaskIds.length, 0);
    assert.deepEqual(planParentCancellation(allocator.listTasks({ ownerId: 'owner_1' }) as WorkforceTaskNode[], 'p_root'), []);
  });
});
