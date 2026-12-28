import { redactPotentialSecrets } from '../ai/reaAgentTools.ts';

export const GIT_WORKFLOW_STATES = [
  'created',
  'editing',
  'validation',
  'review',
  'awaiting_approval',
  'ready_to_push',
  'pushed',
  'validation_failed',
  'review_rejected',
  'approval_denied',
  'conflict',
  'rolled_back',
] as const;

export type GitWorkflowState = (typeof GIT_WORKFLOW_STATES)[number];

export const GIT_WORKFLOW_HAPPY_PATH: readonly GitWorkflowState[] = [
  'created',
  'editing',
  'validation',
  'review',
  'awaiting_approval',
  'ready_to_push',
  'pushed',
] as const;

export const GIT_WORKFLOW_FAILURE_STATES: ReadonlySet<GitWorkflowState> = new Set([
  'validation_failed',
  'review_rejected',
  'approval_denied',
  'conflict',
  'rolled_back',
]);

/**
 * Truthful, precise status copy per spec Section 5.4:
 * never claim "fixed" when a patch is only proposed, applied, or tested.
 */
export const GIT_WORKFLOW_LABELS: Record<GitWorkflowState, string> = {
  created: 'Proposed',
  editing: 'Applied in isolated workspace',
  validation: 'Validation running',
  review: 'Awaiting independent review',
  awaiting_approval: 'Awaiting human approval',
  ready_to_push: 'Approved — ready to push',
  pushed: 'Pushed',
  validation_failed: 'Validation failed',
  review_rejected: 'Review changes requested',
  approval_denied: 'Approval denied',
  conflict: 'Conflict detected',
  rolled_back: 'Rolled back',
};

const ALLOWED_TRANSITIONS: Record<GitWorkflowState, readonly GitWorkflowState[]> = {
  created: ['editing', 'conflict', 'rolled_back'],
  editing: ['validation', 'conflict', 'rolled_back'],
  validation: ['review', 'validation_failed', 'conflict', 'rolled_back'],
  review: ['awaiting_approval', 'review_rejected', 'conflict', 'rolled_back'],
  awaiting_approval: ['ready_to_push', 'approval_denied', 'conflict', 'rolled_back'],
  ready_to_push: ['pushed', 'conflict', 'approval_denied', 'rolled_back'],
  pushed: ['rolled_back'],
  validation_failed: ['editing', 'rolled_back'],
  review_rejected: ['editing', 'rolled_back'],
  approval_denied: ['editing', 'rolled_back'],
  conflict: ['editing', 'rolled_back'],
  rolled_back: [],
};

export function isValidGitWorkflowState(value: unknown): value is GitWorkflowState {
  return (
    typeof value === 'string' && (GIT_WORKFLOW_STATES as readonly string[]).includes(value)
  );
}

export function canTransitionGitWorkflow(from: GitWorkflowState, to: GitWorkflowState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export const PATCH_MAX_FILE_BYTES = 512_000;
export const PATCH_MAX_TOTAL_BYTES = 2_000_000;
export const PATCH_MAX_DIFF_CHARS = 60_000;

const BINARY_EXT_RE =
  /\.(png|jpe?g|gif|webp|ico|bmp|tiff?|psd|mp[34]|wav|ogg|flac|mov|avi|mkv|webm|zip|gz|tar|bz2|xz|7z|rar|apk|apks|xapk|aab|jar|war|dex|odex|vdex|arsc|so|dll|dylib|exe|bin|class|wasm|ttf|otf|woff2?|eot|pdf|sqlite3?|db|keystore|jks|p12)$/i;

const LOCKFILE_RE =
  /(^|\/)(package-lock\.json|bun\.lock|bun\.lockb|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|gradle\.lockfile)$/i;

const GENERATED_FILE_RE =
  /(^|\/)(dist|build|out|\.next|coverage|node_modules)(\/|$)|\.(min\.(js|css)|map|generated\.[a-z]+)$/i;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bAIza[0-9A-Za-z_-]{32,}\b/,
  /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,})\b/,
  /\bglpat-[A-Za-z0-9_-]{15,}\b/,
  /\bATBB[A-Za-z0-9_-]{15,}\b/,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9]{24,}\b/,
];

export type PatchFileAction = 'add' | 'modify' | 'delete';

export interface PatchFileChange {
  path: string;
  action: PatchFileAction;
  beforeContent?: string | null;
  afterContent?: string | null;
  beforeRemoteSha?: string | null;
}

export interface PatchSafetyFinding {
  code:
    | 'INVALID_PATH'
    | 'BINARY_CHANGE'
    | 'OVERSIZED_FILE'
    | 'OVERSIZED_PATCH'
    | 'SECRET_DETECTED'
    | 'LOCKFILE_CHANGE'
    | 'GENERATED_FILE'
    | 'DESTRUCTIVE_DELETE'
    | 'DUPLICATE_PATH';
  severity: 'block' | 'warn';
  path: string;
  message: string;
}

export interface PatchSafetyReport {
  safeToApply: boolean;
  requiresExtraApproval: boolean;
  totalBytes: number;
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  lockfilePaths: string[];
  generatedPaths: string[];
  deletedPaths: string[];
  findings: PatchSafetyFinding[];
  checkedAt: string;
}

/**
 * Validates and normalizes repository-relative patch paths strictly:
 * blocks traversal (`..`), `.git` writes, absolute/Windows drive paths, and control bytes.
 */
export function validateSafePatchPath(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string') return null;
  if (/^[A-Za-z]:/.test(rawPath.trim())) return null;
  if (rawPath.trim().startsWith('/') || rawPath.trim().startsWith('\\')) return null;
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.length > 320 || /[\0-\x1f\x7f]/.test(normalized)) {
    return null;
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.toLowerCase() === '.git') {
      return null;
    }
  }
  return parts.join('/');
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function containsBinaryNul(text: string): boolean {
  const limit = Math.min(text.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 0) return true;
  }
  return false;
}

function containsPotentialSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

export function inspectPatchSafety(
  changes: readonly PatchFileChange[],
  options?: {
    allowBinary?: boolean;
    maxFileBytes?: number;
    maxTotalBytes?: number;
    nowIso?: string;
  },
): PatchSafetyReport {
  const allowBinary = Boolean(options?.allowBinary);
  const maxFileBytes = options?.maxFileBytes ?? PATCH_MAX_FILE_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? PATCH_MAX_TOTAL_BYTES;
  const checkedAt = options?.nowIso ?? new Date().toISOString();

  const findings: PatchSafetyFinding[] = [];
  const lockfilePaths: string[] = [];
  const generatedPaths: string[] = [];
  const deletedPaths: string[] = [];
  const seen = new Set<string>();

  let addedCount = 0;
  let modifiedCount = 0;
  let deletedCount = 0;
  let totalBytes = 0;

  for (const change of changes) {
    const safePath = validateSafePatchPath(change.path);
    if (!safePath) {
      findings.push({
        code: 'INVALID_PATH',
        severity: 'block',
        path: String(change.path).slice(0, 120),
        message: 'Path rejected: traversal, absolute path, control characters, or .git target.',
      });
      continue;
    }

    if (seen.has(safePath)) {
      findings.push({
        code: 'DUPLICATE_PATH',
        severity: 'block',
        path: safePath,
        message: 'Duplicate file entry detected in the same patch set.',
      });
      continue;
    }
    seen.add(safePath);

    if (change.action === 'add') addedCount += 1;
    else if (change.action === 'modify') modifiedCount += 1;
    else {
      deletedCount += 1;
      deletedPaths.push(safePath);
      findings.push({
        code: 'DESTRUCTIVE_DELETE',
        severity: 'warn',
        path: safePath,
        message: 'Destructive deletion: requires explicit review and confirmation before push.',
      });
    }

    if (LOCKFILE_RE.test(safePath)) {
      lockfilePaths.push(safePath);
      findings.push({
        code: 'LOCKFILE_CHANGE',
        severity: 'warn',
        path: safePath,
        message: 'Lockfile modification detected; verify dependency integrity before approving.',
      });
    }

    if (GENERATED_FILE_RE.test(safePath)) {
      generatedPaths.push(safePath);
      findings.push({
        code: 'GENERATED_FILE',
        severity: 'warn',
        path: safePath,
        message: 'Generated/build artifact path modified; prefer updating source files instead.',
      });
    }

    if (change.action !== 'delete') {
      const content = change.afterContent ?? '';
      const bytes = utf8ByteLength(content);
      totalBytes += bytes;

      if (!allowBinary && (BINARY_EXT_RE.test(safePath) || containsBinaryNul(content))) {
        findings.push({
          code: 'BINARY_CHANGE',
          severity: 'block',
          path: safePath,
          message: 'Unexpected binary or NUL-byte change rejected by patch safety policy.',
        });
      }

      if (bytes > maxFileBytes) {
        findings.push({
          code: 'OVERSIZED_FILE',
          severity: 'block',
          path: safePath,
          message: `File exceeds per-file patch limit (${bytes} > ${maxFileBytes} bytes).`,
        });
      }

      if (containsPotentialSecret(content)) {
        findings.push({
          code: 'SECRET_DETECTED',
          severity: 'block',
          path: safePath,
          message: 'Potential API key, token, or private key detected in staged content.',
        });
      }
    }
  }

  if (totalBytes > maxTotalBytes) {
    findings.push({
      code: 'OVERSIZED_PATCH',
      severity: 'block',
      path: '*',
      message: `Total patch size exceeds limit (${totalBytes} > ${maxTotalBytes} bytes).`,
    });
  }

  const hasBlocker = findings.some((f) => f.severity === 'block');
  const hasWarning = findings.some((f) => f.severity === 'warn');

  return {
    safeToApply: !hasBlocker,
    requiresExtraApproval: hasWarning,
    totalBytes,
    addedCount,
    modifiedCount,
    deletedCount,
    lockfilePaths,
    generatedPaths,
    deletedPaths,
    findings,
    checkedAt,
  };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

/**
 * Generates a bounded, secret-redacted unified diff for human & Reviewer inspection.
 */
export function buildUnifiedDiff(
  changes: readonly PatchFileChange[],
  options?: { contextLines?: number; maxChars?: number },
): string {
  const ctx = Math.max(0, Math.min(options?.contextLines ?? 3, 6));
  const maxChars = Math.max(1000, Math.min(options?.maxChars ?? PATCH_MAX_DIFF_CHARS, 200_000));
  const chunks: string[] = [];
  let used = 0;
  let truncated = false;

  for (const change of changes) {
    const safePath = validateSafePatchPath(change.path) ?? '[INVALID_PATH]';
    const before = change.action === 'add' ? [] : splitLines(change.beforeContent ?? '');
    const after = change.action === 'delete' ? [] : splitLines(change.afterContent ?? '');

    const header =
      change.action === 'add'
        ? [`--- /dev/null`, `+++ b/${safePath}`]
        : change.action === 'delete'
          ? [`--- a/${safePath}`, `+++ /dev/null`]
          : [`--- a/${safePath}`, `+++ b/${safePath}`];

    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) {
      start += 1;
    }

    if (start === before.length && start === after.length) {
      continue;
    }

    let beforeEnd = before.length;
    let afterEnd = after.length;
    while (
      beforeEnd > start &&
      afterEnd > start &&
      before[beforeEnd - 1] === after[afterEnd - 1]
    ) {
      beforeEnd -= 1;
      afterEnd -= 1;
    }

    const ctxStart = Math.max(0, start - ctx);
    const beforeCtxEnd = Math.min(before.length, beforeEnd + ctx);
    const afterCtxEnd = Math.min(after.length, afterEnd + ctx);

    const hunkLines: string[] = [
      `diff --git a/${safePath} b/${safePath}`,
      ...header,
      `@@ -${ctxStart + 1},${beforeCtxEnd - ctxStart} +${ctxStart + 1},${afterCtxEnd - ctxStart} @@`,
    ];

    for (let i = ctxStart; i < start; i += 1) {
      hunkLines.push(` ${before[i]}`);
    }
    for (let i = start; i < beforeEnd; i += 1) {
      hunkLines.push(`-${before[i]}`);
    }
    for (let i = start; i < afterEnd; i += 1) {
      hunkLines.push(`+${after[i]}`);
    }
    for (let i = beforeEnd; i < beforeCtxEnd; i += 1) {
      hunkLines.push(` ${before[i]}`);
    }

    const rendered = redactPotentialSecrets(hunkLines.join('\n'));
    if (used + rendered.length > maxChars) {
      const remaining = Math.max(0, maxChars - used);
      if (remaining > 60) {
        chunks.push(rendered.slice(0, remaining));
      }
      truncated = true;
      break;
    }
    chunks.push(rendered);
    used += rendered.length + 1;
  }

  if (truncated) {
    chunks.push('\n... [diff truncated for size safety] ...');
  }

  return chunks.join('\n');
}

export interface RollbackSnapshotEntry {
  path: string;
  action: PatchFileAction;
  existedBefore: boolean;
  beforeContent: string | null;
  beforeRemoteSha: string | null;
  appliedContent: string | null;
}

export interface RollbackPlan {
  canRollbackCleanly: boolean;
  conflicts: Array<{ path: string; reason: string }>;
  restoreEntries: Array<{ path: string; content: string; remoteSha: string }>;
  deletePaths: string[];
}

/**
 * Evaluates rollback safety before mutating a workspace so post-task edits
 * made by the user or another task are never silently overwritten.
 */
export function planSafeRollback(
  currentFiles: ReadonlyMap<string, { content: string; remoteSha: string }>,
  snapshots: readonly RollbackSnapshotEntry[],
): RollbackPlan {
  const conflicts: Array<{ path: string; reason: string }> = [];
  const restoreEntries: Array<{ path: string; content: string; remoteSha: string }> = [];
  const deletePaths: string[] = [];

  for (const snap of snapshots) {
    const current = currentFiles.get(snap.path);

    if (snap.action === 'add') {
      if (!current) continue;
      if (snap.appliedContent !== null && current.content !== snap.appliedContent) {
        conflicts.push({
          path: snap.path,
          reason: 'Added file was modified after the changeset was applied.',
        });
        continue;
      }
      deletePaths.push(snap.path);
      continue;
    }

    if (snap.action === 'modify') {
      if (!current) {
        conflicts.push({
          path: snap.path,
          reason: 'Modified file was deleted after the changeset was applied.',
        });
        continue;
      }
      if (snap.appliedContent !== null && current.content !== snap.appliedContent) {
        conflicts.push({
          path: snap.path,
          reason: 'File has newer edits made after the changeset started.',
        });
        continue;
      }
      if (snap.existedBefore && snap.beforeContent !== null) {
        restoreEntries.push({
          path: snap.path,
          content: snap.beforeContent,
          remoteSha: snap.beforeRemoteSha ?? current.remoteSha,
        });
      }
      continue;
    }

    // delete
    if (current) {
      conflicts.push({
        path: snap.path,
        reason: 'Deleted file was recreated after the changeset was applied.',
      });
      continue;
    }
    if (snap.existedBefore && snap.beforeContent !== null) {
      restoreEntries.push({
        path: snap.path,
        content: snap.beforeContent,
        remoteSha: snap.beforeRemoteSha ?? '',
      });
    }
  }

  return {
    canRollbackCleanly: conflicts.length === 0,
    conflicts,
    restoreEntries,
    deletePaths,
  };
}

/**
 * Generates a safe, deterministic task branch name scoped to a task ID.
 */
export function buildSafeTaskBranchName(taskId: string, baseBranch = 'main'): string {
  const cleanTask = taskId
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = cleanTask || 'change';
  const cleanBase = baseBranch.toLowerCase().replace(/[^a-z0-9-]+/g, '').slice(0, 16) || 'main';
  return `rea/${cleanBase}-${suffix}`;
}
