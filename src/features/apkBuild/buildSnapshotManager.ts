/**
 * Immutable isolated build snapshot manager.
 * Guarantees original APK source artifacts under `projects/<id>/artifacts/` are never modified.
 */

import type { WorkingCopyRevision } from '../../core/models';
import {
  createBuildStageJournalEntry,
  isValidWorkspaceId,
  validateWorkspaceRelativePath,
  type WorkspaceJournalEntry,
} from '../workspace/workspaceJournal';
import { sha256HexText, type BuildJobMode, type BuildTargetFormat } from './buildContracts';

export type SnapshotResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code:
        | 'INVALID_ID'
        | 'PATH_TRAVERSAL_REJECTED'
        | 'PROJECT_MISMATCH'
        | 'IMMUTABLE_SOURCE_VIOLATION';
      message: string;
    };

export interface BuildSnapshotLayout {
  rootRelativePath: string;
  stagingRelativePath: string;
  outputRelativePath: string;
  checkpointsRelativePath: string;
  reportsRelativePath: string;
  tempRelativePath: string;
}

export interface BuildSnapshotOverlayEntry {
  revisionId: string;
  artifactPath: string;
  stagingRelativePath: string;
  workingRevisionNumber: number;
  contentSha256: string;
  byteSize: number;
}

export type BuildSnapshotState = 'PREPARED' | 'IN_USE' | 'COMPLETED' | 'FAILED';

export interface ImmutableBuildSnapshot {
  snapshotId: string;
  projectId: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  sourceRelativePath: string;
  layout: BuildSnapshotLayout;
  overlays: BuildSnapshotOverlayEntry[];
  estimatedOverlayBytes: number;
  snapshotDigestSha256: string;
  createdAtIso: string;
  state: BuildSnapshotState;
}

export function buildSnapshotLayout(
  projectId: string,
  snapshotId: string,
): SnapshotResult<BuildSnapshotLayout> {
  if (!isValidWorkspaceId(projectId)) {
    return { ok: false, code: 'INVALID_ID', message: 'Invalid projectId for snapshot layout.' };
  }
  if (!isValidWorkspaceId(snapshotId)) {
    return { ok: false, code: 'INVALID_ID', message: 'Invalid snapshotId for snapshot layout.' };
  }
  const root = `projects/${projectId}/builds/${snapshotId}`;
  return {
    ok: true,
    data: {
      rootRelativePath: root,
      stagingRelativePath: `${root}/staging`,
      outputRelativePath: `${root}/out`,
      checkpointsRelativePath: `${root}/checkpoints`,
      reportsRelativePath: `${root}/reports`,
      tempRelativePath: `${root}/tmp`,
    },
  };
}

export function validateBuildStagingEntryPath(
  projectId: string,
  snapshotId: string,
  entryPath: string,
  options?: { isSymlink?: boolean },
): SnapshotResult<string> {
  if (options?.isSymlink) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Symlink entries are rejected inside build staging directories.',
    };
  }
  const layoutRes = buildSnapshotLayout(projectId, snapshotId);
  if (!layoutRes.ok) return layoutRes;

  const trimmed = entryPath.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.includes('\\')) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Entry path must be a safe forward-slash relative path.',
    };
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Drive-prefixed entry paths are rejected.',
    };
  }
  if (trimmed.startsWith(`projects/${projectId}/artifacts/`)) {
    return {
      ok: false,
      code: 'IMMUTABLE_SOURCE_VIOLATION',
      message: 'Refusing to write inside immutable project artifacts directory.',
    };
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return {
        ok: false,
        code: 'PATH_TRAVERSAL_REJECTED',
        message: 'Control characters are forbidden in staging paths.',
      };
    }
  }
  const segments = trimmed.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Relative traversal segments are rejected.',
    };
  }

  const fullPath = `${layoutRes.data.stagingRelativePath}/${segments.join('/')}`;
  const check = validateWorkspaceRelativePath(fullPath, projectId);
  if (!check.ok) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: check.message,
    };
  }
  return { ok: true, data: check.normalized };
}

export async function createImmutableBuildSnapshot(input: {
  snapshotId: string;
  projectId: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  sourceRelativePath: string;
  revisions: readonly WorkingCopyRevision[];
  nowIso?: string;
}): Promise<SnapshotResult<ImmutableBuildSnapshot>> {
  const layoutRes = buildSnapshotLayout(input.projectId, input.snapshotId);
  if (!layoutRes.ok) return layoutRes;

  const sourceCheck = validateWorkspaceRelativePath(input.sourceRelativePath, input.projectId);
  if (!sourceCheck.ok) {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', message: sourceCheck.message };
  }
  if (!sourceCheck.normalized.startsWith(`projects/${input.projectId}/artifacts/`)) {
    return {
      ok: false,
      code: 'IMMUTABLE_SOURCE_VIOLATION',
      message: 'Snapshot sourceRelativePath must reside inside projects/<id>/artifacts/.',
    };
  }

  const latestByPath = new Map<string, WorkingCopyRevision>();
  for (const rev of input.revisions) {
    if (rev.projectId !== input.projectId) {
      return {
        ok: false,
        code: 'PROJECT_MISMATCH',
        message: `Revision ${rev.revisionId} belongs to project ${rev.projectId}, not ${input.projectId}.`,
      };
    }
    const prev = latestByPath.get(rev.artifactPath);
    if (
      !prev ||
      rev.workingRevisionNumber > prev.workingRevisionNumber ||
      (rev.workingRevisionNumber === prev.workingRevisionNumber &&
        rev.timestampEpochMs >= prev.timestampEpochMs)
    ) {
      latestByPath.set(rev.artifactPath, rev);
    }
  }

  const overlays: BuildSnapshotOverlayEntry[] = [];
  const sortedEntries = [...latestByPath.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [, rev] of sortedEntries) {
    const staged = validateBuildStagingEntryPath(
      input.projectId,
      input.snapshotId,
      rev.artifactPath,
    );
    if (!staged.ok) return staged;
    overlays.push({
      revisionId: rev.revisionId,
      artifactPath: rev.artifactPath,
      stagingRelativePath: staged.data,
      workingRevisionNumber: rev.workingRevisionNumber,
      contentSha256: rev.contentSha256.toLowerCase(),
      byteSize: Math.max(0, rev.byteSize),
    });
  }

  const estimatedOverlayBytes = overlays.reduce((sum, o) => sum + o.byteSize, 0);
  const canonicalPayload = JSON.stringify({
    snapshotId: input.snapshotId,
    projectId: input.projectId,
    mode: input.mode,
    targetFormat: input.targetFormat,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    sourceRelativePath: sourceCheck.normalized,
    overlays: overlays.map((o) => ({
      path: o.artifactPath,
      rev: o.workingRevisionNumber,
      sha256: o.contentSha256,
      bytes: o.byteSize,
    })),
  });
  const snapshotDigestSha256 = await sha256HexText(canonicalPayload);

  return {
    ok: true,
    data: {
      snapshotId: input.snapshotId,
      projectId: input.projectId,
      mode: input.mode,
      targetFormat: input.targetFormat,
      sourceApkSha256: input.sourceApkSha256.toLowerCase(),
      sourceRelativePath: sourceCheck.normalized,
      layout: layoutRes.data,
      overlays,
      estimatedOverlayBytes,
      snapshotDigestSha256,
      createdAtIso: input.nowIso ?? new Date().toISOString(),
      state: 'PREPARED',
    },
  };
}

export interface SnapshotIntegrityReport {
  ok: boolean;
  sourceUnchanged: boolean;
  digestMatched: boolean;
  mismatchedOverlayPaths: string[];
  missingOverlayPaths: string[];
}

export async function verifySnapshotIntegrity(
  snapshot: ImmutableBuildSnapshot,
  observedSourceSha256: string,
  observedOverlayHashes: Record<string, string | undefined>,
): Promise<SnapshotIntegrityReport> {
  const sourceUnchanged =
    observedSourceSha256.trim().toLowerCase() === snapshot.sourceApkSha256.toLowerCase();
  const mismatchedOverlayPaths: string[] = [];
  const missingOverlayPaths: string[] = [];

  for (const overlay of snapshot.overlays) {
    const actual = observedOverlayHashes[overlay.stagingRelativePath];
    if (!actual) {
      missingOverlayPaths.push(overlay.stagingRelativePath);
    } else if (actual.trim().toLowerCase() !== overlay.contentSha256.toLowerCase()) {
      mismatchedOverlayPaths.push(overlay.stagingRelativePath);
    }
  }

  const canonicalPayload = JSON.stringify({
    snapshotId: snapshot.snapshotId,
    projectId: snapshot.projectId,
    mode: snapshot.mode,
    targetFormat: snapshot.targetFormat,
    sourceApkSha256: snapshot.sourceApkSha256.toLowerCase(),
    sourceRelativePath: snapshot.sourceRelativePath,
    overlays: snapshot.overlays.map((o) => ({
      path: o.artifactPath,
      rev: o.workingRevisionNumber,
      sha256: o.contentSha256,
      bytes: o.byteSize,
    })),
  });
  const recomputedDigest = await sha256HexText(canonicalPayload);
  const digestMatched = recomputedDigest === snapshot.snapshotDigestSha256;

  return {
    ok:
      sourceUnchanged &&
      digestMatched &&
      mismatchedOverlayPaths.length === 0 &&
      missingOverlayPaths.length === 0,
    sourceUnchanged,
    digestMatched,
    mismatchedOverlayPaths,
    missingOverlayPaths,
  };
}

export function planSnapshotCleanup(
  snapshots: readonly ImmutableBuildSnapshot[],
  options: { projectId: string; keepLatestCount: number },
): {
  keepSnapshotIds: string[];
  deleteSnapshotIds: string[];
  deleteRelativePaths: string[];
} {
  const scoped = snapshots
    .filter((s) => s.projectId === options.projectId)
    .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));

  const keepSet = new Set<string>();
  const completed: ImmutableBuildSnapshot[] = [];
  for (const snap of scoped) {
    if (snap.state === 'IN_USE' || snap.state === 'PREPARED') {
      keepSet.add(snap.snapshotId);
    } else {
      completed.push(snap);
    }
  }
  const keepCount = Math.max(0, options.keepLatestCount);
  for (const snap of completed.slice(0, keepCount)) {
    keepSet.add(snap.snapshotId);
  }

  const deleteSnapshotIds: string[] = [];
  const deleteRelativePaths: string[] = [];
  for (const snap of scoped) {
    if (!keepSet.has(snap.snapshotId)) {
      deleteSnapshotIds.push(snap.snapshotId);
      deleteRelativePaths.push(snap.layout.rootRelativePath);
    }
  }

  return {
    keepSnapshotIds: [...keepSet],
    deleteSnapshotIds,
    deleteRelativePaths,
  };
}

export function createSnapshotJournalEntry(
  snapshot: ImmutableBuildSnapshot,
  stage: WorkspaceJournalEntry['lastStage'],
  updatedAt = new Date().toISOString(),
): WorkspaceJournalEntry {
  return createBuildStageJournalEntry({
    operationId: `snap_${snapshot.snapshotId}`,
    operationType: 'BUILD_SNAPSHOT_CREATE',
    projectId: snapshot.projectId,
    snapshotId: snapshot.snapshotId,
    stage,
    finalRelativePath: snapshot.layout.rootRelativePath,
    expectedSha256: snapshot.snapshotDigestSha256,
    expectedSizeBytes: snapshot.estimatedOverlayBytes,
    updatedAt,
  });
}
