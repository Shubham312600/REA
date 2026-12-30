import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CORE_AGENT_IDS } from '../features/ai/multiAgent/types';
import { createInitialBuildStageRecords, type BuildJobRecord } from '../features/apkBuild/buildContracts';
import { AlertAggregator } from '../../server/multiAgent/alertAggregator';
import { BuildFailureInvestigator } from '../../server/multiAgent/buildFailureInvestigator';
import {
  buildWarRoomBuildReadModelSummary,
  ingestBuildEventIntoWarRoom,
  mapBuildFailureClassToAlertCategory,
  recommendCoreAgentForBuildEvent,
} from '../../server/multiAgent/warRoomBuildBridge';

const SAMPLE_SHA = 'a'.repeat(64);

function makeJob(overrides: Partial<BuildJobRecord> = {}): BuildJobRecord {
  const jobId = overrides.jobId ?? 'bld_wr_01';
  return {
    jobId,
    projectId: 'proj_demo',
    sourceApkSha256: SAMPLE_SHA,
    sourcePackageName: 'com.example.demo',
    mode: 'incremental',
    targetFormat: 'single_apk',
    revisionIds: ['res/values/strings.xml@r1'],
    signingProfile: null,
    executionTarget: 'OPTIONAL_HOST_WORKER',
    status: 'failed',
    currentStage: 'ASSEMBLE_SMALI',
    stages: createInitialBuildStageRecords(jobId).map((s) =>
      s.clientStage === 'ASSEMBLE_SMALI'
        ? { ...s, status: 'failed', errorCode: 'SMALI_SYNTAX', errorMessage: 'Invalid register range' }
        : s,
    ),
    artifacts: [],
    createdAtIso: '2026-12-30T00:00:00.000Z',
    updatedAtIso: '2026-12-30T00:00:00.000Z',
    cancelledByUser: false,
    verificationReport: null,
    outputMetadata: null,
    failureSummary: 'SMALI_SYNTAX: Invalid register range',
    ...overrides,
  };
}

describe('Batch 15 — Workforce War Room Build Bridge', () => {
  it('routes build events strictly to the existing 5 CORE_AGENT_IDS and maps categories cleanly', () => {
    assert.ok(CORE_AGENT_IDS.includes(recommendCoreAgentForBuildEvent('SIGN_APK', 'signing')));
    assert.equal(recommendCoreAgentForBuildEvent('SIGN_APK', 'signing'), 'reviewer');
    assert.equal(recommendCoreAgentForBuildEvent('ASSEMBLE_SMALI', 'smali_syntax'), 'developer');
    assert.equal(recommendCoreAgentForBuildEvent('COMPARE_AND_REPORT', 'test'), 'testing');
    assert.equal(recommendCoreAgentForBuildEvent('COMPILE_RESOURCES', 'dependency'), 'research');

    assert.equal(mapBuildFailureClassToAlertCategory('oom_dex'), 'worker_crash');
    assert.equal(mapBuildFailureClassToAlertCategory('dependency'), 'blocked_task');
    assert.equal(mapBuildFailureClassToAlertCategory('aapt2_link'), 'failed_build_or_test');
  });

  it('records deduplicated redacted alerts and Android compiler failure investigations in War Room', () => {
    const alerts = new AlertAggregator();
    const buildInvestigator = new BuildFailureInvestigator();
    const job = makeJob();

    const first = ingestBuildEventIntoWarRoom(
      {
        ownerId: 'owner_1',
        projectId: 'proj_demo',
        job,
        rawFailureLog:
          'SMALI_ASSEMBLY_FAILED: no viable alternative at input v99\nAuthorization: Bearer super_secret_token_123456',
        nowIso: '2026-12-30T00:01:00.000Z',
      },
      { alerts, buildInvestigator },
    );

    assert.equal(first.status, 'alert_recorded');
    assert.equal(first.deduplicated, false);
    assert.equal(first.redacted, true);
    assert.equal(first.preservesCoreAgentTopology, true);
    assert.equal(first.recommendedCoreAgentId, 'developer');
    assert.equal(first.investigation?.failureClass, 'smali_syntax');
    assert.ok(first.alert);
    assert.ok(!first.alert.message.includes('super_secret_token_123456'));

    const second = ingestBuildEventIntoWarRoom(
      {
        ownerId: 'owner_1',
        projectId: 'proj_demo',
        job,
        rawFailureLog: 'SMALI_ASSEMBLY_FAILED: no viable alternative at input v99',
        nowIso: '2026-12-30T00:02:00.000Z',
      },
      { alerts, buildInvestigator },
    );

    assert.equal(second.status, 'alert_recorded');
    assert.equal(second.deduplicated, true);
    assert.equal(second.alert?.occurrenceCount, 2);
  });

  it('keeps queued jobs quiet, rejects forbidden secret keys, and keeps releaseDecision NO-GO without external gates', () => {
    const alerts = new AlertAggregator();
    const buildInvestigator = new BuildFailureInvestigator();

    const queuedJob = makeJob({
      status: 'queued',
      currentStage: null,
      stages: createInitialBuildStageRecords('bld_q'),
      failureSummary: null,
    });
    const noAlert = ingestBuildEventIntoWarRoom(
      { ownerId: 'owner_1', projectId: 'proj_demo', job: queuedJob },
      { alerts, buildInvestigator },
    );
    assert.equal(noAlert.status, 'no_alert');
    assert.equal(noAlert.alert, null);

    const poisonedJob = {
      ...queuedJob,
      signingProfile: {
        profileId: 'bad',
        label: 'bad',
        kind: 'RELEASE' as const,
        certSha256: null,
        keyCustody: 'UNAVAILABLE' as const,
        storePassword: 'leak',
      },
    } as unknown as BuildJobRecord;

    assert.throws(() =>
      ingestBuildEventIntoWarRoom(
        { ownerId: 'owner_1', projectId: 'proj_demo', job: poisonedJob },
        { alerts, buildInvestigator },
      ),
    );

    const summary = buildWarRoomBuildReadModelSummary({
      job: queuedJob,
      openBuildAlerts: 0,
    });
    assert.equal(summary.totalStageCount, 10);
    assert.equal(summary.verifiedStageCount, 0);
    assert.equal(summary.releaseDecision, 'NO-GO');
    assert.equal(summary.externalGatesPending.length, 2);

    const readyReview = buildWarRoomBuildReadModelSummary({
      job: queuedJob,
      openBuildAlerts: 0,
      externalCiVerified: true,
      hardwareMatrixVerified: true,
    });
    assert.equal(readyReview.releaseDecision, 'READY_FOR_OWNER_REVIEW');
  });
});
