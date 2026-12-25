import { sanitizeRuntimeDetail } from '../core/logger';
import { sha256HexString } from '../core/security';
import type { CapabilityItem, LogEntry, WorkspaceStorageSummary } from '../core/models';

export const CHECKPOINT_SCHEMA_VERSION = 1;

export type AnalysisCheckpointStage =
  | 'INTAKE_VALIDATED'
  | 'ARCHIVE_AUDITED'
  | 'MANIFEST_DECODED'
  | 'DEX_INDEXED'
  | 'RESOURCES_DECODED';

const VALID_CHECKPOINT_STAGES = new Set<AnalysisCheckpointStage>([
  'INTAKE_VALIDATED',
  'ARCHIVE_AUDITED',
  'MANIFEST_DECODED',
  'DEX_INDEXED',
  'RESOURCES_DECODED',
]);

export interface JobCheckpointEnvelope {
  schemaVersion: number;
  jobId: string;
  inputSha256: string;
  engineVersion: string;
  stage: AnalysisCheckpointStage;
  progressFraction: number;
  payloadSummary: string;
  createdAtEpochMs: number;
  integrityHash: string;
}

export type CheckpointValidationFailureReason =
  | 'MALFORMED_CHECKPOINT'
  | 'SCHEMA_VERSION_MISMATCH'
  | 'INPUT_HASH_MISMATCH'
  | 'ENGINE_VERSION_MISMATCH'
  | 'INVALID_STAGE'
  | 'INVALID_PROGRESS'
  | 'INTEGRITY_CHECK_FAILED';

export type CheckpointValidationResult =
  | { valid: true }
  | { valid: false; reason: CheckpointValidationFailureReason; userMessage: string };

function canonicalCheckpointBody(
  body: Omit<JobCheckpointEnvelope, 'integrityHash'>,
): string {
  return JSON.stringify({
    schemaVersion: body.schemaVersion,
    jobId: body.jobId,
    inputSha256: body.inputSha256,
    engineVersion: body.engineVersion,
    stage: body.stage,
    progressFraction: body.progressFraction,
    payloadSummary: body.payloadSummary,
    createdAtEpochMs: body.createdAtEpochMs,
  });
}

/**
 * Builds an integrity-checked resumable analysis checkpoint bound to the input hash,
 * engine version, and schema version so stale/corrupted data is never resumed.
 */
export async function createJobCheckpoint(input: {
  jobId: string;
  inputSha256: string;
  engineVersion: string;
  stage: AnalysisCheckpointStage;
  progressFraction: number;
  payloadSummary: string;
  nowEpochMs?: number;
}): Promise<JobCheckpointEnvelope> {
  const clamped = Number.isFinite(input.progressFraction)
    ? Math.max(0, Math.min(1, input.progressFraction))
    : 0;
  const body: Omit<JobCheckpointEnvelope, 'integrityHash'> = {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    jobId: input.jobId,
    inputSha256: input.inputSha256.toLowerCase(),
    engineVersion: input.engineVersion,
    stage: input.stage,
    progressFraction: clamped,
    payloadSummary: sanitizeRuntimeDetail(input.payloadSummary, 256).text,
    createdAtEpochMs: input.nowEpochMs ?? Date.now(),
  };
  const integrityHash = await sha256HexString(canonicalCheckpointBody(body));
  return { ...body, integrityHash };
}

/**
 * Strictly validates a persisted checkpoint before resuming work.
 */
export async function validateJobCheckpoint(
  candidate: unknown,
  expected: { inputSha256: string; engineVersion: string },
): Promise<CheckpointValidationResult> {
  if (!candidate || typeof candidate !== 'object') {
    return {
      valid: false,
      reason: 'MALFORMED_CHECKPOINT',
      userMessage: 'Saved checkpoint is unreadable. Starting analysis fresh.',
    };
  }
  const c = candidate as Partial<JobCheckpointEnvelope>;
  if (
    typeof c.jobId !== 'string' ||
    typeof c.inputSha256 !== 'string' ||
    typeof c.engineVersion !== 'string' ||
    typeof c.payloadSummary !== 'string' ||
    typeof c.createdAtEpochMs !== 'number' ||
    typeof c.integrityHash !== 'string' ||
    typeof c.schemaVersion !== 'number' ||
    typeof c.progressFraction !== 'number' ||
    typeof c.stage !== 'string'
  ) {
    return {
      valid: false,
      reason: 'MALFORMED_CHECKPOINT',
      userMessage: 'Saved checkpoint is missing required metadata. Starting analysis fresh.',
    };
  }

  if (c.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) {
    return {
      valid: false,
      reason: 'SCHEMA_VERSION_MISMATCH',
      userMessage: 'Saved checkpoint uses an older schema format and cannot be resumed.',
    };
  }
  if (c.inputSha256.toLowerCase() !== expected.inputSha256.toLowerCase()) {
    return {
      valid: false,
      reason: 'INPUT_HASH_MISMATCH',
      userMessage: 'Input APK hash changed since the checkpoint was saved. Restarting analysis.',
    };
  }
  if (c.engineVersion !== expected.engineVersion) {
    return {
      valid: false,
      reason: 'ENGINE_VERSION_MISMATCH',
      userMessage: 'Analysis engine version changed since the checkpoint was saved. Restarting analysis.',
    };
  }
  if (!VALID_CHECKPOINT_STAGES.has(c.stage as AnalysisCheckpointStage)) {
    return {
      valid: false,
      reason: 'INVALID_STAGE',
      userMessage: 'Saved checkpoint references an unknown analysis stage.',
    };
  }
  if (!Number.isFinite(c.progressFraction) || c.progressFraction < 0 || c.progressFraction > 1) {
    return {
      valid: false,
      reason: 'INVALID_PROGRESS',
      userMessage: 'Saved checkpoint progress value is out of bounds.',
    };
  }

  const recomputed = await sha256HexString(
    canonicalCheckpointBody({
      schemaVersion: c.schemaVersion,
      jobId: c.jobId,
      inputSha256: c.inputSha256,
      engineVersion: c.engineVersion,
      stage: c.stage as AnalysisCheckpointStage,
      progressFraction: c.progressFraction,
      payloadSummary: c.payloadSummary,
      createdAtEpochMs: c.createdAtEpochMs,
    }),
  );
  if (recomputed !== c.integrityHash) {
    return {
      valid: false,
      reason: 'INTEGRITY_CHECK_FAILED',
      userMessage: 'Saved checkpoint failed integrity verification and was discarded.',
    };
  }

  return { valid: true };
}

export type StorageErrorKind =
  | 'QUOTA_EXCEEDED'
  | 'STORAGE_UNAVAILABLE'
  | 'TRANSACTION_ABORTED'
  | 'SCHEMA_VERSION_ERROR'
  | 'UNKNOWN_STORAGE_ERROR';

export interface ClassifiedStorageError {
  kind: StorageErrorKind;
  userMessage: string;
  recoveryAction: string;
  localOnlyNotice: string;
  diagnosticDetail: string;
}

const LOCAL_ONLY_NOTICE =
  'Project data is stored strictly locally in this browser (no cloud backup or sync). Clearing browser site data removes saved projects.';

/**
 * Classifies IndexedDB / localStorage failures into actionable recovery guidance.
 */
export function classifyStorageError(err: unknown): ClassifiedStorageError {
  const name =
    err && typeof err === 'object' && 'name' in err && typeof err.name === 'string'
      ? err.name
      : '';
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : String(err ?? 'Unknown storage error');
  const diagnosticDetail = sanitizeRuntimeDetail(`${name ? `${name}: ` : ''}${rawMessage}`, 240).text;

  if (name === 'QuotaExceededError' || /quota/i.test(rawMessage)) {
    return {
      kind: 'QUOTA_EXCEEDED',
      userMessage: 'Browser storage quota was exceeded while saving project artifacts.',
      recoveryAction: 'Delete unused projects in Settings or switch to a smaller APK fixture before retrying.',
      localOnlyNotice: LOCAL_ONLY_NOTICE,
      diagnosticDetail,
    };
  }
  if (
    name === 'SecurityError' ||
    name === 'InvalidStateError' ||
    /indexeddb is unavailable|private browsing|denied/i.test(rawMessage)
  ) {
    return {
      kind: 'STORAGE_UNAVAILABLE',
      userMessage: 'Browser local storage is unavailable (private browsing restriction or blocked storage).',
      recoveryAction: 'Disable private-mode storage restrictions or use a standard browser window to persist projects.',
      localOnlyNotice: LOCAL_ONLY_NOTICE,
      diagnosticDetail,
    };
  }
  if (name === 'AbortError' || /aborted|blocked/i.test(rawMessage)) {
    return {
      kind: 'TRANSACTION_ABORTED',
      userMessage: 'Local database transaction was interrupted or blocked by another open tab.',
      recoveryAction: 'Close duplicate tabs of this app and retry the operation.',
      localOnlyNotice: LOCAL_ONLY_NOTICE,
      diagnosticDetail,
    };
  }
  if (name === 'VersionError' || /version/i.test(rawMessage)) {
    return {
      kind: 'SCHEMA_VERSION_ERROR',
      userMessage: 'Local database schema version does not match this app version.',
      recoveryAction: 'Reload all open tabs or clear local workspace data if upgrading from an incompatible draft build.',
      localOnlyNotice: LOCAL_ONLY_NOTICE,
      diagnosticDetail,
    };
  }
  return {
    kind: 'UNKNOWN_STORAGE_ERROR',
    userMessage: 'An unexpected local storage error occurred.',
    recoveryAction: 'Retry once; if the issue persists, export diagnostics and check available disk space.',
    localOnlyNotice: LOCAL_ONLY_NOTICE,
    diagnosticDetail,
  };
}

export interface BoundedJobQueueOptions {
  maxQueueSize: number;
  onEvent?: (event: {
    jobId: string;
    state: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
    pendingCount: number;
  }) => void;
}

export interface BoundedJobQueue {
  enqueue: <T>(
    jobId: string,
    task: (signal: AbortSignal) => Promise<T>,
    externalSignal?: AbortSignal,
  ) => Promise<T>;
  getPendingCount: () => number;
  isRunning: () => boolean;
  cancelAll: () => void;
}

/**
 * Bounded FIFO background job queue with cancellation tokens and crash-resilient recovery:
 * a failed or cancelled task never stalls subsequent queued tasks.
 */
export function createBoundedJobQueue(options: BoundedJobQueueOptions): BoundedJobQueue {
  const maxQueueSize = Math.max(1, Math.floor(options.maxQueueSize));
  const queue: {
    jobId: string;
    controller: AbortController;
    externalSignal?: AbortSignal;
    onAbortExternal?: () => void;
    run: () => Promise<void>;
    reject: (reason?: unknown) => void;
  }[] = [];
  let running = false;

  const emit = (
    jobId: string,
    state: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'CANCELLED' | 'FAILED',
  ) => {
    options.onEvent?.({ jobId, state, pendingCount: queue.length });
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        const next = queue.shift()!;
        const isLast = queue.length === 0;
        if (next.controller.signal.aborted) {
          if (next.externalSignal && next.onAbortExternal) {
            next.externalSignal.removeEventListener('abort', next.onAbortExternal);
          }
          if (isLast) running = false;
          emit(next.jobId, 'CANCELLED');
          next.reject(new DOMException('Job cancelled before execution.', 'AbortError'));
          continue;
        }
        emit(next.jobId, 'RUNNING');
        await next.run();
      }
    } finally {
      if (queue.length === 0) running = false;
    }
  };

  return {
    enqueue<T>(
      jobId: string,
      task: (signal: AbortSignal) => Promise<T>,
      externalSignal?: AbortSignal,
    ): Promise<T> {
      if (externalSignal?.aborted) {
        emit(jobId, 'CANCELLED');
        return Promise.reject(new DOMException('Job already cancelled.', 'AbortError'));
      }
      if (queue.length >= maxQueueSize) {
        return Promise.reject(
          new Error(`QUEUE_FULL: Pending job cap (${maxQueueSize}) reached.`),
        );
      }
      const controller = new AbortController();
      return new Promise<T>((resolve, reject) => {
        const onAbortExternal = externalSignal
          ? () => controller.abort(externalSignal.reason)
          : undefined;
        if (externalSignal && onAbortExternal) {
          externalSignal.addEventListener('abort', onAbortExternal, { once: true });
        }

        const cleanup = () => {
          if (externalSignal && onAbortExternal) {
            externalSignal.removeEventListener('abort', onAbortExternal);
          }
        };

        queue.push({
          jobId,
          controller,
          externalSignal,
          onAbortExternal,
          reject,
          run: async () => {
            try {
              const result = await task(controller.signal);
              cleanup();
              if (queue.length === 0) running = false;
              if (controller.signal.aborted) {
                emit(jobId, 'CANCELLED');
                reject(new DOMException('Job cancelled.', 'AbortError'));
              } else {
                emit(jobId, 'COMPLETED');
                resolve(result);
              }
            } catch (err) {
              cleanup();
              if (queue.length === 0) running = false;
              if (controller.signal.aborted) {
                emit(jobId, 'CANCELLED');
                reject(new DOMException('Job cancelled.', 'AbortError'));
              } else {
                emit(jobId, 'FAILED');
                reject(err);
              }
            }
          },
        });
        emit(jobId, 'QUEUED');
        void pump();
      });
    },
    getPendingCount: () => queue.length,
    isRunning: () => running,
    cancelAll: () => {
      for (const item of queue) {
        item.controller.abort();
      }
    },
  };
}

export interface LocalDiagnosticBundle {
  schemaVersion: string;
  generatedAtIso: string;
  localOnly: true;
  telemetryEnabled: false;
  privacyNotice: string;
  app: {
    versionName: string;
    versionCode: number;
    buildMode: 'development' | 'test' | 'production';
  };
  environment: {
    runtime: 'BROWSER_WEB' | 'NODE_TEST';
    platform: string;
    language: string;
    hardwareConcurrency: number | null;
  };
  context: {
    lastOperation: string | null;
    lastProjectId: string | null;
  };
  storage: {
    workspacePathLabel: string;
    availableBytes: number;
    usedWorkspaceBytes: number;
    usedDiagnosticsBytes: number;
    sourceBlobsBytes?: number;
    derivedCacheBytes?: number;
    derivedCacheEntries?: number;
    isWritable: boolean;
  };
  capabilities: {
    id: string;
    title: string;
    status: CapabilityItem['status'];
  }[];
  crashReport: {
    diagnosticId: string;
    exceptionType: string;
    errorCode?: string;
    sourceStage?: string;
    redactedMessage: string;
    redactedStack?: string;
    timestampEpochMs: number;
  } | null;
  recentError: string | null;
  redactedLogs: {
    timestampEpochMs: number;
    level: LogEntry['level'];
    tag: string;
    diagnosticId?: string;
    message: string;
  }[];
}

/**
 * Generates an inspectable, local-only diagnostic export containing zero APK bytes,
 * zero source code, zero credentials, and redacted log/error/crash details.
 */
export function buildLocalDiagnosticBundle(input: {
  versionName: string;
  versionCode: number;
  buildMode: 'development' | 'test' | 'production';
  storageSummary: WorkspaceStorageSummary;
  capabilities: CapabilityItem[];
  logs: LogEntry[];
  recentError?: string | null;
  lastOperation?: string | null;
  lastProjectId?: string | null;
  sourceBlobsBytes?: number;
  derivedCacheBytes?: number;
  derivedCacheEntries?: number;
  crashReport?: {
    diagnosticId: string;
    exceptionType: string;
    errorCode?: string;
    sourceStage?: string;
    redactedMessage: string;
    redactedStack?: string;
    timestampEpochMs: number;
  } | null;
  nowEpochMs?: number;
}): LocalDiagnosticBundle {
  const ts = input.nowEpochMs ?? Date.now();
  const isBrowser = typeof navigator !== 'undefined';
  return {
    schemaVersion: '1.1',
    generatedAtIso: new Date(ts).toISOString(),
    localOnly: true,
    telemetryEnabled: false,
    privacyNotice:
      'Local diagnostic bundle only — nothing is transmitted automatically. Excludes APK contents, extracted source code, credentials, and personal identifiers.',
    app: {
      versionName: input.versionName,
      versionCode: input.versionCode,
      buildMode: input.buildMode,
    },
    environment: {
      runtime: isBrowser ? 'BROWSER_WEB' : 'NODE_TEST',
      platform: isBrowser ? sanitizeRuntimeDetail(navigator.platform || 'unknown', 64).text : 'node',
      language: isBrowser ? sanitizeRuntimeDetail(navigator.language || 'unknown', 32).text : 'en',
      hardwareConcurrency:
        isBrowser && typeof navigator.hardwareConcurrency === 'number'
          ? navigator.hardwareConcurrency
          : null,
    },
    context: {
      lastOperation: input.lastOperation
        ? sanitizeRuntimeDetail(input.lastOperation, 120).text
        : null,
      lastProjectId: input.lastProjectId ?? null,
    },
    storage: {
      workspacePathLabel: input.storageSummary.workspacePathLabel,
      availableBytes: input.storageSummary.availableBytes,
      usedWorkspaceBytes: input.storageSummary.usedWorkspaceBytes,
      usedDiagnosticsBytes: input.storageSummary.usedDiagnosticsBytes,
      ...(typeof input.sourceBlobsBytes === 'number' ? { sourceBlobsBytes: input.sourceBlobsBytes } : {}),
      ...(typeof input.derivedCacheBytes === 'number' ? { derivedCacheBytes: input.derivedCacheBytes } : {}),
      ...(typeof input.derivedCacheEntries === 'number'
        ? { derivedCacheEntries: input.derivedCacheEntries }
        : {}),
      isWritable: input.storageSummary.isWritable,
    },
    capabilities: input.capabilities.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
    })),
    crashReport: input.crashReport
      ? {
          diagnosticId: input.crashReport.diagnosticId,
          exceptionType: sanitizeRuntimeDetail(input.crashReport.exceptionType, 64).text,
          ...(input.crashReport.errorCode ? { errorCode: input.crashReport.errorCode } : {}),
          ...(input.crashReport.sourceStage ? { sourceStage: input.crashReport.sourceStage } : {}),
          redactedMessage: sanitizeRuntimeDetail(input.crashReport.redactedMessage, 320).text,
          ...(input.crashReport.redactedStack
            ? { redactedStack: sanitizeRuntimeDetail(input.crashReport.redactedStack, 1200).text }
            : {}),
          timestampEpochMs: input.crashReport.timestampEpochMs,
        }
      : null,
    recentError: input.recentError
      ? sanitizeRuntimeDetail(input.recentError, 320).text
      : null,
    redactedLogs: input.logs.slice(-100).map((entry) => ({
      timestampEpochMs: entry.timestampEpochMs,
      level: entry.level,
      tag: entry.tag,
      ...(entry.diagnosticId ? { diagnosticId: entry.diagnosticId } : {}),
      message: sanitizeRuntimeDetail(entry.message, 256).text,
    })),
  };
}
