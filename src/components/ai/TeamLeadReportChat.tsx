import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { SafeMarkdownView } from '../SafeMarkdownView';
import {
  MAX_REVEAL_TOKENS,
  computeWordRevealStep,
  getWordRevealDelayMs,
  shouldAnimateMessageReveal,
  splitRevealTokens,
} from '../../features/ai/wordReveal';
import {
  buildLeadFollowUpContext,
  buildLeadRunReport,
  buildLeadStarterPrompts,
  formatLeadRunReportMarkdown,
  type AgentReportVerdict,
  type MultiAgentRunSnapshot,
} from '../../features/ai/multiAgent';
import {
  runReaAgentTurn,
  type AiToolCallTrace,
} from '../../features/ai/reaAgentClient';
import type { ReaAiThinkingLevel } from '../../features/ai/reaAgentTools';
import type { ReaToolExecutionContext } from '../../features/ai/reaToolExecutor';

interface LeadChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  toolCalls?: AiToolCallTrace[];
  timestampEpochMs: number;
}

interface StoredLeadChatMap {
  [runId: string]: {
    messages: LeadChatMessage[];
    priorSteps: unknown[];
    updatedAtEpochMs: number;
  };
}

const LEAD_CHAT_STORAGE_KEY = 'apkinspector.team_lead_chat.v1';
const MAX_STORED_RUN_CHATS = 20;

function loadStoredLeadChats(): StoredLeadChatMap {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(LEAD_CHAT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StoredLeadChatMap)
      : {};
  } catch {
    return {};
  }
}

function saveStoredLeadChat(runId: string, messages: LeadChatMessage[], priorSteps: unknown[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadStoredLeadChats();
    all[runId] = {
      messages: messages.slice(-40),
      priorSteps: priorSteps.slice(-24),
      updatedAtEpochMs: Date.now(),
    };
    const entries = Object.entries(all).sort(
      (a, b) => (b[1]?.updatedAtEpochMs ?? 0) - (a[1]?.updatedAtEpochMs ?? 0),
    );
    const trimmed: StoredLeadChatMap = {};
    for (const [k, v] of entries.slice(0, MAX_STORED_RUN_CHATS)) {
      trimmed[k] = v;
    }
    localStorage.setItem(LEAD_CHAT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors in restricted webviews
  }
}

function clearStoredLeadChat(runId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const all = loadStoredLeadChats();
    delete all[runId];
    localStorage.setItem(LEAD_CHAT_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage errors
  }
}

function verdictBadgeClasses(verdict: AgentReportVerdict): string {
  switch (verdict) {
    case 'succeeded':
      return 'border-ready/50 bg-ready-container/50 text-ink-primary';
    case 'failed':
      return 'border-error/50 bg-error-container/50 text-ink-primary';
    case 'partial':
    case 'pending':
      return 'border-caution/50 bg-caution-container/50 text-ink-primary';
    case 'running':
      return 'border-primary/50 bg-primary-container/40 text-ink-primary';
    default:
      return 'border-outline-variant bg-surface text-ink-secondary';
  }
}

function overallBadgeClasses(verdict: ReturnType<typeof buildLeadRunReport>['overallVerdict']): string {
  switch (verdict) {
    case 'all_succeeded':
      return 'border-ready/50 bg-ready-container/60 text-ink-primary';
    case 'failed':
      return 'border-error/50 bg-error-container/60 text-ink-primary';
    case 'partial':
      return 'border-caution/50 bg-caution-container/60 text-ink-primary';
    case 'in_progress':
      return 'border-primary/50 bg-primary-container/40 text-ink-primary';
    default:
      return 'border-outline-variant bg-surface text-ink-secondary';
  }
}

export interface TeamLeadReportChatProps {
  snapshot: MultiAgentRunSnapshot;
  nowMs: number;
  toolContext: ReaToolExecutionContext;
  thinkingLevel?: ReaAiThinkingLevel;
  onShowSnackbar: (message: string) => void;
}

export const TeamLeadReportChat: React.FC<TeamLeadReportChatProps> = ({
  snapshot,
  nowMs,
  toolContext,
  thinkingLevel = 'medium',
  onShowSnackbar,
}) => {
  const report = useMemo(() => buildLeadRunReport(snapshot, nowMs), [snapshot, nowMs]);
  const followUpContext = useMemo(
    () => buildLeadFollowUpContext(snapshot, report),
    [snapshot, report],
  );
  const starterPrompts = useMemo(() => buildLeadStarterPrompts(report), [report]);
  const fullMarkdown = useMemo(
    () => formatLeadRunReportMarkdown(snapshot, report),
    [snapshot, report],
  );

  const [expandedAgents, setExpandedAgents] = useState<Record<string, boolean>>({});
  const [showSynthesis, setShowSynthesis] = useState(true);
  const [copied, setCopied] = useState(false);

  const [messages, setMessages] = useState<LeadChatMessage[]>([]);
  const [_priorSteps, setPriorSteps] = useState<unknown[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [activeStatusText, setActiveStatusText] = useState('');
  const [activeTools, setActiveTools] = useState<AiToolCallTrace[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [revealState, setRevealState] = useState<{
    messageId: string;
    tokens: string[];
    revealedCount: number;
    visibleText: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const priorStepsRef = useRef<unknown[]>([]);
  const loadedRunIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const revealedIdsRef = useRef<Set<string>>(new Set());
  const revealTimerRef = useRef<number | null>(null);

  const clearRevealTimer = () => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  };

  const finishRevealImmediately = (messageId?: string) => {
    clearRevealTimer();
    setRevealState((prev) => {
      if (!prev) return null;
      if (messageId && prev.messageId !== messageId) return prev;
      revealedIdsRef.current.add(prev.messageId);
      return null;
    });
  };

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
    if (tokens.length <= 1 || tokens.length > MAX_REVEAL_TOKENS) {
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

  // Load saved follow-up Q&A messages whenever the active run changes
  useEffect(() => {
    const runId = snapshot.run.id;
    if (loadedRunIdRef.current === runId) return;
    loadedRunIdRef.current = runId;
    abortRef.current?.abort();
    clearRevealTimer();
    setRevealState(null);
    setSending(false);
    setChatError(null);
    setActiveTools([]);
    const saved = loadStoredLeadChats()[runId];
    const initialMessages = saved?.messages ?? [];
    const initialSteps = saved?.priorSteps ?? [];
    revealedIdsRef.current = new Set(initialMessages.map((m) => m.id));
    setMessages(initialMessages);
    setPriorSteps(initialSteps);
    priorStepsRef.current = initialSteps;

    // Auto-expand any failed or partially completed agent so problems are visible right away
    const autoExpand: Record<string, boolean> = {};
    for (const agent of report.agents) {
      if (agent.verdict === 'failed' || agent.verdict === 'partial') {
        autoExpand[agent.agentId] = true;
      }
    }
    setExpandedAgents(autoExpand);
  }, [snapshot.run.id, report.agents]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearRevealTimer();
    };
  }, []);

  const toggleAgent = (agentId: string) => {
    setExpandedAgents((prev) => ({ ...prev, [agentId]: !prev[agentId] }));
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(fullMarkdown);
      setCopied(true);
      onShowSnackbar('Copied Lead AI team report.');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onShowSnackbar('Could not copy report on this device.');
    }
  };

  const handleResetChat = () => {
    abortRef.current?.abort();
    clearRevealTimer();
    setRevealState(null);
    revealedIdsRef.current = new Set();
    setSending(false);
    setMessages([]);
    setPriorSteps([]);
    priorStepsRef.current = [];
    setChatError(null);
    setActiveTools([]);
    clearStoredLeadChat(snapshot.run.id);
    onShowSnackbar('Cleared Lead AI follow-up chat for this run.');
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setSending(false);
  };

  const handleSend = async (promptOverride?: string) => {
    const question = (promptOverride ?? draft).trim();
    if (!question || sending) return;

    const userMsg: LeadChatMessage = {
      id: `lead_u_${Date.now()}`,
      role: 'user',
      text: question,
      timestampEpochMs: Date.now(),
    };
    const nextWithUser = [...messages, userMsg];
    setMessages(nextWithUser);
    setDraft('');
    setChatError(null);
    setSending(true);
    setActiveTools([]);
    setActiveStatusText('Lead AI is reviewing team outputs…');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await runReaAgentTurn({
        userText: question,
        priorSteps: priorStepsRef.current,
        thinkingLevel,
        activeProjectContext: followUpContext,
        requireEditApproval: true,
        toolContext,
        signal: controller.signal,
        onProgress: (update) => {
          setActiveTools(update.toolCalls);
          if (update.toolCalls.length > 0) {
            const latest = update.toolCalls[update.toolCalls.length - 1];
            setActiveStatusText(
              latest ? `Checking ${latest.name}…` : 'Lead AI is verifying details…',
            );
          }
        },
        onRequestApproval: (pending) => {
          // Keep Team follow-up chat strictly read-only for safety; guide edits via Chat or Team launch.
          pending.resolve(false);
          onShowSnackbar(
            `Skipped edit tool "${pending.toolName}" in read-only Lead AI Q&A. Use main Chat or a Team run for edits.`,
          );
        },
      });

      if (result.errorBanner && !result.finalText) {
        const errMsg: LeadChatMessage = {
          id: `lead_e_${Date.now()}`,
          role: 'error',
          text: result.errorBanner,
          toolCalls: result.toolCalls,
          timestampEpochMs: Date.now(),
        };
        const updated = [...nextWithUser, errMsg];
        setMessages(updated);
        setChatError(result.errorBanner);
        saveStoredLeadChat(snapshot.run.id, updated, result.nextSteps);
        priorStepsRef.current = result.nextSteps;
        setPriorSteps(result.nextSteps);
      } else {
        const assistantId = `lead_a_${Date.now()}`;
        const replyText =
          result.finalText ||
          'I reviewed the team report above — ask a specific question about any agent or finding.';
        const assistantMsg: LeadChatMessage = {
          id: assistantId,
          role: 'assistant',
          text: replyText,
          toolCalls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
          timestampEpochMs: Date.now(),
        };
        triggerWordReveal(assistantId, replyText);
        const updated = [...nextWithUser, assistantMsg];
        setMessages(updated);
        priorStepsRef.current = result.nextSteps;
        setPriorSteps(result.nextSteps);
        saveStoredLeadChat(snapshot.run.id, updated, result.nextSteps);
        if (result.errorBanner) {
          setChatError(result.errorBanner);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Lead AI right now.';
      const errMsg: LeadChatMessage = {
        id: `lead_e_${Date.now()}`,
        role: 'error',
        text: msg,
        timestampEpochMs: Date.now(),
      };
      const updated = [...nextWithUser, errMsg];
      setMessages(updated);
      setChatError(msg);
      saveStoredLeadChat(snapshot.run.id, updated, priorStepsRef.current);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setSending(false);
      setActiveTools([]);
      setActiveStatusText('');
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }, 60);
    }
  };

  return (
    <section
      aria-label="Lead AI final report and follow-up chat"
      className="rea-surface-card rounded-2xl border border-primary/35 bg-surface-low overflow-hidden flex flex-col"
    >
      {/* Header */}
      <div className="px-3.5 py-3 border-b border-outline-variant bg-surface flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="rea-hero-surface h-8 w-8 rounded-xl border border-primary/25 text-primary flex items-center justify-center shrink-0">
            <Bot className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="font-display text-xs font-bold text-ink-primary truncate">
              Lead AI Detailed Report &amp; Chat
            </div>
            <div className="text-[10.5px] font-mono-code text-ink-secondary truncate tabular-nums">
              {report.completedTasks}/{report.totalTasks} tasks · {report.formattedTotalActive} active ·{' '}
              {report.totalEvidenceCount} evidence
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${overallBadgeClasses(
              report.overallVerdict,
            )}`}
          >
            {report.overallLabel}
          </span>
          <button
            type="button"
            onClick={() => void handleCopyReport()}
            aria-label="Copy Lead AI report"
            className="rea-press inline-flex items-center gap-1 rounded-xl border border-outline-variant bg-surface-low px-2.5 py-1 text-[10.5px] font-medium text-ink-secondary hover:text-ink-primary hover:border-primary/45 cursor-pointer transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-ready" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      <div className="p-3 flex flex-col gap-3 text-xs">
        {/* Per-Agent Work Verdict Cards */}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] uppercase tracking-wider font-semibold text-ink-secondary">
            <span>Per-Agent Outcome Breakdown</span>
            <span className="font-mono-code normal-case tracking-normal">
              {report.succeededAgentsCount}/{report.assignedAgentsCount} assigned agents succeeded
              {report.failedAgentsCount > 0 ? ` · ${report.failedAgentsCount} failed` : ''}
            </span>
          </div>

          <div className="rea-stagger flex flex-col gap-1.5">
            {report.agents.map((agent) => {
              const isOpen = Boolean(expandedAgents[agent.agentId]);
              const hasDetails =
                agent.tasks.length > 0 ||
                agent.evidenceItems.length > 0 ||
                agent.highlights.length > 0;
              return (
                <div
                  key={agent.agentId}
                  className="rounded-xl border border-outline-variant bg-surface overflow-hidden"
                >
                  <button
                    type="button"
                    disabled={!hasDetails}
                    onClick={() => hasDetails && toggleAgent(agent.agentId)}
                    className={`rea-press w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition-colors ${
                      hasDetails ? 'hover:bg-surface-low/80 cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {hasDetails ? (
                        isOpen ? (
                          <ChevronDown className="h-3.5 w-3.5 text-ink-secondary shrink-0" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 text-ink-secondary shrink-0" />
                        )
                      ) : (
                        <span className="w-3.5 shrink-0" />
                      )}
                      {agent.verdict === 'succeeded' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-ready shrink-0" />
                      ) : agent.verdict === 'failed' ? (
                        <XCircle className="h-3.5 w-3.5 text-error shrink-0" />
                      ) : agent.verdict === 'partial' ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-caution shrink-0" />
                      ) : agent.verdict === 'running' ? (
                        <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />
                      ) : (
                        <span className="h-2 w-2 rounded-full bg-outline-variant shrink-0 ml-0.5 mr-1" />
                      )}
                      <span className="font-semibold text-ink-primary truncate">
                        {agent.displayName}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {agent.taskCount > 0 && (
                        <span className="text-[10px] font-mono-code text-ink-secondary tabular-nums hidden sm:inline">
                          {agent.completedCount}/{agent.taskCount} · {agent.formattedDuration}
                        </span>
                      )}
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${verdictBadgeClasses(
                          agent.verdict,
                        )}`}
                      >
                        {agent.verdictLabel}
                      </span>
                    </div>
                  </button>

                  {isOpen && hasDetails && (
                    <div className="px-3 pb-2.5 pt-1 border-t border-outline-variant/60 flex flex-col gap-2 bg-surface-low/40">
                      {agent.tasks.map((task) => (
                        <div key={task.taskId} className="flex flex-col gap-0.5 text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-medium text-ink-primary break-words">
                              {task.title}
                            </span>
                            <span className="font-mono-code text-[10px] text-ink-secondary tabular-nums">
                              {task.status} · {task.formattedDuration}
                            </span>
                          </div>
                          {task.lastError && (
                            <div className="text-error break-words">Error: {task.lastError}</div>
                          )}
                          {task.outputSummary && (
                            <div className="text-ink-secondary break-words">{task.outputSummary}</div>
                          )}
                        </div>
                      ))}

                      {agent.evidenceItems.length > 0 && (
                        <div className="flex flex-col gap-1 pt-1 border-t border-outline-variant/50">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-secondary">
                            Evidence ({agent.evidenceItems.length})
                          </span>
                          {agent.evidenceItems.slice(0, 4).map((ev) => (
                            <div key={ev.id} className="text-[11px] text-ink-secondary break-words">
                              <span className="font-mono-code text-[10px] text-ink-primary">
                                [{ev.sourceTool ?? ev.evidenceType}]
                              </span>{' '}
                              {ev.summary}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Server-Generated Coordinator Synthesis */}
        {snapshot.run.finalSummary && (
          <div className="rounded-lg border border-outline-variant bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => setShowSynthesis((v) => !v)}
              className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-surface-low/80"
            >
              <span className="inline-flex items-center gap-1.5 font-semibold text-ink-primary text-[11px]">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                Coordinator Synthesis
              </span>
              {showSynthesis ? (
                <ChevronDown className="h-3.5 w-3.5 text-ink-secondary" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-ink-secondary" />
              )}
            </button>
            {showSynthesis && (
              <div className="px-3 pb-2.5 pt-1 border-t border-outline-variant/60">
                <SafeMarkdownView content={snapshot.run.finalSummary} />
              </div>
            )}
          </div>
        )}

        {/* Ask Lead AI Follow-Up Chat */}
        <div className="rounded-lg border border-outline-variant bg-surface p-2.5 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-ink-primary text-xs">
              <MessageSquare className="h-3.5 w-3.5 text-primary shrink-0" />
              Ask Lead AI About This Team Run
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={sending}
                onClick={() =>
                  void handleSend(
                    'Give me a complete, clear report on every AI agent (Lead, Developer, Reviewer, Research, Testing): whether each succeeded or failed, what work it completed, key findings or errors, and what I should do next.',
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-primary/45 bg-primary-container/35 px-2 py-1 text-[10px] font-semibold text-primary hover:bg-primary-container/55 disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" />
                Full AI Briefing
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleResetChat}
                  aria-label="Clear Lead AI follow-up chat"
                  className="rounded-md border border-outline-variant p-1 text-ink-secondary hover:text-error"
                  title="Clear chat"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {messages.length === 0 && (
            <div className="flex flex-wrap gap-1.5">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(prompt)}
                  className="rounded-lg border border-outline-variant bg-surface-low px-2.5 py-1.5 text-left text-[11px] text-ink-primary hover:border-primary/50 hover:bg-surface disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          {messages.length > 0 && (
            <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto pr-0.5">
              {messages.map((msg) => {
                const isRevealing = revealState?.messageId === msg.id;
                const visibleText = isRevealing ? revealState.visibleText : msg.text;
                return (
                  <div
                    key={msg.id}
                    className={`rea-bubble-enter flex flex-col gap-1 ${
                      msg.role === 'user' ? 'items-end' : 'items-start'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <div className="max-w-[88%] rounded-xl bg-primary-container text-on-primary-container px-3 py-2 text-xs break-words">
                        {msg.text}
                      </div>
                    ) : msg.role === 'error' ? (
                      <div className="w-full rounded-xl border border-error/45 bg-error-container/50 px-3 py-2 text-xs text-ink-primary flex items-start gap-2">
                        <XCircle className="h-4 w-4 text-error shrink-0 mt-0.5" />
                        <span className="break-words">{msg.text}</span>
                      </div>
                    ) : (
                      <div className="w-full rounded-xl border border-outline-variant bg-surface-low px-3 py-2 text-xs text-ink-primary flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-primary">
                            <Bot className="h-3 w-3" />
                            Lead AI
                          </div>
                          {isRevealing && (
                            <button
                              type="button"
                              onClick={() => finishRevealImmediately(msg.id)}
                              aria-label="Show full Lead AI reply immediately"
                              className="rea-press rounded-md border border-outline-variant bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-ink-primary hover:border-primary/45 cursor-pointer"
                            >
                              Skip
                            </button>
                          )}
                        </div>
                        {msg.toolCalls && msg.toolCalls.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {msg.toolCalls.map((tc) => (
                              <span
                                key={tc.id}
                                className="inline-flex items-center gap-1 rounded border border-outline-variant bg-surface px-1.5 py-0.5 text-[10px] font-mono-code text-ink-secondary"
                              >
                                <Wrench className="h-2.5 w-2.5" />
                                {tc.name}
                              </span>
                            ))}
                          </div>
                        )}
                        <SafeMarkdownView content={visibleText} streaming={isRevealing} />
                      </div>
                    )}
                  </div>
                );
              })}
              {sending && (
                <div className="rounded-xl border border-outline-variant bg-surface-low px-3 py-2 text-xs text-ink-secondary flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />
                    <span>{activeStatusText || 'Lead AI is thinking…'}</span>
                  </div>
                  {activeTools.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {activeTools.map((tc) => (
                        <span
                          key={tc.id}
                          className="rounded border border-outline-variant bg-surface px-1.5 py-0.5 text-[10px] font-mono-code"
                        >
                          {tc.name} ({tc.status})
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          )}

          {chatError && (
            <div className="text-[11px] text-error break-words">{chatError}</div>
          )}

          <div className="flex items-center gap-2 pt-1 border-t border-outline-variant/60">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="Ask Lead AI about any agent's work or findings…"
              aria-label="Ask Lead AI about this team run"
              className="flex-1 min-w-0 rounded-lg border border-outline-variant bg-surface-low px-2.5 py-2 text-xs text-ink-primary placeholder:text-ink-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
            {sending ? (
              <button
                type="button"
                onClick={handleStop}
                aria-label="Stop Lead AI response"
                className="rea-pop rea-btn h-9 w-9 rounded-xl bg-error text-on-primary flex items-center justify-center shrink-0 cursor-pointer hover:opacity-90"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={!draft.trim()}
                aria-label="Send question to Lead AI"
                className="rea-pop rea-btn rea-btn-primary h-9 w-9 rounded-xl bg-primary text-on-primary flex items-center justify-center shrink-0 cursor-pointer hover:opacity-95 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
