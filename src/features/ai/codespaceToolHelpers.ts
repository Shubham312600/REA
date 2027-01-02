/**
 * Pure Batch 7 helpers for Codespaces AI tools:
 *  - Stage argument normalization & strict preflight validation (no silent drops, conflict rejection)
 *  - Working-copy overlay bundling & chunked upload reusing Build Studio's `buildOverlayBundleFromRevisions`
 *  - Downloaded APK byte/magic/content-type validation
 *  - Secret-free persistence of verified downloaded APKs to IndexedDB project build history
 */

import type { WorkingCopyRevision } from '../../core/models';
import {
  buildOverlayBundleFromRevisions,
  type PackedOverlayBundle,
} from '../apkBuild/buildInputManifest';
import {
  REBUILD_PIPELINE_STAGES,
  createInitialBuildStageRecords,
  type BuildArtifactRef,
  type BuildJobRecord,
} from '../apkBuild/buildContracts';
import {
  createBuildPersistenceStore,
  type BuildPersistenceStore,
} from '../apkBuild/buildPersistenceStore';
import {
  uploadApkBytesToCodespace,
  type BridgeDeps,
  type TransferProgress,
} from '../github/codespacesArtifactBridge';
import type { CodespaceAuthTokenProvider } from '../github/codespacesClient';

export const ALLOWLISTED_REBUILD_STAGES = new Set<string>([
  'DECODE_AND_STAGE',
  'APPLY_EDITS',
  'REBUILD_RESOURCES',
  'ASSEMBLE_DEX',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
]);

export const MAX_DOWNLOADED_APK_BYTES = 512 * 1024 * 1024; // 512 MiB
const SAFE_ARTIFACT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const FORBIDDEN_OPTION_KEYS = new Set<string>([
  'shell',
  'command',
  'cmd',
  'exec',
  'args',
  'password',
  'storepassword',
  'keypassword',
  'privatekey',
  'privatekeypem',
  'keystore',
  'keystorebytes',
  'secret',
  'bearertoken',
  'token',
  'apikey',
]);

const KNOWN_STAGE_OPTION_KEYS = new Set<string>([
  'inputArtifactId',
  'overlayArtifactId',
  'overlayManifestSha256',
  'inputApkRelativePath',
  'outputApkRelativePath',
  'stagingDirRelativePath',
  'smaliDirRelativePath',
  'outputDexRelativePath',
  'targetApkRelativePath',
  'signingProfileId',
  'registerOutputArtifact',
  'checkAlignment',
  'alignNative16Kb',
  'edits',
]);

const BOOLEAN_OPTION_KEYS = new Set<string>([
  'registerOutputArtifact',
  'checkAlignment',
  'alignNative16Kb',
]);

export type StageNormalizationResult =
  | {
      ok: true;
      stage: string;
      options: Record<string, unknown>;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Normalizes accepted top-level and nested `options` keys for `codespace_run_rebuild_stage`.
 * Rejects forbidden keys, conflicting duplicate values supplied in both places, invalid
 * artifact IDs / SHA-256 digests / booleans, and missing stage-specific required inputs.
 */
export function normalizeAndValidateStageArgs(
  rawStage: unknown,
  rawArgs: Record<string, unknown>,
): StageNormalizationResult {
  const stage = typeof rawStage === 'string' ? rawStage.trim().toUpperCase() : '';
  if (!stage || !ALLOWLISTED_REBUILD_STAGES.has(stage)) {
    return {
      ok: false,
      code: 'INVALID_STAGE',
      message: `Stage "${stage || '(empty)'}" is not in the allowlisted Codespace rebuild stages.`,
    };
  }

  const nestedOptions = isPlainRecord(rawArgs.options) ? rawArgs.options : {};

  // Reject forbidden shell/secret keys in either top-level args or nested options.
  for (const source of [rawArgs, nestedOptions]) {
    for (const key of Object.keys(source)) {
      if (FORBIDDEN_OPTION_KEYS.has(key.toLowerCase())) {
        return {
          ok: false,
          code: 'FORBIDDEN_ARGUMENT',
          message: `Forbidden stage parameter "${key}" is not allowed.`,
        };
      }
    }
  }

  const merged: Record<string, unknown> = { ...nestedOptions };

  for (const key of KNOWN_STAGE_OPTION_KEYS) {
    const hasTop = Object.prototype.hasOwnProperty.call(rawArgs, key) && rawArgs[key] !== undefined;
    const hasNested =
      Object.prototype.hasOwnProperty.call(nestedOptions, key) && nestedOptions[key] !== undefined;
    if (hasTop && hasNested && !valuesEqual(rawArgs[key], nestedOptions[key])) {
      return {
        ok: false,
        code: 'CONFLICTING_ARGUMENT',
        message: `Conflicting values supplied for "${key}" at both top-level and options.${key}.`,
      };
    }
    if (hasTop && !hasNested) {
      merged[key] = rawArgs[key];
    }
  }

  // Validate artifact IDs
  for (const idKey of ['inputArtifactId', 'overlayArtifactId'] as const) {
    if (merged[idKey] !== undefined && merged[idKey] !== null && merged[idKey] !== '') {
      if (typeof merged[idKey] !== 'string' || !SAFE_ARTIFACT_ID_RE.test(merged[idKey].trim())) {
        return {
          ok: false,
          code: 'INVALID_ARTIFACT_ID',
          message: `${idKey} must be a valid safe artifact identifier.`,
        };
      }
      merged[idKey] = merged[idKey].trim();
    }
  }

  // Validate overlay manifest SHA-256
  if (
    merged.overlayManifestSha256 !== undefined &&
    merged.overlayManifestSha256 !== null &&
    merged.overlayManifestSha256 !== ''
  ) {
    if (
      typeof merged.overlayManifestSha256 !== 'string' ||
      !SHA256_HEX_RE.test(merged.overlayManifestSha256.trim())
    ) {
      return {
        ok: false,
        code: 'INVALID_OVERLAY_DIGEST',
        message: 'overlayManifestSha256 must be a 64-character hex SHA-256 digest.',
      };
    }
    merged.overlayManifestSha256 = merged.overlayManifestSha256.trim().toLowerCase();
  }

  // Validate boolean flags
  for (const boolKey of BOOLEAN_OPTION_KEYS) {
    if (merged[boolKey] !== undefined && typeof merged[boolKey] !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_BOOLEAN_FLAG',
        message: `${boolKey} must be a boolean.`,
      };
    }
  }

  // Validate signingProfileId if provided
  if (merged.signingProfileId !== undefined && merged.signingProfileId !== null && merged.signingProfileId !== '') {
    if (
      typeof merged.signingProfileId !== 'string' ||
      !SAFE_ARTIFACT_ID_RE.test(merged.signingProfileId.trim())
    ) {
      return {
        ok: false,
        code: 'INVALID_SIGNING_PROFILE_ID',
        message: 'signingProfileId contains invalid characters.',
      };
    }
    merged.signingProfileId = merged.signingProfileId.trim();
  }

  // Stage-specific required inputs (fail closed before sending worker requests)
  if (stage === 'DECODE_AND_STAGE') {
    const hasInput =
      (typeof merged.inputArtifactId === 'string' && merged.inputArtifactId.length > 0) ||
      (typeof merged.inputApkRelativePath === 'string' && merged.inputApkRelativePath.trim().length > 0);
    if (!hasInput) {
      return {
        ok: false,
        code: 'MISSING_INPUT_APK',
        message: 'DECODE_AND_STAGE requires inputArtifactId or inputApkRelativePath.',
      };
    }
  } else if (stage === 'APPLY_EDITS') {
    const hasOverlay =
      typeof merged.overlayArtifactId === 'string' && merged.overlayArtifactId.length > 0;
    const hasEdits = Array.isArray(merged.edits) && merged.edits.length > 0;
    if (!hasOverlay && !hasEdits) {
      return {
        ok: false,
        code: 'EMPTY_EDITS',
        message:
          'APPLY_EDITS requires overlayArtifactId or a non-empty edits array. Skip APPLY_EDITS when there are no edits (SKIPPED_NO_EDITS).',
      };
    }
  } else if (stage === 'SIGN_APK') {
    if (typeof merged.signingProfileId !== 'string' || !merged.signingProfileId.trim()) {
      return {
        ok: false,
        code: 'MISSING_SIGNING_PROFILE',
        message: 'SIGN_APK requires signingProfileId.',
      };
    }
  } else if (stage === 'VERIFY_OUTPUT') {
    const hasTarget =
      (typeof merged.targetApkRelativePath === 'string' && merged.targetApkRelativePath.trim().length > 0) ||
      (typeof merged.inputArtifactId === 'string' && merged.inputArtifactId.length > 0);
    if (!hasTarget) {
      return {
        ok: false,
        code: 'MISSING_VERIFY_TARGET',
        message: 'VERIFY_OUTPUT requires targetApkRelativePath or inputArtifactId.',
      };
    }
  }

  return { ok: true, stage, options: merged };
}

export function validateDownloadedApkBytes(
  bytes: Uint8Array,
  contentType?: string,
  options?: { maxBytes?: number },
): { ok: true } | { ok: false; code: string; message: string } {
  const maxBytes = options?.maxBytes ?? MAX_DOWNLOADED_APK_BYTES;
  if (!bytes || bytes.byteLength === 0) {
    return {
      ok: false,
      code: 'EMPTY_APK_ARTIFACT',
      message: 'Downloaded APK artifact is empty (0 bytes).',
    };
  }
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      code: 'APK_TOO_LARGE',
      message: `Downloaded APK exceeds maximum allowed size (${maxBytes} bytes).`,
    };
  }
  const normalizedType = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    normalizedType &&
    (normalizedType.startsWith('text/') ||
      normalizedType === 'application/json' ||
      normalizedType === 'application/xml')
  ) {
    return {
      ok: false,
      code: 'INVALID_CONTENT_TYPE',
      message: `Unexpected APK download content-type "${normalizedType}".`,
    };
  }
  // Standard ZIP/APK local file header magic: PK\x03\x04
  const hasZipMagic =
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;
  if (!hasZipMagic) {
    return {
      ok: false,
      code: 'INVALID_APK_MAGIC',
      message: 'Downloaded artifact does not start with a valid APK/ZIP header (PK\\x03\\x04).',
    };
  }
  return { ok: true };
}

export interface PersistDownloadedApkInput {
  projectId: string;
  sourceApkSha256: string;
  sourcePackageName?: string | null;
  artifactId: string;
  fileName: string;
  outputSha256Hex: string;
  byteSize: number;
  signerCertSha256?: string | null;
  schemesApplied?: string[];
  revisionIds?: string[];
  signingProfileId?: string | null;
  verifiedIndependently?: boolean;
  persistence?: BuildPersistenceStore;
  nowIso?: () => string;
}

export interface PersistDownloadedApkResult {
  persisted: boolean;
  buildHistoryJobId: string | null;
  readyForInstallQueue: boolean;
  quotaExceeded: boolean;
  error?: string;
}

function isQuotaError(err: unknown): boolean {
  if (!err) return false;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    if (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /quota|storage\s+full|not\s+enough\s+space/i.test(msg);
}

/**
 * Records a verified downloaded APK inside the project's secret-free IndexedDB build history.
 * Never claims persistence succeeded on quota/storage failure, and only marks
 * `readyForInstallQueue: true` when verification AND persistence both succeed.
 */
export async function persistVerifiedApkToBuildHistory(
  input: PersistDownloadedApkInput,
): Promise<PersistDownloadedApkResult> {
  const nowIso = (input.nowIso ?? (() => new Date().toISOString()))();
  const cleanProjectId = input.projectId.trim();
  const cleanArtifactId = input.artifactId.trim();
  if (!cleanProjectId || !cleanArtifactId) {
    return {
      persisted: false,
      buildHistoryJobId: null,
      readyForInstallQueue: false,
      quotaExceeded: false,
      error: 'Missing projectId or artifactId for build-history persistence.',
    };
  }

  const verified = Boolean(
    input.verifiedIndependently === true &&
      typeof input.signerCertSha256 === 'string' &&
      SHA256_HEX_RE.test(input.signerCertSha256.trim()) &&
      Array.isArray(input.schemesApplied) &&
      input.schemesApplied.length > 0,
  );
  const jobId = `cs_dl_${cleanArtifactId}`;
  const artifactRef: BuildArtifactRef = {
    relativePath: input.fileName,
    kind: verified ? 'signed_apk' : 'unsigned_apk',
    sha256Hex: input.outputSha256Hex.trim().toLowerCase(),
    byteSize: input.byteSize,
    verified,
  };
  const stages = createInitialBuildStageRecords(jobId, nowIso).map((rec) =>
    REBUILD_PIPELINE_STAGES.includes(rec.clientStage)
      ? {
          ...rec,
          status: verified ? ('succeeded' as const) : ('skipped' as const),
          executionSucceeded: true,
          artifactProduced: rec.clientStage === 'SIGN_APK' || rec.clientStage === 'PACKAGE_APK',
          outputVerified: verified,
          verificationPassed: verified,
          outputDigestSha256: input.outputSha256Hex.trim().toLowerCase(),
          completedAtIso: nowIso,
        }
      : rec,
  );

  const job: BuildJobRecord = {
    jobId,
    projectId: cleanProjectId,
    sourceApkSha256: input.sourceApkSha256.trim().toLowerCase(),
    sourcePackageName: input.sourcePackageName ?? null,
    mode: 'clean',
    targetFormat: 'single_apk',
    revisionIds: [...(input.revisionIds ?? [])],
    signingProfile: input.signerCertSha256
      ? {
          profileId: input.signingProfileId?.trim() || 'remote_worker',
          label: 'Remote Codespace Signing Profile',
          kind: (input.signingProfileId ?? '').toLowerCase().includes('debug')
            ? 'DEBUG_TEST'
            : 'RELEASE',
          certSha256: input.signerCertSha256.trim().toLowerCase(),
          keyCustody: 'UNAVAILABLE',
        }
      : null,
    executionTarget: 'OPTIONAL_HOST_WORKER',
    status: verified ? 'succeeded' : 'skipped',
    currentStage: 'VERIFY_OUTPUT',
    stages,
    artifacts: [artifactRef],
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    cancelledByUser: false,
    verificationReport: verified
      ? {
          allChecksPassed: true,
          installableCandidate: true,
          signingIdentityChanged: false,
          summary: `Verified remote APK artifact ${cleanArtifactId} (${(input.schemesApplied ?? []).join(', ')}).`,
        }
      : {
          allChecksPassed: false,
          installableCandidate: false,
          signingIdentityChanged: false,
          summary: `Downloaded remote APK artifact ${cleanArtifactId} (SHA-256 verified; independent signing metadata not provided at download time).`,
        },
    outputMetadata: {
      outputApkSha256: input.outputSha256Hex.trim().toLowerCase(),
      byteSize: input.byteSize,
      packageName: input.sourcePackageName ?? null,
      versionCode: null,
    },
    failureSummary: null,
  };

  const store = input.persistence ?? createBuildPersistenceStore();
  try {
    await store.saveJob(job);
    return {
      persisted: true,
      buildHistoryJobId: jobId,
      readyForInstallQueue: verified,
      quotaExceeded: false,
    };
  } catch (err) {
    const quota = isQuotaError(err);
    return {
      persisted: false,
      buildHistoryJobId: null,
      readyForInstallQueue: false,
      quotaExceeded: quota,
      error: quota
        ? 'Local storage quota exceeded; APK was NOT persisted to project build history.'
        : err instanceof Error
          ? err.message
          : 'Failed to persist downloaded APK to project build history.',
    };
  }
}

export interface UploadWorkingCopyOverlayInput {
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisions: WorkingCopyRevision[];
  deletedPaths?: string[];
  preservedUnknownPaths?: string[];
  chunkSizeBytes?: number;
  signal?: AbortSignal;
  authToken?: string | null;
  getAuthToken?: CodespaceAuthTokenProvider;
  onProgress?: (progress: TransferProgress) => void;
  bridgeDeps?: BridgeDeps;
  createdAtIso?: string;
}

export type UploadWorkingCopyOverlayResult =
  | {
      ok: true;
      overlayArtifactId: string;
      overlayManifestSha256: string;
      snapshotId: string;
      sourceApkSha256: string;
      byteSize: number;
      entryCount: number;
      revisionIds: string[];
      chunkCount: number;
      sha256Hex: string;
      bundle: PackedOverlayBundle;
    }
  | {
      ok: false;
      code: string;
      message: string;
      status: number;
    };

/**
 * Reuses Build Studio's `buildOverlayBundleFromRevisions` directly so Chat AI, Team AI,
 * and Build Studio emit the exact same `rea.build_input_manifest.v1` overlay archive format.
 */
export async function uploadWorkingCopyOverlayToCodespace(
  input: UploadWorkingCopyOverlayInput,
): Promise<UploadWorkingCopyOverlayResult> {
  const sourceSha = input.sourceApkSha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(sourceSha)) {
    return {
      ok: false,
      code: 'INVALID_SOURCE_HASH',
      message: 'sourceApkSha256 must be a 64-character hex SHA-256 digest.',
      status: 400,
    };
  }

  const deletedPaths = input.deletedPaths ?? [];
  const preservedUnknownPaths = input.preservedUnknownPaths ?? [];
  if (
    input.revisions.length === 0 &&
    deletedPaths.length === 0 &&
    preservedUnknownPaths.length === 0
  ) {
    return {
      ok: false,
      code: 'EMPTY_OVERLAY',
      message: 'No working-copy revisions, deletions, or preserved entries to upload as an overlay.',
      status: 400,
    };
  }

  const packed = await buildOverlayBundleFromRevisions({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    sourceApkSha256: sourceSha,
    revisions: input.revisions,
    deletedPaths,
    preservedUnknownPaths,
    createdAtIso: input.createdAtIso,
  });
  if (!packed.ok) {
    return {
      ok: false,
      code: packed.code,
      message: packed.message,
      status: 400,
    };
  }

  const uploaded = await uploadApkBytesToCodespace(
    {
      projectId: input.projectId,
      fileName: 'overlay.zip',
      bytes: packed.bundle.bytes,
      chunkSizeBytes: input.chunkSizeBytes,
      signal: input.signal,
      authToken: input.authToken,
      getAuthToken: input.getAuthToken,
      onProgress: input.onProgress,
    },
    input.bridgeDeps,
  );
  if (!uploaded.ok) {
    return {
      ok: false,
      code: uploaded.code,
      message: uploaded.message,
      status: uploaded.status,
    };
  }

  return {
    ok: true,
    overlayArtifactId: uploaded.artifact.artifactId,
    overlayManifestSha256: packed.bundle.manifest.manifestDigestSha256,
    snapshotId: packed.bundle.manifest.snapshotId,
    sourceApkSha256: sourceSha,
    byteSize: packed.bundle.byteSize,
    entryCount: packed.bundle.entryCount,
    revisionIds: input.revisions.map((r) => r.revisionId),
    chunkCount: uploaded.chunkCount,
    sha256Hex: uploaded.sha256Hex,
    bundle: packed.bundle,
  };
}
