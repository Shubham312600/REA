import type { InspectorProject, RuntimeScreenshotRecord } from '../../core/models';
import {
  MAX_EMULATOR_RECORDING_BYTES,
  MAX_EMULATOR_RECORDING_SECONDS,
  evaluateEmulatorApkCompatibility,
  type EmulatorApkCompatResult,
  type EmulatorCapabilities,
  type EmulatorCaptureRecord,
  type EmulatorSessionRecord,
} from './emulatorContracts';

export type EmulatorInstallPhase =
  | 'IDLE'
  | 'PREFLIGHT'
  | 'UPLOADING_INSTALLING'
  | 'LAUNCHING'
  | 'READY'
  | 'FAILED';

export type AutoReinstallStage =
  | 'IDLE'
  | 'WAITING_REBUILD'
  | 'REBUILDING'
  | 'SIGNING'
  | 'INSTALLING'
  | 'RELAUNCHING'
  | 'READY'
  | 'ROLLBACK_AVAILABLE'
  | 'FAILED';

export interface EmulatorPreflightSummary extends EmulatorApkCompatResult {
  summaryLabel: string;
}

/**
 * Evaluates a project's static manifest/archive metadata against the connected
 * live emulator's real API level, ABIs, and split APK support.
 */
export function runEmulatorInstallPreflight(
  project: Pick<InspectorProject, 'minSdkVersion' | 'targetSdkVersion' | 'nativeAbis' | 'splitCount'>,
  capabilities: EmulatorCapabilities,
): EmulatorPreflightSummary {
  const result = evaluateEmulatorApkCompatibility(
    {
      minSdk: project.minSdkVersion,
      targetSdk: project.targetSdkVersion,
      nativeAbis: project.nativeAbis,
      splitCount: project.splitCount,
    },
    capabilities,
  );
  const summaryLabel = result.compatible
    ? result.warnings.length > 0
      ? `Compatible with ${result.warnings.length} warning(s)`
      : `Compatible with Android ${capabilities.androidRelease} (API ${capabilities.apiLevel})`
    : `Blocked by ${result.blockers.length} incompatibility issue(s)`;
  return { ...result, summaryLabel };
}

export interface EmulatorRollbackTarget {
  sha256Hex: string;
  fileName: string;
  packageName: string | null;
  installedAtEpochMs: number;
}

export interface InstallAndLaunchInput {
  sessionId: string;
  project: Pick<
    InspectorProject,
    'id' | 'name' | 'packageNameHint' | 'minSdkVersion' | 'targetSdkVersion' | 'nativeAbis' | 'splitCount'
  >;
  capabilities: EmulatorCapabilities;
  fileName: string;
  apkBytes: Uint8Array;
  launcherActivity?: string | null;
  previousTarget?: EmulatorRollbackTarget | null;
  onPhase?: (phase: EmulatorInstallPhase, detail: string) => void;
}

export interface InstallAndLaunchDeps {
  computeSha256: (bytes: Uint8Array) => Promise<string>;
  uploadAndInstall: (
    sessionId: string,
    input: { fileName: string; apkBytes: Uint8Array; expectedSha256Hex?: string },
  ) => Promise<
    | { ok: true; data: { session: EmulatorSessionRecord; sha256Hex: string; packageName: string | null } }
    | { ok: false; code: string; message: string }
  >;
  launchPackage: (
    sessionId: string,
    input: { packageName: string; activity?: string | null },
  ) => Promise<
    | { ok: true; data: EmulatorSessionRecord }
    | { ok: false; code: string; message: string }
  >;
  now?: () => number;
}

export type InstallAndLaunchResult =
  | {
      ok: true;
      session: EmulatorSessionRecord;
      sha256Hex: string;
      packageName: string | null;
      launched: boolean;
      rollbackTarget: EmulatorRollbackTarget | null;
      warnings: string[];
    }
  | {
      ok: false;
      phase: EmulatorInstallPhase;
      code: string;
      message: string;
      blockers: string[];
      rollbackTarget: EmulatorRollbackTarget | null;
    };

/** Computes lowercase hex SHA-256 using Web Crypto (works in browser, Capacitor WebView, and Node 22). */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable in this runtime.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Validates compatibility, hashes the APK, uploads/installs via the gateway,
 * and launches the package while keeping any previous working APK target for rollback.
 */
export async function installAndLaunchProjectInEmulator(
  input: InstallAndLaunchInput,
  deps: InstallAndLaunchDeps,
): Promise<InstallAndLaunchResult> {
  const now = deps.now ?? (() => Date.now());
  const prevTarget = input.previousTarget ?? null;

  input.onPhase?.('PREFLIGHT', 'Checking APK API level, ABIs, and split compatibility…');
  const preflight = runEmulatorInstallPreflight(input.project, input.capabilities);
  if (!preflight.compatible) {
    input.onPhase?.('FAILED', preflight.blockers[0] ?? 'APK is incompatible with the emulator.');
    return {
      ok: false,
      phase: 'PREFLIGHT',
      code: 'COMPAT_BLOCKED',
      message: preflight.blockers.join(' '),
      blockers: preflight.blockers,
      rollbackTarget: prevTarget,
    };
  }

  if (input.apkBytes.byteLength === 0) {
    return {
      ok: false,
      phase: 'PREFLIGHT',
      code: 'EMPTY_APK',
      message: 'APK payload is empty. Select a valid .apk, .apks, or .xapk archive.',
      blockers: [],
      rollbackTarget: prevTarget,
    };
  }

  let sha256Hex: string;
  try {
    sha256Hex = await deps.computeSha256(input.apkBytes);
  } catch (err) {
    return {
      ok: false,
      phase: 'UPLOADING_INSTALLING',
      code: 'HASH_FAILED',
      message: err instanceof Error ? err.message : 'Unable to compute APK SHA-256 digest.',
      blockers: [],
      rollbackTarget: prevTarget,
    };
  }

  input.onPhase?.('UPLOADING_INSTALLING', `Uploading & installing ${input.fileName}…`);
  const installRes = await deps.uploadAndInstall(input.sessionId, {
    fileName: input.fileName,
    apkBytes: input.apkBytes,
    expectedSha256Hex: sha256Hex,
  });
  if (!installRes.ok) {
    input.onPhase?.('FAILED', installRes.message);
    return {
      ok: false,
      phase: 'UPLOADING_INSTALLING',
      code: installRes.code,
      message: installRes.message,
      blockers: [],
      rollbackTarget: prevTarget,
    };
  }

  const pkgName = installRes.data.packageName ?? input.project.packageNameHint;
  if (!pkgName) {
    input.onPhase?.('READY', 'APK installed. No package name detected for automatic launch.');
    return {
      ok: true,
      session: installRes.data.session,
      sha256Hex: installRes.data.sha256Hex,
      packageName: null,
      launched: false,
      rollbackTarget: prevTarget,
      warnings: preflight.warnings,
    };
  }

  input.onPhase?.('LAUNCHING', `Launching ${pkgName}…`);
  const launchRes = await deps.launchPackage(input.sessionId, {
    packageName: pkgName,
    activity: input.launcherActivity ?? null,
  });
  if (!launchRes.ok) {
    input.onPhase?.('FAILED', launchRes.message);
    return {
      ok: false,
      phase: 'LAUNCHING',
      code: launchRes.code,
      message: `Installed APK, but launch failed: ${launchRes.message}`,
      blockers: [],
      rollbackTarget: prevTarget ?? {
        sha256Hex: installRes.data.sha256Hex,
        fileName: input.fileName,
        packageName: pkgName,
        installedAtEpochMs: now(),
      },
    };
  }

  input.onPhase?.('READY', `Running ${pkgName} in live emulator.`);
  return {
    ok: true,
    session: launchRes.data,
    sha256Hex: installRes.data.sha256Hex,
    packageName: pkgName,
    launched: true,
    rollbackTarget: {
      sha256Hex: installRes.data.sha256Hex,
      fileName: input.fileName,
      packageName: pkgName,
      installedAtEpochMs: now(),
    },
    warnings: preflight.warnings,
  };
}

export interface AutoReinstallSnapshot {
  enabled: boolean;
  supportsRebuildHook: boolean;
  stage: AutoReinstallStage;
  lastRevisionId: string | null;
  lastSuccessAtMs: number | null;
  lastError: string | null;
  canRollback: boolean;
  previousApkLabel: string | null;
}

export interface AutoReinstallControllerOptions {
  supportsRebuildHook: boolean;
  debounceMs?: number;
  onTrigger: (
    revisionId: string,
    reportStage: (stage: AutoReinstallStage) => void,
  ) => Promise<{ ok: true; apkLabel: string } | { ok: false; message: string }>;
  onRollback?: () => Promise<{ ok: true } | { ok: false; message: string }>;
  now?: () => number;
}

/**
 * Coordinates opt-in Auto-Reinstall on Save with the external isolated rebuild hook.
 * Honestly refuses to enable when no rebuild worker is attached and retains the last
 * known working APK label for one-click rollback.
 */
export function createAutoReinstallController(options: AutoReinstallControllerOptions) {
  const debounceMs = options.debounceMs ?? 600;
  const now = options.now ?? (() => Date.now());
  const listeners = new Set<(snap: AutoReinstallSnapshot) => void>();

  let enabled = false;
  let stage: AutoReinstallStage = 'IDLE';
  let lastRevisionId: string | null = null;
  let lastSuccessAtMs: number | null = null;
  let lastError: string | null = null;
  let previousApkLabel: string | null = null;
  let canRollback = false;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let disposed = false;

  const getSnapshot = (): AutoReinstallSnapshot => ({
    enabled,
    supportsRebuildHook: options.supportsRebuildHook,
    stage,
    lastRevisionId,
    lastSuccessAtMs,
    lastError,
    canRollback,
    previousApkLabel,
  });

  const emit = () => {
    const snap = getSnapshot();
    for (const cb of listeners) cb(snap);
  };

  const clearTimer = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };

  const setEnabled = (next: boolean): { ok: true } | { ok: false; message: string } => {
    if (next && !options.supportsRebuildHook) {
      lastError =
        'Auto-Reinstall on Save requires an external rebuild worker (supportsRebuildHook=true). Manual APK uploads remain available.';
      emit();
      return { ok: false, message: lastError };
    }
    enabled = next;
    if (!next) {
      clearTimer();
      stage = 'IDLE';
    }
    lastError = null;
    emit();
    return { ok: true };
  };

  const executeRevision = async (revisionId: string) => {
    if (disposed || !enabled || inFlight) return;
    inFlight = true;
    lastRevisionId = revisionId;
    lastError = null;
    stage = 'REBUILDING';
    emit();
    try {
      const result = await options.onTrigger(revisionId, (nextStage) => {
        if (disposed) return;
        stage = nextStage;
        emit();
      });
      if (disposed) return;
      if (result.ok) {
        previousApkLabel = result.apkLabel;
        lastSuccessAtMs = now();
        canRollback = Boolean(options.onRollback);
        stage = 'READY';
        lastError = null;
      } else {
        stage = canRollback ? 'ROLLBACK_AVAILABLE' : 'FAILED';
        lastError = result.message;
      }
    } catch (err) {
      if (!disposed) {
        stage = canRollback ? 'ROLLBACK_AVAILABLE' : 'FAILED';
        lastError = err instanceof Error ? err.message : 'Auto-reinstall failed unexpectedly.';
      }
    } finally {
      inFlight = false;
      if (!disposed) emit();
    }
  };

  const notifyRevisionSaved = (revisionId: string): boolean => {
    const clean = revisionId.trim();
    if (!enabled || !clean || clean === lastRevisionId) return false;
    clearTimer();
    stage = 'WAITING_REBUILD';
    lastError = null;
    emit();
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      void executeRevision(clean);
    }, debounceMs);
    return true;
  };

  const rollback = async (): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!canRollback || !options.onRollback) {
      return { ok: false, message: 'No previous working APK is available for rollback.' };
    }
    stage = 'INSTALLING';
    lastError = null;
    emit();
    const res = await options.onRollback();
    if (res.ok) {
      stage = 'READY';
      lastError = null;
    } else {
      stage = 'FAILED';
      lastError = res.message;
    }
    emit();
    return res;
  };

  return {
    getSnapshot,
    subscribe(listener: (snap: AutoReinstallSnapshot) => void): () => void {
      listeners.add(listener);
      listener(getSnapshot());
      return () => {
        listeners.delete(listener);
      };
    },
    setEnabled,
    notifyRevisionSaved,
    cancelPending(): void {
      clearTimer();
      if (stage === 'WAITING_REBUILD') {
        stage = 'IDLE';
        emit();
      }
    },
    rollback,
    dispose(): void {
      disposed = true;
      clearTimer();
      listeners.clear();
    },
  };
}

/** Encodes raw bytes to base64 safely in both browser and Node environments. */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Builds a PNG data URL from raw PNG bytes. */
export function pngBytesToDataUrl(pngBytes: Uint8Array): string {
  return `data:image/png;base64,${bytesToBase64(pngBytes)}`;
}

/** Converts a PNG data URL produced by canvas.toDataURL('image/png') into raw bytes. */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function buildEmulatorScreenshotRecord(input: {
  id: string;
  projectId: string;
  sessionId: string;
  packageName: string | null;
  pngBytes: Uint8Array;
  sha256Hex: string;
  width: number | null;
  height: number | null;
  sourceLabel?: string;
  capturedAtEpochMs?: number;
}): { screenshot: RuntimeScreenshotRecord; capture: EmulatorCaptureRecord } {
  const capturedAtEpochMs = input.capturedAtEpochMs ?? Date.now();
  const fileStamp = new Date(capturedAtEpochMs).toISOString().replace(/[:.]/g, '-');
  const screenshot: RuntimeScreenshotRecord = {
    id: input.id,
    projectId: input.projectId,
    fileName: `emulator-${fileStamp}.png`,
    mimeType: 'image/png',
    byteSize: input.pngBytes.byteLength,
    capturedAtEpochMs,
    sourceLabel: input.sourceLabel ?? 'Live Docker Emulator Frame',
    dataUrl: pngBytesToDataUrl(input.pngBytes),
  };
  const capture: EmulatorCaptureRecord = {
    id: input.id,
    sessionId: input.sessionId,
    projectId: input.projectId,
    packageName: input.packageName,
    kind: 'screenshot',
    mimeType: 'image/png',
    byteSize: input.pngBytes.byteLength,
    sha256Hex: input.sha256Hex.toLowerCase(),
    width: input.width,
    height: input.height,
    durationMs: null,
    capturedAtEpochMs,
  };
  return { screenshot, capture };
}

export interface RecordingBoundsState {
  canAppend: boolean;
  shouldAutoStop: boolean;
  reason: 'TIME_LIMIT' | 'SIZE_LIMIT' | null;
  totalBytes: number;
  elapsedMs: number;
  remainingSeconds: number;
  remainingBytes: number;
}

/**
 * Enforces strict time and byte-size bounds on client-side .webm recordings
 * so long sessions cannot exhaust browser memory.
 */
export function createRecordingBoundsGuard(options: {
  maxSeconds?: number;
  maxBytes?: number;
  startedAtMs?: number;
} = {}) {
  const maxSeconds = options.maxSeconds ?? MAX_EMULATOR_RECORDING_SECONDS;
  const maxBytes = options.maxBytes ?? MAX_EMULATOR_RECORDING_BYTES;
  const maxMs = maxSeconds * 1000;
  const startedAtMs = options.startedAtMs ?? Date.now();
  let totalBytes = 0;

  const evaluate = (nowMs: number, nextChunkBytes = 0): RecordingBoundsState => {
    const elapsedMs = Math.max(0, nowMs - startedAtMs);
    const projectedBytes = totalBytes + Math.max(0, nextChunkBytes);
    const timeExceeded = elapsedMs >= maxMs;
    const sizeExceeded = projectedBytes > maxBytes;
    const reason = timeExceeded ? 'TIME_LIMIT' : sizeExceeded ? 'SIZE_LIMIT' : null;
    return {
      canAppend: !sizeExceeded && !timeExceeded,
      shouldAutoStop: timeExceeded || sizeExceeded,
      reason,
      totalBytes,
      elapsedMs,
      remainingSeconds: Math.max(0, Math.ceil((maxMs - elapsedMs) / 1000)),
      remainingBytes: Math.max(0, maxBytes - totalBytes),
    };
  };

  return {
    maxSeconds,
    maxBytes,
    tryAppend(chunkBytes: number, nowMs = Date.now()): RecordingBoundsState {
      const check = evaluate(nowMs, chunkBytes);
      if (check.canAppend) {
        totalBytes += Math.max(0, chunkBytes);
      }
      return {
        ...check,
        totalBytes,
        remainingBytes: Math.max(0, maxBytes - totalBytes),
      };
    },
    check(nowMs = Date.now()): RecordingBoundsState {
      return evaluate(nowMs, 0);
    },
  };
}

export function buildEmulatorRecordingRecord(input: {
  id: string;
  projectId: string;
  sessionId: string;
  packageName: string | null;
  byteSize: number;
  sha256Hex: string;
  durationMs: number;
  width: number | null;
  height: number | null;
  capturedAtEpochMs?: number;
}): { record: EmulatorCaptureRecord; fileName: string } {
  const capturedAtEpochMs = input.capturedAtEpochMs ?? Date.now();
  const fileStamp = new Date(capturedAtEpochMs).toISOString().replace(/[:.]/g, '-');
  return {
    fileName: `emulator-session-${fileStamp}.webm`,
    record: {
      id: input.id,
      sessionId: input.sessionId,
      projectId: input.projectId,
      packageName: input.packageName,
      kind: 'recording',
      mimeType: 'video/webm',
      byteSize: Math.max(0, Math.floor(input.byteSize)),
      sha256Hex: input.sha256Hex.toLowerCase(),
      width: input.width,
      height: input.height,
      durationMs: Math.max(0, Math.floor(input.durationMs)),
      capturedAtEpochMs,
    },
  };
}
