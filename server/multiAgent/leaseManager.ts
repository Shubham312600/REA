import { normalizeScopePath, normalizeSymbolOrContract } from './taskAwarenessService.ts';
import type { MultiAgentStore } from './store/types.ts';

export type LeaseResourceType = 'file' | 'symbol' | 'module';
export type LeaseStatus = 'active' | 'expired' | 'released';

export interface ResourceLeaseRecord {
  leaseId: string;
  ownerId: string;
  projectId: string;
  taskId: string;
  workerId: string;
  resourceType: LeaseResourceType;
  resourcePath: string;
  symbolName: string | null;
  baseRevision: string;
  fencingToken: number;
  status: LeaseStatus;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
  releasedAt: string | null;
}

const DEFAULT_LEASE_TTL_MS = 60_000;
const MIN_LEASE_TTL_MS = 1_000;
const MAX_LEASE_TTL_MS = 30 * 60 * 1_000;

function cloneLease(l: ResourceLeaseRecord): ResourceLeaseRecord {
  return { ...l };
}

function leasesConflict(
  a: { resourceType: LeaseResourceType; resourcePath: string; symbolName: string | null },
  b: { resourceType: LeaseResourceType; resourcePath: string; symbolName: string | null },
): boolean {
  if (a.resourceType === 'module' || b.resourceType === 'module') {
    return (
      a.resourcePath === b.resourcePath ||
      a.resourcePath.startsWith(`${b.resourcePath}/`) ||
      b.resourcePath.startsWith(`${a.resourcePath}/`)
    );
  }
  if (a.resourcePath !== b.resourcePath) return false;
  // File-level lease always conflicts with symbol-level leases inside the same file (Spec 11.6)
  if (a.resourceType === 'file' || b.resourceType === 'file') return true;
  // Two symbol leases in the same file conflict only when targeting the same symbol
  return a.symbolName === b.symbolName;
}

/**
 * Exclusive File, Symbol, and Module Lease Manager with monotonic fencing tokens
 * (Spec Section 11.6). Guarantees:
 * - Narrower symbol leases respect enclosing file/module leases.
 * - Expired leases are revoked and CANNOT be renewed by stale workers.
 * - Reassignment always increments fencingToken monotonically so late writes
 *   from an expired worker are deterministically rejected server-side.
 */
export class LeaseManager {
  private seq = 0;
  private readonly leasesById = new Map<string, ResourceLeaseRecord>();
  private readonly fencingByResourceKey = new Map<string, number>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(private readonly store?: MultiAgentStore) {}

  private trackWrite(promise: Promise<unknown>): void {
    this.pendingWrites.add(promise);
    void promise.finally(() => {
      this.pendingWrites.delete(promise);
    });
  }

  private persistLease(lease: ResourceLeaseRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertWorkerFileLease(cloneLease(lease)));
  }

  async flushPendingWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWrites));
    }
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const rows = await this.store.listWorkerFileLeases(ownerId ? { ownerId } : undefined);
    for (const row of rows) {
      this.leasesById.set(row.leaseId, { ...row });
      // Preserve strictly monotonic fencing tokens across restarts, including expired/released leases
      const key = this.resourceKey(row.ownerId, row.projectId, row.resourcePath);
      const current = this.fencingByResourceKey.get(key) ?? 0;
      if (row.fencingToken > current) {
        this.fencingByResourceKey.set(key, row.fencingToken);
      }
    }
    return rows.length;
  }

  private nextId(): string {
    this.seq += 1;
    return `lease_${Date.now()}_${this.seq}`;
  }

  private resourceKey(ownerId: string, projectId: string, resourcePath: string): string {
    return `${ownerId}::${projectId}::${resourcePath}`;
  }

  private nextFencingToken(ownerId: string, projectId: string, resourcePath: string): number {
    const key = this.resourceKey(ownerId, projectId, resourcePath);
    const next = (this.fencingByResourceKey.get(key) ?? 0) + 1;
    this.fencingByResourceKey.set(key, next);
    return next;
  }

  private sweepExpiredInScope(ownerId: string, projectId: string, nowMs: number): void {
    const nowIso = new Date(nowMs).toISOString();
    for (const lease of this.leasesById.values()) {
      if (lease.ownerId !== ownerId || lease.projectId !== projectId) continue;
      if (lease.status !== 'active') continue;
      if (Date.parse(lease.expiresAt) <= nowMs) {
        lease.status = 'expired';
        lease.releasedAt = nowIso;
        this.persistLease(lease);
      }
    }
  }

  acquireLease(input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    workerId: string;
    resourceType?: LeaseResourceType;
    resourcePath: string;
    symbolName?: string | null;
    baseRevision: string;
    ttlMs?: number;
    nowMs?: number;
  }):
    | { ok: true; lease: ResourceLeaseRecord }
    | { ok: false; code: string; reason: string; conflictingLease?: ResourceLeaseRecord } {
    const resourceType: LeaseResourceType = input.resourceType ?? 'file';
    const resourcePath = normalizeScopePath(input.resourcePath);
    if (!resourcePath) {
      return {
        ok: false,
        code: 'INVALID_RESOURCE_PATH',
        reason: `Resource path "${input.resourcePath}" is invalid or contains traversal segments.`,
      };
    }
    const symbolName =
      resourceType === 'symbol' && input.symbolName
        ? normalizeSymbolOrContract(input.symbolName)
        : null;
    if (resourceType === 'symbol' && !symbolName) {
      return {
        ok: false,
        code: 'SYMBOL_NAME_REQUIRED',
        reason: 'symbolName is required when acquiring a symbol-level lease.',
      };
    }
    if (!input.baseRevision.trim()) {
      return { ok: false, code: 'BASE_REVISION_REQUIRED', reason: 'baseRevision is required.' };
    }

    const nowMs = input.nowMs ?? Date.now();
    this.sweepExpiredInScope(input.ownerId, input.projectId, nowMs);

    for (const existing of this.leasesById.values()) {
      if (existing.ownerId !== input.ownerId || existing.projectId !== input.projectId) continue;
      if (existing.status !== 'active') continue;
      if (
        leasesConflict(
          { resourceType, resourcePath, symbolName },
          existing,
        )
      ) {
        return {
          ok: false,
          code: 'LEASE_CONFLICT',
          reason: `Resource "${resourcePath}${symbolName ? `#${symbolName}` : ''}" is already leased by worker "${existing.workerId}" (task "${existing.taskId}", fencingToken=${existing.fencingToken}).`,
          conflictingLease: cloneLease(existing),
        };
      }
    }

    const ttlMs = Math.max(
      MIN_LEASE_TTL_MS,
      Math.min(MAX_LEASE_TTL_MS, Math.floor(input.ttlMs ?? DEFAULT_LEASE_TTL_MS)),
    );
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const fencingToken = this.nextFencingToken(input.ownerId, input.projectId, resourcePath);

    const record: ResourceLeaseRecord = {
      leaseId: this.nextId(),
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: input.taskId.trim(),
      workerId: input.workerId.trim(),
      resourceType,
      resourcePath,
      symbolName,
      baseRevision: input.baseRevision.trim().slice(0, 80),
      fencingToken,
      status: 'active',
      acquiredAt: nowIso,
      heartbeatAt: nowIso,
      expiresAt,
      releasedAt: null,
    };
    this.leasesById.set(record.leaseId, record);
    this.persistLease(record);
    return { ok: true, lease: cloneLease(record) };
  }

  renewLease(input: {
    ownerId: string;
    leaseId: string;
    workerId: string;
    fencingToken: number;
    ttlMs?: number;
    nowMs?: number;
  }): { ok: true; lease: ResourceLeaseRecord } | { ok: false; code: string; reason: string } {
    const lease = this.leasesById.get(input.leaseId);
    if (!lease) return { ok: false, code: 'NOT_FOUND', reason: `Lease "${input.leaseId}" not found.` };
    if (lease.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Lease belongs to another owner.' };
    }
    const nowMs = input.nowMs ?? Date.now();
    if (lease.status === 'active' && Date.parse(lease.expiresAt) <= nowMs) {
      lease.status = 'expired';
      lease.releasedAt = new Date(nowMs).toISOString();
      this.persistLease(lease);
    }
    if (lease.status !== 'active') {
      return {
        ok: false,
        code: 'LEASE_NOT_ACTIVE',
        reason: `Lease "${lease.leaseId}" is ${lease.status} and cannot be renewed by a stale worker.`,
      };
    }
    if (lease.workerId !== input.workerId) {
      return {
        ok: false,
        code: 'WORKER_MISMATCH',
        reason: 'Only the owning worker can renew this lease.',
      };
    }
    if (lease.fencingToken !== input.fencingToken) {
      return {
        ok: false,
        code: 'STALE_FENCING_TOKEN',
        reason: `Supplied fencingToken (${input.fencingToken}) does not match active generation (${lease.fencingToken}).`,
      };
    }

    const ttlMs = Math.max(
      MIN_LEASE_TTL_MS,
      Math.min(MAX_LEASE_TTL_MS, Math.floor(input.ttlMs ?? DEFAULT_LEASE_TTL_MS)),
    );
    lease.heartbeatAt = new Date(nowMs).toISOString();
    lease.expiresAt = new Date(nowMs + ttlMs).toISOString();
    this.persistLease(lease);
    return { ok: true, lease: cloneLease(lease) };
  }

  releaseLease(input: {
    ownerId: string;
    leaseId: string;
    workerId?: string;
    fencingToken?: number;
    nowMs?: number;
  }): { ok: true; lease: ResourceLeaseRecord } | { ok: false; code: string; reason: string } {
    const lease = this.leasesById.get(input.leaseId);
    if (!lease) return { ok: false, code: 'NOT_FOUND', reason: `Lease "${input.leaseId}" not found.` };
    if (lease.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Lease belongs to another owner.' };
    }
    if (input.workerId && lease.workerId !== input.workerId) {
      return { ok: false, code: 'WORKER_MISMATCH', reason: 'Only the lease holder can release this lease.' };
    }
    if (input.fencingToken !== undefined && lease.fencingToken !== input.fencingToken) {
      return {
        ok: false,
        code: 'STALE_FENCING_TOKEN',
        reason: 'Stale fencingToken cannot release a newer lease generation.',
      };
    }
    if (lease.status === 'active') {
      lease.status = 'released';
      lease.releasedAt = new Date(input.nowMs ?? Date.now()).toISOString();
      this.persistLease(lease);
    }
    return { ok: true, lease: cloneLease(lease) };
  }

  validateFencingToken(input: {
    ownerId: string;
    projectId: string;
    workerId: string;
    resourcePath: string;
    fencingToken: number;
    nowMs?: number;
  }): { ok: true; lease: ResourceLeaseRecord } | { ok: false; code: string; reason: string } {
    const resourcePath = normalizeScopePath(input.resourcePath);
    if (!resourcePath) {
      return { ok: false, code: 'INVALID_RESOURCE_PATH', reason: 'Invalid resource path.' };
    }
    const nowMs = input.nowMs ?? Date.now();
    this.sweepExpiredInScope(input.ownerId, input.projectId, nowMs);

    const active = Array.from(this.leasesById.values()).find(
      (l) =>
        l.ownerId === input.ownerId &&
        l.projectId === input.projectId &&
        l.status === 'active' &&
        l.resourcePath === resourcePath &&
        l.workerId === input.workerId &&
        l.fencingToken === input.fencingToken,
    );
    if (!active) {
      return {
        ok: false,
        code: 'STALE_OR_MISSING_LEASE',
        reason: `No active lease matches worker "${input.workerId}" and fencingToken=${input.fencingToken} on "${resourcePath}".`,
      };
    }
    return { ok: true, lease: cloneLease(active) };
  }

  reconcileExpiredLeases(ownerId: string, nowMs = Date.now()): ResourceLeaseRecord[] {
    const nowIso = new Date(nowMs).toISOString();
    const expired: ResourceLeaseRecord[] = [];
    for (const lease of this.leasesById.values()) {
      if (lease.ownerId !== ownerId || lease.status !== 'active') continue;
      if (Date.parse(lease.expiresAt) <= nowMs) {
        lease.status = 'expired';
        lease.releasedAt = nowIso;
        this.persistLease(lease);
        expired.push(cloneLease(lease));
      }
    }
    return expired;
  }

  releaseAllForTask(ownerId: string, taskId: string, nowMs = Date.now()): number {
    const nowIso = new Date(nowMs).toISOString();
    let released = 0;
    for (const lease of this.leasesById.values()) {
      if (lease.ownerId === ownerId && lease.taskId === taskId && lease.status === 'active') {
        lease.status = 'released';
        lease.releasedAt = nowIso;
        this.persistLease(lease);
        released += 1;
      }
    }
    return released;
  }

  listLeases(input: {
    ownerId: string;
    projectId?: string;
    workerId?: string;
    status?: LeaseStatus;
  }): ResourceLeaseRecord[] {
    const out: ResourceLeaseRecord[] = [];
    for (const l of this.leasesById.values()) {
      if (l.ownerId !== input.ownerId) continue;
      if (input.projectId && l.projectId !== input.projectId) continue;
      if (input.workerId && l.workerId !== input.workerId) continue;
      if (input.status && l.status !== input.status) continue;
      out.push(cloneLease(l));
    }
    return out;
  }
}
