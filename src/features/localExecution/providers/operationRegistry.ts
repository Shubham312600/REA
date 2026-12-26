/**
 * Fixed, allowlisted Safe Operation Registry for the REA Local Android Execution Engine.
 *
 * Security invariants:
 * - Zero generic executeShell / command-string APIs exist in this registry or any provider.
 * - Unknown operation IDs and unexpected/prohibited argument keys are always rejected.
 * - Every operation enforces a minimum mode, confirmation tier, timeout, and response byte cap.
 * - Audit records always redact arguments before leaving the execution boundary.
 */

import {
  containsForbiddenLocalExecutionKey,
  isValidAndroidPackageName,
  type CapabilityDescriptor,
  type ExecutionEvidenceType,
  type ExecutionMode,
  type ExecutionProviderId,
  type LocalCapabilityId,
  type LocalOperationResult,
} from '../executionContracts';
import {
  createLocalExecutionError,
  type LocalExecutionReasonCode,
} from '../executionErrorModel';
import { redactObjectForAudit } from '../executionRedaction';

export const REGISTERED_OPERATION_IDS = [
  'PACKAGE_LIST_LAUNCHER_VISIBLE',
  'PACKAGE_GET_DETAILS',
  'PACKAGE_INSTALL_STATUS',
  'PACKAGE_FORCE_STOP_SELECTED',
  'PACKAGE_CLEAR_DATA_SELECTED',
  'LOGCAT_READ_BOUNDED',
  'DEVICE_COMPONENT_STATE_READ',
  'DEVICE_RESOURCE_SNAPSHOT',
] as const;

export type RegisteredOperationId = (typeof REGISTERED_OPERATION_IDS)[number];

export type OperationConfirmationTier = 'NONE' | 'EXPLICIT_CONFIRM' | 'STRONG_CONFIRM';

export interface OperationSpec {
  id: RegisteredOperationId;
  capabilityId: LocalCapabilityId;
  minMode: ExecutionMode;
  confirmation: OperationConfirmationTier;
  disabledByDefault: boolean;
  maxTimeoutMs: number;
  maxResponseBytes: number;
  supportsCancellation: boolean;
  description: string;
  defaultEvidenceType: ExecutionEvidenceType;
}

export const OPERATION_REGISTRY: Readonly<Record<RegisteredOperationId, OperationSpec>> = {
  PACKAGE_LIST_LAUNCHER_VISIBLE: {
    id: 'PACKAGE_LIST_LAUNCHER_VISIBLE',
    capabilityId: 'PACKAGE_LIST_LAUNCHER',
    minMode: 'STANDARD',
    confirmation: 'NONE',
    disabledByDefault: false,
    maxTimeoutMs: 10_000,
    maxResponseBytes: 256 * 1024,
    supportsCancellation: true,
    description: 'List launcher-visible apps exposed by Android package visibility rules.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  PACKAGE_GET_DETAILS: {
    id: 'PACKAGE_GET_DETAILS',
    capabilityId: 'PACKAGE_DETAILS_READ',
    minMode: 'STANDARD',
    confirmation: 'NONE',
    disabledByDefault: false,
    maxTimeoutMs: 8_000,
    maxResponseBytes: 64 * 1024,
    supportsCancellation: true,
    description: 'Read version, SDK, installer, and signer summary for a validated target package.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  PACKAGE_INSTALL_STATUS: {
    id: 'PACKAGE_INSTALL_STATUS',
    capabilityId: 'PACKAGE_INSTALL_STATUS',
    minMode: 'STANDARD',
    confirmation: 'NONE',
    disabledByDefault: false,
    maxTimeoutMs: 8_000,
    maxResponseBytes: 32 * 1024,
    supportsCancellation: false,
    description: 'Inspect status of a PackageInstaller session owned by REA.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  PACKAGE_FORCE_STOP_SELECTED: {
    id: 'PACKAGE_FORCE_STOP_SELECTED',
    capabilityId: 'PACKAGE_FORCE_STOP',
    minMode: 'SHIZUKU_ADB',
    confirmation: 'EXPLICIT_CONFIRM',
    disabledByDefault: false,
    maxTimeoutMs: 10_000,
    maxResponseBytes: 16 * 1024,
    supportsCancellation: false,
    description: 'Force-stop only the explicitly selected target package after user confirmation.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  PACKAGE_CLEAR_DATA_SELECTED: {
    id: 'PACKAGE_CLEAR_DATA_SELECTED',
    capabilityId: 'PACKAGE_CLEAR_DATA',
    minMode: 'SHIZUKU_ADB',
    confirmation: 'STRONG_CONFIRM',
    disabledByDefault: true,
    maxTimeoutMs: 15_000,
    maxResponseBytes: 16 * 1024,
    supportsCancellation: false,
    description: 'High-risk: clear data for the selected target package. Disabled by default.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  LOGCAT_READ_BOUNDED: {
    id: 'LOGCAT_READ_BOUNDED',
    capabilityId: 'LOGCAT_READ_BOUNDED',
    minMode: 'SHIZUKU_ADB',
    confirmation: 'EXPLICIT_CONFIRM',
    disabledByDefault: false,
    maxTimeoutMs: 10_000,
    maxResponseBytes: 128 * 1024,
    supportsCancellation: true,
    description: 'Read a bounded, redacted slice of target-package logs where backend identity permits.',
    defaultEvidenceType: 'OBSERVED_TARGET_APP',
  },
  DEVICE_COMPONENT_STATE_READ: {
    id: 'DEVICE_COMPONENT_STATE_READ',
    capabilityId: 'DEVICE_COMPONENT_STATE_READ',
    minMode: 'SHIZUKU_ADB',
    confirmation: 'NONE',
    disabledByDefault: false,
    maxTimeoutMs: 8_000,
    maxResponseBytes: 64 * 1024,
    supportsCancellation: true,
    description: 'Read enabled/disabled state for a validated component in the selected package.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  DEVICE_RESOURCE_SNAPSHOT: {
    id: 'DEVICE_RESOURCE_SNAPSHOT',
    capabilityId: 'DEVICE_RESOURCE_SNAPSHOT',
    minMode: 'STANDARD',
    confirmation: 'NONE',
    disabledByDefault: false,
    maxTimeoutMs: 5_000,
    maxResponseBytes: 32 * 1024,
    supportsCancellation: false,
    description: 'Read public device RAM/storage and REA JVM heap health metrics.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
};

const OPERATION_SET = new Set<string>(REGISTERED_OPERATION_IDS);

export function isRegisteredOperationId(value: unknown): value is RegisteredOperationId {
  return typeof value === 'string' && OPERATION_SET.has(value);
}

const MODE_RANK: Readonly<Record<ExecutionMode, number>> = {
  STANDARD: 0,
  SHIZUKU_ADB: 1,
  SHIZUKU_ROOT: 2,
};

export function isModeSufficient(activeMode: ExecutionMode, requiredMode: ExecutionMode): boolean {
  return MODE_RANK[activeMode] >= MODE_RANK[requiredMode];
}

export interface ValidatedOperationRequest {
  operationId: RegisteredOperationId;
  args: Record<string, string | number | boolean>;
  timeoutMs: number;
}

export interface OperationExecutionContext {
  confirmationSatisfied?: boolean;
  highRiskEnabled?: boolean;
  rootModeConfirmed?: boolean;
  androidSdk?: number | null;
  now?: () => number;
  onAudit?: (record: OperationAuditRecord) => void;
}

export interface OperationAuditRecord {
  operationId: string;
  provider: ExecutionProviderId;
  mode: ExecutionMode;
  redactedArgs: Record<string, unknown>;
  confirmationSatisfied: boolean;
  outcome: 'ALLOWED' | 'REJECTED' | 'ERROR' | 'UNSUPPORTED';
  reasonCode: LocalExecutionReasonCode;
  timestampMs: number;
}

export interface LocalExecutionProvider {
  readonly providerId: ExecutionProviderId;
  readonly mode: ExecutionMode;
  probeCapability(operationId: RegisteredOperationId, androidSdk?: number | null): Promise<CapabilityDescriptor>;
  execute(
    request: { operationId: string; args?: Record<string, unknown>; timeoutMs?: number },
    context?: OperationExecutionContext,
  ): Promise<LocalOperationResult<unknown>>;
}

const COMPONENT_CLASS_RE = /^\.?[A-Za-z][A-Za-z0-9_.$]{0,200}$/;
const LOG_LEVELS = new Set(['V', 'D', 'I', 'W', 'E', 'F']);

const ALLOWED_KEYS: Readonly<Record<RegisteredOperationId, ReadonlySet<string>>> = {
  PACKAGE_LIST_LAUNCHER_VISIBLE: new Set(['includeSystem']),
  PACKAGE_GET_DETAILS: new Set(['packageName']),
  PACKAGE_INSTALL_STATUS: new Set(['sessionId']),
  PACKAGE_FORCE_STOP_SELECTED: new Set(['packageName']),
  PACKAGE_CLEAR_DATA_SELECTED: new Set(['packageName']),
  LOGCAT_READ_BOUNDED: new Set(['packageName', 'maxLines', 'minLevel']),
  DEVICE_COMPONENT_STATE_READ: new Set(['packageName', 'componentClass']),
  DEVICE_RESOURCE_SNAPSHOT: new Set([]),
};

function rejectUnexpectedKeys(
  args: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): string | null {
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

export type ValidationResult =
  | { ok: true; request: ValidatedOperationRequest; spec: OperationSpec }
  | { ok: false; code: LocalExecutionReasonCode; message: string };

/** Strictly validates operation ID, rejects prohibited/extra keys, and bounds typed arguments. */
export function validateOperationRequest(raw: {
  operationId: string;
  args?: Record<string, unknown>;
  timeoutMs?: number;
}): ValidationResult {
  if (!isRegisteredOperationId(raw.operationId)) {
    return {
      ok: false,
      code: 'UNKNOWN_OPERATION_ID',
      message: `Operation "${String(raw.operationId).slice(0, 64)}" is not in the approved registry.`,
    };
  }
  const spec = OPERATION_REGISTRY[raw.operationId];
  const args = raw.args ?? {};
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return { ok: false, code: 'INVALID_ARGUMENT', message: 'Operation arguments must be an object.' };
  }
  const forbidden = containsForbiddenLocalExecutionKey(args);
  if (forbidden) {
    return {
      ok: false,
      code: 'FORBIDDEN_PAYLOAD_KEY',
      message: `Rejected prohibited field "${forbidden}".`,
    };
  }
  const unexpected = rejectUnexpectedKeys(args, ALLOWED_KEYS[spec.id]);
  if (unexpected) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      message: `Unexpected argument "${unexpected}" for ${spec.id}.`,
    };
  }

  const normalized: Record<string, string | number | boolean> = {};

  if (spec.id === 'PACKAGE_LIST_LAUNCHER_VISIBLE') {
    if (args.includeSystem !== undefined) {
      if (typeof args.includeSystem !== 'boolean') {
        return { ok: false, code: 'INVALID_ARGUMENT', message: 'includeSystem must be a boolean.' };
      }
      normalized.includeSystem = args.includeSystem;
    }
  } else if (spec.id === 'PACKAGE_INSTALL_STATUS') {
    if (
      typeof args.sessionId !== 'number' ||
      !Number.isInteger(args.sessionId) ||
      args.sessionId < 0
    ) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: 'sessionId must be a non-negative integer.' };
    }
    normalized.sessionId = args.sessionId;
  } else if (spec.id !== 'DEVICE_RESOURCE_SNAPSHOT') {
    if (!isValidAndroidPackageName(args.packageName)) {
      return {
        ok: false,
        code: 'INVALID_PACKAGE_NAME',
        message: 'A valid Android package name is required.',
      };
    }
    normalized.packageName = args.packageName.trim();

    if (spec.id === 'LOGCAT_READ_BOUNDED') {
      const rawMax = args.maxLines ?? 100;
      if (typeof rawMax !== 'number' || !Number.isInteger(rawMax) || rawMax < 1 || rawMax > 200) {
        return { ok: false, code: 'INVALID_ARGUMENT', message: 'maxLines must be an integer between 1 and 200.' };
      }
      normalized.maxLines = rawMax;
      if (args.minLevel !== undefined) {
        if (typeof args.minLevel !== 'string' || !LOG_LEVELS.has(args.minLevel)) {
          return { ok: false, code: 'INVALID_ARGUMENT', message: 'minLevel must be one of V, D, I, W, E, F.' };
        }
        normalized.minLevel = args.minLevel;
      }
    }

    if (spec.id === 'DEVICE_COMPONENT_STATE_READ') {
      if (typeof args.componentClass !== 'string' || !COMPONENT_CLASS_RE.test(args.componentClass.trim())) {
        return { ok: false, code: 'INVALID_ARGUMENT', message: 'componentClass must be a valid Android component name.' };
      }
      normalized.componentClass = args.componentClass.trim();
    }
  }

  const requestedTimeout =
    typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
      ? Math.floor(raw.timeoutMs)
      : spec.maxTimeoutMs;
  const timeoutMs = Math.max(500, Math.min(spec.maxTimeoutMs, requestedTimeout));

  return {
    ok: true,
    spec,
    request: { operationId: spec.id, args: normalized, timeoutMs },
  };
}

export function buildOperationAuditRecord(input: {
  operationId: string;
  provider: ExecutionProviderId;
  mode: ExecutionMode;
  args: unknown;
  confirmationSatisfied: boolean;
  outcome: OperationAuditRecord['outcome'];
  reasonCode: LocalExecutionReasonCode;
  timestampMs?: number;
}): OperationAuditRecord {
  const redacted = redactObjectForAudit(input.args);
  return {
    operationId: String(input.operationId).slice(0, 64),
    provider: input.provider,
    mode: input.mode,
    redactedArgs:
      redacted && typeof redacted === 'object' && !Array.isArray(redacted)
        ? (redacted as Record<string, unknown>)
        : {},
    confirmationSatisfied: input.confirmationSatisfied,
    outcome: input.outcome,
    reasonCode: input.reasonCode,
    timestampMs: input.timestampMs ?? Date.now(),
  };
}

export function estimateResponseBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    if (typeof json !== 'string') return 0;
    return new TextEncoder().encode(json).byteLength;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

export function makeFailureResult(input: {
  reasonCode: LocalExecutionReasonCode;
  provider: ExecutionProviderId;
  capability: LocalCapabilityId | string;
  timestampMs: number;
  safeMessage?: string;
}): LocalOperationResult<never> {
  const err = createLocalExecutionError(input.reasonCode, {
    safeMessage: input.safeMessage,
    timestampMs: input.timestampMs,
  });
  return {
    ok: false,
    errorCode: err.code,
    safeMessage: err.safeMessage,
    evidenceType: err.evidenceType,
    provider: input.provider,
    capability: input.capability,
    timestampMs: input.timestampMs,
  };
}

export async function runWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<{ ok: true; value: T } | { ok: false; timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<{ ok: false; timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, timedOut: true }), timeoutMs);
    });
    const result = await Promise.race([
      work.then((value) => ({ ok: true as const, value })),
      timeoutPromise,
    ]);
    return result;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
