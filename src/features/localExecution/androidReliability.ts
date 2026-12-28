/**
 * Android reliability, Shizuku lifecycle, authoritative capability reporting,
 * native plugin diagnostics sanitization, APK import/workspace integrity,
 * package install confirmation, and lifecycle guardrails.
 *
 * Pure TypeScript module (zero DOM, Node, or Capacitor runtime imports) so it
 * can be exercised identically in browser UI, Android WebView, and unit tests.
 */

import {
  CAPABILITY_IDS,
  mapShizukuUidToIdentity,
  type CapabilityDescriptor,
  type ExecutionEvidenceType,
  type ExecutionMode,
  type LocalCapabilityId,
  type ShizukuBackendIdentity,
} from './executionContracts';
import { sanitizeSafeMessage, type LocalExecutionReasonCode } from './executionErrorModel';
import { redactLocalExecutionText } from './executionRedaction';
import type { CapabilityMatrixSnapshot } from './capabilityResolver';
import type { ShizukuNativeStatus } from './providers/shizukuProvider';
import type { PluginHealthRegistrySnapshot } from '../../core/providers/providerContracts';

/* -------------------------------------------------------------------------- */
/* 6.2 Shizuku Lifecycle State Machine                                        */
/* -------------------------------------------------------------------------- */

export const SHIZUKU_LIFECYCLE_STATES = [
  'not_installed',
  'not_running',
  'permission_required',
  'connected',
  'disconnected',
  'unsupported',
] as const;

export type ShizukuLifecycleState = (typeof SHIZUKU_LIFECYCLE_STATES)[number];

export const SHIZUKU_LIFECYCLE_LABELS: Readonly<Record<ShizukuLifecycleState, string>> = {
  not_installed: 'not installed',
  not_running: 'not running',
  permission_required: 'permission required',
  connected: 'connected',
  disconnected: 'disconnected',
  unsupported: 'unsupported',
};

export const SHIZUKU_MIN_SUPPORTED_API_VERSION = 11;
export const SHIZUKU_MIN_SUPPORTED_ANDROID_SDK = 24;

export interface ShizukuLifecycleSnapshot {
  state: ShizukuLifecycleState;
  label: string;
  bridgeAvailable: boolean;
  installed: boolean;
  running: boolean;
  authorized: boolean;
  hadPriorConnection: boolean;
  backendIdentity: ShizukuBackendIdentity;
  backendUid: number | null;
  apiVersion: number | null;
  androidSdk: number | null;
  reasonCode: LocalExecutionReasonCode | 'SHIZUKU_VERSION_INCOMPATIBLE' | 'SHIZUKU_PERMISSION_DENIED' | 'SHIZUKU_PERMISSION_REVOKED' | 'SHIZUKU_DEVICE_REBOOTED' | null;
  safeMessage: string;
  remediation: string;
  canInvokePrivileged: boolean;
  updatedAtIso: string;
}

export type ShizukuLifecycleEvent =
  | {
      type: 'INITIAL_CHECK_RESULT';
      bridgeAvailable: boolean;
      status: ShizukuNativeStatus | null;
      minSupportedApiVersion?: number;
      nowIso?: string;
    }
  | {
      type: 'AUTHORIZATION_GRANTED';
      backendUid: number;
      apiVersion?: number | null;
      androidSdk?: number | null;
      nowIso?: string;
    }
  | { type: 'AUTHORIZATION_DENIED'; nowIso?: string }
  | { type: 'SERVICE_DIED'; nowIso?: string }
  | { type: 'SERVICE_RESTARTED'; authorized?: boolean; backendUid?: number | null; nowIso?: string }
  | { type: 'DEVICE_REBOOTED'; nowIso?: string }
  | { type: 'PERMISSION_REVOKED'; nowIso?: string }
  | {
      type: 'RECONNECTED';
      authorized: boolean;
      backendUid: number | null;
      apiVersion?: number | null;
      androidSdk?: number | null;
      nowIso?: string;
    }
  | { type: 'VERSION_INCOMPATIBLE'; detectedApiVersion: number | null; minSupportedApiVersion?: number; nowIso?: string }
  | { type: 'REQUEST_TIMEOUT'; nowIso?: string }
  | { type: 'USER_CANCELLED'; nowIso?: string };

export function createInitialShizukuLifecycleSnapshot(
  bridgeAvailable: boolean,
  nowIso = new Date().toISOString(),
): ShizukuLifecycleSnapshot {
  if (!bridgeAvailable) {
    return {
      state: 'unsupported',
      label: SHIZUKU_LIFECYCLE_LABELS.unsupported,
      bridgeAvailable: false,
      installed: false,
      running: false,
      authorized: false,
      hadPriorConnection: false,
      backendIdentity: 'UNKNOWN',
      backendUid: null,
      apiVersion: null,
      androidSdk: null,
      reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
      safeMessage: 'Shizuku cannot be observed in a browser sandbox.',
      remediation: 'Open REA inside the installed Android app to inspect Shizuku status.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }
  return {
    state: 'not_running',
    label: SHIZUKU_LIFECYCLE_LABELS.not_running,
    bridgeAvailable: true,
    installed: false,
    running: false,
    authorized: false,
    hadPriorConnection: false,
    backendIdentity: 'UNKNOWN',
    backendUid: null,
    apiVersion: null,
    androidSdk: null,
    reasonCode: null,
    safeMessage: 'Waiting for initial Shizuku availability check.',
    remediation: 'Tap Recheck to probe Shizuku installation, service, and authorization state.',
    canInvokePrivileged: false,
    updatedAtIso: nowIso,
  };
}

/**
 * Derives an honest Shizuku lifecycle state. Crucially, `installed: true`
 * never implies `running` or `authorized`.
 */
export function deriveShizukuLifecycleState(input: {
  bridgeAvailable: boolean;
  status: ShizukuNativeStatus | null;
  hadPriorConnection?: boolean;
  minSupportedApiVersion?: number;
  nowIso?: string;
}): ShizukuLifecycleSnapshot {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const minApi = input.minSupportedApiVersion ?? SHIZUKU_MIN_SUPPORTED_API_VERSION;

  if (!input.bridgeAvailable) {
    return createInitialShizukuLifecycleSnapshot(false, nowIso);
  }

  const s = input.status;
  if (!s) {
    const disconnected = Boolean(input.hadPriorConnection);
    const state: ShizukuLifecycleState = disconnected ? 'disconnected' : 'not_running';
    return {
      state,
      label: SHIZUKU_LIFECYCLE_LABELS[state],
      bridgeAvailable: true,
      installed: disconnected,
      running: false,
      authorized: false,
      hadPriorConnection: disconnected,
      backendIdentity: 'UNKNOWN',
      backendUid: null,
      apiVersion: null,
      androidSdk: null,
      reasonCode: disconnected ? 'SHIZUKU_BINDER_DEAD' : 'SHIZUKU_NOT_RUNNING',
      safeMessage: disconnected
        ? 'Shizuku Binder connection was lost; privileged operations are disabled.'
        : 'Shizuku status has not reported a running service yet.',
      remediation: 'Ensure Shizuku is running and tap Recheck, or continue in Standard mode.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  if (s.androidSdk !== null && s.androidSdk < SHIZUKU_MIN_SUPPORTED_ANDROID_SDK) {
    return {
      state: 'unsupported',
      label: SHIZUKU_LIFECYCLE_LABELS.unsupported,
      bridgeAvailable: true,
      installed: s.installed,
      running: false,
      authorized: false,
      hadPriorConnection: Boolean(input.hadPriorConnection),
      backendIdentity: 'UNKNOWN',
      backendUid: s.backendUid,
      apiVersion: s.apiVersion,
      androidSdk: s.androidSdk,
      reasonCode: 'UNSUPPORTED_ON_DEVICE',
      safeMessage: `Android API ${s.androidSdk} is below the minimum supported SDK ${SHIZUKU_MIN_SUPPORTED_ANDROID_SDK}.`,
      remediation: 'Use static analysis or an Android 7.0+ (API 24+) device for Shizuku integration.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  if (!s.installed) {
    return {
      state: 'not_installed',
      label: SHIZUKU_LIFECYCLE_LABELS.not_installed,
      bridgeAvailable: true,
      installed: false,
      running: false,
      authorized: false,
      hadPriorConnection: false,
      backendIdentity: 'UNKNOWN',
      backendUid: null,
      apiVersion: null,
      androidSdk: s.androidSdk,
      reasonCode: 'SHIZUKU_NOT_INSTALLED',
      safeMessage: 'Shizuku is not installed on this device. Standard Android mode remains usable.',
      remediation: 'Install Shizuku only if you want optional ADB or root-backed capabilities.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  if (s.apiVersion !== null && s.apiVersion < minApi) {
    return {
      state: 'unsupported',
      label: SHIZUKU_LIFECYCLE_LABELS.unsupported,
      bridgeAvailable: true,
      installed: true,
      running: s.binderAlive,
      authorized: false,
      hadPriorConnection: Boolean(input.hadPriorConnection),
      backendIdentity: 'UNKNOWN',
      backendUid: s.backendUid,
      apiVersion: s.apiVersion,
      androidSdk: s.androidSdk,
      reasonCode: 'SHIZUKU_VERSION_INCOMPATIBLE',
      safeMessage: `Detected Shizuku API v${s.apiVersion} is incompatible (requires v${minApi}+).`,
      remediation: 'Update the Shizuku app and restart its service before authorizing REA.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  if (!s.binderAlive) {
    const state: ShizukuLifecycleState = input.hadPriorConnection ? 'disconnected' : 'not_running';
    return {
      state,
      label: SHIZUKU_LIFECYCLE_LABELS[state],
      bridgeAvailable: true,
      installed: true,
      running: false,
      authorized: false,
      hadPriorConnection: Boolean(input.hadPriorConnection),
      backendIdentity: 'UNKNOWN',
      backendUid: null,
      apiVersion: s.apiVersion,
      androidSdk: s.androidSdk,
      reasonCode: input.hadPriorConnection ? 'SHIZUKU_BINDER_DEAD' : 'SHIZUKU_NOT_RUNNING',
      safeMessage: input.hadPriorConnection
        ? 'Shizuku disconnected after an earlier session; privileged operations are paused.'
        : 'Shizuku is installed, but its service is not running.',
      remediation: 'Start Shizuku via Wireless debugging or root, then tap Recheck.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  if (!s.authorized) {
    return {
      state: 'permission_required',
      label: SHIZUKU_LIFECYCLE_LABELS.permission_required,
      bridgeAvailable: true,
      installed: true,
      running: true,
      authorized: false,
      hadPriorConnection: Boolean(input.hadPriorConnection),
      backendIdentity: mapShizukuUidToIdentity(s.backendUid),
      backendUid: s.backendUid,
      apiVersion: s.apiVersion,
      androidSdk: s.androidSdk,
      reasonCode: 'SHIZUKU_AUTH_REQUIRED',
      safeMessage: 'Shizuku is running, but REA does not have runtime authorization yet.',
      remediation: 'Approve REA in the Shizuku authorization prompt.',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  const identity = mapShizukuUidToIdentity(s.backendUid);
  if (identity === 'UNKNOWN') {
    return {
      state: 'unsupported',
      label: SHIZUKU_LIFECYCLE_LABELS.unsupported,
      bridgeAvailable: true,
      installed: true,
      running: true,
      authorized: false,
      hadPriorConnection: Boolean(input.hadPriorConnection),
      backendIdentity: 'UNKNOWN',
      backendUid: s.backendUid,
      apiVersion: s.apiVersion,
      androidSdk: s.androidSdk,
      reasonCode: 'SHIZUKU_UID_UNKNOWN',
      safeMessage: 'Shizuku reported an unrecognized backend UID; privileged execution stays blocked.',
      remediation: 'Verify Shizuku is running as ADB (UID 2000) or root (UID 0).',
      canInvokePrivileged: false,
      updatedAtIso: nowIso,
    };
  }

  return {
    state: 'connected',
    label: SHIZUKU_LIFECYCLE_LABELS.connected,
    bridgeAvailable: true,
    installed: true,
    running: true,
    authorized: true,
    hadPriorConnection: true,
    backendIdentity: identity,
    backendUid: s.backendUid,
    apiVersion: s.apiVersion,
    androidSdk: s.androidSdk,
    reasonCode: 'OK',
    safeMessage:
      identity === 'SHIZUKU_ROOT'
        ? 'Connected to Shizuku Root backend (UID 0). Explicit root confirmation is still required per session.'
        : 'Connected to Shizuku ADB backend (UID 2000). Allowlisted operations only.',
    remediation: 'No action required.',
    canInvokePrivileged: true,
    updatedAtIso: nowIso,
  };
}

export function transitionShizukuLifecycle(
  current: ShizukuLifecycleSnapshot,
  event: ShizukuLifecycleEvent,
): ShizukuLifecycleSnapshot {
  const nowIso = event.nowIso ?? new Date().toISOString();

  switch (event.type) {
    case 'INITIAL_CHECK_RESULT':
      return deriveShizukuLifecycleState({
        bridgeAvailable: event.bridgeAvailable,
        status: event.status,
        hadPriorConnection: current.hadPriorConnection,
        minSupportedApiVersion: event.minSupportedApiVersion,
        nowIso,
      });

    case 'AUTHORIZATION_GRANTED':
      return deriveShizukuLifecycleState({
        bridgeAvailable: current.bridgeAvailable,
        status: {
          installed: true,
          binderAlive: true,
          authorized: true,
          backendUid: event.backendUid,
          apiVersion: event.apiVersion ?? current.apiVersion,
          androidSdk: event.androidSdk ?? current.androidSdk,
        },
        hadPriorConnection: true,
        nowIso,
      });

    case 'AUTHORIZATION_DENIED':
      return {
        ...current,
        state: current.bridgeAvailable ? 'permission_required' : 'unsupported',
        label: current.bridgeAvailable
          ? SHIZUKU_LIFECYCLE_LABELS.permission_required
          : SHIZUKU_LIFECYCLE_LABELS.unsupported,
        authorized: false,
        canInvokePrivileged: false,
        reasonCode: 'SHIZUKU_PERMISSION_DENIED',
        safeMessage: 'Shizuku authorization was denied. Standard Android mode remains available.',
        remediation: 'Request authorization again inside Shizuku if you want privileged operations.',
        updatedAtIso: nowIso,
      };

    case 'PERMISSION_REVOKED':
      return {
        ...current,
        state: current.bridgeAvailable ? 'permission_required' : 'unsupported',
        label: current.bridgeAvailable
          ? SHIZUKU_LIFECYCLE_LABELS.permission_required
          : SHIZUKU_LIFECYCLE_LABELS.unsupported,
        authorized: false,
        canInvokePrivileged: false,
        reasonCode: 'SHIZUKU_PERMISSION_REVOKED',
        safeMessage: 'Shizuku authorization was revoked; privileged operations stopped safely.',
        remediation: 'Re-authorize REA in Shizuku or continue in Standard mode.',
        updatedAtIso: nowIso,
      };

    case 'SERVICE_DIED':
      return {
        ...current,
        state: current.bridgeAvailable ? 'disconnected' : 'unsupported',
        label: current.bridgeAvailable
          ? SHIZUKU_LIFECYCLE_LABELS.disconnected
          : SHIZUKU_LIFECYCLE_LABELS.unsupported,
        running: false,
        authorized: false,
        hadPriorConnection: current.hadPriorConnection || current.state === 'connected',
        canInvokePrivileged: false,
        reasonCode: 'SHIZUKU_BINDER_DEAD',
        safeMessage: 'Shizuku service died unexpectedly; active privileged actions were halted.',
        remediation: 'Restart the Shizuku service and tap Recheck to reconnect.',
        updatedAtIso: nowIso,
      };

    case 'DEVICE_REBOOTED':
      return {
        ...current,
        state: current.bridgeAvailable
          ? current.installed
            ? 'not_running'
            : 'not_installed'
          : 'unsupported',
        label: current.bridgeAvailable
          ? current.installed
            ? SHIZUKU_LIFECYCLE_LABELS.not_running
            : SHIZUKU_LIFECYCLE_LABELS.not_installed
          : SHIZUKU_LIFECYCLE_LABELS.unsupported,
        running: false,
        authorized: false,
        canInvokePrivileged: false,
        reasonCode: 'SHIZUKU_DEVICE_REBOOTED',
        safeMessage: 'Device reboot cleared Shizuku runtime state; service must be started again.',
        remediation: 'Start Shizuku after reboot and recheck authorization before running privileged checks.',
        updatedAtIso: nowIso,
      };

    case 'SERVICE_RESTARTED':
      return deriveShizukuLifecycleState({
        bridgeAvailable: current.bridgeAvailable,
        status: {
          installed: true,
          binderAlive: true,
          authorized: Boolean(event.authorized),
          backendUid: event.backendUid ?? current.backendUid,
          apiVersion: current.apiVersion,
          androidSdk: current.androidSdk,
        },
        hadPriorConnection: current.hadPriorConnection,
        nowIso,
      });

    case 'RECONNECTED':
      return deriveShizukuLifecycleState({
        bridgeAvailable: current.bridgeAvailable,
        status: {
          installed: true,
          binderAlive: true,
          authorized: event.authorized,
          backendUid: event.backendUid,
          apiVersion: event.apiVersion ?? current.apiVersion,
          androidSdk: event.androidSdk ?? current.androidSdk,
        },
        hadPriorConnection: true,
        nowIso,
      });

    case 'VERSION_INCOMPATIBLE': {
      const minApi = event.minSupportedApiVersion ?? SHIZUKU_MIN_SUPPORTED_API_VERSION;
      return {
        ...current,
        state: 'unsupported',
        label: SHIZUKU_LIFECYCLE_LABELS.unsupported,
        authorized: false,
        apiVersion: event.detectedApiVersion,
        canInvokePrivileged: false,
        reasonCode: 'SHIZUKU_VERSION_INCOMPATIBLE',
        safeMessage: `Shizuku API v${String(event.detectedApiVersion ?? 'unknown')} is incompatible with minimum v${minApi}.`,
        remediation: 'Update Shizuku to a compatible version before retrying.',
        updatedAtIso: nowIso,
      };
    }

    case 'REQUEST_TIMEOUT':
      return {
        ...current,
        state: current.bridgeAvailable
          ? current.hadPriorConnection
            ? 'disconnected'
            : 'not_running'
          : 'unsupported',
        label: current.bridgeAvailable
          ? current.hadPriorConnection
            ? SHIZUKU_LIFECYCLE_LABELS.disconnected
            : SHIZUKU_LIFECYCLE_LABELS.not_running
          : SHIZUKU_LIFECYCLE_LABELS.unsupported,
        authorized: false,
        canInvokePrivileged: false,
        reasonCode: 'OPERATION_TIMED_OUT',
        safeMessage: 'Shizuku status or authorization request timed out and stopped safely.',
        remediation: 'Verify Shizuku is responsive and retry the check.',
        updatedAtIso: nowIso,
      };

    case 'USER_CANCELLED':
      return {
        ...current,
        state:
          current.state === 'connected'
            ? 'connected'
            : current.bridgeAvailable && current.running
              ? 'permission_required'
              : current.state,
        label:
          current.state === 'connected'
            ? SHIZUKU_LIFECYCLE_LABELS.connected
            : current.bridgeAvailable && current.running
              ? SHIZUKU_LIFECYCLE_LABELS.permission_required
              : current.label,
        reasonCode: 'USER_CANCELLED',
        safeMessage: 'Shizuku operation or authorization request was cancelled by the user.',
        remediation: 'You can retry anytime or continue in Standard Android mode.',
        updatedAtIso: nowIso,
      };
  }
}

/* -------------------------------------------------------------------------- */
/* 6.5 Native Plugin Diagnostics & Identifier Redaction                       */
/* -------------------------------------------------------------------------- */

const SENSITIVE_IDENTIFIER_KEY_PATTERN =
  /^(imei|meid|android_?id|serial|serial_?number|device_?serial|mac|mac_?address|wifi_?mac|bssid|ssid|imsi|sim_?serial|phone_?number|advertising_?id|gaid|oaid|udid|fingerprint_?id|secret|token|password|authorization|api_?key)$/i;

export interface RawNativePluginDiagnosticInput {
  pluginId: string;
  registered: boolean;
  bridgeConnected: boolean;
  supportedMethods: readonly string[];
  permissionState: 'GRANTED' | 'REQUIRED' | 'DENIED' | 'NOT_REQUIRED' | 'UNKNOWN';
  lastSuccessfulInvocationIso?: string | null;
  lastError?: string | null;
  pluginVersion?: string | null;
  contractVersion?: number | null;
  metadata?: Record<string, unknown>;
}

export interface NativePluginDiagnosticEntry {
  pluginId: string;
  registered: boolean;
  bridgeConnected: boolean;
  supportedMethods: string[];
  permissionState: 'GRANTED' | 'REQUIRED' | 'DENIED' | 'NOT_REQUIRED' | 'UNKNOWN';
  lastSuccessfulInvocationIso: string | null;
  lastError: string | null;
  pluginVersion: string | null;
  contractVersion: number | null;
  safeMetadata: Record<string, string | number | boolean | null>;
}

export interface PluginDiagnosticsReport {
  androidApiLevel: number | null;
  appVersion: string;
  bridgeConnected: boolean;
  checkedAtIso: string;
  strippedSensitiveFieldCount: number;
  plugins: NativePluginDiagnosticEntry[];
}

function sanitizeErrorString(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = sanitizeSafeMessage(raw, 240);
  if (!cleaned) return null;
  return redactLocalExecutionText(cleaned, { maxLength: 240 }).text;
}

export function sanitizePluginDiagnosticsReport(input: {
  androidApiLevel: number | null;
  appVersion: string;
  bridgeConnected: boolean;
  checkedAtIso?: string;
  plugins: readonly RawNativePluginDiagnosticInput[];
}): PluginDiagnosticsReport {
  let strippedSensitiveFieldCount = 0;

  const plugins: NativePluginDiagnosticEntry[] = input.plugins.map((plugin) => {
    const safeMetadata: Record<string, string | number | boolean | null> = {};
    if (plugin.metadata && typeof plugin.metadata === 'object') {
      for (const [key, value] of Object.entries(plugin.metadata)) {
        if (SENSITIVE_IDENTIFIER_KEY_PATTERN.test(key.trim())) {
          strippedSensitiveFieldCount += 1;
          continue;
        }
        if (typeof value === 'string') {
          safeMetadata[key] = redactLocalExecutionText(sanitizeSafeMessage(value, 160), { maxLength: 160 }).text;
        } else if (typeof value === 'number' && Number.isFinite(value)) {
          safeMetadata[key] = value;
        } else if (typeof value === 'boolean' || value === null) {
          safeMetadata[key] = value;
        }
      }
    }

    return {
      pluginId: sanitizeSafeMessage(plugin.pluginId, 64),
      registered: Boolean(plugin.registered),
      bridgeConnected: Boolean(plugin.bridgeConnected),
      supportedMethods: plugin.supportedMethods
        .map((m) => sanitizeSafeMessage(m, 64))
        .filter(Boolean)
        .slice(0, 32),
      permissionState: plugin.permissionState,
      lastSuccessfulInvocationIso: plugin.lastSuccessfulInvocationIso ?? null,
      lastError: sanitizeErrorString(plugin.lastError),
      pluginVersion: plugin.pluginVersion ? sanitizeSafeMessage(plugin.pluginVersion, 32) : null,
      contractVersion: typeof plugin.contractVersion === 'number' ? plugin.contractVersion : null,
      safeMetadata,
    };
  });

  return {
    androidApiLevel:
      typeof input.androidApiLevel === 'number' && Number.isInteger(input.androidApiLevel) && input.androidApiLevel > 0
        ? input.androidApiLevel
        : null,
    appVersion: sanitizeSafeMessage(input.appVersion, 32) || 'unknown',
    bridgeConnected: Boolean(input.bridgeConnected),
    checkedAtIso: input.checkedAtIso ?? new Date().toISOString(),
    strippedSensitiveFieldCount,
    plugins,
  };
}

export function buildPluginDiagnosticsFromRegistry(input: {
  registry: PluginHealthRegistrySnapshot | null;
  androidApiLevel: number | null;
  appVersion: string;
  checkedAtIso?: string;
}): PluginDiagnosticsReport {
  const reg = input.registry;
  if (!reg) {
    return sanitizePluginDiagnosticsReport({
      androidApiLevel: input.androidApiLevel,
      appVersion: input.appVersion,
      bridgeConnected: false,
      checkedAtIso: input.checkedAtIso,
      plugins: [],
    });
  }

  const bridgeConnected = reg.activeEngine === 'NATIVE_ANDROID_HOST';
  const rawPlugins: RawNativePluginDiagnosticInput[] = Object.values(reg.plugins).map((p) => {
    const permissionState =
      p.state === 'PERMISSION_REQUIRED'
        ? 'REQUIRED'
        : p.state === 'READY' || p.state === 'DEGRADED'
          ? 'GRANTED'
          : 'UNKNOWN';
    const isError = p.state === 'ERROR' || p.state === 'UNAVAILABLE';
    return {
      pluginId: p.id,
      registered: p.reasonCode !== 'PLUGIN_NOT_REGISTERED' && p.reasonCode !== 'BROWSER_ONLY',
      bridgeConnected: bridgeConnected && p.state !== 'UNSUPPORTED_PLATFORM',
      supportedMethods: p.supportedOperations,
      permissionState,
      lastSuccessfulInvocationIso: p.state === 'READY' ? p.checkedAt : null,
      lastError: isError ? p.safeMessage : null,
      pluginVersion: p.pluginVersion,
      contractVersion: p.contractVersion,
    };
  });

  return sanitizePluginDiagnosticsReport({
    androidApiLevel: input.androidApiLevel,
    appVersion: input.appVersion,
    bridgeConnected,
    checkedAtIso: input.checkedAtIso ?? new Date(reg.checkedAtEpochMs).toISOString(),
    plugins: rawPlugins,
  });
}

/* -------------------------------------------------------------------------- */
/* 6.1 Authoritative Combined Capability Report                               */
/* -------------------------------------------------------------------------- */

export type ExecutionModeTier =
  | 'STANDARD_ANDROID'
  | 'SHIZUKU_ADB_AUTHORIZED'
  | 'SHIZUKU_ROOT_AUTHORIZED';

export type CapabilityAuthorizationState =
  | 'AUTHORIZED'
  | 'REQUIRED'
  | 'DENIED'
  | 'NOT_APPLICABLE'
  | 'UNVERIFIABLE';

export interface AuthoritativeCapabilityEntry {
  id: LocalCapabilityId;
  availability: CapabilityDescriptor['state'];
  requiredAndroidVersion: string;
  requiredPermission: string | null;
  requiresShizuku: boolean;
  requiresRoot: boolean;
  authorizationState: CapabilityAuthorizationState;
  lastCheckedAt: string | null;
  failureReason: string | null;
  remediation: string;
  evidenceType: ExecutionEvidenceType;
}

export interface AuthoritativeCapabilityReport {
  generatedAtIso: string;
  requestedMode: ExecutionMode;
  effectiveMode: ExecutionMode;
  modeTier: ExecutionModeTier;
  shizukuState: ShizukuLifecycleState;
  shizukuLibraryInstalled: boolean;
  shizukuRuntimeAuthorized: boolean;
  bridgeConnected: boolean;
  androidApiLevel: number | null;
  appVersion: string;
  capabilities: AuthoritativeCapabilityEntry[];
}

const CAPABILITY_METADATA: Readonly<
  Record<
    LocalCapabilityId,
    { requiredAndroidVersion: string; requiredPermission: string | null; requiresShizuku: boolean; requiresRoot: boolean }
  >
> = {
  APK_INSTALL_SINGLE: { requiredAndroidVersion: 'Android 8.0+ (API 26+)', requiredPermission: 'REQUEST_INSTALL_PACKAGES', requiresShizuku: false, requiresRoot: false },
  APK_INSTALL_SPLIT: { requiredAndroidVersion: 'Android 8.0+ (API 26+)', requiredPermission: 'REQUEST_INSTALL_PACKAGES', requiresShizuku: false, requiresRoot: false },
  APP_LAUNCH_EXPORTED: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Exported Launcher Activity', requiresShizuku: false, requiresRoot: false },
  PACKAGE_LIST_LAUNCHER: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Package Visibility (<queries>)', requiresShizuku: false, requiresRoot: false },
  PACKAGE_LIST_BROAD: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku ADB/Root', requiresShizuku: true, requiresRoot: false },
  PACKAGE_DETAILS_READ: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Package Visibility (<queries>)', requiresShizuku: false, requiresRoot: false },
  PACKAGE_INSTALL_STATUS: { requiredAndroidVersion: 'Android 8.0+ (API 26+)', requiredPermission: 'REQUEST_INSTALL_PACKAGES', requiresShizuku: false, requiresRoot: false },
  PACKAGE_FORCE_STOP: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku ADB/Root', requiresShizuku: true, requiresRoot: false },
  PACKAGE_CLEAR_DATA: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku + High-Risk Opt-In', requiresShizuku: true, requiresRoot: false },
  ACCESSIBILITY_AUTOMATION: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Accessibility Service', requiresShizuku: false, requiresRoot: false },
  SCREEN_CAPTURE: { requiredAndroidVersion: 'Android 10+ (API 29+)', requiredPermission: 'MediaProjection Consent', requiresShizuku: false, requiresRoot: false },
  LOGCAT_READ_BOUNDED: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku ADB/Root', requiresShizuku: true, requiresRoot: false },
  DEVICE_COMPONENT_STATE_READ: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku ADB/Root', requiresShizuku: true, requiresRoot: false },
  DEVICE_RESOURCE_SNAPSHOT: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: null, requiresShizuku: false, requiresRoot: false },
  SHIZUKU_BINDER: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku Service Running', requiresShizuku: true, requiresRoot: false },
  SHIZUKU_AUTH: { requiredAndroidVersion: 'Android 7.0+ (API 24+)', requiredPermission: 'Shizuku Runtime Authorization', requiresShizuku: true, requiresRoot: false },
};

function remediationForCapability(desc: CapabilityDescriptor, shizuku: ShizukuLifecycleSnapshot): string {
  if (desc.state === 'AVAILABLE' || desc.state === 'AVAILABLE_WITH_LIMITS') {
    return 'No action required.';
  }
  if (desc.reasonCode === 'NATIVE_BRIDGE_UNAVAILABLE') {
    return 'Open this workspace in the installed REA Android app; static analysis works in browser.';
  }
  if (desc.reasonCode === 'SHIZUKU_NOT_INSTALLED' || desc.reasonCode === 'SHIZUKU_NOT_RUNNING' || desc.reasonCode === 'SHIZUKU_AUTH_REQUIRED') {
    return shizuku.remediation;
  }
  if (desc.reasonCode === 'ROOT_MODE_CONFIRMATION_REQUIRED') {
    return 'Explicitly confirm root-backed mode for this session before invoking root operations.';
  }
  if (desc.reasonCode === 'HIGH_RISK_OPERATION_DISABLED') {
    return 'Enable high-risk operations explicitly and confirm the target package.';
  }
  return desc.safeMessage || 'Recheck device capabilities and required permissions.';
}

export function buildAuthoritativeCapabilityReport(input: {
  matrix: CapabilityMatrixSnapshot;
  shizuku: ShizukuLifecycleSnapshot;
  pluginDiagnostics: PluginDiagnosticsReport;
  /** Note: library presence NEVER implies runtime authorization. */
  shizukuLibraryInstalled?: boolean;
  generatedAtIso?: string;
}): AuthoritativeCapabilityReport {
  const { matrix, shizuku, pluginDiagnostics } = input;
  const generatedAtIso = input.generatedAtIso ?? new Date().toISOString();

  // Distinguish the 3 tiers strictly by verified runtime authorization.
  const runtimeAuthorized = shizuku.state === 'connected' && shizuku.authorized;
  const modeTier: ExecutionModeTier =
    runtimeAuthorized && shizuku.backendIdentity === 'SHIZUKU_ROOT' && matrix.effectiveMode === 'SHIZUKU_ROOT'
      ? 'SHIZUKU_ROOT_AUTHORIZED'
      : runtimeAuthorized && shizuku.backendIdentity === 'SHIZUKU_ADB' && matrix.effectiveMode !== 'STANDARD'
        ? 'SHIZUKU_ADB_AUTHORIZED'
        : 'STANDARD_ANDROID';

  const capabilities: AuthoritativeCapabilityEntry[] = CAPABILITY_IDS.map((id) => {
    const desc = matrix.capabilities[id];
    const meta = CAPABILITY_METADATA[id];

    let authorizationState: CapabilityAuthorizationState = 'NOT_APPLICABLE';
    if (!pluginDiagnostics.bridgeConnected && meta.requiresShizuku) {
      authorizationState = 'UNVERIFIABLE';
    } else if (meta.requiresShizuku) {
      if (shizuku.reasonCode === 'SHIZUKU_PERMISSION_DENIED' || shizuku.reasonCode === 'SHIZUKU_PERMISSION_REVOKED') {
        authorizationState = 'DENIED';
      } else if (meta.requiresRoot) {
        authorizationState =
          runtimeAuthorized && shizuku.backendIdentity === 'SHIZUKU_ROOT' && desc.state === 'AVAILABLE'
            ? 'AUTHORIZED'
            : 'REQUIRED';
      } else {
        authorizationState = runtimeAuthorized ? 'AUTHORIZED' : 'REQUIRED';
      }
    } else if (desc.state === 'AUTHORIZATION_REQUIRED' || desc.state === 'REQUIRES_USER_ACTION') {
      authorizationState = 'REQUIRED';
    } else if (desc.state === 'PERMISSION_REVOKED') {
      authorizationState = 'DENIED';
    } else if (desc.state === 'AVAILABLE' || desc.state === 'AVAILABLE_WITH_LIMITS') {
      authorizationState = 'AUTHORIZED';
    }

    return {
      id,
      availability: desc.state,
      requiredAndroidVersion: meta.requiredAndroidVersion,
      requiredPermission: meta.requiredPermission,
      requiresShizuku: meta.requiresShizuku,
      requiresRoot: meta.requiresRoot,
      authorizationState,
      lastCheckedAt: desc.lastCheckedAt,
      failureReason:
        desc.state === 'AVAILABLE' || desc.state === 'AVAILABLE_WITH_LIMITS' ? null : desc.reasonCode,
      remediation: remediationForCapability(desc, shizuku),
      evidenceType: desc.evidenceType,
    };
  });

  return {
    generatedAtIso,
    requestedMode: matrix.requestedMode,
    effectiveMode: matrix.effectiveMode,
    modeTier,
    shizukuState: shizuku.state,
    shizukuLibraryInstalled: Boolean(input.shizukuLibraryInstalled ?? shizuku.installed),
    shizukuRuntimeAuthorized: runtimeAuthorized,
    bridgeConnected: pluginDiagnostics.bridgeConnected,
    androidApiLevel: pluginDiagnostics.androidApiLevel,
    appVersion: pluginDiagnostics.appVersion,
    capabilities,
  };
}

/* -------------------------------------------------------------------------- */
/* 6.3 APK Import & Workspace Integrity Recovery                              */
/* -------------------------------------------------------------------------- */

export interface WorkspaceImportIntegrityInput {
  fileSizeBytes: number;
  freeStorageBytes: number | null;
  archiveFormat: 'APK' | 'APKS' | 'XAPK' | 'APKM' | 'SPLIT_SET' | 'UNKNOWN';
  splitSetCoherent?: boolean;
  duplicateSha256Match?: boolean;
  interruptedImport?: boolean;
  processDeathDuringExtraction?: boolean;
  corruptArchive?: boolean;
  safPermissionRevoked?: boolean;
  stagingReady: boolean;
  atomicPromotionSupported: boolean;
  staleStagingDirs?: readonly string[];
  explicitSourceDeleteRequested?: boolean;
}

export interface WorkspaceImportIntegrityResult {
  canProceed: boolean;
  largeApkWarning: boolean;
  sourceApkDeleted: boolean;
  requiresStagingCleanup: boolean;
  cleanupCandidates: string[];
  blockingReasons: string[];
  warnings: string[];
  recoveryActions: string[];
}

const LARGE_APK_THRESHOLD_BYTES = 250 * 1024 * 1024;
const SAFETY_MARGIN_BYTES = 128 * 1024 * 1024;

export function evaluateWorkspaceImportIntegrity(
  input: WorkspaceImportIntegrityInput,
): WorkspaceImportIntegrityResult {
  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const recoveryActions: string[] = [];
  const cleanupCandidates = [...(input.staleStagingDirs ?? [])];

  const largeApkWarning = input.fileSizeBytes >= LARGE_APK_THRESHOLD_BYTES;
  if (largeApkWarning) {
    warnings.push('Large APK detected (>250 MiB); use streaming import and background extraction.');
  }

  if (input.archiveFormat === 'UNKNOWN') {
    blockingReasons.push('Unsupported archive format.');
    recoveryActions.push('Import a standard APK or coherent split APK bundle (.apks/.xapk/.apkm).');
  } else if (
    (input.archiveFormat === 'APKS' ||
      input.archiveFormat === 'XAPK' ||
      input.archiveFormat === 'APKM' ||
      input.archiveFormat === 'SPLIT_SET') &&
    input.splitSetCoherent === false
  ) {
    blockingReasons.push('Split APK set is incoherent (package name, version, or signer mismatch).');
    recoveryActions.push('Re-export all split APKs from the same build before importing.');
  }

  if (input.corruptArchive) {
    blockingReasons.push('Archive integrity check failed (corrupt ZIP or truncated APK).');
    recoveryActions.push('Re-acquire the source APK and retry import.');
  }

  if (input.safPermissionRevoked) {
    blockingReasons.push('Storage Access Framework (SAF) permission for the source APK was revoked.');
    recoveryActions.push('Re-select the source APK using the Android document picker to restore read access.');
  }

  const estimatedRequiredBytes = Math.max(0, input.fileSizeBytes * 2) + SAFETY_MARGIN_BYTES;
  if (input.freeStorageBytes !== null && input.freeStorageBytes < estimatedRequiredBytes) {
    blockingReasons.push('Insufficient free internal storage for staged extraction and safety margin.');
    recoveryActions.push('Clear derived caches or free device storage before importing.');
  }

  if (input.duplicateSha256Match) {
    warnings.push('An identical APK (matching SHA-256) already exists in your workspace.');
    recoveryActions.push('Open the existing project or import under a new label without deleting the source.');
  }

  const requiresStagingCleanup = Boolean(
    input.interruptedImport || input.processDeathDuringExtraction || cleanupCandidates.length > 0,
  );
  if (input.interruptedImport || input.processDeathDuringExtraction) {
    warnings.push('Previous import or extraction was interrupted before atomic promotion.');
    recoveryActions.push('Clean up orphaned staging directories and restart extraction cleanly.');
  }

  if (!input.stagingReady) {
    blockingReasons.push('Temporary staging directory is not writable.');
    recoveryActions.push('Verify app-private storage availability and retry.');
  }

  if (!input.atomicPromotionSupported) {
    warnings.push('Atomic promotion is unavailable; partial workspace writes will be quarantined on failure.');
  }

  // Invariant: Never delete source APK unless explicitly requested by the user.
  const sourceApkDeleted = Boolean(input.explicitSourceDeleteRequested === true);

  return {
    canProceed: blockingReasons.length === 0,
    largeApkWarning,
    sourceApkDeleted,
    requiresStagingCleanup,
    cleanupCandidates,
    blockingReasons,
    warnings,
    recoveryActions,
  };
}

/* -------------------------------------------------------------------------- */
/* 6.4 Package Installation Confirmation & Outcome Classification             */
/* -------------------------------------------------------------------------- */

export interface InstallConfirmationSummaryInput {
  packageName: string;
  versionName: string | null;
  versionCode: number | null;
  signingCertSha256: string | null;
  installedSigningCertSha256?: string | null;
  requestedPermissions: readonly string[];
  sourceFileName: string;
  shizukuModeRequested: boolean;
  shizukuLifecycleState: ShizukuLifecycleState;
  shizukuAuthorized: boolean;
  unknownSourcesAllowed: boolean | null;
}

export interface InstallConfirmationSummary {
  packageName: string;
  versionLabel: string;
  signingCertSha256: string | null;
  installedSigningCertSha256: string | null;
  signerMismatch: boolean;
  requestedPermissions: string[];
  sourceFileName: string;
  installerType: 'ANDROID_PACKAGE_INSTALLER';
  silentInstallAllowed: false;
  requiresExplicitConfirmation: true;
  shizukuModeRequested: boolean;
  shizukuAuthorized: boolean;
  canProceed: boolean;
  blockers: string[];
  warnings: string[];
  explanation: string;
}

export function buildInstallConfirmationSummary(
  input: InstallConfirmationSummaryInput,
): InstallConfirmationSummary {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!input.packageName || !/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(input.packageName)) {
    blockers.push('Invalid Android package name.');
  }

  if (input.unknownSourcesAllowed === false) {
    blockers.push('Allow "Install unknown apps" for REA in Android Settings before installing.');
  }

  const signerMismatch = Boolean(
    input.signingCertSha256 &&
      input.installedSigningCertSha256 &&
      input.signingCertSha256.toLowerCase() !== input.installedSigningCertSha256.toLowerCase(),
  );
  if (signerMismatch) {
    warnings.push(
      'Signing certificate differs from the currently installed app. Android will reject an in-place update.',
    );
  }

  if (!input.signingCertSha256) {
    warnings.push('APK signing certificate digest is unavailable; verify source origin carefully.');
  }

  if (input.shizukuModeRequested && (!input.shizukuAuthorized || input.shizukuLifecycleState !== 'connected')) {
    blockers.push(
      `Shizuku action blocked because Shizuku is currently ${SHIZUKU_LIFECYCLE_LABELS[input.shizukuLifecycleState]}.`,
    );
  }

  const versionLabel =
    input.versionName && input.versionCode !== null
      ? `${input.versionName} (${input.versionCode})`
      : input.versionName ?? (input.versionCode !== null ? `code ${input.versionCode}` : 'unknown');

  return {
    packageName: input.packageName,
    versionLabel,
    signingCertSha256: input.signingCertSha256,
    installedSigningCertSha256: input.installedSigningCertSha256 ?? null,
    signerMismatch,
    requestedPermissions: input.requestedPermissions.map((p) => sanitizeSafeMessage(p, 120)).filter(Boolean),
    sourceFileName: sanitizeSafeMessage(input.sourceFileName, 160),
    installerType: 'ANDROID_PACKAGE_INSTALLER',
    silentInstallAllowed: false,
    requiresExplicitConfirmation: true,
    shizukuModeRequested: input.shizukuModeRequested,
    shizukuAuthorized: input.shizukuAuthorized && input.shizukuLifecycleState === 'connected',
    canProceed: blockers.length === 0,
    blockers,
    warnings,
    explanation: input.shizukuModeRequested
      ? 'Uses explicit user confirmation and verified Shizuku authorization. Silent installation is never attempted on ordinary Android.'
      : 'Hands off to Android PackageInstaller with explicit user confirmation. Silent installation is never attempted on ordinary Android.',
  };
}

export type ClassifiedInstallOutcome = 'INSTALLED' | 'CANCELLED' | 'FAILED';

export function classifyInstallerOutcome(raw: {
  status: string;
  reasonCode?: string | null;
  message?: string | null;
}): { outcome: ClassifiedInstallOutcome; safeMessage: string } {
  const statusUpper = String(raw.status ?? '').toUpperCase();
  const codeUpper = String(raw.reasonCode ?? '').toUpperCase();
  const msgUpper = String(raw.message ?? '').toUpperCase();

  if (statusUpper === 'SUCCESS' || statusUpper === 'INSTALLED' || codeUpper === 'OK') {
    return {
      outcome: 'INSTALLED',
      safeMessage: 'Android PackageInstaller reported installation completed.',
    };
  }

  if (
    statusUpper === 'CANCELLED' ||
    statusUpper === 'USER_CANCELLED' ||
    statusUpper === 'ABORTED' ||
    codeUpper === 'USER_CANCELLED' ||
    codeUpper === 'STATUS_FAILURE_ABORTED' ||
    msgUpper.includes('CANCEL')
  ) {
    return {
      outcome: 'CANCELLED',
      safeMessage: 'Installation was cancelled by the user (not treated as an installer failure).',
    };
  }

  return {
    outcome: 'FAILED',
    safeMessage:
      sanitizeErrorString(raw.message) ??
      'Android PackageInstaller reported that installation failed.',
  };
}

/* -------------------------------------------------------------------------- */
/* 6.6 Performance & Lifecycle Guardrails                                     */
/* -------------------------------------------------------------------------- */

export interface LifecycleSafetyInput {
  largeApkAnalysis: boolean;
  lowMemoryPressure: boolean;
  lowStorage: boolean;
  appInBackground: boolean;
  activityRecreated: boolean;
  processDeathRestore: boolean;
  batterySaverActive: boolean;
  networkDisconnected: boolean;
  longRunningTaskActive: boolean;
}

export interface LifecycleSafetyDecision {
  runOnBackgroundWorker: boolean;
  throttleLevel: 'NONE' | 'MODERATE' | 'HIGH';
  resumableCheckpointRecommended: boolean;
  cancellableRequired: boolean;
  warnings: string[];
  actions: string[];
}

export function evaluateLifecycleSafety(input: LifecycleSafetyInput): LifecycleSafetyDecision {
  const warnings: string[] = [];
  const actions: string[] = [];
  let throttleLevel: LifecycleSafetyDecision['throttleLevel'] = 'NONE';

  if (input.largeApkAnalysis) {
    warnings.push('Large APK analysis active; keep parsing off the main UI thread.');
    actions.push('Report incremental progress and support cancellation.');
  }

  if (input.lowMemoryPressure) {
    throttleLevel = 'HIGH';
    warnings.push('Device reports low memory pressure.');
    actions.push('Pause secondary caches and reduce concurrent worker operations.');
  } else if (input.batterySaverActive) {
    throttleLevel = 'MODERATE';
    warnings.push('Battery saver or background restriction is active.');
    actions.push('Lower polling cadence and defer non-critical background scans.');
  }

  if (input.lowStorage) {
    warnings.push('Low internal storage detected.');
    actions.push('Block new full extractions until storage or derived cache is reclaimed.');
  }

  if (input.appInBackground) {
    actions.push('Persist active analysis checkpoint while app is backgrounded.');
  }

  if (input.activityRecreated || input.processDeathRestore) {
    actions.push('Restore session state and last completed checkpoint without repeating completed stages.');
  }

  if (input.networkDisconnected) {
    warnings.push('Network unavailable; local static analysis remains functional.');
    actions.push('Pause remote AI/GitHub requests without losing local workspace state.');
  }

  return {
    runOnBackgroundWorker: true,
    throttleLevel,
    resumableCheckpointRecommended: Boolean(
      input.longRunningTaskActive || input.largeApkAnalysis || input.appInBackground || input.processDeathRestore,
    ),
    cancellableRequired: Boolean(input.longRunningTaskActive || input.largeApkAnalysis),
    warnings,
    actions,
  };
}
