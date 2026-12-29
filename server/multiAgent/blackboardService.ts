import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';

export const BLACKBOARD_ENTRY_TYPES = [
  'project_map',
  'task_graph',
  'decision',
  'contract',
  'defect_hypothesis',
  'lease_status',
  'test_evidence',
  'risk_question',
] as const;

export type BlackboardEntryType = (typeof BLACKBOARD_ENTRY_TYPES)[number];

export const BLACKBOARD_STATUSES = [
  'proposed',
  'validated',
  'disputed',
  'stale',
  'expired',
] as const;

export type BlackboardStatus = (typeof BLACKBOARD_STATUSES)[number];

export type BlackboardConfidence = 'LOW' | 'MEDIUM' | 'HIGH' | 'CONFIRMED';

export interface BlackboardEntryRecord {
  entryId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  swarmId: string | null;
  entryType: BlackboardEntryType;
  key: string;
  value: Record<string, unknown>;
  sourceEvidenceIds: string[];
  confidence: BlackboardConfidence;
  status: BlackboardStatus;
  authorWorkerId: string | null;
  baseRevision: string | null;
  disputedByEntryIds: string[];
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function stableJson(value: Record<string, unknown>): string {
  const keys = Object.keys(value).sort();
  const normalized: Record<string, unknown> = {};
  for (const k of keys) normalized[k] = value[k];
  return JSON.stringify(normalized);
}

/**
 * Spec 28.3.1 — Project-Scoped Shared Intelligence Blackboard.
 * Typed, provenance-carrying project knowledge (not a free-form shared prompt).
 * Conflicting facts on the same (projectId, entryType, key) are marked `disputed`
 * until reconciled with evidence or an authorized decision owner.
 */
export class BlackboardService {
  private readonly entries = new Map<string, BlackboardEntryRecord>();
  private readonly pendingWrites = new Set<Promise<unknown>>();
  private seq = 0;

  constructor(private readonly store?: MultiAgentStore) {}

  private trackWrite(promise: Promise<unknown> | undefined): void {
    if (!promise) return;
    const wrapped = promise
      .catch((err) => {
        console.warn(
          'BlackboardService persistence error:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingWrites.delete(wrapped);
      });
    this.pendingWrites.add(wrapped);
  }

  private persistEntry(entry: BlackboardEntryRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertBlackboardEntry(this.clone(entry)));
  }

  async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const rows = await this.store.listBlackboardEntries(ownerId ? { ownerId } : undefined);
    for (const r of rows) {
      this.entries.set(r.entryId, {
        ...r,
        entryType: r.entryType as BlackboardEntryType,
        confidence: r.confidence as BlackboardConfidence,
        status: r.status as BlackboardStatus,
        value: { ...r.value },
        sourceEvidenceIds: [...r.sourceEvidenceIds],
        disputedByEntryIds: [...r.disputedByEntryIds],
      });
    }
    return rows.length;
  }

  private nextId(): string {
    this.seq += 1;
    return `bb_${Date.now()}_${this.seq}`;
  }

  private clone(e: BlackboardEntryRecord): BlackboardEntryRecord {
    return {
      ...e,
      value: { ...e.value },
      sourceEvidenceIds: [...e.sourceEvidenceIds],
      disputedByEntryIds: [...e.disputedByEntryIds],
    };
  }

  postEntry(input: {
    ownerId: string;
    projectId: string;
    runId?: string | null;
    swarmId?: string | null;
    entryType: BlackboardEntryType;
    key: string;
    value: Record<string, unknown>;
    sourceEvidenceIds?: string[];
    confidence?: BlackboardConfidence;
    authorWorkerId?: string | null;
    baseRevision?: string | null;
    expiresAt?: string | null;
    nowIso?: string;
  }): { entry: BlackboardEntryRecord; conflictedEntryIds: string[] } {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const safeKey = input.key.trim().slice(0, 140);
    const redactedValue = redactForPersistence(input.value) as Record<string, unknown>;
    const normalizedNew = stableJson(redactedValue);

    const entryId = this.nextId();
    const conflictedEntryIds: string[] = [];

    // Detect conflicts on active entries sharing (ownerId, projectId, entryType, key)
    for (const existing of this.entries.values()) {
      if (existing.ownerId !== input.ownerId) continue;
      if (existing.projectId !== input.projectId) continue;
      if (existing.entryType !== input.entryType) continue;
      if (existing.key !== safeKey) continue;
      if (existing.status === 'stale' || existing.status === 'expired') continue;
      if (stableJson(existing.value) !== normalizedNew) {
        conflictedEntryIds.push(existing.entryId);
        existing.status = 'disputed';
        if (!existing.disputedByEntryIds.includes(entryId)) {
          existing.disputedByEntryIds.push(entryId);
        }
        existing.updatedAt = nowIso;
        this.persistEntry(existing);
      }
    }

    const record: BlackboardEntryRecord = {
      entryId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      runId: input.runId ?? null,
      swarmId: input.swarmId ?? null,
      entryType: input.entryType,
      key: safeKey,
      value: redactedValue,
      sourceEvidenceIds: Array.from(new Set(input.sourceEvidenceIds ?? [])).slice(0, 30),
      confidence: input.confidence ?? 'MEDIUM',
      status: conflictedEntryIds.length > 0 ? 'disputed' : 'proposed',
      authorWorkerId: input.authorWorkerId ?? null,
      baseRevision: input.baseRevision?.trim() || null,
      disputedByEntryIds: [...conflictedEntryIds],
      expiresAt: input.expiresAt ?? null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.entries.set(entryId, record);
    this.persistEntry(record);
    return { entry: this.clone(record), conflictedEntryIds };
  }

  validateEntry(input: {
    ownerId: string;
    entryId: string;
    evidenceIds?: string[];
    resolveConflicts?: boolean;
    nowIso?: string;
  }): { ok: true; entry: BlackboardEntryRecord; supersededEntryIds: string[] } | { ok: false; code: string; reason: string } {
    const entry = this.entries.get(input.entryId);
    if (!entry) return { ok: false, code: 'NOT_FOUND', reason: `Blackboard entry "${input.entryId}" not found.` };
    if (entry.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Blackboard entry belongs to another owner.' };
    }

    const mergedEvidence = Array.from(
      new Set([...entry.sourceEvidenceIds, ...(input.evidenceIds ?? [])]),
    );
    if (mergedEvidence.length === 0) {
      return {
        ok: false,
        code: 'EVIDENCE_REQUIRED',
        reason: 'At least one source evidence ID is required to validate a blackboard fact.',
      };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    entry.sourceEvidenceIds = mergedEvidence.slice(0, 30);
    entry.status = 'validated';
    entry.confidence = 'CONFIRMED';
    entry.updatedAt = nowIso;

    const supersededEntryIds: string[] = [];
    if (input.resolveConflicts !== false) {
      for (const otherId of entry.disputedByEntryIds) {
        const other = this.entries.get(otherId);
        if (other && other.ownerId === input.ownerId && other.status === 'disputed') {
          other.status = 'stale';
          other.updatedAt = nowIso;
          this.persistEntry(other);
          supersededEntryIds.push(otherId);
        }
      }
      entry.disputedByEntryIds = [];
    }

    this.persistEntry(entry);
    return { ok: true, entry: this.clone(entry), supersededEntryIds };
  }

  /**
   * Spec 29.13 #4: Marks blackboard entries whose baseRevision differs from the
   * current project revision as `stale` so workers never trust outdated facts.
   */
  markRevisionStale(ownerId: string, projectId: string, currentRevision: string, nowIso = new Date().toISOString()): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.ownerId !== ownerId || entry.projectId !== projectId) continue;
      if (entry.status === 'stale' || entry.status === 'expired') continue;
      if (entry.baseRevision && entry.baseRevision !== currentRevision) {
        entry.status = 'stale';
        entry.updatedAt = nowIso;
        this.persistEntry(entry);
        count += 1;
      }
    }
    return count;
  }

  listEntries(query: {
    ownerId: string;
    projectId: string;
    entryType?: BlackboardEntryType;
    status?: BlackboardStatus;
    swarmId?: string;
    includeExpired?: boolean;
    nowMs?: number;
  }): BlackboardEntryRecord[] {
    const nowMs = query.nowMs ?? Date.now();
    const out: BlackboardEntryRecord[] = [];
    for (const entry of this.entries.values()) {
      if (entry.ownerId !== query.ownerId || entry.projectId !== query.projectId) continue;
      if (entry.expiresAt && entry.status !== 'expired') {
        const expMs = Date.parse(entry.expiresAt);
        if (Number.isFinite(expMs) && expMs <= nowMs) {
          entry.status = 'expired';
        }
      }
      if (!query.includeExpired && entry.status === 'expired') continue;
      if (query.entryType && entry.entryType !== query.entryType) continue;
      if (query.status && entry.status !== query.status) continue;
      if (query.swarmId && entry.swarmId !== query.swarmId) continue;
      out.push(this.clone(entry));
    }
    return out;
  }

  getBoundedSummary(input: {
    ownerId: string;
    projectId: string;
    maxChars?: number;
    nowMs?: number;
  }): string {
    const maxChars = Math.max(200, Math.min(8000, Math.floor(input.maxChars ?? 2000)));
    const items = this.listEntries({
      ownerId: input.ownerId,
      projectId: input.projectId,
      nowMs: input.nowMs,
    });
    if (items.length === 0) return '';

    const rank: Record<BlackboardStatus, number> = {
      validated: 0,
      disputed: 1,
      proposed: 2,
      stale: 3,
      expired: 4,
    };
    items.sort((a, b) => rank[a.status] - rank[b.status]);

    const lines: string[] = [];
    let used = 0;
    for (const item of items) {
      const line = `- [${item.status.toUpperCase()} | ${item.entryType} | ${item.key}${item.baseRevision ? ` @${item.baseRevision}` : ''}] ${JSON.stringify(item.value).slice(0, 220)}`;
      const safe = String(redactForPersistence(line));
      if (used + safe.length + 1 > maxChars) break;
      lines.push(safe);
      used += safe.length + 1;
    }
    return lines.join('\n');
  }
}
