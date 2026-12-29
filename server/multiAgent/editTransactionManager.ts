import type {
  CodeChangesetFileEntry,
  CodeChangesetRecord,
} from '../../src/features/ai/multiAgent/types.ts';
import type { MultiAgentStore, PersistedEditTransactionRecord } from './store/types.ts';
import { redactForPersistence } from './store/redact.ts';
import type { WorkspaceManager } from './workspaceManager.ts';
import type { LeaseManager } from './leaseManager.ts';
import {
  buildSimpleUnifiedDiff,
  threeWayMergeText,
  type MergeConflictHunk,
} from './patchMerger.ts';
import { normalizeScopePath } from './taskAwarenessService.ts';

export type EditTransactionStatus =
  | 'staged'
  | 'conflict'
  | 'committed'
  | 'rolled_back'
  | 'rejected';

export interface EditTransactionRecord {
  txId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  taskId: string;
  workerId: string;
  workspaceId: string;
  parentTxId: string | null;
  changesetId: string | null;
  baseRevision: string;
  committedRevision: string | null;
  fencingToken: number;
  status: EditTransactionStatus;
  targetPaths: string[];
  mergedFiles: Record<string, string>;
  rollbackSnapshot: Record<string, string | null>;
  conflicts: Array<{ path: string; hunks: MergeConflictHunk[] }>;
  conflictSummary: string | null;
  createdAt: string;
  updatedAt: string;
  committedAt: string | null;
}

function cloneTx(tx: EditTransactionRecord): EditTransactionRecord {
  return {
    ...tx,
    targetPaths: [...tx.targetPaths],
    mergedFiles: { ...tx.mergedFiles },
    rollbackSnapshot: { ...tx.rollbackSnapshot },
    conflicts: tx.conflicts.map((c) => ({ path: c.path, hunks: c.hunks.map((h) => ({ ...h })) })),
  };
}

/**
 * Edit Transaction Manager enforcing fencing tokens, immutable base revisions,
 * three-way merges, atomic integration commits, full rollback snapshots, and
 * direct integration with existing `ai_code_changesets` (zero duplicate store).
 */
export class EditTransactionManager {
  private seq = 0;
  private revSeqByScope = new Map<string, number>();
  private readonly txs = new Map<string, EditTransactionRecord>();
  private readonly integrationFiles = new Map<string, Map<string, string>>(); // `${ownerId}::${projectId}` -> path -> content
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(
    private readonly store: MultiAgentStore,
    private readonly workspaces: WorkspaceManager,
    private readonly leases: LeaseManager,
  ) {}

  private trackWrite(promise: Promise<unknown>): void {
    this.pendingWrites.add(promise);
    void promise.finally(() => {
      this.pendingWrites.delete(promise);
    });
  }

  private persistTransaction(tx: EditTransactionRecord): void {
    const payload: PersistedEditTransactionRecord = {
      ...tx,
      targetPaths: [...tx.targetPaths],
      mergedFiles: { ...tx.mergedFiles },
      rollbackSnapshot: { ...tx.rollbackSnapshot },
      conflicts: tx.conflicts.map((c) => ({
        path: c.path,
        hunks: c.hunks.map((h) => ({ ...h }) as unknown as Record<string, unknown>),
      })),
    };
    this.trackWrite(this.store.upsertEditTransaction(payload));
  }

  async flushPendingWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWrites));
    }
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    const rows = await this.store.listEditTransactions(ownerId ? { ownerId } : undefined);
    const committedRows: PersistedEditTransactionRecord[] = [];
    for (const row of rows) {
      const tx: EditTransactionRecord = {
        ...row,
        targetPaths: [...row.targetPaths],
        mergedFiles: { ...row.mergedFiles },
        rollbackSnapshot: { ...row.rollbackSnapshot },
        conflicts: row.conflicts.map((c) => ({
          path: c.path,
          hunks: c.hunks.map((h) => h as unknown as MergeConflictHunk),
        })),
      };
      this.txs.set(tx.txId, tx);

      // Keep revision numbers strictly monotonic after restart
      if (tx.committedRevision) {
        const match = /^rev_(\d+)$/.exec(tx.committedRevision);
        if (match) {
          const revNum = Number(match[1]);
          const k = this.scopeKey(tx.ownerId, tx.projectId);
          const current = this.revSeqByScope.get(k) ?? 0;
          if (Number.isFinite(revNum) && revNum > current) {
            this.revSeqByScope.set(k, revNum);
          }
        }
      }

      if (tx.status === 'committed') {
        committedRows.push(row);
      }
    }

    // Replay committed transaction file overlays in commit order so integration HEAD survives restart
    committedRows.sort((a, b) => {
      const revA = Number(/^rev_(\d+)$/.exec(a.committedRevision ?? '')?.[1] ?? 0);
      const revB = Number(/^rev_(\d+)$/.exec(b.committedRevision ?? '')?.[1] ?? 0);
      if (revA !== revB) return revA - revB;
      return (a.committedAt ?? a.updatedAt).localeCompare(b.committedAt ?? b.updatedAt);
    });
    for (const row of committedRows) {
      const k = this.scopeKey(row.ownerId, row.projectId);
      const map = this.integrationFiles.get(k) ?? new Map<string, string>();
      for (const filePath of row.targetPaths) {
        if (Object.prototype.hasOwnProperty.call(row.mergedFiles, filePath)) {
          map.set(filePath, row.mergedFiles[filePath]!);
        }
      }
      this.integrationFiles.set(k, map);
    }

    return rows.length;
  }

  private nextId(): string {
    this.seq += 1;
    return `etx_${Date.now()}_${this.seq}`;
  }

  private scopeKey(ownerId: string, projectId: string): string {
    return `${ownerId}::${projectId}`;
  }

  private nextRevision(ownerId: string, projectId: string): string {
    const k = this.scopeKey(ownerId, projectId);
    const next = (this.revSeqByScope.get(k) ?? 0) + 1;
    this.revSeqByScope.set(k, next);
    return `rev_${next}`;
  }

  seedIntegrationFile(ownerId: string, projectId: string, filePath: string, content: string): void {
    const safePath = normalizeScopePath(filePath);
    if (!safePath) return;
    const k = this.scopeKey(ownerId, projectId);
    const map = this.integrationFiles.get(k) ?? new Map<string, string>();
    map.set(safePath, content);
    this.integrationFiles.set(k, map);
  }

  getIntegrationFile(ownerId: string, projectId: string, filePath: string): string | null {
    const safePath = normalizeScopePath(filePath);
    if (!safePath) return null;
    const map = this.integrationFiles.get(this.scopeKey(ownerId, projectId));
    return map?.has(safePath) ? map.get(safePath)! : null;
  }

  async submitTransaction(input: {
    ownerId: string;
    projectId: string;
    runId?: string | null;
    taskId: string;
    workerId: string;
    workspaceId: string;
    fencingToken: number;
    parentTxId?: string | null;
    baseFiles?: Record<string, string>;
    repository?: string;
    baseBranch?: string;
    taskBranch?: string;
    nowMs?: number;
  }): Promise<
    | { ok: true; transaction: EditTransactionRecord; changeset: CodeChangesetRecord }
    | { ok: false; code: string; reason: string; transaction?: EditTransactionRecord }
  > {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const ws = this.workspaces.getWorkspace(input.ownerId, input.workspaceId);
    if (!ws) {
      return { ok: false, code: 'WORKSPACE_NOT_FOUND', reason: `Workspace "${input.workspaceId}" not found.` };
    }
    if (ws.projectId !== input.projectId || ws.workerId !== input.workerId) {
      return {
        ok: false,
        code: 'WORKSPACE_MISMATCH',
        reason: 'Workspace does not belong to the specified project/worker.',
      };
    }

    const targetPaths = Object.keys(ws.stagedFiles);
    if (targetPaths.length === 0) {
      return { ok: false, code: 'EMPTY_WORKSPACE', reason: 'No staged files found in workspace.' };
    }

    // Validate dependent patch-stack parent belongs to same owner & project
    const parentTxId = input.parentTxId?.trim() || null;
    if (parentTxId) {
      const parent = this.txs.get(parentTxId);
      if (!parent || parent.ownerId !== input.ownerId || parent.projectId !== input.projectId) {
        return {
          ok: false,
          code: 'INVALID_PARENT_TX',
          reason: `Parent transaction "${parentTxId}" not found in this owner/project scope.`,
        };
      }
      if (parent.status === 'conflict' || parent.status === 'rejected' || parent.status === 'rolled_back') {
        return {
          ok: false,
          code: 'PARENT_TX_NOT_USABLE',
          reason: `Parent transaction "${parentTxId}" is in status "${parent.status}".`,
        };
      }
    }

    // Enforce server-side fencing token on every target path (Spec 11.6)
    for (const filePath of targetPaths) {
      const fenceCheck = this.leases.validateFencingToken({
        ownerId: input.ownerId,
        projectId: input.projectId,
        workerId: input.workerId,
        resourcePath: filePath,
        fencingToken: input.fencingToken,
        nowMs,
      });
      if (!fenceCheck.ok) {
        return {
          ok: false,
          code: 'STALE_FENCING_TOKEN',
          reason: fenceCheck.reason,
        };
      }
    }

    const scopeMap = this.integrationFiles.get(this.scopeKey(input.ownerId, input.projectId));
    const mergedFiles: Record<string, string> = {};
    const rollbackSnapshot: Record<string, string | null> = {};
    const conflicts: Array<{ path: string; hunks: MergeConflictHunk[] }> = [];
    const fileEntries: CodeChangesetFileEntry[] = [];
    const diffParts: string[] = [];

    for (const filePath of targetPaths) {
      const theirs = ws.stagedFiles[filePath]!;
      const currentHead = scopeMap?.has(filePath) ? scopeMap.get(filePath)! : null;
      const baseText =
        input.baseFiles && Object.prototype.hasOwnProperty.call(input.baseFiles, filePath)
          ? input.baseFiles[filePath]!
          : (currentHead ?? '');

      rollbackSnapshot[filePath] = currentHead;

      const merge = threeWayMergeText({
        base: baseText,
        ours: currentHead ?? baseText,
        theirs,
      });

      if (merge.hasConflict) {
        conflicts.push({ path: filePath, hunks: merge.conflicts });
      }
      mergedFiles[filePath] = merge.mergedText;

      fileEntries.push({
        path: filePath,
        action: currentHead === null ? 'add' : 'modify',
        existedBefore: currentHead !== null,
        beforeRemoteSha: currentHead !== null ? ws.baseRevision : null,
        byteSizeBefore: currentHead !== null ? Buffer.byteLength(currentHead, 'utf8') : 0,
        byteSizeAfter: Buffer.byteLength(merge.mergedText, 'utf8'),
        beforeContent: currentHead,
        appliedContent: merge.mergedText,
      });
      const diff = buildSimpleUnifiedDiff(filePath, currentHead ?? '', merge.mergedText);
      if (diff) diffParts.push(diff);
    }

    const txId = this.nextId();
    const hasConflict = conflicts.length > 0;
    const conflictSummary = hasConflict
      ? `Merge conflict in ${conflicts.length} file(s): ${conflicts.map((c) => `${c.path} (${c.hunks.length} hunk(s))`).join(', ')}`
      : null;

    // Persist directly into existing ai_code_changesets store (zero duplicate changeset table)
    const changesetId = `cs_${txId}`;
    const changeset: CodeChangesetRecord = {
      id: changesetId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      runId: input.runId ?? ws.runId ?? null,
      taskId: input.taskId,
      repoKey: `${input.ownerId}/${input.projectId}`,
      provider: 'github',
      repository: input.repository?.trim() || input.projectId,
      baseBranch: input.baseBranch?.trim() || 'main',
      taskBranch: input.taskBranch?.trim() || `rea/${input.taskId}`,
      baseCommitSha: ws.baseRevision,
      status: hasConflict ? 'conflict' : 'validation',
      filesChanged: fileEntries,
      unifiedDiff: String(redactForPersistence(diffParts.join('\n\n'))).slice(0, 60_000),
      safetyReport: {
        txId,
        fencingToken: input.fencingToken,
        parentTxId,
        hasConflict,
      },
      validationSummary: {
        overall: 'not_run',
        ranAt: null,
        checks: [],
      },
      reviewerDecision: 'pending',
      reviewerNotes: conflictSummary,
      approvalId: null,
      approvalStatus: 'none',
      pushedCommitSha: null,
      pushedCommitUrl: null,
      rollbackAvailable: true,
      rolledBackAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const savedChangeset = await this.store.upsertCodeChangeset(changeset);

    const tx: EditTransactionRecord = {
      txId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      runId: input.runId ?? ws.runId ?? null,
      taskId: input.taskId,
      workerId: input.workerId,
      workspaceId: ws.workspaceId,
      parentTxId,
      changesetId: savedChangeset.id,
      baseRevision: ws.baseRevision,
      committedRevision: null,
      fencingToken: input.fencingToken,
      status: hasConflict ? 'conflict' : 'staged',
      targetPaths,
      mergedFiles,
      rollbackSnapshot,
      conflicts,
      conflictSummary,
      createdAt: nowIso,
      updatedAt: nowIso,
      committedAt: null,
    };
    this.txs.set(tx.txId, tx);
    this.persistTransaction(tx);

    if (hasConflict) {
      return {
        ok: false,
        code: 'MERGE_CONFLICT',
        reason: conflictSummary!,
        transaction: cloneTx(tx),
      };
    }

    return { ok: true, transaction: cloneTx(tx), changeset: savedChangeset };
  }

  async commitTransaction(input: {
    ownerId: string;
    txId: string;
    nowMs?: number;
  }): Promise<{ ok: true; transaction: EditTransactionRecord } | { ok: false; code: string; reason: string }> {
    const tx = this.txs.get(input.txId);
    if (!tx) return { ok: false, code: 'NOT_FOUND', reason: `Transaction "${input.txId}" not found.` };
    if (tx.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Transaction belongs to another owner.' };
    }
    if (tx.status === 'committed') {
      return { ok: true, transaction: cloneTx(tx) };
    }
    if (tx.status !== 'staged') {
      return {
        ok: false,
        code: 'TX_NOT_COMMITTABLE',
        reason: `Transaction "${tx.txId}" is "${tx.status}" and cannot be committed.`,
      };
    }

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // Atomic integration apply
    const k = this.scopeKey(tx.ownerId, tx.projectId);
    const map = this.integrationFiles.get(k) ?? new Map<string, string>();
    for (const filePath of tx.targetPaths) {
      map.set(filePath, tx.mergedFiles[filePath]!);
    }
    this.integrationFiles.set(k, map);

    tx.status = 'committed';
    tx.committedRevision = this.nextRevision(tx.ownerId, tx.projectId);
    tx.committedAt = nowIso;
    tx.updatedAt = nowIso;

    this.workspaces.markCommitted(tx.ownerId, tx.workspaceId, nowIso);
    this.leases.releaseAllForTask(tx.ownerId, tx.taskId, nowMs);

    if (tx.changesetId) {
      const existing = await this.store.getCodeChangeset(tx.changesetId, tx.ownerId);
      if (existing) {
        await this.store.upsertCodeChangeset({
          ...existing,
          status: 'review',
          updatedAt: nowIso,
        });
      }
    }

    this.persistTransaction(tx);
    return { ok: true, transaction: cloneTx(tx) };
  }

  async rollbackTransaction(input: {
    ownerId: string;
    txId: string;
    reason?: string;
    nowMs?: number;
  }): Promise<{ ok: true; transaction: EditTransactionRecord } | { ok: false; code: string; reason: string }> {
    const tx = this.txs.get(input.txId);
    if (!tx) return { ok: false, code: 'NOT_FOUND', reason: `Transaction "${input.txId}" not found.` };
    if (tx.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Transaction belongs to another owner.' };
    }
    if (tx.status === 'rolled_back') {
      return { ok: true, transaction: cloneTx(tx) };
    }

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (tx.status === 'committed') {
      const k = this.scopeKey(tx.ownerId, tx.projectId);
      const map = this.integrationFiles.get(k) ?? new Map<string, string>();
      for (const filePath of tx.targetPaths) {
        const before = tx.rollbackSnapshot[filePath];
        if (before === null || before === undefined) {
          map.delete(filePath);
        } else {
          map.set(filePath, before);
        }
      }
      this.integrationFiles.set(k, map);
    }

    tx.status = 'rolled_back';
    tx.updatedAt = nowIso;

    if (tx.changesetId) {
      const existing = await this.store.getCodeChangeset(tx.changesetId, tx.ownerId);
      if (existing) {
        await this.store.upsertCodeChangeset({
          ...existing,
          status: 'rolled_back',
          rolledBackAt: nowIso,
          reviewerNotes: input.reason
            ? String(redactForPersistence(input.reason)).slice(0, 400)
            : existing.reviewerNotes,
          updatedAt: nowIso,
        });
      }
    }

    this.persistTransaction(tx);
    return { ok: true, transaction: cloneTx(tx) };
  }

  getTransaction(ownerId: string, txId: string): EditTransactionRecord | null {
    const tx = this.txs.get(txId);
    if (!tx || tx.ownerId !== ownerId) return null;
    return cloneTx(tx);
  }

  listTransactions(input: {
    ownerId: string;
    projectId?: string;
    status?: EditTransactionStatus;
  }): EditTransactionRecord[] {
    const out: EditTransactionRecord[] = [];
    for (const tx of this.txs.values()) {
      if (tx.ownerId !== input.ownerId) continue;
      if (input.projectId && tx.projectId !== input.projectId) continue;
      if (input.status && tx.status !== input.status) continue;
      out.push(cloneTx(tx));
    }
    return out;
  }
}
