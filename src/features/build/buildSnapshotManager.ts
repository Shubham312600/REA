import type { WorkingCopyRevision } from '../../core/models';
import {
  isValidWorkspaceId,
  type JournalStage,
  type WorkspaceJournalEntry,
} from '../workspace/workspaceJournal';
import type { BuildJobMode, BuildTargetFormat } from './buildContracts';

const SHA256_RE = /^[a-f0-9]{64}$/i;

export type SnapshotResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

export interface BuildSnapshotLayout {
  rootRelativePath: string;
  stagingRelativePath: string;
  outputRelativePath: string;
  checkpointsRelativePath: string;
  reportsRelativePath: string;
  tempRelativePath: string;
}

export interface BuildSnapshotOverlayRecord {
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
  overlays: BuildSnapshotOverlayRecord[];
  estimatedOverlayBytes: number;
  snapshotDigestSha256: string;
  createdAtIso: string;
  state: 'FROZEN' | 'IN_USE' | 'COMPLETED' | 'FAILED';
}

async function sha256HexFromText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildSnapshotLayout(
  projectId: string,
  snapshotId: string,
): SnapshotResult<BuildSnapshotLayout> {
  if (!isValidWorkspaceId(projectId) || !isValidWorkspaceId(snapshotId)) {
    return {
      ok: false,
      code: 'INVALID_WORKSPACE_ID',
      message: 'projectId and snapshotId must be safe workspace identifiers.',
    };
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
  const layout = buildSnapshotLayout(projectId, snapshotId);
  if (!layout.ok) return layout;

  if (options?.isSymlink) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL_REJECTED',
      message: `Symlink entry rejected inside build snapshot: "${entryPath}".`,
    };
  }
  if (!entryPath || entryPath.length > 512) {
    return { ok: false, code: 'INVALID_ENTRY_PATH', message: 'Entry path is empty or too long.' };
  }
  if (/[\x00-\x1f\x7f]/.test(entryPath) || entryPath.includes('\\') || /^[a-zA-Z]:/.test(entryPath)) {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', message: `Unsafe entry path: "${entryPath}".` };
  }
  if (entryPath.startsWith('/')) {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', message: 'Absolute paths are forbidden.' };
  }
  if (entryPath.startsWith(`projects/${projectId}/artifacts/`)) {
    return {
      ok: false,
      code: 'IMMUTABLE_SOURCE_VIOLATION',
      message: 'Cannot write staging entries into immutable original artifacts directory.',
    };
  }
  const parts = entryPath.split('/');
  if (parts.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, code: 'PATH_TRAVERSAL_REJECTED', message: `Path segment invalid: "${entryPath}".` };
  }

  return {
    ok: true,
    data: `${layout.data.stagingRelativePath}/${parts.join('/')}`,
  };
}

export async function createImmutableBuildSnapshot(input: {
  snapshotId: string;
  projectId: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  sourceRelativePath: string;
  revisions: WorkingCopyRevision[];
  nowIso?: string;
}): Promise<SnapshotResult<ImmutableBuildSnapshot>> {
  const layoutRes = buildSnapshotLayout(input.projectId, input.snapshotId);
  if (!layoutRes.ok) return layoutRes;

  if (!SHA256_RE.test(input.sourceApkSha256)) {
    return {
      ok: false,
      code: 'INVALID_SOURCE_HASH',
      message: 'sourceApkSha256 must be a valid 64-character SHA-256 hex digest.',
    };
  }

  const expectedSourcePrefix = `projects/${input.projectId}/artifacts/`;
  if (
    !input.sourceRelativePath.startsWith(expectedSourcePrefix) ||
    input.sourceRelativePath.includes('..') ||
    input.sourceRelativePath.includes('\\')
  ) {
    return {
      ok: false,
      code: 'IMMUTABLE_SOURCE_VIOLATION',
      message: 'sourceRelativePath must reside strictly inside the project immutable artifacts folder.',
    };
  }

  // Deduplicate revisions to latest revision number per normalized artifactPath.
  const latestByPath = new Map<string, WorkingCopyRevision>();
  for (const rev of input.revisions) {
    if (rev.projectId !== input.projectId) {
      return {
        ok: false,
        code: 'PROJECT_MISMATCH',
        message: `Revision "${rev.revisionId}" belongs to project "${rev.projectId}", not "${input.projectId}".`,
      };
    }
    const pathCheck = validateBuildStagingEntryPath(input.projectId, input.snapshotId, rev.artifactPath);
    if (!pathCheck.ok) return pathCheck;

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

  const overlays: BuildSnapshotOverlayRecord[] = [...latestByPath.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([artifactPath, rev]) => ({
      revisionId: rev.revisionId,
      artifactPath,
      stagingRelativePath: `${layoutRes.data.stagingRelativePath}/${artifactPath}`,
      contentSha256: rev.contentSha256.toLowerCase(),
      byteSize: Math.max(0, rev.byteSize),
      workingRevisionNumber: rev.workingRevisionNumber,
    }));

  const estimatedOverlayBytes = overlays.reduce((sum, o) => sum + o.byteSize, 0);
  const digestPayload = JSON.stringify({
    snapshotId: input.snapshotId,
    projectId: input.projectId,
    mode: input.mode,
    targetFormat: input.targetFormat,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    sourceRelativePath: input.sourceRelativePath,
    overlays: overlays.map((o) => ({
      artifactPath: o.artifactPath,
      revisionId: o.revisionId,
      contentSha256: o.contentSha256,
      byteSize: o.byteSize,
    })),
  });
  const snapshotDigestSha256 = await sha256HexFromText(digestPayload);

  return {
    ok: true,
    data: {
      snapshotId: input.snapshotId,
      projectId: input.projectId,
      mode: input.mode,
      targetFormat: input.targetFormat,
      sourceApkSha256: input.sourceApkSha256.toLowerCase(),
      sourceRelativePath: input.sourceRelativePath,
      layout: layoutRes.data,
      overlays,
      estimatedOverlayBytes,
      snapshotDigestSha256,
      createdAtIso: input.nowIso ?? new Date().toISOString(),
      state: 'FROZEN',
    },
  };
}

export async function verifySnapshotIntegrity(
  snapshot: ImmutableBuildSnapshot,
  actualSourceApkSha256: string,
  observedOverlaySha256ByPath: Record<string, string | undefined>,
): Promise<{
  ok: boolean;
  sourceUnchanged: boolean;
  digestMatched: boolean;
  mismatchedOverlayPaths: string[];
}> {
  const sourceUnchanged =
    actualSourceApkSha256.toLowerCase() === snapshot.sourceApkSha256.toLowerCase();

  const digestPayload = JSON.stringify({
    snapshotId: snapshot.snapshotId,
    projectId: snapshot.projectId,
    mode: snapshot.mode,
    targetFormat: snapshot.targetFormat,
    sourceApkSha256: snapshot.sourceApkSha256.toLowerCase(),
    sourceRelativePath: snapshot.sourceRelativePath,
    overlays: snapshot.overlays.map((o) => ({
      artifactPath: o.artifactPath,
      revisionId: o.revisionId,
      contentSha256: o.contentSha256,
      byteSize: o.byteSize,
    })),
  });
  const recomputedDigest = await sha256HexFromText(digestPayload);
  const digestMatched = recomputedDigest === snapshot.snapshotDigestSha256;

  const mismatchedOverlayPaths: string[] = [];
  for (const overlay of snapshot.overlays) {
    const actual = observedOverlaySha256ByPath[overlay.stagingRelativePath]?.toLowerCase();
    if (!actual || actual !== overlay.contentSha256.toLowerCase()) {
      mismatchedOverlayPaths.push(overlay.stagingRelativePath);
    }
  }

  return {
    ok: sourceUnchanged && digestMatched && mismatchedOverlayPaths.length === 0,
    sourceUnchanged,
    digestMatched,
    mismatchedOverlayPaths,
  };
}

export function planSnapshotCleanup(
  snapshots: ImmutableBuildSnapshot[],
  options: { projectId: string; keepLatestCount: number },
): {
  keepSnapshotIds: string[];
  deleteSnapshotIds: string[];
  deleteRelativePaths: string[];
} {
  const keepSnapshotIds: string[] = [];
  const deleteSnapshotIds: string[] = [];
  const deleteRelativePaths: string[] = [];

  const projectSnaps = snapshots
    .filter((s) => s.projectId === options.projectId)
    .sort((a, b) => (a.createdAtIso < b.createdAtIso ? 1 : a.createdAtIso > b.createdAtIso ? -1 : 0));

  let keptCompleted = 0;
  for (const snap of projectSnaps) {
    if (snap.state === 'IN_USE') {
      keepSnapshotIds.push(snap.snapshotId);
      continue;
    }
    if (keptCompleted < Math.max(0, options.keepLatestCount)) {
      keepSnapshotIds.push(snap.snapshotId);
      keptCompleted += 1;
    } else {
      deleteSnapshotIds.push(snap.snapshotId);
      deleteRelativePaths.push(snap.layout.rootRelativePath);
    }
  }

  return { keepSnapshotIds, deleteSnapshotIds, deleteRelativePaths };
}

export function createSnapshotJournalEntry(
  snapshot: ImmutableBuildSnapshot,
  stage: JournalStage,
  nowIso = new Date().toISOString(),
): WorkspaceJournalEntry {
  return {
    operationId: `snap_${snapshot.snapshotId}_${Date.parse(nowIso) || 0}`,
    operationType: 'BUILD_SNAPSHOT_CREATE',
    projectId: snapshot.projectId,
    artifactId: snapshot.snapshotId,
    lastStage: stage,
    finalRelativePath: snapshot.layout.rootRelativePath,
    expectedSha256: snapshot.snapshotDigestSha256,
    updatedAt: nowIso,
  };
}
