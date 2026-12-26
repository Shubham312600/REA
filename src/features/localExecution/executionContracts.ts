/**
 * Authoritative contracts for the REA Local Android Execution Engine.
 *
 * Security invariants:
 * - No arbitrary shell, command, or dynamic-code execution fields are permitted.
 * - All capability descriptors require explicit reason codes, user-action flags,
 *   and honest evidence provenance labels.
 * - Strict Android package-name validation matches native Kotlin checks.
 */

export const LOCAL_EXECUTION_PROTOCOL_VERSION = 1;
export const MAX_PACKAGE_NAME_LENGTH = 255;
export const MAX_SAFE_MESSAGE_LENGTH = 320;
export const MAX_REASON_CODE_LENGTH = 80;

export const EXECUTION_MODES = [
  'STANDARD',
  'SHIZUKU_ADB',
  'SHIZUKU_ROOT',
] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const EXECUTION_SESSION_STATES = [
  'IDLE',
  'PREFLIGHT',
  'AWAITING_INSTALL_CONFIRMATION',
  'INSTALLING',
  'INSTALLED',
  'LAUNCHING',
  'RUNNING',
  'OBSERVING',
  'PAUSED',
  'STOPPING',
  'COMPLETED',
  'FAILED',
] as const;
export type ExecutionSessionState = (typeof EXECUTION_SESSION_STATES)[number];

export const CAPABILITY_STATES = [
  'AVAILABLE',
  'AVAILABLE_WITH_LIMITS',
  'REQUIRES_USER_ACTION',
  'NOT_INSTALLED',
  'SERVICE_NOT_RUNNING',
  'AUTHORIZATION_REQUIRED',
  'UNSUPPORTED_ON_DEVICE',
  'PERMISSION_REVOKED',
  'TEMPORARILY_UNAVAILABLE',
  'ERROR',
] as const;
export type CapabilityState = (typeof CAPABILITY_STATES)[number];

export const TEST_RESULT_STATES = [
  'PASSED',
  'FAILED',
  'BLOCKED_PERMISSION',
  'UNSUPPORTED',
  'TIMED_OUT',
  'CANCELLED',
  'INCONCLUSIVE',
] as const;
export type TestResultState = (typeof TEST_RESULT_STATES)[number];

export const EXECUTION_EVIDENCE_TYPES = [
  'OBSERVED_DEVICE',
  'OBSERVED_TARGET_APP',
  'USER_IMPORTED',
  'STATIC_ANALYSIS',
  'TEST_FIXTURE',
  'INFERRED',
  'UNAVAILABLE',
] as const;
export type ExecutionEvidenceType = (typeof EXECUTION_EVIDENCE_TYPES)[number];

export const EXECUTION_PROVIDERS = [
  'ANDROID_PUBLIC_API',
  'PACKAGE_INSTALLER',
  'ACCESSIBILITY_SERVICE',
  'MEDIA_PROJECTION',
  'SHIZUKU_ADB',
  'SHIZUKU_ROOT',
] as const;
export type ExecutionProviderId = (typeof EXECUTION_PROVIDERS)[number];

export type ShizukuBackendIdentity = 'SHIZUKU_ADB' | 'SHIZUKU_ROOT' | 'UNKNOWN';

export const SHIZUKU_ADB_UID = 2000;
export const SHIZUKU_ROOT_UID = 0;

/** Maps the UID reported by Shizuku.getUid() strictly; unknown UIDs never inherit privileges. */
export function mapShizukuUidToIdentity(uid: number | null | undefined): ShizukuBackendIdentity {
  if (uid === SHIZUKU_ADB_UID) return 'SHIZUKU_ADB';
  if (uid === SHIZUKU_ROOT_UID) return 'SHIZUKU_ROOT';
  return 'UNKNOWN';
}

export const CAPABILITY_IDS = [
  'APK_INSTALL_SINGLE',
  'APK_INSTALL_SPLIT',
  'APP_LAUNCH_EXPORTED',
  'PACKAGE_LIST_LAUNCHER',
  'PACKAGE_LIST_BROAD',
  'PACKAGE_DETAILS_READ',
  'PACKAGE_INSTALL_STATUS',
  'PACKAGE_FORCE_STOP',
  'PACKAGE_CLEAR_DATA',
  'ACCESSIBILITY_AUTOMATION',
  'SCREEN_CAPTURE',
  'LOGCAT_READ_BOUNDED',
  'DEVICE_COMPONENT_STATE_READ',
  'DEVICE_RESOURCE_SNAPSHOT',
  'SHIZUKU_BINDER',
  'SHIZUKU_AUTH',
] as const;
export type LocalCapabilityId = (typeof CAPABILITY_IDS)[number];

export interface CapabilityDescriptor {
  id: LocalCapabilityId | string;
  state: CapabilityState;
  provider: ExecutionProviderId;
  requiredMode: ExecutionMode;
  reasonCode: string;
  safeMessage: string;
  requiresUserAction: boolean;
  lastCheckedAt: string;
  androidSdk: number | null;
  evidenceType: ExecutionEvidenceType;
}

export interface LocalOperationResult<T> {
  ok: boolean;
  data?: T;
  errorCode: string | null;
  safeMessage: string | null;
  evidenceType: ExecutionEvidenceType;
  provider: ExecutionProviderId;
  capability: LocalCapabilityId | string;
  timestampMs: number;
}

export interface LocalTestStepResult {
  stepId: string;
  targetPackage: string;
  operationId: string;
  provider: ExecutionProviderId;
  status: TestResultState;
  startedAtMs: number;
  endedAtMs: number;
  evidenceRefs: string[];
  redactedError: string | null;
  evidenceType: ExecutionEvidenceType;
}

export type LocalHardwareButton = 'BACK' | 'HOME';

export type LocalInputEvent =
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
      type: 'BUTTON';
      button: LocalHardwareButton;
      timestampMs: number;
    };

export interface TargetAppIdentity {
  packageName: string;
  label: string;
  versionName: string | null;
  versionCode: number | null;
  signingCertSha256: string | null;
  hasLauncherActivity: boolean;
}

export interface ExecutionSessionRecord {
  sessionId: string;
  projectId: string | null;
  mode: ExecutionMode;
  state: ExecutionSessionState;
  targetApp: TargetAppIdentity | null;
  stagedApkSha256: string | null;
  installSessionId: number | null;
  screenCaptureActive: boolean;
  accessibilityActive: boolean;
  startedAtMs: number;
  updatedAtMs: number;
  endedAtMs: number | null;
  errorCode: string | null;
  safeErrorMessage: string | null;
  evidenceType: ExecutionEvidenceType;
}

const STRICT_PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const REASON_CODE_RE = /^[A-Z][A-Z0-9_]{1,79}$/;

/** Strict Android applicationId validation aligned with ReaPackageInstallerPlugin.launchInstalledPackage. */
export function isValidAndroidPackageName(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PACKAGE_NAME_LENGTH) return false;
  return STRICT_PACKAGE_NAME_RE.test(trimmed);
}

/** Clamps a coordinate to normalized [0, 1] space; non-finite values safely collapse to 0. */
export function clampNormalizedCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export const FORBIDDEN_LOCAL_EXECUTION_KEYS: ReadonlySet<string> = new Set([
  'cmd',
  'command',
  'shell',
  'shellCommand',
  'exec',
  'rawCommand',
  'su',
  'sudo',
  'args',
  'env',
  'pairingCode',
  'wirelessDebugPort',
  'rootPassword',
  'magiskPassword',
  'keystore',
  'keystoreBase64',
  'storePassword',
  'keyPassword',
  'privateKey',
  'password',
  'secret',
]);

/** Recursively scans a payload object/array for prohibited shell or credential keys. */
export function containsForbiddenLocalExecutionKey(value: unknown, depth = 0): string | null {
  if (depth > 16 || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenLocalExecutionKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_LOCAL_EXECUTION_KEYS.has(key)) return key;
    const childHit = containsForbiddenLocalExecutionKey(nested, depth + 1);
    if (childHit) return childHit;
  }
  return null;
}

const MODE_SET = new Set<string>(EXECUTION_MODES);
const SESSION_STATE_SET = new Set<string>(EXECUTION_SESSION_STATES);
const CAPABILITY_STATE_SET = new Set<string>(CAPABILITY_STATES);
const TEST_RESULT_SET = new Set<string>(TEST_RESULT_STATES);
const EVIDENCE_TYPE_SET = new Set<string>(EXECUTION_EVIDENCE_TYPES);
const PROVIDER_SET = new Set<string>(EXECUTION_PROVIDERS);

export function isExecutionMode(value: unknown): value is ExecutionMode {
  return typeof value === 'string' && MODE_SET.has(value);
}

export function isExecutionSessionState(value: unknown): value is ExecutionSessionState {
  return typeof value === 'string' && SESSION_STATE_SET.has(value);
}

export function isCapabilityState(value: unknown): value is CapabilityState {
  return typeof value === 'string' && CAPABILITY_STATE_SET.has(value);
}

export function isTestResultState(value: unknown): value is TestResultState {
  return typeof value === 'string' && TEST_RESULT_SET.has(value);
}

export function isExecutionEvidenceType(value: unknown): value is ExecutionEvidenceType {
  return typeof value === 'string' && EVIDENCE_TYPE_SET.has(value);
}

export function isExecutionProviderId(value: unknown): value is ExecutionProviderId {
  return typeof value === 'string' && PROVIDER_SET.has(value);
}

export interface CapabilityValidationResult {
  valid: boolean;
  errors: string[];
}

/** Validates a CapabilityDescriptor at runtime so malformed bridge payloads cannot mislead UI. */
export function validateCapabilityDescriptor(raw: unknown): CapabilityValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['Descriptor must be an object.'] };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) {
    errors.push('id must be a non-empty string.');
  }
  if (!isCapabilityState(obj.state)) {
    errors.push(`Invalid capability state: ${String(obj.state)}`);
  }
  if (!isExecutionProviderId(obj.provider)) {
    errors.push(`Invalid provider id: ${String(obj.provider)}`);
  }
  if (!isExecutionMode(obj.requiredMode)) {
    errors.push(`Invalid requiredMode: ${String(obj.requiredMode)}`);
  }
  if (typeof obj.reasonCode !== 'string' || !REASON_CODE_RE.test(obj.reasonCode)) {
    errors.push(`reasonCode must match ${REASON_CODE_RE.source}`);
  }
  if (typeof obj.safeMessage !== 'string' || !obj.safeMessage.trim()) {
    errors.push('safeMessage must be a non-empty string.');
  }
  if (typeof obj.requiresUserAction !== 'boolean') {
    errors.push('requiresUserAction must be a boolean.');
  }
  if (typeof obj.lastCheckedAt !== 'string' || Number.isNaN(Date.parse(obj.lastCheckedAt))) {
    errors.push('lastCheckedAt must be a valid ISO timestamp string.');
  }
  if (obj.androidSdk !== null && (typeof obj.androidSdk !== 'number' || !Number.isInteger(obj.androidSdk) || obj.androidSdk < 1)) {
    errors.push('androidSdk must be null or a positive integer.');
  }
  if (!isExecutionEvidenceType(obj.evidenceType)) {
    errors.push(`Invalid evidenceType: ${String(obj.evidenceType)}`);
  }
  const forbidden = containsForbiddenLocalExecutionKey(obj);
  if (forbidden) {
    errors.push(`Descriptor contains prohibited key: ${forbidden}`);
  }
  return { valid: errors.length === 0, errors };
}

/** Returns true when a capability state represents usable execution (possibly with limits). */
export function isCapabilityUsable(state: CapabilityState): boolean {
  return state === 'AVAILABLE' || state === 'AVAILABLE_WITH_LIMITS';
}

/** Returns true when a session state is terminal. */
export function isTerminalSessionState(state: ExecutionSessionState): boolean {
  return state === 'COMPLETED' || state === 'FAILED';
}
