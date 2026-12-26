/**
 * Authoritative contracts for connecting REA (Web Browser & Capacitor Android)
 * to a self-hosted Docker Android emulator gateway (Redroid default / QEMU-KVM optional).
 *
 * Security invariants:
 * - No auth/pairing tokens may ever be written to localStorage, sessionStorage, or logs.
 * - Client never sends raw shell/adb/docker commands; only allowlisted structured actions.
 * - URL validation blocks dangerous schemes, embedded credentials, and cloud metadata IPs.
 */

export const EMULATOR_PROTOCOL_VERSION = 1;
export const DEFAULT_EMULATOR_MAX_SESSION_MINUTES = 60;
export const MAX_EMULATOR_LOG_BUFFER_SIZE = 2000;
export const MAX_EMULATOR_RECORDING_SECONDS = 120;
export const MAX_EMULATOR_RECORDING_BYTES = 50 * 1024 * 1024; // 50 MB

export type EmulatorBackendEngine = 'redroid' | 'qemu-kvm';

export const EMULATOR_SESSION_STATES = [
  'DISCONNECTED',
  'PAIRING',
  'BOOTING',
  'INSTALLING',
  'RUNNING',
  'RECONNECTING',
  'STOPPING',
  'ERROR',
] as const;

export type EmulatorSessionState = (typeof EMULATOR_SESSION_STATES)[number];

export const ALLOWED_EMULATOR_TRANSITIONS: Readonly<
  Record<EmulatorSessionState, ReadonlyArray<EmulatorSessionState>>
> = {
  DISCONNECTED: ['PAIRING', 'BOOTING', 'ERROR'],
  PAIRING: ['DISCONNECTED', 'BOOTING', 'ERROR'],
  BOOTING: ['RUNNING', 'INSTALLING', 'STOPPING', 'ERROR'],
  INSTALLING: ['RUNNING', 'RECONNECTING', 'STOPPING', 'ERROR'],
  RUNNING: ['INSTALLING', 'RECONNECTING', 'STOPPING', 'ERROR'],
  RECONNECTING: ['RUNNING', 'INSTALLING', 'STOPPING', 'ERROR', 'DISCONNECTED'],
  STOPPING: ['DISCONNECTED', 'ERROR'],
  ERROR: ['DISCONNECTED', 'PAIRING', 'BOOTING', 'STOPPING'],
};

export function canTransitionEmulatorState(
  from: EmulatorSessionState,
  to: EmulatorSessionState,
): boolean {
  return ALLOWED_EMULATOR_TRANSITIONS[from].includes(to);
}

export function transitionEmulatorState(
  from: EmulatorSessionState,
  to: EmulatorSessionState,
): EmulatorSessionState {
  if (!canTransitionEmulatorState(from, to)) {
    throw new Error(`Invalid emulator session transition: ${from} -> ${to}`);
  }
  return to;
}

export type EmulatorHardwareButton =
  | 'BACK'
  | 'HOME'
  | 'RECENTS'
  | 'ROTATE'
  | 'VOLUME_UP'
  | 'VOLUME_DOWN'
  | 'POWER';

export type EmulatorInputEvent =
  | {
      type: 'TOUCH';
      action: 'DOWN' | 'MOVE' | 'UP' | 'CANCEL';
      /** Normalized viewport coordinates in [0, 1]. */
      x: number;
      y: number;
      pointerId?: number;
      timestampMs: number;
    }
  | {
      type: 'SCROLL';
      x: number;
      y: number;
      deltaX: number;
      deltaY: number;
      timestampMs: number;
    }
  | {
      type: 'TEXT';
      text: string;
      timestampMs: number;
    }
  | {
      type: 'KEY';
      keyCode: string;
      action: 'DOWN' | 'UP';
      timestampMs: number;
    }
  | {
      type: 'BUTTON';
      button: EmulatorHardwareButton;
      timestampMs: number;
    };

export type EmulatorLogLevel = 'V' | 'D' | 'I' | 'W' | 'E' | 'F';

export interface EmulatorLogcatEntry {
  seq: number;
  timestampMs: number;
  level: EmulatorLogLevel;
  pid: number;
  tid: number;
  tag: string;
  packageName: string | null;
  message: string;
  redacted: boolean;
  isCrashLine: boolean;
  crashGroupId: string | null;
}

export interface EmulatorCaptureRecord {
  id: string;
  sessionId: string;
  projectId: string;
  packageName: string | null;
  kind: 'screenshot' | 'recording';
  mimeType: 'image/png' | 'video/webm';
  byteSize: number;
  sha256Hex: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  capturedAtEpochMs: number;
}

export interface EmulatorCapabilities {
  protocolVersion: number;
  backend: EmulatorBackendEngine;
  apiLevel: number;
  androidRelease: string;
  supportedAbis: string[];
  hasKvmAcceleration: boolean;
  hasGpuAcceleration: boolean;
  supportsSplitApks: boolean;
  supportsVideoStream: boolean;
  supportsLogcatStream: boolean;
  supportsScreenshots: boolean;
  supportsRecording: boolean;
  supportsRebuildHook: boolean;
  maxSessionMinutes: number;
  availableRamMb: number | null;
  availableDiskMb: number | null;
  gatewayVersion: string;
}

/** Non-secret host metadata safe to display in UI and logs. */
export interface EmulatorHostProfile {
  hostId: string;
  label: string;
  baseUrl: string;
  isTls: boolean;
  capabilities: EmulatorCapabilities;
  connectedAtEpochMs: number;
}

export interface EmulatorSessionRecord {
  sessionId: string;
  hostId: string;
  state: EmulatorSessionState;
  backend: EmulatorBackendEngine;
  projectId: string | null;
  packageName: string | null;
  activeActivity: string | null;
  activeApkSha256: string | null;
  previousApkSha256: string | null;
  previousApkLabel: string | null;
  orientation: 'portrait' | 'landscape';
  widthPx: number;
  heightPx: number;
  latencyMs: number | null;
  fps: number | null;
  autoReinstallOnSave: boolean;
  startedAtEpochMs: number;
  updatedAtEpochMs: number;
  expiresAtEpochMs: number;
  errorCode: string | null;
  errorMessage: string | null;
}

export const FORBIDDEN_EMULATOR_PAYLOAD_KEYS = new Set([
  'cmd',
  'command',
  'shell',
  'exec',
  'args',
  'dockerSocket',
  'dockerHost',
  'privileged',
  'env',
  'keystore',
  'keystoreBase64',
  'storePassword',
  'keyPassword',
  'privateKey',
  'password',
  'secret',
]);

export function containsForbiddenEmulatorKey(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenEmulatorKey(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_EMULATOR_PAYLOAD_KEYS.has(k)) return k;
    const nested = containsForbiddenEmulatorKey(v);
    if (nested) return nested;
  }
  return null;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function isPrivateLanIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isMetadataOrLinkLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'metadata.google.internal' || h === 'metadata.goog') return true;
  if (/^169\.254\./.test(h)) return true;
  if (h === '0.0.0.0' || h === '[::]') return true;
  return false;
}

export type EmulatorUrlValidation =
  | { ok: true; normalizedUrl: string; isTls: boolean; isLocalOrLan: boolean }
  | { ok: false; code: 'INVALID_URL' | 'INSECURE_SCHEME' | 'BLOCKED_HOST'; message: string };

/**
 * Validates a user-supplied self-hosted emulator gateway URL.
 * Requires HTTPS for remote hosts; allows plain HTTP only on loopback or
 * explicit opt-in private LAN addresses for local Docker testing.
 */
export function validateEmulatorHostUrl(
  rawUrl: string,
  options: { allowPrivateLanHttp?: boolean } = {},
): EmulatorUrlValidation {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return { ok: false, code: 'INVALID_URL', message: 'Enter an emulator gateway URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: 'INVALID_URL',
      message: 'Gateway URL is not valid (example: https://emulator.example.com or http://127.0.0.1:8787).',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'INVALID_URL',
      message: 'Do not embed credentials in the gateway URL; use the pairing token field instead.',
    };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      code: 'INSECURE_SCHEME',
      message: `Unsupported URL scheme "${parsed.protocol}". Use https:// (or http:// for localhost).`,
    };
  }
  if (isMetadataOrLinkLocalHost(parsed.hostname)) {
    return {
      ok: false,
      code: 'BLOCKED_HOST',
      message: 'Cloud metadata, link-local, and wildcard host addresses are blocked.',
    };
  }
  const loopback = isLoopbackHost(parsed.hostname);
  const privateLan = isPrivateLanIpv4(parsed.hostname);
  if (parsed.protocol === 'http:') {
    const allowedHttp = loopback || (Boolean(options.allowPrivateLanHttp) && privateLan);
    if (!allowedHttp) {
      return {
        ok: false,
        code: 'INSECURE_SCHEME',
        message: 'Plain HTTP is only allowed for localhost (or private LAN when explicitly enabled). Use HTTPS for remote hosts.',
      };
    }
  }
  parsed.hash = '';
  parsed.search = '';
  const normalizedUrl = parsed.toString().replace(/\/+$/, '');
  return {
    ok: true,
    normalizedUrl,
    isTls: parsed.protocol === 'https:',
    isLocalOrLan: loopback || privateLan,
  };
}

export function buildEmulatorWsUrl(baseUrl: string, path: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const wsBase = cleanBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${wsBase}${cleanPath}`;
}

export function clampNormalizedCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export interface EmulatorApkCompatInput {
  minSdk: number | null;
  targetSdk: number | null;
  nativeAbis: string[];
  splitCount: number;
}

export interface EmulatorApkCompatResult {
  compatible: boolean;
  blockers: string[];
  warnings: string[];
  abiMatched: boolean;
  sdkMatched: boolean;
}

/**
 * Compares a project's static manifest/archive traits against the connected
 * live emulator's actual API level, supported ABIs, and split support.
 */
export function evaluateEmulatorApkCompatibility(
  apk: EmulatorApkCompatInput,
  caps: EmulatorCapabilities,
): EmulatorApkCompatResult {
  const blockers: string[] = [];
  const warnings: string[] = [];

  let sdkMatched = true;
  if (apk.minSdk !== null) {
    if (caps.apiLevel < apk.minSdk) {
      sdkMatched = false;
      blockers.push(
        `Emulator API ${caps.apiLevel} (${caps.androidRelease}) is below APK minSdk ${apk.minSdk}.`,
      );
    }
  } else {
    warnings.push('APK minSdk was not decoded; verify compatibility during install.');
  }

  let abiMatched = true;
  if (apk.nativeAbis.length > 0 && caps.supportedAbis.length > 0) {
    abiMatched = apk.nativeAbis.some((abi) => caps.supportedAbis.includes(abi));
    if (!abiMatched) {
      blockers.push(
        `APK native ABIs (${apk.nativeAbis.join(', ')}) do not match emulator ABIs (${caps.supportedAbis.join(', ')}).`,
      );
    }
  } else if (apk.nativeAbis.length > 0) {
    warnings.push('Emulator did not report supported ABIs; native libraries may fail to load.');
  }

  if (apk.splitCount > 1 && !caps.supportsSplitApks) {
    blockers.push('Connected emulator gateway does not support split APK sets (.apks / .xapk).');
  }

  if (!caps.hasKvmAcceleration && caps.backend === 'qemu-kvm') {
    warnings.push('KVM acceleration is disabled on this QEMU host; emulator execution may be slow.');
  }

  return {
    compatible: blockers.length === 0,
    blockers,
    warnings,
    abiMatched,
    sdkMatched,
  };
}
