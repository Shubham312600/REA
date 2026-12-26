/**
 * Bounded, single-active-session in-memory state store for the
 * Local Android Execution Engine.
 *
 * Security & resource invariants:
 * - Exposes referentially stable, frozen snapshots safe for React useSyncExternalStore.
 * - Enforces strict 12-state transitions and prevents concurrent active sessions.
 * - Keeps at most one active screen-capture session and clears capture/accessibility
 *   flags automatically on stop, completion, failure, or expiry.
 * - Caps logs, timeline events, evidence refs, and frame metadata with exact drop counts.
 * - Never stores credentials, pairing codes, raw shell commands, or full-res frames.
 */

import {
  EXECUTION_SESSION_STATES,
  isTerminalSessionState,
  isValidAndroidPackageName,
  type ExecutionEvidenceType,
  type ExecutionMode,
  type ExecutionSessionRecord,
  type ExecutionSessionState,
  type TargetAppIdentity,
} from './executionContracts';
import {
  createLocalExecutionError,
  sanitizeSafeMessage,
  type LocalExecutionError,
} from './executionErrorModel';
import { redactLocalExecutionText } from './executionRedaction';

export const MAX_SESSION_LOG_ENTRIES = 1000;
export const MAX_SESSION_TIMELINE_EVENTS = 500;
export const MAX_SESSION_EVIDENCE_REFS = 200;
export const MAX_SESSION_FRAME_METADATA = 30;
export const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;

export const ALLOWED_LOCAL_EXECUTION_TRANSITIONS: Readonly<
  Record<ExecutionSessionState, ReadonlyArray<ExecutionSessionState>>
> = {
  IDLE: ['PREFLIGHT', 'FAILED'],
  PREFLIGHT: [
    'AWAITING_INSTALL_CONFIRMATION',
    'INSTALLED',
    'LAUNCHING',
    'STOPPING',
    'COMPLETED',
    'FAILED',
    'IDLE',
  ],
  AWAITING_INSTALL_CONFIRMATION: ['INSTALLING', 'STOPPING', 'COMPLETED', 'FAILED', 'IDLE'],
  INSTALLING: ['INSTALLED', 'STOPPING', 'FAILED'],
  INSTALLED: ['LAUNCHING', 'STOPPING', 'COMPLETED', 'FAILED'],
  LAUNCHING: ['RUNNING', 'OBSERVING', 'PAUSED', 'STOPPING', 'FAILED'],
  RUNNING: ['OBSERVING', 'PAUSED', 'STOPPING', 'COMPLETED', 'FAILED'],
  OBSERVING: ['RUNNING', 'PAUSED', 'STOPPING', 'COMPLETED', 'FAILED'],
  PAUSED: ['RUNNING', 'OBSERVING', 'STOPPING', 'COMPLETED', 'FAILED'],
  STOPPING: ['COMPLETED', 'FAILED', 'IDLE'],
  COMPLETED: ['IDLE', 'PREFLIGHT'],
  FAILED: ['IDLE', 'PREFLIGHT'],
};

export function canTransitionExecutionState(
  from: ExecutionSessionState,
  to: ExecutionSessionState,
): boolean {
  return ALLOWED_LOCAL_EXECUTION_TRANSITIONS[from].includes(to);
}

export function transitionExecutionState(
  from: ExecutionSessionState,
  to: ExecutionSessionState,
): ExecutionSessionState {
  if (!canTransitionExecutionState(from, to)) {
    throw new Error(`Invalid local execution session transition: ${from} -> ${to}`);
  }
  return to;
}

export interface SessionTimelineEvent {
  seq: number;
  timestampMs: number;
  state: ExecutionSessionState;
  label: string;
  detail: string;
  evidenceType: ExecutionEvidenceType;
}

export interface SessionLogEntry {
  seq: number;
  timestampMs: number;
  level: 'V' | 'D' | 'I' | 'W' | 'E' | 'F';
  tag: string;
  message: string;
  evidenceType: ExecutionEvidenceType;
}

export interface SessionFrameMetadata {
  seq: number;
  timestampMs: number;
  widthPx: number;
  heightPx: number;
  byteSize: number;
  evidenceType: ExecutionEvidenceType;
}

export interface SessionBufferStats {
  logs: number;
  maxLogs: number;
  droppedLogs: number;
  timeline: number;
  maxTimeline: number;
  droppedTimeline: number;
  evidenceRefs: number;
  maxEvidenceRefs: number;
  droppedEvidenceRefs: number;
  frameMeta: number;
  maxFrameMeta: number;
  droppedFrameMeta: number;
}

export interface LocalExecutionStoreSnapshot {
  session: Readonly<ExecutionSessionRecord> | null;
  activeMode: ExecutionMode;
  expiresAtMs: number | null;
  cancelRequested: boolean;
  lastError: Readonly<LocalExecutionError> | null;
  timeline: ReadonlyArray<Readonly<SessionTimelineEvent>>;
  logs: ReadonlyArray<Readonly<SessionLogEntry>>;
  evidenceRefs: ReadonlyArray<string>;
  frameMeta: ReadonlyArray<Readonly<SessionFrameMetadata>>;
  bufferStats: Readonly<SessionBufferStats>;
}

export interface LocalExecutionStoreOptions {
  maxLogs?: number;
  maxTimeline?: number;
  maxEvidenceRefs?: number;
  maxFrameMeta?: number;
  sessionTtlMs?: number;
  now?: () => number;
}

export interface StartSessionInput {
  sessionId: string;
  projectId?: string | null;
  mode?: ExecutionMode;
  targetApp?: TargetAppIdentity | null;
  stagedApkSha256?: string | null;
  ttlMs?: number;
}

export type StoreActionResult<T = Readonly<ExecutionSessionRecord>> =
  | { ok: true; data: T }
  | { ok: false; error: LocalExecutionError };

type StoreListener = (snapshot: LocalExecutionStoreSnapshot) => void;

const CLEANUP_STATES: ReadonlySet<ExecutionSessionState> = new Set([
  'STOPPING',
  'COMPLETED',
  'FAILED',
  'IDLE',
]);

function freezeTarget(target: TargetAppIdentity | null): Readonly<TargetAppIdentity> | null {
  return target ? Object.freeze({ ...target }) : null;
}

function clampCap(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function pushBounded<T>(list: T[], item: T, cap: number): boolean {
  list.push(item);
  if (list.length > cap) {
    list.shift();
    return true;
  }
  return false;
}

export class LocalExecutionSessionStore {
  private readonly maxLogs: number;
  private readonly maxTimeline: number;
  private readonly maxEvidenceRefs: number;
  private readonly maxFrameMeta: number;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;

  private session: ExecutionSessionRecord | null = null;
  private activeMode: ExecutionMode = 'STANDARD';
  private expiresAtMs: number | null = null;
  private cancelRequested = false;
  private lastError: LocalExecutionError | null = null;
  private timeline: SessionTimelineEvent[] = [];
  private logs: SessionLogEntry[] = [];
  private evidenceRefs: string[] = [];
  private frameMeta: SessionFrameMetadata[] = [];
  private droppedLogs = 0;
  private droppedTimeline = 0;
  private droppedEvidenceRefs = 0;
  private droppedFrameMeta = 0;
  private nextSeq = 1;
  private listeners = new Set<StoreListener>();
  private snapshot: LocalExecutionStoreSnapshot;

  constructor(options: LocalExecutionStoreOptions = {}) {
    this.maxLogs = clampCap(options.maxLogs, MAX_SESSION_LOG_ENTRIES);
    this.maxTimeline = clampCap(options.maxTimeline, MAX_SESSION_TIMELINE_EVENTS);
    this.maxEvidenceRefs = clampCap(options.maxEvidenceRefs, MAX_SESSION_EVIDENCE_REFS);
    this.maxFrameMeta = clampCap(options.maxFrameMeta, MAX_SESSION_FRAME_METADATA);
    this.defaultTtlMs = clampCap(options.sessionTtlMs, DEFAULT_SESSION_TTL_MS);
    this.now = options.now ?? (() => Date.now());
    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): LocalExecutionStoreSnapshot {
    const frozenSession = this.session
      ? Object.freeze({
          ...this.session,
          targetApp: freezeTarget(this.session.targetApp),
        })
      : null;
    const stats: SessionBufferStats = Object.freeze({
      logs: this.logs.length,
      maxLogs: this.maxLogs,
      droppedLogs: this.droppedLogs,
      timeline: this.timeline.length,
      maxTimeline: this.maxTimeline,
      droppedTimeline: this.droppedTimeline,
      evidenceRefs: this.evidenceRefs.length,
      maxEvidenceRefs: this.maxEvidenceRefs,
      droppedEvidenceRefs: this.droppedEvidenceRefs,
      frameMeta: this.frameMeta.length,
      maxFrameMeta: this.maxFrameMeta,
      droppedFrameMeta: this.droppedFrameMeta,
    });
    return Object.freeze({
      session: frozenSession,
      activeMode: this.activeMode,
      expiresAtMs: this.expiresAtMs,
      cancelRequested: this.cancelRequested,
      lastError: this.lastError ? Object.freeze({ ...this.lastError }) : null,
      timeline: Object.freeze(this.timeline.map((item) => Object.freeze({ ...item }))),
      logs: Object.freeze(this.logs.map((item) => Object.freeze({ ...item }))),
      evidenceRefs: Object.freeze([...this.evidenceRefs]),
      frameMeta: Object.freeze(this.frameMeta.map((item) => Object.freeze({ ...item }))),
      bufferStats: stats,
    });
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private appendTimelineInternal(
    state: ExecutionSessionState,
    label: string,
    detail: string,
    evidenceType: ExecutionEvidenceType,
    timestampMs: number,
  ): void {
    const entry: SessionTimelineEvent = {
      seq: this.nextSeq++,
      timestampMs,
      state,
      label: sanitizeSafeMessage(label, 80) || state,
      detail: sanitizeSafeMessage(detail, 240),
      evidenceType,
    };
    if (pushBounded(this.timeline, entry, this.maxTimeline)) {
      this.droppedTimeline += 1;
    }
  }

  private releaseActiveResources(): void {
    if (!this.session) return;
    this.session.screenCaptureActive = false;
    this.session.accessibilityActive = false;
    this.frameMeta = [];
  }

  private resetBuffers(): void {
    this.timeline = [];
    this.logs = [];
    this.evidenceRefs = [];
    this.frameMeta = [];
    this.droppedLogs = 0;
    this.droppedTimeline = 0;
    this.droppedEvidenceRefs = 0;
    this.droppedFrameMeta = 0;
  }

  /** Returns a referentially stable snapshot safe for React useSyncExternalStore. */
  getSnapshot = (): LocalExecutionStoreSnapshot => this.snapshot;

  subscribe = (listener: StoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  hasActiveSession(): boolean {
    return (
      this.session !== null &&
      this.session.state !== 'IDLE' &&
      !isTerminalSessionState(this.session.state)
    );
  }

  setMode(mode: ExecutionMode): void {
    this.activeMode = mode;
    if (this.session && this.hasActiveSession()) {
      this.session.mode = mode;
      this.session.updatedAtMs = this.now();
    }
    this.emit();
  }

  startSession(input: StartSessionInput): StoreActionResult {
    const cleanId = input.sessionId.trim();
    if (!cleanId) {
      const error = createLocalExecutionError('INVALID_ARGUMENT', {
        safeMessage: 'Session ID must be non-empty.',
        timestampMs: this.now(),
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    if (input.targetApp && !isValidAndroidPackageName(input.targetApp.packageName)) {
      const error = createLocalExecutionError('INVALID_PACKAGE_NAME', {
        timestampMs: this.now(),
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    if (this.hasActiveSession()) {
      const error = createLocalExecutionError('SESSION_CONFLICT', {
        timestampMs: this.now(),
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }

    const nowMs = this.now();
    const mode = input.mode ?? this.activeMode;
    this.activeMode = mode;
    this.cancelRequested = false;
    this.lastError = null;
    this.resetBuffers();

    this.session = {
      sessionId: cleanId,
      projectId: input.projectId?.trim() || null,
      mode,
      state: 'PREFLIGHT',
      targetApp: input.targetApp ? { ...input.targetApp } : null,
      stagedApkSha256: input.stagedApkSha256 ? input.stagedApkSha256.trim().toLowerCase() : null,
      installSessionId: null,
      screenCaptureActive: false,
      accessibilityActive: false,
      startedAtMs: nowMs,
      updatedAtMs: nowMs,
      endedAtMs: null,
      errorCode: null,
      safeErrorMessage: null,
      evidenceType: 'OBSERVED_DEVICE',
    };
    this.expiresAtMs = nowMs + clampCap(input.ttlMs, this.defaultTtlMs);
    this.appendTimelineInternal('PREFLIGHT', 'Session started', `Mode: ${mode}`, 'OBSERVED_DEVICE', nowMs);
    this.emit();
    return { ok: true, data: this.snapshot.session! };
  }

  transitionTo(
    nextState: ExecutionSessionState,
    patch: {
      label?: string;
      detail?: string;
      targetApp?: TargetAppIdentity | null;
      stagedApkSha256?: string | null;
      installSessionId?: number | null;
      error?: LocalExecutionError | null;
      evidenceType?: ExecutionEvidenceType;
    } = {},
  ): StoreActionResult {
    const nowMs = this.now();
    if (!this.session) {
      const error = createLocalExecutionError('INVALID_STATE_TRANSITION', {
        safeMessage: `Cannot transition to ${nextState} because no session is active.`,
        timestampMs: nowMs,
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    if (patch.targetApp && !isValidAndroidPackageName(patch.targetApp.packageName)) {
      const error = createLocalExecutionError('INVALID_PACKAGE_NAME', {
        timestampMs: nowMs,
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    if (
      this.session.state !== nextState &&
      !canTransitionExecutionState(this.session.state, nextState)
    ) {
      const error = createLocalExecutionError('INVALID_STATE_TRANSITION', {
        safeMessage: `Transition ${this.session.state} -> ${nextState} is not allowed.`,
        timestampMs: nowMs,
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }

    const evidenceType = patch.evidenceType ?? this.session.evidenceType;
    this.session.state = nextState;
    this.session.updatedAtMs = nowMs;
    this.session.evidenceType = evidenceType;

    if (patch.targetApp !== undefined) {
      this.session.targetApp = patch.targetApp ? { ...patch.targetApp } : null;
    }
    if (patch.stagedApkSha256 !== undefined) {
      this.session.stagedApkSha256 = patch.stagedApkSha256
        ? patch.stagedApkSha256.trim().toLowerCase()
        : null;
    }
    if (patch.installSessionId !== undefined) {
      this.session.installSessionId = patch.installSessionId;
    }
    if (patch.error) {
      this.lastError = patch.error;
      this.session.errorCode = patch.error.code;
      this.session.safeErrorMessage = patch.error.safeMessage;
    } else if (nextState !== 'FAILED') {
      this.lastError = null;
      this.session.errorCode = null;
      this.session.safeErrorMessage = null;
    }

    if (CLEANUP_STATES.has(nextState)) {
      this.releaseActiveResources();
    }
    if (isTerminalSessionState(nextState) || nextState === 'IDLE') {
      this.session.endedAtMs = nowMs;
    }

    this.appendTimelineInternal(
      nextState,
      patch.label ?? nextState,
      patch.detail ?? (patch.error?.safeMessage ?? ''),
      evidenceType,
      nowMs,
    );
    this.emit();
    return { ok: true, data: this.snapshot.session! };
  }

  setScreenCaptureActive(active: boolean): StoreActionResult<boolean> {
    const nowMs = this.now();
    if (!this.session || !this.hasActiveSession()) {
      const error = createLocalExecutionError('INVALID_STATE_TRANSITION', {
        safeMessage: 'Cannot toggle screen capture without an active session.',
        timestampMs: nowMs,
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    if (active && this.session.screenCaptureActive) {
      const error = createLocalExecutionError('SESSION_CONFLICT', {
        safeMessage: 'A screen capture session is already active.',
        timestampMs: nowMs,
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    this.session.screenCaptureActive = active;
    this.session.updatedAtMs = nowMs;
    if (!active) {
      this.frameMeta = [];
    }
    this.appendTimelineInternal(
      this.session.state,
      active ? 'Screen capture started' : 'Screen capture stopped',
      active ? 'Local MediaProjection observation active.' : 'Frame buffers released.',
      'OBSERVED_DEVICE',
      nowMs,
    );
    this.emit();
    return { ok: true, data: active };
  }

  setAccessibilityActive(active: boolean): StoreActionResult<boolean> {
    const nowMs = this.now();
    if (!this.session || !this.hasActiveSession()) {
      const error = createLocalExecutionError('INVALID_STATE_TRANSITION', {
        safeMessage: 'Cannot toggle accessibility scope without an active session.',
        timestampMs: nowMs,
      });
      this.lastError = error;
      this.emit();
      return { ok: false, error };
    }
    this.session.accessibilityActive = active;
    this.session.updatedAtMs = nowMs;
    this.appendTimelineInternal(
      this.session.state,
      active ? 'Accessibility automation active' : 'Accessibility automation stopped',
      this.session.targetApp ? `Scoped to ${this.session.targetApp.packageName}` : '',
      'OBSERVED_DEVICE',
      nowMs,
    );
    this.emit();
    return { ok: true, data: active };
  }

  appendLog(entry: Omit<SessionLogEntry, 'seq' | 'timestampMs'> & { timestampMs?: number }): void {
    const redacted = redactLocalExecutionText(entry.message, { maxLength: 512 });
    const item: SessionLogEntry = {
      seq: this.nextSeq++,
      timestampMs: entry.timestampMs ?? this.now(),
      level: entry.level,
      tag: sanitizeSafeMessage(entry.tag, 48) || 'REA',
      message: sanitizeSafeMessage(redacted.text, 512),
      evidenceType: entry.evidenceType,
    };
    if (pushBounded(this.logs, item, this.maxLogs)) {
      this.droppedLogs += 1;
    }
    this.emit();
  }

  addEvidenceRef(refId: string): void {
    const clean = sanitizeSafeMessage(refId, 128);
    if (!clean) return;
    if (this.evidenceRefs.includes(clean)) return;
    if (pushBounded(this.evidenceRefs, clean, this.maxEvidenceRefs)) {
      this.droppedEvidenceRefs += 1;
    }
    this.emit();
  }

  recordFrameMetadata(meta: Omit<SessionFrameMetadata, 'seq' | 'timestampMs'> & { timestampMs?: number }): void {
    if (!this.session?.screenCaptureActive) return;
    const item: SessionFrameMetadata = {
      seq: this.nextSeq++,
      timestampMs: meta.timestampMs ?? this.now(),
      widthPx: Math.max(0, Math.floor(meta.widthPx)),
      heightPx: Math.max(0, Math.floor(meta.heightPx)),
      byteSize: Math.max(0, Math.floor(meta.byteSize)),
      evidenceType: meta.evidenceType,
    };
    if (pushBounded(this.frameMeta, item, this.maxFrameMeta)) {
      this.droppedFrameMeta += 1;
    }
    this.emit();
  }

  requestCancel(): void {
    if (!this.session) return;
    this.cancelRequested = true;
    this.session.updatedAtMs = this.now();
    this.appendTimelineInternal(
      this.session.state,
      'Cancellation requested',
      'Pending operations will stop safely.',
      'OBSERVED_DEVICE',
      this.session.updatedAtMs,
    );
    this.emit();
  }

  /** Expires a stale active session, releasing capture/accessibility flags and frame buffers. */
  expireIfStale(nowMs = this.now()): boolean {
    if (!this.session || !this.hasActiveSession() || this.expiresAtMs === null) {
      return false;
    }
    if (nowMs < this.expiresAtMs) return false;
    const error = createLocalExecutionError('OPERATION_TIMED_OUT', {
      safeMessage: 'Local execution session expired and temporary buffers were cleared.',
      timestampMs: nowMs,
    });
    this.cancelRequested = true;
    this.transitionTo('FAILED', {
      label: 'Session expired',
      error,
      evidenceType: 'OBSERVED_DEVICE',
    });
    return true;
  }

  /** Clears bounded log entries without terminating the active session or timeline. */
  clearLogs(): void {
    this.logs = [];
    this.droppedLogs = 0;
    this.emit();
  }

  /** Clears the session record and all bounded in-memory buffers immediately. */
  clearSession(): void {
    this.releaseActiveResources();
    this.session = null;
    this.expiresAtMs = null;
    this.cancelRequested = false;
    this.lastError = null;
    this.resetBuffers();
    this.emit();
  }
}

export const localExecutionSessionStore = new LocalExecutionSessionStore();

export function createLocalExecutionStoreForTesting(
  options: LocalExecutionStoreOptions = {},
): LocalExecutionSessionStore {
  return new LocalExecutionSessionStore(options);
}
