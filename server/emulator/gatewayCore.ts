import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_EMULATOR_MAX_SESSION_MINUTES,
  EMULATOR_PROTOCOL_VERSION,
  MAX_EMULATOR_LOG_BUFFER_SIZE,
  MAX_EMULATOR_RECORDING_BYTES,
  MAX_EMULATOR_RECORDING_SECONDS,
  clampNormalizedCoord,
  containsForbiddenEmulatorKey,
  transitionEmulatorState,
  type EmulatorBackendEngine,
  type EmulatorCapabilities,
  type EmulatorCaptureRecord,
  type EmulatorHardwareButton,
  type EmulatorInputEvent,
  type EmulatorLogLevel,
  type EmulatorLogcatEntry,
  type EmulatorSessionRecord,
} from '../../src/features/emulator/emulatorContracts';

export const GATEWAY_VERSION = '1.0.0';
export const DEFAULT_MAX_APK_BYTES = 200 * 1024 * 1024; // 200 MB
export const DEFAULT_MAX_JSON_BYTES = 256 * 1024; // 256 KB
export const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const WS_TICKET_TTL_MS = 30_000;

const PACKAGE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const COMPONENT_NAME_RE = /^\.?[A-Za-z][A-Za-z0-9_.$]*$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const ALLOWED_APK_EXT_RE = /\.(apk|apks|xapk)$/i;
const ALLOWED_BUTTONS = new Set<EmulatorHardwareButton>([
  'BACK',
  'HOME',
  'RECENTS',
  'ROTATE',
  'VOLUME_UP',
  'VOLUME_DOWN',
  'POWER',
]);
const ALLOWED_LOG_LEVELS = new Set<EmulatorLogLevel>(['V', 'D', 'I', 'W', 'E', 'F']);
const CRASH_LINE_RE = /FATAL EXCEPTION|ANR in |AndroidRuntime|Process .* has died|SIGSEGV|SIGABRT/i;

export type GatewayResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; status: number; message: string };

export interface EmulatorStreamFrame {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataBase64: string;
  width: number;
  height: number;
  timestampMs: number;
}

/** Minimal backend contract implemented by real ADB/scrcpy adapters or test doubles. */
export interface EmulatorBackendAdapter {
  readonly connected: boolean;
  boot(sessionId: string): Promise<GatewayResult<{ widthPx: number; heightPx: number }>>;
  installApk(
    sessionId: string,
    input: { fileName: string; apkBytes: Buffer; sha256Hex: string },
  ): Promise<GatewayResult<{ packageName: string | null }>>;
  launch(
    sessionId: string,
    input: { packageName: string; activity: string | null },
  ): Promise<GatewayResult<{ activeActivity: string }>>;
  sendInput(sessionId: string, event: EmulatorInputEvent): Promise<GatewayResult<{ accepted: true }>>;
  captureScreenshot(
    sessionId: string,
  ): Promise<GatewayResult<{ pngBytes: Buffer; width: number | null; height: number | null }>>;
  subscribeFrames?(sessionId: string, cb: (frame: EmulatorStreamFrame) => void): () => void;
  stop(sessionId: string, wipeData: boolean): Promise<GatewayResult<{ stopped: true }>>;
}

/**
 * Fail-closed adapter used when no real Redroid/QEMU container ADB target is wired.
 * Never fabricates boot success, APK installs, screenshots, or input execution.
 */
export function createUnconfiguredAdbAdapter(): EmulatorBackendAdapter {
  const unavailable = (action: string): GatewayResult<never> => ({
    ok: false,
    code: 'EMULATOR_HOST_NOT_CONNECTED',
    status: 503,
    message: `Cannot ${action}: no live Android container/ADB backend is attached to this gateway.`,
  });
  return {
    connected: false,
    async boot() {
      return unavailable('boot emulator');
    },
    async installApk() {
      return unavailable('install APK');
    },
    async launch() {
      return unavailable('launch package');
    },
    async sendInput() {
      return unavailable('forward input');
    },
    async captureScreenshot() {
      return unavailable('capture screenshot');
    },
    async stop() {
      return { ok: true, data: { stopped: true } };
    },
  };
}

/** Constant-time Bearer token check preventing both content and length timing leaks. */
export function verifyGatewayToken(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const providedDigest = createHash('sha256').update(match[1].trim(), 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expectedToken, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/** Strict CORS origin allowlist check (wildcard "*" is always rejected). */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: ReadonlyArray<string>,
): boolean {
  if (!origin) return true; // Non-browser / CLI / native requests without Origin header
  const clean = origin.trim();
  if (!clean || clean === '*') return false;
  return allowedOrigins.some((o) => o !== '*' && o === clean);
}

/** Redacts sensitive secrets, tokens, cookies, and auth headers from log lines. */
export function sanitizeLogLine(raw: string): string {
  return String(raw ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(password|passwd|secret|token|apikey|api_key|authorization|cookie)\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi, '$1=[REDACTED]')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .slice(0, 1200);
}

export function validatePackageName(raw: unknown): GatewayResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID_PACKAGE', status: 400, message: 'Package name must be a string.' };
  }
  const clean = raw.trim();
  if (!clean || clean.length > 200 || !PACKAGE_NAME_RE.test(clean)) {
    return { ok: false, code: 'INVALID_PACKAGE', status: 400, message: 'Invalid Android package name.' };
  }
  return { ok: true, data: clean };
}

export function validateComponentName(raw: unknown): GatewayResult<string | null> {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, data: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID_COMPONENT', status: 400, message: 'Activity name must be a string.' };
  }
  const clean = raw.trim();
  if (clean.length > 256 || !COMPONENT_NAME_RE.test(clean)) {
    return { ok: false, code: 'INVALID_COMPONENT', status: 400, message: 'Invalid Android activity component name.' };
  }
  return { ok: true, data: clean };
}

export function validateApkUploadMeta(input: {
  fileName: unknown;
  sizeBytes: number;
  sha256Hex?: unknown;
  maxBytes?: number;
}): GatewayResult<{ fileName: string; sha256Hex: string | null }> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_APK_BYTES;
  if (typeof input.fileName !== 'string') {
    return { ok: false, code: 'INVALID_FILENAME', status: 400, message: 'APK filename is required.' };
  }
  const fileName = input.fileName.trim();
  if (!fileName || fileName.length > 180) {
    return { ok: false, code: 'INVALID_FILENAME', status: 400, message: 'APK filename length is invalid.' };
  }
  if (
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(fileName)
  ) {
    return { ok: false, code: 'INVALID_FILENAME', status: 400, message: 'APK filename contains disallowed characters.' };
  }
  if (!ALLOWED_APK_EXT_RE.test(fileName)) {
    return { ok: false, code: 'UNSUPPORTED_FORMAT', status: 400, message: 'Only .apk, .apks, and .xapk files are allowed.' };
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, code: 'EMPTY_APK', status: 400, message: 'APK payload must not be empty.' };
  }
  if (input.sizeBytes > maxBytes) {
    return { ok: false, code: 'APK_TOO_LARGE', status: 413, message: `APK exceeds gateway limit of ${maxBytes} bytes.` };
  }
  let sha256Hex: string | null = null;
  if (input.sha256Hex !== undefined && input.sha256Hex !== null && input.sha256Hex !== '') {
    if (typeof input.sha256Hex !== 'string' || !SHA256_RE.test(input.sha256Hex.trim())) {
      return { ok: false, code: 'INVALID_DIGEST', status: 400, message: 'Expected SHA-256 digest must be 64 hex characters.' };
    }
    sha256Hex = input.sha256Hex.trim().toLowerCase();
  }
  return { ok: true, data: { fileName, sha256Hex } };
}

/** Validates and normalizes an allowlisted structured input event from client. */
export function validateInputEvent(raw: unknown): GatewayResult<EmulatorInputEvent> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'Input event must be an object.' };
  }
  const forbidden = containsForbiddenEmulatorKey(raw);
  if (forbidden) {
    return { ok: false, code: 'FORBIDDEN_FIELD', status: 400, message: `Forbidden payload field "${forbidden}".` };
  }
  const obj = raw as Record<string, unknown>;
  const ts = typeof obj.timestampMs === 'number' && Number.isFinite(obj.timestampMs) ? obj.timestampMs : Date.now();

  switch (obj.type) {
    case 'TOUCH': {
      const action = obj.action;
      if (action !== 'DOWN' && action !== 'MOVE' && action !== 'UP' && action !== 'CANCEL') {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'Invalid TOUCH action.' };
      }
      if (typeof obj.x !== 'number' || typeof obj.y !== 'number') {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'TOUCH requires numeric x and y.' };
      }
      return {
        ok: true,
        data: {
          type: 'TOUCH',
          action,
          x: clampNormalizedCoord(obj.x),
          y: clampNormalizedCoord(obj.y),
          pointerId: typeof obj.pointerId === 'number' && Number.isInteger(obj.pointerId) ? Math.max(0, Math.min(9, obj.pointerId)) : 0,
          timestampMs: ts,
        },
      };
    }
    case 'SCROLL': {
      if (
        typeof obj.x !== 'number' ||
        typeof obj.y !== 'number' ||
        typeof obj.deltaX !== 'number' ||
        typeof obj.deltaY !== 'number'
      ) {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'SCROLL requires numeric coordinates and deltas.' };
      }
      const clampDelta = (d: number) => (Number.isFinite(d) ? Math.max(-2000, Math.min(2000, d)) : 0);
      return {
        ok: true,
        data: {
          type: 'SCROLL',
          x: clampNormalizedCoord(obj.x),
          y: clampNormalizedCoord(obj.y),
          deltaX: clampDelta(obj.deltaX),
          deltaY: clampDelta(obj.deltaY),
          timestampMs: ts,
        },
      };
    }
    case 'TEXT': {
      if (typeof obj.text !== 'string' || obj.text.length === 0 || obj.text.length > 512) {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'TEXT must be 1–512 characters.' };
      }
      const cleanText = obj.text.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
      if (!cleanText) {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'TEXT contains only control characters.' };
      }
      return { ok: true, data: { type: 'TEXT', text: cleanText, timestampMs: ts } };
    }
    case 'KEY': {
      if (
        typeof obj.keyCode !== 'string' ||
        !/^[A-Za-z0-9_]{1,40}$/.test(obj.keyCode) ||
        (obj.action !== 'DOWN' && obj.action !== 'UP')
      ) {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'Invalid KEY event.' };
      }
      return { ok: true, data: { type: 'KEY', keyCode: obj.keyCode, action: obj.action, timestampMs: ts } };
    }
    case 'BUTTON': {
      if (typeof obj.button !== 'string' || !ALLOWED_BUTTONS.has(obj.button as EmulatorHardwareButton)) {
        return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'Unsupported hardware button.' };
      }
      return { ok: true, data: { type: 'BUTTON', button: obj.button as EmulatorHardwareButton, timestampMs: ts } };
    }
    default:
      return { ok: false, code: 'INVALID_INPUT', status: 400, message: 'Unsupported input event type.' };
  }
}

/** Per-key sliding-window rate limiter to protect gateway endpoints. */
export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly clock: () => number;

  constructor(options: { maxRequests?: number; windowMs?: number; clock?: () => number } = {}) {
    this.maxRequests = options.maxRequests ?? 120;
    this.windowMs = options.windowMs ?? 60_000;
    this.clock = options.clock ?? (() => Date.now());
  }

  allow(key: string): boolean {
    const now = this.clock();
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((t) => t > cutoff);
    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      return false;
    }
    active.push(now);
    this.buckets.set(key, active);
    return true;
  }
}

/** Single-use short-lived WebSocket upgrade ticket store so pairing tokens stay out of URLs. */
export class WsTicketStore {
  private tickets = new Map<string, { sessionId: string; ownerId: string; expiresAtMs: number }>();
  private readonly ttlMs: number;
  private readonly clock: () => number;

  constructor(options: { ttlMs?: number; clock?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? WS_TICKET_TTL_MS;
    this.clock = options.clock ?? (() => Date.now());
  }

  mint(sessionId: string, ownerId: string): { ticket: string; expiresAtMs: number } {
    this.prune();
    const ticket = randomBytes(24).toString('base64url');
    const expiresAtMs = this.clock() + this.ttlMs;
    this.tickets.set(ticket, { sessionId, ownerId, expiresAtMs });
    return { ticket, expiresAtMs };
  }

  consume(ticket: string, sessionId: string): { ownerId: string } | null {
    this.prune();
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    this.tickets.delete(ticket); // Single-use strictly enforced
    if (entry.sessionId !== sessionId || entry.expiresAtMs <= this.clock()) return null;
    return { ownerId: entry.ownerId };
  }

  private prune(): void {
    const now = this.clock();
    for (const [k, v] of this.tickets.entries()) {
      if (v.expiresAtMs <= now) this.tickets.delete(k);
    }
  }
}

/** RFC 6455 Sec-WebSocket-Accept digest helper. */
export function computeWsAcceptKey(secWebSocketKey: string): string {
  return createHash('sha1').update(`${secWebSocketKey.trim()}${WS_MAGIC_GUID}`).digest('base64');
}

/** Encodes a server-to-client unmasked RFC 6455 text frame. */
export function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  if (len < 126) {
    const header = Buffer.from([0x81, len]);
    return Buffer.concat([header, payload]);
  }
  if (len < 65_536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([header, payload]);
}

export interface DecodedWsFrame {
  opcode: number;
  payload: Buffer;
}

/** Decodes masked or unmasked RFC 6455 client frames from a TCP chunk buffer. */
export function decodeWsClientFrames(
  buffer: Buffer,
  maxPayloadBytes = 64 * 1024,
): { frames: DecodedWsFrame[]; remainder: Buffer; error?: string } {
  const frames: DecodedWsFrame[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(offset + 2);
      if (bigLen > BigInt(maxPayloadBytes)) {
        return { frames, remainder: Buffer.alloc(0), error: 'WebSocket frame exceeds max allowed size.' };
      }
      payloadLen = Number(bigLen);
      headerLen = 10;
    }

    if (payloadLen > maxPayloadBytes) {
      return { frames, remainder: Buffer.alloc(0), error: 'WebSocket frame exceeds max allowed size.' };
    }

    const maskLen = masked ? 4 : 0;
    const totalFrameLen = headerLen + maskLen + payloadLen;
    if (offset + totalFrameLen > buffer.length) break;

    const payloadStart = offset + headerLen + maskLen;
    const payload = Buffer.alloc(payloadLen);
    if (masked) {
      const maskOffset = offset + headerLen;
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[payloadStart + i] ^ buffer[maskOffset + (i % 4)];
      }
    } else {
      buffer.copy(payload, 0, payloadStart, payloadStart + payloadLen);
    }

    frames.push({ opcode, payload });
    offset += totalFrameLen;
  }

  return { frames, remainder: buffer.subarray(offset) };
}

export interface EmulatorSessionManagerOptions {
  hostId?: string;
  backend?: EmulatorBackendEngine;
  apiLevel?: number;
  androidRelease?: string;
  supportedAbis?: string[];
  hasKvmAcceleration?: boolean;
  hasGpuAcceleration?: boolean;
  supportsSplitApks?: boolean;
  supportsRebuildHook?: boolean;
  maxSessions?: number;
  maxSessionMinutes?: number;
  maxApkBytes?: number;
  adapter?: EmulatorBackendAdapter;
  clock?: () => number;
}

interface InternalSession {
  ownerId: string;
  record: EmulatorSessionRecord;
  logBuffer: EmulatorLogcatEntry[];
  nextLogSeq: number;
  captures: EmulatorCaptureRecord[];
  logListeners: Set<(entry: EmulatorLogcatEntry) => void>;
}

/**
 * Authoritative session manager for the self-hosted Docker emulator gateway.
 * Enforces owner isolation, quotas, idle TTL expiry, strict state transitions,
 * bounded logcat ring buffers with redaction, and rollback SHA tracking.
 */
export function createEmulatorSessionManager(options: EmulatorSessionManagerOptions = {}) {
  const hostId = options.hostId ?? 'rea-docker-host';
  const backend: EmulatorBackendEngine = options.backend ?? 'redroid';
  const adapter = options.adapter ?? createUnconfiguredAdbAdapter();
  const maxSessions = options.maxSessions ?? 2;
  const maxSessionMinutes = options.maxSessionMinutes ?? DEFAULT_EMULATOR_MAX_SESSION_MINUTES;
  const maxApkBytes = options.maxApkBytes ?? DEFAULT_MAX_APK_BYTES;
  const clock = options.clock ?? (() => Date.now());
  const sessions = new Map<string, InternalSession>();

  const capabilities: EmulatorCapabilities = {
    protocolVersion: EMULATOR_PROTOCOL_VERSION,
    backend,
    apiLevel: options.apiLevel ?? 34,
    androidRelease: options.androidRelease ?? '14',
    supportedAbis: options.supportedAbis ? [...options.supportedAbis] : ['x86_64', 'arm64-v8a'],
    hasKvmAcceleration: options.hasKvmAcceleration ?? false,
    hasGpuAcceleration: options.hasGpuAcceleration ?? false,
    supportsSplitApks: options.supportsSplitApks ?? true,
    supportsVideoStream: adapter.connected,
    supportsLogcatStream: adapter.connected,
    supportsScreenshots: adapter.connected,
    supportsRecording: adapter.connected,
    supportsRebuildHook: options.supportsRebuildHook ?? false,
    maxSessionMinutes,
    availableRamMb: null,
    availableDiskMb: null,
    gatewayVersion: GATEWAY_VERSION,
  };

  function pruneExpired(): void {
    const now = clock();
    for (const [id, entry] of sessions.entries()) {
      if (entry.record.expiresAtEpochMs <= now && entry.record.state !== 'DISCONNECTED') {
        entry.record.state = 'DISCONNECTED';
        entry.record.updatedAtEpochMs = now;
        entry.record.errorCode = 'SESSION_EXPIRED';
        entry.record.errorMessage = 'Session exceeded maximum lifetime and was automatically stopped.';
        void adapter.stop(id, true);
        entry.logListeners.clear();
      }
    }
  }

  function getOwned(sessionId: string, ownerId: string): GatewayResult<InternalSession> {
    pruneExpired();
    const entry = sessions.get(sessionId);
    if (!entry) {
      return { ok: false, code: 'SESSION_NOT_FOUND', status: 404, message: 'Emulator session not found.' };
    }
    if (entry.ownerId !== ownerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Session belongs to a different owner.' };
    }
    return { ok: true, data: entry };
  }

  function cloneRecord(rec: EmulatorSessionRecord): EmulatorSessionRecord {
    return { ...rec };
  }

  return {
    capabilities,
    adapter,
    maxApkBytes,

    getCapabilities(): EmulatorCapabilities {
      return { ...capabilities, supportedAbis: [...capabilities.supportedAbis] };
    },

    listSessions(ownerId: string): EmulatorSessionRecord[] {
      pruneExpired();
      return Array.from(sessions.values())
        .filter((s) => s.ownerId === ownerId)
        .map((s) => cloneRecord(s.record));
    },

    getSession(sessionId: string, ownerId: string): GatewayResult<EmulatorSessionRecord> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      return { ok: true, data: cloneRecord(owned.data.record) };
    },

    createSession(
      ownerId: string,
      input: { projectId?: unknown; autoReinstallOnSave?: unknown } = {},
    ): GatewayResult<EmulatorSessionRecord> {
      pruneExpired();
      const activeCount = Array.from(sessions.values()).filter(
        (s) => s.record.state !== 'DISCONNECTED',
      ).length;
      if (activeCount >= maxSessions) {
        return {
          ok: false,
          code: 'QUOTA_EXCEEDED',
          status: 429,
          message: `Maximum concurrent emulator sessions (${maxSessions}) reached.`,
        };
      }
      const now = clock();
      const sessionId = `emu_${randomUUID()}`;
      const record: EmulatorSessionRecord = {
        sessionId,
        hostId,
        state: 'PAIRING',
        backend,
        projectId: typeof input.projectId === 'string' ? input.projectId.slice(0, 128) : null,
        packageName: null,
        activeActivity: null,
        activeApkSha256: null,
        previousApkSha256: null,
        previousApkLabel: null,
        orientation: 'portrait',
        widthPx: 1080,
        heightPx: 2400,
        latencyMs: null,
        fps: null,
        autoReinstallOnSave: Boolean(input.autoReinstallOnSave) && capabilities.supportsRebuildHook,
        startedAtEpochMs: now,
        updatedAtEpochMs: now,
        expiresAtEpochMs: now + maxSessionMinutes * 60_000,
        errorCode: null,
        errorMessage: null,
      };
      sessions.set(sessionId, {
        ownerId,
        record,
        logBuffer: [],
        nextLogSeq: 1,
        captures: [],
        logListeners: new Set(),
      });
      return { ok: true, data: cloneRecord(record) };
    },

    async bootSession(sessionId: string, ownerId: string): Promise<GatewayResult<EmulatorSessionRecord>> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      const rec = owned.data.record;
      try {
        rec.state = transitionEmulatorState(rec.state, 'BOOTING');
      } catch (err) {
        return { ok: false, code: 'INVALID_STATE', status: 409, message: err instanceof Error ? err.message : 'Cannot boot session.' };
      }
      rec.updatedAtEpochMs = clock();

      const bootRes = await adapter.boot(sessionId);
      if (!bootRes.ok) {
        rec.state = 'ERROR';
        rec.errorCode = bootRes.code;
        rec.errorMessage = bootRes.message;
        rec.updatedAtEpochMs = clock();
        return bootRes;
      }

      rec.widthPx = bootRes.data.widthPx;
      rec.heightPx = bootRes.data.heightPx;
      rec.state = transitionEmulatorState(rec.state, 'RUNNING');
      rec.errorCode = null;
      rec.errorMessage = null;
      rec.updatedAtEpochMs = clock();
      return { ok: true, data: cloneRecord(rec) };
    },

    async installApk(
      sessionId: string,
      ownerId: string,
      input: { fileName: unknown; apkBytes: Buffer; expectedSha256Hex?: unknown },
    ): Promise<GatewayResult<{ session: EmulatorSessionRecord; sha256Hex: string; packageName: string | null }>> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      const meta = validateApkUploadMeta({
        fileName: input.fileName,
        sizeBytes: input.apkBytes.byteLength,
        sha256Hex: input.expectedSha256Hex,
        maxBytes: maxApkBytes,
      });
      if (!meta.ok) return meta;

      const actualSha = createHash('sha256').update(input.apkBytes).digest('hex');
      if (meta.data.sha256Hex && meta.data.sha256Hex !== actualSha) {
        return {
          ok: false,
          code: 'DIGEST_MISMATCH',
          status: 422,
          message: 'Uploaded APK SHA-256 digest does not match expected value.',
        };
      }

      const rec = owned.data.record;
      const prevState = rec.state;
      try {
        rec.state = transitionEmulatorState(rec.state, 'INSTALLING');
      } catch (err) {
        return { ok: false, code: 'INVALID_STATE', status: 409, message: err instanceof Error ? err.message : 'Session is not ready to install APKs.' };
      }
      rec.updatedAtEpochMs = clock();

      const installRes = await adapter.installApk(sessionId, {
        fileName: meta.data.fileName,
        apkBytes: input.apkBytes,
        sha256Hex: actualSha,
      });
      if (!installRes.ok) {
        rec.state = prevState === 'RUNNING' ? 'RUNNING' : 'ERROR';
        rec.errorCode = installRes.code;
        rec.errorMessage = installRes.message;
        rec.updatedAtEpochMs = clock();
        return installRes;
      }

      if (rec.activeApkSha256 && rec.activeApkSha256 !== actualSha) {
        rec.previousApkSha256 = rec.activeApkSha256;
        rec.previousApkLabel = rec.packageName;
      }
      rec.activeApkSha256 = actualSha;
      if (installRes.data.packageName) {
        rec.packageName = installRes.data.packageName;
      }
      rec.state = transitionEmulatorState(rec.state, 'RUNNING');
      rec.errorCode = null;
      rec.errorMessage = null;
      rec.updatedAtEpochMs = clock();
      return {
        ok: true,
        data: { session: cloneRecord(rec), sha256Hex: actualSha, packageName: rec.packageName },
      };
    },

    async launchPackage(
      sessionId: string,
      ownerId: string,
      input: { packageName: unknown; activity?: unknown },
    ): Promise<GatewayResult<EmulatorSessionRecord>> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      const pkg = validatePackageName(input.packageName);
      if (!pkg.ok) return pkg;
      const activity = validateComponentName(input.activity);
      if (!activity.ok) return activity;

      const rec = owned.data.record;
      if (rec.state !== 'RUNNING') {
        return { ok: false, code: 'INVALID_STATE', status: 409, message: 'Session must be RUNNING before launching an app.' };
      }

      const res = await adapter.launch(sessionId, { packageName: pkg.data, activity: activity.data });
      if (!res.ok) return res;

      rec.packageName = pkg.data;
      rec.activeActivity = res.data.activeActivity;
      rec.updatedAtEpochMs = clock();
      return { ok: true, data: cloneRecord(rec) };
    },

    async sendInput(
      sessionId: string,
      ownerId: string,
      rawEvent: unknown,
    ): Promise<GatewayResult<EmulatorInputEvent>> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      if (owned.data.record.state !== 'RUNNING') {
        return { ok: false, code: 'INVALID_STATE', status: 409, message: 'Session must be RUNNING to accept input.' };
      }
      const validated = validateInputEvent(rawEvent);
      if (!validated.ok) return validated;
      const res = await adapter.sendInput(sessionId, validated.data);
      if (!res.ok) return res;
      if (validated.data.type === 'BUTTON' && validated.data.button === 'ROTATE') {
        owned.data.record.orientation =
          owned.data.record.orientation === 'portrait' ? 'landscape' : 'portrait';
        owned.data.record.updatedAtEpochMs = clock();
      }
      return { ok: true, data: validated.data };
    },

    appendLogcat(
      sessionId: string,
      entry: {
        level: EmulatorLogLevel;
        pid?: number;
        tid?: number;
        tag: string;
        packageName?: string | null;
        message: string;
      },
    ): EmulatorLogcatEntry | null {
      const target = sessions.get(sessionId);
      if (!target) return null;
      const rawMsg = String(entry.message ?? '');
      const cleanMsg = sanitizeLogLine(rawMsg);
      const safeLevel: EmulatorLogLevel = ALLOWED_LOG_LEVELS.has(entry.level) ? entry.level : 'I';
      const item: EmulatorLogcatEntry = {
        seq: target.nextLogSeq++,
        timestampMs: clock(),
        level: safeLevel,
        pid: typeof entry.pid === 'number' && Number.isFinite(entry.pid) ? Math.max(0, Math.floor(entry.pid)) : 0,
        tid: typeof entry.tid === 'number' && Number.isFinite(entry.tid) ? Math.max(0, Math.floor(entry.tid)) : 0,
        tag: sanitizeLogLine(entry.tag).slice(0, 80) || 'AndroidRuntime',
        packageName: entry.packageName ?? target.record.packageName ?? null,
        message: cleanMsg,
        redacted: cleanMsg !== rawMsg,
        isCrashLine: safeLevel === 'F' || CRASH_LINE_RE.test(cleanMsg),
        crashGroupId: null,
      };
      target.logBuffer.push(item);
      if (target.logBuffer.length > MAX_EMULATOR_LOG_BUFFER_SIZE) {
        target.logBuffer.splice(0, target.logBuffer.length - MAX_EMULATOR_LOG_BUFFER_SIZE);
      }
      for (const cb of target.logListeners) {
        cb(item);
      }
      return item;
    },

    getLogcat(
      sessionId: string,
      ownerId: string,
      afterSeq = 0,
    ): GatewayResult<{ entries: EmulatorLogcatEntry[]; latestSeq: number }> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      const safeAfter = Number.isFinite(afterSeq) ? Math.max(0, Math.floor(afterSeq)) : 0;
      const entries = owned.data.logBuffer.filter((e) => e.seq > safeAfter);
      const latestSeq = owned.data.nextLogSeq - 1;
      return { ok: true, data: { entries, latestSeq } };
    },

    subscribeLogcat(
      sessionId: string,
      ownerId: string,
      cb: (entry: EmulatorLogcatEntry) => void,
    ): GatewayResult<() => void> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      owned.data.logListeners.add(cb);
      return {
        ok: true,
        data: () => {
          owned.data.logListeners.delete(cb);
        },
      };
    },

    async captureScreenshot(
      sessionId: string,
      ownerId: string,
    ): Promise<GatewayResult<{ pngBytes: Buffer; record: EmulatorCaptureRecord }>> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      if (owned.data.record.state !== 'RUNNING') {
        return { ok: false, code: 'INVALID_STATE', status: 409, message: 'Session must be RUNNING to capture screenshots.' };
      }
      const res = await adapter.captureScreenshot(sessionId);
      if (!res.ok) return res;
      const sha256Hex = createHash('sha256').update(res.data.pngBytes).digest('hex');
      const record: EmulatorCaptureRecord = {
        id: `cap_${randomUUID()}`,
        sessionId,
        projectId: owned.data.record.projectId ?? 'unassigned',
        packageName: owned.data.record.packageName,
        kind: 'screenshot',
        mimeType: 'image/png',
        byteSize: res.data.pngBytes.byteLength,
        sha256Hex,
        width: res.data.width,
        height: res.data.height,
        durationMs: null,
        capturedAtEpochMs: clock(),
      };
      owned.data.captures.push(record);
      return { ok: true, data: { pngBytes: res.data.pngBytes, record } };
    },

    recordCaptureMeta(
      sessionId: string,
      ownerId: string,
      input: {
        kind: unknown;
        byteSize: unknown;
        sha256Hex: unknown;
        durationMs?: unknown;
        width?: unknown;
        height?: unknown;
      },
    ): GatewayResult<EmulatorCaptureRecord> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      if (input.kind !== 'screenshot' && input.kind !== 'recording') {
        return { ok: false, code: 'INVALID_CAPTURE', status: 400, message: 'Capture kind must be screenshot or recording.' };
      }
      if (typeof input.byteSize !== 'number' || !Number.isFinite(input.byteSize) || input.byteSize <= 0 || input.byteSize > MAX_EMULATOR_RECORDING_BYTES) {
        return { ok: false, code: 'CAPTURE_LIMIT_EXCEEDED', status: 413, message: 'Capture size exceeds allowed limit.' };
      }
      if (typeof input.sha256Hex !== 'string' || !SHA256_RE.test(input.sha256Hex)) {
        return { ok: false, code: 'INVALID_DIGEST', status: 400, message: 'Capture SHA-256 digest is invalid.' };
      }
      const durationMs =
        typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
          ? input.durationMs
          : null;
      if (durationMs !== null && (durationMs < 0 || durationMs > MAX_EMULATOR_RECORDING_SECONDS * 1000)) {
        return { ok: false, code: 'CAPTURE_LIMIT_EXCEEDED', status: 413, message: `Recording exceeds max ${MAX_EMULATOR_RECORDING_SECONDS}s limit.` };
      }
      const record: EmulatorCaptureRecord = {
        id: `cap_${randomUUID()}`,
        sessionId,
        projectId: owned.data.record.projectId ?? 'unassigned',
        packageName: owned.data.record.packageName,
        kind: input.kind,
        mimeType: input.kind === 'screenshot' ? 'image/png' : 'video/webm',
        byteSize: Math.floor(input.byteSize),
        sha256Hex: input.sha256Hex.toLowerCase(),
        width: typeof input.width === 'number' && Number.isFinite(input.width) ? Math.floor(input.width) : null,
        height: typeof input.height === 'number' && Number.isFinite(input.height) ? Math.floor(input.height) : null,
        durationMs: durationMs === null ? null : Math.floor(durationMs),
        capturedAtEpochMs: clock(),
      };
      owned.data.captures.push(record);
      return { ok: true, data: record };
    },

    async stopSession(
      sessionId: string,
      ownerId: string,
      wipeData = false,
    ): Promise<GatewayResult<EmulatorSessionRecord>> {
      const owned = getOwned(sessionId, ownerId);
      if (!owned.ok) return owned;
      const rec = owned.data.record;
      if (rec.state !== 'DISCONNECTED') {
        if (rec.state !== 'STOPPING' && rec.state !== 'PAIRING') {
          rec.state = transitionEmulatorState(rec.state, 'STOPPING');
        }
        await adapter.stop(sessionId, wipeData);
        rec.state = 'DISCONNECTED';
        rec.updatedAtEpochMs = clock();
      }
      if (wipeData) {
        owned.data.logBuffer.length = 0;
        owned.data.captures.length = 0;
        rec.activeApkSha256 = null;
        rec.previousApkSha256 = null;
        rec.previousApkLabel = null;
        rec.packageName = null;
        rec.activeActivity = null;
      }
      owned.data.logListeners.clear();
      return { ok: true, data: cloneRecord(rec) };
    },
  };
}
