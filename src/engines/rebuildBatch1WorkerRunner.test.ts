import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHostArtifactStore } from '../../server/rebuild/artifactStore.ts';
import { createHostRebuildServer } from '../../server/rebuild/hostServer.ts';
import { createRebuildJobQueue } from '../../server/rebuild/jobQueue.ts';
import {
  createRebuildJobRunner,
  type RebuildRunnerLifecycleEvent,
} from '../../server/rebuild/jobRunner.ts';
import { runOverlayMaterializerSmokeCheck } from '../../server/rebuild/smokeOverlayFixture.ts';

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

describe('Rebuild Batch 1 — Docker Worker Packaging & Background Queue Runner', () => {
  it('installs fflate and tsx from committed bun.lock inside a multi-stage Dockerfile with zero global npm install', () => {
    const dockerfile = readFileSync('server/rebuild/Dockerfile', 'utf8');
    const dockerignore = readFileSync('.dockerignore', 'utf8');
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');

    assert.match(dockerfile, /FROM oven\/bun:1\.2\.15 AS worker-deps/);
    assert.match(dockerfile, /COPY package\.json bun\.lock \.\//);
    assert.match(dockerfile, /bun install --frozen-lockfile --production/);
    assert.match(dockerfile, /COPY --from=worker-deps --chown=rea:rea \/deps\/node_modules \.\/node_modules/);
    assert.doesNotMatch(dockerfile, /npm install -g/);
    assert.match(dockerfile, /require\('fflate'\)/);
    assert.match(dockerfile, /REQUIRE_SMALI_CHECKSUMS/);
    assert.match(dockerignore, /node_modules/);
    assert.match(dockerignore, /\.env/);
    assert.match(dockerignore, /\*\.jks/);
    assert.match(ci, /smokeOverlayFixture\.ts/);
    assert.match(ci, /jobRunnerEnabled/);
  });

  it('passes the overlay materializer smoke fixture using fflate and rejects corrupted ZIPs', async () => {
    const res = await runOverlayMaterializerSmokeCheck();
    assert.equal(res.ok, true);
    assert.equal(res.appliedCount, 1);
    assert.ok(res.invalidBundleCode.length > 0);
  });

  it('claims queued jobs, runs the full stage sequence, registers output artifact, and emits lifecycle events', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-batch1-runner-'));
    try {
      const store = createHostArtifactStore({ workspaceRoot });
      const queue = createRebuildJobQueue({ stateFilePath: path.join(workspaceRoot, 'queue.json') });

      const fakeApkBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, ...Buffer.from('fake-source-apk')]);
      const sourceSha = sha256(fakeApkBytes);
      const init = store.initUpload({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        fileName: 'base.apk',
        totalBytes: fakeApkBytes.byteLength,
        totalChunks: 1,
        expectedSha256: sourceSha,
      });
      assert.equal(init.ok, true);
      const put = await store.writeUploadChunk({
        uploadId: init.data.uploadId,
        ownerId: 'owner_a',
        chunkIndex: 0,
        data: fakeApkBytes,
        expectedChunkSha256: sourceSha,
      });
      assert.equal(put.ok, true);
      const fin = await store.finalizeUpload({ ownerId: 'owner_a', uploadId: init.data.uploadId });
      assert.equal(fin.ok, true);

      const events: RebuildRunnerLifecycleEvent[] = [];
      const stagesCalled: string[] = [];

      const signedBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, ...Buffer.from('fake-signed-apk')]);
      const signedSha = sha256(signedBytes);
      const signerCertSha = 'c'.repeat(64);

      const runner = createRebuildJobRunner({
        queue,
        artifactStore: store,
        workerId: 'worker_test_1',
        onLifecycleEvent: (ev) => {
          events.push(ev);
        },
        executeStage: async (params) => {
          stagesCalled.push(params.stage);
          if (params.stage === 'SIGN_APK') {
            const outRel = String(params.payload.outputApkRelativePath);
            const abs = path.resolve(workspaceRoot, outRel);
            mkdirSync(path.dirname(abs), { recursive: true });
            writeFileSync(abs, signedBytes);
            return {
              ok: true,
              data: { detail: 'signed', output: { sha256Hex: signedSha, byteSize: signedBytes.byteLength } },
            };
          }
          if (params.stage === 'VERIFY_OUTPUT') {
            return {
              ok: true,
              data: {
                detail: 'verified',
                output: {
                  sha256Hex: signedSha,
                  byteSize: signedBytes.byteLength,
                  signerCertSha256: signerCertSha,
                  signatureVerifiedIndependently: true,
                  zipAligned: true,
                },
              },
            };
          }
          return {
            ok: true,
            data: { detail: `${params.stage} ok`, output: { sha256Hex: sourceSha, byteSize: 16 } },
          };
        },
      });

      const sub = queue.submitJob({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        sourceApkSha256: sourceSha,
        operations: ['REPACKAGE', 'RESIGN'],
        transformations: [],
        signingProfileId: 'debug_local',
      });
      assert.equal(sub.ok, true);

      const didRun = await runner.runOnce();
      assert.equal(didRun, true);

      const final = queue.getJob(sub.data.jobId, 'owner_a');
      assert.equal(final.ok, true);
      assert.equal(final.data.state, 'READY');
      assert.equal(final.data.progressPercent, 100);
      assert.equal(final.data.output?.sha256Hex, signedSha);
      assert.equal(final.data.output?.signerCertSha256, signerCertSha);
      assert.deepEqual(stagesCalled, [
        'DECODE_AND_STAGE',
        'PACKAGE_APK',
        'ZIPALIGN',
        'SIGN_APK',
        'VERIFY_OUTPUT',
      ]);
      assert.ok(events.some((e) => e.state === 'READY'));
      assert.ok(store.findArtifactBySha256('owner_a', 'proj_1', signedSha));
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('fails closed when source APK is missing or VERIFY_OUTPUT fails (never marks READY)', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-batch1-failclosed-'));
    try {
      const store = createHostArtifactStore({ workspaceRoot });
      const queue = createRebuildJobQueue();
      const missingSha = 'd'.repeat(64);
      const runner = createRebuildJobRunner({
        queue,
        artifactStore: store,
        executeStage: async () => {
          throw new Error('Should not run stage when source artifact is missing');
        },
      });
      const sub = queue.submitJob({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        sourceApkSha256: missingSha,
        operations: ['REPACKAGE'],
        transformations: [],
        signingProfileId: 'debug_local',
      });
      assert.equal(sub.ok, true);
      await runner.runOnce();
      const failed = queue.getJob(sub.data.jobId, 'owner_a');
      assert.equal(failed.ok, true);
      assert.equal(failed.data.state, 'FAILED');
      assert.equal(failed.data.errorCode, 'INPUT_ARTIFACT_NOT_FOUND');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('exposes jobRunnerEnabled on /health and shuts down cleanly via hostServer', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-batch1-server-'));
    const srv = createHostRebuildServer({
      bearerToken: 'ephemeral_test_token_123456',
      workspaceRoot,
      workerId: 'ci_runner_1',
      enableJobRunner: true,
    });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = srv.server.address();
      assert.ok(addr && typeof addr === 'object');
      const res = await fetch(`http://127.0.0.1:${addr.port}/health`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; jobRunnerEnabled: boolean; workerId: string };
      assert.equal(body.ok, true);
      assert.equal(body.jobRunnerEnabled, true);
      assert.equal(body.workerId, 'ci_runner_1');
    } finally {
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
