import { redactPotentialSecrets } from '../src/features/ai/reaAgentTools.ts';
import {
  buildSafeTaskBranchName,
  buildUnifiedDiff,
  inspectPatchSafety,
  planSafeRollback,
  type PatchFileChange,
  type PatchSafetyReport,
  type RollbackPlan,
  type RollbackSnapshotEntry,
} from '../src/features/git/safeGitWorkflow.ts';
import {
  isValidGithubBranch,
  isValidGithubOwner,
  isValidGithubRepo,
  listGitHubRepos,
  pushChunkToGitHub,
  sanitizeGithubFilePath,
} from './githubService.ts';
import {
  deleteGitProviderSessionDb,
  loadActiveGitProviderSessionsDb,
  upsertGitProviderSessionDb,
} from './sessionPersistence.ts';

export type GitProvider = 'github' | 'gitlab' | 'bitbucket';

export const GIT_PROVIDERS: readonly GitProvider[] = ['github', 'gitlab', 'bitbucket'] as const;

const PROVIDER_API_HOSTS: Record<GitProvider, string> = {
  github: 'api.github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'api.bitbucket.org',
};

const PROVIDER_WEB_HOSTS: Record<GitProvider, string> = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org',
};

const GIT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const GIT_WORKSPACE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_GIT_SESSIONS = 3000;
const MAX_REPOS_PER_SESSION = 8;
const MAX_CLONE_FILES_DEFAULT = 150;
const MAX_CLONE_FILES_HARD_CAP = 250;
const MAX_TEXT_FILE_BYTES = 512_000;
const MAX_REPO_SNAPSHOT_BYTES = 8_000_000;
const MAX_PUSH_FILES = 150;
export const MAX_BULK_FILES_PER_CHUNK = 100;
export const MAX_BULK_FILE_BYTES = 50_000_000;
export const MAX_BULK_CHUNK_BYTES = 52_000_000;
const MAX_GITLAB_TREE_PAGES = 20;
const FETCH_TIMEOUT_MS = 25_000;
const FETCH_CONCURRENCY = 6;

const GITLAB_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
const BITBUCKET_WORKSPACE_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SHA_RE = /^[a-f0-9]{7,64}$/i;
const BASE64_CONTENT_RE = /^[A-Za-z0-9+/]*={0,2}$/;

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'psd',
  'mp3', 'mp4', 'wav', 'ogg', 'flac', 'mov', 'avi', 'mkv', 'webm',
  'zip', 'gz', 'tar', 'bz2', 'xz', '7z', 'rar',
  'apk', 'apks', 'xapk', 'aab', 'jar', 'war', 'dex', 'odex', 'vdex', 'arsc',
  'so', 'dll', 'dylib', 'exe', 'bin', 'class', 'o', 'a', 'wasm',
  'ttf', 'otf', 'woff', 'woff2', 'eot', 'pdf', 'db', 'sqlite', 'sqlite3', 'keystore', 'jks', 'p12',
]);

export interface GitProviderUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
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

export interface ParsedGitRepoUrl {
  provider: GitProvider;
  owner: string;
  repo: string;
  fullName: string;
  branch?: string;
  canonicalUrl: string;
}

export interface ClonedFileEntry {
  path: string;
  content: string;
  byteSize: number;
  remoteSha: string;
  dirty: boolean;
  conflict: boolean;
}

export interface ClonedRepoWorkspace {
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
  totalFilesAvailable: number;
  skippedBinaryOrLarge: number;
  truncated: boolean;
  totalBytes: number;
  files: Map<string, ClonedFileEntry>;
  baseSnapshot?: Map<string, { content: string; remoteSha: string }>;
  baseBranch?: string;
  deletedPaths: Set<string>;
  expiresAt: number;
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

interface ProviderTokenEntry {
  token: string;
  user: GitProviderUser;
  connectedAt: string;
  expiresAt: number;
}

interface GitSessionRecord {
  providers: Partial<Record<GitProvider, ProviderTokenEntry>>;
  workspaces: Map<string, ClonedRepoWorkspace>;
  expiresAt: number;
}

const globalGitStore = globalThis as typeof globalThis & {
  __reaMultiGitSessions?: Map<string, GitSessionRecord>;
};

const gitSessions = (globalGitStore.__reaMultiGitSessions ??= new Map());

export function isValidGitProvider(value: unknown): value is GitProvider {
  return typeof value === 'string' && (GIT_PROVIDERS as readonly string[]).includes(value);
}

export function isValidGitOwnerPath(provider: GitProvider, owner: unknown): owner is string {
  if (typeof owner !== 'string' || !owner || owner.length > 200) return false;
  if (provider === 'github') {
    return isValidGithubOwner(owner);
  }
  if (provider === 'bitbucket') {
    return BITBUCKET_WORKSPACE_RE.test(owner) && owner !== '.' && owner !== '..';
  }
  // GitLab supports nested groups like "org/subteam/mobile"
  if (owner.startsWith('/') || owner.endsWith('/') || owner.includes('//')) return false;
  const parts = owner.split('/');
  if (parts.length === 0 || parts.length > 8) return false;
  return parts.every((seg) => GITLAB_SEGMENT_RE.test(seg) && seg !== '.' && seg !== '..');
}

export function isValidGitRepo(repo: unknown): repo is string {
  return isValidGithubRepo(repo);
}

export function isValidGitBranch(branch: unknown): branch is string {
  return isValidGithubBranch(branch);
}

export function sanitizeGitFilePath(rawPath: unknown): string | null {
  return sanitizeGithubFilePath(rawPath);
}

export function redactGitError(err: unknown, fallback = 'Git operation failed.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  return redactPotentialSecrets(raw)
    .replace(/\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9\-_]{15,}|ATBB[A-Za-z0-9\-_]{15,})\b/g, '[REDACTED_TOKEN]')
    .slice(0, 420);
}

function isBinaryFileName(path: string): boolean {
  const lower = path.toLowerCase();
  const idx = lower.lastIndexOf('.');
  if (idx === -1) return false;
  return BINARY_EXTENSIONS.has(lower.slice(idx + 1));
}

function hasBinaryBytes(text: string): boolean {
  const limit = Math.min(text.length, 4096);
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 0) return true;
  }
  return false;
}

function encodeGitPathSegments(path: string): string {
  return path.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

/**
 * Strictly parses HTTPS repository URLs for allowlisted Git hosts only.
 * Blocks non-HTTPS protocols, credentials in URL, localhost, IPs, and unknown hosts.
 */
export function parseGitRepoUrl(rawUrl: unknown): ParsedGitRepoUrl | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (parsed.search || parsed.hash) return null;

  const hostname = parsed.hostname.toLowerCase();
  let provider: GitProvider | null = null;
  if (hostname === PROVIDER_WEB_HOSTS.github || hostname === `www.${PROVIDER_WEB_HOSTS.github}`) {
    provider = 'github';
  } else if (hostname === PROVIDER_WEB_HOSTS.gitlab || hostname === `www.${PROVIDER_WEB_HOSTS.gitlab}`) {
    provider = 'gitlab';
  } else if (hostname === PROVIDER_WEB_HOSTS.bitbucket || hostname === `www.${PROVIDER_WEB_HOSTS.bitbucket}`) {
    provider = 'bitbucket';
  }
  if (!provider) return null;

  let pathname = parsed.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\.git$/i, '');
  if (!pathname.startsWith('/')) return null;

  const parts = pathname.slice(1).split('/').filter(Boolean);
  let branch: string | undefined;

  if (provider === 'github') {
    if (parts.length < 2) return null;
    if (parts.length >= 4 && parts[2] === 'tree') {
      const maybeBranch = parts.slice(3).join('/');
      if (!isValidGitBranch(maybeBranch)) return null;
      branch = maybeBranch;
    } else if (parts.length !== 2) {
      return null;
    }
    const owner = parts[0];
    const repo = parts[1];
    if (!isValidGitOwnerPath('github', owner) || !isValidGitRepo(repo)) return null;
    const fullName = `${owner}/${repo}`;
    return {
      provider,
      owner,
      repo,
      fullName,
      branch,
      canonicalUrl: `https://github.com/${fullName}`,
    };
  }

  if (provider === 'bitbucket') {
    if (parts.length < 2) return null;
    if (parts.length >= 4 && parts[2] === 'src') {
      const maybeBranch = parts.slice(3).join('/');
      if (!isValidGitBranch(maybeBranch)) return null;
      branch = maybeBranch;
    } else if (parts.length !== 2) {
      return null;
    }
    const owner = parts[0];
    const repo = parts[1];
    if (!isValidGitOwnerPath('bitbucket', owner) || !isValidGitRepo(repo)) return null;
    const fullName = `${owner}/${repo}`;
    return {
      provider,
      owner,
      repo,
      fullName,
      branch,
      canonicalUrl: `https://bitbucket.org/${fullName}`,
    };
  }

  // GitLab supports nested groups, plus optional "/-/tree/<branch>"
  const dashIdx = parts.indexOf('-');
  let repoParts = parts;
  if (dashIdx !== -1) {
    if (parts[dashIdx + 1] === 'tree' && parts.length > dashIdx + 2) {
      const maybeBranch = parts.slice(dashIdx + 2).join('/');
      if (!isValidGitBranch(maybeBranch)) return null;
      branch = maybeBranch;
      repoParts = parts.slice(0, dashIdx);
    } else {
      return null;
    }
  }
  if (repoParts.length < 2) return null;
  const repo = repoParts[repoParts.length - 1];
  const owner = repoParts.slice(0, -1).join('/');
  if (!isValidGitOwnerPath('gitlab', owner) || !isValidGitRepo(repo)) return null;
  const fullName = `${owner}/${repo}`;
  return {
    provider: 'gitlab',
    owner,
    repo,
    fullName,
    branch,
    canonicalUrl: `https://gitlab.com/${fullName}`,
  };
}

export function makeRepoKey(provider: GitProvider, owner: string, repo: string, branch: string): string {
  return `${provider}:${owner}/${repo}@${branch}`;
}

function pruneSessions(): void {
  const now = Date.now();
  for (const [sid, rec] of gitSessions.entries()) {
    for (const p of GIT_PROVIDERS) {
      const entry = rec.providers[p];
      if (entry && entry.expiresAt <= now) delete rec.providers[p];
    }
    for (const [key, ws] of rec.workspaces.entries()) {
      if (ws.expiresAt <= now) rec.workspaces.delete(key);
    }
    const hasProvider = GIT_PROVIDERS.some((p) => Boolean(rec.providers[p]));
    if (!hasProvider && rec.workspaces.size === 0 && rec.expiresAt <= now) {
      gitSessions.delete(sid);
    }
  }
  while (gitSessions.size >= MAX_GIT_SESSIONS) {
    const oldest = gitSessions.keys().next().value;
    if (!oldest) break;
    gitSessions.delete(oldest);
  }
}

function getOrCreateGitSession(sessionId: string): GitSessionRecord {
  pruneSessions();
  let rec = gitSessions.get(sessionId);
  if (!rec) {
    rec = {
      providers: {},
      workspaces: new Map(),
      expiresAt: Date.now() + GIT_SESSION_TTL_MS,
    };
    gitSessions.set(sessionId, rec);
  } else {
    rec.expiresAt = Date.now() + GIT_SESSION_TTL_MS;
  }
  return rec;
}

export function saveGitProviderToken(
  sessionId: string,
  provider: GitProvider,
  token: string,
  user: GitProviderUser,
): void {
  const rec = getOrCreateGitSession(sessionId);
  const connectedAt = new Date().toISOString();
  const expiresAt = Date.now() + GIT_SESSION_TTL_MS;
  rec.providers[provider] = {
    token,
    user,
    connectedAt,
    expiresAt,
  };
  void upsertGitProviderSessionDb({
    sessionId,
    provider,
    token,
    user,
    connectedAt,
    expiresAt,
  }).catch((err) => {
    console.warn(
      'Git provider session persist warning:',
      redactGitError(err, 'Database write failed'),
    );
  });
}

export function getGitProviderSession(
  sessionId: string | undefined,
  provider: GitProvider,
): { token: string; user: GitProviderUser; connectedAt: string } | null {
  if (!sessionId) return null;
  const rec = gitSessions.get(sessionId);
  if (!rec) return null;
  const entry = rec.providers[provider];
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    delete rec.providers[provider];
    void deleteGitProviderSessionDb(sessionId, provider).catch(() => undefined);
    return null;
  }
  return { token: entry.token, user: entry.user, connectedAt: entry.connectedAt };
}

export function deleteGitProviderToken(sessionId: string | undefined, provider: GitProvider): void {
  if (!sessionId) return;
  const rec = gitSessions.get(sessionId);
  if (rec) {
    delete rec.providers[provider];
  }
  void deleteGitProviderSessionDb(sessionId, provider).catch((err) => {
    console.warn(
      'Git provider session delete warning:',
      redactGitError(err, 'Database delete failed'),
    );
  });
}

export async function hydrateGitProviderSessionsFromDb(): Promise<{
  loaded: number;
  skipped: number;
}> {
  const { records, skipped } = await loadActiveGitProviderSessionsDb();
  const now = Date.now();
  let loaded = 0;
  for (const row of records) {
    if (row.expiresAt <= now) continue;
    const rec = getOrCreateGitSession(row.sessionId);
    rec.providers[row.provider] = {
      token: row.token,
      user: row.user,
      connectedAt: row.connectedAt,
      expiresAt: row.expiresAt,
    };
    if (row.expiresAt > rec.expiresAt) {
      rec.expiresAt = row.expiresAt;
    }
    loaded += 1;
  }
  pruneSessions();
  return { loaded, skipped };
}

export function listActiveGitProviderSessions(): Array<{
  sessionId: string;
  providers: GitProvider[];
  expiresAt: number;
}> {
  pruneSessions();
  const now = Date.now();
  const active: Array<{ sessionId: string; providers: GitProvider[]; expiresAt: number }> = [];
  for (const [sessionId, rec] of gitSessions.entries()) {
    const providers = GIT_PROVIDERS.filter((p) => {
      const entry = rec.providers[p];
      return Boolean(entry && entry.expiresAt > now);
    });
    if (providers.length > 0) {
      active.push({ sessionId, providers, expiresAt: rec.expiresAt });
    }
  }
  return active;
}

export function saveWorkspaceToSession(sessionId: string, ws: ClonedRepoWorkspace): void {
  const rec = getOrCreateGitSession(sessionId);
  ws.expiresAt = Date.now() + GIT_WORKSPACE_TTL_MS;
  if (!rec.workspaces.has(ws.repoKey) && rec.workspaces.size >= MAX_REPOS_PER_SESSION) {
    const oldestKey = rec.workspaces.keys().next().value;
    if (oldestKey) rec.workspaces.delete(oldestKey);
  }
  rec.workspaces.set(ws.repoKey, ws);
}

export function getWorkspaceFromSession(
  sessionId: string | undefined,
  repoKey: string,
): ClonedRepoWorkspace | null {
  if (!sessionId || !repoKey) return null;
  const rec = gitSessions.get(sessionId);
  if (!rec) return null;
  const ws = rec.workspaces.get(repoKey);
  if (!ws) return null;
  if (ws.expiresAt <= Date.now()) {
    rec.workspaces.delete(repoKey);
    return null;
  }
  return ws;
}

export function removeWorkspaceFromSession(sessionId: string | undefined, repoKey: string): boolean {
  if (!sessionId || !repoKey) return false;
  const rec = gitSessions.get(sessionId);
  if (!rec) return false;
  return rec.workspaces.delete(repoKey);
}

export function listWorkspacesInSession(sessionId: string | undefined): ClonedRepoSummary[] {
  if (!sessionId) return [];
  const rec = gitSessions.get(sessionId);
  if (!rec) return [];
  const now = Date.now();
  const list: ClonedRepoSummary[] = [];
  for (const [key, ws] of rec.workspaces.entries()) {
    if (ws.expiresAt <= now) {
      rec.workspaces.delete(key);
      continue;
    }
    list.push(summarizeWorkspace(ws));
  }
  return list;
}

export function summarizeWorkspace(ws: ClonedRepoWorkspace): ClonedRepoSummary {
  let dirtyCount = 0;
  let conflictCount = 0;
  for (const file of ws.files.values()) {
    if (file.dirty) dirtyCount += 1;
    if (file.conflict) conflictCount += 1;
  }
  return {
    repoKey: ws.repoKey,
    provider: ws.provider,
    owner: ws.owner,
    repo: ws.repo,
    fullName: ws.fullName,
    branch: ws.branch,
    remoteUrl: ws.remoteUrl,
    headCommitSha: ws.headCommitSha,
    clonedAt: ws.clonedAt,
    lastPulledAt: ws.lastPulledAt,
    fileCount: ws.files.size,
    dirtyCount,
    conflictCount,
    deletedCount: ws.deletedPaths.size,
    totalFilesAvailable: ws.totalFilesAvailable,
    skippedBinaryOrLarge: ws.skippedBinaryOrLarge,
    truncated: ws.truncated,
    totalBytes: ws.totalBytes,
  };
}

function buildProviderAuthHeader(provider: GitProvider, token: string): Record<string, string> {
  if (!token) return {};
  if (provider === 'gitlab') {
    return { 'PRIVATE-TOKEN': token };
  }
  return { Authorization: `Bearer ${token}` };
}

async function providerFetch(
  provider: GitProvider,
  path: string,
  token: string | undefined,
  init?: RequestInit & { rawText?: boolean },
): Promise<
  | { ok: true; status: number; data: unknown; text: string; headers: Headers }
  | { ok: false; status: number; message: string }
> {
  const allowedHost = PROVIDER_API_HOSTS[provider];
  const fullUrl = `https://${allowedHost}${path.startsWith('/') ? path : `/${path}`}`;
  const parsed = new URL(fullUrl);
  if (parsed.protocol !== 'https:' || parsed.hostname !== allowedHost) {
    return { ok: false, status: 400, message: 'Blocked request to non-allowlisted Git host.' };
  }

  const headers: Record<string, string> = {
    'User-Agent': 'APK-Inspector-Studio-REA',
    ...(provider === 'github'
      ? { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
      : { Accept: init?.rawText ? 'text/plain, */*' : 'application/json' }),
    ...(token ? buildProviderAuthHeader(provider, token) : {}),
    ...(init?.headers as Record<string, string> | undefined),
  };

  if (init?.body && typeof init.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(parsed.toString(), {
      ...init,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      ok: false,
      status: 502,
      message: redactGitError(err, `Failed to reach ${provider} API.`),
    };
  }

  const text = await res.text();
  if (!res.ok) {
    let msg = `${provider} API returned HTTP ${res.status}.`;
    try {
      const json = JSON.parse(text) as {
        message?: string;
        error?: string | { message?: string };
        error_description?: string;
      };
      if (typeof json.message === 'string') msg = json.message;
      else if (typeof json.error === 'string') msg = json.error_description || json.error;
      else if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string') {
        msg = json.error.message;
      }
    } catch {
      // Keep status message
    }
    return { ok: false, status: res.status, message: redactGitError(msg) };
  }

  if (init?.rawText) {
    return { ok: true, status: res.status, data: text, text, headers: res.headers };
  }

  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { ok: true, status: res.status, data, text, headers: res.headers };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const current = nextIdx;
      nextIdx += 1;
      results[current] = await fn(items[current]);
    }
  }
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

export async function verifyGitProviderToken(
  provider: GitProvider,
  token: string,
): Promise<GitProviderUser> {
  if (!token || token.trim().length < 6) {
    throw new Error('Provide a valid personal access token.');
  }
  const cleanToken = token.trim();

  if (provider === 'github') {
    const res = await providerFetch('github', '/user', cleanToken);
    const data = res.ok ? (res.data as { login?: string; name?: string | null; avatar_url?: string | null }) : null;
    if (!res.ok || !data?.login) {
      throw new Error(res.ok ? 'GitHub did not return a user profile.' : res.message);
    }
    return { login: data.login, name: data.name ?? null, avatarUrl: data.avatar_url ?? null };
  }

  if (provider === 'gitlab') {
    const res = await providerFetch('gitlab', '/api/v4/user', cleanToken);
    const data = res.ok ? (res.data as { username?: string; name?: string | null; avatar_url?: string | null }) : null;
    if (!res.ok || !data?.username) {
      throw new Error(res.ok ? 'GitLab did not return a user profile.' : res.message);
    }
    return { login: data.username, name: data.name ?? null, avatarUrl: data.avatar_url ?? null };
  }

  const res = await providerFetch('bitbucket', '/2.0/user', cleanToken);
  const data = res.ok
    ? (res.data as {
        username?: string;
        nickname?: string;
        display_name?: string | null;
        links?: { avatar?: { href?: string } };
      })
    : null;
  const login = data?.username || data?.nickname;
  if (!res.ok || !login) {
    throw new Error(res.ok ? 'Bitbucket did not return a user profile.' : res.message);
  }
  return {
    login,
    name: data?.display_name ?? null,
    avatarUrl: data?.links?.avatar?.href ?? null,
  };
}

export async function listProviderRepos(
  provider: GitProvider,
  token: string,
): Promise<GitRepoSummary[]> {
  if (provider === 'github') {
    const repos = await listGitHubRepos(token);
    return repos.map((r) => ({
      provider: 'github',
      id: String(r.id),
      name: r.name,
      fullName: r.fullName,
      owner: r.owner,
      private: r.private,
      defaultBranch: r.defaultBranch,
      htmlUrl: r.htmlUrl,
      updatedAt: r.updatedAt,
    }));
  }

  if (provider === 'gitlab') {
    const res = await providerFetch(
      'gitlab',
      '/api/v4/projects?membership=true&simple=true&order_by=updated_at&per_page=100',
      token,
    );
    if (!res.ok) throw new Error(res.message);
    const rows = Array.isArray(res.data) ? res.data : [];
    return rows.map((row) => {
      const r = row as {
        id: number;
        path?: string;
        path_with_namespace?: string;
        namespace?: { full_path?: string };
        visibility?: string;
        default_branch?: string;
        web_url?: string;
        last_activity_at?: string;
      };
      const fullName = r.path_with_namespace || r.path || '';
      const lastSlash = fullName.lastIndexOf('/');
      const owner = r.namespace?.full_path || (lastSlash > 0 ? fullName.slice(0, lastSlash) : '');
      const name = r.path || (lastSlash > 0 ? fullName.slice(lastSlash + 1) : fullName);
      return {
        provider: 'gitlab' as const,
        id: String(r.id),
        name,
        fullName,
        owner,
        private: r.visibility !== 'public',
        defaultBranch: r.default_branch || 'main',
        htmlUrl: r.web_url || `https://gitlab.com/${fullName}`,
        updatedAt: r.last_activity_at || '',
      };
    });
  }

  const res = await providerFetch(
    'bitbucket',
    '/2.0/repositories?role=member&sort=-updated_on&pagelen=100',
    token,
  );
  if (!res.ok) throw new Error(res.message);
  const payload = res.data as { values?: unknown[] };
  const rows = Array.isArray(payload?.values) ? payload.values : [];
  return rows.map((row) => {
    const r = row as {
      uuid?: string;
      name?: string;
      slug?: string;
      full_name?: string;
      workspace?: { slug?: string };
      is_private?: boolean;
      mainbranch?: { name?: string };
      links?: { html?: { href?: string } };
      updated_on?: string;
    };
    const fullName = r.full_name || `${r.workspace?.slug || ''}/${r.slug || r.name || ''}`;
    const owner = r.workspace?.slug || fullName.split('/')[0] || '';
    const name = r.slug || fullName.split('/')[1] || r.name || '';
    return {
      provider: 'bitbucket' as const,
      id: r.uuid || fullName,
      name,
      fullName,
      owner,
      private: Boolean(r.is_private),
      defaultBranch: r.mainbranch?.name || 'main',
      htmlUrl: r.links?.html?.href || `https://bitbucket.org/${fullName}`,
      updatedAt: r.updated_on || '',
    };
  });
}

interface RemoteSnapshot {
  branch: string;
  headCommitSha: string;
  totalFilesAvailable: number;
  skippedBinaryOrLarge: number;
  truncated: boolean;
  totalBytes: number;
  files: Map<string, { path: string; content: string; byteSize: number; remoteSha: string }>;
}

async function fetchRemoteSnapshot(params: {
  provider: GitProvider;
  owner: string;
  repo: string;
  branch?: string;
  token?: string;
  maxFiles: number;
}): Promise<RemoteSnapshot> {
  const { provider, owner, repo, token } = params;
  const maxFiles = Math.max(1, Math.min(params.maxFiles || MAX_CLONE_FILES_DEFAULT, MAX_CLONE_FILES_HARD_CAP));

  if (provider === 'github') {
    const repoBase = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    let branch = params.branch;
    if (!branch) {
      const repoInfo = await providerFetch('github', repoBase, token);
      if (!repoInfo.ok) throw new Error(repoInfo.message);
      branch = (repoInfo.data as { default_branch?: string })?.default_branch || 'main';
    }
    const refRes = await providerFetch('github', `${repoBase}/git/ref/heads/${encodeURIComponent(branch)}`, token);
    if (!refRes.ok) {
      if (refRes.status === 404 || refRes.status === 409) {
        return {
          branch,
          headCommitSha: '',
          totalFilesAvailable: 0,
          skippedBinaryOrLarge: 0,
          truncated: false,
          totalBytes: 0,
          files: new Map(),
        };
      }
      throw new Error(refRes.message);
    }
    const headCommitSha = (refRes.data as { object?: { sha?: string } })?.object?.sha || '';
    if (!headCommitSha) throw new Error('GitHub branch reference missing commit SHA.');

    const treeRes = await providerFetch('github', `${repoBase}/git/trees/${headCommitSha}?recursive=1`, token);
    if (!treeRes.ok) throw new Error(treeRes.message);
    const treeData = treeRes.data as {
      tree?: Array<{ path?: string; type?: string; size?: number; sha?: string }>;
      truncated?: boolean;
    };
    const blobs = (Array.isArray(treeData.tree) ? treeData.tree : []).filter((e) => e.type === 'blob' && e.path);

    let skippedBinaryOrLarge = 0;
    const candidates: Array<{ path: string; sha: string; size: number }> = [];
    for (const entry of blobs) {
      const safePath = sanitizeGitFilePath(entry.path);
      if (!safePath || !entry.sha) continue;
      if (isBinaryFileName(safePath) || (entry.size ?? 0) > MAX_TEXT_FILE_BYTES) {
        skippedBinaryOrLarge += 1;
        continue;
      }
      candidates.push({ path: safePath, sha: entry.sha, size: entry.size ?? 0 });
    }

    const selected = candidates.slice(0, maxFiles);
    const files = new Map<string, { path: string; content: string; byteSize: number; remoteSha: string }>();
    let totalBytes = 0;
    let truncated = Boolean(treeData.truncated) || candidates.length > selected.length;

    const fetched = await mapWithConcurrency(selected, FETCH_CONCURRENCY, async (item) => {
      const blobRes = await providerFetch('github', `${repoBase}/git/blobs/${item.sha}`, token);
      if (!blobRes.ok) return null;
      const b = blobRes.data as { content?: string; encoding?: string };
      if (b.encoding !== 'base64' || typeof b.content !== 'string') return null;
      const decoded = Buffer.from(b.content.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (hasBinaryBytes(decoded)) return { skipped: true as const };
      const byteSize = Buffer.byteLength(decoded, 'utf8');
      if (byteSize > MAX_TEXT_FILE_BYTES) return { skipped: true as const };
      return { path: item.path, content: decoded, byteSize, remoteSha: item.sha };
    });

    for (const entry of fetched) {
      if (!entry) continue;
      if ('skipped' in entry) {
        skippedBinaryOrLarge += 1;
        continue;
      }
      if (totalBytes + entry.byteSize > MAX_REPO_SNAPSHOT_BYTES) {
        truncated = true;
        break;
      }
      totalBytes += entry.byteSize;
      files.set(entry.path, entry);
    }

    return {
      branch,
      headCommitSha,
      totalFilesAvailable: blobs.length,
      skippedBinaryOrLarge,
      truncated,
      totalBytes,
      files,
    };
  }

  if (provider === 'gitlab') {
    const projectId = encodeURIComponent(`${owner}/${repo}`);
    const projectBase = `/api/v4/projects/${projectId}`;
    let branch = params.branch;
    if (!branch) {
      const info = await providerFetch('gitlab', projectBase, token);
      if (!info.ok) throw new Error(info.message);
      branch = (info.data as { default_branch?: string })?.default_branch || 'main';
    }
    const branchRes = await providerFetch('gitlab', `${projectBase}/repository/branches/${encodeURIComponent(branch)}`, token);
    if (!branchRes.ok) {
      if (branchRes.status === 404) {
        return {
          branch,
          headCommitSha: '',
          totalFilesAvailable: 0,
          skippedBinaryOrLarge: 0,
          truncated: false,
          totalBytes: 0,
          files: new Map(),
        };
      }
      throw new Error(branchRes.message);
    }
    const headCommitSha = (branchRes.data as { commit?: { id?: string } })?.commit?.id || '';

    const blobs: Array<{ path: string; id: string }> = [];
    for (let page = 1; page <= 3; page += 1) {
      const treeRes = await providerFetch(
        'gitlab',
        `${projectBase}/repository/tree?ref=${encodeURIComponent(headCommitSha || branch)}&recursive=true&per_page=100&page=${page}`,
        token,
      );
      if (!treeRes.ok) throw new Error(treeRes.message);
      const rows = Array.isArray(treeRes.data) ? treeRes.data : [];
      for (const r of rows) {
        const entry = r as { type?: string; path?: string; id?: string };
        if (entry.type === 'blob' && entry.path && entry.id) {
          blobs.push({ path: entry.path, id: entry.id });
        }
      }
      const nextPage = treeRes.headers.get('x-next-page');
      if (!nextPage || rows.length < 100) break;
    }

    let skippedBinaryOrLarge = 0;
    const candidates: Array<{ path: string; id: string }> = [];
    for (const b of blobs) {
      const safePath = sanitizeGitFilePath(b.path);
      if (!safePath) continue;
      if (isBinaryFileName(safePath)) {
        skippedBinaryOrLarge += 1;
        continue;
      }
      candidates.push({ path: safePath, id: b.id });
    }

    const selected = candidates.slice(0, maxFiles);
    let truncated = candidates.length > selected.length;
    const files = new Map<string, { path: string; content: string; byteSize: number; remoteSha: string }>();
    let totalBytes = 0;

    const fetched = await mapWithConcurrency(selected, FETCH_CONCURRENCY, async (item) => {
      const fileRes = await providerFetch(
        'gitlab',
        `${projectBase}/repository/files/${encodeURIComponent(item.path)}/raw?ref=${encodeURIComponent(headCommitSha || branch)}`,
        token,
        { rawText: true },
      );
      if (!fileRes.ok) return null;
      const content = fileRes.text;
      if (hasBinaryBytes(content)) return { skipped: true as const };
      const byteSize = Buffer.byteLength(content, 'utf8');
      if (byteSize > MAX_TEXT_FILE_BYTES) return { skipped: true as const };
      return { path: item.path, content, byteSize, remoteSha: item.id };
    });

    for (const entry of fetched) {
      if (!entry) continue;
      if ('skipped' in entry) {
        skippedBinaryOrLarge += 1;
        continue;
      }
      if (totalBytes + entry.byteSize > MAX_REPO_SNAPSHOT_BYTES) {
        truncated = true;
        break;
      }
      totalBytes += entry.byteSize;
      files.set(entry.path, entry);
    }

    return {
      branch,
      headCommitSha,
      totalFilesAvailable: blobs.length,
      skippedBinaryOrLarge,
      truncated,
      totalBytes,
      files,
    };
  }

  // Bitbucket Cloud API 2.0
  const repoBase = `/2.0/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let branch = params.branch;
  if (!branch) {
    const info = await providerFetch('bitbucket', repoBase, token);
    if (!info.ok) throw new Error(info.message);
    branch = (info.data as { mainbranch?: { name?: string } })?.mainbranch?.name || 'main';
  }
  const branchRes = await providerFetch('bitbucket', `${repoBase}/refs/branches/${encodeURIComponent(branch)}`, token);
  if (!branchRes.ok) {
    if (branchRes.status === 404) {
      return {
        branch,
        headCommitSha: '',
        totalFilesAvailable: 0,
        skippedBinaryOrLarge: 0,
        truncated: false,
        totalBytes: 0,
        files: new Map(),
      };
    }
    throw new Error(branchRes.message);
  }
  const headCommitSha = (branchRes.data as { target?: { hash?: string } })?.target?.hash || '';

  let skippedBinaryOrLarge = 0;
  let truncated = false;
  const candidates: Array<{ path: string; size: number; sha: string }> = [];
  const dirQueue: string[] = [''];
  let dirVisits = 0;
  const MAX_DIR_VISITS = 30;

  while (dirQueue.length > 0 && dirVisits < MAX_DIR_VISITS && candidates.length < maxFiles * 2) {
    const dir = dirQueue.shift()!;
    dirVisits += 1;
    const encodedDir = dir ? `${encodeGitPathSegments(dir)}/` : '';
    const srcRes = await providerFetch(
      'bitbucket',
      `${repoBase}/src/${encodeURIComponent(headCommitSha || branch)}/${encodedDir}?pagelen=100`,
      token,
    );
    if (!srcRes.ok) break;
    const values = ((srcRes.data as { values?: unknown[] })?.values ?? []) as Array<{
      path?: string;
      type?: string;
      size?: number;
      commit?: { hash?: string };
    }>;
    for (const item of values) {
      if (!item.path) continue;
      if (item.type === 'commit_directory') {
        if (item.path.toLowerCase() !== '.git') dirQueue.push(item.path);
      } else if (item.type === 'commit_file') {
        const safePath = sanitizeGitFilePath(item.path);
        if (!safePath) continue;
        if (isBinaryFileName(safePath) || (item.size ?? 0) > MAX_TEXT_FILE_BYTES) {
          skippedBinaryOrLarge += 1;
          continue;
        }
        candidates.push({
          path: safePath,
          size: item.size ?? 0,
          sha: item.commit?.hash || headCommitSha,
        });
      }
    }
  }
  if (dirQueue.length > 0) truncated = true;

  const selected = candidates.slice(0, maxFiles);
  if (candidates.length > selected.length) truncated = true;

  const files = new Map<string, { path: string; content: string; byteSize: number; remoteSha: string }>();
  let totalBytes = 0;

  const fetched = await mapWithConcurrency(selected, FETCH_CONCURRENCY, async (item) => {
    const rawRes = await providerFetch(
      'bitbucket',
      `${repoBase}/src/${encodeURIComponent(headCommitSha || branch)}/${encodeGitPathSegments(item.path)}`,
      token,
      { rawText: true },
    );
    if (!rawRes.ok) return null;
    const content = rawRes.text;
    if (hasBinaryBytes(content)) return { skipped: true as const };
    const byteSize = Buffer.byteLength(content, 'utf8');
    if (byteSize > MAX_TEXT_FILE_BYTES) return { skipped: true as const };
    return { path: item.path, content, byteSize, remoteSha: item.sha };
  });

  for (const entry of fetched) {
    if (!entry) continue;
    if ('skipped' in entry) {
      skippedBinaryOrLarge += 1;
      continue;
    }
    if (totalBytes + entry.byteSize > MAX_REPO_SNAPSHOT_BYTES) {
      truncated = true;
      break;
    }
    totalBytes += entry.byteSize;
    files.set(entry.path, entry);
  }

  return {
    branch,
    headCommitSha,
    totalFilesAvailable: candidates.length + skippedBinaryOrLarge,
    skippedBinaryOrLarge,
    truncated,
    totalBytes,
    files,
  };
}

export async function cloneRepository(params: {
  provider: GitProvider;
  owner: string;
  repo: string;
  branch?: string;
  token?: string;
  maxFiles?: number;
}): Promise<ClonedRepoWorkspace> {
  const snapshot = await fetchRemoteSnapshot({
    provider: params.provider,
    owner: params.owner,
    repo: params.repo,
    branch: params.branch,
    token: params.token,
    maxFiles: params.maxFiles ?? MAX_CLONE_FILES_DEFAULT,
  });
  const now = new Date().toISOString();
  const fullName = `${params.owner}/${params.repo}`;
  const files = new Map<string, ClonedFileEntry>();
  const baseSnapshot = new Map<string, { content: string; remoteSha: string }>();
  for (const [path, f] of snapshot.files.entries()) {
    files.set(path, {
      path,
      content: f.content,
      byteSize: f.byteSize,
      remoteSha: f.remoteSha,
      dirty: false,
      conflict: false,
    });
    baseSnapshot.set(path, { content: f.content, remoteSha: f.remoteSha });
  }
  return {
    repoKey: makeRepoKey(params.provider, params.owner, params.repo, snapshot.branch),
    provider: params.provider,
    owner: params.owner,
    repo: params.repo,
    fullName,
    branch: snapshot.branch,
    baseBranch: snapshot.branch,
    remoteUrl: `https://${PROVIDER_WEB_HOSTS[params.provider]}/${fullName}`,
    headCommitSha: snapshot.headCommitSha,
    clonedAt: now,
    lastPulledAt: now,
    totalFilesAvailable: snapshot.totalFilesAvailable,
    skippedBinaryOrLarge: snapshot.skippedBinaryOrLarge,
    truncated: snapshot.truncated,
    totalBytes: snapshot.totalBytes,
    files,
    baseSnapshot,
    deletedPaths: new Set(),
    expiresAt: Date.now() + GIT_WORKSPACE_TTL_MS,
  };
}

export async function pullRepository(
  workspace: ClonedRepoWorkspace,
  token?: string,
): Promise<{
  upToDate: boolean;
  previousHeadSha: string;
  headCommitSha: string;
  added: string[];
  modified: string[];
  removed: string[];
  conflicts: string[];
  summary: ClonedRepoSummary;
}> {
  const previousHeadSha = workspace.headCommitSha;
  const latestHeadSha = await fetchBranchHeadSha(
    workspace.provider,
    workspace.owner,
    workspace.repo,
    workspace.branch,
    token,
  );
  const now = new Date().toISOString();

  if (previousHeadSha && latestHeadSha && previousHeadSha === latestHeadSha) {
    workspace.lastPulledAt = now;
    workspace.expiresAt = Date.now() + GIT_WORKSPACE_TTL_MS;
    return {
      upToDate: true,
      previousHeadSha,
      headCommitSha: latestHeadSha,
      added: [],
      modified: [],
      removed: [],
      conflicts: [],
      summary: summarizeWorkspace(workspace),
    };
  }

  const snapshot = await fetchRemoteSnapshot({
    provider: workspace.provider,
    owner: workspace.owner,
    repo: workspace.repo,
    branch: workspace.branch,
    token,
    maxFiles: Math.max(workspace.files.size, MAX_CLONE_FILES_DEFAULT),
  });

  const added: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];
  const conflicts: string[] = [];

  for (const [path, remoteFile] of snapshot.files.entries()) {
    const local = workspace.files.get(path);
    if (!local) {
      if (workspace.deletedPaths.has(path)) {
        conflicts.push(path);
      } else {
        workspace.files.set(path, {
          path,
          content: remoteFile.content,
          byteSize: remoteFile.byteSize,
          remoteSha: remoteFile.remoteSha,
          dirty: false,
          conflict: false,
        });
        added.push(path);
      }
      continue;
    }

    const remoteChanged = local.remoteSha !== remoteFile.remoteSha || local.content !== remoteFile.content;
    if (!remoteChanged) continue;

    if (local.dirty) {
      if (local.content === remoteFile.content) {
        local.remoteSha = remoteFile.remoteSha;
        local.dirty = false;
        local.conflict = false;
      } else {
        local.conflict = true;
        conflicts.push(path);
      }
    } else {
      local.content = remoteFile.content;
      local.byteSize = remoteFile.byteSize;
      local.remoteSha = remoteFile.remoteSha;
      local.conflict = false;
      modified.push(path);
    }
  }

  // Only detect removals if remote tree was not truncated
  if (!snapshot.truncated) {
    for (const [path, local] of Array.from(workspace.files.entries())) {
      if (!snapshot.files.has(path)) {
        if (local.dirty) {
          local.conflict = true;
          conflicts.push(path);
        } else {
          workspace.files.delete(path);
          removed.push(path);
        }
      }
    }
  }

  workspace.headCommitSha = snapshot.headCommitSha || latestHeadSha;
  workspace.lastPulledAt = now;
  workspace.totalFilesAvailable = snapshot.totalFilesAvailable;
  workspace.skippedBinaryOrLarge = snapshot.skippedBinaryOrLarge;
  workspace.truncated = snapshot.truncated;
  workspace.totalBytes = Array.from(workspace.files.values()).reduce((sum, f) => sum + f.byteSize, 0);
  workspace.expiresAt = Date.now() + GIT_WORKSPACE_TTL_MS;

  return {
    upToDate: added.length === 0 && modified.length === 0 && removed.length === 0 && conflicts.length === 0 && previousHeadSha === workspace.headCommitSha,
    previousHeadSha,
    headCommitSha: workspace.headCommitSha,
    added,
    modified,
    removed,
    conflicts,
    summary: summarizeWorkspace(workspace),
  };
}

async function fetchBranchHeadSha(
  provider: GitProvider,
  owner: string,
  repo: string,
  branch: string,
  token?: string,
): Promise<string> {
  if (provider === 'github') {
    const res = await providerFetch(
      'github',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
      token,
    );
    if (!res.ok) return '';
    return (res.data as { object?: { sha?: string } })?.object?.sha || '';
  }
  if (provider === 'gitlab') {
    const res = await providerFetch(
      'gitlab',
      `/api/v4/projects/${encodeURIComponent(`${owner}/${repo}`)}/repository/branches/${encodeURIComponent(branch)}`,
      token,
    );
    if (!res.ok) return '';
    return (res.data as { commit?: { id?: string } })?.commit?.id || '';
  }
  const res = await providerFetch(
    'bitbucket',
    `/2.0/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/refs/branches/${encodeURIComponent(branch)}`,
    token,
  );
  if (!res.ok) return '';
  return (res.data as { target?: { hash?: string } })?.target?.hash || '';
}

export async function pushWorkspaceChanges(params: {
  workspace: ClonedRepoWorkspace;
  token: string;
  commitMessage: string;
  filesOverride?: Array<{ path: string; content: string; action?: 'upsert' | 'delete' }>;
}): Promise<{
  commitSha: string;
  commitUrl: string;
  pushedFiles: string[];
  deletedFiles: string[];
  summary: ClonedRepoSummary;
}> {
  const { workspace, token } = params;
  const safeMessage = redactGitError(params.commitMessage.trim() || 'Update files from APK Inspector Studio (REA)', 'Update files from REA').slice(0, 500);

  // Check remote HEAD to avoid silently clobbering newer remote commits
  const remoteHeadSha = await fetchBranchHeadSha(
    workspace.provider,
    workspace.owner,
    workspace.repo,
    workspace.branch,
    token,
  );
  if (
    workspace.headCommitSha &&
    remoteHeadSha &&
    remoteHeadSha !== workspace.headCommitSha
  ) {
    throw new Error(
      'Remote branch has newer commits. Pull the latest changes first before pushing.',
    );
  }

  const upserts: Array<{ path: string; content: string }> = [];
  const deletes: string[] = [];

  if (Array.isArray(params.filesOverride) && params.filesOverride.length > 0) {
    for (const item of params.filesOverride.slice(0, MAX_PUSH_FILES)) {
      const safePath = sanitizeGitFilePath(item.path);
      if (!safePath) throw new Error(`Unsafe file path rejected: ${item.path}`);
      if (item.action === 'delete') {
        deletes.push(safePath);
      } else {
        if (Buffer.byteLength(item.content, 'utf8') > MAX_TEXT_FILE_BYTES) {
          throw new Error(`File "${safePath}" exceeds the 512 KB text limit.`);
        }
        upserts.push({ path: safePath, content: item.content });
      }
    }
  } else {
    for (const entry of workspace.files.values()) {
      if (entry.dirty) {
        upserts.push({ path: entry.path, content: entry.content });
      }
    }
    for (const deleted of workspace.deletedPaths) {
      deletes.push(deleted);
    }
  }

  if (upserts.length === 0 && deletes.length === 0) {
    throw new Error('No modified or deleted files to push.');
  }
  if (upserts.length + deletes.length > MAX_PUSH_FILES) {
    throw new Error(`Too many files in one push (max ${MAX_PUSH_FILES}).`);
  }

  // Enforce deterministic patch safety gate before pushing to any remote repository
  const patchChanges: PatchFileChange[] = [
    ...upserts.map((u) => {
      const base = workspace.baseSnapshot?.get(u.path);
      return {
        path: u.path,
        action: (base ? 'modify' : 'add') as 'modify' | 'add',
        beforeContent: base?.content ?? null,
        afterContent: u.content,
        beforeRemoteSha: base?.remoteSha ?? null,
      };
    }),
    ...deletes.map((p) => {
      const base = workspace.baseSnapshot?.get(p);
      return {
        path: p,
        action: 'delete' as const,
        beforeContent: base?.content ?? null,
        afterContent: null,
        beforeRemoteSha: base?.remoteSha ?? null,
      };
    }),
  ];
  const safety = inspectPatchSafety(patchChanges);
  if (!safety.safeToApply) {
    const blocker = safety.findings.find((f) => f.severity === 'block');
    throw new Error(
      blocker ? `Push blocked by patch safety policy (${blocker.path}): ${blocker.message}` : 'Push blocked by patch safety policy.',
    );
  }

  let commitSha = '';
  let commitUrl = '';

  if (workspace.provider === 'github') {
    if (deletes.length > 0) {
      // Handle deletions + upserts atomically via GitHub Git Data API
      const repoBase = `/repos/${encodeURIComponent(workspace.owner)}/${encodeURIComponent(workspace.repo)}`;
      let parentCommitSha = remoteHeadSha || workspace.headCommitSha;
      if (!parentCommitSha || !SHA_RE.test(parentCommitSha)) {
        throw new Error('Branch does not exist yet on GitHub to delete files from.');
      }
      const baseCommitRes = await providerFetch('github', `${repoBase}/git/commits/${parentCommitSha}`, token);
      if (!baseCommitRes.ok) throw new Error(baseCommitRes.message);
      const baseTreeSha = (baseCommitRes.data as { tree?: { sha?: string } })?.tree?.sha;
      if (!baseTreeSha) throw new Error('Unable to read base commit tree.');

      const treeEntries = [
        ...upserts.map((f) => ({ path: f.path, mode: '100644' as const, type: 'blob' as const, content: f.content })),
        ...deletes.map((p) => ({ path: p, mode: '100644' as const, type: 'blob' as const, sha: null })),
      ];
      const treeRes = await providerFetch('github', `${repoBase}/git/trees`, token, {
        method: 'POST',
        body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
      });
      if (!treeRes.ok) throw new Error(treeRes.message);
      const newTreeSha = (treeRes.data as { sha?: string })?.sha;
      if (!newTreeSha) throw new Error('GitHub did not return a tree SHA.');

      const commitRes = await providerFetch('github', `${repoBase}/git/commits`, token, {
        method: 'POST',
        body: JSON.stringify({ message: safeMessage, tree: newTreeSha, parents: [parentCommitSha] }),
      });
      if (!commitRes.ok) throw new Error(commitRes.message);
      commitSha = (commitRes.data as { sha?: string })?.sha || '';
      commitUrl = (commitRes.data as { html_url?: string })?.html_url || `${workspace.remoteUrl}/commit/${commitSha}`;

      const refUpdate = await providerFetch('github', `${repoBase}/git/refs/heads/${encodeURIComponent(workspace.branch)}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ sha: commitSha, force: false }),
      });
      if (!refUpdate.ok) throw new Error(refUpdate.message);
    } else {
      const result = await pushChunkToGitHub(token, {
        owner: workspace.owner,
        repo: workspace.repo,
        branch: workspace.branch,
        commitMessage: safeMessage,
        files: upserts,
        commitNow: true,
      });
      commitSha = result.commitSha || result.parentCommitSha;
      commitUrl = result.commitUrl || `${workspace.remoteUrl}/commit/${commitSha}`;
    }
  } else if (workspace.provider === 'gitlab') {
    const projectId = encodeURIComponent(`${workspace.owner}/${workspace.repo}`);
    const actions: Array<{ action: 'create' | 'update' | 'delete'; file_path: string; content?: string }> = [];
    for (const f of upserts) {
      const existed = workspace.files.get(f.path)?.remoteSha;
      actions.push({
        action: existed ? 'update' : 'create',
        file_path: f.path,
        content: f.content,
      });
    }
    for (const p of deletes) {
      actions.push({ action: 'delete', file_path: p });
    }
    const commitRes = await providerFetch('gitlab', `/api/v4/projects/${projectId}/repository/commits`, token, {
      method: 'POST',
      body: JSON.stringify({
        branch: workspace.branch,
        commit_message: safeMessage,
        actions,
      }),
    });
    if (!commitRes.ok) throw new Error(commitRes.message);
    const data = commitRes.data as { id?: string; web_url?: string };
    commitSha = data.id || '';
    commitUrl = data.web_url || `${workspace.remoteUrl}/-/commit/${commitSha}`;
  } else {
    // Bitbucket Cloud API 2.0: multipart/form-data commit via /src
    const form = new FormData();
    form.append('branch', workspace.branch);
    form.append('message', safeMessage);
    for (const f of upserts) {
      form.append(f.path, new Blob([f.content], { type: 'text/plain;charset=utf-8' }), f.path.split('/').pop() || 'file');
    }
    for (const p of deletes) {
      form.append('files', p);
    }
    const srcRes = await providerFetch(
      'bitbucket',
      `/2.0/repositories/${encodeURIComponent(workspace.owner)}/${encodeURIComponent(workspace.repo)}/src`,
      token,
      {
        method: 'POST',
        body: form,
      },
    );
    if (!srcRes.ok) throw new Error(srcRes.message);
    // Fetch new branch HEAD SHA for accurate commit tracking
    commitSha = await fetchBranchHeadSha('bitbucket', workspace.owner, workspace.repo, workspace.branch, token);
    commitUrl = commitSha ? `${workspace.remoteUrl}/commits/${commitSha}` : `${workspace.remoteUrl}/src/${encodeURIComponent(workspace.branch)}`;
  }

  // Update local workspace state & base snapshot to clean after successful push
  for (const f of upserts) {
    const byteSize = Buffer.byteLength(f.content, 'utf8');
    const sha = commitSha || 'pushed';
    workspace.files.set(f.path, {
      path: f.path,
      content: f.content,
      byteSize,
      remoteSha: sha,
      dirty: false,
      conflict: false,
    });
    workspace.baseSnapshot?.set(f.path, { content: f.content, remoteSha: sha });
    workspace.deletedPaths.delete(f.path);
  }
  for (const p of deletes) {
    workspace.files.delete(p);
    workspace.baseSnapshot?.delete(p);
    workspace.deletedPaths.delete(p);
  }
  if (commitSha) workspace.headCommitSha = commitSha;
  workspace.totalBytes = Array.from(workspace.files.values()).reduce((sum, f) => sum + f.byteSize, 0);
  workspace.lastPulledAt = new Date().toISOString();
  workspace.expiresAt = Date.now() + GIT_WORKSPACE_TTL_MS;

  return {
    commitSha,
    commitUrl,
    pushedFiles: upserts.map((f) => f.path),
    deletedFiles: deletes,
    summary: summarizeWorkspace(workspace),
  };
}

export interface WorkspaceChangesetPreview {
  baseCommitSha: string;
  baseBranch: string;
  taskBranch: string;
  addedPaths: string[];
  modifiedPaths: string[];
  deletedPaths: string[];
  changes: PatchFileChange[];
  snapshots: RollbackSnapshotEntry[];
  safetyReport: PatchSafetyReport;
  unifiedDiff: string;
}

/**
 * Inspects dirty/deleted workspace files against the recorded base snapshot
 * to produce a secret-redacted unified diff, safety findings, and rollback metadata.
 */
export function buildWorkspaceChangesetPreview(
  workspace: ClonedRepoWorkspace,
): WorkspaceChangesetPreview {
  const changes: PatchFileChange[] = [];
  const snapshots: RollbackSnapshotEntry[] = [];
  const addedPaths: string[] = [];
  const modifiedPaths: string[] = [];
  const deletedPaths: string[] = [];

  for (const entry of workspace.files.values()) {
    if (!entry.dirty) continue;
    const base = workspace.baseSnapshot?.get(entry.path);
    const existedBefore = Boolean(base || entry.remoteSha);
    const action: 'add' | 'modify' = existedBefore ? 'modify' : 'add';
    if (action === 'add') addedPaths.push(entry.path);
    else modifiedPaths.push(entry.path);

    changes.push({
      path: entry.path,
      action,
      beforeContent: base?.content ?? null,
      afterContent: entry.content,
      beforeRemoteSha: base?.remoteSha ?? (entry.remoteSha || null),
    });
    snapshots.push({
      path: entry.path,
      action,
      existedBefore,
      beforeContent: base?.content ?? null,
      beforeRemoteSha: base?.remoteSha ?? (entry.remoteSha || null),
      appliedContent: entry.content,
    });
  }

  for (const path of workspace.deletedPaths) {
    const base = workspace.baseSnapshot?.get(path);
    deletedPaths.push(path);
    changes.push({
      path,
      action: 'delete',
      beforeContent: base?.content ?? null,
      afterContent: null,
      beforeRemoteSha: base?.remoteSha ?? null,
    });
    snapshots.push({
      path,
      action: 'delete',
      existedBefore: true,
      beforeContent: base?.content ?? null,
      beforeRemoteSha: base?.remoteSha ?? null,
      appliedContent: null,
    });
  }

  const safetyReport = inspectPatchSafety(changes);
  const unifiedDiff = buildUnifiedDiff(changes);

  return {
    baseCommitSha: workspace.headCommitSha,
    baseBranch: workspace.baseBranch || workspace.branch,
    taskBranch: workspace.branch,
    addedPaths: addedPaths.sort(),
    modifiedPaths: modifiedPaths.sort(),
    deletedPaths: deletedPaths.sort(),
    changes,
    snapshots,
    safetyReport,
    unifiedDiff,
  };
}

/**
 * Forks a cloned workspace into an isolated task branch copy without modifying
 * the original base branch workspace. Optionally creates the remote branch ref
 * when a provider token is supplied.
 */
export async function createTaskBranchFromWorkspace(params: {
  workspace: ClonedRepoWorkspace;
  taskId: string;
  branchName?: string;
  token?: string;
  createRemoteRef?: boolean;
}): Promise<{
  taskWorkspace: ClonedRepoWorkspace;
  taskBranch: string;
  remoteCreated: boolean;
}> {
  const { workspace } = params;
  const taskBranch =
    params.branchName && isValidGitBranch(params.branchName.trim())
      ? params.branchName.trim()
      : buildSafeTaskBranchName(params.taskId, workspace.branch);

  if (taskBranch === workspace.branch) {
    throw new Error('Task branch name must differ from the base branch.');
  }

  let remoteCreated = false;
  if (params.createRemoteRef && params.token && workspace.headCommitSha && SHA_RE.test(workspace.headCommitSha)) {
    if (workspace.provider === 'github') {
      const repoBase = `/repos/${encodeURIComponent(workspace.owner)}/${encodeURIComponent(workspace.repo)}`;
      const createRes = await providerFetch('github', `${repoBase}/git/refs`, params.token, {
        method: 'POST',
        body: JSON.stringify({ ref: `refs/heads/${taskBranch}`, sha: workspace.headCommitSha }),
      });
      if (!createRes.ok && createRes.status !== 422) {
        throw new Error(createRes.message);
      }
      remoteCreated = createRes.ok;
    } else if (workspace.provider === 'gitlab') {
      const projectId = encodeURIComponent(`${workspace.owner}/${workspace.repo}`);
      const createRes = await providerFetch(
        'gitlab',
        `/api/v4/projects/${projectId}/repository/branches?branch=${encodeURIComponent(taskBranch)}&ref=${encodeURIComponent(workspace.headCommitSha)}`,
        params.token,
        { method: 'POST' },
      );
      if (!createRes.ok && createRes.status !== 400) {
        throw new Error(createRes.message);
      }
      remoteCreated = createRes.ok;
    } else {
      const createRes = await providerFetch(
        'bitbucket',
        `/2.0/repositories/${encodeURIComponent(workspace.owner)}/${encodeURIComponent(workspace.repo)}/refs/branches`,
        params.token,
        {
          method: 'POST',
          body: JSON.stringify({ name: taskBranch, target: { hash: workspace.headCommitSha } }),
        },
      );
      if (!createRes.ok && createRes.status !== 409) {
        throw new Error(createRes.message);
      }
      remoteCreated = createRes.ok;
    }
  }

  const now = new Date().toISOString();
  const clonedFiles = new Map<string, ClonedFileEntry>();
  const clonedBase = new Map<string, { content: string; remoteSha: string }>();
  for (const [path, file] of workspace.files.entries()) {
    clonedFiles.set(path, { ...file });
    const base = workspace.baseSnapshot?.get(path);
    if (base) {
      clonedBase.set(path, { ...base });
    } else if (!file.dirty) {
      clonedBase.set(path, { content: file.content, remoteSha: file.remoteSha });
    }
  }

  const taskWorkspace: ClonedRepoWorkspace = {
    ...workspace,
    repoKey: makeRepoKey(workspace.provider, workspace.owner, workspace.repo, taskBranch),
    branch: taskBranch,
    baseBranch: workspace.branch,
    clonedAt: now,
    lastPulledAt: now,
    files: clonedFiles,
    baseSnapshot: clonedBase,
    deletedPaths: new Set(workspace.deletedPaths),
    expiresAt: Date.now() + GIT_WORKSPACE_TTL_MS,
  };

  return { taskWorkspace, taskBranch, remoteCreated };
}

/**
 * Safely rolls back workspace edits against recorded snapshots while refusing
 * to overwrite edits made after the changeset was applied.
 */
export function rollbackWorkspaceChanges(
  workspace: ClonedRepoWorkspace,
  snapshots?: readonly RollbackSnapshotEntry[],
): {
  ok: boolean;
  plan: RollbackPlan;
  summary: ClonedRepoSummary;
} {
  const effectiveSnapshots =
    snapshots && snapshots.length > 0
      ? snapshots
      : buildWorkspaceChangesetPreview(workspace).snapshots;

  const plan = planSafeRollback(workspace.files, effectiveSnapshots);
  if (!plan.canRollbackCleanly) {
    return {
      ok: false,
      plan,
      summary: summarizeWorkspace(workspace),
    };
  }

  for (const delPath of plan.deletePaths) {
    workspace.files.delete(delPath);
    workspace.deletedPaths.delete(delPath);
  }
  for (const restore of plan.restoreEntries) {
    workspace.files.set(restore.path, {
      path: restore.path,
      content: restore.content,
      byteSize: Buffer.byteLength(restore.content, 'utf8'),
      remoteSha: restore.remoteSha,
      dirty: false,
      conflict: false,
    });
    workspace.deletedPaths.delete(restore.path);
  }
  workspace.totalBytes = Array.from(workspace.files.values()).reduce((sum, f) => sum + f.byteSize, 0);
  workspace.expiresAt = Date.now() + GIT_WORKSPACE_TTL_MS;

  return {
    ok: true,
    plan,
    summary: summarizeWorkspace(workspace),
  };
}

export interface GitBulkPushFileInput {
  path: string;
  content: string;
  encoding?: 'utf8' | 'base64';
}

export interface NormalizedGitBulkFile {
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
  byteSize: number;
}

export interface GitBulkPushChunkParams {
  provider: GitProvider;
  owner: string;
  repo: string;
  branch: string;
  token: string;
  commitMessage: string;
  files: GitBulkPushFileInput[];
  baseTreeSha?: string;
  parentCommitSha?: string;
  expectedHeadSha?: string;
  commitNow: boolean;
}

export interface GitBulkPushChunkResult {
  provider: GitProvider;
  treeSha?: string;
  parentCommitSha: string;
  commitSha?: string;
  commitUrl?: string;
  commitNow: boolean;
  committedPerChunk: boolean;
  pushedCount: number;
  pushedFiles: string[];
}

export function normalizeAndValidateBulkFiles(rawFiles: unknown): {
  files: NormalizedGitBulkFile[];
  totalBytes: number;
} {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw new Error(`Each bulk push chunk must include 1 to ${MAX_BULK_FILES_PER_CHUNK} files.`);
  }
  if (rawFiles.length > MAX_BULK_FILES_PER_CHUNK) {
    throw new Error(`Bulk push chunk exceeds the maximum of ${MAX_BULK_FILES_PER_CHUNK} files.`);
  }

  const seenPaths = new Set<string>();
  const normalized: NormalizedGitBulkFile[] = [];
  let totalBytes = 0;

  for (const entry of rawFiles) {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('Malformed file entry in bulk push chunk.');
    }
    const obj = entry as { path?: unknown; content?: unknown; encoding?: unknown };
    const safePath = sanitizeGitFilePath(obj.path);
    if (!safePath) {
      throw new Error('Unsafe or invalid file path rejected in bulk push chunk.');
    }
    if (seenPaths.has(safePath)) {
      throw new Error(`Duplicate file path "${safePath}" in bulk push chunk.`);
    }
    seenPaths.add(safePath);

    if (typeof obj.content !== 'string') {
      throw new Error(`File "${safePath}" is missing string content.`);
    }

    const encoding: 'utf8' | 'base64' = obj.encoding === 'base64' ? 'base64' : 'utf8';
    let cleanContent = obj.content;
    let byteSize = 0;

    if (encoding === 'base64') {
      cleanContent = obj.content.replace(/\s+/g, '');
      if (cleanContent.length % 4 !== 0 || !BASE64_CONTENT_RE.test(cleanContent)) {
        throw new Error(`File "${safePath}" contains invalid base64 content.`);
      }
      byteSize = Buffer.from(cleanContent, 'base64').byteLength;
    } else {
      byteSize = Buffer.byteLength(cleanContent, 'utf8');
    }

    if (byteSize > MAX_BULK_FILE_BYTES) {
      throw new Error(
        `File "${safePath}" exceeds the ${(MAX_BULK_FILE_BYTES / 1_000_000).toFixed(1)} MB per-file limit.`,
      );
    }
    totalBytes += byteSize;
    if (totalBytes > MAX_BULK_CHUNK_BYTES) {
      throw new Error(
        `Bulk push chunk exceeds the ${(MAX_BULK_CHUNK_BYTES / 1_000_000).toFixed(1)} MB size limit.`,
      );
    }

    normalized.push({ path: safePath, content: cleanContent, encoding, byteSize });
  }

  return { files: normalized, totalBytes };
}

async function fetchGitLabExistingPaths(
  projectBase: string,
  ref: string,
  token: string,
): Promise<{ paths: Set<string>; truncated: boolean }> {
  const paths = new Set<string>();
  let truncated = false;
  for (let page = 1; page <= MAX_GITLAB_TREE_PAGES; page += 1) {
    const treeRes = await providerFetch(
      'gitlab',
      `${projectBase}/repository/tree?ref=${encodeURIComponent(ref)}&recursive=true&per_page=100&page=${page}`,
      token,
    );
    if (!treeRes.ok) {
      if (treeRes.status === 404) return { paths, truncated: false };
      throw new Error(treeRes.message);
    }
    const rows = Array.isArray(treeRes.data) ? treeRes.data : [];
    for (const r of rows) {
      const entry = r as { type?: string; path?: string };
      if (entry.type === 'blob' && entry.path) {
        const safe = sanitizeGitFilePath(entry.path);
        if (safe) paths.add(safe);
      }
    }
    const nextPage = treeRes.headers.get('x-next-page');
    if (!nextPage || rows.length < 100) {
      return { paths, truncated: false };
    }
    if (page === MAX_GITLAB_TREE_PAGES) truncated = true;
  }
  return { paths, truncated };
}

/**
 * Pushes a single bounded chunk of UTF-8 or base64 files to GitHub, GitLab, or Bitbucket
 * without relying on the single-workspace clone cap.
 *
 * - GitHub supports multi-chunk atomic commits via `baseTreeSha` + `parentCommitSha` + `commitNow`.
 * - GitLab and Bitbucket commit each chunk sequentially onto the target branch.
 */
export async function pushBulkChunkToProvider(
  params: GitBulkPushChunkParams,
): Promise<GitBulkPushChunkResult> {
  const { provider, owner, repo, branch, token } = params;
  if (!isValidGitOwnerPath(provider, owner) || !isValidGitRepo(repo) || !isValidGitBranch(branch)) {
    throw new Error('Invalid repository owner, name, or branch.');
  }
  if (!token || token.trim().length < 6) {
    throw new Error(`Connect your ${provider} account before pushing.`);
  }

  const { files } = normalizeAndValidateBulkFiles(params.files);
  const safeMessage = redactGitError(
    params.commitMessage.trim() || 'Export project from APK Inspector Studio (REA)',
    'Export project from REA',
  ).slice(0, 500);

  if (params.expectedHeadSha && !SHA_RE.test(params.expectedHeadSha)) {
    throw new Error('Invalid expected commit SHA.');
  }

  if (provider === 'github') {
    const repoBase = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    let baseTreeSha =
      params.baseTreeSha && SHA_RE.test(params.baseTreeSha) ? params.baseTreeSha : undefined;
    let parentCommitSha =
      params.parentCommitSha && SHA_RE.test(params.parentCommitSha)
        ? params.parentCommitSha
        : undefined;

    if (!baseTreeSha || !parentCommitSha) {
      const refRes = await providerFetch(
        'github',
        `${repoBase}/git/ref/heads/${encodeURIComponent(branch)}`,
        token,
      );

      if (refRes.ok) {
        const sha = (refRes.data as { object?: { sha?: string } })?.object?.sha || '';
        if (!sha) throw new Error('GitHub branch reference is missing a commit SHA.');
        if (params.expectedHeadSha && sha !== params.expectedHeadSha) {
          throw new Error(
            'Remote branch has newer commits. Pull the latest changes first before pushing.',
          );
        }
        parentCommitSha = sha;
        const commitRes = await providerFetch('github', `${repoBase}/git/commits/${sha}`, token);
        if (!commitRes.ok) throw new Error(commitRes.message);
        baseTreeSha = (commitRes.data as { tree?: { sha?: string } })?.tree?.sha || '';
        if (!baseTreeSha) throw new Error('Unable to read base commit tree from GitHub.');
      } else if (refRes.status === 404 || refRes.status === 409) {
        const repoRes = await providerFetch('github', repoBase, token);
        const defaultBranch =
          repoRes.ok && typeof (repoRes.data as { default_branch?: unknown })?.default_branch === 'string'
            ? (repoRes.data as { default_branch: string }).default_branch
            : 'main';
        const defaultRef = await providerFetch(
          'github',
          `${repoBase}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
          token,
        );
        if (defaultRef.ok && (defaultRef.data as { object?: { sha?: string } })?.object?.sha) {
          parentCommitSha = (defaultRef.data as { object: { sha: string } }).object.sha;
          const commitRes = await providerFetch(
            'github',
            `${repoBase}/git/commits/${parentCommitSha}`,
            token,
          );
          if (!commitRes.ok) throw new Error(commitRes.message);
          baseTreeSha = (commitRes.data as { tree?: { sha?: string } })?.tree?.sha || '';
          if (!baseTreeSha) throw new Error('Unable to read default branch tree from GitHub.');
          if (branch !== defaultBranch) {
            const createRefRes = await providerFetch('github', `${repoBase}/git/refs`, token, {
              method: 'POST',
              body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: parentCommitSha }),
            });
            if (!createRefRes.ok) throw new Error(createRefRes.message);
          }
        } else {
          // Empty repository bootstrap so Git Data API has a root commit & tree
          const seedContent = Buffer.from(
            `# ${repo}\n\nInitialized by APK Inspector Studio (REA).\n`,
            'utf8',
          ).toString('base64');
          const seedRes = await providerFetch('github', `${repoBase}/contents/README.md`, token, {
            method: 'PUT',
            body: JSON.stringify({
              message: 'Initial commit (REA workspace)',
              content: seedContent,
              branch,
            }),
          });
          if (!seedRes.ok) throw new Error(seedRes.message);
          parentCommitSha = (seedRes.data as { commit?: { sha?: string } })?.commit?.sha || '';
          if (!parentCommitSha) throw new Error('Failed to bootstrap empty GitHub repository.');
          const commitRes = await providerFetch(
            'github',
            `${repoBase}/git/commits/${parentCommitSha}`,
            token,
          );
          if (!commitRes.ok) throw new Error(commitRes.message);
          baseTreeSha = (commitRes.data as { tree?: { sha?: string } })?.tree?.sha || '';
          if (!baseTreeSha) throw new Error('Unable to read bootstrapped GitHub tree.');
        }
      } else {
        throw new Error(refRes.message);
      }
    }

    const treeEntries = await mapWithConcurrency(files, FETCH_CONCURRENCY, async (file) => {
      if (file.encoding === 'base64') {
        const blobRes = await providerFetch('github', `${repoBase}/git/blobs`, token, {
          method: 'POST',
          body: JSON.stringify({ content: file.content, encoding: 'base64' }),
        });
        if (!blobRes.ok) throw new Error(blobRes.message);
        const blobSha = (blobRes.data as { sha?: string })?.sha;
        if (!blobSha) throw new Error(`GitHub did not return a blob SHA for "${file.path}".`);
        return { path: file.path, mode: '100644' as const, type: 'blob' as const, sha: blobSha };
      }
      return {
        path: file.path,
        mode: '100644' as const,
        type: 'blob' as const,
        content: file.content,
      };
    });

    const treeRes = await providerFetch('github', `${repoBase}/git/trees`, token, {
      method: 'POST',
      body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
    });
    if (!treeRes.ok) throw new Error(treeRes.message);
    const newTreeSha = (treeRes.data as { sha?: string })?.sha;
    if (!newTreeSha) throw new Error('GitHub did not return a tree SHA.');

    if (!params.commitNow) {
      return {
        provider,
        treeSha: newTreeSha,
        parentCommitSha,
        commitNow: false,
        committedPerChunk: false,
        pushedCount: files.length,
        pushedFiles: files.map((f) => f.path),
      };
    }

    const commitRes = await providerFetch('github', `${repoBase}/git/commits`, token, {
      method: 'POST',
      body: JSON.stringify({
        message: safeMessage,
        tree: newTreeSha,
        parents: [parentCommitSha],
      }),
    });
    if (!commitRes.ok) throw new Error(commitRes.message);
    const commitSha = (commitRes.data as { sha?: string })?.sha || '';
    if (!commitSha) throw new Error('GitHub did not return a commit SHA.');
    const commitUrl =
      (commitRes.data as { html_url?: string })?.html_url ||
      `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${commitSha}`;

    const refUpdate = await providerFetch(
      'github',
      `${repoBase}/git/refs/heads/${encodeURIComponent(branch)}`,
      token,
      {
        method: 'PATCH',
        body: JSON.stringify({ sha: commitSha, force: false }),
      },
    );
    if (!refUpdate.ok) throw new Error(refUpdate.message);

    return {
      provider,
      treeSha: newTreeSha,
      parentCommitSha: commitSha,
      commitSha,
      commitUrl,
      commitNow: true,
      committedPerChunk: false,
      pushedCount: files.length,
      pushedFiles: files.map((f) => f.path),
    };
  }

  if (provider === 'gitlab') {
    const projectId = encodeURIComponent(`${owner}/${repo}`);
    const projectBase = `/api/v4/projects/${projectId}`;
    const branchRes = await providerFetch(
      'gitlab',
      `${projectBase}/repository/branches/${encodeURIComponent(branch)}`,
      token,
    );

    let startBranch: string | undefined;
    let existingPaths = new Set<string>();

    if (branchRes.ok) {
      const headSha = (branchRes.data as { commit?: { id?: string } })?.commit?.id || '';
      if (params.expectedHeadSha && headSha && headSha !== params.expectedHeadSha) {
        throw new Error(
          'Remote branch has newer commits. Pull the latest changes first before pushing.',
        );
      }
      const tree = await fetchGitLabExistingPaths(projectBase, branch, token);
      existingPaths = tree.paths;
      if (tree.truncated) {
        // Check remaining target paths explicitly via HEAD so create vs update never collides
        await mapWithConcurrency(
          files.filter((f) => !existingPaths.has(f.path)),
          FETCH_CONCURRENCY,
          async (file) => {
            const existsRes = await providerFetch(
              'gitlab',
              `${projectBase}/repository/files/${encodeURIComponent(file.path)}?ref=${encodeURIComponent(branch)}`,
              token,
              { method: 'HEAD' },
            );
            if (existsRes.ok) existingPaths.add(file.path);
          },
        );
      }
    } else if (branchRes.status === 404) {
      const infoRes = await providerFetch('gitlab', projectBase, token);
      const defaultBranch =
        infoRes.ok && typeof (infoRes.data as { default_branch?: unknown })?.default_branch === 'string'
          ? (infoRes.data as { default_branch: string }).default_branch
          : '';
      if (defaultBranch && defaultBranch !== branch) {
        const defaultBranchRes = await providerFetch(
          'gitlab',
          `${projectBase}/repository/branches/${encodeURIComponent(defaultBranch)}`,
          token,
        );
        if (defaultBranchRes.ok) {
          startBranch = defaultBranch;
          const tree = await fetchGitLabExistingPaths(projectBase, defaultBranch, token);
          existingPaths = tree.paths;
        }
      }
    } else {
      throw new Error(branchRes.message);
    }

    const actions = files.map((file) => ({
      action: existingPaths.has(file.path) ? ('update' as const) : ('create' as const),
      file_path: file.path,
      content: file.content,
      encoding: file.encoding === 'base64' ? ('base64' as const) : ('text' as const),
    }));

    const commitPayload: Record<string, unknown> = {
      branch,
      commit_message: safeMessage,
      actions,
    };
    if (startBranch) commitPayload.start_branch = startBranch;

    const commitRes = await providerFetch('gitlab', `${projectBase}/repository/commits`, token, {
      method: 'POST',
      body: JSON.stringify(commitPayload),
    });
    if (!commitRes.ok) throw new Error(commitRes.message);

    const data = commitRes.data as { id?: string; web_url?: string };
    const commitSha = data.id || '';
    const commitUrl =
      data.web_url || `https://gitlab.com/${owner}/${repo}/-/commit/${commitSha}`;

    return {
      provider,
      parentCommitSha: commitSha,
      commitSha,
      commitUrl,
      commitNow: true,
      committedPerChunk: true,
      pushedCount: files.length,
      pushedFiles: files.map((f) => f.path),
    };
  }

  // Bitbucket Cloud API 2.0: multipart/form-data commit supporting both text and binary blobs
  const remoteHeadSha = await fetchBranchHeadSha('bitbucket', owner, repo, branch, token);
  if (params.expectedHeadSha && remoteHeadSha && remoteHeadSha !== params.expectedHeadSha) {
    throw new Error(
      'Remote branch has newer commits. Pull the latest changes first before pushing.',
    );
  }

  const form = new FormData();
  form.append('branch', branch);
  form.append('message', safeMessage);
  for (const file of files) {
    const filename = file.path.split('/').pop() || 'file';
    if (file.encoding === 'base64') {
      const bytes = new Uint8Array(Buffer.from(file.content, 'base64'));
      form.append(file.path, new Blob([bytes], { type: 'application/octet-stream' }), filename);
    } else {
      form.append(file.path, new Blob([file.content], { type: 'text/plain;charset=utf-8' }), filename);
    }
  }

  const srcRes = await providerFetch(
    'bitbucket',
    `/2.0/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/src`,
    token,
    {
      method: 'POST',
      body: form,
    },
  );
  if (!srcRes.ok) throw new Error(srcRes.message);

  const commitSha = await fetchBranchHeadSha('bitbucket', owner, repo, branch, token);
  const commitUrl = commitSha
    ? `https://bitbucket.org/${owner}/${repo}/commits/${commitSha}`
    : `https://bitbucket.org/${owner}/${repo}/src/${encodeURIComponent(branch)}`;

  return {
    provider,
    parentCommitSha: commitSha,
    commitSha,
    commitUrl,
    commitNow: true,
    committedPerChunk: true,
    pushedCount: files.length,
    pushedFiles: files.map((f) => f.path),
  };
}

