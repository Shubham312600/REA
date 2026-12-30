import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  createHostArtifactStore,
  resolveSafeContainedPath,
} from '../../server/rebuild/artifactStore';
import { createHostRebuildServer } from '../../server/rebuild/hostServer';
import {
  createHostStageExecutor,
  parseApksignerVerifyOutput,
  parseSigningProfilesFromEnv,
} from '../../server/rebuild/stageExecutor';
import type { HostToolchainProbe } from '../../server/rebuild/toolchainRunner';

const SHA_ZEROS = '0'.repeat(64);
const CERT_DIGEST = 'ab'.repeat(32);

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeDeployedProbe(): HostToolchainProbe {
  return {
    deployed: true,
    availableToolNames: ['java', 'aapt2', 'apktool', 'smali', 'baksmali', 'zipalign', 'apksigner'],
    tools: [
      { name: 'java', binary: '/usr/bin/java', available: true, version: 'openjdk 17' },
      { name: 'aapt2', binary: '/opt/aapt2', available: true, version: 'aapt2 2.19' },
      { name: 'apktool', binary: '/usr/local/bin/apktool', available: true, version: '2.10.0' },
      { name: 'baksmali', binary: '/usr/local/bin/baksmali', available: true, version: '2.5.2' },
      { name: 'smali', binary: '/usr/local/bin/smali', available: true, version: '2.5.2' },
      { name: 'zipalign', binary: '/opt/zipalign', available: true, version: 'zipalign' },
      { name: 'apksigner', binary: '/opt/apksigner', available: true, version: '0.9' },
    ],
    toolchain: {
      profileId: 'linux-android-build-tools',
      aapt2Version: 'aapt2 2.19',
      baksmaliVersion: '2.5.2',
      zipalignVersion: 'zipalign',
      apksignerVersion: '0.9',
      jdkVersion: 'openjdk 17',
      deployed: true,
    },
  };
}

describe('Batch 1 — Host Rebuild Worker Completion (server/rebuild/)', () => {
  it('enforces symlink-safe containment in resolveSafeContainedPath', () => {
    const base = makeTempDir('rea-contain-base-');
    const outside = makeTempDir('rea-contain-out-');
    try {
      const linkPath = path.join(base, 'escape');
      symlinkSync(outside, linkPath);

      assert.equal(resolveSafeContainedPath(base, 'normal/file.apk'), path.join(base, 'normal/file.apk'));
      assert.equal(resolveSafeContainedPath(base, '../outside.apk'), null);
      assert.equal(resolveSafeContainedPath(base, '/etc/passwd'), null);
      assert.equal(resolveSafeContainedPath(base, 'escape/secret.txt'), null);
      assert.equal(resolveSafeContainedPath(base, 'escape/nested/newfile.txt'), null);
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('handles chunked upload (out-of-order), SHA-256 verification, owner isolation, TTL expiry, and cleanup', async () => {
    const workspaceRoot = makeTempDir('rea-art-store-');
    let now = 1_700_000_000_000;
    try {
      const store = createHostArtifactStore({
        workspaceRoot,
        maxChunkBytes: 2048,
        clock: () => now,
      });

      const payload = Buffer.alloc(2500, 0x42);
      payload.write('PK\x03\x04', 0, 'binary');
      const expectedSha = sha256(payload);

      const init = store.initUpload({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        fileName: 'sample.apk',
        totalBytes: payload.byteLength,
        expectedSha256: expectedSha,
        chunkSizeBytes: 1024,
        ttlMs: 60_000,
      });
      assert.equal(init.ok, true);
      if (!init.ok) return;

      const chunk0 = payload.subarray(0, 1024);
      const chunk1 = payload.subarray(1024, 2048);
      const chunk2 = payload.subarray(2048);

      // Bad chunk hash fails closed.
      const badChunk = store.writeUploadChunk({
        ownerId: 'owner_a',
        uploadId: init.data.uploadId,
        chunkIndex: 0,
        data: chunk0,
        expectedChunkSha256: SHA_ZEROS,
      });
      assert.equal(badChunk.ok, false);
      if (!badChunk.ok) assert.equal(badChunk.code, 'CHUNK_SHA256_MISMATCH');

      // Cross-owner write is denied.
      const wrongOwner = store.writeUploadChunk({
        ownerId: 'owner_b',
        uploadId: init.data.uploadId,
        chunkIndex: 0,
        data: chunk0,
      });
      assert.equal(wrongOwner.ok, false);
      if (!wrongOwner.ok) assert.equal(wrongOwner.status, 403);

      // Upload chunks out of order (2, 0, 1).
      assert.equal(store.writeUploadChunk({ ownerId: 'owner_a', uploadId: init.data.uploadId, chunkIndex: 2, data: chunk2, expectedChunkSha256: sha256(chunk2) }).ok, true);
      assert.equal(store.writeUploadChunk({ ownerId: 'owner_a', uploadId: init.data.uploadId, chunkIndex: 0, data: chunk0, expectedChunkSha256: sha256(chunk0) }).ok, true);
      // Finalize before chunk 1 returns 409.
      const premature = await store.finalizeUpload({ ownerId: 'owner_a', uploadId: init.data.uploadId });
      assert.equal(premature.ok, false);
      if (!premature.ok) assert.equal(premature.code, 'MISSING_CHUNKS');

      assert.equal(store.writeUploadChunk({ ownerId: 'owner_a', uploadId: init.data.uploadId, chunkIndex: 1, data: chunk1, expectedChunkSha256: sha256(chunk1) }).ok, true);
      const finalized = await store.finalizeUpload({ ownerId: 'owner_a', uploadId: init.data.uploadId });
      assert.equal(finalized.ok, true);
      if (!finalized.ok) return;
      assert.equal(finalized.data.sha256Hex, expectedSha);
      assert.equal(finalized.data.byteSize, payload.byteLength);

      // Cross-owner metadata access is forbidden.
      const denyMeta = store.getArtifact(finalized.data.artifactId, 'owner_b');
      assert.equal(denyMeta.ok, false);
      if (!denyMeta.ok) assert.equal(denyMeta.status, 403);

      // TTL expiry cleans up artifact.
      now += 61_000;
      const expired = store.getArtifact(finalized.data.artifactId, 'owner_a');
      assert.equal(expired.ok, false);
      assert.equal(store.getWorkspaceCounts().artifacts, 0);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('executes APPLY_EDITS atomically, verifies hashes, and blocks forbidden paths/extensions', async () => {
    const workspaceRoot = makeTempDir('rea-apply-edits-');
    try {
      const executor = createHostStageExecutor({
        workspaceRoot,
        probeToolchain: async () => makeDeployedProbe(),
      });

      const xmlContent = '<resources><string name="app_name">Patched</string></resources>';
      const xmlHash = sha256(xmlContent);
      const oldPath = path.join(workspaceRoot, 'stage/res/raw/old.txt');
      mkdirSync(path.dirname(oldPath), { recursive: true });
      writeFileSync(oldPath, 'obsolete');

      const applyRes = await executor({
        stage: 'APPLY_EDITS',
        projectId: 'proj_e1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          stagingDirRelativePath: 'stage',
          edits: [
            { targetPath: 'res/values/strings.xml', contentUtf8: xmlContent, expectedSha256: xmlHash },
            { targetPath: 'res/raw/old.txt', mode: 'delete' },
          ],
        },
      });
      assert.equal(applyRes.ok, true);
      if (!applyRes.ok) return;
      assert.equal(applyRes.data.output?.appliedCount, 1);
      assert.equal(applyRes.data.output?.deletedCount, 1);
      assert.equal(readFileSync(path.join(workspaceRoot, 'stage/res/values/strings.xml'), 'utf8'), xmlContent);
      assert.equal(existsSync(oldPath), false);

      // Rejects stale META-INF signatures and keystore extensions.
      const sigAttempt = await executor({
        stage: 'APPLY_EDITS',
        projectId: 'proj_e1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          stagingDirRelativePath: 'stage',
          edits: [{ targetPath: 'META-INF/CERT.RSA', contentUtf8: 'bad', expectedSha256: sha256('bad') }],
        },
      });
      assert.equal(sigAttempt.ok, false);
      if (!sigAttempt.ok) assert.equal(sigAttempt.code, 'FORBIDDEN_SIGNATURE_ENTRY');

      const ksAttempt = await executor({
        stage: 'APPLY_EDITS',
        projectId: 'proj_e1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          stagingDirRelativePath: 'stage',
          edits: [{ targetPath: 'assets/debug.jks', contentUtf8: 'bad', expectedSha256: sha256('bad') }],
        },
      });
      assert.equal(ksAttempt.ok, false);
      if (!ksAttempt.ok) assert.equal(ksAttempt.code, 'FORBIDDEN_EDIT_EXTENSION');

      // Rejects SHA-256 mismatch.
      const mismatch = await executor({
        stage: 'APPLY_EDITS',
        projectId: 'proj_e1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          stagingDirRelativePath: 'stage',
          edits: [{ targetPath: 'res/values/strings.xml', contentUtf8: 'changed', expectedSha256: SHA_ZEROS }],
        },
      });
      assert.equal(mismatch.ok, false);
      if (!mismatch.ok) assert.equal(mismatch.code, 'EDIT_SHA256_MISMATCH');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('runs 16 KiB ZIPALIGN with verify, SIGN_APK with env:<VAR> custody, and VERIFY_OUTPUT cert parsing', async () => {
    const workspaceRoot = makeTempDir('rea-stages-exec-');
    const calls: Array<{ binary: string; args: string[] }> = [];
    const secretPasswordValue = 'never_appear_in_args_123!';

    try {
      const parsedProfiles = parseSigningProfilesFromEnv(
        JSON.stringify([
          {
            profileId: 'prof_server',
            keystorePath: '/etc/rea/keys/release.jks',
            keyAlias: 'rea_key',
            passwordEnvVar: 'REA_TEST_KS_PASS',
          },
          {
            // Must be ignored because inline password is forbidden.
            profileId: 'prof_bad',
            keystorePath: '/tmp/bad.jks',
            keyAlias: 'bad',
            passwordEnvVar: 'REA_TEST_KS_PASS',
            password: 'inline_forbidden_value',
          },
        ]),
      );
      assert.equal(parsedProfiles.length, 1);
      assert.equal(parsedProfiles[0].profileId, 'prof_server');

      const verifyText = [
        'Verifies',
        'Verified using v1 scheme (JAR signing): true',
        'Verified using v2 scheme (APK Signature Scheme v2): true',
        'Verified using v3 scheme (APK Signature Scheme v3): true',
        `Signer #1 certificate SHA-256 digest: ${CERT_DIGEST}`,
      ].join('\n');
      const parsedVerify = parseApksignerVerifyOutput(verifyText);
      assert.equal(parsedVerify.signerCertSha256, CERT_DIGEST);
      assert.deepEqual(parsedVerify.schemesApplied, ['v1', 'v2', 'v3']);

      const executor = createHostStageExecutor({
        workspaceRoot,
        probeToolchain: async () => makeDeployedProbe(),
        signingProfiles: parsedProfiles,
        env: { REA_TEST_KS_PASS: secretPasswordValue },
        execTool: async (binary, args) => {
          calls.push({ binary, args });
          if (binary === '/opt/apksigner' && args[0] === 'verify') {
            return { stdout: verifyText, stderr: '' };
          }
          return { stdout: 'ok', stderr: '' };
        },
      });

      // ZIPALIGN defaults to 16 KiB (-P 16) and runs independent verify (-c -v -P 16 4).
      const zipRes = await executor({
        stage: 'ZIPALIGN',
        projectId: 'proj_z1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          inputApkRelativePath: 'work/unsigned.apk',
          outputApkRelativePath: 'work/aligned.apk',
        },
      });
      assert.equal(zipRes.ok, true);
      assert.deepEqual(calls[0].args.slice(0, 4), ['-f', '-P', '16', '4']);
      assert.deepEqual(calls[1].args.slice(0, 5), ['-c', '-v', '-P', '16', '4']);
      if (zipRes.ok) {
        assert.equal(zipRes.data.output?.alignNative16Kb, true);
        assert.equal(zipRes.data.output?.alignmentVerified, true);
      }

      // Unknown signing profile fails closed with 501.
      const unknownProf = await executor({
        stage: 'SIGN_APK',
        projectId: 'proj_z1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          inputApkRelativePath: 'work/aligned.apk',
          outputApkRelativePath: 'work/signed.apk',
          signingProfileId: 'prof_unknown',
        },
      });
      assert.equal(unknownProf.ok, false);
      if (!unknownProf.ok) assert.equal(unknownProf.status, 501);

      // Configured signing profile uses env:<VAR> (never plaintext password) and verifies output.
      calls.length = 0;
      const signRes = await executor({
        stage: 'SIGN_APK',
        projectId: 'proj_z1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          inputApkRelativePath: 'work/aligned.apk',
          outputApkRelativePath: 'work/signed.apk',
          signingProfileId: 'prof_server',
        },
      });
      assert.equal(signRes.ok, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].args.includes('env:REA_TEST_KS_PASS'), true);
      assert.equal(calls[0].args.join(' ').includes(secretPasswordValue), false);
      assert.equal(calls[1].args[0], 'verify');
      if (signRes.ok) {
        assert.equal(signRes.data.output?.signerCertSha256, CERT_DIGEST);
        assert.deepEqual(signRes.data.output?.schemesApplied, ['v1', 'v2', 'v3']);
      }

      // VERIFY_OUTPUT runs apksigner verify and zipalign -c check.
      calls.length = 0;
      const verRes = await executor({
        stage: 'VERIFY_OUTPUT',
        projectId: 'proj_z1',
        sourceApkSha256: SHA_ZEROS,
        payload: { targetApkRelativePath: 'work/signed.apk' },
      });
      assert.equal(verRes.ok, true);
      assert.equal(calls.length, 2);
      if (verRes.ok) {
        assert.equal(verRes.data.output?.signatureVerifiedIndependently, true);
        assert.equal(verRes.data.output?.zipAligned, true);
        assert.equal(verRes.data.output?.signerCertSha256, CERT_DIGEST);
      }

      // Fails closed when zipalign verification throws.
      const failingVerifyExec = createHostStageExecutor({
        workspaceRoot,
        probeToolchain: async () => makeDeployedProbe(),
        execTool: async (_binary, args) => {
          if (args[0] === '-c') throw new Error('alignment failed at offset 12');
          return { stdout: 'ok', stderr: '' };
        },
      });
      const failedZip = await failingVerifyExec({
        stage: 'ZIPALIGN',
        projectId: 'proj_z1',
        sourceApkSha256: SHA_ZEROS,
        payload: {
          inputApkRelativePath: 'work/unsigned.apk',
          outputApkRelativePath: 'work/bad.apk',
        },
      });
      assert.equal(failedZip.ok, false);
      if (!failedZip.ok) assert.equal(failedZip.code, 'ALIGNMENT_VERIFICATION_FAILED');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('serves end-to-end chunked upload, Range download, DELETE, and APPLY_EDITS over loopback HTTP', async () => {
    const workspaceRoot = makeTempDir('rea-http-b1-');
    const token = 'batch1_http_test_token';
    const { server } = createHostRebuildServer({
      bearerToken: token,
      workspaceRoot,
      probeToolchain: async () => makeDeployedProbe(),
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const authHeaders = { Authorization: `Bearer ${token}` };

    try {
      const bytes = Buffer.alloc(1500, 0x55);
      bytes.write('PK\x03\x04REA', 0, 'binary');
      const fullSha = sha256(bytes);

      // /health exposes flags without secrets.
      const healthRes = await fetch(`${baseUrl}/health`);
      const healthJson = (await healthRes.json()) as { artifactTransferEnabled: boolean; signingProfilesConfigured: boolean };
      assert.equal(healthJson.artifactTransferEnabled, true);
      assert.equal(healthJson.signingProfilesConfigured, false);

      // 1. Init chunked upload
      const initRes = await fetch(`${baseUrl}/v1/rebuild/uploads`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'proj_http',
          fileName: 'input.apk',
          totalBytes: bytes.byteLength,
          chunkSizeBytes: 1024,
          expectedSha256: fullSha,
        }),
      });
      assert.equal(initRes.status, 201);
      const initBody = (await initRes.json()) as { upload: { uploadId: string } };
      const uploadId = initBody.upload.uploadId;

      // 2. Upload chunk 0 and chunk 1
      const c0 = bytes.subarray(0, 1024);
      const c1 = bytes.subarray(1024);
      const up0 = await fetch(`${baseUrl}/v1/rebuild/uploads/${uploadId}/chunks/0`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/octet-stream', 'X-Chunk-Sha256': sha256(c0) },
        body: c0,
      });
      assert.equal(up0.status, 200);
      const up1 = await fetch(`${baseUrl}/v1/rebuild/uploads/${uploadId}/chunks/1`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/octet-stream', 'X-Chunk-Sha256': sha256(c1) },
        body: c1,
      });
      assert.equal(up1.status, 200);

      // 3. Finalize upload
      const finRes = await fetch(`${baseUrl}/v1/rebuild/uploads/${uploadId}/finalize`, {
        method: 'POST',
        headers: authHeaders,
      });
      assert.equal(finRes.status, 201);
      const finBody = (await finRes.json()) as { artifact: { artifactId: string; sha256Hex: string } };
      assert.equal(finBody.artifact.sha256Hex, fullSha);
      const artifactId = finBody.artifact.artifactId;

      // 4. Full download
      const dlRes = await fetch(`${baseUrl}/v1/rebuild/artifacts/${artifactId}/download`, { headers: authHeaders });
      assert.equal(dlRes.status, 200);
      assert.equal(dlRes.headers.get('x-artifact-sha256'), fullSha);
      const dlBytes = Buffer.from(await dlRes.arrayBuffer());
      assert.equal(dlBytes.equals(bytes), true);

      // 5. Partial Range download (206)
      const rangeRes = await fetch(`${baseUrl}/v1/rebuild/artifacts/${artifactId}/download`, {
        headers: { ...authHeaders, Range: 'bytes=0-6' },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get('content-range'), `bytes 0-6/${bytes.byteLength}`);
      const rangeText = await rangeRes.text();
      assert.equal(rangeText, 'PK\x03\x04REA');

      // 6. Stage APPLY_EDITS via HTTP
      const editText = '<resources><string name="k">v</string></resources>';
      const stageRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stage: 'APPLY_EDITS',
          projectId: 'proj_http',
          sourceApkSha256: fullSha,
          stagingDirRelativePath: 'work/stage_http',
          edits: [{ targetPath: 'res/values/strings.xml', contentUtf8: editText, expectedSha256: sha256(editText) }],
        }),
      });
      assert.equal(stageRes.status, 200);

      // 7. DELETE artifact removes it cleanly
      const delRes = await fetch(`${baseUrl}/v1/rebuild/artifacts/${artifactId}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      assert.equal(delRes.status, 200);
      const afterDel = await fetch(`${baseUrl}/v1/rebuild/artifacts/${artifactId}`, { headers: authHeaders });
      assert.equal(afterDel.status, 404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
