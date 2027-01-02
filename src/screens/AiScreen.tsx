import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  FileCode2,
  History,
  Loader2,
  MessageSquare,
  Paperclip,
  PauseCircle,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Users,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { formatTimestamp } from '../core/format';
import { SafeMarkdownView } from '../components/SafeMarkdownView';
import { SegmentedControl } from '../ui/primitives';
import { MultiAgentControlRoom } from '../components/ai/MultiAgentControlRoom';
import { SharedRebuildJobsBar } from '../components/apkBuild/SharedRebuildJobsBar';
import { MessageActionSheet, MessageEditDialog } from '../components/ai/MessageActionSheet';
import {
  LONG_PRESS_DELAY_MS,
  applyMessageEdit,
  copyTextSafely,
  getMessageClipboardText,
  hasLongPressMoved,
  isInteractiveTarget,
  safeJsonStringify,
} from '../features/ai/messageActions';
import {
  REA_AI_MODEL,
  REA_AI_THINKING_LEVELS,
  type ReaAiThinkingLevel,
} from '../features/ai/reaAgentTools';
import {
  decideAutoContinue,
  formatAutoContinueTimeLeft,
} from '../features/ai/reaAutoContinue';
import {
  checkReaAiHealth,
  getEffectiveAiBackendUrl,
  getStoredAiBackendUrl,
  runReaAgentTurn,
  setStoredAiBackendUrl,
  type AiChatMessage,
  type AiHealthStatus,
  type AiToolCallTrace,
  type PendingEditApproval,
} from '../features/ai/reaAgentClient';
import {
  clearAllAiChatSessions,
  countSessionToolCalls,
  createAiSessionId,
  deleteAiChatSession,
  deriveSessionTitle,
  filterAiChatSessions,
  getActiveAiSessionId,
  loadAiChatSessions,
  renameAiChatSession,
  setActiveAiSessionId,
  upsertAiChatSession,
  type AiChatSession,
} from '../features/ai/aiChatHistoryStore';
import {
  buildCheckpointSummary,
  buildCrossChatMemoryContext,
  compactStepsForRateLimit,
  normalizeRestoredAiMessages,
  splitLongTextIntoChunks,
} from '../features/ai/reaAgentMemory';
import {
  MultiAgentApiClient,
  buildTeamHistoryMemoryContext,
  clearTeamRunHistory,
  deleteTeamRunHistory,
  formatRunStatusLabel,
  getRunStatusTone,
  loadTeamRunHistory,
  type StatusTone,
  type TeamRunHistoryEntry,
} from '../features/ai/multiAgent';
import {
  deleteCloudChatSession,
  deleteCloudTeamRun,
  pushChatSessionToCloud,
} from '../features/ai/historyCloudSync';
import { getFirebaseIdTokenOrNull } from '../lib/firebase';
import {
  decideChatAutoScroll,
  isNearBottom,
  type ChatScrollReason,
} from '../features/ai/chatScrollPolicy';
import {
  MAX_REVEAL_TOKENS,
  computeWordRevealStep,
  getWordRevealDelayMs,
  shouldAnimateMessageReveal,
  splitRevealTokens,
} from '../features/ai/wordReveal';
import { useAppState } from '../state/AppStateContext';

const STARTER_PROMPTS = [
  { label: 'Summarize APK', prompt: 'Give me a complete overview of the active APK project: package info, SDK versions, permissions, components, and extraction/decompilation status.' },
  { label: 'Security & Permissions', prompt: 'Audit the active APK permissions, exported components, and static security findings. List the highest-priority items with exact locations.' },
  { label: 'Detect Packers', prompt: 'Check the active APK for packer or protector stub indicators and tell me what family and remediation apply.' },
  { label: 'Search URLs & Keys', prompt: 'Search the decompiled code and resources for HTTP/HTTPS URLs, API endpoints, and potential config strings.' },
  { label: 'Inspect Native .so', prompt: 'List all native shared libraries (.so) in the active APK and inspect the main library for ABI, hardening flags, and symbols.' },
  { label: 'Map Call Graph', prompt: 'Analyze the static call graph for the active APK and highlight the main hub classes and launcher flow.' },
];


function ToolCallCard({
  trace,
  onOpenEditor,
  onNavigateRoute,
}: {
  trace: AiToolCallTrace;
  onOpenEditor?: (projectId: string, artifactId?: string) => void;
  onNavigateRoute?: (route: NonNullable<AiToolCallTrace['mutated']>['route']) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const statusIcon =
    trace.status === 'running' ? (
      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
    ) : trace.status === 'pending_approval' ? (
      <AlertTriangle className="h-3.5 w-3.5 text-caution shrink-0" />
    ) : trace.status === 'done' ? (
      <CheckCircle2 className="h-3.5 w-3.5 text-ready shrink-0" />
    ) : trace.status === 'denied' ? (
      <XCircle className="h-3.5 w-3.5 text-caution shrink-0" />
    ) : (
      <XCircle className="h-3.5 w-3.5 text-error shrink-0" />
    );

  const argPreview = useMemo(() => {
    const args = trace.arguments && typeof trace.arguments === 'object' ? trace.arguments : {};
    const keys = Object.keys(args);
    if (keys.length === 0) return '';
    return keys
      .slice(0, 3)
      .map((k) => {
        const v = args[k];
        const s = typeof v === 'string' ? v : safeJsonStringify(v);
        return `${k}=${s.length > 26 ? `${s.slice(0, 26)}…` : s}`;
      })
      .join(', ');
  }, [trace.arguments]);

  return (
    <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="rea-press w-full px-3 py-2 flex items-center gap-2 text-left hover:bg-surface-container/60 cursor-pointer transition-colors"
      >
        {statusIcon}
        <Wrench className="h-3.5 w-3.5 text-ink-secondary shrink-0" />
        <span className="font-mono-code text-[11px] font-semibold text-ink-primary truncate">
          {trace.name}
        </span>
        {argPreview && (
          <span className="text-[11px] text-ink-secondary truncate hidden sm:inline">
            ({argPreview})
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 shrink-0">
          {typeof trace.durationMs === 'number' && (
            <span className="font-mono-code text-[10px] text-ink-secondary tabular-nums">
              {trace.durationMs}ms
            </span>
          )}
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-ink-secondary" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-ink-secondary" />
          )}
        </span>
      </button>

      {trace.summary && !expanded && (
        <div className="px-3 pb-2 -mt-0.5 text-[11px] text-ink-secondary flex items-center justify-between gap-2">
          <span className="truncate">{trace.summary}</span>
          {trace.mutated?.kind === 'EDIT' && trace.mutated.projectId && onOpenEditor && (
            <button
              type="button"
              onClick={() => onOpenEditor(trace.mutated!.projectId!, trace.mutated!.artifactId)}
              className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline"
            >
              <Code2 className="h-3 w-3" /> Open Editor
            </button>
          )}
          {(trace.mutated?.kind === 'NAVIGATE_SUGGESTION' || trace.mutated?.kind === 'NAVIGATE') &&
            trace.mutated.route &&
            onNavigateRoute && (
              <button
                type="button"
                onClick={() => onNavigateRoute(trace.mutated!.route)}
                className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline capitalize"
              >
                Open {trace.mutated.screen?.replace(/_/g, ' ') || 'Screen'}
              </button>
            )}
        </div>
      )}

      {expanded && (
        <div className="px-3 pb-3 pt-1 border-t border-outline-variant/60 flex flex-col gap-2 text-[11px]">
          {trace.summary && <div className="text-ink-primary">{trace.summary}</div>}
          <div>
            <div className="text-[10px] uppercase tracking-wider text-ink-secondary mb-1">
              Arguments
            </div>
            <pre className="p-2 rounded-lg bg-canvas font-mono-code text-[10px] overflow-x-auto m-0 text-ink-primary">
              {safeJsonStringify(trace.arguments ?? {}, 2, 12_000)}
            </pre>
          </div>
          {trace.result !== undefined && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-ink-secondary mb-1">
                Result
              </div>
              <pre className="p-2 rounded-lg bg-canvas font-mono-code text-[10px] max-h-56 overflow-auto m-0 text-ink-primary">
                {safeJsonStringify(trace.result, 2, 20_000)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

class AiMessageErrorBoundary extends React.Component<
  { fallbackText?: string; children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full rounded-xl border border-error/45 bg-error-container/50 px-3 py-2 text-xs text-ink-primary">
          <div className="font-semibold text-error">Unable to render this message card.</div>
          {this.props.fallbackText && (
            <div className="mt-1 whitespace-pre-wrap break-words text-ink-secondary">
              {this.props.fallbackText.slice(0, 1200)}
            </div>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}

function teamToneClass(tone: StatusTone): string {
  switch (tone) {
    case 'ready':
      return 'border-ready/45 bg-ready-container/40 text-ink-primary';
    case 'active':
      return 'border-primary/45 bg-primary-container/35 text-ink-primary';
    case 'caution':
      return 'border-caution/50 bg-caution-container/50 text-ink-primary';
    case 'error':
      return 'border-error/45 bg-error-container/40 text-ink-primary';
    default:
      return 'border-outline-variant bg-surface text-ink-secondary';
  }
}

export function AiScreen({
  initialSessionId,
  initialMode,
  initialTeamRunId,
}: {
  initialSessionId?: string;
  initialMode?: 'chat' | 'team';
  initialTeamRunId?: string;
} = {}) {
  const {
    projects,
    selectedProjectId,
    selectedProject,
    selectProject,
    upsertProject,
    jobs,
    recordJob,
    activity,
    settings,
    logs,
    navigate,
    recordActivity,
    appendLog,
    showSnackbar,
  } = useAppState();

  const initialSession = useMemo(() => {
    const all = loadAiChatSessions();
    if (initialSessionId) {
      const target = all.find((s) => s.id === initialSessionId);
      if (target) return target;
    }
    const activeId = getActiveAiSessionId();
    if (activeId) {
      const found = all.find((s) => s.id === activeId);
      if (found) return found;
    }
    return null;
  }, [initialSessionId]);

  const [sessions, setSessions] = useState<AiChatSession[]>(() => loadAiChatSessions());
  const [activeSessionId, setActiveSessionId] = useState<string>(() =>
    initialSession?.id ?? createAiSessionId(),
  );
  const [activeSessionCreatedAt, setActiveSessionCreatedAt] = useState<number>(() =>
    initialSession?.createdAtEpochMs ?? Date.now(),
  );
  const [activeSessionTitle, setActiveSessionTitle] = useState<string>(() =>
    initialSession?.title ?? 'New AI Chat',
  );
  const [activeSessionProject, setActiveSessionProject] = useState<{
    id: string | null;
    name: string | null;
  }>(() =>
    initialSession
      ? { id: initialSession.projectId, name: initialSession.projectName }
      : { id: selectedProjectId, name: selectedProject?.name ?? null },
  );
  const [messages, setMessages] = useState<AiChatMessage[]>(() =>
    normalizeRestoredAiMessages(initialSession?.messages ?? []),
  );
  const [input, setInput] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ReaAiThinkingLevel>(
    () => initialSession?.thinkingLevel ?? 'medium',
  );
  const [requireEditApproval, setRequireEditApproval] = useState(true);
  const [viewMode, setViewMode] = useState<'chat' | 'team'>(
    () => (initialMode === 'team' || initialTeamRunId ? 'team' : 'chat'),
  );
  const [isRunning, setIsRunning] = useState(false);
  const [health, setHealth] = useState<AiHealthStatus | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingEditApproval | null>(null);
  const [attachedFile, setAttachedFile] = useState<{ label: string; content: string } | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [actionMenuMessage, setActionMenuMessage] = useState<AiChatMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<AiChatMessage | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const loadedInitialSessionIdRef = useRef<string | null>(initialSessionId ?? null);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const [revealState, setRevealState] = useState<{
    messageId: string;
    tokens: string[];
    revealedCount: number;
    visibleText: string;
  } | null>(null);
  const revealedIdsRef = useRef<Set<string>>(
    new Set((initialSession?.messages ?? []).map((m) => m.id)),
  );
  const revealTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  // Separate Team AI Run History state (never mixed with Chat history)
  const [teamRuns, setTeamRuns] = useState<TeamRunHistoryEntry[]>(() => loadTeamRunHistory());
  const [teamHistoryOpen, setTeamHistoryOpen] = useState(false);
  const [teamHistoryQuery, setTeamHistoryQuery] = useState('');
  const [confirmClearTeamHistory, setConfirmClearTeamHistory] = useState(false);
  const [requestedTeamRun, setRequestedTeamRun] = useState<{ id: string; nonce: number } | null>(
    () => (initialTeamRunId ? { id: initialTeamRunId, nonce: 1 } : null),
  );
  const [newTeamRunNonce, setNewTeamRunNonce] = useState(0);
  const teamClientRef = useRef<MultiAgentApiClient | null>(null);
  if (!teamClientRef.current) {
    teamClientRef.current = new MultiAgentApiClient({
      getAuthToken: () => getFirebaseIdTokenOrNull(),
    });
  }
  const teamRunProvider = useMemo(
    () => ({
      listRuns: async () => {
        const res = await teamClientRef.current!.listRuns(20);
        return res.runs;
      },
      getRunSnapshot: async (runId: string) => {
        return await teamClientRef.current!.getRunSnapshot(runId);
      },
    }),
    [],
  );

  const [serverConfigOpen, setServerConfigOpen] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(() => getEffectiveAiBackendUrl() ?? '');
  const [backendUrlError, setBackendUrlError] = useState<string | null>(null);
  const [backendConfigVersion, setBackendConfigVersion] = useState(0);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [nowEpochMs, setNowEpochMs] = useState(() => Date.now());
  const [autoResume, setAutoResume] = useState<{
    msgId: string;
    resumeAtEpochMs: number;
    batchNumber: number;
    maxBatches: number;
    deadlineEpochMs: number | null;
  } | null>(null);
  const [autoStopNote, setAutoStopNote] = useState<{
    msgId: string;
    reason: 'CAP_REACHED' | 'TIME_LIMIT_REACHED';
  } | null>(null);

  const priorStepsRef = useRef<unknown[]>(initialSession?.priorSteps ?? []);
  const autoBatchesUsedRef = useRef(0);
  const autoStartedAtEpochMsRef = useRef<number | null>(null);
  const autoResumeTimerRef = useRef<number | null>(null);
  const continueCheckpointRef = useRef<
    ((msg: AiChatMessage, fromAuto?: boolean) => Promise<void>) | null
  >(null);

  const cancelAutoResume = () => {
    if (autoResumeTimerRef.current !== null) {
      window.clearTimeout(autoResumeTimerRef.current);
      autoResumeTimerRef.current = null;
    }
    setAutoResume(null);
  };

  const clearRevealTimer = () => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  };

  const finishRevealImmediately = useCallback((messageId?: string) => {
    clearRevealTimer();
    setRevealState((prev) => {
      if (!prev) return null;
      if (messageId && prev.messageId !== messageId) return prev;
      revealedIdsRef.current.add(prev.messageId);
      return null;
    });
  }, []);

  const markMessagesRevealed = useCallback((msgs: AiChatMessage[]) => {
    clearRevealTimer();
    revealedIdsRef.current = new Set(msgs.map((m) => m.id));
    setRevealState(null);
  }, []);

  const triggerWordReveal = (messageId: string, fullText: string) => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (
      !shouldAnimateMessageReveal({
        messageId,
        role: 'assistant',
        text: fullText,
        activeRevealId: revealState?.messageId ?? null,
        completedIds: revealedIdsRef.current,
        prefersReducedMotion,
      })
    ) {
      revealedIdsRef.current.add(messageId);
      return;
    }
    const tokens = splitRevealTokens(fullText);
    // Skip per-token animation for long replies so mobile WebViews never thrash markdown re-parsing
    if (fullText.length > 2_500 || tokens.length <= 1 || tokens.length > Math.min(MAX_REVEAL_TOKENS, 450)) {
      revealedIdsRef.current.add(messageId);
      return;
    }
    clearRevealTimer();
    setRevealState({ messageId, tokens, revealedCount: 1, visibleText: tokens[0] ?? '' });
  };

  useEffect(() => {
    if (!revealState) return;
    if (typeof document !== 'undefined' && document.hidden) {
      revealedIdsRef.current.add(revealState.messageId);
      setRevealState(null);
      return;
    }
    if (revealState.revealedCount >= revealState.tokens.length) {
      revealedIdsRef.current.add(revealState.messageId);
      setRevealState(null);
      return;
    }
    const delay = getWordRevealDelayMs(revealState.tokens.length);
    revealTimerRef.current = window.setTimeout(() => {
      setRevealState((prev) => {
        if (!prev) return null;
        const step = computeWordRevealStep(prev.tokens.length, prev.revealedCount, 1);
        const nextCount = Math.min(prev.tokens.length, prev.revealedCount + step);
        if (nextCount >= prev.tokens.length) {
          revealedIdsRef.current.add(prev.messageId);
          return null;
        }
        const appended = prev.tokens.slice(prev.revealedCount, nextCount).join('');
        return {
          ...prev,
          revealedCount: nextCount,
          visibleText: prev.visibleText + appended,
        };
      });
    }, delay);
    return () => clearRevealTimer();
  }, [revealState]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        finishRevealImmediately();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [finishRevealImmediately]);

  const revealCount = revealState?.revealedCount ?? 0;
  useEffect(() => {
    if (revealCount === 0) return;
    if (shouldFollowRef.current) {
      scrollContainerToBottom('auto');
    }
  }, [revealCount]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [input]);

  useEffect(() => {
    if (!historyOpen && !teamHistoryOpen && !serverConfigOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (historyOpen) setHistoryOpen(false);
      else if (teamHistoryOpen) setTeamHistoryOpen(false);
      else if (serverConfigOpen) setServerConfigOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyOpen, teamHistoryOpen, serverConfigOpen]);

  useEffect(() => () => {
    if (autoResumeTimerRef.current !== null) {
      window.clearTimeout(autoResumeTimerRef.current);
      autoResumeTimerRef.current = null;
    }
    if (scrollRafRef.current !== null) {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    clearRevealTimer();
  }, []);
  const buildSessionSaveKey = (
    id: string,
    level: ReaAiThinkingLevel,
    project: { id: string | null; name: string | null },
    msgs: AiChatMessage[],
  ) =>
    `${id}|${level}|${project.id ?? ''}|${project.name ?? ''}|${msgs.length}|${msgs.map((m) => `${m.id}:${(typeof m.text === 'string' ? m.text : '').length}:${m.errorBanner?.length ?? 0}:${m.canContinue ? 1 : 0}:${m.pauseReason ?? ''}:${m.remainingChunks?.length ?? 0}:${m.remainingResponseChunks?.length ?? 0}:${m.toolCalls?.length ?? 0}:${Array.isArray(m.toolCalls) ? m.toolCalls.map((t) => t.status).join(',') : ''}`).join(';')}`;
  const lastSavedKeyRef = useRef<string>(
    initialSession
      ? buildSessionSaveKey(
          initialSession.id,
          initialSession.thinkingLevel,
          { id: initialSession.projectId, name: initialSession.projectName },
          initialSession.messages,
        )
      : '',
  );
  const abortRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const shouldFollowRef = useRef(true);
  const scrollReasonRef = useRef<ChatScrollReason>('session_switch');
  const touchStartYRef = useRef<number | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const scrollContainerToBottom = (behavior: 'auto' | 'smooth') => {
    if (scrollRafRef.current !== null) {
      if (behavior === 'auto') return;
      window.cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = scrollContainerRef.current;
      if (!el) return;
      try {
        el.scrollTo({ top: el.scrollHeight, behavior });
      } catch {
        el.scrollTop = el.scrollHeight;
      }
    });
  };

  const handleConversationScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const nearBottom = isNearBottom({
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    });
    shouldFollowRef.current = nearBottom;
    if (nearBottom) {
      setShowJumpToLatest(false);
    }
  };

  const handleJumpToLatest = () => {
    shouldFollowRef.current = true;
    scrollReasonRef.current = 'manual_jump';
    setShowJumpToLatest(false);
    scrollContainerToBottom('smooth');
  };

  const filteredSessions = useMemo(
    () => filterAiChatSessions(sessions, historyQuery),
    [sessions, historyQuery],
  );

  const filteredTeamRuns = useMemo(() => {
    const q = teamHistoryQuery.trim().toLowerCase();
    if (!q) return teamRuns;
    return teamRuns.filter((run) => {
      if (run.userRequest.toLowerCase().includes(q)) return true;
      if (run.projectName?.toLowerCase().includes(q)) return true;
      if (run.status.toLowerCase().includes(q)) return true;
      if (run.finalSummary?.toLowerCase().includes(q)) return true;
      return run.agents.some(
        (a) =>
          a.displayName.toLowerCase().includes(q) ||
          a.tasks.some((t) => t.title.toLowerCase().includes(q)),
      );
    });
  }, [teamRuns, teamHistoryQuery]);

  // Honor route changes targeting Team mode or a specific Team run (e.g., from HistoryScreen)
  useEffect(() => {
    if (initialMode === 'team' || initialTeamRunId) {
      setViewMode('team');
    } else if (initialMode === 'chat') {
      setViewMode('chat');
    }
    if (initialTeamRunId) {
      setTeamRuns(loadTeamRunHistory());
      setRequestedTeamRun((prev) => ({
        id: initialTeamRunId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    }
  }, [initialMode, initialTeamRunId]);

  // Tick a 1s countdown while a paused message is in its retry cooldown or auto-resume window
  useEffect(() => {
    const activePause = messages.find(
      (m) =>
        m.canContinue &&
        m.pausedAtEpochMs &&
        m.retryAfterSeconds &&
        m.pausedAtEpochMs + m.retryAfterSeconds * 1000 > Date.now(),
    );
    const activeAuto = autoResume && autoResume.resumeAtEpochMs > Date.now();
    if (!activePause && !activeAuto) return;
    const timer = window.setInterval(() => setNowEpochMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [messages, autoResume]);

  // Only reload when initialSessionId actually changes so mid-reply project updates never abort the active turn
  useEffect(() => {
    if (!initialSessionId) {
      loadedInitialSessionIdRef.current = null;
      return;
    }
    if (loadedInitialSessionIdRef.current === initialSessionId) return;
    loadedInitialSessionIdRef.current = initialSessionId;
    const all = loadAiChatSessions();
    setSessions(all);
    const target = all.find((s) => s.id === initialSessionId);
    if (!target) return;
    const targetProject = { id: target.projectId, name: target.projectName };
    lastSavedKeyRef.current = buildSessionSaveKey(
      target.id,
      target.thinkingLevel,
      targetProject,
      target.messages,
    );
    abortRef.current?.abort();
    setPendingApproval(null);
    cancelAutoResume();
    autoBatchesUsedRef.current = 0;
    autoStartedAtEpochMsRef.current = null;
    setAutoStopNote(null);
    setIsRunning(false);
    setActiveSessionId(target.id);
    setActiveSessionCreatedAt(target.createdAtEpochMs);
    setActiveSessionTitle(target.title);
    setActiveSessionProject(targetProject);
    scrollReasonRef.current = 'session_switch';
    shouldFollowRef.current = true;
    setShowJumpToLatest(false);
    const restoredMessages = normalizeRestoredAiMessages(target.messages);
    markMessagesRevealed(restoredMessages);
    setMessages(restoredMessages);
    setThinkingLevel(target.thinkingLevel);
    priorStepsRef.current = target.priorSteps ?? [];
    setActiveAiSessionId(target.id);
    if (target.projectId && projectsRef.current.some((p) => p.id === target.projectId)) {
      selectProject(target.projectId);
    }
  }, [initialSessionId, selectProject, markMessagesRevealed]);

  const refreshAiHealth = async () => {
    setCheckingHealth(true);
    try {
      const status = await checkReaAiHealth();
      setHealth(status);
      if (status.errorCode === 'BACKEND_NOT_CONNECTED') {
        setServerConfigOpen(true);
      }
      return status;
    } finally {
      setCheckingHealth(false);
    }
  };

  useEffect(() => {
    let active = true;
    setCheckingHealth(true);
    checkReaAiHealth()
      .then((status) => {
        if (!active) return;
        setHealth(status);
        if (status.errorCode === 'BACKEND_NOT_CONNECTED') {
          setServerConfigOpen(true);
        }
      })
      .finally(() => {
        if (active) setCheckingHealth(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveBackendUrl = async () => {
    setBackendUrlError(null);
    try {
      const trimmed = backendUrlInput.trim();
      const saved = setStoredAiBackendUrl(trimmed || null);
      setBackendUrlInput(saved ?? '');
      setBackendConfigVersion((v) => v + 1);
      const status = await refreshAiHealth();
      if (status.ok && status.configured) {
        setServerConfigOpen(false);
        showSnackbar(`Connected to AI backend (${status.toolCount} tools).`);
      } else if (status.ok && !status.configured) {
        setBackendUrlError('Connected to server, but the Gemini server key is not configured on it yet.');
      } else if (status.error) {
        setBackendUrlError(status.error);
      }
    } catch (err) {
      setBackendUrlError(err instanceof Error ? err.message : 'Invalid backend URL.');
    }
  };

  const handleClearBackendUrl = async () => {
    setBackendUrlError(null);
    setStoredAiBackendUrl(null);
    setBackendUrlInput(getEffectiveAiBackendUrl() ?? '');
    setBackendConfigVersion((v) => v + 1);
    await refreshAiHealth();
  };

  // Auto-save current session only when its content or explicit metadata actually changes
  useEffect(() => {
    if (messages.length === 0) return;
    const saveKey = buildSessionSaveKey(
      activeSessionId,
      thinkingLevel,
      activeSessionProject,
      messages,
    );
    if (saveKey === lastSavedKeyRef.current) return;
    lastSavedKeyRef.current = saveKey;
    const firstUser = messages.find((m) => m.role === 'user');
    const title =
      activeSessionTitle && activeSessionTitle !== 'New AI Chat'
        ? activeSessionTitle
        : deriveSessionTitle(firstUser?.text ?? 'AI Chat');
    if (title !== activeSessionTitle && firstUser) {
      setActiveSessionTitle(title);
    }
    const savedSession: AiChatSession = {
      id: activeSessionId,
      title,
      projectId: activeSessionProject.id,
      projectName: activeSessionProject.name,
      thinkingLevel,
      messages,
      priorSteps: priorStepsRef.current,
      createdAtEpochMs: activeSessionCreatedAt,
      updatedAtEpochMs: Date.now(),
    };
    const saveNow = () => {
      try {
        const updated = upsertAiChatSession(savedSession);
        setSessions(updated);
        setActiveAiSessionId(activeSessionId);
      } catch {
        // Never crash the AI screen if localStorage is temporarily full or blocked
      }
    };
    const localSaveTimer = isRunning
      ? window.setTimeout(saveNow, 300)
      : undefined;
    if (!isRunning) {
      saveNow();
    }
    const cloudPushTimer = window.setTimeout(() => {
      void pushChatSessionToCloud(savedSession).catch(() => undefined);
    }, 1500);
    return () => {
      if (localSaveTimer !== undefined) window.clearTimeout(localSaveTimer);
      window.clearTimeout(cloudPushTimer);
    };
  }, [
    messages,
    activeSessionId,
    activeSessionCreatedAt,
    activeSessionTitle,
    activeSessionProject,
    thinkingLevel,
    isRunning,
  ]);

  useEffect(() => {
    if (messages.length === 0) {
      setShowJumpToLatest(false);
      shouldFollowRef.current = true;
      scrollReasonRef.current = 'assistant_update';
      return;
    }
    const el = scrollContainerRef.current;
    const nearBottom = el
      ? isNearBottom({
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
        })
      : true;
    const reason: ChatScrollReason =
      scrollReasonRef.current === 'session_switch' || scrollReasonRef.current === 'user_sent'
        ? scrollReasonRef.current
        : pendingApproval
          ? 'approval_prompt'
          : 'assistant_update';
    scrollReasonRef.current = 'assistant_update';

    const decision = decideChatAutoScroll({
      userScrolledUp: !shouldFollowRef.current,
      // When the user was already following at bottom before new content increased scrollHeight,
      // keep following instead of treating the newly added content height as a manual scroll-up.
      isNearBottom: shouldFollowRef.current || nearBottom,
      reason,
    });
    shouldFollowRef.current = decision.nextShouldFollow;
    setShowJumpToLatest(decision.showJumpButton);
    if (decision.shouldScroll) {
      scrollContainerToBottom(decision.behavior);
    }
  }, [messages, pendingApproval]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const crossChatMemory = useMemo(
    () =>
      buildCrossChatMemoryContext({
        sessions,
        activeSessionId,
        activeProjectId: selectedProjectId,
        activeProjectName: selectedProject?.name ?? null,
      }),
    [sessions, activeSessionId, selectedProjectId, selectedProject?.name],
  );

  const teamMemory = useMemo(
    () =>
      buildTeamHistoryMemoryContext({
        entries: teamRuns,
        activeProjectId: selectedProjectId,
      }),
    [teamRuns, selectedProjectId],
  );

  const activeProjectContext = useMemo(() => {
    const baseLines = !selectedProject
      ? [`Selected project: none. Total imported projects: ${projects.length}.`]
      : [
          `Active projectId: ${selectedProject.id}`,
          `Name: ${selectedProject.name}`,
          `Package: ${selectedProject.packageNameHint ?? 'unknown'}`,
          `Version: ${selectedProject.versionName ?? 'unknown'} (${selectedProject.versionCode ?? 'n/a'})`,
          `Container: ${selectedProject.containerType}`,
          `Validation: ${selectedProject.validationStatus}`,
          `Analysis: ${selectedProject.analysisStatus}`,
          `Total imported projects: ${projects.length}`,
        ];
    if (crossChatMemory.contextText) {
      baseLines.push('', crossChatMemory.contextText);
    }
    if (teamMemory.contextText) {
      baseLines.push('', teamMemory.contextText);
    }
    return baseLines.join('\n');
  }, [projects.length, selectedProject, crossChatMemory.contextText, teamMemory.contextText]);

  const handleResetChat = () => {
    cancelAutoResume();
    autoBatchesUsedRef.current = 0;
    autoStartedAtEpochMsRef.current = null;
    setAutoStopNote(null);
    abortRef.current?.abort();
    setPendingApproval(null);
    priorStepsRef.current = [];
    lastSavedKeyRef.current = '';
    const nextId = createAiSessionId();
    setActiveSessionId(nextId);
    setActiveSessionCreatedAt(Date.now());
    setActiveSessionTitle('New AI Chat');
    setActiveSessionProject({ id: selectedProjectId, name: selectedProject?.name ?? null });
    setActiveAiSessionId(null);
    markMessagesRevealed([]);
    setMessages([]);
    setAttachedFile(null);
    setIsRunning(false);
    setHistoryOpen(false);
  };

  const handleOpenSession = (session: AiChatSession) => {
    cancelAutoResume();
    autoBatchesUsedRef.current = 0;
    autoStartedAtEpochMsRef.current = null;
    setAutoStopNote(null);
    const targetProject = { id: session.projectId, name: session.projectName };
    lastSavedKeyRef.current = buildSessionSaveKey(
      session.id,
      session.thinkingLevel,
      targetProject,
      session.messages,
    );
    abortRef.current?.abort();
    setPendingApproval(null);
    setIsRunning(false);
    setActiveSessionId(session.id);
    setActiveSessionCreatedAt(session.createdAtEpochMs);
    setActiveSessionTitle(session.title);
    setActiveSessionProject(targetProject);
    scrollReasonRef.current = 'session_switch';
    shouldFollowRef.current = true;
    setShowJumpToLatest(false);
    const restoredMessages = normalizeRestoredAiMessages(session.messages);
    markMessagesRevealed(restoredMessages);
    setMessages(restoredMessages);
    setThinkingLevel(session.thinkingLevel);
    priorStepsRef.current = session.priorSteps ?? [];
    setActiveAiSessionId(session.id);
    if (session.projectId && projects.some((p) => p.id === session.projectId)) {
      selectProject(session.projectId);
    }
    setHistoryOpen(false);
    setEditingSessionId(null);
    setConfirmClearAll(false);
  };

  const handleSaveRename = (sessionId: string) => {
    const cleaned = editingTitle.trim();
    if (!cleaned) {
      setEditingSessionId(null);
      return;
    }
    const next = renameAiChatSession(sessionId, cleaned);
    setSessions(next);
    const renamed = next.find((s) => s.id === sessionId);
    if (renamed) {
      void pushChatSessionToCloud(renamed);
    }
    if (sessionId === activeSessionId) {
      setActiveSessionTitle(deriveSessionTitle(cleaned));
    }
    setEditingSessionId(null);
  };

  const handleDeleteSession = (sessionId: string) => {
    const next = deleteAiChatSession(sessionId);
    setSessions(next);
    void deleteCloudChatSession(sessionId);
    if (sessionId === activeSessionId) {
      handleResetChat();
    }
  };

  const handleClearAllSessions = () => {
    clearAllAiChatSessions();
    setSessions([]);
    setConfirmClearAll(false);
    handleResetChat();
    showSnackbar('All saved AI chats cleared.');
  };

  const handleOpenTeamRun = (runId: string) => {
    setViewMode('team');
    setRequestedTeamRun((prev) => ({ id: runId, nonce: (prev?.nonce ?? 0) + 1 }));
    setTeamHistoryOpen(false);
    setConfirmClearTeamHistory(false);
  };

  const handleStartNewTeamRun = () => {
    setViewMode('team');
    setNewTeamRunNonce((n) => n + 1);
    setTeamHistoryOpen(false);
    setConfirmClearTeamHistory(false);
  };

  const handleDeleteTeamRun = (runId: string) => {
    setTeamRuns(deleteTeamRunHistory(runId));
    void deleteCloudTeamRun(runId);
    void teamClientRef.current?.deleteRun(runId).catch(() => {
      // Best-effort remote deletion when signed in; local Team history entry is already removed
    });
  };

  const handleClearTeamHistory = () => {
    clearTeamRunHistory();
    setTeamRuns([]);
    setConfirmClearTeamHistory(false);
    showSnackbar('Local Team AI history cleared. Chat history is untouched.');
  };

  const handleAskChatAboutTeamRun = (prompt: string) => {
    setTeamHistoryOpen(false);
    setConfirmClearTeamHistory(false);
    setViewMode('chat');
    setTimeout(() => {
      void sendMessage(prompt);
    }, 30);
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  const openMessageActionMenu = (msg: AiChatMessage) => {
    try {
      navigator.vibrate?.(12);
    } catch {
      // Vibration is optional and unsupported in some WebViews
    }
    setActionMenuMessage(msg);
  };

  const createMessagePressHandlers = (msg: AiChatMessage) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (isInteractiveTarget(e.target)) return;
      cancelLongPress();
      longPressStartRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        longPressStartRef.current = null;
        openMessageActionMenu(msg);
      }, LONG_PRESS_DELAY_MS);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const start = longPressStartRef.current;
      if (!start) return;
      if (hasLongPressMoved(start.x, start.y, e.clientX, e.clientY)) {
        cancelLongPress();
      }
    },
    onPointerUp: () => cancelLongPress(),
    onPointerCancel: () => cancelLongPress(),
    onPointerLeave: () => cancelLongPress(),
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      if (isInteractiveTarget(e.target)) return;
      const selected = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
      if (selected && selected.trim().length > 0) return;
      e.preventDefault();
      cancelLongPress();
      openMessageActionMenu(msg);
    },
  });

  const handleCopyMessageFromMenu = (msg: AiChatMessage) => {
    const text = getMessageClipboardText(msg);
    if (!text) return;
    void copyTextSafely(text).then((ok) => {
      if (ok) {
        setCopiedMessageId(msg.id);
        showSnackbar('Message copied.');
        window.setTimeout(() => {
          setCopiedMessageId((prev) => (prev === msg.id ? null : prev));
        }, 1600);
      } else {
        showSnackbar('Could not copy message on this device.');
      }
    });
  };

  const handleSaveEditedMessage = async (
    target: AiChatMessage,
    newText: string,
    resend: boolean,
  ) => {
    setEditingMessage(null);
    const updated = applyMessageEdit({
      messages,
      priorSteps: priorStepsRef.current,
      messageId: target.id,
      newText,
      resend,
    });
    if (!updated.ok || !updated.editedMessage) return;

    cancelAutoResume();
    priorStepsRef.current = updated.priorSteps;

    if (updated.shouldResend) {
      const assistantId = `a_${Date.now() + 1}`;
      const placeholder: AiChatMessage = {
        id: assistantId,
        role: 'assistant',
        text: '',
        thoughts: [],
        toolCalls: [],
        timestampEpochMs: Date.now(),
      };
      scrollReasonRef.current = 'user_sent';
      shouldFollowRef.current = true;
      setShowJumpToLatest(false);
      setMessages([...updated.messages, placeholder]);
      await executeAgentBatch({
        assistantId,
        promptText: updated.editedMessage.text,
        resumeMode: false,
      });
      return;
    }

    revealedIdsRef.current.add(updated.editedMessage.id);
    setMessages(updated.messages);
    showSnackbar('Message updated.');
  };

  const handleStop = () => {
    cancelAutoResume();
    abortRef.current?.abort();
    if (pendingApproval) {
      pendingApproval.resolve(false);
      setPendingApproval(null);
    }
  };

  const handleAttachFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 250 * 1024) {
      showSnackbar('Attached snippet must be under 250 KB.');
      return;
    }
    const text = await file.text();
    setAttachedFile({ label: file.name, content: text });
  };

  const executeAgentBatch = async (opts: {
    assistantId: string;
    promptText: string;
    attachedContext?: { label: string; content: string } | null;
    resumeMode: boolean;
    existingThoughts?: string[];
    existingToolCalls?: AiToolCallTrace[];
    existingPartialText?: string;
    remainingChunks?: string[];
  }) => {
    const remaining = opts.remainingChunks ?? [];
    setIsRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await runReaAgentTurn({
        userText: opts.promptText,
        attachedContext: opts.attachedContext ?? null,
        priorSteps: priorStepsRef.current,
        existingThoughts: opts.existingThoughts,
        existingToolCalls: opts.existingToolCalls,
        resumeMode: opts.resumeMode,
        remainingChunksCount: remaining.length,
        thinkingLevel,
        activeProjectContext,
        requireEditApproval,
        signal: controller.signal,
        toolContext: {
          projects,
          selectedProjectId,
          activeProjectIdRef: { current: selectedProjectId },
          logs,
          jobs,
          activity,
          securityLimits: settings.securityLimits,
          navigate,
          selectProject,
          upsertProject,
          recordJob,
          recordActivity,
          appendLog,
          showSnackbar,
          caller: 'chat_ai',
          getAuthToken: () => getFirebaseIdTokenOrNull(),
          teamRunProvider,
        },
        onProgress: (update) => {
          if (update.partialSteps && update.partialSteps.length > 0) {
            priorStepsRef.current = compactStepsForRateLimit(update.partialSteps, 120_000, 60);
          }
          setMessages((prev) => {
            const nextMsgs = prev.map((m) =>
              m.id === opts.assistantId
                ? {
                    ...m,
                    thoughts: update.thoughts,
                    toolCalls: update.toolCalls,
                    text: update.text ?? m.text,
                  }
                : m,
            );
            if (update.roundComplete) {
              try {
                const firstUser = nextMsgs.find((m) => m.role === 'user');
                const title =
                  activeSessionTitle && activeSessionTitle !== 'New AI Chat'
                    ? activeSessionTitle
                    : deriveSessionTitle(firstUser?.text ?? 'AI Chat');
                upsertAiChatSession({
                  id: activeSessionId,
                  title,
                  projectId: activeSessionProject.id,
                  projectName: activeSessionProject.name,
                  thinkingLevel,
                  messages: nextMsgs,
                  priorSteps: priorStepsRef.current,
                  createdAtEpochMs: activeSessionCreatedAt,
                  updatedAtEpochMs: Date.now(),
                });
              } catch {
                // Non-fatal persistence guard
              }
            }
            return nextMsgs;
          });
        },
        onRequestApproval: (pending) => {
          setPendingApproval(pending);
        },
      });

      // Compact atomically (never raw .slice(-60), which breaks thought_signature + turn order)
      priorStepsRef.current = compactStepsForRateLimit(result.nextSteps, 120_000, 60);
      const pausedAt = Date.now();
      setNowEpochMs(pausedAt);

      // If this chunk succeeded normally but there are more queued prompt chunks, pause and ask to continue
      const remainingResponseParts = result.remainingResponseChunks ?? [];
      const hasMoreChunks = !result.aborted && !result.canContinue && !result.errorBanner && remaining.length > 0;
      const finalCanContinue = Boolean(result.canContinue || hasMoreChunks);
      const finalPauseReason = result.pauseReason ?? (hasMoreChunks ? 'ROUND_LIMIT' : undefined);
      const mergedResponseText =
        opts.existingPartialText && opts.existingPartialText.trim() && result.finalText && result.finalText.trim()
          ? `${opts.existingPartialText.trim()}\n\n${result.finalText.trim()}`
          : result.finalText || opts.existingPartialText || '';
      const finalText = result.aborted
        ? result.finalText || opts.existingPartialText || 'Stopped by user.'
        : hasMoreChunks
          ? buildCheckpointSummary({
              toolCalls: result.toolCalls,
              partialText: mergedResponseText,
              reason: 'ROUND_LIMIT',
              remainingChunks: remaining.length,
            })
          : mergedResponseText;

      if (!result.aborted && finalText) {
        triggerWordReveal(opts.assistantId, result.finalText || finalText);
        if (opts.existingPartialText) {
          revealedIdsRef.current.add(opts.assistantId);
          setRevealState((prev) => (prev?.messageId === opts.assistantId ? null : prev));
        }
      } else {
        revealedIdsRef.current.add(opts.assistantId);
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === opts.assistantId
            ? {
                ...m,
                role: 'assistant',
                text: finalText,
                errorBanner: result.errorBanner,
                thoughts: result.thoughts,
                toolCalls: result.toolCalls,
                canContinue: finalCanContinue,
                pauseReason: finalCanContinue ? finalPauseReason : undefined,
                retryAfterSeconds: result.retryAfterSeconds,
                pausedAtEpochMs: finalCanContinue ? pausedAt : undefined,
                remainingChunks: finalCanContinue ? remaining : undefined,
                remainingResponseChunks:
                  finalCanContinue && remainingResponseParts.length > 0
                    ? remainingResponseParts
                    : undefined,
              }
            : m,
        ),
      );
      if (!result.aborted && !finalCanContinue && !result.errorBanner && result.deferredRoute) {
        const nextRoute = result.deferredRoute;
        setTimeout(() => navigate(nextRoute), 50);
      }

      if (finalCanContinue) {
        const autoDecision = decideAutoContinue({
          enabled: settings.aiAutoContinue,
          autoContinueResponses: settings.aiAutoContinueResponses,
          pauseReason: finalPauseReason,
          aborted: result.aborted,
          errorBanner: result.errorBanner,
          retryAfterSeconds: result.retryAfterSeconds,
          autoBatchesUsed: autoBatchesUsedRef.current,
          maxBatches: settings.aiAutoContinueMaxBatches,
          maxMinutes: settings.aiAutoContinueMaxMinutes,
          intervalSeconds: settings.aiAutoContinueIntervalSeconds,
          autoStartedAtEpochMs: autoStartedAtEpochMsRef.current,
          nowEpochMs: pausedAt,
        });
        if (autoDecision.shouldAutoContinue) {
          if (autoStartedAtEpochMsRef.current === null) {
            autoStartedAtEpochMsRef.current = pausedAt;
          }
          const deadlineEpochMs =
            settings.aiAutoContinueMaxMinutes > 0
              ? autoStartedAtEpochMsRef.current + settings.aiAutoContinueMaxMinutes * 60_000
              : null;
          setAutoStopNote(null);
          const nextBatchNumber = autoBatchesUsedRef.current + 1;
          autoBatchesUsedRef.current = nextBatchNumber;
          const maxBatches = settings.aiAutoContinueMaxBatches;
          const resumeSnapshot: AiChatMessage = {
            id: opts.assistantId,
            role: 'assistant',
            text: finalText,
            errorBanner: result.errorBanner,
            thoughts: result.thoughts,
            toolCalls: result.toolCalls,
            canContinue: true,
            pauseReason: finalPauseReason,
            retryAfterSeconds: result.retryAfterSeconds,
            pausedAtEpochMs: pausedAt,
            remainingChunks: remaining,
            remainingResponseChunks:
              remainingResponseParts.length > 0 ? remainingResponseParts : undefined,
            timestampEpochMs: pausedAt,
          };
          const delayMs = autoDecision.delaySeconds * 1000;
          setAutoResume({
            msgId: opts.assistantId,
            resumeAtEpochMs: pausedAt + delayMs,
            batchNumber: nextBatchNumber,
            maxBatches,
            deadlineEpochMs,
          });
          if (autoResumeTimerRef.current !== null) {
            window.clearTimeout(autoResumeTimerRef.current);
          }
          autoResumeTimerRef.current = window.setTimeout(() => {
            autoResumeTimerRef.current = null;
            setAutoResume(null);
            void continueCheckpointRef.current?.(resumeSnapshot, true);
          }, delayMs);
        } else if (
          autoDecision.reason === 'CAP_REACHED' ||
          autoDecision.reason === 'TIME_LIMIT_REACHED'
        ) {
          setAutoStopNote({ msgId: opts.assistantId, reason: autoDecision.reason });
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Request cancelled.'
          : err instanceof Error
            ? err.message
            : 'Unable to reach Gemini AI service.';
      // NEVER replace role='assistant' with role='error' — keep all tool calls, thoughts, and partial progress intact
      setMessages((prev) =>
        prev.map((m) =>
          m.id === opts.assistantId
            ? {
                ...m,
                role: 'assistant',
                errorBanner: msg,
                canContinue: true,
                pauseReason: 'ERROR',
                pausedAtEpochMs: Date.now(),
              }
            : m,
        ),
      );
    } finally {
      setTeamRuns(loadTeamRunHistory());
      setPendingApproval(null);
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const sendMessage = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? input).trim();
    if (!prompt || isRunning) return;
    cancelAutoResume();
    autoBatchesUsedRef.current = 0;
    autoStartedAtEpochMsRef.current = null;
    setAutoStopNote(null);

    const currentAttachment = attachedFile;
    if (!promptOverride) setInput('');
    setAttachedFile(null);

    const chunks = splitLongTextIntoChunks(prompt);
    const firstChunk = chunks[0] ?? prompt;
    const queuedChunks = chunks.slice(1);

    const userMsg: AiChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text:
        queuedChunks.length > 0
          ? `${firstChunk}\n\n_(Split into ${chunks.length} parts to stay within rate limits)_`
          : prompt,
      attachedLabel: currentAttachment?.label,
      timestampEpochMs: Date.now(),
    };
    const assistantId = `a_${Date.now() + 1}`;
    const placeholder: AiChatMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      thoughts: [],
      toolCalls: [],
      timestampEpochMs: Date.now(),
    };

    // Re-engage auto-follow when the user sends a fresh prompt
    scrollReasonRef.current = 'user_sent';
    shouldFollowRef.current = true;
    setShowJumpToLatest(false);

    // Clear stale continue flags on older messages once user starts a fresh message
    setMessages((prev) => [
      ...prev.map((m) =>
        m.canContinue
          ? { ...m, canContinue: false, remainingResponseChunks: undefined }
          : m,
      ),
      userMsg,
      placeholder,
    ]);

    await executeAgentBatch({
      assistantId,
      promptText: firstChunk,
      attachedContext: currentAttachment,
      resumeMode: false,
      remainingChunks: queuedChunks,
    });
  };

  const handleContinueCheckpoint = async (msg: AiChatMessage, fromAuto = false) => {
    if (!msg.canContinue) return;
    if (!fromAuto && isRunning) return;
    cancelAutoResume();
    if (!fromAuto) {
      autoBatchesUsedRef.current = 0;
      autoStartedAtEpochMsRef.current = null;
      setAutoStopNote(null);
    }

    // Fast path: reveal next locally-buffered long-response chunk without an extra API call
    const queuedResponseParts = msg.remainingResponseChunks ?? [];
    if (queuedResponseParts.length > 0) {
      const nextPart = queuedResponseParts[0] ?? '';
      const restParts = queuedResponseParts.slice(1);
      const nextText = msg.text.trim() ? `${msg.text.trim()}\n\n${nextPart}` : nextPart;
      const hasMoreParts = restParts.length > 0;
      const pausedAt = Date.now();
      setNowEpochMs(pausedAt);
      revealedIdsRef.current.add(msg.id);
      setRevealState((prev) => (prev?.messageId === msg.id ? null : prev));

      const nextSnapshot: AiChatMessage = {
        ...msg,
        text: nextText,
        canContinue: hasMoreParts,
        pauseReason: hasMoreParts ? 'RESPONSE_LIMIT' : undefined,
        pausedAtEpochMs: hasMoreParts ? pausedAt : undefined,
        remainingResponseChunks: hasMoreParts ? restParts : undefined,
      };
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? nextSnapshot : m)));

      if (hasMoreParts) {
        const autoDecision = decideAutoContinue({
          enabled: settings.aiAutoContinue,
          autoContinueResponses: settings.aiAutoContinueResponses,
          pauseReason: 'RESPONSE_LIMIT',
          autoBatchesUsed: autoBatchesUsedRef.current,
          maxBatches: settings.aiAutoContinueMaxBatches,
          maxMinutes: settings.aiAutoContinueMaxMinutes,
          intervalSeconds: settings.aiAutoContinueIntervalSeconds,
          autoStartedAtEpochMs: autoStartedAtEpochMsRef.current,
          nowEpochMs: pausedAt,
        });
        if (autoDecision.shouldAutoContinue) {
          if (autoStartedAtEpochMsRef.current === null) {
            autoStartedAtEpochMsRef.current = pausedAt;
          }
          const deadlineEpochMs =
            settings.aiAutoContinueMaxMinutes > 0
              ? autoStartedAtEpochMsRef.current + settings.aiAutoContinueMaxMinutes * 60_000
              : null;
          setAutoStopNote(null);
          const nextBatchNumber = autoBatchesUsedRef.current + 1;
          autoBatchesUsedRef.current = nextBatchNumber;
          const delayMs = autoDecision.delaySeconds * 1000;
          setAutoResume({
            msgId: msg.id,
            resumeAtEpochMs: pausedAt + delayMs,
            batchNumber: nextBatchNumber,
            maxBatches: settings.aiAutoContinueMaxBatches,
            deadlineEpochMs,
          });
          if (autoResumeTimerRef.current !== null) {
            window.clearTimeout(autoResumeTimerRef.current);
          }
          autoResumeTimerRef.current = window.setTimeout(() => {
            autoResumeTimerRef.current = null;
            setAutoResume(null);
            void continueCheckpointRef.current?.(nextSnapshot, true);
          }, delayMs);
        } else if (
          autoDecision.reason === 'CAP_REACHED' ||
          autoDecision.reason === 'TIME_LIMIT_REACHED'
        ) {
          setAutoStopNote({ msgId: msg.id, reason: autoDecision.reason });
        }
      }
      return;
    }

    const remaining = msg.remainingChunks ?? [];
    const isResumeSameTurn =
      msg.pauseReason === 'RATE_LIMITED' ||
      msg.pauseReason === 'ERROR' ||
      msg.pauseReason === 'RESPONSE_LIMIT' ||
      msg.pauseReason === 'INTERRUPTED';
    const nextChunk = isResumeSameTurn ? '' : remaining[0] ?? '';
    const nextQueue = isResumeSameTurn ? remaining : remaining.slice(1);
    const isFreshChunk = Boolean(nextChunk);
    const preservePartialText =
      msg.pauseReason === 'RESPONSE_LIMIT' || msg.pauseReason === 'INTERRUPTED';

    setMessages((prev) =>
      prev.map((m) =>
        m.id === msg.id
          ? {
              ...m,
              canContinue: false,
              errorBanner: undefined,
              pauseReason: undefined,
              retryAfterSeconds: undefined,
              pausedAtEpochMs: undefined,
              remainingResponseChunks: undefined,
            }
          : m,
      ),
    );

    await executeAgentBatch({
      assistantId: msg.id,
      promptText: nextChunk,
      resumeMode: !isFreshChunk,
      existingThoughts: msg.thoughts ?? [],
      existingToolCalls: msg.toolCalls ?? [],
      existingPartialText: preservePartialText ? msg.text : undefined,
      remainingChunks: nextQueue,
    });
  };
  continueCheckpointRef.current = handleContinueCheckpoint;

  const handleDismissCheckpoint = (msgId: string) => {
    cancelAutoResume();
    autoBatchesUsedRef.current = 0;
    autoStartedAtEpochMsRef.current = null;
    setAutoStopNote(null);
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              canContinue: false,
              pauseReason: undefined,
              retryAfterSeconds: undefined,
              pausedAtEpochMs: undefined,
              remainingChunks: undefined,
              remainingResponseChunks: undefined,
            }
          : m,
      ),
    );
    showSnackbar('Stopped here — completed tool results and edits are kept.');
  };

  const onApprovalDecision = (approved: boolean) => {
    if (!pendingApproval) return;
    const current = pendingApproval;
    setPendingApproval(null);
    current.resolve(approved);
  };

  const editPreviewText = useMemo(() => {
    if (!pendingApproval) return '';
    const args = pendingApproval.arguments;
    if (pendingApproval.toolName === 'patch_working_copy_file') {
      return `--- target\n${String(args.target ?? '').slice(0, 600)}\n+++ replacement\n${String(args.replacement ?? '').slice(0, 600)}`;
    }
    if (pendingApproval.toolName === 'write_working_copy_file') {
      return String(args.newContent ?? '').slice(0, 1200);
    }
    return safeJsonStringify(args, 2, 12_000);
  }, [pendingApproval]);

  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas">
      {/* Header */}
      <header className="shrink-0 border-b border-outline-variant bg-surface-low/95 backdrop-blur-sm px-4 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="rea-hero-surface h-9 w-9 rounded-xl border border-primary/25 text-primary flex items-center justify-center shrink-0">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-base font-bold text-ink-primary truncate leading-tight">
              REA AI Agent
            </h1>
            <p className="text-[11px] font-mono-code text-ink-secondary truncate tabular-nums">
              {REA_AI_MODEL}
              {health?.toolCount
                ? ` · ${health.toolCount} tools`
                : checkingHealth
                  ? ' · connecting…'
                  : health && !health.ok
                    ? ' · offline'
                    : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setBackendUrlError(null);
              setBackendUrlInput(getEffectiveAiBackendUrl() ?? '');
              setServerConfigOpen((v) => !v);
            }}
            aria-label="AI backend server"
            title="AI backend server URL"
            className={`rea-press h-9 w-9 rounded-xl flex items-center justify-center cursor-pointer transition-colors ${
              health && !health.ok
                ? 'text-caution bg-caution-container/60 hover:bg-caution-container'
                : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
            }`}
          >
            <Server className="h-4.5 w-4.5" />
          </button>
          {viewMode === 'team' ? (
            <button
              type="button"
              onClick={() => {
                setTeamRuns(loadTeamRunHistory());
                setConfirmClearTeamHistory(false);
                setTeamHistoryOpen(true);
              }}
              aria-label="Team history"
              title="Team run history"
              className="rea-press h-9 px-2 rounded-xl flex items-center gap-1 text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer transition-colors"
            >
              <History className="h-4.5 w-4.5" />
              {teamRuns.length > 0 && (
                <span className="font-mono-code text-[10px] tabular-nums">
                  {teamRuns.length}
                </span>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSessions(loadAiChatSessions());
                setConfirmClearAll(false);
                setEditingSessionId(null);
                setHistoryOpen(true);
              }}
              aria-label="Chat history"
              title="Chat history"
              className="rea-press h-9 px-2 rounded-xl flex items-center gap-1 text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer transition-colors"
            >
              <History className="h-4.5 w-4.5" />
              {sessions.length > 0 && (
                <span className="font-mono-code text-[10px] tabular-nums">
                  {sessions.length}
                </span>
              )}
            </button>
          )}
          {viewMode === 'chat' && messages.length > 0 && (
            <button
              type="button"
              onClick={handleResetChat}
              aria-label="New chat"
              title="New chat"
              className="rea-press h-9 w-9 rounded-xl flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer transition-colors"
            >
              <RotateCcw className="h-4.5 w-4.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate({ name: 'settings' })}
            aria-label="Open settings"
            title="Settings"
            className="rea-press h-9 w-9 rounded-xl flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer transition-colors"
          >
            <Settings className="h-4.5 w-4.5" />
          </button>
        </div>
      </header>

      {/* Controls Strip */}
      <div className="shrink-0 border-b border-outline-variant/60 bg-surface-low/60 px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1.5 min-w-0 w-full sm:w-auto sm:flex-1 sm:max-w-[280px]">
          <FileCode2 className="h-3.5 w-3.5 text-primary shrink-0" />
          <select
            aria-label="Active APK project"
            value={selectedProjectId ?? ''}
            onChange={(e) => {
              const nextId = e.target.value || null;
              const nextProj = nextId ? projects.find((p) => p.id === nextId) : undefined;
              selectProject(nextId);
              setActiveSessionProject({ id: nextId, name: nextProj?.name ?? null });
            }}
            className="w-full min-w-0 h-9 rounded-xl border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <option value="">All / No APK selected</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-between sm:justify-start">
          <label className="flex items-center gap-1.5 shrink-0">
            <Cpu className="h-3.5 w-3.5 text-ink-secondary" />
            <select
              aria-label="Reasoning level"
              value={thinkingLevel}
              onChange={(e) => setThinkingLevel(e.target.value as ReaAiThinkingLevel)}
              className="h-9 rounded-xl border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary capitalize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {REA_AI_THINKING_LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => setRequireEditApproval((v) => !v)}
            className={`rea-press h-9 inline-flex items-center gap-1.5 rounded-xl border px-3 text-xs font-medium cursor-pointer transition-colors shrink-0 ${
              requireEditApproval
                ? 'border-ready/50 bg-ready-container text-ink-primary'
                : 'border-caution/50 bg-caution-container text-ink-primary'
            }`}
            title="Toggle whether working-copy edits pause for confirmation"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {requireEditApproval ? 'Approve Edits' : 'Auto-Apply'}
          </button>

          <SegmentedControl
            ariaLabel="AI workspace mode"
            value={viewMode}
            onChange={setViewMode}
            className="h-9"
            options={[
              { value: 'chat', label: 'Chat', icon: <MessageSquare className="h-3.5 w-3.5" /> },
              { value: 'team', label: 'Team', icon: <Users className="h-3.5 w-3.5" /> },
            ]}
          />
        </div>
      </div>

      {serverConfigOpen && (
        <div className="rea-enter max-w-[900px] w-full mx-auto px-3 sm:px-4 pt-3 shrink-0">
          <div className="rea-surface-elevated rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-ink-primary">
                <Server className="h-4 w-4 text-primary shrink-0" />
                AI Backend Server URL
              </div>
              <button
                type="button"
                onClick={() => setServerConfigOpen(false)}
                aria-label="Close server configuration"
                className="rea-press h-7 w-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-ink-secondary">
              Enter your public Render HTTPS URL (no API keys — keep your Gemini key on your server).
              Leave blank to use the default backend (Render on Android APK, same-origin on web).
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={backendUrlInput}
                onChange={(e) => setBackendUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveBackendUrl();
                }}
                placeholder="https://apk-inspector-rea-backend-sri3.onrender.com"
                aria-label="AI backend server URL"
                className="flex-1 min-w-0 rounded-xl border border-outline-variant bg-surface px-3 py-1.5 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <div className="flex items-center gap-2 shrink-0">
                {getStoredAiBackendUrl() && (
                  <button
                    type="button"
                    onClick={() => void handleClearBackendUrl()}
                    disabled={checkingHealth}
                    className="rea-btn rounded-xl border border-outline-variant bg-surface px-3 py-1.5 text-[11px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer disabled:opacity-50"
                  >
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSaveBackendUrl()}
                  disabled={checkingHealth}
                  className="rea-btn rea-btn-primary inline-flex items-center gap-1.5 rounded-xl bg-primary text-on-primary px-3.5 py-1.5 text-[11px] font-semibold cursor-pointer hover:opacity-95 disabled:opacity-50"
                >
                  {checkingHealth && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save & Test
                </button>
              </div>
            </div>
            {backendUrlError && (
              <div className="text-[11px] text-error">{backendUrlError}</div>
            )}
          </div>
        </div>
      )}

      {viewMode === 'team' ? (
        <MultiAgentControlRoom
          selectedProjectId={selectedProjectId}
          selectedProjectName={selectedProject?.name ?? null}
          thinkingLevel={thinkingLevel}
          onShowSnackbar={showSnackbar}
          backendConfigVersion={backendConfigVersion}
          onTeamHistoryChange={setTeamRuns}
          requestedRunId={requestedTeamRun}
          newRunNonce={newTeamRunNonce}
          onAskChatAboutRun={handleAskChatAboutTeamRun}
          onOpenServerConfig={() => {
            setBackendUrlInput(getEffectiveAiBackendUrl() ?? '');
            setServerConfigOpen(true);
          }}
          toolContext={{
            projects,
            selectedProjectId,
            activeProjectIdRef: { current: selectedProjectId },
            logs,
            jobs,
            activity,
            securityLimits: settings.securityLimits,
            navigate,
            selectProject,
            upsertProject,
            recordJob,
            recordActivity,
            appendLog,
            showSnackbar,
            teamRunProvider,
          }}
        />
      ) : (
        <>
      <div className="px-3 sm:px-4 pt-2 shrink-0">
        <SharedRebuildJobsBar
          projectId={selectedProjectId}
          surface="chat_ai"
          compact
          onNotify={showSnackbar}
        />
      </div>
      {/* Conversation Area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleConversationScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) {
            shouldFollowRef.current = false;
          }
        }}
        onTouchStart={(e) => {
          touchStartYRef.current = e.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(e) => {
          const startY = touchStartYRef.current;
          const curY = e.touches[0]?.clientY;
          if (startY !== null && curY !== undefined && curY > startY + 4) {
            shouldFollowRef.current = false;
          }
        }}
        onTouchEnd={() => {
          touchStartYRef.current = null;
        }}
        className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 py-3 flex flex-col gap-3 max-w-[900px] w-full mx-auto"
      >
        {health && (!health.ok || !health.configured) && (
          <div className="shrink-0 rounded-xl border border-caution/50 bg-caution-container px-3 py-2.5 flex flex-col gap-2 text-xs text-ink-primary">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-caution shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                {health.ok && !health.configured
                  ? "Gemini is ready to use once the server key is configured in AI Studio's Settings > Secrets or Render Environment Variables."
                  : health.error || 'AI backend is currently unreachable.'}
              </div>
              {!health.ok && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={checkingHealth}
                    onClick={() => void refreshAiHealth()}
                    className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:bg-surface-container disabled:opacity-50"
                  >
                    {checkingHealth ? 'Checking…' : 'Retry'}
                  </button>
                  {!serverConfigOpen && (
                    <button
                      type="button"
                      onClick={() => {
                        setBackendUrlInput(getEffectiveAiBackendUrl() ?? '');
                        setServerConfigOpen(true);
                      }}
                      className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-surface-container"
                    >
                      Server URL
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="rea-enter flex-1 flex flex-col items-center justify-start sm:justify-center text-center gap-4 py-5 sm:py-8">
            <div className="rea-hero-surface rea-surface-elevated h-14 w-14 rounded-2xl border border-primary/25 text-primary flex items-center justify-center shrink-0">
              <Bot className="h-7 w-7" />
            </div>
            <div className="flex flex-col gap-1.5 max-w-md px-1">
              <h2 className="font-display text-xl sm:text-2xl font-bold text-ink-primary tracking-tight">
                Inspect, trace, and edit with REA AI
              </h2>
              <p className="text-xs sm:text-sm text-ink-secondary leading-relaxed">
                Powered by Gemini 3.5 Flash-Lite with live access to your imported APKs, Smali/XML working copies, call graph, ELF, SQLite, and security tools.
              </p>
            </div>

            {(crossChatMemory.sessionCount > 0 || teamMemory.runCount > 0) && (
              <div className="flex flex-wrap items-center justify-center gap-2 px-2">
                {crossChatMemory.sessionCount > 0 && (
                  <div className="rea-surface-card inline-flex items-center gap-1.5 rounded-xl border border-outline-variant bg-surface-low px-3 py-1.5 text-[11px] text-ink-secondary">
                    <History className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>
                      Cross-chat memory:{' '}
                      <strong className="text-ink-primary tabular-nums">{crossChatMemory.sessionCount}</strong>{' '}
                      {crossChatMemory.sessionCount === 1 ? 'chat' : 'chats'}
                      {crossChatMemory.editCount > 0
                        ? ` & ${crossChatMemory.editCount} ${crossChatMemory.editCount === 1 ? 'edit' : 'edits'}`
                        : ''}
                    </span>
                  </div>
                )}
                {teamMemory.runCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      void sendMessage(
                        'Give me a complete summary and report of the most recent Team AI run, including every agent’s tasks, statuses, outputs, evidence, and any errors.',
                      )
                    }
                    className="rea-press inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary-container/25 px-3 py-1.5 text-[11px] text-ink-primary hover:bg-primary-container/45 cursor-pointer transition-colors"
                  >
                    <Users className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>
                      Team memory: <strong className="tabular-nums">{teamMemory.runCount}</strong>{' '}
                      {teamMemory.runCount === 1 ? 'run' : 'runs'}
                      {teamMemory.taskCount > 0 ? ` (${teamMemory.taskCount} tasks)` : ''} · Summarize latest
                    </span>
                  </button>
                )}
              </div>
            )}

            {projects.length === 0 && (
              <button
                type="button"
                onClick={() => navigate({ name: 'import' })}
                className="rea-btn rea-btn-primary inline-flex items-center gap-2 rounded-xl bg-primary text-on-primary px-4 py-2.5 text-xs font-semibold cursor-pointer hover:opacity-95 shrink-0"
              >
                <Upload className="h-4 w-4" />
                Import an APK to inspect
              </button>
            )}

            <div className="rea-stagger grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full max-w-xl pt-1">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => void sendMessage(item.prompt)}
                  className="rea-card-hover text-left rounded-2xl border border-outline-variant bg-surface-low hover:border-primary/50 hover:bg-surface-container/70 px-3.5 py-3 cursor-pointer"
                >
                  <div className="text-xs font-semibold text-ink-primary leading-tight">
                    {item.label}
                  </div>
                  <div className="text-[11px] text-ink-secondary line-clamp-2 mt-1 leading-snug">
                    {item.prompt}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isActivelyRevealing = revealState?.messageId === msg.id;
            const visibleText = isActivelyRevealing ? revealState.visibleText : msg.text;
            const isCopied = copiedMessageId === msg.id;

            return (
              <AiMessageErrorBoundary
                key={msg.id}
                fallbackText={typeof msg.text === 'string' ? msg.text : msg.errorBanner}
              >
              <div
                className={`rea-bubble-enter flex flex-col gap-2 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                {msg.role === 'user' ? (
                  <div
                    {...createMessagePressHandlers(msg)}
                    title="Long-press to copy or edit"
                    className="rea-surface-card max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-br-sm bg-primary-container text-on-primary-container px-3.5 py-2.5 text-sm whitespace-pre-wrap break-words select-text"
                  >
                    {msg.attachedLabel && (
                      <div className="mb-1.5 inline-flex items-center gap-1 rounded-md bg-surface/60 px-2 py-0.5 font-mono-code text-[10px]">
                        <Paperclip className="h-3 w-3" /> {msg.attachedLabel}
                      </div>
                    )}
                    <div>{msg.text}</div>
                  </div>
                ) : msg.role === 'error' ? (
                  <div
                    {...createMessagePressHandlers(msg)}
                    className="w-full rounded-2xl border border-error/50 bg-error-container px-3.5 py-2.5 text-xs text-on-error-container flex items-start gap-2 select-text"
                  >
                    <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span className="break-words">{msg.text}</span>
                  </div>
                ) : (
                  <div className="w-full flex flex-col gap-2">
                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        {msg.toolCalls.map((trace, tIdx) => (
                          <ToolCallCard
                            key={`${trace.id}-${tIdx}`}
                            trace={trace}
                            onOpenEditor={(projectId, artifactId) =>
                              navigate({ name: 'editor', projectId, initialArtifactId: artifactId })
                            }
                            onNavigateRoute={(nextRoute) => {
                              if (nextRoute) navigate(nextRoute);
                            }}
                          />
                        ))}
                      </div>
                    )}

                    {msg.thoughts && msg.thoughts.length > 0 && (
                      <details className="rea-surface-card rounded-xl border border-outline-variant/60 bg-surface-low/60 px-3 py-1.5 text-xs">
                        <summary className="cursor-pointer text-[11px] font-medium text-ink-secondary hover:text-ink-primary transition-colors">
                          Reasoning ({msg.thoughts.length})
                        </summary>
                        <div className="mt-1.5 text-[11px] text-ink-secondary whitespace-pre-wrap flex flex-col gap-1">
                          {msg.thoughts.map((t, i) => (
                            <div key={i}>{t}</div>
                          ))}
                        </div>
                      </details>
                    )}

                    {visibleText ? (
                      <div
                        {...createMessagePressHandlers(msg)}
                        title="Long-press to copy or edit"
                        className={`rea-surface-card rounded-2xl rounded-tl-sm border px-4 py-3 select-text ${
                          msg.canContinue
                            ? 'border-caution/60 bg-caution-container/25'
                            : 'border-outline-variant bg-surface-low'
                        }`}
                      >
                        <SafeMarkdownView content={visibleText} streaming={isActivelyRevealing} />
                        <div className="mt-2 pt-2 border-t border-outline-variant/40 flex items-center justify-between gap-2 text-[10.5px] text-ink-secondary">
                          <span className="inline-flex items-center gap-1.5 font-mono-code tabular-nums">
                            {isActivelyRevealing ? (
                              <>
                                <span className="h-1.5 w-1.5 rounded-full bg-primary rea-pulse-dot" aria-hidden="true" />
                                Streaming response…
                              </>
                            ) : (
                              formatTimestamp(msg.timestampEpochMs)
                            )}
                          </span>
                          {isActivelyRevealing ? (
                            <button
                              type="button"
                              onClick={() => finishRevealImmediately(msg.id)}
                              aria-label="Show full response immediately"
                              className="rea-press inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface px-2 py-0.5 text-[10.5px] font-semibold text-ink-primary hover:border-primary/45 hover:bg-surface-container cursor-pointer transition-colors"
                            >
                              Skip
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(msg.text).catch(() => undefined);
                                setCopiedMessageId(msg.id);
                                window.setTimeout(() => {
                                  setCopiedMessageId((prev) => (prev === msg.id ? null : prev));
                                }, 1600);
                              }}
                              aria-label="Copy assistant response"
                              className="rea-press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer transition-colors"
                            >
                              {isCopied ? <Check className="h-3 w-3 text-ready" /> : <Copy className="h-3 w-3" />}
                              {isCopied ? 'Copied' : 'Copy'}
                            </button>
                          )}
                        </div>
                      </div>
                    ) : isRunning && msg === messages[messages.length - 1] ? (
                      <div className="rea-surface-card rounded-2xl rounded-tl-sm border border-outline-variant bg-surface-low px-4 py-3 flex flex-col gap-2.5 w-full max-w-md">
                        <div className="inline-flex items-center gap-2 text-xs font-medium text-ink-secondary">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
                          <span>
                            {msg.toolCalls?.some((t) => t.status === 'pending_approval')
                              ? 'Waiting for your edit approval…'
                              : 'Thinking & calling REA tools…'}
                          </span>
                        </div>
                        <div className="flex flex-col gap-1.5" aria-hidden="true">
                          <div className="rea-shimmer h-2.5 w-4/5 rounded-md" />
                          <div className="rea-shimmer h-2.5 w-3/5 rounded-md" />
                        </div>
                      </div>
                    ) : null}

                  {msg.errorBanner && (
                    <div className="w-full rounded-xl border border-error/50 bg-error-container px-3.5 py-2.5 text-xs text-on-error-container flex items-start gap-2">
                      <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span className="break-words">{msg.errorBanner}</span>
                    </div>
                  )}

                  {msg.canContinue && !isRunning && (() => {
                    const cooldownEnd =
                      msg.pausedAtEpochMs && msg.retryAfterSeconds
                        ? msg.pausedAtEpochMs + msg.retryAfterSeconds * 1000
                        : 0;
                    const secondsLeft = cooldownEnd > 0
                      ? Math.max(0, Math.ceil((cooldownEnd - nowEpochMs) / 1000))
                      : 0;
                    const isRatePause = msg.pauseReason === 'RATE_LIMITED';
                    const isResponsePause = msg.pauseReason === 'RESPONSE_LIMIT';
                    const isInterruptedPause = msg.pauseReason === 'INTERRUPTED';
                    const isErrorPause = msg.pauseReason === 'ERROR';
                    const moreResponseParts = msg.remainingResponseChunks?.length ?? 0;
                    const isAutoPending = autoResume?.msgId === msg.id;
                    const autoSecondsLeft = isAutoPending
                      ? Math.max(0, Math.ceil((autoResume.resumeAtEpochMs - nowEpochMs) / 1000))
                      : 0;
                    const budgetTimeLeft =
                      isAutoPending && autoResume.deadlineEpochMs !== null
                        ? formatAutoContinueTimeLeft(Math.max(0, autoResume.deadlineEpochMs - nowEpochMs))
                        : null;
                    const stopNoteForMsg = autoStopNote?.msgId === msg.id ? autoStopNote.reason : null;
                    const autoStatusSuffix = isAutoPending
                      ? budgetTimeLeft
                        ? `${autoResume.batchNumber}/${autoResume.maxBatches} · ${budgetTimeLeft} left`
                        : `${autoResume.batchNumber}/${autoResume.maxBatches}`
                      : '';
                    return (
                      <div className="w-full rounded-xl border border-caution/60 bg-surface-container px-3.5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs">
                        <div className="flex items-start gap-2.5 min-w-0 sm:flex-1">
                          <PauseCircle className="h-4 w-4 text-caution shrink-0 mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-ink-primary leading-snug">
                              {isAutoPending
                                ? isRatePause
                                  ? `Rate limit cooldown — auto-resuming (${autoStatusSuffix})`
                                  : isResponsePause
                                    ? `Auto-continuing response (${autoStatusSuffix})…`
                                    : `Auto-continuing (${autoStatusSuffix})…`
                                : stopNoteForMsg === 'TIME_LIMIT_REACHED'
                                  ? 'Auto-continue paused — time limit reached'
                                  : stopNoteForMsg === 'CAP_REACHED'
                                    ? 'Auto-continue paused — batch limit reached'
                                    : isRatePause
                                      ? 'Rate limit reached — progress saved'
                                      : isResponsePause
                                        ? moreResponseParts > 0
                                          ? `Response paused — ${moreResponseParts} more part${moreResponseParts === 1 ? '' : 's'} ready`
                                          : 'Response paused — ready to continue'
                                        : isInterruptedPause
                                          ? 'Response interrupted — progress saved'
                                          : isErrorPause
                                            ? 'Paused after warning — progress saved'
                                            : 'Batch checkpoint — ready to continue'}
                            </div>
                            <div className="text-[11px] text-ink-secondary leading-snug mt-0.5">
                              {isAutoPending
                                ? `Resuming automatically in ${autoSecondsLeft}s. Tap Stop here to cancel.`
                                : stopNoteForMsg === 'TIME_LIMIT_REACHED'
                                  ? 'Your configured continue duration elapsed. Tap Continue to resume manually.'
                                  : stopNoteForMsg === 'CAP_REACHED'
                                    ? 'Your configured batch cap was reached. Tap Continue to resume manually.'
                                    : secondsLeft > 0
                                      ? `Suggested wait: ~${secondsLeft}s before continuing.`
                                      : isResponsePause
                                        ? moreResponseParts > 0
                                          ? 'Split into smaller parts to avoid mobile crashes. Tap Continue to show the next part.'
                                          : 'Tap Continue to let the AI finish its reply right where it stopped.'
                                        : isInterruptedPause
                                          ? 'Completed tool calls are saved above. Tap Continue to resume safely.'
                                          : isErrorPause
                                            ? 'Your completed tool calls are saved above. Retry resumes safely.'
                                            : 'Continue picks up right from your last completed step.'}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDismissCheckpoint(msg.id)}
                            className="rea-btn rounded-xl border border-outline-variant bg-surface px-2.5 py-1.5 text-[11px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-high cursor-pointer"
                          >
                            Stop here
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleContinueCheckpoint(msg)}
                            className="rea-btn rea-btn-primary inline-flex items-center gap-1 rounded-xl bg-primary text-on-primary px-3 py-1.5 text-[11px] font-semibold cursor-pointer hover:opacity-95"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            {isAutoPending
                              ? 'Continue now'
                              : secondsLeft > 0
                                ? `Continue (${secondsLeft}s)`
                                : isResponsePause
                                  ? 'Continue response'
                                  : isErrorPause
                                    ? 'Retry from checkpoint'
                                    : 'Continue'}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
              </AiMessageErrorBoundary>
            );
          })
        )}

        {/* Inline Edit Approval Gate */}
        {pendingApproval && (
          <div className="rounded-2xl border border-caution/60 bg-surface-container p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-caution shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-ink-primary">
                  Approve Working-Copy Edit ({pendingApproval.toolName})
                </div>
                <div className="font-mono-code text-[11px] text-ink-secondary truncate">
                  {String(pendingApproval.arguments.artifactPath ?? '')}
                </div>
              </div>
            </div>
            <pre className="p-2.5 rounded-xl bg-canvas border border-outline-variant font-mono-code text-[10px] max-h-48 overflow-auto m-0 text-ink-primary">
              {editPreviewText}
            </pre>
            <div className="flex items-center gap-2 justify-end">
              <button
                type="button"
                onClick={() => onApprovalDecision(false)}
                className="rounded-lg border border-outline-variant bg-surface px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-high"
              >
                Skip
              </button>
              <button
                type="button"
                onClick={() => onApprovalDecision(true)}
                className="rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-semibold hover:opacity-90"
              >
                Apply to Working Copy
              </button>
            </div>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Composer */}
      <div className="shrink-0 relative border-t border-outline-variant bg-surface-low/95 backdrop-blur-sm px-3 py-2.5">
        {showJumpToLatest && messages.length > 0 && (
          <button
            type="button"
            onClick={handleJumpToLatest}
            aria-label="Jump to latest messages"
            className="rea-pop rea-press rea-surface-elevated absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-20 inline-flex items-center gap-1.5 rounded-full border border-outline-variant bg-surface px-3.5 py-1.5 text-xs font-semibold text-ink-primary hover:border-primary/45 hover:bg-surface-container cursor-pointer transition-colors"
          >
            <ChevronDown className="h-3.5 w-3.5 text-primary" />
            <span>Jump to latest</span>
          </button>
        )}
        <div className="max-w-[900px] mx-auto flex flex-col gap-2">
          {attachedFile && (
            <div className="rea-pop inline-flex items-center gap-1.5 self-start rounded-lg border border-primary/40 bg-primary-container px-2.5 py-1 text-[11px] text-on-primary-container">
              <Paperclip className="h-3 w-3" />
              <span className="font-mono-code truncate max-w-[200px]">{attachedFile.label}</span>
              <button
                type="button"
                onClick={() => setAttachedFile(null)}
                aria-label="Remove attached file"
                className="rea-press cursor-pointer hover:opacity-75"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <div className="rea-surface-card flex items-end gap-2 rounded-2xl border border-outline-variant bg-surface p-1.5 transition-colors focus-within:border-primary/60">
            <input
              ref={fileInputRef}
              type="file"
              accept=".smali,.xml,.java,.kt,.json,.txt,.properties,.js,.ts,.gradle,.pro"
              onChange={(e) => void handleAttachFile(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach code file"
              title="Attach code file"
              className="rea-press h-10 w-10 rounded-xl bg-surface-container/60 hover:bg-surface-container flex items-center justify-center text-ink-secondary hover:text-ink-primary shrink-0 cursor-pointer transition-colors"
            >
              <Paperclip className="h-4.5 w-4.5" />
            </button>

            <textarea
              ref={composerRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder="Ask REA AI to inspect or edit…"
              aria-label="Message REA AI Agent"
              className="flex-1 min-w-0 min-h-[40px] max-h-36 resize-none overflow-y-auto bg-transparent px-2 py-2 text-[13px] sm:text-sm leading-snug text-ink-primary placeholder:text-ink-secondary focus:outline-none focus-visible:outline-none"
            />

            {isRunning ? (
              <button
                key="stop"
                type="button"
                onClick={handleStop}
                aria-label="Stop generation"
                className="rea-pop rea-btn h-10 w-10 rounded-xl bg-error text-on-error flex items-center justify-center shrink-0 cursor-pointer hover:opacity-90"
              >
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button
                key="send"
                type="button"
                onClick={() => void sendMessage()}
                disabled={!input.trim()}
                aria-label="Send message"
                className="rea-pop rea-btn rea-btn-primary h-10 w-10 rounded-xl bg-primary text-on-primary flex items-center justify-center shrink-0 cursor-pointer hover:opacity-95 disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
        </>
      )}

      {/* Saved AI Chats History Drawer */}
      {historyOpen && (() => {
        const drawer = (
          <div
            className="rea-backdrop fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label="Saved AI chat history"
            onClick={() => setHistoryOpen(false)}
          >
          <div
            className="rea-drawer-enter rea-surface-overlay w-full max-w-sm h-full bg-surface border-l border-outline-variant flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 px-4 py-3 border-b border-outline-variant flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <History className="h-4.5 w-4.5 text-primary shrink-0" />
                <h2 className="font-display text-base font-bold text-ink-primary truncate">
                  Saved AI Chats ({sessions.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                aria-label="Close chat history"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="shrink-0 p-3 border-b border-outline-variant/60 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleResetChat}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary text-on-primary px-3 py-2 text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                <Plus className="h-4 w-4" />
                New AI Chat
              </button>

              <label className="relative flex items-center">
                <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="Search saved chats…"
                  aria-label="Search saved chats"
                  className="w-full rounded-lg border border-outline-variant bg-surface-low pl-8 pr-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2">
              {filteredSessions.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 px-4 py-8 text-ink-secondary">
                  <MessageSquare className="h-7 w-7 opacity-60" />
                  <div className="text-sm font-semibold text-ink-primary">
                    {sessions.length === 0 ? 'No saved chats yet' : 'No matching chats'}
                  </div>
                  <p className="text-xs">
                    {sessions.length === 0
                      ? 'Every AI conversation is saved locally on this device so you can reopen and continue it later.'
                      : 'Try a different search keyword.'}
                  </p>
                </div>
              ) : (
                filteredSessions.map((session) => {
                  const isCurrent = session.id === activeSessionId && messages.length > 0;
                  const toolCount = countSessionToolCalls(session);
                  const isEditing = editingSessionId === session.id;
                  return (
                    <div
                      key={session.id}
                      className={`rounded-xl border p-2.5 transition-colors flex flex-col gap-1.5 ${
                        isCurrent
                          ? 'border-primary/60 bg-primary-container/25'
                          : 'border-outline-variant bg-surface-low hover:border-primary/40'
                      }`}
                    >
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleSaveRename(session.id);
                              if (e.key === 'Escape') setEditingSessionId(null);
                            }}
                            aria-label="Rename chat"
                            autoFocus
                            className="flex-1 min-w-0 rounded-lg border border-outline-variant bg-surface px-2 py-1 text-xs text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveRename(session.id)}
                            aria-label="Save chat name"
                            className="h-7 w-7 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSessionId(null)}
                            aria-label="Cancel rename"
                            className="h-7 w-7 rounded-lg border border-outline-variant flex items-center justify-center text-ink-secondary shrink-0"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => handleOpenSession(session)}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="text-xs font-semibold text-ink-primary line-clamp-2 leading-snug">
                              {session.title}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-ink-secondary">
                              {session.projectName && (
                                <span className="font-mono-code text-primary truncate max-w-[140px]">
                                  {session.projectName}
                                </span>
                              )}
                              <span className="whitespace-nowrap">
                                {session.messages.length} {session.messages.length === 1 ? 'msg' : 'msgs'}
                              </span>
                              {toolCount > 0 && (
                                <span className="whitespace-nowrap">
                                  {toolCount} {toolCount === 1 ? 'tool' : 'tools'}
                                </span>
                              )}
                              {session.messages.some((m) => m.canContinue) && (
                                <span className="whitespace-nowrap text-caution font-semibold">
                                  Paused
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[10px] text-ink-secondary">
                              {formatTimestamp(session.updatedAtEpochMs)}
                            </div>
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSessionId(session.id);
                                setEditingTitle(session.title);
                              }}
                              aria-label="Rename chat"
                              title="Rename"
                              className="h-7 w-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSession(session.id)}
                              aria-label="Delete chat"
                              title="Delete"
                              className="h-7 w-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-error hover:bg-error-container/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {sessions.length > 0 && (
              <div className="shrink-0 p-3 border-t border-outline-variant/60">
                {confirmClearAll ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-error font-medium">
                      Delete all {sessions.length} chats?
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmClearAll(false)}
                        className="rounded-lg border border-outline-variant px-2.5 py-1 text-[11px] text-ink-primary hover:bg-surface-container"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleClearAllSessions}
                        className="rounded-lg bg-error text-on-error px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
                      >
                        Clear All
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 text-[11px] font-medium text-ink-secondary hover:text-error hover:border-error/50 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear All Chat History
                  </button>
                )}
              </div>
            )}
          </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
      })()}

      {/* Separate Team AI Run History Drawer */}
      {teamHistoryOpen && (() => {
        const drawer = (
          <div
            className="rea-backdrop fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label="Team AI run history"
            onClick={() => setTeamHistoryOpen(false)}
          >
          <div
            className="rea-drawer-enter rea-surface-overlay w-full max-w-sm h-full bg-surface border-l border-outline-variant flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 px-4 py-3 border-b border-outline-variant flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="h-4.5 w-4.5 text-primary shrink-0" />
                <h2 className="font-display text-base font-bold text-ink-primary truncate">
                  Team Run History ({teamRuns.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setTeamHistoryOpen(false)}
                aria-label="Close team history"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="shrink-0 p-3 border-b border-outline-variant/60 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleStartNewTeamRun}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary text-on-primary px-3 py-2 text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                <Plus className="h-4 w-4" />
                New Team Run
              </button>

              <p className="text-[11px] text-ink-secondary leading-snug">
                Separate from Chat history. Chat AI can read all saved Team runs, tasks, and reports automatically.
              </p>

              <label className="relative flex items-center">
                <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={teamHistoryQuery}
                  onChange={(e) => setTeamHistoryQuery(e.target.value)}
                  placeholder="Search team runs, agents, tasks…"
                  aria-label="Search team runs"
                  className="w-full rounded-lg border border-outline-variant bg-surface-low pl-8 pr-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2">
              {filteredTeamRuns.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 px-4 py-8 text-ink-secondary">
                  <Users className="h-7 w-7 opacity-60" />
                  <div className="text-sm font-semibold text-ink-primary">
                    {teamRuns.length === 0 ? 'No team runs yet' : 'No matching team runs'}
                  </div>
                  <p className="text-xs">
                    {teamRuns.length === 0
                      ? 'Multi-agent runs launched in Team mode are saved separately here with every agent’s tasks, durations, and reports.'
                      : 'Try a different search keyword.'}
                  </p>
                </div>
              ) : (
                filteredTeamRuns.map((run) => {
                  const tone = getRunStatusTone(run.status);
                  const updatedMs =
                    Date.parse(run.updatedAt || run.createdAt) || run.cachedAtEpochMs;
                  return (
                    <div
                      key={run.runId}
                      className="rounded-xl border border-outline-variant bg-surface-low hover:border-primary/40 p-2.5 flex flex-col gap-2 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 mb-1">
                            <span
                              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold shrink-0 ${teamToneClass(
                                tone,
                              )}`}
                            >
                              {formatRunStatusLabel(run.status)}
                            </span>
                            {run.projectName && (
                              <span className="font-mono-code text-[10px] text-primary truncate">
                                {run.projectName}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-semibold text-ink-primary line-clamp-2 leading-snug">
                            {run.userRequest}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-ink-secondary">
                            <span>
                              {run.assignedAgentsCount > 0
                                ? `${run.assignedAgentsCount} ${run.assignedAgentsCount === 1 ? 'agent' : 'agents'}`
                                : run.agentMode}
                            </span>
                            {run.totalTasks > 0 && (
                              <span>
                                {run.completedTasks}/{run.totalTasks} tasks
                              </span>
                            )}
                            {run.totalEvidenceCount > 0 && (
                              <span>{run.totalEvidenceCount} evidence</span>
                            )}
                            <span className="font-mono-code tabular-nums">
                              {run.formattedTotalActive}
                            </span>
                          </div>
                          {run.agents.length > 0 && (
                            <div className="mt-1 text-[10px] text-ink-secondary line-clamp-2">
                              {run.agents
                                .map((a) => `${a.displayName}: ${a.verdictLabel} (${a.formattedDuration})`)
                                .join(' · ')}
                            </div>
                          )}
                          <div className="mt-1 text-[10px] text-ink-secondary">
                            {formatTimestamp(updatedMs)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteTeamRun(run.runId)}
                          aria-label={`Delete team run ${run.userRequest.slice(0, 28)}`}
                          title="Delete team run"
                          className="h-7 w-7 rounded-lg flex items-center justify-center text-ink-secondary hover:text-error hover:bg-error-container/40 shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5 pt-1 border-t border-outline-variant/50">
                        <button
                          type="button"
                          onClick={() => handleOpenTeamRun(run.runId)}
                          className="flex-1 rounded-lg border border-outline-variant bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:border-primary/50 hover:bg-surface-container transition-colors"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleAskChatAboutTeamRun(
                              `Give me a detailed summary and report of Team AI run ${run.runId} ("${run.userRequest}"), including every agent's tasks, statuses, outputs, evidence, errors, and key recommendations.`,
                            )
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-primary text-on-primary px-2.5 py-1 text-[11px] font-semibold hover:opacity-90 transition-opacity"
                        >
                          <MessageSquare className="h-3 w-3" />
                          Ask Chat
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {teamRuns.length > 0 && (
              <div className="shrink-0 p-3 border-t border-outline-variant/60">
                {confirmClearTeamHistory ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-error font-medium">
                      Clear {teamRuns.length} local team runs?
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmClearTeamHistory(false)}
                        className="rounded-lg border border-outline-variant px-2.5 py-1 text-[11px] text-ink-primary hover:bg-surface-container"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleClearTeamHistory}
                        className="rounded-lg bg-error text-on-error px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTeamHistory(true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 text-[11px] font-medium text-ink-secondary hover:text-error hover:border-error/50 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear Local Team History
                  </button>
                )}
              </div>
            )}
          </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
      })()}

      <MessageActionSheet
        message={actionMenuMessage}
        isRunning={isRunning}
        onClose={() => setActionMenuMessage(null)}
        onCopy={handleCopyMessageFromMenu}
        onStartEdit={(msg) => setEditingMessage(msg)}
      />

      <MessageEditDialog
        message={editingMessage}
        onCancel={() => setEditingMessage(null)}
        onSave={(msg, newText, resend) => {
          void handleSaveEditedMessage(msg, newText, resend);
        }}
      />
    </div>
  );
}
