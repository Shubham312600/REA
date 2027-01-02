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
import {
  DEFAULT_MAX_RESPONSE_PART_CHARS,
  buildCheckpointSummary,
  compactStepsForRateLimit,
  sanitizeReplayStepsForThoughtSignatures,
  splitLongTextIntoChunks,
} from './reaAgentMemory';
import { safeJsonStringify } from './messageActions';

export class AiApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  isRateLimit: boolean;

  constructor(
    message: string,
    options: { status: number; code?: string; retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = 'AiApiError';
    this.status = options.status;
    this.code = options.code || 'API_ERROR';
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.isRateLimit =
      options.status === 429 ||
      options.code === 'RESOURCE_EXHAUSTED' ||
      options.code === 'RATE_LIMITED' ||
      /rate or quota limit|too many ai requests|resource_exhausted/i.test(message);
  }
}

export type AiBackendUrlSource = 'stored' | 'env' | 'default_android' | 'same_origin';

export interface AiHealthStatus {
  ok: boolean;
  configured: boolean;
  model: string;
  toolCount: number;
  errorCode?: 'BACKEND_NOT_CONNECTED' | 'NETWORK_ERROR' | 'REQUEST_TIMEOUT' | 'HTTP_ERROR';
  endpoint?: string;
  backendSource?: AiBackendUrlSource;
  usingDefaultAndroidBackend?: boolean;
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
  canContinue?: boolean;
  pauseReason?: 'RATE_LIMITED' | 'ROUND_LIMIT' | 'RESPONSE_LIMIT' | 'INTERRUPTED' | 'ERROR';
  errorBanner?: string;
  retryAfterSeconds?: number;
  pausedAtEpochMs?: number;
  remainingChunks?: string[];
  remainingResponseChunks?: string[];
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
  retryAfterSeconds?: number;
  message?: string;
}

export const AI_BACKEND_URL_STORAGE_KEY = 'apkinspector.ai_backend_url.v1';

/**
 * Default public HTTPS backend URL used only on standalone Capacitor Android origins
 * (`https://localhost` / `capacitor://localhost`) when neither a saved override nor
 * build-time `VITE_AI_API_BASE_URL` is provided. Never overrides web same-origin calls.
 */
export const DEFAULT_ANDROID_BACKEND_URL = 'https://apk-inspector-rea-backend-sri3.onrender.com';

export function isCapacitorNativeOrigin(originOverride?: string, isDevOverride?: boolean): boolean {
  const origin =
    originOverride ?? (typeof window !== 'undefined' ? window.location.origin : '');
  if (!origin) return false;
  const meta = import.meta as unknown as { env?: { DEV?: boolean } };
  const isDev = isDevOverride ?? Boolean(meta.env?.DEV);
  return (
    origin === 'https://localhost' ||
    (origin === 'http://localhost' && !isDev) ||
    origin === 'capacitor://localhost'
  );
}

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

export function getEffectiveAiBackendUrlInfo(overrides?: {
  storedUrl?: string | null;
  envUrl?: string | null;
  origin?: string;
  isDev?: boolean;
}): { url: string | null; source: AiBackendUrlSource } {
  const stored =
    overrides && 'storedUrl' in overrides
      ? normalizeAiApiBaseUrl(overrides.storedUrl)
      : getStoredAiBackendUrl();
  if (stored) return { url: stored, source: 'stored' };

  const envUrl =
    overrides && 'envUrl' in overrides
      ? normalizeAiApiBaseUrl(overrides.envUrl)
      : normalizeAiApiBaseUrl(getConfiguredAiApiBaseUrl());
  if (envUrl) return { url: envUrl, source: 'env' };

  if (isCapacitorNativeOrigin(overrides?.origin, overrides?.isDev)) {
    return { url: DEFAULT_ANDROID_BACKEND_URL, source: 'default_android' };
  }
  return { url: null, source: 'same_origin' };
}

export function getEffectiveAiBackendUrl(): string | null {
  return getEffectiveAiBackendUrlInfo().url;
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

export const DEFAULT_AI_HEALTH_TIMEOUT_MS = 15_000;
export const DEFAULT_AI_STEP_TIMEOUT_MS = 65_000;
export const DEFAULT_MULTI_AGENT_REQUEST_TIMEOUT_MS = 45_000;

export function createFetchTimeoutSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    controller.abort(
      new Error(`Request timed out after ${secs}s waiting for the AI backend server.`),
    );
  }, Math.max(100, timeoutMs));

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

export async function checkReaAiHealth(
  timeoutMs: number = DEFAULT_AI_HEALTH_TIMEOUT_MS,
): Promise<AiHealthStatus> {
  const backendInfo = getEffectiveAiBackendUrlInfo();
  const usingDefaultAndroidBackend = backendInfo.source === 'default_android';
  const endpoint = resolveAiApiUrl('/api/ai/health', backendInfo.url ?? undefined);
  const defaultHint = usingDefaultAndroidBackend
    ? ' Using the built-in default Android backend URL — verify it is running and allows this origin in REA_ALLOWED_ORIGINS, or set a custom Server URL.'
    : '';
  const abortLink = createFetchTimeoutSignal(timeoutMs);
  try {
    const res = await fetch(endpoint, { cache: 'no-store', signal: abortLink.signal });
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
        backendSource: backendInfo.source,
        usingDefaultAndroidBackend,
        errorCode: parsed.isHtmlFallback ? 'BACKEND_NOT_CONNECTED' : 'HTTP_ERROR',
        error: `${parsed.error || `AI server returned HTTP ${res.status}.`}${defaultHint}`,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        configured: false,
        model: REA_AI_MODEL,
        toolCount: 0,
        endpoint,
        backendSource: backendInfo.source,
        usingDefaultAndroidBackend,
        errorCode: 'HTTP_ERROR',
        error: redactPotentialSecrets(
          `${parsed.data.message || `AI server returned HTTP ${res.status}.`}${defaultHint}`,
        ),
      };
    }

    const json = parsed.data;
    return {
      ok: Boolean(json.ok),
      configured: Boolean(json.configured),
      model: json.model || REA_AI_MODEL,
      toolCount: typeof json.toolCount === 'number' ? json.toolCount : 0,
      endpoint,
      backendSource: backendInfo.source,
      usingDefaultAndroidBackend,
    };
  } catch (err) {
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    const timedOut = abortLink.didTimeout();
    return {
      ok: false,
      configured: false,
      model: REA_AI_MODEL,
      toolCount: 0,
      endpoint,
      backendSource: backendInfo.source,
      usingDefaultAndroidBackend,
      errorCode: timedOut ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      error: redactPotentialSecrets(
        timedOut
          ? `AI backend (${endpoint}) did not respond within ${secs}s. If hosted on Render Free tier, wake/restart the service in Render Dashboard or set a working Server URL.${defaultHint}`
          : err instanceof Error
            ? `${err.message} (If using Render Free tier, wait 30–60s for the server to wake up, or check REA_ALLOWED_ORIGINS for CORS.)${defaultHint}`
            : `AI backend server is unreachable.${defaultHint}`,
      ),
    };
  } finally {
    abortLink.cleanup();
  }
}

export function extractThoughtTexts(steps: RawInteractionStep[]): string[] {
  const thoughts: string[] = [];
  for (const step of steps) {
    if (step && typeof step === 'object' && step.type === 'thought' && Array.isArray(step.summary)) {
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
  existingThoughts?: string[];
  existingToolCalls?: AiToolCallTrace[];
  resumeMode?: boolean;
  maxRounds?: number;
  remainingChunksCount?: number;
  thinkingLevel: ReaAiThinkingLevel;
  activeProjectContext: string;
  requireEditApproval: boolean;
  toolContext: ReaToolExecutionContext;
  signal: AbortSignal;
  onProgress: (update: {
    thoughts: string[];
    toolCalls: AiToolCallTrace[];
    text?: string;
    partialSteps?: unknown[];
    roundComplete?: boolean;
  }) => void;
  onRequestApproval: (pending: PendingEditApproval) => void;
}

export interface RunAgentTurnResult {
  finalText: string;
  thoughts: string[];
  toolCalls: AiToolCallTrace[];
  nextSteps: unknown[];
  aborted?: boolean;
  rateLimited?: boolean;
  canContinue?: boolean;
  pauseReason?: 'RATE_LIMITED' | 'ROUND_LIMIT' | 'RESPONSE_LIMIT' | 'INTERRUPTED' | 'ERROR';
  errorBanner?: string;
  retryAfterSeconds?: number;
  remainingResponseChunks?: string[];
  deferredRoute?: ReaToolExecutionResult['deferredRoute'];
}

export const DEFAULT_AGENT_BATCH_ROUNDS = Math.min(MAX_AGENT_TOOL_ROUNDS, 6);

async function callServerStep(
  input: unknown[],
  thinkingLevel: ReaAiThinkingLevel,
  activeProjectContext: string,
  signal: AbortSignal,
  timeoutMs: number = DEFAULT_AI_STEP_TIMEOUT_MS,
): Promise<ApiStepResponse> {
  const endpoint = resolveAiApiUrl('/api/ai/step');
  const compactedInput = compactStepsForRateLimit(input);
  const abortLink = createFetchTimeoutSignal(timeoutMs, signal);
  let res: Response;
  let rawText: string;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abortLink.signal,
      body: JSON.stringify({
        input: compactedInput,
        thinkingLevel,
        activeProjectContext,
      }),
    });
    rawText = await res.text();
  } catch (err) {
    if (abortLink.didTimeout()) {
      const secs = Math.max(1, Math.round(timeoutMs / 1000));
      throw new AiApiError(
        `AI backend (${endpoint}) did not respond within ${secs}s. Wake or restart your Render server, or check Server URL.`,
        { status: 504, code: 'TIMEOUT' },
      );
    }
    throw err;
  } finally {
    abortLink.cleanup();
  }

  const parsed = parseAiJsonResponse<ApiStepResponse>(
    rawText,
    res.headers.get('content-type'),
    endpoint,
  );

  if (!parsed.ok || !parsed.data) {
    throw new AiApiError(
      redactPotentialSecrets(parsed.error || `AI request failed with HTTP ${res.status}.`),
      { status: res.status },
    );
  }

  const payload = parsed.data;
  if (!res.ok || !payload.ok) {
    const headerRetry = Number(res.headers.get('retry-after'));
    const retryAfterSeconds =
      typeof payload.retryAfterSeconds === 'number' && payload.retryAfterSeconds > 0
        ? Math.ceil(payload.retryAfterSeconds)
        : Number.isFinite(headerRetry) && headerRetry > 0
          ? Math.ceil(headerRetry)
          : undefined;
    const msg = payload.message || `AI request failed with HTTP ${res.status}.`;
    throw new AiApiError(redactPotentialSecrets(msg), {
      status: res.status,
      code: payload.code,
      retryAfterSeconds,
    });
  }
  return payload;
}

export async function runReaAgentTurn(params: RunAgentTurnParams): Promise<RunAgentTurnResult> {
  const maxRounds = Math.max(
    1,
    Math.min(MAX_AGENT_TOOL_ROUNDS, params.maxRounds ?? DEFAULT_AGENT_BATCH_ROUNDS),
  );

  const lastPriorStep =
    params.priorSteps.length > 0
      ? (params.priorSteps[params.priorSteps.length - 1] as { type?: string } | null)
      : null;

  const workingSteps: unknown[] = [...params.priorSteps];
  if (params.resumeMode) {
    // If the checkpoint ended right after tool results, Gemini can continue cleanly;
    // otherwise nudge it to resume without repeating prior work.
    if (lastPriorStep?.type !== 'function_result' && lastPriorStep?.type !== 'user_input') {
      workingSteps.push({
        type: 'user_input',
        content: [
          {
            type: 'text',
            text:
              params.userText.trim() ||
              (lastPriorStep?.type === 'model_output'
                ? 'Continue your previous response right where you paused. Do not repeat text already written or re-run completed tool calls.'
                : 'Continue right where you paused. Do not repeat already-completed tool calls or working-copy edits.'),
          },
        ],
      });
    }
  } else {
    const composedPrompt = params.attachedContext
      ? `${params.userText}\n\n[Attached File: ${params.attachedContext.label}]\n\`\`\`\n${params.attachedContext.content.slice(0, 18000)}\n\`\`\``
      : params.userText;
    workingSteps.push({
      type: 'user_input',
      content: [{ type: 'text', text: composedPrompt }],
    });
  }

  const allThoughts: string[] = [...(params.existingThoughts ?? [])];
  const allToolCalls: AiToolCallTrace[] = [...(params.existingToolCalls ?? [])];
  let finalText = '';
  let completedNormally = false;
  let deferredRoute: ReaToolExecutionResult['deferredRoute'];
  const activeProjectIdRef = params.toolContext.activeProjectIdRef ?? {
    current: params.toolContext.selectedProjectId,
  };

  for (let round = 0; round < maxRounds; round += 1) {
    if (params.signal.aborted) {
      const hasProgress = allToolCalls.length > 0 || allThoughts.length > 0 || Boolean(finalText);
      return {
        finalText,
        thoughts: allThoughts,
        toolCalls: allToolCalls,
        nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
        aborted: true,
        canContinue: hasProgress,
        pauseReason: hasProgress ? 'INTERRUPTED' : undefined,
      };
    }

    let response: ApiStepResponse;
    try {
      response = await callServerStep(
        workingSteps,
        params.thinkingLevel,
        params.activeProjectContext,
        params.signal,
      );
    } catch (err) {
      if (params.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        const hasProgress = allToolCalls.length > 0 || allThoughts.length > 0 || Boolean(finalText);
        return {
          finalText:
            finalText ||
            (allToolCalls.length > 0
              ? 'Stopped by user. Completed tool calls and edits above were kept.'
              : 'Request cancelled.'),
          thoughts: allThoughts,
          toolCalls: allToolCalls,
          nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
          aborted: true,
          canContinue: hasProgress,
          pauseReason: hasProgress ? 'INTERRUPTED' : undefined,
          deferredRoute,
        };
      }
      if (err instanceof AiApiError && err.isRateLimit) {
        const retryAfterSeconds = err.retryAfterSeconds ?? 30;
        const checkpointText = buildCheckpointSummary({
          toolCalls: allToolCalls,
          partialText: finalText,
          reason: 'RATE_LIMITED',
          retryAfterSeconds,
          remainingChunks: params.remainingChunksCount,
        });
        return {
          finalText: checkpointText,
          thoughts: allThoughts,
          toolCalls: allToolCalls,
          nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
          rateLimited: true,
          canContinue: true,
          pauseReason: 'RATE_LIMITED',
          retryAfterSeconds,
          deferredRoute,
        };
      }
      const errMsg = redactPotentialSecrets(
        err instanceof Error ? err.message : 'Unable to reach Gemini AI service.',
      );
      return {
        finalText:
          finalText ||
          (allToolCalls.length > 0
            ? `Paused after an error — all **${allToolCalls.length}** completed tool call${allToolCalls.length === 1 ? '' : 's'} and saved edits above were kept.`
            : ''),
        thoughts: allThoughts,
        toolCalls: allToolCalls,
        nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
        errorBanner: errMsg,
        canContinue: true,
        pauseReason: 'ERROR',
        deferredRoute,
      };
    }

    const emitProgress = (text?: string, extra?: { partialSteps?: unknown[]; roundComplete?: boolean }) => {
      try {
        params.onProgress({
          thoughts: [...allThoughts],
          toolCalls: allToolCalls.map((tc) => ({ ...tc })),
          ...(text !== undefined ? { text } : {}),
          ...(extra?.partialSteps ? { partialSteps: extra.partialSteps } : {}),
          ...(extra?.roundComplete ? { roundComplete: true } : {}),
        });
      } catch {
        // Never allow a UI progress callback failure to abort an active agent turn
      }
    };

    const stepList = Array.isArray(response.steps)
      ? response.steps.filter((s): s is RawInteractionStep => Boolean(s && typeof s === 'object'))
      : [];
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
      finalText =
        typeof response.output_text === 'string' && response.output_text.trim().length > 0
          ? response.output_text.trim()
          : finalText;

      const isIncompleteResponse =
        typeof response.status === 'string' && /incomplete|truncated|max_tokens/i.test(response.status);
      if (isIncompleteResponse) {
        return {
          finalText: finalText || 'Response paused partway through before finishing.',
          thoughts: allThoughts,
          toolCalls: allToolCalls,
          nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
          canContinue: true,
          pauseReason: 'RESPONSE_LIMIT',
          deferredRoute,
        };
      }

      const responseParts = splitLongTextIntoChunks(finalText, DEFAULT_MAX_RESPONSE_PART_CHARS);
      if (responseParts.length > 1) {
        const firstPart = responseParts[0] ?? finalText;
        const restParts = responseParts.slice(1);
        emitProgress(firstPart);
        return {
          finalText: firstPart,
          thoughts: allThoughts,
          toolCalls: allToolCalls,
          nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
          canContinue: true,
          pauseReason: 'RESPONSE_LIMIT',
          remainingResponseChunks: restParts,
          deferredRoute,
        };
      }

      completedNormally = true;
      emitProgress(finalText);
      break;
    }

    const resultSteps: unknown[] = [];

    for (const call of functionCalls) {
      if (params.signal.aborted) {
        return {
          finalText,
          thoughts: allThoughts,
          toolCalls: allToolCalls,
          nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
          aborted: true,
        };
      }

      const callArgs =
        call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments)
          ? call.arguments
          : {};
      const trace: AiToolCallTrace = {
        id: call.id,
        name: call.name,
        arguments: callArgs,
        status: 'running',
      };
      allToolCalls.push(trace);
      emitProgress();

      if (params.requireEditApproval && isEditToolName(call.name)) {
        trace.status = 'pending_approval';
        emitProgress();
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
          emitProgress();
          if (params.signal.aborted) {
            return {
              finalText: finalText || 'Stopped by user. Pending working-copy edit was not applied.',
              thoughts: allThoughts,
              toolCalls: allToolCalls,
              nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
              aborted: true,
              deferredRoute,
            };
          }
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: safeJsonStringify({ ok: false, deniedByUser: true, message: 'User declined this working-copy edit.' }),
          });
          continue;
        }
        trace.status = 'running';
        emitProgress();
      }

      const started = performance.now();
      const execResult = await executeReaTool(
        {
          ...params.toolContext,
          activeProjectIdRef,
          signal: params.signal,
          caller: 'chat_ai',
          onToolProgress: (statusText) => {
            trace.summary = statusText;
            emitProgress();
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
      emitProgress();

      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: safeJsonStringify(
          { ok: execResult.ok, summary: execResult.summary, data: execResult.data },
          undefined,
          60_000,
        ),
      });
    }

    workingSteps.push(...resultSteps);
    // Persist sanitized partial steps immediately after each completed tool round so a mid-reply
    // crash or WebView reload during the next network request still resumes cleanly.
    emitProgress(undefined, {
      partialSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
      roundComplete: true,
    });
  }

  if (!completedNormally && allToolCalls.length > 0) {
    return {
      finalText: buildCheckpointSummary({
        toolCalls: allToolCalls,
        partialText: finalText,
        reason: 'ROUND_LIMIT',
        remainingChunks: params.remainingChunksCount,
      }),
      thoughts: allThoughts,
      toolCalls: allToolCalls,
      nextSteps: sanitizeReplayStepsForThoughtSignatures(workingSteps),
      canContinue: true,
      pauseReason: 'ROUND_LIMIT',
      deferredRoute,
    };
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
