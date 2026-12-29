import {
  DEFAULT_WORKFORCE_TASK_BUDGET,
  buildHierarchicalTaskSummary,
  computeChildRollupStatus,
  computeFairAgedPriorityScore,
  computeTaskDepthAndRoot,
  getParentDepartmentForRole,
  getSpecialistRoleProfile,
  isTerminalWorkforceTaskStatus,
  planParentCancellation,
  validateTaskHierarchy,
  type SpecialistRoleId,
  type TaskPriority,
  type TaskStatus,
  type TaskTreeSummary,
  type WorkforceTaskBudget,
  type WorkforceTaskNode,
} from '../../src/features/ai/multiAgent/index.ts';
import type { WorkerPoolManager } from './workerPoolManager.ts';
import type { ProviderHealthTracker } from './providerHealth.ts';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';

export interface RegisterTaskInput {
  taskId: string;
  ownerId: string;
  runId: string;
  parentTaskId?: string | null;
  swarmId?: string | null;
  roleId: SpecialistRoleId;
  title: string;
  objective: string;
  priority?: TaskPriority;
  dependsOn?: string[];
  budget?: Partial<WorkforceTaskBudget>;
}

export interface ScheduleDecision {
  assigned: Array<{
    taskId: string;
    runId: string;
    workerId: string;
    roleId: SpecialistRoleId;
    score: number;
    scaledOut: boolean;
  }>;
  queuedCount: number;
  throttled: boolean;
  skipped: Array<{ taskId: string; reason: string }>;
}

const MAX_TASKS_PER_OWNER = 500;

/**
 * Dynamic Fair Task Allocator reusing the existing WorkerPoolManager and
 * ProviderHealthTracker (zero duplicate pools, queues, or orchestrators).
 * Supports parent/child tasks, dependency gating, starvation-free fairness/aging,
 * provider-aware backpressure, safe checkpoint+preemption, and subtree cancellation.
 */
export class DynamicTaskAllocator {
  private readonly tasksById = new Map<string, WorkforceTaskNode>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(
    private readonly workerPool: WorkerPoolManager,
    private readonly providerHealth?: ProviderHealthTracker,
    private readonly store?: MultiAgentStore,
  ) {}

  private trackWrite(promise: Promise<unknown> | undefined): void {
    if (!promise) return;
    const wrapped = promise
      .catch((err) => {
        console.warn(
          'DynamicTaskAllocator persistence error:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingWrites.delete(wrapped);
      });
    this.pendingWrites.add(wrapped);
  }

  private persistTask(task: WorkforceTaskNode): void {
    if (!this.store) return;
    this.trackWrite(
      this.store.upsertWorkforceTask({
        ...task,
        dependsOn: [...task.dependsOn],
        budget: { ...task.budget },
      }),
    );
  }

  async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const tasks = await this.store.listWorkforceTasks(ownerId ? { ownerId } : undefined);
    for (const t of tasks) {
      this.tasksById.set(t.taskId, {
        ...t,
        dependsOn: [...t.dependsOn],
        budget: { ...t.budget },
      });
    }
    return tasks.length;
  }

  registerTaskTree(
    ownerId: string,
    inputs: readonly RegisterTaskInput[],
    nowIso = new Date().toISOString(),
  ): { ok: true; tasks: WorkforceTaskNode[]; summary: TaskTreeSummary } | { ok: false; errors: string[] } {
    if (inputs.length === 0) {
      return { ok: false, errors: ['At least one task is required.'] };
    }

    const existingForOwner = this.listTasks({ ownerId });
    if (existingForOwner.length + inputs.length > MAX_TASKS_PER_OWNER) {
      return {
        ok: false,
        errors: [`Task limit exceeded for owner (${MAX_TASKS_PER_OWNER} max).`],
      };
    }

    const errors: string[] = [];
    const staged: WorkforceTaskNode[] = [];

    for (const raw of inputs) {
      if (raw.ownerId !== ownerId) {
        errors.push(`Task "${raw.taskId}" ownerId mismatch.`);
        continue;
      }
      const profile = getSpecialistRoleProfile(raw.roleId);
      if (!profile) {
        errors.push(`Unknown specialist role "${String(raw.roleId)}" for task "${raw.taskId}".`);
        continue;
      }
      const department = getParentDepartmentForRole(profile.roleId);
      const node: WorkforceTaskNode = {
        taskId: raw.taskId.trim(),
        ownerId,
        runId: raw.runId.trim(),
        parentTaskId: raw.parentTaskId?.trim() || null,
        rootTaskId: raw.taskId.trim(),
        depth: 0,
        swarmId: raw.swarmId?.trim() || null,
        department,
        roleId: profile.roleId,
        title: String(redactForPersistence(raw.title.trim())).slice(0, 180),
        objective: String(redactForPersistence(raw.objective.trim())).slice(0, 2000),
        priority: raw.priority ?? 'normal',
        status: 'READY',
        dependsOn: Array.from(new Set(raw.dependsOn ?? [])),
        assignedWorkerId: null,
        budget: {
          ...DEFAULT_WORKFORCE_TASK_BUDGET,
          ...(raw.budget ?? {}),
        },
        checkpointSummary: null,
        preemptCount: 0,
        enqueuedAt: nowIso,
        startedAt: null,
        completedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      staged.push(node);
    }

    if (errors.length > 0) return { ok: false, errors };

    // Validate combined hierarchy (existing owner tasks + newly staged tasks)
    const combinedMap = new Map<string, WorkforceTaskNode>();
    for (const ex of existingForOwner) combinedMap.set(ex.taskId, ex);
    for (const st of staged) {
      if (combinedMap.has(st.taskId)) {
        return { ok: false, errors: [`Task ID "${st.taskId}" already exists for this owner.`] };
      }
      combinedMap.set(st.taskId, st);
    }

    const validation = validateTaskHierarchy(Array.from(combinedMap.values()));
    if (!validation.ok) return { ok: false, errors: validation.errors };

    for (const node of staged) {
      const { depth, rootTaskId } = computeTaskDepthAndRoot(node.taskId, combinedMap);
      node.depth = depth;
      node.rootTaskId = rootTaskId;
      this.tasksById.set(node.taskId, node);
      this.persistTask(node);
    }

    const runId = staged[0]!.runId;
    return {
      ok: true,
      tasks: staged,
      summary: this.getTaskTreeSummary(ownerId, runId),
    };
  }

  getTask(ownerId: string, taskId: string): WorkforceTaskNode | null {
    const t = this.tasksById.get(taskId);
    if (!t || t.ownerId !== ownerId) return null;
    return { ...t, dependsOn: [...t.dependsOn], budget: { ...t.budget } };
  }

  listTasks(query: {
    ownerId: string;
    runId?: string;
    parentTaskId?: string | null;
    status?: TaskStatus;
  }): WorkforceTaskNode[] {
    const out: WorkforceTaskNode[] = [];
    for (const t of this.tasksById.values()) {
      if (t.ownerId !== query.ownerId) continue;
      if (query.runId && t.runId !== query.runId) continue;
      if (query.parentTaskId !== undefined && t.parentTaskId !== query.parentTaskId) continue;
      if (query.status && t.status !== query.status) continue;
      out.push({ ...t, dependsOn: [...t.dependsOn], budget: { ...t.budget } });
    }
    return out;
  }

  getTaskTreeSummary(ownerId: string, runId?: string): TaskTreeSummary {
    return buildHierarchicalTaskSummary(this.listTasks({ ownerId, runId }));
  }

  transitionTaskStatus(input: {
    ownerId: string;
    taskId: string;
    nextStatus: TaskStatus;
    nowIso?: string;
  }): { ok: true; task: WorkforceTaskNode } | { ok: false; code: string; reason: string } {
    const task = this.tasksById.get(input.taskId);
    if (!task) return { ok: false, code: 'NOT_FOUND', reason: `Task "${input.taskId}" not found.` };
    if (task.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Task belongs to another owner.' };
    }

    if (input.nextStatus === 'COMPLETED') {
      const children = this.listTasks({ ownerId: input.ownerId, parentTaskId: task.taskId });
      const rollup = computeChildRollupStatus(task, children);
      if (!rollup.canCompleteParent) {
        return {
          ok: false,
          code: 'INCOMPLETE_CHILDREN',
          reason: rollup.reason ?? 'Parent task cannot complete while children remain incomplete.',
        };
      }
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    task.status = input.nextStatus;
    task.updatedAt = nowIso;
    if (input.nextStatus === 'RUNNING' && !task.startedAt) task.startedAt = nowIso;
    if (isTerminalWorkforceTaskStatus(input.nextStatus)) {
      task.completedAt = nowIso;
    }
    this.persistTask(task);
    return { ok: true, task: { ...task, dependsOn: [...task.dependsOn], budget: { ...task.budget } } };
  }

  async preemptAndCheckpointTask(input: {
    ownerId: string;
    taskId: string;
    checkpointSummary: string;
    reason?: string;
    nowIso?: string;
  }): Promise<
    | { ok: true; task: WorkforceTaskNode; releasedWorkerId: string | null }
    | { ok: false; code: string; reason: string }
  > {
    const task = this.tasksById.get(input.taskId);
    if (!task) return { ok: false, code: 'NOT_FOUND', reason: `Task "${input.taskId}" not found.` };
    if (task.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Task belongs to another owner.' };
    }
    if (isTerminalWorkforceTaskStatus(task.status)) {
      return { ok: false, code: 'ALREADY_TERMINAL', reason: `Task "${task.taskId}" is already ${task.status}.` };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const releasedWorkerId = task.assignedWorkerId;
    if (releasedWorkerId) {
      await this.workerPool.releaseWorker({
        ownerId: input.ownerId,
        workerId: releasedWorkerId,
        finalStatus: 'preempted',
        reason: input.reason ?? `Preempted with checkpoint for task ${task.taskId}`,
        nowIso,
      });
    }

    task.assignedWorkerId = null;
    task.status = 'READY';
    task.preemptCount += 1;
    task.checkpointSummary = String(redactForPersistence(input.checkpointSummary.trim())).slice(0, 2000);
    task.updatedAt = nowIso;
    this.persistTask(task);

    return {
      ok: true,
      task: { ...task, dependsOn: [...task.dependsOn], budget: { ...task.budget } },
      releasedWorkerId,
    };
  }

  async cancelTaskSubtree(input: {
    ownerId: string;
    taskId: string;
    reason?: string;
    nowIso?: string;
  }): Promise<{ ok: true; cancelledTaskIds: string[]; releasedWorkerIds: string[] } | { ok: false; code: string; reason: string }> {
    const root = this.tasksById.get(input.taskId);
    if (!root) return { ok: false, code: 'NOT_FOUND', reason: `Task "${input.taskId}" not found.` };
    if (root.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Task belongs to another owner.' };
    }

    const ownerTasks = this.listTasks({ ownerId: input.ownerId });
    const toCancel = planParentCancellation(ownerTasks, input.taskId);
    const nowIso = input.nowIso ?? new Date().toISOString();
    const releasedWorkerIds: string[] = [];

    for (const id of toCancel) {
      const node = this.tasksById.get(id);
      if (!node) continue;
      if (node.assignedWorkerId) {
        await this.workerPool.releaseWorker({
          ownerId: input.ownerId,
          workerId: node.assignedWorkerId,
          finalStatus: 'cancelled',
          reason: input.reason ?? `Cancelled with parent ${input.taskId}`,
          nowIso,
        });
        releasedWorkerIds.push(node.assignedWorkerId);
        node.assignedWorkerId = null;
      }
      node.status = 'CANCELLED';
      node.completedAt = nowIso;
      node.updatedAt = nowIso;
      this.persistTask(node);
    }

    return { ok: true, cancelledTaskIds: toCancel, releasedWorkerIds };
  }

  async scheduleNext(input: {
    ownerId: string;
    maxAssignments?: number;
    providerThrottled?: boolean;
    nowMs?: number;
    allowDynamicScale?: boolean;
  }): Promise<ScheduleDecision> {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const maxAssignments = Math.max(1, Math.min(20, Math.floor(input.maxAssignments ?? 4)));
    const ownerTasks = this.listTasks({ ownerId: input.ownerId });
    const byId = new Map(ownerTasks.map((t) => [t.taskId, t]));

    const eligible = ownerTasks.filter((t) => {
      if (t.status !== 'QUEUED' && t.status !== 'READY') return false;
      if (t.assignedWorkerId !== null) return false;
      return t.dependsOn.every((depId) => byId.get(depId)?.status === 'COMPLETED');
    });

    if (input.providerThrottled && eligible.length > 0) {
      return {
        assigned: [],
        queuedCount: eligible.length,
        throttled: true,
        skipped: eligible.map((t) => ({
          taskId: t.taskId,
          reason: 'Provider quota cooldown or backpressure active; task remains queued safely.',
        })),
      };
    }

    const activeByRun = new Map<string, number>();
    for (const t of ownerTasks) {
      if (t.status === 'RUNNING' || t.status === 'ASSIGNED') {
        activeByRun.set(t.runId, (activeByRun.get(t.runId) ?? 0) + 1);
      }
    }

    const assigned: ScheduleDecision['assigned'] = [];
    const skipped: ScheduleDecision['skipped'] = [];
    const remaining: WorkforceTaskNode[] = [];
    let quotaThrottledAny = false;

    for (const candidate of eligible) {
      const parentAgentId = getSpecialistRoleProfile(candidate.roleId)?.parentAgentId;
      if (
        this.providerHealth &&
        parentAgentId &&
        this.providerHealth.isAgentQuotaPaused(parentAgentId, nowMs)
      ) {
        quotaThrottledAny = true;
        const waitSec = this.providerHealth.getRemainingCooldownSeconds(parentAgentId, nowMs);
        skipped.push({
          taskId: candidate.taskId,
          reason: `Parent agent "${parentAgentId}" is in quota cooldown (${waitSec}s remaining); sibling agents remain unblocked.`,
        });
        continue;
      }
      remaining.push(candidate);
    }

    for (let slot = 0; slot < maxAssignments && remaining.length > 0; slot++) {
      // Re-score dynamically on each pick so run fairness updates immediately
      remaining.sort((a, b) => {
        const sa = computeFairAgedPriorityScore(a, nowMs, {
          activeCountForRun: activeByRun.get(a.runId) ?? 0,
        });
        const sb = computeFairAgedPriorityScore(b, nowMs, {
          activeCountForRun: activeByRun.get(b.runId) ?? 0,
        });
        if (sb !== sa) return sb - sa;
        return a.enqueuedAt.localeCompare(b.enqueuedAt) || a.taskId.localeCompare(b.taskId);
      });

      const candidate = remaining.shift()!;
      const score = computeFairAgedPriorityScore(candidate, nowMs, {
        activeCountForRun: activeByRun.get(candidate.runId) ?? 0,
      });

      const acquired = await this.workerPool.acquireWorker({
        ownerId: input.ownerId,
        runId: candidate.runId,
        taskId: candidate.taskId,
        roleId: candidate.roleId,
        reason: `Fair scheduler assigned (score=${score}, priority=${candidate.priority}).`,
        allowDynamicScale: input.allowDynamicScale,
        nowIso,
      });

      if (!acquired.ok) {
        skipped.push({ taskId: candidate.taskId, reason: acquired.reason });
        if (acquired.code === 'GLOBAL_CAPACITY_CEILING') break;
        continue;
      }

      const stored = this.tasksById.get(candidate.taskId);
      if (stored) {
        stored.assignedWorkerId = acquired.worker.workerId;
        stored.status = 'ASSIGNED';
        stored.updatedAt = nowIso;
        this.persistTask(stored);
      }
      activeByRun.set(candidate.runId, (activeByRun.get(candidate.runId) ?? 0) + 1);
      assigned.push({
        taskId: candidate.taskId,
        runId: candidate.runId,
        workerId: acquired.worker.workerId,
        roleId: candidate.roleId,
        score,
        scaledOut: acquired.scaledOut,
      });
    }

    return {
      assigned,
      queuedCount: Math.max(0, eligible.length - assigned.length),
      throttled: quotaThrottledAny,
      skipped,
    };
  }
}
