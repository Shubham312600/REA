import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseStaticFileInfo, RuntimeEvent } from '../core/models';
import {
  COMPANION_PROTOCOL_VERSION,
  createCompanionSessionGuard,
  createPairingChallenge,
  verifyPairingResponse,
} from '../features/companion/companionProtocol';
import { runReadOnlySqliteInspectQuery } from './advancedInspectionEngine';
import { TESTING_LAB_DISCLAIMER, TESTING_LAB_VERSION, runTestingLabSuite } from './testingLabEngine';

function makeCompanionEvent(sessionId: string, overrides: Partial<RuntimeEvent> = {}): RuntimeEvent {
  return {
    schemaVersion: 1,
    eventId: 'evt_1',
    sessionId,
    projectId: 'proj_1',
    sequenceNumber: 1,
    monotonicNanos: 1_000_000,
    wallClockEpochMs: 1_700_000_000_000,
    packageName: 'com.example.target',
    threadName: 'main',
    category: 'SESSION_LIFECYCLE',
    classOrComponent: 'MainActivity',
    methodOrAction: 'onCreate',
    durationMicros: 1200,
    exceptionType: null,
    sanitizedDetail: 'Activity started',
    providerId: 'rea_companion',
    providerVersion: '1.0.0',
    provenance: 'OBSERVED',
    evidenceOrigin: 'DEVICE_COMPANION',
    confidence: 'HIGH',
    droppedSincePrevious: 0,
    diagnosticFlags: [],
    ...overrides,
  };
}

describe('Phase 9 (P0-06, P2-01, P2-02): Companion Protocol, Read-Only SQLite & Test Lab', () => {
  it('enforces pairing expiry, protocol match, lockout, target binding, and replay protection', () => {
    let now = 1_000_000;
    const challenge = createPairingChallenge({
      targetPackageName: 'com.example.target',
      targetVersionCode: 12,
      ttlMs: 30_000,
      clock: () => now,
    });

    const wrongProto = verifyPairingResponse(
      challenge,
      {
        pairingCode: challenge.pairingCode,
        nonce: challenge.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION + 1,
        targetPackageName: 'com.example.target',
        targetVersionCode: 12,
        companionId: 'pixel-9',
        allowedCategories: ['SESSION_LIFECYCLE'],
      },
      { clock: () => now },
    );
    assert.equal(wrongProto.ok, false);
    if (!wrongProto.ok) assert.equal(wrongProto.code, 'PROTOCOL_MISMATCH');

    const wrongTarget = verifyPairingResponse(
      challenge,
      {
        pairingCode: challenge.pairingCode,
        nonce: challenge.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        targetPackageName: 'com.evil.other',
        targetVersionCode: 12,
        companionId: 'pixel-9',
        allowedCategories: ['SESSION_LIFECYCLE'],
      },
      { clock: () => now },
    );
    assert.equal(wrongTarget.ok, false);
    if (!wrongTarget.ok) assert.equal(wrongTarget.code, 'TARGET_MISMATCH');

    const okPair = verifyPairingResponse(
      challenge,
      {
        pairingCode: challenge.pairingCode,
        nonce: challenge.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        targetPackageName: 'com.example.target',
        targetVersionCode: 12,
        companionId: 'pixel-9',
        allowedCategories: ['SESSION_LIFECYCLE'],
      },
      { clock: () => now },
    );
    assert.equal(okPair.ok, true);

    // Replaying consumed challenge must fail
    const replay = verifyPairingResponse(
      challenge,
      {
        pairingCode: challenge.pairingCode,
        nonce: challenge.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        targetPackageName: 'com.example.target',
        targetVersionCode: 12,
        companionId: 'pixel-9',
        allowedCategories: ['SESSION_LIFECYCLE'],
      },
      { clock: () => now },
    );
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, 'PAIRING_REPLAYED');

    // Expired challenge must fail
    const expiring = createPairingChallenge({
      targetPackageName: 'com.example.target',
      ttlMs: 10_000,
      clock: () => now,
    });
    now += 20_000;
    const expRes = verifyPairingResponse(
      expiring,
      {
        pairingCode: expiring.pairingCode,
        nonce: expiring.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        targetPackageName: 'com.example.target',
        targetVersionCode: null,
        companionId: 'pixel-9',
        allowedCategories: ['SESSION_LIFECYCLE'],
      },
      { clock: () => now },
    );
    assert.equal(expRes.ok, false);
    if (!expRes.ok) assert.equal(expRes.code, 'PAIRING_EXPIRED');

    // Brute-force attempt lockout
    const lockChallenge = createPairingChallenge({
      targetPackageName: 'com.example.target',
      clock: () => now,
    });
    for (let i = 0; i < lockChallenge.maxAttempts; i++) {
      const bad = verifyPairingResponse(
        lockChallenge,
        {
          pairingCode: '000000',
          nonce: 'bad',
          protocolVersion: COMPANION_PROTOCOL_VERSION,
          targetPackageName: 'com.example.target',
          targetVersionCode: null,
          companionId: 'pixel-9',
          allowedCategories: [],
        },
        { clock: () => now },
      );
      assert.equal(bad.ok, false);
    }
    const locked = verifyPairingResponse(
      lockChallenge,
      {
        pairingCode: lockChallenge.pairingCode,
        nonce: lockChallenge.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        targetPackageName: 'com.example.target',
        targetVersionCode: null,
        companionId: 'pixel-9',
        allowedCategories: [],
      },
      { clock: () => now },
    );
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.code, 'LOCKED_OUT');
  });

  it('enforces target scoping, reconnect dedup, privacy redaction, quotas, and stop-blocks-writes', () => {
    const ch = createPairingChallenge({ targetPackageName: 'com.example.target' });
    const paired = verifyPairingResponse(
      ch,
      {
        pairingCode: ch.pairingCode,
        nonce: ch.nonce,
        protocolVersion: COMPANION_PROTOCOL_VERSION,
        targetPackageName: 'com.example.target',
        targetVersionCode: null,
        companionId: 'companion-1',
        allowedCategories: ['SESSION_LIFECYCLE'],
      },
      { maxEvents: 2 },
    );
    assert.equal(paired.ok, true);
    if (!paired.ok) return;

    const guard = createCompanionSessionGuard(paired.data);
    // Reject writes before explicit start()
    assert.equal(guard.ingestEvent(makeCompanionEvent(paired.data.sessionId)).ok, false);

    assert.equal(guard.start().ok, true);

    // Reject foreign package events
    const wrongPkg = guard.ingestEvent(
      makeCompanionEvent(paired.data.sessionId, { eventId: 'e_foreign', packageName: 'com.unrelated.app' }),
    );
    assert.equal(wrongPkg.ok, false);
    if (!wrongPkg.ok) assert.equal(wrongPkg.code, 'TARGET_MISMATCH');

    // Accept and redact secret
    const ok1 = guard.ingestEvent(
      makeCompanionEvent(paired.data.sessionId, {
        eventId: 'e1',
        sequenceNumber: 1,
        sanitizedDetail: 'Authorization: Bearer secret_token_value_999',
      }),
    );
    assert.equal(ok1.ok, true);
    if (ok1.ok && ok1.data.event) {
      assert.equal(ok1.data.event.sanitizedDetail.includes('secret_token_value_999'), false);
    }

    // Reconnect duplicate eventId is deduplicated cleanly
    const dup = guard.ingestEvent(
      makeCompanionEvent(paired.data.sessionId, { eventId: 'e1', sequenceNumber: 1 }),
    );
    assert.equal(dup.ok, true);
    if (dup.ok) assert.equal(dup.data.deduplicated, true);

    // Fill quota then verify quota rejection
    assert.equal(
      guard.ingestEvent(makeCompanionEvent(paired.data.sessionId, { eventId: 'e2', sequenceNumber: 2 })).ok,
      true,
    );
    const overQuota = guard.ingestEvent(
      makeCompanionEvent(paired.data.sessionId, { eventId: 'e3', sequenceNumber: 3 }),
    );
    assert.equal(overQuota.ok, false);
    if (!overQuota.ok) assert.equal(overQuota.code, 'QUOTA_REACHED');

    // Stop prevents further writes
    assert.equal(guard.stop().ok, true);
    const afterStop = guard.ingestEvent(
      makeCompanionEvent(paired.data.sessionId, { eventId: 'e4', sequenceNumber: 4 }),
    );
    assert.equal(afterStop.ok, false);
    if (!afterStop.ok) assert.equal(afterStop.code, 'SESSION_STOPPED');

    const snap = guard.getSession();
    assert.equal(snap.acceptedCount, 2);
    assert.equal(snap.duplicateCount, 1);
    assert.equal(snap.redactedCount, 1);
  });

  it('blocks SQLite extension loading and mutating SQL while allowing read-only schema queries', () => {
    const db: DatabaseStaticFileInfo = {
      archivePath: 'assets/sample.db',
      byteSize: 4096,
      isSqlite3Header: true,
      pageSize: 4096,
      fileFormatVersion: '3',
      textEncoding: 'UTF-8',
      tableCount: 1,
      indexCount: 0,
      tables: [
        {
          tableName: 'users',
          rootPage: 2,
          columns: [{ name: 'token', type: 'TEXT', isSensitiveName: true }],
          createSql: 'CREATE TABLE users (token TEXT)',
          evidenceLocation: 'assets/sample.db (sqlite_master page 1)',
        },
      ],
      warnings: [],
      integrity: { status: 'OK', notes: ['Header magic and page size valid.'] },
    };

    assert.equal(runReadOnlySqliteInspectQuery(db, "SELECT load_extension('evil.so')").allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(db, 'ATTACH DATABASE ":memory:" AS x').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(db, 'DELETE FROM users').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(db, 'SELECT 1; DROP TABLE users').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(db, 'PRAGMA writable_schema = ON').allowed, false);

    const info = runReadOnlySqliteInspectQuery(db, 'PRAGMA table_info(users)');
    assert.equal(info.allowed, true);
    assert.equal(info.rows.length, 1);
    assert.match(info.rows[0][3], /REDACTED/);
  });

  it('runs the isolated Automated Test Lab suite strictly on deterministic TEST_FIXTURE payloads', async () => {
    const report = await runTestingLabSuite();
    assert.equal(report.disclaimer, TESTING_LAB_DISCLAIMER);
    assert.equal(report.evidenceType, 'TEST_FIXTURE');
    assert.equal(report.runnerVersion, TESTING_LAB_VERSION);
    assert.ok(report.results.length >= 14);
    assert.equal(report.passedCount, report.results.length);
    assert.equal(report.failedCount, 0);
    assert.ok(report.results.every((r) => r.evidenceType === 'TEST_FIXTURE' && r.fixtureSha256.length === 64));
  });
});
