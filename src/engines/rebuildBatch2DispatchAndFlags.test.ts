import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';
import {
  createRebuildDispatcher,
  verifyWorkerCallbackAuth,
} from '../../server/multiAgent/rebuildDispatcher.ts';
import {
  DEFAULT_WORKFORCE_FEATURE_FLAGS,
  readWorkforceFeatureFlagsFromEnv,
} from '../features/ai/multiAgent/featureFlags.ts';

const SRC_SHA = 'a'.repeat(64);
const OUT_SHA = 'b'.repeat(64);
const CERT_SHA = 'c'.repeat(64);

describe('Rebuild Batch 2 — Shared Dispatch, Authenticated Events, Recovery & Workforce Unblocking', () => {
  it('enables all 6 Workforce V2 feature flags by default while keeping explicit opt-out', () => {
    const def = readWorkforceFeatureFlagsFromEnv({});
    assert.deepEqual(def.effective, DEFAULT_WORKFORCE_FEATURE_FLAGS);
    for (const val of Object.values(def.effective)) {
      assert.equal(val, true);
    }
    const disabled = readWorkforceFeatureFlagsFromEnv({ REA_FF_WORKFORCE_V2: 'false' });
    assert.equal(disabled.effective.workforce_v2_enabled, false);
    assert.equal(disabled.effective.task_swarms_enabled, false);
    assert.equal(disabled.effective.mission_mode_enabled, false);
  });

  it('keeps jobs honestly QUEUED when worker is unconfigured and dispatches later via flushDispatchOutbox', async () => {
    let workerReady = false;
    const dispatchedIds: string[] = [];

    const service = createSharedApkRebuildService({
      onStartWorkerJob: async (record) => {
        if (!workerReady) return null;
        dispatchedIds.push(record.buildId);
        return { workerJobId: `rbj_${record.buildId.slice(0, 8)}` };
      },
    });

    const first = await service.startApkRebuild(
      {
        projectId: 'proj_1',
        sourceApkSha256: SRC_SHA,
        idempotencyKey: 'idem_shared_001',
        initiatedBy: 'chat_ai',
        hasResourceEdits: true,
        signingProfileId: 'debug_local',
      },
      't_owner_a',
    );
    assert.equal(first.ok, true);
    assert.equal(first.data.deduplicated, false);
    assert.equal(first.data.build.status, 'QUEUED');
    assert.equal(first.data.build.dispatchOutboxStatus, 'pending');
    assert.equal(dispatchedIds.length, 0);

    // Team AI submits the same idempotency key -> exact same build ID, zero duplicate dispatch
    const second = await service.startApkRebuild(
      {
        projectId: 'proj_1',
        sourceApkSha256: SRC_SHA,
        idempotencyKey: 'idem_shared_001',
        initiatedBy: 'team_ai',
        hasResourceEdits: true,
        signingProfileId: 'debug_local',
      },
      't_owner_a',
    );
    assert.equal(second.ok, true);
    assert.equal(second.data.deduplicated, true);
    assert.equal(second.data.build.buildId, first.data.build.buildId);

    // Worker comes online -> outbox flush dispatches exactly once
    workerReady = true;
    const flushed = await service.flushDispatchOutbox();
    assert.equal(flushed.dispatched, 1);
    assert.equal(flushed.deferred, 0);
    assert.equal(dispatchedIds.length, 1);

    const status = service.getApkRebuildStatus(first.data.build.buildId, 't_owner_a');
    assert.equal(status.ok, true);
    assert.equal(status.data.status, 'DISPATCHING');
    assert.ok(status.data.workerJobId);
  });

  it('forwards submit/cancel/retry with signed tenant assertions and verifies callback tokens in constant time', async () => {
    const calls: Array<{ url: string; method: string; hasAuth: boolean; hasTenant: boolean }> = [];
    const dispatcher = createRebuildDispatcher({
      workerBaseUrl: 'https://worker.example.com',
      bearerToken: 'ephemeral_worker_token_123456',
      tenantSigningSecret: 'tenant_hmac_secret_1234567890',
      callbackToken: 'callback_only_secret_987654321',
      fetchImpl: async (url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({
          url: String(url),
          method: String(init?.method ?? 'GET'),
          hasAuth: headers.Authorization === 'Bearer ephemeral_worker_token_123456',
          hasTenant: Boolean(headers['x-rea-tenant-assertion']),
        });
        if (String(url).endsWith('/v1/rebuild/jobs')) {
          return new Response(JSON.stringify({ ok: true, job: { jobId: 'rbj_worker_42' } }), { status: 201 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    assert.equal(dispatcher.isConfigured(), true);
    assert.equal(dispatcher.verifyCallbackHeader('Bearer callback_only_secret_987654321'), true);
    assert.equal(dispatcher.verifyCallbackHeader('Bearer ephemeral_worker_token_123456'), false);
    assert.equal(verifyWorkerCallbackAuth('Bearer wrong', 'callback_only_secret_987654321'), false);

    const service = createSharedApkRebuildService({
      onStartWorkerJob: async (rec) => {
        const r = await dispatcher.submitToWorker(rec);
        return r.dispatched && r.workerJobId ? { workerJobId: r.workerJobId } : null;
      },
      onCancelWorkerJob: async (wid, oid, pid, bid) => {
        await dispatcher.cancelOnWorker(wid, oid, pid, bid);
      },
      onRetryWorkerJob: async (wid, oid, pid, bid) => {
        await dispatcher.retryOnWorker(wid, oid, pid, bid);
      },
    });

    const started = await service.startApkRebuild(
      { projectId: 'proj_http', sourceApkSha256: SRC_SHA, initiatedBy: 'chat_ai' },
      't_tenant_1',
    );
    assert.equal(started.ok, true);
    assert.equal(started.data.build.workerJobId, 'rbj_worker_42');
    assert.equal(calls[0].hasAuth, true);
    assert.equal(calls[0].hasTenant, true);

    // Worker event sequence & idempotency + strict READY evidence enforcement
    const accepted = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_1',
      sequence: 1,
      workerJobId: 'rbj_worker_42',
      status: 'WORKER_ACCEPTED',
      heartbeat: true,
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.data.deduplicated, false);

    const dup = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_1',
      sequence: 1,
      workerJobId: 'rbj_worker_42',
      status: 'WORKER_ACCEPTED',
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.data.deduplicated, true);

    const stale = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_stale',
      sequence: 1,
      workerJobId: 'rbj_worker_42',
      status: 'RUNNING',
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'OUT_OF_ORDER_EVENT');

    const badWorker = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_bad_worker',
      sequence: 2,
      workerJobId: 'rbj_other',
      status: 'RUNNING',
    });
    assert.equal(badWorker.ok, false);
    assert.equal(badWorker.code, 'WORKER_EXECUTION_MISMATCH');

    const running = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_2',
      sequence: 2,
      workerJobId: 'rbj_worker_42',
      status: 'RUNNING',
      stage: 'PACKAGE_APK',
      detail: 'Packaging APK',
    });
    assert.equal(running.ok, true);

    // READY without artifact evidence is rejected
    const fakeReady = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_fake_ready',
      sequence: 3,
      workerJobId: 'rbj_worker_42',
      status: 'READY',
    });
    assert.equal(fakeReady.ok, false);
    assert.equal(fakeReady.code, 'MISSING_VERIFIED_ARTIFACT_EVIDENCE');

    // Valid failure -> linked retry creates attempt #2 preserving attempt #1
    const failed = service.ingestWorkerEvent(started.data.build.buildId, {
      eventId: 'ev_3',
      sequence: 3,
      workerJobId: 'rbj_worker_42',
      status: 'FAILED',
      errorCode: 'SIGN_FAILED',
      errorMessage: 'Keystore password mismatch',
    });
    assert.equal(failed.ok, true);

    const retried = await service.retryApkRebuild(started.data.build.buildId, 't_tenant_1');
    assert.equal(retried.ok, true);
    assert.equal(retried.data.attemptNumber, 2);
    assert.equal(retried.data.attempts?.length, 2);
    assert.equal(retried.data.attempts?.[0].errorCode, 'SIGN_FAILED');
    assert.ok(calls.some((c) => c.url.endsWith('/retry')));

    // Cancel forwards to worker
    const cancelled = await service.cancelApkRebuild(started.data.build.buildId, 't_tenant_1');
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.data.status, 'CANCELLED');
    assert.ok(calls.some((c) => c.url.endsWith('/cancel')));

    // Valid READY lifecycle sanity check on second build
    const b2 = await service.startApkRebuild(
      { projectId: 'proj_http', sourceApkSha256: SRC_SHA, idempotencyKey: 'idem_b2', initiatedBy: 'team_ai' },
      't_tenant_1',
    );
    assert.equal(b2.ok, true);
    const readyRes = service.ingestWorkerEvent(b2.data.build.buildId, {
      eventId: 'ev_ok_1',
      sequence: 1,
      workerJobId: 'rbj_worker_42',
      status: 'RUNNING',
    });
    assert.equal(readyRes.ok, true);
    const doneRes = service.ingestWorkerEvent(b2.data.build.buildId, {
      eventId: 'ev_ok_2',
      sequence: 2,
      workerJobId: 'rbj_worker_42',
      status: 'READY',
      outputArtifact: {
        artifactId: 'art_final_1',
        fileName: 'app-signed.apk',
        sha256Hex: OUT_SHA,
        byteSize: 4096,
        signerCertSha256: CERT_SHA,
        schemesVerified: ['v2', 'v3'],
        zipAligned: true,
        aligned16Kb: true,
      },
    });
    assert.equal(doneRes.ok, true);
    assert.equal(doneRes.data.build.status, 'READY');
  });

  it('recovers stale worker heartbeats and mounts POST /api/rebuild-jobs/:buildId/events in server.ts', async () => {
    let now = 1_000_000;
    const service = createSharedApkRebuildService({
      clock: () => now,
      maxRetriesDefault: 1,
      onStartWorkerJob: async () => ({ workerJobId: 'rbj_stale_1' }),
    });
    const started = await service.startApkRebuild(
      { projectId: 'proj_rec', sourceApkSha256: SRC_SHA, initiatedBy: 'chat_ai' },
      't_owner_rec',
    );
    assert.equal(started.ok, true);
    now += 200_000;
    const r1 = service.reconcileStaleHeartbeats(180_000);
    assert.deepEqual(r1.requeued, [started.data.build.buildId]);

    // Exhaust retries -> DEAD_LETTER
    service.recordApkRebuildProgress(started.data.build.buildId, 't_owner_rec', { status: 'RUNNING' });
    now += 200_000;
    const r2 = service.reconcileStaleHeartbeats(180_000);
    assert.deepEqual(r2.deadLettered, [started.data.build.buildId]);

    const serverSrc = readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /createRebuildDispatcher\(/);
    assert.match(serverSrc, /app\.post\('\/api\/rebuild-jobs\/:buildId\/events'/);
    assert.match(serverSrc, /verifyCallbackHeader/);
    assert.match(serverSrc, /flushDispatchOutbox/);
    assert.match(serverSrc, /reconcileStaleHeartbeats/);
  });
});
