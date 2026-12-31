import {
  CORE_AGENT_IDS,
  type AgentId,
  type ProviderHealthState,
} from '../../src/features/ai/multiAgent/index.ts';
import type { MultiAgentCredentialSummary } from './geminiAdapter.ts';

export interface AgentProviderHealthSnapshot {
  agentId: AgentId;
  state: ProviderHealthState;
  available: boolean;
  source: 'role_key' | 'parent_role_key' | 'shared_fallback' | 'missing';
  model: string;
  fallbackModel: string | null;
  requests: number;
  succeeded: number;
  failed: number;
  consecutiveFailures: number;
  retries: number;
  quotaPauses: number;
  fallbackCalls: number;
  avgLatencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  cooldownUntilIso: string | null;
  quotaNote: string | null;
}

export interface ProviderCallOutcomeInput {
  agentId: AgentId;
  ok: boolean;
  model: string;
  durationMs: number;
  retryCount?: number;
  usedFallbackModel?: boolean;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  errorCode?: string | null;
  quotaPaused?: boolean;
  retryAfterSeconds?: number | null;
  nowMs?: number;
}

interface InternalAgentHealth {
  requests: number;
  succeeded: number;
  failed: number;
  consecutiveFailures: number;
  retries: number;
  quotaPauses: number;
  fallbackCalls: number;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastModel: string | null;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  cooldownUntilMs: number;
}

const DEGRADED_FAILURE_THRESHOLD = 2;
const DEFAULT_QUOTA_COOLDOWN_SEC = 60;
const MAX_BACKOFF_MS = 60_000;

export const SHARED_QUOTA_DISCLOSURE =
  'Separate API keys do not guarantee separate provider quotas; quota is governed by the billing project/account.';

/**
 * Computes bounded exponential backoff with deterministic jitter cap.
 */
export function computeProviderBackoffMs(
  attempt: number,
  baseMs = 500,
  capMs = MAX_BACKOFF_MS,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const raw = Math.min(capMs, baseMs * 2 ** safeAttempt);
  return Math.max(0, Math.round(raw));
}

/**
 * Tracks secret-free per-agent provider health, latency, token usage, retries,
 * fallback calls, and quota cooldown isolation so one agent's quota pause
 * never corrupts or blocks healthy sibling agents.
 */
export class ProviderHealthTracker {
  private readonly byAgent = new Map<AgentId, InternalAgentHealth>();

  private entry(agentId: AgentId): InternalAgentHealth {
    let cur = this.byAgent.get(agentId);
    if (!cur) {
      cur = {
        requests: 0,
        succeeded: 0,
        failed: 0,
        consecutiveFailures: 0,
        retries: 0,
        quotaPauses: 0,
        fallbackCalls: 0,
        totalDurationMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        lastModel: null,
        lastErrorCode: null,
        lastErrorAt: null,
        lastSuccessAt: null,
        cooldownUntilMs: 0,
      };
      this.byAgent.set(agentId, cur);
    }
    return cur;
  }

  recordOutcome(input: ProviderCallOutcomeInput): void {
    const cur = this.entry(input.agentId);
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    cur.requests += 1;
    cur.lastModel = input.model;
    cur.totalDurationMs += Math.max(0, Math.round(input.durationMs));
    cur.retries += Math.max(0, Math.floor(input.retryCount ?? 0));
    if (input.usedFallbackModel) cur.fallbackCalls += 1;
    if (typeof input.inputTokens === 'number' && Number.isFinite(input.inputTokens)) {
      cur.inputTokens += Math.max(0, Math.floor(input.inputTokens));
    }
    if (typeof input.outputTokens === 'number' && Number.isFinite(input.outputTokens)) {
      cur.outputTokens += Math.max(0, Math.floor(input.outputTokens));
    }
    if (typeof input.totalTokens === 'number' && Number.isFinite(input.totalTokens)) {
      cur.totalTokens += Math.max(0, Math.floor(input.totalTokens));
    }

    if (input.ok) {
      cur.succeeded += 1;
      cur.consecutiveFailures = 0;
      cur.lastSuccessAt = nowIso;
      if (nowMs >= cur.cooldownUntilMs) {
        cur.cooldownUntilMs = 0;
      }
      return;
    }

    cur.failed += 1;
    cur.consecutiveFailures += 1;
    cur.lastErrorCode = input.errorCode ?? 'PROVIDER_ERROR';
    cur.lastErrorAt = nowIso;

    if (input.quotaPaused) {
      cur.quotaPauses += 1;
      const waitSec = Math.max(1, Math.min(3600, input.retryAfterSeconds ?? DEFAULT_QUOTA_COOLDOWN_SEC));
      cur.cooldownUntilMs = Math.max(cur.cooldownUntilMs, nowMs + waitSec * 1000);
    }
  }

  isAgentQuotaPaused(agentId: AgentId, nowMs = Date.now()): boolean {
    const cur = this.byAgent.get(agentId);
    if (!cur) return false;
    return cur.cooldownUntilMs > nowMs;
  }

  getRemainingCooldownSeconds(agentId: AgentId, nowMs = Date.now()): number {
    const cur = this.byAgent.get(agentId);
    if (!cur || cur.cooldownUntilMs <= nowMs) return 0;
    return Math.ceil((cur.cooldownUntilMs - nowMs) / 1000);
  }

  getSnapshots(
    credentials: MultiAgentCredentialSummary,
    fallbackModel: string | null,
    nowMs = Date.now(),
  ): AgentProviderHealthSnapshot[] {
    return CORE_AGENT_IDS.map((agentId) => {
      const cred = credentials.agents[agentId];
      const cur = this.byAgent.get(agentId);
      const cooldownActive = Boolean(cur && cur.cooldownUntilMs > nowMs);

      let state: ProviderHealthState = 'healthy';
      if (!cred.available) {
        state = 'unavailable';
      } else if (cooldownActive) {
        state = 'quota_paused';
      } else if (cur && cur.consecutiveFailures >= DEGRADED_FAILURE_THRESHOLD) {
        state = 'degraded';
      }

      const quotaNote =
        state === 'quota_paused'
          ? `Quota cooldown active (${Math.ceil((cur!.cooldownUntilMs - nowMs) / 1000)}s remaining). Sibling agents remain isolated.`
          : cred.source === 'shared_fallback'
            ? `Using shared GEMINI_API_KEY fallback. ${SHARED_QUOTA_DISCLOSURE}`
            : cred.source === 'role_key'
              ? SHARED_QUOTA_DISCLOSURE
              : `No API key configured for ${cred.envVarChecked}.`;

      return {
        agentId,
        state,
        available: cred.available,
        source: cred.source,
        model: cur?.lastModel ?? credentials.model,
        fallbackModel,
        requests: cur?.requests ?? 0,
        succeeded: cur?.succeeded ?? 0,
        failed: cur?.failed ?? 0,
        consecutiveFailures: cur?.consecutiveFailures ?? 0,
        retries: cur?.retries ?? 0,
        quotaPauses: cur?.quotaPauses ?? 0,
        fallbackCalls: cur?.fallbackCalls ?? 0,
        avgLatencyMs:
          cur && cur.requests > 0 ? Math.round(cur.totalDurationMs / cur.requests) : 0,
        inputTokens: cur?.inputTokens ?? 0,
        outputTokens: cur?.outputTokens ?? 0,
        totalTokens: cur?.totalTokens ?? 0,
        lastErrorCode: cur?.lastErrorCode ?? null,
        lastErrorAt: cur?.lastErrorAt ?? null,
        lastSuccessAt: cur?.lastSuccessAt ?? null,
        cooldownUntilIso: cooldownActive ? new Date(cur!.cooldownUntilMs).toISOString() : null,
        quotaNote,
      };
    });
  }

  reset(): void {
    this.byAgent.clear();
  }
}
