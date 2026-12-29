import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  FlaskConical,
  HardDrive,
  Info,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { LogLevel, TestingLabCaseResult, TestingLabRunReport } from '../core/models';
import {
  REA_NATIVE_PLUGIN_IDS,
  summarizePluginHealth,
  type CapabilityState,
  type ReaNativePluginId,
} from '../core/providers';
import { inspectCapabilities } from '../core/capabilities';
import { downloadTextFile, formatByteSize, formatTimeMs } from '../core/format';
import { APP_BUILD_INFO } from '../core/security';
import { buildLocalDiagnosticBundle } from '../engines/reliabilityEngine';
import { buildPluginDiagnosticsFromRegistry } from '../features/localExecution/androidReliability';
import {
  buildTestingLabReportExport,
  runTestingLabSuite,
  TESTING_LAB_DISCLAIMER,
} from '../engines/testingLabEngine';
import { useAppState } from '../state/AppStateContext';
import {
  ConfirmDialog,
  EmptyState,
  FilterChip,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

type DiagnosticsTab = 'LOGS' | 'TESTING_LAB' | 'STORAGE' | 'NATIVE_PLUGINS';

const DIAGNOSTICS_TABS: readonly {
  id: DiagnosticsTab;
  label: string;
  icon: typeof Terminal;
}[] = [
  { id: 'LOGS', label: 'Logs & Crash', icon: Terminal },
  { id: 'NATIVE_PLUGINS', label: 'Native Plugins', icon: Cpu },
  { id: 'TESTING_LAB', label: 'Testing Lab', icon: FlaskConical },
  { id: 'STORAGE', label: 'Storage & Cache', icon: HardDrive },
];

function pluginStateTone(state: CapabilityState): 'ready' | 'caution' | 'error' | 'info' | 'secondary' {
  switch (state) {
    case 'READY':
      return 'ready';
    case 'DEGRADED':
    case 'PERMISSION_REQUIRED':
      return 'caution';
    case 'CHECKING':
      return 'info';
    case 'ERROR':
    case 'UNAVAILABLE':
      return 'error';
    case 'UNSUPPORTED_PLATFORM':
      return 'secondary';
  }
}

const LEVEL_FILTERS: ('ALL' | LogLevel)[] = ['ALL', 'DEBUG', 'INFO', 'WARN', 'ERROR'];
const LAB_FILTERS: ('ALL' | 'PASS' | 'FAIL')[] = ['ALL', 'PASS', 'FAIL'];

function levelTone(level: LogLevel): 'secondary' | 'info' | 'caution' | 'error' {
  switch (level) {
    case 'DEBUG':
      return 'secondary';
    case 'INFO':
      return 'info';
    case 'WARN':
      return 'caution';
    case 'ERROR':
      return 'error';
  }
}

export function DiagnosticsScreen({
  initialTab = 'LOGS',
}: {
  initialTab?: DiagnosticsTab;
}) {
  const {
    settings,
    logs,
    crashReport,
    clearCrashReport,
    lastOperation,
    selectedProjectId,
    storageSummary,
    detailedStorageStats,
    refreshStorage,
    clearDerivedCaches,
    goBack,
    appendLog,
    clearLogs,
    showSnackbar,
    pluginHealth,
    pluginHealthChecking,
    refreshPluginHealth,
    retryPluginHealth,
  } = useAppState();

  const [activeTab, setActiveTab] = useState<DiagnosticsTab>(initialTab);
  const tabButtonRefs = useRef<Partial<Record<DiagnosticsTab, HTMLButtonElement | null>>>({});
  const [levelFilter, setLevelFilter] = useState<'ALL' | LogLevel>('ALL');
  const [clearLogsOpen, setClearLogsOpen] = useState(false);
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const [refreshingStats, setRefreshingStats] = useState(false);

  // Testing Lab state
  const [labRunning, setLabRunning] = useState(false);
  const [labReport, setLabReport] = useState<TestingLabRunReport | null>(null);
  const [labFilter, setLabFilter] = useState<'ALL' | 'PASS' | 'FAIL'>('ALL');
  const [expandedTestIds, setExpandedTestIds] = useState<Record<string, boolean>>({});

  const [retryingPluginId, setRetryingPluginId] = useState<ReaNativePluginId | null>(null);

  useEffect(() => {
    if (activeTab === 'STORAGE') {
      void refreshStorage();
    } else if (activeTab === 'NATIVE_PLUGINS') {
      void refreshPluginHealth({ force: false });
    }
  }, [activeTab, refreshStorage, refreshPluginHealth]);

  const pluginSummary = useMemo(() => summarizePluginHealth(pluginHealth), [pluginHealth]);
  const sanitizedPluginDiagnostics = useMemo(
    () =>
      buildPluginDiagnosticsFromRegistry({
        registry: pluginHealth,
        androidApiLevel: null,
        appVersion: `${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode})`,
      }),
    [pluginHealth],
  );

  const handleRetryPlugin = async (pluginId: ReaNativePluginId) => {
    setRetryingPluginId(pluginId);
    try {
      await retryPluginHealth(pluginId);
      showSnackbar(`Rechecked ${pluginId}.`);
    } finally {
      setRetryingPluginId(null);
    }
  };

  const filteredLogs = useMemo(
    () => (levelFilter === 'ALL' ? logs : logs.filter((l) => l.level === levelFilter)),
    [logs, levelFilter],
  );

  const filteredLabResults = useMemo<TestingLabCaseResult[]>(() => {
    if (!labReport) return [];
    if (labFilter === 'ALL') return labReport.results;
    return labReport.results.filter((r) => r.outcome === labFilter);
  }, [labReport, labFilter]);

  const handleSelfCheck = () => {
    const entry = appendLog(
      'WARN',
      'RedactionSelfCheck',
      'Verify redaction: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c api_key=sk-test-secret123 user=analyst@example.com path=/Users/dev/keystore.jks',
      `SELF-${Date.now().toString(36).toUpperCase()}`,
    );
    if (entry) {
      showSnackbar(`Self-check logged (${entry.redactionsApplied} sensitive tokens redacted).`);
    } else {
      showSnackbar('Logging is currently paused or filtered above WARN.');
    }
  };

  const handleExportLogs = () => {
    const text = filteredLogs
      .map(
        (l) =>
          `[${formatTimeMs(l.timestampEpochMs)}] [${l.level}] [${l.tag}]${l.diagnosticId ? ` [${l.diagnosticId}]` : ''} ${l.message}${l.redactionsApplied > 0 ? ` (redacted×${l.redactionsApplied})` : ''}`,
      )
      .join('\n');
    downloadTextFile('apk_inspector_diagnostics.log', text);
    showSnackbar(`Exported ${filteredLogs.length} redacted log entries.`);
  };

  const handleExportBundle = () => {
    const bundle = buildLocalDiagnosticBundle({
      versionName: APP_BUILD_INFO.versionName,
      versionCode: APP_BUILD_INFO.versionCode,
      buildMode: 'production',
      storageSummary: storageSummary ?? {
        workspacePathLabel: 'IndexedDB / Local Browser Sandbox (local-only, no cloud sync)',
        availableBytes: 0,
        usedWorkspaceBytes: 0,
        usedDiagnosticsBytes: 0,
        isWritable: typeof indexedDB !== 'undefined',
      },
      capabilities: inspectCapabilities(),
      logs,
      recentError: crashReport?.redactedMessage ?? null,
      lastOperation,
      lastProjectId: selectedProjectId,
      sourceBlobsBytes: detailedStorageStats?.sourceBlobsBytes,
      derivedCacheBytes: detailedStorageStats?.derivedCacheBytes,
      derivedCacheEntries: detailedStorageStats?.derivedCacheEntries,
      crashReport: crashReport
        ? {
            diagnosticId: crashReport.diagnosticId,
            exceptionType: crashReport.exceptionType,
            errorCode: crashReport.errorCode,
            sourceStage: crashReport.sourceStage,
            redactedMessage: crashReport.redactedMessage,
            redactedStack: crashReport.redactedStack,
            timestampEpochMs: crashReport.timestampEpochMs,
          }
        : null,
    });
    downloadTextFile(
      `rea_diagnostic_bundle_v${APP_BUILD_INFO.versionName}.json`,
      JSON.stringify(bundle, null, 2),
      'application/json',
    );
    showSnackbar('Exported redacted diagnostic bundle (JSON).');
  };

  const handleRunLab = async () => {
    if (labRunning) return;
    setLabRunning(true);
    try {
      const report = await runTestingLabSuite({ environment: 'BROWSER_WEB' });
      setLabReport(report);
      appendLog(
        report.failedCount > 0 ? 'WARN' : 'INFO',
        'TestingLab',
        `Completed TEST_FIXTURE suite: ${report.passedCount} passed, ${report.failedCount} failed, ${report.skippedCount} skipped in ${report.totalDurationMs} ms.`,
        `LAB-${Date.now().toString(36).toUpperCase()}`,
      );
      showSnackbar(
        `Testing Lab finished: ${report.passedCount}/${report.results.length} fixture checks passed.`,
      );
    } finally {
      setLabRunning(false);
    }
  };

  const handleExportLabReport = () => {
    if (!labReport) return;
    downloadTextFile(
      `rea_testing_lab_report_v${APP_BUILD_INFO.versionName}.json`,
      buildTestingLabReportExport(labReport),
      'application/json',
    );
    showSnackbar('Exported Testing Lab report (TEST_FIXTURE JSON).');
  };

  const handleRefreshStats = async () => {
    setRefreshingStats(true);
    try {
      await refreshStorage();
      showSnackbar('Storage statistics refreshed.');
    } finally {
      setRefreshingStats(false);
    }
  };

  const toggleExpandTest = (testId: string) => {
    setExpandedTestIds((prev) => ({ ...prev, [testId]: !prev[testId] }));
  };

  return (
    <div className="h-full min-h-0 bg-canvas flex flex-col overflow-hidden">
      <SubScreenTopBar
        title="Diagnostics & Testing Lab"
        subtitle={`v${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode}) • Local-only redacted diagnostics & fixture runner`}
        onBack={goBack}
      />

      <div className="rea-enter flex-1 min-h-0 overflow-y-auto p-4 pb-24 max-w-4xl w-full mx-auto flex flex-col gap-3.5">
        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Diagnostics sections"
          onKeyDown={(e) => {
            const idx = DIAGNOSTICS_TABS.findIndex((t) => t.id === activeTab);
            let nextIdx = -1;
            if (e.key === 'ArrowRight') nextIdx = (idx + 1) % DIAGNOSTICS_TABS.length;
            else if (e.key === 'ArrowLeft')
              nextIdx = (idx - 1 + DIAGNOSTICS_TABS.length) % DIAGNOSTICS_TABS.length;
            else if (e.key === 'Home') nextIdx = 0;
            else if (e.key === 'End') nextIdx = DIAGNOSTICS_TABS.length - 1;
            if (nextIdx >= 0) {
              e.preventDefault();
              const nextTab = DIAGNOSTICS_TABS[nextIdx].id;
              setActiveTab(nextTab);
              tabButtonRefs.current[nextTab]?.focus();
            }
          }}
          className="shrink-0 flex items-center gap-1.5 overflow-x-auto pb-2 border-b border-outline-variant/60"
        >
          {DIAGNOSTICS_TABS.map(({ id, label, icon: Icon }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabButtonRefs.current[id] = el;
                }}
                id={`diag-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`diag-panel-${id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(id)}
                className={`rea-press h-9 px-3.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                  selected
                    ? 'bg-primary-container text-on-primary-container rea-surface-card'
                    : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            );
          })}
        </div>

        {/* LOGS & CRASH TAB */}
        {activeTab === 'LOGS' && (
          <div
            key="LOGS"
            role="tabpanel"
            id="diag-panel-LOGS"
            aria-labelledby="diag-tab-LOGS"
            className="rea-enter flex flex-col gap-3.5"
          >
            {!settings.loggingEnabled && (
              <div className="rounded-xl border border-caution/40 bg-caution-container/30 px-3.5 py-2.5 flex items-center gap-2 text-xs text-caution">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Local diagnostic logging is paused in Settings.</span>
              </div>
            )}

            {crashReport && (
              <div className="rounded-xl border border-error/45 bg-error-container p-3.5 flex flex-col gap-2 text-on-error-container">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-mono-code font-semibold">
                  <span>
                    Last Unhandled Error ({crashReport.exceptionType}
                    {crashReport.errorCode ? ` • ${crashReport.errorCode}` : ''})
                  </span>
                  <div className="flex items-center gap-2">
                    <span>{crashReport.diagnosticId}</span>
                    <button
                      type="button"
                      onClick={clearCrashReport}
                      className="underline text-[11px] font-sans font-medium hover:opacity-80"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
                <p className="text-xs font-mono-code break-words">{crashReport.redactedMessage}</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono-code opacity-85">
                  {crashReport.sourceStage && <span>stage={crashReport.sourceStage}</span>}
                  {crashReport.appVersion && <span>app={crashReport.appVersion}</span>}
                  {crashReport.projectId && <span>project={crashReport.projectId}</span>}
                  {crashReport.lastOperation && <span>lastOp={crashReport.lastOperation}</span>}
                  <span>{formatTimeMs(crashReport.timestampEpochMs)}</span>
                </div>
                {crashReport.redactedStack && (
                  <details className="text-[10px] font-mono-code">
                    <summary className="cursor-pointer font-sans font-medium">
                      View redacted stack trace
                    </summary>
                    <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg bg-canvas/40 p-2 whitespace-pre-wrap break-words">
                      {crashReport.redactedStack}
                    </pre>
                  </details>
                )}
              </div>
            )}

            <div className="shrink-0 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSelfCheck}
                className="rea-btn rea-btn-primary h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 flex items-center gap-1.5 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" /> Run Self-Check
              </button>
              <button
                type="button"
                onClick={handleExportBundle}
                className="rea-btn h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" /> Export Bundle (JSON)
              </button>
              <button
                type="button"
                disabled={filteredLogs.length === 0}
                onClick={handleExportLogs}
                className="rea-btn h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" /> Export Logs
              </button>
              <button
                type="button"
                disabled={logs.length === 0}
                onClick={() => setClearLogsOpen(true)}
                className="rea-btn h-9 px-3.5 rounded-lg border border-outline-variant text-xs font-medium text-ink-secondary hover:text-error hover:bg-error-container/30 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" /> Clear
              </button>
            </div>

            <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto pb-1">
              {LEVEL_FILTERS.map((lvl) => (
                <FilterChip
                  key={lvl}
                  label={lvl}
                  selected={levelFilter === lvl}
                  onClick={() => setLevelFilter(lvl)}
                />
              ))}
            </div>

            {filteredLogs.length === 0 ? (
              <EmptyState
                icon={<Terminal className="h-6 w-6" />}
                title="No diagnostic entries"
                body="Run the redaction self-check, execute the Testing Lab, or perform an APK import/extraction to populate local diagnostic logs."
              />
            ) : (
              <div className="flex flex-col gap-2">
                {filteredLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <StatusChip label={entry.level} tone={levelTone(entry.level)} />
                        <span className="text-xs font-mono-code font-semibold text-ink-primary">
                          {entry.tag}
                        </span>
                        {entry.diagnosticId && (
                          <span className="text-[10px] font-mono-code text-ink-secondary">
                            {entry.diagnosticId}
                          </span>
                        )}
                        {entry.redactionsApplied > 0 && (
                          <StatusChip label={`Redacted ×${entry.redactionsApplied}`} tone="ready" />
                        )}
                      </div>
                      <span className="text-[10px] font-mono-code text-ink-secondary">
                        {formatTimeMs(entry.timestampEpochMs)}
                      </span>
                    </div>
                    <p className="text-xs font-mono-code text-ink-secondary break-words whitespace-pre-wrap">
                      {entry.message}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* NATIVE PLUGINS TAB */}
        {activeTab === 'NATIVE_PLUGINS' && (
          <div
            key="NATIVE_PLUGINS"
            role="tabpanel"
            id="diag-panel-NATIVE_PLUGINS"
            aria-labelledby="diag-tab-NATIVE_PLUGINS"
            className="rea-enter flex flex-col gap-3.5"
          >
            <div className="rounded-xl border border-caution/40 bg-caution-container/25 p-3.5 flex items-start gap-2.5 text-xs text-caution">
              <Info className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold">
                    {pluginHealth?.activeEngine === 'NATIVE_ANDROID_HOST'
                      ? 'Independent Native Android Plugin Probes'
                      : 'Browser Sandbox Mode — Native Plugins Unavailable'}
                  </span>
                  <StatusChip
                    label={pluginHealth?.activeEngine ?? 'CHECKING'}
                    tone={pluginHealth?.activeEngine === 'NATIVE_ANDROID_HOST' ? 'ready' : 'secondary'}
                  />
                </div>
                <p className="text-ink-primary/90 leading-relaxed">
                  Each Capacitor plugin is checked independently with its own read-only{' '}
                  <code className="font-mono-code">checkHealth()</code> probe and timeout. A generic host
                  handshake never marks unprobed plugins as ready.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-code text-ink-secondary tabular-nums">
                <span>READY: {pluginSummary.ready}</span>
                <span>DEGRADED: {pluginSummary.degraded}</span>
                <span>PERM: {pluginSummary.permissionRequired}</span>
                <span>UNAVAILABLE: {pluginSummary.unavailable}</span>
                <span>ERROR: {pluginSummary.error}</span>
              </div>
              <button
                type="button"
                disabled={pluginHealthChecking}
                onClick={() => void refreshPluginHealth({ force: true })}
                className="rea-btn h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${pluginHealthChecking ? 'animate-spin' : ''}`} />
                {pluginHealthChecking ? 'Checking…' : 'Refresh All'}
              </button>
            </div>

            <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-mono-code text-ink-secondary tabular-nums">
              <span>app={sanitizedPluginDiagnostics.appVersion}</span>
              <span>
                api={sanitizedPluginDiagnostics.androidApiLevel ?? 'n/a'}
              </span>
              <span>
                bridge={sanitizedPluginDiagnostics.bridgeConnected ? 'connected' : 'disconnected'}
              </span>
              <span>deviceIds=excluded</span>
            </div>

            <div className="rea-stagger grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {REA_NATIVE_PLUGIN_IDS.map((pluginId) => {
                const health = pluginHealth?.plugins[pluginId];
                const state: CapabilityState = health?.state ?? 'CHECKING';
                const isRetrying = retryingPluginId === pluginId;
                return (
                  <div
                    key={pluginId}
                    className="rea-surface-card rea-card-hover rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono-code text-xs font-semibold text-ink-primary truncate">
                          {pluginId}
                        </div>
                        <div className="text-[10px] font-mono-code text-ink-secondary">
                          {health?.pluginVersion ? `v${health.pluginVersion}` : 'version n/a'}
                          {health?.contractVersion ? ` • contract v${health.contractVersion}` : ''}
                          {health?.durationMs !== null && health?.durationMs !== undefined
                            ? ` • ${health.durationMs}ms`
                            : ''}
                        </div>
                      </div>
                      <StatusChip label={state} tone={pluginStateTone(state)} />
                    </div>
                    <p className="text-xs text-ink-secondary leading-relaxed">
                      {health?.safeMessage ?? 'Waiting for initial plugin health probe.'}
                    </p>
                    {health?.reasonCode && (
                      <div className="text-[10px] font-mono-code text-caution">
                        reason={health.reasonCode}
                      </div>
                    )}
                    {(() => {
                      const diag = sanitizedPluginDiagnostics.plugins.find((d) => d.pluginId === pluginId);
                      if (!diag) return null;
                      return (
                        <div className="text-[10px] font-mono-code text-ink-secondary flex flex-wrap gap-x-3 gap-y-0.5">
                          <span>registered={diag.registered ? 'yes' : 'no'}</span>
                          <span>perm={diag.permissionState}</span>
                          {diag.lastSuccessfulInvocationIso && (
                            <span>lastOk={diag.lastSuccessfulInvocationIso.slice(11, 19)}Z</span>
                          )}
                          {diag.lastError && <span className="text-error">lastErr={diag.lastError}</span>}
                        </div>
                      );
                    })()}
                    {health && health.supportedOperations.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {health.supportedOperations.map((op) => (
                          <span
                            key={op}
                            className="px-1.5 py-0.5 rounded bg-surface-container text-[10px] font-mono-code text-ink-secondary"
                          >
                            {op}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-outline-variant/50 mt-auto">
                      <span className="text-[10px] font-mono-code text-ink-secondary truncate">
                        {health?.checkedAtEpochMs ? formatTimeMs(health.checkedAtEpochMs) : 'Not checked'}
                      </span>
                      <button
                        type="button"
                        disabled={isRetrying || pluginHealthChecking}
                        onClick={() => void handleRetryPlugin(pluginId)}
                        className="h-8 px-2.5 rounded-lg border border-outline-variant text-[11px] font-medium text-ink-primary hover:bg-surface-container disabled:opacity-45 flex items-center gap-1"
                      >
                        <RefreshCw className={`h-3 w-3 ${isRetrying ? 'animate-spin' : ''}`} />
                        Retry
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TESTING LAB TAB */}
        {activeTab === 'TESTING_LAB' && (
          <div
            key="TESTING_LAB"
            role="tabpanel"
            id="diag-panel-TESTING_LAB"
            aria-labelledby="diag-tab-TESTING_LAB"
            className="rea-enter flex flex-col gap-3.5"
          >
            <div className="shrink-0 rounded-xl border border-caution/45 bg-caution-container/25 p-3.5 flex items-start gap-2.5 text-xs text-caution">
              <Info className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold">Deterministic Test Fixtures Only</span>
                  <StatusChip label="TEST_FIXTURE" tone="caution" />
                </div>
                <p className="text-ink-primary/90 leading-relaxed">{TESTING_LAB_DISCLAIMER}</p>
              </div>
            </div>

            <div className="shrink-0 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={labRunning}
                onClick={handleRunLab}
                className="rea-btn rea-btn-primary h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                {labRunning ? 'Running Suite…' : 'Run All Tests'}
              </button>
              <button
                type="button"
                disabled={!labReport}
                onClick={handleExportLabReport}
                className="rea-btn h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" /> Export Report (JSON)
              </button>
            </div>

            {labReport ? (
              <>
                <div className="rea-stagger shrink-0 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-0.5">
                    <span className="text-[10px] font-mono-code text-ink-secondary">PASSED</span>
                    <span className="text-lg font-mono-code font-bold text-ready tabular-nums">
                      {labReport.passedCount}
                    </span>
                  </div>
                  <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-0.5">
                    <span className="text-[10px] font-mono-code text-ink-secondary">FAILED</span>
                    <span
                      className={`text-lg font-mono-code font-bold tabular-nums ${
                        labReport.failedCount > 0 ? 'text-error' : 'text-ink-primary'
                      }`}
                    >
                      {labReport.failedCount}
                    </span>
                  </div>
                  <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-0.5">
                    <span className="text-[10px] font-mono-code text-ink-secondary">SKIPPED</span>
                    <span className="text-lg font-mono-code font-bold text-ink-primary tabular-nums">
                      {labReport.skippedCount}
                    </span>
                  </div>
                  <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-0.5">
                    <span className="text-[10px] font-mono-code text-ink-secondary">DURATION</span>
                    <span className="text-lg font-mono-code font-bold text-ink-primary tabular-nums">
                      {labReport.totalDurationMs} ms
                    </span>
                  </div>
                </div>

                <div className="shrink-0 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    {LAB_FILTERS.map((f) => (
                      <FilterChip
                        key={f}
                        label={f}
                        selected={labFilter === f}
                        onClick={() => setLabFilter(f)}
                      />
                    ))}
                  </div>
                  <span className="text-[11px] font-mono-code text-ink-secondary">
                    Runner v{labReport.runnerVersion} • {labReport.environment}
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  {filteredLabResults.map((res) => {
                    const expanded = Boolean(expandedTestIds[res.testId]);
                    const tone =
                      res.outcome === 'PASS'
                        ? 'ready'
                        : res.outcome === 'FAIL'
                        ? 'error'
                        : 'secondary';
                    return (
                      <div
                        key={res.testId}
                        className="rounded-xl border border-outline-variant bg-surface-low overflow-hidden"
                      >
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => toggleExpandTest(res.testId)}
                          className="w-full p-3 text-left flex items-center justify-between gap-2 hover:bg-surface-container/60 transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            {res.outcome === 'PASS' ? (
                              <CheckCircle2 className="h-4 w-4 text-ready shrink-0" />
                            ) : (
                              <XCircle className="h-4 w-4 text-error shrink-0" />
                            )}
                            <span className="text-xs font-semibold text-ink-primary">
                              {res.title}
                            </span>
                            <StatusChip label={res.outcome} tone={tone} />
                            <StatusChip label={res.evidenceType} tone="caution" />
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono-code text-ink-secondary">
                            <span>{res.durationMs.toFixed(1)} ms</span>
                            {expanded ? (
                              <ChevronUp className="h-4 w-4" />
                            ) : (
                              <ChevronDown className="h-4 w-4" />
                            )}
                          </div>
                        </button>
                        {expanded && (
                          <div className="px-3 pb-3 pt-2 border-t border-outline-variant/60 flex flex-col gap-1.5 text-[11px] font-mono-code text-ink-secondary">
                            <div className="flex flex-wrap gap-x-4 gap-y-1">
                              <span>id={res.testId}</span>
                              <span>v{res.testVersion}</span>
                              <span>category={res.category}</span>
                              <span>env={res.environment}</span>
                            </div>
                            <div className="break-all">
                              fixture={res.fixtureId} • sha256={res.fixtureSha256}
                            </div>
                            <div>
                              started={res.startedAtIso} • ended={res.endedAtIso}
                            </div>
                            {res.diagnostic && (
                              <div className="text-error break-words">
                                diagnostic: {res.diagnostic}
                              </div>
                            )}
                            <ul className="list-disc list-inside text-ink-primary/90 pt-0.5 space-y-0.5">
                              {res.logs.map((line, i) => (
                                <li key={i} className="break-words">
                                  {line}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <EmptyState
                icon={<FlaskConical className="h-6 w-6" />}
                title="Testing Lab Ready"
                body="Run the deterministic in-memory suite to verify path traversal caps, zip integrity, ELF/SQLite guards, secret redaction, SARIF 2.1.0 export, editor read-only rules, and native bridge fail-closed boundaries."
              />
            )}
          </div>
        )}

        {/* STORAGE & CACHE TAB */}
        {activeTab === 'STORAGE' && (
          <div
            key="STORAGE"
            role="tabpanel"
            id="diag-panel-STORAGE"
            aria-labelledby="diag-tab-STORAGE"
            className="rea-enter flex flex-col gap-3.5"
          >
            <div className="rounded-xl border border-caution/40 bg-caution-container/25 p-3.5 flex items-start gap-2.5 text-xs text-caution">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p className="text-ink-primary/90 leading-relaxed">
                {detailedStorageStats?.evictionWarning ??
                  'Browser storage is local-only and can be cleared by the OS or browser under disk pressure. Export important reports and backups regularly.'}
              </p>
            </div>

            <div className="rea-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-0.5">
                <span className="text-[10px] font-mono-code text-ink-secondary">
                  ORIGINAL APK BLOBS
                </span>
                <span className="text-base font-mono-code font-bold text-ink-primary tabular-nums">
                  {formatByteSize(detailedStorageStats?.sourceBlobsBytes ?? 0)}
                </span>
                <span className="text-[11px] text-ink-secondary tabular-nums">
                  {detailedStorageStats?.sourceBlobsCount ?? 0} archived source(s)
                </span>
              </div>
              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-0.5">
                <span className="text-[10px] font-mono-code text-ink-secondary">
                  DERIVED CACHES
                </span>
                <span className="text-base font-mono-code font-bold text-ink-primary tabular-nums">
                  {formatByteSize(detailedStorageStats?.derivedCacheBytes ?? 0)}
                </span>
                <span className="text-[11px] text-ink-secondary tabular-nums">
                  {detailedStorageStats?.derivedCacheEntries ?? 0} cached item(s)
                </span>
              </div>
              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-0.5">
                <span className="text-[10px] font-mono-code text-ink-secondary">
                  DIAGNOSTIC LOGS
                </span>
                <span className="text-base font-mono-code font-bold text-ink-primary tabular-nums">
                  {formatByteSize(detailedStorageStats?.usedDiagnosticsBytes ?? 0)}
                </span>
                <span className="text-[11px] text-ink-secondary tabular-nums">
                  {logs.length} stored log(s)
                </span>
              </div>
              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-0.5">
                <span className="text-[10px] font-mono-code text-ink-secondary">
                  EST. AVAILABLE QUOTA
                </span>
                <span className="text-base font-mono-code font-bold text-ready tabular-nums">
                  {formatByteSize(detailedStorageStats?.availableBytes ?? 0)}
                </span>
                <span className="text-[11px] text-ink-secondary">
                  {detailedStorageStats?.isWritable ? 'IndexedDB writable' : 'Storage unavailable'}
                </span>
              </div>
            </div>

            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <div className="text-sm font-semibold text-ink-primary">Derived Cache Controls</div>
                <p className="text-xs text-ink-secondary">
                  Clears extracted artifacts and decompiler caches only. Original immutable APK archives, project metadata, editor working-copy revisions, settings, and logs stay untouched.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={refreshingStats}
                  onClick={handleRefreshStats}
                  className="rea-btn h-9 px-3.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingStats ? 'animate-spin' : ''}`} />
                  Refresh Stats
                </button>
                <button
                  type="button"
                  onClick={() => setClearCacheOpen(true)}
                  className="rea-btn h-9 px-3.5 rounded-lg border border-caution/50 bg-caution-container/30 text-xs font-semibold text-caution hover:opacity-90 flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Clear Derived Cache
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={clearLogsOpen}
        title="Clear Diagnostic Logs?"
        body="This permanently removes all locally stored diagnostic log entries and the saved crash report from this browser."
        confirmLabel="Clear Logs"
        onConfirm={() => {
          setClearLogsOpen(false);
          clearLogs();
        }}
        onCancel={() => setClearLogsOpen(false)}
      />

      <ConfirmDialog
        open={clearCacheOpen}
        title="Clear Derived Caches?"
        body="This clears cached extracted files and decompiler outputs to reclaim browser storage. Original imported APK archives, project records, editor working copies, and diagnostic logs remain untouched. Projects can be re-extracted anytime."
        confirmLabel="Clear Cache"
        onConfirm={async () => {
          setClearCacheOpen(false);
          await clearDerivedCaches();
        }}
        onCancel={() => setClearCacheOpen(false)}
      />
    </div>
  );
}
