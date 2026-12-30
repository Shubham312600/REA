import { findForbiddenSecretKeys } from './buildContracts';

export interface BuildVerificationSummaryRef {
  allChecksPassed: boolean;
  installableCandidate: boolean;
  signingIdentityChanged: boolean;
  summary: string;
}

export interface RuntimeInstallReadinessInput {
  isNativeHost: boolean;
  canRequestPackageInstalls: boolean | null;
  deviceApiLevel: number | null;
  packageName: string;
  minSdkVersion: number | null;
  candidateVersionCode: number;
  candidateSignerCertSha256: string | null;
  installedVersionCode: number | null;
  installedSignerCertSha256: string | null;
  splitCount: number;
  allSplitsValidated: boolean;
  outputSha256: string;
  verificationReport: BuildVerificationSummaryRef | null;
}

export interface RuntimeInstallReadinessResult {
  readyToPromptInstall: boolean;
  code:
    | 'READY_TO_PROMPT'
    | 'UNVERIFIED_BUILD_BLOCKED'
    | 'UNSUPPORTED_PLATFORM'
    | 'INSTALL_PERMISSION_REQUIRED'
    | 'INCOMPATIBLE_SDK'
    | 'SPLIT_SET_INVALID'
    | 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL'
    | 'SIGNER_MISMATCH_REQUIRES_UNINSTALL';
  downgradeDetected: boolean;
  signerMismatch: boolean;
  requiresUninstallFirst: boolean;
  requiresExplicitUserConfirmation: true;
  autoInstallAllowed: false;
  autoLaunchAllowed: false;
  summary: string;
}

export interface RuntimeTestCheckSpec {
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
  expectedVersionCode: number;
  expectedSignerCertSha256: string | null;
  splitCount: number;
  requiresUninstallFirst: boolean;
  requiresExplicitUserConfirmation: true;
  autoInstallAllowed: false;
  autoLaunchAllowed: false;
  checks: RuntimeTestCheckSpec[];
  createdAtIso: string;
}

export type RuntimeObservationValue = 'PASS' | 'FAIL' | 'NOT_OBSERVED';

export interface RuntimeTestEvidenceInput {
  evidenceType: 'OBSERVED_DEVICE' | 'UNAVAILABLE';
  stagedDigestMatched?: RuntimeObservationValue;
  installedPackageVerified?: RuntimeObservationValue;
  splitCoherenceVerified?: RuntimeObservationValue;
  launchIntentDispatched?: RuntimeObservationValue;
  coldStartCrashFree?: RuntimeObservationValue;
}

export interface RuntimeTestEvidenceReport {
  overallStatus: 'VERIFIED_PASS' | 'FAILED' | 'PENDING_OBSERVATION' | 'UNAVAILABLE';
  passedCheckIds: RuntimeTestCheckSpec['id'][];
  failedCheckIds: RuntimeTestCheckSpec['id'][];
  pendingCheckIds: RuntimeTestCheckSpec['id'][];
  neverFabricatedLaunchSuccess: true;
  summary: string;
}

export function evaluateRuntimeInstallReadiness(
  input: RuntimeInstallReadinessInput,
): RuntimeInstallReadinessResult {
  const base = {
    requiresExplicitUserConfirmation: true as const,
    autoInstallAllowed: false as const,
    autoLaunchAllowed: false as const,
  };

  if (!input.verificationReport?.allChecksPassed || !input.verificationReport.installableCandidate) {
    return {
      ...base,
      readyToPromptInstall: false,
      code: 'UNVERIFIED_BUILD_BLOCKED',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      summary: 'Unsigned or unverified APK builds cannot be submitted for installation.',
    };
  }

  if (!input.isNativeHost) {
    return {
      ...base,
      readyToPromptInstall: false,
      code: 'UNSUPPORTED_PLATFORM',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      summary: 'Package installation requires the native Android REA host.',
    };
  }

  if (input.canRequestPackageInstalls !== true) {
    return {
      ...base,
      readyToPromptInstall: false,
      code: 'INSTALL_PERMISSION_REQUIRED',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      summary: 'Grant Unknown-Sources install permission before submitting a verified APK.',
    };
  }

  if (
    input.deviceApiLevel !== null &&
    input.minSdkVersion !== null &&
    input.deviceApiLevel < input.minSdkVersion
  ) {
    return {
      ...base,
      readyToPromptInstall: false,
      code: 'INCOMPATIBLE_SDK',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      summary: `Device API ${input.deviceApiLevel} is below APK minSdkVersion ${input.minSdkVersion}.`,
    };
  }

  if (input.splitCount > 1 && !input.allSplitsValidated) {
    return {
      ...base,
      readyToPromptInstall: false,
      code: 'SPLIT_SET_INVALID',
      downgradeDetected: false,
      signerMismatch: false,
      requiresUninstallFirst: false,
      summary: 'Split APK set must pass coherence validation before install.',
    };
  }

  const downgradeDetected =
    input.installedVersionCode !== null &&
    input.candidateVersionCode < input.installedVersionCode;
  const instCert = input.installedSignerCertSha256?.trim().toLowerCase() ?? null;
  const candCert = input.candidateSignerCertSha256?.trim().toLowerCase() ?? null;
  const signerMismatch = Boolean(
    input.verificationReport.signingIdentityChanged ||
      (instCert && candCert && instCert !== candCert),
  );
  const requiresUninstallFirst = downgradeDetected || signerMismatch;

  if (downgradeDetected) {
    return {
      ...base,
      readyToPromptInstall: true,
      code: 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL',
      downgradeDetected: true,
      signerMismatch,
      requiresUninstallFirst: true,
      summary: `Candidate versionCode ${input.candidateVersionCode} is older than installed ${input.installedVersionCode}; uninstall first before prompting install.`,
    };
  }

  if (signerMismatch) {
    return {
      ...base,
      readyToPromptInstall: true,
      code: 'SIGNER_MISMATCH_REQUIRES_UNINSTALL',
      downgradeDetected: false,
      signerMismatch: true,
      requiresUninstallFirst: true,
      summary: 'Signing certificate changed; Android requires uninstalling the existing app before installing this candidate.',
    };
  }

  return {
    ...base,
    readyToPromptInstall: true,
    code: 'READY_TO_PROMPT',
    downgradeDetected: false,
    signerMismatch: false,
    requiresUninstallFirst: false,
    summary: 'Verified APK passed preflight checks and is ready for explicit user-confirmed installation.',
  };
}

export function createRuntimeTestPlan(input: {
  planId: string;
  projectId: string;
  buildId: string;
  packageName: string;
  expectedOutputSha256: string;
  expectedVersionCode: number;
  expectedSignerCertSha256: string | null;
  splitCount: number;
  requiresUninstallFirst: boolean;
  verificationReport: BuildVerificationSummaryRef | null;
  createdAtIso?: string;
}): RuntimeTestPlan {
  if (!input.verificationReport?.allChecksPassed || !input.verificationReport.installableCandidate) {
    throw new Error('Cannot create a runtime test plan for an unverified or unsigned APK build.');
  }
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Runtime test plan input contains forbidden secret key(s): ${forbidden.join(', ')}`);
  }

  const checks: RuntimeTestCheckSpec[] = [
    { id: 'STAGED_DIGEST_MATCH', label: 'Staged APK SHA-256 Digest Match', required: true },
    { id: 'INSTALLED_PACKAGE_VERIFY', label: 'Installed Package & VersionCode Verification', required: true },
  ];
  if (input.splitCount > 1) {
    checks.push({
      id: 'SPLIT_COHERENCE_CHECK',
      label: 'Split APK Coherence Verification',
      required: true,
    });
  }
  checks.push(
    { id: 'EXPLICIT_LAUNCH_SMOKE', label: 'Explicit User-Triggered Launch Smoke', required: true },
    { id: 'COLD_START_CRASH_FREE', label: 'Cold-Start Crash-Free Observation', required: true },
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
    requiresExplicitUserConfirmation: true,
    autoInstallAllowed: false,
    autoLaunchAllowed: false,
    checks,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };
}

export function evaluateRuntimeTestEvidence(
  plan: RuntimeTestPlan,
  evidence: RuntimeTestEvidenceInput,
): RuntimeTestEvidenceReport {
  if (evidence.evidenceType !== 'OBSERVED_DEVICE') {
    return {
      overallStatus: 'UNAVAILABLE',
      passedCheckIds: [],
      failedCheckIds: [],
      pendingCheckIds: plan.checks.map((c) => c.id),
      neverFabricatedLaunchSuccess: true,
      summary: 'Device runtime evidence is unavailable; launch/install results were not fabricated.',
    };
  }

  const obsById: Record<RuntimeTestCheckSpec['id'], RuntimeObservationValue> = {
    STAGED_DIGEST_MATCH: evidence.stagedDigestMatched ?? 'NOT_OBSERVED',
    INSTALLED_PACKAGE_VERIFY: evidence.installedPackageVerified ?? 'NOT_OBSERVED',
    SPLIT_COHERENCE_CHECK: evidence.splitCoherenceVerified ?? 'NOT_OBSERVED',
    EXPLICIT_LAUNCH_SMOKE: evidence.launchIntentDispatched ?? 'NOT_OBSERVED',
    COLD_START_CRASH_FREE: evidence.coldStartCrashFree ?? 'NOT_OBSERVED',
  };

  const passedCheckIds: RuntimeTestCheckSpec['id'][] = [];
  const failedCheckIds: RuntimeTestCheckSpec['id'][] = [];
  const pendingCheckIds: RuntimeTestCheckSpec['id'][] = [];

  for (const check of plan.checks) {
    const val = obsById[check.id];
    if (val === 'PASS') passedCheckIds.push(check.id);
    else if (val === 'FAIL') failedCheckIds.push(check.id);
    else pendingCheckIds.push(check.id);
  }

  if (failedCheckIds.length > 0) {
    return {
      overallStatus: 'FAILED',
      passedCheckIds,
      failedCheckIds,
      pendingCheckIds,
      neverFabricatedLaunchSuccess: true,
      summary: `${failedCheckIds.length} observed runtime check(s) failed: ${failedCheckIds.join(', ')}.`,
    };
  }
  if (pendingCheckIds.length > 0) {
    return {
      overallStatus: 'PENDING_OBSERVATION',
      passedCheckIds,
      failedCheckIds,
      pendingCheckIds,
      neverFabricatedLaunchSuccess: true,
      summary: `${passedCheckIds.length}/${plan.checks.length} observed checks passed; awaiting ${pendingCheckIds.join(', ')}.`,
    };
  }

  return {
    overallStatus: 'VERIFIED_PASS',
    passedCheckIds,
    failedCheckIds,
    pendingCheckIds,
    neverFabricatedLaunchSuccess: true,
    summary: `All ${plan.checks.length} observed device runtime checks passed.`,
  };
}
