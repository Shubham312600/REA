import React, { useMemo, useState } from 'react';
import type { SessionLogEntry } from '../../features/localExecution/executionSessionStore';

type LogLevelFilter = 'ALL' | 'I' | 'W' | 'E';

const LEVEL_COLOR: Record<SessionLogEntry['level'], string> = {
  V: 'text-ink-secondary',
  D: 'text-ink-secondary',
  I: 'text-info',
  W: 'text-caution',
  E: 'text-error',
  F: 'text-error',
};

export function RedactedLogViewer({
  logs,
  droppedCount,
  onClearLogs,
  onExportJson,
}: {
  logs: ReadonlyArray<Readonly<SessionLogEntry>>;
  droppedCount: number;
  onClearLogs: () => void;
  onExportJson: () => void;
}) {
  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>('ALL');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter === 'W' && entry.level !== 'W' && entry.level !== 'E' && entry.level !== 'F') return false;
      if (levelFilter === 'E' && entry.level !== 'E' && entry.level !== 'F') return false;
      if (levelFilter === 'I' && entry.level !== 'I') return false;
      if (!q) return true;
      return entry.tag.toLowerCase().includes(q) || entry.message.toLowerCase().includes(q);
    });
  }, [logs, levelFilter, query]);

  return (
    <section
      aria-label="Redacted session logs"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Redacted Session Logs
          </h2>
          <p className="text-xs text-ink-secondary tabular-nums">
            {filtered.length} of {logs.length} lines · Secrets redacted automatically
            {droppedCount > 0 ? ` · ${droppedCount} dropped` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tag or message…"
            aria-label="Search session logs"
            className="h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
          />
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant">
            {(['ALL', 'I', 'W', 'E'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                aria-pressed={levelFilter === lvl}
                onClick={() => setLevelFilter(lvl)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  levelFilter === lvl
                    ? 'bg-surface text-ink-primary shadow-sm'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {lvl === 'ALL' ? 'All' : lvl}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onExportJson}
            className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Export JSON
          </button>
          <button
            type="button"
            onClick={onClearLogs}
            className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Clear
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="py-6 text-center text-xs text-ink-secondary border-t border-outline-variant/60">
          No redacted session logs recorded yet.
        </div>
      ) : (
        <div className="border-t border-outline-variant/60 max-h-64 overflow-y-auto divide-y divide-outline-variant/40 font-mono-code text-[11px]">
          {filtered.map((entry) => (
            <div key={entry.seq} className="py-1.5 flex items-start gap-2.5">
              <span className="text-ink-secondary tabular-nums shrink-0 w-10">#{entry.seq}</span>
              <span className={`font-semibold shrink-0 w-4 ${LEVEL_COLOR[entry.level]}`}>{entry.level}</span>
              <span className="text-ink-secondary shrink-0 max-w-[140px] truncate">{entry.tag}</span>
              <span className="text-ink-primary break-words flex-1 min-w-0">{entry.message}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
