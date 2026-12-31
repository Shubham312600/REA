import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  REMOTE_COMPILE_RESOURCES_LABEL,
  downloadVerifiedRebuildApk,
  sanitizeDownloadApkFileName,
} from '../features/apkBuild/sharedRebuildClient.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('Rebuild Batch 5 — Streaming Verified APK Download & UI Wiring', () => {
  it('sanitizes APK download filenames and keeps remote compileResources label honest', () => {
    assert.equal(sanitizeDownloadApkFileName('../../evil/app-signed.apk'), 'app-signed.apk');
    assert.equal(sanitizeDownloadApkFileName('my app (1)'), 'my_app__1_.apk');
    assert.match(REMOTE_COMPILE_RESOURCES_LABEL, /remote build worker/i);
  });

  it('streams verified APK bytes, checks size & SHA-256, and discards corrupt payloads', async () => {
    const goodBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);
    const goodSha = sha256(goodBytes);
    const saved: Array<{ name: string; bytes: Uint8Array }> = [];
    const progress: number[] = [];

    const okRes = await downloadVerifiedRebuildApk(
      'bld_stream_1',
      { fileName: '../signed.apk', sha256Hex: goodSha, byteSize: goodBytes.byteLength },
      {
        fetchImpl: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(goodBytes.slice(0, 4));
                controller.enqueue(goodBytes.slice(4));
                controller.close();
              },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/vnd.android.package-archive',
                'content-length': String(goodBytes.byteLength),
                'x-rea-artifact-sha256': goodSha,
              },
            },
          ),
        onProgress: (loaded) => progress.push(loaded),
        saveFile: (name, bytes) => saved.push({ name, bytes }),
      },
    );
    assert.equal(okRes.ok, true);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.name, 'signed.apk');
    assert.equal(progress[progress.length - 1], goodBytes.byteLength);

    // Corrupted bytes MUST be rejected and NOT saved
    const savedBad: unknown[] = [];
    const badRes = await downloadVerifiedRebuildApk(
      'bld_stream_bad',
      { fileName: 'signed.apk', sha256Hex: goodSha, byteSize: goodBytes.byteLength },
      {
        fetchImpl: async () =>
          new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9, 9, 9]), {
            status: 200,
            headers: { 'content-length': String(goodBytes.byteLength) },
          }),
        saveFile: (name, bytes) => savedBad.push({ name, bytes }),
      },
    );
    assert.equal(badRes.ok, false);
    if (!badRes.ok) assert.equal(badRes.code, 'SHA256_MISMATCH');
    assert.equal(savedBad.length, 0);

    // Header digest mismatch fails immediately
    const hdrBad = await downloadVerifiedRebuildApk(
      'bld_stream_hdr',
      { fileName: 'signed.apk', sha256Hex: goodSha, byteSize: goodBytes.byteLength },
      {
        fetchImpl: async () =>
          new Response(goodBytes, {
            status: 200,
            headers: { 'x-rea-artifact-sha256': 'f'.repeat(64) },
          }),
        saveFile: (name, bytes) => savedBad.push({ name, bytes }),
      },
    );
    assert.equal(hdrBad.ok, false);
    if (!hdrBad.ok) assert.equal(hdrBad.code, 'HEADER_DIGEST_MISMATCH');
    assert.equal(savedBad.length, 0);
  });

  it('wires server streaming download and SharedRebuildJobsBar across Build Studio, Chat AI, and Team AI', () => {
    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /openCodespaceArtifactDownload\(/);
    assert.match(serverSrc, /X-REA-Artifact-Sha256/);
    assert.match(serverSrc, /X-REA-Signer-Cert-Sha256/);
    assert.match(serverSrc, /application\/vnd\.android\.package-archive/);
    assert.match(serverSrc, /WORKER_DOWNLOAD_UNAVAILABLE/);

    for (const file of [
      'src/components/apkBuild/BuildStudioPanel.tsx',
      'src/components/ai/MultiAgentControlRoom.tsx',
      'src/screens/AiScreen.tsx',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      assert.match(src, /SharedRebuildJobsBar/, `${file} must wire SharedRebuildJobsBar`);
    }
  });
});
