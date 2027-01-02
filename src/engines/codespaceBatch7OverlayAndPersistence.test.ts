import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { InspectorProject, WorkingCopyRevision } from '../core/models.ts';
import { APP_BUILD_INFO } from '../core/security.ts';
import {
  normalizeAndValidateStageArgs,
  persistVerifiedApkToBuildHistory,
  uploadWorkingCopyOverlayToCodespace,
  validateDownloadedApkBytes,
} from '../features/ai/codespaceToolHelpers.ts';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor.ts';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
  type BuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore.ts';
import { sha256HexBytes } from '../features/apkBuild/buildContracts.ts';
import { unzipSync } from 'fflate';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';
import { createRebuildJobQueue } from '../../server/rebuild/jobQueue.ts';

const SRC_SHA = '1'.repeat(64);
const CERT_SHA = 'c'.repeat(64);
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function makeRevision(overrides: Partial<WorkingCopyRevision> = {}): WorkingCopyRevision {
  const content = '.class public Lcom/example/MainActivity;\n.super Ljava/lang/Object;\n';
  return {
    revisionId: 'rev_1',
    projectId: 'proj_b7',
    artifactId: 'art_smali_1',
    artifactPath: 'smali/com/example/MainActivity.smali',
    format: 'SMALI',
    workingRevisionNumber: 1,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'EDIT',
    timestampEpochMs: 1_700_000_000_000,
    originalSha256: DIGEST_B,
    contentSha256: DIGEST_A,
    byteSize: new TextEncoder().encode(content).byteLength,
    content,
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'Patch login check',
    ...overrides,
  };
}

function makeFakeApkBytes(): Uint8Array {
  // Minimal valid ZIP local file header magic (PK\x03\x04) + payload
  return new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
}

function makeProject(): InspectorProject {
  return {
    id: 'proj_b7',
    name: 'Batch7Demo.apk',
    packageName: 'com.example.batch7',
    versionName: '1.0.0',
    versionCode: 1,
    importedAtEpochMs: 1_700_000_000_000,
    validationStatus: 'VALID',
    extractionStatus: 'COMPLETED',
    decompilationStatus: 'COMPLETED',
    fileMetadata: {
      displayName: 'Batch7Demo.apk',
      byteSize: 12,
      sha256Hex: SRC_SHA,
      extension: '.apk',
      mimeType: 'application/vnd.android.package-archive',
    },
  } as unknown as InspectorProject;
}

function createStubContext(overrides: Partial<ReaToolExecutionContext> = {}): ReaToolExecutionContext {
  const proj = makeProject();
  return {
    projects: [proj],
    selectedProjectId: proj.id,
    logs: [],
    navigate: () => {},
    selectProject: () => {},
    recordActivity: () => {},
    appendLog: () => null,
    showSnackbar: () => {},
    ...overrides,
  };
}

describe('Batch 7 — Working-Copy Overlay Bridge & Artifact Persistence', () => {
  it('reuses Build Studio overlay bundle format and uploads overlay.zip separately with digest metadata', async () => {
    let uploadedFileName = '';
    let uploadedBytes: Uint8Array | null = null;
    let forwardedAuth: string | null | undefined;

    const content = '.class public Lcom/example/MainActivity;\n.super Ljava/lang/Object;\n';
    const contentBytes = new TextEncoder().encode(content);
    const contentSha = await sha256HexBytes(contentBytes);
    const rev = makeRevision({
      content,
      contentSha256: contentSha,
      byteSize: contentBytes.byteLength,
    });
    const res = await uploadWorkingCopyOverlayToCodespace({
      projectId: 'proj_b7',
      snapshotId: 'snap_b7',
      sourceApkSha256: SRC_SHA,
      revisions: [rev],
      deletedPaths: ['res/drawable/unused.xml'],
      preservedUnknownPaths: ['assets/opaque.bin'],
      authToken: 'test_bearer_123',
      bridgeDeps: {
        initUpload: async (input) => {
          uploadedFileName = input.fileName;
          forwardedAuth = input.authToken;
          return {
            ok: true,
            data: {
              uploadId: 'upl_ov_1',
              projectId: input.projectId,
              fileName: input.fileName,
              totalBytes: input.totalBytes,
              chunkSizeBytes: 1024 * 1024,
              expectedChunkCount: 1,
            },
          };
        },
        uploadChunk: async (input) => {
          uploadedBytes = new Uint8Array(input.data);
          return {
            ok: true,
            data: {
              uploadId: input.uploadId,
              chunkIndex: input.chunkIndex,
              receivedBytes: input.data.byteLength,
              chunkSha256: input.chunkSha256,
            },
          };
        },
        finalizeUpload: async () => {
          const sha = await sha256HexBytes(uploadedBytes!);
          return {
            ok: true,
            data: {
              artifactId: 'art_overlay_b7',
              relativePath: 'artifacts/owner/proj_b7/overlay.zip',
              fileName: 'overlay.zip',
              byteSize: uploadedBytes!.byteLength,
              sha256Hex: sha,
            },
          };
        },
      },
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(uploadedFileName, 'overlay.zip');
    assert.equal(forwardedAuth, 'test_bearer_123');
    assert.equal(res.overlayArtifactId, 'art_overlay_b7');
    assert.match(res.overlayManifestSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(res.revisionIds, ['rev_1']);

    // Verify canonical Build Studio manifest inside uploaded overlay.zip
    const unzipped = unzipSync(uploadedBytes!);
    assert.ok(unzipped['manifest.json']);
    const manifestJson = JSON.parse(new TextDecoder().decode(unzipped['manifest.json'])) as {
      format: string;
      snapshotId: string;
      sourceApkSha256: string;
      manifestDigestSha256: string;
      overlays: Array<{ op: string; targetPath: string }>;
    };
    assert.equal(manifestJson.format, 'rea.build_input_manifest.v1');
    assert.equal(manifestJson.snapshotId, 'snap_b7');
    assert.equal(manifestJson.sourceApkSha256, SRC_SHA);
    assert.equal(manifestJson.manifestDigestSha256, res.overlayManifestSha256);
    assert.ok(manifestJson.overlays.some((o) => o.op === 'write' && o.targetPath === rev.artifactPath));
    assert.ok(manifestJson.overlays.some((o) => o.op === 'delete' && o.targetPath === 'res/drawable/unused.xml'));
    assert.ok(manifestJson.overlays.some((o) => o.op === 'preserve' && o.targetPath === 'assets/opaque.bin'));

    // Empty overlay fails closed
    const empty = await uploadWorkingCopyOverlayToCodespace({
      projectId: 'proj_b7',
      snapshotId: 'snap_b7',
      sourceApkSha256: SRC_SHA,
      revisions: [],
    });
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.code, 'EMPTY_OVERLAY');
  });

  it('normalizes stage args, rejects conflicts, forbidden keys, and empty APPLY_EDITS', () => {
    // Top-level inputArtifactId normalized cleanly
    const decodeOk = normalizeAndValidateStageArgs('DECODE_AND_STAGE', {
      inputArtifactId: 'art_in_1',
      stagingDirRelativePath: 'staging/p1',
    });
    assert.equal(decodeOk.ok, true);
    if (decodeOk.ok) {
      assert.equal(decodeOk.options.inputArtifactId, 'art_in_1');
      assert.equal(decodeOk.options.stagingDirRelativePath, 'staging/p1');
    }

    // Identical duplicate across top-level and options is allowed
    const dupSame = normalizeAndValidateStageArgs('DECODE_AND_STAGE', {
      inputArtifactId: 'art_in_1',
      options: { inputArtifactId: 'art_in_1' },
    });
    assert.equal(dupSame.ok, true);

    // Conflicting duplicate across top-level and options is REJECTED
    const dupConflict = normalizeAndValidateStageArgs('DECODE_AND_STAGE', {
      inputArtifactId: 'art_in_1',
      options: { inputArtifactId: 'art_in_2' },
    });
    assert.equal(dupConflict.ok, false);
    if (!dupConflict.ok) assert.equal(dupConflict.code, 'CONFLICTING_ARGUMENT');

    // Empty APPLY_EDITS fails closed
    const emptyApply = normalizeAndValidateStageArgs('APPLY_EDITS', {
      options: { stagingDirRelativePath: 'staging/p1', edits: [] },
    });
    assert.equal(emptyApply.ok, false);
    if (!emptyApply.ok) assert.equal(emptyApply.code, 'EMPTY_EDITS');

    // APPLY_EDITS with overlayArtifactId + valid digest succeeds
    const overlayApply = normalizeAndValidateStageArgs('APPLY_EDITS', {
      overlayArtifactId: 'art_ov_1',
      overlayManifestSha256: DIGEST_A,
      options: { stagingDirRelativePath: 'staging/p1' },
    });
    assert.equal(overlayApply.ok, true);
    if (overlayApply.ok) {
      assert.equal(overlayApply.options.overlayArtifactId, 'art_ov_1');
      assert.equal(overlayApply.options.overlayManifestSha256, DIGEST_A);
    }

    // Invalid overlay digest rejected
    const badDigest = normalizeAndValidateStageArgs('APPLY_EDITS', {
      overlayArtifactId: 'art_ov_1',
      overlayManifestSha256: 'not-a-sha',
    });
    assert.equal(badDigest.ok, false);
    if (!badDigest.ok) assert.equal(badDigest.code, 'INVALID_OVERLAY_DIGEST');

    // Forbidden shell / secret keys rejected at top-level or nested
    const badSecret = normalizeAndValidateStageArgs('SIGN_APK', {
      options: { signingProfileId: 'debug', keystorePassword: 'x', password: 'leak' },
    });
    assert.equal(badSecret.ok, false);
    if (!badSecret.ok) assert.equal(badSecret.code, 'FORBIDDEN_ARGUMENT');

    // SIGN_APK requires signingProfileId and boolean registerOutputArtifact
    const badBool = normalizeAndValidateStageArgs('SIGN_APK', {
      signingProfileId: 'debug',
      registerOutputArtifact: 'yes',
    });
    assert.equal(badBool.ok, false);
    if (!badBool.ok) assert.equal(badBool.code, 'INVALID_BOOLEAN_FLAG');
  });

  it('validates downloaded APK bytes, persists verified builds, and handles storage quota errors honestly', async () => {
    const validApk = makeFakeApkBytes();
    assert.equal(
      validateDownloadedApkBytes(validApk, 'application/vnd.android.package-archive').ok,
      true,
    );
    const htmlErr = new TextEncoder().encode('<html>502 Bad Gateway</html>');
    const htmlCheck = validateDownloadedApkBytes(htmlErr, 'text/html');
    assert.equal(htmlCheck.ok, false);
    if (!htmlCheck.ok) assert.equal(htmlCheck.code, 'INVALID_CONTENT_TYPE');

    const badMagic = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
    const magicCheck = validateDownloadedApkBytes(badMagic, 'application/octet-stream');
    assert.equal(magicCheck.ok, false);
    if (!magicCheck.ok) assert.equal(magicCheck.code, 'INVALID_APK_MAGIC');

    // Verified persistence writes BuildJobRecord and unlocks install queue flag
    const store = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const outSha = await sha256HexBytes(validApk);
    const saved = await persistVerifiedApkToBuildHistory({
      projectId: 'proj_b7',
      sourceApkSha256: SRC_SHA,
      sourcePackageName: 'com.example.batch7',
      artifactId: 'art_signed_1',
      fileName: 'Batch7Demo-signed.apk',
      outputSha256Hex: outSha,
      byteSize: validApk.byteLength,
      signerCertSha256: CERT_SHA,
      schemesApplied: ['v2', 'v3'],
      verifiedIndependently: true,
      signingProfileId: 'debug',
      persistence: store,
    });
    assert.equal(saved.persisted, true);
    assert.equal(saved.readyForInstallQueue, true);
    assert.equal(saved.quotaExceeded, false);
    const jobs = await store.listJobs('proj_b7');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.status, 'succeeded');
    assert.equal(jobs[0]!.outputMetadata?.outputApkSha256, outSha);
    assert.equal(jobs[0]!.verificationReport?.installableCandidate, true);

    // Unverified download persists as completed_unverified and blocks install queue flag
    const unverified = await persistVerifiedApkToBuildHistory({
      projectId: 'proj_b7',
      sourceApkSha256: SRC_SHA,
      artifactId: 'art_unver_1',
      fileName: 'Batch7Demo.apk',
      outputSha256Hex: outSha,
      byteSize: validApk.byteLength,
      verifiedIndependently: false,
      persistence: store,
    });
    assert.equal(unverified.persisted, true);
    assert.equal(unverified.readyForInstallQueue, false);

    // Storage quota failure returns persisted: false, quotaExceeded: true (never lies)
    const failingBackend: BuildPersistenceBackend = {
      ...createInMemoryBuildPersistenceBackend(),
      async put() {
        throw new Error('QuotaExceededError: Storage quota exceeded');
      },
    };
    const quotaRes = await persistVerifiedApkToBuildHistory({
      projectId: 'proj_b7',
      sourceApkSha256: SRC_SHA,
      artifactId: 'art_quota_1',
      fileName: 'Batch7Demo.apk',
      outputSha256Hex: outSha,
      byteSize: validApk.byteLength,
      verifiedIndependently: true,
      signerCertSha256: CERT_SHA,
      schemesApplied: ['v2'],
      persistence: createBuildPersistenceStore(failingBackend),
    });
    assert.equal(quotaRes.persisted, false);
    assert.equal(quotaRes.quotaExceeded, true);
    assert.equal(quotaRes.readyForInstallQueue, false);
  });

  it('persists verified APK via executeReaTool(codespace_download_artifact) and forwards overlayManifestSha256 in start_apk_rebuild', async () => {
    const apkBytes = makeFakeApkBytes();
    const apkSha = await sha256HexBytes(apkBytes);
    const store = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const origFetch = globalThis.fetch;
    let capturedStartBody: Record<string, unknown> | null = null;

    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('/artifacts/art_dl_ok') && !urlStr.includes('/download')) {
        return new Response(
          JSON.stringify({
            ok: true,
            artifact: {
              artifactId: 'art_dl_ok',
              projectId: 'proj_b7',
              relativePath: 'artifacts/o/proj_b7/signed.apk',
              fileName: 'Batch7Demo-signed.apk',
              byteSize: apkBytes.byteLength,
              sha256Hex: apkSha,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/artifacts/art_dl_ok/download')) {
        return new Response(apkBytes, {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.android.package-archive',
            'X-Artifact-Sha256': apkSha,
          },
        });
      }
      if (urlStr.endsWith('/api/rebuild-jobs')) {
        capturedStartBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ ok: true, build: { buildId: 'bld_b7', status: 'QUEUED' }, deduplicated: false, durable: true }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: false, code: 'UNEXPECTED', message: urlStr }), { status: 500 });
    }) as typeof fetch;

    try {
      const ctx = createStubContext({ buildPersistence: store, caller: 'team_ai' });
      const dlRes = await executeReaTool(ctx, 'codespace_download_artifact', {
        artifactId: 'art_dl_ok',
        expectedSha256: apkSha,
        signerCertSha256: CERT_SHA,
        schemesApplied: ['v2', 'v3'],
        verifiedIndependently: true,
        skipBrowserDownload: true,
      });
      assert.equal(dlRes.ok, true);
      const dlData = dlRes.data as Record<string, unknown>;
      assert.equal(dlData.persistedToBuildHistory, true);
      assert.equal(dlData.readyForInstallQueue, true);
      assert.equal(dlData.savedLocally, false);

      const startRes = await executeReaTool(ctx, 'start_apk_rebuild', {
        overlayArtifactId: 'art_overlay_b7',
        overlayManifestSha256: DIGEST_A,
        hasSmaliEdits: true,
      });
      assert.equal(startRes.ok, true);
      assert.equal(capturedStartBody?.['overlayArtifactId'], 'art_overlay_b7');
      assert.equal(capturedStartBody?.['overlayManifestSha256'], DIGEST_A);
      assert.equal(capturedStartBody?.['initiatedBy'], 'team_ai');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('validates overlayManifestSha256 in jobQueue and preserves idempotency in sharedApkRebuildService', async () => {
    const queue = createRebuildJobQueue({
      toolchain: {
        aapt2Version: '2.19',
        apksignerVersion: '0.9',
        zipalignVersion: '1',
        baksmaliVersion: '2.5',
        smaliVersion: '2.5',
      },
    });
    const badQueueRes = queue.submitJob({
      ownerId: 'owner_a',
      projectId: 'proj_b7',
      sourceApkSha256: SRC_SHA,
      operations: ['SMALI_DEX_EDIT'],
      overlayArtifactId: 'art_ov_1',
      overlayManifestSha256: 'bad_digest',
      signingProfileId: 'debug',
    });
    assert.equal(badQueueRes.ok, false);
    if (!badQueueRes.ok) assert.equal(badQueueRes.code, 'INVALID_OVERLAY_DIGEST');

    const okQueueRes = queue.submitJob({
      ownerId: 'owner_a',
      projectId: 'proj_b7',
      sourceApkSha256: SRC_SHA,
      operations: ['SMALI_DEX_EDIT'],
      overlayArtifactId: 'art_ov_1',
      overlayManifestSha256: DIGEST_A,
      signingProfileId: 'debug',
    });
    assert.equal(okQueueRes.ok, true);
    if (okQueueRes.ok) {
      assert.equal(okQueueRes.data.overlayManifestSha256, DIGEST_A);
    }

    const svc = createSharedApkRebuildService();
    const first = await svc.startApkRebuild(
      {
        projectId: 'proj_b7',
        sourceApkSha256: SRC_SHA,
        initiatedBy: 'team_ai',
        overlayArtifactId: 'art_ov_1',
        overlayManifestSha256: DIGEST_A,
        hasSmaliEdits: true,
      },
      'owner_a',
    );
    const second = await svc.startApkRebuild(
      {
        projectId: 'proj_b7',
        sourceApkSha256: SRC_SHA,
        initiatedBy: 'team_ai',
        overlayArtifactId: 'art_ov_1',
        overlayManifestSha256: DIGEST_A,
        hasSmaliEdits: true,
      },
      'owner_a',
    );
    const differentDigest = await svc.startApkRebuild(
      {
        projectId: 'proj_b7',
        sourceApkSha256: SRC_SHA,
        initiatedBy: 'team_ai',
        overlayArtifactId: 'art_ov_1',
        overlayManifestSha256: DIGEST_B,
        hasSmaliEdits: true,
      },
      'owner_a',
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(differentDigest.ok, true);
    if (first.ok && second.ok && differentDigest.ok) {
      assert.equal(second.data.deduplicated, true);
      assert.equal(second.data.build.buildId, first.data.build.buildId);
      assert.equal(differentDigest.data.deduplicated, false);
      assert.notEqual(differentDigest.data.build.buildId, first.data.build.buildId);
    }

    // Verify cross-project overlay guard exists in hostServer.ts
    const hostSrc = readFileSync(resolve('server/rebuild/hostServer.ts'), 'utf8');
    assert.match(hostSrc, /PROJECT_SCOPE_MISMATCH/);
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at >= 2.2.11 (288)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 288);
  });
});
