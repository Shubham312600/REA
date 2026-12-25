import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { LogLevel } from '../core/models';
import { downloadTextFile, formatTimeMs } from '../core/format';
import { useAppState } from '../state/AppStateContext';
import {
  ConfirmDialog,
  EmptyState,
  FilterChip,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

const LEVEL_FILTERS: ('ALL' | LogLevel)[] = ['ALL', 'DEBUG', 'INFO', 'WARN', 'ERROR'];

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

export function DiagnosticsScreen() {
  const {
    settings,
    logs,
    crashReport,
    goBack,
    appendLog,
    clearLogs,
    showSnackbar,
  } = useAppState();

  const [levelFilter, setLevelFilter] = useState<'ALL' | LogLevel>('ALL');
  const [clearOpen, setClearOpen] = useState(false);

  const filtered = useMemo(
    () => (levelFilter === 'ALL' ? logs : logs.filter((l) => l.level === levelFilter)),
    [logs, levelFilter],
  );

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

  const handleExport = () => {
    const text = filtered
      .map(
        (l) =>
          `[${formatTimeMs(l.timestampEpochMs)}] [${l.level}] [${l.tag}]${l.diagnosticId ? ` [${l.diagnosticId}]` : ''} ${l.message}${l.redactionsApplied > 0 ? ` (redacted×${l.redactionsApplied})` : ''}`,
      )
      .join('\n');
    downloadTextFile('apk_inspector_diagnostics.log', text);
    showSnackbar(`Exported ${filtered.length} redacted log entries.`);
  };

  return (
    <div className="min-h-full bg-canvas flex flex-col">
      <SubScreenTopBar
        title="Diagnostics Console"
        subtitle="Locally stored, automatically redacted operational logs"
        onBack={goBack}
      />

      <div className="flex-1 overflow-y-auto p-4 pb-24 max-w-4xl w-full mx-auto flex flex-col gap-3.5">
        {!settings.loggingEnabled && (
          <div className="rounded-xl border border-caution/40 bg-caution-container/30 px-3.5 py-2.5 flex items-center gap-2 text-xs text-caution">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Local diagnostic logging is paused in Settings.</span>
          </div>
        )}

        {crashReport && (
          <div className="rounded-xl border border-error/45 bg-error-container p-3.5 flex flex-col gap-1 text-on-error-container">
            <div className="flex items-center justify-between gap-2 text-xs font-mono-code font-semibold">
              <span>Last Unhandled Error ({crashReport.exceptionType})</span>
              <span>{crashReport.diagnosticId}</span>
            </div>
            <p className="text-xs font-mono-code">{crashReport.redactedMessage}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSelfCheck}
            className="h-9 px-3.5 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90 flex items-center gap-1.5"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> Run Self-Check
          </button>
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleExport}
            className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-40 flex items-center gap-1.5"
          >
            <Download className="h-3.5 w-3.5" /> Export Logs
          </button>
          <button
            type="button"
            disabled={logs.length === 0}
            onClick={() => setClearOpen(true)}
            className="h-9 px-3.5 rounded-lg border border-outline-variant text-xs font-medium text-ink-secondary hover:text-error hover:bg-error-container/30 disabled:opacity-40 flex items-center gap-1.5"
          >
            <Trash2 className="h-3.5 w-3.5" /> Clear
          </button>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {LEVEL_FILTERS.map((lvl) => (
            <FilterChip
              key={lvl}
              label={lvl}
              selected={levelFilter === lvl}
              onClick={() => setLevelFilter(lvl)}
            />
          ))}
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<Terminal className="h-6 w-6" />}
            title="No diagnostic entries"
            body="Run the redaction self-check or perform an APK import/extraction to populate local diagnostic logs."
          />
        ) : (
          <div className="flex flex-col gap-2">
            {filtered.map((entry) => (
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

      <ConfirmDialog
        open={clearOpen}
        title="Clear Diagnostic Logs?"
        body="This permanently removes all locally stored diagnostic log entries from this browser."
        confirmLabel="Clear Logs"
        onConfirm={() => {
          setClearOpen(false);
          clearLogs();
        }}
        onCancel={() => setClearOpen(false)}
      />
    </div>
  );
}
