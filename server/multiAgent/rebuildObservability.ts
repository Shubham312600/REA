/**
 * Secret-free observability metrics & alert evaluation for shared APK rebuild jobs (Batch 6).
 *
 * Computes per-tenant counts, outbox backlog, stuck dispatch alerts, stale heartbeat alerts,
 * and dead-letter alerts without ever returning credentials, payloads, or cross-tenant IDs.
 */

import type { SharedApkRebuildRecord } from './sharedApkRebuildService.ts';

export type RebuildAlertCode =
  | 'STUCK_DISPATCH'
  | 'STALE_HEARTBEAT'
  | 'OUTBOX_BACKLOG'
  | 'DEAD_LETTER_DETECTED';

export interface RebuildAlertItem {
  code: RebuildAlertCode;
  severity: 'warning' | 'critical';
  count: number;
  message: string;
}

export interface RebuildObservabilitySnapshot {
  computedAtEpochMs: number;
  totalJobs: number;
  countsByStatus: Record<string, number>;
  outboxBacklogCount: number;
  stuckDispatchCount: number;
  staleHeartbeatCount: number;
  deadLetterCount: number;
  readyCount: number;
  alerts: RebuildAlertItem[];
  releaseDecision: 'NO-GO';
}

export interface RebuildObservabilityThresholds {
  stuckDispatchAfterMs?: number;
  staleHeartbeatAfterMs?: number;
  outboxBacklogWarnCount?: number;
}

export function computeRebuildObservabilitySnapshot(
  records: readonly SharedApkRebuildRecord[],
  nowEpochMs: number = Date.now(),
  thresholds: RebuildObservabilityThresholds = {},
): RebuildObservabilitySnapshot {
  const stuckDispatchAfterMs = thresholds.stuckDispatchAfterMs ?? 120_000;
  const staleHeartbeatAfterMs = thresholds.staleHeartbeatAfterMs ?? 180_000;
  const outboxBacklogWarnCount = thresholds.outboxBacklogWarnCount ?? 5;

  const countsByStatus: Record<string, number> = {};
  let outboxBacklogCount = 0;
  let stuckDispatchCount = 0;
  let staleHeartbeatCount = 0;
  let deadLetterCount = 0;
  let readyCount = 0;

  const activeHeartbeatStates = new Set(['DISPATCHING', 'WORKER_ACCEPTED', 'RUNNING', 'VERIFYING']);

  for (const r of records) {
    countsByStatus[r.status] = (countsByStatus[r.status] ?? 0) + 1;
    if (r.dispatchOutboxStatus === 'pending') outboxBacklogCount += 1;
    if (r.status === 'DEAD_LETTER') deadLetterCount += 1;
    if (r.status === 'READY') readyCount += 1;

    if (
      (r.status === 'QUEUED' || r.status === 'DISPATCHING') &&
      nowEpochMs - r.updatedAtEpochMs >= stuckDispatchAfterMs
    ) {
      stuckDispatchCount += 1;
    }

    if (activeHeartbeatStates.has(r.status)) {
      const lastBeat = r.lastHeartbeatAtEpochMs ?? r.updatedAtEpochMs;
      if (nowEpochMs - lastBeat >= staleHeartbeatAfterMs) {
        staleHeartbeatCount += 1;
      }
    }
  }

  const alerts: RebuildAlertItem[] = [];
  if (stuckDispatchCount > 0) {
    alerts.push({
      code: 'STUCK_DISPATCH',
      severity: 'warning',
      count: stuckDispatchCount,
      message: `${stuckDispatchCount} rebuild job(s) waiting in QUEUED/DISPATCHING longer than ${Math.round(stuckDispatchAfterMs / 1000)}s.`,
    });
  }
  if (staleHeartbeatCount > 0) {
    alerts.push({
      code: 'STALE_HEARTBEAT',
      severity: 'critical',
      count: staleHeartbeatCount,
      message: `${staleHeartbeatCount} active rebuild job(s) missed worker heartbeats longer than ${Math.round(staleHeartbeatAfterMs / 1000)}s.`,
    });
  }
  if (outboxBacklogCount >= outboxBacklogWarnCount) {
    alerts.push({
      code: 'OUTBOX_BACKLOG',
      severity: 'warning',
      count: outboxBacklogCount,
      message: `Dispatch outbox backlog reached ${outboxBacklogCount} pending job(s).`,
    });
  }
  if (deadLetterCount > 0) {
    alerts.push({
      code: 'DEAD_LETTER_DETECTED',
      severity: 'warning',
      count: deadLetterCount,
      message: `${deadLetterCount} rebuild job(s) reached DEAD_LETTER after exhausting retries.`,
    });
  }

  return {
    computedAtEpochMs: nowEpochMs,
    totalJobs: records.length,
    countsByStatus,
    outboxBacklogCount,
    stuckDispatchCount,
    staleHeartbeatCount,
    deadLetterCount,
    readyCount,
    alerts,
    releaseDecision: 'NO-GO',
  };
}
