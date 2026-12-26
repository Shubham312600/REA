import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  BookmarkPlus,
  Pause,
  Play,
  Search,
  Terminal,
  Trash2,
} from 'lucide-react';
import { localStore } from '../core/storage';
import type {
  EmulatorLogLevel,
  EmulatorSessionRecord,
} from '../features/emulator/emulatorContracts';
import {
  EMULATOR_LOG_LEVELS,
  buildRuntimeSessionSummaryFromEmulator,
  filterLogcatEntries,
  groupEmulatorCrashes,
} from '../features/emulator/emulatorLogcatEngine';
import {
  createEmulatorLogcatClient,
  type EmulatorLogcatSnapshot,
} from '../features/emulator/emulatorLogcatTransport';
import { StatusChip } from './WorkstationUI';

type DrawerTab = 'LOGCAT' | 'CRASHES';

const LEVEL_BADGE_CLASS: Readonly<Record<EmulatorLogLevel, string>> = {
  V: 'text-slate-400',
  D: 'text-info',
  I: 'text-ready',
  W: 'text-caution',
  E: 'text-error',
  F: 'bg-error/15 text-error font-bold rounded px-1',
};

const EMPTY_LOGCAT_SNAPSHOT: EmulatorLogcatSnapshot = {
  streamState: 'IDLE',
  paused: false,
  bufferedWhilePaused: 0,
  entries: [],
  stats: {
    size: 0,
    maxSize: 2000,
    latestSeq: 0,
    droppedCount: 0,
    redactionCount: 0,
    crashLineCount: 0,
  },
  reconnectAttempt: 0,
  lastError: null,
};

function formatClockTime(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function EmulatorLogcatDrawer({
  projectId,
  session,
  onAttachedEvidence,
}: {
  projectId: string;
  session: EmulatorSessionRecord | null;
  onAttachedEvidence?: (message: string) => void;
}) {
  const [snap, setSnap] = useState<EmulatorLogcatSnapshot>(EMPTY_LOGCAT_SNAPSHOT);
  const [activeTab, setActiveTab] = useState<DrawerTab>('LOGCAT');
  const [minLevel, setMinLevel] = useState<EmulatorLogLevel>('V');
  const [packageOnly, setPackageOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [attachFeedback, setAttachFeedback] = useState<string | null>(null);
  const clientRef = useRef<ReturnType<typeof createEmulatorLogcatClient> | null>(null);

  useEffect(() => {
    if (!session || session.state !== 'RUNNING') {
      clientRef.current?.stop();
      clientRef.current = null;
      setSnap(EMPTY_LOGCAT_SNAPSHOT);
      return;
    }

    const client = createEmulatorLogcatClient({ sessionId: session.sessionId });
    clientRef.current = client;
    const unsub = client.subscribe((next) => setSnap(next));
    client.start();

    return () => {
      unsub();
      client.stop();
      clientRef.current = null;
    };
  }, [session?.sessionId, session?.state]);

  const filteredEntries = useMemo(
    () =>
      filterLogcatEntries(snap.entries, {
        minLevel,
        packageName: packageOnly ? session?.packageName ?? null : null,
        search,
      }),
    [snap.entries, minLevel, packageOnly, session?.packageName, search],
  );

  const crashGroups = useMemo(() => groupEmulatorCrashes(snap.entries), [snap.entries]);

  const handleAttachEvidence = () => {
    if (!session) return;
    const summary = buildRuntimeSessionSummaryFromEmulator({
      projectId,
      sessionId: session.sessionId,
      backend: session.backend,
      stats: snap.stats,
      startedAtEpochMs: session.startedAtEpochMs,
      endedAtEpochMs: session.state === 'RUNNING' ? null : Date.now(),
    });
    const existing = localStore.getRuntimeSessions(projectId).filter((s) => s.sessionId !== summary.sessionId);
    localStore.saveRuntimeSessions(projectId, [summary, ...existing]);
    const msg = `Attached ${snap.stats.size} redacted logcat event(s) & ${crashGroups.length} crash group(s) to Runtime Evidence.`;
    setAttachFeedback(msg);
    onAttachedEvidence?.(msg);
  };

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container flex flex-col overflow-hidden">
      {/* Header & Tabs */}
      <div className="px-3 py-2.5 border-b border-outline-variant/70 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Terminal className="h-4 w-4 text-primary shrink-0" />
          <button
            type="button"
            onClick={() => setActiveTab('LOGCAT')}
            className={`h-7 px-2.5 rounded-lg text-xs font-semibold transition-colors ${
              activeTab === 'LOGCAT'
                ? 'bg-primary text-on-primary'
                : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-low'
            }`}
          >
            Live Logcat ({filteredEntries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('CRASHES')}
            className={`h-7 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors ${
              activeTab === 'CRASHES'
                ? 'bg-error text-white'
                : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-low'
            }`}
          >
            <AlertOctagon className="h-3.5 w-3.5" />
            <span>Crashes ({crashGroups.length})</span>
          </button>
          <StatusChip
            label={snap.streamState}
            tone={snap.streamState === 'OPEN' ? 'ready' : snap.streamState === 'RECONNECTING' ? 'caution' : 'secondary'}
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={!clientRef.current}
            aria-label={snap.paused ? 'Resume logcat stream' : 'Pause logcat stream'}
            onClick={() => clientRef.current?.setPaused(!snap.paused)}
            className="h-7 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-medium text-ink-primary disabled:opacity-45 flex items-center gap-1"
          >
            {snap.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            <span>
              {snap.paused
                ? `Resume${snap.bufferedWhilePaused > 0 ? ` (${snap.bufferedWhilePaused})` : ''}`
                : 'Pause'}
            </span>
          </button>
          <button
            type="button"
            disabled={snap.entries.length === 0}
            aria-label="Clear logcat buffer"
            onClick={() => clientRef.current?.clear()}
            className="h-7 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-medium text-ink-secondary hover:text-ink-primary disabled:opacity-45 flex items-center gap-1"
          >
            <Trash2 className="h-3 w-3" /> Clear
          </button>
          <button
            type="button"
            disabled={!session || snap.stats.size === 0}
            onClick={handleAttachEvidence}
            className="h-7 px-2.5 rounded-lg border border-primary/40 bg-primary-container text-[11px] font-semibold text-on-primary-container disabled:opacity-45 flex items-center gap-1"
          >
            <BookmarkPlus className="h-3 w-3" /> Attach to Evidence
          </button>
        </div>
      </div>

      {/* Filters Toolbar */}
      {activeTab === 'LOGCAT' && (
        <div className="px-3 py-2 border-b border-outline-variant/60 bg-surface-low flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="Minimum log level filter">
            {EMULATOR_LOG_LEVELS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setMinLevel(lvl)}
                className={`h-6 w-6 rounded text-[10px] font-mono-code font-bold border transition-colors ${
                  minLevel === lvl
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-surface-container text-ink-secondary border-outline-variant hover:text-ink-primary'
                }`}
                aria-label={`Minimum log level ${lvl}`}
              >
                {lvl}
              </button>
            ))}
          </div>

          <label className="relative flex-1 min-w-[160px] max-w-xs">
            <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter tag, text, or package…"
              aria-label="Filter logcat lines"
              className="w-full h-7 pl-7 pr-2 rounded-lg border border-outline-variant bg-surface-container text-[11px] text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={packageOnly}
              disabled={!session?.packageName}
              onChange={(e) => setPackageOnly(e.target.checked)}
              className="rounded border-outline-variant accent-primary"
            />
            <span className="truncate max-w-[160px]">
              {session?.packageName ? `Package: ${session.packageName}` : 'No package launched'}
            </span>
          </label>

          <span className="ml-auto text-[10px] font-mono-code text-ink-secondary">
            Redacted: {snap.stats.redactionCount} • Dropped: {snap.stats.droppedCount}
          </span>
        </div>
      )}

      {attachFeedback && (
        <div role="status" className="px-3 py-1.5 text-[11px] bg-surface-low border-b border-outline-variant/60 text-ready">
          {attachFeedback}
        </div>
      )}

      {/* Main Content */}
      <div className="max-h-72 overflow-y-auto overflow-x-auto bg-[#0d1117] text-slate-200 font-mono-code text-[11px] leading-relaxed">
        {activeTab === 'LOGCAT' ? (
          filteredEntries.length === 0 ? (
            <div className="p-5 text-center font-sans text-xs text-slate-400">
              {!session || session.state !== 'RUNNING'
                ? 'Boot an emulator session to stream live redacted logcat.'
                : 'No logcat lines match the current filters yet.'}
            </div>
          ) : (
            <div className="divide-y divide-white/5">
              {filteredEntries.map((entry) => (
                <div
                  key={entry.seq}
                  className={`px-3 py-1 flex items-start gap-2 ${
                    entry.isCrashLine || entry.level === 'F' ? 'bg-rose-950/35' : ''
                  }`}
                >
                  <span className="text-slate-500 shrink-0 select-none">{formatClockTime(entry.timestampMs)}</span>
                  <span className={`shrink-0 w-4 text-center ${LEVEL_BADGE_CLASS[entry.level]}`}>{entry.level}</span>
                  <span className="text-sky-300 shrink-0 max-w-[140px] truncate">{entry.tag}</span>
                  <span className="text-slate-200 whitespace-pre-wrap break-all flex-1 min-w-0">
                    {entry.message}
                  </span>
                  {entry.redacted && (
                    <span className="text-[9px] font-sans uppercase tracking-wide px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 shrink-0">
                      redacted
                    </span>
                  )}
                </div>
              ))}
            </div>
          )
        ) : crashGroups.length === 0 ? (
          <div className="p-5 text-center font-sans text-xs text-slate-400">
            No FATAL EXCEPTION, ANR, or native signal crashes detected in the current logcat buffer.
          </div>
        ) : (
          <div className="p-3 flex flex-col gap-2.5 font-sans">
            {crashGroups.map((group) => (
              <div
                key={group.groupId}
                className="rounded-lg border border-rose-500/35 bg-rose-950/25 p-3 flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-mono-code font-bold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 shrink-0">
                      {group.kind.replace(/_/g, ' ')}
                    </span>
                    <span className="text-xs font-semibold text-white truncate">{group.title}</span>
                  </div>
                  <span className="text-[10px] font-mono-code text-rose-200 shrink-0">
                    ×{group.count} • PID {group.pid}
                  </span>
                </div>
                {group.frames.length > 0 && (
                  <pre className="text-[10px] font-mono-code text-slate-300 bg-black/35 rounded p-2 overflow-x-auto max-h-36">
                    {group.frames.join('\n')}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
