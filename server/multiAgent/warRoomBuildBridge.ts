/**
 * Workforce V2 War Room bridge for the autonomous APK build pipeline.
 *
 * - Maps failed builds, failed independent verification gates, and crash-recovery
 *   quarantines into deduplicated War Room alerts via `AlertAggregator`.
 * - Classifies Android compiler/signer/DEX failure logs via `BuildFailureInvestigator`.
 * - Routes recommended ownership strictly to the existing 5 `CORE_AGENT_IDS`
 *   (`lead`, `developer`, `reviewer`, `research`, `testing`) — never creates new agents
 *   or bypasses deterministic security checks.
 * - Redacts all secrets before persistence and keeps release readiness truthfully `NO-GO`
 *   until external CI + physical Android 12–16 acceptance gates pass.
 */

import type { AgentId } from '../../src/features/ai/multiAgent/types.ts';
import {
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  type BuildJobRecord,
  type RebuildStage,
} from '../../src/features/apkBuild/buildContracts.ts';
import type { BuildRecoveryPlan } from '../../src/features/apkBuild/buildRecoveryScheduler.ts';
import type { IndependentApkVerificationReport } from '../../src/features/apkBuild/independentApkVerifier.ts';
import type {
  AlertAggregator,
  WarRoomAlertCategory,
  WarRoomAlertRecord,
  WarRoomAlertSeverity,
} from './alertAggregator.ts';
import type {
  BuildFailureClass,
  BuildFailureInvestigator,
  BuildInvestigationReport,
} from './buildFailureInvestigator.ts';
import type { BlackboardService } from './blackboardService.ts';
import type { OutboxPublisher } from './outboxPublisher.ts';
import { redactForPersistence } from './store/redact.ts';

export interface WarRoomBuildEventInput {
  ownerId: string;
  projectId: string;
  job: BuildJobRecord;
  rawFailureLog?: string | null;
  verificationReport?: IndependentApkVerificationReport | null;
  recoveryPlan?: BuildRecoveryPlan | null;
  nowIso?: string;
}

export interface WarRoomBuildBridgeResult {
  status: 'alert_recorded' | 'no_alert' | 'suppressed';
  alert: WarRoomAlertRecord | null;
  deduplicated: boolean;
  investigation: BuildInvestigationReport | null;
  proposedPatchesCount?: number;
  blackboardEntryId?: string | null;
  blackboardDisputed?: boolean;
  outboxEventId?: string | null;
  outboxCursor?: string | null;
  outboxDeduplicated?: boolean;
  recommendedCoreAgentId: AgentId;
  redacted: true;
  preservesCoreAgentTopology: true;
  summary: string;
}

export interface WarRoomBuildReadModelSummary {
  projectId: string;
  jobId: string;
  jobStatus: BuildJobRecord['status'];
  mode: BuildJobRecord['mode'];
  targetFormat: BuildJobRecord['targetFormat'];
  verifiedStageCount: number;
  totalStageCount: number;
  installableCandidate: boolean;
  quarantinedArtifactCount: number;
  recommendedCoreAgentId: AgentId;
  openBuildAlerts: number;
  releaseDecision: 'NO-GO' | 'READY_FOR_OWNER_REVIEW';
  externalGatesPending: string[];
}

export function mapBuildFailureClassToAlertCategory(
  failureClass: BuildFailureClass,
): WarRoomAlertCategory {
  switch (failureClass) {
    case 'infrastructure':
    case 'oom_dex':
      return 'worker_crash';
    case 'environment':
    case 'dependency':
      return 'blocked_task';
    case 'signing':
    case 'aapt2_link':
    case 'smali_syntax':
    case 'dex_verification':
    case 'd8_desugar':
    case 'zipalign':
    case 'manifest_invalid':
    case 'missing_resource':
    case 'test':
    case 'source':
    case 'configuration':
    case 'network':
    case 'unknown':
    default:
      return 'failed_build_or_test';
  }
}

export function recommendCoreAgentForBuildEvent(
  stage: RebuildStage | null,
  failureClass: BuildFailureClass | null,
): AgentId {
  if (failureClass === 'signing' || stage === 'SIGN_APK' || stage === 'VERIFY_OUTPUT') {
    return 'reviewer';
  }
  if (failureClass === 'test' || stage === 'COMPARE_AND_REPORT') {
    return 'testing';
  }
  if (failureClass === 'dependency' || failureClass === 'network' || failureClass === 'environment') {
    return 'research';
  }
  if (
    failureClass === 'aapt2_link' ||
    failureClass === 'smali_syntax' ||
    failureClass === 'dex_verification' ||
    failureClass === 'd8_desugar' ||
    failureClass === 'zipalign' ||
    failureClass === 'manifest_invalid' ||
    failureClass === 'missing_resource' ||
    failureClass === 'oom_dex' ||
    failureClass === 'source'
  ) {
    return 'developer';
  }
  return 'lead';
}

export function ingestBuildEventIntoWarRoom(
  input: WarRoomBuildEventInput,
  deps: {
    alerts: AlertAggregator;
    buildInvestigator: BuildFailureInvestigator;
    blackboard?: BlackboardService;
    outbox?: OutboxPublisher;
  },
): WarRoomBuildBridgeResult {
  const forbidden = findForbiddenSecretKeys(input.job);
  if (forbidden.length > 0) {
    throw new Error(
      `Refusing to ingest build event containing forbidden secret key(s): ${forbidden.join(', ')}`,
    );
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const hasFailedStage = input.job.stages.some((s) => s.status === 'failed');
  const verificationFailed = Boolean(
    input.verificationReport && !input.verificationReport.allChecksPassed,
  );
  const quarantineCount = input.recoveryPlan?.quarantineEntries.length ?? 0;

  let investigation: BuildInvestigationReport | null = null;
  if (input.rawFailureLog && input.rawFailureLog.trim().length > 0) {
    const safeLog = String(redactForPersistence(input.rawFailureLog));
    investigation = deps.buildInvestigator.investigate({
      ownerId: input.ownerId,
      command: `apk-build:${input.job.currentStage ?? input.job.mode}`,
      environment: input.job.executionTarget,
      rawLog: safeLog,
      nowIso,
    });
  }

  const recommendedCoreAgentId = recommendCoreAgentForBuildEvent(
    input.job.currentStage,
    investigation?.failureClass ?? null,
  );

  const shouldAlert =
    input.job.status === 'failed' || hasFailedStage || verificationFailed || quarantineCount > 0;
  const stageLabel = input.job.currentStage ?? 'PIPELINE';
  const proposedPatchesCount = investigation?.proposedPatches.length ?? 0;

  let blackboardEntryId: string | null = null;
  let blackboardDisputed = false;
  if (deps.blackboard) {
    const isVerifiedSuccess =
      !shouldAlert &&
      input.job.status === 'succeeded' &&
      Boolean(input.verificationReport?.allChecksPassed);
    const posted = deps.blackboard.postEntry({
      ownerId: input.ownerId,
      projectId: input.projectId,
      entryType: shouldAlert ? 'defect_hypothesis' : 'test_evidence',
      key: `apk_build:${input.job.projectId}:${stageLabel}`,
      value: {
        jobId: input.job.jobId,
        jobStatus: input.job.status,
        stage: stageLabel,
        mode: input.job.mode,
        targetFormat: input.job.targetFormat,
        failureClass: investigation?.failureClass ?? null,
        investigationId: investigation?.investigationId ?? null,
        proposedPatchesCount,
        quarantinedArtifactCount: quarantineCount,
        installableCandidate: Boolean(input.verificationReport?.installableCandidate),
        recommendedCoreAgentId,
        summary: String(
          redactForPersistence(
            investigation?.earliestCausalError ??
              input.verificationReport?.summary ??
              input.job.failureSummary ??
              `Build job ${input.job.jobId} status=${input.job.status}`,
          ),
        ).slice(0, 320),
      },
      sourceEvidenceIds: [
        input.job.jobId,
        ...(investigation ? [investigation.investigationId] : []),
      ],
      confidence: isVerifiedSuccess
        ? 'CONFIRMED'
        : investigation?.earliestCausalError
          ? 'HIGH'
          : 'MEDIUM',
      authorWorkerId: recommendedCoreAgentId,
      nowIso,
    });
    blackboardEntryId = posted.entry.entryId;
    blackboardDisputed = posted.conflictedEntryIds.length > 0;
  }

  let outboxEventId: string | null = null;
  let outboxCursor: string | null = null;
  let outboxDeduplicated = false;
  if (deps.outbox) {
    const eventType =
      quarantineCount > 0 && !hasFailedStage && !verificationFailed
        ? 'apk_build.quarantined'
        : shouldAlert
          ? 'apk_build.failed'
          : input.job.status === 'succeeded' && input.verificationReport?.allChecksPassed
            ? 'apk_build.verified'
            : 'apk_build.progressed';
    const enqueued = deps.outbox.enqueue({
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: input.job.jobId,
      eventType,
      idempotencyKey: `apk_build:${input.job.jobId}:${input.job.status}:${stageLabel}:${investigation?.failureClass ?? 'none'}`,
      payload: {
        jobId: input.job.jobId,
        jobStatus: input.job.status,
        stage: stageLabel,
        mode: input.job.mode,
        targetFormat: input.job.targetFormat,
        failureClass: investigation?.failureClass ?? null,
        investigationId: investigation?.investigationId ?? null,
        proposedPatchesCount,
        blackboardEntryId,
        quarantinedArtifactCount: quarantineCount,
        installableCandidate: Boolean(input.verificationReport?.installableCandidate),
        recommendedCoreAgentId,
        preservesCoreAgentTopology: true,
      },
      nowIso,
    });
    outboxEventId = enqueued.event.eventId;
    outboxCursor = enqueued.event.cursor;
    outboxDeduplicated = enqueued.deduplicated;
  }

  if (!shouldAlert) {
    return {
      status: 'no_alert',
      alert: null,
      deduplicated: false,
      investigation,
      proposedPatchesCount,
      blackboardEntryId,
      blackboardDisputed,
      outboxEventId,
      outboxCursor,
      outboxDeduplicated,
      recommendedCoreAgentId,
      redacted: true,
      preservesCoreAgentTopology: true,
      summary: `Build job ${input.job.jobId} status "${input.job.status}" produced no actionable War Room alert.`,
    };
  }

  const category: WarRoomAlertCategory =
    quarantineCount > 0 && !hasFailedStage && !verificationFailed
      ? 'rollback'
      : investigation
        ? mapBuildFailureClassToAlertCategory(investigation.failureClass)
        : 'failed_build_or_test';

  const severity: WarRoomAlertSeverity =
    investigation?.failureClass === 'signing' || quarantineCount > 0
      ? 'critical'
      : verificationFailed || input.job.status === 'failed'
        ? 'error'
        : 'warning';

  const title =
    quarantineCount > 0 && !hasFailedStage && !verificationFailed
      ? `Build recovery quarantined ${quarantineCount} corrupted artifact(s)`
      : verificationFailed
        ? `APK verification failed for build ${input.job.jobId}`
        : `APK build failed at ${stageLabel}`;

  const rawDetail =
    investigation?.earliestCausalError ??
    input.verificationReport?.summary ??
    input.job.failureSummary ??
    `Build job ${input.job.jobId} requires investigation at stage ${stageLabel}.`;
  const safeDetail = String(redactForPersistence(rawDetail));

  const dedupKey = `apk_build:${input.job.projectId}:${stageLabel}:${investigation?.failureClass ?? (verificationFailed ? 'verify' : quarantineCount > 0 ? 'quarantine' : 'fail')}`;

  const recorded = deps.alerts.recordAlert({
    ownerId: input.ownerId,
    projectId: input.projectId,
    dedupKey,
    category,
    severity,
    title,
    message: safeDetail,
    sourceType: 'apk_build_job',
    sourceId: input.job.jobId,
    metadata: {
      jobId: input.job.jobId,
      stage: stageLabel,
      mode: input.job.mode,
      targetFormat: input.job.targetFormat,
      failureClass: investigation?.failureClass ?? null,
      investigationId: investigation?.investigationId ?? null,
      quarantinedArtifactCount: quarantineCount,
      recommendedCoreAgentId,
      installableCandidate: Boolean(input.verificationReport?.installableCandidate),
    },
    nowIso,
  });

  if (!recorded) {
    return {
      status: 'suppressed',
      alert: null,
      deduplicated: false,
      investigation,
      proposedPatchesCount,
      blackboardEntryId,
      blackboardDisputed,
      outboxEventId,
      outboxCursor,
      outboxDeduplicated,
      recommendedCoreAgentId,
      redacted: true,
      preservesCoreAgentTopology: true,
      summary: `War Room alert for build ${input.job.jobId} was suppressed by rule or missing identifiers.`,
    };
  }

  return {
    status: 'alert_recorded',
    alert: recorded.alert,
    deduplicated: recorded.deduplicated,
    investigation,
    proposedPatchesCount,
    blackboardEntryId,
    blackboardDisputed,
    outboxEventId,
    outboxCursor,
    outboxDeduplicated,
    recommendedCoreAgentId,
    redacted: true,
    preservesCoreAgentTopology: true,
    summary: recorded.deduplicated
      ? `Deduplicated War Room alert (${recorded.alert.occurrenceCount}x) for build ${input.job.jobId}.`
      : `Recorded ${severity} War Room alert "${recorded.alert.title}" routed to ${recommendedCoreAgentId}.`,
  };
}

export function buildWarRoomBuildReadModelSummary(input: {
  job: BuildJobRecord;
  verificationReport?: IndependentApkVerificationReport | null;
  recoveryPlan?: BuildRecoveryPlan | null;
  openBuildAlerts: number;
  externalCiVerified?: boolean;
  hardwareMatrixVerified?: boolean;
}): WarRoomBuildReadModelSummary {
  const verifiedStageCount = input.job.stages.filter(
    (s) => s.status === 'succeeded' && s.verificationPassed,
  ).length;
  const installableCandidate = Boolean(input.verificationReport?.installableCandidate);
  const externalGatesPending: string[] = [];
  if (!input.externalCiVerified) {
    externalGatesPending.push('Remote GitHub Actions Kotlin/Gradle & CI build verification');
  }
  if (!input.hardwareMatrixVerified) {
    externalGatesPending.push('Physical Android 12–16 device acceptance matrix');
  }

  return {
    projectId: input.job.projectId,
    jobId: input.job.jobId,
    jobStatus: input.job.status,
    mode: input.job.mode,
    targetFormat: input.job.targetFormat,
    verifiedStageCount,
    totalStageCount: REBUILD_PIPELINE_STAGES.length,
    installableCandidate,
    quarantinedArtifactCount: input.recoveryPlan?.quarantineEntries.length ?? 0,
    recommendedCoreAgentId: recommendCoreAgentForBuildEvent(input.job.currentStage, null),
    openBuildAlerts: Math.max(0, input.openBuildAlerts),
    releaseDecision: externalGatesPending.length === 0 ? 'READY_FOR_OWNER_REVIEW' : 'NO-GO',
    externalGatesPending,
  };
}

export {
  DEFAULT_REPAIR_LOOP_MAX_ATTEMPTS,
  HARD_MAX_REPAIR_LOOP_ATTEMPTS,
  evaluatePatchSafetyPolicy,
  runAutonomousBuildRepairLoop,
  type AutonomousBuildRepairLoopDeps,
  type AutonomousBuildRepairLoopInput,
  type AutonomousBuildRepairLoopResult,
  type PatchSafetyDecision,
  type RepairAttemptRecord,
  type RepairLoopApplyPatchResult,
  type RepairLoopRebuildResult,
  type RepairLoopStatus,
} from './buildRepairLoop.ts';

export {
  createSharedApkRebuildService,
  isRebuildActionAllowedForAgent,
  type SharedApkRebuildRecord,
  type SharedApkRebuildServiceOptions,
  type SharedRebuildAction,
  type SharedRebuildCheckpoint,
  type SharedRebuildInitiator,
  type SharedRebuildOutputArtifact,
  type SharedRebuildReport,
  type SharedRebuildServiceResult,
  type SharedRebuildStatus,
  type StartApkRebuildInput,
} from './sharedApkRebuildService.ts';
