import { normalizeScopePath } from './taskAwarenessService.ts';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';
import type { GitWorktreeAdapter } from './gitWorktreeAdapter.ts';

export type WorkspaceIsolationMode = 'patch_overlay' | 'git_worktree';
export type WorkspaceStatus = 'active' | 'preserved' | 'committed' | 'archived';

export interface WorkerWorkspaceRecord {
  workspaceId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  taskId: string | null;
  workerId: string;
  isolationMode: WorkspaceIsolationMode;
  baseRevision: string;
  status: WorkspaceStatus;
  stagedFiles: Record<string, string>;
  preservedNote: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

const MAX_WORKSPACES_PER_OWNER = 200;
const MAX_STAGED_FILES_PER_WORKSPACE = 100;
const MAX_STAGED_FILE_BYTES = 256 * 1024;

function cloneWorkspace(ws: WorkerWorkspaceRecord): WorkerWorkspaceRecord {
  return { ...ws, stagedFiles: { ...ws.stagedFiles } };
}

/**
 * Isolated per-worker workspace manager anchored to an immutable baseRevision.
 * Uses safe patch-overlay isolation (disclosing 'patch_overlay' where Git worktrees
 * are unavailable in the runtime environment) so concurrent workers never mutate
 * each other's staged files or the shared base tree.
 */
export class WorkspaceManager {
  private seq = 0;
  private readonly workspaces = new Map<string, WorkerWorkspaceRecord>();
  private readonly workspaceMeta = new Map<
    string,
    { worktreePath: string | null; fallbackReason: string | null }
  >();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(
    private readonly store?: MultiAgentStore,
    private readonly gitWorktreeAdapter?: GitWorktreeAdapter,
  ) {}

  private trackWrite(promise: Promise<unknown>): void {
    this.pendingWrites.add(promise);
    void promise.finally(() => {
      this.pendingWrites.delete(promise);
    });
  }

  private persistWorkspace(ws: WorkerWorkspaceRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertWorkerWorkspace(cloneWorkspace(ws)));
  }

  async flushPendingWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWrites));
    }
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const rows = await this.store.listWorkerWorkspaces(ownerId ? { ownerId } : undefined);
    for (const row of rows) {
      this.workspaces.set(row.workspaceId, {
        ...row,
        stagedFiles: { ...row.stagedFiles },
      });
    }
    return rows.length;
  }

  private nextId(): string {
    this.seq += 1;
    return `ws_${Date.now()}_${this.seq}`;
  }

  createWorkspace(input: {
    ownerId: string;
    projectId: string;
    runId?: string | null;
    taskId?: string | null;
    workerId: string;
    baseRevision: string;
    isolationMode?: WorkspaceIsolationMode;
    nowIso?: string;
  }): { ok: true; workspace: WorkerWorkspaceRecord } | { ok: false; code: string; reason: string } {
    const ownerId = input.ownerId.trim();
    const projectId = input.projectId.trim();
    const workerId = input.workerId.trim();
    const baseRevision = input.baseRevision.trim();

    if (!ownerId || !projectId || !workerId || !baseRevision) {
      return {
        ok: false,
        code: 'INVALID_WORKSPACE_INPUT',
        reason: 'ownerId, projectId, workerId, and immutable baseRevision are required.',
      };
    }

    let ownerCount = 0;
    for (const ws of this.workspaces.values()) {
      if (ws.ownerId === ownerId && ws.status !== 'archived') ownerCount += 1;
    }
    if (ownerCount >= MAX_WORKSPACES_PER_OWNER) {
      return {
        ok: false,
        code: 'WORKSPACE_LIMIT_EXCEEDED',
        reason: `Maximum active workspaces (${MAX_WORKSPACES_PER_OWNER}) reached for owner.`,
      };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const record: WorkerWorkspaceRecord = {
      workspaceId: this.nextId(),
      ownerId,
      projectId,
      runId: input.runId?.trim() || null,
      taskId: input.taskId?.trim() || null,
      workerId,
      isolationMode: input.isolationMode === 'git_worktree' ? 'git_worktree' : 'patch_overlay',
      baseRevision: baseRevision.slice(0, 80),
      status: 'active',
      stagedFiles: {},
      preservedNote: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      closedAt: null,
    };
    this.workspaces.set(record.workspaceId, record);
    this.persistWorkspace(record);
    return { ok: true, workspace: cloneWorkspace(record) };
  }

  /**
   * Provisions a real local Git worktree when requested and supported, or
   * honestly falls back to `patch_overlay` isolation while recording the reason.
   */
  async createIsolatedWorkspaceWithFallback(input: {
    ownerId: string;
    projectId: string;
    runId?: string | null;
    taskId?: string | null;
    workerId: string;
    baseRevision: string;
    preferGitWorktree?: boolean;
    nowIso?: string;
  }): Promise<
    | {
        ok: true;
        workspace: WorkerWorkspaceRecord;
        worktreePath: string | null;
        fallbackReason: string | null;
      }
    | { ok: false; code: string; reason: string }
  > {
    const preferWorktree = input.preferGitWorktree !== false;
    const baseResult = this.createWorkspace({
      ...input,
      isolationMode: 'patch_overlay',
    });
    if (!baseResult.ok) return baseResult;

    if (!preferWorktree) {
      this.workspaceMeta.set(baseResult.workspace.workspaceId, {
        worktreePath: null,
        fallbackReason: 'Caller requested patch_overlay isolation directly.',
      });
      return {
        ok: true,
        workspace: baseResult.workspace,
        worktreePath: null,
        fallbackReason: 'Caller requested patch_overlay isolation directly.',
      };
    }

    if (!this.gitWorktreeAdapter) {
      const reason = 'No GitWorktreeAdapter configured; using patch_overlay isolation.';
      this.workspaceMeta.set(baseResult.workspace.workspaceId, {
        worktreePath: null,
        fallbackReason: reason,
      });
      return {
        ok: true,
        workspace: baseResult.workspace,
        worktreePath: null,
        fallbackReason: reason,
      };
    }

    const provisioned = await this.gitWorktreeAdapter.createWorktreeOrFallback({
      workspaceId: baseResult.workspace.workspaceId,
      baseRevision: baseResult.workspace.baseRevision,
    });

    const record = this.workspaces.get(baseResult.workspace.workspaceId)!;
    record.isolationMode = provisioned.isolationMode;
    this.workspaceMeta.set(record.workspaceId, {
      worktreePath: provisioned.worktreePath,
      fallbackReason: provisioned.fallbackReason,
    });
    this.persistWorkspace(record);

    return {
      ok: true,
      workspace: cloneWorkspace(record),
      worktreePath: provisioned.worktreePath,
      fallbackReason: provisioned.fallbackReason,
    };
  }

  getWorkspaceFallbackInfo(
    ownerId: string,
    workspaceId: string,
  ): { worktreePath: string | null; fallbackReason: string | null } | null {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.ownerId !== ownerId) return null;
    return this.workspaceMeta.get(workspaceId) ?? { worktreePath: null, fallbackReason: null };
  }

  getWorkspace(ownerId: string, workspaceId: string): WorkerWorkspaceRecord | null {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.ownerId !== ownerId) return null;
    return cloneWorkspace(ws);
  }

  listWorkspaces(input: {
    ownerId: string;
    projectId?: string;
    workerId?: string;
    status?: WorkspaceStatus;
  }): WorkerWorkspaceRecord[] {
    const out: WorkerWorkspaceRecord[] = [];
    for (const ws of this.workspaces.values()) {
      if (ws.ownerId !== input.ownerId) continue;
      if (input.projectId && ws.projectId !== input.projectId) continue;
      if (input.workerId && ws.workerId !== input.workerId) continue;
      if (input.status && ws.status !== input.status) continue;
      out.push(cloneWorkspace(ws));
    }
    return out;
  }

  stageFileOverlay(input: {
    ownerId: string;
    workspaceId: string;
    filePath: string;
    content: string;
    nowIso?: string;
  }): { ok: true; path: string; workspace: WorkerWorkspaceRecord } | { ok: false; code: string; reason: string } {
    const ws = this.workspaces.get(input.workspaceId);
    if (!ws) return { ok: false, code: 'NOT_FOUND', reason: `Workspace "${input.workspaceId}" not found.` };
    if (ws.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Workspace belongs to another owner.' };
    }
    if (ws.status !== 'active') {
      return {
        ok: false,
        code: 'WORKSPACE_NOT_ACTIVE',
        reason: `Workspace "${ws.workspaceId}" is ${ws.status} and cannot accept staged writes.`,
      };
    }

    const rawPath = input.filePath.trim();
    if (!rawPath || rawPath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(rawPath)) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        reason: 'Absolute paths are forbidden in isolated workspaces.',
      };
    }
    const safePath = normalizeScopePath(rawPath);
    if (!safePath) {
      return {
        ok: false,
        code: 'PATH_TRAVERSAL_BLOCKED',
        reason: `Path "${rawPath}" failed normalization or contained traversal segments.`,
      };
    }

    const byteLen = Buffer.byteLength(input.content, 'utf8');
    if (byteLen > MAX_STAGED_FILE_BYTES) {
      return {
        ok: false,
        code: 'FILE_TOO_LARGE',
        reason: `Staged file exceeds ${MAX_STAGED_FILE_BYTES} byte limit.`,
      };
    }

    if (!(safePath in ws.stagedFiles) && Object.keys(ws.stagedFiles).length >= MAX_STAGED_FILES_PER_WORKSPACE) {
      return {
        ok: false,
        code: 'STAGED_FILE_LIMIT_EXCEEDED',
        reason: `Workspace cannot stage more than ${MAX_STAGED_FILES_PER_WORKSPACE} files.`,
      };
    }

    ws.stagedFiles[safePath] = input.content;
    ws.updatedAt = input.nowIso ?? new Date().toISOString();
    this.persistWorkspace(ws);
    return { ok: true, path: safePath, workspace: cloneWorkspace(ws) };
  }

  getStagedFile(ownerId: string, workspaceId: string, filePath: string): string | null {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.ownerId !== ownerId) return null;
    const safePath = normalizeScopePath(filePath);
    if (!safePath) return null;
    return Object.prototype.hasOwnProperty.call(ws.stagedFiles, safePath)
      ? ws.stagedFiles[safePath]!
      : null;
  }

  preserveUnsubmittedPatch(input: {
    ownerId: string;
    workspaceId: string;
    note?: string;
    nowIso?: string;
  }): { ok: true; workspace: WorkerWorkspaceRecord } | { ok: false; code: string; reason: string } {
    const ws = this.workspaces.get(input.workspaceId);
    if (!ws) return { ok: false, code: 'NOT_FOUND', reason: `Workspace "${input.workspaceId}" not found.` };
    if (ws.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Workspace belongs to another owner.' };
    }
    if (ws.status === 'archived' || ws.status === 'committed') {
      return {
        ok: false,
        code: 'WORKSPACE_CLOSED',
        reason: `Cannot preserve workspace already marked ${ws.status}.`,
      };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    ws.status = 'preserved';
    ws.preservedNote = input.note
      ? String(redactForPersistence(input.note.trim())).slice(0, 400)
      : 'Unsubmitted overlay preserved for recovery or reassignment.';
    ws.updatedAt = nowIso;
    this.persistWorkspace(ws);
    return { ok: true, workspace: cloneWorkspace(ws) };
  }

  markCommitted(
    ownerId: string,
    workspaceId: string,
    nowIso = new Date().toISOString(),
  ): WorkerWorkspaceRecord | null {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.ownerId !== ownerId) return null;
    ws.status = 'committed';
    ws.updatedAt = nowIso;
    ws.closedAt = nowIso;
    this.persistWorkspace(ws);
    return cloneWorkspace(ws);
  }

  archiveWorkspace(
    ownerId: string,
    workspaceId: string,
    nowIso = new Date().toISOString(),
  ): WorkerWorkspaceRecord | null {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.ownerId !== ownerId) return null;
    ws.status = 'archived';
    ws.updatedAt = nowIso;
    ws.closedAt = nowIso;
    this.persistWorkspace(ws);
    return cloneWorkspace(ws);
  }
}
