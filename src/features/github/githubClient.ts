import {
  getEffectiveAiBackendUrl,
  resolveAiApiUrl,
} from '../ai/reaAgentClient';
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
  callbackUrl?: string;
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

export function isCapacitorLocalOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const meta = import.meta as unknown as { env?: { DEV?: boolean } };
  const isDev = Boolean(meta.env?.DEV);
  return (
    window.location.origin === 'https://localhost' ||
    (window.location.origin === 'http://localhost' && !isDev) ||
    window.location.origin === 'capacitor://localhost'
  );
}

export function getGitHubBackendBaseUrl(): string | null {
  return getEffectiveAiBackendUrl();
}

export function getGitHubApiOrigin(): string {
  const backend = getEffectiveAiBackendUrl();
  if (backend) {
    try {
      return new URL(backend).origin;
    } catch {
      // Fall through to current origin
    }
  }
  return typeof window !== 'undefined' ? window.location.origin : '';
}

export function getGitHubCallbackUrl(): string {
  const backend = getEffectiveAiBackendUrl();
  if (backend) {
    return `${backend}/auth/callback`;
  }
  return typeof window !== 'undefined'
    ? `${window.location.origin}/auth/callback`
    : '/auth/callback';
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  if (typeof window === 'undefined') return false;
  return origin === window.location.origin || origin === getGitHubApiOrigin();
}

function isHtmlPayload(text: string, contentType: string | null): boolean {
  if (contentType && /text\/html/i.test(contentType)) return true;
  const trimmed = text.trimStart().slice(0, 120).toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
}

async function readJsonSafe<T>(
  res: Response,
  endpoint: string,
): Promise<T & { ok?: boolean; message?: string }> {
  const text = await res.text();
  if (isHtmlPayload(text, res.headers.get('content-type'))) {
    if (isCapacitorLocalOrigin() && !getEffectiveAiBackendUrl()) {
      throw new Error(
        'No backend server URL is configured for this Android APK. Open AI → Server icon, enter your deployed Render HTTPS URL, then refresh GitHub status.',
      );
    }
    throw new Error(
      `Server returned an HTML page instead of JSON from ${endpoint} (HTTP ${res.status}). Redeploy your backend with the latest version (v2.0.17+) and verify your Server URL.`,
    );
  }
  try {
    return JSON.parse(text) as T & { ok?: boolean; message?: string };
  } catch {
    throw new Error(`Unexpected non-JSON response from ${endpoint} (HTTP ${res.status}).`);
  }
}

export async function fetchGitHubAuthStatus(): Promise<GitHubAuthStatus> {
  const endpoint = resolveAiApiUrl('/api/auth/status');
  const res = await fetch(endpoint, { credentials: 'include', cache: 'no-store' });
  const data = await readJsonSafe<GitHubAuthStatus>(res, endpoint);
  if (!res.ok) {
    throw new Error(data.message || 'Unable to check GitHub connection status.');
  }
  return {
    configured: Boolean(data.configured),
    connected: Boolean(data.connected),
    user: data.user ?? null,
    callbackUrl: typeof data.callbackUrl === 'string' ? data.callbackUrl : undefined,
  };
}

export async function fetchGitHubAuthUrl(): Promise<string> {
  const endpoint = resolveAiApiUrl('/api/auth/url');
  const res = await fetch(endpoint, { credentials: 'include', cache: 'no-store' });
  const data = await readJsonSafe<{ url?: string }>(res, endpoint);
  if (!res.ok || !data.url) {
    throw new Error(data.message || 'GitHub OAuth is not configured on the server yet.');
  }
  return data.url;
}

export async function disconnectGitHubAccount(): Promise<void> {
  const endpoint = resolveAiApiUrl('/api/auth/logout');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await readJsonSafe<{ message?: string }>(res, endpoint);
    throw new Error(data.message || 'Failed to disconnect GitHub account.');
  }
}

export async function fetchGitHubRepos(): Promise<GitHubRepoSummary[]> {
  const endpoint = resolveAiApiUrl('/api/github/repos');
  const res = await fetch(endpoint, { credentials: 'include', cache: 'no-store' });
  const data = await readJsonSafe<{ repos?: GitHubRepoSummary[] }>(res, endpoint);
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
  const endpoint = resolveAiApiUrl('/api/github/repos');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await readJsonSafe<{ repo?: GitHubRepoSummary }>(res, endpoint);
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
  const endpoint = resolveAiApiUrl('/api/github/push');
  let baseTreeSha: string | undefined;
  let parentCommitSha: string | undefined;
  let commitSha = '';
  let commitUrl = '';
  let filesUploaded = 0;

  for (let i = 0; i < params.chunks.length; i += 1) {
    const chunk = params.chunks[i];
    const isLast = i === params.chunks.length - 1;
    const res = await fetch(endpoint, {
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
    }>(res, endpoint);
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
