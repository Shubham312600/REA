import { resolveAiApiUrl } from '../ai/reaAgentClient';
import { redactPotentialSecrets } from '../ai/reaAgentTools';
import { getStoredNativeSessionToken } from './githubClient';

export interface CodespaceSummary {
  name: string;
  displayName: string;
  state: string;
  repositoryFullName: string | null;
  machineDisplayName: string | null;
  webUrl: string | null;
  lastUsedAt: string | null;
}

export type CodespacesAuthSource = 'github_oauth' | 'git_session' | 'server_env';

export interface CodespacesApiResult<T> {
  ok: true;
  data: T;
  authSource: CodespacesAuthSource;
  note?: string;
}

export interface CodespacesApiFailure {
  ok: false;
  code: string;
  message: string;
  status: number;
}

const HEX64_RE = /^[a-f0-9]{64}$/;
const CODESPACE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{2,100}$/;
const REPO_FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}$/;

export type CodespaceAuthTokenProvider = () => Promise<string | null> | string | null;

function hasAuthorizationHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
}

function buildHeaders(
  extra?: Record<string, string>,
  authToken?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (hasAuthorizationHeader(headers)) {
    return headers;
  }
  const explicit = typeof authToken === 'string' ? authToken.trim() : '';
  if (explicit) {
    headers['Authorization'] = `Bearer ${explicit}`;
    return headers;
  }
  const token = getStoredNativeSessionToken();
  if (token && HEX64_RE.test(token)) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export async function resolveCodespaceAuthToken(
  getAuthToken?: CodespaceAuthTokenProvider,
): Promise<string | null> {
  if (!getAuthToken) return null;
  try {
    const raw = await getAuthToken();
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

export async function resolveCodespaceAuthHeaders(
  extra?: Record<string, string>,
  getAuthToken?: CodespaceAuthTokenProvider,
): Promise<Record<string, string>> {
  const dynamicToken = await resolveCodespaceAuthToken(getAuthToken);
  return buildHeaders(extra, dynamicToken);
}

export const DEFAULT_CODESPACE_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_CODESPACE_CHUNK_TIMEOUT_MS = 120_000;

export function classifyCodespacesFetchError(
  err: unknown,
  opts?: { timedOut?: boolean; externalAborted?: boolean },
): CodespacesApiFailure {
  if (opts?.externalAborted) {
    return {
      ok: false,
      code: 'ABORTED',
      message: 'Codespaces request was cancelled.',
      status: 0,
    };
  }
  if (opts?.timedOut) {
    return {
      ok: false,
      code: 'REQUEST_TIMEOUT',
      message: 'Codespaces request timed out before the backend responded.',
      status: 0,
    };
  }
  const errName = err instanceof Error ? err.name : '';
  const rawMsg = err instanceof Error ? err.message : '';
  if (errName === 'AbortError') {
    return {
      ok: false,
      code: 'ABORTED',
      message: rawMsg || 'Codespaces request was cancelled.',
      status: 0,
    };
  }
  if (errName === 'TimeoutError') {
    return {
      ok: false,
      code: 'REQUEST_TIMEOUT',
      message: rawMsg || 'Codespaces request timed out.',
      status: 0,
    };
  }
  const lower = rawMsg.toLowerCase();
  const detail =
    lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')
      ? 'Network or CORS error reaching REA backend (verify backend URL, REA_ALLOWED_ORIGINS, and server availability).'
      : rawMsg || 'Unable to reach REA backend.';
  return {
    ok: false,
    code: 'NETWORK_ERROR',
    message: redactPotentialSecrets(detail),
    status: 0,
  };
}

function createLinkedAbortSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1_000, timeoutMs));
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

async function callCodespacesApi<T>(
  path: string,
  init: RequestInit,
  extract: (json: Record<string, unknown>) => T,
  authToken?: string | null,
  timeoutMs: number = DEFAULT_CODESPACE_REQUEST_TIMEOUT_MS,
): Promise<CodespacesApiResult<T> | CodespacesApiFailure> {
  const url = resolveAiApiUrl(path);
  const externalSignal = init.signal ?? undefined;
  const linked = createLinkedAbortSignal(timeoutMs, externalSignal);
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: 'include',
      headers: buildHeaders(init.headers as Record<string, string> | undefined, authToken),
      signal: linked.signal,
    });
  } catch (err) {
    return classifyCodespacesFetchError(err, {
      timedOut: linked.didTimeout(),
      externalAborted: Boolean(externalSignal?.aborted),
    });
  } finally {
    linked.cleanup();
  }

  let json: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === 'object') {
      json = parsed as Record<string, unknown>;
    }
  } catch {
    json = {};
  }

  if (!res.ok || json.ok === false) {
    return {
      ok: false,
      code: typeof json.code === 'string' ? json.code : `HTTP_${res.status}`,
      message:
        typeof json.message === 'string'
          ? redactPotentialSecrets(json.message)
          : `Codespaces request failed (HTTP ${res.status}).`,
      status: res.status,
    };
  }

  const authSource =
    json.authSource === 'github_oauth' || json.authSource === 'git_session' || json.authSource === 'server_env'
      ? json.authSource
      : 'github_oauth';

  return {
    ok: true,
    data: extract(json),
    authSource,
    note: typeof json.note === 'string' ? json.note : undefined,
  };
}

export async function listCodespacesClient(
  repoFullName?: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<CodespaceSummary[]> | CodespacesApiFailure> {
  const trimmed = (repoFullName ?? '').trim();
  if (trimmed && !REPO_FULL_NAME_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Invalid repository filter. Expected owner/repo.',
      status: 400,
    };
  }
  const qs = trimmed ? `?repo=${encodeURIComponent(trimmed)}` : '';
  return callCodespacesApi(
    `/api/github/codespaces${qs}`,
    { method: 'GET' },
    (json) => (Array.isArray(json.codespaces) ? (json.codespaces as CodespaceSummary[]) : []),
    authToken,
  );
}

export async function getCodespaceStatusClient(
  codespaceName: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<CodespaceSummary> | CodespacesApiFailure> {
  const trimmed = codespaceName.trim();
  if (!CODESPACE_NAME_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Invalid Codespace name.',
      status: 400,
    };
  }
  return callCodespacesApi(
    `/api/github/codespaces/${encodeURIComponent(trimmed)}`,
    { method: 'GET' },
    (json) => json.codespace as CodespaceSummary,
    authToken,
  );
}

export async function startCodespaceClient(
  codespaceName: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<CodespaceSummary> | CodespacesApiFailure> {
  const trimmed = codespaceName.trim();
  if (!CODESPACE_NAME_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Invalid Codespace name.',
      status: 400,
    };
  }
  return callCodespacesApi(
    `/api/github/codespaces/${encodeURIComponent(trimmed)}/start`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    (json) => json.codespace as CodespaceSummary,
    authToken,
  );
}

export async function stopCodespaceClient(
  codespaceName: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<CodespaceSummary> | CodespacesApiFailure> {
  const trimmed = codespaceName.trim();
  if (!CODESPACE_NAME_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Invalid Codespace name.',
      status: 400,
    };
  }
  return callCodespacesApi(
    `/api/github/codespaces/${encodeURIComponent(trimmed)}/stop`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    (json) => json.codespace as CodespaceSummary,
    authToken,
  );
}

export interface CodespaceWorkerHealthSummary {
  ok: boolean;
  deployed: boolean;
  toolchainVersion: string;
  tools: string[];
  operations: string[];
  artifactTransferEnabled: boolean;
  signingProfilesConfigured: boolean;
  apktoolUsesSystemAapt?: boolean;
  workerRevision?: string | null;
}

export interface CodespaceWorkerStageResult {
  stage: string;
  detail: string;
  output?: Record<string, unknown>;
}

const ALLOWED_WORKER_STAGES = new Set([
  'DECODE_AND_STAGE',
  'APPLY_EDITS',
  'REBUILD_RESOURCES',
  'ASSEMBLE_DEX',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
]);

export interface CodespaceWorkerQuietStatus {
  configured: boolean;
  online: boolean;
  deployed: boolean;
  tools: string[];
}

export async function getCodespaceWorkerStatusClient(
  authToken?: string | null,
): Promise<CodespaceWorkerQuietStatus> {
  const res = await callCodespacesApi(
    '/api/github/codespaces/worker/status',
    { method: 'GET' },
    (json) => ({
      configured: Boolean(json.configured),
      online: Boolean(json.online),
      deployed: Boolean(json.deployed),
      tools: Array.isArray(json.tools)
        ? json.tools.filter((t): t is string => typeof t === 'string').slice(0, 32)
        : [],
    }),
    authToken,
  );
  if (!res.ok) {
    return { configured: false, online: false, deployed: false, tools: [] };
  }
  return res.data;
}

export async function getCodespaceWorkerHealthClient(
  authToken?: string | null,
): Promise<CodespacesApiResult<CodespaceWorkerHealthSummary> | CodespacesApiFailure> {
  return callCodespacesApi(
    '/api/github/codespaces/worker/health',
    { method: 'GET' },
    (json) => json.health as CodespaceWorkerHealthSummary,
    authToken,
  );
}

export async function runCodespaceWorkerStageClient(params: {
  stage: string;
  projectId: string;
  sourceApkSha256: string;
  options?: Record<string, unknown>;
  authToken?: string | null;
  signal?: AbortSignal;
}): Promise<CodespacesApiResult<CodespaceWorkerStageResult> | CodespacesApiFailure> {
  const stage = params.stage.trim().toUpperCase();
  if (!ALLOWED_WORKER_STAGES.has(stage)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Unsupported rebuild stage. Only allowlisted Android rebuild stages are permitted.',
      status: 400,
    };
  }
  return callCodespacesApi(
    '/api/github/codespaces/worker/stage',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage,
        projectId: params.projectId.trim(),
        sourceApkSha256: params.sourceApkSha256.trim(),
        options: params.options ?? {},
      }),
      signal: params.signal,
    },
    (json) => ({
      stage: typeof json.stage === 'string' ? json.stage : stage,
      detail: typeof json.detail === 'string' ? json.detail : `Stage ${stage} completed.`,
      output:
        json.output && typeof json.output === 'object' && !Array.isArray(json.output)
          ? (json.output as Record<string, unknown>)
          : undefined,
    }),
    params.authToken,
  );
}

export interface CodespaceUploadSession {
  uploadId: string;
  projectId: string;
  fileName: string;
  totalBytes: number;
  chunkSizeBytes: number;
  expectedChunkCount: number;
  expectedSha256: string;
  receivedChunkIndices: number[];
  bytesReceived: number;
  expiresAtEpochMs: number;
  finalized: boolean;
}

export interface CodespaceStoredArtifact {
  artifactId: string;
  projectId: string;
  fileName: string;
  relativePath: string;
  byteSize: number;
  sha256Hex: string;
  contentType: string;
  createdAtEpochMs: number;
  expiresAtEpochMs: number;
}

const TRANSFER_ID_CLIENT_RE = /^[A-Za-z0-9_-]{4,80}$/;

export function buildCodespaceAuthHeaders(
  extra?: Record<string, string>,
  authToken?: string | null,
): Record<string, string> {
  return buildHeaders(extra, authToken);
}

export function getCodespaceArtifactDownloadUrl(artifactId: string): string {
  return resolveAiApiUrl(`/api/github/codespaces/worker/artifacts/${encodeURIComponent(artifactId.trim())}/download`);
}

export async function initCodespaceUploadClient(params: {
  projectId: string;
  fileName: string;
  totalBytes: number;
  expectedSha256: string;
  chunkSizeBytes?: number;
  ttlMs?: number;
  signal?: AbortSignal;
  authToken?: string | null;
}): Promise<CodespacesApiResult<CodespaceUploadSession> | CodespacesApiFailure> {
  const { authToken, signal, ...bodyParams } = params;
  return callCodespacesApi(
    '/api/github/codespaces/worker/uploads',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyParams),
      signal,
    },
    (json) => json.upload as CodespaceUploadSession,
    authToken,
    DEFAULT_CODESPACE_REQUEST_TIMEOUT_MS,
  );
}

export async function uploadCodespaceChunkClient(params: {
  uploadId: string;
  chunkIndex: number;
  data: Uint8Array;
  chunkSha256: string;
  signal?: AbortSignal;
  authToken?: string | null;
}): Promise<CodespacesApiResult<CodespaceUploadSession> | CodespacesApiFailure> {
  const uploadId = params.uploadId.trim();
  if (!TRANSFER_ID_CLIENT_RE.test(uploadId)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid uploadId.', status: 400 };
  }
  const bodyCopy = new Uint8Array(params.data.byteLength);
  bodyCopy.set(params.data);
  return callCodespacesApi(
    `/api/github/codespaces/worker/uploads/${encodeURIComponent(uploadId)}/chunks/${params.chunkIndex}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Chunk-Sha256': params.chunkSha256,
      },
      body: bodyCopy,
      signal: params.signal,
    },
    (json) => json.upload as CodespaceUploadSession,
    params.authToken,
    DEFAULT_CODESPACE_CHUNK_TIMEOUT_MS,
  );
}

export async function finalizeCodespaceUploadClient(
  uploadId: string,
  authToken?: string | null,
  signal?: AbortSignal,
): Promise<CodespacesApiResult<CodespaceStoredArtifact> | CodespacesApiFailure> {
  const cleanId = uploadId.trim();
  if (!TRANSFER_ID_CLIENT_RE.test(cleanId)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid uploadId.', status: 400 };
  }
  return callCodespacesApi(
    `/api/github/codespaces/worker/uploads/${encodeURIComponent(cleanId)}/finalize`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal },
    (json) => json.artifact as CodespaceStoredArtifact,
    authToken,
    DEFAULT_CODESPACE_CHUNK_TIMEOUT_MS,
  );
}

export async function abortCodespaceUploadClient(
  uploadId: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<{ aborted: boolean; uploadId: string }> | CodespacesApiFailure> {
  const cleanId = uploadId.trim();
  if (!TRANSFER_ID_CLIENT_RE.test(cleanId)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid uploadId.', status: 400 };
  }
  return callCodespacesApi(
    `/api/github/codespaces/worker/uploads/${encodeURIComponent(cleanId)}`,
    { method: 'DELETE' },
    (json) => ({
      aborted: Boolean(json.aborted),
      uploadId: typeof json.uploadId === 'string' ? json.uploadId : cleanId,
    }),
    authToken,
    15_000,
  );
}

export async function getCodespaceArtifactMetaClient(
  artifactId: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<CodespaceStoredArtifact> | CodespacesApiFailure> {
  const cleanId = artifactId.trim();
  if (!TRANSFER_ID_CLIENT_RE.test(cleanId)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid artifactId.', status: 400 };
  }
  return callCodespacesApi(
    `/api/github/codespaces/worker/artifacts/${encodeURIComponent(cleanId)}`,
    { method: 'GET' },
    (json) => json.artifact as CodespaceStoredArtifact,
    authToken,
  );
}

export async function deleteCodespaceArtifactClient(
  artifactId: string,
  authToken?: string | null,
): Promise<CodespacesApiResult<{ deleted: boolean; artifactId: string }> | CodespacesApiFailure> {
  const cleanId = artifactId.trim();
  if (!TRANSFER_ID_CLIENT_RE.test(cleanId)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Invalid artifactId.', status: 400 };
  }
  return callCodespacesApi(
    `/api/github/codespaces/worker/artifacts/${encodeURIComponent(cleanId)}`,
    { method: 'DELETE' },
    (json) => ({
      deleted: Boolean(json.deleted),
      artifactId: typeof json.artifactId === 'string' ? json.artifactId : cleanId,
    }),
    authToken,
  );
}

