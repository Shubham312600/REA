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

function getConfiguredAiApiBaseUrl(): string | undefined {
  const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
  return meta.env?.VITE_AI_API_BASE_URL;
}

export function resolveAiApiUrl(path: string, rawBase?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const candidate = (rawBase ?? getConfiguredAiApiBaseUrl() ?? '').trim();
  if (!candidate) return normalizedPath;
  try {
    const parsed = new URL(candidate);
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      return normalizedPath;
    }
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${basePath}${normalizedPath}`;
  } catch {
    return normalizedPath;
  }
}

export async function checkReaAiHealth(): Promise<AiHealthStatus> {
  try {
    const res = await fetch(resolveAiApiUrl('/api/ai/health'), { cache: 'no-store' });
    if (!res.ok) {
      return {
        ok: false,
        configured: false,
        model: REA_AI_MODEL,
        toolCount: 0,
        error: `AI server returned HTTP ${res.status}.`,
      };
    }
    const json = (await res.json()) as AiHealthStatus;
    return {
      ok: Boolean(json.ok),
      configured: Boolean(json.configured),
      model: json.model || REA_AI_MODEL,
      toolCount: typeof json.toolCount === 'number' ? json.toolCount : 0,
    };
  } catch (err) {
    return {
      ok: false,
      configured: false,
      model: REA_AI_MODEL,
      toolCount: 0,
      error: redactPotentialSecrets(err instanceof Error ? err.message : 'Server unreachable.'),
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
  const res = await fetch(resolveAiApiUrl('/api/ai/step'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      input,
      thinkingLevel,
      activeProjectContext,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as ApiStepResponse;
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
