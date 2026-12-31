import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHostRebuildServer } from '../../server/rebuild/hostServer.ts';
import {
  CodespaceWorkerError,
  deleteCodespaceArtifact,
  finalizeCodespaceUpload,
  getCodespaceArtifactMeta,
  initCodespaceUpload,
  isValidTransferId,
  isValidUploadFileName,
  openCodespaceArtifactDownload,
  uploadCodespaceChunk,
} from '../../server/codespaceWorkerClient.ts';
import {
  computeChunkRanges,
  downloadAndVerifyCodespaceArtifact,
  sanitizeApkFileName,
  sha256HexBytes,
  uploadApkBytesToCodespace,
} from '../features/github/codespacesArtifactBridge.ts';
import { evaluateToolPolicy } from '../features/ai/multiAgent/index.ts';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_SYSTEM_INSTRUCTION,
} from '../features/ai/reaAgentTools.ts';

describe('Batch 3: Automatic Chunked APK Upload/Download Bridge', () => {
  it('computes deterministic chunk ranges and sanitizes APK filenames safely', async () => {
    assert.deepEqual(computeChunkRanges(0, 1024), []);
    const ranges = computeChunkRanges(2500, 1024);
    assert.equal(ranges.length, 3);
    assert.deepEqual(ranges[0], { index: 0, start: 0, end: 1024, byteLength: 1024 });
    assert.deepEqual(ranges[1], { index: 1, start: 1024, end: 2048, byteLength: 1024 });
    assert.deepEqual(ranges[2], { index: 2, start: 2048, end: 2500, byteLength: 452 });

    assert.equal(sanitizeApkFileName('MovieBox v4.0.apk'), 'MovieBox_v4.0.apk');
    assert.equal(sanitizeApkFileName('../../etc/passwd.sh'), 'passwd.apk');
    assert.equal(sanitizeApkFileName('..bad..name.APK'), 'bad_name.apk');
    assert.equal(sanitizeApkFileName(''), 'input.apk');

    assert.equal(isValidTransferId('art_1234-abcd'), true);
    assert.equal(isValidTransferId('../evil'), false);
    assert.equal(isValidTransferId('a'), false);
    assert.equal(isValidUploadFileName('moviebox-v4.apk'), true);
    assert.equal(isValidUploadFileName('../moviebox.apk'), false);
    assert.equal(isValidUploadFileName('shell.sh'), false);

    const hash = await sha256HexBytes(new TextEncoder().encode('REA'));
    assert.match(hash, /^[a-f0-9]{64}$/);
  });

  it('rejects invalid transfer inputs before hitting the Codespace worker', async () => {
    await assert.rejects(
      () =>
        initCodespaceUpload('http://127.0.0.1:4100', 'tok_test', {
          projectId: 'proj_1',
          fileName: 'bad.sh',
          totalBytes: 128,
          expectedSha256: '0'.repeat(64),
        }),
      (err: unknown) => err instanceof CodespaceWorkerError && err.code === 'INVALID_INPUT',
    );
    await assert.rejects(
      () =>
        uploadCodespaceChunk('http://127.0.0.1:4100', 'tok_test', {
          uploadId: '../escape',
          chunkIndex: 0,
          data: new Uint8Array([1, 2, 3]),
        }),
      (err: unknown) => err instanceof CodespaceWorkerError && err.code === 'INVALID_INPUT',
    );
    await assert.rejects(
      () => finalizeCodespaceUpload('http://127.0.0.1:4100', 'tok_test', 'bad/id'),
      (err: unknown) => err instanceof CodespaceWorkerError && err.code === 'INVALID_INPUT',
    );
  });

  it('streams multi-chunk APK upload, Range download, metadata, verify, and delete end-to-end against hostServer', async () => {
    const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'rea-bridge-b3-'));
    const token = 'batch3_bridge_test_token';
    const { server } = createHostRebuildServer({
      bearerToken: token,
      workspaceRoot,
      probeToolchain: async () => ({
        deployed: true,
        toolchainVersion: 'test-1.0',
        tools: [],
      }),
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const workerUrl = `http://127.0.0.1:${port}`;

    try {
      // 3000 bytes split across 3 chunks of 1024 bytes (1024, 1024, 952)
      const apkBytes = new Uint8Array(3000);
      apkBytes.fill(0x42);
      apkBytes[0] = 0x50;
      apkBytes[1] = 0x4b;
      apkBytes[2] = 0x03;
      apkBytes[3] = 0x04;
      const expectedSha = await sha256HexBytes(apkBytes);

      const phases: string[] = [];
      let transientFailedOnce = false;

      const uploaded = await uploadApkBytesToCodespace(
        {
          projectId: 'proj_b3',
          fileName: 'MovieBox v4.apk',
          bytes: apkBytes,
          chunkSizeBytes: 1024,
          onProgress: (p) => phases.push(p.phase),
        },
        {
          initUpload: async (params) => {
            const upload = await initCodespaceUpload(workerUrl, token, params);
            return { ok: true, authSource: 'server_env', data: upload };
          },
          uploadChunk: async (params) => {
            // Simulate one transient 502 error on chunk 1 to verify automatic retry
            if (params.chunkIndex === 1 && !transientFailedOnce) {
              transientFailedOnce = true;
              return {
                ok: false,
                code: 'WORKER_UNREACHABLE',
                message: 'Temporary reset',
                status: 502,
              };
            }
            const upload = await uploadCodespaceChunk(workerUrl, token, {
              uploadId: params.uploadId,
              chunkIndex: params.chunkIndex,
              data: params.data,
              expectedChunkSha256: params.chunkSha256,
            });
            return { ok: true, authSource: 'server_env', data: upload };
          },
          finalizeUpload: async (uploadId) => {
            const artifact = await finalizeCodespaceUpload(workerUrl, token, uploadId);
            return { ok: true, authSource: 'server_env', data: artifact };
          },
        },
      );

      assert.equal(uploaded.ok, true);
      if (!uploaded.ok) return;
      assert.equal(transientFailedOnce, true, 'must have retried transient chunk failure');
      assert.equal(uploaded.chunkCount, 3);
      assert.equal(uploaded.sha256Hex, expectedSha);
      assert.equal(uploaded.artifact.byteSize, 3000);
      assert.equal(uploaded.artifact.fileName, 'MovieBox_v4.apk');
      assert.ok(phases.includes('hashing'));
      assert.ok(phases.includes('uploading'));
      assert.ok(phases.includes('finalizing'));
      assert.ok(phases.includes('done'));

      // Verify Range download works through server proxy client
      const rangeRes = await openCodespaceArtifactDownload(
        workerUrl,
        token,
        uploaded.artifact.artifactId,
        'bytes=0-3',
      );
      assert.equal(rangeRes.status, 206);
      assert.deepEqual(new Uint8Array(await rangeRes.arrayBuffer()), new Uint8Array([0x50, 0x4b, 0x03, 0x04]));

      // Full verified download via bridge
      const downloaded = await downloadAndVerifyCodespaceArtifact(
        {
          artifactId: uploaded.artifact.artifactId,
          expectedSha256: expectedSha,
        },
        {
          getArtifactMeta: async (id) => {
            const artifact = await getCodespaceArtifactMeta(workerUrl, token, id);
            return { ok: true, authSource: 'server_env', data: artifact };
          },
          getDownloadUrl: (id) => `${workerUrl}/v1/rebuild/artifacts/${encodeURIComponent(id)}/download`,
          getAuthHeaders: () => ({ Authorization: `Bearer ${token}` }),
        },
      );
      assert.equal(downloaded.ok, true);
      if (!downloaded.ok) return;
      assert.equal(downloaded.byteSize, 3000);
      assert.equal(downloaded.sha256Hex, expectedSha);
      assert.deepEqual(downloaded.bytes, apkBytes);

      // Mismatched expected SHA-256 must fail safely
      const tampered = await downloadAndVerifyCodespaceArtifact(
        {
          artifactId: uploaded.artifact.artifactId,
          expectedSha256: 'f'.repeat(64),
        },
        {
          getArtifactMeta: async (id) => {
            const artifact = await getCodespaceArtifactMeta(workerUrl, token, id);
            return { ok: true, authSource: 'server_env', data: artifact };
          },
          getDownloadUrl: (id) => `${workerUrl}/v1/rebuild/artifacts/${encodeURIComponent(id)}/download`,
          getAuthHeaders: () => ({ Authorization: `Bearer ${token}` }),
        },
      );
      assert.equal(tampered.ok, false);
      if (!tampered.ok) assert.equal(tampered.code, 'SHA256_MISMATCH');

      // Delete cleanup
      const deleted = await deleteCodespaceArtifact(workerUrl, token, uploaded.artifact.artifactId);
      assert.equal(deleted.deleted, true);
      await assert.rejects(
        () => getCodespaceArtifactMeta(workerUrl, token, uploaded.artifact.artifactId),
        (err: unknown) => err instanceof CodespaceWorkerError && err.status === 404,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('registers transfer tools and enforces Level 0–4 Team AI policy accurately', () => {
    const names = new Set(REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name));
    assert.ok(names.has('codespace_upload_active_apk'));
    assert.ok(names.has('codespace_download_artifact'));
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /codespace_upload_active_apk/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /codespace_download_artifact/);

    for (const toolName of ['codespace_upload_active_apk', 'codespace_download_artifact']) {
      for (const level of [0, 1, 2] as const) {
        const deny = evaluateToolPolicy({
          agentId: 'developer',
          toolName,
          arguments: {},
          autonomyLevel: level,
          taskReadOnly: false,
          runProjectId: 'proj_1',
        });
        assert.equal(deny.verdict, 'DENY', `${toolName} must be denied at level ${level}`);
      }
      const l3 = evaluateToolPolicy({
        agentId: 'developer',
        toolName,
        arguments: {},
        autonomyLevel: 3,
        taskReadOnly: false,
        runProjectId: 'proj_1',
      });
      assert.equal(l3.verdict, 'REQUIRE_APPROVAL', `${toolName} must require approval at level 3`);

      const l4Dev = evaluateToolPolicy({
        agentId: 'developer',
        toolName,
        arguments: {},
        autonomyLevel: 4,
        taskReadOnly: false,
        runProjectId: 'proj_1',
      });
      assert.equal(l4Dev.verdict, 'ALLOW', `${toolName} must auto-allow for developer at level 4`);

      const l4ReadOnly = evaluateToolPolicy({
        agentId: 'developer',
        toolName,
        arguments: {},
        autonomyLevel: 4,
        taskReadOnly: true,
        runProjectId: 'proj_1',
      });
      assert.equal(l4ReadOnly.verdict, 'DENY', `${toolName} must deny on read-only tasks at level 4`);

      const l4Reviewer = evaluateToolPolicy({
        agentId: 'reviewer',
        toolName,
        arguments: {},
        autonomyLevel: 4,
        taskReadOnly: false,
        runProjectId: 'proj_1',
      });
      assert.equal(l4Reviewer.verdict, 'DENY', `${toolName} must deny for reviewer at level 4`);
    }
  });
});
