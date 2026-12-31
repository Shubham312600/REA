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
import { redactForPersistence } from './store/redact.ts';

export type SharedRebuildInitiator = 'chat_ai' | 'team_ai' | 'ui';

export type SharedRebuildStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'READY'
  | 'FAILED'
  | 'CANCELLED'
  | 'DEAD_LETTER';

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
  signerCertSha256: string;
  schemesVerified: string[];
  zipAligned: boolean;
  aligned16Kb: boolean | null;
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
  /** Optional JSON file path enabling restart-safe atomic persistence. */
  stateFilePath?: string;
  clock?: () => number;
  maxRetriesDefault?: number;
  /** Optional hook forwarding newly queued jobs into an isolated worker queue. */
  onStartWorkerJob?: (record: SharedApkRebuildRecord) => Promise<{ workerJobId: string } | null>;
  onCancelWorkerJob?: (workerJobId: string, ownerId: string) => Promise<void>;
  onRetryWorkerJob?: (workerJobId: string, ownerId: string) => Promise<void>;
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

function deriveDeterministicIdempotencyKey(input: {
  ownerId: string;
  projectId: string;
  sourceApkSha256: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  revisionIds: readonly string[];
  signingProfileId: string | null;
}): string {
  const material = JSON.stringify({
    ownerId: input.ownerId,
    projectId: input.projectId,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    mode: input.mode,
    targetFormat: input.targetFormat,
    revisionIds: [...input.revisionIds].sort(),
    signingProfileId: input.signingProfileId ?? '',
  });
  return `idem_${createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 24)}`;
}

export function createSharedApkRebuildService(options: SharedApkRebuildServiceOptions = {}) {
  const clock = options.clock ?? (() => Date.now());
  const stateFilePath = options.stateFilePath ? path.resolve(options.stateFilePath) : null;
  const maxRetriesDefault = Math.max(0, Math.min(options.maxRetriesDefault ?? 2, 5));

  const records = new Map<string, SharedApkRebuildRecord>();
  const idempotencyIndex = new Map<string, string>(); // `${ownerId}::${projectId}::${idempotencyKey}` -> buildId

  function makeIdemKey(ownerId: string, projectId: string, key: string): string {
    return `${ownerId}::${projectId}::${key}`;
  }

  function persistState(): void {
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

  function hydrateState(): void {
    if (!stateFilePath || !existsSync(stateFilePath)) return;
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

    const hasResourceEdits = Boolean(rawInput.hasResourceEdits);
    const hasManifestEdits = Boolean(rawInput.hasManifestEdits);
    const hasSmaliEdits = Boolean(rawInput.hasSmaliEdits);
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
      createdAtEpochMs: now,
      updatedAtEpochMs: now,
    };

    if (options.onStartWorkerJob) {
      const workerRef = await options.onStartWorkerJob(structuredClone(record));
      if (workerRef?.workerJobId) {
        record.workerJobId = workerRef.workerJobId;
      }
    }

    records.set(record.buildId, record);
    idempotencyIndex.set(compositeKey, record.buildId);
    persistState();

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
      await options.onCancelWorkerJob(r.workerJobId, ownerId);
    }
    r.status = 'CANCELLED';
    r.updatedAtEpochMs = clock();
    r.checkpoints.push({
      stage: 'CANCEL',
      status: 'skipped',
      outputSha256Hex: null,
      detail: 'Rebuild cancelled by owner.',
      recordedAtEpochMs: r.updatedAtEpochMs,
    });
    persistState();
    return { ok: true, data: structuredClone(r) };
  }

  async function retryApkRebuild(
    buildId: string,
    ownerId: string,
  ): Promise<SharedRebuildServiceResult<SharedApkRebuildRecord>> {
    const owned = getOwnedRecord(buildId, ownerId);
    if (!owned.ok) return owned;
    const r = owned.data;
    if (r.status !== 'FAILED' && r.status !== 'DEAD_LETTER') {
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
      persistState();
      return {
        ok: false,
        code: 'MAX_RETRIES_EXCEEDED',
        status: 409,
        message: r.errorMessage,
      };
    }
    if (r.workerJobId && options.onRetryWorkerJob) {
      await options.onRetryWorkerJob(r.workerJobId, ownerId);
    }
    r.retryCount += 1;
    r.status = 'QUEUED';
    r.errorCode = null;
    r.errorMessage = null;
    r.updatedAtEpochMs = clock();
    r.checkpoints.push({
      stage: 'RETRY',
      status: 'ok',
      outputSha256Hex: null,
      detail: `Manual retry ${r.retryCount}/${r.maxRetries} queued by owner.`,
      recordedAtEpochMs: r.updatedAtEpochMs,
    });
    persistState();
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
      if (
        !art ||
        !art.artifactId?.trim() ||
        !isValidSha256Hex(art.sha256Hex) ||
        !isValidSha256Hex(art.signerCertSha256)
      ) {
        return {
          ok: false,
          code: 'MISSING_VERIFIED_ARTIFACT_EVIDENCE',
          status: 400,
          message:
            'Marking a rebuild READY requires verified artifactId, 64-char sha256Hex, and signerCertSha256.',
        };
      }
      r.outputArtifact = structuredClone(art);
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
    if (update.status) {
      r.status = update.status;
    }
    if (update.errorCode !== undefined) r.errorCode = update.errorCode;
    if (update.errorMessage !== undefined) {
      r.errorMessage = update.errorMessage ? safeRedact(update.errorMessage) : null;
    }
    r.updatedAtEpochMs = clock();
    persistState();
    return { ok: true, data: structuredClone(r) };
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
    getApkRebuildDownloadRef,
    isDurable: () => Boolean(stateFilePath),
    size: () => records.size,
  };
}
