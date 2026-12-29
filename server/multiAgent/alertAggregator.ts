import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';

export const WAR_ROOM_ALERT_SEVERITIES = ['info', 'warning', 'error', 'critical'] as const;
export type WarRoomAlertSeverity = (typeof WAR_ROOM_ALERT_SEVERITIES)[number];

const SEVERITY_RANK: Record<WarRoomAlertSeverity, number> = {
  info: 0,
  warning: 1,
  error: 2,
  critical: 3,
};

export const WAR_ROOM_ALERT_CATEGORIES = [
  'blocked_task',
  'provider_failure',
  'tool_failure',
  'stale_patch_rejection',
  'lease_expiry',
  'worker_crash',
  'pending_approval',
  'failed_build_or_test',
  'rollback',
  'queue_saturation',
  'budget_threshold',
] as const;
export type WarRoomAlertCategory = (typeof WAR_ROOM_ALERT_CATEGORIES)[number];

export type WarRoomAlertStatus = 'open' | 'acknowledged' | 'resolved';

export interface WarRoomAlertRecord {
  alertId: string;
  ownerId: string;
  projectId: string;
  dedupKey: string;
  category: WarRoomAlertCategory;
  severity: WarRoomAlertSeverity;
  title: string;
  message: string;
  sourceType: string | null;
  sourceId: string | null;
  occurrenceCount: number;
  status: WarRoomAlertStatus;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  metadata: Record<string, unknown>;
}

export interface WarRoomAlertRule {
  ruleId: string;
  ownerId: string;
  projectId: string;
  category: WarRoomAlertCategory;
  enabled: boolean;
  severity: WarRoomAlertSeverity;
  threshold: number;
  updatedAt: string;
}

export interface WarRoomAlertSummary {
  totalOpen: number;
  totalAcknowledged: number;
  totalResolved: number;
  bySeverity: Record<WarRoomAlertSeverity, number>;
}

function cloneAlert(a: WarRoomAlertRecord): WarRoomAlertRecord {
  return { ...a, metadata: { ...a.metadata } };
}

function cloneRule(r: WarRoomAlertRule): WarRoomAlertRule {
  return { ...r };
}

const MAX_ALERTS_PER_PROJECT = 500;

/**
 * Deduplicated War Room alert aggregator (Spec Section 29.9).
 * Groups repeated occurrences by `(ownerId, projectId, dedupKey)` so alerts
 * never flood the feed, and enforces that acknowledging an alert does NOT
 * mark its underlying cause as resolved.
 */
export class AlertAggregator {
  private seq = 0;
  private readonly alerts = new Map<string, WarRoomAlertRecord>();
  private readonly rules = new Map<string, WarRoomAlertRule>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(private readonly store?: MultiAgentStore) {}

  private trackWrite(promise: Promise<unknown>): void {
    this.pendingWrites.add(promise);
    void promise.finally(() => {
      this.pendingWrites.delete(promise);
    });
  }

  private persistAlert(alert: WarRoomAlertRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertWarRoomAlert(cloneAlert(alert)));
  }

  private persistRule(rule: WarRoomAlertRule): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertWarRoomAlertRule(cloneRule(rule)));
  }

  async flushPendingWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWrites));
    }
  }

  async hydrateFromStore(ownerId?: string): Promise<{ alerts: number; rules: number }> {
    if (!this.store) return { alerts: 0, rules: 0 };
    const [ruleRows, alertRows] = await Promise.all([
      this.store.listWarRoomAlertRules(ownerId ? { ownerId } : undefined),
      this.store.listWarRoomAlerts(ownerId ? { ownerId } : undefined),
    ]);
    for (const r of ruleRows) {
      const rule: WarRoomAlertRule = {
        ...r,
        category: r.category as WarRoomAlertCategory,
      };
      this.rules.set(this.ruleKey(rule.ownerId, rule.projectId, rule.category), rule);
    }
    for (const a of alertRows) {
      this.alerts.set(a.alertId, {
        ...a,
        category: a.category as WarRoomAlertCategory,
        metadata: { ...a.metadata },
      });
    }
    return { alerts: alertRows.length, rules: ruleRows.length };
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  private ruleKey(ownerId: string, projectId: string, category: WarRoomAlertCategory): string {
    return `${ownerId}::${projectId}::${category}`;
  }

  configureRule(input: {
    ownerId: string;
    projectId: string;
    category: WarRoomAlertCategory;
    enabled: boolean;
    severity: WarRoomAlertSeverity;
    threshold?: number;
    nowIso?: string;
  }): WarRoomAlertRule {
    const key = this.ruleKey(input.ownerId, input.projectId, input.category);
    const existing = this.rules.get(key);
    const record: WarRoomAlertRule = {
      ruleId: existing?.ruleId ?? this.nextId('alr_rule'),
      ownerId: input.ownerId.trim(),
      projectId: input.projectId.trim(),
      category: input.category,
      enabled: input.enabled,
      severity: input.severity,
      threshold: Math.max(1, Math.min(1000, Math.floor(input.threshold ?? 1))),
      updatedAt: input.nowIso ?? new Date().toISOString(),
    };
    this.rules.set(key, record);
    this.persistRule(record);
    return cloneRule(record);
  }

  listRules(ownerId: string, projectId: string): WarRoomAlertRule[] {
    const out: WarRoomAlertRule[] = [];
    for (const r of this.rules.values()) {
      if (r.ownerId === ownerId && r.projectId === projectId) {
        out.push(cloneRule(r));
      }
    }
    return out;
  }

  recordAlert(input: {
    ownerId: string;
    projectId: string;
    dedupKey: string;
    category: WarRoomAlertCategory;
    severity: WarRoomAlertSeverity;
    title: string;
    message: string;
    sourceType?: string | null;
    sourceId?: string | null;
    metadata?: Record<string, unknown>;
    nowIso?: string;
  }): { alert: WarRoomAlertRecord; deduplicated: boolean; suppressed: boolean } | null {
    const ownerId = input.ownerId.trim();
    const projectId = input.projectId.trim();
    const dedupKey = input.dedupKey.trim().slice(0, 200);
    if (!ownerId || !projectId || !dedupKey) return null;

    const rule = this.rules.get(this.ruleKey(ownerId, projectId, input.category));
    if (rule && !rule.enabled) {
      return null;
    }

    const effectiveSeverity: WarRoomAlertSeverity =
      rule && SEVERITY_RANK[rule.severity] > SEVERITY_RANK[input.severity]
        ? rule.severity
        : input.severity;
    const nowIso = input.nowIso ?? new Date().toISOString();
    const safeTitle = String(redactForPersistence(input.title.trim())).slice(0, 160);
    const safeMessage = String(redactForPersistence(input.message.trim())).slice(0, 600);
    const safeMeta = (redactForPersistence(input.metadata ?? {}) ?? {}) as Record<string, unknown>;

    // Deduplicate against any unresolved alert sharing the same key
    for (const existing of this.alerts.values()) {
      if (
        existing.ownerId === ownerId &&
        existing.projectId === projectId &&
        existing.dedupKey === dedupKey &&
        existing.status !== 'resolved'
      ) {
        existing.occurrenceCount += 1;
        existing.lastSeenAt = nowIso;
        existing.title = safeTitle;
        existing.message = safeMessage;
        existing.metadata = { ...existing.metadata, ...safeMeta };
        if (SEVERITY_RANK[effectiveSeverity] > SEVERITY_RANK[existing.severity]) {
          existing.severity = effectiveSeverity;
        }
        this.persistAlert(existing);
        return { alert: cloneAlert(existing), deduplicated: true, suppressed: false };
      }
    }

    // Bound per-project retention (evict oldest resolved first)
    const projectAlerts: WarRoomAlertRecord[] = [];
    for (const a of this.alerts.values()) {
      if (a.ownerId === ownerId && a.projectId === projectId) projectAlerts.push(a);
    }
    if (projectAlerts.length >= MAX_ALERTS_PER_PROJECT) {
      const oldestResolved = projectAlerts
        .filter((a) => a.status === 'resolved')
        .sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt))[0];
      if (oldestResolved) {
        this.alerts.delete(oldestResolved.alertId);
        if (this.store) {
          this.trackWrite(this.store.deleteWarRoomAlert(ownerId, oldestResolved.alertId));
        }
      }
    }

    const record: WarRoomAlertRecord = {
      alertId: this.nextId('alrt'),
      ownerId,
      projectId,
      dedupKey,
      category: input.category,
      severity: effectiveSeverity,
      title: safeTitle,
      message: safeMessage,
      sourceType: input.sourceType?.trim().slice(0, 80) || null,
      sourceId: input.sourceId?.trim().slice(0, 120) || null,
      occurrenceCount: 1,
      status: 'open',
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedBy: null,
      resolutionNote: null,
      resolvedAt: null,
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      metadata: safeMeta,
    };
    this.alerts.set(record.alertId, record);
    this.persistAlert(record);
    return { alert: cloneAlert(record), deduplicated: false, suppressed: false };
  }

  /**
   * Acknowledging marks human awareness only; status stays 'acknowledged'
   * and NEVER becomes 'resolved' until the underlying cause is cleared.
   */
  acknowledgeAlert(input: {
    ownerId: string;
    alertId: string;
    actorId: string;
    nowIso?: string;
  }): { ok: true; alert: WarRoomAlertRecord } | { ok: false; code: string; reason: string } {
    const a = this.alerts.get(input.alertId);
    if (!a) return { ok: false, code: 'NOT_FOUND', reason: `Alert "${input.alertId}" not found.` };
    if (a.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Alert belongs to another owner.' };
    }
    if (a.status === 'resolved') {
      return { ok: false, code: 'ALREADY_RESOLVED', reason: 'Alert is already resolved.' };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    a.status = 'acknowledged';
    a.acknowledgedBy = input.actorId.trim().slice(0, 100) || input.ownerId;
    a.acknowledgedAt = nowIso;
    this.persistAlert(a);
    return { ok: true, alert: cloneAlert(a) };
  }

  resolveAlert(input: {
    ownerId: string;
    alertId: string;
    actorId: string;
    resolutionNote?: string;
    nowIso?: string;
  }): { ok: true; alert: WarRoomAlertRecord } | { ok: false; code: string; reason: string } {
    const a = this.alerts.get(input.alertId);
    if (!a) return { ok: false, code: 'NOT_FOUND', reason: `Alert "${input.alertId}" not found.` };
    if (a.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Alert belongs to another owner.' };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    a.status = 'resolved';
    a.resolvedBy = input.actorId.trim().slice(0, 100) || input.ownerId;
    a.resolutionNote = input.resolutionNote
      ? String(redactForPersistence(input.resolutionNote.trim())).slice(0, 400)
      : null;
    a.resolvedAt = nowIso;
    this.persistAlert(a);
    return { ok: true, alert: cloneAlert(a) };
  }

  listAlerts(input: {
    ownerId: string;
    projectId: string;
    status?: WarRoomAlertStatus;
    severity?: WarRoomAlertSeverity;
    limit?: number;
  }): WarRoomAlertRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 100)));
    const out: WarRoomAlertRecord[] = [];
    for (const a of this.alerts.values()) {
      if (a.ownerId !== input.ownerId || a.projectId !== input.projectId) continue;
      if (input.status && a.status !== input.status) continue;
      if (input.severity && a.severity !== input.severity) continue;
      out.push(cloneAlert(a));
    }
    return out
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, safeLimit);
  }

  getSummary(ownerId: string, projectId: string): WarRoomAlertSummary {
    const summary: WarRoomAlertSummary = {
      totalOpen: 0,
      totalAcknowledged: 0,
      totalResolved: 0,
      bySeverity: { info: 0, warning: 0, error: 0, critical: 0 },
    };
    for (const a of this.alerts.values()) {
      if (a.ownerId !== ownerId || a.projectId !== projectId) continue;
      if (a.status === 'open') {
        summary.totalOpen += 1;
        summary.bySeverity[a.severity] += 1;
      } else if (a.status === 'acknowledged') {
        summary.totalAcknowledged += 1;
        summary.bySeverity[a.severity] += 1;
      } else {
        summary.totalResolved += 1;
      }
    }
    return summary;
  }
}
