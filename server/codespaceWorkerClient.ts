import { redactPotentialSecrets } from '../src/features/ai/reaAgentTools.ts';

export const ALLOWED_WORKER_STAGES = [
  'DECODE_AND_STAGE',
  'APPLY_EDITS',
  'REBUILD_RESOURCES',
  'ASSEMBLE_DEX',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
] as const;

export type AllowedWorkerStage = (typeof ALLOWED_WORKER_STAGES)[number];

const ALLOWED_STAGE_SET = new Set<string>(ALLOWED_WORKER_STAGES);
const SHA256_RE = /^[a-f0-9]{64}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const DEFAULT_WORKER_TIMEOUT_MS = 30_000;

const FORBIDDEN_STAGE_KEYS = new Set([
  'password',
  'storePassword',
  'keyPassword',
  'privateKey',
  'privateKeyPem',
  'keystore',
  'keystoreBytes',
  'keystoreBase64',
  'secret',
  'shell',
  'command',
  'cmd',
  'exec',
  'args',
]);

export type WorkerClientErrorCode =
  | 'NOT_CONFIGURED'
  | 'INVALID_URL'
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED'
  | 'WORKER_UNREACHABLE'
  | 'WORKER_ERROR';

export interface WorkerHealthSummary {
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

export interface WorkerStageRequest {
  stage: AllowedWorkerStage;
  projectId: string;
  sourceApkSha256: string;
  options?: Record<string, unknown>;
}

export interface WorkerStageResult {
  ok: true;
  stage: AllowedWorkerStage;
  detail: string;
  output?: Record<string, unknown>;
}

export interface WorkerClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Optional server-signed HMAC-SHA256 tenant assertion forwarded as X-REA-Tenant-Assertion. */
  tenantAssertion?: string;
}

function buildWorkerAuthHeaders(
  token: string,
  extra?: Record<string, string>,
  tenantAssertion?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(extra ?? {}),
    Authorization: `Bearer ${token}`,
  };
  const assertion = tenantAssertion?.trim();
  if (assertion) {
    headers['X-REA-Tenant-Assertion'] = assertion;
  }
  return headers;
}

export class CodespaceWorkerError extends Error {
  readonly code: WorkerClientErrorCode;
  readonly status: number;

  constructor(code: WorkerClientErrorCode, status: number, message: string) {
    super(redactPotentialSecrets(message).slice(0, 1200));
    this.name = 'CodespaceWorkerError';
    this.code = code;
    this.status = status;
  }
}

export function isValidWorkerStage(stage: unknown): stage is AllowedWorkerStage {
  return typeof stage === 'string' && ALLOWED_STAGE_SET.has(stage);
}

export function findForbiddenStageKey(value: unknown, depth = 0): string | null {
  if (depth > 6 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenStageKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_STAGE_KEYS.has(key)) return key;
    const hit = findForbiddenStageKey(entry, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

function isBlockedMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === '169.254.169.254' ||
    lower === 'metadata.google.internal' ||
    lower.startsWith('169.254.')
  );
}

export function validateWorkerBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new CodespaceWorkerError(
      'NOT_CONFIGURED',
      503,
      'REA_REBUILD_WORKER_URL is not configured on the backend server.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CodespaceWorkerError('INVALID_URL', 400, 'REA_REBUILD_WORKER_URL is not a valid URL.');
  }
  if (parsed.username || parsed.password) {
    throw new CodespaceWorkerError('INVALID_URL', 400, 'Worker URL must not embed credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw new CodespaceWorkerError('INVALID_URL', 400, 'Worker URL must not include query or fragment parameters.');
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new CodespaceWorkerError('INVALID_URL', 400, 'Blocked metadata host in worker URL.');
  }
  const protocolOk = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
  if (!protocolOk) {
    throw new CodespaceWorkerError(
      'INVALID_URL',
      400,
      'Worker URL must use HTTPS (plain HTTP is allowed only for loopback 127.0.0.1/localhost).',
    );
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

export async function probeCodespaceWorkerHealth(
  workerUrl: string,
  options?: WorkerClientOptions,
): Promise<WorkerHealthSummary> {
  const baseUrl = validateWorkerBaseUrl(workerUrl);
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;

  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/health`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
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

  if (!res.ok) {
    throw new CodespaceWorkerError(
      'WORKER_ERROR',
      res.status >= 400 && res.status < 600 ? res.status : 502,
      typeof json.message === 'string' ? json.message : `Worker /health returned HTTP ${res.status}.`,
    );
  }

  return {
    ok: Boolean(json.ok),
    deployed: Boolean(json.deployed),
    toolchainVersion:
      typeof json.toolchainVersion === 'string' ? redactPotentialSecrets(json.toolchainVersion).slice(0, 160) : 'unknown',
    tools: Array.isArray(json.tools) ? json.tools.filter((t): t is string => typeof t === 'string').slice(0, 32) : [],
    operations: Array.isArray(json.operations)
      ? json.operations.filter((o): o is string => typeof o === 'string').slice(0, 32)
      : [],
    artifactTransferEnabled: Boolean(json.artifactTransferEnabled),
    signingProfilesConfigured: Boolean(json.signingProfilesConfigured),
    apktoolUsesSystemAapt: Boolean(json.apktoolUsesSystemAapt),
    workerRevision:
      typeof json.workerRevision === 'string'
        ? redactPotentialSecrets(json.workerRevision).slice(0, 64)
        : null,
  };
}

export async function runCodespaceWorkerStage(
  workerUrl: string,
  bearerToken: string,
  req: WorkerStageRequest,
  options?: WorkerClientOptions,
): Promise<WorkerStageResult> {
  const baseUrl = validateWorkerBaseUrl(workerUrl);
  const token = bearerToken.trim();
  if (!token) {
    throw new CodespaceWorkerError(
      'NOT_CONFIGURED',
      503,
      'REA_REBUILD_BEARER_TOKEN is not configured on the backend server.',
    );
  }
  if (!isValidWorkerStage(req.stage)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Unsupported rebuild stage.');
  }
  if (!PROJECT_ID_RE.test(req.projectId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid projectId.');
  }
  if (!SHA256_RE.test(req.sourceApkSha256)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'sourceApkSha256 must be a 64-character lowercase hex SHA-256.');
  }

  const stageOptions = req.options && typeof req.options === 'object' && !Array.isArray(req.options) ? req.options : {};
  const forbidden = findForbiddenStageKey(stageOptions);
  if (forbidden) {
    throw new CodespaceWorkerError(
      'INVALID_INPUT',
      400,
      `Forbidden field "${forbidden}" rejected. Arbitrary shell commands and secret fields are not allowed.`,
    );
  }

  const payload = {
    ...stageOptions,
    stage: req.stage,
    projectId: req.projectId,
    sourceApkSha256: req.sourceApkSha256,
  };

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 300_000;

  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/stage`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: buildWorkerAuthHeaders(
        token,
        {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        options?.tenantAssertion,
      ),
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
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

  if (res.status === 401) {
    throw new CodespaceWorkerError(
      'UNAUTHORIZED',
      401,
      'Codespace rebuild worker rejected the server bearer token.',
    );
  }
  if (!res.ok || json.ok === false) {
    const rawWorkerMsg =
      typeof json.message === 'string' ? json.message : `Worker stage "${req.stage}" failed (HTTP ${res.status}).`;
    const isOldNoexecFailure =
      /brut_util_Jar_.*\.tmp|could not exec:/i.test(rawWorkerMsg) &&
      !/--aapt|OUTDATED WORKER CONTAINER/i.test(rawWorkerMsg);
    const enrichedMsg = isOldNoexecFailure
      ? `${rawWorkerMsg} [OUTDATED WORKER CONTAINER: Your Codespace Docker worker is running an old image without --aapt. Run "git pull && bash scripts/start-codespace-worker.sh" inside your Codespace to rebuild and restart it.]`
      : rawWorkerMsg;
    throw new CodespaceWorkerError(
      'WORKER_ERROR',
      res.status >= 400 && res.status < 600 ? res.status : 502,
      enrichedMsg,
    );
  }

  const detail =
    typeof json.detail === 'string' ? redactPotentialSecrets(json.detail).slice(0, 1200) : `Stage ${req.stage} completed.`;
  const output =
    json.output && typeof json.output === 'object' && !Array.isArray(json.output)
      ? (json.output as Record<string, unknown>)
      : undefined;

  return {
    ok: true,
    stage: req.stage,
    detail,
    output,
  };
}

const TRANSFER_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
const SAFE_UPLOAD_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ALLOWED_TRANSFER_EXTENSIONS = new Set([
  '.apk',
  '.apks',
  '.xapk',
  '.zip',
  '.dex',
  '.smali',
  '.xml',
  '.arsc',
  '.json',
]);

export const MAX_PROXY_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_PROXY_ARTIFACT_BYTES = 250 * 1024 * 1024; // 250 MiB

export interface WorkerUploadSession {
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

export interface WorkerStoredArtifact {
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

export function isValidTransferId(id: unknown): id is string {
  return typeof id === 'string' && TRANSFER_ID_RE.test(id);
}

export function isValidUploadFileName(fileName: unknown): fileName is string {
  if (typeof fileName !== 'string' || !SAFE_UPLOAD_FILENAME_RE.test(fileName) || fileName.includes('..')) {
    return false;
  }
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return false;
  return ALLOWED_TRANSFER_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

function assertConfiguredWorker(workerUrl: string, bearerToken: string): { baseUrl: string; token: string } {
  const baseUrl = validateWorkerBaseUrl(workerUrl);
  const token = bearerToken.trim();
  if (!token) {
    throw new CodespaceWorkerError(
      'NOT_CONFIGURED',
      503,
      'REA_REBUILD_BEARER_TOKEN is not configured on the backend server.',
    );
  }
  return { baseUrl, token };
}

async function parseWorkerJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON response body
  }
  return {};
}

function throwForWorkerHttpError(res: Response, json: Record<string, unknown>, fallback: string): never {
  if (res.status === 401) {
    throw new CodespaceWorkerError(
      'UNAUTHORIZED',
      401,
      'Codespace rebuild worker rejected the server bearer token.',
    );
  }
  const nestedError =
    json.error && typeof json.error === 'object' && !Array.isArray(json.error)
      ? (json.error as Record<string, unknown>)
      : null;
  const message =
    typeof json.message === 'string'
      ? json.message
      : typeof nestedError?.message === 'string'
        ? nestedError.message
        : fallback;
  throw new CodespaceWorkerError(
    'WORKER_ERROR',
    res.status >= 400 && res.status < 600 ? res.status : 502,
    message,
  );
}

export async function initCodespaceUpload(
  workerUrl: string,
  bearerToken: string,
  input: {
    projectId: string;
    fileName: string;
    totalBytes: number;
    expectedSha256: string;
    chunkSizeBytes?: number;
    ttlMs?: number;
  },
  options?: WorkerClientOptions,
): Promise<WorkerUploadSession> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!PROJECT_ID_RE.test(input.projectId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid projectId.');
  }
  if (!isValidUploadFileName(input.fileName)) {
    throw new CodespaceWorkerError(
      'INVALID_INPUT',
      400,
      'Invalid fileName. Allowed extensions: .apk, .apks, .xapk, .zip, .dex, .smali, .xml, .arsc, .json.',
    );
  }
  if (!Number.isInteger(input.totalBytes) || input.totalBytes <= 0 || input.totalBytes > MAX_PROXY_ARTIFACT_BYTES) {
    throw new CodespaceWorkerError(
      'INVALID_INPUT',
      400,
      `totalBytes must be between 1 and ${MAX_PROXY_ARTIFACT_BYTES}.`,
    );
  }
  const expectedSha256 = input.expectedSha256.trim().toLowerCase();
  if (!SHA256_RE.test(expectedSha256)) {
    throw new CodespaceWorkerError(
      'INVALID_INPUT',
      400,
      'expectedSha256 must be a 64-character lowercase hex SHA-256.',
    );
  }
  const chunkSizeBytes = input.chunkSizeBytes
    ? Math.max(1024, Math.min(MAX_PROXY_CHUNK_BYTES, Math.floor(input.chunkSizeBytes)))
    : 2 * 1024 * 1024;

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/uploads`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: buildWorkerAuthHeaders(
        token,
        {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        options?.tenantAssertion,
      ),
      body: JSON.stringify({
        projectId: input.projectId,
        fileName: input.fileName,
        totalBytes: input.totalBytes,
        expectedSha256,
        chunkSizeBytes,
        ...(typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
          ? { ttlMs: Math.floor(input.ttlMs) }
          : {}),
      }),
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  const json = await parseWorkerJson(res);
  if (!res.ok || json.ok === false || !json.upload || typeof json.upload !== 'object') {
    throwForWorkerHttpError(res, json, `Worker upload init failed (HTTP ${res.status}).`);
  }
  return json.upload as WorkerUploadSession;
}

export async function uploadCodespaceChunk(
  workerUrl: string,
  bearerToken: string,
  input: {
    uploadId: string;
    chunkIndex: number;
    data: Uint8Array;
    expectedChunkSha256?: string;
  },
  options?: WorkerClientOptions,
): Promise<WorkerUploadSession> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!isValidTransferId(input.uploadId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid uploadId.');
  }
  if (!Number.isInteger(input.chunkIndex) || input.chunkIndex < 0 || input.chunkIndex > 999_999) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid chunkIndex.');
  }
  if (input.data.byteLength === 0 || input.data.byteLength > MAX_PROXY_CHUNK_BYTES) {
    throw new CodespaceWorkerError(
      'INVALID_INPUT',
      400,
      `Chunk payload must be between 1 and ${MAX_PROXY_CHUNK_BYTES} bytes.`,
    );
  }
  const headers = buildWorkerAuthHeaders(
    token,
    {
      Accept: 'application/json',
      'Content-Type': 'application/octet-stream',
    },
    options?.tenantAssertion,
  );
  if (input.expectedChunkSha256) {
    const cleanHash = input.expectedChunkSha256.trim().toLowerCase();
    if (!SHA256_RE.test(cleanHash)) {
      throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid X-Chunk-Sha256 header.');
    }
    headers['X-Chunk-Sha256'] = cleanHash;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 120_000;
  let res: Response;
  try {
    const bodyCopy = new Uint8Array(input.data.byteLength);
    bodyCopy.set(input.data);
    res = await fetchImpl(
      `${baseUrl}/v1/rebuild/uploads/${encodeURIComponent(input.uploadId)}/chunks/${input.chunkIndex}`,
      {
        method: 'PUT',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers,
        body: bodyCopy,
      },
    );
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  const json = await parseWorkerJson(res);
  if (!res.ok || json.ok === false || !json.upload || typeof json.upload !== 'object') {
    throwForWorkerHttpError(res, json, `Worker chunk ${input.chunkIndex} upload failed (HTTP ${res.status}).`);
  }
  return json.upload as WorkerUploadSession;
}

export async function finalizeCodespaceUpload(
  workerUrl: string,
  bearerToken: string,
  uploadId: string,
  options?: WorkerClientOptions,
): Promise<WorkerStoredArtifact> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!isValidTransferId(uploadId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid uploadId.');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 120_000;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/uploads/${encodeURIComponent(uploadId)}/finalize`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: buildWorkerAuthHeaders(
        token,
        { Accept: 'application/json' },
        options?.tenantAssertion,
      ),
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  const json = await parseWorkerJson(res);
  if (!res.ok || json.ok === false || !json.artifact || typeof json.artifact !== 'object') {
    throwForWorkerHttpError(res, json, `Worker upload finalize failed (HTTP ${res.status}).`);
  }
  return json.artifact as WorkerStoredArtifact;
}

export async function abortCodespaceUpload(
  workerUrl: string,
  bearerToken: string,
  uploadId: string,
  options?: WorkerClientOptions,
): Promise<{ aborted: true; uploadId: string }> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!isValidTransferId(uploadId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid uploadId.');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: buildWorkerAuthHeaders(
        token,
        { Accept: 'application/json' },
        options?.tenantAssertion,
      ),
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  const json = await parseWorkerJson(res);
  if (!res.ok || json.ok === false) {
    throwForWorkerHttpError(res, json, `Worker upload abort failed (HTTP ${res.status}).`);
  }
  return { aborted: true, uploadId };
}

export async function getCodespaceArtifactMeta(
  workerUrl: string,
  bearerToken: string,
  artifactId: string,
  options?: WorkerClientOptions,
): Promise<WorkerStoredArtifact> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!isValidTransferId(artifactId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid artifactId.');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/artifacts/${encodeURIComponent(artifactId)}`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: buildWorkerAuthHeaders(
        token,
        { Accept: 'application/json' },
        options?.tenantAssertion,
      ),
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  const json = await parseWorkerJson(res);
  if (!res.ok || json.ok === false || !json.artifact || typeof json.artifact !== 'object') {
    throwForWorkerHttpError(res, json, `Worker artifact metadata lookup failed (HTTP ${res.status}).`);
  }
  return json.artifact as WorkerStoredArtifact;
}

export async function openCodespaceArtifactDownload(
  workerUrl: string,
  bearerToken: string,
  artifactId: string,
  rangeHeader?: string,
  options?: WorkerClientOptions,
): Promise<Response> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!isValidTransferId(artifactId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid artifactId.');
  }
  const headers = buildWorkerAuthHeaders(token, undefined, options?.tenantAssertion);
  if (typeof rangeHeader === 'string' && /^bytes=\d*-\d*$/.test(rangeHeader.trim())) {
    headers['Range'] = rangeHeader.trim();
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 300_000;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/artifacts/${encodeURIComponent(artifactId)}/download`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  if (!res.ok && res.status !== 206) {
    const json = await parseWorkerJson(res);
    throwForWorkerHttpError(res, json, `Worker artifact download failed (HTTP ${res.status}).`);
  }
  return res;
}

export async function deleteCodespaceArtifact(
  workerUrl: string,
  bearerToken: string,
  artifactId: string,
  options?: WorkerClientOptions,
): Promise<{ deleted: true; artifactId: string }> {
  const { baseUrl, token } = assertConfiguredWorker(workerUrl, bearerToken);
  if (!isValidTransferId(artifactId)) {
    throw new CodespaceWorkerError('INVALID_INPUT', 400, 'Invalid artifactId.');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}/v1/rebuild/artifacts/${encodeURIComponent(artifactId)}`, {
      method: 'DELETE',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: buildWorkerAuthHeaders(
        token,
        { Accept: 'application/json' },
        options?.tenantAssertion,
      ),
    });
  } catch (err) {
    throw new CodespaceWorkerError(
      'WORKER_UNREACHABLE',
      502,
      err instanceof Error ? err.message : 'Unable to reach Codespace rebuild worker.',
    );
  }
  const json = await parseWorkerJson(res);
  if (!res.ok || json.ok === false) {
    throwForWorkerHttpError(res, json, `Worker artifact delete failed (HTTP ${res.status}).`);
  }
  return { deleted: true, artifactId };
}

