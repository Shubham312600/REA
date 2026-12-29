import { GoogleGenAI } from '@google/genai';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_MODEL,
  redactPotentialSecrets,
  type ReaAiThinkingLevel,
} from '../../src/features/ai/reaAgentTools.ts';
import { sanitizeReplayStepsForThoughtSignatures } from '../../src/features/ai/reaAgentMemory.ts';
import {
  CORE_AGENT_IDS,
  SPECIALIST_ROLE_IDS,
  getAgentDefinition,
  getSpecialistRoleProfile,
  isToolAllowedForAgent,
  isToolAllowedForSpecialistRole,
  type AgentId,
  type SpecialistRoleId,
} from '../../src/features/ai/multiAgent/index.ts';

export type CredentialSource = 'role_key' | 'parent_role_key' | 'shared_fallback' | 'missing';

export interface AgentCredentialStatus {
  agentId: AgentId;
  displayName: string;
  available: boolean;
  source: CredentialSource;
  envVarChecked: string;
  sharedQuotaDisclosure: string | null;
}

export interface SpecialistCredentialStatus {
  roleId: SpecialistRoleId;
  parentAgentId: AgentId;
  displayName: string;
  available: boolean;
  source: CredentialSource;
  envVarChecked: string;
  fallbackEnvVarChecked: string;
  sharedQuotaDisclosure: string | null;
}

export interface MultiAgentCredentialSummary {
  model: string;
  fallbackModel: string | null;
  allowLegacyFallback: boolean;
  anyAvailable: boolean;
  allDedicatedKeys: boolean;
  usingSharedFallback: boolean;
  allDedicatedSpecialistKeys: boolean;
  specialistUsingFallback: boolean;
  quotaDisclosure: string;
  agents: Record<AgentId, AgentCredentialStatus>;
  specialists: Record<SpecialistRoleId, SpecialistCredentialStatus>;
}

export interface ProviderTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export function getConfiguredFallbackModel(env?: NodeJS.ProcessEnv): string | null {
  const raw = resolveEnv(env).REA_AI_FALLBACK_MODEL?.trim();
  return raw && raw.length > 0 ? raw : null;
}

export interface ClassifiedProviderError {
  status: number;
  code:
    | 'RATE_LIMITED'
    | 'PERMISSION_DENIED'
    | 'API_KEY_INVALID'
    | 'TRANSIENT_UPSTREAM'
    | 'TIMEOUT'
    | 'ABORTED'
    | 'UNAVAILABLE'
    | 'PROVIDER_ERROR';
  message: string;
  retryable: boolean;
  pauseForQuota: boolean;
  retryAfterSeconds: number | null;
}

function resolveEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return env ?? process.env;
}

function getAgentApiKeyInternal(
  agentId: AgentId,
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): { apiKey: string | null; source: CredentialSource; envVarChecked: string } {
  const sourceEnv = resolveEnv(env);
  const def = getAgentDefinition(agentId);
  const roleKey = sourceEnv[def.apiKeyEnvVar]?.trim();
  if (roleKey) {
    return { apiKey: roleKey, source: 'role_key', envVarChecked: def.apiKeyEnvVar };
  }
  if (allowLegacyFallback) {
    const legacyKey = sourceEnv.GEMINI_API_KEY?.trim();
    if (legacyKey) {
      return { apiKey: legacyKey, source: 'shared_fallback', envVarChecked: def.apiKeyEnvVar };
    }
  }
  return { apiKey: null, source: 'missing', envVarChecked: def.apiKeyEnvVar };
}

/**
 * Returns secret-free configuration status for all 5 core agents.
 * Discloses explicitly when agents share the legacy GEMINI_API_KEY fallback.
 */
export function getAgentCredentialStatus(
  agentId: AgentId,
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): AgentCredentialStatus {
  const def = getAgentDefinition(agentId);
  const resolved = getAgentApiKeyInternal(agentId, env, allowLegacyFallback);
  return {
    agentId,
    displayName: def.displayName,
    available: resolved.apiKey !== null,
    source: resolved.source,
    envVarChecked: resolved.envVarChecked,
    sharedQuotaDisclosure:
      resolved.source === 'shared_fallback'
        ? `Using shared GEMINI_API_KEY fallback; quota limits may be shared with other agents.`
        : null,
  };
}

function getSpecialistApiKeyInternal(
  roleId: SpecialistRoleId,
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): {
  apiKey: string | null;
  source: CredentialSource;
  envVarChecked: string;
  fallbackEnvVarChecked: string;
  parentAgentId: AgentId;
  displayName: string;
} {
  const sourceEnv = resolveEnv(env);
  const profile = getSpecialistRoleProfile(roleId);
  if (!profile) {
    throw new Error(`Unknown specialist role "${String(roleId)}".`);
  }
  const parentDef = getAgentDefinition(profile.parentAgentId);
  const specialistKey = sourceEnv[profile.apiKeyEnvVar]?.trim();
  if (specialistKey) {
    return {
      apiKey: specialistKey,
      source: 'role_key',
      envVarChecked: profile.apiKeyEnvVar,
      fallbackEnvVarChecked: parentDef.apiKeyEnvVar,
      parentAgentId: profile.parentAgentId,
      displayName: profile.displayName,
    };
  }
  const parentKey = sourceEnv[parentDef.apiKeyEnvVar]?.trim();
  if (parentKey) {
    return {
      apiKey: parentKey,
      source: 'parent_role_key',
      envVarChecked: profile.apiKeyEnvVar,
      fallbackEnvVarChecked: parentDef.apiKeyEnvVar,
      parentAgentId: profile.parentAgentId,
      displayName: profile.displayName,
    };
  }
  if (allowLegacyFallback) {
    const legacyKey = sourceEnv.GEMINI_API_KEY?.trim();
    if (legacyKey) {
      return {
        apiKey: legacyKey,
        source: 'shared_fallback',
        envVarChecked: profile.apiKeyEnvVar,
        fallbackEnvVarChecked: parentDef.apiKeyEnvVar,
        parentAgentId: profile.parentAgentId,
        displayName: profile.displayName,
      };
    }
  }
  return {
    apiKey: null,
    source: 'missing',
    envVarChecked: profile.apiKeyEnvVar,
    fallbackEnvVarChecked: parentDef.apiKeyEnvVar,
    parentAgentId: profile.parentAgentId,
    displayName: profile.displayName,
  };
}

/**
 * Returns secret-free configuration status for one specialist helper role.
 * Resolution order: dedicated specialist key -> parent core agent key -> GEMINI_API_KEY -> missing.
 */
export function getSpecialistCredentialStatus(
  roleId: SpecialistRoleId,
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): SpecialistCredentialStatus {
  const resolved = getSpecialistApiKeyInternal(roleId, env, allowLegacyFallback);
  const sharedQuotaDisclosure =
    resolved.source === 'parent_role_key'
      ? `Using parent ${resolved.fallbackEnvVarChecked} fallback; quota limits may be shared with parent agent.`
      : resolved.source === 'shared_fallback'
        ? `Using shared GEMINI_API_KEY fallback; quota limits may be shared with other agents.`
        : null;
  return {
    roleId,
    parentAgentId: resolved.parentAgentId,
    displayName: resolved.displayName,
    available: resolved.apiKey !== null,
    source: resolved.source,
    envVarChecked: resolved.envVarChecked,
    fallbackEnvVarChecked: resolved.fallbackEnvVarChecked,
    sharedQuotaDisclosure,
  };
}

export function getMultiAgentCredentialSummary(
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): MultiAgentCredentialSummary {
  const sourceEnv = resolveEnv(env);
  const agents = {} as Record<AgentId, AgentCredentialStatus>;
  let anyAvailable = false;
  let allDedicatedKeys = true;
  let usingSharedFallback = false;

  for (const id of CORE_AGENT_IDS) {
    const status = getAgentCredentialStatus(id, sourceEnv, allowLegacyFallback);
    agents[id] = status;
    if (status.available) anyAvailable = true;
    if (status.source !== 'role_key') allDedicatedKeys = false;
    if (status.source === 'shared_fallback') usingSharedFallback = true;
  }

  const specialists = {} as Record<SpecialistRoleId, SpecialistCredentialStatus>;
  let allDedicatedSpecialistKeys = true;
  let specialistUsingFallback = false;
  for (const roleId of SPECIALIST_ROLE_IDS) {
    const specStatus = getSpecialistCredentialStatus(roleId, sourceEnv, allowLegacyFallback);
    specialists[roleId] = specStatus;
    if (specStatus.source !== 'role_key') allDedicatedSpecialistKeys = false;
    if (specStatus.source === 'parent_role_key' || specStatus.source === 'shared_fallback') {
      specialistUsingFallback = true;
    }
  }

  return {
    model: sourceEnv.REA_AI_MODEL?.trim() || REA_AI_MODEL,
    fallbackModel: getConfiguredFallbackModel(sourceEnv),
    allowLegacyFallback,
    anyAvailable,
    allDedicatedKeys,
    usingSharedFallback,
    allDedicatedSpecialistKeys,
    specialistUsingFallback,
    quotaDisclosure:
      'Separate API keys do not guarantee separate provider quotas; quota is determined by account/billing project settings.',
    agents,
    specialists,
  };
}

export function createAgentGeminiClient(
  agentId: AgentId,
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): GoogleGenAI | null {
  const { apiKey } = getAgentApiKeyInternal(agentId, env, allowLegacyFallback);
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function createSpecialistGeminiClient(
  roleId: SpecialistRoleId,
  env?: NodeJS.ProcessEnv,
  allowLegacyFallback = true,
): GoogleGenAI | null {
  const { apiKey } = getSpecialistApiKeyInternal(roleId, env, allowLegacyFallback);
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseRetryAfterSeconds(msg: string): number | null {
  const match = msg.match(/retry(?:\s+in|\s+after)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*s/i);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) && val > 0 ? Math.ceil(val) : null;
}

export function classifyAgentProviderError(err: unknown): ClassifiedProviderError {
  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const safeMessage = redactPotentialSecrets(rawMessage).slice(0, 500);
  const name = err instanceof Error ? err.name : '';

  if (name === 'AbortError' || /aborted|cancelled/i.test(safeMessage)) {
    const isTimeout = /timeout|timed out/i.test(safeMessage);
    return {
      status: isTimeout ? 504 : 499,
      code: isTimeout ? 'TIMEOUT' : 'ABORTED',
      message: isTimeout ? 'Agent Gemini call timed out.' : 'Agent call was cancelled.',
      retryable: isTimeout,
      pauseForQuota: false,
      retryAfterSeconds: null,
    };
  }

  const numericStatus =
    typeof (err as { status?: unknown })?.status === 'number'
      ? Number((err as { status: number }).status)
      : (() => {
          const m = safeMessage.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
          return m ? Number(m[1]) : 500;
        })();

  if (numericStatus === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(safeMessage)) {
    return {
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Gemini quota/rate limit reached. Run can pause and resume automatically.',
      retryable: false,
      pauseForQuota: true,
      retryAfterSeconds: parseRetryAfterSeconds(safeMessage) ?? 60,
    };
  }
  if (numericStatus === 403 || /PERMISSION_DENIED/i.test(safeMessage)) {
    return {
      status: 403,
      code: 'PERMISSION_DENIED',
      message: 'Gemini API access denied. Check server environment API key permissions.',
      retryable: false,
      pauseForQuota: false,
      retryAfterSeconds: null,
    };
  }
  if (numericStatus === 400 && /API_KEY_INVALID|invalid api key/i.test(safeMessage)) {
    return {
      status: 400,
      code: 'API_KEY_INVALID',
      message: 'Configured Gemini API key appears invalid.',
      retryable: false,
      pauseForQuota: false,
      retryAfterSeconds: null,
    };
  }
  if (numericStatus === 502 || numericStatus === 503 || numericStatus === 504) {
    return {
      status: numericStatus,
      code: 'TRANSIENT_UPSTREAM',
      message: 'Temporary Gemini upstream outage.',
      retryable: true,
      pauseForQuota: false,
      retryAfterSeconds: 5,
    };
  }

  return {
    status: numericStatus,
    code: 'PROVIDER_ERROR',
    message: safeMessage || 'Unexpected Gemini provider error.',
    retryable: false,
    pauseForQuota: false,
    retryAfterSeconds: null,
  };
}

export interface AgentTurnInvocationInput {
  agentId: AgentId;
  /** Optional specialist helper role under agentId; resolves specialist key -> parent key -> GEMINI_API_KEY. */
  specialistRoleId?: SpecialistRoleId;
  inputText: string;
  inputSteps?: unknown[];
  systemInstructionOverride?: string;
  requestedToolNames?: readonly string[];
  thinkingLevel?: ReaAiThinkingLevel;
  model?: string;
  fallbackModel?: string | null;
  perCallTimeoutMs?: number;
  allowLegacyFallback?: boolean;
  env?: NodeJS.ProcessEnv;
  clientFactory?: (agentId: AgentId, specialistRoleId?: SpecialistRoleId) => Pick<GoogleGenAI, 'interactions'> | null;
}

export interface AgentTurnInvocationOutput {
  ok: true;
  agentId: AgentId;
  model: string;
  credentialSource: CredentialSource;
  text: string;
  steps: unknown[];
  durationMs: number;
  allowedToolsSent: string[];
  usage?: ProviderTokenUsage;
  retryCount?: number;
  usedFallbackModel?: boolean;
}

export interface AgentTurnInvocationFailure {
  ok: false;
  agentId: AgentId;
  model?: string;
  credentialSource?: CredentialSource;
  error: ClassifiedProviderError;
  durationMs: number;
  retryCount?: number;
  usedFallbackModel?: boolean;
}

function extractTokenUsage(response: unknown): ProviderTokenUsage {
  if (!response || typeof response !== 'object') {
    return { inputTokens: null, outputTokens: null, totalTokens: null };
  }
  const r = response as Record<string, unknown>;
  const rawUsage = (r['usage'] ?? r['usage_metadata'] ?? r['usageMetadata']) as
    | Record<string, unknown>
    | undefined;
  if (!rawUsage || typeof rawUsage !== 'object') {
    return { inputTokens: null, outputTokens: null, totalTokens: null };
  }
  const readInt = (...keys: string[]): number | null => {
    for (const k of keys) {
      const v = rawUsage[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v);
    }
    return null;
  };
  const inputTokens = readInt('input_tokens', 'inputTokens', 'prompt_token_count', 'promptTokenCount');
  const outputTokens = readInt('output_tokens', 'outputTokens', 'candidates_token_count', 'candidatesTokenCount');
  const totalTokens =
    readInt('total_tokens', 'totalTokens', 'total_token_count', 'totalTokenCount') ??
    (inputTokens !== null || outputTokens !== null
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : null);
  return { inputTokens, outputTokens, totalTokens };
}

/**
 * Invokes a single bounded Gemini Interactions API call for one core agent.
 * Filters tool declarations strictly to the agent's allowlist, enforces store: false,
 * applies a per-call network timeout (without imposing a wall-clock run limit),
 * and retries once on transient 502/503/504 errors.
 */
export async function invokeAgentTurn(
  input: AgentTurnInvocationInput,
): Promise<AgentTurnInvocationOutput | AgentTurnInvocationFailure> {
  const startedMs = Date.now();
  const def = getAgentDefinition(input.agentId);
  const env = resolveEnv(input.env);
  const allowFallback = input.allowLegacyFallback ?? true;
  const specialistProfile = input.specialistRoleId
    ? getSpecialistRoleProfile(input.specialistRoleId)
    : null;
  if (input.specialistRoleId && (!specialistProfile || specialistProfile.parentAgentId !== input.agentId)) {
    return {
      ok: false,
      agentId: input.agentId,
      model: input.model?.trim() || env.REA_AI_MODEL?.trim() || REA_AI_MODEL,
      credentialSource: 'missing',
      retryCount: 0,
      usedFallbackModel: false,
      durationMs: Math.max(0, Date.now() - startedMs),
      error: {
        status: 400,
        code: 'PROVIDER_ERROR',
        message: `Specialist role "${String(input.specialistRoleId)}" does not belong to agent "${input.agentId}".`,
        retryable: false,
        pauseForQuota: false,
        retryAfterSeconds: null,
      },
    };
  }

  const credStatus = specialistProfile
    ? getSpecialistCredentialStatus(specialistProfile.roleId, env, allowFallback)
    : getAgentCredentialStatus(input.agentId, env, allowFallback);
  const client = input.clientFactory
    ? input.clientFactory(input.agentId, specialistProfile?.roleId)
    : specialistProfile
      ? createSpecialistGeminiClient(specialistProfile.roleId, env, allowFallback)
      : createAgentGeminiClient(input.agentId, env, allowFallback);

  if (!client) {
    return {
      ok: false,
      agentId: input.agentId,
      model: input.model?.trim() || env.REA_AI_MODEL?.trim() || REA_AI_MODEL,
      credentialSource: credStatus.source,
      retryCount: 0,
      usedFallbackModel: false,
      durationMs: Math.max(0, Date.now() - startedMs),
      error: {
        status: 503,
        code: 'UNAVAILABLE',
        message: `${specialistProfile?.displayName ?? def.displayName} is unavailable: no server API key configured (${specialistProfile?.apiKeyEnvVar ?? def.apiKeyEnvVar}).`,
        retryable: false,
        pauseForQuota: false,
        retryAfterSeconds: null,
      },
    };
  }

  const candidateNames =
    input.requestedToolNames ??
    (specialistProfile ? specialistProfile.allowedToolNames : def.allowedToolNames);
  const filteredTools = REA_AGENT_TOOL_DECLARATIONS.filter(
    (t) =>
      candidateNames.includes(t.name) &&
      isToolAllowedForAgent(input.agentId, t.name) &&
      (!specialistProfile || isToolAllowedForSpecialistRole(specialistProfile.roleId, t.name)),
  );
  const primaryModel = input.model?.trim() || env.REA_AI_MODEL?.trim() || REA_AI_MODEL;
  const explicitFallback =
    input.fallbackModel !== undefined ? input.fallbackModel : getConfiguredFallbackModel(env);
  const fallbackModel =
    explicitFallback && explicitFallback.trim().length > 0 && explicitFallback.trim() !== primaryModel
      ? explicitFallback.trim()
      : null;
  const thinkingLevel = input.thinkingLevel ?? def.defaultThinkingLevel;
  const timeoutMs = Math.max(5_000, input.perCallTimeoutMs ?? def.perCallTimeoutMs);

  let lastErr: unknown = null;
  let retryCount = 0;
  let activeModel = primaryModel;
  let usedFallbackModel = false;

  const maxAttempts = fallbackModel ? 3 : 2;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(`Call timed out after ${timeoutMs}ms`);
          timeoutErr.name = 'AbortError';
          reject(timeoutErr);
        }, timeoutMs);
      });

      const preparedInput =
        Array.isArray(input.inputSteps) && input.inputSteps.length > 0
          ? sanitizeReplayStepsForThoughtSignatures(input.inputSteps)
          : input.inputText;

      const callPromise = client.interactions.create({
        model: activeModel,
        store: false,
        system_instruction: input.systemInstructionOverride ?? def.systemInstruction,
        input: preparedInput as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
        tools: filteredTools.length > 0 ? (filteredTools as unknown as never) : undefined,
        generation_config: {
          thinking_level: thinkingLevel,
        },
      } as Parameters<GoogleGenAI['interactions']['create']>[0]);

      const response = (await Promise.race([callPromise, timeoutPromise])) as {
        outputs?: Array<{ type?: string; text?: string }>;
        output_text?: string;
        steps?: unknown[];
        usage?: unknown;
        usage_metadata?: unknown;
        usageMetadata?: unknown;
      };
      if (timer) clearTimeout(timer);

      const responseSteps = Array.isArray(response?.steps) ? response.steps : [];
      const extractedText = (() => {
        if (typeof response?.output_text === 'string' && response.output_text.trim().length > 0) {
          return response.output_text;
        }
        if (Array.isArray(response?.outputs)) {
          const outText = response.outputs
            .filter((o) => o && typeof o.text === 'string')
            .map((o) => o.text!)
            .join('\n');
          if (outText.trim().length > 0) return outText;
        }
        const chunks: string[] = [];
        for (const step of responseSteps) {
          if (
            step &&
            typeof step === 'object' &&
            (step as { type?: string }).type === 'model_output'
          ) {
            const content = (step as { content?: Array<{ type?: string; text?: string }> }).content;
            if (Array.isArray(content)) {
              for (const block of content) {
                if (block?.type === 'text' && typeof block.text === 'string') {
                  chunks.push(block.text);
                }
              }
            }
          }
        }
        return chunks.join('\n');
      })();

      return {
        ok: true,
        agentId: input.agentId,
        model: activeModel,
        credentialSource: credStatus.source,
        text: redactPotentialSecrets(extractedText),
        steps: responseSteps,
        durationMs: Math.max(0, Date.now() - startedMs),
        allowedToolsSent: filteredTools.map((t) => t.name),
        usage: extractTokenUsage(response),
        retryCount,
        usedFallbackModel,
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      const classified = classifyAgentProviderError(err);

      if (attempt === 0 && classified.retryable) {
        retryCount += 1;
        continue;
      }

      // Only switch to an explicitly configured compatible fallback model on transient outage
      if (fallbackModel && !usedFallbackModel && classified.retryable) {
        activeModel = fallbackModel;
        usedFallbackModel = true;
        retryCount += 1;
        continue;
      }

      return {
        ok: false,
        agentId: input.agentId,
        model: activeModel,
        credentialSource: credStatus.source,
        retryCount,
        usedFallbackModel,
        durationMs: Math.max(0, Date.now() - startedMs),
        error: classified,
      };
    }
  }

  return {
    ok: false,
    agentId: input.agentId,
    model: activeModel,
    credentialSource: credStatus.source,
    retryCount,
    usedFallbackModel,
    durationMs: Math.max(0, Date.now() - startedMs),
    error: classifyAgentProviderError(lastErr),
  };
}
