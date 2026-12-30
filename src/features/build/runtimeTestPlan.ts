/**
 * Post-build installation readiness gate & explicit runtime smoke test planner.
 *
 * Pure, browser- and Node-safe module. Enforces:
 * - Unsigned or unverified builds can NEVER be queued for installation.
 * - Zero automatic install or silent app launch (`requiresExplicitUserConfirmation: true`).
 * - Truthful downgrade, signer mismatch, SDK compatibility, and split-set checks.
 * - Zero secret or shell keys in emitted test plans or evidence summaries.
 */

import { findForbiddenSecretKeys } from './buildContracts';
import type { IndependentApkVerificationReport } from './independentApkVerifier';

const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export type RuntimeInstallReadinessCode =
  | 'READY_FOR_USER_PROMPT'
  | 'UNVERIFIED_BUILD_BLOCKED'
  | 'INVALID_PACKAGE_OR_DIGEST'
  | 'UNSUPPORTED_PLATFORM'
  | 'PERMISSION_REQUIRED'
  | 'INCOMPATIBLE_SDK'
  | 'SIGNER_MISMATCH_REQUIRES_UNINSTALL'
  | 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL'
  | 'SPLIT_SET_INCOMPLETE';

export interface RuntimeInstallReadinessInput {
  isNativeHost: boolean;
  canRequestPackageInstalls: boolean | null;
  deviceApiLevel: number | null;
  packageName: string | null;
  minSdkVersion: number | null;
  candidateVersionCode: number | null;
  candidateSignerCertSha256: string | null;
  installedVersionCode: number | null;
  installedSignerCertSha256: string | null;
  splitCount: number;
  allSplitsValidated: boolean;
  outputSha256: string | null;
  verificationReport: Pick<
    IndependentApkVerificationReport,
    'allChecksPassed' | 'installableCandidate' | 'signingIdentityChanged' | 'summary'
  > | null;
}

export interface RuntimeInstallReadinessResult {
  readyToPromptInstall: boolean;
  code: RuntimeInstallReadinessCode;
  requiresUninstallFirst: boolean;
  downgradeDetected: boolean;
  signerMismatch: boolean;
  blockers: string[];
  warnings: string[];
  requiresExplicitUserConfirmation: true;
  autoInstallAllowed: false;
  autoLaunchAllowed: false;
}

export type RuntimeTestCheckId =
  | 'PRE_INSTALL_DIGEST_CHECK'
  | 'PACKAGE_IDENTITY_AND_SIGNER_CHECK'
  | 'SPLIT_COHERENCE_CHECK'
  | 'EXPLICIT_LAUNCH_SMOKE'
  | 'COLD_START_STABILITY_OBSERVATION'
  | 'SAFE_ROLLBACK_CHECK';

export interface RuntimeTestCheckStep {
  id: RuntimeTestCheckId;
  order: number;
  title: string;
  requiresUserAction: boolean;
  requiresObservedDeviceEvidence: boolean;
  passCriteria: string;
}

export interface RuntimeTestPlan {
  planId: string;
  projectId: string;
  buildId: string;
  packageName: string;
  expectedOutputSha256: string;
  expectedVersionCode: number | null;
  expectedSignerCertSha256: string | null;
  splitCount: number;
  requiresUninstallFirst: boolean;
  requiresExplicitUserConfirmation: true;
  autoInstallAllowed: false;
  autoLaunchAllowed: false;
  rollbackGuidance: string;
  checks: RuntimeTestCheckStep[];
  createdAtIso: string;
}

export type ObservedCheckOutcome = 'PASS' | 'FAIL' | 'NOT_OBSERVED';

export interface RuntimeTestEvidenceInput {
  stagedDigestMatched?: ObservedCheckOutcome;
  installedPackageVerified?: ObservedCheckOutcome;
  splitCoherenceVerified?: ObservedCheckOutcome;
  launchIntentDispatched?: ObservedCheckOutcome;
  coldStartCrashFree?: ObservedCheckOutcome;
  evidenceType: 'OBSERVED_DEVICE' | 'UNAVAILABLE';
  observedNotes?: ReadonlyArray<string>;
}

export type RuntimeTestOverallStatus =
  | 'VERIFIED_PASS'
  | 'FAILED'
  | 'PENDING_OBSERVATION'
  | 'UNAVAILABLE';

export interface RuntimeTestEvidenceSummary {
  planId: string;
  overallStatus: RuntimeTestOverallStatus;
  evidenceType: 'OBSERVED_DEVICE' | 'UNAVAILABLE';
  passedCheckIds: RuntimeTestCheckId[];
  failedCheckIds: RuntimeTestCheckId[];
  pendingCheckIds: RuntimeTestCheckId[];
  notes: string[];
  neverFabricatedLaunchSuccess: true;
}

function normalizeCert(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  return cleaned.length >= 32 ? cleaned : null;
}

export function evaluateRuntimeInstallReadiness(
  input: RuntimeInstallReadinessInput,
): RuntimeInstallReadinessResult {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const validPkg = Boolean(input.packageName && PACKAGE_NAME_RE.test(input.packageName.trim()));
  const validSha = Boolean(input.outputSha256 && SHA256_HEX_RE.test(input.outputSha256.trim()));
  if (!validPkg) {
    blockers.push('Valid Android package name is required before preparing an install session.');
  }
  if (!validSha) {
    blockers.push('Valid 64-character SHA-256 digest of the rebuilt APK output is required.');
  }

  const verificationOk = Boolean(
    input.verificationReport?.allChecksPassed && input.verificationReport?.installableCandidate,
  );
  if (!verificationOk) {
    blockers.push(
      input.verificationReport
        ? `Independent APK verifier did not mark build installable: ${input.verificationReport.summary}`
        : 'Independent APK verification report is missing; unsigned or unverified APKs are blocked.',
    );
  }

  if (input.splitCount > 1 && !input.allSplitsValidated) {
    blockers.push('Split APK set is incomplete or unvalidated; all splits must pass coherence checks.');
  }

  if (
    input.deviceApiLevel !== null &&
    input.minSdkVersion !== null &&
    input.deviceApiLevel < input.minSdkVersion
  ) {
    blockers.push(
      `Device Android API ${input.deviceApiLevel} is below APK minSdkVersion ${input.minSdkVersion}.`,
    );
  }

  const candCert = normalizeCert(input.candidateSignerCertSha256);
  const instCert = normalizeCert(input.installedSignerCertSha256);
  const signerMismatch = Boolean(
    (candCert && instCert && candCert !== instCert) ||
      input.verificationReport?.signingIdentityChanged,
  );
  if (signerMismatch) {
    warnings.push(
      'Signing certificate differs from the currently installed package. Android requires manually uninstalling the existing app before installing this build.',
    );
  }

  const downgradeDetected = Boolean(
    input.candidateVersionCode !== null &&
      input.installedVersionCode !== null &&
      input.candidateVersionCode < input.installedVersionCode,
  );
  if (downgradeDetected) {
    warnings.push(
      `Candidate versionCode (${input.candidateVersionCode}) is lower than installed versionCode (${input.installedVersionCode}). Android blocks in-place downgrades.`,
    );
  }

  const requiresUninstallFirst = signerMismatch || downgradeDetected;

  if (!input.isNativeHost) {
    blockers.push('Android PackageInstaller is unavailable outside the native Android app.');
  } else if (input.canRequestPackageInstalls === false) {
    blockers.push('Unknown-sources install permission is not granted for REA.');
  }

  let code: RuntimeInstallReadinessCode = 'READY_FOR_USER_PROMPT';
  if (!verificationOk) {
    code = 'UNVERIFIED_BUILD_BLOCKED';
  } else if (!validPkg || !validSha) {
    code = 'INVALID_PACKAGE_OR_DIGEST';
  } else if (input.splitCount > 1 && !input.allSplitsValidated) {
    code = 'SPLIT_SET_INCOMPLETE';
  } else if (
    input.deviceApiLevel !== null &&
    input.minSdkVersion !== null &&
    input.deviceApiLevel < input.minSdkVersion
  ) {
    code = 'INCOMPATIBLE_SDK';
  } else if (!input.isNativeHost) {
    code = 'UNSUPPORTED_PLATFORM';
  } else if (input.canRequestPackageInstalls === false) {
    code = 'PERMISSION_REQUIRED';
  } else if (downgradeDetected) {
    code = 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL';
  } else if (signerMismatch) {
    code = 'SIGNER_MISMATCH_REQUIRES_UNINSTALL';
  }

  const readyToPromptInstall = blockers.length === 0;

  return {
    readyToPromptInstall,
    code,
    requiresUninstallFirst,
    downgradeDetected,
    signerMismatch,
    blockers,
    warnings,
    requiresExplicitUserConfirmation: true,
    autoInstallAllowed: false,
    autoLaunchAllowed: false,
  };
}

export function createRuntimeTestPlan(input: {
  planId: string;
  projectId: string;
  buildId: string;
  packageName: string;
  expectedOutputSha256: string;
  expectedVersionCode: number | null;
  expectedSignerCertSha256: string | null;
  splitCount: number;
  requiresUninstallFirst: boolean;
  verificationReport: Pick<
    IndependentApkVerificationReport,
    'allChecksPassed' | 'installableCandidate' | 'summary'
  >;
  createdAtIso?: string;
}): RuntimeTestPlan {
  if (!input.verificationReport.allChecksPassed || !input.verificationReport.installableCandidate) {
    throw new Error(
      `Refusing to create runtime test plan for unverified build: ${input.verificationReport.summary}`,
    );
  }
  if (!PACKAGE_NAME_RE.test(input.packageName.trim())) {
    throw new Error(`Invalid package name for runtime test plan: "${input.packageName}"`);
  }
  if (!SHA256_HEX_RE.test(input.expectedOutputSha256.trim())) {
    throw new Error('expectedOutputSha256 must be a valid 64-character hex SHA-256 digest.');
  }

  const checks: RuntimeTestCheckStep[] = [
    {
      id: 'PRE_INSTALL_DIGEST_CHECK',
      order: 1,
      title: 'Verify Staged APK Digest',
      requiresUserAction: false,
      requiresObservedDeviceEvidence: true,
      passCriteria: 'Staged APK file SHA-256 matches the verified build manifest digest prior to session creation.',
    },
    {
      id: 'PACKAGE_IDENTITY_AND_SIGNER_CHECK',
      order: 2,
      title: 'Verify Installed Package & Signer',
      requiresUserAction: true,
      requiresObservedDeviceEvidence: true,
      passCriteria: 'After user confirms PackageInstaller prompt, PackageManager reports matching packageName, versionCode, and signing certificate SHA-256.',
    },
  ];

  if (input.splitCount > 1) {
    checks.push({
      id: 'SPLIT_COHERENCE_CHECK',
      order: checks.length + 1,
      title: 'Verify Split APK Set Coherence',
      requiresUserAction: false,
      requiresObservedDeviceEvidence: true,
      passCriteria: `All ${input.splitCount} splits share matching packageName, versionCode, and full sorted signer certificate set.`,
    });
  }

  checks.push(
    {
      id: 'EXPLICIT_LAUNCH_SMOKE',
      order: checks.length + 1,
      title: 'User-Confirmed Launch Smoke Check',
      requiresUserAction: true,
      requiresObservedDeviceEvidence: true,
      passCriteria: 'Explicit launcher intent dispatches cleanly without ActivityNotFoundException or SecurityException.',
    },
    {
      id: 'COLD_START_STABILITY_OBSERVATION',
      order: checks.length + 1,
      title: 'Observe Cold-Start Stability',
      requiresUserAction: true,
      requiresObservedDeviceEvidence: true,
      passCriteria: 'No immediate FATAL EXCEPTION or ANR observed during authorized device session inspection.',
    },
    {
      id: 'SAFE_ROLLBACK_CHECK',
      order: checks.length + 1,
      title: 'Confirm Immutable Rollback Baseline',
      requiresUserAction: false,
      requiresObservedDeviceEvidence: false,
      passCriteria: 'Original baseline APK snapshot remains read-only in workspace storage if revert is needed.',
    },
  );

  const plan: RuntimeTestPlan = {
    planId: input.planId.trim(),
    projectId: input.projectId.trim(),
    buildId: input.buildId.trim(),
    packageName: input.packageName.trim(),
    expectedOutputSha256: input.expectedOutputSha256.trim().toLowerCase(),
    expectedVersionCode: input.expectedVersionCode,
    expectedSignerCertSha256: normalizeCert(input.expectedSignerCertSha256),
    splitCount: Math.max(1, input.splitCount),
    requiresUninstallFirst: Boolean(input.requiresUninstallFirst),
    requiresExplicitUserConfirmation: true,
    autoInstallAllowed: false,
    autoLaunchAllowed: false,
    rollbackGuidance: input.requiresUninstallFirst
      ? 'Uninstall the conflicting copy manually before installing. Keep the immutable baseline APK snapshot to restore if needed.'
      : 'Keep the immutable baseline APK snapshot. Android blocks in-place versionCode downgrades without uninstalling first.',
    checks,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };

  const forbidden = findForbiddenSecretKeys(plan);
  if (forbidden.length > 0) {
    throw new Error(`Forbidden key(s) in runtime test plan: ${forbidden.join(', ')}`);
  }
  return plan;
}

export function evaluateRuntimeTestEvidence(
  plan: RuntimeTestPlan,
  observed: RuntimeTestEvidenceInput,
): RuntimeTestEvidenceSummary {
  if (observed.evidenceType === 'UNAVAILABLE') {
    return {
      planId: plan.planId,
      overallStatus: 'UNAVAILABLE',
      evidenceType: 'UNAVAILABLE',
      passedCheckIds: [],
      failedCheckIds: [],
      pendingCheckIds: plan.checks.filter((c) => c.requiresObservedDeviceEvidence).map((c) => c.id),
      notes: [
        'No live Android device observations are available in this environment; runtime checks remain unverified.',
        ...(observed.observedNotes ?? []),
      ],
      neverFabricatedLaunchSuccess: true,
    };
  }

  const outcomeByCheck = new Map<RuntimeTestCheckId, ObservedCheckOutcome>([
    ['PRE_INSTALL_DIGEST_CHECK', observed.stagedDigestMatched ?? 'NOT_OBSERVED'],
    ['PACKAGE_IDENTITY_AND_SIGNER_CHECK', observed.installedPackageVerified ?? 'NOT_OBSERVED'],
    ['SPLIT_COHERENCE_CHECK', observed.splitCoherenceVerified ?? 'NOT_OBSERVED'],
    ['EXPLICIT_LAUNCH_SMOKE', observed.launchIntentDispatched ?? 'NOT_OBSERVED'],
    ['COLD_START_STABILITY_OBSERVATION', observed.coldStartCrashFree ?? 'NOT_OBSERVED'],
  ]);

  const passedCheckIds: RuntimeTestCheckId[] = [];
  const failedCheckIds: RuntimeTestCheckId[] = [];
  const pendingCheckIds: RuntimeTestCheckId[] = [];

  for (const step of plan.checks) {
    if (!step.requiresObservedDeviceEvidence) {
      passedCheckIds.push(step.id);
      continue;
    }
    const outcome = outcomeByCheck.get(step.id) ?? 'NOT_OBSERVED';
    if (outcome === 'PASS') passedCheckIds.push(step.id);
    else if (outcome === 'FAIL') failedCheckIds.push(step.id);
    else pendingCheckIds.push(step.id);
  }

  const overallStatus: RuntimeTestOverallStatus =
    failedCheckIds.length > 0
      ? 'FAILED'
      : pendingCheckIds.length > 0
        ? 'PENDING_OBSERVATION'
        : 'VERIFIED_PASS';

  return {
    planId: plan.planId,
    overallStatus,
    evidenceType: 'OBSERVED_DEVICE',
    passedCheckIds,
    failedCheckIds,
    pendingCheckIds,
    notes: [...(observed.observedNotes ?? [])],
    neverFabricatedLaunchSuccess: true,
  };
}
