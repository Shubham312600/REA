import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceIsolationMode } from './workspaceManager.ts';

export interface ExecCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type SafeGitExecRunner = (
  cmd: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; maxBufferBytes: number },
) => Promise<ExecCommandResult>;

export interface GitAvailabilityProbe {
  available: boolean;
  gitVersion: string | null;
  reason: string | null;
}

export interface ProvisionedWorktreeResult {
  isolationMode: WorkspaceIsolationMode;
  worktreePath: string | null;
  baseRevision: string;
  fallbackReason: string | null;
}

export interface WorktreeStatusEntry {
  status: string;
  filePath: string;
}

const SAFE_WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/-]{1,80}$/;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER_BYTES = 512 * 1024;

function defaultExecRunner(
  cmd: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; maxBufferBytes: number },
): Promise<ExecCommandResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBufferBytes,
        shell: false,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const exitCode =
            typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? Number((err as { code: number }).code)
              : 1;
          resolve({
            exitCode,
            stdout: String(stdout ?? ''),
            stderr: String(stderr || err.message || ''),
          });
          return;
        }
        resolve({
          exitCode: 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        });
      },
    );
  });
}

function isStrictlyInsideRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  return Boolean(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

export interface GitWorktreeAdapterOptions {
  repoRoot: string;
  worktreeRoot: string;
  execRunner?: SafeGitExecRunner;
  timeoutMs?: number;
  maxBufferBytes?: number;
}

/**
 * Safe local Git worktree adapter with strict containment, flag-injection
 * blocking, `shell: false` execution, and honest fallback to `patch_overlay`
 * whenever Git or `.git` metadata is unavailable (e.g. inside containers).
 */
export class GitWorktreeAdapter {
  private readonly repoRoot: string;
  private readonly worktreeRoot: string;
  private readonly execRunner: SafeGitExecRunner;
  private readonly timeoutMs: number;
  private readonly maxBufferBytes: number;

  constructor(options: GitWorktreeAdapterOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.worktreeRoot = path.resolve(options.worktreeRoot);
    this.execRunner = options.execRunner ?? defaultExecRunner;
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.maxBufferBytes = Math.max(16 * 1024, options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES);
  }

  private runGit(args: string[], cwd = this.repoRoot): Promise<ExecCommandResult> {
    return this.execRunner('git', args, {
      cwd,
      timeoutMs: this.timeoutMs,
      maxBufferBytes: this.maxBufferBytes,
    });
  }

  resolveConfinedWorktreePath(workspaceId: string): string | null {
    if (!SAFE_WORKSPACE_ID_RE.test(workspaceId)) return null;
    const candidate = path.resolve(this.worktreeRoot, workspaceId);
    return isStrictlyInsideRoot(this.worktreeRoot, candidate) ? candidate : null;
  }

  validateBaseRevision(baseRevision: string): boolean {
    const trimmed = baseRevision.trim();
    if (!trimmed || trimmed.startsWith('-') || trimmed.includes('..') || trimmed.includes('\0')) {
      return false;
    }
    return SAFE_GIT_REF_RE.test(trimmed);
  }

  async probeAvailability(): Promise<GitAvailabilityProbe> {
    if (!fs.existsSync(this.repoRoot)) {
      return {
        available: false,
        gitVersion: null,
        reason: `Repository root "${this.repoRoot}" does not exist.`,
      };
    }

    const versionRes = await this.runGit(['--version']);
    if (versionRes.exitCode !== 0) {
      return {
        available: false,
        gitVersion: null,
        reason: `git binary unavailable: ${versionRes.stderr.trim() || 'command failed'}.`,
      };
    }

    const repoCheck = await this.runGit(['rev-parse', '--is-inside-work-tree']);
    if (repoCheck.exitCode !== 0 || repoCheck.stdout.trim() !== 'true') {
      return {
        available: false,
        gitVersion: versionRes.stdout.trim().slice(0, 80) || null,
        reason: 'Directory is not a Git work tree; falling back to patch_overlay isolation.',
      };
    }

    return {
      available: true,
      gitVersion: versionRes.stdout.trim().slice(0, 80) || null,
      reason: null,
    };
  }

  async createWorktreeOrFallback(input: {
    workspaceId: string;
    baseRevision: string;
  }): Promise<ProvisionedWorktreeResult> {
    const baseRevision = input.baseRevision.trim();
    if (!this.validateBaseRevision(baseRevision)) {
      return {
        isolationMode: 'patch_overlay',
        worktreePath: null,
        baseRevision,
        fallbackReason: `Unsafe or invalid baseRevision "${baseRevision}"; using patch_overlay.`,
      };
    }

    const confinedPath = this.resolveConfinedWorktreePath(input.workspaceId);
    if (!confinedPath) {
      return {
        isolationMode: 'patch_overlay',
        worktreePath: null,
        baseRevision,
        fallbackReason: `Workspace ID "${input.workspaceId}" failed containment validation; using patch_overlay.`,
      };
    }

    const probe = await this.probeAvailability();
    if (!probe.available) {
      return {
        isolationMode: 'patch_overlay',
        worktreePath: null,
        baseRevision,
        fallbackReason: probe.reason ?? 'Git unavailable; using patch_overlay.',
      };
    }

    const addRes = await this.runGit([
      'worktree',
      'add',
      '--detach',
      confinedPath,
      baseRevision,
    ]);
    if (addRes.exitCode !== 0) {
      return {
        isolationMode: 'patch_overlay',
        worktreePath: null,
        baseRevision,
        fallbackReason: `git worktree add failed: ${(addRes.stderr || addRes.stdout).trim().slice(0, 200)}; falling back to patch_overlay.`,
      };
    }

    return {
      isolationMode: 'git_worktree',
      worktreePath: confinedPath,
      baseRevision,
      fallbackReason: null,
    };
  }

  async getStatus(worktreePath: string): Promise<{ ok: boolean; entries: WorktreeStatusEntry[]; error?: string }> {
    if (!isStrictlyInsideRoot(this.worktreeRoot, worktreePath)) {
      return { ok: false, entries: [], error: 'Refused to inspect path outside confined worktreeRoot.' };
    }
    const res = await this.runGit(['status', '--porcelain=v1'], worktreePath);
    if (res.exitCode !== 0) {
      return { ok: false, entries: [], error: (res.stderr || res.stdout).trim().slice(0, 200) };
    }
    const entries: WorktreeStatusEntry[] = res.stdout
      .split(/\r?\n/)
      .filter((line) => line.length >= 4)
      .slice(0, 500)
      .map((line) => ({
        status: line.slice(0, 2).trim(),
        filePath: line.slice(3).trim(),
      }));
    return { ok: true, entries };
  }

  async removeWorktree(worktreePath: string): Promise<{ ok: boolean; error?: string }> {
    if (!isStrictlyInsideRoot(this.worktreeRoot, worktreePath)) {
      return { ok: false, error: 'Refused to remove path outside confined worktreeRoot.' };
    }
    const rmRes = await this.runGit(['worktree', 'remove', '--force', '--', worktreePath]);
    await this.runGit(['worktree', 'prune']);
    if (rmRes.exitCode !== 0) {
      return { ok: false, error: (rmRes.stderr || rmRes.stdout).trim().slice(0, 200) };
    }
    return { ok: true };
  }
}
