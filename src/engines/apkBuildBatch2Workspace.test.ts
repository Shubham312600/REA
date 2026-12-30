import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { WorkingCopyRevision } from '../core/models';
import {
  buildSnapshotLayout,
  createImmutableBuildSnapshot,
  createSnapshotJournalEntry,
  planSnapshotCleanup,
  validateBuildStagingEntryPath,
  verifySnapshotIntegrity,
} from '../features/apkBuild/buildSnapshotManager';
import { createBuildStageJournalEntry } from '../features/workspace/workspaceJournal';

const SHA_SRC = '1'.repeat(64);
const SHA_ORIG = '2'.repeat(64);
const SHA_REV1 = '3'.repeat(64);
const SHA_REV2 = '4'.repeat(64);

function makeRevision(overrides: Partial<WorkingCopyRevision> = {}): WorkingCopyRevision {
  return {
    revisionId: 'rev_1',
    projectId: 'proj_alpha',
    artifactId: 'art_smali_1',
    artifactPath: 'smali/com/example/MainActivity.smali',
    format: 'SMALI',
    workingRevisionNumber: 1,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'EDIT',
    timestampEpochMs: 1000,
    originalSha256: SHA_ORIG,
    contentSha256: SHA_REV1,
    byteSize: 128,
    content: '.class public Lcom/example/MainActivity;',
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'initial edit',
    ...overrides,
  };
}

describe('APK Build Batch 2: Isolated Snapshot Layout & Path Safety', () => {
  it('computes canonical isolated build snapshot layout under projects/<id>/builds/<snap>', () => {
    const res = buildSnapshotLayout('proj_alpha', 'snap_001');
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.data.rootRelativePath, 'projects/proj_alpha/builds/snap_001');
    assert.equal(res.data.stagingRelativePath, 'projects/proj_alpha/builds/snap_001/staging');
    assert.equal(res.data.outputRelativePath, 'projects/proj_alpha/builds/snap_001/out');
    assert.equal(res.data.checkpointsRelativePath, 'projects/proj_alpha/builds/snap_001/checkpoints');
    assert.equal(res.data.reportsRelativePath, 'projects/proj_alpha/builds/snap_001/reports');
    assert.equal(res.data.tempRelativePath, 'projects/proj_alpha/builds/snap_001/tmp');

    assert.equal(buildSnapshotLayout('../evil', 'snap_001').ok, false);
    assert.equal(buildSnapshotLayout('proj_alpha', 'snap/bad').ok, false);
  });

  it('rejects traversal, symlinks, drive letters, backslashes, control chars, and original artifacts writes', () => {
    const badPaths = [
      '../secret.txt',
      'smali/../../escape.smali',
      '/etc/passwd',
      'C:\\Windows\\system32\\cmd.exe',
      'smali\\MainActivity.smali',
      'smali/bad\u0000name.smali',
      'projects/proj_alpha/artifacts/base.apk',
    ];
    for (const p of badPaths) {
      const check = validateBuildStagingEntryPath('proj_alpha', 'snap_001', p);
      assert.equal(check.ok, false, `Expected path to be rejected: ${p}`);
    }

    const symlinkCheck = validateBuildStagingEntryPath(
      'proj_alpha',
      'snap_001',
      'smali/com/example/Link.smali',
      { isSymlink: true },
    );
    assert.equal(symlinkCheck.ok, false);
    if (!symlinkCheck.ok) {
      assert.equal(symlinkCheck.code, 'PATH_TRAVERSAL_REJECTED');
    }

    const goodCheck = validateBuildStagingEntryPath(
      'proj_alpha',
      'snap_001',
      'smali/com/example/MainActivity.smali',
    );
    assert.equal(goodCheck.ok, true);
    if (goodCheck.ok) {
      assert.equal(
        goodCheck.data,
        'projects/proj_alpha/builds/snap_001/staging/smali/com/example/MainActivity.smali',
      );
    }
  });
});

describe('APK Build Batch 2: Immutable Snapshot Materialization, Verification & Cleanup', () => {
  it('deduplicates revisions to latest per path and produces deterministic SHA-256 digests', async () => {
    const rev1 = makeRevision({ revisionId: 'rev_1', workingRevisionNumber: 1, contentSha256: SHA_REV1 });
    const rev2 = makeRevision({
      revisionId: 'rev_2',
      workingRevisionNumber: 2,
      contentSha256: SHA_REV2,
      byteSize: 256,
      timestampEpochMs: 2000,
    });

    const snapA = await createImmutableBuildSnapshot({
      snapshotId: 'snap_001',
      projectId: 'proj_alpha',
      mode: 'clean',
      targetFormat: 'single_apk',
      sourceApkSha256: SHA_SRC,
      sourceRelativePath: 'projects/proj_alpha/artifacts/src_app.apk',
      revisions: [rev1, rev2],
      nowIso: '2026-12-30T00:00:00.000Z',
    });
    const snapB = await createImmutableBuildSnapshot({
      snapshotId: 'snap_001',
      projectId: 'proj_alpha',
      mode: 'clean',
      targetFormat: 'single_apk',
      sourceApkSha256: SHA_SRC,
      sourceRelativePath: 'projects/proj_alpha/artifacts/src_app.apk',
      revisions: [rev2, rev1],
      nowIso: '2026-12-30T00:00:00.000Z',
    });

    assert.equal(snapA.ok, true);
    assert.equal(snapB.ok, true);
    if (!snapA.ok || !snapB.ok) return;

    assert.equal(snapA.data.overlays.length, 1);
    assert.equal(snapA.data.overlays[0].revisionId, 'rev_2');
    assert.equal(snapA.data.estimatedOverlayBytes, 256);
    assert.equal(snapA.data.snapshotDigestSha256, snapB.data.snapshotDigestSha256);

    const verified = await verifySnapshotIntegrity(snapA.data, SHA_SRC, {
      [snapA.data.overlays[0].stagingRelativePath]: SHA_REV2,
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.sourceUnchanged, true);
    assert.equal(verified.digestMatched, true);

    const drifted = await verifySnapshotIntegrity(snapA.data, 'f'.repeat(64), {
      [snapA.data.overlays[0].stagingRelativePath]: SHA_REV2,
    });
    assert.equal(drifted.ok, false);
    assert.equal(drifted.sourceUnchanged, false);

    const tamperedOverlay = await verifySnapshotIntegrity(snapA.data, SHA_SRC, {
      [snapA.data.overlays[0].stagingRelativePath]: SHA_REV1,
    });
    assert.equal(tamperedOverlay.ok, false);
    assert.equal(tamperedOverlay.mismatchedOverlayPaths.length, 1);
  });

  it('rejects cross-project revisions and non-artifacts source paths', async () => {
    const wrongProj = await createImmutableBuildSnapshot({
      snapshotId: 'snap_002',
      projectId: 'proj_alpha',
      mode: 'clean',
      targetFormat: 'single_apk',
      sourceApkSha256: SHA_SRC,
      sourceRelativePath: 'projects/proj_alpha/artifacts/src_app.apk',
      revisions: [makeRevision({ projectId: 'proj_other' })],
    });
    assert.equal(wrongProj.ok, false);
    if (!wrongProj.ok) assert.equal(wrongProj.code, 'PROJECT_MISMATCH');

    const badSource = await createImmutableBuildSnapshot({
      snapshotId: 'snap_002',
      projectId: 'proj_alpha',
      mode: 'clean',
      targetFormat: 'single_apk',
      sourceApkSha256: SHA_SRC,
      sourceRelativePath: 'projects/proj_alpha/builds/other/staging/fake.apk',
      revisions: [],
    });
    assert.equal(badSource.ok, false);
    if (!badSource.ok) assert.equal(badSource.code, 'IMMUTABLE_SOURCE_VIOLATION');
  });

  it('plans safe snapshot cleanup without touching active snapshots or original artifacts', async () => {
    const mk = async (id: string, iso: string, state: 'COMPLETED' | 'IN_USE' = 'COMPLETED') => {
      const r = await createImmutableBuildSnapshot({
        snapshotId: id,
        projectId: 'proj_alpha',
        mode: 'incremental',
        targetFormat: 'single_apk',
        sourceApkSha256: SHA_SRC,
        sourceRelativePath: 'projects/proj_alpha/artifacts/src_app.apk',
        revisions: [],
        nowIso: iso,
      });
      assert.equal(r.ok, true);
      if (!r.ok) throw new Error('unexpected');
      return { ...r.data, state };
    };

    const s1 = await mk('snap_old_active', '2026-12-01T00:00:00.000Z', 'IN_USE');
    const s2 = await mk('snap_old_done', '2026-12-02T00:00:00.000Z', 'COMPLETED');
    const s3 = await mk('snap_recent_1', '2026-12-10T00:00:00.000Z', 'COMPLETED');
    const s4 = await mk('snap_recent_2', '2026-12-20T00:00:00.000Z', 'COMPLETED');

    const plan = planSnapshotCleanup([s1, s2, s3, s4], {
      projectId: 'proj_alpha',
      keepLatestCount: 2,
    });
    assert.deepEqual(plan.deleteSnapshotIds, ['snap_old_done']);
    assert.deepEqual(plan.deleteRelativePaths, ['projects/proj_alpha/builds/snap_old_done']);
    assert.ok(plan.keepSnapshotIds.includes('snap_old_active'));
    assert.ok(plan.keepSnapshotIds.includes('snap_recent_1'));
    assert.ok(plan.keepSnapshotIds.includes('snap_recent_2'));
  });

  it('emits validated BUILD_STAGE_* and BUILD_SNAPSHOT_* journal entries', async () => {
    const snap = await createImmutableBuildSnapshot({
      snapshotId: 'snap_j1',
      projectId: 'proj_alpha',
      mode: 'clean',
      targetFormat: 'single_apk',
      sourceApkSha256: SHA_SRC,
      sourceRelativePath: 'projects/proj_alpha/artifacts/src_app.apk',
      revisions: [],
      nowIso: '2026-12-30T00:00:00.000Z',
    });
    assert.equal(snap.ok, true);
    if (!snap.ok) return;

    const entry = createSnapshotJournalEntry(snap.data, 'VERIFIED', '2026-12-30T00:00:00.000Z');
    assert.equal(entry.operationType, 'BUILD_SNAPSHOT_CREATE');
    assert.equal(entry.projectId, 'proj_alpha');
    assert.equal(entry.expectedSha256, snap.data.snapshotDigestSha256);

    const stageEntry = createBuildStageJournalEntry({
      operationId: 'op_stage_1',
      operationType: 'BUILD_STAGE_START',
      projectId: 'proj_alpha',
      snapshotId: 'snap_j1',
      stage: 'STARTED',
      finalRelativePath: 'projects/proj_alpha/builds/snap_j1/out/base.apk',
    });
    assert.equal(stageEntry.operationType, 'BUILD_STAGE_START');

    assert.throws(() =>
      createBuildStageJournalEntry({
        operationId: 'op_bad',
        operationType: 'BUILD_STAGE_FAIL',
        projectId: 'proj_alpha',
        snapshotId: 'snap_j1',
        stage: 'FAILED',
        finalRelativePath: 'projects/proj_other/builds/snap_j1/out/base.apk',
      }),
    );
  });
});

describe('APK Build Batch 2: ReaWorkspacePlugin.kt Snapshot Alignment', () => {
  it('implements scoped prepareBuildSnapshotDir and cleanupBuildSnapshot without shell/exec calls', () => {
    const src = readFileSync('native/android/plugins/ReaWorkspacePlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    assert.match(codeOnly, /put\("pluginVersion", "1\.3\.0"\)/);
    assert.match(codeOnly, /@PluginMethod\s+fun prepareBuildSnapshotDir\(/);
    assert.match(codeOnly, /@PluginMethod\s+fun cleanupBuildSnapshot\(/);
    assert.match(codeOnly, /put\("prepareBuildSnapshotDir"\)/);
    assert.match(codeOnly, /put\("cleanupBuildSnapshot"\)/);
    assert.match(codeOnly, /projects\/\$projectId\/builds\/\$snapshotId/);
    assert.match(codeOnly, /BUILD_SNAPSHOT_CREATE/);
    assert.match(codeOnly, /BUILD_SNAPSHOT_CLEANUP/);
    assert.equal(/ProcessBuilder|Runtime\.getRuntime\(\)\.exec/.test(codeOnly), false);
  });
});
