import {
  aggregateRunTiming,
  detectStuckLoop,
  transitionRunStatus,
  type CheckpointRecord,
  type RunRecord,
  type RunStatus,
} from '../../src/features/ai/multiAgent/index.ts';
import type { MultiAgentStore } from './store/index.ts';

export interface RunCheckpointState {
  phase: RunStatus;
  pauseReason?: 'QUOTA_EXHAUSTED' | 'WAITING_FOR_APPROVAL' | 'TRANSIENT_OUTAGE' | 'USER_PAUSED' | 'STUCK_LOOP';
  resumeAfterIso?: string | null;
  pausedAtIso?: string | null;
  completedTaskIds?: string[];
  recentFailureSignatures?: string[];
  notes?: string;
  [key: string]: unknown;
}

export interface PauseRunInput {
  runId: string;
  reason: NonNullable<RunCheckpointState['pauseReason']>;
  retryAfterSeconds?: number | null;
  state?: Partial<RunCheckpointState>;
  nowIso?: string;
}

export interface ResumeRunResult {
  ok: true;
  run: RunRecord;
  checkpoint: CheckpointRecord | null;
  pauseDurationMs: number;
}

export interface ResumeRunError {
  ok: false;
  reason: string;
}

/**
 * Coordinates checkpoints, quota pause/auto-resume, and multi-hour recovery
 * without imposing any hard wall-clock run limit (runs continue across restarts
 * and quota windows until completed, cancelled, or stopped by stuck-loop guard).
 */
export class ResumableRunner {
  private seq = 0;

  constructor(private readonly store: MultiAgentStore) {}

  async saveCheckpoint(
    runId: string,
    state: RunCheckpointState,
    nowIso: string = new Date().toISOString(),
  ): Promise<CheckpointRecord | null> {
    const run = await this.store.getRun(runId);
    if (!run) return null;

    const latest = await this.store.getLatestCheckpoint(runId);
    const nextNumber = (latest?.checkpointNumber ?? 0) + 1;
    const tasks = await this.store.listTasks(runId);
    const timing = aggregateRunTiming(run.id, run.createdAt, run.completedAt, tasks, nowIso);

    this.seq += 1;
    const checkpoint: CheckpointRecord = {
      id: `cp_${Date.now()}_${this.seq}`,
      runId,
      checkpointNumber: nextNumber,
      state,
      createdAt: nowIso,
    };

    const saved = await this.store.saveCheckpoint(checkpoint);
    await this.store.updateRun(runId, {
      lastCheckpointId: saved.id,
      timing,
      updatedAt: nowIso,
    });
    return saved;
  }

  async pauseRun(input: PauseRunInput): Promise<
    | { ok: true; run: RunRecord; checkpoint: CheckpointRecord }
    | { ok: false; reason: string }
  > {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const run = await this.store.getRun(input.runId);
    if (!run) return { ok: false, reason: `Run "${input.runId}" not found.` };

    const tx = transitionRunStatus(run.status, 'PAUSED', 'orchestrator');
    if (!tx.ok) return { ok: false, reason: tx.reason };

    const nowMs = Date.parse(nowIso);
    const resumeAfterIso =
      typeof input.retryAfterSeconds === 'number' && input.retryAfterSeconds > 0 && Number.isFinite(nowMs)
        ? new Date(nowMs + input.retryAfterSeconds * 1000).toISOString()
        : null;

    const checkpointState: RunCheckpointState = {
      phase: run.status,
      pauseReason: input.reason,
      pausedAtIso: nowIso,
      resumeAfterIso,
      ...input.state,
    };

    const checkpoint = await this.saveCheckpoint(run.id, checkpointState, nowIso);
    if (!checkpoint) return { ok: false, reason: 'Failed to save pause checkpoint.' };

    const updated = await this.store.updateRun(run.id, {
      status: 'PAUSED',
      lastCheckpointId: checkpoint.id,
      updatedAt: nowIso,
    });

    await this.store.appendEvent({
      id: `evt_pause_${Date.now()}_${++this.seq}`,
      runId: run.id,
      taskId: null,
      agentId: 'lead',
      eventType: 'RUN_PAUSED',
      safePayload: {
        reason: input.reason,
        resumeAfterIso,
        checkpointNumber: checkpoint.checkpointNumber,
      },
      createdAt: nowIso,
    });

    return { ok: true, run: updated!, checkpoint };
  }

  async resumeRun(
    runId: string,
    targetStatusOverride?: RunStatus,
    nowIso: string = new Date().toISOString(),
  ): Promise<ResumeRunResult | ResumeRunError> {
    const run = await this.store.getRun(runId);
    if (!run) return { ok: false, reason: `Run "${runId}" not found.` };
    if (run.status !== 'PAUSED') {
      return { ok: false, reason: `Run "${runId}" is ${run.status}, not PAUSED.` };
    }

    const latest = await this.store.getLatestCheckpoint(runId);
    const savedState = (latest?.state ?? {}) as Partial<RunCheckpointState>;

    // Guard against unproductive infinite resume loops
    if (Array.isArray(savedState.recentFailureSignatures)) {
      const stuckCheck = detectStuckLoop({
        recentFailureSignatures: savedState.recentFailureSignatures,
      });
      if (stuckCheck.stuck) {
        return { ok: false, reason: stuckCheck.reason ?? 'Run appears stuck in a repeated error loop.' };
      }
    }

    const nextStatus: RunStatus =
      targetStatusOverride ??
      (savedState.phase && savedState.phase !== 'PAUSED' ? savedState.phase : 'EXECUTING');
    const tx = transitionRunStatus('PAUSED', nextStatus, 'orchestrator');
    if (!tx.ok) return { ok: false, reason: tx.reason };

    const pausedAtMs = typeof savedState.pausedAtIso === 'string' ? Date.parse(savedState.pausedAtIso) : Number.NaN;
    const nowMs = Date.parse(nowIso);
    const pauseDurationMs =
      Number.isFinite(pausedAtMs) && Number.isFinite(nowMs)
        ? Math.max(0, nowMs - pausedAtMs)
        : 0;

    const updated = await this.store.updateRun(run.id, {
      status: nextStatus,
      timing: {
        ...run.timing,
        totalPausedMs: run.timing.totalPausedMs + pauseDurationMs,
      },
      updatedAt: nowIso,
    });

    await this.store.appendEvent({
      id: `evt_resume_${Date.now()}_${++this.seq}`,
      runId: run.id,
      taskId: null,
      agentId: 'lead',
      eventType: 'RUN_RESUMED',
      safePayload: {
        nextStatus,
        pauseDurationMs,
        checkpointNumber: latest?.checkpointNumber ?? null,
      },
      createdAt: nowIso,
    });

    return {
      ok: true,
      run: updated!,
      checkpoint: latest,
      pauseDurationMs,
    };
  }

  isCheckpointReadyToAutoResume(
    checkpoint: CheckpointRecord | null,
    nowMs: number = Date.now(),
  ): boolean {
    if (!checkpoint) return false;
    const state = checkpoint.state as Partial<RunCheckpointState>;
    if (state.pauseReason === 'USER_PAUSED' || state.pauseReason === 'WAITING_FOR_APPROVAL' || state.pauseReason === 'STUCK_LOOP') {
      return false;
    }
    if (!state.resumeAfterIso) return true;
    const resumeAtMs = Date.parse(state.resumeAfterIso);
    if (!Number.isFinite(resumeAtMs)) return true;
    return nowMs >= resumeAtMs;
  }

  async recoverResumableRuns(
    nowIso: string = new Date().toISOString(),
  ): Promise<Array<{ run: RunRecord; checkpoint: CheckpointRecord | null; autoResumeReady: boolean }>> {
    const nowMs = Date.parse(nowIso) || Date.now();
    const runs = await this.store.listResumableRuns();
    const out: Array<{ run: RunRecord; checkpoint: CheckpointRecord | null; autoResumeReady: boolean }> = [];
    for (const run of runs) {
      const cp = await this.store.getLatestCheckpoint(run.id);
      const autoResumeReady =
        run.status === 'PAUSED'
          ? this.isCheckpointReadyToAutoResume(cp, nowMs)
          : true;
      out.push({ run, checkpoint: cp, autoResumeReady });
    }
    return out;
  }
}
