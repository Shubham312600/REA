import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RUN_BUDGET,
  aggregateRunTiming,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  formatDuration,
  recordTaskCompleted,
  recordTaskPaused,
  recordTaskResumed,
  recordTaskStarted,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import {
  InMemoryMultiAgentStore,
  ResumableRunner,
} from '../../server/multiAgent/index.ts';

describe('Multi-Agent Batch 9: Time Tracker & Multi-Hour Resumable Runner', () => {
  it('formats durations cleanly across ms, seconds, minutes, and hours', () => {
    assert.equal(formatDuration(420), '420ms');
    assert.equal(formatDuration(3_400), '3.4s');
    assert.equal(formatDuration(14_200), '14s');
    assert.equal(formatDuration(125_000), '2m 05s');
    assert.equal(formatDuration(2 * 3_600_000 + 15 * 60_000 + 8_000), '2h 15m 08s');
  });

  it('tracks queue wait, active duration (excluding pause), paused duration, and per-agent averages', () => {
    let timing = createEmptyTaskTiming('2026-12-27T10:00:00.000Z');
    timing = recordTaskStarted(timing, '2026-12-27T10:00:10.000Z'); // 10s queue wait
    assert.equal(timing.queueWaitMs, 10_000);
    assert.equal(timing.attemptCount, 1);

    timing = recordTaskPaused(timing, '2026-12-27T10:02:10.000Z'); // 2m active
    assert.equal(timing.activeDurationMs, 120_000);

    // 15 minute quota cooldown pause
    timing = recordTaskResumed(timing, '2026-12-27T10:02:10.000Z', '2026-12-27T10:17:10.000Z');
    assert.equal(timing.pausedDurationMs, 15 * 60_000);

    timing = recordTaskCompleted(timing, '2026-12-27T10:20:10.000Z'); // +3m active = 5m active
    assert.equal(timing.activeDurationMs, 5 * 60_000);
    assert.equal(timing.totalElapsedMs, 20 * 60_000 + 10_000);

    const task: TaskRecord = {
      taskId: 't_dev',
      runId: 'run_1',
      projectId: 'proj_1',
      title: 'Inspect APK',
      objective: 'Deep analysis',
      assignedAgent: 'developer',
      priority: 'high',
      dependsOn: [],
      status: 'COMPLETED',
      inputEvidenceIds: [],
      outputEvidenceIds: [],
      createdAt: '2026-12-27T10:00:00.000Z',
      updatedAt: '2026-12-27T10:20:10.000Z',
      attemptCount: 1,
      maxAttempts: 2,
      timeoutAt: null,
      requiresApproval: false,
      readOnly: true,
      timing,
    };

    const summary = aggregateRunTiming(
      'run_1',
      '2026-12-27T10:00:00.000Z',
      '2026-12-27T10:20:10.000Z',
      [task],
    );
    assert.equal(summary.perAgent.developer.taskCount, 1);
    assert.equal(summary.perAgent.developer.completedCount, 1);
    assert.equal(summary.perAgent.developer.totalActiveDurationMs, 5 * 60_000);
    assert.equal(summary.perAgent.developer.totalPausedDurationMs, 15 * 60_000);
    assert.equal(summary.perAgent.reviewer.taskCount, 0);
  });

  it('checkpoints, pauses for quota, auto-resumes across multi-hour runs, and blocks stuck loops', async () => {
    const store = new InMemoryMultiAgentStore();
    const runner = new ResumableRunner(store);
    const startIso = '2026-12-27T10:00:00.000Z';

    const run: RunRecord = {
      id: 'run_hours',
      ownerId: 'user_1',
      projectId: 'proj_1',
      status: 'EXECUTING',
      userRequest: 'Deep multi-hour inspection',
      autonomyLevel: 2,
      agentMode: 'multi',
      modelName: 'gemini-3.5-flash-lite',
      preferences: { includeResearch: true, includeIndependentReview: true, runAvailableTests: true },
      budget: { ...DEFAULT_RUN_BUDGET, maxRunDurationMs: null },
      timing: createEmptyRunTimingSummary('run_hours'),
      finalSummary: null,
      createdAt: startIso,
      updatedAt: startIso,
      completedAt: null,
      lastCheckpointId: null,
    };
    await store.createRun(run);

    const cp1 = await runner.saveCheckpoint('run_hours', { phase: 'EXECUTING', completedTaskIds: ['t1'] }, startIso);
    assert.equal(cp1?.checkpointNumber, 1);

    // Pause for 2 minutes due to Gemini quota
    const paused = await runner.pauseRun({
      runId: 'run_hours',
      reason: 'QUOTA_EXHAUSTED',
      retryAfterSeconds: 120,
      state: { completedTaskIds: ['t1', 't2'] },
      nowIso: '2026-12-27T12:00:00.000Z', // 2 hours later — no wall-clock kill!
    });
    assert.equal(paused.ok, true);
    if (!paused.ok) return;

    assert.equal(runner.isCheckpointReadyToAutoResume(paused.checkpoint, Date.parse('2026-12-27T12:01:00.000Z')), false);
    assert.equal(runner.isCheckpointReadyToAutoResume(paused.checkpoint, Date.parse('2026-12-27T12:02:05.000Z')), true);

    const recoverable = await runner.recoverResumableRuns('2026-12-27T12:02:05.000Z');
    assert.equal(recoverable.length, 1);
    assert.equal(recoverable[0]?.autoResumeReady, true);

    // Resume 4 hours later smoothly
    const resumed = await runner.resumeRun('run_hours', undefined, '2026-12-27T16:00:00.000Z');
    assert.equal(resumed.ok, true);
    if (resumed.ok) {
      assert.equal(resumed.run.status, 'EXECUTING');
      assert.equal(resumed.pauseDurationMs, 4 * 3_600_000);
      assert.equal(resumed.run.timing.totalPausedMs, 4 * 3_600_000);
    }

    // Stuck-loop guard stops infinite resume spinning
    await runner.pauseRun({
      runId: 'run_hours',
      reason: 'TRANSIENT_OUTAGE',
      state: { recentFailureSignatures: ['ERR_SAME', 'ERR_SAME', 'ERR_SAME'] },
      nowIso: '2026-12-27T16:10:00.000Z',
    });
    const blockedResume = await runner.resumeRun('run_hours', undefined, '2026-12-27T16:15:00.000Z');
    assert.equal(blockedResume.ok, false);
  });
});
