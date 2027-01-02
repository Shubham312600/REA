import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileSearch,
  Hammer,
  ListChecks,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { SafeMarkdownView } from '../SafeMarkdownView';
import { AgentLiveInspectorDrawer } from './AgentLiveInspectorDrawer';
import { ProviderHealthPanel } from './ProviderHealthPanel';
import { TeamLeadReportChat } from './TeamLeadReportChat';
import { WarRoomPanelsPart1 } from './WarRoomPanelsPart1';
import { SharedRebuildJobsBar } from '../apkBuild/SharedRebuildJobsBar';
import {
  AGENT_MODE_OPTIONS,
  AUTONOMY_OPTIONS,
  DEFAULT_SIGNING_PROFILE_ID,
  MultiAgentApiClient,
  SIGNING_PROFILE_PRESETS,
  computeLiveAgentCards,
  computeLiveRunTimingTotals,
  formatDuration,
  formatRunStatusLabel,
  getAutonomyOption,
  getAgentLivePreviewLine,
  getCompileTaskSummary,
  getRunStatusTone,
  getTaskStatusTone,
  isTerminalRunStatus,
  isValidSigningProfileId,
  startMultiAgentPoller,
  deleteTeamRunHistory,
  upsertTeamRunHistory,
  upsertTeamRunHistoryStubs,
  type AgentCredentialStatusClient,
  type MultiAgentHealthInfo,
  type MultiAgentPollerHandle,
  type MultiAgentRunSnapshot,
  type StatusTone,
  type TeamRunHistoryEntry,
} from '../../features/ai/multiAgent';
import type {
  AgentId,
  AgentMode,
  AuditEventRecord,
  AutonomyLevel,
  ProviderUsageSummary,
  RunRecord,
  TaskMemoryCategory,
  TaskMemoryRecord,
} from '../../features/ai/multiAgent/types';
import {
  executeReaTool,
  type ReaToolExecutionContext,
} from '../../features/ai/reaToolExecutor';
import {
  deleteCloudTeamRun,
  pushTeamRunToCloud,
} from '../../features/ai/historyCloudSync';
import type { ReaAiThinkingLevel } from '../../features/ai/reaAgentTools';
import {
  completePendingRedirectSignIn,
  getFirebaseIdTokenOrNull,
  isCapacitorAndroidOrigin,
  logOut,
  signInWithGoogle,
  subscribeAuthState,
} from '../../lib/firebase';

type DetailTab = 'tasks' | 'messages' | 'evidence' | 'memory' | 'audit' | 'summary';

function toneBorderBg(tone: StatusTone): string {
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

function credentialLabel(status: AgentCredentialStatusClient | undefined): string {
  if (!status) return 'Key unknown';
  if (status.source === 'role_key') return 'Dedicated key';
  if (status.source === 'shared_fallback') return 'Shared fallback';
  return 'Key missing';
}

const TEAM_PRESETS = [
  'Inspect the active APK manifest, permissions, and exported components with independent review.',
  'Search decompiled code for HTTP endpoints and verify findings with available checks.',
  'Plan Android 12–16 compatibility review for the active project.',
];

let tabClientSessionId: string | null = null;

function getOrCreateTabClientSessionId(): string {
  if (tabClientSessionId) return tabClientSessionId;
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  tabClientSessionId = `cli_${hex}`;
  return tabClientSessionId;
}

export interface MultiAgentControlRoomProps {
  selectedProjectId: string | null;
  selectedProjectName: string | null;
  toolContext: ReaToolExecutionContext;
  thinkingLevel?: ReaAiThinkingLevel;
  onShowSnackbar: (message: string) => void;
  backendConfigVersion?: number;
  onOpenServerConfig?: () => void;
  onTeamHistoryChange?: (entries: TeamRunHistoryEntry[]) => void;
  requestedRunId?: { id: string; nonce: number } | null;
  newRunNonce?: number;
  onAskChatAboutRun?: (prompt: string) => void;
}

export function MultiAgentControlRoom({
  selectedProjectId,
  selectedProjectName,
  toolContext,
  thinkingLevel = 'medium',
  onShowSnackbar,
  backendConfigVersion = 0,
  onOpenServerConfig,
  onTeamHistoryChange,
  requestedRunId = null,
  newRunNonce = 0,
  onAskChatAboutRun,
}: MultiAgentControlRoomProps) {
  const clientRef = useRef<MultiAgentApiClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = new MultiAgentApiClient({
      getAuthToken: () => getFirebaseIdTokenOrNull(),
      clientSessionId: getOrCreateTabClientSessionId(),
    });
  }
  const pollerRef = useRef<MultiAgentPollerHandle | null>(null);
  const toolContextRef = useRef(toolContext);
  toolContextRef.current = toolContext;
  const onTeamHistoryChangeRef = useRef(onTeamHistoryChange);
  onTeamHistoryChangeRef.current = onTeamHistoryChange;
  const projectNameByIdRef = useRef<Record<string, string>>({});
  const nextMap: Record<string, string> = {};
  for (const p of toolContext.projects) {
    nextMap[p.id] = p.name;
  }
  projectNameByIdRef.current = nextMap;
  const activeProjectIdRef = useRef<string | null>(selectedProjectId);
  useEffect(() => {
    activeProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [health, setHealth] = useState<MultiAgentHealthInfo | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthRetryNonce, setHealthRetryNonce] = useState(0);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [pollRestartNonce, setPollRestartNonce] = useState(0);
  const [snapshot, setSnapshot] = useState<MultiAgentRunSnapshot | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [agentMode, setAgentMode] = useState<AgentMode>('multi');
  const [autonomyLevel, setAutonomyLevel] = useState<AutonomyLevel>(2);
  const [signingProfileChoice, setSigningProfileChoice] = useState<'debug' | 'release' | 'custom'>('debug');
  const [customSigningProfileId, setCustomSigningProfileId] = useState('');
  const [goalInput, setGoalInput] = useState('');
  const [activeTab, setActiveTab] = useState<DetailTab>('tasks');
  const [workspaceView, setWorkspaceView] = useState<'runs' | 'war_room'>('runs');
  const [inspectingAgentId, setInspectingAgentId] = useState<AgentId | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [memoryItems, setMemoryItems] = useState<TaskMemoryRecord[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memCategory, setMemCategory] = useState<TaskMemoryCategory>('project_fact');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memBusy, setMemBusy] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditEventRecord[]>([]);
  const [usageSummary, setUsageSummary] = useState<ProviderUsageSummary | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);

  const activeRun = snapshot?.run ?? null;
  const runActive = Boolean(activeRun && !isTerminalRunStatus(activeRun.status));
  const memoryProjectId = activeRun?.projectId ?? selectedProjectId;

  useEffect(() => {
    void completePendingRedirectSignIn();
    return subscribeAuthState((user) => {
      setAuthUser(user);
    });
  }, []);

  // Respond to external Team Run selection (e.g., from Team Run History drawer or History screen)
  useEffect(() => {
    if (!requestedRunId?.id) return;
    setActiveRunId(requestedRunId.id);
    setActiveTab('tasks');
    setErrorBanner(null);
  }, [requestedRunId?.id, requestedRunId?.nonce]);

  // Respond to "New Team Run" action from Team Run History drawer
  const handledNewRunNonceRef = useRef(newRunNonce);
  useEffect(() => {
    if (newRunNonce === handledNewRunNonceRef.current) return;
    handledNewRunNonceRef.current = newRunNonce;
    setActiveRunId(null);
    setSnapshot(null);
    setErrorBanner(null);
    setActiveTab('tasks');
  }, [newRunNonce]);

  // Tick every second while a run is active so per-agent durations run live
  useEffect(() => {
    if (!runActive) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [runActive]);

  // Load owner+project-scoped memory when Memory tab is opened
  useEffect(() => {
    if (activeTab !== 'memory' || !memoryProjectId) return;
    const client = clientRef.current!;
    let cancelled = false;
    setMemoryLoading(true);
    void (async () => {
      try {
        const res = await client.listProjectMemory(memoryProjectId, { limit: 50 });
        if (!cancelled) {
          setMemoryItems(res.items);
        }
      } catch (err) {
        if (!cancelled) {
          setMemoryItems([]);
          const msg = err instanceof Error ? err.message : 'Unable to load project memory.';
          if (!/valid session required|unauthorized/i.test(msg)) {
            setErrorBanner(msg);
          }
        }
      } finally {
        if (!cancelled) setMemoryLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, memoryProjectId, authUser]);

  // Load owner-scoped usage accounting and immutable audit trail when Audit tab is opened
  useEffect(() => {
    if (activeTab !== 'audit' || !activeRunId) return;
    const client = clientRef.current!;
    let cancelled = false;
    setAuditLoading(true);
    void (async () => {
      try {
        const [usageRes, auditRes] = await Promise.all([
          client.getRunUsage(activeRunId, 100),
          client.getRunAudit(activeRunId, 100),
        ]);
        if (!cancelled) {
          setUsageSummary(usageRes.summary);
          setAuditEvents(auditRes.events);
        }
      } catch (err) {
        if (!cancelled) {
          setUsageSummary(null);
          setAuditEvents([]);
          const msg = err instanceof Error ? err.message : 'Unable to load usage and audit trail.';
          if (!/valid session required|unauthorized/i.test(msg)) {
            setErrorBanner(msg);
          }
        }
      } finally {
        if (!cancelled) setAuditLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, activeRunId, authUser]);

  const handleSaveMemory = async () => {
    if (!memoryProjectId || !memTitle.trim() || !memContent.trim() || memBusy) return;
    setMemBusy(true);
    try {
      const res = await clientRef.current!.saveProjectMemory({
        projectId: memoryProjectId,
        category: memCategory,
        title: memTitle.trim(),
        content: memContent.trim(),
      });
      setMemoryItems((prev) => [res.item, ...prev.filter((m) => m.id !== res.item.id)]);
      setMemTitle('');
      setMemContent('');
      onShowSnackbar('Saved scoped project memory.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to save memory entry.');
    } finally {
      setMemBusy(false);
    }
  };

  const handleDeleteMemory = async (memoryId: string) => {
    if (!memoryProjectId || memBusy) return;
    setMemBusy(true);
    try {
      await clientRef.current!.deleteProjectMemory(memoryId, memoryProjectId);
      setMemoryItems((prev) => prev.filter((m) => m.id !== memoryId));
      onShowSnackbar('Deleted project memory entry.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to delete memory entry.');
    } finally {
      setMemBusy(false);
    }
  };

  // Load secret-free multi-agent health and any existing caller runs
  useEffect(() => {
    const client = clientRef.current!;
    let cancelled = false;
    setCheckingHealth(true);
    void (async () => {
      let serverHasSession = false;
      try {
        const res = await client.fetchHealth();
        if (!cancelled) {
          setHealth(res.multiAgent);
          setHealthError(null);
          serverHasSession = Boolean(res.multiAgent?.hasSession);
        }
      } catch (err) {
        if (!cancelled) {
          setHealthError(err instanceof Error ? err.message : 'Unable to load multi-agent health.');
        }
      } finally {
        if (!cancelled) setCheckingHealth(false);
      }
      if (!authUser && !serverHasSession && !client.getSessionToken()) return;
      try {
        const list = await client.listRuns(15);
        if (!cancelled) {
          setRuns(list.runs);
          const synced = upsertTeamRunHistoryStubs(list.runs, projectNameByIdRef.current);
          onTeamHistoryChangeRef.current?.(synced);
          setActiveRunId((prev) => {
            if (prev && list.runs.some((r) => r.id === prev)) return prev;
            if (requestedRunId?.id) return requestedRunId.id;
            return list.runs[0]?.id ?? null;
          });
        }
      } catch {
        // Ignore transient run list errors on initial mount
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authUser, backendConfigVersion, healthRetryNonce, requestedRunId?.id]);

  // Poll the active run and drain nonce-verified local IndexedDB tool requests
  useEffect(() => {
    pollerRef.current?.stop();
    pollerRef.current = null;
    if (!activeRunId) return;

    const client = clientRef.current!;
    const handle = startMultiAgentPoller({
      client,
      runId: activeRunId,
      autoResume: true,
      activeIntervalMs: 600,
      toolRunner: async (toolName, args, signal, onProgress) => {
        const res = await executeReaTool(
          {
            ...toolContextRef.current,
            activeProjectIdRef,
            signal,
            caller: 'team_ai',
            getAuthToken: async () => (await getFirebaseIdTokenOrNull()) ?? client.getSessionToken(),
            onToolProgress: (msg) => onProgress?.(msg),
            onToolProgressDetail: (detail) => onProgress?.(detail.message, detail.percent),
          },
          toolName,
          args,
        );
        return {
          ok: res.ok,
          summary: res.summary,
          data: res.data,
          sourceReference: res.mutated?.artifactPath ?? res.mutated?.projectId,
        };
      },
      onSnapshot: (snap) => {
        setSnapshot(snap);
        setNowMs(Date.now());
        const projName = snap.run.projectId
          ? projectNameByIdRef.current[snap.run.projectId] ?? null
          : null;
        const synced = upsertTeamRunHistory(snap, projName);
        onTeamHistoryChangeRef.current?.(synced);
        setRuns((prev) => {
          const exists = prev.some((r) => r.id === snap.run.id);
          return exists
            ? prev.map((r) => (r.id === snap.run.id ? snap.run : r))
            : [snap.run, ...prev];
        });
      },
      onError: (err) => {
        if (/valid session required|unauthorized/i.test(err.message)) return;
        setErrorBanner(err.message);
      },
      onTerminal: (snap) => {
        setSnapshot(snap);
        setNowMs(Date.now());
        const projName = snap.run.projectId
          ? projectNameByIdRef.current[snap.run.projectId] ?? null
          : null;
        const synced = upsertTeamRunHistory(snap, projName);
        onTeamHistoryChangeRef.current?.(synced);
        const savedEntry = synced.find((e) => e.runId === snap.run.id);
        if (savedEntry) {
          void pushTeamRunToCloud(savedEntry);
        }
        if (snap.run.finalSummary) {
          setActiveTab('summary');
        }
      },
    });
    pollerRef.current = handle;

    return () => {
      handle.stop();
    };
  }, [activeRunId, pollRestartNonce]);

  const agentCards = useMemo(
    () => computeLiveAgentCards(snapshot?.tasks ?? [], nowMs),
    [snapshot?.tasks, nowMs],
  );

  const liveTotals = useMemo(
    () => computeLiveRunTimingTotals(activeRun, snapshot?.tasks ?? [], nowMs),
    [activeRun, snapshot?.tasks, nowMs],
  );

  const compileSummary = useMemo(
    () => getCompileTaskSummary(activeRun, snapshot?.tasks ?? [], nowMs),
    [activeRun, snapshot?.tasks, nowMs],
  );

  const pendingApprovals = useMemo(
    () => (snapshot?.approvals ?? []).filter((a) => a.status === 'PENDING'),
    [snapshot?.approvals],
  );

  const credByAgent = useMemo(() => {
    const map = new Map<string, AgentCredentialStatusClient>();
    for (const a of health?.agents ?? []) {
      map.set(a.agentId, a);
    }
    return map;
  }, [health?.agents]);

  const handleLaunch = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? goalInput).trim();
    if (!prompt || launching) return;
    const resolvedSigningProfile =
      signingProfileChoice === 'custom'
        ? customSigningProfileId.trim()
        : signingProfileChoice || DEFAULT_SIGNING_PROFILE_ID;
    if (autonomyLevel === 4 && !isValidSigningProfileId(resolvedSigningProfile)) {
      setErrorBanner(
        'Enter a valid signing profile ID (1–64 chars: letters, numbers, dot, underscore, or hyphen).',
      );
      return;
    }
    setLaunching(true);
    setErrorBanner(null);
    try {
      const client = clientRef.current!;
      const created = await client.createRun({
        input: prompt,
        projectId: selectedProjectId,
        agentMode,
        autonomyLevel,
        ...(autonomyLevel === 4
          ? { preferences: { signingProfileId: resolvedSigningProfile } }
          : {}),
        startImmediately: true,
      });
      setGoalInput('');
      setRuns((prev) => [created.run, ...prev.filter((r) => r.id !== created.run.id)]);
      setActiveRunId(created.run.id);
      setActiveTab('tasks');
      onShowSnackbar(`Started ${agentMode} run with ${created.selectedAgents.length} agent(s).`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to start team run.');
    } finally {
      setLaunching(false);
    }
  };

  const handleApprove = async (approvalId: string, approve: boolean) => {
    if (!activeRunId) return;
    setBusyAction(approvalId);
    setErrorBanner(null);
    try {
      const client = clientRef.current!;
      if (approve) {
        await client.approveAction(activeRunId, approvalId);
        onShowSnackbar('Action approved.');
      } else {
        await client.rejectAction(activeRunId, approvalId);
        onShowSnackbar('Action rejected.');
      }
      await pollerRef.current?.pollOnce();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Approval update failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResume = async () => {
    if (!activeRunId) return;
    setBusyAction('resume');
    setErrorBanner(null);
    try {
      await clientRef.current!.resumeRun(activeRunId);
      await pollerRef.current?.pollOnce();
      onShowSnackbar('Run resumed.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to resume run.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    if (!activeRunId) return;
    setBusyAction('cancel');
    setErrorBanner(null);
    try {
      await clientRef.current!.cancelRun(activeRunId);
      await pollerRef.current?.pollOnce();
      onShowSnackbar('Run cancelled.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to cancel run.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryTask = async (taskId: string) => {
    if (!activeRunId) return;
    setBusyAction(`retry:${taskId}`);
    setErrorBanner(null);
    try {
      const resp = await clientRef.current!.retryTask(activeRunId, taskId, true);
      const nextRunStatus = resp.run?.status ?? 'EXECUTING';
      setSnapshot((prev) => {
        if (!prev || prev.run.id !== activeRunId) return prev;
        return {
          ...prev,
          run: resp.run
            ? { ...prev.run, ...resp.run, status: nextRunStatus, completedAt: null }
            : { ...prev.run, status: nextRunStatus, completedAt: null },
          tasks: prev.tasks.map((t) =>
            t.taskId === taskId
              ? { ...t, ...resp.task, status: resp.task.status, lastError: undefined }
              : t,
          ),
        };
      });
      setRuns((prev) =>
        prev.map((r) =>
          r.id === activeRunId
            ? resp.run
              ? { ...r, ...resp.run, status: nextRunStatus, completedAt: null }
              : { ...r, status: nextRunStatus, completedAt: null }
            : r,
        ),
      );
      if (activeTab === 'summary') {
        setActiveTab('tasks');
      }
      // Terminal runs call poller.stop(); bump nonce so a fresh poller starts immediately
      // and drains any client-side/Codespace tool calls requested during the retry.
      setPollRestartNonce((n) => n + 1);
      onShowSnackbar('Retrying task now…');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Task retry failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelClientTool = async (requestId: string) => {
    if (!activeRunId) return;
    setBusyAction(`ctool:${requestId}`);
    setErrorBanner(null);
    try {
      await clientRef.current!.cancelClientTool(activeRunId, requestId);
      await pollerRef.current?.pollOnce();
      onShowSnackbar('Device tool request cancelled.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to cancel tool request.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteRun = async () => {
    if (!activeRunId) return;
    setBusyAction('delete');
    setErrorBanner(null);
    try {
      await clientRef.current!.deleteRun(activeRunId);
      const synced = deleteTeamRunHistory(activeRunId);
      onTeamHistoryChangeRef.current?.(synced);
      void deleteCloudTeamRun(activeRunId);
      setRuns((prev) => {
        const next = prev.filter((r) => r.id !== activeRunId);
        setActiveRunId(next[0]?.id ?? null);
        return next;
      });
      setSnapshot(null);
      onShowSnackbar('Run deleted.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to delete run.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSignIn = async () => {
    if (authBusy) return;
    setAuthBusy(true);
    setErrorBanner(null);
    try {
      await signInWithGoogle();
      onShowSnackbar('Signed in to save your runs.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (authBusy) return;
    setAuthBusy(true);
    try {
      await logOut();
      setRuns([]);
      setActiveRunId(null);
      setSnapshot(null);
      onShowSnackbar('Signed out.');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div
      className={`rea-enter flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 py-3.5 flex flex-col gap-3.5 w-full mx-auto ${
        workspaceView === 'war_room' ? 'max-w-[1280px]' : 'max-w-[1040px]'
      }`}
    >
      {/* Shared durable rebuild jobs bar (Chat AI + Team AI + Build Studio parity) */}
      <SharedRebuildJobsBar
        projectId={selectedProjectId}
        surface="team_ai"
        compact
        onNotify={onShowSnackbar}
      />

      {/* Unified Control Room Workspace Switch */}
      <div className="flex items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Control Room workspace view"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceView === 'runs'}
            onClick={() => setWorkspaceView('runs')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              workspaceView === 'runs'
                ? 'bg-surface text-ink-primary shadow-sm'
                : 'text-ink-secondary hover:text-ink-primary'
            }`}
          >
            Team Runs
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceView === 'war_room'}
            onClick={() => setWorkspaceView('war_room')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              workspaceView === 'war_room'
                ? 'bg-surface text-ink-primary shadow-sm'
                : 'text-ink-secondary hover:text-ink-primary'
            }`}
          >
            AI War Room
          </button>
        </div>
      </div>

      {workspaceView === 'war_room' ? (
        <WarRoomPanelsPart1
          projectId={selectedProjectId}
          projectName={selectedProjectName}
          onShowSnackbar={onShowSnackbar}
        />
      ) : (
        <>
      {/* Status Banner */}
      {(healthError || (health && !health.anyAvailable)) && (
        <div className="rounded-xl border border-caution/50 bg-caution-container px-3 py-2 flex items-start gap-2 text-xs text-ink-primary">
          <AlertTriangle className="h-4 w-4 text-caution shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            {healthError ||
              'Configure the server Gemini key (or dedicated per-agent keys) in Settings > Secrets or Render Environment Variables to execute team runs.'}
          </div>
          {healthError && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={checkingHealth}
                onClick={() => setHealthRetryNonce((n) => n + 1)}
                className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:bg-surface-container disabled:opacity-50"
              >
                {checkingHealth ? 'Checking…' : 'Retry'}
              </button>
              {onOpenServerConfig && (
                <button
                  type="button"
                  onClick={onOpenServerConfig}
                  className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-surface-container"
                >
                  Server URL
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {health && !health.store.durable && (
        <div className="rounded-xl border border-outline-variant bg-surface-low px-3 py-2 flex items-start gap-2 text-[11px] text-ink-secondary">
          <Clock className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <strong className="text-ink-primary">No hard run time limit.</strong> Runs pause on quota and auto-resume from checkpoints while saved in this server session.
          </div>
        </div>
      )}

      {!healthError && clientRef.current && (
        <ProviderHealthPanel
          client={clientRef.current}
          defaultExpanded={false}
          refreshNonce={healthRetryNonce}
        />
      )}

      {errorBanner && (
        <div className="rounded-xl border border-error/50 bg-error-container/60 px-3 py-2 flex items-start gap-2 text-xs text-ink-primary">
          <XCircle className="h-4 w-4 text-error shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1 break-words">{errorBanner}</div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-[11px] font-semibold text-ink-secondary hover:text-ink-primary shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Launch Panel */}
      <section className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="rea-hero-surface h-8 w-8 rounded-xl border border-primary/25 text-primary flex items-center justify-center shrink-0">
              <Users className="h-4 w-4" />
            </div>
            <h2 className="font-display text-sm sm:text-base font-bold text-ink-primary truncate">
              Multi-Agent Control Room
            </h2>
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] text-ink-secondary truncate hidden sm:inline">
              {selectedProjectName ? `APK: ${selectedProjectName}` : 'No active APK selected'}
            </span>
            {authUser ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={authBusy}
                className="inline-flex items-center gap-1 rounded-lg border border-outline-variant bg-surface px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary disabled:opacity-50 shrink-0"
                title={authUser.email ?? 'Signed in'}
              >
                <LogOut className="h-3 w-3" />
                Sign out
              </button>
            ) : isCapacitorAndroidOrigin() ? (
              <button
                type="button"
                onClick={() =>
                  onShowSnackbar(
                    'Google Sign-In popup is web-only. All 5 AI agents run directly in this APK using your server session.',
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-ready/45 bg-ready-container/40 px-2 py-1 text-[11px] font-medium text-ink-primary shrink-0"
              >
                <ShieldCheck className="h-3 w-3 text-ready" />
                Session ready
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSignIn()}
                disabled={authBusy}
                className="rea-press inline-flex items-center gap-1 rounded-xl border border-outline-variant bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-primary hover:border-primary/50 hover:bg-surface-container cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
              >
                <LogIn className="h-3 w-3" />
                Sign in
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-[11px] text-ink-secondary">
            <span>Agent Mode</span>
            <select
              aria-label="Multi-agent mode"
              value={agentMode}
              onChange={(e) => setAgentMode(e.target.value as AgentMode)}
              className="w-full rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {AGENT_MODE_OPTIONS.map((opt) => (
                <option key={opt.mode} value={opt.mode}>
                  {opt.mode === 'auto'
                    ? 'Auto · Smart Select'
                    : opt.mode === 'single'
                      ? 'Single · Lead AI Only'
                      : 'Multi · 5-Agent Parallel'}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[11px] text-ink-secondary">
            <span>Autonomy Level</span>
            <select
              aria-label="Autonomy level"
              value={autonomyLevel}
              onChange={(e) => setAutonomyLevel(Number(e.target.value) as AutonomyLevel)}
              className="w-full rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {AUTONOMY_OPTIONS.map((opt) => (
                <option key={opt.level} value={opt.level}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="text-[11px] text-ink-secondary -mt-1">
          {getAutonomyOption(autonomyLevel).description}
        </div>

        {autonomyLevel === 4 && (
          <div className="rounded-xl border border-primary/35 bg-primary-container/15 px-3 py-2.5 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-primary">
                <Hammer className="h-3.5 w-3.5 text-primary shrink-0" />
                Compile &amp; Build · Codespace Worker
              </div>
              <span className="text-[10px] font-mono-code text-ink-secondary">
                Git pushes stay approval-gated
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-ink-secondary">
                <span>Signing Profile</span>
                <select
                  aria-label="Signing profile"
                  value={signingProfileChoice}
                  onChange={(e) =>
                    setSigningProfileChoice(e.target.value as 'debug' | 'release' | 'custom')
                  }
                  className="w-full rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {SIGNING_PROFILE_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                  <option value="custom">Custom worker profile ID…</option>
                </select>
              </label>
              {signingProfileChoice === 'custom' ? (
                <label className="flex flex-col gap-1 text-[11px] text-ink-secondary">
                  <span>Custom Profile ID</span>
                  <input
                    type="text"
                    value={customSigningProfileId}
                    onChange={(e) => setCustomSigningProfileId(e.target.value)}
                    placeholder="e.g. staging-key"
                    aria-label="Custom signing profile ID"
                    maxLength={64}
                    className="w-full rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </label>
              ) : (
                <div className="flex items-end text-[11px] text-ink-secondary pb-1">
                  Auto-uploads your active APK in verified chunks and downloads signed builds; no keystore secrets are stored here.
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleLaunch();
              }
            }}
            placeholder="Describe a goal for the 5-agent team…"
            aria-label="Team run goal"
            className="flex-1 min-w-0 rounded-xl border border-outline-variant bg-surface px-3 py-2 text-xs sm:text-sm text-ink-primary placeholder:text-ink-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
          <button
            type="button"
            onClick={() => void handleLaunch()}
            disabled={!goalInput.trim() || launching}
            className="rea-btn rea-btn-primary inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-semibold cursor-pointer hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          >
            {launching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Start Run
          </button>
        </div>

        {!activeRun && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {TEAM_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setGoalInput(preset)}
                className="rea-press text-left rounded-xl border border-outline-variant bg-surface px-2.5 py-1.5 text-[11px] text-ink-secondary hover:text-ink-primary hover:border-primary/45 hover:bg-surface-container/60 cursor-pointer transition-colors"
              >
                {preset.length > 52 ? `${preset.slice(0, 52)}…` : preset}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Run Switcher & Controls Bar */}
      {activeRun && (
        <section className="rounded-xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold shrink-0 ${toneBorderBg(
                  getRunStatusTone(activeRun.status),
                )}`}
              >
                {formatRunStatusLabel(activeRun.status)}
              </span>
              {activeRun.autonomyLevel === 4 && (
                <span className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary-container/25 px-1.5 py-0.5 text-[10px] font-semibold text-primary shrink-0">
                  <Hammer className="h-3 w-3" />
                  L4 Compile
                </span>
              )}
              {runs.length > 1 ? (
                <select
                  aria-label="Select run"
                  value={activeRun.id}
                  onChange={(e) => setActiveRunId(e.target.value)}
                  className="rounded-lg border border-outline-variant bg-surface px-2 py-1 text-xs font-mono-code text-ink-primary min-w-0 max-w-[200px]"
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.status} · {r.userRequest.slice(0, 28)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs font-medium text-ink-primary truncate">
                  {activeRun.userRequest}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(activeRun.status === 'PAUSED' || activeRun.status === 'WAITING_FOR_APPROVAL') && (
                <button
                  type="button"
                  onClick={() => void handleResume()}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-lg bg-primary text-on-primary px-2.5 py-1 text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  <Play className="h-3 w-3" /> Resume
                </button>
              )}
              {!isTerminalRunStatus(activeRun.status) && (
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-lg border border-error/45 bg-surface px-2.5 py-1 text-[11px] font-semibold text-error hover:bg-error-container/40 disabled:opacity-50"
                >
                  <Square className="h-3 w-3" /> Cancel
                </button>
              )}
              {onAskChatAboutRun && (
                <button
                  type="button"
                  onClick={() =>
                    onAskChatAboutRun(
                      `Give me a detailed summary and report of Team AI run ${activeRun.id} ("${activeRun.userRequest}"), including every agent's tasks, statuses, outputs, evidence, errors, and key recommendations.`,
                    )
                  }
                  aria-label="Ask Chat AI about this team run"
                  title="Summarize this Team run in Chat AI"
                  className="inline-flex items-center gap-1 rounded-lg border border-primary/45 bg-primary-container/30 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary-container/55"
                >
                  <MessageSquare className="h-3 w-3" />
                  <span className="hidden sm:inline">Ask Chat</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleDeleteRun()}
                disabled={busyAction !== null}
                aria-label="Delete run"
                className="inline-flex items-center justify-center rounded-lg border border-outline-variant bg-surface p-1.5 text-ink-secondary hover:text-error disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <div className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5">
              <div className="text-ink-secondary">Elapsed</div>
              <div className="font-mono-code font-semibold text-ink-primary tabular-nums">
                {liveTotals.formattedElapsed}
              </div>
            </div>
            <div className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5">
              <div className="text-ink-secondary">Active Work</div>
              <div className="font-mono-code font-semibold text-primary tabular-nums">
                {liveTotals.formattedActive}
              </div>
            </div>
            <div className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5">
              <div className="text-ink-secondary">Paused</div>
              <div className="font-mono-code font-semibold text-ink-primary tabular-nums">
                {liveTotals.formattedPaused}
              </div>
            </div>
          </div>

          {compileSummary && (
            <div className="rounded-lg border border-primary/35 bg-primary-container/15 px-2.5 py-2 flex flex-col gap-1 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Hammer className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="font-semibold text-ink-primary truncate">
                    Compile Pipeline
                  </span>
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${toneBorderBg(
                      compileSummary.tone,
                    )}`}
                  >
                    {compileSummary.statusLabel}
                  </span>
                </div>
                <div className="flex items-center gap-2 font-mono-code text-ink-secondary tabular-nums shrink-0">
                  <span>profile: {compileSummary.signingProfileId}</span>
                  <span>{compileSummary.formattedActive}</span>
                  {compileSummary.status === 'FAILED' && (
                    <button
                      type="button"
                      onClick={() => void handleRetryTask(compileSummary.taskId)}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-surface px-2 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary-container/40 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" /> Retry
                    </button>
                  )}
                </div>
              </div>
              {compileSummary.waitsOn.length > 0 && compileSummary.status !== 'COMPLETED' && (
                <div className="text-[10px] font-mono-code text-ink-secondary">
                  Waits on: {compileSummary.waitsOn.join(', ')}
                </div>
              )}
              {compileSummary.lastError && (
                <div className="text-[11px] text-error break-words">{compileSummary.lastError}</div>
              )}
            </div>
          )}

          {snapshot?.latestJob && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-ink-secondary">Worker Job:</span>
                <span className="font-mono-code font-semibold text-ink-primary">
                  {snapshot.latestJob.status}
                </span>
                <span className="font-mono-code text-ink-secondary tabular-nums">
                  Attempt {snapshot.latestJob.attemptCount}/{snapshot.latestJob.maxAttempts}
                </span>
              </div>
              {snapshot.latestJob.lastError && (
                <span className="text-caution truncate max-w-full sm:max-w-[55%]">
                  {snapshot.latestJob.lastError}
                </span>
              )}
            </div>
          )}

          {((snapshot?.pendingClientTools.length ?? 0) > 0 ||
            snapshot?.latestJob?.status === 'waiting_for_device') && (
            <div className="rounded-lg border border-caution/50 bg-caution-container/35 px-2.5 py-2 flex flex-col gap-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink-primary">
                  Waiting for Android device
                </span>
                <span className="font-mono-code text-ink-secondary tabular-nums">
                  {snapshot?.pendingClientTools.length ?? 0} pending
                </span>
              </div>
              {(snapshot?.pendingClientTools ?? []).map((req) => (
                <div
                  key={req.requestId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-outline-variant bg-surface px-2 py-1"
                >
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-code font-semibold text-ink-primary truncate">
                        {req.toolName}
                      </span>
                      <span className="font-mono-code text-ink-secondary">
                        {req.status ?? 'queued'}
                      </span>
                      {typeof req.progressPercent === 'number' && (
                        <span className="font-mono-code text-primary tabular-nums">
                          {req.progressPercent}%
                        </span>
                      )}
                    </div>
                    {req.progressMessage && (
                      <span className="text-ink-secondary truncate">{req.progressMessage}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCancelClientTool(req.requestId)}
                    disabled={busyAction === `ctool:${req.requestId}`}
                    className="rounded border border-error/45 px-2 py-0.5 font-semibold text-error hover:bg-error-container/40 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Pending Single-Use Human Approvals */}
      {pendingApprovals.length > 0 && (
        <section className="rounded-xl border border-caution/60 bg-caution-container/50 p-3 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
            <ShieldCheck className="h-4 w-4 text-caution shrink-0" />
            Pending Human Approval ({pendingApprovals.length})
          </div>
          {pendingApprovals.map((appr) => (
            <div
              key={appr.id}
              className="rounded-lg border border-outline-variant bg-surface px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
            >
              <div className="min-w-0">
                <div className="font-medium text-ink-primary break-words">{appr.actionSummary}</div>
                <div className="text-[11px] font-mono-code text-ink-secondary truncate">
                  {appr.requestedByAgent} · {appr.toolName ?? appr.actionType}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleApprove(appr.id, true)}
                  disabled={busyAction !== null}
                  className="rounded-lg bg-primary text-on-primary px-3 py-1 text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => void handleApprove(appr.id, false)}
                  disabled={busyAction !== null}
                  className="rounded-lg border border-outline-variant bg-surface-low px-3 py-1 text-[11px] font-semibold text-ink-secondary hover:text-error disabled:opacity-50"
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* 5-Agent Live Status & Time Tracker Grid */}
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-secondary px-0.5">
          <span className="font-semibold text-ink-primary uppercase tracking-wider text-[10px]">
            Core Agent Team (5) · Live Time Tracker
          </span>
          <span className="font-mono-code shrink-0">No wall-clock cap</span>
        </div>
        <div className="rea-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {agentCards.map((card) => {
            const cred = credByAgent.get(card.agentId);
            const livePreview = getAgentLivePreviewLine({
              agentId: card.agentId,
              tasks: snapshot?.tasks ?? [],
              events: snapshot?.events ?? [],
              pendingClientTools: snapshot?.pendingClientTools ?? [],
            });
            const tone: StatusTone =
              card.status === 'running'
                ? 'active'
                : card.status === 'completed'
                  ? 'ready'
                  : card.status === 'failed'
                    ? 'error'
                    : card.status === 'queued'
                      ? 'caution'
                      : 'neutral';
            return (
              <button
                key={card.agentId}
                type="button"
                onClick={() => setInspectingAgentId(card.agentId)}
                aria-label={`Inspect ${card.displayName} live activity`}
                className={`rea-card-hover text-left rounded-2xl border p-3 flex flex-col gap-1.5 min-w-0 hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
                  card.status === 'running'
                    ? 'border-primary/55 bg-primary-container/20'
                    : 'border-outline-variant bg-surface-low'
                }`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span className="text-xs font-bold text-ink-primary truncate flex items-center gap-1.5">
                    {card.status === 'running' && (
                      <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse shrink-0" />
                    )}
                    <span className="truncate">{card.displayName}</span>
                  </span>
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium capitalize shrink-0 ${toneBorderBg(
                      tone,
                    )}`}
                  >
                    {card.status}
                  </span>
                </div>
                <div className="text-[11px] text-ink-secondary line-clamp-1 w-full">
                  {card.activeTaskTitle ?? card.roleSummary}
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] font-mono-code tabular-nums w-full">
                  <span className="text-ink-primary font-semibold">{card.formattedActive}</span>
                  <span className="text-ink-secondary">
                    {card.completedCount}/{card.taskCount} done
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10px] text-ink-secondary w-full">
                  <span className="truncate">{livePreview}</span>
                  <span className="inline-flex items-center gap-0.5 text-primary font-medium shrink-0">
                    Live
                    <ChevronRight className="h-3 w-3" />
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10px] text-ink-secondary/85 w-full">
                  <span>{credentialLabel(cred)}</span>
                  {card.pausedMs > 0 && (
                    <span className="font-mono-code tabular-nums">
                      paused {card.formattedPaused}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Lead AI Complete Report & Follow-Up Chat (on the same Team AI page) */}
      {snapshot && (
        <TeamLeadReportChat
          snapshot={snapshot}
          nowMs={nowMs}
          toolContext={toolContext}
          thinkingLevel={thinkingLevel}
          onShowSnackbar={onShowSnackbar}
        />
      )}

      {/* Run Detail Inspector Tabs */}
      {snapshot && (
        <section className="rea-surface-card rea-enter rounded-2xl border border-outline-variant bg-surface-low overflow-hidden flex flex-col">
          <div className="flex items-center border-b border-outline-variant bg-surface overflow-x-auto">
            {(
              [
                { id: 'tasks', label: `Tasks (${snapshot.tasks.length})`, Icon: ListChecks },
                { id: 'messages', label: `Messages (${snapshot.messages.length})`, Icon: MessageSquare },
                { id: 'evidence', label: `Evidence (${snapshot.evidence.length})`, Icon: FileSearch },
                { id: 'memory', label: `Memory (${memoryItems.length})`, Icon: Bookmark },
                { id: 'audit', label: `Audit (${auditEvents.length})`, Icon: Activity },
                { id: 'summary', label: 'Summary', Icon: CheckCircle2 },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`rea-press px-3 py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
                  activeTab === id
                    ? 'border-primary text-primary bg-surface-low'
                    : 'border-transparent text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                {label}
              </button>
            ))}
          </div>

          <div className="rea-enter p-3.5 flex flex-col gap-2 text-xs">
            {activeTab === 'tasks' &&
              (snapshot.tasks.length === 0 ? (
                <div className="text-ink-secondary py-2">No tasks scheduled yet.</div>
              ) : (
                snapshot.tasks.map((task) => {
                  const isCompileTask = task.taskId === 'task_dev_compile';
                  return (
                  <div
                    key={task.taskId}
                    className={`rounded-lg border px-3 py-2 flex flex-col gap-1 ${
                      isCompileTask
                        ? 'border-primary/45 bg-primary-container/10'
                        : 'border-outline-variant bg-surface'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-ink-primary break-words flex items-center gap-1.5">
                          {isCompileTask && <Hammer className="h-3.5 w-3.5 text-primary shrink-0" />}
                          <span>{task.title}</span>
                          {isCompileTask && (
                            <span className="rounded-md border border-primary/40 bg-primary-container/25 px-1.5 py-0.5 text-[10px] font-medium text-primary shrink-0">
                              Compile
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono-code text-ink-secondary">
                          {task.assignedAgent} · active {formatDuration(task.timing.activeDurationMs)}
                          {task.timing.pausedDurationMs > 0
                            ? ` · paused ${formatDuration(task.timing.pausedDurationMs)}`
                            : ''}
                          {task.dependsOn.length > 0
                            ? ` · waits on ${task.dependsOn.join(', ')}`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${toneBorderBg(
                            getTaskStatusTone(task.status),
                          )}`}
                        >
                          {task.status}
                        </span>
                        {task.status === 'FAILED' && (
                          <button
                            type="button"
                            onClick={() => void handleRetryTask(task.taskId)}
                            disabled={busyAction !== null}
                            className="inline-flex items-center gap-1 rounded-md border border-primary/40 px-2 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary-container/40"
                          >
                            <RotateCcw className="h-3 w-3" /> Retry
                          </button>
                        )}
                      </div>
                    </div>
                    {task.lastError && (
                      <div className="text-[11px] text-error break-words">{task.lastError}</div>
                    )}
                  </div>
                  );
                })
              ))}

            {activeTab === 'messages' &&
              (snapshot.messages.length === 0 ? (
                <div className="text-ink-secondary py-2">No inter-agent messages recorded yet.</div>
              ) : (
                snapshot.messages.map((msg) => (
                  <div
                    key={msg.messageId}
                    className="rounded-lg border border-outline-variant bg-surface px-3 py-2 flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono-code text-ink-secondary">
                      <span>
                        {msg.fromAgent} → {msg.toAgent}
                      </span>
                      <span>{msg.messageType}</span>
                    </div>
                    <div className="text-ink-primary break-words">
                      {typeof msg.payload?.['summary'] === 'string'
                        ? msg.payload['summary']
                        : JSON.stringify(msg.payload)}
                    </div>
                  </div>
                ))
              ))}

            {activeTab === 'evidence' &&
              (snapshot.evidence.length === 0 ? (
                <div className="text-ink-secondary py-2">No evidence recorded yet.</div>
              ) : (
                snapshot.evidence.map((ev) => (
                  <div
                    key={ev.id}
                    className="rounded-lg border border-outline-variant bg-surface px-3 py-2 flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono-code text-ink-secondary">
                      <span>
                        {ev.agentId} · {ev.evidenceType}
                        {ev.sourceTool ? ` · ${ev.sourceTool}` : ''}
                      </span>
                      <span>{ev.confidence}</span>
                    </div>
                    <div className="text-ink-primary break-words">{ev.summary}</div>
                    <div className="text-[10px] font-mono-code text-ink-secondary truncate">
                      sha256: {ev.contentHash.slice(0, 20)}…
                    </div>
                  </div>
                ))
              ))}

            {activeTab === 'memory' && (
              <div className="flex flex-col gap-2">
                {!memoryProjectId ? (
                  <div className="text-ink-secondary py-2">
                    Select a project to inspect or save scoped project memory.
                  </div>
                ) : (
                  <>
                    <div className="rounded-lg border border-outline-variant bg-surface p-2.5 flex flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={memCategory}
                          onChange={(e) => setMemCategory(e.target.value as TaskMemoryCategory)}
                          aria-label="Memory category"
                          className="rounded-md border border-outline-variant bg-surface-low px-2 py-1 text-[11px] text-ink-primary"
                        >
                          <option value="project_fact">Project Fact</option>
                          <option value="constraint">Constraint</option>
                          <option value="assumption">Assumption</option>
                          <option value="open_question">Open Question</option>
                          <option value="failed_approach">Failed Approach</option>
                        </select>
                        <input
                          type="text"
                          value={memTitle}
                          onChange={(e) => setMemTitle(e.target.value)}
                          placeholder="Short title..."
                          className="flex-1 min-w-[120px] rounded-md border border-outline-variant bg-surface-low px-2 py-1 text-[11px] text-ink-primary"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={memContent}
                          onChange={(e) => setMemContent(e.target.value)}
                          placeholder="Verified fact, constraint, or failed approach for this project..."
                          className="flex-1 min-w-0 rounded-md border border-outline-variant bg-surface-low px-2 py-1 text-[11px] text-ink-primary"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveMemory()}
                          disabled={memBusy || !memTitle.trim() || !memContent.trim()}
                          className="rounded-md border border-primary/45 bg-primary-container/35 px-2.5 py-1 text-[11px] font-semibold text-primary disabled:opacity-50"
                        >
                          Save
                        </button>
                      </div>
                    </div>

                    {memoryLoading ? (
                      <div className="text-ink-secondary py-2 flex items-center gap-1.5">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading scoped memory...
                      </div>
                    ) : memoryItems.length === 0 ? (
                      <div className="text-ink-secondary py-2">
                        No scoped memory saved for this project yet.
                      </div>
                    ) : (
                      memoryItems.map((mem) => (
                        <div
                          key={mem.id}
                          className="rounded-lg border border-outline-variant bg-surface px-3 py-2 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono-code text-ink-secondary">
                              <span>{mem.category}</span>
                              {mem.sourceAgent && <span>· {mem.sourceAgent}</span>}
                            </div>
                            <div className="font-semibold text-ink-primary break-words">{mem.title}</div>
                            <div className="text-ink-secondary break-words">{mem.content}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(mem.id)}
                            disabled={memBusy}
                            aria-label={`Delete memory ${mem.title}`}
                            className="p-1 text-ink-secondary hover:text-error shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </>
                )}
              </div>
            )}

            {activeTab === 'audit' && (
              <div className="flex flex-col gap-2">
                {clientRef.current && (
                  <ProviderHealthPanel
                    client={clientRef.current}
                    defaultExpanded={true}
                    refreshNonce={healthRetryNonce}
                    title="Live Provider Health"
                  />
                )}
                {auditLoading ? (
                  <div className="text-ink-secondary py-2 flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading usage &amp; audit trail...
                  </div>
                ) : (
                  <>
                    {usageSummary && (
                      <div className="rounded-lg border border-outline-variant bg-surface p-2.5 flex flex-col gap-1.5">
                        <div className="text-[11px] font-semibold text-ink-primary">
                          Provider Usage Accounting
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono-code tabular-nums">
                          <div>
                            <div className="text-ink-secondary text-[10px]">Requests</div>
                            <div className="text-ink-primary font-semibold">
                              {usageSummary.totalSucceeded}/{usageSummary.totalRequests} ok
                            </div>
                          </div>
                          <div>
                            <div className="text-ink-secondary text-[10px]">Retries / Fallback</div>
                            <div className="text-ink-primary font-semibold">
                              {usageSummary.totalRetries} / {usageSummary.totalFallbackCalls}
                            </div>
                          </div>
                          <div>
                            <div className="text-ink-secondary text-[10px]">Quota Pauses</div>
                            <div className="text-ink-primary font-semibold">
                              {usageSummary.totalQuotaPauses}
                            </div>
                          </div>
                          <div>
                            <div className="text-ink-secondary text-[10px]">Tokens</div>
                            <div className="text-ink-primary font-semibold">
                              {usageSummary.totalTokens}
                            </div>
                          </div>
                        </div>
                        {usageSummary.byAgent.length > 0 && (
                          <div className="flex flex-col gap-1 pt-1 border-t border-outline-variant/60">
                            {usageSummary.byAgent.map((a) => (
                              <div
                                key={a.agentId}
                                className="flex items-center justify-between gap-2 text-[10px] font-mono-code text-ink-secondary"
                              >
                                <span className="text-ink-primary font-medium">{a.agentId}</span>
                                <span>
                                  {a.succeeded}/{a.requests} ok · avg {a.avgDurationMs}ms
                                  {a.lastErrorCode ? ` · ${a.lastErrorCode}` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {auditEvents.length === 0 ? (
                      <div className="text-ink-secondary py-2">
                        No audit trail entries recorded for this run yet.
                      </div>
                    ) : (
                      auditEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-lg border border-outline-variant bg-surface px-3 py-2 flex flex-col gap-0.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono-code text-ink-secondary">
                            <span>
                              {ev.action}
                              {ev.agentId ? ` · ${ev.agentId}` : ''}
                            </span>
                            <span>{ev.outcome}</span>
                          </div>
                          <div className="text-ink-primary break-words">{ev.summary}</div>
                          <div className="text-[10px] font-mono-code text-ink-secondary">
                            {ev.actorType}: {ev.actorId}
                            {ev.target ? ` · ${ev.target}` : ''}
                          </div>
                        </div>
                      ))
                    )}
                  </>
                )}
              </div>
            )}

            {activeTab === 'summary' &&
              (activeRun?.finalSummary ? (
                <SafeMarkdownView content={activeRun.finalSummary} />
              ) : (
                <div className="text-ink-secondary py-2">
                  Run is still in progress. Final outcome and time tracker summary will appear once all tasks complete.
                </div>
              ))}
          </div>
        </section>
      )}

      {inspectingAgentId && (
        <AgentLiveInspectorDrawer
          agentId={inspectingAgentId}
          cards={agentCards}
          snapshot={snapshot}
          credentialLabel={credentialLabel(credByAgent.get(inspectingAgentId))}
          busyAction={busyAction}
          onSelectAgent={(id) => setInspectingAgentId(id)}
          onRetryTask={(taskId) => void handleRetryTask(taskId)}
          onClose={() => setInspectingAgentId(null)}
        />
      )}
        </>
      )}
    </div>
  );
}
