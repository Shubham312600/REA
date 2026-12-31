import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import type { WorkingCopyRevision } from '../core/models';
import {
  createInitialBuildStageRecords,
  validateBuildJobRecord,
  type BuildJobRecord,
} from '../features/apkBuild/buildContracts';
import { createBuildExecutionBridge } from '../features/apkBuild/buildExecutionBridge';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore';
import { createImmutableBuildSnapshot } from '../features/apkBuild/buildSnapshotManager';
import { createNativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge';

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function makeTestRevision(): WorkingCopyRevision {
  const content = '.class public Lcom/example/MainActivity;\n.super Ljava/lang/Object;\n';
  return {
    revisionId: 'rev_batch2_1',
    projectId: 'proj_b2',
    artifactId: 'art_smali_1',
    artifactPath: 'smali/com/example/MainActivity.smali',
    format: 'SMALI',
    workingRevisionNumber: 1,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'MODIFY',
    timestampEpochMs: 1_700_000_000_000,
    originalSha256: sha256Hex('before'),
    contentSha256: sha256Hex(content),
    byteSize: content.length,
    content,
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'Batch 2 revision forwarding test',
  };
}

async function makeSnapshot(projectId: string, snapshotId: string, revisions: WorkingCopyRevision[] = []) {
  const res = await createImmutableBuildSnapshot({
    snapshotId,
    projectId,
    mode: 'clean',
    targetFormat: 'single_apk',
    sourceApkSha256: sha256Hex('base_apk_bytes'),
    sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
    revisions,
  });
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error(res.message);
  return res.data;
}

describe('Audit Remediation Batch 2: truthful verification & BuildExecutionBridge host pipeline', () => {
  it('rejects synthetic stage-name digest fallback and sets truthful stage flags', async () => {
    const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const bridge = createBuildExecutionBridge({
      persistence,
      nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
    });
    const snapshot = await makeSnapshot('proj_b2', 'snap_b2_no_digest');

    const res = await bridge.runBuildPlan({
      jobId: 'job_b2_no_digest',
      projectId: 'proj_b2',
      snapshot,
      mode: 'clean',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      signingProfile: null,
      stageExecutor: async ({ stage }) => {
        if (stage === 'PACKAGE_APK') {
          // Intentionally omit outputDigestSha256 — bridge MUST NOT hash "PACKAGE_APK".
          return { ok: true, outputByteSize: 123 };
        }
        return {
          ok: true,
          outputDigestSha256: sha256Hex(`real_${stage}`),
          outputByteSize: 64,
        };
      },
    });

    assert.equal(res.job.status, 'failed');
    const pkg = res.job.stages.find((s) => s.clientStage === 'PACKAGE_APK')!;
    assert.equal(pkg.status, 'failed');
    assert.equal(pkg.executionSucceeded, true);
    assert.equal(pkg.artifactProduced, false);
    assert.equal(pkg.outputVerified, false);
    assert.equal(pkg.verificationPassed, false);
    assert.equal(pkg.errorCode, 'MISSING_STAGE_ARTIFACT_DIGEST');
    assert.notEqual(pkg.outputDigestSha256, sha256Hex('PACKAGE_APK'));
    assert.equal(res.job.artifacts.length, 0);
  });

  it('rejects explicit outputVerified=false on stage outcomes', async () => {
    const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const bridge = createBuildExecutionBridge({
      persistence,
      nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
    });
    const snapshot = await makeSnapshot('proj_b2', 'snap_b2_unverified');

    const res = await bridge.runBuildPlan({
      jobId: 'job_b2_unverified',
      projectId: 'proj_b2',
      snapshot,
      mode: 'clean',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      signingProfile: null,
      stageExecutor: async ({ stage }) => ({
        ok: true,
        outputDigestSha256: sha256Hex(`real_${stage}`),
        outputByteSize: 64,
        outputVerified: stage === 'SIGN_APK' ? false : true,
      }),
    });

    assert.equal(res.job.status, 'failed');
    const sign = res.job.stages.find((s) => s.clientStage === 'SIGN_APK')!;
    assert.equal(sign.status, 'failed');
    assert.equal(sign.executionSucceeded, true);
    assert.equal(sign.outputVerified, false);
    assert.equal(sign.verificationPassed, false);
    assert.equal(sign.errorCode, 'STAGE_OUTPUT_UNVERIFIED');
  });

  it('validateBuildJobRecord rejects succeeded stage when outputVerified is false', () => {
    const stages = createInitialBuildStageRecords('job_val');
    stages[0]!.status = 'succeeded';
    stages[0]!.verificationPassed = true;
    stages[0]!.outputVerified = false;
    const job: BuildJobRecord = {
      jobId: 'job_val',
      projectId: 'proj_b2',
      sourceApkSha256: sha256Hex('src'),
      sourcePackageName: 'com.example.app',
      mode: 'clean',
      targetFormat: 'single_apk',
      revisionIds: [],
      signingProfile: null,
      executionTarget: 'IN_PROCESS_JS',
      status: 'running',
      currentStage: 'VALIDATE_PROJECT',
      stages,
      artifacts: [],
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      cancelledByUser: false,
      verificationReport: null,
      outputMetadata: null,
      failureSummary: null,
    };
    const check = validateBuildJobRecord(job);
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((e) => e.includes('outputVerified=false')));
  });

  it('fails closed on host build when neither sourceApkBytes nor hostSourceArtifactId is provided', async () => {
    const dispatchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      dispatchedUrls.push(url);
      if (url.endsWith('/v1/health')) {
        return new Response(
          JSON.stringify({ ok: true, toolchainVersion: '1.0.0', tools: ['apktool', 'zipalign', 'apksigner'] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: false, message: 'Should not be called' }), { status: 500 });
    };

    const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const bridge = createBuildExecutionBridge({
      persistence,
      nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
      hostConfig: {
        enabled: true,
        endpointUrl: 'http://127.0.0.1:4199',
        bearerToken: 'secret_token_never_log',
      },
      fetchFn: mockFetch,
    });

    const snapshot = await makeSnapshot('proj_b2', 'snap_b2_missing_src');
    const res = await bridge.runBuildPlan({
      jobId: 'job_b2_missing_src',
      projectId: 'proj_b2',
      snapshot,
      mode: 'clean',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      signingProfile: null,
      preferredTarget: 'OPTIONAL_HOST_WORKER',
    });

    assert.equal(res.job.status, 'failed');
    assert.ok(res.job.failureSummary?.includes('MISSING_SOURCE_APK_BYTES'));
    assert.equal(dispatchedUrls.some((u) => u.includes('/v1/rebuild/stage')), false);
  });

  it('uploads sourceApkBytes, forwards real revisions + artifactId, downloads final APK, and fails closed if host output fails independent verification', async () => {
    const revision = makeTestRevision();
    const sourceBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    // Minimal ZIP bytes (intentionally missing AXML/DEX/signature so independent verification MUST catch it)
    const builtBytes = zipSync({ 'hello.txt': strToU8('not a valid apk') });
    const builtSha = sha256Hex(builtBytes);

    let uploadInitSeen = false;
    let uploadChunksSeen = 0;
    let uploadFinalizeSeen = false;
    let downloadCalled = false;
    let uploadSeq = 0;
    const uploads = new Map<string, { fileName: string; totalBytes: number; expectedSha256: string }>();
    const uploadedFileNames: string[] = [];
    const stageRequests: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/health')) {
        return new Response(
          JSON.stringify({ ok: true, toolchainVersion: '2.10.0', tools: ['apktool', 'zipalign', 'apksigner'] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/rebuild/uploads') && init?.method === 'POST') {
        uploadInitSeen = true;
        uploadSeq += 1;
        const body = JSON.parse(String(init.body)) as { fileName: string; totalBytes: number; expectedSha256: string };
        const uploadId = `upl_test_${uploadSeq}`;
        uploads.set(uploadId, body);
        uploadedFileNames.push(body.fileName);
        return new Response(
          JSON.stringify({ ok: true, upload: { uploadId, chunkSizeBytes: 65536, expectedChunkCount: 1 } }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const chunkMatch = /\/v1\/rebuild\/uploads\/([^/]+)\/chunks\//.exec(url);
      if (chunkMatch && init?.method === 'PUT') {
        uploadChunksSeen += 1;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const finMatch = /\/v1\/rebuild\/uploads\/([^/]+)\/finalize$/.exec(url);
      if (finMatch && init?.method === 'POST') {
        uploadFinalizeSeen = true;
        const uploadId = finMatch[1]!;
        const meta = uploads.get(uploadId)!;
        const artifactId = meta.fileName === 'overlay.zip' ? 'art_uploaded_overlay' : 'art_uploaded_base';
        return new Response(
          JSON.stringify({
            ok: true,
            artifact: {
              artifactId,
              relativePath: `artifacts/owner/proj_b2/${artifactId}/${meta.fileName}`,
              byteSize: meta.totalBytes,
              sha256Hex: meta.expectedSha256,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/rebuild/stage') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        stageRequests.push(body);
        const stage = String(body.stage);
        const isFinal = stage === 'SIGN_APK' || stage === 'PACKAGE_APK' || stage === 'ZIPALIGN';
        return new Response(
          JSON.stringify({
            ok: true,
            detail: `Executed ${stage}`,
            output: {
              ...(isFinal ? { artifactId: `art_out_${stage.toLowerCase()}` } : {}),
              packageName: 'com.example.app',
              versionCode: 10,
              versionName: '1.0.0',
              byteSize: builtBytes.byteLength,
              sha256Hex: builtSha,
              signatureValid: stage === 'SIGN_APK' || stage === 'VERIFY_OUTPUT',
              signingCertSha256: 'ab'.repeat(32),
              schemesApplied: ['v2', 'v3'],
              zipIntegrityOk: true,
              supportedAbiSet: ['arm64-v8a'],
              changedPaths: [revision.artifactPath],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/rebuild/artifacts/art_out_sign_apk/download')) {
        downloadCalled = true;
        return new Response(builtBytes, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Artifact-Sha256': builtSha,
          },
        });
      }
      return new Response(JSON.stringify({ ok: false, message: `Unexpected ${url}` }), { status: 404 });
    };

    const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const bridge = createBuildExecutionBridge({
      persistence,
      nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
      hostConfig: {
        enabled: true,
        endpointUrl: 'http://127.0.0.1:4199',
        bearerToken: 'secret_token_never_log',
      },
      fetchFn: mockFetch,
    });

    const snapshot = await makeSnapshot('proj_b2', 'snap_b2_host_full', [revision]);
    const res = await bridge.runBuildPlan({
      jobId: 'job_b2_host_full',
      projectId: 'proj_b2',
      snapshot,
      mode: 'clean',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [revision.revisionId],
      revisions: [revision],
      sourceApkBytes: sourceBytes,
      signingProfile: {
        profileId: 'debug_local',
        label: 'Debug',
        kind: 'DEBUG_TEST',
        certSha256: 'ab'.repeat(32),
        keyCustody: 'EPHEMERAL_USER_PROMPT',
      },
      preferredTarget: 'OPTIONAL_HOST_WORKER',
    });

    assert.equal(uploadInitSeen, true);
    assert.equal(uploadChunksSeen, 2);
    assert.equal(uploadFinalizeSeen, true);
    assert.deepEqual(uploadedFileNames, ['base.apk', 'overlay.zip']);
    assert.equal(downloadCalled, true);

    // Every dispatched stage MUST use canonical host stage names and carry real revision metadata + inputArtifactId.
    const stageNames = stageRequests.map((r) => String(r.stage));
    assert.deepEqual(stageNames, [
      'DECODE_AND_STAGE',
      'APPLY_EDITS',
      'REBUILD_RESOURCES',
      'ASSEMBLE_DEX',
      'PACKAGE_APK',
      'ZIPALIGN',
      'SIGN_APK',
      'VERIFY_OUTPUT',
    ]);
    assert.equal(stageRequests[0]!.inputArtifactId, 'art_uploaded_base');
    const applyReq = stageRequests.find((r) => r.stage === 'APPLY_EDITS')!;
    assert.equal(applyReq.overlayArtifactId, 'art_uploaded_overlay');
    assert.match(String(applyReq.overlayManifestSha256), /^[a-f0-9]{64}$/);
    for (const req of stageRequests) {
      const revs = req.revisions as WorkingCopyRevision[];
      assert.equal(revs.length, 1);
      assert.equal(revs[0]!.revisionId, revision.revisionId);
      // Raw content MUST be stripped from JSON envelope once uploaded as binary overlay bundle.
      assert.equal(revs[0]!.content, '');
    }

    // Independent verifier MUST run on the downloaded bytes and expose real schemesApplied (v2, v3)
    assert.ok(res.verification !== null);
    const sigCheck = res.verification!.checks.find((c) => c.id === 'APK_SIGNATURE')!;
    assert.ok(sigCheck.detail.includes('v2, v3'));

    // Because downloaded bytes are NOT a valid APK (missing manifest/resources/DEX), host build MUST fail closed!
    assert.equal(res.job.status, 'failed');
    assert.ok(res.job.failureSummary?.includes('Independent APK verification failed'));
    assert.ok(res.job.artifacts.every((a) => a.verified === false));
    assert.equal(res.job.stages.find((s) => s.clientStage === 'VERIFY_OUTPUT')?.status, 'failed');
  });

  it('fails closed on host build when host does not register a downloadable final artifact', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/health')) {
        return new Response(JSON.stringify({ ok: true, toolchainVersion: '2.10.0', tools: ['apktool'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/v1/rebuild/stage') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ok: true,
            detail: `Ran ${body.stage}`,
            output: {
              // No artifactId registered!
              packageName: 'com.example.app',
              versionCode: 1,
              versionName: '1.0',
              byteSize: 100,
              sha256Hex: sha256Hex(`out_${body.stage}`),
              signatureValid: false,
              signingCertSha256: null,
              zipIntegrityOk: true,
              supportedAbiSet: [],
              changedPaths: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    };

    const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const bridge = createBuildExecutionBridge({
      persistence,
      nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
      hostConfig: { enabled: true, endpointUrl: 'http://127.0.0.1:4199', bearerToken: 'tok' },
      fetchFn: mockFetch,
    });
    const snapshot = await makeSnapshot('proj_b2', 'snap_b2_no_art_id');
    const res = await bridge.runBuildPlan({
      jobId: 'job_b2_no_art_id',
      projectId: 'proj_b2',
      snapshot,
      mode: 'clean',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      hostSourceArtifactId: 'art_preuploaded',
      signingProfile: {
        profileId: 'debug_local',
        label: 'Debug',
        kind: 'DEBUG_TEST',
        certSha256: 'ab'.repeat(32),
        keyCustody: 'EPHEMERAL_USER_PROMPT',
      },
      preferredTarget: 'OPTIONAL_HOST_WORKER',
    });

    assert.equal(res.job.status, 'failed');
    assert.ok(res.job.failureSummary?.includes('HOST_OUTPUT_ARTIFACT_MISSING'));
  });
});
