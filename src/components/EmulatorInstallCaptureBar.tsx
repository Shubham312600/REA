import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Download,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Upload,
  Video,
} from 'lucide-react';
import type { InspectorProject } from '../core/models';
import { localStore } from '../core/storage';
import {
  MAX_EMULATOR_RECORDING_BYTES,
  MAX_EMULATOR_RECORDING_SECONDS,
  type EmulatorCaptureRecord,
  type EmulatorHostProfile,
  type EmulatorSessionRecord,
} from '../features/emulator/emulatorContracts';
import {
  captureEmulatorScreenshot,
  launchEmulatorPackage,
  recordEmulatorCaptureMeta,
  uploadAndInstallEmulatorApk,
} from '../features/emulator/emulatorGatewayClient';
import {
  buildEmulatorRecordingRecord,
  buildEmulatorScreenshotRecord,
  computeSha256Hex,
  createAutoReinstallController,
  createRecordingBoundsGuard,
  dataUrlToBytes,
  installAndLaunchProjectInEmulator,
  runEmulatorInstallPreflight,
  type AutoReinstallSnapshot,
  type EmulatorInstallPhase,
  type EmulatorRollbackTarget,
} from '../features/emulator/emulatorInstallAndCapture';
import { StatusChip } from './WorkstationUI';

interface SavedRecordingItem {
  record: EmulatorCaptureRecord;
  fileName: string;
  objectUrl: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function EmulatorInstallCaptureBar({
  project,
  host,
  session,
  canvasRef,
  hasFrame,
  allowLanHttp,
  onFeedback,
}: {
  project: InspectorProject;
  host: EmulatorHostProfile;
  session: EmulatorSessionRecord | null;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  hasFrame: boolean;
  allowLanHttp: boolean;
  onFeedback?: (tone: 'info' | 'error' | 'ready', text: string) => void;
}) {
  const [installPhase, setInstallPhase] = useState<EmulatorInstallPhase>('IDLE');
  const [installDetail, setInstallDetail] = useState<string | null>(null);
  const [busyInstall, setBusyInstall] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<EmulatorRollbackTarget | null>(null);
  const [activeApk, setActiveApk] = useState<{
    fileName: string;
    bytes: Uint8Array;
    sha256Hex: string;
  } | null>(null);
  const [previousApk, setPreviousApk] = useState<{
    fileName: string;
    bytes: Uint8Array;
    sha256Hex: string;
  } | null>(null);

  const [autoSnap, setAutoSnap] = useState<AutoReinstallSnapshot>({
    enabled: false,
    supportsRebuildHook: host.capabilities.supportsRebuildHook,
    stage: 'IDLE',
    lastRevisionId: null,
    lastSuccessAtMs: null,
    lastError: null,
    canRollback: false,
    previousApkLabel: null,
  });

  const [recording, setRecording] = useState(false);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);
  const [recordBytes, setRecordBytes] = useState(0);
  const [captures, setCaptures] = useState<EmulatorCaptureRecord[]>([]);
  const [savedRecordings, setSavedRecordings] = useState<SavedRecordingItem[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoCtrlRef = useRef<ReturnType<typeof createAutoReinstallController> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordGuardRef = useRef<ReturnType<typeof createRecordingBoundsGuard> | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartedAtRef = useRef<number>(0);
  const savedRecordingsRef = useRef<SavedRecordingItem[]>([]);
  savedRecordingsRef.current = savedRecordings;

  const preflight = useMemo(
    () => runEmulatorInstallPreflight(project, host.capabilities),
    [project.minSdkVersion, project.targetSdkVersion, project.nativeAbis, project.splitCount, host.capabilities],
  );

  // Initialize Auto-Reinstall controller bound to gateway's rebuild hook capability.
  useEffect(() => {
    const ctrl = createAutoReinstallController({
      supportsRebuildHook: host.capabilities.supportsRebuildHook,
      onTrigger: async (_revisionId, reportStage) => {
        reportStage('REBUILDING');
        return {
          ok: false,
          message:
            'No live host rebuild worker URL is paired in this browser session yet. Upload a rebuilt APK manually to install.',
        };
      },
    });
    autoCtrlRef.current = ctrl;
    const unsub = ctrl.subscribe((snap) => setAutoSnap(snap));
    return () => {
      unsub();
      ctrl.dispose();
      autoCtrlRef.current = null;
    };
  }, [host.hostId, host.capabilities.supportsRebuildHook]);

  // Clean up MediaRecorder, timers, and object URLs on unmount to prevent leaks.
  useEffect(() => {
    return () => {
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore teardown errors
        }
      }
      for (const item of savedRecordingsRef.current) {
        URL.revokeObjectURL(item.objectUrl);
      }
    };
  }, []);

  const isRunning = Boolean(session && session.state === 'RUNNING');

  const runInstallBytes = async (fileName: string, apkBytes: Uint8Array) => {
    if (!session || session.state !== 'RUNNING') {
      onFeedback?.('error', 'Boot an emulator session before installing an APK.');
      return;
    }
    setBusyInstall(true);
    setInstallPhase('PREFLIGHT');
    setInstallDetail('Preparing install…');
    try {
      const previous = activeApk
        ? {
            sha256Hex: activeApk.sha256Hex,
            fileName: activeApk.fileName,
            packageName: session.packageName,
            installedAtEpochMs: Date.now(),
          }
        : rollbackTarget;

      const res = await installAndLaunchProjectInEmulator(
        {
          sessionId: session.sessionId,
          project,
          capabilities: host.capabilities,
          fileName,
          apkBytes,
          previousTarget: previous,
          onPhase: (phase, detail) => {
            setInstallPhase(phase);
            setInstallDetail(detail);
          },
        },
        {
          computeSha256: computeSha256Hex,
          uploadAndInstall: (sid, payload) =>
            uploadAndInstallEmulatorApk(sid, payload, { allowPrivateLanHttp: allowLanHttp }),
          launchPackage: (sid, payload) =>
            launchEmulatorPackage(sid, payload, { allowPrivateLanHttp: allowLanHttp }),
        },
      );

      if (!res.ok) {
        setInstallPhase('FAILED');
        setInstallDetail(res.message);
        if (res.rollbackTarget) setRollbackTarget(res.rollbackTarget);
        onFeedback?.('error', res.message);
        return;
      }

      if (activeApk && activeApk.sha256Hex !== res.sha256Hex) {
        setPreviousApk(activeApk);
        setRollbackTarget({
          sha256Hex: activeApk.sha256Hex,
          fileName: activeApk.fileName,
          packageName: session.packageName,
          installedAtEpochMs: Date.now(),
        });
      }
      setActiveApk({ fileName, bytes: apkBytes, sha256Hex: res.sha256Hex });
      setInstallPhase('READY');
      const okMsg = res.launched
        ? `Installed & launched ${res.packageName ?? fileName} (${res.sha256Hex.slice(0, 10)}…).`
        : `Installed ${fileName} (${res.sha256Hex.slice(0, 10)}…).`;
      setInstallDetail(okMsg);
      onFeedback?.('ready', okMsg);
    } finally {
      setBusyInstall(false);
    }
  };

  const handleInstallProjectArchive = async () => {
    const archive = await localStore.getProjectArchive(project.id);
    if (!archive || archive.byteLength === 0) {
      const msg = 'No stored source APK archive was found locally for this project. Use Upload APK instead.';
      setInstallPhase('FAILED');
      setInstallDetail(msg);
      onFeedback?.('error', msg);
      return;
    }
    const baseName = project.fileMetadata.displayName.replace(/[^\w.-]/g, '_') || 'app.apk';
    const fileName = /\.(apk|apks|xapk)$/i.test(baseName) ? baseName : `${baseName}.apk`;
    await runInstallBytes(fileName, archive);
  };

  const handleCustomApkPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    await runInstallBytes(file.name, buf);
  };

  const handleRollback = async () => {
    if (!previousApk || (activeApk && previousApk.sha256Hex === activeApk.sha256Hex)) {
      onFeedback?.('info', 'No previous working APK bytes are retained in memory for rollback.');
      return;
    }
    await runInstallBytes(previousApk.fileName, previousApk.bytes);
  };

  const handleToggleAutoReinstall = () => {
    const ctrl = autoCtrlRef.current;
    if (!ctrl) return;
    const res = ctrl.setEnabled(!autoSnap.enabled);
    if (!res.ok) {
      onFeedback?.('info', res.message);
    }
  };

  const handleScreenshot = async () => {
    if (!session || session.state !== 'RUNNING') return;
    let pngBytes: Uint8Array | null = null;
    let sha256Hex: string | null = null;
    let width: number | null = session.widthPx;
    let height: number | null = session.heightPx;
    let sourceLabel = 'Live Docker Emulator Screenshot';

    // Prefer gateway-native ADB screencap; fall back to live streamed canvas frame only if present.
    const gwShot = await captureEmulatorScreenshot(session.sessionId, {
      allowPrivateLanHttp: allowLanHttp,
    });
    if (gwShot.ok && gwShot.data.pngBytes.byteLength > 0) {
      pngBytes = gwShot.data.pngBytes;
      sha256Hex = gwShot.data.sha256Hex ?? (await computeSha256Hex(pngBytes));
    } else if (hasFrame && canvasRef.current) {
      const dataUrl = canvasRef.current.toDataURL('image/png');
      pngBytes = dataUrlToBytes(dataUrl);
      sha256Hex = await computeSha256Hex(pngBytes);
      width = canvasRef.current.width;
      height = canvasRef.current.height;
      sourceLabel = 'Live Emulator Canvas Frame';
    } else {
      onFeedback?.(
        'error',
        gwShot.ok
          ? 'No screenshot bytes were returned.'
          : `${gwShot.message} Wait for a live frame before capturing.`,
      );
      return;
    }

    const id = `emu_cap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const built = buildEmulatorScreenshotRecord({
      id,
      projectId: project.id,
      sessionId: session.sessionId,
      packageName: session.packageName,
      pngBytes,
      sha256Hex,
      width,
      height,
      sourceLabel,
    });
    const existing = await localStore.getScreenshots(project.id);
    await localStore.saveScreenshots(project.id, [built.screenshot, ...existing].slice(0, 40));
    setCaptures((prev) => [built.capture, ...prev].slice(0, 20));
    void recordEmulatorCaptureMeta(
      session.sessionId,
      {
        kind: 'screenshot',
        byteSize: built.capture.byteSize,
        sha256Hex: built.capture.sha256Hex,
        width: built.capture.width,
        height: built.capture.height,
      },
      { allowPrivateLanHttp: allowLanHttp },
    );
    onFeedback?.(
      'ready',
      `Saved screenshot ${built.screenshot.fileName} (${formatBytes(built.capture.byteSize)}) to project evidence.`,
    );
  };

  const stopRecording = () => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        setRecording(false);
      }
    } else {
      setRecording(false);
    }
  };

  const handleToggleRecording = () => {
    if (recording) {
      stopRecording();
      return;
    }
    const canvas = canvasRef.current;
    if (!session || session.state !== 'RUNNING' || !hasFrame || !canvas) {
      onFeedback?.('info', 'Wait for live video frames on the emulator viewport before recording.');
      return;
    }
    if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      onFeedback?.('error', 'WebM canvas recording (MediaRecorder) is unavailable in this browser.');
      return;
    }

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : '';
    if (!mimeType) {
      onFeedback?.('error', 'This browser does not support video/webm encoding.');
      return;
    }

    const stream = canvas.captureStream(15);
    const guard = createRecordingBoundsGuard({
      maxSeconds: MAX_EMULATOR_RECORDING_SECONDS,
      maxBytes: MAX_EMULATOR_RECORDING_BYTES,
    });
    recordGuardRef.current = guard;
    recordChunksRef.current = [];
    recordStartedAtRef.current = Date.now();
    setRecordElapsedMs(0);
    setRecordBytes(0);

    const recorder = new MediaRecorder(stream, { mimeType });
    recorderRef.current = recorder;

    recorder.ondataavailable = (evt) => {
      if (!evt.data || evt.data.size === 0) return;
      const status = guard.tryAppend(evt.data.size, Date.now());
      if (status.canAppend) {
        recordChunksRef.current.push(evt.data);
        setRecordBytes(status.totalBytes);
      }
      if (status.shouldAutoStop) {
        stopRecording();
      }
    };

    recorder.onstop = () => {
      setRecording(false);
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(recordChunksRef.current, { type: 'video/webm' });
      const durationMs = Date.now() - recordStartedAtRef.current;
      recordChunksRef.current = [];
      if (blob.size === 0) return;
      void (async () => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const sha256Hex = await computeSha256Hex(bytes);
        const built = buildEmulatorRecordingRecord({
          id: `emu_rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          projectId: project.id,
          sessionId: session.sessionId,
          packageName: session.packageName,
          byteSize: blob.size,
          sha256Hex,
          durationMs,
          width: canvas.width,
          height: canvas.height,
        });
        const objectUrl = URL.createObjectURL(blob);
        setSavedRecordings((prev) => [{ record: built.record, fileName: built.fileName, objectUrl }, ...prev].slice(0, 6));
        setCaptures((prev) => [built.record, ...prev].slice(0, 20));
        void recordEmulatorCaptureMeta(
          session.sessionId,
          {
            kind: 'recording',
            byteSize: built.record.byteSize,
            sha256Hex: built.record.sha256Hex,
            durationMs: built.record.durationMs,
            width: built.record.width,
            height: built.record.height,
          },
          { allowPrivateLanHttp: allowLanHttp },
        );
        onFeedback?.('ready', `Recorded ${built.fileName} (${formatDuration(durationMs)}, ${formatBytes(blob.size)}).`);
      })();
    };

    recorder.start(1000);
    setRecording(true);
    recordTimerRef.current = window.setInterval(() => {
      const check = guard.check(Date.now());
      setRecordElapsedMs(check.elapsedMs);
      if (check.shouldAutoStop) stopRecording();
    }, 500);
  };

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container p-3 flex flex-col gap-3">
      {/* Preflight & Install Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex items-center gap-2 flex-wrap">
            {preflight.compatible ? (
              <ShieldCheck className="h-4 w-4 text-ready shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-error shrink-0" />
            )}
            <span className="text-xs font-semibold text-ink-primary">APK Compatibility &amp; Auto-Install</span>
            <StatusChip
              label={preflight.compatible ? 'COMPATIBLE' : 'BLOCKED'}
              tone={preflight.compatible ? 'ready' : 'error'}
            />
            {installPhase !== 'IDLE' && (
              <StatusChip
                label={installPhase.replace(/_/g, ' ')}
                tone={installPhase === 'READY' ? 'ready' : installPhase === 'FAILED' ? 'error' : 'caution'}
              />
            )}
          </div>
          <p className="text-[11px] text-ink-secondary leading-snug">
            {preflight.blockers.length > 0 ? preflight.blockers.join(' ') : preflight.summaryLabel}
            {preflight.warnings.length > 0 && preflight.compatible ? ` • ${preflight.warnings[0]}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            disabled={!isRunning || busyInstall || !preflight.compatible}
            onClick={() => void handleInstallProjectArchive()}
            className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-45 flex items-center gap-1.5"
          >
            {busyInstall ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            <span>Install &amp; Launch</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".apk,.apks,.xapk"
            onChange={(e) => void handleCustomApkPick(e)}
            className="sr-only"
            aria-label="Upload custom APK to emulator"
          />
          <button
            type="button"
            disabled={!isRunning || busyInstall}
            onClick={() => fileInputRef.current?.click()}
            className="h-8 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-high disabled:opacity-45 flex items-center gap-1"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload APK</span>
          </button>

          {previousApk && (
            <button
              type="button"
              disabled={!isRunning || busyInstall}
              onClick={() => void handleRollback()}
              className="h-8 px-2.5 rounded-lg border border-caution/45 bg-surface-low text-xs font-medium text-caution hover:opacity-90 disabled:opacity-45 flex items-center gap-1"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Rollback</span>
            </button>
          )}
        </div>
      </div>

      {installDetail && (
        <div
          role="status"
          className={`rounded-lg px-2.5 py-1.5 text-[11px] border ${
            installPhase === 'FAILED'
              ? 'border-error/30 bg-error-container/25 text-error'
              : installPhase === 'READY'
                ? 'border-ready/35 bg-surface-low text-ready'
                : 'border-outline-variant bg-surface-low text-ink-secondary'
          }`}
        >
          {installDetail}
        </div>
      )}

      {/* Auto-Reinstall Toggle + Capture Controls */}
      <div className="pt-2 border-t border-outline-variant/60 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-col gap-0.5 min-w-0">
          <label className="flex items-center gap-2 text-xs text-ink-primary cursor-pointer">
            <input
              type="checkbox"
              checked={autoSnap.enabled}
              onChange={handleToggleAutoReinstall}
              className="rounded border-outline-variant accent-primary"
            />
            <span className="font-medium">Auto-Reinstall on Save</span>
            {!host.capabilities.supportsRebuildHook && (
              <StatusChip label="REBUILD WORKER REQUIRED" tone="secondary" />
            )}
          </label>
          <span className="text-[10px] text-ink-secondary">
            {host.capabilities.supportsRebuildHook
              ? 'Triggers external rebuild → sign → install → relaunch while keeping the prior APK for rollback.'
              : 'No external rebuild worker attached on this gateway. Manual APK upload stays ready.'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            disabled={!isRunning}
            onClick={() => void handleScreenshot()}
            className="h-8 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-high disabled:opacity-45 flex items-center gap-1"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Screenshot</span>
          </button>

          <button
            type="button"
            disabled={!isRunning || (!recording && !hasFrame)}
            onClick={handleToggleRecording}
            className={`h-8 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 ${
              recording
                ? 'bg-error text-white hover:opacity-90'
                : 'border border-outline-variant bg-surface-low text-ink-primary hover:bg-surface-high'
            }`}
          >
            {recording ? <Square className="h-3 w-3" /> : <Video className="h-3.5 w-3.5" />}
            <span>
              {recording
                ? `Stop (${formatDuration(recordElapsedMs)} / ${formatBytes(recordBytes)})`
                : `Record .webm (max ${MAX_EMULATOR_RECORDING_SECONDS}s)`}
            </span>
          </button>
        </div>
      </div>

      {/* Saved Session Captures Strip */}
      {(captures.length > 0 || savedRecordings.length > 0) && (
        <div className="pt-2 border-t border-outline-variant/60 flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-secondary">
            <History className="h-3.5 w-3.5" />
            <span>Session Captures ({captures.length})</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {savedRecordings.map((item) => (
              <a
                key={item.record.id}
                href={item.objectUrl}
                download={item.fileName}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-mono-code text-ink-primary hover:bg-surface-high"
              >
                <Download className="h-3 w-3 text-primary" />
                <span>{item.fileName}</span>
                <span className="text-ink-secondary">
                  ({formatDuration(item.record.durationMs ?? 0)}, {formatBytes(item.record.byteSize)})
                </span>
              </a>
            ))}
            {captures
              .filter((c) => c.kind === 'screenshot')
              .slice(0, 4)
              .map((cap) => (
                <span
                  key={cap.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-mono-code text-ink-secondary"
                >
                  <Camera className="h-3 w-3 text-ready" />
                  <span>
                    PNG {formatBytes(cap.byteSize)} • {cap.sha256Hex.slice(0, 8)}
                  </span>
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
