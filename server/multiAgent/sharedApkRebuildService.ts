/**
 * Shared Durable APK Rebuild Service (Audit Remediation Batch 7 / P0-01).
 *
 * Single authoritative rebuild orchestration API shared by BOTH Chat AI and
 * Team AI (and UI callers). Never creates a parallel build orchestrator or a
 * sixth core agent:
 *   - Coordinator: `lead` (read/status/report/list/cancel/retry)
 *   - Executor:    `developer` (start/status/report/list/cancel/retry/download)
 *   - Verifiers:   `reviewer`, `testing` (read-only status/report/list)
 *   - Research:    `research` (read-only status/report/list)
 *
 * Security invariants:
 * - Strictly owner-scoped on every read, retry, cancel, progress, and download call.
 * - Idempotent by `(ownerId, projectId, idempotencyKey)` so retries never spawn duplicate builds.
 * - Rejects forbidden secret/shell keys (`findForbiddenSecretKeys`).
 * - Redacts secrets before persisting logs or checkpoint messages.
 * - Marks `READY` ONLY when verified `artifactId`, 64-char hex `sha256Hex`, and
 *   `signerCertSha256` are recorded; keeps `releaseDecision: 'NO-GO'` until external
 *   CI and physical Android 12–16 device acceptance gates pass.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import type { AgentId } from '../../src/features/ai/multiAgent/types.ts';
import {
  findForbiddenSecretKeys,
  isValidSha256Hex,
  type BuildJobMode,
  type BuildTargetFormat,
} from '../../src/features/apkBuild/buildContracts.ts';
import {
  planCanonicalExecution,
  validateCanonicalStageGraph,
  type CanonicalPlannedStep,
} from '../../src/features/apkBuild/canonicalStageGraph.ts';
import {
  buildSplitDeliveryManifest,
  type SplitApkEntryInput,
} from '../rebuild/splitApkPackager.ts';
import { redactForPersistence } from './store/redact.ts';

export type SharedRebuildInitiator = 'chat_ai' | 'team_ai' | 'ui';

export type SharedRebuildStatus =
  | 'QUEUED'
  | 'DISPATCHING'
  | 'WORKER_ACCEPTED'
  | 'RUNNING'
  | 'VERIFYING'
  | 'BUILD_SUCCEEDED_NOT_VERIFIED'
  | 'READY'
  | 'FAILED'
  | 'CANCELLING'
  | 'CANCELLED'
  | 'INTERRUPTED'
  | 'RECOVERY_PENDING'
  | 'DEAD_LETTER';

export type DispatchOutboxStatus = 'pending' | 'dispatching' | 'dispatched' | 'failed';

export interface SharedRebuildAttemptRecord {
  attemptNumber: number;
  workerJobId: string | null;
  status: SharedRebuildStatus;
  startedAtEpochMs: number;
  finishedAtEpochMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const ALLOWED_SHARED_TRANSITIONS: Record<SharedRebuildStatus, ReadonlySet<SharedRebuildStatus>> = {
  QUEUED: new Set(['DISPATCHING', 'WORKER_ACCEPTED', 'RUNNING', 'CANCELLING', 'CANCELLED', 'FAILED', 'DEAD_LETTER']),
  DISPATCHING: new Set(['QUEUED', 'WORKER_ACCEPTED', 'RUNNING', 'INTERRUPTED', 'CANCELLING', 'CANCELLED', 'FAILED']),
  WORKER_ACCEPTED: new Set(['RUNNING', 'VERIFYING', 'INTERRUPTED', 'CANCELLING', 'CANCELLED', 'FAILED']),
  RUNNING: new Set(['RUNNING', 'VERIFYING', 'BUILD_SUCCEEDED_NOT_VERIFIED', 'READY', 'INTERRUPTED', 'CANCELLING', 'CANCELLED', 'FAILED']),
  VERIFYING: new Set(['BUILD_SUCCEEDED_NOT_VERIFIED', 'READY', 'FAILED', 'INTERRUPTED', 'CANCELLING', 'CANCELLED']),
  BUILD_SUCCEEDED_NOT_VERIFIED: new Set(['VERIFYING', 'READY', 'FAILED', 'CANCELLED']),
  INTERRUPTED: new Set(['RECOVERY_PENDING', 'QUEUED', 'FAILED', 'DEAD_LETTER']),
  RECOVERY_PENDING: new Set(['QUEUED', 'FAILED', 'DEAD_LETTER']),
  CANCELLING: new Set(['CANCELLED', 'FAILED']),
  READY: new Set([]),
  FAILED: new Set(['QUEUED', 'DEAD_LETTER']),
  CANCELLED: new Set([]),
  DEAD_LETTER: new Set(['QUEUED']),
};

export type SharedRebuildAction =
  | 'start'
  | 'status'
  | 'report'
  | 'list'
  | 'cancel'
  | 'retry'
  | 'download';

export interface SharedRebuildCheckpoint {
  stage: string;
  status: 'ok' | 'failed' | 'skipped';
  outputSha256Hex: string | null;
  detail: string;
  recordedAtEpochMs: number;
}

export interface SharedRebuildOutputArtifact {
  artifactId: string;
  fileName: string;
  sha256Hex: string;
  byteSize: number;
  signerCertSha256: string | null;
  schemesVerified: string[];
  zipAligned: boolean;
  aligned16Kb: boolean | null;
  unsignedExportExplicit?: boolean;
  splitDeliveryManifest?: Record<string, unknown>;
}

export interface SharedRebuildEditEntry {
  targetPath: string;
  mode?: 'write' | 'delete';
  expectedSha256?: string;
  contentUtf8?: string;
  contentBase64?: string;
  operation?: 'RESOURCE_EDIT' | 'MANIFEST_EDIT' | 'SMALI_DEX_EDIT' | 'REPACKAGE';
}

export interface SharedRebuildTransformationEntry {
  operation: 'RESOURCE_EDIT' | 'MANIFEST_EDIT' | 'SMALI_DEX_EDIT' | 'REPACKAGE';
  targetPath: string;
  contentSha256: string;
  byteLength: number;
}

export interface SharedApkRebuildRecord {
  buildId: string;
  ownerId: string;
  projectId: string;
  idempotencyKey: string;
  initiatedBy: SharedRebuildInitiator;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  signingProfileId: string | null;
  revisionIds: string[];
  hasResourceEdits: boolean;
  hasManifestEdits: boolean;
  hasSmaliEdits: boolean;
  overlayArtifactId?: string | null;
  overlayManifestSha256?: string | null;
  edits?: SharedRebuildEditEntry[];
  transformations?: SharedRebuildTransformationEntry[];
  allowUnsignedOutput?: boolean;
  splitEntries?: SplitApkEntryInput[];
  smaliDirRelativePath?: string | null;
  status: SharedRebuildStatus;
  workerJobId: string | null;
  retryCount: number;
  maxRetries: number;
  plannedSteps: CanonicalPlannedStep[];
  checkpoints: SharedRebuildCheckpoint[];
  outputArtifact: SharedRebuildOutputArtifact | null;
  errorCode: string | null;
  errorMessage: string | null;
  recommendedRoles: {
    coordinator: 'lead';
    executor: 'developer';
    verifier: 'reviewer';
    tester: 'testing';
  };
  preservesCoreAgentTopology: true;
  releaseDecision: 'NO-GO';
  correlationId?: string;
  dispatchOutboxStatus?: DispatchOutboxStatus;
  dispatchAttempts?: number;
  lastDispatchError?: string | null;
  attemptNumber?: number;
  attempts?: SharedRebuildAttemptRecord[];
  lastEventSeq?: number;
  seenEventIds?: string[];
  lastHeartbeatAtEpochMs?: number | null;
  createdAtEpochMs: number;
  updatedAtEpochMs: number;
}

export interface StartApkRebuildInput {
  projectId: string;
  sourceApkSha256: string;
  idempotencyKey?: string;
  initiatedBy: SharedRebuildInitiator;
  mode?: BuildJobMode;
  targetFormat?: BuildTargetFormat;
  signingProfileId?: string | null;
  revisionIds?: string[];
  hasResourceEdits?: boolean;
  hasManifestEdits?: boolean;
  hasSmaliEdits?: boolean;
  overlayArtifactId?: string | null;
  overlayManifestSha256?: string | null;
  edits?: SharedRebuildEditEntry[];
  transformations?: SharedRebuildTransformationEntry[];
  allowUnsignedOutput?: boolean;
  splitEntries?: SplitApkEntryInput[];
  smaliDirRelativePath?: string | null;
  maxRetries?: number;
}

export interface SharedRebuildReport {
  buildId: string;
  projectId: string;
  status: SharedRebuildStatus;
  initiatedBy: SharedRebuildInitiator;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  retryCount: number;
  maxRetries: number;
  verifiedCheckpointCount: number;
  totalPlannedSteps: number;
  runStepCount: number;
  skippedStepCount: number;
  outputArtifact: SharedRebuildOutputArtifact | null;
  errorCode: string | null;
  errorMessage: string | null;
  checkpoints: SharedRebuildCheckpoint[];
  recommendedRoles: SharedApkRebuildRecord['recommendedRoles'];
  releaseDecision: 'NO-GO';
  externalGatesPending: string[];
  updatedAtEpochMs: number;
}

export type SharedRebuildServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; status: number; message: string };

export interface SharedApkRebuildServiceOptions {
  /** Optional PostgreSQL repository; takes priority over stateFilePath as source of truth. */
  repository?: import('./rebuildRepository.ts').SharedApkRebuildRepository | null;
  /** Optional JSON file path enabling restart-safe atomic persistence when no SQL repository is configured. */
  stateFilePath?: string;
  clock?: () => number;
  maxRetriesDefault?: number;
  /** Optional hook forwarding newly queued jobs into an isolated worker queue. */
  onStartWorkerJob?: (record: SharedApkRebuildRecord) => Promise<{ workerJobId: string } | null>;
  onCancelWorkerJob?: (workerJobId: string, ownerId: string, projectId?: string, buildId?: string) => Promise<void>;
  onRetryWorkerJob?: (workerJobId: string, ownerId: string, projectId?: string, buildId?: string) => Promise<void>;
}

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const ROLE_ALLOWED_ACTIONS: Record<AgentId, ReadonlySet<SharedRebuildAction>> = {
  lead: new Set(['status', 'report', 'list', 'cancel', 'retry']),
  developer: new Set(['start', 'status', 'report', 'list', 'cancel', 'retry', 'download']),
  reviewer: new Set(['status', 'report', 'list']),
  research: new Set(['status', 'report', 'list']),
  testing: new Set(['status', 'report', 'list']),
};

/**
 * Enforces separation of duties across the existing 5 core Team AI agents.
 */
export function isRebuildActionAllowedForAgent(
  agentId: AgentId,
  action: SharedRebuildAction,
): boolean {
  return ROLE_ALLOWED_ACTIONS[agentId]?.has(action) ?? false;
}

function safeRedact(raw: string, maxLen = 400): string {
  return String(redactForPersistence(raw ?? '')).slice(0, maxLen);
}

const SAFE_OVERLAY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const FORBIDDEN_EDIT_EXT_RE = /\.(?:jks|keystore|p12|pfx|pem|key|der|crt)$/i;
const STALE_SIGNATURE_ENTRY_RE = /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC|MF)$/i;
const MAX_SHARED_EDITS = 64;
const MAX_SINGLE_EDIT_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_EDIT_BYTES = 50 * 1024 * 1024;

function isSafeRelativePath(raw: string): boolean {
  if (!raw || raw.length > 512) return false;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\')) return false;
  if (/^[A-Za-z]:/.test(raw)) return false;
  if (/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(raw)) return false;
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 32) return false;
  return parts.every((seg) => seg !== '.' && seg !== '..');
}

function inferEditOperation(
  targetPath: string,
  explicit?: string,
): SharedRebuildTransformationEntry['operation'] {
  if (
    explicit === 'RESOURCE_EDIT' ||
    explicit === 'MANIFEST_EDIT' ||
    explicit === 'SMALI_DEX_EDIT' ||
    explicit === 'REPACKAGE'
  ) {
    return explicit;
  }
  const lower = targetPath.toLowerCase();
  if (lower === 'androidmanifest.xml' || lower.endsWith('/androidmanifest.xml')) {
    return 'MANIFEST_EDIT';
  }
  if (lower.endsWith('.smali') || lower.startsWith('smali/') || /^smali_classes\d+\//.test(lower)) {
    return 'SMALI_DEX_EDIT';
  }
  if (lower.startsWith('res/') || lower === 'resources.arsc') {
    return 'RESOURCE_EDIT';
  }
  return 'REPACKAGE';
}

function validateAndNormalizeEdits(
  rawEdits: unknown,
):
  | {
      ok: true;
      edits: SharedRebuildEditEntry[];
      transformations: SharedRebuildTransformationEntry[];
    }
  | { ok: false; code: string; status: number; message: string } {
  if (!Array.isArray(rawEdits)) {
    return { ok: false, code: 'INVALID_EDITS', status: 400, message: 'edits must be an array.' };
  }
  if (rawEdits.length > MAX_SHARED_EDITS) {
    return { ok: false, code: 'TOO_MANY_EDITS', status: 400, message: `edits count exceeds limit (${MAX_SHARED_EDITS}).` };
  }
  const edits: SharedRebuildEditEntry[] = [];
  const transformations: SharedRebuildTransformationEntry[] = [];
  let totalBytes = 0;

  for (let i = 0; i < rawEdits.length; i += 1) {
    const item = rawEdits[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, code: 'INVALID_EDIT_ENTRY', status: 400, message: `Edit entry #${i} must be an object.` };
    }
    const e = item as Record<string, unknown>;
    const targetPath = typeof e.targetPath === 'string' ? e.targetPath.trim() : '';
    const mode: 'write' | 'delete' = e.mode === 'delete' ? 'delete' : 'write';
    if (!isSafeRelativePath(targetPath)) {
      return { ok: false, code: 'UNSAFE_EDIT_PATH', status: 400, message: `Unsafe edit targetPath rejected: ${targetPath.slice(0, 64)}` };
    }
    if (STALE_SIGNATURE_ENTRY_RE.test(targetPath)) {
      return { ok: false, code: 'FORBIDDEN_SIGNATURE_ENTRY', status: 400, message: `Refusing to modify signature metadata: ${targetPath}` };
    }
    if (FORBIDDEN_EDIT_EXT_RE.test(targetPath)) {
      return { ok: false, code: 'FORBIDDEN_EDIT_EXTENSION', status: 400, message: `Refusing to stage key/certificate material: ${targetPath}` };
    }
    const op = inferEditOperation(targetPath, typeof e.operation === 'string' ? e.operation : undefined);

    if (mode === 'delete') {
      const zeroSha = '0'.repeat(64);
      edits.push({ targetPath, mode: 'delete', operation: op });
      transformations.push({ operation: op, targetPath, contentSha256: zeroSha, byteLength: 0 });
      continue;
    }

    let contentBuf: Buffer;
    let contentField: { contentBase64?: string; contentUtf8?: string };
    if (typeof e.contentBase64 === 'string') {
      contentBuf = Buffer.from(e.contentBase64, 'base64');
      contentField = { contentBase64: e.contentBase64 };
    } else if (typeof e.contentUtf8 === 'string') {
      contentBuf = Buffer.from(e.contentUtf8, 'utf8');
      contentField = { contentUtf8: e.contentUtf8 };
    } else {
      return { ok: false, code: 'MISSING_EDIT_CONTENT', status: 400, message: `Edit entry ${targetPath} must provide contentUtf8 or contentBase64.` };
    }

    if (contentBuf.byteLength > MAX_SINGLE_EDIT_BYTES) {
      return { ok: false, code: 'EDIT_SIZE_LIMIT', status: 400, message: `Edit entry ${targetPath} exceeds single-file cap.` };
    }
    totalBytes += contentBuf.byteLength;
    if (totalBytes > MAX_TOTAL_EDIT_BYTES) {
      return { ok: false, code: 'TOTAL_EDIT_SIZE_LIMIT', status: 400, message: 'Combined edits exceed total cap.' };
    }

    const actualSha = createHash('sha256').update(contentBuf).digest('hex');
    const providedSha =
      typeof e.expectedSha256 === 'string' && e.expectedSha256.trim()
        ? e.expectedSha256.trim().toLowerCase()
        : actualSha;
    if (!isValidSha256Hex(providedSha)) {
      return { ok: false, code: 'INVALID_EDIT_HASH', status: 400, message: `Edit entry ${targetPath} has invalid expectedSha256.` };
    }
    if (providedSha !== actualSha) {
      return { ok: false, code: 'EDIT_SHA256_MISMATCH', status: 400, message: `Edit content SHA-256 mismatch for ${targetPath}.` };
    }

    edits.push({
      targetPath,
      mode: 'write',
      expectedSha256: providedSha,
      operation: op,
      ...contentField,
    });
    transformations.push({
      operation: op,
      targetPath,
      contentSha256: providedSha,
      byteLength: contentBuf.byteLength,
    });
  }

  return { ok: true, edits, transformations };
}

function deriveDeterministicIdempotencyKey(input: {
  ownerId: string;
  projectId: string;
  sourceApkSha256: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  revisionIds: readonly string[];
  signingProfileId: string | null;
  overlayArtifactId: string | null;
  overlayManifestSha256?: string | null;
  allowUnsignedOutput: boolean;
  transformationsDigest: string;
  splitEntriesDigest: string;
}): string {
  const material = JSON.stringify({
    ownerId: input.ownerId,
    projectId: input.projectId,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    mode: input.mode,
    targetFormat: input.targetFormat,
    revisionIds: [...input.revisionIds].sort(),
    signingProfileId: input.signingProfileId ?? '',
    overlayArtifactId: input.overlayArtifactId ?? '',
    overlayManifestSha256: input.overlayManifestSha256 ?? '',
    allowUnsignedOutput: input.allowUnsignedOutput,
    transformationsDigest: input.transformationsDigest,
    splitEntriesDigest: input.splitEntriesDigest,
  });
  return `idem_${createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 24)}`;
}

export function createSharedApkRebuildService(options: SharedApkRebuildServiceOptions = {}) {
  const clock = options.clock ?? (() => Date.now());
  const repository = options.repository ?? null;
  const stateFilePath = !repository && options.stateFilePath ? path.resolve(options.stateFilePath) : null;
  const maxRetriesDefault = Math.max(0, Math.min(options.maxRetriesDefault ?? 2, 5));

  const records = new Map<string, SharedApkRebuildRecord>();
  const idempotencyIndex = new Map<string, string>(); // `${ownerId}::${projectId}::${idempotencyKey}` -> buildId
  let writeChain: Promise<void> = Promise.resolve();
  let lastPersistenceError: string | null = null;

  function makeIdemKey(ownerId: string, projectId: string, key: string): string {
    return `${ownerId}::${projectId}::${key}`;
  }

  function scheduleRepoSave(
    record: SharedApkRebuildRecord,
    opts?: { auditEvent?: { eventType: string; detail: string }; outboxAction?: 'submit' | 'cancel' | 'retry' },
  ): void {
    if (!repository) return;
    const snapshot = structuredClone(record);
    writeChain = writeChain
      .then(async () => {
        const res = await repository.saveRecord(snapshot, opts);
        if (!res.ok) {
          lastPersistenceError = `${res.code}: ${res.message}`;
        } else {
          lastPersistenceError = null;
        }
      })
      .catch((err) => {
        lastPersistenceError = safeRedact(err instanceof Error ? err.message : 'PERSISTENCE_ERROR', 200);
      });
  }

  function persistState(
    changedRecord?: SharedApkRebuildRecord,
    opts?: { auditEvent?: { eventType: string; detail: string }; outboxAction?: 'submit' | 'cancel' | 'retry' },
  ): void {
    if (repository) {
      if (changedRecord) {
        scheduleRepoSave(changedRecord, opts);
      } else {
        for (const rec of records.values()) {
          scheduleRepoSave(rec, opts);
        }
      }
      return;
    }
    if (!stateFilePath) return;
    mkdirSync(path.dirname(stateFilePath), { recursive: true });
    const tmpPath = `${stateFilePath}.tmp`;
    const serialized = JSON.stringify(
      {
        schemaVersion: 1,
        savedAtEpochMs: clock(),
        records: Array.from(records.values()),
      },
      null,
      2,
    );
    const fd = openSync(tmpPath, 'w', 0o600);
    try {
      writeSync(fd, Buffer.from(serialized, 'utf8'));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, stateFilePath);
  }

  async function hydrateFromRepository(): Promise<{ loaded: number; backend: 'postgres' | 'file' | 'memory' }> {
    if (!repository) {
      return { loaded: records.size, backend: stateFilePath ? 'file' : 'memory' };
    }
    const loaded = await repository.loadAll();
    records.clear();
    idempotencyIndex.clear();
    for (const r of loaded.records) {
      records.set(r.buildId, r);
      if (typeof r.idempotencyKey === 'string' && r.idempotencyKey) {
        idempotencyIndex.set(makeIdemKey(r.ownerId, r.projectId, r.idempotencyKey), r.buildId);
      }
    }
    return { loaded: records.size, backend: 'postgres' };
  }

  function hydrateState(): void {
    if (repository || !stateFilePath || !existsSync(stateFilePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(stateFilePath, 'utf8')) as {
        schemaVersion?: unknown;
        records?: unknown;
      };
      if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.records)) return;
      for (const raw of parsed.records) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as SharedApkRebuildRecord;
        if (typeof r.buildId !== 'string' || typeof r.ownerId !== 'string' || typeof r.projectId !== 'string') {
          continue;
        }
        records.set(r.buildId, r);
        if (typeof r.idempotencyKey === 'string' && r.idempotencyKey) {
          idempotencyIndex.set(makeIdemKey(r.ownerId, r.projectId, r.idempotencyKey), r.buildId);
        }
      }
    } catch {
      // Corrupt state file is ignored cleanly rather than crashing startup.
    }
  }

  hydrateState();

  function getOwnedRecord(
    buildId: string,
    ownerId: string,
  ): SharedRebuildServiceResult<SharedApkRebuildRecord> {
    const record = records.get(buildId);
    if (!record) {
      return { ok: false, code: 'BUILD_NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (record.ownerId !== ownerId) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        status: 403,
        message: 'Access to another user’s rebuild job is denied.',
      };
    }
    return { ok: true, data: record };
  }

  async function startApkRebuild(
    rawInput: StartApkRebuildInput,
    ownerId: string,
  ): Promise<SharedRebuildServiceResult<{ build: SharedApkRebuildRecord; deduplicated: boolean }>> {
    const forbidden = findForbiddenSecretKeys(rawInput);
    if (forbidden.length > 0) {
      return {
        ok: false,
        code: 'FORBIDDEN_FIELD',
        status: 400,
        message: `Forbidden secret or shell key(s) rejected: ${forbidden.join(', ')}`,
      };
    }

    const cleanOwner = ownerId.trim();
    const projectId = typeof rawInput.projectId === 'string' ? rawInput.projectId.trim() : '';
    const sourceApkSha256 =
      typeof rawInput.sourceApkSha256 === 'string' ? rawInput.sourceApkSha256.trim().toLowerCase() : '';
    if (!cleanOwner || !SAFE_ID_RE.test(projectId)) {
      return {
        ok: false,
        code: 'INVALID_PROJECT_ID',
        status: 400,
        message: 'Valid authenticated ownerId and projectId are required.',
      };
    }
    if (!isValidSha256Hex(sourceApkSha256)) {
      return {
        ok: false,
        code: 'INVALID_SOURCE_HASH',
        status: 400,
        message: 'sourceApkSha256 must be a valid 64-character hex SHA-256 digest.',
      };
    }

    const graphCheck = validateCanonicalStageGraph();
    if (!graphCheck.ok) {
      return {
        ok: false,
        code: 'INVALID_STAGE_GRAPH',
        status: 500,
        message: `Canonical stage graph invalid: ${graphCheck.errors.join('; ')}`,
      };
    }

    const mode: BuildJobMode = rawInput.mode === 'incremental' ? 'incremental' : 'clean';
    const targetFormat: BuildTargetFormat =
      rawInput.targetFormat === 'split_apks' ? 'split_apks' : 'single_apk';
    const revisionIds = Array.isArray(rawInput.revisionIds)
      ? Array.from(new Set(rawInput.revisionIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)))
      : [];
    const signingProfileId =
      typeof rawInput.signingProfileId === 'string' && rawInput.signingProfileId.trim()
        ? rawInput.signingProfileId.trim().slice(0, 80)
        : null;
    const initiatedBy: SharedRebuildInitiator =
      rawInput.initiatedBy === 'chat_ai' || rawInput.initiatedBy === 'team_ai'
        ? rawInput.initiatedBy
        : 'ui';

    const overlayArtifactId =
      typeof rawInput.overlayArtifactId === 'string' && rawInput.overlayArtifactId.trim()
        ? rawInput.overlayArtifactId.trim()
        : null;
    if (overlayArtifactId && !SAFE_OVERLAY_ID_RE.test(overlayArtifactId)) {
      return {
        ok: false,
        code: 'INVALID_OVERLAY_ARTIFACT_ID',
        status: 400,
        message: 'overlayArtifactId contains invalid characters.',
      };
    }

    const overlayManifestSha256 =
      typeof rawInput.overlayManifestSha256 === 'string' && rawInput.overlayManifestSha256.trim()
        ? rawInput.overlayManifestSha256.trim().toLowerCase()
        : null;
    if (overlayManifestSha256 && !/^[a-f0-9]{64}$/.test(overlayManifestSha256)) {
      return {
        ok: false,
        code: 'INVALID_OVERLAY_DIGEST',
        status: 400,
        message: 'overlayManifestSha256 must be a 64-character lowercase hex SHA-256 digest.',
      };
    }

    const allowUnsignedOutput = rawInput.allowUnsignedOutput === true;
    const smaliDirRelativePath =
      typeof rawInput.smaliDirRelativePath === 'string' && rawInput.smaliDirRelativePath.trim()
        ? rawInput.smaliDirRelativePath.trim()
        : null;
    if (smaliDirRelativePath && !isSafeRelativePath(smaliDirRelativePath)) {
      return {
        ok: false,
        code: 'UNSAFE_SMALI_PATH',
        status: 400,
        message: 'smaliDirRelativePath must be a safe relative path without traversal segments.',
      };
    }

    let validatedEdits: SharedRebuildEditEntry[] = [];
    let derivedTransforms: SharedRebuildTransformationEntry[] = [];
    if (rawInput.edits !== undefined && rawInput.edits !== null) {
      const editRes = validateAndNormalizeEdits(rawInput.edits);
      if (!editRes.ok) return editRes;
      validatedEdits = editRes.edits;
      derivedTransforms = editRes.transformations;
    }

    let validatedTransforms: SharedRebuildTransformationEntry[] = derivedTransforms;
    if (Array.isArray(rawInput.transformations) && rawInput.transformations.length > 0) {
      const explicit: SharedRebuildTransformationEntry[] = [];
      for (const t of rawInput.transformations) {
        if (!t || typeof t !== 'object') {
          return { ok: false, code: 'INVALID_TRANSFORMATION', status: 400, message: 'Invalid transformation entry.' };
        }
        if (!isSafeRelativePath(String(t.targetPath ?? ''))) {
          return { ok: false, code: 'UNSAFE_TARGET_PATH', status: 400, message: 'Unsafe transformation path rejected.' };
        }
        if (!isValidSha256Hex(String(t.contentSha256 ?? ''))) {
          return { ok: false, code: 'INVALID_TRANSFORM_HASH', status: 400, message: 'Transformation hash must be 64-char hex.' };
        }
        explicit.push({
          operation: inferEditOperation(t.targetPath, t.operation),
          targetPath: t.targetPath,
          contentSha256: t.contentSha256.toLowerCase(),
          byteLength: Number.isSafeInteger(t.byteLength) && t.byteLength >= 0 ? t.byteLength : 0,
        });
      }
      validatedTransforms = explicit;
    }

    let validatedSplitEntries: SplitApkEntryInput[] = [];
    if (rawInput.splitEntries !== undefined && rawInput.splitEntries !== null) {
      const splitRes = buildSplitDeliveryManifest(rawInput.splitEntries, {
        allowUnsigned: allowUnsignedOutput,
      });
      if (!splitRes.ok) {
        return {
          ok: false,
          code: splitRes.code,
          status: 400,
          message: splitRes.message,
        };
      }
      validatedSplitEntries = splitRes.manifest.entries;
    }

    const transformationsDigest =
      validatedTransforms.length > 0
        ? createHash('sha256').update(JSON.stringify(validatedTransforms), 'utf8').digest('hex').slice(0, 16)
        : '';
    const splitEntriesDigest =
      validatedSplitEntries.length > 0
        ? createHash('sha256').update(JSON.stringify(validatedSplitEntries), 'utf8').digest('hex').slice(0, 16)
        : '';

    const idempotencyKey =
      typeof rawInput.idempotencyKey === 'string' && SAFE_ID_RE.test(rawInput.idempotencyKey.trim())
        ? rawInput.idempotencyKey.trim()
        : deriveDeterministicIdempotencyKey({
            ownerId: cleanOwner,
            projectId,
            sourceApkSha256,
            mode,
            targetFormat,
            revisionIds,
            signingProfileId,
            overlayArtifactId,
            overlayManifestSha256,
            allowUnsignedOutput,
            transformationsDigest,
            splitEntriesDigest,
          });

    const compositeKey = makeIdemKey(cleanOwner, projectId, idempotencyKey);
    const existingId = idempotencyIndex.get(compositeKey);
    if (existingId) {
      const existing = records.get(existingId);
      if (existing) {
        return {
          ok: true,
          data: { build: structuredClone(existing), deduplicated: true },
        };
      }
    }

    const hasResourceEdits =
      Boolean(rawInput.hasResourceEdits) ||
      validatedTransforms.some((t) => t.operation === 'RESOURCE_EDIT');
    const hasManifestEdits =
      Boolean(rawInput.hasManifestEdits) ||
      validatedTransforms.some((t) => t.operation === 'MANIFEST_EDIT');
    const hasSmaliEdits =
      Boolean(rawInput.hasSmaliEdits) ||
      validatedTransforms.some((t) => t.operation === 'SMALI_DEX_EDIT');
    const plannedSteps = planCanonicalExecution({
      mode,
      targetFormat,
      hasResourceEdits,
      hasManifestEdits,
      hasSmaliEdits,
    });

    const now = clock();
    const record: SharedApkRebuildRecord = {
      buildId: `shb_${randomUUID()}`,
      ownerId: cleanOwner,
      projectId,
      idempotencyKey,
      initiatedBy,
      mode,
      targetFormat,
      sourceApkSha256,
      signingProfileId,
      revisionIds,
      hasResourceEdits,
      hasManifestEdits,
      hasSmaliEdits,
      ...(overlayArtifactId ? { overlayArtifactId } : {}),
      ...(overlayManifestSha256 ? { overlayManifestSha256 } : {}),
      ...(validatedEdits.length > 0 ? { edits: validatedEdits } : {}),
      ...(validatedTransforms.length > 0 ? { transformations: validatedTransforms } : {}),
      allowUnsignedOutput,
      ...(validatedSplitEntries.length > 0 ? { splitEntries: validatedSplitEntries } : {}),
      ...(smaliDirRelativePath ? { smaliDirRelativePath } : {}),
      status: 'QUEUED',
      workerJobId: null,
      retryCount: 0,
      maxRetries:
        typeof rawInput.maxRetries === 'number' && Number.isSafeInteger(rawInput.maxRetries) && rawInput.maxRetries >= 0
          ? Math.min(rawInput.maxRetries, 5)
          : maxRetriesDefault,
      plannedSteps,
      checkpoints: [
        {
          stage: 'VALIDATE_PROJECT',
          status: 'ok',
          outputSha256Hex: sourceApkSha256,
          detail: `Shared rebuild queued via ${initiatedBy} (${mode}, ${targetFormat}).`,
          recordedAtEpochMs: now,
        },
      ],
      outputArtifact: null,
      errorCode: null,
      errorMessage: null,
      recommendedRoles: {
        coordinator: 'lead',
        executor: 'developer',
        verifier: 'reviewer',
        tester: 'testing',
      },
      preservesCoreAgentTopology: true,
      releaseDecision: 'NO-GO',
      correlationId: `corr_${randomUUID().slice(0, 16)}`,
      dispatchOutboxStatus: 'pending',
      dispatchAttempts: 0,
      lastDispatchError: null,
      attemptNumber: 1,
      attempts: [
        {
          attemptNumber: 1,
          workerJobId: null,
          status: 'QUEUED',
          startedAtEpochMs: now,
          finishedAtEpochMs: null,
          errorCode: null,
          errorMessage: null,
        },
      ],
      lastEventSeq: 0,
      seenEventIds: [],
      lastHeartbeatAtEpochMs: null,
      createdAtEpochMs: now,
      updatedAtEpochMs: now,
    };

    records.set(record.buildId, record);
    idempotencyIndex.set(compositeKey, record.buildId);
    persistState(record, {
      outboxAction: 'submit',
      auditEvent: { eventType: 'rebuild_created', detail: `Created rebuild by ${initiatedBy}.` },
    });

    if (options.onStartWorkerJob) {
      record.dispatchOutboxStatus = 'dispatching';
      record.dispatchAttempts = (record.dispatchAttempts ?? 0) + 1;
      try {
        const workerRef = await options.onStartWorkerJob(structuredClone(record));
        if (workerRef?.workerJobId) {
          record.workerJobId = workerRef.workerJobId;
          record.dispatchOutboxStatus = 'dispatched';
          record.status = 'DISPATCHING';
          record.lastDispatchError = null;
          if (record.attempts?.[0]) {
            record.attempts[0].workerJobId = workerRef.workerJobId;
            record.attempts[0].status = 'DISPATCHING';
          }
          record.checkpoints.push({
            stage: 'DISPATCH_OUTBOX',
            status: 'ok',
            outputSha256Hex: null,
            detail: `Dispatched to isolated worker job ${workerRef.workerJobId}.`,
            recordedAtEpochMs: clock(),
          });
        } else {
          // Keep honestly QUEUED with pending outbox until worker is reachable.
          record.dispatchOutboxStatus = 'pending';
          record.lastDispatchError = 'WORKER_NOT_READY_DEFERRED';
        }
      } catch (err) {
        record.dispatchOutboxStatus = 'pending';
        record.lastDispatchError = safeRedact(
          err instanceof Error ? err.message : 'DISPATCH_FAILED',
          160,
        );
      }
      record.updatedAtEpochMs = clock();
      persistState(record, { outboxAction: 'submit' });
    }

    return {
      ok: true,
      data: { build: structuredClone(record), deduplicated: false },
    };
  }

  function getApkRebuildStatus(
    buildId: string,
    ownerId: string,
  ): SharedRebuildServiceResult<SharedApkRebuildRecord> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    return { ok: true, data: structuredClone(owned.data) };
  }

  function getApkRebuildReport(
    buildId: string,
    ownerId: string,
  ): SharedRebuildServiceResult<SharedRebuildReport> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    const r = owned.data;
    return {
      ok: true,
      data: {
        buildId: r.buildId,
        projectId: r.projectId,
        status: r.status,
        initiatedBy: r.initiatedBy,
        mode: r.mode,
        targetFormat: r.targetFormat,
        retryCount: r.retryCount,
        maxRetries: r.maxRetries,
        verifiedCheckpointCount: r.checkpoints.filter((c) => c.status === 'ok').length,
        totalPlannedSteps: r.plannedSteps.length,
        runStepCount: r.plannedSteps.filter((s) => s.action === 'run').length,
        skippedStepCount: r.plannedSteps.filter((s) => s.action === 'skip').length,
        outputArtifact: r.outputArtifact ? structuredClone(r.outputArtifact) : null,
        errorCode: r.errorCode,
        errorMessage: r.errorMessage,
        checkpoints: structuredClone(r.checkpoints),
        recommendedRoles: { ...r.recommendedRoles },
        releaseDecision: 'NO-GO',
        externalGatesPending: [
          'Remote GitHub Actions Docker/Android CI execution',
          'Live Codespace host worker deployment & /health acceptance',
          'Physical Android 12–16 device acceptance matrix',
        ],
        updatedAtEpochMs: r.updatedAtEpochMs,
      },
    };
  }

  function listApkRebuilds(ownerId: string, projectId?: string): SharedApkRebuildRecord[] {
    return Array.from(records.values())
      .filter((r) => r.ownerId === ownerId && (!projectId || r.projectId === projectId))
      .sort((a, b) => b.updatedAtEpochMs - a.updatedAtEpochMs)
      .map((r) => structuredClone(r));
  }

  async function cancelApkRebuild(
    buildId: string,
    ownerId: string,
  ): Promise<SharedRebuildServiceResult<SharedApkRebuildRecord>> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    const r = owned.data;
    if (r.status === 'READY' || r.status === 'CANCELLED') {
      return {
        ok: false,
        code: 'CANNOT_CANCEL',
        status: 409,
        message: `Rebuild job in state ${r.status} cannot be cancelled.`,
      };
    }
    if (r.workerJobId && options.onCancelWorkerJob) {
      await options.onCancelWorkerJob(r.workerJobId, ownerId, r.projectId, r.buildId);
    }
    r.status = 'CANCELLED';
    r.dispatchOutboxStatus = 'failed';
    r.updatedAtEpochMs = clock();
    const activeAttempt = r.attempts?.[r.attempts.length - 1];
    if (activeAttempt && activeAttempt.finishedAtEpochMs === null) {
      activeAttempt.status = 'CANCELLED';
      activeAttempt.finishedAtEpochMs = r.updatedAtEpochMs;
    }
    r.checkpoints.push({
      stage: 'CANCEL',
      status: 'skipped',
      outputSha256Hex: null,
      detail: 'Rebuild cancelled by owner.',
      recordedAtEpochMs: r.updatedAtEpochMs,
    });
    persistState(r, {
      outboxAction: 'cancel',
      auditEvent: { eventType: 'rebuild_cancelled', detail: 'Cancelled by owner.' },
    });
    return { ok: true, data: structuredClone(r) };
  }

  async function retryApkRebuild(
    buildId: string,
    ownerId: string,
  ): Promise<SharedRebuildServiceResult<SharedApkRebuildRecord>> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    const r = owned.data;
    if (r.status !== 'FAILED' && r.status !== 'DEAD_LETTER' && r.status !== 'RECOVERY_PENDING') {
      return {
        ok: false,
        code: 'CANNOT_RETRY',
        status: 409,
        message: `Rebuild job in state ${r.status} cannot be retried.`,
      };
    }
    if (r.retryCount >= r.maxRetries) {
      r.status = 'DEAD_LETTER';
      r.errorCode = 'MAX_RETRIES_EXCEEDED';
      r.errorMessage = `Retry cap (${r.maxRetries}) exhausted.`;
      r.updatedAtEpochMs = clock();
      persistState(r, {
        auditEvent: { eventType: 'rebuild_dead_letter', detail: r.errorMessage },
      });
      return {
        ok: false,
        code: 'MAX_RETRIES_EXCEEDED',
        status: 409,
        message: r.errorMessage,
      };
    }
    if (r.workerJobId && options.onRetryWorkerJob) {
      await options.onRetryWorkerJob(r.workerJobId, ownerId, r.projectId, r.buildId);
    }
    r.retryCount += 1;
    const nextAttemptNumber = (r.attemptNumber ?? 1) + 1;
    r.attemptNumber = nextAttemptNumber;
    const now = clock();
    if (!Array.isArray(r.attempts)) r.attempts = [];
    const prevAttempt = r.attempts[r.attempts.length - 1];
    if (prevAttempt && prevAttempt.finishedAtEpochMs === null) {
      prevAttempt.finishedAtEpochMs = now;
    }
    r.attempts.push({
      attemptNumber: nextAttemptNumber,
      workerJobId: r.workerJobId,
      status: 'QUEUED',
      startedAtEpochMs: now,
      finishedAtEpochMs: null,
      errorCode: null,
      errorMessage: null,
    });
    r.status = 'QUEUED';
    r.dispatchOutboxStatus = 'pending';
    r.lastDispatchError = null;
    r.lastHeartbeatAtEpochMs = null;
    r.errorCode = null;
    r.errorMessage = null;
    r.updatedAtEpochMs = now;
    r.checkpoints.push({
      stage: 'RETRY',
      status: 'ok',
      outputSha256Hex: null,
      detail: `Manual retry ${r.retryCount}/${r.maxRetries} (attempt #${nextAttemptNumber}) queued by owner.`,
      recordedAtEpochMs: now,
    });
    persistState(r, {
      outboxAction: 'retry',
      auditEvent: { eventType: 'rebuild_retried', detail: `Retry ${r.retryCount}/${r.maxRetries} queued.` },
    });
    return { ok: true, data: structuredClone(r) };
  }

  function recordApkRebuildProgress(
    buildId: string,
    ownerId: string,
    update: {
      status?: SharedRebuildStatus;
      checkpoint?: Omit<SharedRebuildCheckpoint, 'recordedAtEpochMs'>;
      outputArtifact?: SharedRebuildOutputArtifact;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ): SharedRebuildServiceResult<SharedApkRebuildRecord> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    const r = owned.data;

    if (update.status === 'READY') {
      const art = update.outputArtifact;
      const allowUnsignedReady =
        r.allowUnsignedOutput === true && art?.unsignedExportExplicit === true;
      if (
        !art ||
        !art.artifactId?.trim() ||
        !isValidSha256Hex(art.sha256Hex) ||
        (!allowUnsignedReady && !isValidSha256Hex(art.signerCertSha256 ?? ''))
      ) {
        return {
          ok: false,
          code: 'MISSING_VERIFIED_ARTIFACT_EVIDENCE',
          status: 400,
          message: allowUnsignedReady
            ? 'Marking an unsigned rebuild READY requires verified artifactId and 64-char sha256Hex.'
            : 'Marking a rebuild READY requires verified artifactId, 64-char sha256Hex, and signerCertSha256.',
        };
      }
    }

    if (update.status && update.status !== r.status) {
      if (!ALLOWED_SHARED_TRANSITIONS[r.status]?.has(update.status)) {
        return {
          ok: false,
          code: 'INVALID_STATE_TRANSITION',
          status: 409,
          message: `Cannot transition rebuild job from ${r.status} to ${update.status}.`,
        };
      }
    }

    if (update.status === 'READY' && update.outputArtifact) {
      r.outputArtifact = structuredClone(update.outputArtifact);
    }

    if (update.checkpoint) {
      r.checkpoints.push({
        stage: update.checkpoint.stage,
        status: update.checkpoint.status,
        outputSha256Hex: update.checkpoint.outputSha256Hex,
        detail: safeRedact(update.checkpoint.detail),
        recordedAtEpochMs: clock(),
      });
    }
    if (update.status && update.status !== r.status) {
      r.status = update.status;
      const activeAttempt = r.attempts?.[r.attempts.length - 1];
      if (activeAttempt) {
        activeAttempt.status = update.status;
        if (update.status === 'READY' || update.status === 'FAILED' || update.status === 'CANCELLED' || update.status === 'DEAD_LETTER') {
          activeAttempt.finishedAtEpochMs = clock();
        }
      }
    }
    if (update.errorCode !== undefined) r.errorCode = update.errorCode;
    if (update.errorMessage !== undefined) {
      r.errorMessage = update.errorMessage ? safeRedact(update.errorMessage) : null;
      const activeAttempt = r.attempts?.[r.attempts.length - 1];
      if (activeAttempt && update.errorCode) {
        activeAttempt.errorCode = update.errorCode;
        activeAttempt.errorMessage = r.errorMessage;
      }
    }
    r.updatedAtEpochMs = clock();
    persistState(r);
    return { ok: true, data: structuredClone(r) };
  }

  function ingestWorkerEvent(
    buildId: string,
    event: {
      eventId: string;
      sequence: number;
      workerJobId: string;
      attemptNumber?: number;
      status?: SharedRebuildStatus;
      stage?: string;
      checkpointStatus?: 'ok' | 'failed' | 'skipped';
      outputSha256Hex?: string | null;
      detail?: string;
      errorCode?: string | null;
      errorMessage?: string | null;
      heartbeat?: boolean;
      outputArtifact?: SharedRebuildOutputArtifact;
    },
  ): SharedRebuildServiceResult<{ build: SharedApkRebuildRecord; deduplicated: boolean }> {
    const r = records.get(buildId);
    if (!r) {
      return { ok: false, code: 'BUILD_NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    const cleanEventId = typeof event.eventId === 'string' ? event.eventId.trim() : '';
    if (!cleanEventId || !Number.isSafeInteger(event.sequence) || event.sequence < 1) {
      return { ok: false, code: 'INVALID_WORKER_EVENT', status: 400, message: 'eventId and positive sequence are required.' };
    }
    if (!r.workerJobId || r.workerJobId !== event.workerJobId) {
      return { ok: false, code: 'WORKER_EXECUTION_MISMATCH', status: 409, message: 'Worker event does not match active workerJobId.' };
    }
    if (!Array.isArray(r.seenEventIds)) r.seenEventIds = [];
    if (r.seenEventIds.includes(cleanEventId)) {
      return { ok: true, data: { build: structuredClone(r), deduplicated: true } };
    }
    const lastSeq = r.lastEventSeq ?? 0;
    if (event.sequence <= lastSeq) {
      return {
        ok: false,
        code: 'OUT_OF_ORDER_EVENT',
        status: 409,
        message: `Event sequence ${event.sequence} is stale (last=${lastSeq}).`,
      };
    }

    const now = clock();
    if (event.heartbeat) {
      r.lastHeartbeatAtEpochMs = now;
    }
    const res = recordApkRebuildProgress(buildId, r.ownerId, {
      status: event.status,
      checkpoint: event.stage
        ? {
            stage: event.stage,
            status: event.checkpointStatus ?? 'ok',
            outputSha256Hex: event.outputSha256Hex ?? null,
            detail: event.detail ?? `Worker event ${event.stage}`,
          }
        : undefined,
      outputArtifact: event.outputArtifact,
      errorCode: event.errorCode,
      errorMessage: event.errorMessage,
    });
    if (!res.ok) return res;

    const updated = records.get(buildId)!;
    updated.lastEventSeq = event.sequence;
    updated.lastHeartbeatAtEpochMs = now;
    if (!Array.isArray(updated.seenEventIds)) updated.seenEventIds = [];
    updated.seenEventIds.push(cleanEventId);
    if (updated.seenEventIds.length > 256) {
      updated.seenEventIds.shift();
    }
    updated.updatedAtEpochMs = now;
    persistState(updated);
    return { ok: true, data: { build: structuredClone(updated), deduplicated: false } };
  }

  async function flushDispatchOutbox(): Promise<{ dispatched: number; deferred: number }> {
    if (!options.onStartWorkerJob) return { dispatched: 0, deferred: 0 };
    let dispatched = 0;
    let deferred = 0;
    for (const r of records.values()) {
      if (r.status !== 'QUEUED' || r.dispatchOutboxStatus !== 'pending') continue;
      r.dispatchOutboxStatus = 'dispatching';
      r.dispatchAttempts = (r.dispatchAttempts ?? 0) + 1;
      try {
        const ref = await options.onStartWorkerJob(structuredClone(r));
        if (ref?.workerJobId) {
          r.workerJobId = ref.workerJobId;
          r.dispatchOutboxStatus = 'dispatched';
          r.status = 'DISPATCHING';
          r.lastDispatchError = null;
          const activeAttempt = r.attempts?.[r.attempts.length - 1];
          if (activeAttempt) {
            activeAttempt.workerJobId = ref.workerJobId;
            activeAttempt.status = 'DISPATCHING';
          }
          r.checkpoints.push({
            stage: 'DISPATCH_OUTBOX',
            status: 'ok',
            outputSha256Hex: null,
            detail: `Outbox dispatched to worker job ${ref.workerJobId}.`,
            recordedAtEpochMs: clock(),
          });
          dispatched += 1;
        } else {
          r.dispatchOutboxStatus = 'pending';
          r.lastDispatchError = 'WORKER_NOT_READY_DEFERRED';
          deferred += 1;
        }
      } catch (err) {
        r.dispatchOutboxStatus = 'pending';
        r.lastDispatchError = safeRedact(err instanceof Error ? err.message : 'DISPATCH_FAILED', 160);
        deferred += 1;
      }
      r.updatedAtEpochMs = clock();
    }
    if (dispatched > 0 || deferred > 0) persistState();
    return { dispatched, deferred };
  }

  function reconcileStaleHeartbeats(staleAfterMs = 180_000): { interrupted: string[]; requeued: string[]; deadLettered: string[] } {
    const now = clock();
    const interrupted: string[] = [];
    const requeued: string[] = [];
    const deadLettered: string[] = [];
    const activeSet = new Set<SharedRebuildStatus>(['DISPATCHING', 'WORKER_ACCEPTED', 'RUNNING', 'VERIFYING']);

    for (const r of records.values()) {
      if (!activeSet.has(r.status)) continue;
      const lastBeat = r.lastHeartbeatAtEpochMs ?? r.updatedAtEpochMs;
      if (now - lastBeat < staleAfterMs) continue;

      r.status = 'INTERRUPTED';
      interrupted.push(r.buildId);
      const nextRetry = r.retryCount + 1;
      if (nextRetry <= r.maxRetries) {
        r.retryCount = nextRetry;
        r.status = 'QUEUED';
        r.dispatchOutboxStatus = 'pending';
        r.lastHeartbeatAtEpochMs = null;
        r.checkpoints.push({
          stage: 'HEARTBEAT_RECOVERY',
          status: 'skipped',
          outputSha256Hex: null,
          detail: `Stale worker heartbeat recovered; requeued attempt ${nextRetry}/${r.maxRetries}.`,
          recordedAtEpochMs: now,
        });
        requeued.push(r.buildId);
      } else {
        r.status = 'DEAD_LETTER';
        r.errorCode = 'HEARTBEAT_TIMEOUT_MAX_RETRIES';
        r.errorMessage = `Worker heartbeat timed out after ${r.maxRetries} retries.`;
        r.checkpoints.push({
          stage: 'HEARTBEAT_RECOVERY',
          status: 'failed',
          outputSha256Hex: null,
          detail: r.errorMessage,
          recordedAtEpochMs: now,
        });
        deadLettered.push(r.buildId);
      }
      r.updatedAtEpochMs = now;
    }

    if (interrupted.length > 0) persistState();
    return { interrupted, requeued, deadLettered };
  }

  function getApkRebuildDownloadRef(
    buildId: string,
    ownerId: string,
  ): SharedRebuildServiceResult<{ buildId: string; artifact: SharedRebuildOutputArtifact }> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    const r = owned.data;
    if (r.status !== 'READY' || !r.outputArtifact) {
      return {
        ok: false,
        code: 'ARTIFACT_NOT_READY',
        status: 409,
        message: `Download unavailable while build status is ${r.status}.`,
      };
    }
    return {
      ok: true,
      data: {
        buildId: r.buildId,
        artifact: structuredClone(r.outputArtifact),
      },
    };
  }

  return {
    startApkRebuild,
    getApkRebuildStatus,
    getApkRebuildReport,
    listApkRebuilds,
    cancelApkRebuild,
    retryApkRebuild,
    recordApkRebuildProgress,
    ingestWorkerEvent,
    flushDispatchOutbox,
    reconcileStaleHeartbeats,
    getApkRebuildDownloadRef,
    hydrateFromRepository,
    flushPersistence: async () => {
      await writeChain;
    },
    getLastPersistenceError: () => lastPersistenceError,
    getStorageBackend: (): 'postgres' | 'file' | 'memory' =>
      repository ? 'postgres' : stateFilePath ? 'file' : 'memory',
    isDurable: () => Boolean(repository || stateFilePath),
    size: () => records.size,
  };
}
