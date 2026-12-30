import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { CORE_AGENT_IDS } from '../features/ai/multiAgent/types';
import { createInitialBuildStageRecords, type BuildJobRecord } from '../features/apkBuild/buildContracts';
import { WarRoomApiClient } from '../features/ai/multiAgent/warRoomClient';
import { AlertAggregator } from '../../server/multiAgent/alertAggregator';
import { BlackboardService } from '../../server/multiAgent/blackboardService';
import { BuildFailureInvestigator } from '../../server/multiAgent/buildFailureInvestigator';
import { OutboxPublisher } from '../../server/multiAgent/outboxPublisher';
import { ingestBuildEventIntoWarRoom } from '../../server/multiAgent/warRoomBuildBridge';

const SAMPLE_SHA = 'b'.repeat(64);

function makeBuildJob(overrides: Partial<BuildJobRecord> = {}): BuildJobRecord {
  const jobId = overrides.jobId ?? 'bld_b2_01';
  return {
    jobId,
    projectId: 'proj_b2',
    sourceApkSha256: SAMPLE_SHA,
    sourcePackageName: 'com.example.batch2',
    mode: 'incremental',
    targetFormat: 'single_apk',
    revisionIds: ['smali/com/example/Main.smali@r2'],
    signingProfile: null,
    executionTarget: 'OPTIONAL_HOST_WORKER',
    status: 'failed',
    currentStage: 'ASSEMBLE_SMALI',
    stages: createInitialBuildStageRecords(jobId).map((s) =>
      s.clientStage === 'ASSEMBLE_SMALI'
        ? { ...s, status: 'failed', errorCode: 'SMALI_SYNTAX', errorMessage: 'bad register' }
        : s,
    ),
    artifacts: [],
    createdAtIso: '2026-12-30T01:00:00.000Z',
    updatedAtIso: '2026-12-30T01:00:00.000Z',
    cancelledByUser: false,
    verificationReport: null,
    outputMetadata: null,
    failureSummary: 'SMALI_SYNTAX: bad register',
    ...overrides,
  };
}

describe('APK Build Batch 2 Closure: Minimal Patch Proposals & Workforce V2 Bridge', () => {
  it('emits structured minimal patch proposals with review-required, no-auto-apply, and redacted fields', () => {
    const inv = new BuildFailureInvestigator();
    const report = inv.investigate({
      ownerId: 'owner_b2',
      command: 'rea-build --stage=ASSEMBLE_SMALI',
      environment: 'OPTIONAL_HOST_WORKER',
      rawLog:
        'smali/com/example/Main.smali: error: no viable alternative at input v99\nAuthorization: Bearer top_secret_xyz_987654',
      nowIso: '2026-12-30T01:01:00.000Z',
    });

    assert.equal(report.failureClass, 'smali_syntax');
    assert.equal(report.verified, false);
    assert.ok(report.proposedPatches.length >= 1);
    const patch = report.proposedPatches[0]!;
    assert.equal(patch.targetPath, 'smali/com/example/Main.smali');
    assert.equal(patch.failureClass, 'smali_syntax');
    assert.equal(patch.requiresReview, true);
    assert.equal(patch.autoApplyAllowed, false);
    assert.equal(patch.verified, false);
    assert.equal(patch.confidence, 'HIGH');
    assert.ok(patch.minimalChangeSteps.length >= 2);
    assert.ok(!JSON.stringify(patch).includes('top_secret_xyz_987654'));
  });

  it('posts redacted build facts to BlackboardService and idempotent events to OutboxPublisher while preserving 5 CORE_AGENT_IDS', () => {
    const alerts = new AlertAggregator();
    const buildInvestigator = new BuildFailureInvestigator();
    const blackboard = new BlackboardService();
    const outbox = new OutboxPublisher();
    const job = makeBuildJob();

    const first = ingestBuildEventIntoWarRoom(
      {
        ownerId: 'owner_b2',
        projectId: 'proj_b2',
        job,
        rawFailureLog:
          'D8: Error: Invoke-customs are only supported starting with Android O\napi_key=AIzaFakeSecretKey1234567890',
        nowIso: '2026-12-30T01:02:00.000Z',
      },
      { alerts, buildInvestigator, blackboard, outbox },
    );

    assert.equal(first.status, 'alert_recorded');
    assert.equal(first.preservesCoreAgentTopology, true);
    assert.ok(CORE_AGENT_IDS.includes(first.recommendedCoreAgentId));
    assert.equal(first.recommendedCoreAgentId, 'developer');
    assert.ok(first.proposedPatchesCount && first.proposedPatchesCount >= 1);
    assert.ok(first.blackboardEntryId);
    assert.ok(first.outboxEventId);
    assert.ok(first.outboxCursor);
    assert.equal(first.outboxDeduplicated, false);

    const bbEntries = blackboard.listEntries({ ownerId: 'owner_b2', projectId: 'proj_b2' });
    assert.equal(bbEntries.length, 1);
    assert.equal(bbEntries[0]!.entryType, 'defect_hypothesis');
    assert.equal(bbEntries[0]!.key, 'apk_build:proj_b2:ASSEMBLE_SMALI');
    assert.equal(bbEntries[0]!.authorWorkerId, 'developer');
    assert.ok(!JSON.stringify(bbEntries[0]!).includes('AIzaFakeSecretKey1234567890'));

    const replay = outbox.listAfterCursor({ ownerId: 'owner_b2', projectId: 'proj_b2', limit: 10 });
    assert.equal(replay.events.length, 1);
    assert.equal(replay.events[0]!.eventType, 'apk_build.failed');
    assert.ok(!JSON.stringify(replay.events[0]!).includes('AIzaFakeSecretKey1234567890'));

    // Re-ingesting the same job/stage/failureClass deduplicates the outbox event.
    const dup = ingestBuildEventIntoWarRoom(
      {
        ownerId: 'owner_b2',
        projectId: 'proj_b2',
        job,
        rawFailureLog: 'D8: Error: Invoke-customs are only supported starting with Android O',
        nowIso: '2026-12-30T01:03:00.000Z',
      },
      { alerts, buildInvestigator, blackboard, outbox },
    );
    assert.equal(dup.outboxDeduplicated, true);
    assert.equal(dup.outboxEventId, first.outboxEventId);

    // A verified succeeded job records test_evidence with CONFIRMED confidence.
    const okJob = makeBuildJob({
      jobId: 'bld_b2_ok',
      status: 'succeeded',
      currentStage: 'COMPARE_AND_REPORT',
      stages: createInitialBuildStageRecords('bld_b2_ok').map((s) => ({
        ...s,
        status: 'succeeded',
        verificationPassed: true,
      })),
      failureSummary: null,
    });
    const okRes = ingestBuildEventIntoWarRoom(
      {
        ownerId: 'owner_b2',
        projectId: 'proj_b2',
        job: okJob,
        verificationReport: {
          allChecksPassed: true,
          installableCandidate: true,
          signingIdentityChanged: false,
          summary: 'All 7 independent gates passed.',
          checks: [],
          verifiedAtIso: '2026-12-30T01:04:00.000Z',
        },
        nowIso: '2026-12-30T01:04:00.000Z',
      },
      { alerts, buildInvestigator, blackboard, outbox },
    );
    assert.equal(okRes.status, 'no_alert');
    const verifiedFact = blackboard
      .listEntries({ ownerId: 'owner_b2', projectId: 'proj_b2', entryType: 'test_evidence' })
      .find((e) => e.entryId === okRes.blackboardEntryId);
    assert.ok(verifiedFact);
    assert.equal(verifiedFact.confidence, 'CONFIRMED');
  });

  it('wires blackboard, outbox, and liveStream in router.ts and typed build methods on WarRoomApiClient', () => {
    const routerSrc = fs.readFileSync(path.resolve('server/multiAgent/router.ts'), 'utf8');
    assert.match(routerSrc, /blackboard:\s*orchestrator\.blackboard/);
    assert.match(routerSrc, /outbox:\s*orchestrator\.outbox/);
    assert.match(routerSrc, /orchestrator\.liveStream\.broadcast\(ev\)/);
    assert.match(routerSrc, /blackboardBuildFacts/);

    const client = new WarRoomApiClient();
    assert.equal(typeof client.investigateBuildFailure, 'function');
    assert.equal(typeof client.ingestBuildEvent, 'function');
    assert.equal(typeof client.getBuildSummary, 'function');
  });
});
