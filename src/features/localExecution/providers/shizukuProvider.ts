/**
 * Shizuku provider adapter (ADB UID 2000 or optional Root UID 0).
 *
 * Security invariants:
 * - Zero arbitrary shell execution. Only fixed operation IDs in OPERATION_REGISTRY are callable.
 * - Never equates "installed" with "running" or "authorized".
 * - Maps Shizuku UID strictly (2000 -> SHIZUKU_ADB, 0 -> SHIZUKU_ROOT, else UNKNOWN blocked).
 * - Never silently enables root mode; requires explicit rootModeConfirmed === true.
 * - Keeps high-risk operations (PACKAGE_CLEAR_DATA_SELECTED) disabled unless explicitly enabled & confirmed.
 * - Redacts logcat payloads before returning them to callers.
 */

import {
  mapShizukuUidToIdentity,
  type CapabilityDescriptor,
  type ExecutionMode,
  type ExecutionProviderId,
  type LocalOperationResult,
  type ShizukuBackendIdentity,
} from '../executionContracts';
import {
  createLocalExecutionError,
  type LocalExecutionReasonCode,
} from '../executionErrorModel';
import { redactLocalExecutionText } from '../executionRedaction';
import {
  OPERATION_REGISTRY,
  buildOperationAuditRecord,
  estimateResponseBytes,
  makeFailureResult,
  runWithTimeout,
  validateOperationRequest,
  type LocalExecutionProvider,
  type OperationExecutionContext,
  type RegisteredOperationId,
} from './operationRegistry';

export interface ShizukuNativeStatus {
  installed: boolean;
  binderAlive: boolean;
  authorized: boolean;
  backendUid: number | null;
  apiVersion: number | null;
  androidSdk: number | null;
}

export interface ShizukuCapabilityProbeResult {
  supported: boolean;
  reasonCode?: LocalExecutionReasonCode;
  safeMessage?: string;
}

export interface ShizukuNativeBridge {
  getStatus(): Promise<ShizukuNativeStatus>;
  checkCapability(operationId: RegisteredOperationId): Promise<ShizukuCapabilityProbeResult>;
  invokeRegisteredOperation(
    operationId: RegisteredOperationId,
    args: Record<string, string | number | boolean>,
    timeoutMs: number,
  ): Promise<unknown>;
}

function resolveStatusBlocker(status: ShizukuNativeStatus): LocalExecutionReasonCode | null {
  if (!status.installed) return 'SHIZUKU_NOT_INSTALLED';
  if (!status.binderAlive) return 'SHIZUKU_NOT_RUNNING';
  if (!status.authorized) return 'SHIZUKU_AUTH_REQUIRED';
  const identity = mapShizukuUidToIdentity(status.backendUid);
  if (identity === 'UNKNOWN') return 'SHIZUKU_UID_UNKNOWN';
  return null;
}

function sanitizeLogcatPayload(data: unknown): unknown {
  if (typeof data === 'string') {
    return redactLocalExecutionText(data, { maxLength: 64 * 1024 }).text;
  }
  if (Array.isArray(data)) {
    return data.slice(0, 200).map((item) => {
      if (typeof item === 'string') return redactLocalExecutionText(item).text;
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).message === 'string') {
        const rec = item as Record<string, unknown>;
        return {
          ...rec,
          message: redactLocalExecutionText(String(rec.message)).text,
        };
      }
      return item;
    });
  }
  return data;
}

export function createShizukuProvider(
  bridge: ShizukuNativeBridge | null,
  preferredMode: Exclude<ExecutionMode, 'STANDARD'> = 'SHIZUKU_ADB',
): LocalExecutionProvider {
  const defaultProviderId: ExecutionProviderId = preferredMode;

  function activeProviderForIdentity(identity: ShizukuBackendIdentity): ExecutionProviderId {
    return identity === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB';
  }

  return {
    providerId: defaultProviderId,
    mode: preferredMode,

    async probeCapability(
      operationId: RegisteredOperationId,
      androidSdk: number | null = null,
    ): Promise<CapabilityDescriptor> {
      const spec = OPERATION_REGISTRY[operationId];
      const nowIso = new Date().toISOString();

      if (!bridge) {
        const err = createLocalExecutionError('NATIVE_BRIDGE_UNAVAILABLE');
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: defaultProviderId,
          requiredMode: preferredMode,
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: false,
          lastCheckedAt: nowIso,
          androidSdk,
          evidenceType: 'UNAVAILABLE',
        };
      }

      let status: ShizukuNativeStatus;
      try {
        status = await bridge.getStatus();
      } catch {
        const err = createLocalExecutionError('SHIZUKU_BINDER_DEAD');
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: defaultProviderId,
          requiredMode: preferredMode,
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: true,
          lastCheckedAt: nowIso,
          androidSdk,
          evidenceType: 'OBSERVED_DEVICE',
        };
      }

      const sdk = status.androidSdk ?? androidSdk;
      const blocker = resolveStatusBlocker(status);
      if (blocker) {
        const err = createLocalExecutionError(blocker);
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: defaultProviderId,
          requiredMode: preferredMode,
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: err.requiresUserAction,
          lastCheckedAt: nowIso,
          androidSdk: sdk,
          evidenceType: 'OBSERVED_DEVICE',
        };
      }

      const identity = mapShizukuUidToIdentity(status.backendUid);
      const providerId = activeProviderForIdentity(identity);

      if (spec.disabledByDefault) {
        const err = createLocalExecutionError('HIGH_RISK_OPERATION_DISABLED');
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: providerId,
          requiredMode: identity === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: true,
          lastCheckedAt: nowIso,
          androidSdk: sdk,
          evidenceType: 'OBSERVED_DEVICE',
        };
      }

      try {
        const probe = await bridge.checkCapability(operationId);
        if (!probe.supported) {
          const code = probe.reasonCode ?? 'UNSUPPORTED_ON_DEVICE';
          const err = createLocalExecutionError(code, { safeMessage: probe.safeMessage });
          return {
            id: spec.capabilityId,
            state: err.state,
            provider: providerId,
            requiredMode: identity === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
            reasonCode: err.code,
            safeMessage: err.safeMessage,
            requiresUserAction: err.requiresUserAction,
            lastCheckedAt: nowIso,
            androidSdk: sdk,
            evidenceType: 'OBSERVED_DEVICE',
          };
        }
      } catch {
        const err = createLocalExecutionError('SHIZUKU_BINDER_DEAD');
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: providerId,
          requiredMode: identity === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: true,
          lastCheckedAt: nowIso,
          androidSdk: sdk,
          evidenceType: 'OBSERVED_DEVICE',
        };
      }

      return {
        id: spec.capabilityId,
        state: 'AVAILABLE',
        provider: providerId,
        requiredMode: identity === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
        reasonCode: 'OK',
        safeMessage:
          identity === 'SHIZUKU_ROOT'
            ? 'Available via authorized Shizuku root backend (UID 0); allowlisted registry only.'
            : 'Available via authorized Shizuku ADB backend (UID 2000).',
        requiresUserAction: false,
        lastCheckedAt: nowIso,
        androidSdk: sdk,
        evidenceType: 'OBSERVED_DEVICE',
      };
    },

    async execute(rawRequest, context: OperationExecutionContext = {}): Promise<LocalOperationResult<unknown>> {
      const now = context.now ?? (() => Date.now());
      const ts = now();
      const confirmed = Boolean(context.confirmationSatisfied);

      const validation = validateOperationRequest(rawRequest);
      if (!validation.ok) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: rawRequest.operationId,
            provider: defaultProviderId,
            mode: preferredMode,
            args: rawRequest.args,
            confirmationSatisfied: confirmed,
            outcome: 'REJECTED',
            reasonCode: validation.code,
            timestampMs: ts,
          }),
        );
        return makeFailureResult({
          reasonCode: validation.code,
          provider: defaultProviderId,
          capability: rawRequest.operationId,
          timestampMs: ts,
          safeMessage: validation.message,
        });
      }

      const { spec, request } = validation;
      if (!bridge) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: defaultProviderId,
            mode: preferredMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'UNSUPPORTED',
            reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
            timestampMs: ts,
          }),
        );
        return makeFailureResult({
          reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
          provider: defaultProviderId,
          capability: spec.capabilityId,
          timestampMs: ts,
        });
      }

      let status: ShizukuNativeStatus;
      try {
        status = await bridge.getStatus();
      } catch {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: defaultProviderId,
            mode: preferredMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'ERROR',
            reasonCode: 'SHIZUKU_BINDER_DEAD',
            timestampMs: now(),
          }),
        );
        return makeFailureResult({
          reasonCode: 'SHIZUKU_BINDER_DEAD',
          provider: defaultProviderId,
          capability: spec.capabilityId,
          timestampMs: now(),
        });
      }

      const blocker = resolveStatusBlocker(status);
      if (blocker) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: defaultProviderId,
            mode: preferredMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'REJECTED',
            reasonCode: blocker,
            timestampMs: now(),
          }),
        );
        return makeFailureResult({
          reasonCode: blocker,
          provider: defaultProviderId,
          capability: spec.capabilityId,
          timestampMs: now(),
        });
      }

      const identity = mapShizukuUidToIdentity(status.backendUid);
      const activeMode: ExecutionMode = identity === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB';
      const activeProvider = activeProviderForIdentity(identity);

      // Never silently switch to root-backed execution.
      if (identity === 'SHIZUKU_ROOT' && !context.rootModeConfirmed) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: activeProvider,
            mode: activeMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'REJECTED',
            reasonCode: 'ROOT_MODE_CONFIRMATION_REQUIRED',
            timestampMs: now(),
          }),
        );
        return makeFailureResult({
          reasonCode: 'ROOT_MODE_CONFIRMATION_REQUIRED',
          provider: activeProvider,
          capability: spec.capabilityId,
          timestampMs: now(),
        });
      }

      if (spec.disabledByDefault && !context.highRiskEnabled) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: activeProvider,
            mode: activeMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'REJECTED',
            reasonCode: 'HIGH_RISK_OPERATION_DISABLED',
            timestampMs: now(),
          }),
        );
        return makeFailureResult({
          reasonCode: 'HIGH_RISK_OPERATION_DISABLED',
          provider: activeProvider,
          capability: spec.capabilityId,
          timestampMs: now(),
        });
      }

      if (spec.confirmation !== 'NONE' && !confirmed) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: activeProvider,
            mode: activeMode,
            args: request.args,
            confirmationSatisfied: false,
            outcome: 'REJECTED',
            reasonCode: 'CONSENT_REQUIRED',
            timestampMs: now(),
          }),
        );
        return makeFailureResult({
          reasonCode: 'CONSENT_REQUIRED',
          provider: activeProvider,
          capability: spec.capabilityId,
          timestampMs: now(),
        });
      }

      try {
        const probe = await bridge.checkCapability(spec.id);
        if (!probe.supported) {
          const code = probe.reasonCode ?? 'UNSUPPORTED_ON_DEVICE';
          context.onAudit?.(
            buildOperationAuditRecord({
              operationId: spec.id,
              provider: activeProvider,
              mode: activeMode,
              args: request.args,
              confirmationSatisfied: confirmed,
              outcome: 'UNSUPPORTED',
              reasonCode: code,
              timestampMs: now(),
            }),
          );
          return makeFailureResult({
            reasonCode: code,
            provider: activeProvider,
            capability: spec.capabilityId,
            timestampMs: now(),
            safeMessage: probe.safeMessage,
          });
        }

        const raced = await runWithTimeout(
          bridge.invokeRegisteredOperation(spec.id, request.args, request.timeoutMs),
          request.timeoutMs,
        );
        if (!raced.ok) {
          context.onAudit?.(
            buildOperationAuditRecord({
              operationId: spec.id,
              provider: activeProvider,
              mode: activeMode,
              args: request.args,
              confirmationSatisfied: confirmed,
              outcome: 'ERROR',
              reasonCode: 'OPERATION_TIMED_OUT',
              timestampMs: now(),
            }),
          );
          return makeFailureResult({
            reasonCode: 'OPERATION_TIMED_OUT',
            provider: activeProvider,
            capability: spec.capabilityId,
            timestampMs: now(),
          });
        }

        const safeData =
          spec.id === 'LOGCAT_READ_BOUNDED' ? sanitizeLogcatPayload(raced.value) : raced.value;

        if (estimateResponseBytes(safeData) > spec.maxResponseBytes) {
          context.onAudit?.(
            buildOperationAuditRecord({
              operationId: spec.id,
              provider: activeProvider,
              mode: activeMode,
              args: request.args,
              confirmationSatisfied: confirmed,
              outcome: 'ERROR',
              reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
              timestampMs: now(),
            }),
          );
          return makeFailureResult({
            reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
            provider: activeProvider,
            capability: spec.capabilityId,
            timestampMs: now(),
          });
        }

        const doneTs = now();
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: activeProvider,
            mode: activeMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'ALLOWED',
            reasonCode: 'OK',
            timestampMs: doneTs,
          }),
        );
        return {
          ok: true,
          data: safeData,
          errorCode: null,
          safeMessage: null,
          evidenceType: spec.defaultEvidenceType,
          provider: activeProvider,
          capability: spec.capabilityId,
          timestampMs: doneTs,
        };
      } catch {
        const errTs = now();
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: activeProvider,
            mode: activeMode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'ERROR',
            reasonCode: 'SHIZUKU_BINDER_DEAD',
            timestampMs: errTs,
          }),
        );
        return makeFailureResult({
          reasonCode: 'SHIZUKU_BINDER_DEAD',
          provider: activeProvider,
          capability: spec.capabilityId,
          timestampMs: errTs,
        });
      }
    },
  };
}
