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

export interface NativeOAuthCallbackDetail {
  handoff?: string;
  error?: string;
}

const NATIVE_SESSION_TOKEN_KEY = 'apkinspector.github_native_session.v1';
const NATIVE_PKCE_STATE_KEY = 'apkinspector.github_native_pkce.v1';
const NATIVE_PKCE_TTL_MS = 10 * 60 * 1000;
const HEX64_RE = /^[a-f0-9]{64}$/;

declare global {
  interface Window {
    __REA_PENDING_OAUTH_HANDOFF__?: NativeOAuthCallbackDetail;
  }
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

export function getStoredNativeSessionToken(): string | null {
  if (typeof window === 'undefined' || !isCapacitorLocalOrigin()) return null;
  try {
    const raw = window.localStorage.getItem(NATIVE_SESSION_TOKEN_KEY);
    return raw && HEX64_RE.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function saveNativeSessionToken(token: string): void {
  if (typeof window === 'undefined' || !HEX64_RE.test(token)) return;
  try {
    window.localStorage.setItem(NATIVE_SESSION_TOKEN_KEY, token);
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function clearNativeGitHubSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(NATIVE_SESSION_TOKEN_KEY);
    window.localStorage.removeItem(NATIVE_PKCE_STATE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const token = getStoredNativeSessionToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(32);
  window.crypto.getRandomValues(randomBytes);
  const verifier = toBase64Url(randomBytes);
  const encoded = new TextEncoder().encode(verifier);
  const digest = await window.crypto.subtle.digest('SHA-256', encoded);
  const challenge = toBase64Url(new Uint8Array(digest));
  return { verifier, challenge };
}

function savePendingPkceVerifier(verifier: string): void {
  try {
    window.localStorage.setItem(
      NATIVE_PKCE_STATE_KEY,
      JSON.stringify({ verifier, createdAt: Date.now() }),
    );
  } catch {
    // Ignore storage errors
  }
}

function takePendingPkceVerifier(): string | null {
  try {
    const raw = window.localStorage.getItem(NATIVE_PKCE_STATE_KEY);
    window.localStorage.removeItem(NATIVE_PKCE_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { verifier?: unknown; createdAt?: unknown };
    if (
      typeof parsed.verifier !== 'string' ||
      typeof parsed.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > NATIVE_PKCE_TTL_MS
    ) {
      return null;
    }
    return parsed.verifier;
  } catch {
    return null;
  }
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
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: buildAuthHeaders(),
  });
  const data = await readJsonSafe<GitHubAuthStatus>(res, endpoint);
  if (!res.ok) {
    throw new Error(data.message || 'Unable to check GitHub connection status.');
  }
  if (!data.connected && getStoredNativeSessionToken()) {
    clearNativeGitHubSession();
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

export async function startNativeGitHubOAuth(): Promise<string> {
  const { verifier, challenge } = await generatePkcePair();
  savePendingPkceVerifier(verifier);
  const query = new URLSearchParams({
    platform: 'android',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  const endpoint = resolveAiApiUrl(`/api/auth/url?${query.toString()}`);
  const res = await fetch(endpoint, { credentials: 'include', cache: 'no-store' });
  const data = await readJsonSafe<{ url?: string }>(res, endpoint);
  if (!res.ok || !data.url) {
    takePendingPkceVerifier();
    throw new Error(data.message || 'GitHub OAuth is not configured on the server yet.');
  }
  return data.url;
}

export async function exchangeNativeGitHubHandoff(
  handoff: string,
): Promise<{ user: GitHubAuthUser }> {
  if (!HEX64_RE.test(handoff)) {
    throw new Error('Invalid GitHub sign-in link.');
  }
  const codeVerifier = takePendingPkceVerifier();
  if (!codeVerifier) {
    throw new Error('No pending GitHub sign-in session found. Tap Connect GitHub again.');
  }
  const endpoint = resolveAiApiUrl('/api/auth/native/exchange');
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handoff, codeVerifier }),
  });
  const data = await readJsonSafe<{ sessionToken?: string; user?: GitHubAuthUser }>(
    res,
    endpoint,
  );
  if (!res.ok || !data.sessionToken || !data.user) {
    throw new Error(data.message || 'Unable to finish connecting GitHub.');
  }
  saveNativeSessionToken(data.sessionToken);
  return { user: data.user };
}

export async function disconnectGitHubAccount(): Promise<void> {
  const endpoint = resolveAiApiUrl('/api/auth/logout');
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: buildAuthHeaders(),
    });
    if (!res.ok) {
      const data = await readJsonSafe<{ message?: string }>(res, endpoint);
      throw new Error(data.message || 'Failed to disconnect GitHub account.');
    }
  } finally {
    clearNativeGitHubSession();
  }
}

export async function fetchGitHubRepos(): Promise<GitHubRepoSummary[]> {
  const endpoint = resolveAiApiUrl('/api/github/repos');
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: buildAuthHeaders(),
  });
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
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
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
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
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
