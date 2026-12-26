import React, { useMemo, useState } from 'react';
import { History, MessageSquare, Sparkles, Terminal, Trash2 } from 'lucide-react';
import type { AnalysisJobRecord, SessionType } from '../core/models';
import { formatTimestamp } from '../core/format';
import {
  countSessionToolCalls,
  deleteAiChatSession,
  loadAiChatSessions,
  type AiChatSession,
} from '../features/ai/aiChatHistoryStore';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FeatureUnavailableNotice,
  FilterChip,
  StatusChip,
} from '../components/WorkstationUI';

type HistoryFilter = SessionType | 'AI_CHATS' | null;

export function HistoryScreen() {
  const { jobs, projects, navigate } = useAppState();
  const [typeFilter, setTypeFilter] = useState<HistoryFilter>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [inspected, setInspected] = useState<AnalysisJobRecord | null>(null);
  const [aiChats, setAiChats] = useState<AiChatSession[]>(() => loadAiChatSessions());

  const filteredJobs = useMemo(() => {
    if (typeFilter === 'AI_CHATS') return [];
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

  const handleDeleteChat = (sessionId: string) => {
    setAiChats(deleteAiChatSession(sessionId));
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

  const hasAnyItems = filteredJobs.length > 0 || filteredChats.length > 0;

  return (
    <div className="w-full max-w-[960px] mx-auto px-4 py-3.5 flex flex-col gap-3 pb-8">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink-primary">History</h1>
        <p className="text-sm text-ink-secondary">
          Recorded AI agent chats, static analysis, and runtime sessions stored locally.
        </p>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <FilterChip selected={typeFilter === null} onClick={() => setTypeFilter(null)} label="All Types" />
        <FilterChip
          selected={typeFilter === 'AI_CHATS'}
          onClick={() => setTypeFilter('AI_CHATS')}
          label={`AI Chats${aiChats.length > 0 ? ` (${aiChats.length})` : ''}`}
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
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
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
            body="Every conversation in the AI tab is saved locally here automatically so you can open and continue it anytime."
            action={
              <button
                type="button"
                onClick={() => navigate({ name: 'ai' })}
                className="inline-flex items-center gap-2 rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90"
              >
                <Sparkles className="h-4 w-4" />
                Open AI Agent
              </button>
            }
          />
        ) : (
          <EmptyState
            icon={<History className="h-7 w-7" />}
            title="No Recorded Sessions"
            body="AI chats, imports, extractions, decompilations, and self-test runtime sessions are recorded automatically. No fake history entries are generated."
          />
        )
      ) : (
        <div className="flex flex-col gap-2.5">
          {filteredChats.map((chat) => {
            const toolCount = countSessionToolCalls(chat);
            return (
              <div
                key={chat.id}
                className="rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex items-start justify-between gap-2 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => navigate({ name: 'ai', sessionId: chat.id })}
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

      {inspected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-2.5 shadow-xl">
            <h3 className="font-display text-lg font-semibold text-ink-primary">Session Details</h3>
            <StatusChip label={stateTone(inspected.stateKind).label} tone={stateTone(inspected.stateKind).tone} dot />
            <div className="text-sm text-ink-primary">
              Project: {inspected.projectName ?? inspected.projectId}
            </div>
            <div className="text-xs font-mono-code text-ink-secondary">
              Session ID: {inspected.jobId}
            </div>
            <div className="text-xs text-ink-secondary">
              Type: {inspected.sessionType === 'STATIC_ANALYSIS' ? 'Analysis' : 'Runtime'} ({inspected.jobType})
            </div>
            <div className="text-xs font-mono-code text-ink-secondary">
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
                className="px-4 py-2 rounded-lg text-sm font-semibold text-primary hover:bg-surface-container"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
