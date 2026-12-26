import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  Circle,
  Keyboard,
  MonitorSmartphone,
  Plug,
  Power,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  Unplug,
  Volume1,
  Volume2,
  WifiOff,
} from 'lucide-react';
import type { InspectorProject } from '../core/models';
import {
  type EmulatorHardwareButton,
  type EmulatorInputEvent,
  type EmulatorSessionRecord,
} from '../features/emulator/emulatorContracts';
import {
  bootEmulatorSession,
  connectEmulatorHost,
  createEmulatorSession,
  disconnectEmulatorHost,
  probeEmulatorCapabilities,
  sendEmulatorInputEvent,
  stopEmulatorSession,
} from '../features/emulator/emulatorGatewayClient';
import { emulatorSessionStore } from '../features/emulator/emulatorSessionStore';
import {
  createEmulatorStreamClient,
  type EmulatorStreamSnapshot,
  type EmulatorVideoFrame,
} from '../features/emulator/emulatorStreamTransport';
import {
  mapBrowserKeyToAndroidKeyCode,
  mapClientPointToNormalized,
  shouldAcceptTouchMove,
} from '../features/emulator/emulatorStreamUtils';
import { SectionHeader, StatusChip } from './WorkstationUI';
import { EmulatorLogcatDrawer } from './EmulatorLogcatDrawer';
import { EmulatorInstallCaptureBar } from './EmulatorInstallCaptureBar';

interface TapRipple {
  id: number;
  xPct: number;
  yPct: number;
}

const HARDWARE_BUTTONS: ReadonlyArray<{
  id: EmulatorHardwareButton;
  label: string;
  ariaLabel: string;
  icon: React.ReactNode;
}> = [
  { id: 'BACK', label: 'Back', ariaLabel: 'Android Back button', icon: <ArrowLeft className="h-3.5 w-3.5" /> },
  { id: 'HOME', label: 'Home', ariaLabel: 'Android Home button', icon: <Circle className="h-3.5 w-3.5" /> },
  { id: 'RECENTS', label: 'Recents', ariaLabel: 'Android Recents button', icon: <Square className="h-3.5 w-3.5" /> },
  { id: 'ROTATE', label: 'Rotate', ariaLabel: 'Rotate emulator display', icon: <RotateCw className="h-3.5 w-3.5" /> },
  { id: 'VOLUME_DOWN', label: 'Vol -', ariaLabel: 'Volume down', icon: <Volume1 className="h-3.5 w-3.5" /> },
  { id: 'VOLUME_UP', label: 'Vol +', ariaLabel: 'Volume up', icon: <Volume2 className="h-3.5 w-3.5" /> },
  { id: 'POWER', label: 'Power', ariaLabel: 'Power button', icon: <Power className="h-3.5 w-3.5" /> },
];

const INITIAL_STREAM_SNAP: EmulatorStreamSnapshot = {
  state: 'IDLE',
  reconnectAttempt: 0,
  nextReconnectDelayMs: null,
  bufferedInputCount: 0,
  lastError: null,
  lastAckAtMs: null,
  frameCount: 0,
  estimatedFps: null,
};

function sessionTone(state: string): 'ready' | 'caution' | 'error' | 'info' | 'secondary' {
  switch (state) {
    case 'RUNNING':
      return 'ready';
    case 'BOOTING':
    case 'INSTALLING':
    case 'RECONNECTING':
    case 'PAIRING':
      return 'caution';
    case 'ERROR':
      return 'error';
    default:
      return 'secondary';
  }
}

export function LiveEmulatorPanel({ project }: { project: InspectorProject }) {
  const snapshot = useSyncExternalStore(
    (cb) => emulatorSessionStore.subscribe(cb),
    () => emulatorSessionStore.getSnapshot(),
    () => emulatorSessionStore.getSnapshot(),
  );

  // Pairing form state — pairing token lives strictly in React state/memory (never localStorage).
  const [hostLabel, setHostLabel] = useState('Self-Hosted Docker Host');
  const [gatewayUrl, setGatewayUrl] = useState('http://127.0.0.1:8787');
  const [pairingToken, setPairingToken] = useState('');
  const [allowLanHttp, setAllowLanHttp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'error' | 'ready'; text: string } | null>(null);

  // Stream & viewport state
  const [streamSnap, setStreamSnap] = useState<EmulatorStreamSnapshot>(INITIAL_STREAM_SNAP);
  const [hasFrame, setHasFrame] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [ripples, setRipples] = useState<TapRipple[]>([]);
  const [localOrientation, setLocalOrientation] = useState<'portrait' | 'landscape'>('portrait');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const streamClientRef = useRef<ReturnType<typeof createEmulatorStreamClient> | null>(null);
  const lastMoveSentRef = useRef<number>(0);
  const pointerDownRef = useRef<boolean>(false);
  const rippleSeqRef = useRef<number>(1);
  const rippleTimersRef = useRef<number[]>([]);

  const host = snapshot.host;
  const session = snapshot.session;
  const orientation = session?.orientation ?? localOrientation;
  const frameWidth = orientation === 'landscape' ? (session?.heightPx ?? 2400) : (session?.widthPx ?? 1080);
  const frameHeight = orientation === 'landscape' ? (session?.widthPx ?? 1080) : (session?.heightPx ?? 2400);

  // Draw real decoded video frame onto the canvas when streamed by the gateway.
  const drawFrame = (frame: EmulatorVideoFrame) => {
    const canvas = canvasRef.current;
    if (!canvas || typeof Image === 'undefined') return;
    const img = new Image();
    img.onload = () => {
      if (canvas.width !== frame.width || canvas.height !== frame.height) {
        canvas.width = frame.width;
        canvas.height = frame.height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      setHasFrame(true);
    };
    img.src = `data:${frame.mimeType};base64,${frame.dataBase64}`;
  };

  // Start/stop the resilient WebSocket stream client whenever a RUNNING session exists.
  useEffect(() => {
    if (!host || !session || session.state !== 'RUNNING') {
      streamClientRef.current?.stop();
      streamClientRef.current = null;
      setStreamSnap(INITIAL_STREAM_SNAP);
      setHasFrame(false);
      return;
    }

    const client = createEmulatorStreamClient({
      sessionId: session.sessionId,
      onSessionState: (next: EmulatorSessionRecord) => {
        emulatorSessionStore.setSession(next);
      },
      onVideoFrame: (frame) => {
        drawFrame(frame);
      },
      onError: (_code, message) => {
        setFeedback({ tone: 'error', text: message });
      },
    });
    streamClientRef.current = client;
    const unsub = client.subscribe((snap) => setStreamSnap(snap));
    client.start();

    return () => {
      unsub();
      client.stop();
      streamClientRef.current = null;
    };
  }, [host?.hostId, session?.sessionId, session?.state]);

  // Clear pending ripple timers on unmount.
  useEffect(() => {
    return () => {
      for (const id of rippleTimersRef.current) {
        window.clearTimeout(id);
      }
      rippleTimersRef.current = [];
    };
  }, []);

  const spawnRipple = (x: number, y: number) => {
    const id = rippleSeqRef.current++;
    setRipples((prev) => [...prev.slice(-4), { id, xPct: x * 100, yPct: y * 100 }]);
    const timer = window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 380);
    rippleTimersRef.current.push(timer);
  };

  const dispatchInput = async (event: EmulatorInputEvent) => {
    if (!session || session.state !== 'RUNNING') return;
    if (event.type === 'BUTTON' && event.button === 'ROTATE') {
      setLocalOrientation((prev) => (prev === 'portrait' ? 'landscape' : 'portrait'));
    }
    const client = streamClientRef.current;
    if (client) {
      const outcome = client.sendInput(event);
      if (outcome !== 'DROPPED') return;
    }
    const res = await sendEmulatorInputEvent(session.sessionId, event, {
      allowPrivateLanHttp: allowLanHttp,
    });
    if (!res.ok) {
      setFeedback({ tone: 'error', text: res.message });
    }
  };

  const handleTestConnection = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await probeEmulatorCapabilities(gatewayUrl, pairingToken, {
        allowPrivateLanHttp: allowLanHttp,
      });
      if (!res.ok) {
        setFeedback({ tone: 'error', text: res.message });
        return;
      }
      const c = res.data.capabilities;
      setFeedback({
        tone: 'ready',
        text: `Reachable: ${c.backend} (Android ${c.androidRelease}, API ${c.apiLevel}, ABIs: ${c.supportedAbis.join(', ')}).`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await connectEmulatorHost(hostLabel, gatewayUrl, pairingToken, {
        allowPrivateLanHttp: allowLanHttp,
      });
      if (!res.ok) {
        setFeedback({ tone: 'error', text: res.message });
        return;
      }
      setPairingToken(''); // Clear form input once stored in ephemeral memory
      setFeedback({ tone: 'ready', text: `Paired with ${res.data.label}.` });
    } finally {
      setBusy(false);
    }
  };

  const handleStartAndBoot = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const created = await createEmulatorSession(
        { projectId: project.id, autoReinstallOnSave: false },
        { allowPrivateLanHttp: allowLanHttp },
      );
      if (!created.ok) {
        setFeedback({ tone: 'error', text: created.message });
        return;
      }
      const booted = await bootEmulatorSession(created.data.sessionId, {
        allowPrivateLanHttp: allowLanHttp,
      });
      if (!booted.ok) {
        setFeedback({ tone: 'error', text: booted.message });
        return;
      }
      setFeedback({ tone: 'ready', text: 'Emulator session is RUNNING and ready for streaming.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async (wipeData: boolean) => {
    if (!session) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await stopEmulatorSession(session.sessionId, wipeData, {
        allowPrivateLanHttp: allowLanHttp,
      });
      if (!res.ok) {
        setFeedback({ tone: 'error', text: res.message });
        return;
      }
      setFeedback({
        tone: 'info',
        text: wipeData ? 'Session stopped and throwaway data wiped.' : 'Emulator session stopped.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    streamClientRef.current?.stop();
    streamClientRef.current = null;
    disconnectEmulatorHost();
    setFeedback(null);
    setHasFrame(false);
  };

  const mapPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = viewportRef.current;
    if (!el) return null;
    return mapClientPointToNormalized(
      e.clientX,
      e.clientY,
      el.getBoundingClientRect(),
      frameWidth,
      frameHeight,
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!session || session.state !== 'RUNNING') return;
    const pt = mapPointer(e);
    if (!pt || !pt.inside) return;
    pointerDownRef.current = true;
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    spawnRipple(pt.x, pt.y);
    void dispatchInput({
      type: 'TOUCH',
      action: 'DOWN',
      x: pt.x,
      y: pt.y,
      pointerId: e.pointerId,
      timestampMs: Date.now(),
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || !session || session.state !== 'RUNNING') return;
    const now = Date.now();
    if (!shouldAcceptTouchMove(lastMoveSentRef.current, now, 16)) return;
    const pt = mapPointer(e);
    if (!pt) return;
    lastMoveSentRef.current = now;
    void dispatchInput({
      type: 'TOUCH',
      action: 'MOVE',
      x: pt.x,
      y: pt.y,
      pointerId: e.pointerId,
      timestampMs: now,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || !session || session.state !== 'RUNNING') return;
    pointerDownRef.current = false;
    const pt = mapPointer(e);
    void dispatchInput({
      type: 'TOUCH',
      action: 'UP',
      x: pt?.x ?? 0.5,
      y: pt?.y ?? 0.5,
      pointerId: e.pointerId,
      timestampMs: Date.now(),
    });
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || !session || session.state !== 'RUNNING') return;
    pointerDownRef.current = false;
    const pt = mapPointer(e);
    void dispatchInput({
      type: 'TOUCH',
      action: 'CANCEL',
      x: pt?.x ?? 0.5,
      y: pt?.y ?? 0.5,
      pointerId: e.pointerId,
      timestampMs: Date.now(),
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!session || session.state !== 'RUNNING') return;
    const el = viewportRef.current;
    if (!el) return;
    const pt = mapClientPointToNormalized(
      e.clientX,
      e.clientY,
      el.getBoundingClientRect(),
      frameWidth,
      frameHeight,
    );
    if (!pt.inside) return;
    e.preventDefault();
    void dispatchInput({
      type: 'SCROLL',
      x: pt.x,
      y: pt.y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
      timestampMs: Date.now(),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!session || session.state !== 'RUNNING') return;
    const keyCode = mapBrowserKeyToAndroidKeyCode(e.key);
    if (!keyCode) return;
    e.preventDefault();
    void dispatchInput({ type: 'KEY', keyCode, action: 'DOWN', timestampMs: Date.now() });
    void dispatchInput({ type: 'KEY', keyCode, action: 'UP', timestampMs: Date.now() });
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = textInput.trim();
    if (!clean) return;
    void dispatchInput({ type: 'TEXT', text: clean, timestampMs: Date.now() });
    setTextInput('');
  };

  return (
    <section className="flex flex-col gap-3" aria-label="Live Docker Emulator Stream">
      <SectionHeader
        title="Live Emulator Stream (Self-Hosted Docker)"
        icon={<MonitorSmartphone className="h-4.5 w-4.5" />}
        trailing={
          <StatusChip
            label={host ? (session?.state ?? 'CONNECTED') : 'DISCONNECTED'}
            tone={host ? sessionTone(session?.state ?? 'IDLE') : 'secondary'}
          />
        }
      />

      {!host ? (
        <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-sm font-semibold text-ink-primary">
                Connect Your Self-Hosted Android Emulator Host
              </h3>
              <p className="text-xs text-ink-secondary mt-0.5 leading-relaxed">
                Stream a real isolated Android OS (Redroid or QEMU/KVM via <code className="font-mono-code">server/emulator/docker-compose.yml</code>) directly into this workspace. Pairing tokens remain strictly in memory and are never saved to browser storage.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-secondary">
              Host Label
              <input
                type="text"
                value={hostLabel}
                onChange={(e) => setHostLabel(e.target.value)}
                placeholder="My Docker Emulator"
                className="h-9 px-3 rounded-lg border border-outline-variant bg-surface-container text-xs text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-secondary">
              Gateway URL (HTTPS or localhost)
              <input
                type="url"
                value={gatewayUrl}
                onChange={(e) => setGatewayUrl(e.target.value)}
                placeholder="https://emulator.example.com"
                className="h-9 px-3 rounded-lg border border-outline-variant bg-surface-container text-xs font-mono-code text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-secondary">
              Pairing Token (memory only)
              <input
                type="password"
                autoComplete="off"
                value={pairingToken}
                onChange={(e) => setPairingToken(e.target.value)}
                placeholder="Enter gateway Bearer token"
                className="h-9 px-3 rounded-lg border border-outline-variant bg-surface-container text-xs font-mono-code text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <label className="flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={allowLanHttp}
                onChange={(e) => setAllowLanHttp(e.target.checked)}
                className="rounded border-outline-variant accent-primary"
              />
              Allow plain HTTP on private LAN IP (local testing only)
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTestConnection()}
                className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-container text-xs font-medium text-ink-primary hover:bg-surface-high disabled:opacity-50 flex items-center gap-1.5"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Test Connection
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConnect()}
                className="h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Plug className="h-3.5 w-3.5" /> Connect Host
              </button>
            </div>
          </div>

          {feedback && (
            <div
              role="status"
              className={`rounded-lg px-3 py-2 text-xs ${
                feedback.tone === 'error'
                  ? 'bg-error-container/30 text-error border border-error/30'
                  : feedback.tone === 'ready'
                    ? 'bg-surface-container text-ink-primary border border-ready/40'
                    : 'bg-surface-container text-ink-secondary border border-outline-variant'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          {/* Connected Host Toolbar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-outline-variant/60">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-display text-sm font-semibold text-ink-primary truncate">{host.label}</span>
                <StatusChip
                  label={host.capabilities.backend === 'redroid' ? 'REDROID DOCKER' : 'QEMU/KVM DOCKER'}
                  tone="info"
                />
                <span className="text-[11px] font-mono-code text-ink-secondary">
                  Android {host.capabilities.androidRelease} (API {host.capabilities.apiLevel})
                </span>
              </div>
              <div className="text-[11px] font-mono-code text-ink-secondary mt-0.5 truncate">
                {host.baseUrl} • ABIs: {host.capabilities.supportedAbis.join(', ')}
                {streamSnap.estimatedFps !== null ? ` • ${streamSnap.estimatedFps} FPS` : ''}
                {session?.latencyMs !== null && session?.latencyMs !== undefined ? ` • ${session.latencyMs}ms` : ''}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap shrink-0">
              {(!session || session.state === 'DISCONNECTED' || session.state === 'ERROR') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStartAndBoot()}
                  className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {busy ? 'Booting…' : 'Boot Session'}
                </button>
              )}
              {session && session.state === 'RUNNING' && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStop(false)}
                    className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-container text-xs font-medium text-ink-primary hover:bg-surface-high disabled:opacity-50"
                  >
                    Stop
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStop(true)}
                    className="h-8 px-3 rounded-lg border border-error/40 text-xs font-medium text-error hover:bg-error-container/20 disabled:opacity-50 flex items-center gap-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Wipe
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleDisconnect}
                className="h-8 px-3 rounded-lg border border-outline-variant text-xs font-medium text-ink-secondary hover:text-ink-primary flex items-center gap-1"
              >
                <Unplug className="h-3.5 w-3.5" /> Disconnect
              </button>
            </div>
          </div>

          {/* Reconnect Banner */}
          {streamSnap.state === 'RECONNECTING' && (
            <div className="rounded-lg border border-caution/45 bg-caution-container/25 px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs text-caution">
              <div className="flex items-center gap-2 min-w-0">
                <WifiOff className="h-4 w-4 shrink-0" />
                <span>
                  Reconnecting (attempt {streamSnap.reconnectAttempt})
                  {streamSnap.nextReconnectDelayMs !== null
                    ? ` in ${(streamSnap.nextReconnectDelayMs / 1000).toFixed(1)}s`
                    : ''}
                  {streamSnap.bufferedInputCount > 0 ? ` • ${streamSnap.bufferedInputCount} input(s) queued` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => streamClientRef.current?.reconnectNow()}
                className="h-7 px-2.5 rounded-md border border-caution/50 bg-surface-low text-[11px] font-semibold text-caution hover:opacity-90"
              >
                Retry Now
              </button>
            </div>
          )}

          {/* Main Interactive Viewport + Remote Controls */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_280px] gap-4 items-start">
            {/* Aspect-fitted Device Frame */}
            <div className="flex flex-col items-center gap-2.5 min-w-0">
              <div
                ref={viewportRef}
                role="application"
                tabIndex={0}
                aria-label="Live Android emulator display"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
                onWheel={handleWheel}
                onKeyDown={handleKeyDown}
                className={`relative w-full overflow-hidden rounded-2xl border-2 border-outline-variant bg-[#0d1117] select-none touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  orientation === 'landscape' ? 'max-w-[640px] aspect-[16/9]' : 'max-w-[320px] aspect-[9/19.5]'
                }`}
              >
                <canvas
                  ref={canvasRef}
                  width={frameWidth}
                  height={frameHeight}
                  className={`w-full h-full object-contain ${hasFrame ? 'opacity-100' : 'opacity-0'}`}
                />

                {!hasFrame && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center gap-2 text-slate-300">
                    <MonitorSmartphone className="h-8 w-8 text-slate-400" />
                    <div className="text-xs font-semibold text-white">
                      {!session || session.state === 'DISCONNECTED'
                        ? 'Emulator Session Standby'
                        : session.state === 'BOOTING'
                          ? 'Booting Android OS…'
                          : host.capabilities.supportsVideoStream
                            ? 'Waiting for live video frames…'
                            : 'No live video adapter attached on gateway'}
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed max-w-[240px]">
                      {!session || session.state === 'DISCONNECTED'
                        ? 'Click Boot Session to attach to your self-hosted Docker Android container.'
                        : host.capabilities.supportsVideoStream
                          ? `Stream channel status: ${streamSnap.state}. Frames will appear here once ADB/scrcpy emits output.`
                          : 'This gateway reports no connected ADB/scrcpy container. Start Redroid or QEMU/KVM on your Docker host to stream real frames.'}
                    </p>
                  </div>
                )}

                {/* Local Tap Ripple Feedback */}
                {ripples.map((ripple) => (
                  <span
                    key={ripple.id}
                    aria-hidden="true"
                    style={{ left: `${ripple.xPct}%`, top: `${ripple.yPct}%` }}
                    className="pointer-events-none absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/80 bg-white/25 animate-ping"
                  />
                ))}
              </div>

              {/* Hardware Navigation Bar */}
              <div className="w-full max-w-[460px] flex flex-wrap items-center justify-center gap-1.5">
                {HARDWARE_BUTTONS.map((btn) => (
                  <button
                    key={btn.id}
                    type="button"
                    aria-label={btn.ariaLabel}
                    disabled={!session || session.state !== 'RUNNING'}
                    onClick={() =>
                      void dispatchInput({
                        type: 'BUTTON',
                        button: btn.id,
                        timestampMs: Date.now(),
                      })
                    }
                    className="h-8 px-2.5 rounded-lg border border-outline-variant bg-surface-container text-[11px] font-medium text-ink-primary hover:bg-surface-high disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-1"
                  >
                    {btn.icon}
                    <span>{btn.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Right Sidebar: Text Input & Stream Status */}
            <div className="flex flex-col gap-3 min-w-0">
              <form
                onSubmit={handleSendText}
                className="rounded-xl border border-outline-variant bg-surface-container p-3 flex flex-col gap-2"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                  <Keyboard className="h-3.5 w-3.5 text-primary" />
                  <span>Remote Keyboard Input</span>
                </div>
                <input
                  type="text"
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  disabled={!session || session.state !== 'RUNNING'}
                  placeholder="Type text to send to app…"
                  aria-label="Text to send to emulator"
                  className="h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <button
                  type="submit"
                  disabled={!session || session.state !== 'RUNNING' || !textInput.trim()}
                  className="h-8 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-45"
                >
                  Send Text
                </button>
                <p className="text-[11px] text-ink-secondary leading-snug">
                  You can also click the device viewport to send direct hardware keys (Enter, Backspace, arrows, letters).
                </p>
              </form>

              <div className="rounded-xl border border-outline-variant bg-surface-container p-3 flex flex-col gap-1.5 text-[11px] font-mono-code text-ink-secondary">
                <div className="text-xs font-sans font-semibold text-ink-primary">Stream Diagnostics</div>
                <div>Channel: {streamSnap.state}</div>
                <div>Frames: {streamSnap.frameCount}</div>
                <div>Orientation: {orientation} ({frameWidth}×{frameHeight})</div>
                <div>Queued inputs: {streamSnap.bufferedInputCount}</div>
                {streamSnap.lastError && (
                  <div className="text-error font-sans pt-1">{streamSnap.lastError}</div>
                )}
              </div>

              {feedback && (
                <div
                  role="status"
                  className={`rounded-lg px-3 py-2 text-xs ${
                    feedback.tone === 'error'
                      ? 'bg-error-container/30 text-error border border-error/30'
                      : feedback.tone === 'ready'
                        ? 'bg-surface-container text-ink-primary border border-ready/40'
                        : 'bg-surface-container text-ink-secondary border border-outline-variant'
                  }`}
                >
                  {feedback.text}
                </div>
              )}
            </div>
          </div>

          {/* Auto-Install, Compatibility Preflight & Screen/Video Capture (Batch 5) */}
          <EmulatorInstallCaptureBar
            project={project}
            host={host}
            session={session}
            canvasRef={canvasRef}
            hasFrame={hasFrame}
            allowLanHttp={allowLanHttp}
            onFeedback={(tone, text) => setFeedback({ tone, text })}
          />

          {/* Live Logcat, Crash Detection & Exception Grouping (Batch 4) */}
          <EmulatorLogcatDrawer
            projectId={project.id}
            session={session}
            onAttachedEvidence={(msg) => setFeedback({ tone: 'ready', text: msg })}
          />
        </div>
      )}
    </section>
  );
}
