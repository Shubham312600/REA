import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canTransitionJobState } from '../../server/rebuild/contracts';
import {
  createRebuildJobQueue,
  createUnconfiguredToolchainRunner,
  verifyBearerTokenConstantTime,
} from '../../server/rebuild/jobQueue';
import { verifyDownloadedRebuildArtifact } from './hostRebuildClient';

const VALID_SHA = 'a'.repeat(64);
const VALID_CERT = 'c'.repeat(64);

function validSubmission(overrides: Record<string, unknown> = {}) {
  return {
    ownerId: 'user_alice',
    projectId: 'proj_1',
    sourceApkSha256: VALID_SHA,
    operations: ['RESOURCE_EDIT', 'REPACKAGE', 'RESIGN'],
    transformations: [
      {
        operation: 'RESOURCE_EDIT',
        targetPath: 'res/values/strings.xml',
        contentSha256: 'b'.repeat(64),
        byteLength: 128,
      },
    ],
    signingProfileId: 'os_keychain_profile',
    ...overrides,
  };
}

describe('Phase 8 (P1-02): Isolated Host Rebuild Service Reference & Client Verification', () => {
  it('enforces strict job state transitions and rejects skipping directly to READY', () => {
    assert.equal(canTransitionJobState('QUEUED', 'VALIDATING'), true);
    assert.equal(canTransitionJobState('QUEUED', 'READY'), false);
    assert.equal(canTransitionJobState('VERIFYING', 'READY'), true);
    assert.equal(canTransitionJobState('READY', 'EXPIRED'), true);
    assert.equal(canTransitionJobState('EXPIRED', 'READY'), false);
    assert.equal(canTransitionJobState('CANCELLED', 'BUILDING'), false);
  });

  it('rejects forbidden secret/shell fields, bad hashes, unsupported ops, and unsafe paths', () => {
    const queue = createRebuildJobQueue();

    const withSecret = queue.submitJob(validSubmission({ storePassword: 'secret' }));
    assert.equal(withSecret.ok, false);
    if (!withSecret.ok) assert.equal(withSecret.code, 'FORBIDDEN_FIELD');

    const withShell = queue.submitJob(validSubmission({ command: 'rm -rf /' }));
    assert.equal(withShell.ok, false);
    if (!withShell.ok) assert.equal(withShell.code, 'FORBIDDEN_FIELD');

    const badOp = queue.submitJob(validSubmission({ operations: ['ARBITRARY_EXEC'] }));
    assert.equal(badOp.ok, false);
    if (!badOp.ok) assert.equal(badOp.code, 'UNSUPPORTED_OPERATION');

    const badHash = queue.submitJob(validSubmission({ sourceApkSha256: 'short' }));
    assert.equal(badHash.ok, false);
    if (!badHash.ok) assert.equal(badHash.code, 'INVALID_SOURCE_HASH');

    const traversal = queue.submitJob(
      validSubmission({
        transformations: [
          {
            operation: 'RESOURCE_EDIT',
            targetPath: '../res/values/strings.xml',
            contentSha256: 'b'.repeat(64),
            byteLength: 10,
          },
        ],
      }),
    );
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.code, 'UNSAFE_TARGET_PATH');

    const emptyEdit = queue.submitJob(validSubmission({ transformations: [] }));
    assert.equal(emptyEdit.ok, false);
    if (!emptyEdit.ok) assert.equal(emptyEdit.code, 'EMPTY_TRANSFORMATIONS');
  });

  it('enforces per-job ownership isolation, per-owner quotas, cancellation cleanup, and expiry', () => {
    let now = 1_000_000;
    const queue = createRebuildJobQueue({ maxActiveJobsPerOwner: 2, defaultTtlMs: 5_000, clock: () => now });

    const job1 = queue.submitJob(validSubmission());
    assert.equal(job1.ok, true);
    if (!job1.ok) return;

    const job2 = queue.submitJob(validSubmission({ projectId: 'proj_2' }));
    assert.equal(job2.ok, true);

    const quotaExceeded = queue.submitJob(validSubmission({ projectId: 'proj_3' }));
    assert.equal(quotaExceeded.ok, false);
    if (!quotaExceeded.ok) assert.equal(quotaExceeded.status, 429);

    // Cross-user access denied
    const crossRead = queue.getJob(job1.data.jobId, 'user_mallory');
    assert.equal(crossRead.ok, false);
    if (!crossRead.ok) assert.equal(crossRead.status, 403);

    const crossCancel = queue.cancelJob(job1.data.jobId, 'user_mallory');
    assert.equal(crossCancel.ok, false);
    if (!crossCancel.ok) assert.equal(crossCancel.status, 403);

    // Owner cancellation marks worker cleaned up
    const cancelled = queue.cancelJob(job1.data.jobId, 'user_alice');
    assert.equal(cancelled.ok, true);
    if (cancelled.ok) {
      assert.equal(cancelled.data.state, 'CANCELLED');
      assert.equal(cancelled.data.workerCleanedUp, true);
    }

    // Advance job2 through full pipeline to READY
    if (!job2.ok) return;
    const stages = ['VALIDATING', 'PREPARING', 'BUILDING', 'ALIGNING', 'SIGNING', 'VERIFYING'] as const;
    for (const s of stages) {
      assert.equal(queue.transitionJob(job2.data.jobId, s).ok, true);
    }
    const ready = queue.transitionJob(job2.data.jobId, 'READY', {
      output: {
        sha256Hex: 'd'.repeat(64),
        byteSize: 2048,
        signerCertSha256: VALID_CERT,
        signatureVerifiedIndependently: true,
        zipAligned: true,
      },
    });
    assert.equal(ready.ok, true);

    const meta = queue.getArtifactMetadata(job2.data.jobId, 'user_alice');
    assert.equal(meta.ok, true);

    // Cross-user artifact access denied
    const crossMeta = queue.getArtifactMetadata(job2.data.jobId, 'user_mallory');
    assert.equal(crossMeta.ok, false);
    if (!crossMeta.ok) assert.equal(crossMeta.status, 403);

    // Advance clock past TTL -> EXPIRED blocks download
    now += 10_000;
    const expiredMeta = queue.getArtifactMetadata(job2.data.jobId, 'user_alice');
    assert.equal(expiredMeta.ok, false);
    if (!expiredMeta.ok) assert.equal(expiredMeta.code, 'ARTIFACT_EXPIRED');
  });

  it('verifies bearer tokens in constant time and fails closed when no build toolchain is deployed', () => {
    assert.equal(verifyBearerTokenConstantTime('Bearer top-secret-token', 'top-secret-token'), true);
    assert.equal(verifyBearerTokenConstantTime('Bearer wrong-secret', 'top-secret-token'), false);
    assert.equal(verifyBearerTokenConstantTime('Basic abc', 'top-secret-token'), false);
    assert.equal(verifyBearerTokenConstantTime(undefined, 'top-secret-token'), false);

    const runner = createUnconfiguredToolchainRunner();
    assert.equal(runner.deployed, false);
    const res = runner.execute();
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 503);
      assert.equal(res.code, 'TOOLCHAIN_NOT_DEPLOYED');
    }
  });

  it('independently verifies downloaded rebuild artifact bytes and rejects tampered/truncated outputs', async () => {
    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const sha256Hex = createHash('sha256').update(payload).digest('hex');

    const okRes = await verifyDownloadedRebuildArtifact(payload, {
      sha256Hex,
      byteSize: payload.byteLength,
    });
    assert.equal(okRes.ok, true);

    const tampered = new Uint8Array(payload);
    tampered[7] = 99;
    const tamperRes = await verifyDownloadedRebuildArtifact(tampered, {
      sha256Hex,
      byteSize: payload.byteLength,
    });
    assert.equal(tamperRes.ok, false);
    if (!tamperRes.ok) assert.equal(tamperRes.code, 'SHA256_MISMATCH');

    const truncatedRes = await verifyDownloadedRebuildArtifact(payload.subarray(0, 4), {
      sha256Hex,
      byteSize: payload.byteLength,
    });
    assert.equal(truncatedRes.ok, false);
    if (!truncatedRes.ok) assert.equal(truncatedRes.code, 'SIZE_MISMATCH');

    const emptyRes = await verifyDownloadedRebuildArtifact(new Uint8Array(0), {
      sha256Hex,
      byteSize: 0,
    });
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) assert.equal(emptyRes.code, 'EMPTY_ARTIFACT');
  });
});
