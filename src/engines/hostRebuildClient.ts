import { sanitizeRuntimeDetail } from '../core/logger';
import {
  validateSigningProfileHygiene,
  type RebuildArtifactMetadata,
  type RebuildRequest,
  type RebuildStage,
  type RebuildToolchainAdapter,
} from './rebuildPipelineEngine';

export const DEFAULT_HOST_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MiB metadata/edit envelope

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export interface HostRebuildConfig {
  /** Must be explicitly enabled by the user; defaults to false (fail-closed). */
  enabled: boolean;
  /** HTTPS endpoint, or HTTP loopback-only (localhost / 127.0.0.1 / [::1]). */
  endpointUrl: string;
  /** Optional ephemeral bearer token held only in memory (never logged or persisted). */
  bearerToken?: string | null;
  timeoutMs?: number;
  maxPayloadBytes?: number;
}

export type EndpointValidationResult =
  | { ok: true; normalizedBaseUrl: string; isLoopback: boolean }
  | { ok: false; code: string; message: string };

export interface HostRebuildHealthStatus {
  reachable: boolean;
  toolchainVersion: string | null;
  supportedTools: string[];
  error: string | null;
}

function redactMessage(raw: string, bearerToken?: string | null): string {
  let text = raw;
  if (bearerToken && bearerToken.trim().length > 0) {
    text = text.split(bearerToken.trim()).join('[REDACTED_TOKEN]');
  }
  return sanitizeRuntimeDetail(text).text.slice(0, 400);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidArtifactMetadata(value: unknown): value is RebuildArtifactMetadata {
  if (!isRecord(value)) return false;
  return (
    (typeof value.packageName === 'string' || value.packageName === null) &&
    (typeof value.versionCode === 'number' || value.versionCode === null) &&
    (typeof value.versionName === 'string' || value.versionName === null) &&
    typeof value.byteSize === 'number' &&
    Number.isFinite(value.byteSize) &&
    value.byteSize >= 0 &&
    typeof value.sha256Hex === 'string' &&
    /^[a-f0-9]{64}$/i.test(value.sha256Hex) &&
    typeof value.signatureValid === 'boolean' &&
    (typeof value.signingCertSha256 === 'string' || value.signingCertSha256 === null) &&
    typeof value.zipIntegrityOk === 'boolean' &&
    Array.isArray(value.supportedAbiSet) &&
    value.supportedAbiSet.every((x) => typeof x === 'string') &&
    Array.isArray(value.changedPaths) &&
    value.changedPaths.every((x) => typeof x === 'string') &&
    (value.artifactId === undefined || (typeof value.artifactId === 'string' && value.artifactId.trim().length > 0)) &&
    (value.schemesApplied === undefined || (Array.isArray(value.schemesApplied) && value.schemesApplied.every((x) => typeof x === 'string'))) &&
    (value.schemesVerified === undefined || (Array.isArray(value.schemesVerified) && value.schemesVerified.every((x) => typeof x === 'string')))
  );
}

/**
 * Validates a user-configured isolated host rebuild service URL.
 * Allows HTTPS anywhere, or HTTP strictly on loopback addresses for local dev hosts.
 * Rejects embedded credentials, query/fragment parameters, and unsafe schemes.
 */
export function validateHostRebuildEndpoint(rawUrl: string): EndpointValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'ENDPOINT_EMPTY',
      message: 'Host rebuild service endpoint URL is required.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: 'ENDPOINT_INVALID_URL',
      message: 'Host rebuild service endpoint must be a valid URL.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'ENDPOINT_EMBEDDED_CREDENTIALS',
      message: 'Endpoint URL must not contain embedded usernames or passwords.',
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      code: 'ENDPOINT_DISALLOWED_COMPONENTS',
      message: 'Endpoint URL must not contain query parameters or fragments.',
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(hostname);

  if (protocol === 'https:') {
    return {
      ok: true,
      normalizedBaseUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
      isLoopback,
    };
  }

  if (protocol === 'http:' && isLoopback) {
    return {
      ok: true,
      normalizedBaseUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
      isLoopback: true,
    };
  }

  return {
    ok: false,
    code: 'ENDPOINT_INSECURE_PROTOCOL',
    message: 'Host rebuild service must use HTTPS (HTTP is only permitted on localhost or 127.0.0.1 loopback).',
  };
}

function buildHeaders(config: HostRebuildConfig, includeJsonContentType: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const token = config.bearerToken?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function linkAbortController(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Request timed out.'));
  }, Math.max(500, timeoutMs));

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Aborted by caller.'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    controller,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Performs a fail-closed GET /health probe against an optional user-hosted rebuild service.
 * Never throws unhandled exceptions and redacts auth tokens from error messages.
 */
export async function checkHostRebuildHealth(
  config: HostRebuildConfig,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<HostRebuildHealthStatus> {
  if (!config.enabled) {
    return {
      reachable: false,
      toolchainVersion: null,
      supportedTools: [],
      error: 'Host rebuild service is disabled.',
    };
  }

  const endpoint = validateHostRebuildEndpoint(config.endpointUrl);
  if (!endpoint.ok) {
    return {
      reachable: false,
      toolchainVersion: null,
      supportedTools: [],
      error: endpoint.message,
    };
  }

  if (typeof fetchFn !== 'function') {
    return {
      reachable: false,
      toolchainVersion: null,
      supportedTools: [],
      error: 'Network fetch API is unavailable in this runtime.',
    };
  }

  const timeoutMs = config.timeoutMs ?? DEFAULT_HOST_TIMEOUT_MS;
  const abortLink = linkAbortController(timeoutMs);

  try {
    const response = await fetchFn(`${endpoint.normalizedBaseUrl}/health`, {
      method: 'GET',
      headers: buildHeaders(config, false),
      signal: abortLink.controller.signal,
    });

    if (!response.ok) {
      return {
        reachable: false,
        toolchainVersion: null,
        supportedTools: [],
        error: redactMessage(`Health check failed with HTTP ${response.status}.`, config.bearerToken),
      };
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || body.ok !== true) {
      return {
        reachable: false,
        toolchainVersion: null,
        supportedTools: [],
        error: 'Host rebuild service returned an unexpected health response.',
      };
    }

    const toolchainVersion = typeof body.toolchainVersion === 'string' ? body.toolchainVersion.slice(0, 64) : null;
    const supportedTools = Array.isArray(body.tools)
      ? body.tools.filter((t): t is string => typeof t === 'string').slice(0, 20)
      : [];

    return {
      reachable: true,
      toolchainVersion,
      supportedTools,
      error: null,
    };
  } catch (err) {
    const msg = abortLink.didTimeout()
      ? `Health check timed out after ${timeoutMs}ms.`
      : err instanceof Error
        ? err.message
        : 'Unable to reach host rebuild service.';
    return {
      reachable: false,
      toolchainVersion: null,
      supportedTools: [],
      error: redactMessage(msg, config.bearerToken),
    };
  } finally {
    abortLink.cleanup();
  }
}

export type HostRebuildStageDispatchResult =
  | { ok: true; detail: string; output?: RebuildArtifactMetadata }
  | { ok: false; code: string; message: string };

/**
 * Dispatches a single validated stage request to the isolated host rebuild worker.
 * Accepts canonical host stage names (`DECODE_AND_STAGE`, `APPLY_EDITS`, `REBUILD_RESOURCES`,
 * `ASSEMBLE_DEX`, `PACKAGE_APK`, `ZIPALIGN`, `SIGN_APK`, `VERIFY_OUTPUT`) as well as client stage names.
 * Enforces HTTPS/loopback endpoint rules, signing-profile secret hygiene, payload caps,
 * explicit timeouts, artifact reference forwarding, and token redaction.
 */
export async function dispatchHostRebuildStage(
  config: HostRebuildConfig,
  stage: string,
  request: RebuildRequest,
  options?: {
    fetchFn?: typeof fetch;
    signal?: AbortSignal;
    extraFields?: Record<string, unknown>;
  },
): Promise<HostRebuildStageDispatchResult> {
  const endpointCheck = validateHostRebuildEndpoint(config.endpointUrl);
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const signal = options?.signal;
  const timeoutMs = config.timeoutMs ?? DEFAULT_HOST_TIMEOUT_MS;
  const maxPayloadBytes = config.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;

  if (!config.enabled) {
    return {
      ok: false,
      code: 'HOST_SERVICE_DISABLED',
      message: 'Host rebuild service is disabled.',
    };
  }

  if (!endpointCheck.ok) {
    return {
      ok: false,
      code: endpointCheck.code,
      message: endpointCheck.message,
    };
  }

  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      code: 'FETCH_UNAVAILABLE',
      message: 'Network fetch API is unavailable in this runtime.',
    };
  }

  const hygiene = validateSigningProfileHygiene(request.signingProfile);
  if (!hygiene.ok) {
    return {
      ok: false,
      code: hygiene.code,
      message: hygiene.message,
    };
  }

  if (signal?.aborted) {
    return {
      ok: false,
      code: 'ABORTED',
      message: `Stage ${stage} cancelled before dispatch.`,
    };
  }

  const payloadObject: Record<string, unknown> = {
    protocolVersion: '1.0',
    stage,
    projectId: request.projectId,
    sourceApkSha256: request.sourceApkSha256,
    sourcePackageName: request.sourcePackageName,
    sourceSigningCertSha256: request.sourceSigningCertSha256,
    signingProfile: request.signingProfile,
    revisions: request.revisions,
    ...(request.inputArtifactId ? { inputArtifactId: request.inputArtifactId } : {}),
    ...(request.overlayArtifactId ? { overlayArtifactId: request.overlayArtifactId } : {}),
    ...(request.overlayManifestSha256 ? { overlayManifestSha256: request.overlayManifestSha256 } : {}),
    ...(request.registerOutputArtifact === true ? { registerOutputArtifact: true } : {}),
    ...(request.outputApkRelativePath ? { outputApkRelativePath: request.outputApkRelativePath } : {}),
    ...(options?.extraFields ?? {}),
  };

  const payloadJson = JSON.stringify(payloadObject);

  const payloadBytes = new TextEncoder().encode(payloadJson).byteLength;
  if (payloadBytes > maxPayloadBytes) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: `Rebuild stage payload (${payloadBytes} bytes) exceeds configured cap (${maxPayloadBytes} bytes).`,
    };
  }

  const abortLink = linkAbortController(timeoutMs, signal);
  try {
    const response = await fetchFn(`${endpointCheck.normalizedBaseUrl}/v1/rebuild/stage`, {
      method: 'POST',
      headers: buildHeaders(config, true),
      body: payloadJson,
      signal: abortLink.controller.signal,
    });

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (!response.ok) {
      const serverMsg =
        isRecord(body) && typeof body.message === 'string'
          ? body.message
          : `Host rebuild service returned HTTP ${response.status} on ${stage}.`;
      const serverCode =
        isRecord(body) && typeof body.code === 'string'
          ? body.code.slice(0, 64)
          : `HTTP_${response.status}`;
      return {
        ok: false,
        code: serverCode,
        message: redactMessage(serverMsg, config.bearerToken),
      };
    }

    if (!isRecord(body) || body.ok !== true || typeof body.detail !== 'string') {
      return {
        ok: false,
        code: 'INVALID_HOST_RESPONSE',
        message: `Host rebuild service returned a malformed response for ${stage}.`,
      };
    }

    let output: RebuildArtifactMetadata | undefined;
    if (body.output !== undefined) {
      if (isValidArtifactMetadata(body.output)) {
        output = body.output;
      } else if (
        stage === 'APPLY_EDITS' &&
        isRecord(body.output) &&
        typeof body.output.manifestDigestSha256 === 'string' &&
        /^[a-f0-9]{64}$/i.test(body.output.manifestDigestSha256)
      ) {
        const appliedPaths = Array.isArray(body.output.appliedPaths)
          ? body.output.appliedPaths.filter((p): p is string => typeof p === 'string')
          : [];
        const totalBytes =
          typeof body.output.totalBytesWritten === 'number' && Number.isFinite(body.output.totalBytesWritten)
            ? Math.max(0, body.output.totalBytesWritten)
            : 0;
        output = {
          packageName: request.sourcePackageName,
          versionCode: null,
          versionName: null,
          byteSize: totalBytes,
          sha256Hex: body.output.manifestDigestSha256.toLowerCase(),
          signatureValid: false,
          signingCertSha256: null,
          zipIntegrityOk: true,
          supportedAbiSet: [],
          changedPaths: appliedPaths,
        };
      } else {
        return {
          ok: false,
          code: 'INVALID_OUTPUT_METADATA',
          message: `Host rebuild service returned invalid output artifact metadata on ${stage}.`,
        };
      }
    }

    return {
      ok: true,
      detail: redactMessage(body.detail, config.bearerToken),
      output,
    };
  } catch (err) {
    if (signal?.aborted && !abortLink.didTimeout()) {
      return {
        ok: false,
        code: 'ABORTED',
        message: `Stage ${stage} cancelled by user.`,
      };
    }
    const msg = abortLink.didTimeout()
      ? `Stage ${stage} timed out after ${timeoutMs}ms.`
      : err instanceof Error
        ? err.message
        : `Failed to execute ${stage} on host rebuild service.`;
    return {
      ok: false,
      code: abortLink.didTimeout() ? 'HOST_TIMEOUT' : 'HOST_REQUEST_FAILED',
      message: redactMessage(msg, config.bearerToken),
    };
  } finally {
    abortLink.cleanup();
  }
}

/**
 * Creates a fail-closed RebuildToolchainAdapter backed by an optional isolated host service.
 * Enforces HTTPS/loopback endpoint rules, signing-profile secret hygiene, payload caps,
 * explicit timeouts, and token redaction. Never silently falls back to a mock success.
 */
export function createHostRebuildAdapter(
  config: HostRebuildConfig,
  fetchFn: typeof fetch = globalThis.fetch,
): RebuildToolchainAdapter {
  const endpointCheck = validateHostRebuildEndpoint(config.endpointUrl);
  const configured = Boolean(config.enabled && endpointCheck.ok && typeof fetchFn === 'function');

  return {
    id: 'isolated_host_rebuild',
    label: endpointCheck.ok
      ? `Isolated Host Rebuild Service (${endpointCheck.isLoopback ? 'Loopback' : 'HTTPS'})`
      : 'Isolated Host Rebuild Service (Not Configured)',
    version: '1.0.0',
    executionTarget: 'ISOLATED_WORKER',
    isAvailable: () => configured,
    async runStage(
      stage: Exclude<RebuildStage, 'VALIDATE_PROJECT' | 'VALIDATE_EDITS' | 'COMPARE_AND_REPORT'>,
      request: RebuildRequest,
      signal?: AbortSignal,
    ) {
      return dispatchHostRebuildStage(config, stage, request, { fetchFn, signal });
    },
  };
}

export type DownloadedArtifactVerification =
  | { ok: true; actualSha256Hex: string; actualByteSize: number }
  | {
      ok: false;
      code: 'EMPTY_ARTIFACT' | 'INVALID_EXPECTED_HASH' | 'SIZE_MISMATCH' | 'SHA256_MISMATCH';
      message: string;
      actualSha256Hex?: string;
      actualByteSize: number;
    };

/**
 * Independently verifies downloaded rebuilt APK bytes against the expected
 * SHA-256 digest and byte size reported by the host rebuild service before
 * finalizing locally. Rejects tampered, truncated, or empty outputs.
 */
export async function verifyDownloadedRebuildArtifact(
  bytes: Uint8Array,
  expected: Pick<RebuildArtifactMetadata, 'sha256Hex' | 'byteSize'>,
): Promise<DownloadedArtifactVerification> {
  if (!bytes || bytes.byteLength === 0) {
    return {
      ok: false,
      code: 'EMPTY_ARTIFACT',
      message: 'Downloaded rebuild artifact is empty.',
      actualByteSize: 0,
    };
  }
  const expectedHash = String(expected.sha256Hex ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
    return {
      ok: false,
      code: 'INVALID_EXPECTED_HASH',
      message: 'Expected SHA-256 digest from rebuild host is missing or malformed.',
      actualByteSize: bytes.byteLength,
    };
  }
  if (bytes.byteLength !== expected.byteSize) {
    return {
      ok: false,
      code: 'SIZE_MISMATCH',
      message: `Downloaded artifact size (${bytes.byteLength} bytes) does not match expected size (${expected.byteSize} bytes).`,
      actualByteSize: bytes.byteLength,
    };
  }
  const digestInput =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : bytes.slice().buffer;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', digestInput);
  const actualSha256Hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  if (actualSha256Hex !== expectedHash) {
    return {
      ok: false,
      code: 'SHA256_MISMATCH',
      message: 'Downloaded artifact SHA-256 does not match the expected rebuild digest (possible tampering or corruption).',
      actualSha256Hex,
      actualByteSize: bytes.byteLength,
    };
  }

  return {
    ok: true,
    actualSha256Hex,
    actualByteSize: bytes.byteLength,
  };
}

