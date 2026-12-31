import type { EditableArtifactFormat, WorkingCopyRevision } from '../core/models';
import { sanitizeRuntimeDetail } from '../core/logger';

export const REBUILD_PIPELINE_STAGES = [
  'VALIDATE_PROJECT',
  'VALIDATE_EDITS',
  'RECONSTRUCT_STAGING',
  'COMPILE_RESOURCES',
  'ASSEMBLE_SMALI',
  'PACKAGE_APK',
  'ALIGN_APK',
  'SIGN_APK',
  'VERIFY_OUTPUT',
  'COMPARE_AND_REPORT',
] as const;

export type RebuildStage = (typeof REBUILD_PIPELINE_STAGES)[number];

export type RebuildStageStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'UNAVAILABLE'
  | 'SKIPPED';

export interface RebuildStageDiagnostic {
  stage: RebuildStage;
  status: RebuildStageStatus;
  code: string;
  message: string;
  timestampEpochMs: number;
}

export type SigningProfileKind = 'DEBUG_TEST' | 'RELEASE';

/**
 * Non-secret summary of a user-controlled signing identity.
 * Plaintext passwords and raw private keys are intentionally excluded from this contract.
 */
export interface SigningProfileSummary {
  profileId: string;
  label: string;
  kind: SigningProfileKind;
  certSha256: string | null;
  keyCustody: 'ANDROID_KEYSTORE' | 'OS_KEYCHAIN' | 'EPHEMERAL_USER_PROMPT' | 'UNAVAILABLE';
}

export interface RebuildRequest {
  projectId: string;
  sourceApkSha256: string;
  sourcePackageName: string | null;
  sourceSigningCertSha256: string | null;
  revisions: WorkingCopyRevision[];
  signingProfile: SigningProfileSummary | null;
  toolchainId?: string;
  inputArtifactId?: string;
  overlayArtifactId?: string;
  overlayManifestSha256?: string;
  registerOutputArtifact?: boolean;
  outputApkRelativePath?: string;
}

export interface RebuildArtifactMetadata {
  artifactId?: string;
  packageName: string | null;
  versionCode: number | null;
  versionName: string | null;
  byteSize: number;
  sha256Hex: string;
  signatureValid: boolean;
  signingCertSha256: string | null;
  schemesApplied?: string[];
  schemesVerified?: string[];
  zipIntegrityOk: boolean;
  supportedAbiSet: string[];
  changedPaths: string[];
}

export interface RebuildVerificationCheck {
  id: string;
  label: string;
  passed: boolean;
  severity: 'INFO' | 'WARNING' | 'ERROR';
  detail: string;
}

export interface RebuildVerificationReport {
  installableCandidate: boolean;
  signingIdentityChanged: boolean;
  checks: RebuildVerificationCheck[];
  outputSha256: string;
  sourceSha256: string;
}

export interface RebuildPipelineResult {
  status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'UNAVAILABLE';
  toolchainLabel: string;
  sourceSha256: string;
  revisionIds: string[];
  stages: RebuildStageDiagnostic[];
  outputArtifact: RebuildArtifactMetadata | null;
  verification: RebuildVerificationReport | null;
  failureReason: string | null;
}

export interface RebuildToolchainAdapter {
  readonly id: string;
  readonly label: string;
  readonly version: string;
  readonly executionTarget: 'BROWSER_ONLY' | 'NATIVE_ANDROID_HOST' | 'ISOLATED_WORKER';
  isAvailable(): boolean;
  runStage?(
    stage: Exclude<RebuildStage, 'VALIDATE_PROJECT' | 'VALIDATE_EDITS' | 'COMPARE_AND_REPORT'>,
    request: RebuildRequest,
    signal?: AbortSignal,
  ): Promise<{ ok: true; detail: string; output?: RebuildArtifactMetadata } | { ok: false; code: string; message: string }>;
}

const SUPPORTED_REBUILD_FORMATS: ReadonlySet<EditableArtifactFormat> = new Set([
  'DECODED_XML',
  'TEXT_RESOURCE',
  'SMALI',
]);

const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'storepassword',
  'keypassword',
  'privatekey',
  'privatekeypem',
  'keystorebytes',
  'secret',
]);

function safeMsg(text: string): string {
  return sanitizeRuntimeDetail(text).text.slice(0, 500);
}

/**
 * Default browser-only adapter. Explicitly reports UNAVAILABLE because browsers
 * cannot safely execute JVM/Android build tools (aapt2, apktool, zipalign, apksigner).
 */
export function createBrowserUnavailableRebuildAdapter(): RebuildToolchainAdapter {
  return {
    id: 'browser_unavailable',
    label: 'Browser-Only Sandbox (No JVM/Android Build Toolchain)',
    version: '0.0.0',
    executionTarget: 'BROWSER_ONLY',
    isAvailable: () => false,
  };
}

/**
 * Detects accidentally attached plaintext secret keys on a signing profile object
 * so credentials are never persisted or emitted into logs.
 */
export function validateSigningProfileHygiene(
  profile: SigningProfileSummary | null,
): { ok: true; warnings: string[] } | { ok: false; code: string; message: string } {
  if (!profile) {
    return {
      ok: false,
      code: 'SIGNING_PROFILE_REQUIRED',
      message: 'Select an explicit user-controlled debug/test or release signing profile before rebuilding.',
    };
  }
  for (const key of Object.keys(profile as unknown as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      return {
        ok: false,
        code: 'PLAINTEXT_SECRET_REJECTED',
        message: 'Signing profile must not contain plaintext passwords or raw private key material.',
      };
    }
  }
  const warnings: string[] = [];
  if (profile.kind === 'DEBUG_TEST') {
    warnings.push('Using a debug/test signing profile — output is not suitable for production distribution.');
  }
  return { ok: true, warnings };
}

/**
 * Pure Stages 1–2 preflight validation for project integrity, supported modification
 * types, revision validation status, and signing-profile hygiene.
 */
export function evaluateRebuildPreflight(
  request: RebuildRequest,
): { ok: true; diagnostics: RebuildStageDiagnostic[] } | { ok: false; diagnostics: RebuildStageDiagnostic[]; reason: string } {
  const now = Date.now();
  const diagnostics: RebuildStageDiagnostic[] = [];

  if (!request.projectId || !request.sourceApkSha256 || !/^[a-f0-9]{64}$/i.test(request.sourceApkSha256)) {
    const msg = 'Valid project ID and 64-character source APK SHA-256 hash are required.';
    diagnostics.push({
      stage: 'VALIDATE_PROJECT',
      status: 'FAILED',
      code: 'INVALID_SOURCE_METADATA',
      message: safeMsg(msg),
      timestampEpochMs: now,
    });
    return { ok: false, diagnostics, reason: msg };
  }

  const profileCheck = validateSigningProfileHygiene(request.signingProfile);
  if (!profileCheck.ok) {
    diagnostics.push({
      stage: 'VALIDATE_PROJECT',
      status: 'FAILED',
      code: profileCheck.code,
      message: safeMsg(profileCheck.message),
      timestampEpochMs: now,
    });
    return { ok: false, diagnostics, reason: profileCheck.message };
  }

  diagnostics.push({
    stage: 'VALIDATE_PROJECT',
    status: 'SUCCEEDED',
    code: 'PROJECT_VALIDATED',
    message: safeMsg(
      profileCheck.warnings.length > 0
        ? `Source project verified. ${profileCheck.warnings.join(' ')}`
        : 'Source project and signing profile metadata verified.',
    ),
    timestampEpochMs: now,
  });

  if (request.revisions.length === 0) {
    const msg = 'No working-copy revisions selected for rebuild.';
    diagnostics.push({
      stage: 'VALIDATE_EDITS',
      status: 'FAILED',
      code: 'NO_REVISIONS_SELECTED',
      message: msg,
      timestampEpochMs: now,
    });
    return { ok: false, diagnostics, reason: msg };
  }

  for (const rev of request.revisions) {
    if (rev.projectId !== request.projectId) {
      const msg = `Revision ${rev.revisionId} does not belong to project ${request.projectId}.`;
      diagnostics.push({
        stage: 'VALIDATE_EDITS',
        status: 'FAILED',
        code: 'CROSS_PROJECT_REVISION',
        message: safeMsg(msg),
        timestampEpochMs: now,
      });
      return { ok: false, diagnostics, reason: msg };
    }
    if (!SUPPORTED_REBUILD_FORMATS.has(rev.format)) {
      const msg = `Unsupported modification format "${rev.format}" on ${rev.artifactPath}; fail-closed.`;
      diagnostics.push({
        stage: 'VALIDATE_EDITS',
        status: 'FAILED',
        code: 'UNSUPPORTED_EDIT_FORMAT',
        message: safeMsg(msg),
        timestampEpochMs: now,
      });
      return { ok: false, diagnostics, reason: msg };
    }
    if (rev.validationStatus === 'INVALID') {
      const msg = `Revision ${rev.revisionId} (${rev.artifactPath}) has validation errors and cannot be rebuilt.`;
      diagnostics.push({
        stage: 'VALIDATE_EDITS',
        status: 'FAILED',
        code: 'INVALID_REVISION_CONTENT',
        message: safeMsg(msg),
        timestampEpochMs: now,
      });
      return { ok: false, diagnostics, reason: msg };
    }
  }

  diagnostics.push({
    stage: 'VALIDATE_EDITS',
    status: 'SUCCEEDED',
    code: 'EDITS_VALIDATED',
    message: `Validated ${request.revisions.length} supported working-copy revision(s).`,
    timestampEpochMs: now,
  });

  return { ok: true, diagnostics };
}

/**
 * Verifies rebuilt output metadata against the source APK.
 * Never marks an output installable merely because ZIP packaging succeeded.
 */
export function verifyRebuildOutput(
  request: RebuildRequest,
  output: RebuildArtifactMetadata,
): RebuildVerificationReport {
  const checks: RebuildVerificationCheck[] = [];

  checks.push({
    id: 'chk_zip_integrity',
    label: 'ZIP & APK Structure Integrity',
    passed: output.zipIntegrityOk && output.byteSize > 0,
    severity: output.zipIntegrityOk && output.byteSize > 0 ? 'INFO' : 'ERROR',
    detail: output.zipIntegrityOk && output.byteSize > 0
      ? `Archive verified (${output.byteSize.toLocaleString()} bytes).`
      : 'Output archive is empty or failed ZIP integrity checks.',
  });

  const pkgMatch = !request.sourcePackageName || output.packageName === request.sourcePackageName;
  checks.push({
    id: 'chk_package_match',
    label: 'Package Name Consistency',
    passed: pkgMatch,
    severity: pkgMatch ? 'INFO' : 'ERROR',
    detail: pkgMatch
      ? `Package name matches (${output.packageName ?? 'unspecified'}).`
      : `Package mismatch: source "${request.sourcePackageName}", output "${output.packageName ?? 'null'}".`,
  });

  const expectedCert = request.signingProfile?.certSha256 ?? null;
  const certMatchesProfile = !expectedCert || output.signingCertSha256 === expectedCert;
  checks.push({
    id: 'chk_signature_valid',
    label: 'APK Signature Validity',
    passed: output.signatureValid && Boolean(output.signingCertSha256) && certMatchesProfile,
    severity: output.signatureValid && Boolean(output.signingCertSha256) && certMatchesProfile ? 'INFO' : 'ERROR',
    detail: !output.signatureValid
      ? 'Output APK signature verification failed.'
      : !certMatchesProfile
      ? 'Output certificate digest does not match the selected signing profile.'
      : 'Output APK signature verified.',
  });

  const signingIdentityChanged = Boolean(
    request.sourceSigningCertSha256 &&
      output.signingCertSha256 &&
      request.sourceSigningCertSha256 !== output.signingCertSha256,
  );
  if (signingIdentityChanged) {
    checks.push({
      id: 'chk_signing_identity_changed',
      label: 'Signing Identity Changed',
      passed: true,
      severity: 'WARNING',
      detail: 'Signing certificate differs from original APK; Android will reject in-place upgrades over the existing app.',
    });
  }

  checks.push({
    id: 'chk_changes_present',
    label: 'Expected Modification Coverage',
    passed: output.changedPaths.length > 0,
    severity: output.changedPaths.length > 0 ? 'INFO' : 'WARNING',
    detail: output.changedPaths.length > 0
      ? `${output.changedPaths.length} modified path(s) recorded.`
      : 'No modified output paths were reported.',
  });

  const hasError = checks.some((c) => !c.passed && c.severity === 'ERROR');
  return {
    installableCandidate: !hasError,
    signingIdentityChanged,
    checks,
    outputSha256: output.sha256Hex,
    sourceSha256: request.sourceApkSha256,
  };
}

/**
 * Executes the explicit 10-stage rebuild and signing pipeline.
 * Fails closed when no real toolchain adapter is available (browser default),
 * on cancellation, or when any stage fails. Never emits a partial output as valid.
 */
export async function executeRebuildPipeline(
  request: RebuildRequest,
  adapter: RebuildToolchainAdapter = createBrowserUnavailableRebuildAdapter(),
  signal?: AbortSignal,
): Promise<RebuildPipelineResult> {
  const revisionIds = request.revisions.map((r) => r.revisionId);
  const baseResult: RebuildPipelineResult = {
    status: 'FAILED',
    toolchainLabel: `${adapter.label} (${adapter.version})`,
    sourceSha256: request.sourceApkSha256,
    revisionIds,
    stages: [],
    outputArtifact: null,
    verification: null,
    failureReason: null,
  };

  if (signal?.aborted) {
    return {
      ...baseResult,
      status: 'CANCELLED',
      failureReason: 'Rebuild cancelled before preflight started.',
      stages: [{
        stage: 'VALIDATE_PROJECT',
        status: 'CANCELLED',
        code: 'ABORTED',
        message: 'Rebuild cancelled by user.',
        timestampEpochMs: Date.now(),
      }],
    };
  }

  const preflight = evaluateRebuildPreflight(request);
  baseResult.stages.push(...preflight.diagnostics);
  if (!preflight.ok) {
    return {
      ...baseResult,
      status: 'FAILED',
      failureReason: safeMsg(preflight.reason),
    };
  }

  if (!adapter.isAvailable() || !adapter.runStage) {
    const reason = 'No JVM/Android rebuild toolchain is available in this browser-only runtime. Connect an isolated worker or native Android host to run Stages 3–10.';
    for (const st of REBUILD_PIPELINE_STAGES.slice(2)) {
      baseResult.stages.push({
        stage: st,
        status: 'UNAVAILABLE',
        code: 'TOOLCHAIN_UNAVAILABLE',
        message: safeMsg(reason),
        timestampEpochMs: Date.now(),
      });
    }
    return {
      ...baseResult,
      status: 'UNAVAILABLE',
      failureReason: reason,
    };
  }

  const execStages: Exclude<RebuildStage, 'VALIDATE_PROJECT' | 'VALIDATE_EDITS' | 'COMPARE_AND_REPORT'>[] = [
    'RECONSTRUCT_STAGING',
    'COMPILE_RESOURCES',
    'ASSEMBLE_SMALI',
    'PACKAGE_APK',
    'ALIGN_APK',
    'SIGN_APK',
    'VERIFY_OUTPUT',
  ];

  let verifiedOutput: RebuildArtifactMetadata | null = null;
  for (const stage of execStages) {
    if (signal?.aborted) {
      baseResult.stages.push({
        stage,
        status: 'CANCELLED',
        code: 'ABORTED',
        message: `Cancelled before ${stage}.`,
        timestampEpochMs: Date.now(),
      });
      return {
        ...baseResult,
        status: 'CANCELLED',
        failureReason: `Rebuild cancelled during ${stage}.`,
      };
    }

    const res = await adapter.runStage(stage, request, signal);
    if (!res.ok) {
      baseResult.stages.push({
        stage,
        status: 'FAILED',
        code: res.code,
        message: safeMsg(res.message),
        timestampEpochMs: Date.now(),
      });
      return {
        ...baseResult,
        status: 'FAILED',
        failureReason: safeMsg(res.message),
      };
    }

    baseResult.stages.push({
      stage,
      status: 'SUCCEEDED',
      code: `${stage}_OK`,
      message: safeMsg(res.detail),
      timestampEpochMs: Date.now(),
    });
    if (res.output) verifiedOutput = res.output;
  }

  if (!verifiedOutput) {
    const msg = 'Toolchain finished without returning verified output artifact metadata.';
    baseResult.stages.push({
      stage: 'COMPARE_AND_REPORT',
      status: 'FAILED',
      code: 'MISSING_OUTPUT_METADATA',
      message: msg,
      timestampEpochMs: Date.now(),
    });
    return {
      ...baseResult,
      status: 'FAILED',
      failureReason: msg,
    };
  }

  const verification = verifyRebuildOutput(request, verifiedOutput);
  baseResult.stages.push({
    stage: 'COMPARE_AND_REPORT',
    status: verification.installableCandidate ? 'SUCCEEDED' : 'FAILED',
    code: verification.installableCandidate ? 'VERIFICATION_PASSED' : 'VERIFICATION_FAILED',
    message: verification.installableCandidate
      ? 'Output passed structural, metadata, and signature checks.'
      : 'Output failed one or more mandatory verification checks.',
    timestampEpochMs: Date.now(),
  });

  return {
    ...baseResult,
    status: verification.installableCandidate ? 'SUCCEEDED' : 'FAILED',
    outputArtifact: verification.installableCandidate ? verifiedOutput : null,
    verification,
    failureReason: verification.installableCandidate
      ? null
      : 'Output failed mandatory verification checks; no valid output was released.',
  };
}
