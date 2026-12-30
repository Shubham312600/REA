/**
 * Crash recovery planner and mobile resource-aware build scheduler.
 * Strictly refuses to resume SIGN_APK, invalidates stale toolchains, quarantines
 * corrupted intermediates (never source artifacts), and never auto-deletes user files.
 */

import {
  CANONICAL_STAGE_MAP,
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  type BuildJobMode,
  type RebuildStage,
} from './buildContracts';
import {
  createBuildQuarantineEntry,
  validateWorkspaceRelativePath,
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

export function createBuildStageCheckpoint(
  input: Omit<BuildStageCheckpoint, 'createdAtIso'> & { createdAtIso?: string },
): BuildStageCheckpoint {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Checkpoint rejected forbidden secret key(s): ${forbidden.join(', ')}`);
  }
  const pathCheck = validateWorkspaceRelativePath(input.outputRelativePath, input.projectId);
  if (!pathCheck.ok) {
    throw new Error(`Invalid checkpoint output path: ${pathCheck.message}`);
  }
  if (pathCheck.normalized.startsWith(`projects/${input.projectId}/artifacts/`)) {
    throw new Error('Checkpoint cannot reference immutable original source artifacts.');
  }
  return {
    ...input,
    outputRelativePath: pathCheck.normalized,
    outputByteSize: Math.max(0, input.outputByteSize),
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };
}

export type RecoveryStageDecision =
  | 'RESUME_VERIFIED'
  | 'RERUN_REQUIRED'
  | 'RERUN_NON_RESUMABLE'
  | 'INVALIDATE_STALE'
  | 'QUARANTINE_AND_RERUN';

export interface RecoveryStageAction {
  stage: RebuildStage;
  decision: RecoveryStageDecision;
  invalidatedByStage: RebuildStage | null;
  detail: string;
}

export interface BuildRecoveryPlan {
  canResumePartially: boolean;
  resumeFromStage: RebuildStage;
  resumableStages: RebuildStage[];
  stagesToRerun: RebuildStage[];
  actions: RecoveryStageAction[];
  quarantineEntries: QuarantineEntry[];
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
  checkpoints: readonly BuildStageCheckpoint[];
  probeFile: (relativePath: string) => { exists: boolean; sizeBytes: number; sha256?: string };
}): BuildRecoveryPlan {
  const cpByStage = new Map<RebuildStage, BuildStageCheckpoint>();
  for (const cp of input.checkpoints) {
    cpByStage.set(cp.stage, cp);
  }

  const resumableStages: RebuildStage[] = [];
  const stagesToRerun: RebuildStage[] = [];
  const actions: RecoveryStageAction[] = [];
  const quarantineEntries: QuarantineEntry[] = [];
  let invalidatedByStage: RebuildStage | null = null;

  for (const stage of REBUILD_PIPELINE_STAGES) {
    if (invalidatedByStage) {
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN_REQUIRED',
        invalidatedByStage,
        detail: `Invalidated downstream of ${invalidatedByStage}.`,
      });
      continue;
    }

    if (input.expected.mode === 'clean') {
      invalidatedByStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN_REQUIRED',
        invalidatedByStage: null,
        detail: 'Clean rebuild mode requires fresh stage execution.',
      });
      continue;
    }

    if (!CANONICAL_STAGE_MAP[stage].resumable) {
      invalidatedByStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN_NON_RESUMABLE',
        invalidatedByStage: null,
        detail: `${stage} is non-resumable and must execute fresh.`,
      });
      continue;
    }

    const cp = cpByStage.get(stage);
    if (!cp || !cp.verificationPassed) {
      invalidatedByStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'RERUN_REQUIRED',
        invalidatedByStage: null,
        detail: 'No verified checkpoint available for stage.',
      });
      continue;
    }

    const metadataMatches =
      cp.jobId === input.expected.jobId &&
      cp.projectId === input.expected.projectId &&
      cp.snapshotId === input.expected.snapshotId &&
      cp.snapshotDigestSha256 === input.expected.snapshotDigestSha256 &&
      cp.toolchainId === input.expected.toolchainId &&
      cp.toolchainVersion === input.expected.toolchainVersion &&
      cp.targetApiLevel === input.expected.targetApiLevel &&
      cp.alignNative16Kb === input.expected.alignNative16Kb;

    if (!metadataMatches) {
      invalidatedByStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'INVALIDATE_STALE',
        invalidatedByStage: null,
        detail: 'Checkpoint snapshot, toolchain, or alignment config is stale.',
      });
      continue;
    }

    const probe = input.probeFile(cp.outputRelativePath);
    const intact =
      probe.exists &&
      probe.sizeBytes === cp.outputByteSize &&
      probe.sha256?.toLowerCase() === cp.outputDigestSha256.toLowerCase();

    if (!intact) {
      if (probe.exists) {
        quarantineEntries.push(
          createBuildQuarantineEntry({
            id: `quar_${cp.snapshotId}_${stage.toLowerCase()}`,
            projectId: cp.projectId,
            snapshotId: cp.snapshotId,
            originalRelativePath: cp.outputRelativePath,
            reasonCode: 'HASH_MISMATCH',
            safeMessage: `Corrupted checkpoint intermediate detected for ${stage}.`,
            sizeBytes: probe.sizeBytes,
          }),
        );
      }
      invalidatedByStage = stage;
      stagesToRerun.push(stage);
      actions.push({
        stage,
        decision: 'QUARANTINE_AND_RERUN',
        invalidatedByStage: null,
        detail: 'Checkpoint output file is missing or digest mismatched.',
      });
      continue;
    }

    resumableStages.push(stage);
    actions.push({
      stage,
      decision: 'RESUME_VERIFIED',
      invalidatedByStage: null,
      detail: 'Checkpoint verified intact and matches expected snapshot/toolchain.',
    });
  }

  return {
    canResumePartially: resumableStages.length > 0 && stagesToRerun.length > 0,
    resumeFromStage: stagesToRerun[0] ?? 'COMPARE_AND_REPORT',
    resumableStages,
    stagesToRerun,
    actions,
    quarantineEntries,
  };
}

export type BuildScheduleDecisionKind =
  | 'RUN_NOW'
  | 'THROTTLE_SINGLE_THREAD'
  | 'DEFER'
  | 'BLOCK_INSUFFICIENT_RESOURCES';

export interface BuildScheduleDecision {
  decision: BuildScheduleDecisionKind;
  maxConcurrentStages: number;
  safeToDeleteUserFiles: false;
  reasons: string[];
}

export function evaluateBuildScheduleDecision(
  telemetry: {
    availableRamMb: number | null;
    availableStorageBytes: number | null;
    batteryPercent?: number | null;
    isCharging?: boolean | null;
    thermalState?: 'NOMINAL' | 'FAIR' | 'SEVERE' | 'CRITICAL' | 'UNKNOWN' | null;
    activeBuildCount?: number;
  },
  request: {
    jobId: string;
    estimatedRamMb: number;
    requiredStorageBytes: number;
    mode: BuildJobMode;
  },
): BuildScheduleDecision {
  const reasons: string[] = [];

  if (
    telemetry.availableStorageBytes !== null &&
    telemetry.availableStorageBytes < request.requiredStorageBytes
  ) {
    reasons.push(
      `Insufficient storage (${Math.round(telemetry.availableStorageBytes / (1024 * 1024))} MB free; need ${Math.round(request.requiredStorageBytes / (1024 * 1024))} MB).`,
    );
    return {
      decision: 'BLOCK_INSUFFICIENT_RESOURCES',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons,
    };
  }

  if (telemetry.availableRamMb === null || telemetry.availableStorageBytes === null) {
    reasons.push('Live RAM/storage telemetry is unavailable in this runtime.');
    return {
      decision: 'DEFER',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons,
    };
  }

  if ((telemetry.activeBuildCount ?? 0) > 0) {
    reasons.push('Another build job is already active; builds are serialized.');
    return {
      decision: 'DEFER',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons,
    };
  }

  if (telemetry.thermalState === 'CRITICAL') {
    reasons.push('Device thermal state is CRITICAL; deferring build to prevent throttling/shutdown.');
    return {
      decision: 'DEFER',
      maxConcurrentStages: 0,
      safeToDeleteUserFiles: false,
      reasons,
    };
  }

  const lowBattery =
    telemetry.batteryPercent !== null &&
    telemetry.batteryPercent !== undefined &&
    telemetry.batteryPercent <= 15 &&
    !telemetry.isCharging;
  const tightRam = telemetry.availableRamMb < request.estimatedRamMb * 1.5;
  const severeThermal = telemetry.thermalState === 'SEVERE';

  if (lowBattery || tightRam || severeThermal) {
    if (lowBattery) reasons.push(`Battery low (${telemetry.batteryPercent}%) while unplugged.`);
    if (tightRam) reasons.push(`RAM headroom tight (${telemetry.availableRamMb} MB available).`);
    if (severeThermal) reasons.push('Thermal state is SEVERE.');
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
    reasons: ['Device resources and thermals are healthy for build execution.'],
  };
}
