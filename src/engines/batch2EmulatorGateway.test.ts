import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import {
  SlidingWindowRateLimiter,
  WsTicketStore,
  computeWsAcceptKey,
  createUnconfiguredAdbAdapter,
  decodeWsClientFrames,
  encodeWsTextFrame,
  isOriginAllowed,
  sanitizeLogLine,
  validateApkUploadMeta,
  validateComponentName,
  validateInputEvent,
  validatePackageName,
  verifyGatewayToken,
  type EmulatorBackendAdapter,
} from '../../server/emulator/gatewayCore';
import { createEmulatorGatewayServer } from '../../server/emulator/gatewayServer';
import {
  bootEmulatorSession,
  captureEmulatorScreenshot,
  connectEmulatorHost,
  createEmulatorSession,
  disconnectEmulatorHost,
  fetchEmulatorLogcat,
  launchEmulatorPackage,
  requestEmulatorWsTicket,
  sendEmulatorInputEvent,
  stopEmulatorSession,
  uploadAndInstallEmulatorApk,
} from '../features/emulator/emulatorGatewayClient';
import { emulatorSessionStore } from '../features/emulator/emulatorSessionStore';

const TEST_TOKEN = 'test-pairing-token-0123456789abcdef';
const ALLOWED_ORIGIN = 'http://localhost:3000';
const TINY_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

function createMockAdapter(): EmulatorBackendAdapter & { receivedInputs: unknown[]; stopped: string[] } {
  const receivedInputs: unknown[] = [];
  const stopped: string[] = [];
  return {
    connected: true,
    receivedInputs,
    stopped,
    async boot() {
      return { ok: true, data: { widthPx: 1080, heightPx: 2400 } };
    },
    async installApk() {
      return { ok: true, data: { packageName: 'com.example.target' } };
    },
    async launch(_sid, input) {
      return { ok: true, data: { activeActivity: input.activity ?? '.MainActivity' } };
    },
    async sendInput(_sid, event) {
      receivedInputs.push(event);
      return { ok: true, data: { accepted: true } };
    },
    async captureScreenshot() {
      return { ok: true, data: { pngBytes: TINY_PNG, width: 1080, height: 2400 } };
    },
    async stop(sid) {
      stopped.push(sid);
      return { ok: true, data: { stopped: true } };
    },
  };
}

function encodeMaskedClientTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  const header =
    payload.length < 126
      ? Buffer.from([0x81, 0x80 | payload.length])
      : Buffer.from([0x81, 0x80 | 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
  return Buffer.concat([header, mask, masked]);
}

async function openRawWs(port: number, pathAndQuery: string, origin = ALLOWED_ORIGIN) {
  return new Promise<{ statusLine: string; headers: string; socket: net.Socket; initialData: Buffer }>((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write(
        [
          `GET ${pathAndQuery} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          `Origin: ${origin}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n'),
      );
    });
    let buf = Buffer.alloc(0);
    let settled = false;
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx !== -1) {
        settled = true;
        socket.off('data', onData);
        const rawHeaders = buf.subarray(0, idx).toString('utf8');
        const statusLine = rawHeaders.split('\r\n')[0];
        resolve({ statusLine, headers: rawHeaders, socket, initialData: buf.subarray(idx + 4) });
      }
    };
    socket.on('close', () => {
      if (!settled) {
        settled = true;
        reject(new Error(`WebSocket handshake closed early for ${pathAndQuery}`));
      }
    });
    socket.on('data', onData);
  });
}

describe('Batch 2 — Self-Hosted Docker Emulator Stack & Streaming Gateway', () => {
  it('verifies security primitives: constant-time auth, origins, redaction, regexes, and uploads', () => {
    assert.equal(verifyGatewayToken(`Bearer ${TEST_TOKEN}`, TEST_TOKEN), true);
    assert.equal(verifyGatewayToken('Bearer wrong-token', TEST_TOKEN), false);
    assert.equal(verifyGatewayToken(undefined, TEST_TOKEN), false);

    assert.equal(isOriginAllowed(undefined, [ALLOWED_ORIGIN]), true);
    assert.equal(isOriginAllowed(ALLOWED_ORIGIN, [ALLOWED_ORIGIN]), true);
    assert.equal(isOriginAllowed('https://evil.example', [ALLOWED_ORIGIN]), false);

    const redacted = sanitizeLogLine('Authorization: Bearer superSecret123 password=hunter2 token="abc"');
    assert.equal(redacted.includes('superSecret123'), false);
    assert.equal(redacted.includes('hunter2'), false);
    assert.equal(redacted.includes('abc'), false);
    assert.ok(redacted.includes('[REDACTED]'));

    assert.equal(validatePackageName('com.example.app').ok, true);
    assert.equal(validatePackageName('com.example; rm -rf /').ok, false);
    assert.equal(validateComponentName('.MainActivity').ok, true);
    assert.equal(validateComponentName('com.example.MainActivity').ok, true);
    assert.equal(validateComponentName('../Bad;id').ok, false);

    assert.equal(validateApkUploadMeta({ fileName: 'demo.apk', sizeBytes: 100 }).ok, true);
    assert.equal(validateApkUploadMeta({ fileName: '../evil.apk', sizeBytes: 100 }).ok, false);
    assert.equal(validateApkUploadMeta({ fileName: 'script.sh', sizeBytes: 100 }).ok, false);
    assert.equal(validateApkUploadMeta({ fileName: 'huge.apk', sizeBytes: 999, maxBytes: 100 }).ok, false);

    assert.equal(validateInputEvent({ type: 'TOUCH', action: 'DOWN', x: 2, y: -1, timestampMs: 1 }).ok, true);
    const clamped = validateInputEvent({ type: 'TOUCH', action: 'DOWN', x: 2, y: -1, timestampMs: 1 });
    if (clamped.ok && clamped.data.type === 'TOUCH') {
      assert.equal(clamped.data.x, 1);
      assert.equal(clamped.data.y, 0);
    }
    assert.equal(validateInputEvent({ type: 'TOUCH', action: 'DOWN', x: 0.5, y: 0.5, cmd: 'adb' }).ok, false);
    assert.equal(validateInputEvent({ type: 'BUTTON', button: 'REBOOT_HOST' }).ok, false);
  });

  it('enforces sliding-window rate limits, single-use WS tickets, and RFC 6455 frame round-trips', () => {
    let now = 10_000;
    const limiter = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 1000, clock: () => now });
    assert.equal(limiter.allow('k'), true);
    assert.equal(limiter.allow('k'), true);
    assert.equal(limiter.allow('k'), false);
    now += 1500;
    assert.equal(limiter.allow('k'), true);

    const store = new WsTicketStore({ ttlMs: 5000, clock: () => now });
    const { ticket } = store.mint('sess_1', 'owner_a');
    assert.equal(store.consume(ticket, 'sess_wrong'), null);
    const { ticket: t2 } = store.mint('sess_1', 'owner_a');
    assert.deepEqual(store.consume(t2, 'sess_1'), { ownerId: 'owner_a' });
    assert.equal(store.consume(t2, 'sess_1'), null); // Replay blocked

    assert.equal(computeWsAcceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
    const encoded = encodeWsTextFrame('{"ok":true}');
    const decoded = decodeWsClientFrames(encoded);
    assert.equal(decoded.frames.length, 1);
    assert.equal(decoded.frames[0].payload.toString('utf8'), '{"ok":true}');
  });

  it('fails closed with 503 when no ADB backend adapter is attached', async () => {
    const adapter = createUnconfiguredAdbAdapter();
    assert.equal(adapter.connected, false);
    const bootRes = await adapter.boot('s1');
    assert.equal(bootRes.ok, false);
    if (!bootRes.ok) {
      assert.equal(bootRes.status, 503);
      assert.equal(bootRes.code, 'EMULATOR_HOST_NOT_CONNECTED');
    }
    const shotRes = await adapter.captureScreenshot('s1');
    assert.equal(shotRes.ok, false);
  });

  it('runs end-to-end HTTP + WebSocket gateway flows with auth, isolation, redaction, and client store sync', async () => {
    const adapter = createMockAdapter();
    const { server, manager, close } = createEmulatorGatewayServer({
      pairingToken: TEST_TOKEN,
      allowedOrigins: [ALLOWED_ORIGIN],
      adapter,
      backend: 'redroid',
      maxSessions: 2,
      maxRequestsPerMinute: 120,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated minimal liveness
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      const health = (await healthRes.json()) as { ok: boolean; adapterConnected: boolean };
      assert.equal(health.ok, true);
      assert.equal(health.adapterConnected, true);

      // Auth & Origin rejection
      const unauth = await fetch(`${baseUrl}/v1/capabilities`);
      assert.equal(unauth.status, 401);
      const badOrigin = await fetch(`${baseUrl}/health`, { headers: { Origin: 'https://evil.example' } });
      assert.equal(badOrigin.status, 403);

      // Forbidden payload key rejected at HTTP layer
      const forbiddenBody = await fetch(`${baseUrl}/v1/sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd: 'id' }),
      });
      assert.equal(forbiddenBody.status, 400);

      // Client connects & stores non-secret host profile + in-memory token
      const conn = await connectEmulatorHost('Test Docker Host', baseUrl, TEST_TOKEN, { ownerId: 'alice' });
      assert.equal(conn.ok, true);
      assert.equal(emulatorSessionStore.getSnapshot().host?.baseUrl, baseUrl);
      assert.equal(emulatorSessionStore.getSnapshot().hasAuthToken, true);

      // Create & boot session
      const created = await createEmulatorSession({ projectId: 'proj_demo' }, { ownerId: 'alice' });
      assert.equal(created.ok, true);
      if (!created.ok) return;
      const sid = created.data.sessionId;

      // Cross-owner isolation
      const crossOwner = await fetch(`${baseUrl}/v1/sessions/${sid}`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}`, 'X-Owner-Id': 'mallory' },
      });
      assert.equal(crossOwner.status, 403);

      const booted = await bootEmulatorSession(sid, { ownerId: 'alice' });
      assert.equal(booted.ok, true);
      if (booted.ok) assert.equal(booted.data.state, 'RUNNING');

      // Upload APK with SHA-256 verification + install + mismatch rejection
      const apkBytes = Buffer.from('PK\x03\x04fake-test-apk-bytes');
      const apkSha = createHash('sha256').update(apkBytes).digest('hex');
      const badSha = await uploadAndInstallEmulatorApk(
        sid,
        { fileName: 'demo.apk', apkBytes, expectedSha256Hex: '0'.repeat(64) },
        { ownerId: 'alice' },
      );
      assert.equal(badSha.ok, false);
      if (!badSha.ok) assert.equal(badSha.status, 422);

      const installed = await uploadAndInstallEmulatorApk(
        sid,
        { fileName: 'demo.apk', apkBytes, expectedSha256Hex: apkSha },
        { ownerId: 'alice' },
      );
      assert.equal(installed.ok, true);
      if (installed.ok) assert.equal(installed.data.sha256Hex, apkSha);

      // Launch & input
      const launched = await launchEmulatorPackage(sid, { packageName: 'com.example.target', activity: '.HomeActivity' }, { ownerId: 'alice' });
      assert.equal(launched.ok, true);

      const inputRes = await sendEmulatorInputEvent(sid, { type: 'BUTTON', button: 'ROTATE', timestampMs: 1 }, { ownerId: 'alice' });
      assert.equal(inputRes.ok, true);
      assert.equal(adapter.receivedInputs.length, 1);

      // Logcat redaction + fetch
      manager.appendLogcat(sid, { level: 'E', tag: 'Net', message: 'Bearer leakedToken999 FATAL EXCEPTION: boom' });
      const logs = await fetchEmulatorLogcat(sid, 0, { ownerId: 'alice' });
      assert.equal(logs.ok, true);
      if (logs.ok) {
        assert.equal(logs.data.entries.length, 1);
        assert.equal(logs.data.entries[0].redacted, true);
        assert.equal(logs.data.entries[0].isCrashLine, true);
        assert.equal(logs.data.entries[0].message.includes('leakedToken999'), false);
      }

      // Real screenshot bytes
      const shot = await captureEmulatorScreenshot(sid, { ownerId: 'alice' });
      assert.equal(shot.ok, true);
      if (shot.ok) {
        assert.equal(Buffer.from(shot.data.pngBytes).equals(TINY_PNG), true);
        assert.ok(shot.data.sha256Hex);
      }

      // Single-use WS ticket & live WebSocket stream upgrade
      const ticketRes = await requestEmulatorWsTicket(sid, 'stream', { ownerId: 'alice' });
      assert.equal(ticketRes.ok, true);
      if (!ticketRes.ok) return;
      const wsPath = new URL(ticketRes.data.wsUrl).pathname + new URL(ticketRes.data.wsUrl).search;
      const ws = await openRawWs(port, wsPath);
      assert.ok(ws.statusLine.includes('101'));

      // Replay of same ticket must fail 401
      const replay = await openRawWs(port, wsPath);
      assert.ok(replay.statusLine.includes('401'));
      replay.socket.destroy();

      // Send masked TOUCH event over WS and expect INPUT_ACK
      const ackText = await new Promise<string>((resolve, reject) => {
        let buf = ws.initialData;
        const timer = setTimeout(() => reject(new Error('WS INPUT_ACK timeout')), 2000);
        const check = () => {
          const decoded = decodeWsClientFrames(buf);
          buf = decoded.remainder;
          for (const frame of decoded.frames) {
            const msg = frame.payload.toString('utf8');
            if (msg.includes('INPUT_ACK')) {
              clearTimeout(timer);
              resolve(msg);
              return;
            }
          }
        };
        check();
        ws.socket.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          check();
        });
        ws.socket.write(encodeMaskedClientTextFrame(JSON.stringify({ type: 'TOUCH', action: 'UP', x: 0.5, y: 0.5, timestampMs: 2 })));
      });
      assert.ok(ackText.includes('INPUT_ACK'));
      ws.socket.destroy();

      // Clean stop + disconnect clears in-memory token
      const stopped = await stopEmulatorSession(sid, true, { ownerId: 'alice' });
      assert.equal(stopped.ok, true);
      if (stopped.ok) assert.equal(stopped.data.state, 'DISCONNECTED');
      assert.equal(adapter.stopped.includes(sid), true);

      disconnectEmulatorHost();
      assert.equal(emulatorSessionStore.getSnapshot().host, null);
      assert.equal(emulatorSessionStore.getAuthToken(), null);
    } finally {
      disconnectEmulatorHost();
      await close();
    }
  });

  it('keeps Docker Compose and .env.example hardened with no hardcoded secrets or Docker socket mounts', () => {
    const compose = readFileSync('server/emulator/docker-compose.yml', 'utf8');
    const envExample = readFileSync('server/emulator/.env.example', 'utf8');
    const dockerfile = readFileSync('server/emulator/Dockerfile', 'utf8');

    assert.match(compose, /redroid\/redroid:/);
    assert.match(compose, /budtmo\/docker-android:/);
    assert.match(compose, /profiles:\s*\["qemu-kvm"\]/);
    assert.match(compose, /read_only:\s*true/);
    assert.match(compose, /no-new-privileges:true/);
    assert.match(compose, /cap_drop:\s*\n\s*-\s*ALL/);
    assert.equal(compose.includes('/var/run/docker.sock'), false);
    assert.match(envExample, /EMULATOR_PAIRING_TOKEN=replace-with-/);
    assert.match(dockerfile, /USER node/);
  });
});
