import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  Filter,
  GitBranch,
  Pause,
  Play,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type {
  EvidenceOrigin,
  RuntimeEvent,
  RuntimeEventCategory,
  RuntimeProvenance,
  RuntimeSessionState,
  RuntimeSessionSummary,
} from '../core/models';
import { downloadTextFile, formatTimeMs } from '../core/format';
import { sanitizeRuntimeDetail } from '../core/logger';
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

const QUEUE_CAPACITY = 256;
const MAX_LOG_IMPORT_BYTES = 5 * 1024 * 1024;
const PROVIDER_ID = 'sandbox-self-test-demo';
const PROVIDER_NAME = 'Sandbox Self-Test Demo (Not Target APK)';
const PROVIDER_VERSION = '1.0.0-web';

interface CapabilityMatrixRow {
  category: RuntimeEventCategory;
  label: string;
  externalApk: RuntimeProvenance;
  selfTestOrigin: EvidenceOrigin;
  note: string;
}

const CAPABILITY_MATRIX: CapabilityMatrixRow[] = [
  {
    category: 'SESSION_LIFECYCLE',
    label: 'Session Lifecycle',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'REA tests its own browser session lifecycle, never your imported APK.',
  },
  {
    category: 'UI_CALLBACK',
    label: 'UI Callbacks & Timing',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'Local self-test button callbacks only — not target APK UI events.',
  },
  {
    category: 'METHOD_TRACE',
    label: 'Method Tracing',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'Release APK method hooking is prohibited without root/authorized companion.',
  },
  {
    category: 'EXCEPTION',
    label: 'Caught Exceptions',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'Controlled self-test exception in browser sandbox; imported logs use IMPORTED LOG.',
  },
  {
    category: 'NETWORK_METADATA',
    label: 'Network Metadata',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'Redaction check with synthetic URL tokens — not live traffic interception.',
  },
  {
    category: 'FILE_DATABASE_METADATA',
    label: 'Cache / Storage I/O',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'Local sandbox demo event only — does not inspect target APK private storage.',
  },
  {
    category: 'CUSTOM_PROBE',
    label: 'Custom Probe & Burst',
    externalApk: 'UNAVAILABLE',
    selfTestOrigin: 'REA_SELF_TEST',
    note: 'Supports malformed-payload recovery and bounded 256-slot burst checks.',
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
  { value: 'REA_SELF_TEST', label: 'REA Self-Test' },
  { value: 'SYNTHETIC_FIXTURE', label: 'Synthetic Fixture' },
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
  const { projects, goBack, navigate, showSnackbar, recordActivity, recordJob, appendLog } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [events, setEvents] = useState<RuntimeEvent[]>([]);
  const [sessions, setSessions] = useState<RuntimeSessionSummary[]>(() =>
    localStore.getRuntimeSessions(projectId),
  );
  const [sessionState, setSessionState] = useState<RuntimeSessionState>('IDLE');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [droppedCount, setDroppedCount] = useState(0);
  const [redactionCount, setRedactionCount] = useState(0);

  const [consentOpen, setConsentOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [demoModeEnabled, setDemoModeEnabled] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<RuntimeEventCategory | 'ALL'>('ALL');
  const [selectedOrigin, setSelectedOrigin] = useState<EvidenceOrigin | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<RuntimeEvent | null>(null);
  const [lastImportSummary, setLastImportSummary] = useState<ImportedRuntimeLogResult | null>(null);
  const [importingLog, setImportingLog] = useState(false);
  const logInputRef = useRef<HTMLInputElement | null>(null);

  const companionConnected = isLiveProviderConnected(null);

  const seqRef = useRef(0);
  const pendingDroppedRef = useRef(0);
  const sessionStartRef = useRef<number | null>(null);
  const eventsRef = useRef<RuntimeEvent[]>([]);
  const lastWallClockRef = useRef<number>(0);

  useEffect(() => {
    eventsRef.current = events;
  }, [events]);

  useEffect(() => {
    let active = true;
    localStore.getRuntimeEvents(projectId).then((stored) => {
      if (!active) return;
      setEvents(stored);
      seqRef.current = stored.reduce((max, e) => Math.max(max, e.sequenceNumber), 0);
      setRedactionCount(stored.filter((e) => e.diagnosticFlags.includes('PRIVACY_REDACTED')).length);
    });
    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (sessionState !== 'ACTIVE' || !sessionStartRef.current) return;
    const timer = window.setInterval(() => {
      if (sessionStartRef.current) {
        setElapsedMs(Date.now() - sessionStartRef.current);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [sessionState]);

  const emitEvent = (
    payload: {
      category: RuntimeEventCategory;
      classOrComponent: string;
      methodOrAction: string;
      rawDetail: string;
      durationMicros?: number | null;
      exceptionType?: string | null;
      provenance?: RuntimeProvenance;
      extraFlags?: RuntimeEvent['diagnosticFlags'];
      parentEventId?: string | null;
    },
    overrideSessionId?: string,
  ): string | null => {
    const sid = overrideSessionId ?? activeSessionId;
    if (!sid) return null;

    const sanitized = sanitizeRuntimeDetail(payload.rawDetail);
    const now = Date.now();
    const flags: RuntimeEvent['diagnosticFlags'] = [...(payload.extraFlags ?? [])];
    if (sanitized.redacted) flags.push('PRIVACY_REDACTED');
    if (now === lastWallClockRef.current) flags.push('DUPLICATE_TIMESTAMP');
    else if (now < lastWallClockRef.current) flags.push('OUT_OF_ORDER_TIMESTAMP');
    if (pendingDroppedRef.current > 0) flags.push('DROPPED_OVERFLOW_SUMMARY');

    lastWallClockRef.current = now;
    seqRef.current += 1;

    const ev: RuntimeEvent = {
      schemaVersion: 1,
      eventId: `rt_${sid}_${seqRef.current}`,
      sessionId: sid,
      projectId,
      sequenceNumber: seqRef.current,
      monotonicNanos: Math.round(performance.now() * 1_000_000),
      wallClockEpochMs: now,
      packageName: 'rea.self-test.local',
      threadName: 'main',
      category: payload.category,
      classOrComponent: payload.classOrComponent,
      methodOrAction: payload.methodOrAction,
      durationMicros: payload.durationMicros ?? null,
      exceptionType: payload.exceptionType ?? null,
      sanitizedDetail: sanitized.text,
      providerId: PROVIDER_ID,
      providerVersion: PROVIDER_VERSION,
      provenance: payload.provenance ?? 'SAMPLED',
      evidenceOrigin: 'REA_SELF_TEST',
      confidence: 'LOW',
      droppedSincePrevious: pendingDroppedRef.current,
      diagnosticFlags: flags,
      parentEventId: payload.parentEventId ?? null,
    };

    pendingDroppedRef.current = 0;

    setEvents((prev) => {
      const next = [...prev, ev].slice(-1500);
      localStore.saveRuntimeEvents(projectId, next);
      return next;
    });
    if (sanitized.redacted) {
      setRedactionCount((c) => c + 1);
    }
    return ev.eventId;
  };

  const startSession = () => {
    setConsentOpen(false);
    const sid = `sess_${Date.now().toString(36)}`;
    const now = Date.now();
    setActiveSessionId(sid);
    setSessionState('ACTIVE');
    sessionStartRef.current = now;
    setElapsedMs(0);

    const summary: RuntimeSessionSummary = {
      sessionId: sid,
      projectId,
      providerId: PROVIDER_ID,
      providerName: PROVIDER_NAME,
      state: 'ACTIVE',
      startedAtEpochMs: now,
      endedAtEpochMs: null,
      totalObservedEvents: 0,
      totalDroppedEvents: 0,
      redactionCount: 0,
    };
    const nextSessions = [summary, ...sessions].slice(0, 20);
    setSessions(nextSessions);
    localStore.saveRuntimeSessions(projectId, nextSessions);

    emitEvent(
      {
        category: 'SESSION_LIFECYCLE',
        classOrComponent: 'RuntimeInstrumentationCoordinator',
        methodOrAction: 'onSessionStarted',
        rawDetail: `Authorized controlled self-test probe armed (queue capacity=${QUEUE_CAPACITY}).`,
      },
      sid,
    );

    recordJob({
      jobId: sid,
      projectId,
      projectName: project?.name ?? null,
      sessionType: 'RUNTIME_SESSION',
      jobType: 'Self-Test Runtime Probe',
      stateKind: 'RUNNING',
      stageLabel: 'Collecting authorized probe events',
      createdAtEpochMs: now,
      updatedAtEpochMs: now,
    });
    recordActivity('Runtime Probe Started', `Started authorized self-test session for "${project?.name ?? projectId}".`);
    appendLog('INFO', 'RuntimeMonitor', `Started self-test session ${sid} for ${projectId}`);
    showSnackbar('Authorized self-test session started.');
  };

  const togglePause = () => {
    if (sessionState === 'ACTIVE') {
      setSessionState('PAUSED');
      emitEvent({
        category: 'SESSION_LIFECYCLE',
        classOrComponent: 'RuntimeInstrumentationCoordinator',
        methodOrAction: 'onSessionPaused',
        rawDetail: 'Collection paused by operator.',
      });
    } else if (sessionState === 'PAUSED') {
      setSessionState('ACTIVE');
      emitEvent({
        category: 'SESSION_LIFECYCLE',
        classOrComponent: 'RuntimeInstrumentationCoordinator',
        methodOrAction: 'onSessionResumed',
        rawDetail: 'Collection resumed by operator.',
      });
    }
  };

  const stopSession = () => {
    if (!activeSessionId) return;
    emitEvent({
      category: 'SESSION_LIFECYCLE',
      classOrComponent: 'RuntimeInstrumentationCoordinator',
      methodOrAction: 'onSessionStopped',
      rawDetail: `Session closed cleanly. Observed=${eventsRef.current.length + 1}, Dropped=${droppedCount}.`,
    });

    const now = Date.now();
    const updatedSessions = sessions.map((s) =>
      s.sessionId === activeSessionId
        ? {
            ...s,
            state: 'STOPPED' as const,
            endedAtEpochMs: now,
            totalObservedEvents: eventsRef.current.length + 1,
            totalDroppedEvents: droppedCount,
            redactionCount,
          }
        : s,
    );
    setSessions(updatedSessions);
    localStore.saveRuntimeSessions(projectId, updatedSessions);

    recordJob({
      jobId: activeSessionId,
      projectId,
      projectName: project?.name ?? null,
      sessionType: 'RUNTIME_SESSION',
      jobType: 'Self-Test Runtime Probe',
      stateKind: 'SUCCEEDED',
      stageLabel: `Stopped (${droppedCount} dropped)`,
      completedAtEpochMs: now,
      createdAtEpochMs: sessionStartRef.current ?? now,
      updatedAtEpochMs: now,
    });
    setSessionState('STOPPED');
    showSnackbar('Runtime probe session stopped.');
  };

  const ensureArmed = () => sessionState === 'ACTIVE' && activeSessionId !== null;

  const triggerUiCallback = () => {
    if (!ensureArmed()) return;
    const t0 = performance.now();
    // Perform real measurable work inside inspector sandbox
    const checksum = Array.from({ length: 1000 }).reduce<number>((acc, _, idx) => acc + (idx % 7), 0);
    const durationMicros = Math.max(1, Math.round((performance.now() - t0) * 1000));
    emitEvent({
      category: 'UI_CALLBACK',
      classOrComponent: 'SandboxSelfTestTarget',
      methodOrAction: 'onProbeButtonClick',
      durationMicros,
      provenance: 'SAMPLED',
      rawDetail: `Demo UI callback inside inspector sandbox; workChecksum=${checksum}.`,
    });
  };

  const triggerCaughtException = () => {
    if (!ensureArmed()) return;
    try {
      throw new TypeError('Controlled self-test validation fault');
    } catch (err) {
      const e = err as Error;
      emitEvent({
        category: 'EXCEPTION',
        classOrComponent: 'SandboxSelfTestTarget',
        methodOrAction: 'validateInputBoundary',
        exceptionType: e.name,
        provenance: 'SAMPLED',
        rawDetail: `Demo caught non-fatal ${e.name}: ${e.message}`,
      });
    }
  };

  const triggerRedactedNetwork = () => {
    if (!ensureArmed()) return;
    emitEvent({
      category: 'NETWORK_METADATA',
      classOrComponent: 'HttpMetadataObserver',
      methodOrAction: 'onRequestMetadata',
      durationMicros: 18400,
      rawDetail:
        'GET https://api.example.invalid/v1/profile?session=abc123&token=xyz Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.TJVA95OrM7E2cBab30RMHrHDcEfxjoYZgeFONFh7HgQ email=analyst@example.com',
    });
  };

  const triggerCacheIo = () => {
    if (!ensureArmed()) return;
    emitEvent({
      category: 'FILE_DATABASE_METADATA',
      classOrComponent: 'SandboxCacheProbe',
      methodOrAction: 'putMetadataEntry',
      durationMicros: 620,
      provenance: 'SAMPLED',
      rawDetail: 'Simulated sandbox cache write (412 bytes) /users/local/cache/meta.json',
    });
  };

  const triggerCorrelatedFlow = () => {
    if (!ensureArmed()) return;
    const t0 = performance.now();
    const parentId = emitEvent({
      category: 'METHOD_TRACE',
      classOrComponent: 'SandboxSelfTestTarget',
      methodOrAction: 'onActionFlowStart',
      durationMicros: 120,
      provenance: 'SAMPLED',
      rawDetail: 'Root correlated self-test demo span initiated.',
    });
    if (!parentId) return;
    const childWork = Math.max(1, Math.round((performance.now() - t0) * 1000)) + 85;
    emitEvent({
      category: 'METHOD_TRACE',
      classOrComponent: 'SandboxSelfTestHelper',
      methodOrAction: 'persistValidatedState',
      durationMicros: childWork,
      parentEventId: parentId,
      provenance: 'SAMPLED',
      rawDetail: `Child demo span correlated to ${parentId}.`,
    });
  };

  const triggerMalformedRecovery = () => {
    if (!ensureArmed()) return;
    emitEvent({
      category: 'CUSTOM_PROBE',
      classOrComponent: 'TelemetryPayloadNormalizer',
      methodOrAction: 'recoverMalformedPayload',
      extraFlags: ['MALFORMED_PAYLOAD_RECOVERED'],
      rawDetail: 'Recovered truncated JSON frame \x00\x07{"probe":"partial" (control characters stripped).',
    });
  };

  const triggerBurstOverload = () => {
    if (!ensureArmed() || !activeSessionId) return;
    const totalBurst = 300;
    const accepted = Math.min(totalBurst, QUEUE_CAPACITY);
    const dropped = Math.max(0, totalBurst - QUEUE_CAPACITY);
    const now = Date.now();
    const sid = activeSessionId;

    const batch: RuntimeEvent[] = [];
    for (let i = 0; i < accepted; i++) {
      seqRef.current += 1;
      const isLast = i === accepted - 1;
      batch.push({
        schemaVersion: 1,
        eventId: `rt_${sid}_${seqRef.current}`,
        sessionId: sid,
        projectId,
        sequenceNumber: seqRef.current,
        monotonicNanos: Math.round(performance.now() * 1_000_000) + i * 500,
        wallClockEpochMs: now,
        packageName: 'rea.self-test.local',
        threadName: 'probe-worker',
        category: 'CUSTOM_PROBE',
        classOrComponent: 'BurstLoadGenerator',
        methodOrAction: `emitBurstItem#${i + 1}`,
        durationMicros: 12,
        exceptionType: null,
        sanitizedDetail: isLast && dropped > 0
          ? `Burst complete: accepted ${accepted} of ${totalBurst} items; ${dropped} overflow events dropped by bounded queue (${QUEUE_CAPACITY}).`
          : `Bounded queue item ${i + 1}/${accepted}`,
        providerId: PROVIDER_ID,
        providerVersion: PROVIDER_VERSION,
        provenance: 'SAMPLED',
        evidenceOrigin: 'REA_SELF_TEST',
        confidence: 'LOW',
        droppedSincePrevious: isLast ? dropped : 0,
        diagnosticFlags: isLast && dropped > 0 ? ['DROPPED_OVERFLOW_SUMMARY'] : [],
      });
    }

    setDroppedCount((d) => d + dropped);
    setEvents((prev) => {
      const next = [...prev, ...batch].slice(-1500);
      localStore.saveRuntimeEvents(projectId, next);
      return next;
    });
    showSnackbar(`Burst test finished: ${accepted} kept, ${dropped} dropped (cap ${QUEUE_CAPACITY}).`);
  };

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
    setDroppedCount(0);
    setRedactionCount(0);
    seqRef.current = 0;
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

  const formatElapsed = (ms: number) => {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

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
                hooked in a browser sandbox. Use log import for recorded traces or explicitly enable local self-test.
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
          <label className="flex items-center justify-between gap-3 pt-2 border-t border-outline-variant/60 cursor-pointer">
            <span className="text-xs text-ink-primary font-medium">
              Enable Sandbox Demo Mode (simulated self-test probes — not target APK data)
            </span>
            <input
              type="checkbox"
              checked={demoModeEnabled}
              onChange={(e) => {
                setDemoModeEnabled(e.target.checked);
                if (!e.target.checked && sessionState === 'ACTIVE') {
                  stopSession();
                }
              }}
              aria-label="Enable Sandbox Demo Mode"
              className="h-4 w-4 accent-primary shrink-0"
            />
          </label>
        </div>

        {/* Persistent Demo Warning Banner when Demo Mode is active */}
        {demoModeEnabled && (
          <div
            role="status"
            className="rounded-xl border border-caution/60 bg-caution-container/40 px-3.5 py-2.5 flex items-center gap-2 text-xs text-caution"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>DEMO / SANDBOX DATA:</strong> Events emitted below come solely from REA’s local browser
              self-test sandbox, never from the imported APK.
            </span>
          </div>
        )}

        {/* Session Control Bar */}
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-display text-sm font-semibold text-ink-primary">
                {demoModeEnabled ? PROVIDER_NAME : NO_LIVE_PROVIDER_MESSAGE}
              </span>
              <StatusChip
                label={
                  !demoModeEnabled
                    ? 'NO PROVIDER'
                    : sessionState === 'ACTIVE'
                      ? 'SELF-TEST (DEMO)'
                      : sessionState
                }
                tone={
                  !demoModeEnabled
                    ? 'error'
                    : sessionState === 'ACTIVE' || sessionState === 'PAUSED'
                      ? 'caution'
                      : 'secondary'
                }
              />
              {demoModeEnabled && (
                <span className="text-xs font-mono-code text-ink-secondary tabular-nums">{formatElapsed(elapsedMs)}</span>
              )}
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono-code text-ink-secondary flex-wrap tabular-nums">
              <span>Companion: {originCounts.DEVICE_COMPANION}</span>
              <span>Imported Log: {originCounts.IMPORTED_LOG}</span>
              <span>REA Self-Test: {originCounts.REA_SELF_TEST}</span>
              <span>Synthetic: {originCounts.SYNTHETIC_FIXTURE}</span>
              <span>Dropped: {droppedCount}</span>
              <span>Redacted: {redactionCount}</span>
              <span>Queue Cap: {QUEUE_CAPACITY}</span>
            </div>
            <p className="text-[11px] text-ink-secondary">
              Evidence boundary: Reconstructed Preview <code className="font-mono-code">SIMULATED</code> interactions
              stay inside Preview Lab and are never recorded as Runtime Monitor or device-observed events.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {sessionState === 'IDLE' || sessionState === 'STOPPED' || sessionState === 'INTERRUPTED' ? (
              <button
                type="button"
                disabled={!demoModeEnabled}
                onClick={() => setConsentOpen(true)}
                className="rea-btn rea-btn-primary h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" /> Start Self-Test Demo
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={togglePause}
                  className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
                >
                  {sessionState === 'ACTIVE' ? (
                    <>
                      <Pause className="h-3.5 w-3.5" /> Pause
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" /> Resume
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={stopSession}
                  className="h-9 px-3 rounded-lg bg-error text-on-error text-xs font-semibold hover:opacity-90 flex items-center gap-1.5"
                >
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              </>
            )}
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

        {/* Armed Self-Test Controls */}
        {sessionState === 'ACTIVE' && (
          <div className="rounded-xl border border-primary/35 bg-surface-container p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                <Zap className="h-4 w-4 text-primary" />
                <span>Self-Test Probe Triggers</span>
              </div>
              <span className="text-[11px] font-mono-code text-ink-secondary">
                Live probes emit directly into the bounded queue
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={triggerUiCallback}
                className="px-3 py-1.5 rounded-lg bg-surface border border-outline-variant text-xs font-medium text-ink-primary hover:border-primary/50"
              >
                UI Callback
              </button>
              <button
                type="button"
                onClick={triggerCaughtException}
                className="px-3 py-1.5 rounded-lg bg-surface border border-outline-variant text-xs font-medium text-error hover:border-error/50"
              >
                Caught Exception
              </button>
              <button
                type="button"
                onClick={triggerRedactedNetwork}
                className="px-3 py-1.5 rounded-lg bg-surface border border-outline-variant text-xs font-medium text-caution hover:border-caution/50"
              >
                Redacted HTTP Metadata
              </button>
              <button
                type="button"
                onClick={triggerCacheIo}
                className="px-3 py-1.5 rounded-lg bg-surface border border-outline-variant text-xs font-medium text-ink-primary hover:border-primary/50"
              >
                Cache I/O Event
              </button>
              <button
                type="button"
                onClick={triggerCorrelatedFlow}
                className="px-3 py-1.5 rounded-lg bg-ready-container text-ready text-xs font-semibold hover:opacity-90"
              >
                Correlated Call Pair
              </button>
              <button
                type="button"
                onClick={triggerMalformedRecovery}
                className="px-3 py-1.5 rounded-lg bg-surface border border-outline-variant text-xs font-medium text-info hover:border-info/50"
              >
                Malformed Payload Recovery
              </button>
              <button
                type="button"
                onClick={triggerBurstOverload}
                className="px-3 py-1.5 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90"
              >
                300-Event Burst Test
              </button>
            </div>
          </div>
        )}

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

        {/* Dropped Warning Banner */}
        {droppedCount > 0 && (
          <div className="rounded-xl border border-caution/50 bg-caution-container/40 px-3.5 py-2.5 flex items-center gap-2 text-xs text-caution">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              Bounded queue overflow accounted for <strong>{droppedCount}</strong> dropped event(s) to preserve UI responsiveness.
            </span>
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
                <th className="py-2.5 px-3 font-medium">Self-Test Target</th>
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
                      label={EVIDENCE_ORIGIN_META[row.selfTestOrigin].shortLabel}
                      tone={EVIDENCE_ORIGIN_META[row.selfTestOrigin].tone}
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
                body={
                  sessionState === 'ACTIVE'
                    ? 'Trigger a probe above to inspect live sanitized telemetry.'
                    : 'Start an Authorized Self-Test session to capture live probe events.'
                }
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
        open={consentOpen}
        title="Authorize Controlled Self-Test Probe?"
        body={
          'This session runs strictly inside APK Inspector Studio’s own web sandbox.\n\n' +
          'No external APK is executed or hooked. Tokens, JWTs, query strings, emails, and local paths are automatically redacted before persistence.'
        }
        confirmLabel="Authorize & Start"
        isDestructive={false}
        onConfirm={startSession}
        onCancel={() => setConsentOpen(false)}
      />

      <ConfirmDialog
        open={clearOpen}
        title="Clear Runtime Traces?"
        body="This permanently removes all recorded self-test events for this project from local browser storage."
        confirmLabel="Clear Traces"
        onConfirm={handleClearTraces}
        onCancel={() => setClearOpen(false)}
      />
    </div>
  );
}
