import { redactPotentialSecrets } from '../src/features/ai/reaAgentTools.ts';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_API_HOST = 'api.github.com';
const CODESPACES_FETCH_TIMEOUT_MS = 25_000;
const CODESPACE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{2,100}$/;
const REPO_FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}$/;

export type CodespacesErrorCode =
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED'
  | 'MISSING_CODESPACE_SCOPE'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'GITHUB_API_ERROR';

export interface CodespaceSummary {
  name: string;
  displayName: string;
  state: string;
  repositoryFullName: string | null;
  machineDisplayName: string | null;
  webUrl: string | null;
  lastUsedAt: string | null;
}

export interface CodespacesApiOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class CodespacesApiError extends Error {
  readonly code: CodespacesErrorCode;
  readonly status: number;

  constructor(code: CodespacesErrorCode, status: number, message: string) {
    super(redactPotentialSecrets(message).slice(0, 320));
    this.name = 'CodespacesApiError';
    this.code = code;
    this.status = status;
  }
}

export function isValidCodespaceName(name: unknown): name is string {
  return typeof name === 'string' && CODESPACE_NAME_RE.test(name);
}

export function isValidRepoFullName(repo: unknown): repo is string {
  if (typeof repo !== 'string') return false;
  if (!REPO_FULL_NAME_RE.test(repo)) return false;
  const repoPart = repo.split('/')[1] ?? '';
  return repoPart !== '.' && repoPart !== '..';
}

function sanitizeWebUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com' || host.endsWith('.github.dev')) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

interface RawGitHubCodespace {
  name?: unknown;
  display_name?: unknown;
  state?: unknown;
  repository?: { full_name?: unknown } | null;
  machine?: { display_name?: unknown; name?: unknown } | null;
  web_url?: unknown;
  last_used_at?: unknown;
}

export function mapCodespaceSummary(raw: RawGitHubCodespace): CodespaceSummary | null {
  if (!isValidCodespaceName(raw.name)) return null;
  const displayName =
    typeof raw.display_name === 'string' && raw.display_name.trim()
      ? raw.display_name.trim().slice(0, 120)
      : raw.name;
  const state = typeof raw.state === 'string' && raw.state.trim() ? raw.state.trim().slice(0, 64) : 'Unknown';
  const repositoryFullName =
    raw.repository && typeof raw.repository.full_name === 'string' && isValidRepoFullName(raw.repository.full_name)
      ? raw.repository.full_name
      : null;
  const machineDisplayName =
    raw.machine && typeof raw.machine.display_name === 'string' && raw.machine.display_name.trim()
      ? raw.machine.display_name.trim().slice(0, 120)
      : raw.machine && typeof raw.machine.name === 'string' && raw.machine.name.trim()
        ? raw.machine.name.trim().slice(0, 120)
        : null;
  const lastUsedAt = typeof raw.last_used_at === 'string' && raw.last_used_at.trim() ? raw.last_used_at : null;

  return {
    name: raw.name,
    displayName,
    state,
    repositoryFullName,
    machineDisplayName,
    webUrl: sanitizeWebUrl(raw.web_url),
    lastUsedAt,
  };
}

function headerLacksCodespaceScope(headers: Headers): boolean {
  const scopeHeader = headers.get('x-oauth-scopes');
  if (scopeHeader === null) return false;
  const scopes = scopeHeader
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return !scopes.includes('codespace');
}

function messageIndicatesMissingScope(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('codespace') &&
    (lower.includes('scope') || lower.includes('permission') || lower.includes('resource not accessible'))
  ) || lower.includes('must have admin rights') || lower.includes('resource not accessible by integration');
}

async function codespacesFetch<T>(
  token: string,
  path: string,
  init: RequestInit | undefined,
  options?: CodespacesApiOptions,
): Promise<T> {
  const safeUrl = new URL(`${GITHUB_API_BASE}${path.startsWith('/') ? path : `/${path}`}`);
  if (safeUrl.protocol !== 'https:' || safeUrl.hostname !== GITHUB_API_HOST) {
    throw new CodespacesApiError('INVALID_INPUT', 400, 'Blocked request to non-allowlisted GitHub host.');
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? CODESPACES_FETCH_TIMEOUT_MS;

  let res: Response;
  try {
    res = await fetchImpl(safeUrl.toString(), {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'APK-Inspector-Studio-REA',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Failed to reach GitHub Codespaces API.';
    throw new CodespacesApiError('GITHUB_API_ERROR', 502, raw);
  }

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message?: unknown }).message)
        : `GitHub API returned HTTP ${res.status}.`;
    const safeMsg = redactPotentialSecrets(errMsg).slice(0, 320);

    if (res.status === 401) {
      throw new CodespacesApiError(
        'UNAUTHORIZED',
        401,
        'GitHub token was rejected or expired. Reconnect GitHub or update GITHUB_CODESPACES_TOKEN on the server.',
      );
    }
    if (res.status === 403 || res.status === 404) {
      if (headerLacksCodespaceScope(res.headers) || messageIndicatesMissingScope(safeMsg)) {
        throw new CodespacesApiError(
          'MISSING_CODESPACE_SCOPE',
          403,
          'GitHub token is missing the codespace permission. Reconnect GitHub in Settings → Git Repositories or set GITHUB_CODESPACES_TOKEN on the backend server.',
        );
      }
      if (res.status === 404) {
        throw new CodespacesApiError('NOT_FOUND', 404, safeMsg || 'Codespace not found.');
      }
      throw new CodespacesApiError('GITHUB_API_ERROR', 403, safeMsg);
    }
    if (res.status === 429) {
      throw new CodespacesApiError('RATE_LIMITED', 429, safeMsg || 'GitHub API rate limit exceeded.');
    }
    throw new CodespacesApiError('GITHUB_API_ERROR', res.status >= 400 && res.status < 600 ? res.status : 502, safeMsg);
  }

  return json as T;
}

export async function listCodespaces(
  token: string,
  options?: CodespacesApiOptions & { repoFullName?: string },
): Promise<CodespaceSummary[]> {
  if (options?.repoFullName !== undefined && options.repoFullName !== '' && !isValidRepoFullName(options.repoFullName)) {
    throw new CodespacesApiError('INVALID_INPUT', 400, 'Invalid repository filter. Expected owner/repo.');
  }

  const data = await codespacesFetch<{ codespaces?: unknown }>(
    token,
    '/user/codespaces?per_page=100',
    { method: 'GET' },
    options,
  );
  const rawList = Array.isArray(data?.codespaces) ? (data.codespaces as RawGitHubCodespace[]) : [];
  const mapped: CodespaceSummary[] = [];
  const targetRepo = options?.repoFullName ? options.repoFullName.toLowerCase() : null;

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const summary = mapCodespaceSummary(item);
    if (!summary) continue;
    if (targetRepo && summary.repositoryFullName?.toLowerCase() !== targetRepo) continue;
    mapped.push(summary);
  }
  return mapped;
}

export async function getCodespace(
  token: string,
  codespaceName: string,
  options?: CodespacesApiOptions,
): Promise<CodespaceSummary> {
  if (!isValidCodespaceName(codespaceName)) {
    throw new CodespacesApiError('INVALID_INPUT', 400, 'Invalid Codespace name.');
  }
  const data = await codespacesFetch<RawGitHubCodespace>(
    token,
    `/user/codespaces/${encodeURIComponent(codespaceName)}`,
    { method: 'GET' },
    options,
  );
  const summary = data && typeof data === 'object' ? mapCodespaceSummary(data) : null;
  if (!summary) {
    throw new CodespacesApiError('GITHUB_API_ERROR', 502, 'GitHub returned an unexpected Codespace response.');
  }
  return summary;
}

export async function startCodespace(
  token: string,
  codespaceName: string,
  options?: CodespacesApiOptions,
): Promise<CodespaceSummary> {
  if (!isValidCodespaceName(codespaceName)) {
    throw new CodespacesApiError('INVALID_INPUT', 400, 'Invalid Codespace name.');
  }
  const data = await codespacesFetch<RawGitHubCodespace>(
    token,
    `/user/codespaces/${encodeURIComponent(codespaceName)}/start`,
    { method: 'POST' },
    options,
  );
  const summary = data && typeof data === 'object' ? mapCodespaceSummary(data) : null;
  if (!summary) {
    throw new CodespacesApiError('GITHUB_API_ERROR', 502, 'GitHub returned an unexpected Codespace start response.');
  }
  return summary;
}

export async function stopCodespace(
  token: string,
  codespaceName: string,
  options?: CodespacesApiOptions,
): Promise<CodespaceSummary> {
  if (!isValidCodespaceName(codespaceName)) {
    throw new CodespacesApiError('INVALID_INPUT', 400, 'Invalid Codespace name.');
  }
  const data = await codespacesFetch<RawGitHubCodespace>(
    token,
    `/user/codespaces/${encodeURIComponent(codespaceName)}/stop`,
    { method: 'POST' },
    options,
  );
  const summary = data && typeof data === 'object' ? mapCodespaceSummary(data) : null;
  if (!summary) {
    throw new CodespacesApiError('GITHUB_API_ERROR', 502, 'GitHub returned an unexpected Codespace stop response.');
  }
  return summary;
}
