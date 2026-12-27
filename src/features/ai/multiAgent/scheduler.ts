import type {
  AgentId,
  RunBudgetConfig,
  TaskPriority,
  TaskRecord,
} from './types.ts';

export interface TaskLease {
  taskId: string;
  workerId: string;
  leasedAtMs: number;
  heartbeatAtMs: number;
  expiresAtMs: number;
}

export interface RunTimeLimitEvaluation {
  exceeded: boolean;
  activeElapsedMs: number;
  limitMs: number | null;
}

export interface StuckLoopCheckResult {
  stuck: boolean;
  reason?: string;
}

const PRIORITY_RANK: Record<TaskPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export function areDependenciesSatisfied(
  task: Pick<TaskRecord, 'dependsOn'>,
  taskById: ReadonlyMap<string, Pick<TaskRecord, 'status'>>,
  waivedTaskIds?: ReadonlySet<string>,
): boolean {
  for (const depId of task.dependsOn) {
    if (waivedTaskIds?.has(depId)) continue;
    const dep = taskById.get(depId);
    if (!dep || dep.status !== 'COMPLETED') {
      return false;
    }
  }
  return true;
}

export function sortReadyTasks(tasks: readonly TaskRecord[]): TaskRecord[] {
  return [...tasks].sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    const aMs = Date.parse(a.createdAt);
    const bMs = Date.parse(b.createdAt);
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      return aMs - bMs;
    }
    return a.taskId.localeCompare(b.taskId);
  });
}

/**
 * Evaluates whether a run exceeded an optional explicit duration cap.
 * When maxRunDurationMs is null (the default), runs have NO wall-clock time cap
 * and may continue across hours, checkpoints, and quota pauses.
 */
export function evaluateRunTimeLimit(input: {
  startedAtMs: number | null;
  pausedTotalMs: number;
  nowMs: number;
  maxRunDurationMs: number | null;
}): RunTimeLimitEvaluation {
  if (input.startedAtMs === null) {
    return {
      exceeded: false,
      activeElapsedMs: 0,
      limitMs: input.maxRunDurationMs,
    };
  }
  const rawElapsed = Math.max(0, input.nowMs - input.startedAtMs);
  const paused = Math.max(0, input.pausedTotalMs);
  const activeElapsedMs = Math.max(0, rawElapsed - paused);

  if (input.maxRunDurationMs === null) {
    return {
      exceeded: false,
      activeElapsedMs,
      limitMs: null,
    };
  }

  return {
    exceeded: activeElapsedMs >= input.maxRunDurationMs,
    activeElapsedMs,
    limitMs: input.maxRunDurationMs,
  };
}

/**
 * Detects genuine stuck loops (repeating identical errors without progress)
 * so unlimited-duration runs stay productive instead of spinning forever.
 */
export function detectStuckLoop(input: {
  recentFailureSignatures: readonly string[];
  maxConsecutiveIdentical?: number;
}): StuckLoopCheckResult {
  const threshold = Math.max(2, input.maxConsecutiveIdentical ?? 3);
  const list = input.recentFailureSignatures;
  if (list.length < threshold) return { stuck: false };
  const tail = list.slice(list.length - threshold);
  const first = tail[0]?.trim();
  if (!first) return { stuck: false };
  if (tail.every((sig) => sig.trim() === first)) {
    return {
      stuck: true,
      reason: `Repeated identical failure (${threshold}x): ${first.slice(0, 160)}`,
    };
  }
  return { stuck: false };
}

export function renewLease(
  lease: TaskLease,
  nowMs: number,
  leaseDurationMs: number,
): TaskLease {
  return {
    ...lease,
    heartbeatAtMs: nowMs,
    expiresAtMs: nowMs + Math.max(15_000, leaseDurationMs),
  };
}

export function reclaimExpiredLeases(
  leases: readonly TaskLease[],
  nowMs: number,
): { active: TaskLease[]; expired: TaskLease[] } {
  const active: TaskLease[] = [];
  const expired: TaskLease[] = [];
  for (const lease of leases) {
    if (lease.expiresAtMs <= nowMs) {
      expired.push(lease);
    } else {
      active.push(lease);
    }
  }
  return { active, expired };
}

export function claimNextReadyTasks(input: {
  tasks: readonly TaskRecord[];
  activeLeases: readonly TaskLease[];
  budget: Pick<RunBudgetConfig, 'maxConcurrentAgents' | 'heartbeatLeaseMs'>;
  nowMs: number;
  workerId: string;
  availableAgents?: ReadonlySet<AgentId>;
  waivedTaskIds?: ReadonlySet<string>;
}): { claimed: TaskRecord[]; newLeases: TaskLease[]; expiredLeases: TaskLease[] } {
  const { active, expired } = reclaimExpiredLeases(input.activeLeases, input.nowMs);
  const availableSlots = Math.max(0, input.budget.maxConcurrentAgents - active.length);
  if (availableSlots === 0) {
    return { claimed: [], newLeases: [], expiredLeases: expired };
  }

  const leasedIds = new Set(active.map((l) => l.taskId));
  const taskById = new Map<string, TaskRecord>(input.tasks.map((t) => [t.taskId, t]));

  const eligible = sortReadyTasks(
    input.tasks.filter((task) => {
      if (leasedIds.has(task.taskId)) return false;
      if (task.status !== 'QUEUED' && task.status !== 'READY') return false;
      if (task.attemptCount >= task.maxAttempts) return false;
      if (input.availableAgents && !input.availableAgents.has(task.assignedAgent)) return false;
      return areDependenciesSatisfied(task, taskById, input.waivedTaskIds);
    }),
  );

  const claimed = eligible.slice(0, availableSlots);
  const newLeases: TaskLease[] = claimed.map((task) => ({
    taskId: task.taskId,
    workerId: input.workerId,
    leasedAtMs: input.nowMs,
    heartbeatAtMs: input.nowMs,
    expiresAtMs: input.nowMs + Math.max(15_000, input.budget.heartbeatLeaseMs),
  }));

  return { claimed, newLeases, expiredLeases: expired };
}
