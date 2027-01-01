import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createHostArtifactStore } from '../../server/rebuild/artifactStore.ts';
import { createLifecycleCallbackPoster } from '../../server/rebuild/hostServer.ts';
import { createRebuildJobQueue } from '../../server/rebuild/jobQueue.ts';
import { createRebuildJobRunner } from '../../server/rebuild/jobRunner.ts';
import { createHostStageExecutor } from '../../server/rebuild/stageExecutor.ts';
import { createRebuildDispatcher } from '../../server/multiAgent/rebuildDispatcher.ts';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';

const SRC_SHA = '1'.repeat(64);
const CERT_SHA = '2'.repeat(64);
const OUT_SHA = '3'.repeat(64);

describe('v2.1.32 Audit Fixes — Download Assertion, Worker Contracts, Callbacks & Unblocking', () => {
  it('calls signTenantAssertion with an object payload in server.ts streaming download route', () => {
    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.doesNotMatch(serverSrc, /signTenantAssertion\s*\(\s*auth\.tenantOwnerId\s*,/);
    assert.match(serverSrc, /signTenantAssertion\(\{\s*secret:\s*tenantSecret,\s*tenantId:\s*auth\.tenantOwnerId,\s*buildId,\s*\}\)/);
  });

  it('forwards callbackUrl from rebuildDispatcher and delivers monotonic authenticated callbacks from hostServer poster', async () => {
    let submittedBody: Record<string, unknown> | null = null;
    const dispatcher = createRebuildDispatcher({
      workerBaseUrl: 'https://worker.example.com',
      bearerToken: 'tok_worker_123456',
      tenantSigningSecret: 'tenant_secret_1234567890',
      callbackBaseUrl: 'https://api.example.com',
      fetchImpl: async (_url, init) => {
        submittedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true, job: { jobId: 'rbj_cb_1' } }), { status: 201 });
      },
    });
    const service = createSharedApkRebuildService({
      onStartWorkerJob: async (rec) => {
        const res = await dispatcher.submitToWorker(rec);
        return res.dispatched && res.workerJobId ? { workerJobId: res.workerJobId } : null;
      },
    });
    const started = await service.startApkRebuild(
      { projectId: 'proj_cb', sourceApkSha256: SRC_SHA, initiatedBy: 'chat_ai' },
      't_cb_owner',
    );
    assert.equal(started.ok, true);
    if (!started.ok) return;
    assert.equal(
      submittedBody?.['callbackUrl'],
      `https://api.example.com/api/rebuild-jobs/${encodeURIComponent(started.data.build.buildId)}/events`,
    );

    const posted: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
    const poster = createLifecycleCallbackPoster({
      callbackToken: 'cb_secret_987654',
      fetchImpl: async (url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        posted.push({
          url: String(url),
          auth: headers.Authorization ?? '',
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await poster({
      eventId: 'ev_1',
      jobId: 'rbj_cb_1',
      ownerId: 't_cb_owner',
      projectId: 'proj_cb',
      attempt: 1,
      state: 'VALIDATING',
      progressPercent: 5,
      detail: 'claimed',
      workerId: 'w1',
      timestampIso: new Date().toISOString(),
      externalBuildId: started.data.build.buildId,
      callbackUrl: String(submittedBody?.['callbackUrl']),
    });
    await poster({
      eventId: 'ev_2',
      jobId: 'rbj_cb_1',
      ownerId: 't_cb_owner',
      projectId: 'proj_cb',
      attempt: 1,
      state: 'BUILDING',
      stage: 'PACKAGE_APK',
      progressPercent: 40,
      detail: 'packaging',
      workerId: 'w1',
      timestampIso: new Date().toISOString(),
      externalBuildId: started.data.build.buildId,
      callbackUrl: String(submittedBody?.['callbackUrl']),
    });
    assert.equal(posted.length, 2);
    assert.equal(posted[0]?.auth, 'Bearer cb_secret_987654');
    assert.equal(posted[0]?.body.sequence, 1);
    assert.equal(posted[0]?.body.status, 'WORKER_ACCEPTED');
    assert.equal(posted[1]?.body.sequence, 2);
    assert.equal(posted[1]?.body.status, 'RUNNING');
  });

  it('fails closed with MISSING_TRANSFORM_PAYLOAD when only metadata transformations exist, and runs REBUILD_RESOURCES for resource edits', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-v2132-runner-'));
    try {
      const store = createHostArtifactStore({ workspaceRoot: tmp });
      const srcPath = path.join(tmp, 'src.apk');
      fs.writeFileSync(srcPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]));
      const reg = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_a',
        projectId: 'proj_r',
        relativePath: 'src.apk',
      });
      assert.equal(reg.ok, true);
      if (!reg.ok) return;

      const stages: string[] = [];
      const queue = createRebuildJobQueue({
        toolchain: {
          profileId: 'test',
          aapt2Version: '35',
          baksmaliVersion: '2.5.2',
          zipalignVersion: '35',
          apksignerVersion: '35',
          jdkVersion: '17',
          deployed: true,
        },
      });
      const sub1 = queue.submitJob({
        ownerId: 'owner_a',
        projectId: 'proj_r',
        sourceApkSha256: reg.data.sha256Hex,
        operations: ['RESOURCE_EDIT', 'REPACKAGE'],
        transformations: [
          {
            operation: 'RESOURCE_EDIT',
            targetPath: 'res/values/strings.xml',
            contentSha256: OUT_SHA,
            byteLength: 10,
          },
        ],
        signingProfileId: 'debug',
      });
      assert.equal(sub1.ok, true);
      if (!sub1.ok) return;

      const runner1 = createRebuildJobRunner({
        queue,
        artifactStore: store,
        executeStage: async ({ stage }) => {
          stages.push(stage);
          return { ok: true, data: { detail: 'ok', output: { sha256Hex: OUT_SHA, byteSize: 10, signerCertSha256: CERT_SHA } } };
        },
      });
      await runner1.runOnce();
      const j1 = queue.getJob(sub1.data.jobId, 'owner_a');
      assert.equal(j1.ok, true);
      if (j1.ok) {
        assert.equal(j1.data.state, 'FAILED');
        assert.equal(j1.data.errorCode, 'MISSING_TRANSFORM_PAYLOAD');
      }

      // Now submit with explicit inline edits -> runs APPLY_EDITS -> REBUILD_RESOURCES -> PACKAGE_APK
      stages.length = 0;
      const sub2 = queue.submitJob({
        ownerId: 'owner_a',
        projectId: 'proj_r',
        sourceApkSha256: reg.data.sha256Hex,
        operations: ['RESOURCE_EDIT', 'REPACKAGE'],
        transformations: [],
        edits: [
          {
            targetPath: 'res/values/strings.xml',
            contentUtf8: '<resources/>',
            expectedSha256: OUT_SHA,
          },
        ],
        signingProfileId: 'debug',
      });
      assert.equal(sub2.ok, true);
      if (!sub2.ok) return;
      await runner1.runOnce();
      assert.deepEqual(stages, [
        'DECODE_AND_STAGE',
        'APPLY_EDITS',
        'REBUILD_RESOURCES',
        'PACKAGE_APK',
        'ZIPALIGN',
        'SIGN_APK',
        'VERIFY_OUTPUT',
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('wires splitApkPackager into VERIFY_OUTPUT and standardizes on package-lock.json', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-v2132-split-'));
    try {
      const exec = createHostStageExecutor({
        workspaceRoot: tmp,
        probeToolchain: async () => ({
          deployed: true,
          toolchain: {
            profileId: 't',
            aapt2Version: '35',
            baksmaliVersion: '2.5.2',
            zipalignVersion: '35',
            apksignerVersion: '35',
            jdkVersion: '17',
            deployed: true,
          },
          availableToolNames: ['aapt2', 'apktool', 'zipalign', 'apksigner'],
          tools: [
            { name: 'aapt2', binary: 'aapt2', available: true, version: '35' },
            { name: 'apktool', binary: 'apktool', available: true, version: '2.10' },
            { name: 'zipalign', binary: 'zipalign', available: true, version: '35' },
            { name: 'apksigner', binary: 'apksigner', available: true, version: '35' },
          ],
        }),
        execTool: async () => ({
          stdout: `Signer #1 certificate SHA-256 digest: ${CERT_SHA}\nVerified using v2 scheme (APK Signature Scheme v2): true`,
          stderr: '',
        }),
      });
      const badSplit = await exec({
        stage: 'VERIFY_OUTPUT',
        projectId: 'proj_s',
        sourceApkSha256: SRC_SHA,
        payload: {
          targetApkRelativePath: 'signed.apk',
          splitEntries: [
            {
              fileName: 'app.aab',
              role: 'base',
              packageName: 'com.example.app',
              versionCode: 1,
              sha256Hex: OUT_SHA,
              byteSize: 100,
              signerCertSha256: CERT_SHA,
            },
          ],
        },
      });
      assert.equal(badSplit.ok, false);
      if (!badSplit.ok) assert.equal(badSplit.code, 'AAB_DIRECT_INSTALL_UNSUPPORTED');

      assert.equal(fs.existsSync('package-lock.json'), true);
      assert.equal(fs.existsSync('bun.lock'), false);
      const renderYaml = fs.readFileSync('render.yaml', 'utf8');
      for (const key of [
        'GITHUB_CODESPACES_TOKEN',
        'REA_REBUILD_WORKER_URL',
        'REA_REBUILD_BEARER_TOKEN',
        'REA_REBUILD_TENANT_SECRET',
        'REA_REBUILD_REQUIRE_TENANT_ASSERTION',
        'REA_REBUILD_CALLBACK_TOKEN',
        'REA_SIGNING_PROFILES_JSON',
      ]) {
        assert.match(renderYaml, new RegExp(`key:\\s*${key}`));
      }
      assert.equal(fs.existsSync('tsconfig.server.json'), true);
      const decompSrc = fs.readFileSync('src/engines/decompilerEngine.ts', 'utf8');
      assert.match(decompSrc, /recordEntryDecodeFailures\(/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
