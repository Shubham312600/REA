import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  computeAspectFittedRect,
  computeReconnectDelayMs,
  createInputEventQueue,
  mapBrowserKeyToAndroidKeyCode,
  mapClientPointToNormalized,
  shouldAcceptTouchMove,
} from '../features/emulator/emulatorStreamUtils';
import {
  createEmulatorStreamClient,
  type WebSocketLike,
} from '../features/emulator/emulatorStreamTransport';

class MockWebSocket implements WebSocketLike {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }

  drop(reason = 'network reset') {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason });
  }

  send(data: string) {
    if (this.readyState !== 1) throw new Error('Socket not open');
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'closed' });
  }
}

describe('Batch 3 — Live Device Viewport & Remote Input Controls', () => {
  it('computes letterboxed aspect-fit rects and normalizes pointer coordinates accurately', () => {
    // Portrait 1080x2400 inside wide 600x600 container -> centered pillarbox
    const fitPortrait = computeAspectFittedRect(600, 600, 1080, 2400);
    assert.equal(fitPortrait.height, 600);
    assert.equal(Math.round(fitPortrait.width), 270);
    assert.equal(Math.round(fitPortrait.x), 165);
    assert.equal(fitPortrait.y, 0);

    // Click inside letterbox bar -> inside: false, x clamped to 0
    const leftBar = mapClientPointToNormalized(50, 300, { left: 0, top: 0, width: 600, height: 600 }, 1080, 2400);
    assert.equal(leftBar.inside, false);
    assert.equal(leftBar.x, 0);
    assert.equal(leftBar.y, 0.5);

    // Click exact center -> (0.5, 0.5), inside: true
    const center = mapClientPointToNormalized(300, 300, { left: 0, top: 0, width: 600, height: 600 }, 1080, 2400);
    assert.equal(center.inside, true);
    assert.ok(Math.abs(center.x - 0.5) < 0.001);
    assert.ok(Math.abs(center.y - 0.5) < 0.001);

    // Landscape 2400x1080 inside tall 400x400 container
    const fitLand = computeAspectFittedRect(400, 400, 2400, 1080);
    assert.equal(fitLand.width, 400);
    assert.equal(Math.round(fitLand.height), 180);
    assert.equal(Math.round(fitLand.y), 110);

    // Zero container fails safely
    const zero = mapClientPointToNormalized(10, 10, { left: 0, top: 0, width: 0, height: 0 }, 1080, 2400);
    assert.equal(zero.inside, false);
  });

  it('maps browser keys to allowlisted Android KEYCODE_* identifiers', () => {
    assert.equal(mapBrowserKeyToAndroidKeyCode('Enter'), 'KEYCODE_ENTER');
    assert.equal(mapBrowserKeyToAndroidKeyCode('Backspace'), 'KEYCODE_DEL');
    assert.equal(mapBrowserKeyToAndroidKeyCode('Escape'), 'KEYCODE_BACK');
    assert.equal(mapBrowserKeyToAndroidKeyCode('ArrowDown'), 'KEYCODE_DPAD_DOWN');
    assert.equal(mapBrowserKeyToAndroidKeyCode(' '), 'KEYCODE_SPACE');
    assert.equal(mapBrowserKeyToAndroidKeyCode('a'), 'KEYCODE_A');
    assert.equal(mapBrowserKeyToAndroidKeyCode('7'), 'KEYCODE_7');
    assert.equal(mapBrowserKeyToAndroidKeyCode('Shift'), null);
    assert.equal(mapBrowserKeyToAndroidKeyCode('Meta'), null);
    assert.equal(mapBrowserKeyToAndroidKeyCode(''), null);
  });

  it('enforces bounded exponential reconnect backoff, move throttling, and FIFO input queue caps', () => {
    assert.equal(computeReconnectDelayMs(0, { baseMs: 500, jitterRatio: 0 }), 500);
    assert.equal(computeReconnectDelayMs(1, { baseMs: 500, jitterRatio: 0 }), 1000);
    assert.equal(computeReconnectDelayMs(10, { baseMs: 500, maxMs: 8000, maxAttempts: 12, jitterRatio: 0 }), 8000);
    assert.equal(computeReconnectDelayMs(8, { maxAttempts: 8 }), null);

    assert.equal(shouldAcceptTouchMove(100, 110, 16), false);
    assert.equal(shouldAcceptTouchMove(100, 116, 16), true);

    const q = createInputEventQueue(2);
    q.enqueue({ type: 'BUTTON', button: 'BACK', timestampMs: 1 });
    q.enqueue({ type: 'BUTTON', button: 'HOME', timestampMs: 2 });
    q.enqueue({ type: 'BUTTON', button: 'RECENTS', timestampMs: 3 });
    assert.equal(q.size(), 2);
    const flushed = q.flush();
    assert.equal(flushed.length, 2);
    if (flushed[0].type === 'BUTTON' && flushed[1].type === 'BUTTON') {
      assert.equal(flushed[0].button, 'HOME');
      assert.equal(flushed[1].button, 'RECENTS');
    }
    assert.equal(q.size(), 0);
  });

  it('streams frames, handles unexpected disconnects with buffered replay, and cleans up on stop()', async () => {
    const sockets: MockWebSocket[] = [];
    const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
    const frames: number[] = [];
    const errors: string[] = [];
    let now = 1000;

    const client = createEmulatorStreamClient({
      sessionId: 'emu_test_1',
      requestTicket: async () => ({
        ok: true,
        data: { wsUrl: 'ws://127.0.0.1:8787/v1/sessions/emu_test_1/stream?ticket=t1', expiresAtMs: now + 30_000 },
      }),
      webSocketFactory: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      scheduleTimer: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        scheduled.push(entry);
        return entry;
      },
      cancelTimer: (handle) => {
        (handle as { cancelled: boolean }).cancelled = true;
      },
      onVideoFrame: (f) => frames.push(f.width),
      onError: (_code, msg) => errors.push(msg),
      maxReconnectAttempts: 3,
      clock: () => now,
    });

    client.start();
    await Promise.resolve();
    assert.equal(sockets.length, 1);
    sockets[0].open();
    assert.equal(client.getSnapshot().state, 'OPEN');

    // Receive video frame and compute FPS after >1s
    sockets[0].receive({ type: 'VIDEO_FRAME', mimeType: 'image/png', dataBase64: 'AAAA', width: 1080, height: 2400 });
    now += 1100;
    sockets[0].receive({ type: 'VIDEO_FRAME', mimeType: 'image/png', dataBase64: 'BBBB', width: 1080, height: 2400 });
    assert.deepEqual(frames, [1080, 1080]);
    assert.equal(client.getSnapshot().frameCount, 2);
    assert.ok((client.getSnapshot().estimatedFps ?? 0) >= 1);

    // Send input while OPEN -> SENT immediately
    const sentRes = client.sendInput({ type: 'BUTTON', button: 'HOME', timestampMs: now });
    assert.equal(sentRes, 'SENT');
    assert.equal(sockets[0].sent.length, 1);

    // Unexpected drop -> RECONNECTING, queues input during downtime
    sockets[0].drop('wifi lost');
    assert.equal(client.getSnapshot().state, 'RECONNECTING');
    assert.equal(client.getSnapshot().reconnectAttempt, 1);
    const bufferedRes = client.sendInput({ type: 'BUTTON', button: 'BACK', timestampMs: now });
    assert.equal(bufferedRes, 'BUFFERED');
    assert.equal(client.getSnapshot().bufferedInputCount, 1);

    // Trigger reconnect timer -> flushes queued input upon open
    scheduled[0].fn();
    await Promise.resolve();
    assert.equal(sockets.length, 2);
    sockets[1].open();
    assert.equal(client.getSnapshot().state, 'OPEN');
    assert.equal(client.getSnapshot().bufferedInputCount, 0);
    assert.equal(sockets[1].sent.length, 1);
    assert.ok(sockets[1].sent[0].includes('BACK'));

    // Server error message surfaces cleanly
    sockets[1].receive({ type: 'ERROR', code: 'BUSY', message: 'Host busy' });
    assert.deepEqual(errors, ['Host busy']);

    // Manual stop cancels timers and sets CLOSED without reconnecting
    client.stop();
    assert.equal(client.getSnapshot().state, 'CLOSED');
    assert.equal(sockets[1].closed, true);
  });

  it('keeps LiveEmulatorPanel accessible, honest, and free of persistent token storage', () => {
    const src = readFileSync('src/components/LiveEmulatorPanel.tsx', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.equal(/\b(localStorage|sessionStorage)\b/.test(codeOnly), false);
    assert.equal(/window\.(alert|open)\b/.test(codeOnly), false);
    assert.match(src, /type="password"/);
    assert.match(src, /onPointerDown/);
    assert.match(src, /onPointerMove/);
    assert.match(src, /onPointerUp/);
    assert.match(src, /onWheel/);
    assert.match(src, /onKeyDown/);
    assert.match(src, /Android Back button/);
    assert.match(src, /Android Home button/);
    assert.match(src, /Android Recents button/);
    assert.match(src, /Rotate emulator display/);
    assert.match(src, /Volume down/);
    assert.match(src, /Volume up/);
    assert.match(src, /Power button/);
    assert.match(src, /No live video adapter attached on gateway/);
  });
});
