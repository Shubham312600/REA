/**
 * Unified build contracts bridging the client 10-stage rebuild pipeline
 * (`src/engines/rebuildPipelineEngine.ts`) and the isolated host 8-stage worker
 * (`server/rebuild/hostServer.ts`).
 *
 * Pure, browser- and Node-safe module. Never imports Node built-ins, signing keys,
 * or shell execution primitives.
 */

import {
  REBUILD_PIPELINE_STAGES,
  type RebuildArtifactMetadata,
  type RebuildStage,
  type RebuildStageStatus,
  type RebuildVerificationCheck,
  type RebuildVerificationReport,
  type SigningProfileKind,
  type SigningProfileSummary,
} from '../../engines/rebuildPipelineEngine';

export {
  REBUILD_PIPELINE_STAGES,
  type RebuildArtifactMetadata,
  type RebuildStage,
  type RebuildStageStatus,
  type RebuildVerificationCheck,
  type RebuildVerificationReport,
  type SigningProfileKind,
  type SigningProfileSummary,
};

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
  'zip_pack',
  'zip_align',
  'dex_verify',
  'smali_assemble',
  'baksmali_disassemble',
  'resource_compile',
  'manifest_link',
  'apk_sign',
  'apk_verify',
  'package_install',
] as const;

export type ToolchainToolId = (typeof TOOLCHAIN_TOOL_IDS)[number];

export type BuildStagePhase = 'preflight' | 'execution' | 'post_verify';
export type BuildJobMode = 'clean' | 'incremental';
export type BuildTargetFormat = 'single_apk' | 'split_set';

export const BUILD_STAGE_LIFECYCLE_STATUSES = [
  'queued',
  'preparing',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'skipped',
  'recovering',
] as const;

export type BuildStageLifecycleStatus = (typeof BUILD_STAGE_LIFECYCLE_STATUSES)[number];

export interface CanonicalStageMapping {
  clientStage: RebuildStage;
  order: number;
  phase: BuildStagePhase;
  hostStages: ReadonlyArray<HostRebuildStage>;
  requiredToolIds: ReadonlyArray<ToolchainToolId>;
  mandatoryVerification: string;
  producesOutputArtifact: boolean;
  resumable: boolean;
}

export const CANONICAL_STAGE_MAP: Readonly<Record<RebuildStage, CanonicalStageMapping>> = {
  VALIDATE_PROJECT: {
    clientStage: 'VALIDATE_PROJECT',
    order: 0,
    phase: 'preflight',
    hostStages: [],
    requiredToolIds: [],
    mandatoryVerification: 'Source APK SHA-256, project id, and immutable input snapshot bounds verified.',
    producesOutputArtifact: false,
    resumable: true,
  },
  VALIDATE_EDITS: {
    clientStage: 'VALIDATE_EDITS',
    order: 1,
    phase: 'preflight',
    hostStages: [],
    requiredToolIds: [],
    mandatoryVerification: 'Every working-copy revision matches a supported editable format and passes hygiene checks.',
    producesOutputArtifact: false,
    resumable: true,
  },
  RECONSTRUCT_STAGING: {
    clientStage: 'RECONSTRUCT_STAGING',
    order: 2,
    phase: 'execution',
    hostStages: ['DECODE_AND_STAGE', 'APPLY_EDITS'],
    requiredToolIds: ['baksmali_disassemble'],
    mandatoryVerification: 'Isolated staging directory checksum matches base snapshot plus applied edit hashes.',
    producesOutputArtifact: false,
    resumable: true,
  },
  COMPILE_RESOURCES: {
    clientStage: 'COMPILE_RESOURCES',
    order: 3,
    phase: 'execution',
    hostStages: ['REBUILD_RESOURCES'],
    requiredToolIds: ['resource_compile', 'manifest_link'],
    mandatoryVerification: 'Compiled resources.arsc and binary AndroidManifest.xml parse cleanly with zero missing references.',
    producesOutputArtifact: false,
    resumable: true,
  },
  ASSEMBLE_SMALI: {
    clientStage: 'ASSEMBLE_SMALI',
    order: 4,
    phase: 'execution',
    hostStages: ['ASSEMBLE_DEX'],
    requiredToolIds: ['smali_assemble', 'dex_verify'],
    mandatoryVerification: 'Every emitted classes*.dex passes header magic, checksum, SHA-1 signature, and size verification.',
    producesOutputArtifact: false,
    resumable: true,
  },
  PACKAGE_APK: {
    clientStage: 'PACKAGE_APK',
    order: 5,
    phase: 'execution',
    hostStages: ['PACKAGE_APK'],
    requiredToolIds: ['zip_pack'],
    mandatoryVerification: 'ZIP central directory, entry CRCs, compression modes, and duplicate-entry checks pass.',
    producesOutputArtifact: true,
    resumable: true,
  },
  ALIGN_APK: {
    clientStage: 'ALIGN_APK',
    order: 6,
    phase: 'execution',
    hostStages: ['ZIPALIGN'],
    requiredToolIds: ['zip_align'],
    mandatoryVerification: 'Uncompressed entries verified 4-byte aligned and native .so libraries 16 KiB aligned when targeted.',
    producesOutputArtifact: true,
    resumable: true,
  },
  SIGN_APK: {
    clientStage: 'SIGN_APK',
    order: 7,
    phase: 'execution',
    hostStages: ['SIGN_APK'],
    requiredToolIds: ['apk_sign'],
    mandatoryVerification: 'APK Signature Scheme block written with user-controlled key custody; zero secret leakage.',
    producesOutputArtifact: true,
    resumable: false,
  },
  VERIFY_OUTPUT: {
    clientStage: 'VERIFY_OUTPUT',
    order: 8,
    phase: 'execution',
    hostStages: ['VERIFY_OUTPUT'],
    requiredToolIds: ['apk_verify', 'dex_verify'],
    mandatoryVerification: 'Independent verifier confirms ZIP integrity, alignment, DEX headers, manifest, and APK signature.',
    producesOutputArtifact: true,
    resumable: true,
  },
  COMPARE_AND_REPORT: {
    clientStage: 'COMPARE_AND_REPORT',
    order: 9,
    phase: 'post_verify',
    hostStages: [],
    requiredToolIds: [],
    mandatoryVerification: 'Output artifact diff and signer identity delta recorded against immutable baseline.',
    producesOutputArtifact: false,
    resumable: true,
  },
};

const HOST_TO_CLIENT_STAGE: Readonly<Record<HostRebuildStage, RebuildStage>> = {
  DECODE_AND_STAGE: 'RECONSTRUCT_STAGING',
  APPLY_EDITS: 'RECONSTRUCT_STAGING',
  REBUILD_RESOURCES: 'COMPILE_RESOURCES',
  ASSEMBLE_DEX: 'ASSEMBLE_SMALI',
  PACKAGE_APK: 'PACKAGE_APK',
  ZIPALIGN: 'ALIGN_APK',
  SIGN_APK: 'SIGN_APK',
  VERIFY_OUTPUT: 'VERIFY_OUTPUT',
};

export function getCanonicalStageSpec(stage: RebuildStage): CanonicalStageMapping {
  return CANONICAL_STAGE_MAP[stage];
}

export function mapClientStageToHostStages(stage: RebuildStage): ReadonlyArray<HostRebuildStage> {
  return CANONICAL_STAGE_MAP[stage].hostStages;
}

export function mapHostStageToClientStage(hostStage: HostRebuildStage): RebuildStage {
  return HOST_TO_CLIENT_STAGE[hostStage];
}

export function listAllMappedHostStages(): HostRebuildStage[] {
  const seen = new Set<HostRebuildStage>();
  const ordered: HostRebuildStage[] = [];
  for (const stage of REBUILD_PIPELINE_STAGES) {
    for (const hostStage of CANONICAL_STAGE_MAP[stage].hostStages) {
      if (!seen.has(hostStage)) {
        seen.add(hostStage);
        ordered.push(hostStage);
      }
    }
  }
  return ordered;
}

export function isTerminalBuildStageStatus(status: BuildStageLifecycleStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'skipped';
}

export function mapLifecycleStatusToLegacyStageStatus(
  status: BuildStageLifecycleStatus,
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

export interface BuildArtifactRecord {
  artifactId: string;
  jobId: string;
  kind: 'base_apk' | 'split_apk' | 'aligned_apk' | 'signed_apk' | 'dex' | 'arsc' | 'manifest' | 'report';
  relativePath: string;
  sha256Hex: string;
  byteSize: number;
  verified: boolean;
  verificationNote: string;
  createdAtIso: string;
}

export interface BuildStageRecord {
  jobId: string;
  clientStage: RebuildStage;
  hostStages: ReadonlyArray<HostRebuildStage>;
  status: BuildStageLifecycleStatus;
  attempt: number;
  startedAtIso: string | null;
  finishedAtIso: string | null;
  durationMs: number | null;
  inputDigestSha256: string | null;
  outputDigestSha256: string | null;
  verificationPassed: boolean;
  verificationSummary: string;
  errorCode: string | null;
  errorMessage: string | null;
  checkpointRef: string | null;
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
  executionTarget: 'IN_PROCESS_JS' | 'NATIVE_ANDROID_JVM' | 'NATIVE_ANDROID_NDK' | 'OPTIONAL_HOST_WORKER';
  status: BuildStageLifecycleStatus;
  currentStage: RebuildStage | null;
  stages: BuildStageRecord[];
  artifacts: BuildArtifactRecord[];
  createdAtIso: string;
  updatedAtIso: string;
  cancelledByUser: boolean;
  verificationReport: RebuildVerificationReport | null;
  outputMetadata: RebuildArtifactMetadata | null;
  failureSummary: string | null;
}

export interface ToolchainStageExecutionRequest {
  jobId: string;
  projectId: string;
  stage: RebuildStage;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  stagingRootRef: string;
  revisionIds: ReadonlyArray<string>;
  signingProfile: SigningProfileSummary | null;
}

export type ToolchainStageExecutionResult =
  | {
      ok: true;
      outputDigestSha256: string;
      verificationPassed: boolean;
      verificationSummary: string;
      artifacts: BuildArtifactRecord[];
    }
  | {
      ok: false;
      code: string;
      message: string;
      retryable: boolean;
    };

export interface ToolchainAdapterContract {
  readonly adapterId: string;
  readonly label: string;
  readonly executionTarget: BuildJobRecord['executionTarget'];
  readonly supportedTools: ReadonlyArray<ToolchainToolId>;
  readonly rootRequired: false;
  runStage(
    request: ToolchainStageExecutionRequest,
    signal?: AbortSignal,
  ): Promise<ToolchainStageExecutionResult>;
}

export const FORBIDDEN_BUILD_SECRET_KEYS: ReadonlySet<string> = new Set([
  'password',
  'storepassword',
  'keypassword',
  'privatekey',
  'privatekeypem',
  'keystore',
  'keystorebytes',
  'keystorebase64',
  'secret',
  'shell',
  'command',
  'cmd',
  'exec',
  'args',
]);

export function findForbiddenSecretKeys(value: unknown, path = '$', depth = 0): string[] {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return [];
  }
  const found: string[] = [];
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      found.push(...findForbiddenSecretKeys(value[i], `${path}[${i}]`, depth + 1));
    }
    return found;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_BUILD_SECRET_KEYS.has(key.toLowerCase())) {
      found.push(`${path}.${key}`);
    }
    found.push(...findForbiddenSecretKeys(entry, `${path}.${key}`, depth + 1));
  }
  return found;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function createInitialBuildStageRecords(
  jobId: string,
  _nowIso: string = new Date().toISOString(),
): BuildStageRecord[] {
  return REBUILD_PIPELINE_STAGES.map((clientStage) => ({
    jobId,
    clientStage,
    hostStages: CANONICAL_STAGE_MAP[clientStage].hostStages,
    status: 'queued',
    attempt: 0,
    startedAtIso: null,
    finishedAtIso: null,
    durationMs: null,
    inputDigestSha256: null,
    outputDigestSha256: null,
    verificationPassed: false,
    verificationSummary: '',
    errorCode: null,
    errorMessage: null,
    checkpointRef: null,
  }));
}

export interface BuildJobValidationResult {
  ok: boolean;
  errors: string[];
  forbiddenKeyPaths: string[];
}

export function validateBuildJobRecord(record: BuildJobRecord): BuildJobValidationResult {
  const errors: string[] = [];
  const forbiddenKeyPaths = findForbiddenSecretKeys(record);

  if (forbiddenKeyPaths.length > 0) {
    errors.push(`Forbidden secret or shell key(s) detected: ${forbiddenKeyPaths.join(', ')}`);
  }
  if (!record.jobId || record.jobId.trim().length === 0) {
    errors.push('jobId is required.');
  }
  if (!record.projectId || record.projectId.trim().length === 0) {
    errors.push('projectId is required.');
  }
  if (!SHA256_HEX_RE.test(record.sourceApkSha256)) {
    errors.push('sourceApkSha256 must be a valid 64-character hex SHA-256 digest.');
  }
  if (record.mode !== 'clean' && record.mode !== 'incremental') {
    errors.push(`Unsupported build mode: ${String(record.mode)}`);
  }
  if (record.targetFormat !== 'single_apk' && record.targetFormat !== 'split_set') {
    errors.push(`Unsupported targetFormat: ${String(record.targetFormat)}`);
  }
  if (!BUILD_STAGE_LIFECYCLE_STATUSES.includes(record.status)) {
    errors.push(`Invalid job status: ${String(record.status)}`);
  }

  const stageNamesSeen = new Set<RebuildStage>();
  for (const stage of record.stages) {
    if (stageNamesSeen.has(stage.clientStage)) {
      errors.push(`Duplicate stage record for ${stage.clientStage}.`);
    }
    stageNamesSeen.add(stage.clientStage);

    if (!BUILD_STAGE_LIFECYCLE_STATUSES.includes(stage.status)) {
      errors.push(`Invalid lifecycle status '${String(stage.status)}' for stage ${stage.clientStage}.`);
    }
    if (stage.status === 'succeeded' && !stage.verificationPassed) {
      errors.push(`Stage ${stage.clientStage} is marked succeeded without verificationPassed=true.`);
    }
    if (stage.outputDigestSha256 !== null && !SHA256_HEX_RE.test(stage.outputDigestSha256)) {
      errors.push(`Stage ${stage.clientStage} has invalid outputDigestSha256.`);
    }
  }

  for (const artifact of record.artifacts) {
    if (!SHA256_HEX_RE.test(artifact.sha256Hex)) {
      errors.push(`Artifact ${artifact.artifactId} has invalid sha256Hex.`);
    }
    if (!Number.isFinite(artifact.byteSize) || artifact.byteSize < 0) {
      errors.push(`Artifact ${artifact.artifactId} has invalid byteSize.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    forbiddenKeyPaths,
  };
}
