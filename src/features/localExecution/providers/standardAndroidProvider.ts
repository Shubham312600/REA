/**
 * Standard Android provider adapter (no Shizuku required).
 *
 * Bridges allowlisted STANDARD-tier operations to the existing Capacitor plugins
 * (ReaInstalledApps, ReaPackageInstaller, ReaDiagnostics) via an injected bridge
 * interface. Fails honestly in browser-only mode or for privileged operations.
 */

import type {
  CapabilityDescriptor,
  LocalOperationResult,
} from '../executionContracts';
import { createLocalExecutionError } from '../executionErrorModel';
import {
  OPERATION_REGISTRY,
  buildOperationAuditRecord,
  estimateResponseBytes,
  isModeSufficient,
  makeFailureResult,
  runWithTimeout,
  validateOperationRequest,
  type LocalExecutionProvider,
  type OperationExecutionContext,
  type RegisteredOperationId,
} from './operationRegistry';

export interface StandardAndroidBridge {
  listVisibleApps(options?: { includeSystem?: boolean }): Promise<unknown>;
  getPackageDetails(packageName: string): Promise<unknown>;
  getInstallSessionStatus(sessionId: number): Promise<unknown>;
  getResourceSnapshot(): Promise<unknown>;
}

export function createStandardAndroidProvider(
  bridge: StandardAndroidBridge | null,
): LocalExecutionProvider {
  const providerId = 'ANDROID_PUBLIC_API' as const;
  const mode = 'STANDARD' as const;

  return {
    providerId,
    mode,

    async probeCapability(
      operationId: RegisteredOperationId,
      androidSdk: number | null = null,
    ): Promise<CapabilityDescriptor> {
      const spec = OPERATION_REGISTRY[operationId];
      const nowIso = new Date().toISOString();

      if (!isModeSufficient(mode, spec.minMode)) {
        const err = createLocalExecutionError('OPERATION_NOT_SUPPORTED_FOR_MODE');
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: providerId,
          requiredMode: spec.minMode,
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: false,
          lastCheckedAt: nowIso,
          androidSdk,
          evidenceType: 'OBSERVED_DEVICE',
        };
      }

      if (!bridge) {
        const err = createLocalExecutionError('NATIVE_BRIDGE_UNAVAILABLE');
        return {
          id: spec.capabilityId,
          state: err.state,
          provider: providerId,
          requiredMode: 'STANDARD',
          reasonCode: err.code,
          safeMessage: err.safeMessage,
          requiresUserAction: false,
          lastCheckedAt: nowIso,
          androidSdk,
          evidenceType: 'UNAVAILABLE',
        };
      }

      if (operationId === 'PACKAGE_LIST_LAUNCHER_VISIBLE') {
        const limited = createLocalExecutionError('PACKAGE_VISIBILITY_LIMITED');
        return {
          id: spec.capabilityId,
          state: 'AVAILABLE_WITH_LIMITS',
          provider: providerId,
          requiredMode: 'STANDARD',
          reasonCode: limited.code,
          safeMessage: limited.safeMessage,
          requiresUserAction: false,
          lastCheckedAt: nowIso,
          androidSdk,
          evidenceType: 'OBSERVED_DEVICE',
        };
      }

      return {
        id: spec.capabilityId,
        state: 'AVAILABLE',
        provider: operationId === 'PACKAGE_INSTALL_STATUS' ? 'PACKAGE_INSTALLER' : providerId,
        requiredMode: 'STANDARD',
        reasonCode: 'OK',
        safeMessage: 'Available through standard Android public APIs.',
        requiresUserAction: false,
        lastCheckedAt: nowIso,
        androidSdk,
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
            provider: providerId,
            mode,
            args: rawRequest.args,
            confirmationSatisfied: confirmed,
            outcome: 'REJECTED',
            reasonCode: validation.code,
            timestampMs: ts,
          }),
        );
        return makeFailureResult({
          reasonCode: validation.code,
          provider: providerId,
          capability: rawRequest.operationId,
          timestampMs: ts,
          safeMessage: validation.message,
        });
      }

      const { spec, request } = validation;
      const effectiveProvider =
        spec.id === 'PACKAGE_INSTALL_STATUS' ? 'PACKAGE_INSTALLER' : providerId;

      if (!isModeSufficient(mode, spec.minMode)) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: effectiveProvider,
            mode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'UNSUPPORTED',
            reasonCode: 'OPERATION_NOT_SUPPORTED_FOR_MODE',
            timestampMs: ts,
          }),
        );
        return makeFailureResult({
          reasonCode: 'OPERATION_NOT_SUPPORTED_FOR_MODE',
          provider: effectiveProvider,
          capability: spec.capabilityId,
          timestampMs: ts,
        });
      }

      if (!bridge) {
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: effectiveProvider,
            mode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'UNSUPPORTED',
            reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
            timestampMs: ts,
          }),
        );
        return makeFailureResult({
          reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
          provider: effectiveProvider,
          capability: spec.capabilityId,
          timestampMs: ts,
        });
      }

      const callPromise = (() => {
        switch (spec.id) {
          case 'PACKAGE_LIST_LAUNCHER_VISIBLE':
            return bridge.listVisibleApps({
              includeSystem: Boolean(request.args.includeSystem),
            });
          case 'PACKAGE_GET_DETAILS':
            return bridge.getPackageDetails(String(request.args.packageName));
          case 'PACKAGE_INSTALL_STATUS':
            return bridge.getInstallSessionStatus(Number(request.args.sessionId));
          case 'DEVICE_RESOURCE_SNAPSHOT':
            return bridge.getResourceSnapshot();
          default:
            return Promise.reject(new Error(`Unsupported standard op: ${spec.id}`));
        }
      })();

      try {
        const raced = await runWithTimeout(callPromise, request.timeoutMs);
        if (!raced.ok) {
          context.onAudit?.(
            buildOperationAuditRecord({
              operationId: spec.id,
              provider: effectiveProvider,
              mode,
              args: request.args,
              confirmationSatisfied: confirmed,
              outcome: 'ERROR',
              reasonCode: 'OPERATION_TIMED_OUT',
              timestampMs: now(),
            }),
          );
          return makeFailureResult({
            reasonCode: 'OPERATION_TIMED_OUT',
            provider: effectiveProvider,
            capability: spec.capabilityId,
            timestampMs: now(),
          });
        }

        if (estimateResponseBytes(raced.value) > spec.maxResponseBytes) {
          context.onAudit?.(
            buildOperationAuditRecord({
              operationId: spec.id,
              provider: effectiveProvider,
              mode,
              args: request.args,
              confirmationSatisfied: confirmed,
              outcome: 'ERROR',
              reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
              timestampMs: now(),
            }),
          );
          return makeFailureResult({
            reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
            provider: effectiveProvider,
            capability: spec.capabilityId,
            timestampMs: now(),
          });
        }

        const doneTs = now();
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: effectiveProvider,
            mode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'ALLOWED',
            reasonCode: 'OK',
            timestampMs: doneTs,
          }),
        );
        return {
          ok: true,
          data: raced.value,
          errorCode: null,
          safeMessage: null,
          evidenceType: spec.defaultEvidenceType,
          provider: effectiveProvider,
          capability: spec.capabilityId,
          timestampMs: doneTs,
        };
      } catch {
        const errTs = now();
        context.onAudit?.(
          buildOperationAuditRecord({
            operationId: spec.id,
            provider: effectiveProvider,
            mode,
            args: request.args,
            confirmationSatisfied: confirmed,
            outcome: 'ERROR',
            reasonCode: 'INTERNAL_ERROR',
            timestampMs: errTs,
          }),
        );
        return makeFailureResult({
          reasonCode: 'INTERNAL_ERROR',
          provider: effectiveProvider,
          capability: spec.capabilityId,
          timestampMs: errTs,
        });
      }
    },
  };
}
