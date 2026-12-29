import {
  evaluateIndependentReviewerGate,
  type ReviewerGateAssessment,
  type ReviewerGateInput,
} from '../../src/features/ai/multiAgent/challengeProtocol.ts';
import { normalizeScopePath } from './taskAwarenessService.ts';

export type VerificationCheckStatus = 'PASSED' | 'FAILED' | 'NOT_RUN' | 'SKIPPED';

export interface VerificationCheckEvidence {
  name: string;
  required: boolean;
  status: VerificationCheckStatus;
  evidenceId?: string | null;
  summary: string;
}

export interface CombinedVerificationResult {
  allowed: boolean;
  reviewAssessment: ReviewerGateAssessment;
  failedChecks: string[];
  missingRequiredChecks: string[];
  blockers: string[];
}

/**
 * Deterministic Verification Gate reusing existing `evaluateIndependentReviewerGate`.
 * Strictly refuses to treat NOT_RUN, SKIPPED, or missing evidence as a pass.
 */
export function evaluateCombinedVerificationGate(input: {
  review: ReviewerGateInput;
  checks: VerificationCheckEvidence[];
}): CombinedVerificationResult {
  const reviewAssessment = evaluateIndependentReviewerGate(input.review);
  const failedChecks: string[] = [];
  const missingRequiredChecks: string[] = [];
  const blockers: string[] = [];

  if (!reviewAssessment.allowed) {
    blockers.push(...reviewAssessment.reasons);
  }

  for (const check of input.checks) {
    if (check.status === 'FAILED') {
      failedChecks.push(check.name);
      blockers.push(`Check "${check.name}" FAILED: ${check.summary}`);
    } else if (check.required && (check.status === 'NOT_RUN' || check.status === 'SKIPPED')) {
      missingRequiredChecks.push(check.name);
      blockers.push(`Required check "${check.name}" is ${check.status} (missing evidence cannot pass).`);
    }
  }

  const allowed =
    reviewAssessment.allowed && failedChecks.length === 0 && missingRequiredChecks.length === 0;

  return {
    allowed,
    reviewAssessment,
    failedChecks,
    missingRequiredChecks,
    blockers,
  };
}

export interface RegressionTestCandidate {
  testPath: string;
  coveredPaths: string[];
}

export interface RegressionSelectionPlan {
  scope: 'focused' | 'widened' | 'full_suite';
  selectedTests: string[];
  reasons: string[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

const HIGH_RISK_PATH_RE =
  /(migration|schema\.ts|security\.ts|auth|session|router\.ts|manifest|build\.gradle|\.kt$|release-policy|package\.json)/i;

/**
 * Conservative Continuous Regression Intelligence (Spec 28.6.1).
 * Maps changed files to focused tests when confident, and widens to the full suite
 * whenever high-risk paths change or mapping coverage is incomplete.
 */
export function selectRegressionTests(input: {
  changedPaths: string[];
  availableTests: RegressionTestCandidate[];
}): RegressionSelectionPlan {
  const changed = input.changedPaths.map(normalizeScopePath).filter(Boolean);
  const allTests = Array.from(new Set(input.availableTests.map((t) => t.testPath))).sort();
  const reasons: string[] = [];

  if (changed.length === 0) {
    return {
      scope: 'full_suite',
      selectedTests: allTests,
      reasons: ['No changed paths supplied; conservatively selecting full test suite.'],
      confidence: 'LOW',
    };
  }

  const highRiskHits = changed.filter((p) => HIGH_RISK_PATH_RE.test(p));
  if (highRiskHits.length > 0) {
    return {
      scope: 'full_suite',
      selectedTests: allTests,
      reasons: [
        `High-risk file(s) changed (${highRiskHits.slice(0, 4).join(', ')}); widening to full regression suite.`,
      ],
      confidence: 'HIGH',
    };
  }

  const matched = new Set<string>();
  const unmappedPaths: string[] = [];

  for (const path of changed) {
    let hit = false;
    for (const candidate of input.availableTests) {
      const covered = candidate.coveredPaths.map(normalizeScopePath).filter(Boolean);
      if (covered.some((c) => path === c || path.startsWith(c) || c.startsWith(path))) {
        matched.add(candidate.testPath);
        hit = true;
      }
    }
    if (!hit) unmappedPaths.push(path);
  }

  if (unmappedPaths.length > 0 || matched.size === 0) {
    reasons.push(
      `Incomplete mapping for ${unmappedPaths.length} file(s); widening scope to full regression suite.`,
    );
    return {
      scope: 'full_suite',
      selectedTests: allTests,
      reasons,
      confidence: 'LOW',
    };
  }

  if (matched.size > Math.max(4, Math.floor(allTests.length * 0.5))) {
    reasons.push('More than half of known suites affected; running widened full suite.');
    return {
      scope: 'widened',
      selectedTests: allTests,
      reasons,
      confidence: 'MEDIUM',
    };
  }

  return {
    scope: 'focused',
    selectedTests: Array.from(matched).sort(),
    reasons: [`Mapped ${changed.length} changed file(s) cleanly to ${matched.size} focused test file(s).`],
    confidence: 'HIGH',
  };
}
