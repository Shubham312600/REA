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
}

export class CodespaceWorkerError extends Error {
  readonly code: WorkerClientErrorCode;
  readonly status: number;

  constructor(code: WorkerClientErrorCode, status: number, message: string) {
    super(redactPotentialSecrets(message).slice(0, 320));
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
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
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
    throw new CodespaceWorkerError(
      'WORKER_ERROR',
      res.status >= 400 && res.status < 600 ? res.status : 502,
      typeof json.message === 'string' ? json.message : `Worker stage "${req.stage}" failed (HTTP ${res.status}).`,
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
