import {
  DEFAULT_WORKFORCE_SIZING,
  SPECIALIST_ROLE_IDS,
  SPECIALIST_ROLE_REGISTRY,
  assertWorkforceSizingWithinCeiling,
  getParentDepartmentForRole,
  getSpecialistRoleProfile,
  type AgentWorkerRecord,
  type SpecialistDepartmentId,
  type SpecialistRoleId,
  type WorkerAssignmentRecord,
  type WorkerAssignmentStatus,
  type WorkerPoolKind,
  type WorkerPresenceState,
  type WorkforceSizingConfig,
} from '../../src/features/ai/multiAgent/index.ts';
import type { MultiAgentStore } from './store/index.ts';
import { redactForPersistence } from './store/redact.ts';

export interface WorkerPrivateContext {
  contextEpoch: number;
  runId: string;
  taskId: string;
  ephemeralNotes: string[];
  temporaryKeys: Record<string, unknown>;
}

export interface AcquireWorkerInput {
  ownerId: string;
  runId: string;
  taskId: string;
  roleId: SpecialistRoleId;
  reason?: string;
  modelSessionId?: string | null;
  allowDynamicScale?: boolean;
  nowIso?: string;
}

export type AcquireWorkerResult =
  | {
      ok: true;
      worker: AgentWorkerRecord;
      assignment: WorkerAssignmentRecord;
      scaledOut: boolean;
    }
  | {
      ok: false;
      code:
        | 'UNKNOWN_ROLE'
        | 'GLOBAL_CAPACITY_CEILING'
        | 'DEPARTMENT_CAPACITY_CEILING'
        | 'NO_IDLE_CAPACITY';
      reason: string;
    };

export interface ReleaseWorkerInput {
  ownerId: string;
  workerId: string;
  assignmentId?: string;
  expectedContextEpoch?: number;
  finalStatus?: Extract<
    WorkerAssignmentStatus,
    'released' | 'completed' | 'preempted' | 'failed' | 'cancelled'
  >;
  reason?: string;
  nowIso?: string;
}

export type ReleaseWorkerResult =
  | { ok: true; worker: AgentWorkerRecord; wipedPrivateContext: boolean }
  | {
      ok: false;
      code: 'NOT_FOUND' | 'OWNER_MISMATCH' | 'STALE_CONTEXT_EPOCH';
      reason: string;
    };

export interface HeartbeatWorkerInput {
  ownerId: string;
  workerId: string;
  expectedContextEpoch?: number;
  presenceState?: WorkerPresenceState;
  activeModelSessionId?: string | null;
  nowIso?: string;
}

export type HeartbeatWorkerResult =
  | { ok: true; worker: AgentWorkerRecord }
  | {
      ok: false;
      code: 'NOT_FOUND' | 'OWNER_MISMATCH' | 'STALE_CONTEXT_EPOCH';
      reason: string;
    };

export interface ReclaimStaleResult {
  recovered: AgentWorkerRecord[];
  markedOffline: AgentWorkerRecord[];
  failedAssignments: number;
}

const DEFAULT_STALE_AFTER_MS = 90_000;
const DEFAULT_OFFLINE_AFTER_MS = 300_000;

/**
 * Manages the reusable worker pool (default 6 slots: 4 floating + 2 specialist),
 * enforces hard global (20) and per-department (8) safety ceilings, tracks heartbeats
 * and stale recovery, and wipes private context with monotonic contextEpoch bumps
 * on every reassignment (Spec Sections 5, 6.4, and 29.5).
 */
export class WorkerPoolManager {
  private readonly sizing: WorkforceSizingConfig;
  private readonly privateContexts = new Map<string, WorkerPrivateContext>();
  private readonly ownerLocks = new Map<string, Promise<void>>();
  private seq = 0;

  constructor(
    private readonly store: MultiAgentStore,
    sizingOverrides?: Partial<WorkforceSizingConfig>,
  ) {
    const check = assertWorkforceSizingWithinCeiling(sizingOverrides ?? {});
    if (!check.ok) {
      throw new Error(`Invalid workforce sizing configuration: ${check.errors.join(' ')}`);
    }
    this.sizing = { ...DEFAULT_WORKFORCE_SIZING, ...(sizingOverrides ?? {}) };
  }

  getSizing(): WorkforceSizingConfig {
    return { ...this.sizing };
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  private async withOwnerLock<T>(ownerId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.ownerLocks.get(ownerId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.ownerLocks.set(ownerId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.ownerLocks.get(ownerId) === chained) {
        this.ownerLocks.delete(ownerId);
      }
    }
  }

  /**
   * Idempotently seeds all 12 specialist role profiles and the owner's initial
   * reusable worker capacities (default 6: 4 floating + 2 home department slots).
   */
  async ensurePoolForOwner(ownerId: string, nowIso?: string): Promise<AgentWorkerRecord[]> {
    return this.withOwnerLock(ownerId, async () => {
      const ts = nowIso ?? new Date().toISOString();
      for (const roleId of SPECIALIST_ROLE_IDS) {
        await this.store.upsertRoleProfile(SPECIALIST_ROLE_REGISTRY[roleId]);
      }

      const existing = await this.store.listWorkers({ ownerId });
      if (existing.length > 0) return existing;

      const created: AgentWorkerRecord[] = [];
      const floatingCount = Math.min(
        this.sizing.floatingWorkerCapacity,
        this.sizing.initialReusableWorkerPool,
      );
      const deptCount = Math.max(0, this.sizing.initialReusableWorkerPool - floatingCount);
      const homeCycle: SpecialistDepartmentId[] = ['developer', 'reviewer', 'research', 'testing'];

      const pushSlot = async (
        workerId: string,
        poolKind: WorkerPoolKind,
        homeDepartment: SpecialistDepartmentId | null,
      ) => {
        const record = await this.store.upsertWorker({
          workerId,
          ownerId,
          poolKind,
          homeDepartment,
          currentDepartment: null,
          currentRoleId: null,
          currentRunId: null,
          currentTaskId: null,
          activeModelSessionId: null,
          presenceState: 'idle',
          contextEpoch: 0,
          lastHeartbeatAt: ts,
          metadata: { seeded: true },
          createdAt: ts,
          updatedAt: ts,
        });
        created.push(record);
      };

      const ownerTag = ownerId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'owner';
      for (let i = 1; i <= floatingCount; i++) {
        await pushSlot(`wrk_${ownerTag}_float_${i}`, 'floating', null);
      }
      for (let i = 1; i <= deptCount; i++) {
        const home = homeCycle[(i - 1) % homeCycle.length]!;
        await pushSlot(`wrk_${ownerTag}_${home}_${i}`, 'department_specialist', home);
      }

      await this.store.appendWorkforceEvent({
        id: this.nextId('wevt'),
        ownerId,
        runId: null,
        taskId: null,
        workerId: null,
        roleId: null,
        eventType: 'POOL_INITIALIZED',
        summary: `Initialized ${created.length} reusable worker capacities (${floatingCount} floating, ${deptCount} specialist).`,
        payload: { total: created.length, floatingCount, deptCount },
        createdAt: ts,
      });

      return created;
    });
  }

  /**
   * Stores task-scoped private working context in memory keyed by workerId & epoch.
   * Never persisted to shared project memory and wiped strictly on reassignment/release.
   */
  setWorkerPrivateContext(workerId: string, ctx: WorkerPrivateContext): void {
    this.privateContexts.set(workerId, {
      contextEpoch: ctx.contextEpoch,
      runId: ctx.runId,
      taskId: ctx.taskId,
      ephemeralNotes: ctx.ephemeralNotes.map((n) => String(redactForPersistence(n))),
      temporaryKeys: {}, // Never retain temporary secrets across steps
    });
  }

  getWorkerPrivateContext(workerId: string, expectedEpoch: number): WorkerPrivateContext | null {
    const ctx = this.privateContexts.get(workerId);
    if (!ctx) return null;
    if (ctx.contextEpoch !== expectedEpoch) return null;
    return {
      ...ctx,
      ephemeralNotes: [...ctx.ephemeralNotes],
      temporaryKeys: { ...ctx.temporaryKeys },
    };
  }

  wipeWorkerPrivateContext(workerId: string): boolean {
    return this.privateContexts.delete(workerId);
  }

  private presenceForDepartment(dept: SpecialistDepartmentId): WorkerPresenceState {
    if (dept === 'reviewer') return 'reviewing';
    if (dept === 'testing') return 'testing';
    return 'working';
  }

  async acquireWorker(input: AcquireWorkerInput): Promise<AcquireWorkerResult> {
    const profile = getSpecialistRoleProfile(input.roleId);
    if (!profile) {
      return {
        ok: false,
        code: 'UNKNOWN_ROLE',
        reason: `Specialist role "${String(input.roleId)}" is not registered.`,
      };
    }

    const targetDept = getParentDepartmentForRole(profile.roleId);
    return this.withOwnerLock(input.ownerId, async () => {
      const ts = input.nowIso ?? new Date().toISOString();
      let workers = await this.store.listWorkers({ ownerId: input.ownerId });
      if (workers.length === 0) {
        // Ensure baseline pool exists lazily inside caller scope
        const floatingCount = Math.min(
          this.sizing.floatingWorkerCapacity,
          this.sizing.initialReusableWorkerPool,
        );
        const deptCount = Math.max(0, this.sizing.initialReusableWorkerPool - floatingCount);
        const homeCycle: SpecialistDepartmentId[] = ['developer', 'reviewer', 'research', 'testing'];
        const ownerTag = input.ownerId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'owner';
        const seeded: AgentWorkerRecord[] = [];
        for (let i = 1; i <= floatingCount; i++) {
          seeded.push(
            await this.store.upsertWorker({
              workerId: `wrk_${ownerTag}_float_${i}`,
              ownerId: input.ownerId,
              poolKind: 'floating',
              homeDepartment: null,
              currentDepartment: null,
              currentRoleId: null,
              currentRunId: null,
              currentTaskId: null,
              activeModelSessionId: null,
              presenceState: 'idle',
              contextEpoch: 0,
              lastHeartbeatAt: ts,
              metadata: { seeded: true },
              createdAt: ts,
              updatedAt: ts,
            }),
          );
        }
        for (let i = 1; i <= deptCount; i++) {
          const home = homeCycle[(i - 1) % homeCycle.length]!;
          seeded.push(
            await this.store.upsertWorker({
              workerId: `wrk_${ownerTag}_${home}_${i}`,
              ownerId: input.ownerId,
              poolKind: 'department_specialist',
              homeDepartment: home,
              currentDepartment: null,
              currentRoleId: null,
              currentRunId: null,
              currentTaskId: null,
              activeModelSessionId: null,
              presenceState: 'idle',
              contextEpoch: 0,
              lastHeartbeatAt: ts,
              metadata: { seeded: true },
              createdAt: ts,
              updatedAt: ts,
            }),
          );
        }
        workers = seeded;
      }

      const activeWorkers = workers.filter((w) => w.currentTaskId !== null);
      if (activeWorkers.length >= this.sizing.maxConcurrentWorkers) {
        return {
          ok: false,
          code: 'GLOBAL_CAPACITY_CEILING',
          reason: `Global concurrent worker ceiling (${this.sizing.maxConcurrentWorkers}) reached.`,
        };
      }

      const deptActiveCount = activeWorkers.filter((w) => w.currentDepartment === targetDept).length;
      if (deptActiveCount >= this.sizing.maxWorkersPerDepartment) {
        return {
          ok: false,
          code: 'DEPARTMENT_CAPACITY_CEILING',
          reason: `Department "${targetDept}" concurrent worker cap (${this.sizing.maxWorkersPerDepartment}) reached.`,
        };
      }

      const idleWorkers = workers.filter(
        (w) => w.currentTaskId === null && w.presenceState === 'idle',
      );

      // Prefer matching homeDepartment -> floating -> other idle specialist (minimizes context switching)
      const selected =
        idleWorkers.find((w) => w.homeDepartment === targetDept) ??
        idleWorkers.find((w) => w.poolKind === 'floating') ??
        idleWorkers[0] ??
        null;

      let chosen: AgentWorkerRecord | null = selected;
      let scaledOut = false;

      if (!chosen && input.allowDynamicScale !== false && workers.length < this.sizing.maxConcurrentWorkers) {
        scaledOut = true;
        const ownerTag = input.ownerId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'owner';
        const nextIndex = workers.length + 1;
        chosen = await this.store.upsertWorker({
          workerId: `wrk_${ownerTag}_dyn_${nextIndex}`,
          ownerId: input.ownerId,
          poolKind: 'floating',
          homeDepartment: null,
          currentDepartment: null,
          currentRoleId: null,
          currentRunId: null,
          currentTaskId: null,
          activeModelSessionId: null,
          presenceState: 'idle',
          contextEpoch: 0,
          lastHeartbeatAt: ts,
          metadata: { dynamicScaleOut: true },
          createdAt: ts,
          updatedAt: ts,
        });
      }

      if (!chosen) {
        return {
          ok: false,
          code: 'NO_IDLE_CAPACITY',
          reason: `No idle worker capacity available for role "${profile.roleId}".`,
        };
      }

      // Strictly wipe any prior task context & bump epoch before binding new task
      this.wipeWorkerPrivateContext(chosen.workerId);
      const nextEpoch = chosen.contextEpoch + 1;

      const updatedWorker = await this.store.upsertWorker({
        ...chosen,
        currentDepartment: targetDept,
        currentRoleId: profile.roleId,
        currentRunId: input.runId,
        currentTaskId: input.taskId,
        activeModelSessionId: input.modelSessionId ?? null,
        presenceState: this.presenceForDepartment(targetDept),
        contextEpoch: nextEpoch,
        lastHeartbeatAt: ts,
        updatedAt: ts,
      });

      const assignment = await this.store.upsertWorkerAssignment({
        id: this.nextId('asg'),
        workerId: updatedWorker.workerId,
        ownerId: input.ownerId,
        runId: input.runId,
        taskId: input.taskId,
        department: targetDept,
        roleId: profile.roleId,
        modelSessionId: input.modelSessionId ?? null,
        status: 'active',
        reason: redactForPersistence(input.reason?.trim() || `Assigned as ${profile.displayName}`),
        contextEpoch: nextEpoch,
        assignedAt: ts,
        releasedAt: null,
        createdAt: ts,
        updatedAt: ts,
      });

      await this.store.appendWorkforceEvent({
        id: this.nextId('wevt'),
        ownerId: input.ownerId,
        runId: input.runId,
        taskId: input.taskId,
        workerId: updatedWorker.workerId,
        roleId: profile.roleId,
        eventType: scaledOut ? 'WORKER_SCALED_AND_ASSIGNED' : 'WORKER_ASSIGNED',
        summary: `Assigned ${updatedWorker.workerId} to ${targetDept}/${profile.roleId} for task ${input.taskId} (epoch ${nextEpoch}).`,
        payload: {
          assignmentId: assignment.id,
          contextEpoch: nextEpoch,
          poolKind: updatedWorker.poolKind,
          scaledOut,
        },
        createdAt: ts,
      });

      return { ok: true, worker: updatedWorker, assignment, scaledOut };
    });
  }

  async releaseWorker(input: ReleaseWorkerInput): Promise<ReleaseWorkerResult> {
    return this.withOwnerLock(input.ownerId, async () => {
      const ts = input.nowIso ?? new Date().toISOString();
      const existing = await this.store.getWorker(input.workerId);
      if (!existing) {
        return { ok: false, code: 'NOT_FOUND', reason: `Worker "${input.workerId}" not found.` };
      }
      if (existing.ownerId !== input.ownerId) {
        return { ok: false, code: 'OWNER_MISMATCH', reason: 'Worker belongs to another owner.' };
      }
      if (
        input.expectedContextEpoch !== undefined &&
        existing.contextEpoch !== input.expectedContextEpoch
      ) {
        return {
          ok: false,
          code: 'STALE_CONTEXT_EPOCH',
          reason: `Stale contextEpoch ${input.expectedContextEpoch}; current epoch is ${existing.contextEpoch}.`,
        };
      }

      const wiped = this.wipeWorkerPrivateContext(existing.workerId);
      const nextEpoch = existing.contextEpoch + 1;
      const priorRunId = existing.currentRunId;
      const priorTaskId = existing.currentTaskId;
      const priorRoleId = existing.currentRoleId;

      const updated = await this.store.upsertWorker({
        ...existing,
        currentDepartment: null,
        currentRoleId: null,
        currentRunId: null,
        currentTaskId: null,
        activeModelSessionId: null,
        presenceState: 'idle',
        contextEpoch: nextEpoch,
        lastHeartbeatAt: ts,
        updatedAt: ts,
      });

      const finalStatus = input.finalStatus ?? 'released';
      const assignments = await this.store.listWorkerAssignments({
        ownerId: input.ownerId,
        workerId: existing.workerId,
        limit: 20,
      });
      for (const a of assignments) {
        if (input.assignmentId ? a.id === input.assignmentId : a.status === 'active' || a.status === 'assigned') {
          await this.store.upsertWorkerAssignment({
            ...a,
            status: finalStatus,
            releasedAt: ts,
            reason: input.reason ? redactForPersistence(input.reason) : a.reason,
            updatedAt: ts,
          });
        }
      }

      await this.store.appendWorkforceEvent({
        id: this.nextId('wevt'),
        ownerId: input.ownerId,
        runId: priorRunId,
        taskId: priorTaskId,
        workerId: existing.workerId,
        roleId: priorRoleId,
        eventType: 'WORKER_RELEASED_AND_RESET',
        summary: `Released ${existing.workerId} (${finalStatus}); private context reset (epoch ${nextEpoch}).`,
        payload: { finalStatus, wipedPrivateContext: wiped, contextEpoch: nextEpoch },
        createdAt: ts,
      });

      return { ok: true, worker: updated, wipedPrivateContext: wiped };
    });
  }

  async recordHeartbeat(input: HeartbeatWorkerInput): Promise<HeartbeatWorkerResult> {
    return this.withOwnerLock(input.ownerId, async () => {
      const ts = input.nowIso ?? new Date().toISOString();
      const existing = await this.store.getWorker(input.workerId);
      if (!existing) {
        return { ok: false, code: 'NOT_FOUND', reason: `Worker "${input.workerId}" not found.` };
      }
      if (existing.ownerId !== input.ownerId) {
        return { ok: false, code: 'OWNER_MISMATCH', reason: 'Worker belongs to another owner.' };
      }
      if (
        input.expectedContextEpoch !== undefined &&
        existing.contextEpoch !== input.expectedContextEpoch
      ) {
        return {
          ok: false,
          code: 'STALE_CONTEXT_EPOCH',
          reason: `Stale heartbeat epoch ${input.expectedContextEpoch}; current epoch is ${existing.contextEpoch}.`,
        };
      }

      const updated = await this.store.upsertWorker({
        ...existing,
        presenceState: input.presenceState ?? existing.presenceState,
        activeModelSessionId:
          input.activeModelSessionId !== undefined
            ? input.activeModelSessionId
            : existing.activeModelSessionId,
        lastHeartbeatAt: ts,
        updatedAt: ts,
      });
      return { ok: true, worker: updated };
    });
  }

  /**
   * Detects stale worker heartbeats and transitions them truthfully to `recovering`
   * or `offline`, wiping private context and failing abandoned assignments so
   * crashes/expiry remain visibly auditable prior to reassignment (Spec 29.13 #13).
   */
  async reclaimStaleWorkers(
    ownerId: string,
    opts?: { staleAfterMs?: number; offlineAfterMs?: number; nowMs?: number },
  ): Promise<ReclaimStaleResult> {
    return this.withOwnerLock(ownerId, async () => {
      const nowMs = opts?.nowMs ?? Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const staleAfterMs = Math.max(15_000, opts?.staleAfterMs ?? DEFAULT_STALE_AFTER_MS);
      const offlineAfterMs = Math.max(staleAfterMs, opts?.offlineAfterMs ?? DEFAULT_OFFLINE_AFTER_MS);

      const workers = await this.store.listWorkers({ ownerId });
      const recovered: AgentWorkerRecord[] = [];
      const markedOffline: AgentWorkerRecord[] = [];
      let failedAssignments = 0;

      for (const worker of workers) {
        if (worker.presenceState === 'idle' && worker.currentTaskId === null) continue;
        const hbMs = worker.lastHeartbeatAt ? Date.parse(worker.lastHeartbeatAt) : NaN;
        if (!Number.isFinite(hbMs)) continue;
        const ageMs = Math.max(0, nowMs - hbMs);
        if (ageMs < staleAfterMs) continue;

        const targetState: WorkerPresenceState = ageMs >= offlineAfterMs ? 'offline' : 'recovering';
        if (worker.presenceState === targetState && worker.currentTaskId === null) continue;

        this.wipeWorkerPrivateContext(worker.workerId);
        const nextEpoch = worker.contextEpoch + 1;
        const updated = await this.store.upsertWorker({
          ...worker,
          currentDepartment: null,
          currentRoleId: null,
          currentRunId: null,
          currentTaskId: null,
          activeModelSessionId: null,
          presenceState: targetState,
          contextEpoch: nextEpoch,
          updatedAt: nowIso,
        });

        const assignments = await this.store.listWorkerAssignments({
          ownerId,
          workerId: worker.workerId,
          limit: 20,
        });
        for (const a of assignments) {
          if (a.status === 'active' || a.status === 'assigned') {
            await this.store.upsertWorkerAssignment({
              ...a,
              status: 'failed',
              releasedAt: nowIso,
              reason: `Heartbeat stale (${Math.round(ageMs / 1000)}s); marked ${targetState}.`,
              updatedAt: nowIso,
            });
            failedAssignments += 1;
          }
        }

        await this.store.appendWorkforceEvent({
          id: this.nextId('wevt'),
          ownerId,
          runId: worker.currentRunId,
          taskId: worker.currentTaskId,
          workerId: worker.workerId,
          roleId: worker.currentRoleId,
          eventType: targetState === 'offline' ? 'WORKER_OFFLINE' : 'WORKER_STALE_RECOVERING',
          summary: `Worker ${worker.workerId} missed heartbeat for ${Math.round(ageMs / 1000)}s -> ${targetState} (epoch ${nextEpoch}).`,
          payload: { ageMs, targetState, contextEpoch: nextEpoch },
          createdAt: nowIso,
        });

        if (targetState === 'offline') markedOffline.push(updated);
        else recovered.push(updated);
      }

      return { recovered, markedOffline, failedAssignments };
    });
  }
}
