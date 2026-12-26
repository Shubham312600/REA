/**
 * Pure TypeScript target-app binding helpers aligned with ReaInstalledAppsPlugin v1.2.0.
 *
 * Security invariants:
 * - Validates package names strictly before binding or issuing device requests.
 * - Detects signer-set drift and version changes when re-binding a target package.
 * - Never auto-uninstalls or claims an app is healthy solely from binding metadata.
 */

import { isValidAndroidPackageName } from './executionContracts';
import { normalizeSignerDigests } from './splitArchiveHardening';
import type { LocalExecutionReasonCode } from './executionErrorModel';

export const DEFAULT_BINDING_STALE_MS = 5 * 60 * 1000;

export interface BoundTargetApp {
  packageName: string;
  versionName: string;
  versionCode: number;
  signingCertSha256s: string[];
  hasMultipleSigners: boolean;
  launchable: boolean;
  boundAtMs: number;
}

export type BindingValidationResult =
  | { ok: true; binding: BoundTargetApp }
  | { ok: false; reasonCode: LocalExecutionReasonCode; safeMessage: string };

export function validateBoundTargetApp(input: {
  packageName: string;
  versionName?: string | null;
  versionCode: number;
  signingCertSha256s: string[];
  hasMultipleSigners?: boolean;
  launchable?: boolean;
  boundAtMs?: number;
}): BindingValidationResult {
  const pkg = String(input.packageName ?? '').trim();
  if (!isValidAndroidPackageName(pkg)) {
    return {
      ok: false,
      reasonCode: 'INVALID_PACKAGE_NAME',
      safeMessage: 'Target package name failed strict Android identifier validation.',
    };
  }
  if (!Number.isInteger(input.versionCode) || input.versionCode < 0) {
    return {
      ok: false,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: 'Target versionCode must be a non-negative integer.',
    };
  }
  const normalizedSigners = normalizeSignerDigests(input.signingCertSha256s);
  if (!normalizedSigners) {
    return {
      ok: false,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: 'Target signing certificate SHA-256 list is malformed.',
    };
  }

  return {
    ok: true,
    binding: {
      packageName: pkg,
      versionName: String(input.versionName ?? 'unknown').trim() || 'unknown',
      versionCode: input.versionCode,
      signingCertSha256s: normalizedSigners,
      hasMultipleSigners: Boolean(input.hasMultipleSigners || normalizedSigners.length > 1),
      launchable: Boolean(input.launchable),
      boundAtMs: input.boundAtMs ?? Date.now(),
    },
  };
}

export interface BindingDriftReport {
  samePackage: boolean;
  versionChanged: boolean;
  signerChanged: boolean;
  requiresReapproval: boolean;
  reasonCode: LocalExecutionReasonCode;
  safeMessage: string;
}

export function compareTargetAppBindings(
  previous: BoundTargetApp,
  current: BoundTargetApp,
): BindingDriftReport {
  if (previous.packageName !== current.packageName) {
    return {
      samePackage: false,
      versionChanged: true,
      signerChanged: true,
      requiresReapproval: true,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: `Target package switched from ${previous.packageName} to ${current.packageName}; explicit re-binding is required.`,
    };
  }
  const versionChanged = previous.versionCode !== current.versionCode;
  const signerChanged =
    previous.signingCertSha256s.length !== current.signingCertSha256s.length ||
    previous.signingCertSha256s.some((d, i) => d !== current.signingCertSha256s[i]);

  if (signerChanged) {
    return {
      samePackage: true,
      versionChanged,
      signerChanged: true,
      requiresReapproval: true,
      reasonCode: 'SIGNER_MISMATCH_WARNING',
      safeMessage: 'Installed target signing certificate changed since last binding. Re-confirm target identity before continuing.',
    };
  }
  if (versionChanged) {
    return {
      samePackage: true,
      versionChanged: true,
      signerChanged: false,
      requiresReapproval: false,
      reasonCode: 'OK_WITH_LIMITS',
      safeMessage: `Target updated from versionCode ${previous.versionCode} to ${current.versionCode} with matching signer.`,
    };
  }
  return {
    samePackage: true,
    versionChanged: false,
    signerChanged: false,
    requiresReapproval: false,
    reasonCode: 'OK',
    safeMessage: 'Target package identity, version, and signer match the active binding.',
  };
}

export function isTargetBindingStale(
  binding: BoundTargetApp | null | undefined,
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_BINDING_STALE_MS,
): boolean {
  if (!binding) return true;
  return nowMs - binding.boundAtMs >= staleAfterMs;
}
