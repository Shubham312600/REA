import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from 'firebase/auth';
import {
  Cloud,
  CloudOff,
  History,
  Loader2,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  Users,
} from 'lucide-react';
import type { AnalysisJobRecord, SessionType } from '../core/models';
import { formatTimestamp } from '../core/format';
import {
  countSessionToolCalls,
  deleteAiChatSession,
  loadAiChatSessions,
  type AiChatSession,
} from '../features/ai/aiChatHistoryStore';
import {
  deleteTeamRunHistory,
  loadTeamRunHistory,
  type TeamRunHistoryEntry,
} from '../features/ai/multiAgent/teamHistoryStore';
import {
  canSyncWithCloud,
  deleteCloudChatSession,
  deleteCloudTeamRun,
  loadHistoryCloudSyncMeta,
  syncAllHistoryWithCloud,
  type HistoryCloudSyncMeta,
} from '../features/ai/historyCloudSync';
import { subscribeAuthState } from '../lib/firebase';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FeatureUnavailableNotice,
  FilterChip,
  StatusChip,
} from '../components/WorkstationUI';

type HistoryFilter = SessionType | 'AI_CHATS' | 'TEAM_RUNS' | null;

export function HistoryScreen() {
  const { jobs, projects, navigate } = useAppState();
  const [typeFilter, setTypeFilter] = useState<HistoryFilter>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [inspected, setInspected] = useState<AnalysisJobRecord | null>(null);
  const [aiChats, setAiChats] = useState<AiChatSession[]>(() => loadAiChatSessions());
  const [teamRuns, setTeamRuns] = useState<TeamRunHistoryEntry[]>(() => loadTeamRunHistory());
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [syncMeta, setSyncMeta] = useState<HistoryCloudSyncMeta | null>(() =>
    loadHistoryCloudSyncMeta(),
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    return subscribeAuthState((user) => {
      setAuthUser(user);
      if (!user) {
        setSyncFeedback(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!inspected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspected(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspected]);

  const cloudSyncReady = canSyncWithCloud(authUser);

  const handleCloudSync = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    setSyncFeedback(null);
    const result = await syncAllHistoryWithCloud();
    setIsSyncing(false);
    if (result.ok) {
      setAiChats(result.chats);
      setTeamRuns(result.teamRuns);
      setSyncMeta(loadHistoryCloudSyncMeta());
      const parts: string[] = [];
      if (result.downloadedChats > 0) parts.push(`↓${result.downloadedChats} chats`);
      if (result.uploadedChats > 0) parts.push(`↑${result.uploadedChats} chats`);
      if (result.downloadedTeamRuns > 0) parts.push(`↓${result.downloadedTeamRuns} team`);
      if (result.uploadedTeamRuns > 0) parts.push(`↑${result.uploadedTeamRuns} team`);
      setSyncFeedback({
        tone: 'ok',
        text: parts.length > 0 ? `Synced (${parts.join(' · ')})` : 'Already up to date.',
      });
    } else {
      setSyncFeedback({
        tone: 'error',
        text: result.error ?? 'Cloud sync failed.',
      });
    }
  };

  const filteredJobs = useMemo(() => {
    if (typeFilter === 'AI_CHATS' || typeFilter === 'TEAM_RUNS') return [];
    return jobs.filter((j) => {
      if (typeFilter && j.sessionType !== typeFilter) return false;
      if (projectFilter && j.projectId !== projectFilter) return false;
      return true;
    });
  }, [jobs, typeFilter, projectFilter]);

  const filteredChats = useMemo(() => {
    if (typeFilter !== null && typeFilter !== 'AI_CHATS') return [];
    return aiChats.filter((c) => (projectFilter ? c.projectId === projectFilter : true));
  }, [aiChats, typeFilter, projectFilter]);

  const filteredTeamRuns = useMemo(() => {
    if (typeFilter !== null && typeFilter !== 'TEAM_RUNS') return [];
    return teamRuns.filter((r) => (projectFilter ? r.projectId === projectFilter : true));
  }, [teamRuns, typeFilter, projectFilter]);

  const handleDeleteChat = (sessionId: string) => {
    setAiChats(deleteAiChatSession(sessionId));
    if (cloudSyncReady) {
      void deleteCloudChatSession(sessionId);
    }
  };

  const handleDeleteTeamRun = (runId: string) => {
    setTeamRuns(deleteTeamRunHistory(runId));
    if (cloudSyncReady) {
      void deleteCloudTeamRun(runId);
    }
  };

  const teamStatusTone = (status: TeamRunHistoryEntry['status']) => {
    switch (status) {
      case 'COMPLETED':
        return { label: 'Completed', tone: 'ready' as const };
      case 'PARTIAL':
        return { label: 'Partial', tone: 'caution' as const };
      case 'FAILED':
        return { label: 'Failed', tone: 'error' as const };
      case 'CANCELLED':
        return { label: 'Cancelled', tone: 'caution' as const };
      default:
        return { label: status.replace(/_/g, ' '), tone: 'info' as const };
    }
  };

  const stateTone = (kind: AnalysisJobRecord['stateKind']) => {
    switch (kind) {
      case 'SUCCEEDED':
        return { label: 'Completed', tone: 'ready' as const };
      case 'FAILED':
        return { label: 'Failed', tone: 'error' as const };
      case 'CANCELLED':
        return { label: 'Cancelled', tone: 'caution' as const };
      case 'RUNNING':
        return { label: 'Running', tone: 'info' as const };
      default:
        return { label: kind, tone: 'secondary' as const };
    }
  };

  const hasAnyItems =
    filteredJobs.length > 0 || filteredChats.length > 0 || filteredTeamRuns.length > 0;

  return (
    <div className="w-full max-w-[1120px] mx-auto px-4 sm:px-6 py-4 sm:py-5 flex flex-col gap-3.5 pb-10">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink-primary">History</h1>
        <p className="text-sm text-ink-secondary mt-0.5">
          Separate records for AI chats, Team AI runs, static analysis, and runtime sessions.
        </p>
      </div>

      <section
        aria-label="Cloud History Sync"
        className="shrink-0 rounded-xl border border-outline-variant bg-surface-low rea-surface-card px-4 py-3 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {cloudSyncReady ? (
            <Cloud className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <CloudOff className="h-4 w-4 text-ink-secondary shrink-0" />
          )}
          <div className="min-w-0 flex flex-col">
            <span className="text-xs font-semibold text-ink-primary truncate">
              {cloudSyncReady
                ? 'Cloud backup ready'
                : authUser
                  ? 'Verify email to enable cloud backup'
                  : 'Local storage only'}
            </span>
            <span className="text-[11px] text-ink-secondary truncate">
              {syncFeedback?.tone === 'ok'
                ? syncFeedback.text
                : cloudSyncReady
                  ? syncMeta && syncMeta.lastUserId === authUser?.uid
                    ? `Last synced ${formatTimestamp(syncMeta.lastSyncedAtMs)}`
                    : 'Syncs AI chats and Team runs separately to your account.'
                  : authUser
                    ? 'Cloud backup requires a verified Google email.'
                    : 'Sign in with Google to back up chats and team runs.'}
            </span>
          </div>
        </div>
        {cloudSyncReady ? (
          <button
            type="button"
            onClick={handleCloudSync}
            disabled={isSyncing}
            className="rea-btn shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface px-3 py-1.5 text-xs font-semibold text-ink-primary hover:border-primary/50 disabled:opacity-60 cursor-pointer"
          >
            {isSyncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-primary" />
            )}
            {isSyncing ? 'Syncing…' : 'Sync now'}
          </button>
        ) : null}
      </section>

      {syncFeedback?.tone === 'error' && (
        <div className="shrink-0 rounded-lg border border-error/40 bg-error-container/30 px-3 py-2 text-xs text-error">
          {syncFeedback.text}
        </div>
      )}

      <div className="shrink-0 flex items-center gap-2 overflow-x-auto pb-1">
        <FilterChip selected={typeFilter === null} onClick={() => setTypeFilter(null)} label="All Types" />
        <FilterChip
          selected={typeFilter === 'AI_CHATS'}
          onClick={() => setTypeFilter('AI_CHATS')}
          label={`AI Chats${aiChats.length > 0 ? ` (${aiChats.length})` : ''}`}
        />
        <FilterChip
          selected={typeFilter === 'TEAM_RUNS'}
          onClick={() => setTypeFilter('TEAM_RUNS')}
          label={`Team Runs${teamRuns.length > 0 ? ` (${teamRuns.length})` : ''}`}
        />
        <FilterChip
          selected={typeFilter === 'STATIC_ANALYSIS'}
          onClick={() => setTypeFilter('STATIC_ANALYSIS')}
          label="Analysis"
        />
        <FilterChip
          selected={typeFilter === 'RUNTIME_SESSION'}
          onClick={() => setTypeFilter('RUNTIME_SESSION')}
          label="Runtime"
        />
      </div>

      {projects.length > 0 && (
        <div className="shrink-0 flex items-center gap-2 overflow-x-auto pb-1">
          <FilterChip
            selected={projectFilter === null}
            onClick={() => setProjectFilter(null)}
            label="All Projects"
          />
          {projects.map((p) => (
            <FilterChip
              key={p.id}
              selected={projectFilter === p.id}
              onClick={() => setProjectFilter(p.id)}
              label={p.name}
            />
          ))}
        </div>
      )}

      {typeFilter === 'RUNTIME_SESSION' && (
        <FeatureUnavailableNotice
          title="Runtime Collection Boundaries"
          description="Runtime sessions appear only after explicit user-authorized self-test probe sessions. No simulated external-APK events are recorded."
          icon={<Terminal className="h-4 w-4" />}
          badgeLabel="Capability-Gated"
        />
      )}

      {!hasAnyItems ? (
        typeFilter === 'AI_CHATS' ? (
          <EmptyState
            icon={<MessageSquare className="h-7 w-7" />}
            title="No Saved AI Chats"
            body="Every conversation in Chat mode is saved separately here so you can reopen and continue it anytime."
            action={
              <button
                type="button"
                onClick={() => navigate({ name: 'ai', mode: 'chat' })}
                className="inline-flex items-center gap-2 rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90"
              >
                <Sparkles className="h-4 w-4" />
                Open AI Chat
              </button>
            }
          />
        ) : typeFilter === 'TEAM_RUNS' ? (
          <EmptyState
            icon={<Users className="h-7 w-7" />}
            title="No Team AI Runs Yet"
            body="Multi-agent runs launched in Team mode are saved separately here with each agent's tasks, durations, and reports."
            action={
              <button
                type="button"
                onClick={() => navigate({ name: 'ai', mode: 'team' })}
                className="inline-flex items-center gap-2 rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90"
              >
                <Users className="h-4 w-4" />
                Open Team AI
              </button>
            }
          />
        ) : (
          <EmptyState
            icon={<History className="h-7 w-7" />}
            title="No Recorded Sessions"
            body="AI chats, Team AI runs, imports, extractions, decompilations, and self-test runtime sessions are recorded automatically. No fake history entries are generated."
          />
        )
      ) : (
        <div className="flex flex-col gap-2.5 rea-stagger">
          {filteredTeamRuns.map((run) => {
            const st = teamStatusTone(run.status);
            const updatedMs = Date.parse(run.updatedAt || run.createdAt) || run.cachedAtEpochMs;
            return (
              <div
                key={`team-${run.runId}`}
                className="rea-card-hover rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex items-start justify-between gap-2"
              >
                <button
                  type="button"
                  onClick={() => navigate({ name: 'ai', mode: 'team', teamRunId: run.runId })}
                  className="flex-1 min-w-0 text-left flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Users className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span className="text-sm font-semibold text-ink-primary truncate">
                        {run.userRequest}
                      </span>
                    </div>
                    <StatusChip label={st.label} tone={st.tone} dot />
                  </div>
                  <div className="text-[11px] font-mono-code flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                    <span className="text-primary whitespace-nowrap">Team Run</span>
                    {run.projectName && (
                      <span className="text-primary whitespace-nowrap truncate max-w-[160px]">
                        {run.projectName}
                      </span>
                    )}
                    <span className="text-ink-secondary whitespace-nowrap">
                      {run.assignedAgentsCount > 0
                        ? `${run.assignedAgentsCount} ${run.assignedAgentsCount === 1 ? 'agent' : 'agents'}`
                        : run.agentMode}
                    </span>
                    {run.totalTasks > 0 && (
                      <span className="text-ink-secondary whitespace-nowrap">
                        {run.completedTasks}/{run.totalTasks} tasks
                      </span>
                    )}
                    <span className="text-ink-secondary whitespace-nowrap">
                      {run.formattedTotalActive}
                    </span>
                  </div>
                  {run.agents.length > 0 && (
                    <div className="text-[11px] text-ink-secondary line-clamp-1">
                      {run.agents.map((a) => `${a.displayName} (${a.verdictLabel})`).join(' · ')}
                    </div>
                  )}
                  <div className="text-xs text-ink-secondary">
                    Updated {formatTimestamp(updatedMs)} · Tap to open in Team mode
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteTeamRun(run.runId)}
                  aria-label="Delete saved team run"
                  title="Delete team run"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-ink-secondary hover:text-error hover:bg-error-container/40 shrink-0"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            );
          })}

          {filteredChats.map((chat) => {
            const toolCount = countSessionToolCalls(chat);
            return (
              <div
                key={chat.id}
                className="rea-card-hover rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex items-start justify-between gap-2"
              >
                <button
                  type="button"
                  onClick={() => navigate({ name: 'ai', mode: 'chat', sessionId: chat.id })}
                  className="flex-1 min-w-0 text-left flex flex-col gap-1"
                >
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="text-sm font-semibold text-ink-primary truncate">
                      {chat.title}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-code flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                    <span className="text-primary whitespace-nowrap">AI Chat</span>
                    {chat.projectName && (
                      <span className="text-primary whitespace-nowrap truncate max-w-[160px]">
                        {chat.projectName}
                      </span>
                    )}
                    <span className="text-ink-secondary whitespace-nowrap">
                      {chat.messages.length} {chat.messages.length === 1 ? 'msg' : 'msgs'}
                    </span>
                    {toolCount > 0 && (
                      <span className="text-ink-secondary whitespace-nowrap">
                        {toolCount} {toolCount === 1 ? 'tool' : 'tools'}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-ink-secondary">
                    Updated {formatTimestamp(chat.updatedAtEpochMs)} · Tap to continue
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteChat(chat.id)}
                  aria-label="Delete saved AI chat"
                  title="Delete chat"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-ink-secondary hover:text-error hover:bg-error-container/40 shrink-0"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            );
          })}

          {filteredJobs.map((s) => {
            const st = stateTone(s.stateKind);
            return (
              <button
                key={s.jobId}
                type="button"
                onClick={() => setInspected(s)}
                className="text-left rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex flex-col gap-1.5 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink-primary truncate">
                      {s.projectName ?? s.projectId}
                    </div>
                    <div className="text-[11px] font-mono-code text-primary">
                      {s.sessionType === 'STATIC_ANALYSIS' ? 'Analysis' : 'Runtime'} • {s.jobType}
                    </div>
                  </div>
                  <StatusChip label={st.label} tone={st.tone} dot />
                </div>
                <div className="text-xs text-ink-secondary">
                  Updated {formatTimestamp(s.updatedAtEpochMs)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {inspected && (() => {
        const modal = (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Session details"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 rea-backdrop"
            onClick={() => setInspected(null)}
          >
          <div
            className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-2.5 rea-surface-overlay rea-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display text-lg font-semibold text-ink-primary">Session Details</h3>
            <StatusChip label={stateTone(inspected.stateKind).label} tone={stateTone(inspected.stateKind).tone} />
            <div className="text-sm text-ink-primary">
              Project: {inspected.projectName ?? inspected.projectId}
            </div>
            <div className="text-xs font-mono-code text-ink-secondary">
              Session ID: {inspected.jobId}
            </div>
            <div className="text-xs text-ink-secondary">
              Type: {inspected.sessionType === 'STATIC_ANALYSIS' ? 'Analysis' : 'Runtime'} ({inspected.jobType})
            </div>
            <div className="text-xs font-mono-code text-ink-secondary tabular-nums">
              Created: {formatTimestamp(inspected.createdAtEpochMs)}
              <br />
              Updated: {formatTimestamp(inspected.updatedAtEpochMs)}
            </div>
            {inspected.error && (
              <div className="text-xs text-error">
                Error [{inspected.error.diagnosticId}]: {inspected.error.userMessage}
              </div>
            )}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setInspected(null)}
                className="rea-btn px-4 py-2 rounded-lg text-sm font-semibold text-primary hover:bg-surface-container cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
      })()}
    </div>
  );
}
