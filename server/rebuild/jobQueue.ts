import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import {
  FORBIDDEN_SUBMIT_KEYS,
  REBUILD_OPERATIONS,
  TERMINAL_JOB_STATES,
  canTransitionJobState,
  type PinnedToolchainInfo,
  type RebuildJobCheckpoint,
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
const DEFAULT_LEASE_MS = 2 * 60 * 1000; // 2 minute worker lease
const DEFAULT_MAX_RETRIES = 2;
const MAX_LOGS_PER_JOB = 200;
const MAX_CHECKPOINTS_PER_JOB = 32;

const ACTIVE_RUNNING_STATES = new Set<RebuildJobState>([
  'VALIDATING',
  'PREPARING',
  'BUILDING',
  'ALIGNING',
  'SIGNING',
  'VERIFYING',
]);

export interface RebuildQueueOptions {
  maxActiveJobsPerOwner?: number;
  maxTotalJobs?: number;
  maxTransformationsPerJob?: number;
  maxTransformationBytes?: number;
  defaultTtlMs?: number;
  defaultLeaseMs?: number;
  defaultMaxRetries?: number;
  /** Optional JSON file path enabling restart-safe atomic persistence. */
  stateFilePath?: string;
  toolchain?: PinnedToolchainInfo;
  clock?: () => number;
}

/**
 * Safely computes disk usage under `rootDir` without following symlinks.
 */
export function computeConfinedDirectoryBytes(rootDir: string, maxFiles = 50_000): number {
  const resolvedRoot = path.resolve(rootDir);
  if (!existsSync(resolvedRoot)) return 0;
  let total = 0;
  let seenFiles = 0;
  const stack = [resolvedRoot];
  while (stack.length > 0 && seenFiles < maxFiles) {
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = path.join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        stack.push(full);
      } else if (st.isFile()) {
        total += st.size;
        seenFiles += 1;
      }
    }
  }
  return total;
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
  const defaultLeaseMs = options.defaultLeaseMs ?? DEFAULT_LEASE_MS;
  const defaultMaxRetries = Math.max(0, Math.min(options.defaultMaxRetries ?? DEFAULT_MAX_RETRIES, 5));
  const stateFilePath = options.stateFilePath ? path.resolve(options.stateFilePath) : null;
  const toolchain = options.toolchain ?? UNDEPLOYED_TOOLCHAIN_INFO;
  const clock = options.clock ?? (() => Date.now());

  const jobs = new Map<string, RebuildJobRecord>();
  const activeAbortControllers = new Map<string, AbortController>();

  function persistQueueState(): void {
    if (!stateFilePath) return;
    mkdirSync(path.dirname(stateFilePath), { recursive: true });
    const tmpPath = `${stateFilePath}.tmp`;
    const serialized = JSON.stringify(
      {
        schemaVersion: 1,
        savedAtEpochMs: clock(),
        jobs: Array.from(jobs.values()),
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

  function hydrateQueueState(): void {
    if (!stateFilePath || !existsSync(stateFilePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(stateFilePath, 'utf8')) as {
        schemaVersion?: unknown;
        jobs?: unknown;
      };
      if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.jobs)) return;
      for (const raw of parsed.jobs) {
        if (!raw || typeof raw !== 'object') continue;
        const job = raw as RebuildJobRecord;
        if (typeof job.jobId !== 'string' || typeof job.ownerId !== 'string') continue;
        jobs.set(job.jobId, job);
      }
    } catch {
      // Corrupt state file is ignored cleanly rather than crashing startup.
    }
  }

  hydrateQueueState();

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
        job.workerLeaseId = null;
        job.leaseExpiresAtEpochMs = null;
        appendLog(job, 'Job artifact expired and was removed from access.');
        expiredCount++;
      }
    }
    if (expiredCount > 0) persistQueueState();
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

    const rawOverlayArtifactId =
      typeof s.overlayArtifactId === 'string' && s.overlayArtifactId.trim()
        ? s.overlayArtifactId.trim()
        : undefined;
    if (rawOverlayArtifactId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(rawOverlayArtifactId)) {
      return {
        ok: false,
        code: 'INVALID_OVERLAY_ARTIFACT_ID',
        status: 400,
        message: 'overlayArtifactId contains invalid characters.',
      };
    }

    const rawOverlayManifestSha256 =
      typeof s.overlayManifestSha256 === 'string' && s.overlayManifestSha256.trim()
        ? s.overlayManifestSha256.trim().toLowerCase()
        : undefined;
    if (rawOverlayManifestSha256 && !/^[a-f0-9]{64}$/.test(rawOverlayManifestSha256)) {
      return {
        ok: false,
        code: 'INVALID_OVERLAY_DIGEST',
        status: 400,
        message: 'overlayManifestSha256 must be a 64-character lowercase hex SHA-256 digest.',
      };
    }

    const rawEdits = Array.isArray(s.edits)
      ? s.edits.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
      : undefined;
    if (rawEdits && rawEdits.length > maxTransformations) {
      return {
        ok: false,
        code: 'TOO_MANY_EDITS',
        status: 400,
        message: `Edit count exceeds limit (${maxTransformations}).`,
      };
    }

    const allowUnsignedOutput = s.allowUnsignedOutput === true;
    const rawSmaliDir =
      typeof s.smaliDirRelativePath === 'string' && s.smaliDirRelativePath.trim()
        ? s.smaliDirRelativePath.trim()
        : undefined;
    if (rawSmaliDir && !isSafeRelativeTargetPath(rawSmaliDir)) {
      return {
        ok: false,
        code: 'UNSAFE_SMALI_PATH',
        status: 400,
        message: 'smaliDirRelativePath must be a safe relative path without traversal segments.',
      };
    }

    let validatedSplitEntries: Array<Record<string, unknown>> | undefined;
    if (s.splitEntries !== undefined) {
      if (!Array.isArray(s.splitEntries) || s.splitEntries.length === 0 || s.splitEntries.length > 64) {
        return {
          ok: false,
          code: 'INVALID_SPLIT_ENTRIES',
          status: 400,
          message: 'splitEntries must be a non-empty array with at most 64 entries.',
        };
      }
      const seenSplitNames = new Set<string>();
      const validRoles = new Set(['base', 'config_abi', 'config_density', 'config_lang', 'feature']);
      validatedSplitEntries = [];
      for (const rawEntry of s.splitEntries) {
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
          return { ok: false, code: 'INVALID_SPLIT_ENTRY', status: 400, message: 'Each split entry must be an object.' };
        }
        const entry = rawEntry as Record<string, unknown>;
        const fileName = typeof entry.fileName === 'string' ? entry.fileName.trim() : '';
        if (/\.aab$/i.test(fileName)) {
          return {
            ok: false,
            code: 'AAB_DIRECT_INSTALL_UNSUPPORTED',
            status: 400,
            message: `Android App Bundle (${fileName}) is not directly installable; convert to split APKs with bundletool first.`,
          };
        }
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.apk$/i.test(fileName)) {
          return { ok: false, code: 'INVALID_SPLIT_FILENAME', status: 400, message: `Invalid split APK filename: ${fileName.slice(0, 64)}` };
        }
        const lower = fileName.toLowerCase();
        if (seenSplitNames.has(lower)) {
          return { ok: false, code: 'DUPLICATE_SPLIT_FILENAME', status: 400, message: `Duplicate split filename: ${fileName}` };
        }
        seenSplitNames.add(lower);
        const role = typeof entry.role === 'string' ? entry.role.trim() : '';
        if (!validRoles.has(role)) {
          return { ok: false, code: 'INVALID_SPLIT_ROLE', status: 400, message: `Invalid split role "${role}" for ${fileName}.` };
        }
        const packageName = typeof entry.packageName === 'string' ? entry.packageName.trim() : '';
        if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(packageName)) {
          return { ok: false, code: 'INVALID_SPLIT_PACKAGE', status: 400, message: `Invalid packageName for split ${fileName}.` };
        }
        const versionCode = typeof entry.versionCode === 'number' ? entry.versionCode : NaN;
        if (!Number.isSafeInteger(versionCode) || versionCode < 0) {
          return { ok: false, code: 'INVALID_SPLIT_VERSION', status: 400, message: `Invalid versionCode for split ${fileName}.` };
        }
        const byteSize = typeof entry.byteSize === 'number' ? entry.byteSize : NaN;
        if (!Number.isFinite(byteSize) || byteSize <= 0) {
          return { ok: false, code: 'INVALID_SPLIT_SIZE', status: 400, message: `Split ${fileName} requires a positive byteSize.` };
        }
        const sha256Hex = typeof entry.sha256Hex === 'string' ? entry.sha256Hex.trim().toLowerCase() : '';
        if (!SHA256_RE.test(sha256Hex)) {
          return { ok: false, code: 'INVALID_SPLIT_DIGEST', status: 400, message: `Split ${fileName} requires a valid 64-char sha256Hex.` };
        }
        const signerCertSha256 =
          typeof entry.signerCertSha256 === 'string' && entry.signerCertSha256.trim()
            ? entry.signerCertSha256.trim().toLowerCase()
            : null;
        if (signerCertSha256 && !SHA256_RE.test(signerCertSha256)) {
          return { ok: false, code: 'INVALID_SPLIT_SIGNER', status: 400, message: `Split ${fileName} has invalid signerCertSha256.` };
        }
        validatedSplitEntries.push({
          fileName,
          role,
          packageName,
          versionCode,
          sha256Hex,
          byteSize,
          signerCertSha256,
          ...(typeof entry.splitName === 'string' && entry.splitName.trim()
            ? { splitName: entry.splitName.trim().slice(0, 80) }
            : {}),
        });
      }
    }

    const rawExternalBuildId =
      typeof s.externalBuildId === 'string' && s.externalBuildId.trim()
        ? s.externalBuildId.trim()
        : undefined;
    const rawCorrelationId =
      typeof s.correlationId === 'string' && s.correlationId.trim()
        ? s.correlationId.trim()
        : undefined;

    let validatedCallbackUrl: string | undefined;
    if (typeof s.callbackUrl === 'string' && s.callbackUrl.trim()) {
      try {
        const parsedCb = new URL(s.callbackUrl.trim());
        const isLoopback =
          parsedCb.protocol === 'http:' &&
          (parsedCb.hostname === '127.0.0.1' || parsedCb.hostname === 'localhost' || parsedCb.hostname === '::1');
        if (parsedCb.username || parsedCb.password || (parsedCb.protocol !== 'https:' && !isLoopback)) {
          return {
            ok: false,
            code: 'INVALID_CALLBACK_URL',
            status: 400,
            message: 'callbackUrl must use HTTPS (or loopback HTTP) without embedded credentials.',
          };
        }
        validatedCallbackUrl = parsedCb.toString();
      } catch {
        return {
          ok: false,
          code: 'INVALID_CALLBACK_URL',
          status: 400,
          message: 'callbackUrl is not a valid URL.',
        };
      }
    }

    const editOpsRequired = operations.some(
      (op) => op === 'RESOURCE_EDIT' || op === 'MANIFEST_EDIT' || op === 'SMALI_DEX_EDIT',
    );
    const hasEditsInput = rawTransforms.length > 0 || Boolean(rawOverlayArtifactId) || Boolean(rawEdits && rawEdits.length > 0);
    if (editOpsRequired && !hasEditsInput) {
      return {
        ok: false,
        code: 'EMPTY_TRANSFORMATIONS',
        status: 400,
        message: 'Edit operations require at least one explicit transformation entry, overlayArtifactId, or edits array.',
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
    const maxRetries =
      typeof s.maxRetries === 'number' && Number.isSafeInteger(s.maxRetries) && s.maxRetries >= 0
        ? Math.min(s.maxRetries, 5)
        : defaultMaxRetries;

    return {
      ok: true,
      data: {
        ownerId,
        projectId,
        sourceApkSha256,
        operations,
        transformations,
        signingProfileId,
        maxRetries,
        ttlMs,
        externalBuildId: rawExternalBuildId,
        correlationId: rawCorrelationId,
        callbackUrl: validatedCallbackUrl,
        overlayArtifactId: rawOverlayArtifactId,
        ...(rawOverlayManifestSha256 ? { overlayManifestSha256: rawOverlayManifestSha256 } : {}),
        edits: rawEdits,
        allowUnsignedOutput,
        ...(validatedSplitEntries ? { splitEntries: validatedSplitEntries } : {}),
        ...(rawSmaliDir ? { smaliDirRelativePath: rawSmaliDir } : {}),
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
      workerLeaseId: null,
      leaseExpiresAtEpochMs: null,
      heartbeatAtEpochMs: null,
      retryCount: 0,
      maxRetries: sub.maxRetries ?? defaultMaxRetries,
      externalBuildId: sub.externalBuildId ?? null,
      correlationId: sub.correlationId ?? null,
      callbackUrl: sub.callbackUrl ?? null,
      overlayArtifactId: sub.overlayArtifactId ?? null,
      ...(sub.overlayManifestSha256 ? { overlayManifestSha256: sub.overlayManifestSha256 } : {}),
      ...(sub.edits && sub.edits.length > 0 ? { edits: sub.edits } : {}),
      allowUnsignedOutput: sub.allowUnsignedOutput === true,
      ...(sub.splitEntries && sub.splitEntries.length > 0 ? { splitEntries: sub.splitEntries } : {}),
      ...(sub.smaliDirRelativePath ? { smaliDirRelativePath: sub.smaliDirRelativePath } : {}),
      checkpoints: [],
      deadLetterReason: null,
    };

    jobs.set(job.jobId, job);
    persistQueueState();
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
      job.workerLeaseId = null;
      job.leaseExpiresAtEpochMs = null;
      activeAbortControllers.delete(job.jobId);
    }
    if (nextState === 'EXPIRED' || nextState === 'FAILED' || nextState === 'DEAD_LETTER') {
      if (nextState === 'EXPIRED') job.output = null;
      job.workerCleanedUp = patch?.workerCleanedUp ?? true;
      job.workerLeaseId = null;
      job.leaseExpiresAtEpochMs = null;
      activeAbortControllers.delete(job.jobId);
    }
    persistQueueState();
    return { ok: true, data: structuredClone(job) };
  }

  function listJobsByOwner(requesterOwnerId: string): RebuildJobRecord[] {
    expireStaleJobs();
    return Array.from(jobs.values())
      .filter((j) => j.ownerId === requesterOwnerId)
      .sort((a, b) => b.updatedAtEpochMs - a.updatedAtEpochMs)
      .map((j) => structuredClone(j));
  }

  function claimNextJob(
    workerId: string,
    leaseMs = defaultLeaseMs,
  ): RebuildServiceResult<{ job: RebuildJobRecord; signal: AbortSignal }> {
    expireStaleJobs();
    recoverStaleLeases();
    const now = clock();
    const candidate = Array.from(jobs.values())
      .filter((j) => j.state === 'QUEUED')
      .sort((a, b) => a.createdAtEpochMs - b.createdAtEpochMs)[0];
    if (!candidate) {
      return { ok: false, code: 'NO_QUEUED_JOBS', status: 404, message: 'No queued rebuild jobs available.' };
    }
    const effectiveLeaseMs = Math.max(1_000, Math.min(leaseMs, 30 * 60 * 1000));
    candidate.state = 'VALIDATING';
    candidate.workerLeaseId = workerId;
    candidate.heartbeatAtEpochMs = now;
    candidate.leaseExpiresAtEpochMs = now + effectiveLeaseMs;
    candidate.updatedAtEpochMs = now;
    appendLog(candidate, `Lease claimed by worker ${workerId}.`);
    const controller = new AbortController();
    activeAbortControllers.set(candidate.jobId, controller);
    persistQueueState();
    return { ok: true, data: { job: structuredClone(candidate), signal: controller.signal } };
  }

  function heartbeatJob(
    jobId: string,
    workerId: string,
    leaseMs = defaultLeaseMs,
  ): RebuildServiceResult<RebuildJobRecord> {
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (!ACTIVE_RUNNING_STATES.has(job.state)) {
      return { ok: false, code: 'JOB_NOT_ACTIVE', status: 409, message: `Job in state ${job.state} does not hold an active lease.` };
    }
    if (job.workerLeaseId !== workerId) {
      return { ok: false, code: 'LEASE_OWNERSHIP_MISMATCH', status: 409, message: 'Job lease is owned by a different worker.' };
    }
    const now = clock();
    const effectiveLeaseMs = Math.max(1_000, Math.min(leaseMs, 30 * 60 * 1000));
    job.heartbeatAtEpochMs = now;
    job.leaseExpiresAtEpochMs = now + effectiveLeaseMs;
    job.updatedAtEpochMs = now;
    persistQueueState();
    return { ok: true, data: structuredClone(job) };
  }

  function recordCheckpoint(
    jobId: string,
    checkpoint: Omit<RebuildJobCheckpoint, 'completedAtEpochMs'>,
  ): RebuildServiceResult<RebuildJobRecord> {
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (!Array.isArray(job.checkpoints)) job.checkpoints = [];
    if (job.checkpoints.length >= MAX_CHECKPOINTS_PER_JOB) {
      job.checkpoints.shift();
    }
    job.checkpoints.push({
      ...checkpoint,
      detail: sanitizeLogLine(checkpoint.detail),
      completedAtEpochMs: clock(),
    });
    job.updatedAtEpochMs = clock();
    persistQueueState();
    return { ok: true, data: structuredClone(job) };
  }

  function recoverStaleLeases(): { requeued: string[]; deadLettered: string[] } {
    const now = clock();
    const requeued: string[] = [];
    const deadLettered: string[] = [];
    for (const job of jobs.values()) {
      if (!ACTIVE_RUNNING_STATES.has(job.state)) continue;
      const leaseExpired =
        job.leaseExpiresAtEpochMs == null || now >= job.leaseExpiresAtEpochMs;
      if (!leaseExpired) continue;

      const controller = activeAbortControllers.get(job.jobId);
      if (controller) {
        controller.abort(new Error('Worker lease expired.'));
        activeAbortControllers.delete(job.jobId);
      }

      const nextRetry = (job.retryCount ?? 0) + 1;
      const maxRetries = job.maxRetries ?? defaultMaxRetries;
      job.retryCount = nextRetry;
      job.workerLeaseId = null;
      job.leaseExpiresAtEpochMs = null;
      job.updatedAtEpochMs = now;

      if (nextRetry <= maxRetries) {
        job.state = 'QUEUED';
        job.workerCleanedUp = true;
        appendLog(job, `Recovered stale lease; requeued for attempt ${nextRetry}/${maxRetries}.`);
        requeued.push(job.jobId);
      } else {
        job.state = 'DEAD_LETTER';
        job.workerCleanedUp = true;
        job.deadLetterReason = `Exceeded maxRetries (${maxRetries}) after stale worker lease recovery.`;
        job.errorCode = 'MAX_RETRIES_EXCEEDED';
        job.errorMessage = job.deadLetterReason;
        appendLog(job, job.deadLetterReason);
        deadLettered.push(job.jobId);
      }
    }
    if (requeued.length > 0 || deadLettered.length > 0) {
      persistQueueState();
    }
    return { requeued, deadLettered };
  }

  function retryJob(jobId: string, requesterOwnerId: string): RebuildServiceResult<RebuildJobRecord> {
    expireStaleJobs();
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, code: 'NOT_FOUND', status: 404, message: 'Rebuild job not found.' };
    }
    if (job.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Cannot retry another user’s rebuild job.' };
    }
    if (job.state !== 'FAILED' && job.state !== 'DEAD_LETTER') {
      return { ok: false, code: 'CANNOT_RETRY', status: 409, message: `Job in state ${job.state} cannot be retried.` };
    }
    const now = clock();
    job.state = 'QUEUED';
    job.errorCode = null;
    job.errorMessage = null;
    job.deadLetterReason = null;
    job.workerLeaseId = null;
    job.leaseExpiresAtEpochMs = null;
    job.updatedAtEpochMs = now;
    job.workerCleanedUp = true;
    appendLog(job, 'Job manually requeued for retry by owner.');
    persistQueueState();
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
    const controller = activeAbortControllers.get(job.jobId);
    if (controller) {
      controller.abort(new Error('Cancelled by owner.'));
      activeAbortControllers.delete(job.jobId);
    }
    job.state = 'CANCELLED';
    job.updatedAtEpochMs = clock();
    job.output = null;
    job.workerCleanedUp = true;
    job.workerLeaseId = null;
    job.leaseExpiresAtEpochMs = null;
    appendLog(job, 'Job cancelled by owner; ephemeral worker workspace cleaned up.');
    persistQueueState();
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
    listJobsByOwner,
    claimNextJob,
    heartbeatJob,
    recordCheckpoint,
    recoverStaleLeases,
    retryJob,
    transitionJob,
    cancelJob,
    getArtifactMetadata,
    expireStaleJobs,
    isDurable: () => Boolean(stateFilePath),
    size: () => jobs.size,
  };
}
