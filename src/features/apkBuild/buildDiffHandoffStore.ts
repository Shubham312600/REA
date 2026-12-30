/**
 * Lightweight in-memory handoff store linking real differential reports computed in
 * ApkCompareScreen directly into BuildStudioPanel, scoped to matching project IDs.
 */

import type { DifferentialBuildComparisonReport } from '../../engines/apkCompareEngine';

interface StoredDiffHandoff {
  leftProjectId: string;
  rightProjectId: string;
  report: DifferentialBuildComparisonReport;
  publishedAtIso: string;
}

let currentHandoff: StoredDiffHandoff | null = null;
const listeners = new Set<() => void>();

function notify(): void {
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
  currentHandoff = {
    leftProjectId: input.leftProjectId,
    rightProjectId: input.rightProjectId,
    report: input.report,
    publishedAtIso: input.nowIso ?? new Date().toISOString(),
  };
  notify();
}

export function getLatestBuildDiffReportForProject(
  projectId: string | null | undefined,
): DifferentialBuildComparisonReport | null {
  if (!currentHandoff || !projectId) return null;
  if (
    currentHandoff.leftProjectId === projectId ||
    currentHandoff.rightProjectId === projectId
  ) {
    return currentHandoff.report;
  }
  return null;
}

export function clearLatestBuildDiffReport(): void {
  currentHandoff = null;
  notify();
}

export function subscribeLatestBuildDiffReport(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
