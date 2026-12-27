import type { GitHubExportFile } from './githubExportBuilder';

export interface GitHubAuthUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface GitHubAuthStatus {
  configured: boolean;
  connected: boolean;
  user: GitHubAuthUser | null;
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
  updatedAt: string;
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

async function readJsonSafe<T>(res: Response): Promise<T & { ok?: boolean; message?: string }> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T & { ok?: boolean; message?: string };
  } catch {
    throw new Error(`Unexpected response from server (HTTP ${res.status}).`);
  }
}

export async function fetchGitHubAuthStatus(): Promise<GitHubAuthStatus> {
  const res = await fetch('/api/auth/status', { credentials: 'include' });
  const data = await readJsonSafe<GitHubAuthStatus>(res);
  if (!res.ok) {
    throw new Error(data.message || 'Unable to check GitHub connection status.');
  }
  return {
    configured: Boolean(data.configured),
    connected: Boolean(data.connected),
    user: data.user ?? null,
  };
}

export async function fetchGitHubAuthUrl(): Promise<string> {
  const res = await fetch('/api/auth/url', { credentials: 'include' });
  const data = await readJsonSafe<{ url?: string }>(res);
  if (!res.ok || !data.url) {
    throw new Error(data.message || 'GitHub OAuth is not configured on the server yet.');
  }
  return data.url;
}

export async function disconnectGitHubAccount(): Promise<void> {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await readJsonSafe<{ message?: string }>(res);
    throw new Error(data.message || 'Failed to disconnect GitHub account.');
  }
}

export async function fetchGitHubRepos(): Promise<GitHubRepoSummary[]> {
  const res = await fetch('/api/github/repos', { credentials: 'include' });
  const data = await readJsonSafe<{ repos?: GitHubRepoSummary[] }>(res);
  if (!res.ok || !Array.isArray(data.repos)) {
    throw new Error(data.message || 'Failed to load GitHub repositories.');
  }
  return data.repos;
}

export async function createGitHubRepository(params: {
  name: string;
  description?: string;
  isPrivate: boolean;
}): Promise<GitHubRepoSummary> {
  const res = await fetch('/api/github/repos', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await readJsonSafe<{ repo?: GitHubRepoSummary }>(res);
  if (!res.ok || !data.repo) {
    throw new Error(data.message || 'Failed to create repository.');
  }
  return data.repo;
}

export async function pushGitHubChunks(params: {
  owner: string;
  repo: string;
  branch: string;
  commitMessage: string;
  chunks: GitHubExportFile[][];
  onProgress?: (info: { chunkIndex: number; totalChunks: number; filesUploaded: number }) => void;
}): Promise<{ commitSha: string; commitUrl: string; totalFiles: number }> {
  let baseTreeSha: string | undefined;
  let parentCommitSha: string | undefined;
  let commitSha = '';
  let commitUrl = '';
  let filesUploaded = 0;

  for (let i = 0; i < params.chunks.length; i += 1) {
    const chunk = params.chunks[i];
    const isLast = i === params.chunks.length - 1;
    const res = await fetch('/api/github/push', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        owner: params.owner,
        repo: params.repo,
        branch: params.branch,
        commitMessage: params.commitMessage,
        files: chunk.map((f) => ({ path: f.path, content: f.content })),
        baseTreeSha,
        parentCommitSha,
        commitNow: isLast,
      }),
    });
    const data = await readJsonSafe<{
      treeSha?: string;
      parentCommitSha?: string;
      commitSha?: string;
      commitUrl?: string;
    }>(res);
    if (!res.ok || !data.treeSha || !data.parentCommitSha) {
      throw new Error(data.message || `Failed to upload batch ${i + 1}/${params.chunks.length}.`);
    }
    baseTreeSha = data.treeSha;
    parentCommitSha = data.parentCommitSha;
    filesUploaded += chunk.length;
    if (isLast) {
      commitSha = data.commitSha || '';
      commitUrl = data.commitUrl || '';
    }
    params.onProgress?.({
      chunkIndex: i + 1,
      totalChunks: params.chunks.length,
      filesUploaded,
    });
  }

  return { commitSha, commitUrl, totalFiles: filesUploaded };
}
