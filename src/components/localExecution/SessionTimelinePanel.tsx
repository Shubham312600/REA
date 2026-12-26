import React from 'react';
import type { SessionTimelineEvent } from '../../features/localExecution/executionSessionStore';

function formatTime(epochMs: number): string {
  const date = new Date(epochMs);
  return date.toTimeString().slice(0, 8);
}

export function SessionTimelinePanel({
  events,
  droppedCount,
}: {
  events: ReadonlyArray<Readonly<SessionTimelineEvent>>;
  droppedCount: number;
}) {
  return (
    <section
      aria-label="Session timeline"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Session Timeline
          </h2>
          <p className="text-xs text-ink-secondary tabular-nums">
            {events.length} event(s) recorded
            {droppedCount > 0 ? ` · ${droppedCount} older dropped (bounded)` : ''}
          </p>
        </div>
      </div>

      {events.length === 0 ? (
        <div className="py-6 text-center text-xs text-ink-secondary border-t border-outline-variant/60">
          No local execution session events yet. Start a preflight or bind a target package to record transitions.
        </div>
      ) : (
        <ol className="divide-y divide-outline-variant/50 border-t border-outline-variant/60 text-xs max-h-64 overflow-y-auto">
          {events.map((ev) => (
            <li key={ev.seq} className="py-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-ink-primary">
                  <span className="font-mono-code text-ink-secondary tabular-nums mr-2">
                    #{ev.seq}
                  </span>
                  {ev.label}
                </div>
                <p className="text-[11px] text-ink-secondary mt-0.5">{ev.detail}</p>
              </div>
              <div className="text-right shrink-0 font-mono-code text-[11px] text-ink-secondary tabular-nums">
                <div>{formatTime(ev.timestampMs)}</div>
                <div>{ev.evidenceType}</div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
