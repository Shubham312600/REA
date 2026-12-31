import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_MODE_OPTIONS,
  AUTONOMY_OPTIONS,
  computeLiveAgentCards,
  computeLiveRunTimingTotals,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  formatRunStatusLabel,
  getRunStatusTone,
  getTaskStatusTone,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';

function makeTask(partial: Partial<TaskRecord> & { taskId: string; assignedAgent: TaskRecord['assignedAgent'] }): TaskRecord {
  const baseIso = '2026-12-27T10:00:00.000Z';
  return {
    runId: 'run_ui_1',
    projectId: 'proj_1',
    title: `Task ${partial.taskId}`,
    objective: 'Inspect project',
    priority: 'normal',
    dependsOn: [],
    status: 'READY',
    inputEvidenceIds: [],
    outputEvidenceIds: [],
    createdAt: baseIso,
    updatedAt: baseIso,
    attemptCount: 0,
    maxAttempts: 2,
    timeoutAt: null,
    requiresApproval: false,
    readOnly: true,
    timing: createEmptyTaskTiming(baseIso),
    ...partial,
  };
}

describe('Multi-Agent Control Room View Models (Batch 13)', () => {
  it('always renders exactly the 5 core agents (no standalone Security Agent)', () => {
    const cards = computeLiveAgentCards([], Date.parse('2026-12-27T10:00:00.000Z'));
    assert.equal(cards.length, 5);
    assert.deepEqual(
      cards.map((c) => c.agentId),
      ['lead', 'developer', 'reviewer', 'research', 'testing'],
    );
    assert.equal(cards.every((c) => c.status === 'idle' && c.activeMs === 0), true);
  });

  it('tracks live active duration without folding paused time into active work', () => {
    const startMs = Date.parse('2026-12-27T10:00:00.000Z');
    const nowMs = startMs + 12_000;
    const tasks: TaskRecord[] = [
      makeTask({
        taskId: 't_dev',
        assignedAgent: 'developer',
        title: 'Inspect DEX classes',
        status: 'RUNNING',
        timing: {
          ...createEmptyTaskTiming('2026-12-27T09:59:50.000Z'),
          startedAt: '2026-12-27T10:00:00.000Z',
          lastHeartbeatAt: '2026-12-27T10:00:00.000Z',
          activeDurationMs: 5_000,
          pausedDurationMs: 45_000,
        },
      }),
      makeTask({
        taskId: 't_rev',
        assignedAgent: 'reviewer',
        status: 'COMPLETED',
        timing: {
          ...createEmptyTaskTiming('2026-12-27T09:59:50.000Z'),
          activeDurationMs: 3_000,
          pausedDurationMs: 0,
        },
      }),
    ];

    const cards = computeLiveAgentCards(tasks, nowMs);
    const dev = cards.find((c) => c.agentId === 'developer')!;
    assert.equal(dev.status, 'running');
    assert.equal(dev.activeMs, 17_000);
    assert.equal(dev.pausedMs, 45_000);
    assert.equal(dev.formattedActive, '17s');
    assert.equal(dev.formattedPaused, '45s');
    assert.equal(dev.activeTaskTitle, 'Inspect DEX classes');

    const rev = cards.find((c) => c.agentId === 'reviewer')!;
    assert.equal(rev.status, 'completed');
    assert.equal(rev.completedCount, 1);

    const run: RunRecord = {
      id: 'run_ui_1',
      ownerId: 'owner_1',
      projectId: 'proj_1',
      status: 'EXECUTING',
      userRequest: 'Inspect app',
      autonomyLevel: 1,
      agentMode: 'multi',
      modelName: 'gemini-3.5-flash-lite',
      preferences: {
        includeResearch: true,
        includeIndependentReview: true,
        runAvailableTests: true,
      },
      budget: {
        maxTasks: 20,
        maxReviewCycles: 2,
        maxToolCallsPerTask: 10,
        maxToolCallsPerRun: 60,
        maxParallelTasks: 3,
        maxRunDurationMs: null,
        maxTaskAttempts: 2,
        perCallTimeoutMs: 60_000,
        leaseDurationMs: 60_000,
        maxConsecutiveErrors: 5,
      },
      timing: createEmptyRunTimingSummary('run_ui_1'),
      finalSummary: null,
      createdAt: '2026-12-27T09:59:00.000Z',
      updatedAt: '2026-12-27T10:00:00.000Z',
      completedAt: null,
      lastCheckpointId: null,
    };

    const totals = computeLiveRunTimingTotals(run, tasks, nowMs);
    assert.equal(totals.totalElapsedMs, 72_000);
    assert.equal(totals.totalActiveMs, 20_000);
    assert.equal(totals.totalPausedMs, 45_000);
    assert.equal(totals.formattedElapsed, '1m 12s');
  });

  it('exposes valid mode/autonomy selectors and status tones/labels', () => {
    assert.deepEqual(
      AGENT_MODE_OPTIONS.map((o) => o.mode),
      ['auto', 'single', 'multi'],
    );
    assert.deepEqual(
      AUTONOMY_OPTIONS.map((o) => o.level),
      [0, 1, 2, 3, 4],
    );
    assert.equal(formatRunStatusLabel('PLAN_VALIDATION'), 'Validating Plan');
    assert.equal(formatRunStatusLabel('WAITING_FOR_APPROVAL'), 'Awaiting Approval');
    assert.equal(getRunStatusTone('COMPLETED'), 'ready');
    assert.equal(getRunStatusTone('PARTIAL'), 'caution');
    assert.equal(getRunStatusTone('EXECUTING'), 'active');
    assert.equal(getTaskStatusTone('FAILED'), 'error');
  });
});
