import {
  CANONICAL_STAGE_MAP,
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  type BuildJobMode,
  type RebuildStage,
} from './buildContracts';
import {
  createBuildQuarantineEntry,
  type QuarantineEntry,
} from '../workspace/workspaceJournal';

export interface BuildStageCheckpoint {
  jobId: string;
  projectId: string;
  snapshotId: string;
  stage: RebuildStage;
  snapshotDigestSha256: string;
  inputDigestSha256: string;
  outputDigestSha256: string;
  toolchainId: string;
  toolchainVersion: string;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  outputRelativePath: string;
  outputByteSize: number;
  verificationPassed: boolean;
  createdAtIso: string;
}

export interface RecoveryStageAction {
  stage: RebuildStage;
  decision: 'RESUME' | 'INVALIDATE_STALE' | 'QUARANTINE_AND_RERUN' | 'RERUN';
  reason: string;
  invalidatedByStage: RebuildStage | null;
}

export interface BuildRecoveryPlan {
  canResumePartially: boolean;
  resumeFromStage: RebuildStage;
  resumableStages: RebuildStage[];
  stagesToRerun: RebuildStage[];
  actions: RecoveryStageAction[];
  quarantineEntries: QuarantineEntry[];
}

export interface BuildScheduleEnvironment {
  availableRamMb: number | null;
  availableStorageBytes: number | null;
  batteryPercent?: number | null;
  isCharging?: boolean | null;
  thermalState?: 'NOMINAL' | 'LIGHT' | 'MODERATE' | 'SEVERE' | 'CRITICAL' | 'UNKNOWN';
  activeBuildCount?: number;
}

export interface BuildScheduleDecision {
  decision: 'RUN_NOW' | 'THROTTLE_SINGLE_THREAD' | 'DEFER' | 'BLOCK_INSUFFICIENT_RESOURCES';
  maxConcurrentStages: number;
  safeToDeleteUserFiles: false;
  reasons: string[];
}

export function createBuildStageCheckpoint(
  input: Omit<BuildStageCheckpoint, 'createdAtIso'> & { createdAtIso?: string },
): BuildStageCheckpoint {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Checkpoint contains forbidden secret key(s): ${forbidden.join(', ')}`);
  }
  const immutablePrefix = `projects/${input.projectId}/artifacts/`;
  if (
    input.outputRelativePath.startsWith(immutablePrefix) ||
    input.outputRelativePath.includes('..') ||
    input.outputRelativePath.includes('\\')
  ) {
    throw new Error(
      `Checkpoint output path "${input.outputRelativePath}" is unsafe or targets immutable original artifacts.`,
    );
  }
  return {
    ...input,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };
}

export function planBuildCrashRecovery(input: {
  expected: {
    jobId: string;
    projectId: string;
    snapshotId: string;
    snapshotDigestSha256: string;
    toolchainId: string;
    toolchainVersion: string;
    targetApiLevel: number;
    alignNative16Kb: boolean;
    mode: BuildJobMode;
  };
  checkpoints: BuildStageCheckpoint[];
  probeFile: (relativePath: string) => { exists: boolean; sizeBytes: number; sha256: string | null };
}): BuildRecoveryPlan {
  const byStage = new Map<RebuildStage, BuildStageCheckpoint>();
  for (const cp of input.checkpoints) {
    if (cp.jobId === input.expected.jobId && cp.projectId === input.expected.projectId) {
      byStage.set(cp.stage, cp);
    }
  }

  const resumableStages: RebuildStage[] = [];
  const stagesToRerun: RebuildStage[] = [];
  const actions: RecoveryStageAction[] = [];
  const quarantineEntries: QuarantineEntry[] = [];
  let haltedByStage: RebuildStage | null = null;
  let resumeFromStage: RebuildStage = REBUILD_PIPELINE_STAGES[0];

  for (const stage of REBUILD_PIPELINE_STAGES) {
    if (haltedByStage) {
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN',
        reason: `Upstream stage ${haltedByStage} must rerun first.`,
        invalidatedByStage: haltedByStage,
      });
      continue;
    }

    const spec = CANONICAL_STAGE_MAP[stage];
    const cp = byStage.get(stage);

    if (!spec.resumable) {
      haltedByStage = stage;
      resumeFromStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN',
        reason: `Stage ${stage} is explicitly non-resumable and must execute fresh.`,
        invalidatedByStage: null,
      });
      continue;
    }

    if (!cp || !cp.verificationPassed || input.expected.mode === 'clean') {
      haltedByStage = stage;
      resumeFromStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN',
        reason: cp ? 'Checkpoint unverified or clean build requested.' : 'No checkpoint found.',
        invalidatedByStage: null,
      });
      continue;
    }

    const stale =
      cp.snapshotId !== input.expected.snapshotId ||
      cp.snapshotDigestSha256.toLowerCase() !== input.expected.snapshotDigestSha256.toLowerCase() ||
      cp.toolchainId !== input.expected.toolchainId ||
      cp.toolchainVersion !== input.expected.toolchainVersion ||
      cp.targetApiLevel !== input.expected.targetApiLevel ||
      cp.alignNative16Kb !== input.expected.alignNative16Kb;

    if (stale) {
      haltedByStage = stage;
      resumeFromStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'INVALIDATE_STALE',
        reason: 'Checkpoint snapshot, toolchain, or config no longer matches expected build.',
        invalidatedByStage: null,
      });
      continue;
    }

    const probed = input.probeFile(cp.outputRelativePath);
    const hashOk =
      probed.exists &&
      probed.sha256 !== null &&
      probed.sha256.toLowerCase() === cp.outputDigestSha256.toLowerCase() &&
      probed.sizeBytes === cp.outputByteSize;

    if (!hashOk) {
      haltedByStage = stage;
      resumeFromStage = stage;
      stagesToRerun.push(stage);
      quarantineEntries.push(
        createBuildQuarantineEntry({
          id: `quar_${input.expected.snapshotId}_${stage.toLowerCase()}`,
          projectId: input.expected.projectId,
          snapshotId: input.expected.snapshotId,
          originalRelativePath: cp.outputRelativePath,
          reasonCode: probed.exists ? 'HASH_MISMATCH' : 'MISSING_ARTIFACT',
          safeMessage: `Stage ${stage} intermediate artifact failed crash-recovery verification.`,
          sizeBytes: Math.max(0, probed.sizeBytes),
        }),
      );
      actions.push({
        stage,
        decision: 'QUARANTINE_AND_RERUN',
        reason: 'Checkpoint output file is missing or digest-mismatched; quarantined safely.',
        invalidatedByStage: null,
      });
      continue;
    }

    resumableStages.push(stage);
    actions.push({
      stage,
      decision: 'RESUME',
      reason: 'Checkpoint and artifact digest verified intact.',
      invalidatedByStage: null,
    });
  }

  return {
    canResumePartially: resumableStages.length > 0 && stagesToRerun.length > 0,
    resumeFromStage,
    resumableStages,
    stagesToRerun,
    actions,
    quarantineEntries,
  };
}

export function evaluateBuildScheduleDecision(
  env: BuildScheduleEnvironment,
  req: {
    jobId: string;
    estimatedRamMb: number;
    requiredStorageBytes: number;
    mode: BuildJobMode;
  },
): BuildScheduleDecision {
  const reasons: string[] = [];

  if ((env.activeBuildCount ?? 0) >= 1) {
    return {
      decision: 'DEFER',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons: ['Another APK build job is already active; builds are serialized to protect memory.'],
    };
  }

  if (env.thermalState === 'CRITICAL') {
    return {
      decision: 'DEFER',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons: ['Device thermal state is CRITICAL; deferring build until temperature drops.'],
    };
  }

  if (env.availableStorageBytes !== null && env.availableStorageBytes < req.requiredStorageBytes) {
    return {
      decision: 'BLOCK_INSUFFICIENT_RESOURCES',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons: [
        `Insufficient free storage: ${Math.floor(env.availableStorageBytes / (1024 * 1024))} MB available, ${Math.ceil(req.requiredStorageBytes / (1024 * 1024))} MB required.`,
      ],
    };
  }

  if (env.availableRamMb !== null && env.availableRamMb < req.estimatedRamMb) {
    return {
      decision: 'BLOCK_INSUFFICIENT_RESOURCES',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons: [
        `Insufficient available RAM: ${env.availableRamMb} MB available, ${req.estimatedRamMb} MB required.`,
      ],
    };
  }

  const lowBattery =
    env.batteryPercent != null && env.batteryPercent <= 15 && !env.isCharging;
  const tightRam =
    env.availableRamMb !== null && env.availableRamMb < req.estimatedRamMb * 1.5;
  const warmThermal = env.thermalState === 'SEVERE' || env.thermalState === 'MODERATE';

  if (lowBattery || tightRam || warmThermal) {
    if (lowBattery) reasons.push('Low battery while discharging; throttling to single-threaded execution.');
    if (tightRam) reasons.push('Limited RAM headroom; throttling to single-threaded execution.');
    if (warmThermal) reasons.push(`Thermal state is ${env.thermalState}; throttling to reduce load.`);
    return {
      decision: 'THROTTLE_SINGLE_THREAD',
      maxConcurrentStages: 1,
      safeToDeleteUserFiles: false,
      reasons,
    };
  }

  return {
    decision: 'RUN_NOW',
    maxConcurrentStages: 2,
    safeToDeleteUserFiles: false,
    reasons: ['Device resources and thermal headroom are healthy for build execution.'],
  };
}
