import { getAgentDefinition } from './agentRegistry.ts';
import { formatDuration, getLiveElapsedMs } from './timeTracker.ts';
import {
  CORE_AGENT_IDS,
  type AgentId,
  type AgentMode,
  type AutonomyLevel,
  type RunRecord,
  type RunStatus,
  type TaskRecord,
  type TaskStatus,
} from './types.ts';

export interface AutonomyOption {
  level: AutonomyLevel;
  label: string;
  shortLabel: string;
  description: string;
}

export const AUTONOMY_OPTIONS: readonly AutonomyOption[] = [
  { level: 0, label: '0 · Read-Only', shortLabel: 'L0 Read-Only', description: 'Explain and plan only; no file or tool mutations.' },
  { level: 1, label: '1 · Safe Inspect', shortLabel: 'L1 Inspect', description: 'Run read-only inspection and search tools automatically.' },
  { level: 2, label: '2 · Scoped Edit', shortLabel: 'L2 Scoped Edit', description: 'Allow working-copy edits inside the active APK project.' },
  { level: 3, label: '3 · Supervised Action', shortLabel: 'L3 Supervised', description: 'Require human single-use approval for sensitive actions.' },
  { level: 4, label: '4 · Compile & Build', shortLabel: 'L4 Compile', description: 'Edit working copies and automatically compile, align, sign, and verify APKs on the Codespace worker.' },
];

export const SIGNING_PROFILE_PRESETS = [
  { id: 'debug', label: 'debug (default worker profile)' },
  { id: 'release', label: 'release (worker release profile)' },
] as const;

export function getAutonomyOption(level: AutonomyLevel): AutonomyOption {
  return AUTONOMY_OPTIONS.find((opt) => opt.level === level) ?? AUTONOMY_OPTIONS[1];
}

export interface AgentModeOption {
  mode: AgentMode;
  label: string;
  description: string;
}

export const AGENT_MODE_OPTIONS: readonly AgentModeOption[] = [
  { mode: 'auto', label: 'Auto', description: 'Lead AI answers simple lookups or recruits specialists as needed.' },
  { mode: 'single', label: 'Single', description: 'Fast single-agent execution via Lead AI only.' },
  { mode: 'multi', label: 'Multi', description: 'All 5 agents run simultaneously with independent review and verification.' },
];

export type StatusTone = 'neutral' | 'active' | 'ready' | 'caution' | 'error';

export function getRunStatusTone(status: RunStatus): StatusTone {
  switch (status) {
    case 'COMPLETED':
      return 'ready';
    case 'PARTIAL':
    case 'PAUSED':
    case 'WAITING_FOR_APPROVAL':
      return 'caution';
    case 'FAILED':
    case 'CANCELLED':
      return 'error';
    case 'PLANNING':
    case 'PLAN_VALIDATION':
    case 'EXECUTING':
    case 'FINALIZING':
      return 'active';
    default:
      return 'neutral';
  }
}

export function formatRunStatusLabel(status: RunStatus): string {
  switch (status) {
    case 'PLAN_VALIDATION':
      return 'Validating Plan';
    case 'WAITING_FOR_APPROVAL':
      return 'Awaiting Approval';
    default:
      return status.charAt(0) + status.slice(1).toLowerCase();
  }
}

export function getTaskStatusTone(status: TaskStatus): StatusTone {
  switch (status) {
    case 'COMPLETED':
      return 'ready';
    case 'RUNNING':
      return 'active';
    case 'BLOCKED':
    case 'WAITING_FOR_APPROVAL':
    case 'WAITING_FOR_AGENT':
      return 'caution';
    case 'FAILED':
    case 'CANCELLED':
      return 'error';
    default:
      return 'neutral';
  }
}

export interface LiveAgentCardModel {
  agentId: AgentId;
  displayName: string;
  roleSummary: string;
  status: 'idle' | 'running' | 'completed' | 'failed' | 'queued';
  taskCount: number;
  completedCount: number;
  failedCount: number;
  activeMs: number;
  pausedMs: number;
  queueWaitMs: number;
  formattedActive: string;
  formattedPaused: string;
  activeTaskTitle: string | null;
}

/**
 * Computes live per-agent status cards for all 5 core agents (never fake values).
 * Running tasks add live elapsed delta since lastHeartbeatAt/startedAt to activeMs;
 * paused time stays strictly separated in pausedMs.
 */
export function computeLiveAgentCards(
  tasks: readonly TaskRecord[],
  nowMs: number = Date.now(),
): LiveAgentCardModel[] {
  return CORE_AGENT_IDS.map((agentId) => {
    const def = getAgentDefinition(agentId);
    const assigned = tasks.filter((t) => t.assignedAgent === agentId);
    let activeMs = 0;
    let pausedMs = 0;
    let queueWaitMs = 0;
    let completedCount = 0;
    let failedCount = 0;
    let runningTask: TaskRecord | undefined;
    let queuedCount = 0;

    for (const t of assigned) {
      const baseActive = t.timing?.activeDurationMs ?? 0;
      const liveDelta =
        t.status === 'RUNNING'
          ? getLiveElapsedMs(t.timing?.lastHeartbeatAt ?? t.timing?.startedAt, nowMs)
          : 0;
      activeMs += baseActive + liveDelta;
      pausedMs += t.timing?.pausedDurationMs ?? 0;
      queueWaitMs += t.timing?.queueWaitMs ?? 0;

      if (t.status === 'RUNNING') runningTask = t;
      else if (t.status === 'COMPLETED') completedCount += 1;
      else if (t.status === 'FAILED') failedCount += 1;
      else if (
        t.status === 'READY' ||
        t.status === 'QUEUED' ||
        t.status === 'ASSIGNED' ||
        t.status === 'BLOCKED' ||
        t.status === 'WAITING_FOR_APPROVAL' ||
        t.status === 'WAITING_FOR_AGENT'
      ) {
        queuedCount += 1;
      }
    }

    const status: LiveAgentCardModel['status'] = runningTask
      ? 'running'
      : failedCount > 0 && completedCount < assigned.length
        ? 'failed'
        : queuedCount > 0
          ? 'queued'
          : completedCount > 0
            ? 'completed'
            : 'idle';

    return {
      agentId,
      displayName: def.displayName,
      roleSummary: def.description,
      status,
      taskCount: assigned.length,
      completedCount,
      failedCount,
      activeMs,
      pausedMs,
      queueWaitMs,
      formattedActive: formatDuration(activeMs),
      formattedPaused: formatDuration(pausedMs),
      activeTaskTitle: runningTask?.title ?? null,
    };
  });
}

export interface LiveRunTimingTotals {
  totalElapsedMs: number;
  totalActiveMs: number;
  totalPausedMs: number;
  formattedElapsed: string;
  formattedActive: string;
  formattedPaused: string;
}

export function computeLiveRunTimingTotals(
  run: RunRecord | null,
  tasks: readonly TaskRecord[],
  nowMs: number = Date.now(),
): LiveRunTimingTotals {
  if (!run) {
    return {
      totalElapsedMs: 0,
      totalActiveMs: 0,
      totalPausedMs: 0,
      formattedElapsed: '0ms',
      formattedActive: '0ms',
      formattedPaused: '0ms',
    };
  }
  const createdMs = Date.parse(run.createdAt);
  const completedMs = run.completedAt ? Date.parse(run.completedAt) : NaN;
  const endMs = Number.isFinite(completedMs) ? completedMs : nowMs;
  const totalElapsedMs = Number.isFinite(createdMs) ? Math.max(0, endMs - createdMs) : 0;

  let totalActiveMs = 0;
  let totalPausedMs = 0;
  for (const t of tasks) {
    const liveDelta =
      t.status === 'RUNNING'
        ? getLiveElapsedMs(t.timing?.lastHeartbeatAt ?? t.timing?.startedAt, nowMs)
        : 0;
    totalActiveMs += (t.timing?.activeDurationMs ?? 0) + liveDelta;
    totalPausedMs += t.timing?.pausedDurationMs ?? 0;
  }

  return {
    totalElapsedMs,
    totalActiveMs,
    totalPausedMs,
    formattedElapsed: formatDuration(totalElapsedMs),
    formattedActive: formatDuration(totalActiveMs),
    formattedPaused: formatDuration(totalPausedMs),
  };
}

export interface CompileTaskSummary {
  taskId: string;
  title: string;
  status: TaskStatus;
  tone: StatusTone;
  statusLabel: string;
  activeMs: number;
  formattedActive: string;
  signingProfileId: string;
  waitsOn: string[];
  lastError: string | null;
}

export function getCompileTaskSummary(
  run: RunRecord | null,
  tasks: readonly TaskRecord[],
  nowMs: number = Date.now(),
): CompileTaskSummary | null {
  const compileTask = tasks.find((t) => t.taskId === 'task_dev_compile');
  if (!compileTask) return null;
  const baseActive = compileTask.timing?.activeDurationMs ?? 0;
  const liveDelta =
    compileTask.status === 'RUNNING'
      ? getLiveElapsedMs(compileTask.timing?.lastHeartbeatAt ?? compileTask.timing?.startedAt, nowMs)
      : 0;
  const activeMs = baseActive + liveDelta;
  const statusLabel =
    compileTask.status === 'WAITING_FOR_APPROVAL'
      ? 'Awaiting Approval'
      : compileTask.status === 'WAITING_FOR_AGENT'
        ? 'Waiting'
        : compileTask.status.charAt(0) + compileTask.status.slice(1).toLowerCase();

  return {
    taskId: compileTask.taskId,
    title: compileTask.title,
    status: compileTask.status,
    tone: getTaskStatusTone(compileTask.status),
    statusLabel,
    activeMs,
    formattedActive: formatDuration(activeMs),
    signingProfileId: run?.preferences.signingProfileId?.trim() || 'debug',
    waitsOn: [...compileTask.dependsOn],
    lastError: compileTask.lastError ?? null,
  };
}

