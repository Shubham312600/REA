import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Download,
  Filter,
  GitBranch,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  EvidenceOrigin,
  RuntimeEvent,
  RuntimeEventCategory,
  RuntimeProvenance,
} from '../core/models';
import { downloadTextFile, formatTimeMs } from '../core/format';
import { localStore } from '../core/storage';
import {
  computeTextSha256Hex,
  parseImportedRuntimeLog,
  type ImportedRuntimeLogResult,
} from '../engines/runtimeEvidenceEngine';
import {
  countEventsByOrigin,
  EVIDENCE_ORIGIN_META,
  isLiveProviderConnected,
  NO_LIVE_PROVIDER_MESSAGE,
  resolveEventOrigin,
} from '../features/runtime/evidenceProvenance';
import { useAppState } from '../state/AppStateContext';
import {
  ConfirmDialog,
  EmptyState,
  FilterChip,
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

const MAX_LOG_IMPORT_BYTES = 5 * 1024 * 1024;

interface CapabilityMatrixRow {
  category: RuntimeEventCategory;
  label: string;
  externalApk: RuntimeProvenance;
  logImportOrigin: EvidenceOrigin;
  note: string;
}

const CAPABILITY_MATRIX: CapabilityMatrixRow[] = [
  {
    category: 'SESSION_LIFECYCLE',
    label: 'Session Lifecycle',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'Live lifecycle hooks require an authorized Android companion session; recorded logs import cleanly.',
  },
  {
    category: 'UI_CALLBACK',
    label: 'UI Callbacks & Timing',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'Target APK UI callbacks cannot be hooked from a web sandbox; import logcat/JSONL traces to inspect.',
  },
  {
    category: 'METHOD_TRACE',
    label: 'Method Tracing',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'Release APK method hooking is unsupported without an authorized companion bridge.',
  },
  {
    category: 'EXCEPTION',
    label: 'Caught Exceptions',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'Crash stacks and exceptions are parsed from imported logcat/JSONL files and redacted locally.',
  },
  {
    category: 'NETWORK_METADATA',
    label: 'Network Metadata',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'Sensitive URLs, tokens, and headers inside imported traces are redacted before local storage.',
  },
  {
    category: 'FILE_DATABASE_METADATA',
    label: 'Cache / Storage I/O',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'No direct access to another app’s private storage exists in browser mode.',
  },
  {
    category: 'CUSTOM_PROBE',
    label: 'Custom Log Records',
    externalApk: 'UNAVAILABLE',
    logImportOrigin: 'IMPORTED_LOG',
    note: 'Supports malformed-line recovery with SHA-256 source file digests.',
  },
];

const CATEGORY_LABELS: Record<RuntimeEventCategory | 'ALL', string> = {
  ALL: 'All',
  SESSION_LIFECYCLE: 'Lifecycle',
  UI_CALLBACK: 'UI Callback',
  METHOD_TRACE: 'Method Trace',
  EXCEPTION: 'Exception',
  NETWORK_METADATA: 'Network',
  FILE_DATABASE_METADATA: 'Storage I/O',
  CUSTOM_PROBE: 'Custom Probe',
};

const ORIGIN_FILTER_OPTIONS: Array<{ value: EvidenceOrigin | 'ALL'; label: string }> = [
  { value: 'ALL', label: 'All Origins' },
  { value: 'DEVICE_COMPANION', label: 'Device Companion' },
  { value: 'IMPORTED_LOG', label: 'Imported Log' },
  { value: 'STATIC_ANALYSIS', label: 'Static Analysis' },
];

function provenanceTone(p: RuntimeProvenance): 'ready' | 'caution' | 'error' {
  if (p === 'OBSERVED') return 'ready';
  if (p === 'SAMPLED') return 'caution';
  return 'error';
}

function categoryTone(c: RuntimeEventCategory): 'primary' | 'secondary' | 'ready' | 'caution' | 'info' | 'error' {
  switch (c) {
    case 'SESSION_LIFECYCLE':
      return 'info';
    case 'UI_CALLBACK':
      return 'ready';
    case 'METHOD_TRACE':
      return 'primary';
    case 'EXCEPTION':
      return 'error';
    case 'NETWORK_METADATA':
      return 'caution';
    case 'FILE_DATABASE_METADATA':
      return 'secondary';
    case 'CUSTOM_PROBE':
      return 'primary';
  }
}

export function RuntimeMonitorScreen({ projectId }: { projectId: string }) {
  const { projects, goBack, navigate, showSnackbar, recordActivity } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [events, setEvents] = useState<RuntimeEvent[]>([]);
  const [redactionCount, setRedactionCount] = useState(0);
  const [clearOpen, setClearOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<RuntimeEventCategory | 'ALL'>('ALL');
  const [selectedOrigin, setSelectedOrigin] = useState<EvidenceOrigin | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<RuntimeEvent | null>(null);
  const [lastImportSummary, setLastImportSummary] = useState<ImportedRuntimeLogResult | null>(null);
  const [importingLog, setImportingLog] = useState(false);
  const logInputRef = useRef<HTMLInputElement | null>(null);

  const companionConnected = isLiveProviderConnected(null);

  useEffect(() => {
    let active = true;
    localStore.getRuntimeEvents(projectId).then((stored) => {
      if (!active) return;
      setEvents(stored);
      setRedactionCount(stored.filter((e) => e.diagnosticFlags.includes('PRIVACY_REDACTED')).length);
    });
    return () => {
      active = false;
    };
  }, [projectId]);

  const handleExportJsonl = () => {
    const lines = events.map((e) => JSON.stringify(e)).join('\n');
    const slug = (project?.packageNameHint ?? projectId).replace(/[^a-zA-Z0-9._-]/g, '_');
    downloadTextFile(`runtime_traces_${slug}.jsonl`, lines, 'application/x-ndjson;charset=utf-8');
    showSnackbar(`Exported ${events.length} sanitized trace events (.jsonl).`);
  };

  const handleClearTraces = async () => {
    setClearOpen(false);
    setEvents([]);
    setSelectedEvent(null);
    setRedactionCount(0);
    setLastImportSummary(null);
    await localStore.saveRuntimeEvents(projectId, []);
    showSnackbar('Cleared stored runtime traces for this project.');
  };

  const handleImportLogFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_LOG_IMPORT_BYTES) {
      showSnackbar(`Log file exceeds ${MAX_LOG_IMPORT_BYTES / (1024 * 1024)} MiB safety limit.`);
      return;
    }
    setImportingLog(true);
    try {
      const rawText = await file.text();
      const sha256 = await computeTextSha256Hex(rawText);
      const sessionId = `import_${Date.now().toString(36)}`;
      const result = parseImportedRuntimeLog(rawText, {
        projectId,
        sessionId,
        packageName: project?.packageNameHint ?? undefined,
        maxEvents: 500,
        sourceFileName: file.name,
        sourceFileHash: sha256,
        evidenceOrigin: 'IMPORTED_LOG',
      });
      setLastImportSummary(result);
      if (result.events.length > 0) {
        setEvents((prev) => {
          const next = [...prev, ...result.events].slice(-1500);
          localStore.saveRuntimeEvents(projectId, next);
          return next;
        });
        setRedactionCount((c) => c + result.redactedCount);
      }
      recordActivity(
        'Runtime Log Imported',
        `Imported "${file.name}" (${result.parsedCount} parsed, ${result.ignoredCount} ignored, ${result.malformedCount} malformed).`,
      );
      showSnackbar(
        `Imported "${file.name}": ${result.parsedCount} parsed, ${result.malformedCount} malformed.`,
      );
    } finally {
      setImportingLog(false);
    }
  };

  const originCounts = useMemo(() => countEventsByOrigin(events), [events]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...events]
      .reverse()
      .filter((e) => selectedCategory === 'ALL' || e.category === selectedCategory)
      .filter((e) => selectedOrigin === 'ALL' || resolveEventOrigin(e) === selectedOrigin)
      .filter(
        (e) =>
          !q ||
          e.classOrComponent.toLowerCase().includes(q) ||
          e.methodOrAction.toLowerCase().includes(q) ||
          e.sanitizedDetail.toLowerCase().includes(q) ||
          (e.exceptionType ?? '').toLowerCase().includes(q) ||
          (e.sourceFileName ?? '').toLowerCase().includes(q),
      );
  }, [events, selectedCategory, selectedOrigin, searchQuery]);

  if (!project) {
    return (
      <div className="min-h-full bg-canvas">
        <SubScreenTopBar title="Runtime Monitor" onBack={goBack} />
        <div className="p-4">
          <EmptyState
            icon={<Activity className="h-7 w-7" />}
            title="Project not found"
            body="Return to Projects and select an imported APK."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-canvas flex flex-col">
      <SubScreenTopBar
        title="Runtime Monitor"
        subtitle={project.packageNameHint ?? project.name}
        onBack={goBack}
        actions={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => navigate({ name: 'call_graph', projectId, initialLayer: 'TIMELINE' })}
              className="rea-btn h-9 px-3 rounded-lg border border-primary/40 bg-primary-container/25 text-xs font-semibold text-primary hover:bg-primary-container/40 flex items-center gap-1.5 cursor-pointer"
            >
              <GitBranch className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Graph &amp; Timeline</span>
            </button>
            <button
              type="button"
              disabled={events.length === 0}
              onClick={handleExportJsonl}
              className="rea-btn h-9 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" /> JSONL
            </button>
          </div>
        }
      />

      <div className="rea-enter flex-1 overflow-y-auto p-4 pb-24 max-w-6xl w-full mx-auto flex flex-col gap-4">
        {/* Provider Unavailable / Evidence Integrity Notice */}
        <div className="rea-surface-card rounded-2xl border border-caution/35 bg-surface-container p-3.5 flex flex-col gap-2.5">
          <div className="flex flex-col sm:flex-row sm:items-start gap-2.5">
            <div className="flex items-start gap-2.5 flex-1 min-w-0">
              <ShieldAlert className="h-4.5 w-4.5 text-caution shrink-0 mt-0.5" />
              <div className="text-xs text-ink-secondary leading-relaxed flex-1">
                <span className="font-semibold text-ink-primary">{NO_LIVE_PROVIDER_MESSAGE}</span> —{' '}
                No authorized Android device companion session or heartbeat is active. External APKs cannot be
                hooked in a browser sandbox. Import recorded <code className="font-mono-code">.log</code>,{' '}
                <code className="font-mono-code">.txt</code>, or <code className="font-mono-code">.jsonl</code> traces below.
              </div>
            </div>
            <div className="self-start sm:self-auto shrink-0 pl-7 sm:pl-0">
              <StatusChip label={companionConnected ? 'COMPANION READY' : 'NO PROVIDER'} tone={companionConnected ? 'ready' : 'error'} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-outline-variant/60">
            <input
              ref={logInputRef}
              type="file"
              accept=".log,.txt,.jsonl,.ndjson,text/plain"
              onChange={(e) => void handleImportLogFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={importingLog}
              onClick={() => logInputRef.current?.click()}
              className="h-8 px-3 rounded-lg border border-info/45 bg-info-container text-xs font-semibold text-info hover:opacity-90 flex items-center gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" /> {importingLog ? 'Parsing Log…' : 'Import Log (.log / .txt / .jsonl)'}
            </button>
            <span className="text-[11px] text-ink-secondary">
              Hashed with SHA-256, redacted, and tagged <code className="font-mono-code">IMPORTED LOG</code> (max 5 MiB).
            </span>
          </div>
        </div>

        {/* Trace Summary Bar */}
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-display text-sm font-semibold text-ink-primary">
                {NO_LIVE_PROVIDER_MESSAGE}
              </span>
              <StatusChip label="NO PROVIDER" tone="error" />
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono-code text-ink-secondary flex-wrap tabular-nums">
              <span>Companion: {originCounts.DEVICE_COMPANION}</span>
              <span>Imported Log: {originCounts.IMPORTED_LOG}</span>
              <span>Static Analysis: {originCounts.STATIC_ANALYSIS}</span>
              <span>Redacted: {redactionCount}</span>
            </div>
            <p className="text-[11px] text-ink-secondary">
              Evidence boundary: only imported log files or verified companion sessions appear here — synthetic demo probes are disabled.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              disabled={events.length === 0}
              onClick={() => setClearOpen(true)}
              className="h-9 px-3 rounded-lg border border-outline-variant text-xs font-medium text-ink-secondary hover:text-error hover:bg-error-container/30 disabled:opacity-40 flex items-center gap-1.5"
            >
              <Trash2 className="h-3.5 w-3.5" /> Clear
            </button>
          </div>
        </div>

        {/* Imported Log Integrity Summary */}
        {lastImportSummary && (
          <div className="rounded-xl border border-info/40 bg-surface-low p-3.5 flex flex-col gap-2 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-display font-semibold text-ink-primary">
                Imported Log Integrity Summary
              </span>
              <StatusChip label={`IMPORTED LOG • ${lastImportSummary.detectedFormat}`} tone="info" />
            </div>
            <div className="font-mono-code text-[11px] text-ink-secondary break-all">
              File: {lastImportSummary.sourceFileName ?? 'unnamed'} • Parser v{lastImportSummary.parserVersion} • SHA-256:{' '}
              {lastImportSummary.sourceFileHash ?? 'unavailable'}
            </div>
            <div className="flex flex-wrap gap-3 font-mono-code text-[11px] text-ink-primary">
              <span>Parsed: {lastImportSummary.parsedCount}</span>
              <span>Ignored: {lastImportSummary.ignoredCount}</span>
              <span className={lastImportSummary.malformedCount > 0 ? 'text-caution' : ''}>
                Malformed: {lastImportSummary.malformedCount}
              </span>
              <span>Redacted: {lastImportSummary.redactedCount}</span>
              <span>Dropped: {lastImportSummary.droppedCount}</span>
            </div>
            {lastImportSummary.malformedSamples.length > 0 && (
              <div className="rounded-lg bg-surface-container p-2 flex flex-col gap-1">
                <div className="text-[11px] font-semibold text-caution">
                  Malformed / Unrecognized Line Samples (redacted, not silently discarded):
                </div>
                {lastImportSummary.malformedSamples.map((sample) => (
                  <div key={sample.lineNumber} className="font-mono-code text-[10px] text-ink-secondary truncate">
                    Line {sample.lineNumber}: {sample.preview}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Capability Matrix */}
        <SectionHeader
          title="Instrumentation Capability Matrix"
          icon={<ShieldCheck className="h-4.5 w-4.5" />}
        />
        <div className="shrink-0 rea-surface-card rounded-2xl border border-outline-variant bg-surface-low overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-outline-variant text-ink-secondary font-mono-code text-[11px]">
                <th className="py-2.5 px-3 font-medium">Category</th>
                <th className="py-2.5 px-3 font-medium">External Release APK</th>
                <th className="py-2.5 px-3 font-medium">Log Import</th>
                <th className="py-2.5 px-3 font-medium hidden sm:table-cell">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/60">
              {CAPABILITY_MATRIX.map((row) => (
                <tr key={row.category}>
                  <td className="py-2 px-3 font-medium text-ink-primary whitespace-nowrap">{row.label}</td>
                  <td className="py-2 px-3">
                    <StatusChip label={row.externalApk} tone={provenanceTone(row.externalApk)} />
                  </td>
                  <td className="py-2 px-3">
                    <StatusChip
                      label={EVIDENCE_ORIGIN_META[row.logImportOrigin].shortLabel}
                      tone={EVIDENCE_ORIGIN_META[row.logImportOrigin].tone}
                    />
                  </td>
                  <td className="py-2 px-3 text-ink-secondary hidden sm:table-cell">{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Event Stream & Inspector */}
        <SectionHeader
          title={`Event Timeline (${filteredEvents.length})`}
          icon={<Filter className="h-4.5 w-4.5" />}
        />
        <div className="flex flex-col gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by component, method, exception, or redacted detail…"
            className="w-full h-10 rounded-xl border border-outline-variant bg-surface-low px-3.5 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
          />
          <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto pb-1">
            {ORIGIN_FILTER_OPTIONS.map((opt) => (
              <FilterChip
                key={opt.value}
                label={opt.label}
                selected={selectedOrigin === opt.value}
                onClick={() => setSelectedOrigin(opt.value)}
              />
            ))}
          </div>
          <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto pb-1">
            {(Object.keys(CATEGORY_LABELS) as (RuntimeEventCategory | 'ALL')[]).map((cat) => (
              <FilterChip
                key={cat}
                label={CATEGORY_LABELS[cat]}
                selected={selectedCategory === cat}
                onClick={() => setSelectedCategory(cat)}
              />
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-start">
          <div className="lg:col-span-2 flex flex-col gap-2">
            {filteredEvents.length === 0 ? (
              <EmptyState
                icon={<Activity className="h-6 w-6" />}
                title="No runtime events recorded"
                body="No live companion device is connected. Import a recorded .log, .txt, or .jsonl trace file above to inspect sanitized runtime events."
              />
            ) : (
              filteredEvents.map((ev) => (
                <button
                  key={ev.eventId}
                  type="button"
                  onClick={() => setSelectedEvent(ev)}
                  className={`rea-press w-full text-left rounded-xl border p-3 flex flex-col gap-1.5 transition-colors cursor-pointer ${
                    selectedEvent?.eventId === ev.eventId
                      ? 'border-primary bg-primary-container/20 rea-surface-card'
                      : 'border-outline-variant bg-surface-low hover:border-primary/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-mono-code text-ink-secondary tabular-nums">#{ev.sequenceNumber}</span>
                      <StatusChip
                        label={EVIDENCE_ORIGIN_META[resolveEventOrigin(ev)].shortLabel}
                        tone={EVIDENCE_ORIGIN_META[resolveEventOrigin(ev)].tone}
                      />
                      <StatusChip label={CATEGORY_LABELS[ev.category]} tone={categoryTone(ev.category)} />
                      {ev.diagnosticFlags.includes('PRIVACY_REDACTED') && (
                        <StatusChip label="REDACTED" tone="caution" />
                      )}
                      {ev.diagnosticFlags.includes('DROPPED_OVERFLOW_SUMMARY') && (
                        <StatusChip label={`DROPPED ${ev.droppedSincePrevious}`} tone="error" />
                      )}
                      {ev.diagnosticFlags.includes('MALFORMED_PAYLOAD_RECOVERED') && (
                        <StatusChip label="RECOVERED" tone="info" />
                      )}
                    </div>
                    <span className="text-[10px] font-mono-code text-ink-secondary tabular-nums">
                      {formatTimeMs(ev.wallClockEpochMs)}
                      {ev.durationMicros !== null ? ` • ${ev.durationMicros}µs` : ''}
                    </span>
                  </div>
                  <div className="text-xs font-mono-code font-semibold text-ink-primary truncate">
                    {ev.classOrComponent}.{ev.methodOrAction}()
                  </div>
                  <div className="text-xs text-ink-secondary line-clamp-2 font-mono-code">
                    {ev.sanitizedDetail}
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Normalized Event Inspector */}
          <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 lg:sticky lg:top-20 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 border-b border-outline-variant/60 pb-2">
              <span className="font-display text-sm font-semibold text-ink-primary">Event Inspector</span>
              {selectedEvent && (
                <button
                  type="button"
                  aria-label="Close event inspector"
                  onClick={() => setSelectedEvent(null)}
                  className="p-1 rounded-lg text-ink-secondary hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {!selectedEvent ? (
              <p className="text-xs text-ink-secondary py-4 text-center">
                Select any trace event from the timeline to inspect normalized schema fields.
              </p>
            ) : (
              <dl className="flex flex-col gap-2 text-xs">
                <div>
                  <dt className="text-ink-secondary font-mono-code text-[10px]">EVENT ID</dt>
                  <dd className="text-ink-primary font-mono-code break-all">{selectedEvent.eventId}</dd>
                </div>
                <div>
                  <dt className="text-ink-secondary font-mono-code text-[10px]">EVIDENCE ORIGIN</dt>
                  <dd className="mt-0.5 flex flex-wrap gap-1 items-center">
                    <StatusChip
                      label={EVIDENCE_ORIGIN_META[resolveEventOrigin(selectedEvent)].shortLabel}
                      tone={EVIDENCE_ORIGIN_META[resolveEventOrigin(selectedEvent)].tone}
                    />
                    {selectedEvent.confidence && (
                      <StatusChip label={`CONF: ${selectedEvent.confidence}`} tone="secondary" />
                    )}
                  </dd>
                </div>
                {(selectedEvent.sourceFileName || selectedEvent.sourceLineNumber || selectedEvent.parserVersion) && (
                  <div>
                    <dt className="text-ink-secondary font-mono-code text-[10px]">SOURCE INTEGRITY</dt>
                    <dd className="text-ink-primary font-mono-code text-[11px] break-all">
                      {selectedEvent.sourceFileName ?? 'unknown file'}
                      {selectedEvent.sourceLineNumber ? `:${selectedEvent.sourceLineNumber}` : ''}
                      {selectedEvent.parserVersion ? ` • parser v${selectedEvent.parserVersion}` : ''}
                      {selectedEvent.sourceFileHash ? `\nSHA-256: ${selectedEvent.sourceFileHash}` : ''}
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="text-ink-secondary font-mono-code text-[10px]">COMPONENT / METHOD</dt>
                  <dd className="text-ink-primary font-mono-code break-all">
                    {selectedEvent.classOrComponent}.{selectedEvent.methodOrAction}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-secondary font-mono-code text-[10px]">THREAD / DURATION</dt>
                  <dd className="text-ink-primary font-mono-code">
                    {selectedEvent.threadName} •{' '}
                    {selectedEvent.durationMicros !== null ? `${selectedEvent.durationMicros} µs` : 'n/a'}
                  </dd>
                </div>
                {selectedEvent.exceptionType && (
                  <div>
                    <dt className="text-ink-secondary font-mono-code text-[10px]">EXCEPTION</dt>
                    <dd className="text-error font-mono-code">{selectedEvent.exceptionType}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-ink-secondary font-mono-code text-[10px]">SANITIZED DETAIL</dt>
                  <dd className="text-ink-primary font-mono-code whitespace-pre-wrap break-words bg-surface-container rounded-lg p-2 mt-0.5">
                    {selectedEvent.sanitizedDetail}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-secondary font-mono-code text-[10px]">DIAGNOSTIC FLAGS</dt>
                  <dd className="flex flex-wrap gap-1 mt-0.5">
                    {selectedEvent.diagnosticFlags.length === 0 ? (
                      <span className="inline-flex items-center gap-1 text-ready text-[11px]">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Clean
                      </span>
                    ) : (
                      selectedEvent.diagnosticFlags.map((flag) => (
                        <StatusChip key={flag} label={flag} tone="info" />
                      ))
                    )}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={clearOpen}
        title="Clear Runtime Traces?"
        body="This permanently removes all stored runtime trace events for this project from local browser storage."
        confirmLabel="Clear Traces"
        onConfirm={handleClearTraces}
        onCancel={() => setClearOpen(false)}
      />
    </div>
  );
}
