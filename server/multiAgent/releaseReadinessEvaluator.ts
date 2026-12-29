export const RELEASE_CHECK_DOMAINS = [
  'builds',
  'tests_and_regression',
  'security_and_deps',
  'migrations_and_backup',
  'permissions_and_privacy',
  'signing_and_provenance',
  'device_validation',
  'release_notes_and_rollback',
  'unresolved_blockers',
] as const;

export type ReleaseCheckDomain = (typeof RELEASE_CHECK_DOMAINS)[number];
export type ReleaseCheckState = 'passed' | 'failed' | 'not_run' | 'warning';
export type ReleaseReadinessDecision = 'GO' | 'CONDITIONAL' | 'NO-GO';

export interface ReleaseReadinessCheck {
  domain: ReleaseCheckDomain;
  state: ReleaseCheckState;
  evidenceRef?: string | null;
  summary: string;
}

export interface ReleaseReadinessReport {
  decision: ReleaseReadinessDecision;
  evaluatedAt: string;
  criticalBlockers: string[];
  conditionalCaveats: string[];
  missingDomains: ReleaseCheckDomain[];
  checksEvaluated: ReleaseReadinessCheck[];
}

const CRITICAL_DOMAINS: ReadonlySet<ReleaseCheckDomain> = new Set([
  'builds',
  'tests_and_regression',
  'security_and_deps',
  'signing_and_provenance',
  'device_validation',
  'unresolved_blockers',
]);

/**
 * Deterministic Release Readiness Evaluator (Spec Section 28.6.7).
 * Returns GO, CONDITIONAL, or NO-GO backed strictly by explicit evidence.
 * Invariant: NEVER converts missing or `not_run` evidence into a pass.
 */
export function evaluateReleaseReadiness(input: {
  checks: ReleaseReadinessCheck[];
  unresolvedBlockers?: string[];
  nowIso?: string;
}): ReleaseReadinessReport {
  const byDomain = new Map<ReleaseCheckDomain, ReleaseReadinessCheck>();
  for (const check of input.checks) {
    byDomain.set(check.domain, check);
  }

  const criticalBlockers: string[] = [];
  const conditionalCaveats: string[] = [];
  const missingDomains: ReleaseCheckDomain[] = [];

  for (const domain of RELEASE_CHECK_DOMAINS) {
    const check = byDomain.get(domain);
    if (!check) {
      missingDomains.push(domain);
      if (CRITICAL_DOMAINS.has(domain)) {
        criticalBlockers.push(`Critical domain "${domain}" has no recorded check (missing evidence).`);
      } else {
        conditionalCaveats.push(`Domain "${domain}" has no recorded check.`);
      }
      continue;
    }

    if (check.state === 'failed') {
      criticalBlockers.push(`Domain "${domain}" FAILED: ${check.summary}`);
    } else if (check.state === 'not_run') {
      if (CRITICAL_DOMAINS.has(domain)) {
        criticalBlockers.push(`Critical domain "${domain}" is NOT_RUN: ${check.summary}`);
      } else {
        conditionalCaveats.push(`Domain "${domain}" is NOT_RUN: ${check.summary}`);
      }
    } else if (check.state === 'warning') {
      conditionalCaveats.push(`Domain "${domain}" warning: ${check.summary}`);
    }
  }

  for (const blocker of input.unresolvedBlockers ?? []) {
    if (blocker.trim()) {
      criticalBlockers.push(`Unresolved blocker: ${blocker.trim()}`);
    }
  }

  let decision: ReleaseReadinessDecision;
  if (criticalBlockers.length > 0) {
    decision = 'NO-GO';
  } else if (conditionalCaveats.length > 0) {
    decision = 'CONDITIONAL';
  } else {
    decision = 'GO';
  }

  return {
    decision,
    evaluatedAt: input.nowIso ?? new Date().toISOString(),
    criticalBlockers,
    conditionalCaveats,
    missingDomains,
    checksEvaluated: input.checks.map((c) => ({ ...c })),
  };
}
