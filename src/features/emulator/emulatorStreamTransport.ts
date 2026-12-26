import type { EmulatorInputEvent, EmulatorSessionRecord } from './emulatorContracts';
import { requestEmulatorWsTicket } from './emulatorGatewayClient';
import { computeReconnectDelayMs, createInputEventQueue } from './emulatorStreamUtils';

export type EmulatorStreamConnectionState =
  | 'IDLE'
  | 'CONNECTING'
  | 'OPEN'
  | 'RECONNECTING'
  | 'CLOSED'
  | 'ERROR';

export interface EmulatorVideoFrame {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  dataBase64: string;
  width: number;
  height: number;
  timestampMs: number;
}

export interface EmulatorStreamSnapshot {
  state: EmulatorStreamConnectionState;
  reconnectAttempt: number;
  nextReconnectDelayMs: number | null;
  bufferedInputCount: number;
  lastError: string | null;
  lastAckAtMs: number | null;
  frameCount: number;
  estimatedFps: number | null;
}

export interface WebSocketLike {
  readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface EmulatorStreamClientOptions {
  sessionId: string;
  onSessionState?: (session: EmulatorSessionRecord) => void;
  onVideoFrame?: (frame: EmulatorVideoFrame) => void;
  onError?: (code: string, message: string) => void;
  requestTicket?: () => Promise<
    { ok: true; data: { wsUrl: string; expiresAtMs: number } } | { ok: false; code: string; message: string }
  >;
  webSocketFactory?: (url: string) => WebSocketLike;
  scheduleTimer?: (fn: () => void, ms: number) => unknown;
  cancelTimer?: (handle: unknown) => void;
  maxReconnectAttempts?: number;
  maxBufferedInputs?: number;
  clock?: () => number;
}

const WS_OPEN = 1;

/**
 * Resilient WebSocket stream client for the live Android emulator viewport.
 * - Uses single-use WS upgrade tickets so long-lived tokens never appear in URLs.
 * - Buffers structured input events briefly during reconnects and flushes on reopen.
 * - Reconnects automatically with bounded exponential backoff until max attempts.
 */
export function createEmulatorStreamClient(options: EmulatorStreamClientOptions) {
  const clock = options.clock ?? (() => Date.now());
  const scheduleTimer = options.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimer = options.cancelTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const wsFactory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
  const ticketFn =
    options.requestTicket ?? (() => requestEmulatorWsTicket(options.sessionId, 'stream'));
  const queue = createInputEventQueue(options.maxBufferedInputs ?? 64);

  let socket: WebSocketLike | null = null;
  let reconnectTimer: unknown = null;
  let manuallyStopped = false;
  let state: EmulatorStreamConnectionState = 'IDLE';
  let reconnectAttempt = 0;
  let nextReconnectDelayMs: number | null = null;
  let lastError: string | null = null;
  let lastAckAtMs: number | null = null;
  let frameCount = 0;
  let fpsWindowStartMs = clock();
  let fpsWindowFrames = 0;
  let estimatedFps: number | null = null;

  const listeners = new Set<(snap: EmulatorStreamSnapshot) => void>();

  function getSnapshot(): EmulatorStreamSnapshot {
    return {
      state,
      reconnectAttempt,
      nextReconnectDelayMs,
      bufferedInputCount: queue.size(),
      lastError,
      lastAckAtMs,
      frameCount,
      estimatedFps,
    };
  }

  function emit(): void {
    const snap = getSnapshot();
    for (const listener of listeners) {
      listener(snap);
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      cancelTimer(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect(reason: string): void {
    if (manuallyStopped) return;
    const delay = computeReconnectDelayMs(reconnectAttempt, {
      maxAttempts: options.maxReconnectAttempts ?? 8,
    });
    if (delay === null) {
      state = 'ERROR';
      nextReconnectDelayMs = null;
      lastError = `${reason} Max reconnect attempts reached.`;
      emit();
      return;
    }
    state = 'RECONNECTING';
    reconnectAttempt += 1;
    nextReconnectDelayMs = delay;
    lastError = reason;
    emit();
    clearReconnectTimer();
    reconnectTimer = scheduleTimer(() => {
      reconnectTimer = null;
      void connectAttempt();
    }, delay);
  }

  function handleMessage(rawData: unknown): void {
    if (typeof rawData !== 'string') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === 'SESSION_STATE' && msg.session && typeof msg.session === 'object') {
      options.onSessionState?.(msg.session as EmulatorSessionRecord);
      return;
    }
    if (msg.type === 'INPUT_ACK') {
      lastAckAtMs = clock();
      emit();
      return;
    }
    if (msg.type === 'VIDEO_FRAME' && typeof msg.dataBase64 === 'string') {
      const now = clock();
      frameCount += 1;
      fpsWindowFrames += 1;
      const elapsed = now - fpsWindowStartMs;
      if (elapsed >= 1000) {
        estimatedFps = Math.round((fpsWindowFrames * 1000) / elapsed);
        fpsWindowStartMs = now;
        fpsWindowFrames = 0;
      }
      const mimeType =
        msg.mimeType === 'image/png' || msg.mimeType === 'image/webp'
          ? msg.mimeType
          : 'image/jpeg';
      options.onVideoFrame?.({
        mimeType,
        dataBase64: msg.dataBase64,
        width: typeof msg.width === 'number' ? msg.width : 1080,
        height: typeof msg.height === 'number' ? msg.height : 2400,
        timestampMs: typeof msg.timestampMs === 'number' ? msg.timestampMs : now,
      });
      emit();
      return;
    }
    if (msg.type === 'ERROR') {
      const code = typeof msg.code === 'string' ? msg.code : 'STREAM_ERROR';
      const message = typeof msg.message === 'string' ? msg.message : 'Stream error.';
      lastError = message;
      options.onError?.(code, message);
      emit();
    }
  }

  async function connectAttempt(): Promise<void> {
    if (manuallyStopped) return;
    clearReconnectTimer();
    if (state !== 'RECONNECTING') {
      state = 'CONNECTING';
      lastError = null;
      emit();
    }

    const ticketRes = await ticketFn();
    if (manuallyStopped) return;
    if (!ticketRes.ok) {
      scheduleReconnect(ticketRes.message || 'Unable to acquire WebSocket ticket.');
      return;
    }

    let ws: WebSocketLike;
    try {
      ws = wsFactory(ticketRes.data.wsUrl);
    } catch (err) {
      scheduleReconnect(err instanceof Error ? err.message : 'WebSocket open failed.');
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (manuallyStopped || socket !== ws) return;
      state = 'OPEN';
      reconnectAttempt = 0;
      nextReconnectDelayMs = null;
      lastError = null;
      const queued = queue.flush();
      for (const evt of queued) {
        try {
          ws.send(JSON.stringify(evt));
        } catch {
          queue.enqueue(evt);
          break;
        }
      }
      emit();
    };

    ws.onmessage = (evt) => {
      if (socket !== ws) return;
      handleMessage(evt.data);
    };

    ws.onerror = () => {
      if (manuallyStopped || socket !== ws) return;
      lastError = 'WebSocket transport error.';
      emit();
    };

    ws.onclose = (evt) => {
      if (socket !== ws) return;
      socket = null;
      if (manuallyStopped) {
        state = 'CLOSED';
        nextReconnectDelayMs = null;
        emit();
        return;
      }
      const reason = evt?.reason || 'Emulator stream disconnected.';
      scheduleReconnect(reason);
    };
  }

  return {
    start(): void {
      manuallyStopped = false;
      reconnectAttempt = 0;
      nextReconnectDelayMs = null;
      void connectAttempt();
    },

    reconnectNow(): void {
      manuallyStopped = false;
      clearReconnectTimer();
      if (socket) {
        const old = socket;
        socket = null;
        try {
          old.close(1000, 'Manual reconnect');
        } catch {
          // ignore
        }
      }
      reconnectAttempt = 0;
      void connectAttempt();
    },

    sendInput(event: EmulatorInputEvent): 'SENT' | 'BUFFERED' | 'DROPPED' {
      if (socket && socket.readyState === WS_OPEN) {
        try {
          socket.send(JSON.stringify(event));
          return 'SENT';
        } catch {
          queue.enqueue(event);
          emit();
          return 'BUFFERED';
        }
      }
      if (state === 'CONNECTING' || state === 'RECONNECTING') {
        queue.enqueue(event);
        emit();
        return 'BUFFERED';
      }
      return 'DROPPED';
    },

    stop(): void {
      manuallyStopped = true;
      clearReconnectTimer();
      queue.clear();
      if (socket) {
        const old = socket;
        socket = null;
        try {
          old.close(1000, 'Client closed');
        } catch {
          // ignore
        }
      }
      state = 'CLOSED';
      nextReconnectDelayMs = null;
      emit();
    },

    getSnapshot,

    subscribe(listener: (snap: EmulatorStreamSnapshot) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
