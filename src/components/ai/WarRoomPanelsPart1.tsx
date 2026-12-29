import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Boxes,
  Compass,
  FolderGit2,
  GitBranch,
  Layers,
  MessageSquare,
  Network,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  AlertCircle,
} from 'lucide-react';
import {
  WarRoomApiClient,
  filterWarRoomEvents,
  filterWarRoomTasks,
  formatRelativeAge,
  type WarRoomConversationMessageClient,
  type WarRoomEventClient,
  type WarRoomPresenceNodeClient,
  type WarRoomSnapshotClient,
  type WarRoomStreamStatus,
} from '../../features/ai/multiAgent/warRoomClient';
import { getFirebaseIdTokenOrNull } from '../../lib/firebase';
import { WarRoomPanelsPart2, type WarRoomPart2Tab } from './WarRoomPanelsPart2';

export type WarRoomPanelTab =
  | 'activity'
  | 'conversations'
  | 'workforce'
  | 'tasks'
  | WarRoomPart2Tab;

const PART2_TAB_SET = new Set<string>([
  'alerts',
  'metrics',
  'missions',
  'workspaces',
  'repo',
  'knowledge',
]);

export interface WarRoomPanelsPart1Props {
  projectId: string | null;
  projectName: string | null;
  onShowSnackbar: (message: string) => void;
}

const FRESHNESS_TEXT_CLASS: Record<string, string> = {
  live: 'text-ready',
  stale: 'text-caution',
  offline: 'text-ink-secondary',
};

const TASK_STATUS_TEXT_CLASS: Record<string, string> = {
  COMPLETED: 'text-ready',
  RUNNING: 'text-primary',
  BLOCKED: 'text-error',
  FAILED: 'text-error',
  WAITING_FOR_APPROVAL: 'text-caution',
  QUEUED: 'text-ink-secondary',
};

function summarizeEventPayload(payload: Record<string, unknown>): string {
  const candidates = ['reason', 'summary', 'goal', 'message', 'title', 'text'];
  for (const key of candidates) {
    if (typeof payload[key] === 'string' && (payload[key] as string).trim()) {
      return (payload[key] as string).trim().slice(0, 180);
    }
  }
  const from = typeof payload['from'] === 'string' ? payload['from'] : null;
  const to = typeof payload['to'] === 'string' ? payload['to'] : null;
  if (from && to) return `${from} → ${to}`;
  const raw = JSON.stringify(payload);
  return raw.length > 160 ? `${raw.slice(0, 160)}…` : raw;
}

function messageText(msg: WarRoomConversationMessageClient): string {
  if (typeof msg.payload['text'] === 'string') return msg.payload['text'];
  if (typeof msg.payload['summary'] === 'string') return msg.payload['summary'];
  return JSON.stringify(msg.payload);
}

export function WarRoomPanelsPart1({
  projectId,
  projectName,
  onShowSnackbar,
}: WarRoomPanelsPart1Props) {
  const clientRef = useRef<WarRoomApiClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = new WarRoomApiClient({
      getAuthToken: () => getFirebaseIdTokenOrNull(),
    });
  }

  const effectiveProjectId = projectId ?? 'default-workspace';
  const [activePanel, setActivePanel] = useState<WarRoomPanelTab>('activity');
  const [snapshot, setSnapshot] = useState<WarRoomSnapshotClient | null>(null);
  const [events, setEvents] = useState<WarRoomEventClient[]>([]);
  const [historyGap, setHistoryGap] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [feedPaused, setFeedPaused] = useState(false);
  const [streamStatus, setStreamStatus] = useState<WarRoomStreamStatus>('connecting');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const feedPausedRef = useRef(false);
  feedPausedRef.current = feedPaused;

  // Panel 1: Activity Feed filters
  const [activitySearch, setActivitySearch] = useState('');
  const [activityTypeFilter, setActivityTypeFilter] = useState('all');

  // Panel 2: Conversations state
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [convSearch, setConvSearch] = useState('');
  const [convMessages, setConvMessages] = useState<WarRoomConversationMessageClient[]>([]);
  const [convLoading, setConvLoading] = useState(false);
  const [draftRecipient, setDraftRecipient] = useState('lead');
  const [draftText, setDraftText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);

  // Panel 3: Workforce Map selection
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  // Panel 4: Task Board filters
  const [taskSearch, setTaskSearch] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState('all');

  const loadSnapshot = useCallback(async () => {
    const client = clientRef.current!;
    setLoading(true);
    setError(null);
    setAuthRequired(false);
    try {
      const snap = await client.getSnapshot(effectiveProjectId, 60);
      setSnapshot(snap);
      if (!feedPaused) {
        setEvents(snap.recentEvents);
      }
      setLastRefreshedAt(new Date().toISOString());
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load War Room snapshot.';
      if (/valid session required|unauthorized/i.test(msg)) {
        setAuthRequired(true);
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [effectiveProjectId, feedPaused]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  // Authenticated live SSE stream with Last-Event-ID replay & gap warning
  useEffect(() => {
    const client = clientRef.current!;
    const handle = client.streamProjectEvents(effectiveProjectId, {
      onStatus: (status) => setStreamStatus(status),
      onReady: (payload) => {
        if (payload.historyGap) setHistoryGap(true);
      },
      onHistoryGap: () => {
        setHistoryGap(true);
      },
      onEvent: (incoming) => {
        if (feedPausedRef.current) return;
        setEvents((prev) => {
          if (prev.some((e) => e.eventId === incoming.eventId)) return prev;
          const next = [...prev, incoming];
          return next.length > 200 ? next.slice(next.length - 200) : next;
        });
      },
      onError: (err, fatal) => {
        if (fatal && /401|403/.test(err.message)) {
          setAuthRequired(true);
        }
      },
    });
    return () => {
      handle.close();
    };
  }, [effectiveProjectId]);

  // Manual cursor replay check (fetch newer events after high-watermark)
  const handleReplayNewer = async () => {
    const client = clientRef.current!;
    const afterCursor = events.length > 0 ? events[events.length - 1]!.cursor : null;
    try {
      const page = await client.getEvents(effectiveProjectId, afterCursor, 50);
      setHistoryGap(page.historyGap);
      if (page.events.length > 0) {
        setEvents((prev) => {
          const seen = new Set(prev.map((e) => e.eventId));
          const merged = [...prev];
          for (const ev of page.events) {
            if (!seen.has(ev.eventId)) merged.push(ev);
          }
          return merged;
        });
        onShowSnackbar(`Replayed ${page.events.length} new event(s).`);
      } else {
        onShowSnackbar(
          page.historyGap
            ? 'History gap detected. Refresh snapshot to resynchronize.'
            : 'Activity feed is up to date.',
        );
      }
    } catch (err) {
      onShowSnackbar(err instanceof Error ? err.message : 'Unable to replay events.');
    }
  };

  // Load selected conversation messages
  useEffect(() => {
    if (activePanel !== 'conversations' || !selectedConvId) {
      setConvMessages([]);
      return;
    }
    const client = clientRef.current!;
    let cancelled = false;
    setConvLoading(true);
    void (async () => {
      try {
        const msgs = await client.getConversationMessages(selectedConvId, 100);
        if (!cancelled) setConvMessages(msgs);
      } catch {
        if (!cancelled) setConvMessages([]);
      } finally {
        if (!cancelled) setConvLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activePanel, selectedConvId]);

  const handleSendMessage = async () => {
    const text = draftText.trim();
    const toIdentity = draftRecipient.trim() || 'lead';
    if (!text) return;
    const convId = selectedConvId ?? `human_${toIdentity}_${Date.now()}`;
    setSendingMsg(true);
    try {
      const sent = await clientRef.current!.sendConversationMessage({
        conversationId: convId,
        projectId: effectiveProjectId,
        toIdentity,
        text,
      });
      setDraftText('');
      setSelectedConvId(convId);
      setConvMessages((prev) => [...prev, sent]);
      onShowSnackbar(`Message delivered to ${toIdentity}.`);
      void loadSnapshot();
    } catch (err) {
      onShowSnackbar(err instanceof Error ? err.message : 'Could not send message.');
    } finally {
      setSendingMsg(false);
    }
  };

  const eventTypes = useMemo(() => {
    const set = new Set<string>();
    for (const ev of events) set.add(ev.eventType);
    return Array.from(set).sort();
  }, [events]);

  const filteredEvents = useMemo(
    () => filterWarRoomEvents(events, activitySearch, activityTypeFilter).slice().reverse(),
    [events, activitySearch, activityTypeFilter],
  );

  const filteredConversations = useMemo(() => {
    const list = snapshot?.conversations ?? [];
    const q = convSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) =>
      `${c.conversationId} ${c.participants.join(' ')} ${c.lastSender}`.toLowerCase().includes(q),
    );
  }, [snapshot?.conversations, convSearch]);

  const filteredTasks = useMemo(
    () => filterWarRoomTasks(snapshot?.tasks ?? [], taskSearch, taskStatusFilter),
    [snapshot?.tasks, taskSearch, taskStatusFilter],
  );

  const groupedPresence = useMemo(() => {
    const nodes = snapshot?.presence ?? [];
    return {
      core: nodes.filter((n) => n.nodeType === 'core_agent'),
      workers: nodes.filter((n) => n.nodeType === 'worker'),
      services: nodes.filter((n) => n.nodeType === 'service'),
    };
  }, [snapshot?.presence]);

  const selectedNode: WarRoomPresenceNodeClient | null = useMemo(
    () => (snapshot?.presence ?? []).find((n) => n.nodeId === selectedNodeId) ?? null,
    [snapshot?.presence, selectedNodeId],
  );

  const metrics = snapshot?.metrics;

  const panelTabs: Array<{ id: WarRoomPanelTab; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'activity', label: 'Activity', Icon: Activity },
    { id: 'conversations', label: 'Conversations', Icon: MessageSquare },
    { id: 'workforce', label: 'Workforce', Icon: Network },
    { id: 'tasks', label: 'Tasks', Icon: GitBranch },
    { id: 'alerts', label: 'Alerts', Icon: Bell },
    { id: 'metrics', label: 'Metrics', Icon: BarChart3 },
    { id: 'missions', label: 'Missions', Icon: Compass },
    { id: 'workspaces', label: 'Workspaces', Icon: Boxes },
    { id: 'repo', label: 'Repo Intel', Icon: FolderGit2 },
    { id: 'knowledge', label: 'Memory', Icon: Layers },
  ];

  const streamLabel = feedPaused
    ? 'Feed paused'
    : streamStatus === 'live'
      ? 'Stream live'
      : streamStatus === 'reconnecting'
        ? 'Reconnecting'
        : streamStatus === 'error'
          ? 'Stream offline'
          : 'Connecting';

  return (
    <div className="flex flex-col gap-4 w-full min-w-0">
      {/* Header & Controls */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant pb-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold text-ink-primary tracking-tight">
            AI War Room
          </h2>
          <p className="text-xs text-ink-secondary">
            <span>{projectName ?? effectiveProjectId}</span>
            <span aria-hidden="true"> · </span>
            <span className={streamStatus === 'live' && !feedPaused ? 'text-ready font-medium' : ''}>
              {streamLabel}
            </span>
            {lastRefreshedAt && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="font-mono-code tabular-nums">
                  Updated {formatRelativeAge(lastRefreshedAt)}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setFeedPaused((p) => !p)}
            aria-pressed={feedPaused}
            title="Pausing visual feed updates does not pause agents"
            className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
          >
            {feedPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {feedPaused ? 'Resume Feed' : 'Pause Feed'}
          </button>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </header>

      {/* Compact Metric Strip (flat hairline divider, tabular numerals) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 border border-outline-variant rounded-xl bg-surface divide-y sm:divide-y-0 sm:divide-x divide-outline-variant">
        {[
          { label: 'Active Tasks', value: metrics?.tasksRunning ?? 0, tone: 'text-ink-primary' },
          {
            label: 'Blocked',
            value: metrics?.tasksBlocked ?? 0,
            tone: (metrics?.tasksBlocked ?? 0) > 0 ? 'text-error' : 'text-ink-primary',
          },
          { label: 'Conversations', value: metrics?.conversationsTotal ?? 0, tone: 'text-ink-primary' },
          {
            label: 'Pending Approvals',
            value: metrics?.pendingApprovals ?? 0,
            tone: (metrics?.pendingApprovals ?? 0) > 0 ? 'text-caution' : 'text-ink-primary',
          },
          { label: 'Open Alerts', value: metrics?.openAlerts ?? 0, tone: (metrics?.openAlerts ?? 0) > 0 ? 'text-error' : 'text-ink-primary' },
        ].map((item, idx) => (
          <div
            key={item.label}
            className={`px-4 py-3 flex flex-col gap-0.5 ${idx === 4 ? 'col-span-2 sm:col-span-1' : ''}`}
          >
            <span className="text-xs text-ink-secondary">{item.label}</span>
            <span className={`font-mono-code text-lg font-semibold tabular-nums ${item.tone}`}>
              {loading && !snapshot ? '—' : item.value}
            </span>
          </div>
        ))}
      </div>

      {authRequired && (
        <div className="rounded-lg border border-outline-variant bg-surface-container px-4 py-3 flex items-center justify-between gap-3 text-xs text-ink-primary">
          <span>Sign in from Team Runs to view live backend activity, conversations, presence, and alerts for this project.</span>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            className="rounded-md border border-outline-variant bg-surface px-3 py-1 font-medium hover:bg-surface-low whitespace-nowrap shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {feedPaused && (
        <div className="rounded-lg border border-outline-variant bg-surface-container px-4 py-2 text-xs text-ink-secondary">
          Visual feed updates are paused. Backend workforce execution continues normally.
        </div>
      )}

      {historyGap && (
        <div className="rounded-lg border border-caution/50 bg-caution-container/40 px-4 py-2 flex items-center justify-between gap-2 text-xs text-ink-primary">
          <span>A history gap was detected since your last event cursor. Refresh to reload the full snapshot.</span>
          <button
            type="button"
            onClick={() => {
              setHistoryGap(false);
              void loadSnapshot();
            }}
            className="font-medium underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Reload Snapshot
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-error/45 bg-error-container/35 px-4 py-3 flex items-start justify-between gap-3 text-xs text-ink-primary">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 text-error shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-medium">Unable to reach War Room API</div>
              <div className="text-ink-secondary break-words">{error}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            className="rounded-md border border-outline-variant bg-surface px-3 py-1 font-medium hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Segmented Panel Navigation (Panels 1–10) */}
      <nav
        aria-label="War Room panels"
        className="flex items-center gap-1 p-1 rounded-lg bg-surface-container overflow-x-auto md:flex-wrap"
      >
        {panelTabs.map(({ id, label, Icon }) => {
          const active = activePanel === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActivePanel(id)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-surface text-ink-primary shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              {label}
            </button>
          );
        })}
      </nav>

      {/* PANEL 1: Live Activity Feed */}
      {activePanel === 'activity' && (
        <section className="rounded-xl border border-outline-variant bg-surface flex flex-col">
          <div className="p-4 border-b border-outline-variant flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={activitySearch}
                onChange={(e) => setActivitySearch(e.target.value)}
                placeholder="Search event type, ID, task, or summary..."
                aria-label="Search activity feed"
                className="w-full rounded-lg border border-outline-variant bg-surface-low pl-8 pr-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-secondary"
              />
            </div>
            <select
              aria-label="Filter by event type"
              value={activityTypeFilter}
              onChange={(e) => setActivityTypeFilter(e.target.value)}
              className="rounded-lg border border-outline-variant bg-surface-low px-3 py-1.5 text-xs text-ink-primary"
            >
              <option value="all">All event types</option>
              {eventTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void handleReplayNewer()}
              className="rounded-lg border border-outline-variant bg-surface-low px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
            >
              Replay Newer
            </button>
          </div>

          {loading && !snapshot ? (
            <div className="p-4 flex flex-col gap-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-10 rounded-md rea-shimmer" />
              ))}
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="p-8 text-center flex flex-col items-center gap-2">
              <p className="text-sm font-medium text-ink-primary">No recorded activity events</p>
              <p className="text-xs text-ink-secondary max-w-md">
                {snapshot?.emptyNotice ??
                  'This feed displays persisted backend outbox events only. Start a run or mission to generate live records.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-outline-variant">
              {filteredEvents.map((ev) => (
                <article key={ev.eventId} className="px-4 py-3 flex flex-col gap-1 hover:bg-surface-low transition-colors">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-ink-primary">{ev.eventType}</span>
                    <span className="font-mono-code text-ink-secondary tabular-nums">
                      #{ev.seq} · {formatRelativeAge(ev.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-ink-secondary break-words">
                    {summarizeEventPayload(ev.payload)}
                  </p>
                  <div className="text-[11px] font-mono-code text-ink-secondary/85 flex flex-wrap gap-1.5">
                    <span>{ev.eventId}</span>
                    {ev.taskId && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>task {ev.taskId}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{ev.deliveryStatus}</span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* PANEL 2: Conversations */}
      {activePanel === 'conversations' && (
        <section className="rounded-xl border border-outline-variant bg-surface grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-outline-variant min-h-[360px]">
          {/* Thread List */}
          <div className="flex flex-col">
            <div className="p-3 border-b border-outline-variant">
              <input
                type="text"
                value={convSearch}
                onChange={(e) => setConvSearch(e.target.value)}
                placeholder="Filter threads..."
                aria-label="Filter conversations"
                className="w-full rounded-lg border border-outline-variant bg-surface-low px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-secondary"
              />
            </div>
            {filteredConversations.length === 0 ? (
              <div className="p-6 text-xs text-ink-secondary">
                No conversation threads yet. Send a message on the right to start one over the durable message bus.
              </div>
            ) : (
              <div className="divide-y divide-outline-variant overflow-y-auto max-h-[420px]">
                {filteredConversations.map((c) => {
                  const selected = c.conversationId === selectedConvId;
                  return (
                    <button
                      key={c.conversationId}
                      type="button"
                      onClick={() => {
                        setSelectedConvId(c.conversationId);
                        const other = c.participants.find((p) => !p.startsWith('human:'));
                        if (other) setDraftRecipient(other);
                      }}
                      className={`w-full text-left px-4 py-3 flex flex-col gap-1 transition-colors cursor-pointer ${
                        selected ? 'bg-surface-container' : 'hover:bg-surface-low'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-ink-primary truncate">{c.conversationId}</span>
                        <span className="font-mono-code text-ink-secondary tabular-nums shrink-0">
                          {c.messageCount}
                        </span>
                      </div>
                      <div className="text-[11px] text-ink-secondary truncate">
                        {c.participants.join(' · ')}
                      </div>
                      <div className="text-[11px] font-mono-code text-ink-secondary/85 tabular-nums">
                        {c.lastSender} · {formatRelativeAge(c.lastMessageAt)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Active Thread & Composer */}
          <div className="lg:col-span-2 flex flex-col justify-between min-w-0">
            <div className="p-4 flex-1 flex flex-col gap-3 overflow-y-auto max-h-[360px]">
              {convLoading ? (
                <div className="h-16 rounded-md rea-shimmer" />
              ) : convMessages.length === 0 ? (
                <div className="text-xs text-ink-secondary py-6">
                  Select a thread or send a message below. Human messages use the durable bus and cannot bypass approvals or tool policy.
                </div>
              ) : (
                convMessages.map((msg) => (
                  <div
                    key={msg.messageId}
                    className="border-b border-outline-variant pb-2.5 last:border-b-0 flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-code text-ink-secondary">
                      <span>
                        {msg.fromIdentity} → {msg.toIdentity} · {msg.messageType}
                      </span>
                      <span className="tabular-nums">{formatRelativeAge(msg.createdAt)}</span>
                    </div>
                    <p className="text-xs text-ink-primary whitespace-pre-wrap break-words">
                      {messageText(msg)}
                    </p>
                  </div>
                ))
              )}
            </div>

            <div className="p-3 border-t border-outline-variant bg-surface-low flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-[11px] text-ink-secondary shrink-0">To:</label>
                <input
                  type="text"
                  value={draftRecipient}
                  onChange={(e) => setDraftRecipient(e.target.value)}
                  aria-label="Message recipient"
                  className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-mono-code text-ink-primary w-40"
                />
                <span className="text-[11px] text-ink-secondary">
                  Messages cannot approve privileged actions or run tools.
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendMessage();
                    }
                  }}
                  placeholder="Request a status update or decision summary..."
                  aria-label="Compose War Room message"
                  className="flex-1 min-w-0 rounded-lg border border-outline-variant bg-surface px-3 py-2 text-xs text-ink-primary placeholder:text-ink-secondary"
                />
                <button
                  type="button"
                  onClick={() => void handleSendMessage()}
                  disabled={sendingMsg || !draftText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary text-on-primary px-4 py-2 text-xs font-medium hover:opacity-90 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* PANEL 3: Workforce Map */}
      {activePanel === 'workforce' && (
        <section className="flex flex-col gap-4">
          <div className="rounded-xl border border-outline-variant bg-surface divide-y divide-outline-variant">
            {(
              [
                { title: 'Core Agents', items: groupedPresence.core },
                { title: 'Worker Pool Instances', items: groupedPresence.workers },
                { title: 'Orchestration Services', items: groupedPresence.services },
              ] as const
            ).map((group) => (
              <div key={group.title} className="p-4 flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs">
                  <h3 className="font-semibold text-ink-primary">{group.title}</h3>
                  <span className="font-mono-code text-ink-secondary tabular-nums">
                    {group.items.length}
                  </span>
                </div>
                {group.items.length === 0 ? (
                  <p className="text-xs text-ink-secondary">
                    No active instances recorded in this group.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {group.items.map((node) => {
                      const isSelected = node.nodeId === selectedNodeId;
                      return (
                        <button
                          key={node.nodeId}
                          type="button"
                          onClick={() => setSelectedNodeId(isSelected ? null : node.nodeId)}
                          className={`text-left rounded-lg border px-3 py-2.5 flex flex-col gap-1 transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-primary bg-surface-container'
                              : 'border-outline-variant bg-surface-low hover:bg-surface-container/60'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-ink-primary truncate">{node.label}</span>
                            <span
                              className={`font-mono-code text-[11px] capitalize shrink-0 ${
                                FRESHNESS_TEXT_CLASS[node.dataFreshness] ?? 'text-ink-secondary'
                              }`}
                            >
                              {node.dataFreshness}
                            </span>
                          </div>
                          <div className="text-[11px] text-ink-secondary flex flex-wrap gap-1.5 tabular-nums">
                            <span className="capitalize">{node.presenceState}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatRelativeAge(node.lastHeartbeatAt)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{node.activeLeaseCount} lease(s)</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>

          {selectedNode && (
            <div className="rounded-xl border border-outline-variant bg-surface p-4 flex flex-col gap-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-semibold text-ink-primary">Selected Node: {selectedNode.label}</h4>
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  className="text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
                <div>
                  <div className="text-ink-secondary">Presence</div>
                  <div className="font-medium text-ink-primary capitalize">{selectedNode.presenceState}</div>
                </div>
                <div>
                  <div className="text-ink-secondary">Freshness</div>
                  <div className="font-medium text-ink-primary capitalize">{selectedNode.dataFreshness}</div>
                </div>
                <div>
                  <div className="text-ink-secondary">Provider</div>
                  <div className="font-mono-code text-ink-primary">{selectedNode.providerState ?? 'n/a'}</div>
                </div>
                <div>
                  <div className="text-ink-secondary">Active Task</div>
                  <div className="font-mono-code text-ink-primary truncate">{selectedNode.currentTaskId ?? 'None'}</div>
                </div>
              </div>
            </div>
          )}

          {/* Real Communication Edges Table */}
          <div className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
            <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between text-xs">
              <h3 className="font-semibold text-ink-primary">Communication Edges</h3>
              <span className="text-ink-secondary">Derived strictly from real messages</span>
            </div>
            {(snapshot?.communicationEdges ?? []).length === 0 ? (
              <div className="p-6 text-xs text-ink-secondary">
                No communication edges recorded yet. Edges appear only after persisted messages exist.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-outline-variant text-ink-secondary text-left">
                      <th className="px-4 py-2 font-medium">From</th>
                      <th className="px-4 py-2 font-medium">To</th>
                      <th className="px-4 py-2 font-medium">Last Type</th>
                      <th className="px-4 py-2 font-medium text-right">Messages</th>
                      <th className="px-4 py-2 font-medium text-right">Last Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant">
                    {(snapshot?.communicationEdges ?? []).map((edge) => (
                      <tr key={`${edge.from}->${edge.to}`} className="hover:bg-surface-low">
                        <td className="px-4 py-2.5 font-mono-code text-ink-primary">{edge.from}</td>
                        <td className="px-4 py-2.5 font-mono-code text-ink-primary">{edge.to}</td>
                        <td className="px-4 py-2.5 text-ink-secondary">{edge.lastMessageType}</td>
                        <td className="px-4 py-2.5 text-right font-mono-code tabular-nums text-ink-primary">
                          {edge.messageCount}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono-code tabular-nums text-ink-secondary">
                          {formatRelativeAge(edge.lastMessageAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* PANEL 4: Task Board & Dependency Graph */}
      {activePanel === 'tasks' && (
        <section className="rounded-xl border border-outline-variant bg-surface flex flex-col">
          <div className="p-4 border-b border-outline-variant flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={taskSearch}
                onChange={(e) => setTaskSearch(e.target.value)}
                placeholder="Search tasks, roles, or workers..."
                aria-label="Search task board"
                className="w-full rounded-lg border border-outline-variant bg-surface-low pl-8 pr-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-secondary"
              />
            </div>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-surface-container overflow-x-auto">
              {['all', 'QUEUED', 'RUNNING', 'BLOCKED', 'COMPLETED', 'FAILED'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setTaskStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    taskStatusFilter === st
                      ? 'bg-surface text-ink-primary shadow-sm'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {st === 'all' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
          </div>

          {filteredTasks.length === 0 ? (
            <div className="p-8 text-center flex flex-col items-center gap-2">
              <p className="text-sm font-medium text-ink-primary">No tasks match this view</p>
              <p className="text-xs text-ink-secondary">
                Hierarchical tasks and dependencies appear here once scheduled by the dynamic allocator.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-outline-variant text-ink-secondary text-left">
                    <th className="px-4 py-2 font-medium">Task</th>
                    <th className="px-4 py-2 font-medium">Owner / Role</th>
                    <th className="px-4 py-2 font-medium">Dependencies</th>
                    <th className="px-4 py-2 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant">
                  {filteredTasks.map((task) => (
                    <tr key={task.taskId} className="hover:bg-surface-low">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-ink-primary">
                          {task.parentTaskId ? `↳ ${task.title}` : task.title}
                        </div>
                        <div className="text-[11px] font-mono-code text-ink-secondary">
                          {task.taskId}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-ink-secondary">
                        {task.assignedRoleId ?? task.assignedAgent ?? 'Unassigned'}
                        {task.assignedWorkerId ? ` · ${task.assignedWorkerId}` : ''}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary">
                        {task.dependsOn.length > 0 ? task.dependsOn.join(', ') : 'None'}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono-code text-[11px] font-medium ${
                          TASK_STATUS_TEXT_CLASS[task.status] ?? 'text-ink-secondary'
                        }`}
                      >
                        {task.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {PART2_TAB_SET.has(activePanel) && (
        <WarRoomPanelsPart2
          activePanel={activePanel as WarRoomPart2Tab}
          projectId={effectiveProjectId}
          client={clientRef.current!}
          snapshot={snapshot}
          authRequired={authRequired}
          onRefreshSnapshot={loadSnapshot}
          onShowSnackbar={onShowSnackbar}
        />
      )}
    </div>
  );
}
