/**
 * Pure, testable workspace manifest, atomic journal, quarantine, and recovery engine
 * for Master Plan Phase 2 (P0-02 & P0-04).
 *
 * Security invariants:
 * - Original source artifacts are immutable; all derived caches are traceable.
 * - Only canonical relative paths strictly scoped inside `rea_workspace/` are accepted.
 * - Missing/corrupt artifacts are never silently turned into empty projects.
 * - Incomplete journal entries are completed ONLY when final size + SHA-256 are proven.
 */

export const WORKSPACE_SCHEMA_VERSION = 1;

export type ArtifactStagingState = 'COPYING' | 'VERIFYING' | 'READY' | 'FAILED';
export type ArtifactIntegrityState = 'VERIFIED' | 'MISMATCH' | 'NOT_CHECKED';

export interface NativeProjectArtifact {
  projectId: string;
  artifactId: string;
  displayName: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  importedAt: string;
  stagingState: ArtifactStagingState;
  integrity: ArtifactIntegrityState;
  verifiedAt?: string | null;
  sourceContainerType?: 'APK' | 'APKS' | 'XAPK' | 'APKM' | 'UNKNOWN';
  installable?: boolean;
}

export type JournalOperationType =
  | 'STAGE_IMPORT'
  | 'WRITE_ANALYSIS_CACHE'
  | 'WRITE_EXPORT'
  | 'DELETE_PROJECT'
  | 'BUILD_SNAPSHOT_CREATE'
  | 'BUILD_SNAPSHOT_CLEANUP'
  | 'BUILD_STAGE_START'
  | 'BUILD_STAGE_COMPLETE'
  | 'BUILD_STAGE_FAIL';

export type JournalStage =
  | 'STARTED'
  | 'TEMP_WRITTEN'
  | 'TEMP_SYNCED'
  | 'RENAMED'
  | 'VERIFIED'
  | 'MANIFEST_COMMITTED'
  | 'QUARANTINED'
  | 'FAILED';

export interface WorkspaceJournalEntry {
  operationId: string;
  operationType: JournalOperationType;
  projectId: string;
  artifactId?: string;
  tempRelativePath?: string;
  finalRelativePath?: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
  lastStage: JournalStage;
  updatedAt: string;
  errorCode?: string;
  safeMessage?: string;
}

export interface BuildJournalEntryInput {
  operationId: string;
  operationType: Extract<
    JournalOperationType,
    | 'BUILD_SNAPSHOT_CREATE'
    | 'BUILD_SNAPSHOT_CLEANUP'
    | 'BUILD_STAGE_START'
    | 'BUILD_STAGE_COMPLETE'
    | 'BUILD_STAGE_FAIL'
  >;
  projectId: string;
  snapshotId: string;
  stage: JournalStage;
  tempRelativePath?: string;
  finalRelativePath?: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
  errorCode?: string;
  safeMessage?: string;
  updatedAt?: string;
}

export interface QuarantineEntry {
  id: string;
  projectId: string;
  originalRelativePath: string;
  quarantineRelativePath: string;
  reasonCode: CorruptionReasonCode;
  safeMessage: string;
  quarantinedAt: string;
  sizeBytes: number;
}

export interface WorkspaceManifest {
  schemaVersion: number;
  updatedAt: string;
  projects: Record<string, NativeProjectArtifact[]>;
  quarantine: QuarantineEntry[];
}

export type CorruptionReasonCode =
  | 'TRUNCATED_ARCHIVE'
  | 'CENTRAL_DIR_MISMATCH'
  | 'CRC_FAILURE'
  | 'HASH_MISMATCH'
  | 'MISSING_SPLIT'
  | 'DUPLICATE_ZIP_ENTRY'
  | 'INVALID_MANIFEST_OR_ARSC'
  | 'DEX_CHECKSUM_INVALID'
  | 'PARTIAL_WRITE'
  | 'STALE_INDEX'
  | 'MISSING_ARTIFACT'
  | 'INVALID_WORKSPACE_SCHEMA'
  | 'PATH_TRAVERSAL_REJECTED'
  | 'STORAGE_EXHAUSTED'
  | 'STAGE_CANCELLED';

export interface CorruptionDiagnosis {
  code: CorruptionReasonCode;
  safeMessage: string;
  affectedArtifactId?: string;
  recoveryAction:
    | 'REIMPORT_SOURCE'
    | 'REBUILD_DERIVED_INDEX'
    | 'INSPECT_QUARANTINE'
    | 'FREE_STORAGE_AND_RETRY'
    | 'NONE';
}

export interface JournalFileProbeResult {
  exists: boolean;
  sizeBytes: number;
  sha256?: string;
}

export interface JournalRecoveryAction {
  operationId: string;
  projectId: string;
  decision: 'COMPLETE' | 'QUARANTINE_TEMP' | 'MARK_FAILED' | 'ALREADY_DURABLE';
  targetRelativePath?: string;
  reasonCode?: CorruptionReasonCode;
  safeMessage: string;
}

const SAFE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export function isValidWorkspaceId(id: string): boolean {
  return typeof id === 'string' && SAFE_ID_REGEX.test(id) && !id.includes('..');
}

export function sanitizeArtifactDisplayName(raw: string): string {
  const cleaned = raw
    .replace(/[/\\]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.{2,}/g, '.')
    .trim();
  const safe = cleaned.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96);
  if (!safe || safe === '.' || safe === '..') return 'artifact.bin';
  return safe;
}

export function validateWorkspaceRelativePath(
  relativePath: string,
  requiredProjectId?: string,
): { ok: true; normalized: string } | { ok: false; code: CorruptionReasonCode; message: string } {
  if (typeof relativePath !== 'string' || relativePath.trim().length === 0) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Workspace path cannot be empty.',
    };
  }
  if (relativePath.length > 256) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Workspace path exceeds 256 character safety limit.',
    };
  }
  if (relativePath.startsWith('/') || relativePath.startsWith('\\') || relativePath.includes('\\')) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Absolute paths and backslashes are rejected.',
    };
  }
  if (/^[A-Za-z]:/.test(relativePath)) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Drive-prefixed paths are rejected.',
    };
  }
  for (let i = 0; i < relativePath.length; i++) {
    if (relativePath.charCodeAt(i) < 0x20 || relativePath.charCodeAt(i) === 0x7f) {
      return {
        ok: false,
        code: 'PATH_TRAVERSAL_REJECTED',
        message: 'Control characters are not permitted in workspace paths.',
      };
    }
  }
  const segments = relativePath.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.length > 16 || segments.some((s) => s === '.' || s === '..')) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Relative traversal segments are rejected.',
    };
  }

  const normalized = segments.join('/');
  if (requiredProjectId) {
    if (!isValidWorkspaceId(requiredProjectId)) {
      return {
        ok: false,
        code: 'PATH_TRAVERSAL_REJECTED',
        message: 'Invalid project identifier.',
      };
    }
    const expectedPrefix = `projects/${requiredProjectId}/`;
    if (!normalized.startsWith(expectedPrefix)) {
      return {
        ok: false,
        code: 'PATH_TRAVERSAL_REJECTED',
        message: 'Artifact path escapes its owning project workspace boundary.',
      };
    }
  }

  return { ok: true, normalized };
}

export function buildProjectArtifactRelativePath(
  projectId: string,
  artifactId: string,
  displayName: string,
): string {
  if (!isValidWorkspaceId(projectId)) {
    throw new Error('Invalid projectId for workspace artifact path.');
  }
  if (!isValidWorkspaceId(artifactId)) {
    throw new Error('Invalid artifactId for workspace artifact path.');
  }
  const safeFile = sanitizeArtifactDisplayName(displayName);
  return `projects/${projectId}/artifacts/${artifactId}_${safeFile}`;
}

export function createEmptyWorkspaceManifest(nowIso = new Date().toISOString()): WorkspaceManifest {
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    updatedAt: nowIso,
    projects: {},
    quarantine: [],
  };
}

export function validateWorkspaceManifestSchema(raw: unknown): {
  ok: true;
  manifest: WorkspaceManifest;
} | {
  ok: false;
  diagnosis: CorruptionDiagnosis;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      diagnosis: buildCorruptionDiagnosis(
        'INVALID_WORKSPACE_SCHEMA',
        'Workspace manifest is not a valid JSON object.',
      ),
    };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== WORKSPACE_SCHEMA_VERSION) {
    return {
      ok: false,
      diagnosis: buildCorruptionDiagnosis(
        'INVALID_WORKSPACE_SCHEMA',
        `Unsupported workspace schema version (${String(obj.schemaVersion ?? 'missing')}).`,
      ),
    };
  }
  if (!obj.projects || typeof obj.projects !== 'object' || Array.isArray(obj.projects)) {
    return {
      ok: false,
      diagnosis: buildCorruptionDiagnosis(
        'INVALID_WORKSPACE_SCHEMA',
        'Workspace manifest projects index is missing or malformed.',
      ),
    };
  }
  const quarantine = Array.isArray(obj.quarantine) ? (obj.quarantine as QuarantineEntry[]) : [];
  return {
    ok: true,
    manifest: {
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date(0).toISOString(),
      projects: obj.projects as Record<string, NativeProjectArtifact[]>,
      quarantine,
    },
  };
}

export function buildCorruptionDiagnosis(
  code: CorruptionReasonCode,
  safeMessage: string,
  affectedArtifactId?: string,
): CorruptionDiagnosis {
  switch (code) {
    case 'STALE_INDEX':
      return {
        code,
        safeMessage,
        affectedArtifactId,
        recoveryAction: 'REBUILD_DERIVED_INDEX',
      };
    case 'STORAGE_EXHAUSTED':
      return {
        code,
        safeMessage,
        affectedArtifactId,
        recoveryAction: 'FREE_STORAGE_AND_RETRY',
      };
    case 'HASH_MISMATCH':
    case 'PARTIAL_WRITE':
    case 'CRC_FAILURE':
      return {
        code,
        safeMessage,
        affectedArtifactId,
        recoveryAction: 'INSPECT_QUARANTINE',
      };
    case 'MISSING_ARTIFACT':
    case 'TRUNCATED_ARCHIVE':
    case 'CENTRAL_DIR_MISMATCH':
    case 'MISSING_SPLIT':
    case 'DUPLICATE_ZIP_ENTRY':
    case 'INVALID_MANIFEST_OR_ARSC':
    case 'DEX_CHECKSUM_INVALID':
    case 'INVALID_WORKSPACE_SCHEMA':
      return {
        code,
        safeMessage,
        affectedArtifactId,
        recoveryAction: 'REIMPORT_SOURCE',
      };
    case 'STAGE_CANCELLED':
    case 'PATH_TRAVERSAL_REJECTED':
    default:
      return {
        code,
        safeMessage,
        affectedArtifactId,
        recoveryAction: 'NONE',
      };
  }
}

export function recordArtifactInManifest(
  manifest: WorkspaceManifest,
  artifact: NativeProjectArtifact,
  nowIso = new Date().toISOString(),
): WorkspaceManifest {
  const pathCheck = validateWorkspaceRelativePath(artifact.relativePath, artifact.projectId);
  if (!pathCheck.ok) {
    throw new Error(pathCheck.message);
  }
  const existing = manifest.projects[artifact.projectId] ?? [];
  const nextList = [
    ...existing.filter((item) => item.artifactId !== artifact.artifactId),
    {
      ...artifact,
      relativePath: pathCheck.normalized,
    },
  ];
  return {
    ...manifest,
    updatedAt: nowIso,
    projects: {
      ...manifest.projects,
      [artifact.projectId]: nextList,
    },
  };
}

/**
 * Evaluates unfinished journal operations at startup.
 * Strict rule: an operation is marked COMPLETE only when the final artifact
 * exists AND both size and SHA-256 match the expected durable values.
 */
export function planJournalRecovery(
  entries: readonly WorkspaceJournalEntry[],
  probeFile: (relativePath: string) => JournalFileProbeResult,
): JournalRecoveryAction[] {
  const actions: JournalRecoveryAction[] = [];

  for (const entry of entries) {
    if (entry.lastStage === 'MANIFEST_COMMITTED') {
      actions.push({
        operationId: entry.operationId,
        projectId: entry.projectId,
        decision: 'ALREADY_DURABLE',
        targetRelativePath: entry.finalRelativePath,
        safeMessage: 'Operation already committed to manifest.',
      });
      continue;
    }

    if (entry.lastStage === 'QUARANTINED' || entry.lastStage === 'FAILED') {
      actions.push({
        operationId: entry.operationId,
        projectId: entry.projectId,
        decision: 'MARK_FAILED',
        targetRelativePath: entry.tempRelativePath,
        reasonCode: 'PARTIAL_WRITE',
        safeMessage: entry.safeMessage ?? 'Operation previously failed and cannot be resumed.',
      });
      continue;
    }

    // Check if the final file was already atomically renamed and matches expected hash + size
    if (entry.finalRelativePath && entry.expectedSha256 && typeof entry.expectedSizeBytes === 'number') {
      const pathCheck = validateWorkspaceRelativePath(entry.finalRelativePath, entry.projectId);
      if (pathCheck.ok) {
        const finalProbe = probeFile(pathCheck.normalized);
        if (
          finalProbe.exists &&
          finalProbe.sizeBytes === entry.expectedSizeBytes &&
          finalProbe.sha256 &&
          finalProbe.sha256.toLowerCase() === entry.expectedSha256.toLowerCase()
        ) {
          actions.push({
            operationId: entry.operationId,
            projectId: entry.projectId,
            decision: 'COMPLETE',
            targetRelativePath: pathCheck.normalized,
            safeMessage: 'Final artifact verified by size and SHA-256; safe to finalize manifest.',
          });
          continue;
        }
        if (finalProbe.exists && finalProbe.sha256 && finalProbe.sha256.toLowerCase() !== entry.expectedSha256.toLowerCase()) {
          actions.push({
            operationId: entry.operationId,
            projectId: entry.projectId,
            decision: 'QUARANTINE_TEMP',
            targetRelativePath: pathCheck.normalized,
            reasonCode: 'HASH_MISMATCH',
            safeMessage: 'Final artifact SHA-256 does not match journal expectation; quarantined for safety.',
          });
          continue;
        }
      }
    }

    // Incomplete write: quarantine temp data if present, otherwise mark failed
    if (entry.tempRelativePath) {
      const tempProbe = probeFile(entry.tempRelativePath);
      if (tempProbe.exists) {
        actions.push({
          operationId: entry.operationId,
          projectId: entry.projectId,
          decision: 'QUARANTINE_TEMP',
          targetRelativePath: entry.tempRelativePath,
          reasonCode: 'PARTIAL_WRITE',
          safeMessage: 'Incomplete temporary artifact detected after interruption; moved to quarantine.',
        });
        continue;
      }
    }

    actions.push({
      operationId: entry.operationId,
      projectId: entry.projectId,
      decision: 'MARK_FAILED',
      reasonCode: 'MISSING_ARTIFACT',
      safeMessage: 'Interrupted operation has no verified final artifact; re-import source required.',
    });
  }

  return actions;
}

/**
 * Classifies container format support truthfully. Only validated single APKs
 * (or validated split sets once split staging completes) are installable.
 */
export function classifyPackageFormat(fileName: string): {
  format: 'APK' | 'APKS' | 'XAPK' | 'APKM' | 'UNKNOWN';
  requiresSplitExtraction: boolean;
  directlyInstallable: boolean;
  note: string;
} {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.apk')) {
    return {
      format: 'APK',
      requiresSplitExtraction: false,
      directlyInstallable: true,
      note: 'Single APK archive. Still requires hash and structure validation before installation.',
    };
  }
  if (lower.endsWith('.apks')) {
    return {
      format: 'APKS',
      requiresSplitExtraction: true,
      directlyInstallable: false,
      note: 'Split APK archive (.apks). Must extract and validate all base/split APKs before install.',
    };
  }
  if (lower.endsWith('.xapk')) {
    return {
      format: 'XAPK',
      requiresSplitExtraction: true,
      directlyInstallable: false,
      note: 'XAPK container. Must extract and validate split APKs before install; OBB handling is separate.',
    };
  }
  if (lower.endsWith('.apkm')) {
    return {
      format: 'APKM',
      requiresSplitExtraction: true,
      directlyInstallable: false,
      note: 'APKM split bundle. Requires container extraction and validation before install.',
    };
  }
  return {
    format: 'UNKNOWN',
    requiresSplitExtraction: false,
    directlyInstallable: false,
    note: 'Unrecognized container extension. Cannot be marked installable.',
  };
}

/**
 * Creates a validated workspace journal entry for build snapshot or stage lifecycle events.
 * Strictly validates project/snapshot identifiers and rejects paths escaping the workspace.
 */
export function createBuildStageJournalEntry(
  input: BuildJournalEntryInput,
): WorkspaceJournalEntry {
  if (!isValidWorkspaceId(input.projectId)) {
    throw new Error('Invalid projectId for build journal entry.');
  }
  if (!isValidWorkspaceId(input.snapshotId)) {
    throw new Error('Invalid snapshotId for build journal entry.');
  }
  if (!isValidWorkspaceId(input.operationId)) {
    throw new Error('Invalid operationId for build journal entry.');
  }

  let tempRelativePath: string | undefined;
  if (input.tempRelativePath) {
    const check = validateWorkspaceRelativePath(input.tempRelativePath, input.projectId);
    if (!check.ok) {
      throw new Error(`Invalid build journal tempRelativePath: ${check.message}`);
    }
    tempRelativePath = check.normalized;
  }

  let finalRelativePath: string | undefined;
  if (input.finalRelativePath) {
    const check = validateWorkspaceRelativePath(input.finalRelativePath, input.projectId);
    if (!check.ok) {
      throw new Error(`Invalid build journal finalRelativePath: ${check.message}`);
    }
    finalRelativePath = check.normalized;
  }

  return {
    operationId: input.operationId,
    operationType: input.operationType,
    projectId: input.projectId,
    artifactId: input.snapshotId,
    tempRelativePath,
    finalRelativePath,
    expectedSha256: input.expectedSha256,
    expectedSizeBytes: input.expectedSizeBytes,
    lastStage: input.stage,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    errorCode: input.errorCode,
    safeMessage: input.safeMessage,
  };
}

/**
 * Computes a safe, deterministic quarantine path for a corrupted build intermediate
 * strictly inside `projects/<projectId>/quarantine/`. Never targets source artifacts.
 */
export function buildCheckpointQuarantinePath(
  projectId: string,
  snapshotId: string,
  fileName: string,
): string {
  if (!isValidWorkspaceId(projectId)) {
    throw new Error('Invalid projectId for build quarantine path.');
  }
  if (!isValidWorkspaceId(snapshotId)) {
    throw new Error('Invalid snapshotId for build quarantine path.');
  }
  const safeName = sanitizeArtifactDisplayName(fileName);
  return `projects/${projectId}/quarantine/${snapshotId}_${safeName}`;
}

/**
 * Creates a validated QuarantineEntry for an interrupted or corrupted build intermediate.
 */
export function createBuildQuarantineEntry(input: {
  id: string;
  projectId: string;
  snapshotId: string;
  originalRelativePath: string;
  reasonCode: CorruptionReasonCode;
  safeMessage: string;
  sizeBytes: number;
  quarantinedAt?: string;
}): QuarantineEntry {
  const originalCheck = validateWorkspaceRelativePath(input.originalRelativePath, input.projectId);
  if (!originalCheck.ok) {
    throw new Error(`Invalid build artifact path for quarantine: ${originalCheck.message}`);
  }
  if (originalCheck.normalized.startsWith(`projects/${input.projectId}/artifacts/`)) {
    throw new Error('Refusing to quarantine immutable original project source artifacts.');
  }
  const baseName = originalCheck.normalized.split('/').pop() ?? 'intermediate.bin';
  const quarantineRelativePath = buildCheckpointQuarantinePath(
    input.projectId,
    input.snapshotId,
    baseName,
  );

  return {
    id: input.id,
    projectId: input.projectId,
    originalRelativePath: originalCheck.normalized,
    quarantineRelativePath,
    reasonCode: input.reasonCode,
    safeMessage: input.safeMessage,
    quarantinedAt: input.quarantinedAt ?? new Date().toISOString(),
    sizeBytes: Math.max(0, input.sizeBytes),
  };
}

