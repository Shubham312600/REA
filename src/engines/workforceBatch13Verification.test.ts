import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BuildFailureInvestigator,
  RELEASE_CHECK_DOMAINS,
  evaluateCombinedVerificationGate,
  evaluateReleaseReadiness,
  selectRegressionTests,
} from '../../server/multiAgent/index.ts';
import type { EvidenceRecord } from '../features/ai/multiAgent/types.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';

function makeDirectEvidence(): EvidenceRecord {
  return {
    id: 'ev_diff_1',
    runId: 'run-1',
    taskId: 't-rev',
    agentId: 'reviewer',
    evidenceType: 'REVISION_DIFF',
    sourceTool: 'inspect_working_copy_diff',
    sourceReference: 'rev_1->rev_2',
    contentHash: 'abc123',
    summary: 'Inspected full diff directly.',
    redactedPayload: {},
    confidence: 'HIGH',
    createdAt: new Date().toISOString(),
  };
}

describe('Batch 13 — Independent Review, Verification Gates & Regression Intelligence', () => {
  it('combines independent reviewer gate with required checks and blocks NOT_RUN or self-review', () => {
    // Self-review must be denied
    const selfReview = evaluateCombinedVerificationGate({
      review: {
        reviewerAgent: 'developer',
        authorAgent: 'developer',
        review: {
          decision: 'approved',
          summary: 'Looks good',
          findings: [],
          checksPerformed: ['diff'],
          checksNotPerformed: [],
        },
        evidenceRecords: [makeDirectEvidence()],
      },
      checks: [{ name: 'unit_tests', required: true, status: 'PASSED', summary: 'All green' }],
    });
    assert.equal(selfReview.allowed, false);

    // Independent review approved, but required test NOT_RUN -> blocked!
    const notRun = evaluateCombinedVerificationGate({
      review: {
        reviewerAgent: 'reviewer',
        authorAgent: 'developer',
        review: {
          decision: 'approved',
          summary: 'Approved independently',
          findings: [],
          checksPerformed: ['diff'],
          checksNotPerformed: [],
        },
        evidenceRecords: [makeDirectEvidence()],
      },
      checks: [
        { name: 'unit_tests', required: true, status: 'NOT_RUN', summary: 'Not executed yet' },
      ],
    });
    assert.equal(notRun.allowed, false);
    assert.deepEqual(notRun.missingRequiredChecks, ['unit_tests']);

    // Independent review approved + all required checks PASSED -> allowed!
    const passed = evaluateCombinedVerificationGate({
      review: {
        reviewerAgent: 'reviewer',
        authorAgent: 'developer',
        review: {
          decision: 'approved',
          summary: 'Approved independently',
          findings: [],
          checksPerformed: ['diff'],
          checksNotPerformed: [],
        },
        evidenceRecords: [makeDirectEvidence()],
      },
      checks: [{ name: 'unit_tests', required: true, status: 'PASSED', summary: '667/667 passed' }],
    });
    assert.equal(passed.allowed, true);
    assert.equal(passed.blockers.length, 0);
  });

  it('selects focused tests when confident and widens to full suite on high-risk or unmapped changes', () => {
    const tests = [
      { testPath: 'src/engines/ui.test.ts', coveredPaths: ['src/components/footer.tsx'] },
      { testPath: 'src/engines/helper.test.ts', coveredPaths: ['src/utils/format.ts'] },
      { testPath: 'src/engines/db.test.ts', coveredPaths: ['src/db/schema.ts'] },
    ];

    const focused = selectRegressionTests({
      changedPaths: ['src/utils/format.ts'],
      availableTests: tests,
    });
    assert.equal(focused.scope, 'focused');
    assert.deepEqual(focused.selectedTests, ['src/engines/helper.test.ts']);

    const highRisk = selectRegressionTests({
      changedPaths: ['src/db/schema.ts'],
      availableTests: tests,
    });
    assert.equal(highRisk.scope, 'full_suite');
    assert.equal(highRisk.selectedTests.length, 3);

    const unmapped = selectRegressionTests({
      changedPaths: ['src/unknown/newModule.ts'],
      availableTests: tests,
    });
    assert.equal(unmapped.scope, 'full_suite');
    assert.equal(unmapped.confidence, 'LOW');
  });

  it('extracts earliest causal error, redacts secrets, enforces verified=false, and treats regressions as hypotheses', () => {
    const investigator = new BuildFailureInvestigator();
    investigator.recordVerifiedRemedy({
      ownerId: 'owner-1',
      failureClass: 'source',
      fingerprint: 'src/app.ts(10,5): error ts2322: type string is not assignable',
      rootCause: 'Changed return type without updating caller',
      remedySummary: 'Update caller signature to accept string | null',
      verifiedCommand: 'tsc --noEmit',
    });

    const report = investigator.investigate({
      ownerId: 'owner-1',
      command: 'npm run build token=AIzaSyDummyKeyForBuildLogRedaction12',
      environment: 'linux-node22',
      rawLog: [
        'Starting build...',
        'src/app.ts(10,5): error TS2322: Type string is not assignable to number (token=AIzaSyDummyKeyForBuildLogRedaction12)',
        'Cascade failure: Build exited with code 1',
      ].join('\n'),
    });

    assert.equal(report.failureClass, 'source');
    assert.equal(report.verified, false);
    assert.ok(report.earliestCausalError?.includes('error TS2322'));
    assert.equal(report.earliestCausalError?.includes('AIzaSyDummyKeyForBuildLogRedaction12'), false);
    assert.equal(report.command.includes('AIzaSyDummyKeyForBuildLogRedaction12'), false);
    assert.deepEqual(report.linkedSymbolsOrPaths, ['src/app.ts']);
    assert.equal(report.matchingPriorHypotheses.length, 1);
    assert.ok(report.matchingPriorHypotheses[0]?.note.includes('hypothesis only'));
  });

  it('evaluates release readiness honestly: NO-GO on missing/not_run critical checks, CONDITIONAL on warnings, GO when all pass', () => {
    // Missing device_validation -> NO-GO
    const noGo = evaluateReleaseReadiness({
      checks: [
        { domain: 'builds', state: 'passed', summary: 'Vite build OK' },
        { domain: 'tests_and_regression', state: 'passed', summary: 'All passed' },
      ],
    });
    assert.equal(noGo.decision, 'NO-GO');
    assert.ok(noGo.missingDomains.includes('device_validation'));

    // All critical passed, one non-critical warning -> CONDITIONAL
    const conditional = evaluateReleaseReadiness({
      checks: RELEASE_CHECK_DOMAINS.map((domain) => ({
        domain,
        state: domain === 'release_notes_and_rollback' ? 'warning' : 'passed',
        summary: domain === 'release_notes_and_rollback' ? 'Draft notes pending polish' : 'Verified',
      })),
    });
    assert.equal(conditional.decision, 'CONDITIONAL');

    // Every domain passed and zero blockers -> GO
    const go = evaluateReleaseReadiness({
      checks: RELEASE_CHECK_DOMAINS.map((domain) => ({
        domain,
        state: 'passed',
        summary: 'Verified with evidence',
      })),
      unresolvedBlockers: [],
    });
    assert.equal(go.decision, 'GO');
    assert.equal(go.criticalBlockers.length, 0);
  });

  it('exposes Batch 13 verification and release routes on MultiAgentRouter', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('POST /workforce/verification/gate'));
    assert.ok(routes.includes('POST /workforce/verification/regression-plan'));
    assert.ok(routes.includes('POST /workforce/build/investigate'));
    assert.ok(routes.includes('GET /workforce/build/regressions'));
    assert.ok(routes.includes('POST /workforce/release/evaluate'));
  });
});
