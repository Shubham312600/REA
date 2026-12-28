/**
 * Batch 9 — Spec Sections 7.6 & 7.7:
 * - Agent heartbeat expiry watchdog (prevents unreachable agents looking stuck "thinking")
 * - AI usage & performance dashboard aggregator (labels estimates explicitly; never invents costs)
 */

export interface AgentHeartbeatInput {
  agentId: string;
  reportedState: string;
  lastHeartbeatAtIso: string | null;
  nowMs?: number;
  staleAfterMs?: number;
}

export interface AgentHeartbeatStatus {
  agentId: string;
  effectiveState: string;
  heartbeatExpired: boolean;
  ageMs: number | null;
  message: string;
}

export const DEFAULT_AGENT_HEARTBEAT_TIMEOUT_MS = 90_000;

export function evaluateAgentHeartbeatStatus(
  input: AgentHeartbeatInput,
): AgentHeartbeatStatus {
  const nowMs = input.nowMs ?? Date.now();
  const staleAfterMs = Math.max(5_000, input.staleAfterMs ?? DEFAULT_AGENT_HEARTBEAT_TIMEOUT_MS);
  const activeStates = new Set(['thinking', 'running', 'working', 'in_progress']);

  if (!activeStates.has(input.reportedState.toLowerCase())) {
    return {
      agentId: input.agentId,
      effectiveState: input.reportedState,
      heartbeatExpired: false,
      ageMs: input.lastHeartbeatAtIso ? Math.max(0, nowMs - Date.parse(input.lastHeartbeatAtIso)) : null,
      message: `Agent is ${input.reportedState}.`,
    };
  }

  if (!input.lastHeartbeatAtIso) {
    return {
      agentId: input.agentId,
      effectiveState: 'unreachable',
      heartbeatExpired: true,
      ageMs: null,
      message: 'No heartbeat received; agent is marked unreachable instead of thinking.',
    };
  }

  const ts = Date.parse(input.lastHeartbeatAtIso);
  if (Number.isNaN(ts)) {
    return {
      agentId: input.agentId,
      effectiveState: 'unreachable',
      heartbeatExpired: true,
      ageMs: null,
      message: 'Invalid heartbeat timestamp; agent marked unreachable.',
    };
  }

  const ageMs = Math.max(0, nowMs - ts);
  if (ageMs >= staleAfterMs) {
    return {
      agentId: input.agentId,
      effectiveState: 'unreachable',
      heartbeatExpired: true,
      ageMs,
      message: `Heartbeat expired (${Math.round(ageMs / 1000)}s ago); paused to prevent stuck status.`,
    };
  }

  return {
    agentId: input.agentId,
    effectiveState: input.reportedState,
    heartbeatExpired: false,
    ageMs,
    message: `Healthy heartbeat (${Math.round(ageMs / 1000)}s ago).`,
  };
}

export interface UsageDashboardEvent {
  agentId: string;
  succeeded: boolean;
  retries: number;
  latencyMs: number;
  toolTimeMs?: number;
  queueWaitMs?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  tokensEstimated?: boolean;
  taskOutcome?: 'completed' | 'failed' | 'paused' | 'cancelled';
}

export interface AgentUsageRow {
  agentId: string;
  calls: number;
  succeeded: number;
  failed: number;
  errorRate: number;
  retryCount: number;
  totalTokens: number;
  tokensIncludeEstimate: boolean;
  avgLatencyMs: number;
  avgToolTimeMs: number;
  avgQueueWaitMs: number;
}

export interface AiUsageDashboardSummary {
  totalCalls: number;
  totalErrors: number;
  totalRetries: number;
  totalTokens: number;
  tokensIncludeEstimate: boolean;
  avgLatencyMs: number;
  estimatedCurrencyCost: null;
  costDisclaimer: string;
  taskOutcomes: Record<'completed' | 'failed' | 'paused' | 'cancelled', number>;
  byAgent: AgentUsageRow[];
  providerHealthLabel: 'healthy' | 'degraded' | 'unavailable';
}

export function computeAiUsageDashboard(
  events: readonly UsageDashboardEvent[],
  providerHealth: 'healthy' | 'degraded' | 'unavailable' = 'healthy',
): AiUsageDashboardSummary {
  const byAgentMap = new Map<
    string,
    {
      calls: number;
      succeeded: number;
      failed: number;
      retryCount: number;
      totalTokens: number;
      tokensIncludeEstimate: boolean;
      latencySum: number;
      toolSum: number;
      toolCount: number;
      queueSum: number;
      queueCount: number;
    }
  >();

  let totalCalls = 0;
  let totalErrors = 0;
  let totalRetries = 0;
  let totalTokens = 0;
  let totalLatency = 0;
  let tokensIncludeEstimate = false;
  const taskOutcomes = { completed: 0, failed: 0, paused: 0, cancelled: 0 };

  for (const e of events) {
    totalCalls += 1;
    if (!e.succeeded) totalErrors += 1;
    totalRetries += Math.max(0, e.retries);
    totalLatency += Math.max(0, e.latencyMs);
    const tok = (e.inputTokens ?? 0) + (e.outputTokens ?? 0);
    totalTokens += Math.max(0, tok);
    if (e.tokensEstimated) tokensIncludeEstimate = true;
    if (e.taskOutcome) taskOutcomes[e.taskOutcome] += 1;

    if (!byAgentMap.has(e.agentId)) {
      byAgentMap.set(e.agentId, {
        calls: 0,
        succeeded: 0,
        failed: 0,
        retryCount: 0,
        totalTokens: 0,
        tokensIncludeEstimate: false,
        latencySum: 0,
        toolSum: 0,
        toolCount: 0,
        queueSum: 0,
        queueCount: 0,
      });
    }
    const row = byAgentMap.get(e.agentId)!;
    row.calls += 1;
    if (e.succeeded) row.succeeded += 1;
    else row.failed += 1;
    row.retryCount += Math.max(0, e.retries);
    row.totalTokens += Math.max(0, tok);
    if (e.tokensEstimated) row.tokensIncludeEstimate = true;
    row.latencySum += Math.max(0, e.latencyMs);
    if (typeof e.toolTimeMs === 'number') {
      row.toolSum += Math.max(0, e.toolTimeMs);
      row.toolCount += 1;
    }
    if (typeof e.queueWaitMs === 'number') {
      row.queueSum += Math.max(0, e.queueWaitMs);
      row.queueCount += 1;
    }
  }

  const byAgent: AgentUsageRow[] = [...byAgentMap.entries()].map(([agentId, r]) => ({
    agentId,
    calls: r.calls,
    succeeded: r.succeeded,
    failed: r.failed,
    errorRate: r.calls > 0 ? Number((r.failed / r.calls).toFixed(3)) : 0,
    retryCount: r.retryCount,
    totalTokens: r.totalTokens,
    tokensIncludeEstimate: r.tokensIncludeEstimate,
    avgLatencyMs: r.calls > 0 ? Math.round(r.latencySum / r.calls) : 0,
    avgToolTimeMs: r.toolCount > 0 ? Math.round(r.toolSum / r.toolCount) : 0,
    avgQueueWaitMs: r.queueCount > 0 ? Math.round(r.queueSum / r.queueCount) : 0,
  }));

  return {
    totalCalls,
    totalErrors,
    totalRetries,
    totalTokens,
    tokensIncludeEstimate,
    avgLatencyMs: totalCalls > 0 ? Math.round(totalLatency / totalCalls) : 0,
    estimatedCurrencyCost: null,
    costDisclaimer: 'Monetary costs are intentionally omitted rather than invented; token estimates are flagged.',
    taskOutcomes,
    byAgent,
    providerHealthLabel: providerHealth,
  };
}
