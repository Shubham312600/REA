import { createHash } from 'node:crypto';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';
import { normalizeScopePath } from './taskAwarenessService.ts';

export const LAYERED_MEMORY_CLASSES = [
  'project',
  'technical',
  'task',
  'failure',
  'operational',
] as const;

export type LayeredMemoryClass = (typeof LAYERED_MEMORY_CLASSES)[number];

export type LayeredMemoryStatus =
  | 'proposed'
  | 'confirmed'
  | 'disputed'
  | 'stale'
  | 'archived';

export type LayeredMemoryConfidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type LayeredMemorySensitivity = 'internal' | 'restricted' | 'public_summary';

export interface LayeredMemoryRecord {
  memoryId: string;
  ownerId: string;
  projectId: string;
  memoryClass: LayeredMemoryClass;
  key: string;
  title: string;
  content: string;
  structuredData: Record<string, unknown>;
  contentHash: string;
  sourceEvidenceIds: string[];
  linkedPaths: string[];
  authorId: string;
  validatorId: string | null;
  repoRevision: string | null;
  contractVersion: string | null;
  confidence: LayeredMemoryConfidence;
  verificationStatus: LayeredMemoryStatus;
  sensitivity: LayeredMemorySensitivity;
  revalidationTrigger: string | null;
  supersedesId: string | null;
  supersededById: string | null;
  lastValidatedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProposeMemoryResult {
  memory: LayeredMemoryRecord;
  deduplicated: boolean;
  conflictDetected: boolean;
  disputedMemoryIds: string[];
}

export interface RetrieveBoundedResult {
  items: LayeredMemoryRecord[];
  omittedCount: number;
  staleCount: number;
  disputedCount: number;
  formattedBlock: string;
}

export interface MemoryHygieneReport {
  deduplicated: number;
  archivedExpired: number;
  archivedRetention: number;
  remainingActive: number;
}

const MAX_MEMORIES_PER_OWNER = 2_000;
const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function computeContentHash(
  memoryClass: LayeredMemoryClass,
  key: string,
  content: string,
  structuredData: Record<string, unknown>,
): string {
  const payload = `${memoryClass}|${key.toLowerCase()}|${content.trim().toLowerCase()}|${JSON.stringify(structuredData)}`;
  return createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

function cloneMemory(m: LayeredMemoryRecord): LayeredMemoryRecord {
  return {
    ...m,
    structuredData: { ...m.structuredData },
    sourceEvidenceIds: [...m.sourceEvidenceIds],
    linkedPaths: [...m.linkedPaths],
  };
}

/**
 * Autonomous Layered Project Memory Manager implementing Spec Section 28.8.
 * Supports 5 distinct memory classes (project, technical, task, failure, operational),
 * evidence-gated confirmation, automatic conflict flagging, change-driven staleness,
 * secret redaction, strict owner/project isolation, bounded prompt retrieval,
 * and retention/deduplication hygiene.
 */
export class LayeredMemoryManager {
  private seq = 0;
  private readonly recordsById = new Map<string, LayeredMemoryRecord>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(private readonly store?: MultiAgentStore) {}

  private trackWrite(promise: Promise<unknown>): void {
    this.pendingWrites.add(promise);
    void promise.finally(() => {
      this.pendingWrites.delete(promise);
    });
  }

  private persistRecord(record: LayeredMemoryRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertLayeredMemory(cloneMemory(record)));
  }

  async flushPendingWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWrites));
    }
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const rows = await this.store.listLayeredMemories(ownerId ? { ownerId } : undefined);
    for (const row of rows) {
      this.recordsById.set(row.memoryId, {
        ...row,
        structuredData: { ...row.structuredData },
        sourceEvidenceIds: [...row.sourceEvidenceIds],
        linkedPaths: [...row.linkedPaths],
      });
    }
    return rows.length;
  }

  private nextId(): string {
    this.seq += 1;
    return `lmem_${Date.now()}_${this.seq}`;
  }

  proposeMemory(input: {
    ownerId: string;
    projectId: string;
    memoryClass: LayeredMemoryClass;
    key: string;
    title: string;
    content: string;
    structuredData?: Record<string, unknown>;
    sourceEvidenceIds?: string[];
    linkedPaths?: string[];
    authorId: string;
    validatorId?: string | null;
    repoRevision?: string | null;
    contractVersion?: string | null;
    confidence?: LayeredMemoryConfidence;
    sensitivity?: LayeredMemorySensitivity;
    revalidationTrigger?: string | null;
    expiresAt?: string | null;
    supersedesId?: string | null;
    nowIso?: string;
  }): { ok: true; result: ProposeMemoryResult } | { ok: false; code: string; reason: string } {
    const ownerId = input.ownerId.trim();
    const projectId = input.projectId.trim();
    const key = input.key.trim().toLowerCase().slice(0, 160);
    if (!ownerId || !projectId || !key || !input.title.trim() || !input.content.trim()) {
      return {
        ok: false,
        code: 'INVALID_MEMORY_INPUT',
        reason: 'ownerId, projectId, key, title, and content are required.',
      };
    }

    const safeTitle = String(redactForPersistence(input.title.trim())).slice(0, 200);
    const safeContent = String(redactForPersistence(input.content.trim())).slice(0, 2_000);
    const safeStructured =
      input.structuredData && typeof input.structuredData === 'object' && !Array.isArray(input.structuredData)
        ? (redactForPersistence(input.structuredData) as Record<string, unknown>)
        : {};
    const linkedPaths = Array.from(
      new Set((input.linkedPaths ?? []).map(normalizeScopePath).filter(Boolean)),
    ).slice(0, 40);
    const sourceEvidenceIds = Array.from(
      new Set((input.sourceEvidenceIds ?? []).map((id) => id.trim()).filter(Boolean)),
    ).slice(0, 30);

    const contentHash = computeContentHash(input.memoryClass, key, safeContent, safeStructured);
    const nowIso = input.nowIso ?? new Date().toISOString();

    // Check existing active entries for the exact same owner + project + class + key
    const sameScopeKey: LayeredMemoryRecord[] = [];
    let ownerCount = 0;
    for (const rec of this.recordsById.values()) {
      if (rec.ownerId !== ownerId) continue;
      ownerCount += 1;
      if (
        rec.projectId === projectId &&
        rec.memoryClass === input.memoryClass &&
        rec.key === key &&
        rec.verificationStatus !== 'archived' &&
        !rec.supersededById
      ) {
        sameScopeKey.push(rec);
      }
    }

    const duplicate = sameScopeKey.find((r) => r.contentHash === contentHash);
    if (duplicate) {
      duplicate.updatedAt = nowIso;
      if (sourceEvidenceIds.length > 0) {
        duplicate.sourceEvidenceIds = Array.from(
          new Set([...duplicate.sourceEvidenceIds, ...sourceEvidenceIds]),
        ).slice(0, 30);
      }
      this.persistRecord(duplicate);
      return {
        ok: true,
        result: {
          memory: cloneMemory(duplicate),
          deduplicated: true,
          conflictDetected: duplicate.verificationStatus === 'disputed',
          disputedMemoryIds: [],
        },
      };
    }

    if (ownerCount >= MAX_MEMORIES_PER_OWNER) {
      return {
        ok: false,
        code: 'MEMORY_LIMIT_EXCEEDED',
        reason: `Maximum layered memory records (${MAX_MEMORIES_PER_OWNER}) reached for owner.`,
      };
    }

    // Spec 28.8.3: Technical facts start as 'proposed' unless backed by evidence or explicit validator
    const hasEvidenceOrValidator = sourceEvidenceIds.length > 0 && Boolean(input.validatorId?.trim());
    const initialStatus: LayeredMemoryStatus = hasEvidenceOrValidator ? 'confirmed' : 'proposed';

    const disputedMemoryIds: string[] = [];
    let status: LayeredMemoryStatus = initialStatus;

    // Detect conflicts with existing non-superseded active memories sharing the same class+key
    const supersedesId = input.supersedesId?.trim() || null;
    const conflicting = sameScopeKey.filter(
      (r) => r.memoryId !== supersedesId && r.contentHash !== contentHash && r.verificationStatus !== 'stale',
    );
    if (conflicting.length > 0) {
      status = 'disputed';
      for (const existing of conflicting) {
        existing.verificationStatus = 'disputed';
        existing.updatedAt = nowIso;
        disputedMemoryIds.push(existing.memoryId);
        this.persistRecord(existing);
      }
    }

    const record: LayeredMemoryRecord = {
      memoryId: this.nextId(),
      ownerId,
      projectId,
      memoryClass: input.memoryClass,
      key,
      title: safeTitle,
      content: safeContent,
      structuredData: safeStructured,
      contentHash,
      sourceEvidenceIds,
      linkedPaths,
      authorId: input.authorId.trim().slice(0, 120),
      validatorId: hasEvidenceOrValidator ? input.validatorId!.trim().slice(0, 120) : null,
      repoRevision: input.repoRevision?.trim().slice(0, 80) || null,
      contractVersion: input.contractVersion?.trim().slice(0, 80) || null,
      confidence: input.confidence ?? (hasEvidenceOrValidator ? 'HIGH' : 'MEDIUM'),
      verificationStatus: status,
      sensitivity: input.sensitivity ?? 'internal',
      revalidationTrigger: input.revalidationTrigger?.trim().slice(0, 200) || null,
      supersedesId,
      supersededById: null,
      lastValidatedAt: hasEvidenceOrValidator ? nowIso : null,
      expiresAt: input.expiresAt?.trim() || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (supersedesId) {
      const prior = this.recordsById.get(supersedesId);
      if (prior && prior.ownerId === ownerId && prior.projectId === projectId) {
        prior.supersededById = record.memoryId;
        prior.verificationStatus = 'archived';
        prior.updatedAt = nowIso;
        this.persistRecord(prior);
      }
    }

    this.recordsById.set(record.memoryId, record);
    this.persistRecord(record);

    return {
      ok: true,
      result: {
        memory: cloneMemory(record),
        deduplicated: false,
        conflictDetected: disputedMemoryIds.length > 0,
        disputedMemoryIds,
      },
    };
  }

  confirmMemory(input: {
    ownerId: string;
    memoryId: string;
    validatorId: string;
    evidenceIds?: string[];
    supersedeDisputed?: boolean;
    nowIso?: string;
  }):
    | { ok: true; memory: LayeredMemoryRecord; archivedConflictIds: string[] }
    | { ok: false; code: string; reason: string } {
    const rec = this.recordsById.get(input.memoryId);
    if (!rec) return { ok: false, code: 'NOT_FOUND', reason: `Memory "${input.memoryId}" not found.` };
    if (rec.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Memory belongs to another owner.' };
    }

    const mergedEvidence = Array.from(
      new Set([...rec.sourceEvidenceIds, ...(input.evidenceIds ?? []).map((e) => e.trim()).filter(Boolean)]),
    ).slice(0, 30);

    // Spec 28.8.3: Only verified evidence can confirm a technical fact
    if (rec.memoryClass === 'technical' && mergedEvidence.length === 0) {
      return {
        ok: false,
        code: 'EVIDENCE_REQUIRED',
        reason: 'Confirming a technical memory requires at least one verified source evidence ID.',
      };
    }
    if (!input.validatorId.trim()) {
      return {
        ok: false,
        code: 'VALIDATOR_REQUIRED',
        reason: 'validatorId is required to confirm a memory record.',
      };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    rec.sourceEvidenceIds = mergedEvidence;
    rec.validatorId = input.validatorId.trim().slice(0, 120);
    rec.verificationStatus = 'confirmed';
    rec.confidence = 'HIGH';
    rec.lastValidatedAt = nowIso;
    rec.updatedAt = nowIso;
    this.persistRecord(rec);

    const archivedConflictIds: string[] = [];
    if (input.supersedeDisputed !== false) {
      for (const other of this.recordsById.values()) {
        if (
          other.memoryId !== rec.memoryId &&
          other.ownerId === rec.ownerId &&
          other.projectId === rec.projectId &&
          other.memoryClass === rec.memoryClass &&
          other.key === rec.key &&
          other.verificationStatus === 'disputed'
        ) {
          other.verificationStatus = 'archived';
          other.supersededById = rec.memoryId;
          other.updatedAt = nowIso;
          archivedConflictIds.push(other.memoryId);
          this.persistRecord(other);
        }
      }
    }

    return { ok: true, memory: cloneMemory(rec), archivedConflictIds };
  }

  invalidateForChange(input: {
    ownerId: string;
    projectId: string;
    changedPaths?: string[];
    newRevision?: string | null;
    reason?: string;
    nowIso?: string;
  }): { invalidatedIds: string[]; count: number } {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const normPaths = new Set((input.changedPaths ?? []).map(normalizeScopePath).filter(Boolean));
    const newRev = input.newRevision?.trim() || null;
    const invalidatedIds: string[] = [];

    for (const rec of this.recordsById.values()) {
      if (rec.ownerId !== input.ownerId || rec.projectId !== input.projectId) continue;
      if (rec.verificationStatus === 'archived' || rec.verificationStatus === 'stale') continue;

      const pathMatch =
        normPaths.size > 0 && rec.linkedPaths.some((linkedPath) => normPaths.has(linkedPath));
      const revMismatch =
        Boolean(newRev && rec.repoRevision && rec.repoRevision !== newRev) &&
        rec.memoryClass === 'technical' &&
        (normPaths.size === 0 || pathMatch);

      if (pathMatch || revMismatch) {
        rec.verificationStatus = 'stale';
        rec.revalidationTrigger =
          input.reason?.trim().slice(0, 200) ||
          (pathMatch ? 'Linked source path changed.' : `Repository moved to revision ${newRev}.`);
        rec.updatedAt = nowIso;
        invalidatedIds.push(rec.memoryId);
        this.persistRecord(rec);
      }
    }

    return { invalidatedIds, count: invalidatedIds.length };
  }

  retrieveBounded(input: {
    ownerId: string;
    projectId: string;
    classes?: LayeredMemoryClass[];
    query?: string;
    currentRevision?: string | null;
    includeStale?: boolean;
    includeDisputed?: boolean;
    includeArchived?: boolean;
    maxItems?: number;
    maxChars?: number;
    nowMs?: number;
  }): RetrieveBoundedResult {
    const nowMs = input.nowMs ?? Date.now();
    const maxItems = Math.max(1, Math.min(50, Math.floor(input.maxItems ?? 12)));
    const maxChars = Math.max(256, Math.min(16_000, Math.floor(input.maxChars ?? 3_500)));
    const classSet = input.classes && input.classes.length > 0 ? new Set(input.classes) : null;
    const queryTokens = (input.query ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter((tok) => tok.length >= 2);

    const candidates: Array<{ rec: LayeredMemoryRecord; score: number }> = [];
    for (const rec of this.recordsById.values()) {
      if (rec.ownerId !== input.ownerId || rec.projectId !== input.projectId) continue;
      if (classSet && !classSet.has(rec.memoryClass)) continue;
      if (rec.verificationStatus === 'archived' && !input.includeArchived) continue;
      if (rec.verificationStatus === 'stale' && input.includeStale === false) continue;
      if (rec.verificationStatus === 'disputed' && input.includeDisputed === false) continue;
      if (rec.expiresAt && Date.parse(rec.expiresAt) <= nowMs && !input.includeArchived) continue;

      let score = 0;
      if (rec.verificationStatus === 'confirmed') score += 40;
      else if (rec.verificationStatus === 'proposed') score += 20;
      else if (rec.verificationStatus === 'disputed') score += 15;
      else if (rec.verificationStatus === 'stale') score += 5;

      if (input.currentRevision && rec.repoRevision === input.currentRevision) {
        score += 18;
      }

      if (queryTokens.length > 0) {
        const hay = `${rec.key} ${rec.title} ${rec.content} ${rec.linkedPaths.join(' ')}`.toLowerCase();
        for (const tok of queryTokens) {
          if (hay.includes(tok)) score += 10;
        }
      }

      candidates.push({ rec, score });
    }

    candidates.sort(
      (a, b) => b.score - a.score || b.rec.updatedAt.localeCompare(a.rec.updatedAt),
    );

    const items: LayeredMemoryRecord[] = [];
    const lines: string[] = [];
    let usedChars = 0;
    let omittedCount = 0;
    let staleCount = 0;
    let disputedCount = 0;

    for (const { rec } of candidates) {
      if (items.length >= maxItems) {
        omittedCount += 1;
        continue;
      }
      const statusFlag =
        rec.verificationStatus === 'stale'
          ? 'STALE'
          : rec.verificationStatus === 'disputed'
            ? 'DISPUTED'
            : rec.verificationStatus.toUpperCase();
      const refs =
        rec.sourceEvidenceIds.length > 0 ? ` | refs:${rec.sourceEvidenceIds.slice(0, 3).join(',')}` : '';
      const line = `- [${rec.memoryClass}:${statusFlag} | ${rec.key}${refs}] ${rec.title}: ${rec.content.slice(0, 260)}`;
      if (usedChars + line.length + 1 > maxChars && items.length > 0) {
        omittedCount += 1;
        continue;
      }
      items.push(cloneMemory(rec));
      lines.push(line);
      usedChars += line.length + 1;
      if (rec.verificationStatus === 'stale') staleCount += 1;
      if (rec.verificationStatus === 'disputed') disputedCount += 1;
    }

    return {
      items,
      omittedCount,
      staleCount,
      disputedCount,
      formattedBlock: lines.join('\n'),
    };
  }

  runHygiene(input: {
    ownerId: string;
    projectId: string;
    retentionMs?: number;
    nowMs?: number;
  }): MemoryHygieneReport {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const retentionMs = Math.max(60_000, input.retentionMs ?? DEFAULT_RETENTION_MS);

    let deduplicated = 0;
    let archivedExpired = 0;
    let archivedRetention = 0;
    let remainingActive = 0;
    const seenHashes = new Set<string>();

    for (const rec of this.recordsById.values()) {
      if (rec.ownerId !== input.ownerId || rec.projectId !== input.projectId) continue;
      if (rec.verificationStatus === 'archived') continue;

      if (rec.expiresAt && Date.parse(rec.expiresAt) <= nowMs) {
        rec.verificationStatus = 'archived';
        rec.updatedAt = nowIso;
        archivedExpired += 1;
        this.persistRecord(rec);
        continue;
      }

      if (seenHashes.has(rec.contentHash)) {
        rec.verificationStatus = 'archived';
        rec.updatedAt = nowIso;
        deduplicated += 1;
        this.persistRecord(rec);
        continue;
      }
      seenHashes.add(rec.contentHash);

      const ageMs = nowMs - Date.parse(rec.updatedAt);
      if (rec.verificationStatus === 'stale' && ageMs > retentionMs) {
        rec.verificationStatus = 'archived';
        rec.updatedAt = nowIso;
        archivedRetention += 1;
        this.persistRecord(rec);
        continue;
      }

      remainingActive += 1;
    }

    return { deduplicated, archivedExpired, archivedRetention, remainingActive };
  }

  deleteProjectMemories(ownerId: string, projectId: string): number {
    let deleted = 0;
    for (const [id, rec] of this.recordsById.entries()) {
      if (rec.ownerId === ownerId && rec.projectId === projectId) {
        this.recordsById.delete(id);
        deleted += 1;
      }
    }
    if (this.store) {
      this.trackWrite(this.store.deleteLayeredMemoriesForProject(ownerId, projectId));
    }
    return deleted;
  }

  getMemory(ownerId: string, memoryId: string): LayeredMemoryRecord | null {
    const rec = this.recordsById.get(memoryId);
    if (!rec || rec.ownerId !== ownerId) return null;
    return cloneMemory(rec);
  }
}
