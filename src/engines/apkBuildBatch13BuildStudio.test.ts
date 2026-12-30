import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  REBUILD_PIPELINE_STAGES,
  TOOLCHAIN_TOOL_IDS,
  findForbiddenSecretKeys,
  validateBuildJobRecord,
} from '../features/apkBuild/buildContracts';
import { FULL_APK_BUILD_REQUIRED_TOOLS } from '../features/apkBuild/toolchainCapabilities';
import {
  SIGNING_NON_RECOVERABLE_NOTICE,
  applyBuildStudioAction,
  buildStudioStageRows,
  createBuildStudioLogEntry,
  createDefaultSigningProfiles,
  createInitialBuildStudioJob,
  evaluateBuildStudioAssessment,
  formatBuildManifestExport,
  formatByteCompact,
  sanitizeBuildLogMessage,
  type BuildStudioProjectContext,
} from '../features/apkBuild/buildStudioController';

const SAMPLE_SHA = 'a'.repeat(64);
const SAMPLE_PROJECT: BuildStudioProjectContext = {
  projectId: 'proj_demo',
  projectName: 'Demo Inspector App',
  packageName: 'com.example.demo',
  sourceApkSha256: SAMPLE_SHA,
  apkBytes: 24 * 1024 * 1024,
  dexCount: 3,
  editCount: 2,
  isSplitSet: false,
  targetSdkVersion: 35,
  revisionIds: ['res/values/strings.xml@r1', 'classes.dex@r2'],
};

describe('Batch 13 — Build Studio UI & Controller', () => {
  it('renders all 10 canonical stages in order with non-resumable SIGN_APK and zero secrets', () => {
    const profiles = createDefaultSigningProfiles(false);
    assert.ok(profiles.length >= 2);
    assert.deepEqual(findForbiddenSecretKeys(profiles), []);
    for (const p of profiles) {
      assert.equal(p.keyCustody, 'UNAVAILABLE');
      assert.equal(p.certSha256, null);
    }

    const job = createInitialBuildStudioJob({
      jobId: 'bld_test_01',
      project: SAMPLE_PROJECT,
      mode: 'incremental',
      targetFormat: 'single_apk',
      signingProfile: profiles[0],
      nowIso: '2026-12-30T00:00:00.000Z',
    });

    const validation = validateBuildJobRecord(job);
    assert.equal(validation.ok, true, validation.errors.join('; '));
    assert.deepEqual(findForbiddenSecretKeys(job), []);

    const rows = buildStudioStageRows(job.stages);
    assert.equal(rows.length, REBUILD_PIPELINE_STAGES.length);
    assert.deepEqual(
      rows.map((r) => r.clientStage),
      [...REBUILD_PIPELINE_STAGES],
    );
    assert.deepEqual(
      rows.map((r) => r.order),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );

    const signRow = rows.find((r) => r.clientStage === 'SIGN_APK');
    assert.ok(signRow);
    assert.equal(signRow.resumable, false);
    assert.deepEqual(signRow.hostStages, ['SIGN_APK']);
  });

  it('reports honest UNSUPPORTED_PLATFORM blocking on web sandbox and never fakes completion', () => {
    const assessment = evaluateBuildStudioAssessment({
      platform: 'web',
      sdkInt: null,
      release: null,
      availableStorageBytes: null,
      estimatedRamMb: null,
      mode: 'incremental',
      project: SAMPLE_PROJECT,
      jobId: 'bld_web_01',
      nowIso: '2026-12-30T00:00:00.000Z',
    });

    assert.equal(assessment.feasibility.outcome, 'BLOCKED');
    assert.equal(assessment.registry.canExecuteFullLocalBuild, false);
    assert.equal(assessment.registry.canExecuteHostWorkerBuild, false);
    assert.equal(assessment.verifiedRequiredToolCount, 0);
    assert.equal(assessment.schedule.safeToDeleteUserFiles, false);
    assert.equal(assessment.schedule.decision, 'DEFER');
    assert.ok(assessment.schedule.reasons.join(' ').includes('unavailable'));
    assert.ok(!assessment.schedule.reasons.join(' ').includes('0 MB available'));
    assert.equal(assessment.requirements.requires16KbAlignment, true);

    for (const toolId of TOOLCHAIN_TOOL_IDS) {
      assert.equal(assessment.registry.tools[toolId].status, 'UNSUPPORTED_PLATFORM');
    }

    const initialJob = createInitialBuildStudioJob({
      jobId: 'bld_web_01',
      project: SAMPLE_PROJECT,
      mode: 'incremental',
      targetFormat: 'single_apk',
      signingProfile: createDefaultSigningProfiles(false)[0],
    });

    const runRes = applyBuildStudioAction({
      action: 'run',
      job: initialJob,
      assessment,
      hasProject: true,
      nextSeq: 1,
      nowIso: '2026-12-30T00:00:01.000Z',
    });

    assert.equal(runRes.job.status, 'failed');
    assert.equal(runRes.job.currentStage, 'RECONSTRUCT_STAGING');
    const stagingStage = runRes.job.stages.find((s) => s.clientStage === 'RECONSTRUCT_STAGING');
    assert.equal(stagingStage?.status, 'failed');
    assert.equal(stagingStage?.errorCode, 'UNSUPPORTED_PLATFORM');

    const signStage = runRes.job.stages.find((s) => s.clientStage === 'SIGN_APK');
    assert.equal(signStage?.status, 'skipped');
    assert.equal(signStage?.verificationPassed, false);

    const exported = formatBuildManifestExport({
      manifest: null,
      job: runRes.job,
      registry: assessment.registry,
      exportedAtIso: '2026-12-30T00:00:02.000Z',
    });
    assert.equal(exported.ok, true);
    if (exported.ok) {
      assert.ok(exported.json.includes(SIGNING_NON_RECOVERABLE_NOTICE));
      const parsed = JSON.parse(exported.json);
      assert.deepEqual(findForbiddenSecretKeys(parsed), []);
    }
  });

  it('handles unlinked run, cancel, retry, and verified host-worker queueing truthfully', () => {
    const webAssessment = evaluateBuildStudioAssessment({
      platform: 'web',
      sdkInt: null,
      release: null,
      availableStorageBytes: null,
      estimatedRamMb: null,
      mode: 'clean',
      project: null,
      jobId: 'bld_empty',
    });
    const emptyJob = createInitialBuildStudioJob({
      jobId: 'bld_empty',
      project: null,
      mode: 'clean',
      targetFormat: 'single_apk',
      signingProfile: createDefaultSigningProfiles(false)[0],
    });
    const blockedNoProj = applyBuildStudioAction({
      action: 'run',
      job: emptyJob,
      assessment: webAssessment,
      hasProject: false,
      nextSeq: 1,
    });
    assert.equal(blockedNoProj.job.status, 'failed');
    assert.equal(
      blockedNoProj.job.stages.find((s) => s.clientStage === 'VALIDATE_PROJECT')?.errorCode,
      'NO_PROJECT_SELECTED',
    );

    const hostAssessment = evaluateBuildStudioAssessment({
      platform: 'linux_host',
      sdkInt: 35,
      release: '15',
      availableStorageBytes: 20 * 1024 * 1024 * 1024,
      estimatedRamMb: 8192,
      thermalState: 'NOMINAL',
      observedToolProbes: FULL_APK_BUILD_REQUIRED_TOOLS.map((toolId) => ({
        toolId,
        detected: true,
        verified: true,
        version: '35.0.0',
        executionTarget: 'OPTIONAL_HOST_WORKER' as const,
        evidenceType: 'OBSERVED_HOST' as const,
      })),
      mode: 'incremental',
      project: SAMPLE_PROJECT,
      jobId: 'bld_host_01',
    });
    assert.equal(hostAssessment.feasibility.outcome, 'REQUIRES_HOST_WORKER');

    const queuedJob = createInitialBuildStudioJob({
      jobId: 'bld_host_01',
      project: SAMPLE_PROJECT,
      mode: 'incremental',
      targetFormat: 'single_apk',
      signingProfile: createDefaultSigningProfiles(true)[0],
      executionTarget: 'OPTIONAL_HOST_WORKER',
    });

    const prepared = applyBuildStudioAction({
      action: 'run',
      job: queuedJob,
      assessment: hostAssessment,
      hasProject: true,
      nextSeq: 1,
    });
    assert.equal(prepared.job.status, 'preparing');
    assert.equal(
      prepared.job.stages.find((s) => s.clientStage === 'VALIDATE_PROJECT')?.status,
      'preparing',
    );

    const cancelled = applyBuildStudioAction({
      action: 'cancel',
      job: prepared.job,
      assessment: hostAssessment,
      hasProject: true,
      nextSeq: 2,
    });
    assert.equal(cancelled.job.status, 'cancelled');
    assert.equal(cancelled.job.cancelledByUser, true);
    assert.equal(
      cancelled.job.stages.find((s) => s.clientStage === 'VALIDATE_PROJECT')?.status,
      'cancelled',
    );

    const retried = applyBuildStudioAction({
      action: 'retry',
      job: cancelled.job,
      assessment: hostAssessment,
      hasProject: true,
      nextSeq: 3,
    });
    assert.equal(retried.job.status, 'queued');
    assert.equal(retried.job.cancelledByUser, false);
    assert.ok(retried.job.stages.every((s) => s.status === 'queued'));
  });

  it('redacts tokens, passwords, keystore flags, and PEM blocks from build logs', () => {
    const raw =
      'apksigner --ks-pass pass:TopSecret123 --key-pass pass:KeySecret456 Authorization: Bearer abcdefghij123456 password=hunter2 -----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----';
    const sanitized = sanitizeBuildLogMessage(raw);
    assert.ok(sanitized.redactionCount >= 4);
    assert.ok(!sanitized.message.includes('TopSecret123'));
    assert.ok(!sanitized.message.includes('KeySecret456'));
    assert.ok(!sanitized.message.includes('abcdefghij123456'));
    assert.ok(!sanitized.message.includes('hunter2'));
    assert.ok(!sanitized.message.includes('MIIE...'));

    const entry = createBuildStudioLogEntry({
      seq: 7,
      level: 'E',
      stage: 'SIGN_APK',
      message: raw,
    });
    assert.equal(entry.seq, 7);
    assert.ok(entry.redactionCount >= 4);
    assert.equal(formatByteCompact(0), '0 B');
    assert.equal(formatByteCompact(1536), '1.50 KB');
  });

  it('BuildStudioPanel source enforces zero fake progress timers, zero secret inputs, and clean UI rules', () => {
    const panelPath = resolve(process.cwd(), 'src/components/apkBuild/BuildStudioPanel.tsx');
    const source = readFileSync(panelPath, 'utf8');

    assert.ok(!source.includes('setInterval('), 'Must not use setInterval fake progress timers');
    assert.ok(!source.includes('Math.random('), 'Must not fabricate random progress or metrics');
    assert.ok(!/\bstorePassword\b|\bkeyPassword\b|\bprivateKey\b|\btype="password"/i.test(source), 'Must not store or prompt for signing secrets');
    assert.ok(!source.includes('border-l-4'), 'Must not use border-l-4 accent bars');
    assert.ok(!source.includes('rea-pulse-dot'), 'Must not use decorative pulsing dots');
    assert.ok(source.includes('SIGNING_NON_RECOVERABLE_NOTICE'), 'Must render signing non-recoverability disclosure');
    assert.ok(source.includes('Auto-delete user files: disabled'), 'Must disclose safeToDeleteUserFiles: false');
  });
});
