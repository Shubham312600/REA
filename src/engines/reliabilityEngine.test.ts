import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLocalDiagnosticBundle,
  CHECKPOINT_SCHEMA_VERSION,
  classifyStorageError,
  createBoundedJobQueue,
  createJobCheckpoint,
  validateJobCheckpoint,
} from './reliabilityEngine';
import { inspectCapabilities } from '../core/capabilities';

describe('reliabilityEngine', () => {
  it('validates integrity-checked checkpoints and rejects stale, mismatched, or tampered data', async () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const cp = await createJobCheckpoint({
      jobId: 'job-100',
      inputSha256: hashA,
      engineVersion: '1.20.0',
      stage: 'DEX_INDEXED',
      progressFraction: 0.75,
      payloadSummary: 'classes=42 password=secretValue99',
      nowEpochMs: 1_700_000_000_000,
    });

    assert.equal(cp.schemaVersion, CHECKPOINT_SCHEMA_VERSION);
    assert.equal(cp.payloadSummary.includes('secretValue99'), false);
    assert.match(cp.payloadSummary, /REDACTED/);

    const ok = await validateJobCheckpoint(cp, {
      inputSha256: hashA,
      engineVersion: '1.20.0',
    });
    assert.deepEqual(ok, { valid: true });

    const wrongHash = await validateJobCheckpoint(cp, {
      inputSha256: hashB,
      engineVersion: '1.20.0',
    });
    assert.equal(wrongHash.valid, false);
    if (!wrongHash.valid) assert.equal(wrongHash.reason, 'INPUT_HASH_MISMATCH');

    const wrongEngine = await validateJobCheckpoint(cp, {
      inputSha256: hashA,
      engineVersion: '1.19.0',
    });
    assert.equal(wrongEngine.valid, false);
    if (!wrongEngine.valid) assert.equal(wrongEngine.reason, 'ENGINE_VERSION_MISMATCH');

    const wrongSchema = await validateJobCheckpoint(
      { ...cp, schemaVersion: 99 },
      { inputSha256: hashA, engineVersion: '1.20.0' },
    );
    assert.equal(wrongSchema.valid, false);
    if (!wrongSchema.valid) assert.equal(wrongSchema.reason, 'SCHEMA_VERSION_MISMATCH');

    const tampered = await validateJobCheckpoint(
      { ...cp, payloadSummary: 'tampered' },
      { inputSha256: hashA, engineVersion: '1.20.0' },
    );
    assert.equal(tampered.valid, false);
    if (!tampered.valid) assert.equal(tampered.reason, 'INTEGRITY_CHECK_FAILED');

    const badProgress = await validateJobCheckpoint(
      { ...cp, progressFraction: 1.5 },
      { inputSha256: hashA, engineVersion: '1.20.0' },
    );
    assert.equal(badProgress.valid, false);
    if (!badProgress.valid) assert.equal(badProgress.reason, 'INVALID_PROGRESS');

    const malformed = await validateJobCheckpoint(null, {
      inputSha256: hashA,
      engineVersion: '1.20.0',
    });
    assert.equal(malformed.valid, false);
    if (!malformed.valid) assert.equal(malformed.reason, 'MALFORMED_CHECKPOINT');
  });

  it('classifies IndexedDB storage failures truthfully with local-only notice', () => {
    const quota = classifyStorageError(new DOMException('Quota exceeded', 'QuotaExceededError'));
    assert.equal(quota.kind, 'QUOTA_EXCEEDED');
    assert.match(quota.localOnlyNotice, /no cloud backup or sync/i);

    const unavailable = classifyStorageError(new DOMException('IndexedDB is unavailable', 'InvalidStateError'));
    assert.equal(unavailable.kind, 'STORAGE_UNAVAILABLE');

    const aborted = classifyStorageError(new DOMException('Transaction aborted', 'AbortError'));
    assert.equal(aborted.kind, 'TRANSACTION_ABORTED');

    const version = classifyStorageError(new DOMException('Requested version lower', 'VersionError'));
    assert.equal(version.kind, 'SCHEMA_VERSION_ERROR');

    const unknown = classifyStorageError(new Error('Disk I/O hiccup'));
    assert.equal(unknown.kind, 'UNKNOWN_STORAGE_ERROR');
  });

  it('enforces bounded FIFO job queue limits, cancellation, and recovery after failures', async () => {
    const events: string[] = [];
    const queue = createBoundedJobQueue({
      maxQueueSize: 2,
      onEvent: (e) => events.push(`${e.jobId}:${e.state}`),
    });

    const order: string[] = [];
    const ac = new AbortController();

    const p1 = queue.enqueue('j1', async () => {
      await new Promise((r) => setTimeout(r, 15));
      order.push('j1');
      throw new Error('simulated worker crash');
    });
    const p2 = queue.enqueue('j2', async () => {
      order.push('j2');
      return 'ok-2';
    });
    const p3 = queue.enqueue(
      'j3',
      async () => {
        order.push('j3');
        return 'ok-3';
      },
      ac.signal,
    );

    // Queue already has 2 pending items (j2, j3) while j1 runs -> j4 must fail with QUEUE_FULL
    await assert.rejects(
      () => queue.enqueue('j4', async () => 'overflow'),
      /QUEUE_FULL/,
    );

    // Cancel j3 before it runs
    ac.abort();

    await assert.rejects(() => p1, /simulated worker crash/);
    assert.equal(await p2, 'ok-2');
    await assert.rejects(() => p3, /AbortError|cancelled/i);

    // Queue recovers cleanly for a subsequent job
    const p5 = await queue.enqueue('j5', async () => 'recovered');
    assert.equal(p5, 'recovered');
    assert.deepEqual(order, ['j1', 'j2']);
    assert.ok(events.includes('j1:FAILED'));
    assert.ok(events.includes('j2:COMPLETED'));
    assert.ok(events.includes('j3:CANCELLED'));
    assert.equal(queue.getPendingCount(), 0);
    assert.equal(queue.isRunning(), false);
  });

  it('builds a local-only, redacted diagnostic bundle without APK contents or secrets', () => {
    const bundle = buildLocalDiagnosticBundle({
      versionName: '1.20.0',
      versionCode: 23,
      buildMode: 'production',
      storageSummary: {
        workspacePathLabel: 'IndexedDB / Local Browser Sandbox (local-only, no cloud sync)',
        availableBytes: 100_000_000,
        usedWorkspaceBytes: 12_345,
        usedDiagnosticsBytes: 512,
        isWritable: true,
      },
      capabilities: inspectCapabilities(),
      logs: [
        {
          id: 'l1',
          timestampEpochMs: 1_700_000_000_000,
          level: 'ERROR',
          tag: 'Import',
          message: 'Failed https://api.test.invalid/upload?password=TopSecret123 Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghij.klmnopqrstuv email=user@example.com',
        },
      ],
      recentError: 'api_key=MySecretKey9999 failed',
      nowEpochMs: 1_700_000_000_000,
    });

    const json = JSON.stringify(bundle);
    assert.equal(bundle.localOnly, true);
    assert.equal(bundle.telemetryEnabled, false);
    assert.equal(json.includes('TopSecret123'), false);
    assert.equal(json.includes('MySecretKey9999'), false);
    assert.equal(json.includes('user@example.com'), false);
    assert.match(json, /REDACTED/);
    assert.equal(bundle.capabilities.length, inspectCapabilities().length);
  });
});
