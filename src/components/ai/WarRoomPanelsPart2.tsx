import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import {
  type WarRoomAlertClient,
  type WarRoomAlertRuleClient,
  type WarRoomAlertSeverity,
  type WarRoomApiClient,
  type WarRoomMetricsClient,
  type WarRoomSnapshotClient,
  formatRelativeAge,
} from '../../features/ai/multiAgent/warRoomClient';
import { WarRoomQualityTools, type WarRoomQualityToolId } from './WarRoomQualityTools';

export type WarRoomPart2Tab =
  | 'alerts'
  | 'metrics'
  | 'missions'
  | 'workspaces'
  | 'repo'
  | 'knowledge';

export interface WarRoomPanelsPart2Props {
  activePanel: WarRoomPart2Tab;
  projectId: string;
  client: WarRoomApiClient;
  snapshot: WarRoomSnapshotClient | null;
  authRequired?: boolean;
  onRefreshSnapshot: () => Promise<void>;
  onShowSnackbar: (message: string) => void;
}

const SEVERITY_TEXT_CLASS: Record<string, string> = {
  critical: 'text-error',
  error: 'text-error',
  warning: 'text-caution',
  info: 'text-ink-secondary',
};

const DEFAULT_ALERT_CATEGORIES = [
  'worker_crash',
  'lease_expiry',
  'failed_build_or_test',
  'provider_failure',
  'tool_failure',
  'merge_conflict',
  'approval_timeout',
];

const ALERT_SEVERITIES: WarRoomAlertSeverity[] = ['info', 'warning', 'error', 'critical'];

function safeStr(val: unknown, fallback = '—'): string {
  if (typeof val === 'string' && val.trim()) return val;
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return fallback;
}

function safeCount(val: unknown): number {
  if (Array.isArray(val)) return val.length;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val === 'object') return Object.keys(val as Record<string, unknown>).length;
  return 0;
}

function safeMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function WarRoomPanelsPart2({
  activePanel,
  projectId,
  client,
  snapshot,
  authRequired = false,
  onRefreshSnapshot,
  onShowSnackbar,
}: WarRoomPanelsPart2Props) {
  // Alerts & Rules
  const [alertStatusFilter, setAlertStatusFilter] = useState<'all' | 'open' | 'acknowledged' | 'resolved'>('all');
  const [alertSearch, setAlertSearch] = useState('');
  const [alertNoteById, setAlertNoteById] = useState<Record<string, string>>({});
  const [alertBusyId, setAlertBusyId] = useState<string | null>(null);
  const [rules, setRules] = useState<WarRoomAlertRuleClient[]>([]);
  const [ruleCategories, setRuleCategories] = useState<string[]>(DEFAULT_ALERT_CATEGORIES);
  const [ruleCategory, setRuleCategory] = useState('worker_crash');
  const [ruleSeverity, setRuleSeverity] = useState<WarRoomAlertSeverity>('warning');
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [ruleThreshold, setRuleThreshold] = useState('1');
  const [savingRule, setSavingRule] = useState(false);

  // Metrics & Export
  const [liveMetrics, setLiveMetrics] = useState<WarRoomMetricsClient | null>(null);
  const [exportPreview, setExportPreview] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Missions
  const [missions, setMissions] = useState<Array<Record<string, unknown>>>([]);
  const [missionTitle, setMissionTitle] = useState('');
  const [missionGoal, setMissionGoal] = useState('');
  const [missionBusyId, setMissionBusyId] = useState<string | null>(null);
  const [creatingMission, setCreatingMission] = useState(false);

  // Workspaces, Leases, Transactions
  const [workspaces, setWorkspaces] = useState<Array<Record<string, unknown>>>([]);
  const [leases, setLeases] = useState<Array<Record<string, unknown>>>([]);
  const [transactions, setTransactions] = useState<Array<Record<string, unknown>>>([]);
  const [reconciling, setReconciling] = useState(false);

  // Repo Intel & Drift
  const [repoKey, setRepoKey] = useState(projectId);
  const [repoQuery, setRepoQuery] = useState('');
  const [repoResults, setRepoResults] = useState<Array<Record<string, unknown>>>([]);
  const [repoSearched, setRepoSearched] = useState(false);
  const [driftReport, setDriftReport] = useState<Record<string, unknown> | null>(null);
  const [repoSubTool, setRepoSubTool] = useState<'index' | WarRoomQualityToolId>('index');

  // Swarms, Blackboard & Memory
  const [swarms, setSwarms] = useState<Array<Record<string, unknown>>>([]);
  const [blackboardEntries, setBlackboardEntries] = useState<Array<Record<string, unknown>>>([]);
  const [blackboardSummary, setBlackboardSummary] = useState<Record<string, unknown> | null>(null);
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memories, setMemories] = useState<Array<Record<string, unknown>>>([]);

  // Shared panel load state
  const [panelLoading, setPanelLoading] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  useEffect(() => {
    setRepoKey(projectId);
  }, [projectId]);

  const loadPanelData = useCallback(async () => {
    setPanelLoading(true);
    setPanelError(null);
    try {
      if (activePanel === 'alerts') {
        const res = await client.getAlertRules(projectId);
        setRules(res.rules);
        if (res.categories.length > 0) setRuleCategories(res.categories);
      } else if (activePanel === 'metrics') {
        const m = await client.getMetrics(projectId);
        setLiveMetrics(m);
      } else if (activePanel === 'missions') {
        const list = await client.getMissions(projectId);
        setMissions(list);
      } else if (activePanel === 'workspaces') {
        const [ws, ls, txs] = await Promise.all([
          client.getWorkspaces(projectId),
          client.getLeases(projectId),
          client.getTransactions(projectId),
        ]);
        setWorkspaces(ws);
        setLeases(ls);
        setTransactions(txs);
      } else if (activePanel === 'knowledge') {
        const [sw, bb, mem] = await Promise.all([
          client.getSwarms(),
          client.getBlackboard(projectId),
          client.getMemories(projectId, { limit: 20 }),
        ]);
        setSwarms(sw);
        setBlackboardEntries(bb.entries);
        setBlackboardSummary(bb.summary);
        const memItems = Array.isArray(mem['items'])
          ? (mem['items'] as Array<Record<string, unknown>>)
          : Array.isArray(mem['memories'])
            ? (mem['memories'] as Array<Record<string, unknown>>)
            : [];
        setMemories(memItems);
      }
    } catch (err) {
      setPanelError(safeMessage(err, 'Unable to load panel data.'));
    } finally {
      setPanelLoading(false);
    }
  }, [activePanel, client, projectId]);

  useEffect(() => {
    if (authRequired) {
      setPanelError(null);
      return;
    }
    if (activePanel !== 'repo') {
      void loadPanelData();
    } else {
      setPanelError(null);
    }
  }, [activePanel, authRequired, loadPanelData]);

  const filteredAlerts: WarRoomAlertClient[] = useMemo(() => {
    const q = alertSearch.trim().toLowerCase();
    return (snapshot?.alerts ?? []).filter((a) => {
      if (alertStatusFilter !== 'all' && a.status !== alertStatusFilter) return false;
      if (!q) return true;
      return `${a.title} ${a.message} ${a.category} ${a.dedupKey}`.toLowerCase().includes(q);
    });
  }, [snapshot?.alerts, alertStatusFilter, alertSearch]);

  const handleAcknowledgeAlert = async (alertId: string) => {
    setAlertBusyId(alertId);
    try {
      await client.acknowledgeAlert(projectId, alertId);
      onShowSnackbar('Alert acknowledged. Underlying issue remains open until resolved.');
      await onRefreshSnapshot();
    } catch (err) {
      onShowSnackbar(safeMessage(err, 'Failed to acknowledge alert.'));
    } finally {
      setAlertBusyId(null);
    }
  };

  const handleResolveAlert = async (alertId: string) => {
    setAlertBusyId(alertId);
    try {
      const note = alertNoteById[alertId]?.trim() || undefined;
      await client.resolveAlert(projectId, alertId, note);
      setAlertNoteById((prev) => ({ ...prev, [alertId]: '' }));
      onShowSnackbar('Alert marked resolved.');
      await onRefreshSnapshot();
    } catch (err) {
      onShowSnackbar(safeMessage(err, 'Failed to resolve alert.'));
    } finally {
      setAlertBusyId(null);
    }
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRule(true);
    try {
      const parsedThreshold = Number.parseInt(ruleThreshold, 10);
      await client.upsertAlertRule(projectId, {
        category: ruleCategory,
        severity: ruleSeverity,
        enabled: ruleEnabled,
        ...(Number.isFinite(parsedThreshold) && parsedThreshold >= 1
          ? { threshold: parsedThreshold }
          : {}),
      });
      onShowSnackbar(`Saved alert rule for ${ruleCategory}.`);
      await loadPanelData();
    } catch (err) {
      onShowSnackbar(safeMessage(err, 'Could not save alert rule.'));
    } finally {
      setSavingRule(false);
    }
  };

  const handleExportSnapshot = async () => {
    setExporting(true);
    try {
      const exported = await client.exportSnapshot(projectId);
      const json = JSON.stringify(exported, null, 2);
      setExportPreview(json);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rea-war-room-${projectId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onShowSnackbar('Exported redacted War Room snapshot.');
    } catch (err) {
      onShowSnackbar(safeMessage(err, 'Snapshot export failed.'));
    } finally {
      setExporting(false);
    }
  };

  const handleCreateMission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!missionTitle.trim() || !missionGoal.trim()) return;
    setCreatingMission(true);
    try {
      await client.createMission({
        projectId,
        title: missionTitle.trim(),
        goal: missionGoal.trim(),
      });
      setMissionTitle('');
      setMissionGoal('');
      onShowSnackbar('Mission created in intake stage.');
      await loadPanelData();
    } catch (err) {
      onShowSnackbar(safeMessage(err, 'Failed to create mission.'));
    } finally {
      setCreatingMission(false);
    }
  };

  const handleMissionAction = async (
    missionId: string,
    action: 'approve' | 'advance' | 'pause' | 'resume' | 'complete' | 'cancel',
  ) => {
    setMissionBusyId(`${missionId}:${action}`);
    try {
      const body =
        action === 'pause'
          ? { reason: 'Paused from War Room panel.' }
          : action === 'cancel'
            ? { reason: 'Cancelled from War Room panel.' }
            : action === 'complete'
              ? { summary: 'Completed from War Room review.' }
              : undefined;
      await client.missionAction(missionId, action, body);
      onShowSnackbar(`Mission action "${action}" applied.`);
      await loadPanelData();
    } catch (err) {
      onShowSnackbar(safeMessage(err, `Mission "${action}" failed.`));
    } finally {
      setMissionBusyId(null);
    }
  };

  const handleReconcileLeases = async () => {
    setReconciling(true);
    try {
      const res = await client.reconcileLeases(projectId);
      const count = typeof res['expiredCount'] === 'number' ? res['expiredCount'] : 0;
      onShowSnackbar(`Reconciled ${count} expired lease(s).`);
      await loadPanelData();
    } catch (err) {
      onShowSnackbar(safeMessage(err, 'Lease reconciliation failed.'));
    } finally {
      setReconciling(false);
    }
  };

  const handleRepoSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = repoKey.trim() || projectId;
    const q = repoQuery.trim();
    if (!q) return;
    setPanelLoading(true);
    setPanelError(null);
    setRepoSearched(true);
    try {
      const res = await client.searchRepository(key, q, 25);
      const matches = Array.isArray(res['matches'])
        ? (res['matches'] as Array<Record<string, unknown>>)
        : Array.isArray(res['results'])
          ? (res['results'] as Array<Record<string, unknown>>)
          : Array.isArray(res['symbols'])
            ? (res['symbols'] as Array<Record<string, unknown>>)
            : [];
      setRepoResults(matches);
    } catch (err) {
      setPanelError(safeMessage(err, 'Repository search failed.'));
      setRepoResults([]);
    } finally {
      setPanelLoading(false);
    }
  };

  const handleLoadDrift = async () => {
    const key = repoKey.trim() || projectId;
    setPanelLoading(true);
    setPanelError(null);
    try {
      const report = await client.getRepositoryDrift(key);
      setDriftReport(report);
      onShowSnackbar('Drift report loaded.');
    } catch (err) {
      setPanelError(safeMessage(err, 'Could not load drift report.'));
      setDriftReport(null);
    } finally {
      setPanelLoading(false);
    }
  };

  const handleMemorySearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setPanelLoading(true);
    setPanelError(null);
    try {
      const mem = await client.getMemories(projectId, {
        query: memoryQuery.trim() || undefined,
        limit: 25,
      });
      const memItems = Array.isArray(mem['items'])
        ? (mem['items'] as Array<Record<string, unknown>>)
        : Array.isArray(mem['memories'])
          ? (mem['memories'] as Array<Record<string, unknown>>)
          : [];
      setMemories(memItems);
    } catch (err) {
      setPanelError(safeMessage(err, 'Layered memory query failed.'));
    } finally {
      setPanelLoading(false);
    }
  };

  const renderPanelError = () =>
    panelError && !authRequired ? (
      <div className="rounded-lg border border-error/45 bg-error-container/30 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-ink-primary">
        <span className="min-w-0 break-words">{panelError}</span>
        {activePanel !== 'repo' && (
          <button
            type="button"
            onClick={() => void loadPanelData()}
            className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 font-medium hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
          >
            Retry
          </button>
        )}
      </div>
    ) : null;

  if (activePanel === 'alerts') {
    const summary = snapshot?.alertSummary;
    return (
      <div className="flex flex-col gap-4">
        {renderPanelError()}
        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-ink-primary">Deduplicated Alerts</h3>
              <p className="text-xs text-ink-secondary font-mono-code tabular-nums">
                {summary
                  ? `${summary.totalOpen} open · ${summary.totalAcknowledged} acknowledged · ${summary.totalResolved} resolved`
                  : 'Grouped by scope and dedup key'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative flex items-center">
                <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={alertSearch}
                  onChange={(e) => setAlertSearch(e.target.value)}
                  placeholder="Filter alerts"
                  aria-label="Filter alerts"
                  className="rounded-lg border border-outline-variant bg-surface-low pl-8 pr-3 py-1.5 text-xs text-ink-primary w-40 sm:w-48 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-surface-container">
                {(['all', 'open', 'acknowledged', 'resolved'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setAlertStatusFilter(status)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize whitespace-nowrap shrink-0 cursor-pointer ${
                      alertStatusFilter === status
                        ? 'bg-surface text-ink-primary shadow-sm'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {(() => {
            const openBuildAlertCount = (snapshot?.alerts ?? []).filter(
              (a) => a.sourceType === 'apk_build_job' && a.status === 'open',
            ).length;
            return (
              <div className="px-4 py-2 border-b border-outline-variant bg-surface-container/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-ink-secondary">
                  APK Build Pipeline: <span className="font-mono-code text-ink-primary tabular-nums">{openBuildAlertCount} open</span> · Routed to existing 5 core roles
                </span>
                <span className="font-mono-code text-caution">
                  Release: NO-GO (CI + Android 12–16 hardware matrix pending)
                </span>
              </div>
            );
          })()}

          {filteredAlerts.length === 0 ? (
            <div className="p-8 text-center text-xs text-ink-secondary">
              No alerts match the current filter. Deduplicated alerts appear automatically on failures, lease expiries, or dead-lettered jobs.
            </div>
          ) : (
            <div className="divide-y divide-outline-variant">
              {filteredAlerts.map((alert) => (
                <div key={alert.alertId} className="px-4 py-3 flex flex-col gap-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-semibold text-ink-primary">{alert.title}</span>
                        <span aria-hidden="true" className="text-ink-secondary">·</span>
                        <span className={`font-mono-code font-medium ${SEVERITY_TEXT_CLASS[alert.severity] ?? 'text-ink-secondary'}`}>
                          {alert.severity}
                        </span>
                        <span aria-hidden="true" className="text-ink-secondary">·</span>
                        <span className="font-mono-code text-ink-secondary">{alert.category}</span>
                        <span aria-hidden="true" className="text-ink-secondary">·</span>
                        <span className="font-mono-code tabular-nums text-ink-secondary">
                          {alert.occurrenceCount}x
                        </span>
                      </div>
                      <p className="text-xs text-ink-secondary mt-0.5 break-words">{alert.message}</p>
                      <p className="text-[11px] font-mono-code text-ink-secondary mt-1">
                        Status: {alert.status} · Last seen {formatRelativeAge(alert.lastSeenAt)}
                        {alert.resolutionNote ? ` · Note: ${alert.resolutionNote}` : ''}
                      </p>
                    </div>
                  </div>
                  {alert.status !== 'resolved' && (
                    <div className="flex flex-wrap items-center gap-2">
                      {alert.status === 'open' && (
                        <button
                          type="button"
                          disabled={alertBusyId === alert.alertId}
                          onClick={() => void handleAcknowledgeAlert(alert.alertId)}
                          className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Acknowledge
                        </button>
                      )}
                      <input
                        type="text"
                        value={alertNoteById[alert.alertId] ?? ''}
                        onChange={(e) =>
                          setAlertNoteById((prev) => ({ ...prev, [alert.alertId]: e.target.value }))
                        }
                        placeholder="Resolution note (optional)"
                        aria-label="Resolution note"
                        className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1 text-xs text-ink-primary w-48 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      />
                      <button
                        type="button"
                        disabled={alertBusyId === alert.alertId}
                        onClick={() => void handleResolveAlert(alert.alertId)}
                        className="inline-flex items-center gap-1 rounded-md bg-primary text-on-primary px-2.5 py-1 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Check className="h-3 w-3" />
                        Resolve
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">Alert Rules</h3>
              <p className="text-xs text-ink-secondary">Configure severity thresholds per project</p>
            </div>
            <button
              type="button"
              onClick={() => void loadPanelData()}
              disabled={panelLoading}
              className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
            >
              Reload Rules
            </button>
          </div>
          <form onSubmit={(e) => void handleSaveRule(e)} className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Category
              <select
                value={ruleCategory}
                onChange={(e) => setRuleCategory(e.target.value)}
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary"
              >
                {ruleCategories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Severity
              <select
                value={ruleSeverity}
                onChange={(e) => setRuleSeverity(e.target.value as WarRoomAlertSeverity)}
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary"
              >
                {ALERT_SEVERITIES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Threshold
              <input
                type="number"
                min={1}
                max={1000}
                value={ruleThreshold}
                onChange={(e) => setRuleThreshold(e.target.value)}
                className="w-20 rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code tabular-nums text-ink-primary"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-ink-primary pb-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={ruleEnabled}
                onChange={(e) => setRuleEnabled(e.target.checked)}
              />
              Enabled
            </label>
            <button
              type="submit"
              disabled={savingRule}
              className="rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {savingRule ? 'Saving…' : 'Save Rule'}
            </button>
          </form>

          {rules.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-secondary">
              Using default alert severities. Save a rule above to customize this project.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-outline-variant text-left text-ink-secondary">
                    <th className="px-4 py-2 font-medium">Category</th>
                    <th className="px-4 py-2 font-medium">Severity</th>
                    <th className="px-4 py-2 font-medium">Threshold</th>
                    <th className="px-4 py-2 font-medium text-right">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant">
                  {rules.map((r) => (
                    <tr key={r.category}>
                      <td className="px-4 py-2 font-mono-code text-ink-primary">{r.category}</td>
                      <td className={`px-4 py-2 font-mono-code ${SEVERITY_TEXT_CLASS[r.severity] ?? 'text-ink-secondary'}`}>
                        {r.severity}
                      </td>
                      <td className="px-4 py-2 font-mono-code tabular-nums text-ink-secondary">
                        {r.threshold ?? 1}
                      </td>
                      <td className="px-4 py-2 text-right font-mono-code text-ink-secondary">
                        {r.enabled ? 'enabled' : 'muted'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (activePanel === 'metrics') {
    const m = liveMetrics ?? snapshot?.metrics;
    const rows: Array<[string, number, string?]> = [
      ['Total Runs', m?.runsTotal ?? 0],
      ['Tasks Total', m?.tasksTotal ?? 0],
      ['Tasks Completed', m?.tasksCompleted ?? 0, 'text-ready'],
      ['Tasks Running', m?.tasksRunning ?? 0, 'text-primary'],
      ['Tasks Blocked', m?.tasksBlocked ?? 0, (m?.tasksBlocked ?? 0) > 0 ? 'text-error' : undefined],
      ['Messages', m?.messagesTotal ?? 0],
      ['Conversations', m?.conversationsTotal ?? 0],
      ['Active Swarms', m?.swarmsActive ?? 0],
      ['Blackboard Entries', m?.blackboardEntries ?? 0],
      ['Active Workspaces', m?.workspacesActive ?? 0],
      ['Active Leases', m?.leasesActive ?? 0],
      ['Expired Leases', m?.leasesExpired ?? 0, (m?.leasesExpired ?? 0) > 0 ? 'text-caution' : undefined],
      ['Edit Transactions', m?.transactionsTotal ?? 0],
      ['Pending Approvals', m?.pendingApprovals ?? 0, (m?.pendingApprovals ?? 0) > 0 ? 'text-caution' : undefined],
      ['Outbox Dead Letters', m?.deadLetters ?? 0, (m?.deadLetters ?? 0) > 0 ? 'text-error' : undefined],
      ['Open Alerts', m?.openAlerts ?? 0, (m?.openAlerts ?? 0) > 0 ? 'text-error' : undefined],
      ['Critical Alerts', m?.criticalAlerts ?? 0, (m?.criticalAlerts ?? 0) > 0 ? 'text-error' : undefined],
      ['Alerts Resolved', snapshot?.alertSummary?.totalResolved ?? 0, 'text-ready'],
      ['Missions Total', m?.missionsTotal ?? 0],
      ['Live SSE Subscribers', m?.activeSubscribers ?? 0],
    ];
    return (
      <div className="flex flex-col gap-4">
        {renderPanelError()}
        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">Operational Metrics & Export</h3>
              <p className="text-xs text-ink-secondary">
                Computed directly from live project records; exports are automatically redacted
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadPanelData()}
                disabled={panelLoading}
                className="inline-flex items-center gap-1.5 rounded-md border border-outline-variant bg-surface px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${panelLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => void handleExportSnapshot()}
                disabled={exporting}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {exporting ? 'Exporting…' : 'Export Redacted JSON'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-px bg-outline-variant border-t border-outline-variant">
            {rows.map(([label, value, tone]) => (
              <div key={label} className="bg-surface px-4 py-3 flex flex-col gap-0.5">
                <span className="text-xs text-ink-secondary">{label}</span>
                <span className={`font-mono-code text-base font-semibold tabular-nums ${tone ?? 'text-ink-primary'}`}>
                  {value}
                </span>
              </div>
            ))}
          </div>
          {exportPreview && (
            <div className="p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-primary">Latest redacted export preview</span>
                <button
                  type="button"
                  onClick={() => setExportPreview(null)}
                  className="text-xs text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <pre className="rounded-lg border border-outline-variant bg-surface-low p-3 text-[11px] font-mono-code text-ink-secondary overflow-x-auto max-h-64">
                {exportPreview}
              </pre>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (activePanel === 'missions') {
    return (
      <div className="flex flex-col gap-4">
        {renderPanelError()}
        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">Mission Mode Control</h3>
              <p className="text-xs text-ink-secondary">
                10-stage lifecycle with explicit approval before execution
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadPanelData()}
              disabled={panelLoading}
              className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
            >
              Refresh
            </button>
          </div>
          <form onSubmit={(e) => void handleCreateMission(e)} className="px-4 py-3 border-b border-outline-variant grid grid-cols-1 sm:grid-cols-[1fr_2fr_auto] gap-2 items-end">
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Title
              <input
                type="text"
                value={missionTitle}
                onChange={(e) => setMissionTitle(e.target.value)}
                placeholder="Release readiness audit"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Goal
              <input
                type="text"
                value={missionGoal}
                onChange={(e) => setMissionGoal(e.target.value)}
                placeholder="Audit manifest, verify tests, and produce honest readiness report"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            </label>
            <button
              type="submit"
              disabled={creatingMission || !missionTitle.trim() || !missionGoal.trim()}
              className="rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {creatingMission ? 'Creating…' : 'Create Mission'}
            </button>
          </form>

          {missions.length === 0 ? (
            <div className="p-8 text-center text-xs text-ink-secondary">
              No missions registered for this project yet. Requires `REA_FF_MISSION_MODE=true` for mutations.
            </div>
          ) : (
            <div className="divide-y divide-outline-variant">
              {missions.map((m) => {
                const missionId = safeStr(m['missionId']);
                const status = safeStr(m['status']);
                const stage = safeStr(m['stage'] ?? m['currentStage']);
                const approved = m['approvedAt'] != null || m['approvalGranted'] === true;
                return (
                  <div key={missionId} className="px-4 py-3 flex flex-col gap-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-ink-primary">{safeStr(m['title'], missionId)}</div>
                        <div className="text-xs text-ink-secondary mt-0.5 break-words">{safeStr(m['goal'])}</div>
                        <div className="text-[11px] font-mono-code text-ink-secondary mt-1">
                          {missionId} · stage: {stage} · status: {status} · approval: {approved ? 'granted' : 'pending'}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!approved && status !== 'cancelled' && status !== 'completed' && (
                        <button
                          type="button"
                          disabled={missionBusyId !== null}
                          onClick={() => void handleMissionAction(missionId, 'approve')}
                          className="rounded-md bg-primary text-on-primary px-2.5 py-1 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          Approve
                        </button>
                      )}
                      {status !== 'paused' && status !== 'cancelled' && status !== 'completed' && (
                        <button
                          type="button"
                          disabled={missionBusyId !== null}
                          onClick={() => void handleMissionAction(missionId, 'advance')}
                          className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 cursor-pointer"
                        >
                          Advance
                        </button>
                      )}
                      {status === 'paused' ? (
                        <button
                          type="button"
                          disabled={missionBusyId !== null}
                          onClick={() => void handleMissionAction(missionId, 'resume')}
                          className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 cursor-pointer"
                        >
                          Resume
                        </button>
                      ) : status !== 'cancelled' && status !== 'completed' ? (
                        <button
                          type="button"
                          disabled={missionBusyId !== null}
                          onClick={() => void handleMissionAction(missionId, 'pause')}
                          className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 cursor-pointer"
                        >
                          Pause
                        </button>
                      ) : null}
                      {status !== 'cancelled' && status !== 'completed' && (
                        <>
                          <button
                            type="button"
                            disabled={missionBusyId !== null}
                            onClick={() => void handleMissionAction(missionId, 'complete')}
                            className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 cursor-pointer"
                          >
                            Complete
                          </button>
                          <button
                            type="button"
                            disabled={missionBusyId !== null}
                            onClick={() => void handleMissionAction(missionId, 'cancel')}
                            className="rounded-md border border-error/40 bg-surface px-2.5 py-1 text-xs font-medium text-error hover:bg-error-container/30 disabled:opacity-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  if (activePanel === 'workspaces') {
    return (
      <div className="flex flex-col gap-4">
        {renderPanelError()}
        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">File & Symbol Leases</h3>
              <p className="text-xs text-ink-secondary">Monotonic fencing tokens prevent stale writes</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadPanelData()}
                disabled={panelLoading}
                className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={() => void handleReconcileLeases()}
                disabled={reconciling}
                className="rounded-md bg-primary text-on-primary px-2.5 py-1 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {reconciling ? 'Reconciling…' : 'Reconcile Expired'}
              </button>
            </div>
          </div>
          {leases.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-secondary">No active or historical leases recorded for this project.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-outline-variant text-left text-ink-secondary">
                    <th className="px-4 py-2 font-medium">Resource</th>
                    <th className="px-4 py-2 font-medium">Worker / Task</th>
                    <th className="px-4 py-2 font-medium">Fencing</th>
                    <th className="px-4 py-2 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant">
                  {leases.map((l) => (
                    <tr key={safeStr(l['leaseId'])}>
                      <td className="px-4 py-2 font-mono-code text-ink-primary break-all">
                        {safeStr(l['resourcePath'])}
                        {typeof l['symbolName'] === 'string' && l['symbolName'] ? `#${l['symbolName']}` : ''}
                      </td>
                      <td className="px-4 py-2 font-mono-code text-ink-secondary">
                        {safeStr(l['workerId'])} · {safeStr(l['taskId'])}
                      </td>
                      <td className="px-4 py-2 font-mono-code tabular-nums text-ink-secondary">
                        #{safeStr(l['fencingToken'])}
                      </td>
                      <td className="px-4 py-2 text-right font-mono-code text-ink-secondary">
                        {safeStr(l['status'])}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
            <div className="px-4 py-3 border-b border-outline-variant">
              <h3 className="text-sm font-semibold text-ink-primary">Isolated Workspaces</h3>
            </div>
            {workspaces.length === 0 ? (
              <div className="p-6 text-center text-xs text-ink-secondary">No isolated worker workspaces created yet.</div>
            ) : (
              <div className="divide-y divide-outline-variant">
                {workspaces.map((ws) => (
                  <div key={safeStr(ws['workspaceId'])} className="px-4 py-2.5 text-xs flex flex-col gap-0.5">
                    <div className="font-mono-code font-medium text-ink-primary">{safeStr(ws['workspaceId'])}</div>
                    <div className="text-ink-secondary font-mono-code">
                      worker: {safeStr(ws['workerId'])} · mode: {safeStr(ws['isolationMode'])} · rev: {safeStr(ws['baseRevision'])} · staged: {safeCount(ws['stagedFiles'])} · {safeStr(ws['status'])}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
            <div className="px-4 py-3 border-b border-outline-variant">
              <h3 className="text-sm font-semibold text-ink-primary">Edit Transactions</h3>
            </div>
            {transactions.length === 0 ? (
              <div className="p-6 text-center text-xs text-ink-secondary">No edit transactions submitted yet.</div>
            ) : (
              <div className="divide-y divide-outline-variant">
                {transactions.map((tx) => (
                  <div key={safeStr(tx['txId'] ?? tx['transactionId'])} className="px-4 py-2.5 text-xs flex flex-col gap-0.5">
                    <div className="font-mono-code font-medium text-ink-primary">{safeStr(tx['txId'] ?? tx['transactionId'])}</div>
                    <div className="text-ink-secondary font-mono-code">
                      status: {safeStr(tx['status'])} · base: {safeStr(tx['baseRevision'])} · committed: {safeStr(tx['committedRevision'])}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  if (activePanel === 'repo') {
    const driftFindings = Array.isArray(driftReport?.['findings'])
      ? (driftReport['findings'] as Array<Record<string, unknown>>)
      : Array.isArray(driftReport?.['proposals'])
        ? (driftReport['proposals'] as Array<Record<string, unknown>>)
        : [];
    return (
      <div className="flex flex-col gap-4">
        <div
          role="tablist"
          aria-label="Repository and quality tools"
          className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant w-fit max-w-full"
        >
          {(
            [
              ['index', 'Index & Drift'],
              ['rename', 'Semantic Rename'],
              ['tests', 'Test Generator'],
              ['supply_chain', 'Supply Chain'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={repoSubTool === id}
              onClick={() => setRepoSubTool(id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                repoSubTool === id
                  ? 'bg-surface text-ink-primary shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {repoSubTool !== 'index' ? (
          <WarRoomQualityTools
            tool={repoSubTool}
            client={client}
            authRequired={authRequired}
            onShowSnackbar={onShowSnackbar}
          />
        ) : (
        <>
        {renderPanelError()}
        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">Repository Intelligence & Drift</h3>
              <p className="text-xs text-ink-secondary">Search indexed symbols and inspect architecture drift proposals</p>
            </div>
            <button
              type="button"
              onClick={() => void handleLoadDrift()}
              disabled={panelLoading}
              className="rounded-md border border-outline-variant bg-surface px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
            >
              Run Drift Report
            </button>
          </div>
          <form onSubmit={(e) => void handleRepoSearch(e)} className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Repo Key
              <input
                type="text"
                value={repoKey}
                onChange={(e) => setRepoKey(e.target.value)}
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary w-44"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary flex-1 min-w-[180px]">
              Symbol or Path Query
              <input
                type="text"
                value={repoQuery}
                onChange={(e) => setRepoQuery(e.target.value)}
                placeholder="orchestrator, LeaseManager, AndroidManifest..."
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary"
              />
            </label>
            <button
              type="submit"
              disabled={panelLoading || !repoQuery.trim()}
              className="rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Search Index
            </button>
          </form>

          {repoResults.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-secondary">
              {repoSearched
                ? 'No indexed symbols matched this query. Index the repository first via POST /api/ai/repository/index.'
                : 'Enter a symbol or file query above to search the repository intelligence index.'}
            </div>
          ) : (
            <div className="divide-y divide-outline-variant">
              {repoResults.map((hit, idx) => (
                <div key={`${safeStr(hit['symbolId'] ?? hit['filePath'])}_${idx}`} className="px-4 py-2.5 text-xs">
                  <div className="font-mono-code font-medium text-ink-primary">
                    {safeStr(hit['name'] ?? hit['symbolName'] ?? hit['filePath'])}
                  </div>
                  <div className="text-ink-secondary font-mono-code text-[11px]">
                    {safeStr(hit['filePath'])} · {safeStr(hit['kind'] ?? hit['language'])}
                    {typeof hit['score'] === 'number' ? ` · score ${hit['score'].toFixed(2)}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {driftReport && (
          <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
            <div className="px-4 py-3 border-b border-outline-variant flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-caution shrink-0" />
              <h3 className="text-sm font-semibold text-ink-primary">Architecture Drift Report</h3>
            </div>
            {driftFindings.length === 0 ? (
              <div className="p-6 text-center text-xs text-ink-secondary">
                No drift warnings reported for "{repoKey}".
              </div>
            ) : (
              <div className="divide-y divide-outline-variant">
                {driftFindings.map((item, idx) => (
                  <div key={idx} className="px-4 py-2.5 text-xs">
                    <div className="font-medium text-ink-primary">{safeStr(item['title'] ?? item['type'] ?? item['filePath'])}</div>
                    <div className="text-ink-secondary mt-0.5">{safeStr(item['summary'] ?? item['reason'] ?? item['message'])}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
        </>
        )}
      </div>
    );
  }

  // activePanel === 'knowledge' (Swarms, Blackboard & Layered Memory)
  return (
    <div className="flex flex-col gap-4">
      {renderPanelError()}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink-primary">Task Swarms</h3>
            <span className="text-xs font-mono-code tabular-nums text-ink-secondary">{swarms.length}</span>
          </div>
          {swarms.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-secondary">No temporary task swarms registered yet.</div>
          ) : (
            <div className="divide-y divide-outline-variant">
              {swarms.map((sw) => (
                <div key={safeStr(sw['swarmId'])} className="px-4 py-2.5 text-xs">
                  <div className="font-medium text-ink-primary">{safeStr(sw['title'] ?? sw['swarmId'])}</div>
                  <div className="text-ink-secondary font-mono-code text-[11px]">
                    {safeStr(sw['swarmId'])} · status: {safeStr(sw['status'])} · members: {safeCount(sw['memberRoleIds'] ?? sw['members'])}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink-primary">Project Blackboard</h3>
            <span className="text-xs font-mono-code tabular-nums text-ink-secondary">
              {blackboardEntries.length} entries
              {typeof blackboardSummary?.['conflictCount'] === 'number' &&
              blackboardSummary['conflictCount'] > 0
                ? ` · ${blackboardSummary['conflictCount']} conflicts`
                : ''}
            </span>
          </div>
          {blackboardEntries.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-secondary">No structured blackboard facts posted yet.</div>
          ) : (
            <div className="divide-y divide-outline-variant">
              {blackboardEntries.slice(0, 20).map((entry) => (
                <div key={safeStr(entry['entryId'])} className="px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink-primary">{safeStr(entry['key'] ?? entry['entryType'])}</span>
                    <span aria-hidden="true" className="text-ink-secondary">·</span>
                    <span className="font-mono-code text-[11px] text-ink-secondary">{safeStr(entry['status'])}</span>
                  </div>
                  <div className="text-ink-secondary mt-0.5 break-words">{safeStr(entry['summary'] ?? entry['value'])}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-ink-secondary shrink-0" />
            <h3 className="text-sm font-semibold text-ink-primary">Layered Project Memory</h3>
          </div>
          <form onSubmit={(e) => void handleMemorySearch(e)} className="flex items-center gap-2">
            <input
              type="text"
              value={memoryQuery}
              onChange={(e) => setMemoryQuery(e.target.value)}
              placeholder="Search memory..."
              aria-label="Search layered memory"
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1 text-xs text-ink-primary w-40 sm:w-52"
            />
            <button
              type="submit"
              disabled={panelLoading}
              className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
            >
              Search
            </button>
          </form>
        </div>
        {memories.length === 0 ? (
          <div className="p-6 text-center text-xs text-ink-secondary">
            No layered memories stored for this project yet. Completed Workforce V2 runs automatically record task summaries here.
          </div>
        ) : (
          <div className="divide-y divide-outline-variant">
            {memories.map((mem, idx) => (
              <div key={`${safeStr(mem['memoryId'] ?? mem['key'])}_${idx}`} className="px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium text-ink-primary">{safeStr(mem['title'] ?? mem['key'])}</span>
                  <span aria-hidden="true" className="text-ink-secondary">·</span>
                  <span className="font-mono-code text-[11px] text-ink-secondary">{safeStr(mem['memoryClass'])}</span>
                  <span aria-hidden="true" className="text-ink-secondary">·</span>
                  <span className="font-mono-code text-[11px] text-ink-secondary">
                    {safeStr(mem['verificationStatus'])}
                  </span>
                </div>
                <p className="text-ink-secondary mt-0.5 break-words">{safeStr(mem['content'])}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
