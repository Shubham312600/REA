import { redactLocalExecutionText } from '../localExecution/executionRedaction';
import {
  CANONICAL_STAGE_MAP,
  REBUILD_PIPELINE_STAGES,
  createInitialBuildStageRecords,
  findForbiddenSecretKeys,
  type BuildExecutionTarget,
  type BuildJobMode,
  type BuildJobRecord,
  type BuildLifecycleStatus,
  type BuildStageRecord,
  type BuildTargetFormat,
  type HostRebuildStage,
  type RebuildStage,
  type SigningProfileSummary,
} from './buildContracts';
import type { ReproducibleBuildManifest } from './buildManifestStore';
import {
  evaluateBuildScheduleDecision,
  type BuildScheduleDecision,
  type BuildScheduleEnvironment,
} from './buildRecoveryScheduler';
import {
  FULL_APK_BUILD_REQUIRED_TOOLS,
  buildToolchainCapabilityRegistry,
  estimateApkBuildRequirements,
  evaluateBuildFeasibility,
  type ApkBuildResourceEstimate,
  type BuildFeasibilityReport,
  type DeviceBuildEnvironment,
  type ObservedToolProbe,
  type ToolchainCapabilityRegistry,
} from './toolchainCapabilities';

export const SIGNING_NON_RECOVERABLE_NOTICE =
  'Original APK private signing keys cannot be extracted or recovered. REA only stores non-secret signing profile references and never saves keystore passwords or private keys.';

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
  revisionIds: string[];
}

export interface BuildStudioLogEntry {
  seq: number;
  level: 'I' | 'W' | 'E';
  stage: RebuildStage | null;
  timestampIso: string;
  message: string;
  redactionCount: number;
}

export interface BuildStudioStageRow {
  order: number;
  clientStage: RebuildStage;
  label: string;
  hostStages: ReadonlyArray<HostRebuildStage>;
  resumable: boolean;
  status: BuildLifecycleStatus;
  verificationPassed: boolean;
  outputDigestSha256: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  mandatoryVerification: string;
}

export interface BuildStudioAssessment {
  env: DeviceBuildEnvironment;
  registry: ToolchainCapabilityRegistry;
  requirements: ApkBuildResourceEstimate;
  feasibility: BuildFeasibilityReport;
  schedule: BuildScheduleDecision;
  verifiedRequiredToolCount: number;
  totalRequiredToolCount: number;
}

export type BuildStudioAction = 'run' | 'cancel' | 'retry';

export function formatByteCompact(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = safe / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(2)} ${units[idx]}`;
}

export function createDefaultSigningProfiles(hostCustodyAvailable: boolean): SigningProfileSummary[] {
  return [
    {
      profileId: 'prof_debug_local',
      label: 'Local Debug Key (Test Installs)',
      kind: 'DEBUG_TEST',
      certSha256: null,
      keyCustody: hostCustodyAvailable ? 'ANDROID_KEYSTORE' : 'UNAVAILABLE',
    },
    {
      profileId: 'prof_release_external',
      label: 'Owner Release Key Reference',
      kind: 'RELEASE',
      certSha256: null,
      keyCustody: hostCustodyAvailable ? 'EPHEMERAL_USER_PROMPT' : 'UNAVAILABLE',
    },
  ];
}

export function createInitialBuildStudioJob(input: {
  jobId: string;
  project: BuildStudioProjectContext | null;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  signingProfile: SigningProfileSummary | null;
  executionTarget?: BuildExecutionTarget;
  nowIso?: string;
}): BuildJobRecord {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const sha =
    input.project?.sourceApkSha256 && /^[a-f0-9]{64}$/i.test(input.project.sourceApkSha256)
      ? input.project.sourceApkSha256.toLowerCase()
      : '0'.repeat(64);
  return {
    jobId: input.jobId,
    projectId: input.project?.projectId ?? 'unlinked',
    sourceApkSha256: sha,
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
}

export function buildStudioStageRows(stages: BuildStageRecord[]): BuildStudioStageRow[] {
  const byStage = new Map(stages.map((s) => [s.clientStage, s]));
  return REBUILD_PIPELINE_STAGES.map((clientStage) => {
    const spec = CANONICAL_STAGE_MAP[clientStage];
    const rec = byStage.get(clientStage);
    return {
      order: spec.order,
      clientStage,
      label: spec.label,
      hostStages: spec.hostStages,
      resumable: spec.resumable,
      status: rec?.status ?? 'queued',
      verificationPassed: rec?.verificationPassed ?? false,
      outputDigestSha256: rec?.outputDigestSha256 ?? null,
      errorCode: rec?.errorCode ?? null,
      errorMessage: rec?.errorMessage ?? null,
      mandatoryVerification: spec.mandatoryVerification,
    };
  });
}

export function sanitizeBuildLogMessage(raw: string): { message: string; redactionCount: number } {
  let redactionCount = 0;
  let text = raw;

  // Redact PEM private key blocks
  const pemRe = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
  const pemMatches = text.match(pemRe);
  if (pemMatches) {
    redactionCount += pemMatches.length;
    text = text.replace(pemRe, '[REDACTED_PRIVATE_KEY]');
  }

  // Redact apksigner / keytool password CLI flags
  const flagRe = /(--(?:ks-pass|key-pass|storepass|keypass)\s+(?:pass:|env:|file:)?)([^\s]+)/gi;
  text = text.replace(flagRe, (_full, prefix: string) => {
    redactionCount += 1;
    return `${prefix}[REDACTED]`;
  });

  // Redact Authorization headers
  const authRe = /(Authorization:\s*Bearer\s+)([^\s]+)/gi;
  text = text.replace(authRe, (_full, prefix: string) => {
    redactionCount += 1;
    return `${prefix}[REDACTED]`;
  });

  // Redact key=value secret assignments
  const kvRe = /\b((?:password|storePassword|keyPassword|token|secret|apiKey)\s*=\s*)([^\s]+)/gi;
  text = text.replace(kvRe, (_full, prefix: string) => {
    redactionCount += 1;
    return `${prefix}[REDACTED]`;
  });

  const baseRedacted = redactLocalExecutionText(text);
  redactionCount += baseRedacted.redactionCount;
  return { message: baseRedacted.text, redactionCount };
}

export function createBuildStudioLogEntry(input: {
  seq: number;
  level: 'I' | 'W' | 'E';
  stage: RebuildStage | null;
  message: string;
  timestampIso?: string;
}): BuildStudioLogEntry {
  const sanitized = sanitizeBuildLogMessage(input.message);
  return {
    seq: input.seq,
    level: input.level,
    stage: input.stage,
    timestampIso: input.timestampIso ?? new Date().toISOString(),
    message: sanitized.message,
    redactionCount: sanitized.redactionCount,
  };
}

export function evaluateBuildStudioAssessment(input: {
  platform: DeviceBuildEnvironment['platform'];
  sdkInt: number | null;
  release: string | null;
  supportedAbis?: string[];
  availableStorageBytes: number | null;
  totalStorageBytes?: number | null;
  estimatedRamMb: number | null;
  thermalState?: BuildScheduleEnvironment['thermalState'];
  observedToolProbes?: ObservedToolProbe[];
  mode: BuildJobMode;
  project: BuildStudioProjectContext | null;
  jobId: string;
  nowIso?: string;
}): BuildStudioAssessment {
  const nowIso = input.nowIso ?? new Date().toISOString();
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

  const registry = buildToolchainCapabilityRegistry(env, nowIso);
  const requirements = estimateApkBuildRequirements({
    apkBytes: input.project?.apkBytes ?? 0,
    dexCount: input.project?.dexCount ?? 0,
    editCount: input.project?.editCount ?? 0,
    isSplitSet: input.project?.isSplitSet ?? false,
    mode: input.mode,
    sdkInt: input.project?.targetSdkVersion ?? input.sdkInt,
  });

  const feasibility = evaluateBuildFeasibility(registry, requirements, env);

  const schedule: BuildScheduleDecision =
    input.availableStorageBytes === null || input.estimatedRamMb === null
      ? {
          decision: 'DEFER',
          maxConcurrentStages: 0,
          safeToDeleteUserFiles: false,
          reasons: [
            `Host RAM and storage telemetry are unavailable on platform "${input.platform}"; refusing to fabricate free-capacity numbers.`,
          ],
        }
      : evaluateBuildScheduleDecision(
          {
            availableRamMb: input.estimatedRamMb,
            availableStorageBytes: input.availableStorageBytes,
            thermalState: input.thermalState ?? 'UNKNOWN',
          },
          {
            jobId: input.jobId,
            estimatedRamMb: requirements.estimatedRamMb,
            requiredStorageBytes: requirements.minFreeStorageBytes,
            mode: input.mode,
          },
        );

  const verifiedRequiredToolCount = FULL_APK_BUILD_REQUIRED_TOOLS.filter(
    (id) => registry.tools[id].status === 'VERIFIED_READY',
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

export function applyBuildStudioAction(input: {
  action: BuildStudioAction;
  job: BuildJobRecord;
  assessment: BuildStudioAssessment;
  hasProject: boolean;
  nextSeq: number;
  nowIso?: string;
}): { job: BuildJobRecord; logs: BuildStudioLogEntry[] } {
  const nowIso = input.nowIso ?? new Date().toISOString();

  if (input.action === 'cancel') {
    const stages: BuildStageRecord[] = input.job.stages.map((s) =>
      s.status === 'running' || s.status === 'preparing' || s.status === 'queued'
        ? { ...s, status: 'cancelled', completedAtIso: nowIso }
        : s,
    );
    return {
      job: {
        ...input.job,
        status: 'cancelled',
        cancelledByUser: true,
        updatedAtIso: nowIso,
        stages,
      },
      logs: [
        createBuildStudioLogEntry({
          seq: input.nextSeq,
          level: 'W',
          stage: input.job.currentStage,
          message: 'Build cancelled explicitly by user.',
          timestampIso: nowIso,
        }),
      ],
    };
  }

  if (input.action === 'retry') {
    return {
      job: {
        ...input.job,
        status: 'queued',
        currentStage: null,
        cancelledByUser: false,
        failureSummary: null,
        updatedAtIso: nowIso,
        stages: createInitialBuildStageRecords(input.job.jobId, nowIso),
      },
      logs: [
        createBuildStudioLogEntry({
          seq: input.nextSeq,
          level: 'I',
          stage: 'VALIDATE_PROJECT',
          message: 'Build job reset to queued for a fresh retry.',
          timestampIso: nowIso,
        }),
      ],
    };
  }

  // action === 'run'
  if (!input.hasProject) {
    const stages = input.job.stages.map((s) =>
      s.clientStage === 'VALIDATE_PROJECT'
        ? {
            ...s,
            status: 'failed' as const,
            errorCode: 'NO_PROJECT_SELECTED',
            errorMessage: 'Select an imported APK project before starting a rebuild.',
            completedAtIso: nowIso,
          }
        : { ...s, status: 'skipped' as const },
    );
    return {
      job: {
        ...input.job,
        status: 'failed',
        currentStage: 'VALIDATE_PROJECT',
        failureSummary: 'NO_PROJECT_SELECTED: Select an imported APK project before starting a rebuild.',
        updatedAtIso: nowIso,
        stages,
      },
      logs: [
        createBuildStudioLogEntry({
          seq: input.nextSeq,
          level: 'E',
          stage: 'VALIDATE_PROJECT',
          message: 'Build blocked: no imported APK project is selected.',
          timestampIso: nowIso,
        }),
      ],
    };
  }

  if (input.assessment.feasibility.outcome === 'BLOCKED') {
    const errorCode =
      input.assessment.registry.platform === 'web'
        ? 'UNSUPPORTED_PLATFORM'
        : 'TOOLCHAIN_UNAVAILABLE';
    const message =
      input.assessment.feasibility.blockers[0] ?? input.assessment.registry.summary;
    const stages = input.job.stages.map((s) => {
      if (s.clientStage === 'VALIDATE_PROJECT' || s.clientStage === 'VALIDATE_EDITS') {
        return {
          ...s,
          status: 'succeeded' as const,
          verificationPassed: true,
          startedAtIso: nowIso,
          completedAtIso: nowIso,
        };
      }
      if (s.clientStage === 'RECONSTRUCT_STAGING') {
        return {
          ...s,
          status: 'failed' as const,
          errorCode,
          errorMessage: message,
          startedAtIso: nowIso,
          completedAtIso: nowIso,
        };
      }
      return { ...s, status: 'skipped' as const, verificationPassed: false };
    });

    return {
      job: {
        ...input.job,
        status: 'failed',
        currentStage: 'RECONSTRUCT_STAGING',
        failureSummary: `${errorCode}: ${message}`,
        updatedAtIso: nowIso,
        stages,
      },
      logs: [
        createBuildStudioLogEntry({
          seq: input.nextSeq,
          level: 'E',
          stage: 'RECONSTRUCT_STAGING',
          message: `Build halted (${errorCode}): ${message}`,
          timestampIso: nowIso,
        }),
      ],
    };
  }

  // Verified local or host-worker target ready -> enter preparing state honestly (never fake succeeded)
  const stages = input.job.stages.map((s) =>
    s.clientStage === 'VALIDATE_PROJECT'
      ? { ...s, status: 'preparing' as const, startedAtIso: nowIso }
      : s,
  );
  return {
    job: {
      ...input.job,
      status: 'preparing',
      currentStage: 'VALIDATE_PROJECT',
      updatedAtIso: nowIso,
      stages,
    },
    logs: [
      createBuildStudioLogEntry({
        seq: input.nextSeq,
        level: 'I',
        stage: 'VALIDATE_PROJECT',
        message: `Prepared build job ${input.job.jobId} for ${input.assessment.feasibility.recommendedTarget}.`,
        timestampIso: nowIso,
      }),
    ],
  };
}

export function formatBuildManifestExport(input: {
  manifest: ReproducibleBuildManifest | null;
  job: BuildJobRecord;
  registry: ToolchainCapabilityRegistry;
  exportedAtIso?: string;
}): { ok: true; json: string } | { ok: false; error: string } {
  const payload = {
    schemaVersion: 1,
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    signingDisclosure: SIGNING_NON_RECOVERABLE_NOTICE,
    manifest: input.manifest,
    job: input.job,
    capabilities: input.registry,
  };
  const forbidden = findForbiddenSecretKeys(payload);
  if (forbidden.length > 0) {
    return {
      ok: false,
      error: `Refusing to export build manifest containing forbidden secret key(s): ${forbidden.join(', ')}`,
    };
  }
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}
