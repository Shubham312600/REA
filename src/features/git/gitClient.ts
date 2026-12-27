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
