/**
 * Production Dispatch & Authenticated Callback Adapter for the Shared APK Rebuild Service.
 *
 * - Bridges `createSharedApkRebuildService()` to the isolated Codespaces/host rebuild
 *   worker HTTP API (`/v1/rebuild/jobs`, `/v1/rebuild/jobs/:id/cancel`, `/retry`).
 * - Signs every outbound worker call with constant-time Bearer auth + scoped
 *   HMAC-SHA256 `X-REA-Tenant-Assertion` (never sends secrets or keystore bytes).
 * - Fails closed when `REA_REBUILD_WORKER_URL` or `REA_REBUILD_BEARER_TOKEN` is unset:
 *   jobs remain safely `QUEUED` with `dispatchOutboxStatus: 'pending'` (never fakes `RUNNING`).
 * - Authenticates inbound worker callback events (`POST /api/rebuild-jobs/:buildId/events`)
 *   using a dedicated constant-time callback token (never browser session cookies).
 */

import { timingSafeEqual } from 'node:crypto';
import { validateWorkerBaseUrl } from '../codespaceWorkerClient.ts';
import {
  TENANT_ASSERTION_HEADER,
  signTenantAssertion,
} from '../rebuild/tenantAssertion.ts';
import type {
  SharedApkRebuildRecord,
  SharedRebuildStatus,
} from './sharedApkRebuildService.ts';

export interface RebuildDispatcherConfig {
  workerBaseUrl?: string;
  bearerToken?: string;
  tenantSigningSecret?: string;
  /** Dedicated token for inbound worker callbacks; falls back to bearerToken if unset. */
  callbackToken?: string;
  /** Public base URL of this API server so the worker can post lifecycle callbacks. */
  callbackBaseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface DispatchSubmitResult {
  dispatched: boolean;
  workerJobId: string | null;
  reason?: string;
}

export interface IncomingWorkerEventPayload {
  eventId: string;
  sequence: number;
  workerJobId: string;
  attemptNumber?: number;
  status?: SharedRebuildStatus;
  stage?: string;
  checkpointStatus?: 'ok' | 'failed' | 'skipped';
  outputSha256Hex?: string | null;
  detail?: string;
  errorCode?: string | null;
  errorMessage?: string | null;
  heartbeat?: boolean;
  outputArtifact?: {
    artifactId: string;
    fileName: string;
    sha256Hex: string;
    byteSize: number;
    signerCertSha256: string;
    schemesVerified: string[];
    zipAligned: boolean;
    aligned16Kb: boolean | null;
  };
}

function mapBuildRecordToWorkerOperations(record: SharedApkRebuildRecord): string[] {
  const ops = new Set<string>(['REPACKAGE']);
  if (record.hasResourceEdits) ops.add('RESOURCE_EDIT');
  if (record.hasManifestEdits) ops.add('MANIFEST_EDIT');
  if (record.hasSmaliEdits) ops.add('SMALI_DEX_EDIT');
  if (record.signingProfileId) ops.add('RESIGN');
  if (record.targetFormat === 'split_apks') ops.add('SPLIT_PROCESSING');
  return [...ops];
}

export function verifyWorkerCallbackAuth(
  authHeader: string | undefined,
  expectedToken: string | undefined,
): boolean {
  const secret = expectedToken?.trim() ?? '';
  if (!secret || !authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export function createRebuildDispatcher(config: RebuildDispatcherConfig = {}) {
  const fetchFn = config.fetchImpl ?? fetch;
  const timeoutMs = Math.max(2_000, config.timeoutMs ?? 20_000);
  const rawUrl = config.workerBaseUrl?.trim() ?? '';
  const bearerToken = config.bearerToken?.trim() ?? '';
  const tenantSecret = config.tenantSigningSecret?.trim() || undefined;
  const callbackToken = config.callbackToken?.trim() || bearerToken;

  let validatedBaseUrl: string | null = null;
  if (rawUrl && bearerToken) {
    try {
      validatedBaseUrl = validateWorkerBaseUrl(rawUrl);
    } catch {
      validatedBaseUrl = null;
    }
  }

  function isConfigured(): boolean {
    return Boolean(validatedBaseUrl && bearerToken);
  }

  function buildHeaders(params: {
    tenantId: string;
    projectId?: string;
    buildId?: string;
    extra?: Record<string, string>;
  }): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${bearerToken}`,
      ...(params.extra ?? {}),
    };
    if (tenantSecret) {
      headers[TENANT_ASSERTION_HEADER] = signTenantAssertion({
        secret: tenantSecret,
        tenantId: params.tenantId,
        ...(params.projectId ? { projectId: params.projectId } : {}),
        ...(params.buildId ? { buildId: params.buildId } : {}),
      });
    }
    return headers;
  }

  async function submitToWorker(record: SharedApkRebuildRecord): Promise<DispatchSubmitResult> {
    if (!validatedBaseUrl || !bearerToken) {
      return {
        dispatched: false,
        workerJobId: null,
        reason: 'DISPATCH_DEFERRED_WORKER_UNCONFIGURED',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = buildHeaders({
        tenantId: record.ownerId,
        projectId: record.projectId,
        buildId: record.buildId,
        extra: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': record.idempotencyKey,
          'X-Correlation-Id': record.correlationId ?? record.buildId,
        },
      });
      const operations = mapBuildRecordToWorkerOperations(record);
      const callbackBase = config.callbackBaseUrl?.trim().replace(/\/+$/, '') ?? '';
      const callbackUrl = callbackBase
        ? `${callbackBase}/api/rebuild-jobs/${encodeURIComponent(record.buildId)}/events`
        : undefined;
      const transformations = Array.isArray(record.transformations) ? record.transformations : [];
      const body: Record<string, unknown> = {
        projectId: record.projectId,
        sourceApkSha256: record.sourceApkSha256,
        operations,
        transformations,
        signingProfileId: record.signingProfileId ?? 'unsigned',
        idempotencyKey: record.idempotencyKey,
        correlationId: record.correlationId ?? record.buildId,
        externalBuildId: record.buildId,
        maxRetries: record.maxRetries,
        ...(record.overlayArtifactId ? { overlayArtifactId: record.overlayArtifactId } : {}),
        ...(record.overlayManifestSha256 ? { overlayManifestSha256: record.overlayManifestSha256 } : {}),
        ...(Array.isArray(record.edits) && record.edits.length > 0 ? { edits: record.edits } : {}),
        ...(record.allowUnsignedOutput === true ? { allowUnsignedOutput: true } : {}),
        ...(Array.isArray(record.splitEntries) && record.splitEntries.length > 0
          ? { splitEntries: record.splitEntries }
          : {}),
        ...(record.smaliDirRelativePath ? { smaliDirRelativePath: record.smaliDirRelativePath } : {}),
        ...(callbackUrl ? { callbackUrl } : {}),
      };
      const res = await fetchFn(`${validatedBaseUrl}/v1/rebuild/jobs`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          dispatched: false,
          workerJobId: null,
          reason: `WORKER_SUBMIT_HTTP_${res.status}`,
        };
      }
      const data = (await res.json()) as { ok?: boolean; job?: { jobId?: string } };
      const workerJobId = typeof data?.job?.jobId === 'string' ? data.job.jobId.trim() : '';
      if (!workerJobId) {
        return {
          dispatched: false,
          workerJobId: null,
          reason: 'WORKER_RESPONSE_MISSING_JOB_ID',
        };
      }
      return { dispatched: true, workerJobId };
    } catch (err) {
      const msg = err instanceof Error ? err.name : 'FETCH_ERROR';
      return {
        dispatched: false,
        workerJobId: null,
        reason: `WORKER_UNREACHABLE_${msg}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function cancelOnWorker(
    workerJobId: string,
    ownerId: string,
    projectId?: string,
    buildId?: string,
  ): Promise<{ ok: boolean; status?: number }> {
    if (!validatedBaseUrl || !bearerToken || !workerJobId.trim()) {
      return { ok: false };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = buildHeaders({
        tenantId: ownerId,
        projectId,
        buildId,
      });
      const res = await fetchFn(
        `${validatedBaseUrl}/v1/rebuild/jobs/${encodeURIComponent(workerJobId)}/cancel`,
        { method: 'POST', headers, signal: controller.signal },
      );
      return { ok: res.ok, status: res.status };
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async function retryOnWorker(
    workerJobId: string,
    ownerId: string,
    projectId?: string,
    buildId?: string,
  ): Promise<{ ok: boolean; status?: number }> {
    if (!validatedBaseUrl || !bearerToken || !workerJobId.trim()) {
      return { ok: false };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = buildHeaders({
        tenantId: ownerId,
        projectId,
        buildId,
      });
      const res = await fetchFn(
        `${validatedBaseUrl}/v1/rebuild/jobs/${encodeURIComponent(workerJobId)}/retry`,
        { method: 'POST', headers, signal: controller.signal },
      );
      return { ok: res.ok, status: res.status };
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }

  function verifyCallbackHeader(authHeader: string | undefined): boolean {
    return verifyWorkerCallbackAuth(authHeader, callbackToken);
  }

  return {
    isConfigured,
    getCallbackBaseUrl: () => config.callbackBaseUrl?.trim() || null,
    submitToWorker,
    cancelOnWorker,
    retryOnWorker,
    verifyCallbackHeader,
  };
}
