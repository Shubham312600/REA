import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import {
  REBUILD_OPERATIONS,
  type RebuildJobState,
  type RebuildOperation,
  type RebuildServiceResult,
} from './contracts';
import {
  createRebuildJobQueue,
  createUnconfiguredToolchainRunner,
  verifyBearerTokenConstantTime,
} from './jobQueue';
import { createHostStageExecutor } from './stageExecutor';
import { probeHostAndroidToolchain, type HostToolchainProbe } from './toolchainRunner';

export const DEFAULT_MAX_REQUEST_BYTES = 2 * 1024 * 1024; // 2 MiB metadata envelope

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
  /** Optional owner identity bound to the configured bearer token. */
  tokenOwnerId?: string;
  /** Maximum JSON request body size in bytes. */
  maxRequestBytes?: number;
  /** Optional custom toolchain probe (defaults to probeHostAndroidToolchain). */
  probeToolchain?: () => Promise<HostToolchainProbe>;
  /** Optional confined workspace directory used to wire default allowlisted `createHostStageExecutor`. */
  workspaceRoot?: string;
  /** Optional explicit stage executor for a real containerized Android build worker. */
  executeStage?: (params: {
    stage: string;
    projectId: string;
    sourceApkSha256: string;
    payload: Record<string, unknown>;
  }) => Promise<RebuildServiceResult<{ detail: string; output?: Record<string, unknown> }>>;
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
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(payload);
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; code: string; message: string }> {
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
        message: `Request body exceeds ${maxBytes} bytes.`,
      };
    }
    chunks.push(buf);
  }

  if (total === 0) {
    return { ok: true, data: {} };
  }

  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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

function deriveOwnerId(config: HostRebuildServerConfig): string {
  if (config.tokenOwnerId && config.tokenOwnerId.trim().length > 0) {
    return config.tokenOwnerId.trim();
  }
  const digest = createHash('sha256').update(config.bearerToken, 'utf8').digest('hex').slice(0, 16);
  return `owner_${digest}`;
}

/**
 * Standalone HTTP server implementing REA's isolated host rebuild contract:
 *   GET  /health
 *   POST /v1/rebuild/stage
 *   POST /v1/rebuild/jobs
 *   GET  /v1/rebuild/jobs/:jobId
 *   POST /v1/rebuild/jobs/:jobId/cancel
 *
 * Fail-closed security posture:
 * - Requires server-side bearer token (timingSafeEqual) on all /v1/* endpoints.
 * - Never echoes auth tokens, stack traces, or private paths.
 * - Returns 503 TOOLCHAIN_NOT_DEPLOYED when pinned Android build tools are absent.
 */
export function createHostRebuildServer(config: HostRebuildServerConfig) {
  const maxRequestBytes = config.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const probeToolchain = config.probeToolchain ?? (() => probeHostAndroidToolchain());
  const queue = createRebuildJobQueue();
  const unconfigured = createUnconfiguredToolchainRunner();
  const allowedOrigin = config.allowedOrigin?.trim() || undefined;
  const resolvedWorkspaceRoot = config.workspaceRoot?.trim() || undefined;
  const stageExecutor =
    config.executeStage ??
    (resolvedWorkspaceRoot
      ? createHostStageExecutor({
          workspaceRoot: resolvedWorkspaceRoot,
          probeToolchain,
        })
      : undefined);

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

      // Public liveness + toolchain readiness probe (zero secrets returned).
      if (req.method === 'GET' && pathname === '/health') {
        const probe = await probeToolchain();
        sendJson(res, 200, {
          ok: true,
          deployed: probe.deployed,
          toolchainVersion: probe.toolchain.aapt2Version ?? probe.toolchain.jdkVersion ?? 'unconfigured',
          tools: probe.availableToolNames,
          operations: [...REBUILD_OPERATIONS],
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

      const ownerId = deriveOwnerId(config);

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
          payload: body,
        });
        if (!stageResult.ok) {
          sendJson(res, stageResult.status, {
            ok: false,
            code: stageResult.code,
            message: stageResult.message,
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          detail: stageResult.data.detail,
          output: stageResult.data.output,
        });
        return;
      }

      // POST /v1/rebuild/jobs
      if (req.method === 'POST' && pathname === '/v1/rebuild/jobs') {
        const parsed = await readJsonBody(req, maxRequestBytes);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, code: parsed.code, message: parsed.message });
          return;
        }
        if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
          sendJson(res, 400, { ok: false, code: 'INVALID_BODY', message: 'Expected JSON object.' });
          return;
        }
        // Owner identity is ALWAYS derived from the verified server auth context, never client input.
        const submission = { ...(parsed.data as Record<string, unknown>), ownerId };
        const result = queue.submitJob(submission);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, code: result.code, message: result.message });
          return;
        }
        sendJson(res, 201, { ok: true, job: result.data });
        return;
      }

      // GET /v1/rebuild/jobs/:jobId
      const jobMatch = /^\/v1\/rebuild\/jobs\/([A-Za-z0-9_-]{4,80})$/.exec(pathname);
      if (req.method === 'GET' && jobMatch) {
        const result = queue.getJob(jobMatch[1], ownerId);
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, code: result.code, message: result.message });
          return;
        }
        sendJson(res, 200, { ok: true, job: result.data });
        return;
      }

      // POST /v1/rebuild/jobs/:jobId/cancel
      const cancelMatch = /^\/v1\/rebuild\/jobs\/([A-Za-z0-9_-]{4,80})\/cancel$/.exec(pathname);
      if (req.method === 'POST' && cancelMatch) {
        const result = queue.cancelJob(cancelMatch[1], ownerId);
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

  return { server, queue };
}

export type { RebuildJobState, RebuildOperation };

// Allow direct execution: `node --experimental-strip-types server/rebuild/hostServer.ts` or compiled JS.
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
  const { server } = createHostRebuildServer({ bearerToken, allowedOrigin, workspaceRoot });
  server.listen(port, host, () => {
    // Print startup notice without ever logging secret token values.
    console.log(
      `REA Isolated Host Rebuild Server listening on http://${host}:${port} (authConfigured=${Boolean(bearerToken)})`,
    );
  });
}
