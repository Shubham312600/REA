import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWorkingCopyToDecompilerData,
  buildUpdateRequestFromRevisions,
  computeCombinedRevisionHash,
  createDebugResourceReloadProvider,
  createImportedApkProvider,
  createInMemoryLiveUpdateStore,
  createReconstructedPreviewProvider,
  type DebugTargetTransportAdapter,
  executeLiveUpdateTransaction,
  planLiveUpdate,
  recoverInterruptedTransactions,
} from './liveUpdateEngine';
import type { DecompilerProjectData, WorkingCopyRevision } from '../core/models';

const VALID_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout android:orientation="vertical">
  <TextView android:text="@string/app_name" />
</LinearLayout>`;

const VALID_STRINGS_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <string name="app_name">Updated App</string>
  <color name="primary">#67E8F9</color>
</resources>`;

const VALID_SMALI = `.class public Lcom/example/MainActivity;
.super Ljava/lang/Object;
.method public onCreate(Landroid/os/Bundle;)V
  .registers 2
  return-void
.end method`;

const BASE_DECOMPILER_DATA: DecompilerProjectData = {
  job: {
    jobId: 'j1',
    projectId: 'proj-13',
    cacheKey: 'k',
    providerId: 'builtin',
    providerVersion: '1.0',
    extractionVersion: 1,
    activeMappingSha256: null,
    status: 'COMPLETED',
    completedAtEpochMs: 1,
    totalDexCount: 1,
    totalClassCount: 1,
    decompiledClassCount: 1,
    totalMethodCount: 1,
    decodedResourceCount: 1,
    cacheHit: false,
    warnings: [],
  },
  classes: [],
  resources: [
    { resourceIdHex: '0x7f010001', type: 'string', name: 'app_name', qualifier: '', value: 'Original App', isFilePath: false },
  ],
  xmlDocuments: [
    { path: 'res/layout/activity_main.xml', type: 'layout', content: '<LinearLayout><TextView android:text="Old" /></LinearLayout>' },
    { path: 'res/values/strings.xml', type: 'values', content: '<resources><string name="app_name">Original App</string></resources>' },
  ],
  dexVersions: [],
};

function makeRev(overrides: Partial<WorkingCopyRevision>): WorkingCopyRevision {
  return {
    revisionId: 'rev-1',
    projectId: 'proj-13',
    artifactId: 'xml:res/values/strings.xml',
    artifactPath: 'res/values/strings.xml',
    format: 'DECODED_XML',
    workingRevisionNumber: 1,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'EDIT',
    timestampEpochMs: Date.now(),
    originalSha256: 'orig_hash_aaa',
    contentSha256: 'new_hash_bbb',
    byteSize: 120,
    content: VALID_STRINGS_XML,
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'test edit',
    ...overrides,
  };
}

describe('Part 13 liveUpdateEngine', () => {
  it('refreshes Reconstructed Preview without mutating originals and invalidates stale cache key', async () => {
    const store = createInMemoryLiveUpdateStore();
    const rev1 = makeRev({ workingRevisionNumber: 1, contentSha256: 'hash_v1' });
    const rev2 = makeRev({ workingRevisionNumber: 2, contentSha256: 'hash_v2', content: VALID_STRINGS_XML.replace('Updated App', 'Updated App v2') });
    const layoutRev = makeRev({
      revisionId: 'rev-layout',
      artifactId: 'xml:res/layout/activity_main.xml',
      artifactPath: 'res/layout/activity_main.xml',
      content: VALID_LAYOUT_XML,
      workingRevisionNumber: 2,
      contentSha256: 'hash_layout_v2',
    });

    // Non-destructive overlay onto cloned DecompilerProjectData
    const overlay1 = applyWorkingCopyToDecompilerData(BASE_DECOMPILER_DATA, [rev1]);
    const overlay2 = applyWorkingCopyToDecompilerData(BASE_DECOMPILER_DATA, [rev2, layoutRev]);
    assert.equal(overlay1.isFromWorkingCopy, true);
    assert.notEqual(overlay1.previewCacheKey, overlay2.previewCacheKey, 'stale cache key must change on new revision');
    assert.equal(BASE_DECOMPILER_DATA.resources[0].value, 'Original App', 'original resource table must stay immutable');
    assert.equal(overlay2.data?.resources.find((r) => r.name === 'app_name')?.value, 'Updated App v2');

    // Unresolved ref detection in updated layout
    const badRefLayout = makeRev({
      revisionId: 'rev-badref',
      artifactId: 'xml:res/layout/activity_main.xml',
      artifactPath: 'res/layout/activity_main.xml',
      content: '<LinearLayout><TextView android:text="@string/does_not_exist" /></LinearLayout>',
    });
    const overlayBadRef = applyWorkingCopyToDecompilerData(BASE_DECOMPILER_DATA, [badRefLayout]);
    assert.ok(overlayBadRef.unresolvedResourceRefs.includes('string/does_not_exist'));

    // Full plan + execute + verify through ReconstructedPreviewProvider
    const request = buildUpdateRequestFromRevisions('proj-13', 'RECONSTRUCTED_PREVIEW', 'Inspector Preview', false, [rev2, layoutRev]);
    const { plan, provider } = planLiveUpdate(request);
    assert.equal(plan.outcome, 'LIVE_UPDATE_SUPPORTED');
    assert.equal(plan.affectsRunningTargetApk, false);
    assert.equal(plan.actionLabel, 'Refresh reconstructed preview');

    const result = await executeLiveUpdateTransaction(plan, request, provider, store);
    assert.equal(result.state, 'SUCCEEDED');
    assert.equal(result.verification?.verified, true);
    const savedSync = await store.getPreviewSyncState('proj-13');
    assert.equal(savedSync?.workingRevision, 2);
    assert.equal(savedSync?.sourceLabel, 'WORKING_COPY');
  });

  it('supports real debug resource reload adapter and enforces restart/reinstall rules', async () => {
    const store = createInMemoryLiveUpdateStore();
    const adapter: DebugTargetTransportAdapter = {
      adapterId: 'mock-debug-host',
      adapterVersion: '1.0.0',
      supportsRollback: true,
      async pushAndReload(req) {
        return {
          appliedArtifactIds: req.changes.map((c) => c.artifactId),
          failedArtifactIds: [],
          observedHash: computeCombinedRevisionHash(req.changes),
        };
      },
      async readTargetHash(req) {
        return computeCombinedRevisionHash(req.changes);
      },
      async rollbackChanges() {
        return { ok: true, detail: 'reverted' };
      },
    };

    const debugProvider = createDebugResourceReloadProvider(adapter);
    const xmlReq = buildUpdateRequestFromRevisions('proj-13', 'DEBUG_SELF_TEST_TARGET', 'Self-Test Debug', true, [makeRev({})]);
    const xmlPlan = debugProvider.evaluatePlan(xmlReq);
    assert.equal(xmlPlan.outcome, 'LIVE_UPDATE_SUPPORTED');
    assert.equal(xmlPlan.requiresConfirmation, true);
    assert.equal(xmlPlan.actionLabel, 'Apply supported debug update');
    const res = await executeLiveUpdateTransaction(xmlPlan, xmlReq, debugProvider, store);
    assert.equal(res.state, 'SUCCEEDED');
    assert.equal(res.verification?.verified, true);

    // Smali requires process restart
    const smaliReq = buildUpdateRequestFromRevisions('proj-13', 'DEBUG_SELF_TEST_TARGET', 'Self-Test Debug', true, [
      makeRev({ artifactId: 'smali:m', artifactPath: 'smali/com/example/MainActivity.smali', format: 'SMALI', content: VALID_SMALI }),
    ]);
    assert.equal(debugProvider.evaluatePlan(smaliReq).outcome, 'PROCESS_RESTART_REQUIRED');

    // Manifest requires reinstall
    const manReq = buildUpdateRequestFromRevisions('proj-13', 'DEBUG_SELF_TEST_TARGET', 'Self-Test Debug', true, [
      makeRev({ artifactId: 'xml:AndroidManifest.xml', artifactPath: 'AndroidManifest.xml', content: '<manifest package="com.example" />' }),
    ]);
    assert.equal(debugProvider.evaluatePlan(manReq).outcome, 'REINSTALL_REQUIRED');

    // Without adapter in browser sandbox -> UNSUPPORTED (never faked!)
    const noAdapterPlan = createDebugResourceReloadProvider(null).evaluatePlan(xmlReq);
    assert.equal(noAdapterPlan.outcome, 'UNSUPPORTED');
    assert.equal(noAdapterPlan.canExecuteNow, false);
  });

  it('routes arbitrary imported/release APK edits to REBUILD_REQUIRED and blocks invalid edits', async () => {
    const store = createInMemoryLiveUpdateStore();
    const releaseReq = buildUpdateRequestFromRevisions('proj-13', 'IMPORTED_RELEASE_APK', 'DemoRelease.apk', false, [makeRev({})]);
    const { plan, provider } = planLiveUpdate(releaseReq, [createImportedApkProvider()]);
    assert.equal(plan.outcome, 'REBUILD_REQUIRED');
    assert.equal(plan.canExecuteNow, false);
    assert.equal(plan.rollbackSupport, 'UNAVAILABLE');
    assert.equal(plan.actionLabel, 'Prepare rebuild');
    const res = await executeLiveUpdateTransaction(plan, releaseReq, provider, store);
    assert.equal(res.state, 'REBUILD_REQUIRED');

    // Invalid XML edit blocked before apply
    const invalidRev = makeRev({
      content: '<resources><string name="a">Oops</color></resources>',
      validationStatus: 'INVALID',
    });
    const invalidReq = buildUpdateRequestFromRevisions('proj-13', 'RECONSTRUCTED_PREVIEW', 'Preview', false, [invalidRev]);
    const invPlan = planLiveUpdate(invalidReq);
    assert.equal(invPlan.plan.outcome, 'FAILED');
    assert.equal(invPlan.plan.canExecuteNow, false);
    assert.equal(invPlan.plan.validationPassed, false);

    // Empty revision set reports neutral NO_CHANGES instead of alarming FAILED
    const emptyReq = buildUpdateRequestFromRevisions('proj-13', 'RECONSTRUCTED_PREVIEW', 'Preview', false, []);
    const emptyPlan = planLiveUpdate(emptyReq);
    assert.equal(emptyPlan.plan.outcome, 'NO_CHANGES');
    assert.equal(emptyPlan.plan.canExecuteNow, false);
    const emptyReleaseReq = buildUpdateRequestFromRevisions('proj-13', 'IMPORTED_RELEASE_APK', 'Demo.apk', false, []);
    assert.equal(planLiveUpdate(emptyReleaseReq, [createImportedApkProvider()]).plan.outcome, 'NO_CHANGES');
  });

  it('handles partial failure, verification mismatch, rollback success, and rollback unavailable', async () => {
    const store = createInMemoryLiveUpdateStore();
    const revA = makeRev({ revisionId: 'ra', artifactId: 'a', artifactPath: 'res/values/strings.xml' });
    const revB = makeRev({ revisionId: 'rb', artifactId: 'b', artifactPath: 'res/values/colors.xml' });
    const req = buildUpdateRequestFromRevisions('proj-13', 'DEBUG_SELF_TEST_TARGET', 'Debug', true, [revA, revB]);

    // 1. Partial failure WITH rollback support -> ROLLED_BACK
    let rollbackCalled = false;
    const partialRollbackAdapter: DebugTargetTransportAdapter = {
      adapterId: 'rb-ok',
      adapterVersion: '1.0',
      supportsRollback: true,
      async pushAndReload() {
        return {
          appliedArtifactIds: ['a'],
          failedArtifactIds: ['b'],
          observedHash: 'partial_hash',
          errorMessage: 'Failed writing colors.xml',
        };
      },
      async readTargetHash() {
        return 'partial_hash';
      },
      async rollbackChanges() {
        rollbackCalled = true;
        return { ok: true, detail: 'Restored strings.xml from snapshot' };
      },
    };
    const p1 = createDebugResourceReloadProvider(partialRollbackAdapter);
    const r1 = await executeLiveUpdateTransaction(p1.evaluatePlan(req), req, p1, store);
    assert.equal(rollbackCalled, true);
    assert.equal(r1.rollbackSucceeded, true);
    assert.equal(r1.state, 'ROLLED_BACK');

    // 2. Partial failure WITHOUT rollback support -> PARTIALLY_APPLIED + disclosed warning
    const noRollbackAdapter: DebugTargetTransportAdapter = {
      adapterId: 'rb-none',
      adapterVersion: '1.0',
      supportsRollback: false,
      async pushAndReload() {
        return {
          appliedArtifactIds: ['a'],
          failedArtifactIds: ['b'],
          observedHash: 'partial_hash',
          errorMessage: 'Write failed',
        };
      },
      async readTargetHash() {
        return 'partial_hash';
      },
    };
    const p2 = createDebugResourceReloadProvider(noRollbackAdapter);
    const plan2 = p2.evaluatePlan(req);
    assert.ok(plan2.rollbackWarning, 'must disclose rollback unavailable before applying');
    const r2 = await executeLiveUpdateTransaction(plan2, req, p2, store);
    assert.equal(r2.state, 'PARTIALLY_APPLIED');
    assert.equal(r2.rollbackAttempted, false);
    assert.ok(r2.diagnostics.some((d) => d.code === 'ROLLBACK_UNAVAILABLE'));

    // 3. Verification mismatch -> FAILED (never silently downgraded to reinstall)
    const mismatchAdapter: DebugTargetTransportAdapter = {
      adapterId: 'mismatch',
      adapterVersion: '1.0',
      supportsRollback: false,
      async pushAndReload(rq) {
        return { appliedArtifactIds: rq.changes.map((c) => c.artifactId), failedArtifactIds: [], observedHash: 'wrong_hash' };
      },
      async readTargetHash() {
        return 'wrong_hash_0000';
      },
    };
    const p3 = createDebugResourceReloadProvider(mismatchAdapter);
    const r3 = await executeLiveUpdateTransaction(p3.evaluatePlan(req), req, p3, store);
    assert.equal(r3.verification?.mismatchDetected, true);
    assert.equal(r3.state, 'FAILED');
    assert.ok(r3.diagnostics.some((d) => d.code === 'VERIFICATION_MISMATCH'));
  });

  it('handles cancellation, target process termination, and app restart recovery', async () => {
    const store = createInMemoryLiveUpdateStore();
    const req = buildUpdateRequestFromRevisions('proj-13', 'DEBUG_SELF_TEST_TARGET', 'Debug', true, [makeRev({})]);

    // 1. Cancellation via AbortController
    const controller = new AbortController();
    controller.abort();
    const { plan, provider } = planLiveUpdate(
      buildUpdateRequestFromRevisions('proj-13', 'RECONSTRUCTED_PREVIEW', 'Preview', false, [makeRev({})]),
    );
    const cancelledRes = await executeLiveUpdateTransaction(
      plan,
      buildUpdateRequestFromRevisions('proj-13', 'RECONSTRUCTED_PREVIEW', 'Preview', false, [makeRev({})]),
      provider,
      store,
      { signal: controller.signal },
    );
    assert.equal(cancelledRes.state, 'CANCELLED');

    // 2. Target process termination mid-update
    const diedAdapter: DebugTargetTransportAdapter = {
      adapterId: 'died',
      adapterVersion: '1.0',
      supportsRollback: false,
      async pushAndReload() {
        return {
          appliedArtifactIds: [],
          failedArtifactIds: [req.changes[0].artifactId],
          observedHash: null,
          targetProcessTerminated: true,
        };
      },
      async readTargetHash() {
        return null;
      },
    };
    const diedProvider = createDebugResourceReloadProvider(diedAdapter);
    const diedRes = await executeLiveUpdateTransaction(diedProvider.evaluatePlan(req), req, diedProvider, store);
    assert.equal(diedRes.state, 'PROCESS_DIED_RECOVERY_REQUIRED');

    // 3. App restart while transaction is left STAGED
    const crashed = await executeLiveUpdateTransaction(plan, req, provider, store, {
      simulateCrashAfterStage: true,
    });
    assert.equal(crashed.state, 'STAGED');
    const recovered = await recoverInterruptedTransactions('proj-13', store);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].state, 'PROCESS_DIED_RECOVERY_REQUIRED');
    assert.ok(recovered[0].diagnostics.some((d) => d.code === 'INTERRUPTED_BY_RESTART'));
  });
});
