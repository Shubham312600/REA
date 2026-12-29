import {
  getSpecialistRoleProfile,
  type SpecialistRoleId,
  type WorkforceTaskBudget,
} from '../../src/features/ai/multiAgent/index.ts';
import type { WorkerPoolManager } from './workerPoolManager.ts';
import type { DynamicTaskAllocator } from './dynamicAllocator.ts';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';

export const SWARM_STATUSES = [
  'proposed',
  'validated',
  'active',
  'integrating',
  'reviewing',
  'dissolved',
  'cancelled',
  'expired',
] as const;

export type SwarmStatus = (typeof SWARM_STATUSES)[number];

export interface SwarmEligibilityInput {
  workPackageCount: number;
  roleIds: readonly SpecialistRoleId[];
  isSingleFileOrSimpleQuestion?: boolean;
  isMostlySequential?: boolean;
  hasIntegrationAndReviewPlan: boolean;
  maxWorkers: number;
  ttlMs: number;
}

export interface SwarmEligibilityResult {
  eligible: boolean;
  reasons: string[];
  clampedMaxWorkers: number;
}

export interface TaskSwarmRecord {
  swarmId: string;
  ownerId: string;
  runId: string;
  parentTaskId: string;
  coordinatorWorkerId: string | null;
  purpose: string;
  status: SwarmStatus;
  maxWorkers: number;
  requestedRoleIds: SpecialistRoleId[];
  memberWorkerIds: string[];
  memberHistory: Array<{
    workerId: string;
    roleId: SpecialistRoleId;
    joinedAt: string;
    releasedAt: string | null;
  }>;
  budget: WorkforceTaskBudget;
  deadlineAt: string;
  dissolvedAt: string | null;
  finalSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

const TERMINAL_SWARM_STATUSES = new Set<SwarmStatus>(['dissolved', 'cancelled', 'expired']);
export const MAX_SWARM_WORKERS = 8;
export const MIN_SWARM_WORKERS = 2;
export const MAX_SWARM_TTL_MS = 4 * 60 * 60_000; // 4 hours ceiling
export const DEFAULT_SWARM_TTL_MS = 30 * 60_000;

/**
 * Enforces Spec Section 7 Task Swarm creation rules:
 * Rejects one-file edits, simple questions, mostly sequential tasks,
 * single-discipline teams, and plans without clear integration/review ownership.
 */
export function evaluateSwarmEligibility(input: SwarmEligibilityInput): SwarmEligibilityResult {
  const reasons: string[] = [];

  if (input.isSingleFileOrSimpleQuestion) {
    reasons.push('Swarms cannot be created for a one-file change or simple question.');
  }
  if (input.isMostlySequential) {
    reasons.push('Swarms should not be created for mostly sequential tasks.');
  }
  if (input.workPackageCount < 2) {
    reasons.push('A swarm requires at least 2 independent work packages.');
  }

  const validRoles = input.roleIds.filter((r) => Boolean(getSpecialistRoleProfile(r)));
  const uniqueRoles = new Set(validRoles);
  if (uniqueRoles.size < 2) {
    reasons.push('A swarm requires at least 2 distinct specialist roles or disciplines.');
  }
  if (!input.hasIntegrationAndReviewPlan) {
    reasons.push('A clear integration and review plan is required before forming a swarm.');
  }
  if (!Number.isFinite(input.ttlMs) || input.ttlMs < 60_000) {
    reasons.push('Swarm deadline TTL must be at least 60 seconds.');
  }
  if (input.ttlMs > MAX_SWARM_TTL_MS) {
    reasons.push(`Swarm deadline TTL cannot exceed ${MAX_SWARM_TTL_MS / 60_000} minutes.`);
  }

  const clampedMaxWorkers = Math.max(
    MIN_SWARM_WORKERS,
    Math.min(MAX_SWARM_WORKERS, Math.floor(input.maxWorkers || 4)),
  );

  return {
    eligible: reasons.length === 0,
    reasons,
    clampedMaxWorkers,
  };
}

/**
 * Manages temporary Task Swarms reusing the existing WorkerPoolManager and
 * DynamicTaskAllocator. Swarms are temporary teams — never new permanent core
 * agents or departments — and always dissolve cleanly back into the pool.
 */
export class SwarmManager {
  private readonly swarms = new Map<string, TaskSwarmRecord>();
  private readonly pendingWrites = new Set<Promise<unknown>>();
  private seq = 0;

  constructor(
    private readonly workerPool: WorkerPoolManager,
    private readonly allocator?: DynamicTaskAllocator,
    private readonly store?: MultiAgentStore,
  ) {}

  private trackWrite(promise: Promise<unknown> | undefined): void {
    if (!promise) return;
    const wrapped = promise
      .catch((err) => {
        console.warn(
          'SwarmManager persistence error:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingWrites.delete(wrapped);
      });
    this.pendingWrites.add(wrapped);
  }

  private persistSwarm(swarm: TaskSwarmRecord): void {
    if (!this.store) return;
    this.trackWrite(
      this.store.upsertTaskSwarm({
        ...swarm,
        requestedRoleIds: [...swarm.requestedRoleIds],
        memberWorkerIds: [...swarm.memberWorkerIds],
        memberHistory: swarm.memberHistory.map((m) => ({ ...m })),
        budget: { ...swarm.budget },
      }),
    );
  }

  async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const rows = await this.store.listTaskSwarms(ownerId ? { ownerId } : undefined);
    for (const r of rows) {
      const b = r.budget as Partial<WorkforceTaskBudget>;
      this.swarms.set(r.swarmId, {
        ...r,
        status: r.status as SwarmStatus,
        requestedRoleIds: [...r.requestedRoleIds],
        memberWorkerIds: [...r.memberWorkerIds],
        memberHistory: r.memberHistory.map((m) => ({ ...m })),
        budget: {
          maxModelCalls: Math.max(1, Number(b.maxModelCalls ?? 24)),
          maxTokens: Math.max(1000, Number(b.maxTokens ?? 250_000)),
          maxDurationMs: Math.max(1000, Number(b.maxDurationMs ?? DEFAULT_SWARM_TTL_MS)),
          maxRetries: Math.max(0, Number(b.maxRetries ?? 2)),
          maxWorkers: Math.max(1, Number(b.maxWorkers ?? r.maxWorkers)),
        },
      });
    }
    return rows.length;
  }

  private nextId(): string {
    this.seq += 1;
    return `swm_${Date.now()}_${this.seq}`;
  }

  private clone(rec: TaskSwarmRecord): TaskSwarmRecord {
    return {
      ...rec,
      requestedRoleIds: [...rec.requestedRoleIds],
      memberWorkerIds: [...rec.memberWorkerIds],
      memberHistory: rec.memberHistory.map((m) => ({ ...m })),
      budget: { ...rec.budget },
    };
  }

  proposeSwarm(input: {
    ownerId: string;
    runId: string;
    parentTaskId: string;
    purpose: string;
    roleIds: SpecialistRoleId[];
    workPackageCount: number;
    isSingleFileOrSimpleQuestion?: boolean;
    isMostlySequential?: boolean;
    hasIntegrationAndReviewPlan: boolean;
    maxWorkers?: number;
    ttlMs?: number;
    budget?: Partial<WorkforceTaskBudget>;
    nowMs?: number;
  }): { ok: true; swarm: TaskSwarmRecord } | { ok: false; code: string; reasons: string[] } {
    const nowMs = input.nowMs ?? Date.now();
    const ttlMs = input.ttlMs ?? DEFAULT_SWARM_TTL_MS;
    const maxWorkers = input.maxWorkers ?? Math.min(MAX_SWARM_WORKERS, Math.max(2, input.roleIds.length));

    const check = evaluateSwarmEligibility({
      workPackageCount: input.workPackageCount,
      roleIds: input.roleIds,
      isSingleFileOrSimpleQuestion: input.isSingleFileOrSimpleQuestion,
      isMostlySequential: input.isMostlySequential,
      hasIntegrationAndReviewPlan: input.hasIntegrationAndReviewPlan,
      maxWorkers,
      ttlMs,
    });
    if (!check.eligible) {
      return { ok: false, code: 'SWARM_INELIGIBLE', reasons: check.reasons };
    }

    const nowIso = new Date(nowMs).toISOString();
    const swarmId = this.nextId();
    const record: TaskSwarmRecord = {
      swarmId,
      ownerId: input.ownerId,
      runId: input.runId,
      parentTaskId: input.parentTaskId,
      coordinatorWorkerId: null,
      purpose: String(redactForPersistence(input.purpose.trim())).slice(0, 500),
      status: 'validated',
      maxWorkers: check.clampedMaxWorkers,
      requestedRoleIds: Array.from(new Set(input.roleIds)).slice(0, check.clampedMaxWorkers),
      memberWorkerIds: [],
      memberHistory: [],
      budget: {
        maxModelCalls: Math.max(2, input.budget?.maxModelCalls ?? 24),
        maxTokens: Math.max(4000, input.budget?.maxTokens ?? 250_000),
        maxDurationMs: ttlMs,
        maxRetries: Math.max(0, Math.min(5, input.budget?.maxRetries ?? 2)),
        maxWorkers: check.clampedMaxWorkers,
      },
      deadlineAt: new Date(nowMs + ttlMs).toISOString(),
      dissolvedAt: null,
      finalSummary: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.swarms.set(swarmId, record);
    this.persistSwarm(record);
    return { ok: true, swarm: this.clone(record) };
  }

  async activateSwarm(input: {
    ownerId: string;
    swarmId: string;
    allowDynamicScale?: boolean;
    nowMs?: number;
  }): Promise<
    | { ok: true; swarm: TaskSwarmRecord; acquiredWorkerIds: string[]; failedRoles: string[] }
    | { ok: false; code: string; reason: string }
  > {
    const swarm = this.swarms.get(input.swarmId);
    if (!swarm) return { ok: false, code: 'NOT_FOUND', reason: `Swarm "${input.swarmId}" not found.` };
    if (swarm.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Swarm belongs to another owner.' };
    }
    if (TERMINAL_SWARM_STATUSES.has(swarm.status)) {
      return { ok: false, code: 'SWARM_TERMINAL', reason: `Swarm is already "${swarm.status}".` };
    }

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    if (Date.parse(swarm.deadlineAt) <= nowMs) {
      swarm.status = 'expired';
      swarm.dissolvedAt = nowIso;
      swarm.updatedAt = nowIso;
      this.persistSwarm(swarm);
      return { ok: false, code: 'SWARM_EXPIRED', reason: 'Swarm deadline passed before activation.' };
    }

    const acquiredWorkerIds: string[] = [];
    const failedRoles: string[] = [];

    for (const roleId of swarm.requestedRoleIds) {
      if (swarm.memberWorkerIds.length >= swarm.maxWorkers) break;
      const acq = await this.workerPool.acquireWorker({
        ownerId: input.ownerId,
        runId: swarm.runId,
        taskId: `${swarm.parentTaskId}::${swarm.swarmId}::${roleId}`,
        roleId,
        reason: `Swarm ${swarm.swarmId} member (${roleId})`,
        allowDynamicScale: input.allowDynamicScale,
        nowIso,
      });
      if (!acq.ok) {
        failedRoles.push(`${roleId}: ${acq.code}`);
        continue;
      }
      swarm.memberWorkerIds.push(acq.worker.workerId);
      swarm.memberHistory.push({
        workerId: acq.worker.workerId,
        roleId,
        joinedAt: nowIso,
        releasedAt: null,
      });
      acquiredWorkerIds.push(acq.worker.workerId);
    }

    if (acquiredWorkerIds.length === 0) {
      return {
        ok: false,
        code: 'NO_CAPACITY',
        reason: `Could not acquire any workers for swarm (${failedRoles.join('; ')}).`,
      };
    }

    swarm.coordinatorWorkerId = swarm.coordinatorWorkerId ?? acquiredWorkerIds[0]!;
    swarm.status = 'active';
    swarm.updatedAt = nowIso;
    this.persistSwarm(swarm);

    return { ok: true, swarm: this.clone(swarm), acquiredWorkerIds, failedRoles };
  }

  async dissolveSwarm(input: {
    ownerId: string;
    swarmId: string;
    finalStatus?: 'dissolved' | 'cancelled' | 'expired';
    summary?: string;
    nowIso?: string;
  }): Promise<
    | { ok: true; swarm: TaskSwarmRecord; releasedWorkerIds: string[] }
    | { ok: false; code: string; reason: string }
  > {
    const swarm = this.swarms.get(input.swarmId);
    if (!swarm) return { ok: false, code: 'NOT_FOUND', reason: `Swarm "${input.swarmId}" not found.` };
    if (swarm.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Swarm belongs to another owner.' };
    }
    if (TERMINAL_SWARM_STATUSES.has(swarm.status)) {
      return { ok: true, swarm: this.clone(swarm), releasedWorkerIds: [] };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const targetStatus = input.finalStatus ?? 'dissolved';
    const releasedWorkerIds: string[] = [];

    for (const workerId of swarm.memberWorkerIds) {
      const rel = await this.workerPool.releaseWorker({
        ownerId: input.ownerId,
        workerId,
        finalStatus: targetStatus === 'cancelled' ? 'cancelled' : 'completed',
        reason: `Swarm ${swarm.swarmId} ${targetStatus}.`,
        nowIso,
      });
      if (rel.ok) releasedWorkerIds.push(workerId);
    }

    for (const m of swarm.memberHistory) {
      if (!m.releasedAt) m.releasedAt = nowIso;
    }

    swarm.memberWorkerIds = [];
    swarm.coordinatorWorkerId = null;
    swarm.status = targetStatus;
    swarm.dissolvedAt = nowIso;
    swarm.finalSummary = input.summary
      ? String(redactForPersistence(input.summary.trim())).slice(0, 1000)
      : `Swarm ${targetStatus}; returned ${releasedWorkerIds.length} worker(s) to pool.`;
    swarm.updatedAt = nowIso;
    this.persistSwarm(swarm);

    // Ensure allocator parent task isn't prematurely marked complete without explicit rollup
    if (this.allocator && targetStatus === 'cancelled') {
      const childTasks = this.allocator
        .listTasks({ ownerId: input.ownerId, runId: swarm.runId })
        .filter((t) => t.swarmId === swarm.swarmId);
      for (const ct of childTasks) {
        await this.allocator.cancelTaskSubtree({
          ownerId: input.ownerId,
          taskId: ct.taskId,
          reason: `Swarm ${swarm.swarmId} cancelled.`,
          nowIso,
        });
      }
    }

    return { ok: true, swarm: this.clone(swarm), releasedWorkerIds };
  }

  async reclaimExpiredSwarms(ownerId: string, nowMs = Date.now()): Promise<TaskSwarmRecord[]> {
    const expired: TaskSwarmRecord[] = [];
    const nowIso = new Date(nowMs).toISOString();
    for (const swarm of this.swarms.values()) {
      if (swarm.ownerId !== ownerId) continue;
      if (TERMINAL_SWARM_STATUSES.has(swarm.status)) continue;
      if (Date.parse(swarm.deadlineAt) <= nowMs) {
        const res = await this.dissolveSwarm({
          ownerId,
          swarmId: swarm.swarmId,
          finalStatus: 'expired',
          summary: 'Swarm exceeded deadline TTL and was automatically dissolved back to pool.',
          nowIso,
        });
        if (res.ok) expired.push(res.swarm);
      }
    }
    return expired;
  }

  getSwarm(ownerId: string, swarmId: string): TaskSwarmRecord | null {
    const swarm = this.swarms.get(swarmId);
    if (!swarm || swarm.ownerId !== ownerId) return null;
    return this.clone(swarm);
  }

  listSwarms(query: { ownerId: string; runId?: string; status?: SwarmStatus }): TaskSwarmRecord[] {
    const out: TaskSwarmRecord[] = [];
    for (const swarm of this.swarms.values()) {
      if (swarm.ownerId !== query.ownerId) continue;
      if (query.runId && swarm.runId !== query.runId) continue;
      if (query.status && swarm.status !== query.status) continue;
      out.push(this.clone(swarm));
    }
    return out;
  }
}
