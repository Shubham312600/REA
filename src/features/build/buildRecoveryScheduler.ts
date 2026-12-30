/**
 * Durable build stage checkpointing, crash recovery planner, and
 * RAM / storage / thermal-aware mobile build scheduler.
 *
 * Pure, browser- and Node-safe module. Never deletes user source files,
 * never resumes non-resumable signing stages, and rejects corrupted or stale
 * checkpoints strictly by snapshot, toolchain, config, size, and SHA-256 hash.
 */

import {
  buildCheckpointQuarantinePath,
  createBuildQuarantineEntry,
  createBuildStageJournalEntry,
  isValidWorkspaceId,
  validateWorkspaceRelativePath,
  type JournalFileProbeResult,
  type QuarantineEntry,
  type WorkspaceJournalEntry,
} from '../workspace/workspaceJournal';
import {
  CANONICAL_STAGE_MAP,
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  type BuildJobMode,
  type RebuildStage,
} from './buildContracts';

export const BUILD_CHECKPOINT_SCHEMA_VERSION = 1 as const;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface BuildStageCheckpoint {
  schemaVersion: typeof BUILD_CHECKPOINT_SCHEMA_VERSION;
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

export interface BuildRecoveryExpectedContext {
  jobId: string;
  projectId: string;
  snapshotId: string;
  snapshotDigestSha256: string;
  toolchainId: string;
  toolchainVersion: string;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  mode: BuildJobMode;
}

export type StageRecoveryDecision =
  | 'RESUME_VERIFIED'
  | 'RERUN_STAGE'
  | 'INVALIDATE_STALE'
  | 'QUARANTINE_AND_RERUN';

export interface StageRecoveryAction {
  stage: RebuildStage;
  decision: StageRecoveryDecision;
  reason: string;
  checkpointRelativePath: string | null;
  quarantineRelativePath: string | null;
  invalidatedByStage: RebuildStage | null;
}

export interface BuildRecoveryPlan {
  jobId: string;
  projectId: string;
  snapshotId: string;
  canResumePartially: boolean;
  resumeFromStage: RebuildStage | null;
  resumableStages: RebuildStage[];
  stagesToRerun: RebuildStage[];
  quarantineEntries: QuarantineEntry[];
  journalEntries: WorkspaceJournalEntry[];
  actions: StageRecoveryAction[];
}

export type DeviceThermalState = 'NOMINAL' | 'MODERATE' | 'SEVERE' | 'CRITICAL';

export interface DeviceResourceState {
  availableRamMb: number;
  availableStorageBytes: number;
  batteryPercent?: number | null;
  isCharging?: boolean;
  thermalState: DeviceThermalState;
  activeBuildCount?: number;
}

export interface BuildScheduleRequest {
  jobId: string;
  estimatedRamMb: number;
  requiredStorageBytes: number;
  mode: BuildJobMode;
  priority?: 'high' | 'normal' | 'low';
  isLargeBuild?: boolean;
}

export type BuildScheduleDecisionKind =
  | 'RUN_NOW'
  | 'THROTTLE_SINGLE_THREAD'
  | 'DEFER'
  | 'BLOCK_INSUFFICIENT_RESOURCES';

export interface BuildScheduleDecision {
  jobId: string;
  decision: BuildScheduleDecisionKind;
  maxConcurrentStages: number;
  reasons: string[];
  recommendedAction: string;
  /** Explicit guarantee: scheduler never auto-deletes user files to free space. */
  safeToDeleteUserFiles: false;
}

function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

/**
 * Creates a validated stage checkpoint record strictly scoped inside the
 * isolated snapshot build directory and free of any secret or shell keys.
 */
export function createBuildStageCheckpoint(
  input: Omit<BuildStageCheckpoint, 'schemaVersion' | 'createdAtIso'> & { createdAtIso?: string },
): BuildStageCheckpoint {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Forbidden secret or shell key(s) in checkpoint: ${forbidden.join(', ')}`);
  }
  if (!isValidWorkspaceId(input.projectId) || !isValidWorkspaceId(input.snapshotId)) {
    throw new Error('Invalid projectId or snapshotId for build checkpoint.');
  }
  if (!input.jobId.trim()) {
    throw new Error('jobId is required for build checkpoint.');
  }
  if (
    !isValidSha256(input.snapshotDigestSha256) ||
    !isValidSha256(input.inputDigestSha256) ||
    !isValidSha256(input.outputDigestSha256)
  ) {
    throw new Error('Checkpoint snapshot, input, and output digests must be valid SHA-256 hex strings.');
  }
  if (!input.toolchainId.trim() || !input.toolchainVersion.trim()) {
    throw new Error('toolchainId and toolchainVersion are required for build checkpoint.');
  }
  if (!Number.isFinite(input.outputByteSize) || input.outputByteSize < 0) {
    throw new Error('outputByteSize must be a non-negative finite number.');
  }

  const pathCheck = validateWorkspaceRelativePath(input.outputRelativePath, input.projectId);
  if (!pathCheck.ok) {
    throw new Error(`Invalid checkpoint outputRelativePath: ${pathCheck.message}`);
  }
  const expectedPrefix = `projects/${input.projectId}/builds/${input.snapshotId}/`;
  if (!pathCheck.normalized.startsWith(expectedPrefix)) {
    throw new Error('Checkpoint outputRelativePath must stay strictly under its isolated snapshot directory.');
  }

  return {
    schemaVersion: BUILD_CHECKPOINT_SCHEMA_VERSION,
    jobId: input.jobId.trim(),
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    stage: input.stage,
    snapshotDigestSha256: input.snapshotDigestSha256.toLowerCase(),
    inputDigestSha256: input.inputDigestSha256.toLowerCase(),
    outputDigestSha256: input.outputDigestSha256.toLowerCase(),
    toolchainId: input.toolchainId.trim(),
    toolchainVersion: input.toolchainVersion.trim(),
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: Boolean(input.alignNative16Kb),
    outputRelativePath: pathCheck.normalized,
    outputByteSize: input.outputByteSize,
    verificationPassed: Boolean(input.verificationPassed),
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };
}

/**
 * Evaluates interrupted build checkpoints strictly against current snapshot,
 * toolchain, config, and live file size/SHA-256 probes.
 * Never resumes `SIGN_APK`, never deletes user source artifacts, and quarantines
 * corrupted intermediates safely under `projects/<projectId>/quarantine/`.
 */
export function planBuildCrashRecovery(input: {
  expected: BuildRecoveryExpectedContext;
  checkpoints: ReadonlyArray<BuildStageCheckpoint>;
  probeFile: (relativePath: string) => JournalFileProbeResult;
  nowIso?: string;
}): BuildRecoveryPlan {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const { expected } = input;
  const checkpointByStage = new Map<RebuildStage, BuildStageCheckpoint>();
  for (const cp of input.checkpoints) {
    if (cp.projectId === expected.projectId && cp.snapshotId === expected.snapshotId) {
      checkpointByStage.set(cp.stage, cp);
    }
  }

  const actions: StageRecoveryAction[] = [];
  const resumableStages: RebuildStage[] = [];
  const stagesToRerun: RebuildStage[] = [];
  const quarantineEntries: QuarantineEntry[] = [];
  const journalEntries: WorkspaceJournalEntry[] = [];

  let invalidatedByStage: RebuildStage | null = null;

  for (const stage of REBUILD_PIPELINE_STAGES) {
    if (expected.mode === 'clean') {
      actions.push({
        stage,
        decision: 'RERUN_STAGE',
        reason: 'Clean build mode does not resume prior checkpoints.',
        checkpointRelativePath: null,
        quarantineRelativePath: null,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    if (invalidatedByStage !== null) {
      actions.push({
        stage,
        decision: 'RERUN_STAGE',
        reason: `Invalidated because upstream stage ${invalidatedByStage} cannot be resumed.`,
        checkpointRelativePath: checkpointByStage.get(stage)?.outputRelativePath ?? null,
        quarantineRelativePath: null,
        invalidatedByStage,
      });
      stagesToRerun.push(stage);
      continue;
    }

    const spec = CANONICAL_STAGE_MAP[stage];
    if (!spec.resumable) {
      invalidatedByStage = stage;
      actions.push({
        stage,
        decision: 'RERUN_STAGE',
        reason: `${stage} is non-resumable for signing custody safety and must run fresh.`,
        checkpointRelativePath: checkpointByStage.get(stage)?.outputRelativePath ?? null,
        quarantineRelativePath: null,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    const cp = checkpointByStage.get(stage);
    if (!cp) {
      invalidatedByStage = stage;
      actions.push({
        stage,
        decision: 'RERUN_STAGE',
        reason: `No durable checkpoint recorded for stage ${stage}.`,
        checkpointRelativePath: null,
        quarantineRelativePath: null,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    const isStale =
      cp.snapshotDigestSha256.toLowerCase() !== expected.snapshotDigestSha256.toLowerCase() ||
      cp.toolchainId !== expected.toolchainId.trim() ||
      cp.toolchainVersion !== expected.toolchainVersion.trim() ||
      cp.targetApiLevel !== expected.targetApiLevel ||
      cp.alignNative16Kb !== expected.alignNative16Kb;

    if (isStale) {
      invalidatedByStage = stage;
      actions.push({
        stage,
        decision: 'INVALIDATE_STALE',
        reason: `Checkpoint for ${stage} is stale (snapshot digest, toolchain, or build config changed).`,
        checkpointRelativePath: cp.outputRelativePath,
        quarantineRelativePath: null,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    if (!cp.verificationPassed) {
      invalidatedByStage = stage;
      const baseName = cp.outputRelativePath.split('/').pop() ?? `${stage}.bin`;
      const qPath = buildCheckpointQuarantinePath(expected.projectId, expected.snapshotId, baseName);
      quarantineEntries.push(
        createBuildQuarantineEntry({
          id: `q_${expected.snapshotId}_${stage}`,
          projectId: expected.projectId,
          snapshotId: expected.snapshotId,
          originalRelativePath: cp.outputRelativePath,
          reasonCode: 'PARTIAL_WRITE',
          safeMessage: `Stage ${stage} checkpoint was not verified prior to interruption; quarantined for safety.`,
          sizeBytes: cp.outputByteSize,
          quarantinedAt: nowIso,
        }),
      );
      journalEntries.push(
        createBuildStageJournalEntry({
          operationId: `rec_q_${expected.snapshotId}_${stage}`,
          operationType: 'BUILD_STAGE_FAIL',
          projectId: expected.projectId,
          snapshotId: expected.snapshotId,
          stage: 'QUARANTINED',
          tempRelativePath: cp.outputRelativePath,
          finalRelativePath: qPath,
          errorCode: 'PARTIAL_WRITE',
          safeMessage: `Unverified checkpoint for ${stage} moved to quarantine.`,
          updatedAt: nowIso,
        }),
      );
      actions.push({
        stage,
        decision: 'QUARANTINE_AND_RERUN',
        reason: `Checkpoint for ${stage} lacked verificationPassed=true; quarantined.`,
        checkpointRelativePath: cp.outputRelativePath,
        quarantineRelativePath: qPath,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    const probe = input.probeFile(cp.outputRelativePath);
    if (!probe.exists) {
      invalidatedByStage = stage;
      actions.push({
        stage,
        decision: 'RERUN_STAGE',
        reason: `Checkpoint artifact missing for ${stage}; stage must rerun.`,
        checkpointRelativePath: cp.outputRelativePath,
        quarantineRelativePath: null,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    const sizeMatches = probe.sizeBytes === cp.outputByteSize;
    const hashMatches =
      Boolean(probe.sha256) &&
      probe.sha256!.toLowerCase() === cp.outputDigestSha256.toLowerCase();

    if (!sizeMatches || !hashMatches) {
      invalidatedByStage = stage;
      const baseName = cp.outputRelativePath.split('/').pop() ?? `${stage}.bin`;
      const qPath = buildCheckpointQuarantinePath(expected.projectId, expected.snapshotId, baseName);
      quarantineEntries.push(
        createBuildQuarantineEntry({
          id: `q_${expected.snapshotId}_${stage}`,
          projectId: expected.projectId,
          snapshotId: expected.snapshotId,
          originalRelativePath: cp.outputRelativePath,
          reasonCode: 'HASH_MISMATCH',
          safeMessage: `Corrupted checkpoint artifact detected for ${stage} (size/SHA-256 mismatch); quarantined.`,
          sizeBytes: probe.sizeBytes,
          quarantinedAt: nowIso,
        }),
      );
      journalEntries.push(
        createBuildStageJournalEntry({
          operationId: `rec_q_${expected.snapshotId}_${stage}`,
          operationType: 'BUILD_STAGE_FAIL',
          projectId: expected.projectId,
          snapshotId: expected.snapshotId,
          stage: 'QUARANTINED',
          tempRelativePath: cp.outputRelativePath,
          finalRelativePath: qPath,
          expectedSha256: cp.outputDigestSha256,
          expectedSizeBytes: cp.outputByteSize,
          errorCode: 'HASH_MISMATCH',
          safeMessage: `Corrupted checkpoint artifact for ${stage} quarantined.`,
          updatedAt: nowIso,
        }),
      );
      actions.push({
        stage,
        decision: 'QUARANTINE_AND_RERUN',
        reason: `Checkpoint artifact for ${stage} failed size or SHA-256 verification; quarantined.`,
        checkpointRelativePath: cp.outputRelativePath,
        quarantineRelativePath: qPath,
        invalidatedByStage: null,
      });
      stagesToRerun.push(stage);
      continue;
    }

    resumableStages.push(stage);
    journalEntries.push(
      createBuildStageJournalEntry({
        operationId: `rec_ok_${expected.snapshotId}_${stage}`,
        operationType: 'BUILD_STAGE_COMPLETE',
        projectId: expected.projectId,
        snapshotId: expected.snapshotId,
        stage: 'VERIFIED',
        finalRelativePath: cp.outputRelativePath,
        expectedSha256: cp.outputDigestSha256,
        expectedSizeBytes: cp.outputByteSize,
        safeMessage: `Resumed verified checkpoint for ${stage}.`,
        updatedAt: nowIso,
      }),
    );
    actions.push({
      stage,
      decision: 'RESUME_VERIFIED',
      reason: `Checkpoint for ${stage} verified by snapshot, toolchain, config, size, and SHA-256.`,
      checkpointRelativePath: cp.outputRelativePath,
      quarantineRelativePath: null,
      invalidatedByStage: null,
    });
  }

  return {
    jobId: expected.jobId,
    projectId: expected.projectId,
    snapshotId: expected.snapshotId,
    canResumePartially: resumableStages.length > 0,
    resumeFromStage: stagesToRerun[0] ?? null,
    resumableStages,
    stagesToRerun,
    quarantineEntries,
    journalEntries,
    actions,
  };
}

/**
 * RAM, storage, battery, and thermal-aware mobile build scheduler.
 * Never deletes user files automatically; returns honest throttling/defer/block decisions.
 */
export function evaluateBuildScheduleDecision(
  state: DeviceResourceState,
  request: BuildScheduleRequest,
): BuildScheduleDecision {
  const reasons: string[] = [];

  if (state.availableStorageBytes < request.requiredStorageBytes) {
    reasons.push(
      `Insufficient free storage: ${state.availableStorageBytes} bytes available, ${request.requiredStorageBytes} bytes required.`,
    );
  }
  if (state.availableRamMb < request.estimatedRamMb) {
    reasons.push(
      `Insufficient available RAM: ${state.availableRamMb} MB available, ${request.estimatedRamMb} MB estimated.`,
    );
  }
  if (reasons.length > 0) {
    return {
      jobId: request.jobId,
      decision: 'BLOCK_INSUFFICIENT_RESOURCES',
      maxConcurrentStages: 0,
      reasons,
      recommendedAction:
        'Free device storage or close memory-heavy apps manually before retrying. User project files are never deleted automatically.',
      safeToDeleteUserFiles: false,
    };
  }

  if (state.thermalState === 'CRITICAL') {
    return {
      jobId: request.jobId,
      decision: 'DEFER',
      maxConcurrentStages: 0,
      reasons: ['Device thermal state is CRITICAL; pausing build start to prevent thermal throttling or crash.'],
      recommendedAction: 'Wait for the device to cool down before starting or resuming this build.',
      safeToDeleteUserFiles: false,
    };
  }

  if ((state.activeBuildCount ?? 0) >= 1) {
    return {
      jobId: request.jobId,
      decision: 'DEFER',
      maxConcurrentStages: 0,
      reasons: ['Another build job is already active; serializing jobs prevents OOM on mobile devices.'],
      recommendedAction: 'Wait for the active build to finish or cancel it before starting another.',
      safeToDeleteUserFiles: false,
    };
  }

  const tightRam = state.availableRamMb < Math.ceil(request.estimatedRamMb * 1.35);
  const lowBattery =
    state.batteryPercent !== undefined &&
    state.batteryPercent !== null &&
    state.batteryPercent < 15 &&
    !state.isCharging;
  const severeThermal = state.thermalState === 'SEVERE';

  if (severeThermal || tightRam || lowBattery) {
    if (severeThermal) {
      reasons.push('Device thermal state is SEVERE; limiting concurrency to 1 stage.');
    }
    if (tightRam) {
      reasons.push(
        `RAM headroom is tight (${state.availableRamMb} MB available vs ${request.estimatedRamMb} MB estimated); throttling to single-threaded execution.`,
      );
    }
    if (lowBattery) {
      reasons.push(
        `Battery is low (${state.batteryPercent}%) and device is not charging; throttling build execution.`,
      );
    }
    return {
      jobId: request.jobId,
      decision: 'THROTTLE_SINGLE_THREAD',
      maxConcurrentStages: 1,
      reasons,
      recommendedAction: 'Run sequentially (1 stage at a time) and plug in power for large rebuilds.',
      safeToDeleteUserFiles: false,
    };
  }

  return {
    jobId: request.jobId,
    decision: 'RUN_NOW',
    maxConcurrentStages: state.thermalState === 'MODERATE' || request.isLargeBuild ? 1 : 2,
    reasons: [
      state.thermalState === 'MODERATE'
        ? 'Resources healthy; using single-stage execution due to MODERATE thermal state.'
        : 'Storage, RAM, battery, and thermal conditions are healthy for immediate build execution.',
    ],
    recommendedAction: 'Proceed with build execution.',
    safeToDeleteUserFiles: false,
  };
}
