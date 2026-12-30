import type { DifferentialBuildComparisonReport } from '../../engines/apkCompareEngine';

/**
 * Lightweight, in-memory handoff store linking real APK Compare differential
 * reports into Build Studio without bloating localStorage or fabricating data.
 */
interface BuildDiffHandoffSnapshot {
  leftProjectId: string | null;
  rightProjectId: string | null;
  report: DifferentialBuildComparisonReport | null;
  updatedAtIso: string | null;
}

const EMPTY_SNAPSHOT: BuildDiffHandoffSnapshot = {
  leftProjectId: null,
  rightProjectId: null,
  report: null,
  updatedAtIso: null,
};

let currentSnapshot: BuildDiffHandoffSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function publishLatestBuildDiffReport(input: {
  leftProjectId: string;
  rightProjectId: string;
  report: DifferentialBuildComparisonReport;
  nowIso?: string;
}): void {
  currentSnapshot = {
    leftProjectId: input.leftProjectId,
    rightProjectId: input.rightProjectId,
    report: input.report,
    updatedAtIso: input.nowIso ?? new Date().toISOString(),
  };
  emitChange();
}

export function clearLatestBuildDiffReport(): void {
  currentSnapshot = EMPTY_SNAPSHOT;
  emitChange();
}

export function getLatestBuildDiffReportSnapshot(): BuildDiffHandoffSnapshot {
  return currentSnapshot;
}

export function getLatestBuildDiffReportForProject(
  projectId: string | null | undefined,
): DifferentialBuildComparisonReport | null {
  if (!currentSnapshot.report) return null;
  if (!projectId) return currentSnapshot.report;
  if (
    currentSnapshot.leftProjectId === projectId ||
    currentSnapshot.rightProjectId === projectId
  ) {
    return currentSnapshot.report;
  }
  return null;
}

export function subscribeLatestBuildDiffReport(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
