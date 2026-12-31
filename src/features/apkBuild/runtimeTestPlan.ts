/**
 * Safe runtime install readiness checks and split-aware test plan verification.
 * Never fabricates install/launch success without OBSERVED_DEVICE evidence.
 */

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
  verificationReport: {
    allChecksPassed: boolean;
    installableCandidate: boolean;
    signingIdentityChanged: boolean;
    summary: string;
  } | null;
}

export interface RuntimeInstallReadinessResult {
  readyToPromptInstall: boolean;
  code:
    | 'READY_TO_PROMPT'
    | 'UNVERIFIED_BUILD_BLOCKED'
    | 'UNSUPPORTED_PLATFORM'
    | 'INCOMPATIBLE_SDK'
    | 'INSTALL_PERMISSION_REQUIRED'
    | 'SPLIT_SET_INVALID'
    | 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL';
  downgradeDetected: boolean;
  signerMismatch: boolean;
  requiresUninstallFirst: boolean;
  requiresExplicitUserConfirmation: true;
  autoInstallAllowed: false;
  autoLaunchAllowed: false;
  reasons: string[];
}

export function evaluateRuntimeInstallReadiness(
  input: RuntimeInstallReadinessInput,
): RuntimeInstallReadinessResult {
  const reasons: string[] = [];
  if (!input.verificationReport || !input.verificationReport.installableCandidate) {
    reasons.push('Build has not passed all independent verification gates (including signature).');
    return {
      readyToPromptInstall: false,
      code: 'UNVERIFIED_BUILD_BLOCKED',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      requiresExplicitUserConfirmation: true,
      autoInstallAllowed: false,
      autoLaunchAllowed: false,
      reasons,
    };
  }
  if (!input.isNativeHost) {
    reasons.push('Package installation requires the native Android host.');
    return {
      readyToPromptInstall: false,
      code: 'UNSUPPORTED_PLATFORM',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      requiresExplicitUserConfirmation: true,
      autoInstallAllowed: false,
      autoLaunchAllowed: false,
      reasons,
    };
  }
  if (input.splitCount > 1 && !input.allSplitsValidated) {
    reasons.push('One or more split APKs failed coherence validation.');
    return {
      readyToPromptInstall: false,
      code: 'SPLIT_SET_INVALID',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      requiresExplicitUserConfirmation: true,
      autoInstallAllowed: false,
      autoLaunchAllowed: false,
      reasons,
    };
  }
  if (
    input.deviceApiLevel !== null &&
    input.minSdkVersion !== null &&
    input.deviceApiLevel < input.minSdkVersion
  ) {
    reasons.push(`Device API ${input.deviceApiLevel} is lower than minSdk ${input.minSdkVersion}.`);
    return {
      readyToPromptInstall: false,
      code: 'INCOMPATIBLE_SDK',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      requiresExplicitUserConfirmation: true,
      autoInstallAllowed: false,
      autoLaunchAllowed: false,
      reasons,
    };
  }
  if (input.canRequestPackageInstalls === false) {
    reasons.push('Install-unknown-apps permission is not granted for REA.');
    return {
      readyToPromptInstall: false,
      code: 'INSTALL_PERMISSION_REQUIRED',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      requiresExplicitUserConfirmation: true,
      autoInstallAllowed: false,
      autoLaunchAllowed: false,
      reasons,
    };
  }

  const downgradeDetected =
    input.installedVersionCode !== null &&
    input.candidateVersionCode !== null &&
    input.candidateVersionCode < input.installedVersionCode;
  const signerMismatch = Boolean(
    input.installedSignerCertSha256 &&
      input.candidateSignerCertSha256 &&
      input.installedSignerCertSha256.toLowerCase() !==
        input.candidateSignerCertSha256.toLowerCase(),
  );
  const requiresUninstallFirst = downgradeDetected || signerMismatch;
  if (downgradeDetected) {
    reasons.push('Candidate versionCode is lower than the currently installed package.');
  }
  if (signerMismatch) {
    reasons.push('Signer certificate differs from the installed package.');
  }

  return {
    readyToPromptInstall: true,
    code: downgradeDetected ? 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL' : 'READY_TO_PROMPT',
    downgradeDetected,
    signerMismatch,
    requiresUninstallFirst,
    requiresExplicitUserConfirmation: true,
    autoInstallAllowed: false,
    autoLaunchAllowed: false,
    reasons,
  };
}

export interface RuntimeTestPlanCheck {
  id:
    | 'STAGED_DIGEST_MATCH'
    | 'INSTALLED_PACKAGE_VERIFY'
    | 'SPLIT_COHERENCE_CHECK'
    | 'EXPLICIT_LAUNCH_SMOKE'
    | 'COLD_START_CRASH_FREE';
  label: string;
  required: boolean;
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
  autoInstallAllowed: false;
  autoLaunchAllowed: false;
  requiresExplicitUserConfirmation: true;
  checks: RuntimeTestPlanCheck[];
  createdAtIso: string;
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
  verificationReport: {
    allChecksPassed: boolean;
    installableCandidate: boolean;
    signingIdentityChanged: boolean;
    summary: string;
  } | null;
  createdAtIso?: string;
}): RuntimeTestPlan {
  if (!input.verificationReport || !input.verificationReport.installableCandidate) {
    throw new Error('Cannot create a runtime test plan for an unverified build artifact.');
  }
  const checks: RuntimeTestPlanCheck[] = [
    { id: 'STAGED_DIGEST_MATCH', label: 'Verify staged APK SHA-256 matches build manifest', required: true },
    { id: 'INSTALLED_PACKAGE_VERIFY', label: 'Verify installed package name and versionCode', required: true },
  ];
  if (input.splitCount > 1) {
    checks.push({
      id: 'SPLIT_COHERENCE_CHECK',
      label: 'Verify all split APKs share package, versionCode, and signer',
      required: true,
    });
  }
  checks.push(
    { id: 'EXPLICIT_LAUNCH_SMOKE', label: 'Explicit user-initiated launch smoke test', required: true },
    { id: 'COLD_START_CRASH_FREE', label: 'Confirm cold start completes without fatal crash', required: true },
  );

  return {
    planId: input.planId,
    projectId: input.projectId,
    buildId: input.buildId,
    packageName: input.packageName,
    expectedOutputSha256: input.expectedOutputSha256.toLowerCase(),
    expectedVersionCode: input.expectedVersionCode,
    expectedSignerCertSha256: input.expectedSignerCertSha256?.toLowerCase() ?? null,
    splitCount: input.splitCount,
    requiresUninstallFirst: input.requiresUninstallFirst,
    autoInstallAllowed: false,
    autoLaunchAllowed: false,
    requiresExplicitUserConfirmation: true,
    checks,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };
}

export type ObservedCheckOutcome = 'PASS' | 'FAIL' | 'NOT_OBSERVED';

export function evaluateRuntimeTestEvidence(
  plan: RuntimeTestPlan,
  evidence: {
    evidenceType: 'UNAVAILABLE' | 'OBSERVED_DEVICE';
    stagedDigestMatched?: ObservedCheckOutcome;
    installedPackageVerified?: ObservedCheckOutcome;
    splitCoherenceVerified?: ObservedCheckOutcome;
    launchIntentDispatched?: ObservedCheckOutcome;
    coldStartCrashFree?: ObservedCheckOutcome;
  },
): {
  overallStatus: 'UNAVAILABLE' | 'VERIFIED_PASS' | 'FAILED' | 'PENDING_OBSERVATION';
  passedCheckIds: string[];
  failedCheckIds: string[];
  pendingCheckIds: string[];
  neverFabricatedLaunchSuccess: true;
} {
  if (evidence.evidenceType === 'UNAVAILABLE') {
    return {
      overallStatus: 'UNAVAILABLE',
      passedCheckIds: [],
      failedCheckIds: [],
      pendingCheckIds: plan.checks.map((c) => c.id),
      neverFabricatedLaunchSuccess: true,
    };
  }

  const outcomeById: Record<RuntimeTestPlanCheck['id'], ObservedCheckOutcome> = {
    STAGED_DIGEST_MATCH: evidence.stagedDigestMatched ?? 'NOT_OBSERVED',
    INSTALLED_PACKAGE_VERIFY: evidence.installedPackageVerified ?? 'NOT_OBSERVED',
    SPLIT_COHERENCE_CHECK: evidence.splitCoherenceVerified ?? 'NOT_OBSERVED',
    EXPLICIT_LAUNCH_SMOKE: evidence.launchIntentDispatched ?? 'NOT_OBSERVED',
    COLD_START_CRASH_FREE: evidence.coldStartCrashFree ?? 'NOT_OBSERVED',
  };

  const passedCheckIds: string[] = [];
  const failedCheckIds: string[] = [];
  const pendingCheckIds: string[] = [];

  for (const check of plan.checks) {
    const status = outcomeById[check.id];
    if (status === 'PASS') passedCheckIds.push(check.id);
    else if (status === 'FAIL') failedCheckIds.push(check.id);
    else pendingCheckIds.push(check.id);
  }

  const overallStatus =
    failedCheckIds.length > 0
      ? 'FAILED'
      : pendingCheckIds.length > 0
        ? 'PENDING_OBSERVATION'
        : 'VERIFIED_PASS';

  return {
    overallStatus,
    passedCheckIds,
    failedCheckIds,
    pendingCheckIds,
    neverFabricatedLaunchSuccess: true,
  };
}

export type RuntimeEvidenceTier =
  | 'STATIC_ONLY'
  | 'LOCAL_CONTAINER'
  | 'EMULATOR'
  | 'PHYSICAL_DEVICE_ANDROID_12_16';

export type RuntimeEvidenceStatus =
  | 'PASS'
  | 'FAIL'
  | 'BLOCKED'
  | 'NOT_RUN'
  | 'INCONCLUSIVE';

export interface RuntimeEvidenceRecord {
  evidenceId: string;
  tier: RuntimeEvidenceTier;
  checkName: string;
  status: RuntimeEvidenceStatus;
  source: 'STATIC_TOOL' | 'CI_RUNNER' | 'OBSERVED_DEVICE' | 'UNAVAILABLE';
  outputSha256Hex: string | null;
  deviceApiLevel: number | null;
  deviceModelLabel: string | null;
  observedAtIso: string | null;
  detail: string;
}

const FORBIDDEN_EVIDENCE_KEY_RE =
  /(storepassword|keypassword|keystorepassword|privatekey|secret|apikey|accesstoken|bearertoken|shellcommand)/i;

function sanitizeEvidenceDetail(raw: string): string {
  return String(raw ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z\-_]{20,})\b/g, '[REDACTED]')
    .slice(0, 320);
}

/**
 * Validates that runtime PASS claims carry genuine, non-secret, tier-appropriate evidence.
 * Prevents static or unrun checks from masquerading as physical Android 12–16 results.
 */
export function validateRuntimeEvidenceRecord(
  record: RuntimeEvidenceRecord,
): { ok: true; sanitized: RuntimeEvidenceRecord } | { ok: false; reason: string } {
  for (const key of Object.keys(record as unknown as Record<string, unknown>)) {
    if (FORBIDDEN_EVIDENCE_KEY_RE.test(key)) {
      return { ok: false, reason: `Forbidden secret/shell key "${key}" in runtime evidence.` };
    }
  }
  const cleanDetail = sanitizeEvidenceDetail(record.detail);
  const sha = record.outputSha256Hex?.trim().toLowerCase() ?? null;
  if (sha !== null && !/^[a-f0-9]{64}$/.test(sha)) {
    return { ok: false, reason: 'outputSha256Hex must be a valid 64-char hex digest or null.' };
  }

  if (record.status === 'PASS') {
    if (record.source === 'UNAVAILABLE') {
      return { ok: false, reason: 'Cannot mark evidence PASS when source is UNAVAILABLE.' };
    }
    if (!record.observedAtIso) {
      return { ok: false, reason: 'PASS evidence requires an explicit observedAtIso timestamp.' };
    }
    if (record.tier === 'PHYSICAL_DEVICE_ANDROID_12_16') {
      if (record.source !== 'OBSERVED_DEVICE') {
        return {
          ok: false,
          reason: 'Physical Android 12–16 PASS requires source="OBSERVED_DEVICE".',
        };
      }
      if (record.deviceApiLevel === null || record.deviceApiLevel < 31 || record.deviceApiLevel > 36) {
        return {
          ok: false,
          reason: 'Physical Android 12–16 PASS requires deviceApiLevel between 31 and 36.',
        };
      }
      if (!sha) {
        return {
          ok: false,
          reason: 'Physical Android 12–16 PASS requires the verified outputSha256Hex digest.',
        };
      }
    }
    if (record.tier === 'EMULATOR' && record.source !== 'OBSERVED_DEVICE' && record.source !== 'CI_RUNNER') {
      return {
        ok: false,
        reason: 'EMULATOR PASS requires source="OBSERVED_DEVICE" or "CI_RUNNER".',
      };
    }
  }

  return {
    ok: true,
    sanitized: {
      ...record,
      outputSha256Hex: sha,
      detail: cleanDetail,
    },
  };
}

export interface ReleaseEvidenceMatrixSummary {
  tierCounts: Record<RuntimeEvidenceTier, { pass: number; fail: number; blocked: number; notRun: number }>;
  hasVerifiedExternalCi: boolean;
  hasVerifiedPhysicalAndroid12To16: boolean;
  releaseDecision: 'NO-GO' | 'READY_FOR_OWNER_REVIEW';
  pendingGates: string[];
}

export function buildReleaseEvidenceMatrix(
  records: readonly RuntimeEvidenceRecord[],
): ReleaseEvidenceMatrixSummary {
  const tierCounts: ReleaseEvidenceMatrixSummary['tierCounts'] = {
    STATIC_ONLY: { pass: 0, fail: 0, blocked: 0, notRun: 0 },
    LOCAL_CONTAINER: { pass: 0, fail: 0, blocked: 0, notRun: 0 },
    EMULATOR: { pass: 0, fail: 0, blocked: 0, notRun: 0 },
    PHYSICAL_DEVICE_ANDROID_12_16: { pass: 0, fail: 0, blocked: 0, notRun: 0 },
  };
  let hasVerifiedExternalCi = false;
  let hasVerifiedPhysicalAndroid12To16 = false;
  let anyFailure = false;

  for (const r of records) {
    const validated = validateRuntimeEvidenceRecord(r);
    if (!validated.ok) {
      tierCounts[r.tier].fail += 1;
      anyFailure = true;
      continue;
    }
    const clean = validated.sanitized;
    const bucket = tierCounts[clean.tier];
    if (clean.status === 'PASS') {
      bucket.pass += 1;
      if (clean.source === 'CI_RUNNER') hasVerifiedExternalCi = true;
      if (clean.tier === 'PHYSICAL_DEVICE_ANDROID_12_16' && clean.source === 'OBSERVED_DEVICE') {
        hasVerifiedPhysicalAndroid12To16 = true;
      }
    } else if (clean.status === 'FAIL') {
      bucket.fail += 1;
      anyFailure = true;
    } else if (clean.status === 'BLOCKED') {
      bucket.blocked += 1;
    } else {
      bucket.notRun += 1;
    }
  }

  const pendingGates: string[] = [];
  if (!hasVerifiedExternalCi) {
    pendingGates.push('Remote GitHub Actions Docker/Android CI execution');
  }
  if (!hasVerifiedPhysicalAndroid12To16) {
    pendingGates.push('Physical Android 12–16 device acceptance matrix');
  }
  if (anyFailure) {
    pendingGates.push('Resolve failing or invalid verification evidence');
  }

  return {
    tierCounts,
    hasVerifiedExternalCi,
    hasVerifiedPhysicalAndroid12To16,
    releaseDecision: pendingGates.length === 0 ? 'READY_FOR_OWNER_REVIEW' : 'NO-GO',
    pendingGates,
  };
}

