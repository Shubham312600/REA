import {
  createEmptyRunTimingSummary,
} from './agentRegistry.ts';
import {
  CORE_AGENT_IDS,
  type AgentId,
  type RunTimingSummary,
  type TaskRecord,
  type TaskTimingMetrics,
} from './types.ts';

function toEpochMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  if (safe < 1000) return `${safe}ms`;
  const totalSeconds = safe / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(totalSeconds < 10 ? 1 : 0)}s`;
  }
  const wholeSeconds = Math.floor(totalSeconds);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const seconds = wholeSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
  }
  return `${minutes}m ${pad(seconds)}s`;
}

export function getLiveElapsedMs(
  startedAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): number {
  const start = toEpochMs(startedAtIso);
  if (start === null) return 0;
  return Math.max(0, nowMs - start);
}

export function recordTaskQueued(
  timing: TaskTimingMetrics,
  nowIso: string,
): TaskTimingMetrics {
  return {
    ...timing,
    queuedAt: timing.queuedAt ?? nowIso,
  };
}

export function recordTaskStarted(
  timing: TaskTimingMetrics,
  nowIso: string,
): TaskTimingMetrics {
  const nowMs = toEpochMs(nowIso) ?? Date.now();
  const queuedMs = toEpochMs(timing.queuedAt ?? timing.createdAt);
  const queueWaitAdd =
    timing.attemptCount === 0 && queuedMs !== null
      ? Math.max(0, nowMs - queuedMs)
      : 0;
  return {
    ...timing,
    startedAt: timing.startedAt ?? nowIso,
    lastHeartbeatAt: nowIso,
    queueWaitMs: timing.queueWaitMs + queueWaitAdd,
    attemptCount: timing.attemptCount + 1,
  };
}

export function recordTaskHeartbeat(
  timing: TaskTimingMetrics,
  nowIso: string,
): TaskTimingMetrics {
  const nowMs = toEpochMs(nowIso) ?? Date.now();
  const prevMs = toEpochMs(timing.lastHeartbeatAt ?? timing.startedAt);
  const delta = prevMs !== null ? Math.max(0, nowMs - prevMs) : 0;
  return {
    ...timing,
    activeDurationMs: timing.activeDurationMs + delta,
    lastHeartbeatAt: nowIso,
  };
}

export function recordTaskPaused(
  timing: TaskTimingMetrics,
  nowIso: string,
): TaskTimingMetrics {
  const updated = recordTaskHeartbeat(timing, nowIso);
  return {
    ...updated,
    lastHeartbeatAt: null,
  };
}

export function recordTaskResumed(
  timing: TaskTimingMetrics,
  pauseStartedAtIso: string,
  nowIso: string,
): TaskTimingMetrics {
  const pauseMs = toEpochMs(pauseStartedAtIso);
  const nowMs = toEpochMs(nowIso) ?? Date.now();
  const pausedAdd = pauseMs !== null ? Math.max(0, nowMs - pauseMs) : 0;
  return {
    ...timing,
    pausedDurationMs: timing.pausedDurationMs + pausedAdd,
    lastHeartbeatAt: nowIso,
  };
}

export function recordTaskCompleted(
  timing: TaskTimingMetrics,
  nowIso: string,
): TaskTimingMetrics {
  const flushed = recordTaskHeartbeat(timing, nowIso);
  const createdMs = toEpochMs(flushed.createdAt);
  const nowMs = toEpochMs(nowIso) ?? Date.now();
  const totalElapsedMs = createdMs !== null ? Math.max(0, nowMs - createdMs) : flushed.activeDurationMs;
  return {
    ...flushed,
    completedAt: nowIso,
    totalElapsedMs,
    lastHeartbeatAt: null,
  };
}

/**
 * Computes authoritative per-agent and overall run timing metrics.
 * Active duration reflects actual working time; total elapsed reflects wall-clock duration.
 */
export function aggregateRunTiming(
  runId: string,
  runStartedAt: string | null,
  runCompletedAt: string | null,
  tasks: readonly TaskRecord[],
  nowIso: string = new Date().toISOString(),
): RunTimingSummary {
  const summary = createEmptyRunTimingSummary(runId);
  const nowMs = toEpochMs(nowIso) ?? Date.now();
  const runStartMs = toEpochMs(runStartedAt);
  const runEndMs = toEpochMs(runCompletedAt);

  summary.startedAt = runStartedAt;
  summary.completedAt = runCompletedAt;
  summary.totalElapsedMs =
    runStartMs !== null ? Math.max(0, (runEndMs ?? nowMs) - runStartMs) : 0;

  for (const task of tasks) {
    const agentStats = summary.perAgent[task.assignedAgent];
    agentStats.taskCount += 1;

    let liveActive = task.timing.activeDurationMs;
    if (task.status === 'RUNNING' && task.timing.lastHeartbeatAt) {
      liveActive += getLiveElapsedMs(task.timing.lastHeartbeatAt, nowMs);
      if (
        !agentStats.activeRunStartedAt ||
        Date.parse(task.timing.lastHeartbeatAt) < Date.parse(agentStats.activeRunStartedAt)
      ) {
        agentStats.activeRunStartedAt = task.timing.lastHeartbeatAt;
      }
    }

    agentStats.totalActiveDurationMs += liveActive;
    agentStats.totalQueueWaitMs += task.timing.queueWaitMs;
    agentStats.totalPausedDurationMs += task.timing.pausedDurationMs;

    if (task.status === 'COMPLETED') {
      agentStats.completedCount += 1;
    } else if (task.status === 'FAILED') {
      agentStats.failedCount += 1;
    }

    summary.totalActiveAgentMs += liveActive;
    summary.totalPausedMs += task.timing.pausedDurationMs;
  }

  for (const agentId of CORE_AGENT_IDS as readonly AgentId[]) {
    const stats = summary.perAgent[agentId];
    stats.averageTaskDurationMs =
      stats.taskCount > 0
        ? Math.round(stats.totalActiveDurationMs / stats.taskCount)
        : 0;
  }

  return summary;
}
