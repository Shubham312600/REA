/**
 * TypeScript adapter bridging Capacitor ReaShizukuPlugin methods into the
 * ShizukuNativeBridge interface consumed by createShizukuProvider().
 *
 * Security invariants:
 * - Exposes zero executeShell or arbitrary command methods.
 * - Re-validates operation IDs and typed arguments before invoking native.
 * - Normalizes native failure payloads into typed errors without leaking internals.
 */

import {
  isRegisteredOperationId,
  validateOperationRequest,
  type RegisteredOperationId,
} from './providers/operationRegistry';
import type {
  ShizukuCapabilityProbeResult,
  ShizukuNativeBridge,
  ShizukuNativeStatus,
} from './providers/shizukuProvider';
import type { LocalExecutionReasonCode } from './executionErrorModel';

export interface NativeReaShizukuPlugin {
  getShizukuStatus(): Promise<{
    installed?: boolean;
    binderAlive?: boolean;
    authorized?: boolean;
    backendUid?: number | null;
    apiVersion?: number | null;
    androidSdk?: number | null;
  }>;
  checkShizukuCapability(options: { operationId: string }): Promise<{
    supported?: boolean;
    reasonCode?: string;
    safeMessage?: string;
  }>;
  invokeRegisteredOperation(options: {
    operationId: string;
    args: Record<string, string | number | boolean>;
    timeoutMs?: number;
    confirmationSatisfied?: boolean;
    highRiskEnabled?: boolean;
    rootModeConfirmed?: boolean;
    strongConfirmPhrase?: string;
  }): Promise<{
    ok?: boolean;
    data?: unknown;
    reasonCode?: string;
    safeMessage?: string;
  }>;
  cancelActiveOperations?(): Promise<{ cancelled?: boolean; inFlightCount?: number }>;
}

export interface ShizukuOperationAuthFlags {
  confirmationSatisfied?: boolean;
  highRiskEnabled?: boolean;
  rootModeConfirmed?: boolean;
  strongConfirmPhrase?: string;
}

const KNOWN_REASON_CODES = new Set<string>([
  'OK',
  'SHIZUKU_NOT_INSTALLED',
  'SHIZUKU_NOT_RUNNING',
  'SHIZUKU_AUTH_REQUIRED',
  'SHIZUKU_BINDER_DEAD',
  'SHIZUKU_UID_UNKNOWN',
  'ROOT_MODE_CONFIRMATION_REQUIRED',
  'HIGH_RISK_OPERATION_DISABLED',
  'CONSENT_REQUIRED',
  'UNKNOWN_OPERATION_ID',
  'FORBIDDEN_PAYLOAD_KEY',
  'INVALID_ARGUMENT',
  'INVALID_PACKAGE_NAME',
  'OUTPUT_LIMIT_EXCEEDED',
  'OPERATION_TIMED_OUT',
  'UNSUPPORTED_ON_DEVICE',
  'NATIVE_BRIDGE_UNAVAILABLE',
  'INTERNAL_ERROR',
]);

function normalizeReasonCode(raw: string | undefined): LocalExecutionReasonCode {
  if (raw && KNOWN_REASON_CODES.has(raw)) {
    return raw as LocalExecutionReasonCode;
  }
  return 'UNSUPPORTED_ON_DEVICE';
}

export function createShizukuNativeBridge(
  plugin: NativeReaShizukuPlugin | null,
  getAuthFlags?: (operationId: RegisteredOperationId) => ShizukuOperationAuthFlags,
): ShizukuNativeBridge | null {
  if (!plugin) return null;

  return {
    async getStatus(): Promise<ShizukuNativeStatus> {
      const raw = await plugin.getShizukuStatus();
      return {
        installed: Boolean(raw.installed),
        binderAlive: Boolean(raw.binderAlive),
        authorized: Boolean(raw.authorized),
        backendUid: typeof raw.backendUid === 'number' ? raw.backendUid : null,
        apiVersion: typeof raw.apiVersion === 'number' ? raw.apiVersion : null,
        androidSdk: typeof raw.androidSdk === 'number' ? raw.androidSdk : null,
      };
    },

    async checkCapability(operationId: RegisteredOperationId): Promise<ShizukuCapabilityProbeResult> {
      if (!isRegisteredOperationId(operationId)) {
        return {
          supported: false,
          reasonCode: 'UNKNOWN_OPERATION_ID',
          safeMessage: 'Operation is not in the approved registry.',
        };
      }
      const res = await plugin.checkShizukuCapability({ operationId });
      return {
        supported: Boolean(res.supported),
        reasonCode: res.reasonCode ? normalizeReasonCode(res.reasonCode) : undefined,
        safeMessage: typeof res.safeMessage === 'string' ? res.safeMessage : undefined,
      };
    },

    async invokeRegisteredOperation(
      operationId: RegisteredOperationId,
      args: Record<string, string | number | boolean>,
      timeoutMs: number,
    ): Promise<unknown> {
      const validated = validateOperationRequest({ operationId, args, timeoutMs });
      if (!validated.ok) {
        const err = new Error(validated.message) as Error & { code?: LocalExecutionReasonCode };
        err.code = validated.code;
        throw err;
      }

      const authFlags = getAuthFlags?.(validated.request.operationId) ?? {};
      const res = await plugin.invokeRegisteredOperation({
        operationId: validated.request.operationId,
        args: validated.request.args,
        timeoutMs: validated.request.timeoutMs,
        confirmationSatisfied: Boolean(authFlags.confirmationSatisfied),
        highRiskEnabled: Boolean(authFlags.highRiskEnabled),
        rootModeConfirmed: Boolean(authFlags.rootModeConfirmed),
        strongConfirmPhrase: authFlags.strongConfirmPhrase,
      });

      if (!res.ok) {
        const err = new Error(res.safeMessage ?? 'Shizuku operation failed.') as Error & {
          code?: LocalExecutionReasonCode;
        };
        err.code = normalizeReasonCode(res.reasonCode);
        throw err;
      }
      return res.data;
    },
  };
}
