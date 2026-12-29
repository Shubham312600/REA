import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileCode2,
  Loader2,
  MessageSquare,
  RotateCcw,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { SafeMarkdownView } from '../SafeMarkdownView';
import {
  CORE_AGENT_IDS,
  buildAgentActivityEntries,
  filterAgentActivityEntries,
  type AgentActivityEntry,
  type AgentActivityFilter,
  type AgentId,
  type LiveAgentCardModel,
  type MultiAgentRunSnapshot,
  type StatusTone,
} from '../../features/ai/multiAgent';

const SHORT_LABELS: Record<AgentId, string> = {
  lead: 'Lead',
  developer: 'Dev',
  reviewer: 'Review',
  research: 'Research',
  testing: 'Test',
};

const FILTER_OPTIONS: Array<{ id: AgentActivityFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'code_tools', label: 'Code & Tools' },
  { id: 'thinking', label: 'Thinking' },
  { id: 'messages', label: 'Messages' },
];

function toneBadgeClass(tone: StatusTone): string {
  switch (tone) {
    case 'ready':
      return 'border-ready/45 bg-ready-container/45 text-ink-primary';
    case 'active':
      return 'border-primary/45 bg-primary-container/40 text-ink-primary';
    case 'caution':
      return 'border-caution/50 bg-caution-container/50 text-ink-primary';
    case 'error':
      return 'border-error/45 bg-error-container/45 text-ink-primary';
    default:
      return 'border-outline-variant bg-surface text-ink-secondary';
  }
}

function formatEntryTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function EntryIcon({ entry }: { entry: AgentActivityEntry }) {
  if (entry.isLive) return <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />;
  switch (entry.kind) {
    case 'tool_call':
    case 'tool_result':
    case 'live_tool':
      return <Wrench className="h-3.5 w-3.5 text-primary shrink-0" />;
    case 'thought':
      return <Brain className="h-3.5 w-3.5 text-ink-secondary shrink-0" />;
    case 'code_output':
      return <FileCode2 className="h-3.5 w-3.5 text-ready shrink-0" />;
    case 'message':
      return <MessageSquare className="h-3.5 w-3.5 text-ink-secondary shrink-0" />;
    case 'approval':
      return <ShieldCheck className="h-3.5 w-3.5 text-caution shrink-0" />;
    case 'error':
      return <AlertTriangle className="h-3.5 w-3.5 text-error shrink-0" />;
    case 'turn_start':
      return <Terminal className="h-3.5 w-3.5 text-primary shrink-0" />;
    case 'evidence':
      return <CheckCircle2 className="h-3.5 w-3.5 text-ready shrink-0" />;
    default:
      return <Clock className="h-3.5 w-3.5 text-ink-secondary shrink-0" />;
  }
}

export interface AgentLiveInspectorDrawerProps {
  agentId: AgentId;
  cards: readonly LiveAgentCardModel[];
  snapshot: MultiAgentRunSnapshot | null;
  credentialLabel: string;
  busyAction: string | null;
  onSelectAgent: (agentId: AgentId) => void;
  onRetryTask: (taskId: string) => void;
  onClose: () => void;
}

export function AgentLiveInspectorDrawer({
  agentId,
  cards,
  snapshot,
  credentialLabel,
  busyAction,
  onSelectAgent,
  onRetryTask,
  onClose,
}: AgentLiveInspectorDrawerProps) {
  const [filter, setFilter] = useState<AgentActivityFilter>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const [showJumpBottom, setShowJumpBottom] = useState(false);

  const selectedCard = useMemo(
    () => cards.find((c) => c.agentId === agentId) ?? cards[0]!,
    [cards, agentId],
  );

  const allEntries = useMemo(
    () =>
      buildAgentActivityEntries({
        agentId,
        tasks: snapshot?.tasks ?? [],
        events: snapshot?.events ?? [],
        messages: snapshot?.messages ?? [],
        evidence: snapshot?.evidence ?? [],
        approvals: snapshot?.approvals ?? [],
        pendingClientTools: snapshot?.pendingClientTools ?? [],
      }),
    [agentId, snapshot],
  );

  const visibleEntries = useMemo(
    () => filterAgentActivityEntries(allEntries, filter),
    [allEntries, filter],
  );

  const failedTasks = useMemo(
    () => (snapshot?.tasks ?? []).filter((t) => t.assignedAgent === agentId && t.status === 'FAILED'),
    [snapshot?.tasks, agentId],
  );

  const isRunning = selectedCard.status === 'running';

  // Close cleanly on Escape key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Reset scroll pinning when switching agents
  useEffect(() => {
    stickToBottomRef.current = true;
    setShowJumpBottom(false);
    setCollapsedIds({});
  }, [agentId]);

  // Sticky auto-follow for live execution streams (respects user scrolling upward)
  useEffect(() => {
    if (!isRunning || !stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [visibleEntries.length, isRunning]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 80;
    stickToBottomRef.current = nearBottom;
    setShowJumpBottom(!nearBottom);
  };

  const jumpToBottom = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setShowJumpBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const statusTone: StatusTone =
    selectedCard.status === 'running'
      ? 'active'
      : selectedCard.status === 'completed'
        ? 'ready'
        : selectedCard.status === 'failed'
          ? 'error'
          : selectedCard.status === 'queued'
            ? 'caution'
            : 'neutral';

  const drawer = (
    <div
      className="rea-backdrop fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end bg-black/55 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`${selectedCard.displayName} live activity inspector`}
      onClick={onClose}
    >
      <div
        className="rea-sheet-enter sm:rea-drawer-enter rea-surface-overlay w-full h-[90dvh] sm:h-full sm:max-w-[680px] rounded-t-3xl sm:rounded-none sm:border-l border-t sm:border-t-0 border-outline-variant bg-surface flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="px-3.5 py-3 border-b border-outline-variant bg-surface-low flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="h-4 w-4 text-primary shrink-0" />
              <h2 className="font-display text-sm sm:text-base font-bold text-ink-primary truncate">
                {selectedCard.displayName}
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold capitalize ${toneBadgeClass(
                  statusTone,
                )}`}
              >
                {isRunning && <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />}
                {selectedCard.status}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono-code text-ink-secondary tabular-nums">
              <span>Active {selectedCard.formattedActive}</span>
              <span>
                {selectedCard.completedCount}/{selectedCard.taskCount} tasks done
              </span>
              <span>{credentialLabel}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close live inspector"
            className="rea-press rounded-xl border border-outline-variant bg-surface p-1.5 text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer shrink-0 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {/* Quick 5-Agent Switcher Strip */}
        <nav
          aria-label="Switch agent inspector"
          className="px-2.5 py-2 border-b border-outline-variant bg-surface-low flex items-center gap-1.5 overflow-x-auto shrink-0"
        >
          {CORE_AGENT_IDS.map((id) => {
            const card = cards.find((c) => c.agentId === id);
            const active = id === agentId;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectAgent(id)}
                className={`rea-press inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors shrink-0 ${
                  active
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary hover:border-primary/45'
                }`}
              >
                {card?.status === 'running' && (
                  <span
                    className={`h-1.5 w-1.5 rounded-full animate-pulse ${
                      active ? 'bg-on-primary' : 'bg-primary'
                    }`}
                  />
                )}
                <span>{SHORT_LABELS[id]}</span>
              </button>
            );
          })}
        </nav>

        {/* Activity Filter Bar */}
        <div className="px-3 py-1.5 border-b border-outline-variant bg-surface flex items-center justify-between gap-2 overflow-x-auto shrink-0">
          <div className="flex items-center gap-1">
            {FILTER_OPTIONS.map((opt) => {
              const count = filterAgentActivityEntries(allEntries, opt.id).length;
              const selected = filter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFilter(opt.id)}
                  className={`rea-press rounded-lg px-2.5 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    selected
                      ? 'bg-primary-container text-primary font-semibold'
                      : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-low'
                  }`}
                >
                  {opt.label} ({count})
                </button>
              );
            })}
          </div>
          {isRunning && (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono-code text-primary shrink-0">
              <Loader2 className="h-3 w-3 animate-spin" />
              Live
            </span>
          )}
        </div>

        {/* Scrollable Live Code & Execution Feed */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-3 pt-3 pb-8 sm:pb-5 space-y-2.5 bg-surface relative"
        >
          {/* Failed task retry helper */}
          {failedTasks.map((task) => (
            <div
              key={task.taskId}
              className="shrink-0 rounded-xl border border-error/45 bg-error-container/45 px-3 py-2 flex items-center justify-between gap-2 text-xs"
            >
              <div className="min-w-0">
                <div className="font-semibold text-ink-primary truncate">{task.title}</div>
                {task.lastError && (
                  <div className="text-[11px] text-error break-words">{task.lastError}</div>
                )}
              </div>
              <button
                type="button"
                onClick={() => onRetryTask(task.taskId)}
                disabled={busyAction !== null}
                className="rea-btn inline-flex items-center gap-1 rounded-xl border border-primary/45 bg-surface px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary-container/40 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" /> Retry
              </button>
            </div>
          ))}

          {/* Running task live indicator when no final output has arrived yet */}
          {isRunning && (
            <div className="shrink-0 rounded-xl border border-primary/45 bg-primary-container/30 px-3 py-2 flex items-center gap-2 text-xs text-ink-primary">
              <Loader2 className="h-4 w-4 text-primary animate-spin shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="font-semibold truncate">
                  {selectedCard.activeTaskTitle ?? `${selectedCard.displayName} is executing…`}
                </div>
                <div className="text-[11px] text-ink-secondary">
                  Streaming live steps automatically as they complete.
                </div>
              </div>
            </div>
          )}

          {visibleEntries.length === 0 ? (
            <div className="py-12 text-center flex flex-col items-center gap-2 text-xs text-ink-secondary px-4">
              <Terminal className="h-7 w-7 opacity-40" />
              <p className="font-medium text-ink-primary">
                No {filter === 'all' ? 'activity' : filter.replace('_', ' & ')} yet for{' '}
                {selectedCard.displayName}
              </p>
              <p className="max-w-xs text-[11px]">
                {snapshot
                  ? 'Start a run that includes this agent or tap another agent tab above to inspect its live code and tool calls.'
                  : 'Start a team run from the Control Room to watch live code, reasoning, and tool execution here.'}
              </p>
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const isCollapsed = Boolean(collapsedIds[entry.id]);
              const isLongCode = Boolean(entry.code && entry.code.length > 260);
              return (
                <article
                  key={entry.id}
                  className={`shrink-0 rounded-xl border overflow-hidden ${
                    entry.isLive
                      ? 'border-primary/60 bg-primary-container/20'
                      : entry.tone === 'error'
                        ? 'border-error/45 bg-error-container/25'
                        : 'border-outline-variant bg-surface-low'
                  }`}
                >
                  <div className="px-3 py-2 flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <div className="mt-0.5">
                        <EntryIcon entry={entry} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-ink-primary break-words">
                          {entry.title}
                        </div>
                        {(entry.subtitle || entry.timestamp) && (
                          <div className="text-[10px] font-mono-code text-ink-secondary flex flex-wrap gap-x-2">
                            {entry.subtitle && <span>{entry.subtitle}</span>}
                            <span>{formatEntryTime(entry.timestamp)}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {entry.code && (
                        <button
                          type="button"
                          onClick={() => void handleCopy(entry.id, entry.code!)}
                          aria-label={`Copy ${entry.title}`}
                          className="rounded-md border border-outline-variant bg-surface p-1 text-ink-secondary hover:text-ink-primary"
                        >
                          {copiedId === entry.id ? (
                            <Check className="h-3 w-3 text-ready" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      )}
                      {isLongCode && (
                        <button
                          type="button"
                          onClick={() => toggleCollapse(entry.id)}
                          aria-label={isCollapsed ? 'Expand snippet' : 'Collapse snippet'}
                          className="rounded-md border border-outline-variant bg-surface p-1 text-ink-secondary hover:text-ink-primary"
                        >
                          {isCollapsed ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronUp className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {entry.code && !isCollapsed && (
                    <div className="border-t border-outline-variant/80 bg-surface">
                      {entry.isMarkdown && entry.kind === 'code_output' ? (
                        <div className="px-3 py-2 text-xs text-ink-primary overflow-x-auto">
                          <SafeMarkdownView content={entry.code} />
                        </div>
                      ) : (
                        <div>
                          {entry.codeLabel && (
                            <div className="px-3 py-1 bg-surface-low/60 border-b border-outline-variant/50 text-[10px] font-mono-code text-ink-secondary">
                              {entry.codeLabel}
                            </div>
                          )}
                          <pre className="px-3 py-2 text-[11px] leading-relaxed font-mono-code text-ink-primary overflow-x-auto whitespace-pre-wrap break-words">
                            {entry.code}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>

        {/* Sticky Jump-to-Latest Button */}
        {showJumpBottom && (
          <div className="px-3 py-1.5 border-t border-outline-variant bg-surface-low flex justify-center shrink-0">
            <button
              type="button"
              onClick={jumpToBottom}
              className="rea-pop rea-btn rea-btn-primary inline-flex items-center gap-1 rounded-full bg-primary text-on-primary px-3.5 py-1 text-[11px] font-semibold cursor-pointer hover:opacity-95"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              Jump to latest
            </button>
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document === 'undefined') return drawer;
  return createPortal(drawer, document.body);
}
