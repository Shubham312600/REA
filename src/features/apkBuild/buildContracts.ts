/**
 * Unified contracts, canonical stage map, validation, and secret-hygiene guards
 * for the autonomous APK build pipeline.
 *
 * Lives under `src/features/apkBuild/` (not `build/`) so root/generic build-artifact
 * exclusion filters never drop these source files during sync or CI export.
 */

import {
  REBUILD_PIPELINE_STAGES,
  type RebuildStage,
  type RebuildStageStatus,
  type SigningProfileSummary,
} from '../../engines/rebuildPipelineEngine';

export { REBUILD_PIPELINE_STAGES };
export type { RebuildStage, RebuildStageStatus, SigningProfileSummary };

export const HOST_REBUILD_STAGES = [
  'DECODE_AND_STAGE',
  'APPLY_EDITS',
  'REBUILD_RESOURCES',
  'ASSEMBLE_DEX',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
] as const;

export type HostRebuildStage = (typeof HOST_REBUILD_STAGES)[number];

export const TOOLCHAIN_TOOL_IDS = [
  'zip_inspect',
  'zip_pack',
  'zip_align',
  'manifest_decode',
  'resource_compile',
  'manifest_link',
  'dex_verify',
  'smali_assemble',
  'apk_sign',
  'package_install',
] as const;

export type ToolchainToolId = (typeof TOOLCHAIN_TOOL_IDS)[number];

export type ExecutionTarget =
  | 'IN_PROCESS_JS'
  | 'NATIVE_ANDROID_JVM'
  | 'NATIVE_ANDROID_NDK'
  | 'OPTIONAL_HOST_WORKER';

export type BuildJobMode = 'clean' | 'incremental';
export type BuildTargetFormat = 'single_apk' | 'split_apks';

export type BuildLifecycleStatus =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'recovering'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'skipped';

export interface CanonicalStageSpec {
  clientStage: RebuildStage;
  order: number;
  label: string;
  hostStages: readonly HostRebuildStage[];
  resumable: boolean;
  mandatoryVerification: string;
}

export const CANONICAL_STAGE_MAP: Record<RebuildStage, CanonicalStageSpec> = {
  VALIDATE_PROJECT: {
    clientStage: 'VALIDATE_PROJECT',
    order: 1,
    label: 'Validate Project',
    hostStages: [],
    resumable: true,
    mandatoryVerification: 'Verify project exists and immutable source APK SHA-256 matches.',
  },
  VALIDATE_EDITS: {
    clientStage: 'VALIDATE_EDITS',
    order: 2,
    label: 'Validate Edits',
    hostStages: [],
    resumable: true,
    mandatoryVerification: 'Verify working-copy revisions pass syntax, path, and secret checks.',
  },
  RECONSTRUCT_STAGING: {
    clientStage: 'RECONSTRUCT_STAGING',
    order: 3,
    label: 'Reconstruct Staging',
    hostStages: ['DECODE_AND_STAGE', 'APPLY_EDITS'],
    resumable: true,
    mandatoryVerification: 'Verify isolated staging directory matches immutable snapshot digest.',
  },
  COMPILE_RESOURCES: {
    clientStage: 'COMPILE_RESOURCES',
    order: 4,
    label: 'Compile Resources',
    hostStages: ['REBUILD_RESOURCES'],
    resumable: true,
    mandatoryVerification: 'Verify compiled AndroidManifest.xml and resources.arsc binary tables.',
  },
  ASSEMBLE_SMALI: {
    clientStage: 'ASSEMBLE_SMALI',
    order: 5,
    label: 'Assemble Smali',
    hostStages: ['ASSEMBLE_DEX'],
    resumable: true,
    mandatoryVerification: 'Verify emitted DEX headers, magic bytes, Adler-32, SHA-1, and bounds.',
  },
  PACKAGE_APK: {
    clientStage: 'PACKAGE_APK',
    order: 6,
    label: 'Package APK',
    hostStages: ['PACKAGE_APK'],
    resumable: true,
    mandatoryVerification: 'Verify deterministic ZIP packaging, STORE flags, and entry reconciliation.',
  },
  ALIGN_APK: {
    clientStage: 'ALIGN_APK',
    order: 7,
    label: 'Align APK',
    hostStages: ['ZIPALIGN'],
    resumable: true,
    mandatoryVerification: 'Verify 4-byte stored entry alignment and 16 KiB native library alignment.',
  },
  SIGN_APK: {
    clientStage: 'SIGN_APK',
    order: 8,
    label: 'Sign APK',
    hostStages: ['SIGN_APK'],
    resumable: false,
    mandatoryVerification: 'Verify fresh non-recoverable signing execution and certificate fingerprint.',
  },
  VERIFY_OUTPUT: {
    clientStage: 'VERIFY_OUTPUT',
    order: 9,
    label: 'Verify Output',
    hostStages: ['VERIFY_OUTPUT'],
    resumable: true,
    mandatoryVerification: 'Verify all 7 independent structural, alignment, DEX, and signature gates.',
  },
  COMPARE_AND_REPORT: {
    clientStage: 'COMPARE_AND_REPORT',
    order: 10,
    label: 'Compare & Report',
    hostStages: [],
    resumable: true,
    mandatoryVerification: 'Verify differential APK report and immutable build manifest digest.',
  },
};

export interface BuildStageRecord {
  jobId: string;
  clientStage: RebuildStage;
  status: BuildLifecycleStatus;
  attempt: number;
  startedAtIso: string | null;
  completedAtIso: string | null;
  outputDigestSha256: string | null;
  verificationPassed: boolean;
  /** True when the stage runner completed without throwing or returning an error. */
  executionSucceeded?: boolean;
  /** True when the stage actually produced a non-synthetic artifact or valid hex digest. */
  artifactProduced?: boolean;
  /** True only when the stage output passed genuine verification (never a fallback hash). */
  outputVerified?: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface BuildArtifactRef {
  relativePath: string;
  kind: 'unsigned_apk' | 'aligned_apk' | 'signed_apk' | 'split_apk' | 'report' | 'manifest';
  sha256Hex: string;
  byteSize: number;
  verified: boolean;
}

export interface BuildJobRecord {
  jobId: string;
  projectId: string;
  sourceApkSha256: string;
  sourcePackageName: string | null;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  revisionIds: string[];
  signingProfile: SigningProfileSummary | null;
  executionTarget: ExecutionTarget;
  status: BuildLifecycleStatus;
  currentStage: RebuildStage | null;
  stages: BuildStageRecord[];
  artifacts: BuildArtifactRef[];
  createdAtIso: string;
  updatedAtIso: string;
  cancelledByUser: boolean;
  verificationReport: {
    allChecksPassed: boolean;
    installableCandidate: boolean;
    signingIdentityChanged: boolean;
    summary: string;
  } | null;
  outputMetadata: {
    outputApkSha256: string;
    byteSize: number;
    packageName: string | null;
    versionCode: number | null;
  } | null;
  splitSetSummary?: {
    format: 'single_apk' | 'apks' | 'xapk';
    splitCount: number;
    installableSplitSet: boolean;
    packageName: string | null;
    versionCode: number | null;
    signerCertSha256: string | null;
    detectedAbis: string[];
    bundleDigestSha256: string | null;
    summary: string;
  } | null;
  failureSummary: string | null;
}

export function getCanonicalStageSpec(stage: RebuildStage): CanonicalStageSpec {
  return CANONICAL_STAGE_MAP[stage];
}

export function mapClientStageToHostStages(stage: RebuildStage): readonly HostRebuildStage[] {
  return CANONICAL_STAGE_MAP[stage].hostStages;
}

export function mapHostStageToClientStage(hostStage: HostRebuildStage): RebuildStage {
  for (const clientStage of REBUILD_PIPELINE_STAGES) {
    if (CANONICAL_STAGE_MAP[clientStage].hostStages.includes(hostStage)) {
      return clientStage;
    }
  }
  throw new Error(`Unmapped host rebuild stage: ${hostStage}`);
}

export function listAllMappedHostStages(): HostRebuildStage[] {
  const seen = new Set<HostRebuildStage>();
  const out: HostRebuildStage[] = [];
  for (const clientStage of REBUILD_PIPELINE_STAGES) {
    for (const hostStage of CANONICAL_STAGE_MAP[clientStage].hostStages) {
      if (!seen.has(hostStage)) {
        seen.add(hostStage);
        out.push(hostStage);
      }
    }
  }
  return out;
}

export function mapLifecycleStatusToLegacyStageStatus(
  status: BuildLifecycleStatus,
): RebuildStageStatus {
  switch (status) {
    case 'queued':
    case 'preparing':
      return 'PENDING';
    case 'running':
    case 'recovering':
      return 'RUNNING';
    case 'succeeded':
      return 'SUCCEEDED';
    case 'failed':
      return 'FAILED';
    case 'cancelled':
      return 'CANCELLED';
    case 'skipped':
      return 'SKIPPED';
  }
}

export function isTerminalBuildStageStatus(status: BuildLifecycleStatus): boolean {
  return (
    status === 'succeeded' ||
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'skipped'
  );
}

export function createInitialBuildStageRecords(
  jobId: string,
  _nowIso?: string,
): BuildStageRecord[] {
  return REBUILD_PIPELINE_STAGES.map((clientStage) => ({
    jobId,
    clientStage,
    status: 'queued',
    attempt: 0,
    startedAtIso: null,
    completedAtIso: null,
    outputDigestSha256: null,
    verificationPassed: false,
    executionSucceeded: false,
    artifactProduced: false,
    outputVerified: false,
    errorCode: null,
    errorMessage: null,
  }));
}

const FORBIDDEN_SECRET_KEY_PATTERN =
  /^(storepassword|keypassword|keystorepassword|keystorepass|keystorefile|privatekey|privatekeypem|privatekeybytes|keystorebytes|keystorebase64|password|passwd|secret|clientsecret|apikey|accesstoken|refreshtoken|authtoken|bearertoken|shellcommand|rawcommand|execcommand|kspass|keypass|mnemonic|passphrase)$/i;

export function findForbiddenSecretKeys(value: unknown, path = 'root'): string[] {
  const hits: string[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, currentPath: string) => {
    if (!node || typeof node !== 'object') return;
    if (visited.has(node as object)) return;
    visited.add(node as object);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${currentPath}[${i}]`);
      }
      return;
    }

    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const nextPath = `${currentPath}.${key}`;
      const normalizedKey = key.replace(/[_-]/g, '').toLowerCase();
      if (FORBIDDEN_SECRET_KEY_PATTERN.test(normalizedKey)) {
        hits.push(nextPath);
      }
      walk(child, nextPath);
    }
  };

  walk(value, path);
  return hits;
}

export interface BuildJobValidationResult {
  ok: boolean;
  errors: string[];
  forbiddenKeyPaths: string[];
}

export function validateBuildJobRecord(job: BuildJobRecord): BuildJobValidationResult {
  const errors: string[] = [];
  const forbiddenKeyPaths = findForbiddenSecretKeys(job);

  if (forbiddenKeyPaths.length > 0) {
    errors.push(`Forbidden secret or shell key(s) detected: ${forbiddenKeyPaths.join(', ')}`);
  }
  if (!job.jobId || typeof job.jobId !== 'string') {
    errors.push('BuildJobRecord requires a non-empty jobId.');
  }
  if (!job.projectId || typeof job.projectId !== 'string') {
    errors.push('BuildJobRecord requires a non-empty projectId.');
  }
  if (!Array.isArray(job.stages) || job.stages.length !== REBUILD_PIPELINE_STAGES.length) {
    errors.push(`BuildJobRecord must contain exactly ${REBUILD_PIPELINE_STAGES.length} canonical stages.`);
  } else {
    for (const stage of job.stages) {
      if (stage.status === 'succeeded' && !stage.verificationPassed) {
        errors.push(`Stage ${stage.clientStage} cannot be succeeded without verificationPassed=true.`);
      }
      if (stage.status === 'succeeded' && stage.outputVerified === false) {
        errors.push(`Stage ${stage.clientStage} cannot be succeeded when outputVerified=false.`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    forbiddenKeyPaths,
  };
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

export async function sha256HexText(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

export function isValidSha256Hex(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}
