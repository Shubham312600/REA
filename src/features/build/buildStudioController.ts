/**
 * Pure, browser- and Node-safe state/contract helpers for the Build Studio UI.
 *
 * Enforces:
 * - Zero fake build progress percentages or simulated stage completion.
 * - Strict zero-secret hygiene (never stores passwords, private keys, or keystore bytes).
 * - Truthful platform feasibility and scheduler reporting.
 * - Automatic secret redaction on every log line rendered or exported.
 */

import { redactLogText } from '../../core/logger';
import {
  CANONICAL_STAGE_MAP,
  REBUILD_PIPELINE_STAGES,
  createInitialBuildStageRecords,
  findForbiddenSecretKeys,
  validateBuildJobRecord,
  type BuildJobMode,
  type BuildJobRecord,
  type BuildStageLifecycleStatus,
  type BuildStageRecord,
  type BuildTargetFormat,
  type HostRebuildStage,
  type RebuildStage,
  type SigningProfileSummary,
  type ToolchainToolId,
} from './buildContracts';
import {
  FULL_APK_BUILD_REQUIRED_TOOLS,
  buildToolchainCapabilityRegistry,
  estimateApkBuildRequirements,
  evaluateBuildFeasibility,
  type ApkBuildRequirements,
  type BuildFeasibilityResult,
  type DeviceBuildEnvironment,
  type ObservedToolProbe,
  type ToolchainCapabilityRegistry,
} from './toolchainCapabilities';
import {
  evaluateBuildScheduleDecision,
  type BuildScheduleDecision,
  type DeviceThermalState,
} from './buildRecoveryScheduler';
import type { ReproducibleBuildManifest } from './buildManifestStore';

export type BuildStudioTab = 'overview' | 'capabilities' | 'stages' | 'artifacts' | 'logs';
export type BuildStudioAction = 'run' | 'clean' | 'incremental' | 'cancel' | 'retry';

export interface BuildStudioLogEntry {
  seq: number;
  timestampIso: string;
  level: 'I' | 'W' | 'E';
  stage: RebuildStage | 'SYSTEM';
  message: string;
  redactionCount: number;
}

export interface BuildStudioProjectContext {
  projectId: string;
  projectName: string;
  packageName: string | null;
  sourceApkSha256: string | null;
  apkBytes: number;
  dexCount: number;
  editCount: number;
  isSplitSet: boolean;
  targetSdkVersion: number | null;
  revisionIds: ReadonlyArray<string>;
}

export interface BuildStudioAssessment {
  env: DeviceBuildEnvironment;
  registry: ToolchainCapabilityRegistry;
  requirements: ApkBuildRequirements;
  feasibility: BuildFeasibilityResult;
  schedule: BuildScheduleDecision;
  verifiedRequiredToolCount: number;
  totalRequiredToolCount: number;
}

export interface BuildStudioStageRow {
  clientStage: RebuildStage;
  order: number;
  label: string;
  phase: 'preflight' | 'execution' | 'post_verify';
  hostStages: ReadonlyArray<HostRebuildStage>;
  requiredToolIds: ReadonlyArray<ToolchainToolId>;
  status: BuildStageLifecycleStatus;
  attempt: number;
  durationLabel: string;
  inputDigestShort: string;
  outputDigestShort: string;
  verificationPassed: boolean;
  verificationSummary: string;
  mandatoryVerification: string;
  errorCode: string | null;
  errorMessage: string | null;
  resumable: boolean;
}

export const SIGNING_NON_RECOVERABLE_NOTICE =
  'Original signing private keys can never be recovered from an imported APK. REA only stores non-secret profile metadata and never persists passwords, raw private keys, or keystore bytes.';

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi;
const KEYSTORE_FLAG_RE = /(--(?:ks-pass|key-pass|storepass|keypass)(?:\s+|=))([^\s]+)/gi;
const EMPTY_SHA256_PLACEHOLDER = '0'.repeat(64);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export const STAGE_DISPLAY_LABELS: Readonly<Record<RebuildStage, string>> = {
  VALIDATE_PROJECT: 'Validate Project',
  VALIDATE_EDITS: 'Validate Edits',
  RECONSTRUCT_STAGING: 'Reconstruct Staging',
  COMPILE_RESOURCES: 'Compile Resources',
  ASSEMBLE_SMALI: 'Assemble Smali / DEX',
  PACKAGE_APK: 'Package APK',
  ALIGN_APK: 'Zipalign',
  SIGN_APK: 'Sign APK',
  VERIFY_OUTPUT: 'Verify Output',
  COMPARE_AND_REPORT: 'Compare & Report',
};

export const TOOL_DISPLAY_LABELS: Readonly<Record<ToolchainToolId, string>> = {
  zip_pack: 'ZIP Packager',
  zip_align: 'Zipalign',
  dex_verify: 'DEX Verifier',
  smali_assemble: 'Smali Assembler',
  baksmali_disassemble: 'Baksmali Disassembler',
  resource_compile: 'Resource Compiler (aapt2)',
  manifest_link: 'Manifest Linker',
  apk_sign: 'APK Signer',
  apk_verify: 'Independent APK Verifier',
  package_install: 'Package Installer',
};

export function sanitizeBuildLogMessage(raw: string): { message: string; redactionCount: number } {
  if (!raw) return { message: '', redactionCount: 0 };
  let working = raw;
  let extraRedactions = 0;

  const pemMatches = working.match(PEM_BLOCK_RE);
  if (pemMatches) {
    extraRedactions += pemMatches.length;
    working = working.replace(PEM_BLOCK_RE, '<REDACTED_PRIVATE_KEY>');
  }

  const flagMatches = working.match(KEYSTORE_FLAG_RE);
  if (flagMatches) {
    extraRedactions += flagMatches.length;
    working = working.replace(KEYSTORE_FLAG_RE, '$1<REDACTED>');
  }

  const base = redactLogText(working);
  return {
    message: base.sanitizedText,
    redactionCount: base.redactionCount + extraRedactions,
  };
}

export function createBuildStudioLogEntry(input: {
  seq: number;
  level: 'I' | 'W' | 'E';
  stage: RebuildStage | 'SYSTEM';
  message: string;
  timestampIso?: string;
}): BuildStudioLogEntry {
  const sanitized = sanitizeBuildLogMessage(input.message);
  return {
    seq: input.seq,
    timestampIso: input.timestampIso ?? new Date().toISOString(),
    level: input.level,
    stage: input.stage,
    message: sanitized.message,
    redactionCount: sanitized.redactionCount,
  };
}

export function createDefaultSigningProfiles(bridgeAvailable: boolean): SigningProfileSummary[] {
  return [
    {
      profileId: 'debug-local-profile',
      label: 'Debug / Self-Test Profile',
      kind: 'DEBUG_TEST',
      certSha256: null,
      keyCustody: bridgeAvailable ? 'ANDROID_KEYSTORE' : 'UNAVAILABLE',
    },
    {
      profileId: 'release-user-profile',
      label: 'User-Controlled Release Profile',
      kind: 'RELEASE',
      certSha256: null,
      keyCustody: bridgeAvailable ? 'EPHEMERAL_USER_PROMPT' : 'UNAVAILABLE',
    },
  ];
}

export function evaluateBuildStudioAssessment(input: {
  platform: DeviceBuildEnvironment['platform'];
  sdkInt: number | null;
  release: string | null;
  supportedAbis?: ReadonlyArray<string>;
  availableStorageBytes: number | null;
  totalStorageBytes?: number | null;
  estimatedRamMb: number | null;
  thermalState?: DeviceThermalState;
  batteryPercent?: number | null;
  isCharging?: boolean;
  observedToolProbes?: ReadonlyArray<ObservedToolProbe>;
  mode: BuildJobMode;
  project: BuildStudioProjectContext | null;
  jobId: string;
  nowIso?: string;
}): BuildStudioAssessment {
  const env: DeviceBuildEnvironment = {
    platform: input.platform,
    sdkInt: input.sdkInt,
    release: input.release,
    supportedAbis: input.supportedAbis ?? [],
    availableStorageBytes: input.availableStorageBytes,
    totalStorageBytes: input.totalStorageBytes ?? null,
    estimatedRamMb: input.estimatedRamMb,
    rootRequired: false,
    observedToolProbes: input.observedToolProbes ?? [],
  };

  const registry = buildToolchainCapabilityRegistry(env, input.nowIso);
  const requirements = estimateApkBuildRequirements({
    apkBytes: input.project?.apkBytes ?? 0,
    dexCount: input.project?.dexCount ?? 0,
    editCount: input.project?.editCount ?? 0,
    isSplitSet: input.project?.isSplitSet ?? false,
    mode: input.mode,
    sdkInt: input.project?.targetSdkVersion ?? input.sdkInt,
  });

  const feasibility = evaluateBuildFeasibility(registry, requirements, env);
  const telemetryAvailable =
    input.estimatedRamMb !== null && input.availableStorageBytes !== null;

  const schedule: BuildScheduleDecision = telemetryAvailable
    ? evaluateBuildScheduleDecision(
        {
          availableRamMb: input.estimatedRamMb!,
          availableStorageBytes: input.availableStorageBytes!,
          batteryPercent: input.batteryPercent ?? null,
          isCharging: input.isCharging,
          thermalState: input.thermalState ?? 'NOMINAL',
        },
        {
          jobId: input.jobId,
          estimatedRamMb: requirements.estimatedRamMb,
          requiredStorageBytes: requirements.minFreeStorageBytes,
          mode: input.mode,
          isLargeBuild: (input.project?.apkBytes ?? 0) >= 250 * 1024 * 1024,
        },
      )
    : {
        jobId: input.jobId,
        decision: 'DEFER',
        maxConcurrentStages: 0,
        reasons: [
          `Host RAM and storage telemetry are unavailable on platform "${input.platform}".`,
        ],
        recommendedAction:
          'Connect a native Android host or isolated host worker to measure real device headroom before running builds.',
        safeToDeleteUserFiles: false,
      };

  const verifiedRequiredToolCount = FULL_APK_BUILD_REQUIRED_TOOLS.filter(
    (id) => registry.tools[id].status === 'VERIFIED',
  ).length;

  return {
    env,
    registry,
    requirements,
    feasibility,
    schedule,
    verifiedRequiredToolCount,
    totalRequiredToolCount: FULL_APK_BUILD_REQUIRED_TOOLS.length,
  };
}

export function createInitialBuildStudioJob(input: {
  jobId: string;
  project: BuildStudioProjectContext | null;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  signingProfile: SigningProfileSummary | null;
  executionTarget?: BuildJobRecord['executionTarget'];
  nowIso?: string;
}): BuildJobRecord {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const validSha =
    input.project?.sourceApkSha256 && SHA256_HEX_RE.test(input.project.sourceApkSha256)
      ? input.project.sourceApkSha256.toLowerCase()
      : EMPTY_SHA256_PLACEHOLDER;

  const job: BuildJobRecord = {
    jobId: input.jobId,
    projectId: input.project?.projectId ?? 'unlinked',
    sourceApkSha256: validSha,
    sourcePackageName: input.project?.packageName ?? null,
    mode: input.mode,
    targetFormat: input.targetFormat,
    revisionIds: [...(input.project?.revisionIds ?? [])],
    signingProfile: input.signingProfile,
    executionTarget: input.executionTarget ?? 'NATIVE_ANDROID_JVM',
    status: 'queued',
    currentStage: null,
    stages: createInitialBuildStageRecords(input.jobId, nowIso),
    artifacts: [],
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    cancelledByUser: false,
    verificationReport: null,
    outputMetadata: null,
    failureSummary: null,
  };

  const validation = validateBuildJobRecord(job);
  if (!validation.ok) {
    throw new Error(`Invalid BuildStudio job state: ${validation.errors.join('; ')}`);
  }
  return job;
}

export function applyBuildStudioAction(input: {
  action: BuildStudioAction;
  job: BuildJobRecord;
  assessment: BuildStudioAssessment;
  hasProject: boolean;
  nextSeq: number;
  nowIso?: string;
}): {
  job: BuildJobRecord;
  logs: BuildStudioLogEntry[];
  notice: string;
} {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const logs: BuildStudioLogEntry[] = [];
  let seq = input.nextSeq;

  const pushLog = (level: 'I' | 'W' | 'E', stage: RebuildStage | 'SYSTEM', message: string) => {
    logs.push(createBuildStudioLogEntry({ seq, level, stage, message, timestampIso: nowIso }));
    seq += 1;
  };

  if (input.action === 'cancel') {
    const stages = input.job.stages.map((s) => {
      if (s.status === 'running' || s.status === 'preparing' || s.status === 'recovering') {
        return { ...s, status: 'cancelled' as const, finishedAtIso: nowIso };
      }
      if (s.status === 'queued') {
        return { ...s, status: 'skipped' as const };
      }
      return s;
    });
    pushLog('W', input.job.currentStage ?? 'SYSTEM', 'Build cancelled by user. Source APK remains untouched.');
    return {
      job: {
        ...input.job,
        status: 'cancelled',
        currentStage: null,
        cancelledByUser: true,
        updatedAtIso: nowIso,
        stages,
      },
      logs,
      notice: 'Build cancelled. No source artifacts were modified.',
    };
  }

  if (input.action === 'retry') {
    const resetJob: BuildJobRecord = {
      ...input.job,
      status: 'queued',
      currentStage: null,
      cancelledByUser: false,
      failureSummary: null,
      updatedAtIso: nowIso,
      stages: createInitialBuildStageRecords(input.job.jobId, nowIso),
    };
    pushLog('I', 'SYSTEM', 'Stage pipeline reset for retry. Ready to re-check toolchain feasibility.');
    return {
      job: resetJob,
      logs,
      notice: 'Pipeline reset. Re-run when a verified toolchain or host worker is available.',
    };
  }

  const nextMode: BuildJobMode =
    input.action === 'clean' ? 'clean' : input.action === 'incremental' ? 'incremental' : input.job.mode;

  if (!input.hasProject) {
    const failedStages = createInitialBuildStageRecords(input.job.jobId, nowIso).map((s) =>
      s.clientStage === 'VALIDATE_PROJECT'
        ? {
            ...s,
            status: 'failed' as const,
            attempt: s.attempt + 1,
            startedAtIso: nowIso,
            finishedAtIso: nowIso,
            durationMs: 0,
            errorCode: 'NO_PROJECT_SELECTED',
            errorMessage: 'Select an indexed APK project before running a build.',
          }
        : { ...s, status: 'skipped' as const },
    );
    pushLog('W', 'VALIDATE_PROJECT', 'Build blocked: no indexed APK project is selected.');
    return {
      job: {
        ...input.job,
        mode: nextMode,
        status: 'failed',
        currentStage: 'VALIDATE_PROJECT',
        failureSummary: 'No indexed APK project is selected.',
        updatedAtIso: nowIso,
        stages: failedStages,
      },
      logs,
      notice: 'Select an APK project first to run validation and build planning.',
    };
  }

  const { feasibility } = input.assessment;
  const blocked = feasibility.outcome === 'BLOCKED';
  if (blocked) {
    const reason =
      feasibility.unsupportedCases[0] ??
      feasibility.blockers[0] ??
      'Required build toolchain is unavailable in this environment.';
    const errorCode =
      feasibility.unsupportedCases.length > 0 ? 'UNSUPPORTED_PLATFORM' : 'BLOCKED_DEPENDENCY';

    const stages = createInitialBuildStageRecords(input.job.jobId, nowIso).map((s) => {
      if (s.clientStage === 'VALIDATE_PROJECT') {
        const hasRealSha = input.job.sourceApkSha256 !== EMPTY_SHA256_PLACEHOLDER;
        return hasRealSha
          ? {
              ...s,
              status: 'succeeded' as const,
              attempt: 1,
              startedAtIso: nowIso,
              finishedAtIso: nowIso,
              durationMs: 0,
              inputDigestSha256: input.job.sourceApkSha256,
              outputDigestSha256: input.job.sourceApkSha256,
              verificationPassed: true,
              verificationSummary: 'Project identifier and source APK SHA-256 recorded.',
            }
          : {
              ...s,
              status: 'failed' as const,
              attempt: 1,
              startedAtIso: nowIso,
              finishedAtIso: nowIso,
              durationMs: 0,
              errorCode: 'MISSING_SOURCE_DIGEST',
              errorMessage: 'Source APK SHA-256 digest is missing or unverified.',
            };
      }
      if (s.clientStage === 'RECONSTRUCT_STAGING') {
        return {
          ...s,
          status: 'failed' as const,
          attempt: 1,
          startedAtIso: nowIso,
          finishedAtIso: nowIso,
          durationMs: 0,
          errorCode,
          errorMessage: reason,
        };
      }
      return { ...s, status: 'skipped' as const };
    });

    pushLog('I', 'VALIDATE_PROJECT', `Preflight inspected project ${input.job.projectId} (mode: ${nextMode}).`);
    pushLog('E', 'RECONSTRUCT_STAGING', `Execution blocked (${errorCode}): ${reason}`);

    return {
      job: {
        ...input.job,
        mode: nextMode,
        status: 'failed',
        currentStage: 'RECONSTRUCT_STAGING',
        failureSummary: `${errorCode}: ${reason}`,
        updatedAtIso: nowIso,
        stages,
      },
      logs,
      notice: `Build blocked (${errorCode}). No stages were fabricated.`,
    };
  }

  // Verified local or host-worker backend exists — stage job honestly as preparing (real runner executes externally).
  const stages = createInitialBuildStageRecords(input.job.jobId, nowIso).map((s) =>
    s.clientStage === 'VALIDATE_PROJECT'
      ? { ...s, status: 'preparing' as const, attempt: 1, startedAtIso: nowIso }
      : s,
  );
  pushLog(
    'I',
    'SYSTEM',
    `Build job queued for ${feasibility.outcome === 'REQUIRES_HOST_WORKER' ? 'isolated host worker' : 'verified local Android toolchain'} (mode: ${nextMode}).`,
  );

  return {
    job: {
      ...input.job,
      mode: nextMode,
      status: 'preparing',
      currentStage: 'VALIDATE_PROJECT',
      failureSummary: null,
      updatedAtIso: nowIso,
      stages,
    },
    logs,
    notice:
      feasibility.outcome === 'REQUIRES_HOST_WORKER'
        ? 'Queued for verified host worker execution.'
        : 'Queued for verified local toolchain execution.',
  };
}

export function buildStudioStageRows(stages: ReadonlyArray<BuildStageRecord>): BuildStudioStageRow[] {
  const byStage = new Map<RebuildStage, BuildStageRecord>();
  for (const s of stages) {
    byStage.set(s.clientStage, s);
  }

  return REBUILD_PIPELINE_STAGES.map((clientStage) => {
    const spec = CANONICAL_STAGE_MAP[clientStage];
    const rec = byStage.get(clientStage);
    const durationLabel =
      rec && rec.durationMs !== null
        ? rec.durationMs < 1000
          ? `${rec.durationMs} ms`
          : `${(rec.durationMs / 1000).toFixed(2)} s`
        : '—';
    return {
      clientStage,
      order: spec.order + 1,
      label: STAGE_DISPLAY_LABELS[clientStage],
      phase: spec.phase,
      hostStages: spec.hostStages,
      requiredToolIds: spec.requiredToolIds,
      status: rec?.status ?? 'queued',
      attempt: rec?.attempt ?? 0,
      durationLabel,
      inputDigestShort: rec?.inputDigestSha256 ? rec.inputDigestSha256.slice(0, 12) : '—',
      outputDigestShort: rec?.outputDigestSha256 ? rec.outputDigestSha256.slice(0, 12) : '—',
      verificationPassed: rec?.verificationPassed ?? false,
      verificationSummary: rec?.verificationSummary ?? '',
      mandatoryVerification: spec.mandatoryVerification,
      errorCode: rec?.errorCode ?? null,
      errorMessage: rec?.errorMessage ?? null,
      resumable: spec.resumable,
    };
  });
}

export function formatBuildManifestExport(input: {
  manifest: ReproducibleBuildManifest | null;
  job: BuildJobRecord;
  registry: ToolchainCapabilityRegistry;
  exportedAtIso?: string;
}): { ok: true; json: string } | { ok: false; error: string } {
  const payload = input.manifest
    ? {
        exportKind: 'REPRODUCIBLE_BUILD_MANIFEST',
        exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
        manifest: input.manifest,
      }
    : {
        exportKind: 'BUILD_STUDIO_PLAN_SNAPSHOT',
        exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
        job: input.job,
        toolchainPlatform: input.registry.platform,
        canExecuteFullLocalBuild: input.registry.canExecuteFullLocalBuild,
        canExecuteHostWorkerBuild: input.registry.canExecuteHostWorkerBuild,
        signingDisclosure: SIGNING_NON_RECOVERABLE_NOTICE,
      };

  const forbidden = findForbiddenSecretKeys(payload);
  if (forbidden.length > 0) {
    return {
      ok: false,
      error: `Export blocked: forbidden key(s) detected (${forbidden.join(', ')}).`,
    };
  }
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

export function formatByteCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return unitIdx === 0 ? `${Math.round(value)} B` : `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIdx]}`;
}
