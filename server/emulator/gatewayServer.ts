import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  EMULATOR_PROTOCOL_VERSION,
  containsForbiddenEmulatorKey,
  type EmulatorBackendEngine,
} from '../../src/features/emulator/emulatorContracts';
import {
  DEFAULT_MAX_JSON_BYTES,
  GATEWAY_VERSION,
  SlidingWindowRateLimiter,
  WsTicketStore,
  computeWsAcceptKey,
  createEmulatorSessionManager,
  decodeWsClientFrames,
  encodeWsTextFrame,
  isOriginAllowed,
  verifyGatewayToken,
  type EmulatorBackendAdapter,
} from './gatewayCore';
import { createAdbEmulatorAdapter } from './adbAdapter';

export interface EmulatorGatewayServerOptions {
  pairingToken: string;
  allowedOrigins: string[];
  backend?: EmulatorBackendEngine;
  apiLevel?: number;
  androidRelease?: string;
  supportedAbis?: string[];
  hasKvmAcceleration?: boolean;
  supportsSplitApks?: boolean;
  supportsRebuildHook?: boolean;
  maxSessions?: number;
  maxSessionMinutes?: number;
  maxApkBytes?: number;
  maxRequestsPerMinute?: number;
  adapter?: EmulatorBackendAdapter;
  clock?: () => number;
}

function applySecurityHeaders(res: ServerResponse, origin: string | undefined, allowedOrigins: string[]): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (origin && isOriginAllowed(origin, allowedOrigins)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Owner-Id, X-Apk-Filename, X-Apk-Sha256');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  origin: string | undefined,
  allowedOrigins: string[],
): void {
  applySecurityHeaders(res, origin, allowedOrigins);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readBodyBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw Object.assign(new Error(`Request body exceeds ${maxBytes} bytes.`), { status: 413, code: 'PAYLOAD_TOO_LARGE' });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage, maxBytes = DEFAULT_MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const buf = await readBodyBuffer(req, maxBytes);
  if (buf.byteLength === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON request body.'), { status: 400, code: 'INVALID_JSON' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('JSON body must be an object.'), { status: 400, code: 'INVALID_JSON' });
  }
  const forbidden = containsForbiddenEmulatorKey(parsed);
  if (forbidden) {
    throw Object.assign(new Error(`Forbidden payload key "${forbidden}".`), { status: 400, code: 'FORBIDDEN_FIELD' });
  }
  return parsed as Record<string, unknown>;
}

function resolveOwnerId(req: IncomingMessage): string {
  const raw = req.headers['x-owner-id'];
  if (typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return 'default-owner';
}

function writeWsReject(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
}

export function createEmulatorGatewayServer(options: EmulatorGatewayServerOptions) {
  if (!options.pairingToken || options.pairingToken.trim().length < 16) {
    throw new Error('EMULATOR_PAIRING_TOKEN must be at least 16 characters long.');
  }
  const allowedOrigins = options.allowedOrigins.map((o) => o.trim()).filter(Boolean);
  if (allowedOrigins.includes('*')) {
    throw new Error('EMULATOR_ALLOWED_ORIGINS must not contain wildcard "*"; list exact origins only.');
  }
  const manager = createEmulatorSessionManager({
    backend: options.backend,
    apiLevel: options.apiLevel,
    androidRelease: options.androidRelease,
    supportedAbis: options.supportedAbis,
    hasKvmAcceleration: options.hasKvmAcceleration,
    supportsSplitApks: options.supportsSplitApks,
    supportsRebuildHook: options.supportsRebuildHook,
    maxSessions: options.maxSessions,
    maxSessionMinutes: options.maxSessionMinutes,
    maxApkBytes: options.maxApkBytes,
    adapter: options.adapter,
    clock: options.clock,
  });
  const tickets = new WsTicketStore({ clock: options.clock });
  const limiter = new SlidingWindowRateLimiter({
    maxRequests: options.maxRequestsPerMinute ?? 180,
    windowMs: 60_000,
    clock: options.clock,
  });
  const activeWsSockets = new Set<Duplex>();

  const server = http.createServer(async (req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (origin && !isOriginAllowed(origin, allowedOrigins)) {
      sendJson(res, 403, { ok: false, code: 'ORIGIN_NOT_ALLOWED', message: 'Origin is not permitted.' }, undefined, allowedOrigins);
      return;
    }

    if (method === 'OPTIONS') {
      applySecurityHeaders(res, origin, allowedOrigins);
      res.statusCode = 204;
      res.end();
      return;
    }

    // Minimal unauthenticated liveness check — no secrets or host internals exposed.
    if (method === 'GET' && path === '/health') {
      sendJson(
        res,
        200,
        {
          ok: true,
          protocolVersion: EMULATOR_PROTOCOL_VERSION,
          gatewayVersion: GATEWAY_VERSION,
          backend: manager.capabilities.backend,
          adapterConnected: manager.adapter.connected,
        },
        origin,
        allowedOrigins,
      );
      return;
    }

    const clientKey = `${req.socket.remoteAddress ?? 'unknown'}:${resolveOwnerId(req)}`;
    if (!limiter.allow(clientKey)) {
      sendJson(res, 429, { ok: false, code: 'RATE_LIMITED', message: 'Too many requests; retry shortly.' }, origin, allowedOrigins);
      return;
    }

    if (!verifyGatewayToken(req.headers.authorization, options.pairingToken)) {
      sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', message: 'Valid Bearer pairing token required.' }, origin, allowedOrigins);
      return;
    }

    const ownerId = resolveOwnerId(req);

    try {
      if (method === 'GET' && path === '/v1/capabilities') {
        sendJson(res, 200, { ok: true, data: manager.getCapabilities() }, origin, allowedOrigins);
        return;
      }

      if (method === 'GET' && path === '/v1/sessions') {
        sendJson(res, 200, { ok: true, data: manager.listSessions(ownerId) }, origin, allowedOrigins);
        return;
      }

      if (method === 'POST' && path === '/v1/sessions') {
        const body = await readJsonBody(req);
        const created = manager.createSession(ownerId, body);
        sendJson(res, created.ok ? 201 : created.status, created, origin, allowedOrigins);
        return;
      }

      const sessionMatch = /^\/v1\/sessions\/([A-Za-z0-9_-]{4,80})(?:\/([a-z-]+))?$/.exec(path);
      if (!sessionMatch) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Endpoint not found.' }, origin, allowedOrigins);
        return;
      }

      const [, sessionId, action] = sessionMatch;

      if (!action && method === 'GET') {
        const sess = manager.getSession(sessionId, ownerId);
        sendJson(res, sess.ok ? 200 : sess.status, sess, origin, allowedOrigins);
        return;
      }

      if (action === 'boot' && method === 'POST') {
        const result = await manager.bootSession(sessionId, ownerId);
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'stop' && method === 'POST') {
        const result = await manager.stopSession(sessionId, ownerId, false);
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'wipe' && method === 'POST') {
        const result = await manager.stopSession(sessionId, ownerId, true);
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'ws-ticket' && method === 'POST') {
        const owned = manager.getSession(sessionId, ownerId);
        if (!owned.ok) {
          sendJson(res, owned.status, owned, origin, allowedOrigins);
          return;
        }
        const minted = tickets.mint(sessionId, ownerId);
        sendJson(res, 201, { ok: true, data: minted }, origin, allowedOrigins);
        return;
      }

      if (action === 'apk' && method === 'POST') {
        const apkBytes = await readBodyBuffer(req, manager.maxApkBytes);
        const fileName = req.headers['x-apk-filename'];
        const expectedSha256Hex = req.headers['x-apk-sha256'];
        const result = await manager.installApk(sessionId, ownerId, {
          fileName,
          apkBytes,
          expectedSha256Hex,
        });
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'launch' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await manager.launchPackage(sessionId, ownerId, {
          packageName: body.packageName,
          activity: body.activity,
        });
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'input' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await manager.sendInput(sessionId, ownerId, body);
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'logcat' && method === 'GET') {
        const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0');
        const result = manager.getLogcat(sessionId, ownerId, afterSeq);
        sendJson(res, result.ok ? 200 : result.status, result, origin, allowedOrigins);
        return;
      }

      if (action === 'screenshot' && method === 'POST') {
        const result = await manager.captureScreenshot(sessionId, ownerId);
        if (!result.ok) {
          sendJson(res, result.status, result, origin, allowedOrigins);
          return;
        }
        applySecurityHeaders(res, origin, allowedOrigins);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('X-Capture-Id', result.data.record.id);
        res.setHeader('X-Capture-Sha256', result.data.record.sha256Hex);
        res.end(result.data.pngBytes);
        return;
      }

      if (action === 'captures' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = manager.recordCaptureMeta(sessionId, ownerId, {
          kind: body.kind,
          byteSize: body.byteSize,
          sha256Hex: body.sha256Hex,
          durationMs: body.durationMs,
          width: body.width,
          height: body.height,
        });
        sendJson(res, result.ok ? 201 : result.status, result, origin, allowedOrigins);
        return;
      }

      sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, origin, allowedOrigins);
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string };
      const status = typeof e.status === 'number' ? e.status : 500;
      const code = e.code ?? 'INTERNAL_ERROR';
      sendJson(res, status, { ok: false, code, message: e.message ?? 'Gateway error.' }, origin, allowedOrigins);
    }
  });

  server.on('upgrade', (req, socket, _head) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (origin && !isOriginAllowed(origin, allowedOrigins)) {
      writeWsReject(socket, 403, 'Origin Not Allowed');
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = /^\/v1\/sessions\/([A-Za-z0-9_-]{4,80})\/(stream|logcat)$/.exec(url.pathname);
    if (!match) {
      writeWsReject(socket, 404, 'Not Found');
      return;
    }
    const [, sessionId, channel] = match;
    const wsKey = req.headers['sec-websocket-key'];
    if (typeof wsKey !== 'string' || !wsKey.trim()) {
      writeWsReject(socket, 400, 'Bad WebSocket Key');
      return;
    }

    let ownerId: string | null = null;
    const ticket = url.searchParams.get('ticket');
    if (ticket) {
      const consumed = tickets.consume(ticket, sessionId);
      if (consumed) ownerId = consumed.ownerId;
    } else if (verifyGatewayToken(req.headers.authorization, options.pairingToken)) {
      ownerId = resolveOwnerId(req);
    }

    if (!ownerId) {
      writeWsReject(socket, 401, 'Unauthorized');
      return;
    }

    const owned = manager.getSession(sessionId, ownerId);
    if (!owned.ok) {
      writeWsReject(socket, owned.status, owned.code);
      return;
    }

    activeWsSockets.add(socket);
    const untrackSocket = () => {
      activeWsSockets.delete(socket);
    };
    socket.on('close', untrackSocket);
    socket.on('error', untrackSocket);

    const acceptKey = computeWsAcceptKey(wsKey);
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '',
        '',
      ].join('\r\n'),
    );

    if (channel === 'logcat') {
      const sub = manager.subscribeLogcat(sessionId, ownerId, (entry) => {
        if (!socket.destroyed) {
          socket.write(encodeWsTextFrame(JSON.stringify({ type: 'LOGCAT', entry })));
        }
      });
      const existing = manager.getLogcat(sessionId, ownerId, Number(url.searchParams.get('afterSeq') ?? '0'));
      if (existing.ok && !socket.destroyed) {
        socket.write(
          encodeWsTextFrame(
            JSON.stringify({ type: 'LOGCAT_SNAPSHOT', entries: existing.data.entries, latestSeq: existing.data.latestSeq }),
          ),
        );
      }
      const cleanup = () => {
        if (sub.ok) sub.data();
      };
      socket.on('close', cleanup);
      socket.on('error', cleanup);
      socket.on('data', (chunk: Buffer) => {
        const parsed = decodeWsClientFrames(chunk);
        if (parsed.frames.some((f) => f.opcode === 0x08)) {
          cleanup();
          socket.end();
        }
      });
      return;
    }

    // Stream channel: sends session state snapshot, pushes live VIDEO_FRAMEs, and accepts structured input events.
    socket.write(encodeWsTextFrame(JSON.stringify({ type: 'SESSION_STATE', session: owned.data })));
    const unsubFrames = manager.adapter.subscribeFrames?.(sessionId, (frame) => {
      if (!socket.destroyed) {
        socket.write(encodeWsTextFrame(JSON.stringify({ type: 'VIDEO_FRAME', ...frame })));
      }
    });
    const cleanupFrames = () => {
      unsubFrames?.();
    };
    socket.on('close', cleanupFrames);
    socket.on('error', cleanupFrames);
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const decoded = decodeWsClientFrames(pending);
      if (decoded.error) {
        cleanupFrames();
        socket.write(encodeWsTextFrame(JSON.stringify({ type: 'ERROR', code: 'FRAME_TOO_LARGE', message: decoded.error })));
        socket.end();
        return;
      }
      pending = decoded.remainder;
      for (const frame of decoded.frames) {
        if (frame.opcode === 0x08) {
          cleanupFrames();
          socket.end();
          return;
        }
        if (frame.opcode === 0x01) {
          void (async () => {
            let parsed: unknown;
            try {
              parsed = JSON.parse(frame.payload.toString('utf8'));
            } catch {
              socket.write(encodeWsTextFrame(JSON.stringify({ type: 'ERROR', code: 'INVALID_JSON', message: 'Invalid JSON frame.' })));
              return;
            }
            const res = await manager.sendInput(sessionId, ownerId!, parsed);
            if (!socket.destroyed) {
              if (res.ok) {
                socket.write(encodeWsTextFrame(JSON.stringify({ type: 'INPUT_ACK', event: res.data })));
              } else {
                socket.write(encodeWsTextFrame(JSON.stringify({ type: 'ERROR', code: res.code, message: res.message })));
              }
            }
          })();
        }
      }
    });
  });

  const close = async () => {
    for (const sock of activeWsSockets) {
      sock.destroy();
    }
    activeWsSockets.clear();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { server, manager, tickets, close };
}

// Run standalone only when executed directly inside Docker or Node CLI.
const isMainModule =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMainModule) {
  const port = Number(process.env.EMULATOR_PORT ?? '8787');
  const host = process.env.EMULATOR_HOST ?? '0.0.0.0';
  const pairingToken = process.env.EMULATOR_PAIRING_TOKEN ?? '';
  const allowedOrigins = (process.env.EMULATOR_ALLOWED_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const backend = (process.env.EMULATOR_BACKEND === 'qemu-kvm' ? 'qemu-kvm' : 'redroid') as EmulatorBackendEngine;
  const abis = (process.env.EMULATOR_ABIS ?? 'x86_64,arm64-v8a')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const adbHost = (process.env.EMULATOR_ADB_HOST ?? '').trim();
  const adbEnabled = process.env.EMULATOR_ADB_ENABLE === 'true' && adbHost.length > 0;
  const adbAdapter = adbEnabled
    ? createAdbEmulatorAdapter({
        adbHost,
        frameIntervalMs: Number(process.env.EMULATOR_FRAME_INTERVAL_MS ?? '350'),
      })
    : undefined;

  const { manager, server, close } = createEmulatorGatewayServer({
    pairingToken,
    allowedOrigins,
    backend,
    apiLevel: Number(process.env.EMULATOR_API_LEVEL ?? '34'),
    androidRelease: process.env.EMULATOR_ANDROID_RELEASE ?? '14',
    supportedAbis: abis,
    hasKvmAcceleration: process.env.EMULATOR_HAS_KVM === 'true',
    maxSessions: Number(process.env.EMULATOR_MAX_SESSIONS ?? '2'),
    maxSessionMinutes: Number(process.env.EMULATOR_MAX_SESSION_MINUTES ?? '60'),
    maxApkBytes: Number(process.env.EMULATOR_MAX_APK_BYTES ?? `${200 * 1024 * 1024}`),
    adapter: adbAdapter,
  });

  if (adbAdapter) {
    adbAdapter.setLogcatHandler((sessionId, entry) => {
      manager.appendLogcat(sessionId, entry);
    });
  }

  process.once('SIGTERM', () => {
    void close().finally(() => process.exit(0));
  });
  process.once('SIGINT', () => {
    void close().finally(() => process.exit(0));
  });

  server.listen(port, host, () => {
    console.log(
      `REA emulator gateway listening on ${host}:${port} (backend=${backend}, adb=${adbEnabled ? adbHost : 'unconfigured'})`,
    );
  });
}
