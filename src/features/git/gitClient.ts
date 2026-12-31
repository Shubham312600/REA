import { getEffectiveAiBackendUrl, resolveAiApiUrl } from '../ai/reaAgentClient';
import { getStoredNativeSessionToken, isCapacitorLocalOrigin } from '../github/githubClient';

export type GitProvider = 'github' | 'gitlab' | 'bitbucket';

export const GIT_PROVIDER_LABELS: Record<GitProvider, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
};

export interface GitProviderUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface GitProviderStatus {
  connected: boolean;
  source: 'git_session' | 'github_oauth' | null;
  user: GitProviderUser | null;
}

export interface ClonedRepoSummary {
  repoKey: string;
  provider: GitProvider;
  owner: string;
  repo: string;
  fullName: string;
  branch: string;
  remoteUrl: string;
  headCommitSha: string;
  clonedAt: string;
  lastPulledAt: string;
  fileCount: number;
  dirtyCount: number;
  conflictCount: number;
  deletedCount: number;
  totalFilesAvailable: number;
  skippedBinaryOrLarge: number;
  truncated: boolean;
  totalBytes: number;
}

export interface ClonedFileSummary {
  path: string;
  byteSize: number;
  dirty: boolean;
  conflict: boolean;
}

export interface GitStatusResponse {
  providers: Record<GitProvider, GitProviderStatus>;
  clonedRepos: ClonedRepoSummary[];
}

export interface GitRepoSummary {
  provider: GitProvider;
  id: string;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
  updatedAt: string;
}

export interface GitPullResponse {
  upToDate: boolean;
  previousHeadSha: string;
  headCommitSha: string;
  added: string[];
  modified: string[];
  removed: string[];
  conflicts: string[];
  summary: ClonedRepoSummary;
}

export interface GitPushResponse {
  commitSha: string;
  commitUrl: string;
  pushedFiles: string[];
  deletedFiles: string[];
  summary: ClonedRepoSummary;
}

// Kept strictly in runtime memory (never persisted to localStorage)
let inMemoryNativeGitSessionToken: string | null = null;
const HEX64_RE = /^[a-f0-9]{64}$/;

function buildGitHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const token = inMemoryNativeGitSessionToken ?? getStoredNativeSessionToken();
  if (token && HEX64_RE.test(token)) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

function getClientModePayload(): { clientMode?: 'native' } {
  return isCapacitorLocalOrigin() ? { clientMode: 'native' } : {};
}

function maybeCaptureNativeSession(data: { sessionToken?: unknown }): void {
  if (
    isCapacitorLocalOrigin() &&
    typeof data.sessionToken === 'string' &&
    HEX64_RE.test(data.sessionToken)
  ) {
    inMemoryNativeGitSessionToken = data.sessionToken;
  }
}

async function readGitJson<T>(
  res: Response,
  endpoint: string,
): Promise<T & { ok?: boolean; message?: string; sessionToken?: unknown }> {
  const text = await res.text();
  const trimmed = text.trimStart().slice(0, 120).toLowerCase();
  if (
    res.headers.get('content-type')?.toLowerCase().includes('text/html') ||
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html')
  ) {
    if (isCapacitorLocalOrigin() && !getEffectiveAiBackendUrl()) {
      throw new Error(
        'No backend server URL is configured for this Android APK. Open AI → Server icon and enter your HTTPS backend URL.',
      );
    }
    throw new Error(
      `Server returned HTML instead of JSON from ${endpoint} (HTTP ${res.status}). Redeploy the latest backend version.`,
    );
  }
  try {
    return JSON.parse(text) as T & { ok?: boolean; message?: string; sessionToken?: unknown };
  } catch {
    throw new Error(`Unexpected response from ${endpoint} (HTTP ${res.status}).`);
  }
}

export async function fetchGitStatus(): Promise<GitStatusResponse> {
  const endpoint = resolveAiApiUrl('/api/git/status');
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: buildGitHeaders(),
  });
  const data = await readGitJson<GitStatusResponse>(res, endpoint);
  if (!res.ok) {
    throw new Error(data.message || 'Unable to check Git connection status.');
  }
  return {
    providers: data.providers,
    clonedRepos: Array.isArray(data.clonedRepos) ? data.clonedRepos : [],
  };
}

export async function connectGitProvider(
  provider: GitProvider,
  token: string,
): Promise<{ provider: GitProvider; user: GitProviderUser }> {
  const endpoint = resolveAiApiUrl('/api/git/connect');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ provider, token, ...getClientModePayload() }),
  });
  const data = await readGitJson<{ provider: GitProvider; user: GitProviderUser }>(res, endpoint);
  if (!res.ok || !data.user) {
    throw new Error(data.message || `Failed to connect ${GIT_PROVIDER_LABELS[provider]}.`);
  }
  maybeCaptureNativeSession(data);
  return { provider: data.provider, user: data.user };
}

export async function disconnectGitProvider(provider: GitProvider): Promise<void> {
  const endpoint = resolveAiApiUrl('/api/git/disconnect');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ provider }),
  });
  const data = await readGitJson<{ ok?: boolean }>(res, endpoint);
  if (!res.ok) {
    throw new Error(data.message || `Failed to disconnect ${GIT_PROVIDER_LABELS[provider]}.`);
  }
}

export async function fetchProviderRepos(provider: GitProvider): Promise<GitRepoSummary[]> {
  const endpoint = resolveAiApiUrl(`/api/git/repos?provider=${encodeURIComponent(provider)}`);
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: buildGitHeaders(),
  });
  const data = await readGitJson<{ repos?: GitRepoSummary[] }>(res, endpoint);
  if (!res.ok || !Array.isArray(data.repos)) {
    throw new Error(data.message || `Failed to list ${GIT_PROVIDER_LABELS[provider]} repositories.`);
  }
  return data.repos;
}

export async function cloneGitRepository(params: {
  repoUrl?: string;
  provider?: GitProvider;
  owner?: string;
  repo?: string;
  branch?: string;
  maxFiles?: number;
}): Promise<{ repo: ClonedRepoSummary; files: ClonedFileSummary[] }> {
  const endpoint = resolveAiApiUrl('/api/git/clone');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ...params, ...getClientModePayload() }),
  });
  const data = await readGitJson<{ repo?: ClonedRepoSummary; files?: ClonedFileSummary[] }>(res, endpoint);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to clone repository.');
  }
  maybeCaptureNativeSession(data);
  return {
    repo: data.repo,
    files: Array.isArray(data.files) ? data.files : [],
  };
}

export async function pullGitRepository(repoKey: string): Promise<GitPullResponse> {
  const endpoint = resolveAiApiUrl('/api/git/pull');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ repoKey }),
  });
  const data = await readGitJson<GitPullResponse>(res, endpoint);
  if (!res.ok || !data.summary) {
    throw new Error(data.message || 'Failed to pull updates.');
  }
  return data;
}

export async function listClonedGitFiles(
  repoKey: string,
  pathContains?: string,
): Promise<{ repo: ClonedRepoSummary; files: ClonedFileSummary[]; deletedPaths: string[] }> {
  const query = new URLSearchParams({ repoKey });
  if (pathContains) query.set('pathContains', pathContains);
  const endpoint = resolveAiApiUrl(`/api/git/files?${query.toString()}`);
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: buildGitHeaders(),
  });
  const data = await readGitJson<{
    repo?: ClonedRepoSummary;
    files?: ClonedFileSummary[];
    deletedPaths?: string[];
  }>(res, endpoint);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to list cloned repository files.');
  }
  return {
    repo: data.repo,
    files: Array.isArray(data.files) ? data.files : [],
    deletedPaths: Array.isArray(data.deletedPaths) ? data.deletedPaths : [],
  };
}

export async function readClonedGitFile(
  repoKey: string,
  path: string,
): Promise<{ repoKey: string; path: string; content: string; byteSize: number; dirty: boolean; conflict: boolean }> {
  const endpoint = resolveAiApiUrl('/api/git/file/read');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ repoKey, path }),
  });
  const data = await readGitJson<{
    repoKey: string;
    path: string;
    content: string;
    byteSize: number;
    dirty: boolean;
    conflict: boolean;
  }>(res, endpoint);
  if (!res.ok || typeof data.content !== 'string') {
    throw new Error(data.message || 'Failed to read file.');
  }
  return data;
}

export async function writeClonedGitFile(params: {
  repoKey: string;
  path: string;
  content?: string;
  action?: 'upsert' | 'delete';
}): Promise<{ repo: ClonedRepoSummary; path: string; deleted?: boolean }> {
  const endpoint = resolveAiApiUrl('/api/git/file/write');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const data = await readGitJson<{ repo?: ClonedRepoSummary; path: string; deleted?: boolean }>(res, endpoint);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to save file.');
  }
  return { repo: data.repo, path: data.path, deleted: data.deleted };
}

export async function pushClonedGitChanges(params: {
  repoKey: string;
  commitMessage: string;
  files?: Array<{ path: string; content: string; action?: 'upsert' | 'delete' }>;
}): Promise<GitPushResponse> {
  const endpoint = resolveAiApiUrl('/api/git/push');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const data = await readGitJson<GitPushResponse>(res, endpoint);
  if (!res.ok || !data.summary) {
    throw new Error(data.message || 'Failed to push changes.');
  }
  return data;
}

export async function removeClonedGitRepo(repoKey: string): Promise<boolean> {
  const endpoint = resolveAiApiUrl('/api/git/remove');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ repoKey }),
  });
  const data = await readGitJson<{ removed?: boolean }>(res, endpoint);
  if (!res.ok) {
    throw new Error(data.message || 'Failed to remove cloned repository.');
  }
  return Boolean(data.removed);
}

export interface GitTaskBranchResponse {
  repo: ClonedRepoSummary;
  baseBranch: string;
  baseCommitSha: string;
  taskBranch: string;
  remoteCreated: boolean;
}

export interface GitWorkspaceDiffResponse {
  repo: ClonedRepoSummary;
  baseCommitSha: string;
  baseBranch: string;
  taskBranch: string;
  addedPaths: string[];
  modifiedPaths: string[];
  deletedPaths: string[];
  safetyReport: {
    safeToApply: boolean;
    requiresExtraApproval: boolean;
    totalBytes: number;
    addedCount: number;
    modifiedCount: number;
    deletedCount: number;
    lockfilePaths: string[];
    generatedPaths: string[];
    deletedPaths: string[];
    findings: Array<{
      code: string;
      severity: 'block' | 'warn';
      path: string;
      message: string;
    }>;
    checkedAt: string;
  };
  unifiedDiff: string;
  rollbackAvailable: boolean;
}

export interface GitRollbackResponse {
  restoredCount: number;
  deletedAddedCount: number;
  repo: ClonedRepoSummary;
}

export async function createGitTaskBranch(params: {
  repoKey: string;
  taskId?: string;
  branchName?: string;
  createRemoteRef?: boolean;
}): Promise<GitTaskBranchResponse> {
  const endpoint = resolveAiApiUrl('/api/git/branch');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const data = await readGitJson<GitTaskBranchResponse>(res, endpoint);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to create isolated task branch.');
  }
  return data;
}

export async function fetchGitWorkspaceDiff(repoKey: string): Promise<GitWorkspaceDiffResponse> {
  const query = new URLSearchParams({ repoKey });
  const endpoint = resolveAiApiUrl(`/api/git/diff?${query.toString()}`);
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: buildGitHeaders(),
  });
  const data = await readGitJson<GitWorkspaceDiffResponse>(res, endpoint);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to generate unified diff.');
  }
  return data;
}

export async function rollbackGitWorkspace(repoKey: string): Promise<GitRollbackResponse> {
  const endpoint = resolveAiApiUrl('/api/git/rollback');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ repoKey }),
  });
  const data = await readGitJson<GitRollbackResponse>(res, endpoint);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to roll back workspace edits.');
  }
  return data;
}

export interface GitBulkPushFile {
  path: string;
  content: string;
  encoding?: 'utf8' | 'base64';
}

export interface GitBulkPushChunkResponse {
  ok?: boolean;
  provider: GitProvider;
  owner: string;
  repo: string;
  branch: string;
  repoKey: string;
  treeSha?: string;
  parentCommitSha: string;
  commitSha?: string;
  commitUrl?: string;
  commitNow: boolean;
  committedPerChunk: boolean;
  pushedCount: number;
  pushedFiles: string[];
}

export interface GitBulkPushProgress {
  chunkIndex: number;
  totalChunks: number;
  pushedSoFar: number;
  totalFiles: number;
  commitSha?: string;
}

export interface GitBulkPushResult {
  provider: GitProvider;
  owner: string;
  repo: string;
  branch: string;
  repoKey: string;
  commitSha: string;
  commitUrl: string;
  commitShas: string[];
  totalChunks: number;
  pushedFiles: string[];
  skippedOversized: Array<{ path: string; reason: string }>;
  committedPerChunk: boolean;
}

export const DEFAULT_BULK_FILES_PER_CHUNK = 80;
export const DEFAULT_BULK_CHUNK_BYTES = 2_400_000;
export const DEFAULT_BULK_MAX_FILE_BYTES = 50_000_000;

function estimateBulkFileBytes(file: GitBulkPushFile): number {
  if (file.encoding === 'base64') {
    const clean = file.content.replace(/\s+/g, '');
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }
  return new TextEncoder().encode(file.content).byteLength;
}

/**
 * Splits an arbitrarily large file list into bounded chunks safe for
 * GitHub, GitLab, and Bitbucket bulk uploads while skipping oversized individual files.
 */
export function splitFilesIntoBulkChunks(
  files: GitBulkPushFile[],
  options?: {
    maxFilesPerChunk?: number;
    maxChunkBytes?: number;
    maxFileBytes?: number;
  },
): {
  chunks: GitBulkPushFile[][];
  skippedOversized: Array<{ path: string; reason: string }>;
} {
  const maxFilesPerChunk = Math.max(1, Math.min(options?.maxFilesPerChunk ?? DEFAULT_BULK_FILES_PER_CHUNK, 100));
  const maxChunkBytes = Math.max(16_384, Math.min(options?.maxChunkBytes ?? DEFAULT_BULK_CHUNK_BYTES, 52_000_000));
  const maxFileBytes = Math.max(1024, Math.min(options?.maxFileBytes ?? DEFAULT_BULK_MAX_FILE_BYTES, 50_000_000));

  const chunks: GitBulkPushFile[][] = [];
  const skippedOversized: Array<{ path: string; reason: string }> = [];
  const seen = new Set<string>();

  let currentChunk: GitBulkPushFile[] = [];
  let currentBytes = 0;

  for (const file of files) {
    const normalizedPath = file.path.replace(/\\/g, '/').trim().replace(/^\/+/, '');
    if (!normalizedPath || seen.has(normalizedPath)) continue;
    seen.add(normalizedPath);

    const bytes = estimateBulkFileBytes(file);
    if (bytes > maxFileBytes) {
      skippedOversized.push({
        path: normalizedPath,
        reason: `Exceeds ${(maxFileBytes / 1_000_000).toFixed(1)} MB per-file upload limit (${(bytes / 1_000_000).toFixed(2)} MB).`,
      });
      continue;
    }

    if (
      currentChunk.length > 0 &&
      (currentChunk.length >= maxFilesPerChunk || currentBytes + bytes > maxChunkBytes)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentBytes = 0;
    }

    currentChunk.push({
      path: normalizedPath,
      content: file.content,
      encoding: file.encoding === 'base64' ? 'base64' : 'utf8',
    });
    currentBytes += bytes;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return { chunks, skippedOversized };
}

/**
 * Uploads any number of UTF-8 or base64 files across chunks to GitHub, GitLab, or Bitbucket.
 * GitHub produces a single atomic commit across all chunks; GitLab and Bitbucket commit per chunk.
 */
export async function pushBulkFilesInChunks(params: {
  repoKey?: string;
  repoUrl?: string;
  provider?: GitProvider;
  owner?: string;
  repo?: string;
  branch?: string;
  commitMessage: string;
  files: GitBulkPushFile[];
  expectedHeadSha?: string;
  maxFilesPerChunk?: number;
  maxChunkBytes?: number;
  maxFileBytes?: number;
  onProgress?: (progress: GitBulkPushProgress) => void;
}): Promise<GitBulkPushResult> {
  const { chunks, skippedOversized } = splitFilesIntoBulkChunks(params.files, {
    maxFilesPerChunk: params.maxFilesPerChunk,
    maxChunkBytes: params.maxChunkBytes,
    maxFileBytes: params.maxFileBytes,
  });

  if (chunks.length === 0) {
    throw new Error(
      skippedOversized.length > 0
        ? `No files fit within the upload limits (${skippedOversized.length} oversized file(s) skipped).`
        : 'No files provided for bulk push.',
    );
  }

  const endpoint = resolveAiApiUrl('/api/git/bulk-push');
  const totalFiles = chunks.reduce((sum, c) => sum + c.length, 0);
  const pushedFiles: string[] = [];
  const commitShas: string[] = [];

  let baseTreeSha: string | undefined;
  let parentCommitSha: string | undefined;
  let lastResult: GitBulkPushChunkResponse | null = null;

  const inferredProvider: GitProvider | undefined =
    params.provider ??
    (params.repoKey?.startsWith('github:')
      ? 'github'
      : params.repoKey?.startsWith('gitlab:')
        ? 'gitlab'
        : params.repoKey?.startsWith('bitbucket:')
          ? 'bitbucket'
          : params.repoUrl?.includes('github.com')
            ? 'github'
            : params.repoUrl?.includes('gitlab.com')
              ? 'gitlab'
              : params.repoUrl?.includes('bitbucket.org')
                ? 'bitbucket'
                : undefined);

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const isLast = i === chunks.length - 1;
    const chunkMessage =
      chunks.length > 1 && inferredProvider !== 'github'
        ? `${params.commitMessage} (part ${i + 1}/${chunks.length})`
        : params.commitMessage;

    const res = await fetch(endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: buildGitHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        repoKey: params.repoKey,
        repoUrl: params.repoUrl,
        provider: params.provider,
        owner: params.owner,
        repo: params.repo,
        branch: params.branch,
        commitMessage: chunkMessage,
        files: chunk,
        baseTreeSha,
        parentCommitSha,
        expectedHeadSha: i === 0 ? params.expectedHeadSha : undefined,
        commitNow: isLast,
      }),
    });

    const data = await readGitJson<GitBulkPushChunkResponse>(res, endpoint);
    if (!res.ok || !data.provider) {
      throw new Error(
        data.message ||
          `Bulk push failed on chunk ${i + 1}/${chunks.length} (${pushedFiles.length}/${totalFiles} pushed).`,
      );
    }

    lastResult = data;
    baseTreeSha = data.treeSha;
    parentCommitSha = data.parentCommitSha;
    pushedFiles.push(...(Array.isArray(data.pushedFiles) ? data.pushedFiles : chunk.map((f) => f.path)));
    if (data.commitSha) {
      commitShas.push(data.commitSha);
    }

    params.onProgress?.({
      chunkIndex: i + 1,
      totalChunks: chunks.length,
      pushedSoFar: pushedFiles.length,
      totalFiles,
      commitSha: data.commitSha,
    });
  }

  return {
    provider: lastResult!.provider,
    owner: lastResult!.owner,
    repo: lastResult!.repo,
    branch: lastResult!.branch,
    repoKey: lastResult!.repoKey,
    commitSha: commitShas[commitShas.length - 1] || '',
    commitUrl: lastResult!.commitUrl || '',
    commitShas,
    totalChunks: chunks.length,
    pushedFiles,
    skippedOversized,
    committedPerChunk: Boolean(lastResult!.committedPerChunk),
  };
}

