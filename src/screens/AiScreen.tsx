import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Cpu,
  FileCode2,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { SafeMarkdownView } from '../components/SafeMarkdownView';
import {
  REA_AI_MODEL,
  REA_AI_THINKING_LEVELS,
  type ReaAiThinkingLevel,
} from '../features/ai/reaAgentTools';
import {
  checkReaAiHealth,
  runReaAgentTurn,
  type AiChatMessage,
  type AiHealthStatus,
  type AiToolCallTrace,
  type PendingEditApproval,
} from '../features/ai/reaAgentClient';
import { useAppState } from '../state/AppStateContext';

const CHAT_STORAGE_KEY = 'apkinspector.ai_chat.v1';

const STARTER_PROMPTS = [
  { label: 'Summarize APK', prompt: 'Give me a complete overview of the active APK project: package info, SDK versions, permissions, components, and extraction/decompilation status.' },
  { label: 'Security & Permissions', prompt: 'Audit the active APK permissions, exported components, and static security findings. List the highest-priority items with exact locations.' },
  { label: 'Detect Packers', prompt: 'Check the active APK for packer or protector stub indicators and tell me what family and remediation apply.' },
  { label: 'Search URLs & Keys', prompt: 'Search the decompiled code and resources for HTTP/HTTPS URLs, API endpoints, and potential config strings.' },
  { label: 'Inspect Native .so', prompt: 'List all native shared libraries (.so) in the active APK and inspect the main library for ABI, hardening flags, and symbols.' },
  { label: 'Map Call Graph', prompt: 'Analyze the static call graph for the active APK and highlight the main hub classes and launcher flow.' },
];

function loadSavedMessages(): AiChatMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AiChatMessage[];
    return Array.isArray(parsed) ? parsed.slice(-30) : [];
  } catch {
    return [];
  }
}

function saveMessages(messages: AiChatMessage[]): void {
  try {
    // Strip oversized tool payloads before persisting lightweight display history
    const compact = messages.slice(-30).map((m) => ({
      ...m,
      toolCalls: m.toolCalls?.map((t) => ({
        ...t,
        result: undefined,
      })),
    }));
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota issues
  }
}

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
    const keys = Object.keys(trace.arguments ?? {});
    if (keys.length === 0) return '';
    return keys
      .slice(0, 3)
      .map((k) => {
        const v = trace.arguments[k];
        const s = typeof v === 'string' ? v : JSON.stringify(v);
        return `${k}=${s.length > 26 ? `${s.slice(0, 26)}…` : s}`;
      })
      .join(', ');
  }, [trace.arguments]);

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-low overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-2 flex items-center gap-2 text-left hover:bg-surface-container/60 transition-colors"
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
              {JSON.stringify(trace.arguments, null, 2)}
            </pre>
          </div>
          {trace.result !== undefined && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-ink-secondary mb-1">
                Result
              </div>
              <pre className="p-2 rounded-lg bg-canvas font-mono-code text-[10px] max-h-56 overflow-auto m-0 text-ink-primary">
                {JSON.stringify(trace.result, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AiScreen() {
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

  const [messages, setMessages] = useState<AiChatMessage[]>(() => loadSavedMessages());
  const [input, setInput] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ReaAiThinkingLevel>('medium');
  const [requireEditApproval, setRequireEditApproval] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [health, setHealth] = useState<AiHealthStatus | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingEditApproval | null>(null);
  const [attachedFile, setAttachedFile] = useState<{ label: string; content: string } | null>(null);

  const priorStepsRef = useRef<unknown[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    checkReaAiHealth().then((status) => {
      if (active) setHealth(status);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    saveMessages(messages);
  }, [messages]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, pendingApproval]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const activeProjectContext = useMemo(() => {
    if (!selectedProject) {
      return `Selected project: none. Total imported projects: ${projects.length}.`;
    }
    return [
      `Active projectId: ${selectedProject.id}`,
      `Name: ${selectedProject.name}`,
      `Package: ${selectedProject.packageNameHint ?? 'unknown'}`,
      `Version: ${selectedProject.versionName ?? 'unknown'} (${selectedProject.versionCode ?? 'n/a'})`,
      `Container: ${selectedProject.containerType}`,
      `Validation: ${selectedProject.validationStatus}`,
      `Analysis: ${selectedProject.analysisStatus}`,
      `Total imported projects: ${projects.length}`,
    ].join('\n');
  }, [projects.length, selectedProject]);

  const handleResetChat = () => {
    abortRef.current?.abort();
    setPendingApproval(null);
    priorStepsRef.current = [];
    setMessages([]);
    setAttachedFile(null);
    setIsRunning(false);
    localStorage.removeItem(CHAT_STORAGE_KEY);
  };

  const handleStop = () => {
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

  const sendMessage = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? input).trim();
    if (!prompt || isRunning) return;

    const currentAttachment = attachedFile;
    if (!promptOverride) setInput('');
    setAttachedFile(null);

    const userMsg: AiChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: prompt,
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

    setMessages((prev) => [...prev, userMsg, placeholder]);
    setIsRunning(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await runReaAgentTurn({
        userText: prompt,
        attachedContext: currentAttachment,
        priorSteps: priorStepsRef.current,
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
        },
        onProgress: (update) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    thoughts: update.thoughts,
                    toolCalls: update.toolCalls,
                    text: update.text ?? m.text,
                  }
                : m,
            ),
          );
        },
        onRequestApproval: (pending) => {
          setPendingApproval(pending);
        },
      });

      priorStepsRef.current = result.nextSteps.slice(-60);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                text: result.aborted
                  ? result.finalText || 'Stopped by user.'
                  : result.finalText,
                thoughts: result.thoughts,
                toolCalls: result.toolCalls,
              }
            : m,
        ),
      );
      if (!result.aborted && result.deferredRoute) {
        const nextRoute = result.deferredRoute;
        setTimeout(() => navigate(nextRoute), 50);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Request cancelled.'
          : err instanceof Error
            ? err.message
            : 'Unable to reach Gemini AI service.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, role: 'error', text: msg }
            : m,
        ),
      );
    } finally {
      setPendingApproval(null);
      setIsRunning(false);
      abortRef.current = null;
    }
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
    return JSON.stringify(args, null, 2);
  }, [pendingApproval]);

  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas">
      {/* Header */}
      <header className="shrink-0 border-b border-outline-variant bg-surface-low px-4 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-base font-bold text-ink-primary truncate leading-tight">
              REA AI Agent
            </h1>
            <p className="text-[11px] font-mono-code text-ink-secondary truncate">
              {REA_AI_MODEL}
              {health?.toolCount ? ` · ${health.toolCount} tools` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleResetChat}
              aria-label="New chat"
              title="New chat"
              className="h-9 w-9 rounded-xl flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container transition-colors"
            >
              <RotateCcw className="h-4.5 w-4.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate({ name: 'settings' })}
            aria-label="Open settings"
            title="Settings"
            className="h-9 w-9 rounded-xl flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container transition-colors"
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
            onChange={(e) => selectProject(e.target.value || null)}
            className="w-full min-w-0 rounded-lg border border-outline-variant bg-surface px-2 py-1.5 text-xs text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <option value="">All / No APK selected</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-start">
          <label className="flex items-center gap-1.5 shrink-0">
            <Cpu className="h-3.5 w-3.5 text-ink-secondary" />
            <select
              aria-label="Reasoning level"
              value={thinkingLevel}
              onChange={(e) => setThinkingLevel(e.target.value as ReaAiThinkingLevel)}
              className="rounded-lg border border-outline-variant bg-surface px-2 py-1 text-xs text-ink-primary capitalize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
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
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors shrink-0 ${
              requireEditApproval
                ? 'border-ready/50 bg-ready-container text-ink-primary'
                : 'border-caution/50 bg-caution-container text-ink-primary'
            }`}
            title="Toggle whether working-copy edits pause for confirmation"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {requireEditApproval ? 'Approve Edits' : 'Auto-Apply'}
          </button>
        </div>
      </div>

      {/* Conversation Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 py-3 flex flex-col gap-3 max-w-[900px] w-full mx-auto">
        {health && (!health.ok || !health.configured) && (
          <div className="shrink-0 rounded-xl border border-caution/50 bg-caution-container px-3 py-2 flex items-start gap-2 text-xs text-ink-primary">
            <AlertTriangle className="h-4 w-4 text-caution shrink-0 mt-0.5" />
            <div className="min-w-0">
              {health.ok && !health.configured
                ? 'Gemini is ready to use once the server key is configured in Settings > Secrets.'
                : health.error || 'AI backend is currently unreachable.'}
            </div>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-start sm:justify-center text-center gap-3.5 py-4 sm:py-6">
            <div className="h-12 w-12 sm:h-14 sm:w-14 rounded-2xl bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
              <Bot className="h-6 w-6 sm:h-7 sm:w-7" />
            </div>
            <div className="flex flex-col gap-1 max-w-md px-1">
              <h2 className="font-display text-lg sm:text-xl font-bold text-ink-primary">
                Inspect, trace, and edit with REA AI
              </h2>
              <p className="text-xs sm:text-sm text-ink-secondary">
                Powered by Gemini 3.5 Flash-Lite with live access to your imported APKs, Smali/XML working copies, call graph, ELF, SQLite, and security tools.
              </p>
            </div>

            {projects.length === 0 && (
              <button
                type="button"
                onClick={() => navigate({ name: 'import' })}
                className="inline-flex items-center gap-2 rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90 transition-opacity shrink-0"
              >
                <Upload className="h-4 w-4" />
                Import an APK to inspect
              </button>
            )}

            <div className="grid grid-cols-2 gap-2 w-full max-w-lg pt-1">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => void sendMessage(item.prompt)}
                  className="text-left rounded-xl border border-outline-variant bg-surface-low hover:border-primary/50 hover:bg-surface-container px-3 py-2.5 transition-colors"
                >
                  <div className="text-xs font-semibold text-ink-primary leading-tight">
                    {item.label}
                  </div>
                  <div className="text-[10.5px] sm:text-[11px] text-ink-secondary line-clamp-2 mt-1 leading-snug">
                    {item.prompt}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col gap-2 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              {msg.role === 'user' ? (
                <div className="max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-br-sm bg-primary-container text-on-primary-container px-3.5 py-2.5 text-sm whitespace-pre-wrap break-words">
                  {msg.attachedLabel && (
                    <div className="mb-1.5 inline-flex items-center gap-1 rounded-md bg-surface/60 px-2 py-0.5 font-mono-code text-[10px]">
                      <Paperclip className="h-3 w-3" /> {msg.attachedLabel}
                    </div>
                  )}
                  <div>{msg.text}</div>
                </div>
              ) : msg.role === 'error' ? (
                <div className="w-full rounded-2xl border border-error/50 bg-error-container px-3.5 py-2.5 text-xs text-on-error-container flex items-start gap-2">
                  <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span className="break-words">{msg.text}</span>
                </div>
              ) : (
                <div className="w-full flex flex-col gap-2">
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      {msg.toolCalls.map((trace) => (
                        <ToolCallCard
                          key={trace.id}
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
                    <details className="rounded-xl border border-outline-variant/60 bg-surface-low/60 px-3 py-1.5 text-xs">
                      <summary className="cursor-pointer text-[11px] font-medium text-ink-secondary">
                        Reasoning ({msg.thoughts.length})
                      </summary>
                      <div className="mt-1.5 text-[11px] text-ink-secondary whitespace-pre-wrap flex flex-col gap-1">
                        {msg.thoughts.map((t, i) => (
                          <div key={i}>{t}</div>
                        ))}
                      </div>
                    </details>
                  )}

                  {msg.text ? (
                    <div className="rounded-2xl rounded-tl-sm border border-outline-variant bg-surface-low px-4 py-3">
                      <SafeMarkdownView content={msg.text} />
                    </div>
                  ) : isRunning && msg === messages[messages.length - 1] ? (
                    <div className="inline-flex items-center gap-2 text-xs text-ink-secondary px-2 py-1">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      {msg.toolCalls?.some((t) => t.status === 'pending_approval')
                        ? 'Waiting for your edit approval…'
                        : 'Thinking & calling REA tools…'}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ))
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
      <div className="shrink-0 border-t border-outline-variant bg-surface-low px-3 py-2.5">
        <div className="max-w-[900px] mx-auto flex flex-col gap-2">
          {attachedFile && (
            <div className="inline-flex items-center gap-1.5 self-start rounded-lg border border-primary/40 bg-primary-container px-2.5 py-1 text-[11px] text-on-primary-container">
              <Paperclip className="h-3 w-3" />
              <span className="font-mono-code truncate max-w-[200px]">{attachedFile.label}</span>
              <button
                type="button"
                onClick={() => setAttachedFile(null)}
                aria-label="Remove attached file"
                className="hover:opacity-75"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2">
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
              className="h-10 w-10 rounded-xl border border-outline-variant bg-surface flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-surface-container shrink-0"
            >
              <Paperclip className="h-4.5 w-4.5" />
            </button>

            <textarea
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
              className="flex-1 min-w-0 min-h-[40px] max-h-32 resize-none rounded-xl border border-outline-variant bg-surface px-3 py-2 text-[13px] sm:text-sm leading-snug text-ink-primary placeholder:text-ink-secondary whitespace-nowrap overflow-hidden text-ellipsis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />

            {isRunning ? (
              <button
                type="button"
                onClick={handleStop}
                aria-label="Stop generation"
                className="h-10 w-10 rounded-xl bg-error text-on-error flex items-center justify-center shrink-0 hover:opacity-90"
              >
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void sendMessage()}
                disabled={!input.trim()}
                aria-label="Send message"
                className="h-10 w-10 rounded-xl bg-primary text-on-primary flex items-center justify-center shrink-0 hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
