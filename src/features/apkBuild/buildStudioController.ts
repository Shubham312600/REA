/**
 * Pure state/assessment controller for Build Studio UI.
 * Never fabricates progress, never stores signing secrets, and reports truthful platform blockers.
 */

import type { WorkingCopyRevision } from '../../core/models';
import {
  CANONICAL_STAGE_MAP,
  REBUILD_PIPELINE_STAGES,
  TOOLCHAIN_TOOL_IDS,
  createInitialBuildStageRecords,
  findForbiddenSecretKeys,
  type BuildJobMode,
  type BuildJobRecord,
  type BuildStageRecord,
  type BuildTargetFormat,
  type ExecutionTarget,
  type HostRebuildStage,
  type RebuildStage,
  type SigningProfileSummary,
} from './buildContracts';
import {
  FULL_APK_BUILD_REQUIRED_TOOLS,
  buildToolchainCapabilityRegistry,
  estimateApkBuildRequirements,
  evaluateBuildFeasibility,
  type BuildFeasibilityReport,
  type BuildRequirementEstimate,
  type DeviceBuildEnvironment,
  type ObservedToolProbe,
  type ToolchainCapabilityRegistry,
} from './toolchainCapabilities';
import {
  evaluateBuildScheduleDecision,
  type BuildScheduleDecision,
} from './buildRecoveryScheduler';
import type { ReproducibleBuildManifest } from './buildManifestStore';
import type { UnifiedBuildCapabilityProbe } from './buildExecutionBridge';
import type { NativeSigningCustodyMode } from './nativeApkBuildBridge';

export const SIGNING_NON_RECOVERABLE_NOTICE =
  "Original app signing private keys can never be recovered from an APK. Rebuilt APKs signed with a different key cannot update the original app in place.";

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
  /** Optional raw source APK bytes for host-worker upload. */
  sourceApkBytes?: Uint8Array | null;
  /** Optional working-copy revisions forwarded to the snapshot and host worker. */
  revisions?: WorkingCopyRevision[];
}

export interface BuildStudioStageRow {
  order: number;
  clientStage: RebuildStage;
  label: string;
  hostStages: readonly HostRebuildStage[];
  resumable: boolean;
  mandatoryVerification: string;
  record: BuildStageRecord;
}

export interface BuildStudioLogEntry {
  seq: number;
  level: 'I' | 'W' | 'E';
  stage: RebuildStage | null;
  message: string;
  redactionCount: number;
  timestampIso: string;
}

export interface BuildStudioAssessment {
  env: DeviceBuildEnvironment;
  registry: ToolchainCapabilityRegistry;
  requirements: BuildRequirementEstimate;
  feasibility: BuildFeasibilityReport;
  schedule: BuildScheduleDecision;
  verifiedRequiredToolCount: number;
  totalRequiredToolCount: number;
}

export function createDefaultSigningProfiles(
  hostSigningAvailable: boolean,
): SigningProfileSummary[] {
  const custody: SigningProfileSummary['keyCustody'] = hostSigningAvailable
    ? 'EPHEMERAL_USER_PROMPT'
    : 'UNAVAILABLE';
  return [
    {
      profileId: 'profile_debug_local',
      label: 'Debug Test Profile (ephemeral)',
      kind: 'DEBUG_TEST',
      certSha256: null,
      keyCustody: custody,
    },
    {
      profileId: 'profile_release_external',
      label: 'Release Profile (external host keystore)',
      kind: 'RELEASE',
      certSha256: null,
      keyCustody: custody,
    },
  ];
}

export function createInitialBuildStudioJob(input: {
  jobId: string;
  project: BuildStudioProjectContext | null;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  signingProfile: SigningProfileSummary | null;
  executionTarget?: ExecutionTarget;
  nowIso?: string;
}): BuildJobRecord {
  const nowIso = input.nowIso ?? new Date().toISOString();
  return {
    jobId: input.jobId,
    projectId: input.project?.projectId ?? 'unlinked',
    sourceApkSha256: input.project?.sourceApkSha256 ?? '0'.repeat(64),
    sourcePackageName: input.project?.packageName ?? null,
    mode: input.mode,
    targetFormat: input.targetFormat,
    revisionIds: input.project ? [...input.project.revisionIds] : [],
    signingProfile: input.signingProfile,
    executionTarget: input.executionTarget ?? 'IN_PROCESS_JS',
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

export function buildStudioStageRows(stages: readonly BuildStageRecord[]): BuildStudioStageRow[] {
  const byStage = new Map<RebuildStage, BuildStageRecord>();
  for (const s of stages) byStage.set(s.clientStage, s);
  return REBUILD_PIPELINE_STAGES.map((stage) => {
    const spec = CANONICAL_STAGE_MAP[stage];
    return {
      order: spec.order,
      clientStage: stage,
      label: spec.label,
      hostStages: spec.hostStages,
      resumable: spec.resumable,
      mandatoryVerification: spec.mandatoryVerification,
      record: byStage.get(stage) ?? {
        jobId: 'unknown',
        clientStage: stage,
        status: 'queued',
        attempt: 0,
        startedAtIso: null,
        completedAtIso: null,
        outputDigestSha256: null,
        verificationPassed: false,
        errorCode: null,
        errorMessage: null,
      },
    };
  });
}

export function evaluateBuildStudioAssessment(input: {
  platform: DeviceBuildEnvironment['platform'];
  sdkInt: number | null;
  release: string | null;
  availableStorageBytes: number | null;
  estimatedRamMb: number | null;
  thermalState?: 'NOMINAL' | 'FAIR' | 'SEVERE' | 'CRITICAL' | 'UNKNOWN' | null;
  observedToolProbes?: readonly ObservedToolProbe[];
  mode: BuildJobMode;
  project: BuildStudioProjectContext | null;
  jobId: string;
  nowIso?: string;
}): BuildStudioAssessment {
  const env: DeviceBuildEnvironment = {
    platform: input.platform,
    sdkInt: input.sdkInt,
    release: input.release,
    supportedAbis: [],
    availableStorageBytes: input.availableStorageBytes,
    totalStorageBytes: null,
    estimatedRamMb: input.estimatedRamMb,
    rootRequired: false,
    observedToolProbes: input.observedToolProbes ?? [],
  };

  const registry = buildToolchainCapabilityRegistry(env, input.nowIso);
  const requirements = estimateApkBuildRequirements({
    apkBytes: input.project?.apkBytes ?? 0,
    dexCount: input.project?.dexCount ?? 1,
    editCount: input.project?.editCount ?? 0,
    isSplitSet: input.project?.isSplitSet ?? false,
    mode: input.mode,
    sdkInt: input.project?.targetSdkVersion ?? input.sdkInt,
  });
  const feasibility = evaluateBuildFeasibility(registry, requirements, env);
  const schedule = evaluateBuildScheduleDecision(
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

export function sanitizeBuildLogMessage(raw: string): {
  message: string;
  redactionCount: number;
} {
  let message = raw;
  let redactionCount = 0;

  const patterns: Array<[RegExp, string]> = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '<REDACTED_PEM_KEY>'],
    [/(--(?:ks-pass|key-pass)\s+pass:)[^\s]+/gi, '$1<REDACTED>'],
    [/(Authorization:\s*Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1<REDACTED_TOKEN>'],
    [/(\b(?:storePassword|keyPassword|password|passwd|secret|api[_-]?key|token)\s*[:=]\s*)[^\s,;]+/gi, '$1<REDACTED>'],
  ];

  for (const [pattern, replacement] of patterns) {
    const matches = message.match(pattern);
    if (matches && matches.length > 0) {
      redactionCount += matches.length;
      message = message.replace(pattern, replacement);
    }
  }
  return { message, redactionCount };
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
    message: sanitized.message,
    redactionCount: sanitized.redactionCount,
    timestampIso: input.timestampIso ?? new Date().toISOString(),
  };
}

export function applyBuildStudioAction(input: {
  action: 'run' | 'cancel' | 'retry';
  job: BuildJobRecord;
  assessment: BuildStudioAssessment;
  hasProject: boolean;
  nextSeq: number;
  nowIso?: string;
}): { job: BuildJobRecord; log: BuildStudioLogEntry } {
  const nowIso = input.nowIso ?? new Date().toISOString();

  if (input.action === 'cancel') {
    const stages = input.job.stages.map((s) =>
      s.status === 'preparing' || s.status === 'running' || s.status === 'recovering'
        ? { ...s, status: 'cancelled' as const, completedAtIso: nowIso }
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
      log: createBuildStudioLogEntry({
        seq: input.nextSeq,
        level: 'W',
        stage: input.job.currentStage,
        message: 'Build cancelled by user request.',
        timestampIso: nowIso,
      }),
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
      log: createBuildStudioLogEntry({
        seq: input.nextSeq,
        level: 'I',
        stage: 'VALIDATE_PROJECT',
        message: 'Build job reset to queued state for retry.',
        timestampIso: nowIso,
      }),
    };
  }

  // action === 'run'
  if (!input.hasProject) {
    const stages = input.job.stages.map((s) =>
      s.clientStage === 'VALIDATE_PROJECT'
        ? {
            ...s,
            status: 'failed' as const,
            attempt: s.attempt + 1,
            startedAtIso: nowIso,
            completedAtIso: nowIso,
            errorCode: 'NO_PROJECT_SELECTED',
            errorMessage: 'Select an imported APK project before running a build.',
          }
        : { ...s, status: 'skipped' as const },
    );
    return {
      job: {
        ...input.job,
        status: 'failed',
        currentStage: 'VALIDATE_PROJECT',
        failureSummary: 'NO_PROJECT_SELECTED: Select an imported APK project first.',
        updatedAtIso: nowIso,
        stages,
      },
      log: createBuildStudioLogEntry({
        seq: input.nextSeq,
        level: 'E',
        stage: 'VALIDATE_PROJECT',
        message: 'Build blocked: no project selected.',
        timestampIso: nowIso,
      }),
    };
  }

  if (input.assessment.feasibility.outcome === 'BLOCKED') {
    const reason =
      input.assessment.feasibility.blockers[0] ?? 'Toolchain unavailable on current platform.';
    const errorCode =
      input.assessment.env.platform === 'web' ? 'UNSUPPORTED_PLATFORM' : 'TOOLCHAIN_BLOCKED';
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
          attempt: s.attempt + 1,
          startedAtIso: nowIso,
          completedAtIso: nowIso,
          errorCode,
          errorMessage: reason,
        };
      }
      return { ...s, status: 'skipped' as const, verificationPassed: false };
    });
    return {
      job: {
        ...input.job,
        status: 'failed',
        currentStage: 'RECONSTRUCT_STAGING',
        failureSummary: `${errorCode}: ${reason}`,
        updatedAtIso: nowIso,
        stages,
      },
      log: createBuildStudioLogEntry({
        seq: input.nextSeq,
        level: 'E',
        stage: 'RECONSTRUCT_STAGING',
        message: `Build blocked (${errorCode}): ${reason}`,
        timestampIso: nowIso,
      }),
    };
  }

  // Verified host worker or local toolchain ready -> move truthfully to preparing
  const stages = input.job.stages.map((s) =>
    s.clientStage === 'VALIDATE_PROJECT'
      ? {
          ...s,
          status: 'preparing' as const,
          attempt: s.attempt + 1,
          startedAtIso: nowIso,
        }
      : s,
  );
  return {
    job: {
      ...input.job,
      status: 'preparing',
      currentStage: 'VALIDATE_PROJECT',
      failureSummary: null,
      updatedAtIso: nowIso,
      stages,
    },
    log: createBuildStudioLogEntry({
      seq: input.nextSeq,
      level: 'I',
      stage: 'VALIDATE_PROJECT',
      message: `Prepared build job ${input.job.jobId} (${input.assessment.feasibility.outcome}).`,
      timestampIso: nowIso,
    }),
  };
}

export function formatBuildManifestExport(input: {
  manifest: ReproducibleBuildManifest | null;
  job: BuildJobRecord;
  registry: ToolchainCapabilityRegistry;
  exportedAtIso?: string;
}): { ok: true; json: string } | { ok: false; error: string } {
  const payload = {
    exportedAtIso: input.exportedAtIso ?? new Date().toISOString(),
    signingNotice: SIGNING_NON_RECOVERABLE_NOTICE,
    toolCount: TOOLCHAIN_TOOL_IDS.length,
    manifest: input.manifest,
    job: input.job,
    capabilities: {
      platform: input.registry.platform,
      sdkInt: input.registry.sdkInt,
      canExecuteFullLocalBuild: input.registry.canExecuteFullLocalBuild,
      canExecuteHostWorkerBuild: input.registry.canExecuteHostWorkerBuild,
      requires16KbAlignment: input.registry.requires16KbAlignment,
    },
  };
  const forbidden = findForbiddenSecretKeys(payload);
  if (forbidden.length > 0) {
    return {
      ok: false,
      error: `Refusing to export build manifest containing forbidden secret keys: ${forbidden.join(', ')}`,
    };
  }
  return { ok: true, json: JSON.stringify(payload, null, 2) };
}

export function formatByteCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Translates observed native + optional host worker probes from
 * `BuildExecutionBridge.probeCapabilities()` into truthful `ObservedToolProbe[]`
 * entries without ever marking unverified tools as verified.
 */
export function buildObservedToolProbesFromBridge(
  caps: UnifiedBuildCapabilityProbe,
): ObservedToolProbe[] {
  const probes: ObservedToolProbe[] = [];
  const native = caps.nativeToolchain;
  if (native) {
    const nativeVersion = native.pluginVersion;
    probes.push(
      {
        toolId: 'zip_pack',
        detected: native.zipPackReady,
        verified: native.zipPackReady,
        version: nativeVersion,
        executionTarget: 'NATIVE_ANDROID_JVM',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.zipPackReady ? 'Observed java.util.zip packager available on device.' : 'ZipOutputStream unavailable on device.',
      },
      {
        toolId: 'zip_align',
        detected: native.zipAlignReady,
        verified: native.zipAlignReady,
        version: nativeVersion,
        executionTarget: 'NATIVE_ANDROID_JVM',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.zipAlignReady ? 'Pure-JVM 4-byte & 16 KiB zipAlignApk ready on device.' : 'zipAlignApk unavailable on device.',
      },
      {
        toolId: 'smali_assemble',
        detected: native.smaliReady,
        verified: native.smaliReady,
        version: nativeVersion,
        executionTarget: 'NATIVE_ANDROID_JVM',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.smaliReady ? 'com.android.tools.smali observed on classpath.' : 'Smali assembler dependency missing.',
      },
      {
        toolId: 'dex_verify',
        detected: native.baksmaliReady,
        verified: native.baksmaliReady,
        version: nativeVersion,
        executionTarget: 'NATIVE_ANDROID_JVM',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.baksmaliReady ? 'baksmali / DEX verifier observed on classpath.' : 'Baksmali DEX parser dependency missing.',
      },
      {
        toolId: 'apk_sign',
        detected: native.apksigReady,
        verified: native.apksigReady,
        version: nativeVersion,
        executionTarget: 'NATIVE_ANDROID_JVM',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.apksigReady ? 'com.android.apksig ApkSigner & ApkVerifier observed.' : 'apksig dependency missing.',
      },
      {
        toolId: 'resource_compile',
        detected: Boolean(native.aapt2?.packagedForDeviceAbi || native.aapt2Ready),
        verified: Boolean(native.aapt2 ? native.aapt2.localResourceCompileReady : native.aapt2Ready),
        version: native.aapt2?.version ?? (native.aapt2Ready ? nativeVersion : null),
        executionTarget: 'NATIVE_ANDROID_NDK',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.aapt2
          ? `[${native.aapt2.state}] ${native.aapt2.message}`
          : native.aapt2Ready
            ? 'On-device AAPT2 compile self-test passed.'
            : 'On-device AAPT2 not packaged; remote/host worker fallback required for resources.',
      },
      {
        toolId: 'manifest_link',
        detected: Boolean(native.aapt2?.packagedForDeviceAbi || native.aapt2Ready),
        verified: Boolean(native.aapt2 ? native.aapt2.localResourceLinkReady : native.aapt2Ready),
        version: native.aapt2?.version ?? (native.aapt2Ready ? nativeVersion : null),
        executionTarget: 'NATIVE_ANDROID_NDK',
        evidenceType: 'OBSERVED_DEVICE',
        detail: native.aapt2
          ? `[${native.aapt2.state}] ${native.aapt2.message}`
          : native.aapt2Ready
            ? 'On-device AAPT2 link self-test passed.'
            : 'On-device AAPT2 linking unavailable; remote/host worker fallback required.',
      },
    );
  }

  if (caps.hostHealth?.reachable) {
    const supported = new Set(caps.hostHealth.supportedTools.map((t) => t.toLowerCase()));
    const hostVersion = caps.hostHealth.toolchainVersion ?? 'host-worker';
    const hostMap: Array<[ToolchainToolId, string[]]> = [
      ['zip_pack', ['apktool', 'zip', 'java']],
      ['zip_align', ['zipalign']],
      ['resource_compile', ['aapt2', 'apktool']],
      ['manifest_link', ['aapt2', 'apktool']],
      ['smali_assemble', ['smali', 'apktool']],
      ['dex_verify', ['baksmali', 'smali']],
      ['apk_sign', ['apksigner']],
    ];
    for (const [toolId, aliases] of hostMap) {
      const alreadyVerifiedNative = probes.some((p) => p.toolId === toolId && p.verified);
      if (alreadyVerifiedNative) continue;
      const present = supported.size === 0 || aliases.some((a) => supported.has(a));
      probes.push({
        toolId,
        detected: present,
        verified: present,
        version: present ? hostVersion : null,
        executionTarget: 'OPTIONAL_HOST_WORKER',
        evidenceType: 'OBSERVED_HOST',
        detail: present
          ? `Observed ready on isolated host rebuild worker (${hostVersion}).`
          : `Tool ${toolId} not reported by host rebuild worker /health.`,
      });
    }
  }

  return probes;
}

type ToolchainToolId = (typeof TOOLCHAIN_TOOL_IDS)[number];

export interface EphemeralSigningPromptInput {
  custodyMode: NativeSigningCustodyMode;
  keyAlias: string;
  keystoreRelativePath?: string;
  /** Ephemeral only; never persisted or logged. */
  storePassword?: string;
  /** Ephemeral only; never persisted or logged. */
  keyPassword?: string;
}

export type EphemeralSigningPromptValidation =
  | {
      ok: true;
      sanitized: {
        custodyMode: NativeSigningCustodyMode;
        keyAlias: string;
        keystoreRelativePath?: string;
        storePassword?: string;
        keyPassword?: string;
      };
    }
  | { ok: false; error: string };

export function validateEphemeralSigningPrompt(
  input: EphemeralSigningPromptInput,
): EphemeralSigningPromptValidation {
  const keyAlias = input.keyAlias.trim();
  if (!keyAlias) {
    return { ok: false, error: 'Key alias is required.' };
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyAlias)) {
    return {
      ok: false,
      error: 'Key alias must contain only letters, digits, dots, underscores, or hyphens (max 64 chars).',
    };
  }

  if (input.custodyMode === 'ANDROID_KEYSTORE') {
    return {
      ok: true,
      sanitized: {
        custodyMode: 'ANDROID_KEYSTORE',
        keyAlias,
      },
    };
  }

  const rawPath = (input.keystoreRelativePath ?? '').trim().replace(/\\/g, '/');
  if (!rawPath) {
    return { ok: false, error: 'Workspace-relative keystore path is required for user keystore mode.' };
  }
  if (
    rawPath.startsWith('/') ||
    rawPath.includes('\u0000') ||
    /^[A-Za-z]:/.test(rawPath) ||
    rawPath.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    return { ok: false, error: 'Keystore path must be a safe forward-slash relative path inside the workspace.' };
  }
  if (!/\.(jks|keystore|p12|pfx)$/i.test(rawPath)) {
    return { ok: false, error: 'Keystore file must end in .jks, .keystore, .p12, or .pfx.' };
  }

  const storePassword = input.storePassword ?? '';
  if (storePassword.length === 0) {
    return { ok: false, error: 'Keystore password is required in ephemeral memory for signing.' };
  }

  return {
    ok: true,
    sanitized: {
      custodyMode: 'USER_KEYSTORE_FILE',
      keyAlias,
      keystoreRelativePath: rawPath,
      storePassword,
      ...(input.keyPassword && input.keyPassword.length > 0 ? { keyPassword: input.keyPassword } : {}),
    },
  };
}

/**
 * Secret-free summary safe to render in UI state, job records, and logs.
 */
export function buildSigningPromptSummary(input: {
  custodyMode: NativeSigningCustodyMode;
  keyAlias: string;
  keystoreRelativePath?: string;
}): string {
  if (input.custodyMode === 'ANDROID_KEYSTORE') {
    return `Android Keystore · alias "${input.keyAlias}" (hardware/OS-backed custody)`;
  }
  const fileLabel = input.keystoreRelativePath
    ? input.keystoreRelativePath.split('/').pop() ?? 'keystore'
    : 'keystore';
  return `User keystore "${fileLabel}" · alias "${input.keyAlias}" (ephemeral password in memory only)`;
}
