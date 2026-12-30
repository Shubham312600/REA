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
