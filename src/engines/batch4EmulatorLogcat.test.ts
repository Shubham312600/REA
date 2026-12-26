import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { EmulatorLogcatEntry } from '../features/emulator/emulatorContracts';
import {
  buildRuntimeSessionSummaryFromEmulator,
  createLogcatRingBuffer,
  filterLogcatEntries,
  groupEmulatorCrashes,
  redactEmulatorLogMessage,
} from '../features/emulator/emulatorLogcatEngine';
import { createEmulatorLogcatClient } from '../features/emulator/emulatorLogcatTransport';
import type { WebSocketLike } from '../features/emulator/emulatorStreamTransport';

function logEntry(overrides: Partial<EmulatorLogcatEntry> & { seq: number; message: string }): EmulatorLogcatEntry {
  return {
    timestampMs: 1_700_000_000_000 + overrides.seq * 100,
    level: 'I',
    pid: 1234,
    tid: 1234,
    tag: 'DemoApp',
    packageName: 'com.example.demo',
    redacted: false,
    isCrashLine: false,
    crashGroupId: null,
    ...overrides,
  };
}

class MockLogcatSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  closed = false;

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  emitJson(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: 'dropped' });
  }
  send() {}
  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'closed' });
  }
}

describe('Batch 4 — Live Logcat, Crash Detection & Exception Grouping', () => {
  it('redacts tokens, JWTs, cookies, and secret assignments while preserving stack frames', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF12345';
    const res = redactEmulatorLogMessage(`Bearer myTok123 jwt=${jwt} api_key=XYZ99 cookie="sid=1"`);
    assert.equal(res.redacted, true);
    assert.equal(res.text.includes('myTok123'), false);
    assert.equal(res.text.includes(jwt), false);
    assert.equal(res.text.includes('XYZ99'), false);
    assert.equal(res.text.includes('sid=1'), false);

    const frame = '    at com.example.demo.MainActivity.onCreate(MainActivity.kt:42)';
    const clean = redactEmulatorLogMessage(frame);
    assert.equal(clean.redacted, false);
    assert.equal(clean.text, frame);
  });

  it('deduplicates by seq, enforces bounded ring buffer cap, and filters cleanly', () => {
    const ring = createLogcatRingBuffer(10);
    const batch = Array.from({ length: 12 }, (_, idx) =>
      logEntry({
        seq: idx + 1,
        level: idx % 3 === 0 ? 'E' : 'D',
        tag: idx % 2 === 0 ? 'Net' : 'UI',
        packageName: idx === 11 ? 'com.other.app' : 'com.example.demo',
        message: idx === 10 ? 'password=secretVal line' : `msg ${idx + 1}`,
      }),
    );
    assert.equal(ring.pushBatch(batch), 12);
    // Re-pushing existing seqs is idempotent
    assert.equal(ring.push(logEntry({ seq: 12, message: 'dup' })), false);

    const stats = ring.getStats();
    assert.equal(stats.size, 10);
    assert.equal(stats.droppedCount, 2);
    assert.equal(stats.latestSeq, 12);
    assert.equal(stats.redactionCount, 1);

    const errsOnly = filterLogcatEntries(ring.getEntries(), { minLevel: 'E' });
    assert.ok(errsOnly.every((e) => e.level === 'E' || e.level === 'F'));

    const pkgFiltered = filterLogcatEntries(ring.getEntries(), { packageName: 'com.example.demo' });
    assert.ok(pkgFiltered.every((e) => e.packageName === 'com.example.demo'));

    const searchFiltered = filterLogcatEntries(ring.getEntries(), { search: 'redacted' });
    assert.equal(searchFiltered.length, 1);
  });

  it('groups repeated FATAL EXCEPTION blocks, ANRs, and native crashes accurately', () => {
    const entries: EmulatorLogcatEntry[] = [
      logEntry({ seq: 1, level: 'E', tag: 'AndroidRuntime', message: 'FATAL EXCEPTION: main', isCrashLine: true }),
      logEntry({ seq: 2, level: 'E', tag: 'AndroidRuntime', message: 'java.lang.NullPointerException: Attempt to invoke virtual method' }),
      logEntry({ seq: 3, level: 'E', tag: 'AndroidRuntime', message: '  at com.example.demo.MainActivity.onClick(MainActivity.kt:88)' }),
      logEntry({ seq: 4, level: 'I', tag: 'ActivityManager', message: 'unrelated info line', pid: 999 }),
      // Repeat exact same crash
      logEntry({ seq: 5, level: 'E', tag: 'AndroidRuntime', message: 'FATAL EXCEPTION: main', isCrashLine: true }),
      logEntry({ seq: 6, level: 'E', tag: 'AndroidRuntime', message: 'java.lang.NullPointerException: Attempt to invoke virtual method' }),
      logEntry({ seq: 7, level: 'E', tag: 'AndroidRuntime', message: '  at com.example.demo.MainActivity.onClick(MainActivity.kt:88)' }),
      // ANR
      logEntry({ seq: 8, level: 'E', tag: 'ActivityManager', pid: 999, message: 'ANR in com.example.demo (MainActivity)', isCrashLine: true }),
      // Native SIGSEGV
      logEntry({ seq: 9, level: 'F', tag: 'DEBUG', pid: 555, message: 'Fatal signal 11 (SIGSEGV), code 1 in tid 555', isCrashLine: true }),
      logEntry({ seq: 10, level: 'F', tag: 'DEBUG', pid: 555, message: '  #00 pc 000012ab /data/app/libnative.so' }),
    ];

    const groups = groupEmulatorCrashes(entries);
    assert.equal(groups.length, 3);

    const npe = groups.find((g) => g.kind === 'FATAL_EXCEPTION');
    assert.ok(npe);
    assert.equal(npe.count, 2);
    assert.equal(npe.exceptionType, 'java.lang.NullPointerException');
    assert.equal(npe.frames.length, 1);

    const anr = groups.find((g) => g.kind === 'ANR');
    assert.ok(anr);
    assert.equal(anr.packageName, 'com.example.demo');

    const sig = groups.find((g) => g.kind === 'NATIVE_CRASH');
    assert.ok(sig);
    assert.equal(sig.frames.length, 1);
  });

  it('builds compatible RuntimeSessionSummary records for evidence attachment', () => {
    const summary = buildRuntimeSessionSummaryFromEmulator({
      projectId: 'proj_1',
      sessionId: 'emu_abc',
      backend: 'redroid',
      stats: {
        size: 42,
        maxSize: 2000,
        latestSeq: 50,
        droppedCount: 8,
        redactionCount: 3,
        crashLineCount: 2,
      },
      startedAtEpochMs: 1000,
    });
    assert.equal(summary.projectId, 'proj_1');
    assert.equal(summary.providerId, 'docker-emulator-redroid');
    assert.equal(summary.state, 'ACTIVE');
    assert.equal(summary.totalObservedEvents, 42);
    assert.equal(summary.totalDroppedEvents, 8);
    assert.equal(summary.redactionCount, 3);
  });

  it('streams snapshot & live entries, buffers while paused, and requests afterSeq on reconnect', async () => {
    const sockets: MockLogcatSocket[] = [];
    const seenAfterSeq: number[] = [];
    const timers: Array<{ fn: () => void; cancelled: boolean }> = [];

    const client = createEmulatorLogcatClient({
      sessionId: 'emu_1',
      requestTicket: async (afterSeq) => {
        seenAfterSeq.push(afterSeq);
        return {
          ok: true,
          data: { wsUrl: `ws://127.0.0.1:8787/v1/sessions/emu_1/logcat?ticket=tk&afterSeq=${afterSeq}`, expiresAtMs: Date.now() + 30_000 },
        };
      },
      webSocketFactory: () => {
        const ws = new MockLogcatSocket();
        sockets.push(ws);
        return ws;
      },
      scheduleTimer: (fn) => {
        const t = { fn, cancelled: false };
        timers.push(t);
        return t;
      },
      cancelTimer: (h) => {
        (h as { cancelled: boolean }).cancelled = true;
      },
    });

    client.start();
    await Promise.resolve();
    sockets[0].open();
    sockets[0].emitJson({ type: 'LOGCAT_SNAPSHOT', entries: [logEntry({ seq: 1, message: 'boot' })] });
    assert.equal(client.getSnapshot().entries.length, 1);

    // Pause buffers live entries without changing visible list
    client.setPaused(true);
    sockets[0].emitJson({ type: 'LOGCAT', entry: logEntry({ seq: 2, message: 'while paused' }) });
    assert.equal(client.getSnapshot().entries.length, 1);
    assert.equal(client.getSnapshot().bufferedWhilePaused, 1);

    // Resume flushes buffered entries
    client.setPaused(false);
    assert.equal(client.getSnapshot().entries.length, 2);
    assert.equal(client.getSnapshot().bufferedWhilePaused, 0);

    // Reconnect sends latest seq (2)
    sockets[0].drop();
    timers[0].fn();
    await Promise.resolve();
    assert.deepEqual(seenAfterSeq, [0, 2]);

    client.stop();
    assert.equal(client.getSnapshot().streamState, 'CLOSED');
  });

  it('keeps EmulatorLogcatDrawer honest, accessible, and free of fake log generators', () => {
    const src = readFileSync('src/components/EmulatorLogcatDrawer.tsx', 'utf8');
    assert.match(src, /Pause logcat stream|Resume logcat stream/);
    assert.match(src, /Clear logcat buffer/);
    assert.match(src, /Attach to Evidence/);
    assert.match(src, /No FATAL EXCEPTION, ANR, or native signal crashes/);
    assert.equal(/Math\.random/.test(src), false);
  });
});
