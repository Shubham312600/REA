import { redactPotentialSecrets } from '../reaAgentTools.ts';
import { isRegisteredAgentId } from './agentRegistry.ts';
import type { AgentId, ApprovalRecord } from './types.ts';

export const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;

const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key|^pat$)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively sorts object keys and redacts sensitive fields so digests and
 * displayed summaries stay deterministic and secret-free.
 */
export function canonicalizeArgs(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactPotentialSecrets(value);
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return Number.isNaN(value) || value === Number.POSITIVE_INFINITY || value === Number.NEGATIVE_INFINITY
      ? null
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeArgs(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry === undefined || typeof entry === 'function') continue;
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = canonicalizeArgs(entry);
      }
    }
    return out;
  }
  return String(value);
}

export function redactToolArgumentsForDisplay(
  args: Record<string, unknown>,
): Record<string, unknown> {
  return canonicalizeArgs(args) as Record<string, unknown>;
}

/**
 * Computes a Web Crypto SHA-256 hex digest bound to (toolName, canonicalArgs).
 * Works identically in Node.js 20+ and modern browsers without extra dependencies.
 */
export async function computeArgumentsDigest(
  toolName: string,
  args: Record<string, unknown>,
): Promise<string> {
  const payload = JSON.stringify({
    toolName,
    arguments: canonicalizeArgs(args),
  });
  const encoded = new TextEncoder().encode(payload);
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(hashBuffer);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function isHumanApproverId(userId: string): boolean {
  const cleaned = userId.trim();
  if (!cleaned) return false;
  if (isRegisteredAgentId(cleaned.toLowerCase())) return false;
  if (/^(agent|system|orchestrator|ai)[:_-]?/i.test(cleaned)) return false;
  return true;
}

function cloneRecord(rec: ApprovalRecord): ApprovalRecord {
  return { ...rec };
}

export interface RequestApprovalInput {
  runId: string;
  taskId: string | null;
  agentId: AgentId;
  toolName: string;
  arguments: Record<string, unknown>;
  actionType: string;
  actionSummary: string;
  workspaceId?: string | null;
  ttlMs?: number;
  nowIso?: string;
}

export interface ApprovalDecisionResult {
  ok: true;
  approval: ApprovalRecord;
}

export interface ApprovalDecisionError {
  ok: false;
  reason: string;
}

/**
 * Manages explicit, human-only, single-use, argument-digest-bound approvals.
 * Approvals never carry over to a different change set or a second invocation.
 */
export class ApprovalService {
  private readonly records = new Map<string, ApprovalRecord>();
  private readonly consumedIds = new Set<string>();
  private seq = 0;

  async requestApproval(input: RequestApprovalInput): Promise<ApprovalRecord> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const ttlMs = input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    const expiresAt = Number.isFinite(nowMs)
      ? new Date(nowMs + ttlMs).toISOString()
      : new Date(Date.now() + ttlMs).toISOString();
    const argumentsDigest = await computeArgumentsDigest(input.toolName, input.arguments);
    this.seq += 1;
    const id = `appr_${Date.now()}_${this.seq}`;
    const record: ApprovalRecord = {
      id,
      runId: input.runId,
      taskId: input.taskId,
      actionType: input.actionType,
      actionSummary: redactPotentialSecrets(input.actionSummary).slice(0, 400),
      requestedByAgent: input.agentId,
      status: 'PENDING',
      approvedByUser: null,
      toolName: input.toolName,
      argumentsDigest,
      workspaceId: input.workspaceId ?? null,
      expiresAt,
      consumedAt: null,
      createdAt: nowIso,
      decidedAt: null,
    };
    this.records.set(id, record);
    return cloneRecord(record);
  }

  /**
   * Mirrors an already-persisted approval record into the local cache without
   * overriding consumed/terminal state.
   */
  syncRecord(record: ApprovalRecord): void {
    const existing = this.records.get(record.id);
    if (existing && this.consumedIds.has(record.id) && !record.consumedAt) {
      return;
    }
    this.records.set(record.id, cloneRecord(record));
    if (record.consumedAt) {
      this.consumedIds.add(record.id);
    }
  }

  approve(
    approvalId: string,
    userId: string,
    nowIso: string = new Date().toISOString(),
    ttlMs: number = DEFAULT_APPROVAL_TTL_MS,
  ): ApprovalDecisionResult | ApprovalDecisionError {
    if (!isHumanApproverId(userId)) {
      return {
        ok: false,
        reason: 'Only a verified human user can approve actions; AI agents cannot grant approval.',
      };
    }
    const rec = this.records.get(approvalId);
    if (!rec) return { ok: false, reason: `Approval "${approvalId}" not found.` };
    if (rec.status !== 'PENDING') {
      return { ok: false, reason: `Approval "${approvalId}" is already ${rec.status}.` };
    }
    if (this.isExpired(rec, nowIso, ttlMs)) {
      rec.status = 'EXPIRED';
      rec.decidedAt = nowIso;
      return { ok: false, reason: `Approval "${approvalId}" has expired.` };
    }
    const nowMs = Date.parse(nowIso);
    rec.status = 'APPROVED';
    rec.approvedByUser = userId.trim();
    rec.decidedAt = nowIso;
    if (Number.isFinite(nowMs)) {
      rec.expiresAt = new Date(nowMs + ttlMs).toISOString();
    }
    return { ok: true, approval: cloneRecord(rec) };
  }

  reject(
    approvalId: string,
    userId: string,
    nowIso: string = new Date().toISOString(),
  ): ApprovalDecisionResult | ApprovalDecisionError {
    if (!isHumanApproverId(userId)) {
      return {
        ok: false,
        reason: 'Only a human user can record an approval rejection.',
      };
    }
    const rec = this.records.get(approvalId);
    if (!rec) return { ok: false, reason: `Approval "${approvalId}" not found.` };
    if (rec.status !== 'PENDING') {
      return { ok: false, reason: `Approval "${approvalId}" is already ${rec.status}.` };
    }
    rec.status = 'REJECTED';
    rec.approvedByUser = userId.trim();
    rec.decidedAt = nowIso;
    return { ok: true, approval: cloneRecord(rec) };
  }

  hasValidApproval(query: {
    runId: string;
    taskId: string | null;
    toolName: string;
    argumentsDigest: string;
    workspaceId?: string | null;
    nowIso?: string;
    ttlMs?: number;
  }): ApprovalRecord | null {
    const nowIso = query.nowIso ?? new Date().toISOString();
    const ttlMs = query.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    for (const rec of this.records.values()) {
      if (this.consumedIds.has(rec.id) || rec.consumedAt) continue;
      if (rec.status !== 'APPROVED') continue;
      if (this.isExpired(rec, nowIso, ttlMs)) {
        rec.status = 'EXPIRED';
        continue;
      }
      if (
        query.workspaceId !== undefined &&
        (rec.workspaceId ?? null) !== (query.workspaceId ?? null)
      ) {
        continue;
      }
      if (
        rec.runId === query.runId &&
        rec.taskId === query.taskId &&
        rec.toolName === query.toolName &&
        rec.argumentsDigest === query.argumentsDigest
      ) {
        return cloneRecord(rec);
      }
    }
    return null;
  }

  consumeApproval(approvalId: string, nowIso: string = new Date().toISOString()): boolean {
    const rec = this.records.get(approvalId);
    if (!rec || rec.status !== 'APPROVED' || this.consumedIds.has(approvalId) || rec.consumedAt) {
      return false;
    }
    this.consumedIds.add(approvalId);
    rec.consumedAt = nowIso;
    return true;
  }

  expireStale(
    nowIso: string = new Date().toISOString(),
    ttlMs: number = DEFAULT_APPROVAL_TTL_MS,
  ): number {
    let count = 0;
    for (const rec of this.records.values()) {
      if (
        (rec.status === 'PENDING' || (rec.status === 'APPROVED' && !rec.consumedAt)) &&
        this.isExpired(rec, nowIso, ttlMs)
      ) {
        rec.status = 'EXPIRED';
        rec.decidedAt = rec.decidedAt ?? nowIso;
        count += 1;
      }
    }
    return count;
  }

  listByRun(runId: string): ApprovalRecord[] {
    return Array.from(this.records.values())
      .filter((r) => r.runId === runId)
      .map(cloneRecord);
  }

  getById(approvalId: string): ApprovalRecord | null {
    const rec = this.records.get(approvalId);
    return rec ? cloneRecord(rec) : null;
  }

  private isExpired(rec: ApprovalRecord, nowIso: string, ttlMs: number): boolean {
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) return false;
    if (rec.expiresAt) {
      const expiresMs = Date.parse(rec.expiresAt);
      if (Number.isFinite(expiresMs)) return nowMs > expiresMs;
    }
    const baseMs = Date.parse(rec.decidedAt ?? rec.createdAt);
    if (!Number.isFinite(baseMs)) return false;
    return nowMs - baseMs > ttlMs;
  }
}
