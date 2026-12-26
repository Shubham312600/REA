import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  EmulatorHardwareButton,
  EmulatorInputEvent,
  EmulatorLogLevel,
} from '../../src/features/emulator/emulatorContracts';
import {
  validateComponentName,
  validatePackageName,
  type EmulatorBackendAdapter,
  type EmulatorStreamFrame,
  type GatewayResult,
} from './gatewayCore';

const ADB_TARGET_RE = /^[a-zA-Z0-9._-]+:[0-9]{2,5}$/;
const KEYCODE_RE = /^KEYCODE_[A-Z0-9_]{1,32}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const LOGCAT_THREADTIME_RE =
  /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3}\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+([^:]+?)\s*:\s?(.*)$/;
const WM_SIZE_RE = /(\d{3,5})x(\d{3,5})/;

const BUTTON_TO_KEYCODE: Readonly<Record<Exclude<EmulatorHardwareButton, 'ROTATE'>, string>> = {
  BACK: 'KEYCODE_BACK',
  HOME: 'KEYCODE_HOME',
  RECENTS: 'KEYCODE_APP_SWITCH',
  VOLUME_UP: 'KEYCODE_VOLUME_UP',
  VOLUME_DOWN: 'KEYCODE_VOLUME_DOWN',
  POWER: 'KEYCODE_POWER',
};

export interface AdbExecResult {
  ok: boolean;
  stdout: Buffer;
  stderr: string;
  errorMessage?: string;
}

export type AdbRunner = (args: string[], options?: { timeoutMs?: number }) => Promise<AdbExecResult>;

export interface ParsedLogcatLine {
  level: EmulatorLogLevel;
  pid: number;
  tid: number;
  tag: string;
  message: string;
}

export interface LogcatProcessHandle {
  stop(): void;
}

export type LogcatSpawner = (
  args: string[],
  onLine: (line: string) => void,
) => LogcatProcessHandle;

export interface AdbEmulatorAdapterOptions {
  /** Target container address such as "redroid:5555" or "127.0.0.1:5555". */
  adbHost: string;
  /** Polling interval for low-bandwidth PNG frame streaming (default 350ms ≈ 3 FPS). */
  frameIntervalMs?: number;
  /** Safety cap on a single streamed frame buffer (default 4 MB). */
  maxFrameBytes?: number;
  /** Injectable command runner for testing (defaults to node:child_process execFile). */
  runner?: AdbRunner;
  /** Injectable logcat process spawner for testing (defaults to node:child_process spawn). */
  spawnLogcat?: LogcatSpawner;
  /** Callback invoked with parsed logcat entries to feed into gatewayCore session buffer. */
  onLogcat?: (sessionId: string, entry: ParsedLogcatLine) => void;
  clock?: () => number;
}

export function validateAdbTarget(adbHost: string): string {
  const clean = String(adbHost ?? '').trim();
  if (!ADB_TARGET_RE.test(clean)) {
    throw new Error(`Invalid EMULATOR_ADB_HOST "${clean}". Expected host:port (e.g. redroid:5555).`);
  }
  return clean;
}

/** Parses one `adb logcat -v threadtime` line into structured fields. */
export function parseAdbLogcatLine(rawLine: string): ParsedLogcatLine | null {
  const line = rawLine.replace(/\r$/, '').trim();
  const match = LOGCAT_THREADTIME_RE.exec(line);
  if (!match) return null;
  const [, pidStr, tidStr, lvl, tag, message] = match;
  return {
    pid: Number(pidStr),
    tid: Number(tidStr),
    level: lvl as EmulatorLogLevel,
    tag: tag.trim() || 'AndroidRuntime',
    message,
  };
}

/**
 * Strips shell metacharacters and control bytes before passing text to `input text`,
 * converting spaces to `%s` per Android input convention.
 */
export function sanitizeAdbInputText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F"'`$\\;|&<>(){}[\]!]/g, '')
    .replace(/ /g, '%s')
    .slice(0, 256);
}

/** Extracts pixel dimensions from a `wm size` output string. */
export function parseWmSize(raw: string): { widthPx: number; heightPx: number } {
  const overrideLine = /Override size:\s*(\d{3,5}x\d{3,5})/i.exec(raw);
  const target = overrideLine ? overrideLine[1] : raw;
  const match = WM_SIZE_RE.exec(target);
  if (!match) return { widthPx: 1080, heightPx: 2400 };
  return {
    widthPx: Math.max(240, Math.min(4096, Number(match[1]))),
    heightPx: Math.max(240, Math.min(4096, Number(match[2]))),
  };
}

function parsePackageSet(raw: string): Set<string> {
  const out = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^package:(.+)$/.exec(line.trim());
    if (!match) continue;
    const valid = validatePackageName(match[1]);
    if (valid.ok) out.add(valid.data);
  }
  return out;
}

/** Returns the first newly added valid Android package name between two `pm list packages -3` snapshots. */
export function detectInstalledPackageDiff(beforeOutput: string, afterOutput: string): string | null {
  const before = parsePackageSet(beforeOutput);
  const after = parsePackageSet(afterOutput);
  for (const pkg of after) {
    if (!before.has(pkg)) return pkg;
  }
  return null;
}

/** Default safe execFile runner (never spawns a shell). */
export function createExecFileAdbRunner(adbBinary = 'adb'): AdbRunner {
  return (args, options = {}) =>
    new Promise<AdbExecResult>((resolve) => {
      execFile(
        adbBinary,
        args,
        {
          encoding: 'buffer',
          timeout: options.timeoutMs ?? 20_000,
          maxBuffer: 12 * 1024 * 1024,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          const outBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
          const errStr = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');
          if (err) {
            resolve({
              ok: false,
              stdout: outBuf,
              stderr: errStr,
              errorMessage: err.message,
            });
            return;
          }
          resolve({ ok: true, stdout: outBuf, stderr: errStr });
        },
      );
    });
}

/** Default safe spawn logcat streamer (never spawns a shell). */
export function createSpawnLogcatStreamer(adbBinary = 'adb'): LogcatSpawner {
  return (args, onLine) => {
    const child = spawn(adbBinary, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let remainder = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = remainder + chunk.toString('utf8');
      const lines = text.split('\n');
      remainder = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) onLine(line);
      }
    });
    child.on('error', () => {
      // Handled gracefully by session stop/reconnect lifecycle.
    });
    return {
      stop() {
        try {
          child.kill('SIGTERM');
        } catch {
          // Process may already have exited.
        }
      },
    };
  };
}

/**
 * Real ADB-backed `EmulatorBackendAdapter` for self-hosted Redroid or QEMU/KVM
 * Docker containers. Optimized for single-user free cloud ARM/x86 hosts with
 * configurable low-bandwidth frame polling and strictly allowlisted execFile args.
 */
export function createAdbEmulatorAdapter(
  options: AdbEmulatorAdapterOptions,
): EmulatorBackendAdapter & { setLogcatHandler(cb: (sessionId: string, entry: ParsedLogcatLine) => void): void } {
  const target = validateAdbTarget(options.adbHost);
  const frameIntervalMs = Math.max(150, Math.min(5000, options.frameIntervalMs ?? 350));
  const maxFrameBytes = options.maxFrameBytes ?? 4 * 1024 * 1024;
  const run = options.runner ?? createExecFileAdbRunner();
  const spawnLogcat = options.spawnLogcat ?? createSpawnLogcatStreamer();
  const clock = options.clock ?? (() => Date.now());
  let onLogcat = options.onLogcat ?? null;

  const sessionDims = new Map<string, { widthPx: number; heightPx: number; rotation: number }>();
  const logcatHandles = new Map<string, LogcatProcessHandle>();
  const frameListeners = new Map<string, Set<(frame: EmulatorStreamFrame) => void>>();
  const frameTimers = new Map<string, ReturnType<typeof setInterval>>();
  const frameInFlight = new Set<string>();

  const targetArgs = (...rest: string[]) => ['-s', target, ...rest];

  const stopFramePump = (sessionId: string) => {
    const timer = frameTimers.get(sessionId);
    if (timer) {
      clearInterval(timer);
      frameTimers.delete(sessionId);
    }
    frameInFlight.delete(sessionId);
  };

  const ensureFramePump = (sessionId: string) => {
    if (frameTimers.has(sessionId)) return;
    const timer = setInterval(() => {
      const listeners = frameListeners.get(sessionId);
      if (!listeners || listeners.size === 0) {
        stopFramePump(sessionId);
        return;
      }
      if (frameInFlight.has(sessionId)) return;
      frameInFlight.add(sessionId);
      void (async () => {
        try {
          const cap = await run(targetArgs('exec-out', 'screencap', '-p'), { timeoutMs: 8_000 });
          if (!cap.ok || cap.stdout.byteLength < PNG_MAGIC.byteLength || cap.stdout.byteLength > maxFrameBytes) {
            return;
          }
          if (!cap.stdout.subarray(0, PNG_MAGIC.byteLength).equals(PNG_MAGIC)) {
            return;
          }
          const dims = sessionDims.get(sessionId) ?? { widthPx: 1080, heightPx: 2400 };
          const frame: EmulatorStreamFrame = {
            mimeType: 'image/png',
            dataBase64: cap.stdout.toString('base64'),
            width: dims.widthPx,
            height: dims.heightPx,
            timestampMs: clock(),
          };
          for (const cb of listeners) cb(frame);
        } finally {
          frameInFlight.delete(sessionId);
        }
      })();
    }, frameIntervalMs);
    frameTimers.set(sessionId, timer);
  };

  const stopLogcat = (sessionId: string) => {
    const handle = logcatHandles.get(sessionId);
    if (handle) {
      handle.stop();
      logcatHandles.delete(sessionId);
    }
  };

  const startLogcat = (sessionId: string) => {
    stopLogcat(sessionId);
    const handle = spawnLogcat(targetArgs('logcat', '-v', 'threadtime'), (rawLine) => {
      const parsed = parseAdbLogcatLine(rawLine);
      if (parsed && onLogcat) {
        onLogcat(sessionId, parsed);
      }
    });
    logcatHandles.set(sessionId, handle);
  };

  return {
    connected: true,

    setLogcatHandler(cb) {
      onLogcat = cb;
    },

    async boot(sessionId): Promise<GatewayResult<{ widthPx: number; heightPx: number }>> {
      const conn = await run(['connect', target], { timeoutMs: 15_000 });
      if (!conn.ok) {
        return {
          ok: false,
          code: 'ADB_CONNECT_FAILED',
          status: 503,
          message: `Could not connect to Android container at ${target}: ${conn.stderr || conn.errorMessage || 'unreachable'}`,
        };
      }
      const sizeRes = await run(targetArgs('shell', 'wm', 'size'), { timeoutMs: 10_000 });
      const dims = sizeRes.ok ? parseWmSize(sizeRes.stdout.toString('utf8')) : { widthPx: 1080, heightPx: 2400 };
      sessionDims.set(sessionId, { ...dims, rotation: 0 });
      startLogcat(sessionId);
      return { ok: true, data: dims };
    },

    async installApk(sessionId, input): Promise<GatewayResult<{ packageName: string | null }>> {
      const tmpApk = join(tmpdir(), `rea-emu-${randomUUID()}.apk`);
      try {
        const beforePkgsRes = await run(targetArgs('shell', 'pm', 'list', 'packages', '-3'), { timeoutMs: 8_000 });
        await writeFile(tmpApk, input.apkBytes);
        const res = await run(targetArgs('install', '-r', '-d', tmpApk), { timeoutMs: 120_000 });
        if (!res.ok) {
          return {
            ok: false,
            code: 'ADB_INSTALL_FAILED',
            status: 422,
            message: `adb install failed: ${res.stderr.trim() || res.stdout.toString('utf8').trim() || res.errorMessage || 'unknown error'}`,
          };
        }
        let detectedPkg: string | null = null;
        if (beforePkgsRes.ok) {
          const afterPkgsRes = await run(targetArgs('shell', 'pm', 'list', 'packages', '-3'), { timeoutMs: 8_000 });
          if (afterPkgsRes.ok) {
            detectedPkg = detectInstalledPackageDiff(
              beforePkgsRes.stdout.toString('utf8'),
              afterPkgsRes.stdout.toString('utf8'),
            );
          }
        }
        void sessionId;
        return { ok: true, data: { packageName: detectedPkg } };
      } finally {
        await unlink(tmpApk).catch(() => undefined);
      }
    },

    async launch(_sessionId, input): Promise<GatewayResult<{ activeActivity: string }>> {
      const pkg = validatePackageName(input.packageName);
      if (!pkg.ok) return pkg;
      const act = validateComponentName(input.activity);
      if (!act.ok) return act;

      if (act.data) {
        const component = `${pkg.data}/${act.data}`;
        const res = await run(targetArgs('shell', 'am', 'start', '-n', component), { timeoutMs: 15_000 });
        if (!res.ok) {
          return {
            ok: false,
            code: 'ADB_LAUNCH_FAILED',
            status: 500,
            message: `Launch failed: ${res.stderr.trim() || res.errorMessage || 'am start failed'}`,
          };
        }
        return { ok: true, data: { activeActivity: act.data } };
      }

      const res = await run(
        targetArgs('shell', 'monkey', '-p', pkg.data, '-c', 'android.intent.category.LAUNCHER', '1'),
        { timeoutMs: 15_000 },
      );
      if (!res.ok) {
        return {
          ok: false,
          code: 'ADB_LAUNCH_FAILED',
          status: 500,
          message: `Launcher activity start failed: ${res.stderr.trim() || res.errorMessage || 'monkey failed'}`,
        };
      }
      return { ok: true, data: { activeActivity: '.LAUNCHER' } };
    },

    async sendInput(sessionId, event: EmulatorInputEvent): Promise<GatewayResult<{ accepted: true }>> {
      const dims = sessionDims.get(sessionId) ?? { widthPx: 1080, heightPx: 2400, rotation: 0 };
      const px = (nx: number) => String(Math.round(Math.max(0, Math.min(1, nx)) * dims.widthPx));
      const py = (ny: number) => String(Math.round(Math.max(0, Math.min(1, ny)) * dims.heightPx));

      let args: string[] | null = null;
      if (event.type === 'TOUCH') {
        if (event.action === 'DOWN' || event.action === 'UP') {
          args = targetArgs('shell', 'input', 'tap', px(event.x), py(event.y));
        } else {
          return { ok: true, data: { accepted: true } };
        }
      } else if (event.type === 'SCROLL') {
        const endX = Math.max(0, Math.min(dims.widthPx, Math.round(event.x * dims.widthPx - event.deltaX)));
        const endY = Math.max(0, Math.min(dims.heightPx, Math.round(event.y * dims.heightPx - event.deltaY)));
        args = targetArgs('shell', 'input', 'swipe', px(event.x), py(event.y), String(endX), String(endY), '180');
      } else if (event.type === 'TEXT') {
        const safeText = sanitizeAdbInputText(event.text);
        if (!safeText) return { ok: true, data: { accepted: true } };
        args = targetArgs('shell', 'input', 'text', safeText);
      } else if (event.type === 'KEY') {
        if (event.action !== 'DOWN' || !KEYCODE_RE.test(event.keyCode)) {
          return { ok: true, data: { accepted: true } };
        }
        args = targetArgs('shell', 'input', 'keyevent', event.keyCode);
      } else if (event.type === 'BUTTON') {
        if (event.button === 'ROTATE') {
          const nextRot = dims.rotation === 0 ? 1 : 0;
          dims.rotation = nextRot;
          sessionDims.set(sessionId, {
            widthPx: dims.heightPx,
            heightPx: dims.widthPx,
            rotation: nextRot,
          });
          await run(targetArgs('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0'), { timeoutMs: 8_000 });
          args = targetArgs('shell', 'settings', 'put', 'system', 'user_rotation', String(nextRot));
        } else {
          const keycode = BUTTON_TO_KEYCODE[event.button];
          args = targetArgs('shell', 'input', 'keyevent', keycode);
        }
      }

      if (!args) return { ok: true, data: { accepted: true } };
      const res = await run(args, { timeoutMs: 8_000 });
      if (!res.ok) {
        return {
          ok: false,
          code: 'ADB_INPUT_FAILED',
          status: 500,
          message: `Input forwarding failed: ${res.stderr.trim() || res.errorMessage || 'adb input error'}`,
        };
      }
      return { ok: true, data: { accepted: true } };
    },

    async captureScreenshot(
      sessionId,
    ): Promise<GatewayResult<{ pngBytes: Buffer; width: number | null; height: number | null }>> {
      const cap = await run(targetArgs('exec-out', 'screencap', '-p'), { timeoutMs: 15_000 });
      if (!cap.ok || !cap.stdout.subarray(0, PNG_MAGIC.byteLength).equals(PNG_MAGIC)) {
        return {
          ok: false,
          code: 'ADB_SCREENSHOT_FAILED',
          status: 503,
          message: `Screenshot capture failed: ${cap.stderr.trim() || cap.errorMessage || 'invalid PNG output'}`,
        };
      }
      const dims = sessionDims.get(sessionId);
      return {
        ok: true,
        data: {
          pngBytes: cap.stdout,
          width: dims?.widthPx ?? null,
          height: dims?.heightPx ?? null,
        },
      };
    },

    subscribeFrames(sessionId, cb) {
      let set = frameListeners.get(sessionId);
      if (!set) {
        set = new Set();
        frameListeners.set(sessionId, set);
      }
      set.add(cb);
      ensureFramePump(sessionId);
      return () => {
        const current = frameListeners.get(sessionId);
        if (current) {
          current.delete(cb);
          if (current.size === 0) {
            frameListeners.delete(sessionId);
            stopFramePump(sessionId);
          }
        }
      };
    },

    async stop(sessionId, wipeData): Promise<GatewayResult<{ stopped: true }>> {
      stopFramePump(sessionId);
      stopLogcat(sessionId);
      frameListeners.delete(sessionId);
      sessionDims.delete(sessionId);
      if (wipeData) {
        await run(targetArgs('shell', 'input', 'keyevent', 'KEYCODE_HOME'), { timeoutMs: 5_000 }).catch(() => undefined);
      }
      return { ok: true, data: { stopped: true } };
    },
  };
}
