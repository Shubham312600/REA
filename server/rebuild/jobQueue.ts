import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  FORBIDDEN_SUBMIT_KEYS,
  REBUILD_OPERATIONS,
  TERMINAL_JOB_STATES,
  canTransitionJobState,
  type PinnedToolchainInfo,
  type RebuildJobOutputInfo,
  type RebuildJobRecord,
  type RebuildJobState,
  type RebuildJobSubmission,
  type RebuildOperation,
  type RebuildServiceResult,
} from './contracts';

const SHA256_RE = /^[a-f0-9]{64}$/i;
const VALID_OPS = new Set<string>(REBUILD_OPERATIONS);
const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour ephemeral artifact retention
const MAX_LOGS_PER_JOB = 200;

export interface RebuildQueueOptions {
  maxActiveJobsPerOwner?: number;
  maxTotalJobs?: number;
  maxTransformationsPerJob?: number;
  maxTransformationBytes?: number;
  defaultTtlMs?: number;
  toolchain?: PinnedToolchainInfo;
  clock?: () => number;
}

export const UNDEPLOYED_TOOLCHAIN_INFO: PinnedToolchainInfo = {
  profileId: 'unconfigured',
  aapt2Version: null,
  baksmaliVersion: null,
  zipalignVersion: null,
  apksignerVersion: null,
  jdkVersion: null,
  deployed: false,
};

function sanitizeLogLine(raw: string): string {
  return String(raw ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(password|secret|token|apikey|api_key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .slice(0, 400);
}

function isSafeRelativeTargetPath(raw: string): boolean {
  if (!raw || raw.length > 512) return false;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\')) return false;
  if (/^[A-Za-z]:/.test(raw)) return false;
  if (/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(raw)) return false;
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 32) return false;
  return parts.every((seg) => seg !== '.' && seg !== '..');
}

function containsForbiddenKey(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_SUBMIT_KEYS.has(k)) return k;
    const hit = containsForbiddenKey(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * Constant-time Bearer token verification for isolated rebuild API endpoints.
 */
export function verifyBearerTokenConstantTime(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Fail-closed toolchain adapter for environments where Android SDK / JVM build
 * tools are not deployed. Never fabricates rebuilt APKs or signatures.
 */
export function createUnconfiguredToolchainRunner() {
  return {
    deployed: false as const,
    execute(): RebuildServiceResult<RebuildJobOutputInfo> {
      return {
        ok: false,
        code: 'TOOLCHAIN_NOT_DEPLOYED',
        status: 503,
        message: 'No isolated Android build worker is deployed on this host.',
      };
    },
  };
}

/**
 * Reference in-memory job queue enforcing per-job ownership, allowlisted operations,
 * path safety, secret-field rejection, quotas, cancellation cleanup flags, and expiry.
 */
export function createRebuildJobQueue(options: RebuildQueueOptions = {}) {
  const maxActivePerOwner = options.maxActiveJobsPerOwner ?? 3;
  const maxTotalJobs = options.maxTotalJobs ?? 200;
  const maxTransformations = options.maxTransformationsPerJob ?? 64;
  const maxTransformationBytes = options.maxTransformationBytes ?? 10 * 1024 * 1024;
  const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
  const toolchain = options.toolchain ?? UNDEPLOYED_TOOLCHAIN_INFO;
  const clock = options.clock ?? (() => Date.now());

  const jobs = new Map<string, RebuildJobRecord>();

  function isExpired(job: RebuildJobRecord, now: number): boolean {
    return now >= job.expiresAtEpochMs;
  }

  function appendLog(job: RebuildJobRecord, message: string) {
    if (job.redactedLogs.length < MAX_LOGS_PER_JOB) {
      job.redactedLogs.push(sanitizeLogLine(message));
    }
  }

  function expireStaleJobs(): number {
    const now = clock();
    let expiredCount = 0;
    for (const job of jobs.values()) {
      if (job.state === 'READY' && isExpired(job, now)) {
        job.state = 'EXPIRED';
        job.output = null;
        job.updatedAtEpochMs = now;
        job.workerCleanedUp = true;
        appendLog(job, 'Job artifact expired and was removed from access.');
        expiredCount++;
      }
    }
    return expiredCount;
  }

  function validateSubmission(raw: unknown): RebuildServiceResult<RebuildJobSubmission> {
    const forbiddenKey = containsForbiddenKey(raw);
    if (forbiddenKey) {
      return {
        ok: false,
        code: 'FORBIDDEN_FIELD',
        status: 400,
        message: `Field "${forbiddenKey}" is forbidden in rebuild submissions (no keystores, secrets, or shell commands).`,
      };
    }

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, code: 'INVALID_BODY', status: 400, message: 'Submission body must be an object.' };
    }

    const s = raw as Record<string, unknown>;
    const ownerId = typeof s.ownerId === 'string' ? s.ownerId.trim() : '';
    const projectId = typeof s.projectId === 'string' ? s.projectId.trim() : '';
    const sourceApkSha256 = typeof s.sourceApkSha256 === 'string' ? s.sourceApkSha256.trim().toLowerCase() : '';
    const signingProfileId = typeof s.signingProfileId === 'string' ? s.signingProfileId.trim() : '';

    if (!ownerId || !projectId || !signingProfileId) {
      return {
        ok: false,
        code: 'MISSING_REQUIRED_FIELD',
        status: 400,
        message: 'ownerId, projectId, and signingProfileId are required.',
      };
    }
    if (!SHA256_RE.test(sourceApkSha256)) {
      return {
        ok: false,
        code: 'INVALID_SOURCE_HASH',
        status: 400,
        message: 'sourceApkSha256 must be a valid 64-character hex SHA-256 digest.',
      };
    }
    if (!Array.isArray(s.operations) || s.operations.length === 0) {
      return {
        ok: false,
        code: 'INVALID_OPERATIONS',
        status: 400,
        message: 'At least one allowlisted rebuild operation is required.',
      };
    }
    for (const op of s.operations) {
      if (typeof op !== 'string' || !VALID_OPS.has(op)) {
        return {
          ok: false,
          code: 'UNSUPPORTED_OPERATION',
          status: 400,
          message: `Operation "${String(op)}" is not in the explicit allowlist.`,
        };
      }
    }
    const operations = Array.from(new Set(s.operations as RebuildOperation[]));

    const rawTransforms = Array.isArray(s.transformations) ? s.transformations : [];
    if (rawTransforms.length > maxTransformations) {
      return {
        ok: false,
        code: 'TOO_MANY_TRANSFORMATIONS',
        status: 400,
        message: `Transformation count exceeds limit (${maxTransformations}).`,
      };
    }

    const editOpsRequired = operations.some(
      (op) => op === 'RESOURCE_EDIT' || op === 'MANIFEST_EDIT' || op === 'SMALI_DEX_EDIT',
    );
    if (editOpsRequired && rawTransforms.length === 0) {
      return {
        ok: false,
        code: 'EMPTY_TRANSFORMATIONS',
        status: 400,
        message: 'Edit operations require at least one explicit transformation entry.',
      };
    }

    const transformations: RebuildJobSubmission['transformations'] = [];
    for (const entry of rawTransforms) {
      if (!entry || typeof entry !== 'object') {
        return { ok: false, code: 'INVALID_TRANSFORMATION', status: 400, message: 'Invalid transformation entry.' };
      }
      const e = entry as Record<string, unknown>;
      const op = typeof e.operation === 'string' ? e.operation : '';
      const targetPath = typeof e.targetPath === 'string' ? e.targetPath : '';
      const contentSha256 = typeof e.contentSha256 === 'string' ? e.contentSha256.toLowerCase() : '';
      const byteLength = typeof e.byteLength === 'number' ? e.byteLength : -1;

      if (!VALID_OPS.has(op)) {
        return { ok: false, code: 'UNSUPPORTED_OPERATION', status: 400, message: `Unsupported transform op "${op}".` };
      }
      if (!isSafeRelativeTargetPath(targetPath)) {
        return {
          ok: false,
          code: 'UNSAFE_TARGET_PATH',
          status: 400,
          message: `Unsafe transformation path rejected: "${targetPath.slice(0, 64)}".`,
        };
      }
      if (!SHA256_RE.test(contentSha256)) {
        return { ok: false, code: 'INVALID_TRANSFORM_HASH', status: 400, message: 'Transformation hash must be 64-char hex.' };
      }
      if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > maxTransformationBytes) {
        return {
          ok: false,
          code: 'TRANSFORM_SIZE_LIMIT',
          status: 400,
          message: `Transformation size exceeds limit (${maxTransformationBytes} bytes).`,
        };
      }
      transformations.push({
        operation: op as RebuildOperation,
        targetPath,
        contentSha256,
        byteLength,
      });
    }

    const ttlMs =
      typeof s.ttlMs === 'number' && Number.isSafeInteger(s.ttlMs) && s.ttlMs > 0
        ? Math.min(s.ttlMs, 24 * 60 * 60 * 1000)
        : defaultTtlMs;

    return {
      ok: true,
      data: {
        ownerId,
        projectId,
        sourceApkSha256,
        operations,
        transformations,
        signingProfileId,
        ttlMs,
      },
    };
  }

  function submitJob(raw: unknown): RebuildServiceResult<RebuildJobRecord> {
    expireStaleJobs();
    const validated = validateSubmission(raw);
    if (!validated.ok) return validated;
    const sub = validated.data;

    if (jobs.size >= maxTotalJobs) {
      return {
        ok: false,
        code: 'QUEUE_FULL',
        status: 429,
        message: 'Rebuild queue is at capacity; retry after active jobs finish or expire.',
      };
    }

    let activeForOwner = 0;
    for (const existing of jobs.values()) {
      if (
        existing.ownerId === sub.ownerId &&
        !TERMINAL_JOB_STATES.has(existing.state) &&
        existing.state !== 'READY'
      ) {
        activeForOwner++;
      }
    }
    if (activeForOwner >= maxActivePerOwner) {
      return {
        ok: false,
        code: 'RATE_LIMIT_EXCEEDED',
        status: 429,
        message: `Owner already has ${activeForOwner} active rebuild job(s) (limit: ${maxActivePerOwner}).`,
      };
    }

    const now = clock();
    const job: RebuildJobRecord = {
      jobId: `rbj_${randomUUID()}`,
      ownerId: sub.ownerId,
      projectId: sub.projectId,
      sourceApkSha256: sub.sourceApkSha256,
      operations: sub.operations,
      transformations: sub.transformations,
      signingProfileId: sub.signingProfileId,
      toolchain,
      state: 'QUEUED',
      progressPercent: 0,
      createdAtEpochMs: now,
      updatedAtEpochMs: now,
      expiresAtEpochMs: now + (sub.ttlMs ?? defaultTtlMs),
      redactedLogs: [sanitizeLogLine(`Job queued for project ${sub.projectId}.`)],
      errorCode: null,
      errorMessage: null,
      output: null,
      workerCleanedUp: false,
    };

    jobs.set(job.jobId, job);
    return { ok: true, data: structuredClone(job) };
  }

  function getJob(jobId: string, requesterOwnerId: string): RebuildServiceResult<RebuildJobRecord> {
    expireStaleJobs();
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (job.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Access to another user’s rebuild job is denied.' };
    }
    return { ok: true, data: structuredClone(job) };
  }

  function transitionJob(
    jobId: string,
    nextState: RebuildJobState,
    patch?: {
      progressPercent?: number;
      log?: string;
      errorCode?: string;
      errorMessage?: string;
      output?: RebuildJobOutputInfo;
      workerCleanedUp?: boolean;
    },
  ): RebuildServiceResult<RebuildJobRecord> {
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (!canTransitionJobState(job.state, nextState)) {
      return {
        ok: false,
        code: 'INVALID_STATE_TRANSITION',
        status: 409,
        message: `Cannot transition rebuild job from ${job.state} to ${nextState}.`,
      };
    }

    if (nextState === 'READY' && !patch?.output) {
      return {
        ok: false,
        code: 'MISSING_VERIFIED_OUTPUT',
        status: 400,
        message: 'READY state requires verified output metadata (sha256, size, signer fingerprint).',
      };
    }

    job.state = nextState;
    job.updatedAtEpochMs = clock();
    if (typeof patch?.progressPercent === 'number') {
      job.progressPercent = Math.max(0, Math.min(100, Math.round(patch.progressPercent)));
    }
    if (patch?.log) appendLog(job, patch.log);
    if (nextState === 'FAILED') {
      job.errorCode = patch?.errorCode ?? 'WORKER_FAILED';
      job.errorMessage = sanitizeLogLine(patch?.errorMessage ?? 'Rebuild worker failed.');
      job.workerCleanedUp = patch?.workerCleanedUp ?? true;
    }
    if (nextState === 'READY' && patch?.output) {
      job.output = patch.output;
      job.progressPercent = 100;
      job.workerCleanedUp = true;
    }
    if (nextState === 'EXPIRED') {
      job.output = null;
      job.workerCleanedUp = true;
    }
    return { ok: true, data: structuredClone(job) };
  }

  function cancelJob(jobId: string, requesterOwnerId: string): RebuildServiceResult<RebuildJobRecord> {
    expireStaleJobs();
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (job.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Cannot cancel another user’s rebuild job.' };
    }
    if (!canTransitionJobState(job.state, 'CANCELLED')) {
      return {
        ok: false,
        code: 'CANNOT_CANCEL',
        status: 409,
        message: `Job in state ${job.state} cannot be cancelled.`,
      };
    }
    job.state = 'CANCELLED';
    job.updatedAtEpochMs = clock();
    job.output = null;
    job.workerCleanedUp = true;
    appendLog(job, 'Job cancelled by owner; ephemeral worker workspace cleaned up.');
    return { ok: true, data: structuredClone(job) };
  }

  function getArtifactMetadata(
    jobId: string,
    requesterOwnerId: string,
  ): RebuildServiceResult<RebuildJobOutputInfo> {
    expireStaleJobs();
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (job.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Access to another user’s artifact is denied.' };
    }
    if (job.state === 'EXPIRED' || isExpired(job, clock())) {
      return { ok: false, code: 'ARTIFACT_EXPIRED', status: 410, message: 'Rebuild artifact has expired and is no longer accessible.' };
    }
    if (job.state !== 'READY' || !job.output) {
      return { ok: false, code: 'ARTIFACT_NOT_READY', status: 409, message: `Artifact unavailable in state ${job.state}.` };
    }
    return { ok: true, data: structuredClone(job.output) };
  }

  return {
    submitJob,
    getJob,
    transitionJob,
    cancelJob,
    getArtifactMetadata,
    expireStaleJobs,
    size: () => jobs.size,
  };
}
