import type { EmulatorLogcatEntry } from './emulatorContracts';
import { requestEmulatorWsTicket } from './emulatorGatewayClient';
import {
  createLogcatRingBuffer,
  type LogcatBufferStats,
} from './emulatorLogcatEngine';
import type { WebSocketLike } from './emulatorStreamTransport';
import { computeReconnectDelayMs } from './emulatorStreamUtils';

export type LogcatStreamState = 'IDLE' | 'CONNECTING' | 'OPEN' | 'RECONNECTING' | 'CLOSED' | 'ERROR';

export interface EmulatorLogcatSnapshot {
  streamState: LogcatStreamState;
  paused: boolean;
  bufferedWhilePaused: number;
  entries: EmulatorLogcatEntry[];
  stats: LogcatBufferStats;
  reconnectAttempt: number;
  lastError: string | null;
}

export interface EmulatorLogcatClientOptions {
  sessionId: string;
  maxEntries?: number;
  requestTicket?: (afterSeq: number) => Promise<
    { ok: true; data: { wsUrl: string; expiresAtMs: number } } | { ok: false; code: string; message: string }
  >;
  webSocketFactory?: (url: string) => WebSocketLike;
  scheduleTimer?: (fn: () => void, ms: number) => unknown;
  cancelTimer?: (handle: unknown) => void;
  maxReconnectAttempts?: number;
}

/**
 * Resilient sequenced WebSocket client for the gateway's /logcat channel.
 * - Exchanges single-use WS tickets and requests incremental `afterSeq` on reconnect.
 * - Buffers incoming lines while paused so users can inspect stack traces safely.
 * - Deduplicates entries and enforces bounded memory caps via createLogcatRingBuffer.
 */
export function createEmulatorLogcatClient(options: EmulatorLogcatClientOptions) {
  const ring = createLogcatRingBuffer(options.maxEntries);
  const pausedQueue: EmulatorLogcatEntry[] = [];
  const scheduleTimer = options.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimer = options.cancelTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const wsFactory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
  const ticketFn =
    options.requestTicket ??
    (async (afterSeq: number) => {
      const res = await requestEmulatorWsTicket(options.sessionId, 'logcat');
      if (!res.ok) return res;
      const sep = res.data.wsUrl.includes('?') ? '&' : '?';
      return {
        ok: true as const,
        data: {
          wsUrl: `${res.data.wsUrl}${sep}afterSeq=${encodeURIComponent(String(afterSeq))}`,
          expiresAtMs: res.data.expiresAtMs,
        },
      };
    });

  let socket: WebSocketLike | null = null;
  let reconnectTimer: unknown = null;
  let manuallyStopped = false;
  let streamState: LogcatStreamState = 'IDLE';
  let paused = false;
  let reconnectAttempt = 0;
  let lastError: string | null = null;
  const listeners = new Set<(snap: EmulatorLogcatSnapshot) => void>();

  function getSnapshot(): EmulatorLogcatSnapshot {
    return {
      streamState,
      paused,
      bufferedWhilePaused: pausedQueue.length,
      entries: ring.getEntries(),
      stats: ring.getStats(),
      reconnectAttempt,
      lastError,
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

  function ingestEntries(batch: ReadonlyArray<EmulatorLogcatEntry>): void {
    if (batch.length === 0) return;
    if (paused) {
      for (const item of batch) {
        if (pausedQueue.length >= 500) pausedQueue.shift();
        pausedQueue.push(item);
      }
      emit();
      return;
    }
    const added = ring.pushBatch(batch);
    if (added > 0) emit();
  }

  function scheduleReconnect(reason: string): void {
    if (manuallyStopped) return;
    const delay = computeReconnectDelayMs(reconnectAttempt, {
      maxAttempts: options.maxReconnectAttempts ?? 8,
    });
    if (delay === null) {
      streamState = 'ERROR';
      lastError = `${reason} Max reconnect attempts reached.`;
      emit();
      return;
    }
    streamState = 'RECONNECTING';
    reconnectAttempt += 1;
    lastError = reason;
    emit();
    clearReconnectTimer();
    reconnectTimer = scheduleTimer(() => {
      reconnectTimer = null;
      void connectAttempt();
    }, delay);
  }

  async function connectAttempt(): Promise<void> {
    if (manuallyStopped) return;
    clearReconnectTimer();
    if (streamState !== 'RECONNECTING') {
      streamState = 'CONNECTING';
      lastError = null;
      emit();
    }

    const res = await ticketFn(ring.getLatestSeq());
    if (manuallyStopped) return;
    if (!res.ok) {
      scheduleReconnect(res.message || 'Unable to acquire logcat ticket.');
      return;
    }

    let ws: WebSocketLike;
    try {
      ws = wsFactory(res.data.wsUrl);
    } catch (err) {
      scheduleReconnect(err instanceof Error ? err.message : 'Logcat WebSocket open failed.');
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (manuallyStopped || socket !== ws) return;
      streamState = 'OPEN';
      reconnectAttempt = 0;
      lastError = null;
      emit();
    };

    ws.onmessage = (evt) => {
      if (socket !== ws || typeof evt.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(evt.data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === 'LOGCAT_SNAPSHOT' && Array.isArray(msg.entries)) {
        ingestEntries(msg.entries as EmulatorLogcatEntry[]);
      } else if (msg.type === 'LOGCAT' && msg.entry && typeof msg.entry === 'object') {
        ingestEntries([msg.entry as EmulatorLogcatEntry]);
      }
    };

    ws.onerror = () => {
      if (manuallyStopped || socket !== ws) return;
      lastError = 'Logcat stream error.';
      emit();
    };

    ws.onclose = (evt) => {
      if (socket !== ws) return;
      socket = null;
      if (manuallyStopped) {
        streamState = 'CLOSED';
        emit();
        return;
      }
      scheduleReconnect(evt?.reason || 'Logcat stream disconnected.');
    };
  }

  return {
    start(): void {
      manuallyStopped = false;
      reconnectAttempt = 0;
      void connectAttempt();
    },
    setPaused(nextPaused: boolean): void {
      if (paused === nextPaused) return;
      paused = nextPaused;
      if (!paused && pausedQueue.length > 0) {
        const drained = pausedQueue.splice(0, pausedQueue.length);
        ring.pushBatch(drained);
      }
      emit();
    },
    clear(): void {
      pausedQueue.length = 0;
      ring.clear();
      emit();
    },
    stop(): void {
      manuallyStopped = true;
      clearReconnectTimer();
      pausedQueue.length = 0;
      if (socket) {
        const old = socket;
        socket = null;
        try {
          old.close(1000, 'Client closed');
        } catch {
          // ignore
        }
      }
      streamState = 'CLOSED';
      emit();
    },
    getSnapshot,
    subscribe(listener: (snap: EmulatorLogcatSnapshot) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
