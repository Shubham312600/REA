import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createBuildStageCheckpoint,
  evaluateBuildScheduleDecision,
  planBuildCrashRecovery,
  type BuildStageCheckpoint,
} from '../features/apkBuild/buildRecoveryScheduler';
import {
  buildCheckpointQuarantinePath,
  createBuildQuarantineEntry,
} from '../features/workspace/workspaceJournal';

const SNAP_SHA = 'a'.repeat(64);
const INPUT_SHA = 'b'.repeat(64);
const OUT_SHA_1 = '1'.repeat(64);
const OUT_SHA_2 = '2'.repeat(64);
const OUT_SHA_BAD = '9'.repeat(64);

function makeCheckpoint(
  stage: BuildStageCheckpoint['stage'],
  outputSha: string,
  byteSize = 128,
  overrides: Partial<BuildStageCheckpoint> = {},
): BuildStageCheckpoint {
  return createBuildStageCheckpoint({
    jobId: 'job_rec_1',
    projectId: 'proj_alpha',
    snapshotId: 'snap_001',
    stage,
    snapshotDigestSha256: SNAP_SHA,
    inputDigestSha256: INPUT_SHA,
    outputDigestSha256: outputSha,
    toolchainId: 'rea-builder',
    toolchainVersion: '1.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    outputRelativePath: `projects/proj_alpha/builds/snap_001/out/${stage.toLowerCase()}.bin`,
    outputByteSize: byteSize,
    verificationPassed: true,
    createdAtIso: '2026-12-30T01:00:00.000Z',
    ...overrides,
  });
}

test('planBuildCrashRecovery resumes strictly on matching hashes and stops at SIGN_APK', () => {
  const checkpoints = [
    makeCheckpoint('VALIDATE_PROJECT', OUT_SHA_1),
    makeCheckpoint('VALIDATE_EDITS', OUT_SHA_1),
    makeCheckpoint('RECONSTRUCT_STAGING', OUT_SHA_1),
    makeCheckpoint('COMPILE_RESOURCES', OUT_SHA_1),
    makeCheckpoint('ASSEMBLE_SMALI', OUT_SHA_1),
    makeCheckpoint('PACKAGE_APK', OUT_SHA_1),
    makeCheckpoint('ALIGN_APK', OUT_SHA_2),
    makeCheckpoint('SIGN_APK', OUT_SHA_2), // non-resumable!
  ];

  const plan = planBuildCrashRecovery({
    expected: {
      jobId: 'job_rec_1',
      projectId: 'proj_alpha',
      snapshotId: 'snap_001',
      snapshotDigestSha256: SNAP_SHA,
      toolchainId: 'rea-builder',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      mode: 'incremental',
    },
    checkpoints,
    probeFile: (relPath) => ({
      exists: true,
      sizeBytes: 128,
      sha256: relPath.includes('align_apk') || relPath.includes('sign_apk') ? OUT_SHA_2 : OUT_SHA_1,
    }),
  });

  assert.equal(plan.canResumePartially, true);
  assert.equal(plan.resumeFromStage, 'SIGN_APK');
  assert.deepEqual(plan.resumableStages, [
    'VALIDATE_PROJECT',
    'VALIDATE_EDITS',
    'RECONSTRUCT_STAGING',
    'COMPILE_RESOURCES',
    'ASSEMBLE_SMALI',
    'PACKAGE_APK',
    'ALIGN_APK',
  ]);
  assert.deepEqual(plan.stagesToRerun, ['SIGN_APK', 'VERIFY_OUTPUT', 'COMPARE_AND_REPORT']);
  assert.equal(plan.quarantineEntries.length, 0);
});

test('planBuildCrashRecovery rejects stale toolchains and quarantines corrupted intermediates', () => {
  const checkpoints = [
    makeCheckpoint('VALIDATE_PROJECT', OUT_SHA_1),
    makeCheckpoint('VALIDATE_EDITS', OUT_SHA_1),
    makeCheckpoint('RECONSTRUCT_STAGING', OUT_SHA_1),
  ];

  // Toolchain drift -> INVALIDATE_STALE from VALIDATE_PROJECT onward
  const stalePlan = planBuildCrashRecovery({
    expected: {
      jobId: 'job_rec_1',
      projectId: 'proj_alpha',
      snapshotId: 'snap_001',
      snapshotDigestSha256: SNAP_SHA,
      toolchainId: 'rea-builder',
      toolchainVersion: '2.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      mode: 'incremental',
    },
    checkpoints,
    probeFile: () => ({ exists: true, sizeBytes: 128, sha256: OUT_SHA_1 }),
  });
  assert.equal(stalePlan.canResumePartially, false);
  assert.equal(stalePlan.actions[0].decision, 'INVALIDATE_STALE');
  assert.equal(stalePlan.resumeFromStage, 'VALIDATE_PROJECT');

  // Corrupt output on VALIDATE_EDITS -> QUARANTINE_AND_RERUN + downstream rerun
  const corruptPlan = planBuildCrashRecovery({
    expected: {
      jobId: 'job_rec_1',
      projectId: 'proj_alpha',
      snapshotId: 'snap_001',
      snapshotDigestSha256: SNAP_SHA,
      toolchainId: 'rea-builder',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      mode: 'incremental',
    },
    checkpoints,
    probeFile: (relPath) => ({
      exists: true,
      sizeBytes: 128,
      sha256: relPath.includes('validate_edits') ? OUT_SHA_BAD : OUT_SHA_1,
    }),
  });
  assert.deepEqual(corruptPlan.resumableStages, ['VALIDATE_PROJECT']);
  assert.equal(corruptPlan.resumeFromStage, 'VALIDATE_EDITS');
  assert.equal(corruptPlan.actions[1].decision, 'QUARANTINE_AND_RERUN');
  assert.equal(corruptPlan.quarantineEntries.length, 1);
  assert.ok(
    corruptPlan.quarantineEntries[0].quarantineRelativePath.startsWith(
      'projects/proj_alpha/quarantine/',
    ),
  );
  assert.equal(corruptPlan.actions[2].invalidatedByStage, 'VALIDATE_EDITS');
});

test('checkpoint and quarantine guards reject secrets, traversal, and immutable source artifacts', () => {
  assert.throws(() =>
    createBuildStageCheckpoint({
      jobId: 'job_bad',
      projectId: 'proj_alpha',
      snapshotId: 'snap_001',
      stage: 'PACKAGE_APK',
      snapshotDigestSha256: SNAP_SHA,
      inputDigestSha256: INPUT_SHA,
      outputDigestSha256: OUT_SHA_1,
      toolchainId: 'zip',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      outputRelativePath: 'projects/proj_alpha/artifacts/base.apk',
      outputByteSize: 100,
      verificationPassed: true,
    }),
  );

  assert.throws(() =>
    createBuildQuarantineEntry({
      id: 'q_bad',
      projectId: 'proj_alpha',
      snapshotId: 'snap_001',
      originalRelativePath: 'projects/proj_alpha/artifacts/original.apk',
      reasonCode: 'HASH_MISMATCH',
      safeMessage: 'nope',
      sizeBytes: 10,
    }),
  );

  assert.equal(
    buildCheckpointQuarantinePath('proj_alpha', 'snap_001', 'bad../file.bin'),
    'projects/proj_alpha/quarantine/snap_001_bad._file.bin',
  );
});

test('evaluateBuildScheduleDecision protects mobile RAM, storage, battery, and thermals', () => {
  const req = {
    jobId: 'job_sched',
    estimatedRamMb: 512,
    requiredStorageBytes: 500 * 1024 * 1024,
    mode: 'incremental' as const,
  };

  const healthy = evaluateBuildScheduleDecision(
    { availableRamMb: 2048, availableStorageBytes: 4 * 1024 * 1024 * 1024, thermalState: 'NOMINAL' },
    req,
  );
  assert.equal(healthy.decision, 'RUN_NOW');
  assert.equal(healthy.maxConcurrentStages, 2);
  assert.equal(healthy.safeToDeleteUserFiles, false);

  const lowStorage = evaluateBuildScheduleDecision(
    { availableRamMb: 2048, availableStorageBytes: 100 * 1024 * 1024, thermalState: 'NOMINAL' },
    req,
  );
  assert.equal(lowStorage.decision, 'BLOCK_INSUFFICIENT_RESOURCES');
  assert.equal(lowStorage.safeToDeleteUserFiles, false);

  const criticalThermal = evaluateBuildScheduleDecision(
    { availableRamMb: 2048, availableStorageBytes: 4 * 1024 * 1024 * 1024, thermalState: 'CRITICAL' },
    req,
  );
  assert.equal(criticalThermal.decision, 'DEFER');

  const tightRamAndBattery = evaluateBuildScheduleDecision(
    {
      availableRamMb: 600,
      availableStorageBytes: 4 * 1024 * 1024 * 1024,
      batteryPercent: 10,
      isCharging: false,
      thermalState: 'SEVERE',
    },
    req,
  );
  assert.equal(tightRamAndBattery.decision, 'THROTTLE_SINGLE_THREAD');
  assert.equal(tightRamAndBattery.maxConcurrentStages, 1);

  const serialized = evaluateBuildScheduleDecision(
    {
      availableRamMb: 2048,
      availableStorageBytes: 4 * 1024 * 1024 * 1024,
      thermalState: 'NOMINAL',
      activeBuildCount: 1,
    },
    req,
  );
  assert.equal(serialized.decision, 'DEFER');
});
