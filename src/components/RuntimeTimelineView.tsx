import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Download,
  Layers,
  Minus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type {
  CallGraphFilterState,
  RuntimeEvent,
  RuntimeEventCategory,
  TimelineAggregationBucket,
} from '../core/models';
import { formatTimeMs } from '../core/format';
import { aggregateTimelineBuckets } from '../engines/callGraphEngine';
import { EmptyState, FilterChip, StatusChip } from './WorkstationUI';

const CATEGORIES: ('ALL' | RuntimeEventCategory)[] = [
  'ALL',
  'SESSION_LIFECYCLE',
  'UI_CALLBACK',
  'METHOD_TRACE',
  'EXCEPTION',
  'NETWORK_METADATA',
  'FILE_DATABASE_METADATA',
  'CUSTOM_PROBE',
];

function categoryColor(cat: RuntimeEventCategory): string {
  switch (cat) {
    case 'SESSION_LIFECYCLE':
      return '#60A5FA';
    case 'UI_CALLBACK':
      return '#34D399';
    case 'METHOD_TRACE':
      return '#9D7BFF';
    case 'EXCEPTION':
      return '#F87171';
    case 'NETWORK_METADATA':
      return '#FBBF24';
    case 'FILE_DATABASE_METADATA':
      return '#67E8F9';
    case 'CUSTOM_PROBE':
      return '#C4B5FD';
  }
}

export function RuntimeTimelineView({
  events,
  threads,
  sessions,
  filters,
  onUpdateFilters,
  onExportTimeline,
}: {
  events: RuntimeEvent[];
  threads: string[];
  sessions: string[];
  filters: CallGraphFilterState;
  onUpdateFilters: (patch: Partial<CallGraphFilterState>) => void;
  onExportTimeline: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [aggregateLarge, setAggregateLarge] = useState(events.length > 80);
  const [expandedBucketId, setExpandedBucketId] = useState<string | null>(null);
  const [jumpSeq, setJumpSeq] = useState('');

  const minMs = useMemo(
    () => (events.length > 0 ? Math.min(...events.map((e) => e.wallClockEpochMs)) : 0),
    [events],
  );
  const maxMs = useMemo(
    () => (events.length > 0 ? Math.max(...events.map((e) => e.wallClockEpochMs)) : 0),
    [events],
  );
  const spanMs = Math.max(1, maxMs - minMs);

  const buckets: TimelineAggregationBucket[] = useMemo(
    () => (aggregateLarge ? aggregateTimelineBuckets(events, Math.max(10, Math.ceil(events.length / 24))) : []),
    [events, aggregateLarge],
  );

  const selectedEvent = useMemo(
    () => events.find((e) => e.eventId === selectedEventId) ?? null,
    [events, selectedEventId],
  );

  const expandedBucket = useMemo(
    () => buckets.find((b) => b.id === expandedBucketId) ?? null,
    [buckets, expandedBucketId],
  );

  const handleJump = () => {
    const seq = Number(jumpSeq.trim());
    if (!Number.isFinite(seq)) return;
    const found = events.find((e) => e.sequenceNumber === seq);
    if (found) {
      setSelectedEventId(found.eventId);
      setAggregateLarge(false);
    }
  };

  if (events.length === 0) {
    return (
      <EmptyState
        icon={<Clock className="h-6 w-6" />}
        title="No matching runtime events"
        body="Record an authorized self-test session in Runtime Monitor or widen your active timeline filters."
      />
    );
  }

  const droppedTotal = events.reduce((sum, e) => sum + Math.max(0, e.droppedSincePrevious || 0), 0);
  const sampledTotal = events.filter((e) => e.provenance === 'SAMPLED').length;

  return (
    <div className="flex flex-col gap-3">
      {/* Controls Bar */}
      <div className="rounded-xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filters.search}
              onChange={(e) => onUpdateFilters({ search: e.target.value })}
              placeholder="Search component, method, thread, or detail…"
              className="w-full h-9 rounded-lg border border-outline-variant bg-surface pl-8 pr-3 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="number"
              value={jumpSeq}
              onChange={(e) => setJumpSeq(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleJump()}
              placeholder="Jump #"
              aria-label="Jump to event sequence number"
              className="w-20 h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs font-mono-code text-ink-primary"
            />
            <button
              type="button"
              onClick={handleJump}
              className="h-9 px-2.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container"
            >
              Go
            </button>
          </div>

          <button
            type="button"
            onClick={() => setAggregateLarge((v) => !v)}
            className={`h-9 px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 ${
              aggregateLarge
                ? 'border-tertiary/50 bg-info-container text-info'
                : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            {aggregateLarge ? 'Aggregated View' : 'Aggregate'}
          </button>

          <button
            type="button"
            onClick={onExportTimeline}
            className="h-9 px-3 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90 flex items-center gap-1.5"
          >
            <Download className="h-3.5 w-3.5" /> Export Timeline
          </button>
        </div>

        {/* Category & Boundary Filters */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {CATEGORIES.map((cat) => (
            <FilterChip
              key={cat}
              label={cat === 'ALL' ? 'All' : cat.replace(/_/g, ' ')}
              selected={filters.categoryFilter === cat}
              onClick={() => onUpdateFilters({ categoryFilter: cat })}
            />
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {threads.length > 0 && (
            <select
              aria-label="Filter by thread"
              value={filters.threadFilter}
              onChange={(e) => onUpdateFilters({ threadFilter: e.target.value })}
              className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs font-mono-code text-ink-primary"
            >
              <option value="">All threads ({threads.length})</option>
              {threads.map((t) => (
                <option key={t} value={t}>
                  thread: {t}
                </option>
              ))}
            </select>
          )}
          {sessions.length > 1 && (
            <select
              aria-label="Filter by session"
              value={filters.sessionFilter}
              onChange={(e) => onUpdateFilters({ sessionFilter: e.target.value })}
              className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs font-mono-code text-ink-primary"
            >
              <option value="">All sessions ({sessions.length})</option>
              {sessions.map((s) => (
                <option key={s} value={s}>
                  session: {s}
                </option>
              ))}
            </select>
          )}
          {filters.symbolFilter && (
            <button
              type="button"
              onClick={() => onUpdateFilters({ symbolFilter: '' })}
              className="h-8 px-2.5 rounded-lg bg-primary-container text-on-primary-container font-mono-code text-[11px] flex items-center gap-1"
            >
              Symbol: {filters.symbolFilter}
              <X className="h-3 w-3" />
            </button>
          )}
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
              aria-label="Zoom out timeline"
              className="h-7 w-7 rounded-md border border-outline-variant flex items-center justify-center text-ink-secondary hover:text-ink-primary"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="text-[10px] font-mono-code text-ink-secondary w-9 text-center">{zoom}×</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.5).toFixed(1))))}
              aria-label="Zoom in timeline"
              className="h-7 w-7 rounded-md border border-outline-variant flex items-center justify-center text-ink-secondary hover:text-ink-primary"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Sampling / Dropped Warning */}
      {(droppedTotal > 0 || sampledTotal > 0) && (
        <div className="rounded-xl border border-caution/45 bg-caution-container/30 px-3.5 py-2 flex items-center gap-2 text-xs text-caution">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Timeline disclosure: <strong>{droppedTotal}</strong> dropped event(s),{' '}
            <strong>{sampledTotal}</strong> sampled event(s). Missing intervals are never interpolated.
          </span>
        </div>
      )}

      {/* Chronological Horizontal Ruler (Zoomable & Pannable) */}
      <div className="rounded-xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between text-[10px] font-mono-code text-ink-secondary">
          <span>{formatTimeMs(minMs)}</span>
          <span>Ordered by monotonicNanos • wall-clock tie-break • {events.length} record(s)</span>
          <span>{formatTimeMs(maxMs)}</span>
        </div>
        <div className="w-full overflow-x-auto pb-1">
          <div
            className="relative h-12 rounded-lg bg-canvas border border-outline-variant/60"
            style={{ width: `${Math.max(100, zoom * 100)}%` }}
          >
            {events.map((ev) => {
              const pct = events.length === 1 ? 50 : ((ev.wallClockEpochMs - minMs) / spanMs) * 96 + 2;
              const isSelected = selectedEventId === ev.eventId;
              return (
                <button
                  key={ev.eventId}
                  type="button"
                  title={`#${ev.sequenceNumber} ${ev.classOrComponent}.${ev.methodOrAction} (${ev.provenance})`}
                  onClick={() => setSelectedEventId(ev.eventId)}
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full transition-transform hover:scale-125"
                  style={{
                    left: `${pct}%`,
                    width: isSelected ? 12 : ev.droppedSincePrevious > 0 ? 10 : 7,
                    height: isSelected ? 28 : 20,
                    backgroundColor: ev.droppedSincePrevious > 0 ? '#F59E0B' : categoryColor(ev.category),
                    opacity: ev.provenance === 'SAMPLED' ? 0.65 : 1,
                    border: isSelected ? '2px solid #FFFFFF' : 'none',
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* Main List + Selected Event Details */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-start">
        <div className="lg:col-span-2 flex flex-col gap-1.5 max-h-[460px] overflow-y-auto pr-1">
          {aggregateLarge ? (
            <>
              <div className="text-[11px] font-mono-code text-info px-1">
                Showing {buckets.length} labelled aggregate bucket(s). Click any bucket to inspect its underlying records.
              </div>
              {buckets.map((b) => (
                <div key={b.id} className="rounded-xl border border-outline-variant bg-surface-low overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setExpandedBucketId((cur) => (cur === b.id ? null : b.id))}
                    className="w-full p-3 text-left flex items-center justify-between gap-2 hover:bg-surface-container"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono-code font-semibold text-ink-primary truncate">{b.label}</div>
                      <div className="text-[10px] font-mono-code text-ink-secondary">
                        {formatTimeMs(b.startEpochMs)} → {formatTimeMs(b.endEpochMs)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <StatusChip label="AGGREGATED" tone="info" />
                      {b.droppedCount > 0 && <StatusChip label={`Drop ${b.droppedCount}`} tone="error" />}
                      {b.sampledCount > 0 && <StatusChip label={`Sample ${b.sampledCount}`} tone="caution" />}
                    </div>
                  </button>
                  {expandedBucket?.id === b.id && (
                    <div className="border-t border-outline-variant/60 p-2 bg-canvas flex flex-col gap-1 max-h-52 overflow-y-auto">
                      {b.eventIds.map((eid) => {
                        const ev = events.find((x) => x.eventId === eid);
                        if (!ev) return null;
                        return (
                          <button
                            key={ev.eventId}
                            type="button"
                            onClick={() => setSelectedEventId(ev.eventId)}
                            className={`text-left rounded-lg px-2.5 py-1.5 text-[11px] font-mono-code flex items-center justify-between gap-2 ${
                              selectedEventId === ev.eventId
                                ? 'bg-primary-container text-on-primary-container'
                                : 'hover:bg-surface-container text-ink-primary'
                            }`}
                          >
                            <span className="truncate">
                              #{ev.sequenceNumber} {ev.classOrComponent}.{ev.methodOrAction}()
                            </span>
                            <span className="text-[10px] text-ink-secondary shrink-0">
                              {formatTimeMs(ev.wallClockEpochMs)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </>
          ) : (
            events.slice(0, 300).map((ev) => {
              const selected = selectedEventId === ev.eventId;
              return (
                <button
                  key={ev.eventId}
                  type="button"
                  onClick={() => setSelectedEventId(ev.eventId)}
                  className={`w-full text-left rounded-xl border p-2.5 flex flex-col gap-1 transition-colors ${
                    selected
                      ? 'border-primary bg-primary-container/25'
                      : 'border-outline-variant bg-surface-low hover:border-primary/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-mono-code text-ink-secondary">#{ev.sequenceNumber}</span>
                      <StatusChip
                        label={ev.category.replace(/_/g, ' ')}
                        tone={ev.category === 'EXCEPTION' ? 'error' : ev.provenance === 'SAMPLED' ? 'caution' : 'ready'}
                      />
                      {ev.provenance === 'SAMPLED' && <StatusChip label="SAMPLED" tone="caution" />}
                      {ev.droppedSincePrevious > 0 && (
                        <StatusChip label={`DROPPED ${ev.droppedSincePrevious}`} tone="error" />
                      )}
                      {ev.parentEventId && <StatusChip label="CORRELATED" tone="primary" />}
                    </div>
                    <span className="text-[10px] font-mono-code text-ink-secondary">
                      {formatTimeMs(ev.wallClockEpochMs)}
                      {ev.durationMicros !== null ? ` • ${ev.durationMicros}µs` : ''}
                    </span>
                  </div>
                  <div className="text-xs font-mono-code font-semibold text-ink-primary truncate">
                    {ev.classOrComponent}.{ev.methodOrAction}()
                  </div>
                  <div className="text-[10px] font-mono-code text-ink-secondary truncate">
                    thread={ev.threadName} • session={ev.sessionId} • mono={ev.monotonicNanos}ns
                  </div>
                </button>
              );
            })
          )}
          {!aggregateLarge && events.length > 300 && (
            <p className="text-center text-xs text-ink-secondary py-2">
              Showing first 300 of {events.length} events. Toggle <strong>Aggregate</strong> for large traces.
            </p>
          )}
        </div>

        {/* Selected Event Inspector */}
        <div className="rounded-xl border border-outline-variant bg-surface-low p-3.5 lg:sticky lg:top-20 flex flex-col gap-2">
          <div className="text-sm font-display font-semibold text-ink-primary border-b border-outline-variant/60 pb-2">
            Selected Event Details
          </div>
          {!selectedEvent ? (
            <p className="text-xs text-ink-secondary py-4 text-center">
              Click any dot on the timeline ruler or any record in the list to inspect details.
            </p>
          ) : (
            <dl className="flex flex-col gap-2 text-xs">
              <div>
                <dt className="text-[10px] font-mono-code text-ink-secondary">SEQUENCE / EVENT ID</dt>
                <dd className="font-mono-code text-ink-primary break-all">
                  #{selectedEvent.sequenceNumber} • {selectedEvent.eventId}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] font-mono-code text-ink-secondary">WALL-CLOCK / MONOTONIC</dt>
                <dd className="font-mono-code text-ink-primary">
                  {formatTimeMs(selectedEvent.wallClockEpochMs)} / {selectedEvent.monotonicNanos} ns
                </dd>
              </div>
              <div>
                <dt className="text-[10px] font-mono-code text-ink-secondary">SESSION / THREAD / PROCESS</dt>
                <dd className="font-mono-code text-ink-primary">
                  {selectedEvent.sessionId} • {selectedEvent.threadName}
                  {selectedEvent.processName ? ` • ${selectedEvent.processName}` : ''}
                </dd>
              </div>
              {selectedEvent.parentEventId && (
                <div>
                  <dt className="text-[10px] font-mono-code text-ink-secondary">PARENT CORRELATION</dt>
                  <dd className="font-mono-code text-primary break-all">{selectedEvent.parentEventId}</dd>
                </div>
              )}
              <div>
                <dt className="text-[10px] font-mono-code text-ink-secondary">PROVENANCE / DURATION</dt>
                <dd className="font-mono-code text-ink-primary">
                  {selectedEvent.provenance} •{' '}
                  {selectedEvent.durationMicros !== null ? `${selectedEvent.durationMicros} µs` : 'unmeasured'}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] font-mono-code text-ink-secondary">SANITIZED DETAIL</dt>
                <dd className="font-mono-code text-ink-primary bg-surface-container rounded-lg p-2 break-words whitespace-pre-wrap mt-0.5">
                  {selectedEvent.sanitizedDetail}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}
