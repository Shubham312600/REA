import {
  REBUILD_PIPELINE_STAGES,
  type RebuildArtifactMetadata,
  type RebuildStage,
  type RebuildStageStatus,
  type SigningProfileSummary,
} from '../../engines/rebuildPipelineEngine';

export { REBUILD_PIPELINE_STAGES };
export type { RebuildArtifactMetadata, RebuildStage, RebuildStageStatus, SigningProfileSummary };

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
  'apk_decode',
  'smali_assemble',
  'dex_verify',
  'resource_compile',
  'manifest_link',
  'zip_pack',
  'zip_align',
  'apk_sign',
  'signature_verify',
  'package_install',
] as const;

export type ToolchainToolId = (typeof TOOLCHAIN_TOOL_IDS)[number];

export type BuildExecutionTarget =
  | 'IN_PROCESS_JS'
  | 'NATIVE_ANDROID_JVM'
  | 'NATIVE_ANDROID_NDK'
  | 'OPTIONAL_HOST_WORKER';

export type BuildJobMode = 'clean' | 'incremental';
export type BuildTargetFormat = 'single_apk' | 'split_set';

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
  order: number;
  clientStage: RebuildStage;
  label: string;
  hostStages: ReadonlyArray<HostRebuildStage>;
  resumable: boolean;
  mandatoryVerification: string;
}

export const CANONICAL_STAGE_MAP: Record<RebuildStage, CanonicalStageSpec> = {
  VALIDATE_PROJECT: {
    order: 1,
    clientStage: 'VALIDATE_PROJECT',
    label: 'Validate Project',
    hostStages: [],
    resumable: true,
    mandatoryVerification: 'Confirm immutable source APK hash, package identity, and storage headroom.',
  },
  VALIDATE_EDITS: {
    order: 2,
    clientStage: 'VALIDATE_EDITS',
    label: 'Validate Edits',
    hostStages: [],
    resumable: true,
    mandatoryVerification: 'Validate working-copy revision syntax, paths, and secret hygiene before staging.',
  },
  RECONSTRUCT_STAGING: {
    order: 3,
    clientStage: 'RECONSTRUCT_STAGING',
    label: 'Reconstruct Staging',
    hostStages: ['DECODE_AND_STAGE', 'APPLY_EDITS'],
    resumable: true,
    mandatoryVerification: 'Materialize isolated build snapshot and verify SHA-256 of staged overlays.',
  },
  COMPILE_RESOURCES: {
    order: 4,
    clientStage: 'COMPILE_RESOURCES',
    label: 'Compile Resources',
    hostStages: ['REBUILD_RESOURCES'],
    resumable: true,
    mandatoryVerification: 'Compile/link XML & ARSC resources and independently validate AXML/ARSC headers.',
  },
  ASSEMBLE_SMALI: {
    order: 5,
    clientStage: 'ASSEMBLE_SMALI',
    label: 'Assemble Smali',
    hostStages: ['ASSEMBLE_DEX'],
    resumable: true,
    mandatoryVerification: 'Assemble modified Smali sources and verify DEX magic, size, Adler-32, and SHA-1.',
  },
  PACKAGE_APK: {
    order: 6,
    clientStage: 'PACKAGE_APK',
    label: 'Package APK',
    hostStages: ['PACKAGE_APK'],
    resumable: true,
    mandatoryVerification: 'Reconstruct deterministic ZIP archive with stale signatures stripped and STORE rules enforced.',
  },
  ALIGN_APK: {
    order: 7,
    clientStage: 'ALIGN_APK',
    label: 'Align APK',
    hostStages: ['ZIPALIGN'],
    resumable: true,
    mandatoryVerification: 'Verify byte-exact 4-byte general and 4 KiB / 16 KiB native .so page alignment.',
  },
  SIGN_APK: {
    order: 8,
    clientStage: 'SIGN_APK',
    label: 'Sign APK',
    hostStages: ['SIGN_APK'],
    resumable: false,
    mandatoryVerification: 'Sign using non-secret custody reference and verify archive signature schemes (v2/v3).',
  },
  VERIFY_OUTPUT: {
    order: 9,
    clientStage: 'VERIFY_OUTPUT',
    label: 'Verify Output',
    hostStages: ['VERIFY_OUTPUT'],
    resumable: true,
    mandatoryVerification: 'Pass all independent archive, manifest, resource, DEX, alignment, inventory, and signature gates.',
  },
  COMPARE_AND_REPORT: {
    order: 10,
    clientStage: 'COMPARE_AND_REPORT',
    label: 'Compare & Report',
    hostStages: [],
    resumable: true,
    mandatoryVerification: 'Produce differential baseline-vs-candidate report and immutable build manifest.',
  },
};

const HOST_TO_CLIENT_STAGE: Record<HostRebuildStage, RebuildStage> = {
  DECODE_AND_STAGE: 'RECONSTRUCT_STAGING',
  APPLY_EDITS: 'RECONSTRUCT_STAGING',
  REBUILD_RESOURCES: 'COMPILE_RESOURCES',
  ASSEMBLE_DEX: 'ASSEMBLE_SMALI',
  PACKAGE_APK: 'PACKAGE_APK',
  ZIPALIGN: 'ALIGN_APK',
  SIGN_APK: 'SIGN_APK',
  VERIFY_OUTPUT: 'VERIFY_OUTPUT',
};

export interface BuildStageRecord {
  jobId: string;
  clientStage: RebuildStage;
  status: BuildLifecycleStatus;
  verificationPassed: boolean;
  outputDigestSha256: string | null;
  startedAtIso: string | null;
  completedAtIso: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  resumedFromCheckpoint: boolean;
}

export interface BuildArtifactRecord {
  artifactId: string;
  kind: 'signed_apk' | 'unsigned_apk' | 'aligned_apk' | 'split_apk' | 'dex' | 'arsc' | 'report' | 'manifest';
  relativePath: string;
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
  executionTarget: BuildExecutionTarget;
  status: BuildLifecycleStatus;
  currentStage: RebuildStage | null;
  stages: BuildStageRecord[];
  artifacts: BuildArtifactRecord[];
  createdAtIso: string;
  updatedAtIso: string;
  cancelledByUser: boolean;
  verificationReport: {
    allChecksPassed: boolean;
    installableCandidate: boolean;
    signingIdentityChanged: boolean;
    summary: string;
  } | null;
  outputMetadata: RebuildArtifactMetadata | null;
  failureSummary: string | null;
}

const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'storepassword',
  'keypassword',
  'kspass',
  'keypass',
  'privatekey',
  'privatekeypem',
  'keystore',
  'keystorebytes',
  'keystorebase64',
  'secret',
  'apitoken',
  'authtoken',
  'shell',
  'command',
  'exec',
]);

const SHA256_RE = /^[a-f0-9]{64}$/i;

export function getCanonicalStageSpec(stage: RebuildStage): CanonicalStageSpec {
  return CANONICAL_STAGE_MAP[stage];
}

export function mapClientStageToHostStages(stage: RebuildStage): ReadonlyArray<HostRebuildStage> {
  return CANONICAL_STAGE_MAP[stage].hostStages;
}

export function mapHostStageToClientStage(hostStage: HostRebuildStage): RebuildStage {
  return HOST_TO_CLIENT_STAGE[hostStage];
}

export function listAllMappedHostStages(): HostRebuildStage[] {
  const out: HostRebuildStage[] = [];
  for (const clientStage of REBUILD_PIPELINE_STAGES) {
    for (const hs of CANONICAL_STAGE_MAP[clientStage].hostStages) {
      if (!out.includes(hs)) out.push(hs);
    }
  }
  return out;
}

export function createInitialBuildStageRecords(
  jobId: string,
  _nowIso?: string,
): BuildStageRecord[] {
  return REBUILD_PIPELINE_STAGES.map((clientStage) => ({
    jobId,
    clientStage,
    status: 'queued',
    verificationPassed: false,
    outputDigestSha256: null,
    startedAtIso: null,
    completedAtIso: null,
    errorCode: null,
    errorMessage: null,
    resumedFromCheckpoint: false,
  }));
}

export function isTerminalBuildStageStatus(status: BuildLifecycleStatus): boolean {
  return (
    status === 'succeeded' ||
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'skipped'
  );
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

export function findForbiddenSecretKeys(
  value: unknown,
  path = '$',
  visited = new Set<unknown>(),
): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (visited.has(value)) return [];
  visited.add(value);

  const hits: string[] = [];
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      hits.push(...findForbiddenSecretKeys(value[i], `${path}[${i}]`, visited));
    }
    return hits;
  }

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.replace(/[-_]/g, '').toLowerCase();
    const nextPath = `${path}.${key}`;
    if (FORBIDDEN_SECRET_KEYS.has(normalized)) {
      hits.push(nextPath);
    }
    hits.push(...findForbiddenSecretKeys(nested, nextPath, visited));
  }
  return hits;
}

export function validateBuildJobRecord(job: BuildJobRecord): {
  ok: boolean;
  errors: string[];
  forbiddenKeyPaths: string[];
} {
  const errors: string[] = [];
  const forbiddenKeyPaths = findForbiddenSecretKeys(job);
  if (forbiddenKeyPaths.length > 0) {
    errors.push(`Forbidden secret/shell key(s) detected: ${forbiddenKeyPaths.join(', ')}`);
  }

  if (!job.jobId.trim()) errors.push('jobId is required.');
  if (!job.projectId.trim()) errors.push('projectId is required.');
  if (!SHA256_RE.test(job.sourceApkSha256)) {
    errors.push('sourceApkSha256 must be a valid 64-character hex digest.');
  }

  const expectedStages = new Set<string>(REBUILD_PIPELINE_STAGES);
  if (job.stages.length !== REBUILD_PIPELINE_STAGES.length) {
    errors.push(`stages must contain exactly ${REBUILD_PIPELINE_STAGES.length} canonical stages.`);
  }
  for (const stage of job.stages) {
    if (!expectedStages.has(stage.clientStage)) {
      errors.push(`Unknown stage "${stage.clientStage}".`);
    }
    if (stage.status === 'succeeded' && !stage.verificationPassed) {
      errors.push(
        `Stage "${stage.clientStage}" cannot be marked succeeded without verificationPassed=true.`,
      );
    }
    if (stage.outputDigestSha256 !== null && !SHA256_RE.test(stage.outputDigestSha256)) {
      errors.push(`Stage "${stage.clientStage}" has invalid outputDigestSha256.`);
    }
  }

  if (job.status === 'succeeded' && !job.verificationReport?.allChecksPassed) {
    errors.push('Build job cannot be marked succeeded without verified allChecksPassed=true.');
  }

  return {
    ok: errors.length === 0,
    errors,
    forbiddenKeyPaths,
  };
}
