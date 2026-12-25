/**
 * Strict, fail-closed typed bridge contract between the React workstation UI and
 * an optional future native Android companion/host.
 *
 * Security invariants:
 * - No arbitrary shell execution or generic filesystem commands exist in the allowlist.
 * - Messages must originate from a pinned trusted origin and carry a session token.
 * - Payloads exceeding MAX_BRIDGE_MESSAGE_BYTES are rejected before dispatch.
 * - Rejections never echo raw untrusted payloads into logs.
 */

export const MAX_BRIDGE_MESSAGE_BYTES = 64 * 1024; // 64 KiB cap

export const ALLOWED_NATIVE_BRIDGE_COMMANDS = [
  'GET_CAPABILITY_SNAPSHOT',
  'SAF_PICK_FILE',
  'SAF_GET_PERSISTED_GRANTS',
  'SAF_RELEASE_PERSISTED_GRANT',
  'WORKSPACE_STORAGE_STATUS',
  'WORKSPACE_STAGE_DOCUMENT',
  'WORKSPACE_CANCEL_STAGE',
  'WORKSPACE_RECOVER_JOURNAL',
  'WORKSPACE_LIST_QUARANTINE',
  'WORKSPACE_DELETE_PROJECT',
  'WORKSPACE_SHA256_FILE',
  'EXPORT_WORKSPACE_FILE',
  'PACKAGE_INSTALL_CHECK_PERMISSION',
  'PACKAGE_INSTALL_OPEN_SETTINGS',
  'PACKAGE_INSTALL_COMMIT_SESSION',
  'PACKAGE_INSTALL_GET_STATUS',
  'PACKAGE_INSTALL_LAUNCH_CONFIRMATION',
  'PACKAGE_INSTALL_ABANDON_SESSION',
  'PACKAGE_INSTALL_LIST_SESSIONS',
  'PACKAGE_INSTALL_VERIFY',
  'PACKAGE_INSTALL_LAUNCH_VERIFIED',
  'PACKAGE_INSTALL_GET_CAPABILITIES',
  'PACKAGE_INSTALL_GET_LAST_DIAGNOSTICS',
  'LIST_VISIBLE_APPS',
  'OPEN_APP_DETAILS',
  'REQUEST_LAUNCH_AUTHORIZED_APP',
  'REQUEST_UNINSTALL_APP',
  'IMPORT_SCREENSHOT',
  'GET_NATIVE_DIAGNOSTICS',
] as const;

export type NativeBridgeCommand = (typeof ALLOWED_NATIVE_BRIDGE_COMMANDS)[number];

const COMMAND_SET: ReadonlySet<string> = new Set(ALLOWED_NATIVE_BRIDGE_COMMANDS);

export type ActiveExecutionEngine = 'BROWSER_ONLY' | 'NATIVE_ANDROID_HOST';

export interface NativeHostEnvironmentStatus {
  activeEngine: ActiveExecutionEngine;
  nativeHostAvailable: boolean;
  grantedPermissions: string[];
  unavailableReason: string | null;
}

export interface NativeBridgeRequest {
  protocolVersion: 1;
  requestId: string;
  sessionToken: string;
  origin: string;
  command: NativeBridgeCommand;
  payload?: Record<string, unknown>;
}

export interface NativeBridgeError {
  ok: false;
  code:
    | 'BRIDGE_UNAVAILABLE'
    | 'UNTRUSTED_ORIGIN'
    | 'INVALID_SESSION'
    | 'PAYLOAD_TOO_LARGE'
    | 'MALFORMED_MESSAGE'
    | 'COMMAND_NOT_ALLOWED'
    | 'PERMISSION_DENIED'
    | 'URI_GRANT_REVOKED';
  message: string;
}

export interface NativeBridgeSuccess<T = unknown> {
  ok: true;
  requestId: string;
  command: NativeBridgeCommand;
  data: T;
}

export type NativeBridgeResponse<T = unknown> = NativeBridgeSuccess<T> | NativeBridgeError;

export interface NativeBridgeValidationOptions {
  trustedOrigins: readonly string[];
  expectedSessionToken: string;
  maxBytes?: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasForbiddenKey(obj: unknown, depth = 0): boolean {
  if (depth > 8 || obj === null || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    return obj.some((item) => hasForbiddenKey(item, depth + 1));
  }
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKey((obj as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

/**
 * Reports the active execution engine truthfully. In a standard browser runtime
 * this always returns BROWSER_ONLY with nativeHostAvailable=false.
 */
export function getActiveExecutionEngine(): NativeHostEnvironmentStatus {
  return {
    activeEngine: 'BROWSER_ONLY',
    nativeHostAvailable: false,
    grantedPermissions: [],
    unavailableReason:
      'Running inside a standard browser sandbox. Native Android host capabilities (SAF persisted trees, authorized package launch, MediaProjection) are unavailable.',
  };
}

/**
 * Strictly validates a raw serialized native bridge message against origin pinning,
 * session token binding, byte-size cap, JSON schema, prototype-pollution guards,
 * and command allowlist.
 */
export function validateNativeBridgeMessage(
  rawMessage: string,
  actualOrigin: string,
  options: NativeBridgeValidationOptions,
): { ok: true; request: NativeBridgeRequest } | NativeBridgeError {
  const maxBytes = options.maxBytes ?? MAX_BRIDGE_MESSAGE_BYTES;
  if (typeof rawMessage !== 'string' || rawMessage.length === 0) {
    return {
      ok: false,
      code: 'MALFORMED_MESSAGE',
      message: 'Bridge message must be a non-empty JSON string.',
    };
  }

  const byteLen = new TextEncoder().encode(rawMessage).byteLength;
  if (byteLen > maxBytes) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: `Bridge message exceeds ${maxBytes.toLocaleString()} byte safety cap.`,
    };
  }

  if (!options.trustedOrigins.includes(actualOrigin)) {
    return {
      ok: false,
      code: 'UNTRUSTED_ORIGIN',
      message: 'Bridge message rejected: caller origin is not in the pinned allowlist.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawMessage);
  } catch {
    return {
      ok: false,
      code: 'MALFORMED_MESSAGE',
      message: 'Bridge message failed JSON parsing.',
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      code: 'MALFORMED_MESSAGE',
      message: 'Bridge message root must be a JSON object.',
    };
  }

  if (hasForbiddenKey(parsed)) {
    return {
      ok: false,
      code: 'MALFORMED_MESSAGE',
      message: 'Bridge message rejected: forbidden object key detected.',
    };
  }

  const msg = parsed as Record<string, unknown>;
  if (msg.protocolVersion !== 1 || typeof msg.requestId !== 'string' || msg.requestId.trim().length === 0) {
    return {
      ok: false,
      code: 'MALFORMED_MESSAGE',
      message: 'Bridge message requires protocolVersion=1 and a non-empty requestId.',
    };
  }

  if (typeof msg.sessionToken !== 'string' || msg.sessionToken !== options.expectedSessionToken) {
    return {
      ok: false,
      code: 'INVALID_SESSION',
      message: 'Bridge message rejected: missing or expired session token.',
    };
  }

  if (msg.origin !== actualOrigin) {
    return {
      ok: false,
      code: 'UNTRUSTED_ORIGIN',
      message: 'Bridge message rejected: declared origin does not match caller origin.',
    };
  }

  if (typeof msg.command !== 'string' || !COMMAND_SET.has(msg.command)) {
    return {
      ok: false,
      code: 'COMMAND_NOT_ALLOWED',
      message: 'Bridge message rejected: command is not in the strict allowlist.',
    };
  }

  if (msg.payload !== undefined && (msg.payload === null || typeof msg.payload !== 'object' || Array.isArray(msg.payload))) {
    return {
      ok: false,
      code: 'MALFORMED_MESSAGE',
      message: 'Bridge payload must be an object when provided.',
    };
  }

  return {
    ok: true,
    request: {
      protocolVersion: 1,
      requestId: msg.requestId.trim(),
      sessionToken: msg.sessionToken,
      origin: actualOrigin,
      command: msg.command as NativeBridgeCommand,
      payload: msg.payload as Record<string, unknown> | undefined,
    },
  };
}

/**
 * Default browser-only bridge handler that fails closed with BRIDGE_UNAVAILABLE
 * without affecting static analysis workflows.
 */
export async function invokeBrowserFallbackBridge(
  _command: NativeBridgeCommand,
): Promise<NativeBridgeError> {
  return {
    ok: false,
    code: 'BRIDGE_UNAVAILABLE',
    message: 'Native Android bridge is unavailable in this browser-only workstation.',
  };
}
