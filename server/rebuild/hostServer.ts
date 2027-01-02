import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  DEFAULT_MAX_CHUNK_BYTES,
  createHostArtifactStore,
  type HostArtifactStore,
} from './artifactStore';
import {
  REBUILD_OPERATIONS,
  type RebuildJobState,
  type RebuildOperation,
  type RebuildServiceResult,
} from './contracts';
import {
  computeConfinedDirectoryBytes,
  createRebuildJobQueue,
  createUnconfiguredToolchainRunner,
  verifyBearerTokenConstantTime,
} from './jobQueue';
import {
  createRebuildJobRunner,
  type RebuildRunnerLifecycleEvent,
} from './jobRunner';
import {
  createHostStageExecutor,
  parseSigningProfilesFromEnv,
  type ServerSigningProfile,
} from './stageExecutor';
import {
  TENANT_ASSERTION_HEADER,
  verifyTenantAssertion,
} from './tenantAssertion';
import {
  TOOLCHAIN_COMPATIBILITY_MATRIX,
  probeHostAndroidToolchain,
  readToolchainDigests,
  type HostToolchainProbe,
} from './toolchainRunner';

export const DEFAULT_MAX_REQUEST_BYTES = 2 * 1024 * 1024; // 2 MiB metadata envelope
export const DEFAULT_MAX_WORKSPACE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB total workspace quota
export const DEFAULT_MAX_JOB_DISK_BYTES = 512 * 1024 * 1024; // 512 MiB per-upload/job quota

const VALID_STAGE_NAMES = new Set([
  'DECODE_AND_STAGE',
  'APPLY_EDITS',
  'REBUILD_RESOURCES',
  'ASSEMBLE_DEX',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
]);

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

export interface HostRebuildServerConfig {
  /** Required server-side Bearer token. Empty/unset disables authenticated endpoints (fail-closed). */
  bearerToken: string;
  /** Optional explicit CORS origin allowlist (never '*'). */
  allowedOrigin?: string;
  /** Optional owner identity bound to the configured bearer token (legacy single-tenant fallback). */
  tokenOwnerId?: string;
  /** Optional shared HMAC-SHA256 secret for verifying signed X-REA-Tenant-Assertion headers. */
  tenantSigningSecret?: string;
  /** When true (or automatically whenever tenantSigningSecret is configured), every /v1/* call requires a valid signed tenant assertion. */
  requireTenantAssertion?: boolean;
  /** Maximum JSON request body size in bytes. */
  maxRequestBytes?: number;
  /** Maximum single binary upload chunk size in bytes. */
  maxChunkBytes?: number;
  /** Maximum total workspace disk usage in bytes before returning 507 DISK_QUOTA_EXCEEDED. */
  maxWorkspaceBytes?: number;
  /** Maximum single upload/job disk footprint in bytes before returning 507 DISK_QUOTA_EXCEEDED. */
  maxJobDiskBytes?: number;
  /** Enables restart-safe JSON persistence for the job queue whenever workspaceRoot or queueStateFilePath is set. Defaults to true. */
  durableQueue?: boolean;
  /** Optional explicit JSON state file path for the durable job queue. */
  queueStateFilePath?: string;
  /** Optional override path for build-time toolchain digest JSON. */
  toolchainDigestFilePath?: string;
  /** Optional custom toolchain probe (defaults to probeHostAndroidToolchain). */
  probeToolchain?: () => Promise<HostToolchainProbe>;
  /** Optional confined workspace directory used to wire default `createHostStageExecutor` and `artifactStore`. */
  workspaceRoot?: string;
  /** Optional server-side signing profiles (zero secrets inline; env var names only). */
  signingProfiles?: ReadonlyArray<ServerSigningProfile>;
  /** Optional custom environment map for signing password env lookups. */
  env?: NodeJS.ProcessEnv;
  /** Optional pre-created artifact store override (useful in tests). */
  artifactStore?: HostArtifactStore;
  /** Optional explicit stage executor for a real containerized Android build worker. */
  executeStage?: (params: {
    stage: string;
    projectId: string;
    sourceApkSha256: string;
    payload: Record<string, unknown>;
  }) => Promise<RebuildServiceResult<{ detail: string; output?: Record<string, unknown> }>>;
  /** Enables the background job queue runner loop. Defaults to true when workspace/artifactStore and stageExecutor are available. */
  enableJobRunner?: boolean;
  /** Optional stable worker identifier for queue leases and lifecycle events. */
  workerId?: string;
  /** Optional polling interval in ms for the background job runner. */
  runnerPollIntervalMs?: number;
  /** Optional lifecycle event hook (used to push authenticated progress callbacks to the main API). */
  onJobLifecycleEvent?: (event: RebuildRunnerLifecycleEvent) => void | Promise<void>;
}

function hasForbiddenKey(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = hasForbiddenKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_STAGE_KEYS.has(k)) return k;
    const hit = hasForbiddenKey(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function setSecurityHeaders(res: ServerResponse, origin: string | undefined, allowedOrigin: string | undefined): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Never emit wildcard CORS on authenticated rebuild endpoints.
  if (allowedOrigin && origin && origin === allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-Chunk-Sha256, Range, X-REA-Tenant-Assertion',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-Artifact-Sha256, Content-Range, Accept-Ranges, Content-Length',
    );
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(payload);
}

async function readBinaryBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; data: Buffer } | { ok: false; status: number; code: string; message: string }> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: `Binary chunk exceeds ${maxBytes} bytes.`,
      };
    }
    chunks.push(buf);
  }

  return { ok: true, data: Buffer.concat(chunks) };
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; code: string; message: string }> {
  const raw = await readBinaryBody(req, maxBytes);
  if (!raw.ok) return raw;
  if (raw.data.byteLength === 0) {
    return { ok: true, data: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw.data.toString('utf8'));
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_JSON',
      message: 'Request body must be valid JSON.',
    };
  }
}

function parseSingleByteRange(
  rangeHeader: string | undefined,
  totalBytes: number,
): { ok: true; range?: { start: number; end: number } } | { ok: false } {
  if (!rangeHeader || !rangeHeader.trim()) return { ok: true };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { ok: false };
  const startRaw = match[1];
  const endRaw = match[2];
  if (!startRaw && !endRaw) return { ok: false };

  let start: number;
  let end: number;
  if (!startRaw && endRaw) {
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { ok: false };
    start = Math.max(0, totalBytes - suffix);
    end = totalBytes - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Number(endRaw) : totalBytes - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { ok: false };
    end = Math.min(end, totalBytes - 1);
  }
  if (start < 0 || start > end || start >= totalBytes) return { ok: false };
  return { ok: true, range: { start, end } };
}

function deriveOwnerId(config: HostRebuildServerConfig): string {
  if (config.tokenOwnerId && config.tokenOwnerId.trim().length > 0) {
    return config.tokenOwnerId.trim();
  }
  const digest = createHash('sha256').update(config.bearerToken, 'utf8').digest('hex').slice(0, 16);
  return `owner_${digest}`;
}

interface ResolvedTenantContext {
  ownerId: string;
  projectScope: string | null;
  buildScope: string | null;
  asserted: boolean;
}

function resolveAuthenticatedTenant(
  req: IncomingMessage,
  config: HostRebuildServerConfig,
):
  | { ok: true; tenant: ResolvedTenantContext }
  | { ok: false; status: number; code: string; message: string } {
  const secret = config.tenantSigningSecret?.trim() ?? '';
  const mustRequire = Boolean(config.requireTenantAssertion || secret.length > 0);
  if (!mustRequire) {
    return {
      ok: true,
      tenant: {
        ownerId: deriveOwnerId(config),
        projectScope: null,
        buildScope: null,
        asserted: false,
      },
    };
  }
  const verified = verifyTenantAssertion(req.headers[TENANT_ASSERTION_HEADER], secret);
  if (!verified.ok) {
    return {
      ok: false,
      status: verified.status,
      code: verified.code,
      message: verified.message,
    };
  }
  return {
    ok: true,
    tenant: {
      ownerId: verified.claims.tenantId,
      projectScope: verified.claims.projectId ?? null,
      buildScope: verified.claims.buildId ?? null,
      asserted: true,
    },
  };
}

/**
 * Standalone HTTP server implementing REA's isolated host rebuild contract:
 *   GET    /health
 *   POST   /v1/rebuild/stage
 *   GET    /v1/rebuild/jobs
 *   POST   /v1/rebuild/jobs
 *   GET    /v1/rebuild/jobs/:jobId
 *   POST   /v1/rebuild/jobs/:jobId/cancel
 *   POST   /v1/rebuild/jobs/:jobId/retry
 *   POST   /v1/rebuild/uploads
 *   PUT    /v1/rebuild/uploads/:uploadId/chunks/:chunkIndex
 *   POST   /v1/rebuild/uploads/:uploadId/finalize
 *   GET    /v1/rebuild/artifacts/:artifactId
 *   GET    /v1/rebuild/artifacts/:artifactId/download
 *   DELETE /v1/rebuild/artifacts/:artifactId
 *
 * Fail-closed security posture:
 * - Requires server-side bearer token (timingSafeEqual) on all /v1/* endpoints.
 * - Never echoes auth tokens, keystore paths, env var secrets, stack traces, or private paths.
 * - Returns 503 TOOLCHAIN_NOT_DEPLOYED when pinned Android build tools are absent.
 */
export function createHostRebuildServer(config: HostRebuildServerConfig) {
  const maxRequestBytes = config.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const maxChunkBytes = config.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES;
  const maxWorkspaceBytes =
    typeof config.maxWorkspaceBytes === 'number' && Number.isFinite(config.maxWorkspaceBytes) && config.maxWorkspaceBytes >= 0
      ? config.maxWorkspaceBytes
      : DEFAULT_MAX_WORKSPACE_BYTES;
  const maxJobDiskBytes =
    typeof config.maxJobDiskBytes === 'number' && Number.isFinite(config.maxJobDiskBytes) && config.maxJobDiskBytes >= 0
      ? config.maxJobDiskBytes
      : DEFAULT_MAX_JOB_DISK_BYTES;
  const probeToolchain = config.probeToolchain ?? (() => probeHostAndroidToolchain());
  const allowedOrigin = config.allowedOrigin?.trim() || undefined;
  const resolvedWorkspaceRoot = config.workspaceRoot?.trim() || undefined;
  const signingProfiles = config.signingProfiles ?? [];
  const durableEnabled =
    config.durableQueue !== false && Boolean(config.queueStateFilePath || resolvedWorkspaceRoot);
  const queueStateFilePath = durableEnabled
    ? config.queueStateFilePath?.trim() ||
      (resolvedWorkspaceRoot ? path.join(resolvedWorkspaceRoot, 'queue', 'jobs.json') : undefined)
    : undefined;
  const queue = createRebuildJobQueue({ stateFilePath: queueStateFilePath });
  queue.recoverStaleLeases();
  const unconfigured = createUnconfiguredToolchainRunner();

  const getWorkspaceUsedBytes = () =>
    resolvedWorkspaceRoot ? computeConfinedDirectoryBytes(resolvedWorkspaceRoot) : 0;

  const artifactStore =
    config.artifactStore ??
    (resolvedWorkspaceRoot
      ? createHostArtifactStore({
          workspaceRoot: resolvedWorkspaceRoot,
          maxChunkBytes,
        })
      : undefined);

  const stageExecutor =
    config.executeStage ??
    (resolvedWorkspaceRoot
      ? createHostStageExecutor({
          workspaceRoot: resolvedWorkspaceRoot,
          probeToolchain,
          signingProfiles,
          env: config.env,
        })
      : undefined);

  const runner =
    artifactStore && stageExecutor && config.enableJobRunner !== false
      ? createRebuildJobRunner({
          queue,
          artifactStore,
          executeStage: stageExecutor,
          workerId: config.workerId,
          pollIntervalMs: config.runnerPollIntervalMs,
          onLifecycleEvent: config.onJobLifecycleEvent,
        })
      : undefined;
  if (runner) {
    runner.start();
  }

  const server = http.createServer(async (req, res) => {
    try {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      setSecurityHeaders(res, origin, allowedOrigin);

      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
      }

      const rawUrl = req.url ?? '/';
      const pathname = new URL(rawUrl, 'http://localhost').pathname.replace(/\/+$/, '') || '/';

      // Public liveness + toolchain readiness probe (zero secrets or host paths returned).
      if (req.method === 'GET' && pathname === '/health') {
        const probe = await probeToolchain();
        const toolDigests = readToolchainDigests(config.toolchainDigestFilePath);
        sendJson(res, 200, {
          ok: true,
          deployed: probe.deployed,
          toolchainVersion: probe.toolchain.aapt2Version ?? probe.toolchain.jdkVersion ?? 'unconfigured',
          tools: probe.availableToolNames,
          operations: [...REBUILD_OPERATIONS],
          artifactTransferEnabled: Boolean(artifactStore),
          chunkedOverlayTransferEnabled: Boolean(artifactStore),
          apktoolUsesSystemAapt: true,
          workerRevision: '2.2.18',
          durableQueueEnabled: queue.isDurable(),
          jobRunnerEnabled: Boolean(runner),
          workerId: runner?.workerId ?? null,
          signingProfilesConfigured: signingProfiles.length > 0,
          tenantAssertionsRequired: Boolean(config.requireTenantAssertion || config.tenantSigningSecret?.trim()),
          smaliChecksumsPinned: Boolean(
            toolDigests?.baksmali?.verifiedByPinnedChecksum &&
              toolDigests?.smali?.verifiedByPinnedChecksum,
          ),
          toolDigests,
          toolchainMatrix: TOOLCHAIN_COMPATIBILITY_MATRIX,
          diskQuota: {
            maxWorkspaceBytes,
            maxJobDiskBytes,
            workspaceUsedBytes: getWorkspaceUsedBytes(),
          },
        });
        return;
      }

      // All /v1/* routes require a configured bearer token and constant-time match.
      if (!config.bearerToken || !config.bearerToken.trim()) {
        sendJson(res, 503, {
          ok: false,
          code: 'AUTH_NOT_CONFIGURED',
          message: 'Host rebuild service bearer token is not configured on the server.',
        });
        return;
      }

      if (!verifyBearerTokenConstantTime(req.headers.authorization, config.bearerToken)) {
        sendJson(res, 401, {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Valid Bearer authorization token is required.',
        });
        return;
      }

      const tenantRes = resolveAuthenticatedTenant(req, config);
      if (!tenantRes.ok) {
        sendJson(res, tenantRes.status, {
          ok: false,
          code: tenantRes.code,
          message: tenantRes.message,
        });
        return;
      }
      const tenant = tenantRes.tenant;
      const ownerId = tenant.ownerId;

      // POST /v1/rebuild/uploads — initialize chunked binary upload
      if (req.method === 'POST' && pathname === '/v1/rebuild/uploads') {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured for binary uploads.',
          });
          return;
        }
        const parsed = await readJsonBody(req, maxRequestBytes);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, code: parsed.code, message: parsed.message });
          return;
        }
        if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
          sendJson(res, 400, { ok: false, code: 'INVALID_BODY', message: 'Expected JSON object.' });
          return;
        }
        const body = parsed.data as Record<string, unknown>;
        const reqProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
        if (tenant.projectScope && reqProjectId !== tenant.projectScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for the requested projectId.',
          });
          return;
        }
        const incomingBytes =
          typeof body.totalBytes === 'number' && Number.isFinite(body.totalBytes) && body.totalBytes > 0
            ? body.totalBytes
            : 0;
        const usedBytes = getWorkspaceUsedBytes();
        if (
          usedBytes >= maxWorkspaceBytes ||
          usedBytes + incomingBytes > maxWorkspaceBytes ||
          incomingBytes > maxJobDiskBytes
        ) {
          sendJson(res, 507, {
            ok: false,
            code: 'DISK_QUOTA_EXCEEDED',
            message: 'Host rebuild workspace disk quota exceeded.',
          });
          return;
        }
        const initRes = artifactStore.initUpload({
          ownerId,
          projectId: body.projectId,
          fileName: body.fileName,
          totalBytes: body.totalBytes,
          expectedSha256: body.expectedSha256,
          chunkSizeBytes: body.chunkSizeBytes,
          ttlMs: body.ttlMs,
        });
        if (!initRes.ok) {
          sendJson(res, initRes.status, { ok: false, code: initRes.code, message: initRes.message });
          return;
        }
        sendJson(res, 201, { ok: true, upload: initRes.data });
        return;
      }

      // PUT /v1/rebuild/uploads/:uploadId/chunks/:chunkIndex — write raw binary chunk
      const chunkMatch = /^\/v1\/rebuild\/uploads\/([A-Za-z0-9_-]{4,80})\/chunks\/(\d{1,6})$/.exec(pathname);
      if (req.method === 'PUT' && chunkMatch) {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured for binary uploads.',
          });
          return;
        }
        const rawChunk = await readBinaryBody(req, maxChunkBytes);
        if (!rawChunk.ok) {
          sendJson(res, rawChunk.status, { ok: false, code: rawChunk.code, message: rawChunk.message });
          return;
        }
        const headerHash =
          typeof req.headers['x-chunk-sha256'] === 'string'
            ? req.headers['x-chunk-sha256']
            : null;
        const writeRes = artifactStore.writeUploadChunk({
          ownerId,
          uploadId: chunkMatch[1],
          chunkIndex: Number(chunkMatch[2]),
          data: rawChunk.data,
          expectedChunkSha256: headerHash,
        });
        if (!writeRes.ok) {
          sendJson(res, writeRes.status, { ok: false, code: writeRes.code, message: writeRes.message });
          return;
        }
        sendJson(res, 200, { ok: true, upload: writeRes.data });
        return;
      }

      // POST /v1/rebuild/uploads/:uploadId/finalize — verify & promote uploaded binary artifact
      const finalizeMatch = /^\/v1\/rebuild\/uploads\/([A-Za-z0-9_-]{4,80})\/finalize$/.exec(pathname);
      if (req.method === 'POST' && finalizeMatch) {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured for binary uploads.',
          });
          return;
        }
        const finRes = await artifactStore.finalizeUpload({
          ownerId,
          uploadId: finalizeMatch[1],
        });
        if (!finRes.ok) {
          sendJson(res, finRes.status, { ok: false, code: finRes.code, message: finRes.message });
          return;
        }
        sendJson(res, 201, { ok: true, artifact: finRes.data });
        return;
      }

      // DELETE /v1/rebuild/uploads/:uploadId — owner-scoped cleanup of failed/aborted upload
      const abortUploadMatch = /^\/v1\/rebuild\/uploads\/([A-Za-z0-9_-]{4,80})$/.exec(pathname);
      if (req.method === 'DELETE' && abortUploadMatch) {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured for binary uploads.',
          });
          return;
        }
        const abortRes = artifactStore.abortUpload(abortUploadMatch[1], ownerId);
        if (!abortRes.ok) {
          sendJson(res, abortRes.status, { ok: false, code: abortRes.code, message: abortRes.message });
          return;
        }
        sendJson(res, 200, { ok: true, aborted: true, uploadId: abortRes.data.uploadId });
        return;
      }

      // GET /v1/rebuild/artifacts/:artifactId/download — streaming binary download with Range support
      const downloadMatch = /^\/v1\/rebuild\/artifacts\/([A-Za-z0-9_-]{4,80})\/download$/.exec(pathname);
      if (req.method === 'GET' && downloadMatch) {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured for binary downloads.',
          });
          return;
        }
        const meta = artifactStore.getArtifact(downloadMatch[1], ownerId);
        if (!meta.ok) {
          sendJson(res, meta.status, { ok: false, code: meta.code, message: meta.message });
          return;
        }
        if (tenant.projectScope && meta.data.projectId !== tenant.projectScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for this artifact project.',
          });
          return;
        }
        const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
        const parsedRange = parseSingleByteRange(rangeHeader, meta.data.byteSize);
        if (!parsedRange.ok) {
          res.statusCode = 416;
          res.setHeader('Content-Range', `bytes */${meta.data.byteSize}`);
          res.end();
          return;
        }
        const opened = artifactStore.openArtifactStream(downloadMatch[1], ownerId, parsedRange.range);
        if (!opened.ok) {
          sendJson(res, opened.status, { ok: false, code: opened.code, message: opened.message });
          return;
        }
        const { record, stream, start, end } = opened.data;
        const contentLen = end - start + 1;
        res.statusCode = parsedRange.range ? 206 : 200;
        res.setHeader('Content-Type', record.contentType);
        res.setHeader('Content-Length', String(contentLen));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('X-Artifact-Sha256', record.sha256Hex);
        res.setHeader('Content-Disposition', `attachment; filename="${record.fileName}"`);
        if (parsedRange.range) {
          res.setHeader('Content-Range', `bytes ${start}-${end}/${record.byteSize}`);
        }
        stream.on('error', () => {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, code: 'STREAM_ERROR', message: 'Failed reading artifact.' });
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return;
      }

      // GET /v1/rebuild/artifacts/:artifactId — owner-scoped artifact metadata
      const artifactMetaMatch = /^\/v1\/rebuild\/artifacts\/([A-Za-z0-9_-]{4,80})$/.exec(pathname);
      if (req.method === 'GET' && artifactMetaMatch) {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured.',
          });
          return;
        }
        const meta = artifactStore.getArtifact(artifactMetaMatch[1], ownerId);
        if (!meta.ok) {
          sendJson(res, meta.status, { ok: false, code: meta.code, message: meta.message });
          return;
        }
        if (tenant.projectScope && meta.data.projectId !== tenant.projectScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for this artifact project.',
          });
          return;
        }
        sendJson(res, 200, { ok: true, artifact: meta.data });
        return;
      }

      // DELETE /v1/rebuild/artifacts/:artifactId — owner-scoped artifact cleanup
      if (req.method === 'DELETE' && artifactMetaMatch) {
        if (!artifactStore) {
          sendJson(res, 503, {
            ok: false,
            code: 'WORKSPACE_NOT_CONFIGURED',
            message: 'Host rebuild workspaceRoot is not configured.',
          });
          return;
        }
        if (tenant.projectScope) {
          const checkMeta = artifactStore.getArtifact(artifactMetaMatch[1], ownerId);
          if (!checkMeta.ok) {
            sendJson(res, checkMeta.status, { ok: false, code: checkMeta.code, message: checkMeta.message });
            return;
          }
          if (checkMeta.data.projectId !== tenant.projectScope) {
            sendJson(res, 403, {
              ok: false,
              code: 'TENANT_SCOPE_MISMATCH',
              message: 'Tenant assertion is not authorized to delete this artifact.',
            });
            return;
          }
        }
        const del = artifactStore.deleteArtifact(artifactMetaMatch[1], ownerId);
        if (!del.ok) {
          sendJson(res, del.status, { ok: false, code: del.code, message: del.message });
          return;
        }
        sendJson(res, 200, { ok: true, deleted: true, artifactId: del.data.artifactId });
        return;
      }

      // POST /v1/rebuild/stage (matches hostRebuildClient.ts wire protocol)
      if (req.method === 'POST' && pathname === '/v1/rebuild/stage') {
        const parsed = await readJsonBody(req, maxRequestBytes);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, code: parsed.code, message: parsed.message });
          return;
        }
        const badKey = hasForbiddenKey(parsed.data);
        if (badKey) {
          sendJson(res, 400, {
            ok: false,
            code: 'FORBIDDEN_FIELD',
            message: `Field "${badKey}" is forbidden in rebuild requests.`,
          });
          return;
        }
        if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
          sendJson(res, 400, { ok: false, code: 'INVALID_BODY', message: 'Expected JSON object.' });
          return;
        }
        const body = parsed.data as Record<string, unknown>;
        const stage = typeof body.stage === 'string' ? body.stage.trim() : '';
        const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
        const sourceApkSha256 =
          typeof body.sourceApkSha256 === 'string' ? body.sourceApkSha256.trim().toLowerCase() : '';

        if (!VALID_STAGE_NAMES.has(stage)) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_STAGE',
            message: `Unsupported rebuild stage "${stage.slice(0, 64)}".`,
          });
          return;
        }
        if (!projectId || !/^[a-f0-9]{64}$/.test(sourceApkSha256)) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_REQUEST',
            message: 'projectId and a 64-char hex sourceApkSha256 are required.',
          });
          return;
        }
        if (tenant.projectScope && projectId !== tenant.projectScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for the requested projectId.',
          });
          return;
        }

        // Resolve optional inputArtifactId -> inputApkRelativePath / targetApkRelativePath for owner.
        // Never allow client-supplied ownerId, tenantId, or overlayArtifact*Path fields to override server-verified identity.
        const stagePayload: Record<string, unknown> = { ...body, ownerId, tenantId: ownerId };
        delete stagePayload.overlayArtifactRelativePath;
        delete stagePayload.overlayArtifactAbsolutePath;
        if (typeof body.inputArtifactId === 'string' && body.inputArtifactId.trim() && artifactStore) {
          const resolvedArt = artifactStore.getArtifact(body.inputArtifactId.trim(), ownerId);
          if (!resolvedArt.ok) {
            sendJson(res, resolvedArt.status, {
              ok: false,
              code: resolvedArt.code,
              message: resolvedArt.message,
            });
            return;
          }
          if (tenant.projectScope && resolvedArt.data.projectId !== tenant.projectScope) {
            sendJson(res, 403, {
              ok: false,
              code: 'TENANT_SCOPE_MISMATCH',
              message: 'Tenant assertion is not authorized for the referenced inputArtifactId.',
            });
            return;
          }
          if (!stagePayload.inputApkRelativePath) {
            stagePayload.inputApkRelativePath = resolvedArt.data.relativePath;
          }
          if (stage === 'VERIFY_OUTPUT' && !stagePayload.targetApkRelativePath) {
            stagePayload.targetApkRelativePath = resolvedArt.data.relativePath;
          }
        }
        if (typeof body.overlayArtifactId === 'string' && body.overlayArtifactId.trim()) {
          if (!artifactStore) {
            sendJson(res, 503, {
              ok: false,
              code: 'WORKSPACE_NOT_CONFIGURED',
              message: 'Host rebuild workspaceRoot is not configured for chunked overlay artifacts.',
            });
            return;
          }
          const resolvedOverlay = artifactStore.getArtifact(body.overlayArtifactId.trim(), ownerId);
          if (!resolvedOverlay.ok) {
            sendJson(res, resolvedOverlay.status, {
              ok: false,
              code: resolvedOverlay.code,
              message: resolvedOverlay.message,
            });
            return;
          }
          if (tenant.projectScope && resolvedOverlay.data.projectId !== tenant.projectScope) {
            sendJson(res, 403, {
              ok: false,
              code: 'TENANT_SCOPE_MISMATCH',
              message: 'Tenant assertion is not authorized for the referenced overlayArtifactId.',
            });
            return;
          }
          if (projectId && resolvedOverlay.data.projectId !== projectId) {
            sendJson(res, 403, {
              ok: false,
              code: 'PROJECT_SCOPE_MISMATCH',
              message: 'Referenced overlayArtifactId belongs to a different project.',
            });
            return;
          }
          stagePayload.overlayArtifactRelativePath = resolvedOverlay.data.relativePath;
        }

        // Reject cross-tenant output paths explicitly before invoking the stage executor.
        if (typeof body.outputApkRelativePath === 'string' && body.outputApkRelativePath.trim()) {
          const candidateOut = body.outputApkRelativePath.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
          const ownedArtifactsPrefix = `artifacts/${ownerId}/`;
          const ownedProjectsPrefix = `projects/${ownerId}/`;
          if (
            (candidateOut.startsWith('artifacts/') && !candidateOut.startsWith(ownedArtifactsPrefix)) ||
            (candidateOut.startsWith('projects/') && !candidateOut.startsWith(ownedProjectsPrefix))
          ) {
            sendJson(res, 403, {
              ok: false,
              code: 'FORBIDDEN',
              message: 'Cannot write or register output artifact inside another tenant namespace.',
            });
            return;
          }
        }

        if (!stageExecutor) {
          const probe = await probeToolchain();
          const fail = unconfigured.execute();
          sendJson(res, fail.ok ? 200 : fail.status, {
            ok: false,
            code: fail.ok ? 'OK' : fail.code,
            message: probe.deployed
              ? 'Build tools are installed, but no isolated stage runner workspaceRoot is configured on this server.'
              : fail.ok
                ? 'OK'
                : fail.message,
          });
          return;
        }

        const stageResult = await stageExecutor({
          stage,
          projectId,
          sourceApkSha256,
          payload: stagePayload,
        });
        if (!stageResult.ok) {
          sendJson(res, stageResult.status, {
            ok: false,
            code: stageResult.code,
            message: stageResult.message,
          });
          return;
        }

        // Optionally register emitted outputApkRelativePath so clients can stream it via /download.
        let outputMeta = stageResult.data.output;
        if (
          artifactStore &&
          body.registerOutputArtifact === true &&
          typeof body.outputApkRelativePath === 'string' &&
          body.outputApkRelativePath.trim()
        ) {
          const outRel = body.outputApkRelativePath.trim();
          const registered = await artifactStore.registerExistingWorkspaceFile({
            ownerId,
            projectId,
            relativePath: outRel,
          });
          if (registered.ok) {
            outputMeta = {
              ...(outputMeta ?? {}),
              artifactId: registered.data.artifactId,
              sha256Hex: registered.data.sha256Hex,
              byteSize: registered.data.byteSize,
            };
          } else {
            sendJson(res, registered.status, {
              ok: false,
              code: registered.code || 'ARTIFACT_REGISTRATION_FAILED',
              message: registered.message || 'Stage succeeded, but output artifact registration failed.',
            });
            return;
          }
        }

        sendJson(res, 200, {
          ok: true,
          detail: stageResult.data.detail,
          output: outputMeta,
        });
        return;
      }

      // GET /v1/rebuild/jobs — owner-scoped durable job listing
      if (req.method === 'GET' && pathname === '/v1/rebuild/jobs') {
        let jobs = queue.listJobsByOwner(ownerId);
        if (tenant.projectScope) {
          jobs = jobs.filter((j) => j.projectId === tenant.projectScope);
        }
        if (tenant.buildScope) {
          jobs = jobs.filter((j) => j.jobId === tenant.buildScope);
        }
        sendJson(res, 200, { ok: true, jobs });
        return;
      }

      // POST /v1/rebuild/jobs
      if (req.method === 'POST' && pathname === '/v1/rebuild/jobs') {
        if (resolvedWorkspaceRoot && getWorkspaceUsedBytes() >= maxWorkspaceBytes) {
          sendJson(res, 507, {
            ok: false,
            code: 'DISK_QUOTA_EXCEEDED',
            message: 'Host rebuild workspace disk quota exceeded.',
          });
          return;
        }
        const parsed = await readJsonBody(req, maxRequestBytes);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, code: parsed.code, message: parsed.message });
          return;
        }
        if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
          sendJson(res, 400, { ok: false, code: 'INVALID_BODY', message: 'Expected JSON object.' });
          return;
        }
        const jobBody = parsed.data as Record<string, unknown>;
        const jobProjectId = typeof jobBody.projectId === 'string' ? jobBody.projectId.trim() : '';
        if (tenant.projectScope && jobProjectId !== tenant.projectScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for the requested projectId.',
          });
          return;
        }
        // Owner identity is ALWAYS derived from the verified server auth context, never client input.
        const submission = { ...jobBody, ownerId };
        const result = queue.submitJob(submission);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, code: result.code, message: result.message });
          return;
        }
        if (runner) {
          setImmediate(() => {
            void runner.runOnce();
          });
        }
        sendJson(res, 201, { ok: true, job: result.data });
        return;
      }

      // GET /v1/rebuild/jobs/:jobId
      const jobMatch = /^\/v1\/rebuild\/jobs\/([A-Za-z0-9_-]{4,80})$/.exec(pathname);
      if (req.method === 'GET' && jobMatch) {
        if (tenant.buildScope && jobMatch[1] !== tenant.buildScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for the requested jobId.',
          });
          return;
        }
        const result = queue.getJob(jobMatch[1], ownerId);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, code: result.code, message: result.message });
          return;
        }
        if (tenant.projectScope && result.data.projectId !== tenant.projectScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized for this job project.',
          });
          return;
        }
        sendJson(res, 200, { ok: true, job: result.data });
        return;
      }

      // POST /v1/rebuild/jobs/:jobId/cancel
      const cancelMatch = /^\/v1\/rebuild\/jobs\/([A-Za-z0-9_-]{4,80})\/cancel$/.exec(pathname);
      if (req.method === 'POST' && cancelMatch) {
        if (tenant.buildScope && cancelMatch[1] !== tenant.buildScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized to cancel the requested jobId.',
          });
          return;
        }
        const result = queue.cancelJob(cancelMatch[1], ownerId);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, code: result.code, message: result.message });
          return;
        }
        sendJson(res, 200, { ok: true, job: result.data });
        return;
      }

      // POST /v1/rebuild/jobs/:jobId/retry
      const retryMatch = /^\/v1\/rebuild\/jobs\/([A-Za-z0-9_-]{4,80})\/retry$/.exec(pathname);
      if (req.method === 'POST' && retryMatch) {
        if (tenant.buildScope && retryMatch[1] !== tenant.buildScope) {
          sendJson(res, 403, {
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion is not authorized to retry the requested jobId.',
          });
          return;
        }
        if (tenant.projectScope) {
          const existing = queue.getJob(retryMatch[1], ownerId);
          if (!existing.ok) {
            sendJson(res, existing.status, { ok: false, code: existing.code, message: existing.message });
            return;
          }
          if (existing.data.projectId !== tenant.projectScope) {
            sendJson(res, 403, {
              ok: false,
              code: 'TENANT_SCOPE_MISMATCH',
              message: 'Tenant assertion is not authorized to retry this job project.',
            });
            return;
          }
        }
        const result = queue.retryJob(retryMatch[1], ownerId);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, code: result.code, message: result.message });
          return;
        }
        sendJson(res, 200, { ok: true, job: result.data });
        return;
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Endpoint not found.' });
    } catch {
      sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', message: 'Unexpected host rebuild server error.' });
    }
  });

  server.on('close', () => {
    if (runner) {
      void runner.stop();
    }
  });

  return { server, queue, artifactStore, runner };
}

export function createLifecycleCallbackPoster(options: {
  callbackToken?: string;
  callbackBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): (event: RebuildRunnerLifecycleEvent) => Promise<void> {
  const token = options.callbackToken?.trim() ?? '';
  const defaultBase = options.callbackBaseUrl?.trim().replace(/\/+$/, '') ?? '';
  const fetchFn = options.fetchImpl ?? fetch;
  const seqByBuild = new Map<string, number>();

  const mapState = (state: RebuildJobState): string | undefined => {
    switch (state) {
      case 'VALIDATING':
        return 'WORKER_ACCEPTED';
      case 'PREPARING':
      case 'BUILDING':
      case 'ALIGNING':
      case 'SIGNING':
        return 'RUNNING';
      case 'VERIFYING':
        return 'VERIFYING';
      case 'READY':
        return 'READY';
      case 'FAILED':
      case 'DEAD_LETTER':
        return 'FAILED';
      case 'CANCELLED':
        return 'CANCELLED';
      default:
        return undefined;
    }
  };

  return async (event: RebuildRunnerLifecycleEvent): Promise<void> => {
    if (!token) return;
    const targetUrl =
      event.callbackUrl?.trim() ||
      (defaultBase && event.externalBuildId?.trim()
        ? `${defaultBase}/api/rebuild-jobs/${encodeURIComponent(event.externalBuildId.trim())}/events`
        : '');
    if (!targetUrl) return;
    try {
      const parsed = new URL(targetUrl);
      const isLoopback =
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1');
      if (parsed.username || parsed.password || (parsed.protocol !== 'https:' && !isLoopback)) {
        return;
      }
    } catch {
      return;
    }

    const key = event.externalBuildId?.trim() || event.jobId;
    const nextSeq = (seqByBuild.get(key) ?? 0) + 1;
    seqByBuild.set(key, nextSeq);

    const status = mapState(event.state);
    const body: Record<string, unknown> = {
      eventId: event.eventId,
      sequence: nextSeq,
      workerJobId: event.jobId,
      attemptNumber: event.attempt,
      ...(status ? { status } : {}),
      ...(event.stage ? { stage: event.stage } : {}),
      checkpointStatus: event.state === 'FAILED' ? 'failed' : 'ok',
      detail: event.detail,
      heartbeat: true,
      ...(event.errorCode ? { errorCode: event.errorCode, errorMessage: event.detail } : {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      await fetchFn(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      // Callback delivery errors must never crash worker job execution.
    } finally {
      clearTimeout(timer);
    }
  };
}

export type { RebuildJobState, RebuildOperation };

// Allow direct execution: `npx tsx server/rebuild/hostServer.ts` or compiled JS.
const isDirectMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('hostServer.ts');

if (isDirectMain) {
  const port = Number(process.env.REA_REBUILD_PORT || 4100);
  const host = process.env.REA_REBUILD_HOST || '127.0.0.1';
  const bearerToken = process.env.REA_REBUILD_BEARER_TOKEN || '';
  const allowedOrigin = process.env.REA_REBUILD_ALLOWED_ORIGIN || '';
  const workspaceRoot = process.env.REA_REBUILD_WORKSPACE_ROOT || '';
  const tenantSigningSecret = process.env.REA_REBUILD_TENANT_SECRET || '';
  const callbackToken = process.env.REA_REBUILD_CALLBACK_TOKEN || bearerToken;
  const callbackBaseUrl = process.env.REA_REBUILD_CALLBACK_BASE_URL || '';
  const requireTenantAssertion =
    process.env.REA_REBUILD_REQUIRE_TENANT_ASSERTION === 'true' || Boolean(tenantSigningSecret.trim());
  const signingProfiles = parseSigningProfilesFromEnv(process.env.REA_SIGNING_PROFILES_JSON);
  const rawMaxWorkspace = Number(process.env.REA_REBUILD_MAX_WORKSPACE_BYTES);
  const rawMaxJobDisk = Number(process.env.REA_REBUILD_MAX_JOB_DISK_BYTES);
  const durableQueue = process.env.REA_REBUILD_DURABLE_QUEUE !== 'false';
  const toolchainDigestFilePath = process.env.REA_TOOLCHAIN_DIGESTS_PATH || undefined;
  const onJobLifecycleEvent = createLifecycleCallbackPoster({ callbackToken, callbackBaseUrl });
  const { server, queue } = createHostRebuildServer({
    bearerToken,
    allowedOrigin,
    workspaceRoot,
    tenantSigningSecret: tenantSigningSecret || undefined,
    requireTenantAssertion,
    signingProfiles,
    durableQueue,
    maxWorkspaceBytes: Number.isFinite(rawMaxWorkspace) && rawMaxWorkspace >= 0 ? rawMaxWorkspace : undefined,
    maxJobDiskBytes: Number.isFinite(rawMaxJobDisk) && rawMaxJobDisk >= 0 ? rawMaxJobDisk : undefined,
    toolchainDigestFilePath,
    onJobLifecycleEvent,
  });
  server.listen(port, host, () => {
    // Print startup notice without ever logging secret token values or keystore paths.
    console.log(
      `REA Isolated Host Rebuild Server listening on http://${host}:${port} (authConfigured=${Boolean(bearerToken)}, tenantIsolation=${requireTenantAssertion}, workspaceConfigured=${Boolean(workspaceRoot)}, durableQueue=${queue.isDurable()}, signingProfiles=${signingProfiles.length}, callbacksConfigured=${Boolean(callbackToken)})`,
    );
  });
}
