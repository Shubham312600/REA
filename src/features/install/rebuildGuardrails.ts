export type SigningGuardStatus =
  | 'MATCH'
  | 'MISMATCH_REQUIRES_UNINSTALL'
  | 'EXTERNAL_SIGNING_REQUIRED'
  | 'UNKNOWN';

export interface RebuildGuardrailInput {
  packageName: string | null;
  originalApkSha256: string | null;
  originalApkName: string;
  dirtyOrEditedPaths: readonly string[];
  workingRevisionNumber: number;
  splitCount: number;
  allSplitsValidated: boolean;
  minSdk: number | null;
  targetSdk: number | null;
  deviceApiLevel: number | null;
  originalCertSha256: string | null;
  candidateCertSha256: string | null;
  hasPreviousArtifact: boolean;
  previousArtifactLabel?: string | null;
  isNativeHost: boolean;
  hasExternalRebuildService?: boolean;
  /** Optional independent post-build verification snapshot (Batch 14 install gate). */
  verificationReport?: {
    allChecksPassed: boolean;
    installableCandidate: boolean;
    signingIdentityChanged: boolean;
    summary: string;
  } | null;
  buildManifestId?: string | null;
  expectedOutputSha256?: string | null;
  installedVersionCode?: number | null;
  candidateVersionCode?: number | null;
}

export interface RebuildGuardrailAssessment {
  changeSummary: {
    editedFileCount: number;
    editedPaths: string[];
    workingRevisionNumber: number;
    splitCount: number;
    hasChanges: boolean;
  };
  signingGuard: {
    status: SigningGuardStatus;
    label: string;
    detail: string;
  };
  compatibilityGuard: {
    ok: boolean;
    sdkSummary: string;
    splitSummary: string;
  };
  originalApkImmutable: true;
  originalApkLabel: string;
  previousArtifactRetained: boolean;
  previousArtifactLabel: string | null;
  rollbackNotice: string;
  separationNotice: string;
  canProceedWithRebuild: boolean;
  blockingReasons: string[];
  warnings: string[];
  installGate: {
    allowedToPromptInstall: boolean;
    verificationPassed: boolean;
    downgradeDetected: boolean;
    requiresUninstallFirst: boolean;
    buildManifestId: string | null;
    blockers: string[];
    userConfirmationRequired: true;
  };
}

function normalizeDigest(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  return cleaned.length >= 16 ? cleaned : null;
}

export function evaluateRebuildGuardrails(
  input: RebuildGuardrailInput,
): RebuildGuardrailAssessment {
  const editedPaths = Array.from(new Set(input.dirtyOrEditedPaths.filter(Boolean))).sort();
  const hasChanges = editedPaths.length > 0 || input.workingRevisionNumber > 0;
  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  const origCert = normalizeDigest(input.originalCertSha256);
  const candCert = normalizeDigest(input.candidateCertSha256);

  let signingStatus: SigningGuardStatus = 'UNKNOWN';
  let signingLabel = 'SIGNER UNVERIFIED';
  let signingDetail =
    'Original APK signing certificate metadata could not be matched. Full cryptographic verification requires apksigner on an Android or JVM host.';

  if (!input.hasExternalRebuildService) {
    signingStatus = 'EXTERNAL_SIGNING_REQUIRED';
    signingLabel = 'EXTERNAL SIGNING REQUIRED';
    signingDetail =
      'Rebuilding and re-signing modified APKs requires an external user-controlled rebuild host (see HOST_REBUILD_SERVICE_SPEC.md). REA never holds signing keys or re-signs APKs inside the browser.';
  } else if (origCert && candCert) {
    if (origCert === candCert) {
      signingStatus = 'MATCH';
      signingLabel = 'SIGNER MATCH';
      signingDetail = 'Candidate artifact digest matches the baseline signing certificate fingerprint.';
    } else {
      signingStatus = 'MISMATCH_REQUIRES_UNINSTALL';
      signingLabel = 'SIGNER MISMATCH';
      signingDetail =
        'Rebuilt artifact uses a different signing key than the original APK. Android will reject an in-place update until the conflicting copy is manually uninstalled.';
      warnings.push('Signing certificate mismatch: Android PackageInstaller will block in-place upgrades.');
    }
  } else if (origCert && !candCert) {
    warnings.push('Candidate signing certificate is not yet available for comparison.');
  }

  let sdkSummary =
    input.minSdk !== null || input.targetSdk !== null
      ? `minSdk ${input.minSdk ?? '?'} / targetSdk ${input.targetSdk ?? '?'}`
      : 'SDK levels unavailable';
  let sdkOk = true;

  if (input.deviceApiLevel !== null && input.minSdk !== null) {
    if (input.deviceApiLevel < input.minSdk) {
      sdkOk = false;
      sdkSummary = `Device API ${input.deviceApiLevel} < minSdk ${input.minSdk} (incompatible)`;
      blockingReasons.push(`Target APK requires Android API ${input.minSdk}, higher than this device (API ${input.deviceApiLevel}).`);
    } else {
      sdkSummary = `Device API ${input.deviceApiLevel} meets minSdk ${input.minSdk} (targetSdk ${input.targetSdk ?? '?'})`;
    }
  } else {
    sdkSummary = `${sdkSummary} — no live device API connected`;
  }

  const splitCount = Math.max(1, input.splitCount);
  const splitOk = splitCount <= 1 || input.allSplitsValidated;
  const splitSummary =
    splitCount <= 1
      ? 'Single base APK'
      : input.allSplitsValidated
        ? `Split set (${splitCount} archives validated)`
        : `Split set (${splitCount} archives — incomplete validation)`;

  if (!splitOk) {
    blockingReasons.push('Split APK set is not fully validated; missing config splits can break installation or launch.');
  }

  if (!input.hasExternalRebuildService) {
    blockingReasons.push('No external APK rebuild/signing service is connected in this session.');
  }

  if (!input.isNativeHost) {
    warnings.push('Actual APK install/launch requires the native Android APK build of REA.');
  }

  const previousArtifactRetained = Boolean(input.hasPreviousArtifact);
  const previousArtifactLabel = previousArtifactRetained
    ? input.previousArtifactLabel ?? `${input.originalApkName} (baseline)`
    : null;

  const rollbackNotice = previousArtifactRetained
    ? `Previous artifact "${previousArtifactLabel}" is retained so you can revert or re-stage the baseline build if a rebuilt candidate fails on device. Android does not allow in-place versionCode downgrades without uninstalling first.`
    : 'Baseline APK snapshot remains read-only in storage. Keep an archived copy of any previously installed APK before updating on device, because Android blocks in-place versionCode downgrades.';

  const separationNotice =
    'Reconstructed Preview live edits only update the isolated in-memory XML/resource overlay. Actual App Preview never hot-patches the running APK and always requires a signed rebuild plus explicit PackageInstaller confirmation.';

  const installGateBlockers: string[] = [];
  const expectedShaValid = Boolean(
    input.expectedOutputSha256 && /^[0-9a-f]{64}$/i.test(input.expectedOutputSha256.trim()),
  );
  const verificationPassed = Boolean(
    input.verificationReport?.allChecksPassed && input.verificationReport?.installableCandidate,
  );
  const downgradeDetected = Boolean(
    input.candidateVersionCode !== undefined &&
      input.candidateVersionCode !== null &&
      input.installedVersionCode !== undefined &&
      input.installedVersionCode !== null &&
      input.candidateVersionCode < input.installedVersionCode,
  );
  const signerMismatch =
    signingStatus === 'MISMATCH_REQUIRES_UNINSTALL' ||
    Boolean(input.verificationReport?.signingIdentityChanged);
  const requiresUninstallFirst = signerMismatch || downgradeDetected;

  if (!input.isNativeHost) {
    installGateBlockers.push('Install prompts require the native Android host.');
  }
  if (!verificationPassed) {
    installGateBlockers.push(
      input.verificationReport
        ? `Build did not pass independent verification: ${input.verificationReport.summary}`
        : 'Unsigned or unverified builds cannot be prompted for installation.',
    );
  }
  if (!expectedShaValid) {
    installGateBlockers.push('Missing or invalid 64-character expectedOutputSha256 digest.');
  }
  if (!sdkOk) {
    installGateBlockers.push('Device Android API does not satisfy APK minSdkVersion.');
  }
  if (!splitOk) {
    installGateBlockers.push('Split APK set failed completeness validation.');
  }
  if (downgradeDetected) {
    warnings.push(
      `Version downgrade detected (${input.candidateVersionCode} < ${input.installedVersionCode}); Android requires manually uninstalling the existing app first.`,
    );
  }

  return {
    changeSummary: {
      editedFileCount: editedPaths.length,
      editedPaths,
      workingRevisionNumber: input.workingRevisionNumber,
      splitCount,
      hasChanges,
    },
    signingGuard: {
      status: signingStatus,
      label: signingLabel,
      detail: signingDetail,
    },
    compatibilityGuard: {
      ok: sdkOk && splitOk,
      sdkSummary,
      splitSummary,
    },
    originalApkImmutable: true,
    originalApkLabel: input.originalApkSha256
      ? `${input.originalApkName} (${input.originalApkSha256.slice(0, 12)}…)`
      : input.originalApkName,
    previousArtifactRetained,
    previousArtifactLabel,
    rollbackNotice,
    separationNotice,
    canProceedWithRebuild: blockingReasons.length === 0,
    blockingReasons,
    warnings,
    installGate: {
      allowedToPromptInstall: installGateBlockers.length === 0,
      verificationPassed,
      downgradeDetected,
      requiresUninstallFirst,
      buildManifestId: input.buildManifestId ?? null,
      blockers: installGateBlockers,
      userConfirmationRequired: true,
    },
  };
}
