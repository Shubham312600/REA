import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHostRebuildServer } from '../../server/rebuild/hostServer';
import { computeConfinedDirectoryBytes, createRebuildJobQueue } from '../../server/rebuild/jobQueue';
import { TENANT_ASSERTION_HEADER, signTenantAssertion } from '../../server/rebuild/tenantAssertion';
import { TOOLCHAIN_COMPATIBILITY_MATRIX, readToolchainDigests } from '../../server/rebuild/toolchainRunner';

const VALID_SHA = 'a'.repeat(64);
const BEARER = 'batch5_test_bearer_token_987654321';
const TENANT_SECRET = 'batch5_tenant_hmac_secret_1234567890';

async function withServer(
  options: Parameters<typeof createHostRebuildServer>[0],
  fn: (baseUrl: string, serverCtx: ReturnType<typeof createHostRebuildServer>) => Promise<void>,
) {
  const ctx = createHostRebuildServer(options);
  await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const addr = ctx.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl, ctx);
  } finally {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
  }
}

describe('Remediation Batch 5 — Durable Async Queue, Quotas, Supply-Chain Hardening & Docker CI', () => {
  it('persists jobs & checkpoints across queue restart, recovers stale leases, dead-letters after maxRetries, and supports manual retry', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'rea-batch5-queue-'));
    const stateFile = path.join(tmpDir, 'queue', 'jobs.json');
    let now = 1_700_000_000_000;
    const clock = () => now;

    try {
      const q1 = createRebuildJobQueue({
        stateFilePath: stateFile,
        defaultLeaseMs: 10_000,
        defaultMaxRetries: 1,
        clock,
      });
      assert.equal(q1.isDurable(), true);

      const submitted = q1.submitJob({
        ownerId: 'tenant-a',
        projectId: 'proj-1',
        sourceApkSha256: VALID_SHA,
        operations: ['REPACKAGE'],
        transformations: [],
        signingProfileId: 'debug-profile',
        maxRetries: 1,
      });
      assert.equal(submitted.ok, true);
      if (!submitted.ok) return;
      const jobId = submitted.data.jobId;

      const claimed1 = q1.claimNextJob('worker-1', 10_000);
      assert.equal(claimed1.ok, true);
      if (!claimed1.ok) return;
      assert.equal(claimed1.data.job.state, 'VALIDATING');

      let abortedOnCancel = false;
      claimed1.data.signal.addEventListener('abort', () => {
        abortedOnCancel = true;
      });

      const hb = q1.heartbeatJob(jobId, 'worker-1', 10_000);
      assert.equal(hb.ok, true);
      const wrongHb = q1.heartbeatJob(jobId, 'worker-2', 10_000);
      assert.equal(wrongHb.ok, false);

      const cp = q1.recordCheckpoint(jobId, {
        stage: 'PREPARING',
        outputSha256Hex: VALID_SHA,
        attempt: 1,
        detail: 'Bearer super_secret_token should be redacted',
      });
      assert.equal(cp.ok, true);

      // Simulate restart by constructing a brand-new queue instance from the persisted file.
      const q2 = createRebuildJobQueue({
        stateFilePath: stateFile,
        defaultLeaseMs: 10_000,
        defaultMaxRetries: 1,
        clock,
      });
      const reloaded = q2.getJob(jobId, 'tenant-a');
      assert.equal(reloaded.ok, true);
      if (!reloaded.ok) return;
      assert.equal(reloaded.data.checkpoints?.length, 1);
      assert.doesNotMatch(reloaded.data.checkpoints?.[0]?.detail ?? '', /super_secret_token/);
      assert.equal(reloaded.data.state, 'VALIDATING');

      // Expire lease -> attempt 1/1 requeued.
      now += 15_000;
      const rec1 = q2.recoverStaleLeases();
      assert.deepEqual(rec1.requeued, [jobId]);
      assert.deepEqual(rec1.deadLettered, []);

      // Claim again and expire lease again -> exceeds maxRetries -> DEAD_LETTER.
      const claimed2 = q2.claimNextJob('worker-2', 10_000);
      assert.equal(claimed2.ok, true);
      now += 15_000;
      const rec2 = q2.recoverStaleLeases();
      assert.deepEqual(rec2.requeued, []);
      assert.deepEqual(rec2.deadLettered, [jobId]);

      const dead = q2.getJob(jobId, 'tenant-a');
      assert.equal(dead.ok, true);
      if (!dead.ok) return;
      assert.equal(dead.data.state, 'DEAD_LETTER');

      // Manual retry by another tenant is denied; owner succeeds.
      const deniedRetry = q2.retryJob(jobId, 'tenant-b');
      assert.equal(deniedRetry.ok, false);
      if (!deniedRetry.ok) assert.equal(deniedRetry.status, 403);

      const retried = q2.retryJob(jobId, 'tenant-a');
      assert.equal(retried.ok, true);
      if (!retried.ok) return;
      assert.equal(retried.data.state, 'QUEUED');

      // Cancel active job fires AbortController signal.
      const activeForAbort = q1.cancelJob(jobId, 'tenant-a');
      assert.equal(activeForAbort.ok, true);
      assert.equal(abortedOnCancel, true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('computes confined directory bytes safely without following symlinks and returns 507 DISK_QUOTA_EXCEEDED', async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-batch5-quota-'));
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'rea-batch5-outside-'));
    try {
      const workspaceDir = path.join(tmpRoot, 'ws');
      const outsideFile = path.join(outsideDir, 'huge.bin');
      writeFileSync(outsideFile, Buffer.alloc(64 * 1024, 0x42));
      const { mkdirSync } = await import('node:fs');
      mkdirSync(workspaceDir, { recursive: true });
      writeFileSync(path.join(workspaceDir, 'small.bin'), Buffer.alloc(2048, 0x11));
      symlinkSync(outsideFile, path.join(workspaceDir, 'escape-link.bin'));

      const used = computeConfinedDirectoryBytes(workspaceDir);
      assert.equal(used, 2048);

      await withServer(
        {
          bearerToken: BEARER,
          workspaceRoot: workspaceDir,
          maxWorkspaceBytes: 1024,
          maxJobDiskBytes: 512,
          probeToolchain: async () => ({
            toolchain: {
              profileId: 'unconfigured',
              aapt2Version: null,
              baksmaliVersion: null,
              zipalignVersion: null,
              apksignerVersion: null,
              jdkVersion: null,
              deployed: false,
            },
            tools: [],
            availableToolNames: [],
            deployed: false,
          }),
        },
        async (baseUrl) => {
          const uploadRes = await fetch(`${baseUrl}/v1/rebuild/uploads`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${BEARER}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              projectId: 'proj-quota',
              fileName: 'base.apk',
              totalBytes: 256,
              expectedSha256: VALID_SHA,
            }),
          });
          assert.equal(uploadRes.status, 507);
          const uploadBody = (await uploadRes.json()) as { code?: string };
          assert.equal(uploadBody.code, 'DISK_QUOTA_EXCEEDED');

          const jobRes = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${BEARER}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              projectId: 'proj-quota',
              sourceApkSha256: VALID_SHA,
              operations: ['REPACKAGE'],
              transformations: [],
              signingProfileId: 'debug-profile',
            }),
          });
          assert.equal(jobRes.status, 507);
          const jobBody = (await jobRes.json()) as { code?: string };
          assert.equal(jobBody.code, 'DISK_QUOTA_EXCEEDED');
        },
      );
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('enforces tenant isolation on GET /v1/rebuild/jobs and POST /v1/rebuild/jobs/:jobId/retry and exposes safe /health digests', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'rea-batch5-http-'));
    const digestPath = path.join(tmpDir, 'digests.json');
    const workspaceDir = path.join(tmpDir, 'ws');
    writeFileSync(
      digestPath,
      JSON.stringify({
        cmdtools: { version: '11076708', sha256: '1'.repeat(64), verifiedByPinnedChecksum: true },
        apktool: { version: '2.10.0', sha256: '2'.repeat(64), verifiedByPinnedChecksum: true },
        badKey: { version: '1.0', sha256: 'not-a-sha256', verifiedByPinnedChecksum: false },
      }),
    );

    const parsedDigests = readToolchainDigests(digestPath);
    assert.equal(parsedDigests.cmdtools?.verifiedByPinnedChecksum, true);
    assert.equal(parsedDigests.apktool?.sha256, '2'.repeat(64));
    assert.equal(parsedDigests.badKey, undefined);

    try {
      await withServer(
        {
          bearerToken: BEARER,
          tenantSigningSecret: TENANT_SECRET,
          requireTenantAssertion: true,
          workspaceRoot: workspaceDir,
          toolchainDigestFilePath: digestPath,
          probeToolchain: async () => ({
            toolchain: {
              profileId: 'linux-android-build-tools',
              aapt2Version: '2.19',
              baksmaliVersion: '2.5.2',
              zipalignVersion: '35.0.0',
              apksignerVersion: '35.0.0',
              jdkVersion: '17',
              deployed: true,
            },
            tools: [],
            availableToolNames: ['aapt2', 'zipalign', 'apksigner', 'java'],
            deployed: true,
          }),
        },
        async (baseUrl, { queue }) => {
          const healthRes = await fetch(`${baseUrl}/health`);
          assert.equal(healthRes.status, 200);
          const healthText = await healthRes.text();
          assert.doesNotMatch(healthText, new RegExp(BEARER));
          assert.doesNotMatch(healthText, new RegExp(TENANT_SECRET));
          assert.doesNotMatch(healthText, new RegExp(tmpDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

          const health = JSON.parse(healthText) as {
            durableQueueEnabled: boolean;
            toolDigests: Record<string, { verifiedByPinnedChecksum: boolean }>;
            toolchainMatrix: typeof TOOLCHAIN_COMPATIBILITY_MATRIX;
            diskQuota: { maxWorkspaceBytes: number; maxJobDiskBytes: number; workspaceUsedBytes: number };
          };
          assert.equal(health.durableQueueEnabled, true);
          assert.equal(health.toolDigests.cmdtools?.verifiedByPinnedChecksum, true);
          assert.equal(health.toolchainMatrix.targetAndroidApi, 35);
          assert.equal(typeof health.diskQuota.workspaceUsedBytes, 'number');

          const assertA = signTenantAssertion({ secret: TENANT_SECRET, tenantId: 'owner-a', projectId: 'proj-a' });
          const assertB = signTenantAssertion({ secret: TENANT_SECRET, tenantId: 'owner-b', projectId: 'proj-b' });

          const createRes = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${BEARER}`,
              [TENANT_ASSERTION_HEADER]: assertA,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              projectId: 'proj-a',
              sourceApkSha256: VALID_SHA,
              operations: ['REPACKAGE'],
              transformations: [],
              signingProfileId: 'debug-profile',
            }),
          });
          assert.equal(createRes.status, 201);
          const created = (await createRes.json()) as { job: { jobId: string } };
          const jobId = created.job.jobId;

          const listA = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
            headers: { Authorization: `Bearer ${BEARER}`, [TENANT_ASSERTION_HEADER]: assertA },
          });
          assert.equal(listA.status, 200);
          const listABody = (await listA.json()) as { jobs: Array<{ jobId: string }> };
          assert.deepEqual(listABody.jobs.map((j) => j.jobId), [jobId]);

          const listB = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
            headers: { Authorization: `Bearer ${BEARER}`, [TENANT_ASSERTION_HEADER]: assertB },
          });
          assert.equal(listB.status, 200);
          const listBBody = (await listB.json()) as { jobs: Array<{ jobId: string }> };
          assert.deepEqual(listBBody.jobs, []);

          // Transition job to FAILED so retry is valid.
          queue.transitionJob(jobId, 'FAILED', { errorCode: 'SIMULATED', errorMessage: 'boom' });

          const crossRetry = await fetch(`${baseUrl}/v1/rebuild/jobs/${jobId}/retry`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${BEARER}`, [TENANT_ASSERTION_HEADER]: assertB },
          });
          assert.equal(crossRetry.status, 403);

          const okRetry = await fetch(`${baseUrl}/v1/rebuild/jobs/${jobId}/retry`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${BEARER}`, [TENANT_ASSERTION_HEADER]: assertA },
          });
          assert.equal(okRetry.status, 200);
          const retriedBody = (await okRetry.json()) as { job: { state: string } };
          assert.equal(retriedBody.job.state, 'QUEUED');
        },
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pins verified SHA-256 checksums in Dockerfile and configures docker-rebuild-worker job in CI', () => {
    const dockerfile = readFileSync('server/rebuild/Dockerfile', 'utf8');
    assert.match(dockerfile, /2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258/);
    assert.match(dockerfile, /c0350abbab5314248dfe2ee0c907def4edd14f6faef1f5d372d3d4abd28f0431/);
    assert.match(dockerfile, /ARG BAKSMALI_SHA256="7d6578dfe5c44f1984b64268e91834432b0942d49e08186a501039dd92b58213"/);
    assert.match(dockerfile, /ARG SMALI_SHA256="b54c34f7a1b769b1e637f8a26909c68f399c273f3e5cde3e308e91107c135305"/);
    assert.match(dockerfile, /ARG REQUIRE_SMALI_CHECKSUMS=true/);
    assert.match(dockerfile, /\/opt\/rea-toolchain-digests\.json/);

    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    assert.match(ci, /docker-rebuild-worker:/);
    assert.match(ci, /docker build -f server\/rebuild\/Dockerfile/);
    assert.match(ci, /durableQueueEnabled/);
    assert.match(ci, /toolDigests/);
    assert.match(ci, /verifiedByPinnedChecksum/);
    assert.match(ci, /test "\$STATUS" = "401"/);
  });
});
