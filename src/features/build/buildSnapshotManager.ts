/**
 * Isolated workspace & immutable build snapshot materialization helpers.
 */

import type { WorkingCopyRevision } from '../../core/models';
import { sha256HexString } from '../../core/security';
import {
  createBuildStageJournalEntry,
  isValidWorkspaceId,
  validateWorkspaceRelativePath,
  type JournalStage,
  type WorkspaceJournalEntry,
} from '../workspace/workspaceJournal';
import type { BuildJobMode, BuildTargetFormat } from './buildContracts';

export interface BuildSnapshotLayout {
  rootRelativePath: string;
  stagingRelativePath: string;
  outputRelativePath: string;
  checkpointsRelativePath: string;
  reportsRelativePath: string;
  tempRelativePath: string;
}

export interface SnapshotOverlayRecord {
  revisionId: string;
  artifactPath: string;
  stagingRelativePath: string;
  contentSha256: string;
  byteSize: number;
  workingRevisionNumber: number;
}

export interface ImmutableBuildSnapshot {
  snapshotId: string;
  projectId: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  sourceRelativePath: string;
  layout: BuildSnapshotLayout;
  overlays: SnapshotOverlayRecord[];
  estimatedOverlayBytes: number;
  snapshotDigestSha256: string;
  createdAtIso: string;
  state: 'READY' | 'IN_USE' | 'COMPLETED' | 'FAILED';
}

export function buildSnapshotLayout(
  projectId: string,
  snapshotId: string,
): { ok: true; data: BuildSnapshotLayout } | { ok: false; code: string; message: string } {
  if (!isValidWorkspaceId(projectId)) {
    return { ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid project identifier.' };
  }
  if (!isValidWorkspaceId(snapshotId)) {
    return { ok: false, code: 'INVALID_SNAPSHOT_ID', message: 'Invalid snapshot identifier.' };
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
): { ok: true; data: string } | { ok: false; code: string; message: string } {
  if (options?.isSymlink) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Symlink entries are rejected inside build snapshots.',
    };
  }
  const layout = buildSnapshotLayout(projectId, snapshotId);
  if (!layout.ok) return layout;

  if (!entryPath || typeof entryPath !== 'string') {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', message: 'Entry path cannot be empty.' };
  }
  if (
    entryPath.startsWith('/') ||
    entryPath.startsWith('\\') ||
    entryPath.includes('\\') ||
    /^[A-Za-z]:/.test(entryPath)
  ) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Absolute paths, backslashes, and drive prefixes are rejected inside build snapshots.',
    };
  }
  if (entryPath.startsWith(`projects/${projectId}/artifacts/`)) {
    return {
      ok: false,
      code: 'IMMUTABLE_SOURCE_VIOLATION',
      message: 'Cannot write staging overlay into immutable original artifacts directory.',
    };
  }
  const candidate = `${layout.data.stagingRelativePath}/${entryPath}`;
  const checked = validateWorkspaceRelativePath(candidate, projectId);
  if (!checked.ok) {
    return { ok: false, code: checked.code, message: checked.message };
  }
  if (!checked.normalized.startsWith(`${layout.data.stagingRelativePath}/`)) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: 'Entry path escapes build snapshot staging directory.',
    };
  }
  return { ok: true, data: checked.normalized };
}

export async function createImmutableBuildSnapshot(input: {
  snapshotId: string;
  projectId: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  sourceRelativePath: string;
  revisions: ReadonlyArray<WorkingCopyRevision>;
  nowIso?: string;
}): Promise<
  { ok: true; data: ImmutableBuildSnapshot } | { ok: false; code: string; message: string }
> {
  const layoutRes = buildSnapshotLayout(input.projectId, input.snapshotId);
  if (!layoutRes.ok) return layoutRes;

  const sourceCheck = validateWorkspaceRelativePath(input.sourceRelativePath, input.projectId);
  if (!sourceCheck.ok) {
    return { ok: false, code: sourceCheck.code, message: sourceCheck.message };
  }
  if (!sourceCheck.normalized.startsWith(`projects/${input.projectId}/artifacts/`)) {
    return {
      ok: false,
      code: 'IMMUTABLE_SOURCE_VIOLATION',
      message: 'Source APK must reside inside the immutable project artifacts directory.',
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
    const existing = latestByPath.get(rev.artifactPath);
    if (!existing || rev.workingRevisionNumber > existing.workingRevisionNumber) {
      latestByPath.set(rev.artifactPath, rev);
    }
  }

  const overlays: SnapshotOverlayRecord[] = [];
  for (const rev of latestByPath.values()) {
    const stagedCheck = validateBuildStagingEntryPath(
      input.projectId,
      input.snapshotId,
      rev.artifactPath,
    );
    if (!stagedCheck.ok) return stagedCheck;
    overlays.push({
      revisionId: rev.revisionId,
      artifactPath: rev.artifactPath,
      stagingRelativePath: stagedCheck.data,
      contentSha256: rev.contentSha256.toLowerCase(),
      byteSize: rev.byteSize,
      workingRevisionNumber: rev.workingRevisionNumber,
    });
  }
  overlays.sort((a, b) => a.artifactPath.localeCompare(b.artifactPath));

  const estimatedOverlayBytes = overlays.reduce((sum, o) => sum + o.byteSize, 0);
  const digestPayload = {
    snapshotId: input.snapshotId,
    projectId: input.projectId,
    mode: input.mode,
    targetFormat: input.targetFormat,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    overlays: overlays.map((o) => ({
      artifactPath: o.artifactPath,
      revisionId: o.revisionId,
      contentSha256: o.contentSha256,
      byteSize: o.byteSize,
    })),
  };
  const snapshotDigestSha256 = await sha256HexString(JSON.stringify(digestPayload));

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
      state: 'READY',
    },
  };
}

export async function verifySnapshotIntegrity(
  snapshot: ImmutableBuildSnapshot,
  currentSourceApkSha256: string,
  observedOverlayHashes: Readonly<Record<string, string>>,
): Promise<{
  ok: boolean;
  sourceUnchanged: boolean;
  digestMatched: boolean;
  mismatchedOverlayPaths: string[];
}> {
  const sourceUnchanged =
    currentSourceApkSha256.toLowerCase() === snapshot.sourceApkSha256.toLowerCase();

  const mismatchedOverlayPaths: string[] = [];
  for (const overlay of snapshot.overlays) {
    const actual = observedOverlayHashes[overlay.stagingRelativePath];
    if (!actual || actual.toLowerCase() !== overlay.contentSha256.toLowerCase()) {
      mismatchedOverlayPaths.push(overlay.stagingRelativePath);
    }
  }

  const recomputed = await sha256HexString(
    JSON.stringify({
      snapshotId: snapshot.snapshotId,
      projectId: snapshot.projectId,
      mode: snapshot.mode,
      targetFormat: snapshot.targetFormat,
      sourceApkSha256: snapshot.sourceApkSha256.toLowerCase(),
      overlays: [...snapshot.overlays]
        .sort((a, b) => a.artifactPath.localeCompare(b.artifactPath))
        .map((o) => ({
          artifactPath: o.artifactPath,
          revisionId: o.revisionId,
          contentSha256: o.contentSha256,
          byteSize: o.byteSize,
        })),
    }),
  );
  const digestMatched = recomputed === snapshot.snapshotDigestSha256.toLowerCase();

  return {
    ok: sourceUnchanged && digestMatched && mismatchedOverlayPaths.length === 0,
    sourceUnchanged,
    digestMatched,
    mismatchedOverlayPaths,
  };
}

export function planSnapshotCleanup(
  snapshots: ReadonlyArray<ImmutableBuildSnapshot>,
  options: { projectId: string; keepLatestCount: number },
): {
  keepSnapshotIds: string[];
  deleteSnapshotIds: string[];
  deleteRelativePaths: string[];
} {
  const keepSnapshotIds: string[] = [];
  const deleteSnapshotIds: string[] = [];
  const deleteRelativePaths: string[] = [];

  const scoped = snapshots.filter((s) => s.projectId === options.projectId);
  const sortedInactive = scoped
    .filter((s) => s.state !== 'IN_USE')
    .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));

  for (const active of scoped.filter((s) => s.state === 'IN_USE')) {
    keepSnapshotIds.push(active.snapshotId);
  }

  sortedInactive.forEach((snap, idx) => {
    if (idx < Math.max(0, options.keepLatestCount)) {
      keepSnapshotIds.push(snap.snapshotId);
    } else {
      deleteSnapshotIds.push(snap.snapshotId);
      deleteRelativePaths.push(snap.layout.rootRelativePath);
    }
  });

  return { keepSnapshotIds, deleteSnapshotIds, deleteRelativePaths };
}

export function createSnapshotJournalEntry(
  snapshot: ImmutableBuildSnapshot,
  stage: JournalStage,
  updatedAt?: string,
): WorkspaceJournalEntry {
  return createBuildStageJournalEntry({
    operationId: `snap_op_${snapshot.snapshotId}`,
    operationType: 'BUILD_SNAPSHOT_CREATE',
    projectId: snapshot.projectId,
    snapshotId: snapshot.snapshotId,
    stage,
    finalRelativePath: `${snapshot.layout.rootRelativePath}/snapshot.json`,
    expectedSha256: snapshot.snapshotDigestSha256,
    expectedSizeBytes: snapshot.estimatedOverlayBytes,
    updatedAt,
  });
}
