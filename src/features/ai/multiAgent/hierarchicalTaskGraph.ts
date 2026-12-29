import type { TaskPriority, TaskStatus } from './types.ts';
import type { SpecialistDepartmentId, SpecialistRoleId } from './workforceContracts.ts';

export interface WorkforceTaskBudget {
  maxModelCalls: number;
  maxTokens: number;
  maxDurationMs: number;
  maxRetries: number;
  maxWorkers: number;
}

export const DEFAULT_WORKFORCE_TASK_BUDGET: WorkforceTaskBudget = {
  maxModelCalls: 12,
  maxTokens: 120_000,
  maxDurationMs: 15 * 60_000,
  maxRetries: 2,
  maxWorkers: 1,
};

export interface WorkforceTaskNode {
  taskId: string;
  ownerId: string;
  runId: string;
  parentTaskId: string | null;
  rootTaskId: string;
  depth: number;
  swarmId: string | null;
  department: SpecialistDepartmentId;
  roleId: SpecialistRoleId;
  title: string;
  objective: string;
  priority: TaskPriority;
  status: TaskStatus;
  dependsOn: string[];
  assignedWorkerId: string | null;
  budget: WorkforceTaskBudget;
  checkpointSummary: string | null;
  preemptCount: number;
  enqueuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskHierarchyValidationResult {
  ok: boolean;
  errors: string[];
}

export interface TaskTreeSummary {
  rootTaskIds: string[];
  childrenByParent: Record<string, string[]>;
  depthByTaskId: Record<string, number>;
  readyTaskIds: string[];
  blockedTaskIds: string[];
  incompleteParentIds: string[];
}

export interface ChildRollupResult {
  canCompleteParent: boolean;
  suggestedStatus: TaskStatus;
  incompleteChildIds: string[];
  failedChildIds: string[];
  reason?: string;
}

export const MAX_TASK_HIERARCHY_DEPTH = 8;

const TERMINAL_STATUSES = new Set<TaskStatus>(['COMPLETED', 'FAILED', 'CANCELLED']);

const PRIORITY_BASE_SCORE: Record<TaskPriority, number> = {
  critical: 100,
  high: 65,
  normal: 35,
  low: 10,
};

export function isTerminalWorkforceTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/**
 * Validates parent/child hierarchy links and dependency edges for self-references,
 * missing parents, cycles, and excessive nesting depth.
 */
export function validateTaskHierarchy(
  tasks: readonly Pick<WorkforceTaskNode, 'taskId' | 'parentTaskId' | 'dependsOn'>[],
): TaskHierarchyValidationResult {
  const errors: string[] = [];
  const byId = new Map<string, Pick<WorkforceTaskNode, 'taskId' | 'parentTaskId' | 'dependsOn'>>();

  for (const t of tasks) {
    if (!t.taskId.trim()) {
      errors.push('Task ID must be non-empty.');
      continue;
    }
    if (byId.has(t.taskId)) {
      errors.push(`Duplicate task ID "${t.taskId}".`);
    }
    byId.set(t.taskId, t);
  }

  // Validate parent references, self-parenting, cycles, and depth
  for (const t of byId.values()) {
    if (t.parentTaskId === t.taskId) {
      errors.push(`Task "${t.taskId}" cannot be its own parent.`);
      continue;
    }
    if (t.parentTaskId && !byId.has(t.parentTaskId)) {
      errors.push(`Task "${t.taskId}" references missing parent "${t.parentTaskId}".`);
      continue;
    }
    const seen = new Set<string>([t.taskId]);
    let cur = t.parentTaskId;
    let depth = 0;
    while (cur) {
      depth += 1;
      if (seen.has(cur)) {
        errors.push(`Parent/child cycle detected involving "${t.taskId}" -> "${cur}".`);
        break;
      }
      if (depth > MAX_TASK_HIERARCHY_DEPTH) {
        errors.push(`Task "${t.taskId}" exceeds maximum hierarchy depth (${MAX_TASK_HIERARCHY_DEPTH}).`);
        break;
      }
      seen.add(cur);
      cur = byId.get(cur)?.parentTaskId ?? null;
    }
  }

  // Validate dependency cycles via 3-color DFS
  const color = new Map<string, 0 | 1 | 2>();
  const dfsDep = (taskId: string) => {
    color.set(taskId, 1);
    const node = byId.get(taskId);
    for (const depId of node?.dependsOn ?? []) {
      if (depId === taskId) {
        errors.push(`Task "${taskId}" cannot depend on itself.`);
        continue;
      }
      if (!byId.has(depId)) continue; // external/prior run dependency allowed if pre-validated
      const st = color.get(depId) ?? 0;
      if (st === 1) {
        errors.push(`Dependency cycle detected between "${taskId}" and "${depId}".`);
      } else if (st === 0) {
        dfsDep(depId);
      }
    }
    color.set(taskId, 2);
  };
  for (const taskId of byId.keys()) {
    if ((color.get(taskId) ?? 0) === 0) dfsDep(taskId);
  }

  return { ok: errors.length === 0, errors };
}

export function computeTaskDepthAndRoot(
  taskId: string,
  byId: ReadonlyMap<string, Pick<WorkforceTaskNode, 'taskId' | 'parentTaskId'>>,
): { depth: number; rootTaskId: string } {
  let depth = 0;
  let curId = taskId;
  const seen = new Set<string>([taskId]);
  while (depth <= MAX_TASK_HIERARCHY_DEPTH) {
    const parentId = byId.get(curId)?.parentTaskId ?? null;
    if (!parentId || !byId.has(parentId) || seen.has(parentId)) break;
    seen.add(parentId);
    curId = parentId;
    depth += 1;
  }
  return { depth, rootTaskId: curId };
}

export function buildHierarchicalTaskSummary(
  tasks: readonly WorkforceTaskNode[],
): TaskTreeSummary {
  const byId = new Map<string, WorkforceTaskNode>(tasks.map((t) => [t.taskId, t]));
  const rootTaskIds: string[] = [];
  const childrenByParent: Record<string, string[]> = {};
  const depthByTaskId: Record<string, number> = {};
  const readyTaskIds: string[] = [];
  const blockedTaskIds: string[] = [];
  const incompleteParentIds: string[] = [];

  for (const t of tasks) {
    if (!t.parentTaskId || !byId.has(t.parentTaskId)) {
      rootTaskIds.push(t.taskId);
    } else {
      const list = childrenByParent[t.parentTaskId] ?? [];
      list.push(t.taskId);
      childrenByParent[t.parentTaskId] = list;
    }
    depthByTaskId[t.taskId] = computeTaskDepthAndRoot(t.taskId, byId).depth;
  }

  for (const t of tasks) {
    const depsMet = t.dependsOn.every((depId) => byId.get(depId)?.status === 'COMPLETED');
    if ((t.status === 'QUEUED' || t.status === 'READY') && depsMet) {
      readyTaskIds.push(t.taskId);
    } else if (!isTerminalWorkforceTaskStatus(t.status) && !depsMet) {
      blockedTaskIds.push(t.taskId);
    }

    const childIds = childrenByParent[t.taskId] ?? [];
    if (childIds.length > 0) {
      const hasIncompleteChild = childIds.some((cid) => byId.get(cid)?.status !== 'COMPLETED');
      if (hasIncompleteChild && !isTerminalWorkforceTaskStatus(t.status)) {
        incompleteParentIds.push(t.taskId);
      }
    }
  }

  return {
    rootTaskIds,
    childrenByParent,
    depthByTaskId,
    readyTaskIds,
    blockedTaskIds,
    incompleteParentIds,
  };
}

/**
 * Spec 16 invariant: a parent task cannot be marked COMPLETED while any child
 * task is still incomplete, failed, or blocked.
 */
export function computeChildRollupStatus(
  parent: Pick<WorkforceTaskNode, 'taskId' | 'status'>,
  directChildren: readonly Pick<WorkforceTaskNode, 'taskId' | 'status'>[],
): ChildRollupResult {
  if (directChildren.length === 0) {
    return {
      canCompleteParent: true,
      suggestedStatus: parent.status,
      incompleteChildIds: [],
      failedChildIds: [],
    };
  }

  const incompleteChildIds: string[] = [];
  const failedChildIds: string[] = [];

  for (const child of directChildren) {
    if (child.status === 'FAILED' || child.status === 'BLOCKED') {
      failedChildIds.push(child.taskId);
    }
    if (child.status !== 'COMPLETED') {
      incompleteChildIds.push(child.taskId);
    }
  }

  if (failedChildIds.length > 0) {
    return {
      canCompleteParent: false,
      suggestedStatus: 'BLOCKED',
      incompleteChildIds,
      failedChildIds,
      reason: `Parent "${parent.taskId}" cannot complete while child task(s) failed or are blocked: ${failedChildIds.join(', ')}.`,
    };
  }

  if (incompleteChildIds.length > 0) {
    return {
      canCompleteParent: false,
      suggestedStatus: 'WAITING_FOR_AGENT',
      incompleteChildIds,
      failedChildIds: [],
      reason: `Parent "${parent.taskId}" cannot complete while child task(s) remain incomplete: ${incompleteChildIds.join(', ')}.`,
    };
  }

  return {
    canCompleteParent: true,
    suggestedStatus: 'COMPLETED',
    incompleteChildIds: [],
    failedChildIds: [],
  };
}

/**
 * Collects a task and all non-terminal descendants in breadth-first order so
 * cancelling a parent cleanly cancels or checkpoints the entire subtree.
 */
export function planParentCancellation(
  tasks: readonly WorkforceTaskNode[],
  targetTaskId: string,
): string[] {
  const byParent = new Map<string, WorkforceTaskNode[]>();
  const byId = new Map<string, WorkforceTaskNode>();
  for (const t of tasks) {
    byId.set(t.taskId, t);
    if (t.parentTaskId) {
      const list = byParent.get(t.parentTaskId) ?? [];
      list.push(t);
      byParent.set(t.parentTaskId, list);
    }
  }
  const root = byId.get(targetTaskId);
  if (!root) return [];

  const out: string[] = [];
  const queue: WorkforceTaskNode[] = [root];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur.taskId)) continue;
    visited.add(cur.taskId);
    if (!isTerminalWorkforceTaskStatus(cur.status)) {
      out.push(cur.taskId);
    }
    for (const child of byParent.get(cur.taskId) ?? []) {
      queue.push(child);
    }
  }
  return out;
}

/**
 * Computes a fair, starvation-free priority score combining base priority,
 * wait-time aging (prevents indefinite starvation of low-priority tasks),
 * and a penalty when one run already monopolizes active worker slots.
 */
export function computeFairAgedPriorityScore(
  task: Pick<WorkforceTaskNode, 'priority' | 'enqueuedAt' | 'runId' | 'preemptCount'>,
  nowMs: number,
  options?: {
    activeCountForRun?: number;
    agingPointsPerMinute?: number;
    maxAgingBonus?: number;
    runFairnessPenaltyPerActive?: number;
  },
): number {
  const base = PRIORITY_BASE_SCORE[task.priority] ?? 35;
  const enqueuedMs = Date.parse(task.enqueuedAt);
  const waitMinutes = Number.isFinite(enqueuedMs)
    ? Math.max(0, (nowMs - enqueuedMs) / 60_000)
    : 0;
  const agingPerMin = options?.agingPointsPerMinute ?? 4;
  const maxAging = options?.maxAgingBonus ?? 120;
  const agingBonus = Math.min(maxAging, waitMinutes * agingPerMin);
  const preemptBoost = Math.min(40, task.preemptCount * 10);
  const runPenalty = (options?.activeCountForRun ?? 0) * (options?.runFairnessPenaltyPerActive ?? 12);

  return Math.round((base + agingBonus + preemptBoost - runPenalty) * 100) / 100;
}
