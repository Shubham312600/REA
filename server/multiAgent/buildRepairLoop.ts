/**
 * Bounded autonomous APK build-failure repair loop for Workforce V2 War Room.
 *
 * Orchestrates:
 *   failed build -> investigate + alert (via WarRoomBuildBridge)
 *                -> deterministic patch safety policy gate
 *                -> apply minimal isolated overlay patch
 *                -> rebuild + independent verification
 *                -> record verified remedy in regression memory (ONLY on verified success)
 *
 * Guardrails:
 * - Strictly preserves the 5 CORE_AGENT_IDS topology.
 * - Never auto-applies signing, META-INF signature, keystore, or traversal patches.
 * - Enforces bounded attempts (default 3, hard cap 5) and stops early on repeated
 *   identical failure fingerprints or AbortSignal cancellation.
 * - Redacts secrets from logs, hypotheses, attempts, and regression memory.
 * - Never marks `repaired_and_verified` unless the rebuilt APK passes verification.
 */

import type { AgentId } from '../../src/features/ai/multiAgent/types.ts';
import {
  findForbiddenSecretKeys,
  type BuildJobRecord,
} from '../../src/features/apkBuild/buildContracts.ts';
import type { BuildRecoveryPlan } from '../../src/features/apkBuild/buildRecoveryScheduler.ts';
import type { IndependentApkVerificationReport } from '../../src/features/apkBuild/independentApkVerifier.ts';
import type { AlertAggregator } from './alertAggregator.ts';
import type { BlackboardService } from './blackboardService.ts';
import type {
  BuildFailureInvestigator,
  BuildInvestigationReport,
  MinimalPatchProposal,
  RegressionMemoryEntry,
} from './buildFailureInvestigator.ts';
import type { OutboxPublisher } from './outboxPublisher.ts';
import { redactForPersistence } from './store/redact.ts';
import {
  ingestBuildEventIntoWarRoom,
  type WarRoomBuildBridgeResult,
} from './warRoomBuildBridge.ts';

export const DEFAULT_REPAIR_LOOP_MAX_ATTEMPTS = 3;
export const HARD_MAX_REPAIR_LOOP_ATTEMPTS = 5;

export interface PatchSafetyDecision {
  allowed: boolean;
  requiresHumanApproval: boolean;
  reason: string;
}

const FORBIDDEN_PATCH_TARGET_RE =
  /(^|\/)META-INF\/.*\.(sf|rsa|dsa|ec|mf)$|\.(jks|keystore|p12|pfx|pem|key|pk8)$/i;

/**
 * Deterministic safety gate evaluated before any repair patch can be applied.
 * Signing custody, signature metadata, keystore files, and unsafe paths ALWAYS
 * stop for explicit human approval.
 */
export function evaluatePatchSafetyPolicy(
  proposal: MinimalPatchProposal,
  job: BuildJobRecord,
): PatchSafetyDecision {
  if (proposal.failureClass === 'signing' || job.currentStage === 'SIGN_APK') {
    return {
      allowed: false,
      requiresHumanApproval: true,
      reason: 'Signing and key-custody failures never allow autonomous patching; explicit human approval is required.',
    };
  }

  const target = proposal.targetPath?.trim().replace(/\\/g, '/') ?? '';
  if (target) {
    if (
      target.startsWith('/') ||
      target.includes('\u0000') ||
      /^[A-Za-z]:/.test(target) ||
      target.split('/').some((seg) => seg === '..' || seg === '.')
    ) {
      return {
        allowed: false,
        requiresHumanApproval: true,
        reason: `Rejected unsafe patch target path "${target}".`,
      };
    }
    if (/^projects\/[^/]+\/artifacts\//i.test(target)) {
      return {
        allowed: false,
        requiresHumanApproval: true,
        reason: 'Patches cannot target immutable original source artifacts/.',
      };
    }
    if (FORBIDDEN_PATCH_TARGET_RE.test(target)) {
      return {
        allowed: false,
        requiresHumanApproval: true,
        reason: `Patch target "${target}" touches protected signing/keystore material and requires human review.`,
      };
    }
  }

  if (proposal.failureClass === 'infrastructure' || proposal.failureClass === 'environment') {
    return {
      allowed: false,
      requiresHumanApproval: true,
      reason: `Failure class "${proposal.failureClass}" requires host/environment action rather than source patching.`,
    };
  }

  return {
    allowed: true,
    requiresHumanApproval: false,
    reason: 'Patch target and failure class are eligible for isolated overlay repair.',
  };
}

export type RepairLoopStatus =
  | 'repaired_and_verified'
  | 'requires_human_approval'
  | 'stalled_same_fingerprint'
  | 'max_attempts_reached'
  | 'cancelled'
  | 'no_repair_needed'
  | 'patch_apply_failed';

export interface RepairAttemptRecord {
  attempt: number;
  investigationId: string;
  failureClass: BuildInvestigationReport['failureClass'];
  fingerprint: string;
  recommendedCoreAgentId: AgentId;
  selectedProposalId: string | null;
  safetyDecision: PatchSafetyDecision | null;
  patchApplied: boolean;
  patchSummary: string | null;
  rebuildJobId: string | null;
  rebuildStatus: BuildJobRecord['status'] | null;
  verificationPassed: boolean;
  timestampIso: string;
}

export interface RepairLoopApplyPatchResult {
  ok: boolean;
  summary: string;
  appliedPaths?: string[];
  errorMessage?: string;
}

export interface RepairLoopRebuildResult {
  job: BuildJobRecord;
  rawFailureLog?: string | null;
  verificationReport?: IndependentApkVerificationReport | null;
  recoveryPlan?: BuildRecoveryPlan | null;
}

export interface AutonomousBuildRepairLoopInput {
  ownerId: string;
  projectId: string;
  initialJob: BuildJobRecord;
  initialFailureLog?: string | null;
  initialVerificationReport?: IndependentApkVerificationReport | null;
  initialRecoveryPlan?: BuildRecoveryPlan | null;
  maxAttempts?: number;
  signal?: AbortSignal;
  nowIso?: () => string;
}

export interface AutonomousBuildRepairLoopDeps {
  alerts: AlertAggregator;
  buildInvestigator: BuildFailureInvestigator;
  blackboard?: BlackboardService;
  outbox?: OutboxPublisher;
  /**
   * Applies the selected minimal patch strictly inside an isolated build overlay
   * (never mutating original APK source artifacts).
   */
  applyPatch: (ctx: {
    attempt: number;
    proposal: MinimalPatchProposal;
    investigation: BuildInvestigationReport;
    job: BuildJobRecord;
  }) => Promise<RepairLoopApplyPatchResult>;
  /**
   * Re-runs the build and returns the new job record + independent verification report.
   */
  rebuildAndVerify: (ctx: {
    attempt: number;
    previousJob: BuildJobRecord;
    appliedPaths: string[];
    proposal: MinimalPatchProposal;
  }) => Promise<RepairLoopRebuildResult>;
}

export interface AutonomousBuildRepairLoopResult {
  status: RepairLoopStatus;
  attemptsExecuted: number;
  maxAttempts: number;
  finalJob: BuildJobRecord;
  finalVerificationReport: IndependentApkVerificationReport | null;
  attempts: RepairAttemptRecord[];
  lastBridgeResult: WarRoomBuildBridgeResult | null;
  recordedRemedy: RegressionMemoryEntry | null;
  preservesCoreAgentTopology: true;
  redacted: true;
  summary: string;
}

/**
 * Executes a bounded, audited autonomous repair loop for a failed APK build.
 */
export async function runAutonomousBuildRepairLoop(
  input: AutonomousBuildRepairLoopInput,
  deps: AutonomousBuildRepairLoopDeps,
): Promise<AutonomousBuildRepairLoopResult> {
  const forbidden = findForbiddenSecretKeys(input.initialJob);
  if (forbidden.length > 0) {
    throw new Error(
      `Refusing to start repair loop with forbidden secret key(s): ${forbidden.join(', ')}`,
    );
  }

  const nowIso = input.nowIso ?? (() => new Date().toISOString());
  const maxAttempts = Math.min(
    HARD_MAX_REPAIR_LOOP_ATTEMPTS,
    Math.max(1, Math.floor(input.maxAttempts ?? DEFAULT_REPAIR_LOOP_MAX_ATTEMPTS)),
  );

  let currentJob = input.initialJob;
  let currentLog = input.initialFailureLog ?? null;
  let currentVerification = input.initialVerificationReport ?? null;
  let currentRecovery = input.initialRecoveryPlan ?? null;
  let lastBridgeResult: WarRoomBuildBridgeResult | null = null;
  const attempts: RepairAttemptRecord[] = [];
  const seenFingerprints = new Set<string>();

  const hasInitialFailure =
    currentJob.status === 'failed' ||
    currentJob.stages.some((s) => s.status === 'failed') ||
    Boolean(currentVerification && !currentVerification.allChecksPassed);

  if (!hasInitialFailure) {
    return {
      status: 'no_repair_needed',
      attemptsExecuted: 0,
      maxAttempts,
      finalJob: currentJob,
      finalVerificationReport: currentVerification,
      attempts,
      lastBridgeResult: null,
      recordedRemedy: null,
      preservesCoreAgentTopology: true,
      redacted: true,
      summary: `Build job ${currentJob.jobId} has no failed stage or failed verification gate.`,
    };
  }

  let lastSuccessfulPatch: {
    investigation: BuildInvestigationReport;
    proposal: MinimalPatchProposal;
    summary: string;
  } | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (input.signal?.aborted) {
      return {
        status: 'cancelled',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: `Repair loop cancelled before attempt ${attempt}.`,
      };
    }

    const bridgeRes = ingestBuildEventIntoWarRoom(
      {
        ownerId: input.ownerId,
        projectId: input.projectId,
        job: currentJob,
        rawFailureLog:
          currentLog ??
          currentJob.failureSummary ??
          currentVerification?.summary ??
          `Build failed at ${currentJob.currentStage ?? 'PIPELINE'}.`,
        verificationReport: currentVerification,
        recoveryPlan: currentRecovery,
        nowIso: nowIso(),
      },
      {
        alerts: deps.alerts,
        buildInvestigator: deps.buildInvestigator,
        blackboard: deps.blackboard,
        outbox: deps.outbox,
      },
    );
    lastBridgeResult = bridgeRes;

    const investigation = bridgeRes.investigation;
    if (!investigation) {
      return {
        status: 'requires_human_approval',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: 'No failure investigation report could be generated; stopping for human review.',
      };
    }

    if (seenFingerprints.has(investigation.fingerprint)) {
      attempts.push({
        attempt,
        investigationId: investigation.investigationId,
        failureClass: investigation.failureClass,
        fingerprint: investigation.fingerprint,
        recommendedCoreAgentId: bridgeRes.recommendedCoreAgentId,
        selectedProposalId: null,
        safetyDecision: null,
        patchApplied: false,
        patchSummary: null,
        rebuildJobId: null,
        rebuildStatus: currentJob.status,
        verificationPassed: false,
        timestampIso: nowIso(),
      });
      return {
        status: 'stalled_same_fingerprint',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: `Repair loop halted on attempt ${attempt}: identical failure fingerprint repeated (${investigation.failureClass}).`,
      };
    }
    seenFingerprints.add(investigation.fingerprint);

    const proposal = investigation.proposedPatches[0] ?? null;
    if (!proposal) {
      return {
        status: 'requires_human_approval',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: 'No minimal patch proposal available; escalating to human review.',
      };
    }

    const safety = evaluatePatchSafetyPolicy(proposal, currentJob);
    if (!safety.allowed) {
      attempts.push({
        attempt,
        investigationId: investigation.investigationId,
        failureClass: investigation.failureClass,
        fingerprint: investigation.fingerprint,
        recommendedCoreAgentId: bridgeRes.recommendedCoreAgentId,
        selectedProposalId: proposal.proposalId,
        safetyDecision: safety,
        patchApplied: false,
        patchSummary: null,
        rebuildJobId: null,
        rebuildStatus: currentJob.status,
        verificationPassed: false,
        timestampIso: nowIso(),
      });
      return {
        status: 'requires_human_approval',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: `Stopped before patching: ${safety.reason}`,
      };
    }

    const patchRes = await deps.applyPatch({
      attempt,
      proposal,
      investigation,
      job: currentJob,
    });
    const safePatchSummary = String(
      redactForPersistence(patchRes.ok ? patchRes.summary : (patchRes.errorMessage ?? patchRes.summary)),
    ).slice(0, 300);

    if (!patchRes.ok) {
      attempts.push({
        attempt,
        investigationId: investigation.investigationId,
        failureClass: investigation.failureClass,
        fingerprint: investigation.fingerprint,
        recommendedCoreAgentId: bridgeRes.recommendedCoreAgentId,
        selectedProposalId: proposal.proposalId,
        safetyDecision: safety,
        patchApplied: false,
        patchSummary: safePatchSummary,
        rebuildJobId: null,
        rebuildStatus: currentJob.status,
        verificationPassed: false,
        timestampIso: nowIso(),
      });
      return {
        status: 'patch_apply_failed',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: `Patch application failed on attempt ${attempt}: ${safePatchSummary}`,
      };
    }

    if (input.signal?.aborted) {
      return {
        status: 'cancelled',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy: null,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: `Repair loop cancelled after applying patch on attempt ${attempt}.`,
      };
    }

    const rebuildRes = await deps.rebuildAndVerify({
      attempt,
      previousJob: currentJob,
      appliedPaths: patchRes.appliedPaths ?? [],
      proposal,
    });

    const rebuildForbidden = findForbiddenSecretKeys(rebuildRes.job);
    if (rebuildForbidden.length > 0) {
      throw new Error(
        `Rebuild result rejected forbidden secret key(s): ${rebuildForbidden.join(', ')}`,
      );
    }

    const verificationPassed =
      rebuildRes.job.status === 'succeeded' &&
      !rebuildRes.job.stages.some((s) => s.status === 'failed') &&
      Boolean(rebuildRes.verificationReport?.allChecksPassed);

    attempts.push({
      attempt,
      investigationId: investigation.investigationId,
      failureClass: investigation.failureClass,
      fingerprint: investigation.fingerprint,
      recommendedCoreAgentId: bridgeRes.recommendedCoreAgentId,
      selectedProposalId: proposal.proposalId,
      safetyDecision: safety,
      patchApplied: true,
      patchSummary: safePatchSummary,
      rebuildJobId: rebuildRes.job.jobId,
      rebuildStatus: rebuildRes.job.status,
      verificationPassed,
      timestampIso: nowIso(),
    });

    currentJob = rebuildRes.job;
    currentLog = rebuildRes.rawFailureLog ?? null;
    currentVerification = rebuildRes.verificationReport ?? null;
    currentRecovery = rebuildRes.recoveryPlan ?? null;
    lastSuccessfulPatch = {
      investigation,
      proposal,
      summary: safePatchSummary,
    };

    if (verificationPassed) {
      const recordedRemedy = deps.buildInvestigator.recordVerifiedRemedy({
        ownerId: input.ownerId,
        failureClass: lastSuccessfulPatch.investigation.failureClass,
        fingerprint: lastSuccessfulPatch.investigation.fingerprint,
        rootCause:
          lastSuccessfulPatch.investigation.earliestCausalError ??
          lastSuccessfulPatch.proposal.rationale,
        remedySummary: lastSuccessfulPatch.summary,
        verifiedCommand: lastSuccessfulPatch.investigation.command,
        nowIso: nowIso(),
      });

      lastBridgeResult = ingestBuildEventIntoWarRoom(
        {
          ownerId: input.ownerId,
          projectId: input.projectId,
          job: currentJob,
          verificationReport: currentVerification,
          recoveryPlan: currentRecovery,
          nowIso: nowIso(),
        },
        {
          alerts: deps.alerts,
          buildInvestigator: deps.buildInvestigator,
          blackboard: deps.blackboard,
          outbox: deps.outbox,
        },
      );

      return {
        status: 'repaired_and_verified',
        attemptsExecuted: attempts.length,
        maxAttempts,
        finalJob: currentJob,
        finalVerificationReport: currentVerification,
        attempts,
        lastBridgeResult,
        recordedRemedy,
        preservesCoreAgentTopology: true,
        redacted: true,
        summary: `Repair verified on attempt ${attempt}/${maxAttempts} (${recordedRemedy.failureClass}) and saved to regression memory.`,
      };
    }
  }

  return {
    status: 'max_attempts_reached',
    attemptsExecuted: attempts.length,
    maxAttempts,
    finalJob: currentJob,
    finalVerificationReport: currentVerification,
    attempts,
    lastBridgeResult,
    recordedRemedy: null,
    preservesCoreAgentTopology: true,
    redacted: true,
    summary: `Reached maximum repair attempts (${maxAttempts}) without passing independent verification.`,
  };
}
