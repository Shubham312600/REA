import { clampNormalizedCoord, type EmulatorInputEvent } from './emulatorContracts';

export interface FittedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NormalizedPointResult {
  x: number;
  y: number;
  inside: boolean;
}

/**
 * Computes the letterboxed rectangle inside a container so the remote Android
 * framebuffer maintains its exact aspect ratio without stretching or clipping.
 */
export function computeAspectFittedRect(
  containerWidth: number,
  containerHeight: number,
  frameWidth: number,
  frameHeight: number,
): FittedRect {
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0
  ) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const safeFrameW = Number.isFinite(frameWidth) && frameWidth > 0 ? frameWidth : 1080;
  const safeFrameH = Number.isFinite(frameHeight) && frameHeight > 0 ? frameHeight : 2400;
  const scale = Math.min(containerWidth / safeFrameW, containerHeight / safeFrameH);
  const width = safeFrameW * scale;
  const height = safeFrameH * scale;
  return {
    x: (containerWidth - width) / 2,
    y: (containerHeight - height) / 2,
    width,
    height,
  };
}

/**
 * Maps a DOM pointer coordinate into normalized [0, 1] Android display space,
 * honoring aspect-fit letterboxing in both portrait and landscape orientations.
 */
export function mapClientPointToNormalized(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number; width: number; height: number },
  frameWidth: number,
  frameHeight: number,
): NormalizedPointResult {
  const fit = computeAspectFittedRect(
    containerRect.width,
    containerRect.height,
    frameWidth,
    frameHeight,
  );
  if (fit.width <= 0 || fit.height <= 0) {
    return { x: 0, y: 0, inside: false };
  }
  const localX = clientX - containerRect.left - fit.x;
  const localY = clientY - containerRect.top - fit.y;
  const inside = localX >= 0 && localX <= fit.width && localY >= 0 && localY <= fit.height;
  return {
    x: clampNormalizedCoord(localX / fit.width),
    y: clampNormalizedCoord(localY / fit.height),
    inside,
  };
}

const KEY_CODE_MAP: Readonly<Record<string, string>> = {
  Enter: 'KEYCODE_ENTER',
  Backspace: 'KEYCODE_DEL',
  Delete: 'KEYCODE_FORWARD_DEL',
  Tab: 'KEYCODE_TAB',
  Escape: 'KEYCODE_BACK',
  ArrowUp: 'KEYCODE_DPAD_UP',
  ArrowDown: 'KEYCODE_DPAD_DOWN',
  ArrowLeft: 'KEYCODE_DPAD_LEFT',
  ArrowRight: 'KEYCODE_DPAD_RIGHT',
  Home: 'KEYCODE_MOVE_HOME',
  End: 'KEYCODE_MOVE_END',
  PageUp: 'KEYCODE_PAGE_UP',
  PageDown: 'KEYCODE_PAGE_DOWN',
  ' ': 'KEYCODE_SPACE',
  '-': 'KEYCODE_MINUS',
  '=': 'KEYCODE_EQUALS',
  '.': 'KEYCODE_PERIOD',
  ',': 'KEYCODE_COMMA',
  '/': 'KEYCODE_SLASH',
  ';': 'KEYCODE_SEMICOLON',
  "'": 'KEYCODE_APOSTROPHE',
  '[': 'KEYCODE_LEFT_BRACKET',
  ']': 'KEYCODE_RIGHT_BRACKET',
  '\\': 'KEYCODE_BACKSLASH',
};

/** Maps a browser KeyboardEvent.key to an allowlisted Android KEYCODE_* identifier. */
export function mapBrowserKeyToAndroidKeyCode(key: string): string | null {
  if (!key) return null;
  if (key in KEY_CODE_MAP) return KEY_CODE_MAP[key];
  if (/^[a-zA-Z]$/.test(key)) return `KEYCODE_${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `KEYCODE_${key}`;
  return null;
}

export interface ReconnectBackoffOptions {
  baseMs?: number;
  factor?: number;
  maxMs?: number;
  maxAttempts?: number;
  jitterRatio?: number;
  randomValue?: number;
}

/**
 * Computes bounded exponential backoff delay in milliseconds.
 * Returns null once maxAttempts is exceeded so UI can offer manual retry.
 */
export function computeReconnectDelayMs(
  attempt: number,
  options: ReconnectBackoffOptions = {},
): number | null {
  const maxAttempts = options.maxAttempts ?? 8;
  const safeAttempt = Math.max(0, Math.floor(attempt));
  if (safeAttempt >= maxAttempts) return null;
  const baseMs = options.baseMs ?? 500;
  const factor = options.factor ?? 2;
  const maxMs = options.maxMs ?? 15_000;
  const raw = Math.min(maxMs, baseMs * Math.pow(factor, safeAttempt));
  const jitterRatio = options.jitterRatio ?? 0.2;
  const rand = options.randomValue ?? Math.random();
  const jitter = (Math.max(0, Math.min(1, rand)) - 0.5) * 2 * jitterRatio;
  return Math.max(100, Math.round(raw * (1 + jitter)));
}

/** Simple throttle guard so pointer drag events do not flood the WebSocket channel. */
export function shouldAcceptTouchMove(
  lastSentAtMs: number,
  nowMs: number,
  minIntervalMs = 16,
): boolean {
  return nowMs - lastSentAtMs >= minIntervalMs;
}

/** Bounded FIFO queue for buffering input events briefly during WebSocket reconnects. */
export function createInputEventQueue(maxSize = 64) {
  const items: EmulatorInputEvent[] = [];
  const cap = Math.max(1, Math.floor(maxSize));
  return {
    enqueue(event: EmulatorInputEvent): void {
      if (items.length >= cap) {
        items.shift();
      }
      items.push(event);
    },
    flush(): EmulatorInputEvent[] {
      const drained = [...items];
      items.length = 0;
      return drained;
    },
    clear(): void {
      items.length = 0;
    },
    size(): number {
      return items.length;
    },
  };
}
