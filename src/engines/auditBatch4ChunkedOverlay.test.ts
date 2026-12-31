import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import {
  finalizeCodespaceUpload,
  initCodespaceUpload,
  uploadCodespaceChunk,
} from '../../server/codespaceWorkerClient.ts';
import { createHostRebuildServer } from '../../server/rebuild/hostServer.ts';
import { materializeOverlayBundleAtomic } from '../../server/rebuild/overlayMaterializer.ts';
import { deriveSafeTenantId, signTenantAssertion } from '../../server/rebuild/tenantAssertion.ts';
import type { WorkingCopyRevision } from '../core/models';
import { extractApkInventory } from '../features/apkBuild/apkInventory';
import {
  BUILD_INPUT_MANIFEST_FORMAT,
  buildOverlayBundleFromRevisions,
  collectUnknownBinaryEntryPaths,
  createCanonicalBuildInputManifest,
  reconcileOverlayWithInventory,
  verifyCanonicalBuildInputManifest,
} from '../features/apkBuild/buildInputManifest';
import { dispatchHostRebuildStage } from './hostRebuildClient';

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function makeIncompressibleText(byteCount: number, seed = 1337): string {
  // Deterministic PRNG base-36 text so realistic compression ratio stays well under zip-bomb thresholds.
  let state = seed >>> 0;
  const parts: string[] = ['.class public Lcom/example/LargePayload;\n.super Ljava/lang/Object;\n'];
  let len = parts[0]!.length;
  while (len < byteCount) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const chunk = `# ${state.toString(16).padStart(8, '0')}\n`;
    parts.push(chunk);
    len += chunk.length;
  }
  return parts.join('').slice(0, byteCount);
}

function makeRevision(overrides: Partial<WorkingCopyRevision> & { artifactPath: string; content: string }): WorkingCopyRevision {
  const bytes = Buffer.from(overrides.content, 'utf8');
  return {
    revisionId: overrides.revisionId ?? `rev_${sha256Hex(overrides.artifactPath).slice(0, 8)}`,
    projectId: overrides.projectId ?? 'proj_b4',
    artifactId: overrides.artifactId ?? 'art_1',
    artifactPath: overrides.artifactPath,
    format: overrides.format ?? 'SMALI',
    workingRevisionNumber: overrides.workingRevisionNumber ?? 1,
    parentRevisionId: overrides.parentRevisionId ?? null,
    restoredFromRevisionId: overrides.restoredFromRevisionId ?? null,
    changeType: overrides.changeType ?? 'EDIT',
    timestampEpochMs: overrides.timestampEpochMs ?? 1_700_000_000_000,
    originalSha256: overrides.originalSha256 ?? sha256Hex('orig'),
    contentSha256: overrides.contentSha256 ?? sha256Hex(bytes),
    byteSize: bytes.byteLength,
    content: overrides.content,
    validationStatus: overrides.validationStatus ?? 'VALID',
    diagnosticsCount: overrides.diagnosticsCount ?? 0,
    note: overrides.note ?? 'Batch 4 overlay test',
  };
}

const TEST_BEARER = 'b4_worker_bearer_token_0123456789abcdef';
const TEST_TENANT_SECRET = 'b4_tenant_secret_0123456789abcdefghijklmnop';

describe('Audit Remediation Batch 4: chunked overlay & immutable snapshot transfer', () => {
  it('builds and verifies canonical rea.build_input_manifest.v1 and rejects forbidden paths/secrets', async () => {
    const srcHash = sha256Hex('base.apk');
    const newHash = sha256Hex('hello world');

    const okRes = await createCanonicalBuildInputManifest({
      projectId: 'proj_b4',
      snapshotId: 'snap_b4_1',
      sourceApkSha256: srcHash,
      createdAtIso: '2026-12-31T00:00:00.000Z',
      overlays: [
        {
          op: 'write',
          targetPath: 'res/values/strings.xml',
          bundleEntryPath: 'entries/res/values/strings.xml',
          revisionId: 'rev_1',
          workingRevisionNumber: 2,
          oldSha256: sha256Hex('old'),
          newSha256: newHash,
          byteSize: 11,
          provenance: 'USER_EDIT',
        },
        {
          op: 'preserve',
          targetPath: 'assets/proprietary.blob',
          bundleEntryPath: null,
          revisionId: null,
          workingRevisionNumber: null,
          oldSha256: null,
          newSha256: null,
          byteSize: 0,
          provenance: 'SOURCE_UNKNOWN_BINARY',
          category: 'OTHER',
        },
      ],
      preservedUnknownPaths: ['assets/proprietary.blob', 'custom_meta/header.dat'],
    });
    assert.equal(okRes.ok, true);
    if (!okRes.ok) return;
    assert.equal(okRes.manifest.format, BUILD_INPUT_MANIFEST_FORMAT);
    assert.deepEqual(okRes.manifest.preservedUnknownPaths, [
      'assets/proprietary.blob',
      'custom_meta/header.dat',
    ]);

    const verified = await verifyCanonicalBuildInputManifest(okRes.manifest, {
      projectId: 'proj_b4',
      sourceApkSha256: srcHash,
      manifestDigestSha256: okRes.manifest.manifestDigestSha256,
    });
    assert.equal(verified.ok, true);

    // Tampered manifest fails verification
    const tampered = await verifyCanonicalBuildInputManifest({
      ...okRes.manifest,
      snapshotId: 'snap_tampered',
    });
    assert.equal(tampered.ok, false);
    if (!tampered.ok) assert.equal(tampered.code, 'MANIFEST_DIGEST_MISMATCH');

    // Reject stale signature entries
    const staleSig = await createCanonicalBuildInputManifest({
      projectId: 'proj_b4',
      snapshotId: 'snap_bad',
      sourceApkSha256: srcHash,
      overlays: [
        {
          op: 'write',
          targetPath: 'META-INF/CERT.RSA',
          bundleEntryPath: 'entries/META-INF/CERT.RSA',
          revisionId: 'rev_x',
          workingRevisionNumber: 1,
          oldSha256: null,
          newSha256: newHash,
          byteSize: 11,
          provenance: 'USER_EDIT',
        },
      ],
    });
    assert.equal(staleSig.ok, false);

    // Reject keystore extension
    const keyExt = await createCanonicalBuildInputManifest({
      projectId: 'proj_b4',
      snapshotId: 'snap_bad2',
      sourceApkSha256: srcHash,
      overlays: [
        {
          op: 'write',
          targetPath: 'assets/release.jks',
          bundleEntryPath: 'entries/assets/release.jks',
          revisionId: 'rev_x',
          workingRevisionNumber: 1,
          oldSha256: null,
          newSha256: newHash,
          byteSize: 11,
          provenance: 'USER_EDIT',
        },
      ],
    });
    assert.equal(keyExt.ok, false);

    // Reject traversal path
    const trav = await createCanonicalBuildInputManifest({
      projectId: 'proj_b4',
      snapshotId: 'snap_bad3',
      sourceApkSha256: srcHash,
      overlays: [
        {
          op: 'write',
          targetPath: '../etc/passwd',
          bundleEntryPath: 'entries/passwd',
          revisionId: 'rev_x',
          workingRevisionNumber: 1,
          oldSha256: null,
          newSha256: newHash,
          byteSize: 11,
          provenance: 'USER_EDIT',
        },
      ],
    });
    assert.equal(trav.ok, false);

    // Reject forbidden secret keys
    const secretLeak = await createCanonicalBuildInputManifest({
      projectId: 'proj_b4',
      snapshotId: 'snap_bad4',
      sourceApkSha256: srcHash,
      overlays: [
        {
          op: 'write',
          targetPath: 'res/values/strings.xml',
          bundleEntryPath: 'entries/res/values/strings.xml',
          revisionId: 'rev_x',
          workingRevisionNumber: 1,
          oldSha256: null,
          newSha256: newHash,
          byteSize: 11,
          provenance: 'USER_EDIT',
          ...({ password: 'secret' } as Record<string, unknown>),
        },
      ],
    });
    assert.equal(secretLeak.ok, false);
    if (!secretLeak.ok) assert.equal(secretLeak.code, 'FORBIDDEN_SECRET_KEY');
  });

  it('transfers >2 MiB overlay bundle in verified chunks over HTTP and materializes atomically with tenant isolation', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-b4-overlay-'));
    const { server } = createHostRebuildServer({
      bearerToken: TEST_BEARER,
      tenantSigningSecret: TEST_TENANT_SECRET,
      requireTenantAssertion: true,
      workspaceRoot,
      maxChunkBytes: 512 * 1024,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const tenantA = deriveSafeTenantId('fb:alice_b4');
    const tenantB = deriveSafeTenantId('fb:bob_b4');
    const assertionA = signTenantAssertion({ secret: TEST_TENANT_SECRET, tenantId: tenantA, projectId: 'proj_b4' });
    const assertionB = signTenantAssertion({ secret: TEST_TENANT_SECRET, tenantId: tenantB, projectId: 'proj_b4' });

    try {
      // /health advertises chunkedOverlayTransferEnabled
      const health = (await (await fetch(`${baseUrl}/health`)).json()) as Record<string, unknown>;
      assert.equal(health.chunkedOverlayTransferEnabled, true);

      // Prepare existing staging dir with untouched file + file to overwrite + file to delete
      const stagingRel = 'work/proj_b4/staging';
      const stagingAbs = path.join(workspaceRoot, stagingRel);
      mkdirSync(path.join(stagingAbs, 'smali/com/example'), { recursive: true });
      writeFileSync(path.join(stagingAbs, 'keep.txt'), 'untouched', 'utf8');
      writeFileSync(path.join(stagingAbs, 'obsolete.txt'), 'remove me', 'utf8');
      writeFileSync(path.join(stagingAbs, 'smali/com/example/Old.smali'), 'old content', 'utf8');

      // Generate >2.5 MiB raw edit payload (exceeds 2 MiB JSON metadata envelope!)
      const largeContent = makeIncompressibleText(2_600_000, 99);
      assert.ok(Buffer.byteLength(largeContent, 'utf8') > 2 * 1024 * 1024);

      const sourceApkSha256 = sha256Hex('source_apk_b4');
      const revLarge = makeRevision({
        revisionId: 'rev_large_1',
        artifactPath: 'smali/com/example/LargePayload.smali',
        content: largeContent,
      });
      const revOverwrite = makeRevision({
        revisionId: 'rev_old_2',
        artifactPath: 'smali/com/example/Old.smali',
        content: '.class public Lcom/example/Old;\n# updated\n',
        workingRevisionNumber: 2,
      });

      const packed = await buildOverlayBundleFromRevisions({
        projectId: 'proj_b4',
        snapshotId: 'snap_b4_large',
        sourceApkSha256,
        revisions: [revLarge, revOverwrite],
        deletedPaths: ['obsolete.txt'],
        preservedUnknownPaths: ['META-INF/custom/vendor.bin', 'opaque_index.dat'],
      });
      assert.equal(packed.ok, true);
      if (!packed.ok) return;

      // Upload overlay.zip in chunks of 512 KiB
      const chunkSize = 512 * 1024;
      const upload = await initCodespaceUpload(
        baseUrl,
        TEST_BEARER,
        {
          projectId: 'proj_b4',
          fileName: 'overlay.zip',
          totalBytes: packed.bundle.byteSize,
          expectedSha256: packed.bundle.sha256Hex,
          chunkSizeBytes: chunkSize,
        },
        { tenantAssertion: assertionA },
      );
      assert.ok(upload.expectedChunkCount >= 2);

      for (let i = 0; i < upload.expectedChunkCount; i += 1) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, packed.bundle.byteSize);
        const slice = packed.bundle.bytes.slice(start, end);
        await uploadCodespaceChunk(
          baseUrl,
          TEST_BEARER,
          {
            uploadId: upload.uploadId,
            chunkIndex: i,
            data: slice,
            expectedChunkSha256: sha256Hex(slice),
          },
          { tenantAssertion: assertionA },
        );
      }

      const artifact = await finalizeCodespaceUpload(baseUrl, TEST_BEARER, upload.uploadId, {
        tenantAssertion: assertionA,
      });
      assert.equal(artifact.sha256Hex, packed.bundle.sha256Hex);

      // Tenant B CANNOT materialize Tenant A's overlay bundle (403)
      const crossTenantRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'X-REA-Tenant-Assertion': assertionB,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          stage: 'APPLY_EDITS',
          projectId: 'proj_b4',
          sourceApkSha256,
          stagingDirRelativePath: stagingRel,
          overlayArtifactId: artifact.artifactId,
        }),
      });
      assert.equal(crossTenantRes.status, 403);

      // Client-supplied overlayArtifactRelativePath spoof is stripped and rejected cleanly
      const spoofRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'X-REA-Tenant-Assertion': assertionA,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          stage: 'APPLY_EDITS',
          projectId: 'proj_b4',
          sourceApkSha256,
          stagingDirRelativePath: stagingRel,
          overlayArtifactRelativePath: artifact.relativePath,
        }),
      });
      assert.equal(spoofRes.status, 400);

      // Tenant A dispatches APPLY_EDITS via hostRebuildClient using tiny metadata envelope + overlayArtifactId
      const clientRes = await dispatchHostRebuildStage(
        {
          enabled: true,
          endpointUrl: baseUrl,
          bearerToken: TEST_BEARER,
        },
        'APPLY_EDITS',
        {
          projectId: 'proj_b4',
          sourceApkSha256,
          sourcePackageName: 'com.example.b4',
          sourceSigningCertSha256: null,
          revisions: [{ ...revLarge, content: '' }, { ...revOverwrite, content: '' }],
          signingProfile: {
            profileId: 'debug_b4',
            label: 'Batch 4 Debug',
            kind: 'DEBUG_TEST',
            certSha256: 'ab'.repeat(32),
            keyCustody: 'EPHEMERAL_USER_PROMPT',
          },
          overlayArtifactId: artifact.artifactId,
          overlayManifestSha256: packed.bundle.manifest.manifestDigestSha256,
        },
        {
          extraFields: { stagingDirRelativePath: stagingRel },
          fetchFn: (url, init) =>
            fetch(url, {
              ...init,
              headers: {
                ...(init?.headers as Record<string, string>),
                'X-REA-Tenant-Assertion': assertionA,
              },
            }),
        },
      );
      assert.equal(clientRes.ok, true, clientRes.ok ? '' : `${clientRes.code}: ${clientRes.message}`);
      if (!clientRes.ok) return;
      assert.equal(clientRes.output?.sha256Hex, packed.bundle.manifest.manifestDigestSha256);

      // Verify materialized bytes on disk
      const writtenLarge = readFileSync(path.join(stagingAbs, 'smali/com/example/LargePayload.smali'), 'utf8');
      assert.equal(writtenLarge.length, largeContent.length);
      assert.equal(sha256Hex(writtenLarge), sha256Hex(largeContent));
      assert.equal(readFileSync(path.join(stagingAbs, 'keep.txt'), 'utf8'), 'untouched');
      assert.equal(existsSync(path.join(stagingAbs, 'obsolete.txt')), false);

      // Provenance manifest MUST live outside stagingDir so apktool never packages it into output APK
      assert.equal(existsSync(path.join(stagingAbs, 'manifest.json')), false);
      assert.equal(existsSync(path.join(workspaceRoot, 'work/proj_b4/staging.rea_input_manifest.json')), true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('fails closed without mutating stagingDir on corrupted overlay payload or zip-bomb ratio', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'rea-b4-rollback-'));
    try {
      const stagingDir = path.join(tmpDir, 'staging');
      mkdirSync(stagingDir, { recursive: true });
      writeFileSync(path.join(stagingDir, 'keep.txt'), 'safe original', 'utf8');

      const sourceApkSha256 = sha256Hex('src_rb');
      const rev = makeRevision({
        artifactPath: 'keep.txt',
        content: 'corrupted update',
      });
      const packed = await buildOverlayBundleFromRevisions({
        projectId: 'proj_b4',
        snapshotId: 'snap_rb',
        sourceApkSha256,
        revisions: [rev],
      });
      assert.equal(packed.ok, true);
      if (!packed.ok) return;

      // Replace entry bytes with mismatched content inside ZIP while keeping original manifest
      const corruptedZip = zipSync({
        'manifest.json': strToU8(JSON.stringify(packed.bundle.manifest)),
        'entries/keep.txt': strToU8('evil tampered bytes'),
      });
      const badBundlePath = path.join(tmpDir, 'bad.zip');
      writeFileSync(badBundlePath, corruptedZip);

      const badRes = await materializeOverlayBundleAtomic({
        bundlePath: badBundlePath,
        stagingDir,
        projectId: 'proj_b4',
        sourceApkSha256,
      });
      assert.equal(badRes.ok, false);
      if (!badRes.ok) assert.ok(badRes.code === 'OVERLAY_SIZE_MISMATCH' || badRes.code === 'OVERLAY_SHA256_MISMATCH');
      // Original file MUST remain untouched!
      assert.equal(readFileSync(path.join(stagingDir, 'keep.txt'), 'utf8'), 'safe original');

      // Zip-bomb ratio rejection (200 KiB of zeroes compresses > 100x)
      const bombZip = zipSync({
        'manifest.json': strToU8(JSON.stringify(packed.bundle.manifest)),
        'entries/bomb.txt': new Uint8Array(200 * 1024),
      }, { level: 9 });
      const bombPath = path.join(tmpDir, 'bomb.zip');
      writeFileSync(bombPath, bombZip);
      const bombRes = await materializeOverlayBundleAtomic({
        bundlePath: bombPath,
        stagingDir,
        projectId: 'proj_b4',
        sourceApkSha256,
      });
      assert.equal(bombRes.ok, false);
      if (!bombRes.ok) assert.equal(bombRes.code, 'OVERLAY_ZIP_BOMB_DETECTED');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks and reconciles unknown/opaque binary APK entries verbatim', async () => {
    const baseApk = zipSync({
      'AndroidManifest.xml': strToU8('manifest-v1'),
      'classes.dex': strToU8('dex-v1'),
      'resources.arsc': strToU8('arsc-v1'),
      'custom_vendor/secret.bin': new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1, 2, 3]),
      'META-INF/services/com.example.Spi': strToU8('com.example.Impl'),
    });
    const goodCandApk = zipSync({
      'AndroidManifest.xml': strToU8('manifest-v1'),
      'classes.dex': strToU8('dex-v2'),
      'resources.arsc': strToU8('arsc-v1'),
      'custom_vendor/secret.bin': new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1, 2, 3]),
      'META-INF/services/com.example.Spi': strToU8('com.example.Impl'),
    });
    const droppedCandApk = zipSync({
      'AndroidManifest.xml': strToU8('manifest-v1'),
      'classes.dex': strToU8('dex-v2'),
      'resources.arsc': strToU8('arsc-v1'),
      'META-INF/services/com.example.Spi': strToU8('com.example.Impl'),
    });

    const baseInv = await extractApkInventory(baseApk);
    const goodInv = await extractApkInventory(goodCandApk);
    const droppedInv = await extractApkInventory(droppedCandApk);
    assert.equal(baseInv.ok && goodInv.ok && droppedInv.ok, true);
    if (!baseInv.ok || !goodInv.ok || !droppedInv.ok) return;

    const unknowns = collectUnknownBinaryEntryPaths(baseInv);
    assert.deepEqual(unknowns, ['META-INF/services/com.example.Spi', 'custom_vendor/secret.bin']);

    const manRes = await createCanonicalBuildInputManifest({
      projectId: 'proj_b4',
      snapshotId: 'snap_unk',
      sourceApkSha256: sha256Hex(baseApk),
      overlays: [],
      preservedUnknownPaths: unknowns,
    });
    assert.equal(manRes.ok, true);
    if (!manRes.ok) return;

    const goodRec = reconcileOverlayWithInventory(baseInv, goodInv, manRes.manifest);
    assert.equal(goodRec.allUnknownEntriesPreserved, true);
    assert.deepEqual(goodRec.droppedUnknownPaths, []);

    const badRec = reconcileOverlayWithInventory(baseInv, droppedInv, manRes.manifest);
    assert.equal(badRec.allUnknownEntriesPreserved, false);
    assert.deepEqual(badRec.droppedUnknownPaths, ['custom_vendor/secret.bin']);
  });
});
