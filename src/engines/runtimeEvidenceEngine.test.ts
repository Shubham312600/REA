import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBoundedEventBuffer,
  parseImportedRuntimeLog,
  groupExceptionsBySignature,
  compareRuntimeSessions,
} from './runtimeEvidenceEngine';
import type { RuntimeEvent } from '../core/models';

function makeEvent(overrides: Partial<RuntimeEvent> = {}): RuntimeEvent {
  return {
    schemaVersion: 1,
    eventId: 'ev_1',
    sessionId: 'sess_a',
    projectId: 'proj_rt',
    sequenceNumber: 1,
    monotonicNanos: 1_000_000,
    wallClockEpochMs: 1_700_000_000_000,
    packageName: 'com.demo.app',
    threadName: 'main',
    category: 'UI_CALLBACK',
    classOrComponent: 'MainActivity',
    methodOrAction: 'onCreate',
    durationMicros: null,
    exceptionType: null,
    sanitizedDetail: 'Launched screen',
    providerId: 'authorized_debug_probe',
    providerVersion: '1.0',
    provenance: 'OBSERVED',
    droppedSincePrevious: 0,
    diagnosticFlags: [],
    ...overrides,
  };
}

describe('Phase 5 Authorized Runtime Evidence Engine', () => {
  it('enforces bounded buffer cap, exact drop accounting, duplicate ID dedup, and timestamp disorder flags', () => {
    const buf = createBoundedEventBuffer(50);

    // Duplicate ID rejected
    assert.equal(buf.push(makeEvent({ eventId: 'dup', monotonicNanos: 1000 })).accepted, true);
    assert.equal(buf.push(makeEvent({ eventId: 'dup', monotonicNanos: 2000 })).reason, 'DUPLICATE_ID');

    // Out-of-order monotonic timestamp flagged
    buf.push(makeEvent({ eventId: 'ooo', monotonicNanos: 500, wallClockEpochMs: 1_700_000_000_001 }));
    // Duplicate wall-clock timestamp flagged
    buf.push(makeEvent({ eventId: 'ts_dup', monotonicNanos: 2000, wallClockEpochMs: 1_700_000_000_001 }));

    // Overflow with 200 additional events
    for (let i = 0; i < 200; i++) {
      buf.push(makeEvent({
        eventId: `bulk_${i}`,
        monotonicNanos: 3000 + i * 100,
        wallClockEpochMs: 1_700_000_000_010 + i,
      }));
    }

    const snap = buf.snapshot();
    assert.equal(snap.events.length, 50);
    assert.equal(snap.duplicateCount, 1);
    assert.equal(snap.outOfOrderCount, 1);
    assert.equal(snap.droppedCount, 153);
    assert.ok(snap.events.some((e) => e.diagnosticFlags.includes('DROPPED_OVERFLOW_SUMMARY')));

    buf.clear();
    assert.equal(buf.snapshot().events.length, 0);
  });

  it('parses logcat threadtime and JSONL telemetry, recovers from malformed lines, and redacts secrets', () => {
    const logText = [
      '--------- beginning of main',
      '12-25 10:15:30.123  1234  5678 I MainActivity: onCreate completed',
      '12-25 10:15:31.000  1234  5678 E CrashTag: java.lang.NullPointerException: token=Bearer secret_tok_987654321',
      '{"eventId":"j1","category":"NETWORK_METADATA","detail":"POST /auth password=MyPassword99! api_key=AIzaFakeKey123456","classOrComponent":"HttpClient"}',
      '{not valid json',
      'completely unrecognized garbage line',
    ].join('\n');

    const res = parseImportedRuntimeLog(logText, {
      projectId: 'proj_rt',
      sessionId: 'sess_1',
      packageName: 'com.demo.app',
      referenceYear: 2026,
    });

    assert.equal(res.cancelled, false);
    assert.equal(res.parsedCount, 3);
    assert.equal(res.malformedCount, 2);
    assert.equal(res.redactedCount, 2);
    assert.ok(res.events.every((e) => e.provenance === 'OBSERVED'));
    assert.ok(res.events.every((e) => e.providerId.startsWith('user_imported_')));

    const serialized = JSON.stringify(res.events);
    assert.ok(!serialized.includes('secret_tok_987654321'));
    assert.ok(!serialized.includes('MyPassword99!'));
    assert.ok(!serialized.includes('AIzaFakeKey123456'));
    assert.ok(res.events.some((e) => e.category === 'EXCEPTION' && e.exceptionType === 'java.lang.NullPointerException'));
    assert.ok(res.events.some((e) => e.diagnosticFlags.includes('PRIVACY_REDACTED')));
  });

  it('supports AbortSignal cancellation during log import', () => {
    const ac = new AbortController();
    ac.abort();
    const res = parseImportedRuntimeLog('12-25 10:15:30.123  1  2 I Tag: hello', {
      projectId: 'proj_rt',
      sessionId: 'sess_cancel',
      signal: ac.signal,
    });
    assert.equal(res.cancelled, true);
    assert.equal(res.events.length, 0);
  });

  it('groups exception signatures and compares two runtime sessions with honest coverage caveat', () => {
    const sessionA: RuntimeEvent[] = [
      makeEvent({ eventId: 'a1', sessionId: 'A', category: 'UI_CALLBACK' }),
      makeEvent({
        eventId: 'a2',
        sessionId: 'A',
        category: 'EXCEPTION',
        exceptionType: 'IllegalStateException',
        classOrComponent: 'SyncWorker',
        sanitizedDetail: 'boom',
      }),
    ];
    const sessionB: RuntimeEvent[] = [
      makeEvent({ eventId: 'b1', sessionId: 'B', category: 'UI_CALLBACK' }),
      makeEvent({
        eventId: 'b2',
        sessionId: 'B',
        category: 'EXCEPTION',
        exceptionType: 'IllegalStateException',
        classOrComponent: 'SyncWorker',
        sanitizedDetail: 'boom again',
      }),
      makeEvent({
        eventId: 'b3',
        sessionId: 'B',
        category: 'EXCEPTION',
        exceptionType: 'IOException',
        classOrComponent: 'CacheStore',
        sanitizedDetail: 'disk full',
        droppedSincePrevious: 4,
      }),
    ];

    const groups = groupExceptionsBySignature([...sessionA, ...sessionB]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].exceptionType, 'IllegalStateException');
    assert.equal(groups[0].count, 2);
    assert.deepEqual(groups[0].sessionIds.sort(), ['A', 'B']);

    const cmp = compareRuntimeSessions(sessionA, sessionB);
    assert.equal(cmp.sessionATotal, 2);
    assert.equal(cmp.sessionBTotal, 3);
    assert.equal(cmp.categoryDeltas.EXCEPTION, 1);
    assert.deepEqual(cmp.newExceptionSignaturesInB, ['IOException::CacheStore']);
    assert.equal(cmp.droppedEventsInB, 4);
    assert.match(cmp.coverageCaveat, /absence of an event does not prove/i);
  });
});
