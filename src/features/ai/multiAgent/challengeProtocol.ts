import type { AgentId, EvidenceRecord, ReviewResult, TestResult } from './types.ts';

export type ChallengeStatus = 'open' | 'needs_evidence' | 'resolved' | 'dismissed_with_evidence';

export interface DisagreementPosition {
  agentId: AgentId;
  claim: string;
  evidenceIds: string[];
  confidenceNote?: string;
}

export interface DisagreementRecord {
  id: string;
  runId: string;
  taskId: string | null;
  disputedClaim: string;
  positions: DisagreementPosition[];
  researchEvidenceIds: string[];
  testingEvidenceIds: string[];
  reviewerEvidenceIds: string[];
  acceptanceCriteria: string[];
  status: ChallengeStatus;
  winningPositionAgent: AgentId | null;
  decisionSummary: string | null;
  remainingUncertainty: string[];
  resolvedBy: 'lead' | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface EvidenceWeightedResolutionInput {
  disagreement: DisagreementRecord;
  evidenceById: ReadonlyMap<string, EvidenceRecord>;
  acceptanceCriteriaMetByAgent?: Partial<Record<AgentId, boolean>>;
  nowIso?: string;
}

const EVIDENCE_TYPE_WEIGHT: Readonly<Record<EvidenceRecord['evidenceType'], number>> = {
  REVISION_DIFF: 5,
  ARTIFACT_READ: 5,
  TEST_RESULT: 4,
  TOOL_OUTPUT: 4,
  REVIEW_DECISION: 3,
  RESEARCH_REFERENCE: 3,
  APPROVAL_DECISION: 2,
  FINDING: 1,
};

function scoreDirectEvidence(
  evidenceIds: readonly string[],
  evidenceById: ReadonlyMap<string, EvidenceRecord>,
): { score: number; directCount: number; validIds: string[] } {
  const seen = new Set<string>();
  let score = 0;
  let directCount = 0;
  const validIds: string[] = [];

  for (const id of evidenceIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const ev = evidenceById.get(id);
    if (!ev) continue;
    validIds.push(id);
    score += EVIDENCE_TYPE_WEIGHT[ev.evidenceType] ?? 1;
    if (
      ev.evidenceType === 'ARTIFACT_READ' ||
      ev.evidenceType === 'REVISION_DIFF' ||
      ev.evidenceType === 'TEST_RESULT' ||
      ev.evidenceType === 'TOOL_OUTPUT'
    ) {
      directCount += 1;
    }
  }
  return { score, directCount, validIds };
}

/**
 * Resolves a multi-agent disagreement strictly by verifiable evidence weight and
 * acceptance criteria — never by majority vote or tone confidence.
 * Returns status='needs_evidence' when no position carries direct evidence.
 */
export function resolveDisagreementByEvidence(
  input: EvidenceWeightedResolutionInput,
): DisagreementRecord {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const { disagreement, evidenceById } = input;

  const ranked = disagreement.positions.map((pos) => {
    const scored = scoreDirectEvidence(pos.evidenceIds, evidenceById);
    const meetsCriteria = input.acceptanceCriteriaMetByAgent?.[pos.agentId] === true;
    return {
      pos,
      directCount: scored.directCount,
      evidenceScore: scored.score + (meetsCriteria ? 3 : 0),
      validIds: scored.validIds,
      meetsCriteria,
    };
  });

  const withDirectEvidence = ranked.filter((r) => r.directCount > 0);
  if (withDirectEvidence.length === 0) {
    return {
      ...disagreement,
      status: 'needs_evidence',
      winningPositionAgent: null,
      decisionSummary:
        'Unresolved: no position provided direct artifact, diff, tool, or test evidence. Request Research/Testing verification before deciding.',
      remainingUncertainty: Array.from(
        new Set([
          ...disagreement.remainingUncertainty,
          'Missing direct verifiable evidence for disputed claim.',
        ]),
      ),
      resolvedBy: null,
      resolvedAt: null,
    };
  }

  withDirectEvidence.sort((a, b) => b.evidenceScore - a.evidenceScore);
  const top = withDirectEvidence[0]!;
  const runnerUp = withDirectEvidence[1];
  if (runnerUp && runnerUp.evidenceScore === top.evidenceScore) {
    return {
      ...disagreement,
      status: 'needs_evidence',
      winningPositionAgent: null,
      decisionSummary: `Tie on direct evidence weight (${top.evidenceScore}) between ${top.pos.agentId} and ${runnerUp.pos.agentId}; refusing majority vote. Request additional reproduction or Reviewer inspection.`,
      remainingUncertainty: Array.from(
        new Set([
          ...disagreement.remainingUncertainty,
          `Conflicting positions (${top.pos.agentId} vs ${runnerUp.pos.agentId}) have equal evidence weight.`,
        ]),
      ),
      resolvedBy: null,
      resolvedAt: null,
    };
  }

  const remainingUncertainty = [...disagreement.remainingUncertainty];
  if (disagreement.researchEvidenceIds.length === 0) {
    remainingUncertainty.push('External/platform compatibility claims were not separately verified by Research.');
  }
  if (disagreement.testingEvidenceIds.length === 0) {
    remainingUncertainty.push('No reproducible test output attached to resolution.');
  }

  return {
    ...disagreement,
    status: 'resolved',
    winningPositionAgent: top.pos.agentId,
    decisionSummary: `Resolved in favor of ${top.pos.agentId} based on higher direct evidence weight (${top.evidenceScore} via ${top.validIds.length} verified evidence item(s)${top.meetsCriteria ? ', meeting acceptance criteria' : ''}).`,
    remainingUncertainty: Array.from(new Set(remainingUncertainty)),
    resolvedBy: 'lead',
    resolvedAt: nowIso,
  };
}

export type ReviewerGateOutcome =
  | 'approved'
  | 'approved_with_conditions'
  | 'changes_requested'
  | 'blocked_insufficient_evidence';

export interface ReviewerGateInput {
  reviewerAgent: AgentId;
  authorAgent: AgentId;
  review: ReviewResult;
  evidenceRecords: readonly EvidenceRecord[];
  testResult?: TestResult | null;
  reviewedPatchHash?: string | null;
  currentPatchHash?: string | null;
  unresolvedCriticalChallenges?: number;
}

export interface ReviewerGateAssessment {
  outcome: ReviewerGateOutcome;
  allowed: boolean;
  requiresNewReview: boolean;
  hasDirectArtifactOrDiffEvidence: boolean;
  reasons: string[];
  conditions: string[];
}

/**
 * Deterministic Independent Reviewer Gate (spec Section 4.4):
 * - Blocks self-review / Developer overriding a review outcome.
 * - Forces a fresh review whenever patch content changes after review.
 * - Blocks approval when Reviewer lacks direct artifact/diff/tool evidence.
 * - Translates ReviewResult + TestResult + unresolved challenges into the
 *   four authoritative gate outcomes.
 */
export function evaluateIndependentReviewerGate(
  input: ReviewerGateInput,
): ReviewerGateAssessment {
  const reasons: string[] = [];
  const conditions: string[] = [];

  if (input.reviewerAgent !== 'reviewer') {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence: false,
      reasons: [`Only reviewer may issue a review gate decision (received "${input.reviewerAgent}").`],
      conditions: [],
    };
  }

  if (input.reviewerAgent === input.authorAgent) {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence: false,
      reasons: ['Author agent cannot approve its own changes.'],
      conditions: [],
    };
  }

  if (
    input.currentPatchHash &&
    input.reviewedPatchHash &&
    input.currentPatchHash !== input.reviewedPatchHash
  ) {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence: false,
      reasons: ['Patch hash changed after the previous review; a new independent review is required.'],
      conditions: [],
    };
  }

  const hasDirectArtifactOrDiffEvidence = input.evidenceRecords.some(
    (e) =>
      e.evidenceType === 'ARTIFACT_READ' ||
      e.evidenceType === 'REVISION_DIFF' ||
      e.evidenceType === 'TOOL_OUTPUT',
  );

  if (input.review.decision === 'REJECT' || input.review.decision === 'REQUEST_CHANGES') {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence,
      reasons: [input.review.summary || 'Reviewer requested changes.'],
      conditions: [],
    };
  }

  if (
    input.review.decision === 'NEEDS_EVIDENCE' ||
    !hasDirectArtifactOrDiffEvidence
  ) {
    return {
      outcome: 'blocked_insufficient_evidence',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence,
      reasons: [
        !hasDirectArtifactOrDiffEvidence
          ? 'Independent Reviewer did not receive direct artifact, diff, or tool-receipt evidence.'
          : input.review.summary || 'Reviewer requested additional evidence.',
      ],
      conditions: [],
    };
  }

  if ((input.unresolvedCriticalChallenges ?? 0) > 0) {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence,
      reasons: [
        `${input.unresolvedCriticalChallenges} unresolved critical challenge(s) block approval.`,
      ],
      conditions: [],
    };
  }

  const hasBlockingFinding = input.review.findings.some(
    (f) => f.severity === 'critical' || f.severity === 'high',
  );
  if (hasBlockingFinding) {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence,
      reasons: ['High or critical review finding must be resolved before approval.'],
      conditions: [],
    };
  }

  if (input.testResult?.status === 'FAILED') {
    return {
      outcome: 'changes_requested',
      allowed: false,
      requiresNewReview: true,
      hasDirectArtifactOrDiffEvidence,
      reasons: ['Verification test suite reported FAILED status.'],
      conditions: [],
    };
  }

  if (input.review.checksNotPerformed.length > 0) {
    conditions.push(`Unperformed checks: ${input.review.checksNotPerformed.slice(0, 5).join(', ')}`);
  }
  if (input.testResult && input.testResult.status !== 'PASSED') {
    conditions.push(`Test status is ${input.testResult.status}.`);
  }
  if (input.review.findings.some((f) => f.severity === 'medium' || f.severity === 'low')) {
    conditions.push('Non-blocking low/medium review findings remain open.');
  }

  if (conditions.length > 0) {
    return {
      outcome: 'approved_with_conditions',
      allowed: true,
      requiresNewReview: false,
      hasDirectArtifactOrDiffEvidence,
      reasons: [input.review.summary || 'Approved with disclosed conditions.'],
      conditions,
    };
  }

  return {
    outcome: 'approved',
    allowed: true,
    requiresNewReview: false,
    hasDirectArtifactOrDiffEvidence,
    reasons: [input.review.summary || 'Independently approved with direct evidence.'],
    conditions: [],
  };
}
