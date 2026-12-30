import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CORE_AGENT_IDS } from '../features/ai/multiAgent/types';
import {
  createInitialBuildStageRecords,
  type BuildJobRecord,
} from '../features/apkBuild/buildContracts';
import { AlertAggregator } from '../../server/multiAgent/alertAggregator';
import { BuildFailureInvestigator } from '../../server/multiAgent/buildFailureInvestigator';
import {
  HARD_MAX_REPAIR_LOOP_ATTEMPTS,
  evaluatePatchSafetyPolicy,
  runAutonomousBuildRepairLoop,
} from '../../server/multiAgent/warRoomBuildBridge';

function makeJob(overrides: Partial<BuildJobRecord> = {}): BuildJobRecord {
  const jobId = overrides.jobId ?? 'bld_b5_01';
  return {
    jobId,
    projectId: 'proj_b5',
    sourceApkSha256: 'a'.repeat(64),
    sourcePackageName: 'com.example.b5',
    mode: 'incremental',
    targetFormat: 'single_apk',
    revisionIds: ['rev_1'],
    signingProfile: null,
    executionTarget: 'OPTIONAL_HOST_WORKER',
    status: 'failed',
    currentStage: 'ASSEMBLE_SMALI',
    stages: createInitialBuildStageRecords(jobId).map((s) =>
      s.clientStage === 'ASSEMBLE_SMALI'
        ? { ...s, status: 'failed', errorCode: 'SMALI_SYNTAX', errorMessage: 'Invalid register' }
        : s,
    ),
    artifacts: [],
    createdAtIso: '2026-12-30T00:00:00.000Z',
    updatedAtIso: '2026-12-30T00:00:00.000Z',
    cancelledByUser: false,
    verificationReport: null,
    outputMetadata: null,
    failureSummary: 'SMALI_SYNTAX: Invalid register',
    ...overrides,
  };
}

describe('Batch 5 — Autonomous War Room Build-Failure Repair Loop', () => {
  it('converges to repaired_and_verified on attempt 2, records redacted remedy, and preserves 5 core agents', async () => {
    const alerts = new AlertAggregator();
    const buildInvestigator = new BuildFailureInvestigator();
    let patchCalls = 0;

    const result = await runAutonomousBuildRepairLoop(
      {
        ownerId: 'owner_b5',
        projectId: 'proj_b5',
        initialJob: makeJob({ jobId: 'bld_b5_fail1' }),
        initialFailureLog:
          'SMALI_ASSEMBLY_FAILED: no viable alternative at input v99 in smali/com/example/Main.smali\nAuthorization: Bearer top_secret_token_987654',
        maxAttempts: 3,
      },
      {
        alerts,
        buildInvestigator,
        applyPatch: async ({ attempt, proposal }) => {
          patchCalls += 1;
          return {
            ok: true,
            summary: `Attempt ${attempt}: adjusted register range in ${proposal.targetPath ?? 'overlay'} (password=hidden_pass_123)`,
            appliedPaths: proposal.targetPath ? [proposal.targetPath] : [],
          };
        },
        rebuildAndVerify: async ({ attempt }) => {
          if (attempt === 1) {
            return {
              job: makeJob({
                jobId: 'bld_b5_fail2',
                currentStage: 'COMPILE_RESOURCES',
                failureSummary: 'No resource found that matches @string/app_title',
                stages: createInitialBuildStageRecords('bld_b5_fail2').map((s) =>
                  s.clientStage === 'COMPILE_RESOURCES'
                    ? { ...s, status: 'failed', errorCode: 'MISSING_RES', errorMessage: 'Missing string' }
                    : s,
                ),
              }),
              rawFailureLog:
                'error: No resource found that matches @string/app_title in res/values/strings.xml',
            };
          }
          return {
            job: makeJob({
              jobId: 'bld_b5_pass',
              status: 'succeeded',
              currentStage: 'COMPARE_AND_REPORT',
              failureSummary: null,
              stages: createInitialBuildStageRecords('bld_b5_pass').map((s) => ({
                ...s,
                status: 'succeeded',
                verificationPassed: true,
              })),
            }),
            verificationReport: {
              allChecksPassed: true,
              installableCandidate: true,
              signingIdentityChanged: false,
              checks: [],
              summary: 'All 7 independent gates passed.',
              verifiedAtIso: '2026-12-30T00:05:00.000Z',
            },
          };
        },
      },
    );

    assert.equal(result.status, 'repaired_and_verified');
    assert.equal(result.attemptsExecuted, 2);
    assert.equal(patchCalls, 2);
    assert.equal(result.preservesCoreAgentTopology, true);
    assert.equal(result.redacted, true);
    assert.ok(result.recordedRemedy !== null);
    assert.ok(!result.recordedRemedy.remedySummary.includes('hidden_pass_123'));
    assert.ok(result.attempts.every((a) => CORE_AGENT_IDS.includes(a.recommendedCoreAgentId)));
    assert.equal(buildInvestigator.listRegressions('owner_b5').length, 1);
  });

  it('blocks autonomous patching on signing failures, META-INF signatures, keystores, and traversal paths', async () => {
    const signingDecision = evaluatePatchSafetyPolicy(
      {
        proposalId: 'p1',
        targetPath: 'META-INF/CERT.RSA',
        failureClass: 'signing',
        summary: 's',
        rationale: 'r',
        minimalChangeSteps: [],
        verificationCommand: 'apksigner',
        confidence: 'HIGH',
        requiresReview: true,
        autoApplyAllowed: false,
        verified: false,
      },
      makeJob({ currentStage: 'SIGN_APK' }),
    );
    assert.equal(signingDecision.allowed, false);
    assert.equal(signingDecision.requiresHumanApproval, true);

    const traversalDecision = evaluatePatchSafetyPolicy(
      {
        proposalId: 'p2',
        targetPath: '../outside/evil.smali',
        failureClass: 'smali_syntax',
        summary: 's',
        rationale: 'r',
        minimalChangeSteps: [],
        verificationCommand: 'smali',
        confidence: 'HIGH',
        requiresReview: true,
        autoApplyAllowed: false,
        verified: false,
      },
      makeJob(),
    );
    assert.equal(traversalDecision.allowed, false);

    const keystoreDecision = evaluatePatchSafetyPolicy(
      {
        proposalId: 'p3',
        targetPath: 'keys/release.jks',
        failureClass: 'configuration',
        summary: 's',
        rationale: 'r',
        minimalChangeSteps: [],
        verificationCommand: 'build',
        confidence: 'HIGH',
        requiresReview: true,
        autoApplyAllowed: false,
        verified: false,
      },
      makeJob(),
    );
    assert.equal(keystoreDecision.allowed, false);

    let applied = false;
    const loopRes = await runAutonomousBuildRepairLoop(
      {
        ownerId: 'owner_b5',
        projectId: 'proj_b5',
        initialJob: makeJob({ currentStage: 'SIGN_APK' }),
        initialFailureLog: 'apksigner keystore verification failed: signature mismatch',
      },
      {
        alerts: new AlertAggregator(),
        buildInvestigator: new BuildFailureInvestigator(),
        applyPatch: async () => {
          applied = true;
          return { ok: true, summary: 'should never run' };
        },
        rebuildAndVerify: async () => {
          throw new Error('should never run');
        },
      },
    );
    assert.equal(loopRes.status, 'requires_human_approval');
    assert.equal(applied, false);
  });

  it('halts early on repeated identical fingerprint and caps maxAttempts strictly', async () => {
    const stalled = await runAutonomousBuildRepairLoop(
      {
        ownerId: 'owner_b5',
        projectId: 'proj_b5',
        initialJob: makeJob(),
        initialFailureLog: 'SMALI_ASSEMBLY_FAILED: mismatched input v15 in smali/A.smali',
        maxAttempts: 5,
      },
      {
        alerts: new AlertAggregator(),
        buildInvestigator: new BuildFailureInvestigator(),
        applyPatch: async () => ({ ok: true, summary: 'no-op patch' }),
        rebuildAndVerify: async ({ attempt }) => ({
          job: makeJob({ jobId: `bld_stall_${attempt}` }),
          rawFailureLog: 'SMALI_ASSEMBLY_FAILED: mismatched input v15 in smali/A.smali',
        }),
      },
    );
    assert.equal(stalled.status, 'stalled_same_fingerprint');
    assert.equal(stalled.attemptsExecuted, 2);
    assert.equal(stalled.recordedRemedy, null);

    const capped = await runAutonomousBuildRepairLoop(
      {
        ownerId: 'owner_b5',
        projectId: 'proj_b5',
        initialJob: makeJob(),
        initialFailureLog: 'mismatched input v1 in smali/A.smali',
        maxAttempts: 99,
      },
      {
        alerts: new AlertAggregator(),
        buildInvestigator: new BuildFailureInvestigator(),
        applyPatch: async () => ({ ok: true, summary: 'patch attempt' }),
        rebuildAndVerify: async ({ attempt }) => ({
          job: makeJob({ jobId: `bld_cap_${attempt}` }),
          rawFailureLog: `mismatched input v${attempt + 1} in smali/F${attempt}.smali`,
        }),
      },
    );
    assert.equal(capped.status, 'max_attempts_reached');
    assert.equal(capped.maxAttempts, HARD_MAX_REPAIR_LOOP_ATTEMPTS);
    assert.equal(capped.attemptsExecuted, HARD_MAX_REPAIR_LOOP_ATTEMPTS);
  });

  it('respects AbortSignal cancellation cleanly without recording a remedy', async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await runAutonomousBuildRepairLoop(
      {
        ownerId: 'owner_b5',
        projectId: 'proj_b5',
        initialJob: makeJob(),
        initialFailureLog: 'SMALI_ASSEMBLY_FAILED: bad syntax',
        signal: controller.signal,
      },
      {
        alerts: new AlertAggregator(),
        buildInvestigator: new BuildFailureInvestigator(),
        applyPatch: async () => {
          throw new Error('must not execute after abort');
        },
        rebuildAndVerify: async () => {
          throw new Error('must not execute after abort');
        },
      },
    );
    assert.equal(res.status, 'cancelled');
    assert.equal(res.attemptsExecuted, 0);
    assert.equal(res.recordedRemedy, null);
  });
});
