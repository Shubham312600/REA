import {
  MAX_AGENT_TOOL_ROUNDS,
  REA_AI_MODEL,
  isEditToolName,
  redactPotentialSecrets,
  type ReaAiThinkingLevel,
} from './reaAgentTools';
import {
  executeReaTool,
  type ReaToolExecutionContext,
  type ReaToolExecutionResult,
} from './reaToolExecutor';

export interface AiHealthStatus {
  ok: boolean;
  configured: boolean;
  model: string;
  toolCount: number;
  errorCode?: 'BACKEND_NOT_CONNECTED' | 'NETWORK_ERROR' | 'HTTP_ERROR';
  endpoint?: string;
  error?: string;
}

export interface AiToolCallTrace {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'pending_approval' | 'done' | 'error' | 'denied';
  durationMs?: number;
  summary?: string;
  result?: unknown;
  mutated?: ReaToolExecutionResult['mutated'];
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  attachedLabel?: string;
  thoughts?: string[];
  toolCalls?: AiToolCallTrace[];
  timestampEpochMs: number;
}

export interface PendingEditApproval {
  callId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  resolve: (approved: boolean) => void;
}

interface RawInteractionStep {
  type: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  summary?: Array<{ type?: string; text?: string }>;
  content?: Array<{ type?: string; text?: string }>;
  [key: string]: unknown;
}

interface ApiStepResponse {
  ok: boolean;
  id?: string;
  status?: string;
  model?: string;
  steps?: RawInteractionStep[];
  output_text?: string;
  code?: string;
  message?: string;
}

export const AI_BACKEND_URL_STORAGE_KEY = 'apkinspector.ai_backend_url.v1';

function getConfiguredAiApiBaseUrl(): string | undefined {
  const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
  return meta.env?.VITE_AI_API_BASE_URL;
}

export function normalizeAiApiBaseUrl(raw?: string | null): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      return null;
    }
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${basePath}`;
  } catch {
    return null;
  }
}

export function getStoredAiBackendUrl(storage?: Pick<Storage, 'getItem'>): string | null {
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!target) return null;
    return normalizeAiApiBaseUrl(target.getItem(AI_BACKEND_URL_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function setStoredAiBackendUrl(
  rawUrl: string | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'>,
): string | null {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const normalized = normalizeAiApiBaseUrl(rawUrl);
  if (rawUrl && rawUrl.trim().length > 0 && !normalized) {
    throw new Error(
      'Enter a valid HTTPS server URL (e.g. https://your-service.onrender.com). HTTP is allowed only for localhost.',
    );
  }
  if (!target) return normalized;
  try {
    if (!normalized) {
      target.removeItem(AI_BACKEND_URL_STORAGE_KEY);
    } else {
      target.setItem(AI_BACKEND_URL_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write errors in restricted webviews
  }
  return normalized;
}

export function getEffectiveAiBackendUrl(): string | null {
  return getStoredAiBackendUrl() ?? normalizeAiApiBaseUrl(getConfiguredAiApiBaseUrl());
}

export function resolveAiApiUrl(path: string, rawBase?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base =
    rawBase !== undefined
      ? normalizeAiApiBaseUrl(rawBase)
      : getEffectiveAiBackendUrl();
  if (!base) return normalizedPath;
  return `${base}${normalizedPath}`;
}

export interface ParsedAiResponse<T> {
  ok: boolean;
  data?: T;
  isHtmlFallback?: boolean;
  error?: string;
}

export function parseAiJsonResponse<T>(
  rawText: string,
  contentType: string | null,
  endpoint: string,
): ParsedAiResponse<T> {
  const trimmed = rawText.trim();
  const looksLikeHtml =
    Boolean(contentType && /text\/html|application\/xhtml\+xml/i.test(contentType)) ||
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed) ||
    trimmed.startsWith('<');

  if (looksLikeHtml) {
    return {
      ok: false,
      isHtmlFallback: true,
      error: `No AI backend API found at ${endpoint}. Connect your Render HTTPS backend URL (or set VITE_AI_API_BASE_URL when building the APK).`,
    };
  }

  if (!trimmed) {
    return {
      ok: false,
      error: `AI backend returned an empty response from ${endpoint}.`,
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T;
    if (typeof parsed !== 'object' || parsed === null) {
      return {
        ok: false,
        error: `AI backend returned an unexpected response from ${endpoint}.`,
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      error: `AI backend returned invalid JSON from ${endpoint}. Check your Render server URL and logs.`,
    };
  }
}

export async function checkReaAiHealth(): Promise<AiHealthStatus> {
  const endpoint = resolveAiApiUrl('/api/ai/health');
  try {
    const res = await fetch(endpoint, { cache: 'no-store' });
    const rawText = await res.text();
    const parsed = parseAiJsonResponse<AiHealthStatus & { message?: string }>(
      rawText,
      res.headers.get('content-type'),
      endpoint,
    );

    if (!parsed.ok || !parsed.data) {
      return {
        ok: false,
        configured: false,
        model: REA_AI_MODEL,
        toolCount: 0,
        endpoint,
        errorCode: parsed.isHtmlFallback ? 'BACKEND_NOT_CONNECTED' : 'HTTP_ERROR',
        error: parsed.error || `AI server returned HTTP ${res.status}.`,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        configured: false,
        model: REA_AI_MODEL,
        toolCount: 0,
        endpoint,
        errorCode: 'HTTP_ERROR',
        error: redactPotentialSecrets(parsed.data.message || `AI server returned HTTP ${res.status}.`),
      };
    }

    const json = parsed.data;
    return {
      ok: Boolean(json.ok),
      configured: Boolean(json.configured),
      model: json.model || REA_AI_MODEL,
      toolCount: typeof json.toolCount === 'number' ? json.toolCount : 0,
      endpoint,
    };
  } catch (err) {
    return {
      ok: false,
      configured: false,
      model: REA_AI_MODEL,
      toolCount: 0,
      endpoint,
      errorCode: 'NETWORK_ERROR',
      error: redactPotentialSecrets(
        err instanceof Error
          ? `${err.message} (If using Render Free tier, wait 30–60s for the server to wake up.)`
          : 'AI backend server is unreachable.',
      ),
    };
  }
}

export function extractThoughtTexts(steps: RawInteractionStep[]): string[] {
  const thoughts: string[] = [];
  for (const step of steps) {
    if (step.type === 'thought' && Array.isArray(step.summary)) {
      const text = step.summary
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text ?? '')
        .join('')
        .trim();
      if (text) thoughts.push(text);
    }
  }
  return thoughts;
}

export interface RunAgentTurnParams {
  userText: string;
  attachedContext?: { label: string; content: string } | null;
  priorSteps: unknown[];
  thinkingLevel: ReaAiThinkingLevel;
  activeProjectContext: string;
  requireEditApproval: boolean;
  toolContext: ReaToolExecutionContext;
  signal: AbortSignal;
  onProgress: (update: {
    thoughts: string[];
    toolCalls: AiToolCallTrace[];
    text?: string;
  }) => void;
  onRequestApproval: (pending: PendingEditApproval) => void;
}

export interface RunAgentTurnResult {
  finalText: string;
  thoughts: string[];
  toolCalls: AiToolCallTrace[];
  nextSteps: unknown[];
  aborted?: boolean;
  deferredRoute?: ReaToolExecutionResult['deferredRoute'];
}

async function callServerStep(
  input: unknown[],
  thinkingLevel: ReaAiThinkingLevel,
  activeProjectContext: string,
  signal: AbortSignal,
): Promise<ApiStepResponse> {
  const endpoint = resolveAiApiUrl('/api/ai/step');
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      input,
      thinkingLevel,
      activeProjectContext,
    }),
  });

  const rawText = await res.text();
  const parsed = parseAiJsonResponse<ApiStepResponse>(
    rawText,
    res.headers.get('content-type'),
    endpoint,
  );

  if (!parsed.ok || !parsed.data) {
    throw new Error(redactPotentialSecrets(parsed.error || `AI request failed with HTTP ${res.status}.`));
  }

  const payload = parsed.data;
  if (!res.ok || !payload.ok) {
    const msg = payload.message || `AI request failed with HTTP ${res.status}.`;
    throw new Error(redactPotentialSecrets(msg));
  }
  return payload;
}

export async function runReaAgentTurn(params: RunAgentTurnParams): Promise<RunAgentTurnResult> {
  const composedPrompt = params.attachedContext
    ? `${params.userText}\n\n[Attached File: ${params.attachedContext.label}]\n\`\`\`\n${params.attachedContext.content.slice(0, 18000)}\n\`\`\``
    : params.userText;

  const workingSteps: unknown[] = [
    ...params.priorSteps,
    {
      type: 'user_input',
      content: [{ type: 'text', text: composedPrompt }],
    },
  ];

  const allThoughts: string[] = [];
  const allToolCalls: AiToolCallTrace[] = [];
  let finalText = '';
  let deferredRoute: ReaToolExecutionResult['deferredRoute'];
  const activeProjectIdRef = params.toolContext.activeProjectIdRef ?? {
    current: params.toolContext.selectedProjectId,
  };

  for (let round = 0; round < MAX_AGENT_TOOL_ROUNDS; round += 1) {
    if (params.signal.aborted) {
      return { finalText, thoughts: allThoughts, toolCalls: allToolCalls, nextSteps: workingSteps, aborted: true };
    }

    const response = await callServerStep(
      workingSteps,
      params.thinkingLevel,
      params.activeProjectContext,
      params.signal,
    );

    const stepList = Array.isArray(response.steps) ? response.steps : [];
    workingSteps.push(...stepList);

    const newThoughts = extractThoughtTexts(stepList);
    if (newThoughts.length > 0) {
      allThoughts.push(...newThoughts);
    }

    const functionCalls = stepList.filter(
      (s): s is RawInteractionStep & { type: 'function_call'; id: string; name: string } =>
        s.type === 'function_call' && typeof s.id === 'string' && typeof s.name === 'string',
    );

    if (functionCalls.length === 0) {
      finalText = response.output_text?.trim() || finalText;
      params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls], text: finalText });
      break;
    }

    const resultSteps: unknown[] = [];

    for (const call of functionCalls) {
      if (params.signal.aborted) {
        return { finalText, thoughts: allThoughts, toolCalls: allToolCalls, nextSteps: workingSteps, aborted: true };
      }

      const callArgs = (call.arguments && typeof call.arguments === 'object') ? call.arguments : {};
      const trace: AiToolCallTrace = {
        id: call.id,
        name: call.name,
        arguments: callArgs,
        status: 'running',
      };
      allToolCalls.push(trace);
      params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls] });

      if (params.requireEditApproval && isEditToolName(call.name)) {
        trace.status = 'pending_approval';
        params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls] });
        const approved = await new Promise<boolean>((resolve) => {
          const onAbort = () => resolve(false);
          params.signal.addEventListener('abort', onAbort, { once: true });
          params.onRequestApproval({
            callId: call.id,
            toolName: call.name,
            arguments: callArgs,
            resolve: (ok) => {
              params.signal.removeEventListener('abort', onAbort);
              resolve(ok);
            },
          });
        });

        if (!approved) {
          trace.status = 'denied';
          trace.summary = params.signal.aborted ? 'Cancelled by user.' : 'Edit skipped by user.';
          params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls] });
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({ ok: false, deniedByUser: true, message: 'User declined this working-copy edit.' }),
          });
          continue;
        }
        trace.status = 'running';
        params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls] });
      }

      const started = performance.now();
      const execResult = await executeReaTool(
        {
          ...params.toolContext,
          activeProjectIdRef,
          signal: params.signal,
          onToolProgress: (statusText) => {
            trace.summary = statusText;
            params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls] });
          },
        },
        call.name,
        callArgs,
      );
      if (execResult.deferredRoute) {
        deferredRoute = execResult.deferredRoute;
      }
      trace.durationMs = Math.round(performance.now() - started);
      trace.status = execResult.ok ? 'done' : 'error';
      trace.summary = execResult.summary;
      trace.result = execResult.data;
      trace.mutated = execResult.mutated;
      params.onProgress({ thoughts: [...allThoughts], toolCalls: [...allToolCalls] });

      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: JSON.stringify({ ok: execResult.ok, summary: execResult.summary, data: execResult.data }),
      });
    }

    workingSteps.push(...resultSteps);
  }

  return {
    finalText:
      finalText ||
      'Completed tool calls. Ask a follow-up question if you want deeper inspection or working-copy edits.',
    thoughts: allThoughts,
    toolCalls: allToolCalls,
    nextSteps: workingSteps,
    deferredRoute,
  };
}
