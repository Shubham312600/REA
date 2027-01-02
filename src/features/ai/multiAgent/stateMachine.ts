import type { RunStatus, TaskStatus } from './types.ts';

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>([
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
]);

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]);

export const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  CREATED: ['PLANNING', 'CANCELLED', 'FAILED'],
  PLANNING: ['PLAN_VALIDATION', 'PAUSED', 'CANCELLED', 'FAILED'],
  PLAN_VALIDATION: ['EXECUTING', 'NEEDS_CLARIFICATION', 'PLANNING', 'CANCELLED', 'FAILED'],
  NEEDS_CLARIFICATION: ['PLANNING', 'EXECUTING', 'CANCELLED', 'FAILED'],
  EXECUTING: [
    'WAITING_FOR_AGENTS',
    'REVIEW',
    'TESTING',
    'WAITING_FOR_APPROVAL',
    'PAUSED',
    'FINALIZING',
    'CANCELLED',
    'FAILED',
  ],
  WAITING_FOR_AGENTS: [
    'EXECUTING',
    'REVIEW',
    'TESTING',
    'WAITING_FOR_APPROVAL',
    'PAUSED',
    'FINALIZING',
    'CANCELLED',
    'FAILED',
  ],
  REVIEW: [
    'EXECUTING',
    'TESTING',
    'WAITING_FOR_APPROVAL',
    'PAUSED',
    'FINALIZING',
    'CANCELLED',
    'FAILED',
  ],
  TESTING: [
    'EXECUTING',
    'REVIEW',
    'WAITING_FOR_APPROVAL',
    'PAUSED',
    'FINALIZING',
    'CANCELLED',
    'FAILED',
  ],
  WAITING_FOR_APPROVAL: [
    'EXECUTING',
    'REVIEW',
    'TESTING',
    'PAUSED',
    'CANCELLED',
    'FAILED',
  ],
  PAUSED: [
    'PLANNING',
    'EXECUTING',
    'WAITING_FOR_AGENTS',
    'REVIEW',
    'TESTING',
    'WAITING_FOR_APPROVAL',
    'CANCELLED',
    'FAILED',
  ],
  FINALIZING: ['COMPLETED', 'PARTIAL', 'PAUSED', 'CANCELLED', 'FAILED'],
  COMPLETED: [],
  PARTIAL: ['EXECUTING'],
  FAILED: ['EXECUTING'],
  CANCELLED: [],
};

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  QUEUED: ['READY', 'BLOCKED', 'CANCELLED'],
  READY: ['ASSIGNED', 'BLOCKED', 'CANCELLED'],
  ASSIGNED: ['RUNNING', 'READY', 'WAITING_FOR_APPROVAL', 'BLOCKED', 'CANCELLED'],
  RUNNING: [
    'WAITING_FOR_AGENT',
    'WAITING_FOR_APPROVAL',
    'REVIEW_REQUIRED',
    'TEST_REQUIRED',
    'COMPLETED',
    'FAILED',
    'READY',
    'BLOCKED',
    'CANCELLED',
  ],
  WAITING_FOR_AGENT: ['RUNNING', 'READY', 'BLOCKED', 'FAILED', 'CANCELLED'],
  WAITING_FOR_APPROVAL: ['RUNNING', 'READY', 'ASSIGNED', 'CANCELLED', 'FAILED'],
  REVIEW_REQUIRED: ['RUNNING', 'TEST_REQUIRED', 'COMPLETED', 'READY', 'FAILED', 'CANCELLED'],
  TEST_REQUIRED: ['RUNNING', 'COMPLETED', 'READY', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: ['READY', 'CANCELLED'],
  BLOCKED: ['READY', 'QUEUED', 'CANCELLED', 'FAILED'],
  CANCELLED: [],
};

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.has(status);
}

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  if (from === to) return false;
  return RUN_TRANSITIONS[from].includes(to);
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return false;
  return TASK_TRANSITIONS[from].includes(to);
}

export function transitionRunStatus(
  from: RunStatus,
  to: RunStatus,
  actor: 'orchestrator' | string,
): { ok: true; status: RunStatus } | { ok: false; reason: string } {
  if (actor !== 'orchestrator') {
    return {
      ok: false,
      reason: `Only deterministic orchestrator code can change run status (rejected actor "${actor}").`,
    };
  }
  if (!canTransitionRun(from, to)) {
    return {
      ok: false,
      reason: `Invalid run state transition: ${from} -> ${to}.`,
    };
  }
  return { ok: true, status: to };
}

export function transitionTaskStatus(
  from: TaskStatus,
  to: TaskStatus,
): { ok: true; status: TaskStatus } | { ok: false; reason: string } {
  if (!canTransitionTask(from, to)) {
    return {
      ok: false,
      reason: `Invalid task state transition: ${from} -> ${to}.`,
    };
  }
  return { ok: true, status: to };
}
