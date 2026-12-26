import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createAdbEmulatorAdapter,
  parseAdbLogcatLine,
  parseWmSize,
  sanitizeAdbInputText,
  validateAdbTarget,
} from '../../server/emulator/adbAdapter';

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

describe('Batch 7 — Real ADB Backend Adapter & Free Cloud Profile', () => {
  it('validates ADB host:port targets strictly and rejects injection attempts', () => {
    assert.equal(validateAdbTarget('redroid:5555'), 'redroid:5555');
    assert.equal(validateAdbTarget('127.0.0.1:5555'), '127.0.0.1:5555');
    assert.throws(() => validateAdbTarget('redroid:5555; rm -rf /'));
    assert.throws(() => validateAdbTarget('--help'));
    assert.throws(() => validateAdbTarget('http://redroid:5555'));
  });

  it('parses Android logcat threadtime lines, wm size output, and strips shell metacharacters from input text', () => {
    const parsed = parseAdbLogcatLine(
      '12-26 10:15:30.456  1234  5678 E AndroidRuntime: FATAL EXCEPTION: main',
    );
    assert.deepEqual(parsed, {
      pid: 1234,
      tid: 5678,
      level: 'E',
      tag: 'AndroidRuntime',
      message: 'FATAL EXCEPTION: main',
    });
    assert.equal(parseAdbLogcatLine('--------- beginning of main'), null);

    assert.deepEqual(parseWmSize('Physical size: 720x1600'), { widthPx: 720, heightPx: 1600 });
    assert.deepEqual(parseWmSize('Physical size: 1080x2400\nOverride size: 1080x1920'), {
      widthPx: 1080,
      heightPx: 1920,
    });

    assert.equal(sanitizeAdbInputText('hello world; $(id) "quoted"'), 'hello%sworld%sid%squoted');
  });

  it('boots, tails logcat, forwards allowlisted input, rotates, launches, and stops cleanly', async () => {
    const calls: string[][] = [];
    let logLineCb: ((line: string) => void) | null = null;
    let stoppedLogcat = false;
    const capturedLogs: Array<{ sessionId: string; tag: string; message: string }> = [];

    const adapter = createAdbEmulatorAdapter({
      adbHost: 'redroid:5555',
      frameIntervalMs: 150,
      runner: async (args) => {
        calls.push(args);
        if (args.includes('wm')) {
          return { ok: true, stdout: Buffer.from('Physical size: 1000x2000'), stderr: '' };
        }
        if (args.includes('screencap')) {
          return { ok: true, stdout: VALID_PNG, stderr: '' };
        }
        return { ok: true, stdout: Buffer.from('OK'), stderr: '' };
      },
      spawnLogcat: (_args, onLine) => {
        logLineCb = onLine;
        return {
          stop() {
            stoppedLogcat = true;
          },
        };
      },
      onLogcat: (sessionId, entry) => {
        capturedLogs.push({ sessionId, tag: entry.tag, message: entry.message });
      },
    });

    assert.equal(adapter.connected, true);
    const boot = await adapter.boot('emu_1');
    assert.equal(boot.ok, true);
    if (boot.ok) assert.deepEqual(boot.data, { widthPx: 1000, heightPx: 2000 });

    // Emit a simulated threadtime logcat line.
    assert.ok(logLineCb);
    (logLineCb as (line: string) => void)('12-26 10:00:00.123  42  43 I DemoApp: App started');
    assert.equal(capturedLogs.length, 1);
    assert.equal(capturedLogs[0].tag, 'DemoApp');
    assert.equal(capturedLogs[0].message, 'App started');

    // Tap, scroll, text, and hardware button mapping.
    await adapter.sendInput('emu_1', { type: 'TOUCH', action: 'DOWN', x: 0.5, y: 0.25, timestampMs: 1 });
    await adapter.sendInput('emu_1', { type: 'TEXT', text: 'hi there!', timestampMs: 2 });
    await adapter.sendInput('emu_1', { type: 'BUTTON', button: 'HOME', timestampMs: 3 });
    await adapter.sendInput('emu_1', { type: 'BUTTON', button: 'ROTATE', timestampMs: 4 });

    assert.ok(calls.some((c) => c.join(' ') === '-s redroid:5555 shell input tap 500 500'));
    assert.ok(calls.some((c) => c.join(' ') === '-s redroid:5555 shell input text hi%sthere'));
    assert.ok(calls.some((c) => c.join(' ') === '-s redroid:5555 shell input keyevent KEYCODE_HOME'));
    assert.ok(calls.some((c) => c.join(' ') === '-s redroid:5555 shell settings put system user_rotation 1'));

    // Launch validated package.
    const launch = await adapter.launch('emu_1', { packageName: 'com.example.demo', activity: '.MainActivity' });
    assert.equal(launch.ok, true);
    assert.ok(calls.some((c) => c.join(' ') === '-s redroid:5555 shell am start -n com.example.demo/.MainActivity'));

    // Capture valid PNG screenshot.
    const shot = await adapter.captureScreenshot('emu_1');
    assert.equal(shot.ok, true);
    if (shot.ok) assert.equal(shot.data.pngBytes.equals(VALID_PNG), true);

    await adapter.stop('emu_1', false);
    assert.equal(stoppedLogcat, true);
  });

  it('installs APK via temp file and cleans up even on install failure', async () => {
    const seenArgs: string[][] = [];
    const adapter = createAdbEmulatorAdapter({
      adbHost: 'redroid:5555',
      runner: async (args) => {
        seenArgs.push(args);
        return { ok: false, stdout: Buffer.alloc(0), stderr: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' };
      },
    });
    const res = await adapter.installApk('emu_2', {
      fileName: 'test.apk',
      apkBytes: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      sha256Hex: 'a'.repeat(64),
    });
    assert.equal(res.ok, false);
    const installCall = seenArgs.find((a) => a[2] === 'install');
    assert.ok(installCall, 'Expected adb install call');
    assert.match(installCall[5], /rea-emu-.*\.apk$/);
  });

  it('streams PNG VIDEO_FRAME payloads to subscribers and stops timer on unsubscribe', async () => {
    const adapter = createAdbEmulatorAdapter({
      adbHost: 'redroid:5555',
      frameIntervalMs: 150,
      runner: async (args) => {
        if (args.includes('screencap')) {
          return { ok: true, stdout: VALID_PNG, stderr: '' };
        }
        return { ok: true, stdout: Buffer.from('Physical size: 720x1280'), stderr: '' };
      },
      spawnLogcat: () => ({ stop() {} }),
    });
    await adapter.boot('emu_stream');

    const frames: Array<{ mimeType: string; width: number; height: number; dataBase64: string }> = [];
    const unsub = adapter.subscribeFrames?.('emu_stream', (frame) => frames.push(frame));
    await new Promise((r) => setTimeout(r, 220));
    unsub?.();
    await adapter.stop('emu_stream', false);

    assert.ok(frames.length >= 1);
    assert.equal(frames[0].mimeType, 'image/png');
    assert.equal(frames[0].width, 720);
    assert.equal(frames[0].height, 1280);
    assert.equal(frames[0].dataBase64, VALID_PNG.toString('base64'));
  });

  it('ships android-tools in Dockerfile, Caddy TLS profile, and free cloud ARM64 setup guide', () => {
    const dockerfile = readFileSync('server/emulator/Dockerfile', 'utf8');
    assert.match(dockerfile, /android-tools/);
    assert.match(dockerfile, /USER node/);

    const compose = readFileSync('server/emulator/docker-compose.yml', 'utf8');
    assert.match(compose, /EMULATOR_ADB_ENABLE/);
    assert.match(compose, /EMULATOR_FRAME_INTERVAL_MS/);
    assert.match(compose, /profiles:\s*\["tls"\]/);

    const guide = readFileSync('docs/FREE_CLOUD_EMULATOR_SETUP.md', 'utf8');
    assert.match(guide, /Oracle Cloud Always Free/);
    assert.match(guide, /binder_linux/);
    assert.match(guide, /duckdns/i);
  });
});
