import {
  AiApiError,
  parseAiJsonResponse,
  resolveAiApiUrl,
} from '../reaAgentClient.ts';
import { redactPotentialSecrets } from '../reaAgentTools.ts';
import { isTerminalRunStatus } from './stateMachine.ts';
import type {
  AgentEventRecord,
  AgentId,
  AgentMessage,
  ApprovalRecord,
  AutonomyLevel,
  CheckpointRecord,
  EvidenceRecord,
  AgentMode,
  RunPreferences,
  RunRecord,
  RunTimingSummary,
  TaskRecord,
} from './types.ts';

export interface MultiAgentStoreInfoClient {
  mode: 'memory' | 'postgres';
  durable: boolean;
  note: string;
}

export interface AgentCredentialStatusClient {
  agentId: AgentId;
  displayName: string;
  available: boolean;
  source: 'role_key' | 'shared_fallback' | 'missing';
  envVarChecked: string;
  sharedQuotaDisclosure: string | null;
}

export interface MultiAgentHealthInfo {
  enabled: boolean;
  agentCount: number;
  agentIds: AgentId[];
  model: string;
  anyAvailable: boolean;
  allDedicatedKeys: boolean;
  usingSharedFallback: boolean;
  agents: AgentCredentialStatusClient[];
  store: MultiAgentStoreInfoClient;
  unlimitedRunDuration: boolean;
  maxRunDurationMs: number | null;
  hasSession?: boolean;
}

export interface PendingClientToolRequestClient {
  requestId: string;
  nonce: string;
  runId: string;
  taskId: string;
  agentId: AgentId;
  ownerId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  createdAt: string;
  expiresAtMs: number;
}

export interface MultiAgentRunSnapshot {
  ok: true;
  run: RunRecord;
  tasks: TaskRecord[];
  messages: AgentMessage[];
  evidence: EvidenceRecord[];
  approvals: ApprovalRecord[];
  events: AgentEventRecord[];
  latestCheckpoint: CheckpointRecord | null;
  storeInfo: MultiAgentStoreInfoClient;
  pendingClientTools: PendingClientToolRequestClient[];
  executing?: boolean;
}

export interface CreateMultiAgentRunInput {
  input: string;
  projectId?: string | null;
  autonomyLevel?: AutonomyLevel;
  agentMode?: AgentMode;
  preferences?: Partial<RunPreferences>;
  budgetOverrides?: Record<string, unknown>;
  clientMode?: 'web' | 'native';
  startImmediately?: boolean;
  awaitCompletion?: boolean;
}

export interface CreateMultiAgentRunResponse {
  ok: true;
  run: RunRecord;
  selectedAgents: AgentId[];
  selectionReason: string;
  storeInfo: MultiAgentStoreInfoClient;
  snapshot?: MultiAgentRunSnapshot;
  sessionToken?: string;
}

export type LocalToolRunnerFn = (
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<{
  ok: boolean;
  summary: string;
  data?: unknown;
  sourceReference?: string;
}>;

export interface MultiAgentClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  initialSessionToken?: string | null;
  defaultHeaders?: Record<string, string>;
  getAuthToken?: () => Promise<string | null>;
}

const XRW_HEADER_VALUE = 'REA-MultiAgent';

/**
 * Typed REST client for /api/ai/runs with in-memory session token storage
 * (never persists bearer tokens to localStorage or sessionStorage).
 */
export class MultiAgentApiClient {
  private readonly baseUrl?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;
  private readonly getAuthToken?: () => Promise<string | null>;
  private sessionToken: string | null;

  constructor(opts: MultiAgentClientOptions = {}) {
    this.baseUrl = opts.baseUrl;
    this.fetchImpl =
      opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.defaultHeaders = { ...(opts.defaultHeaders ?? {}) };
    this.getAuthToken = opts.getAuthToken;
    this.sessionToken = opts.initialSessionToken ?? null;
  }

  setSessionToken(token: string | null) {
    this.sessionToken = token && token.trim().length > 0 ? token.trim() : null;
  }

  getSessionToken(): string | null {
    return this.sessionToken;
  }

  private url(path: string): string {
    return resolveAiApiUrl(path, this.baseUrl);
  }

  private async buildHeaders(isMutation: boolean): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      ...this.defaultHeaders,
    };
    if (isMutation) {
      headers['Content-Type'] = 'application/json';
      headers['X-Requested-With'] = XRW_HEADER_VALUE;
    }
    const dynamicToken = this.getAuthToken ? await this.getAuthToken() : null;
    const token = dynamicToken && dynamicToken.trim().length > 0
      ? dynamicToken.trim()
      : this.sessionToken;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  private async requestJson<T>(
    path: string,
    init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal },
  ): Promise<T> {
    const endpoint = this.url(path);
    const isMutation = init.method !== 'GET';
    const headers = await this.buildHeaders(isMutation);
    const res = await this.fetchImpl(endpoint, {
      method: init.method,
      headers,
      credentials: 'include',
      cache: 'no-store',
      signal: init.signal,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

    const rawText = await res.text();
    const parsed = parseAiJsonResponse<
      T & { ok?: boolean; code?: string; message?: string; retryAfterSeconds?: number }
    >(rawText, res.headers.get('content-type'), endpoint);

    if (!parsed.ok || !parsed.data) {
      throw new AiApiError(
        redactPotentialSecrets(parsed.error || `Request failed with HTTP ${res.status}.`),
        { status: res.status },
      );
    }

    if (!res.ok || parsed.data.ok === false) {
      const retryAfter =
        typeof parsed.data.retryAfterSeconds === 'number' && parsed.data.retryAfterSeconds > 0
          ? parsed.data.retryAfterSeconds
          : undefined;
      throw new AiApiError(
        redactPotentialSecrets(parsed.data.message || `Request failed with HTTP ${res.status}.`),
        { status: res.status, code: parsed.data.code, retryAfterSeconds: retryAfter },
      );
    }

    return parsed.data;
  }

  async fetchHealth(signal?: AbortSignal): Promise<{
    ok: boolean;
    configured: boolean;
    model: string;
    toolCount: number;
    multiAgent: MultiAgentHealthInfo | null;
  }> {
    const data = await this.requestJson<{
      ok: boolean;
      configured: boolean;
      model: string;
      toolCount: number;
      multiAgent?: MultiAgentHealthInfo;
    }>('/api/ai/health', { method: 'GET', signal });
    return {
      ok: Boolean(data.ok),
      configured: Boolean(data.configured),
      model: data.model,
      toolCount: data.toolCount,
      multiAgent: data.multiAgent ?? null,
    };
  }

  async createRun(
    input: CreateMultiAgentRunInput,
    signal?: AbortSignal,
  ): Promise<CreateMultiAgentRunResponse> {
    const data = await this.requestJson<CreateMultiAgentRunResponse>('/api/ai/runs', {
      method: 'POST',
      body: input,
      signal,
    });
    if (typeof data.sessionToken === 'string' && data.sessionToken.trim().length > 0) {
      this.sessionToken = data.sessionToken.trim();
    }
    return data;
  }

  async listRuns(
    limit = 20,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runs: RunRecord[]; storeInfo: MultiAgentStoreInfoClient }> {
    return this.requestJson(`/api/ai/runs?limit=${encodeURIComponent(String(limit))}`, {
      method: 'GET',
      signal,
    });
  }

  async getRunSnapshot(runId: string, signal?: AbortSignal): Promise<MultiAgentRunSnapshot> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}`, {
      method: 'GET',
      signal,
    });
  }

  async deleteRun(runId: string, signal?: AbortSignal): Promise<{ ok: true; deleted: boolean }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
      signal,
    });
  }

  async pollEvents(
    runId: string,
    afterEventId?: string | null,
    limit = 200,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId: string; events: AgentEventRecord[]; lastEventId: string | null }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (afterEventId) params.set('afterEventId', afterEventId);
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/events?${params.toString()}`,
      { method: 'GET', signal },
    );
  }

  async getTasks(
    runId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId: string; tasks: TaskRecord[]; timing: RunTimingSummary }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/tasks`, {
      method: 'GET',
      signal,
    });
  }

  async getMessages(
    runId: string,
    limit = 200,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId: string; messages: AgentMessage[] }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/messages?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', signal },
    );
  }

  async getEvidence(
    runId: string,
    limit = 200,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId: string; evidence: EvidenceRecord[] }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/evidence?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', signal },
    );
  }

  async approveAction(
    runId: string,
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; approval: ApprovalRecord }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/approve`, {
      method: 'POST',
      body: { approvalId },
      signal,
    });
  }

  async rejectAction(
    runId: string,
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; approval: ApprovalRecord }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/reject`, {
      method: 'POST',
      body: { approvalId },
      signal,
    });
  }

  async resumeRun(
    runId: string,
    opts?: { awaitCompletion?: boolean },
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId?: string; resuming?: boolean; run?: RunRecord }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
      body: { awaitCompletion: opts?.awaitCompletion === true },
      signal,
    });
  }

  async cancelRun(runId: string, signal?: AbortSignal): Promise<{ ok: true; run: RunRecord }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: {},
      signal,
    });
  }

  async retryTask(
    runId: string,
    taskId: string,
    autoExecute = true,
    signal?: AbortSignal,
  ): Promise<{ ok: true; task: TaskRecord }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/retry-task`, {
      method: 'POST',
      body: { taskId, autoExecute },
      signal,
    });
  }

  async listPendingClientTools(
    runId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId: string; requests: PendingClientToolRequestClient[] }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/client-tools`, {
      method: 'GET',
      signal,
    });
  }

  async submitClientToolResult(
    runId: string,
    requestId: string,
    payload: {
      nonce: string;
      ok: boolean;
      summary: string;
      result?: unknown;
      error?: string;
      sourceReference?: string;
      durationMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<{ ok: true; evidenceId: string | null; summary: string; result: unknown }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/client-tools/${encodeURIComponent(requestId)}/result`,
      {
        method: 'POST',
        body: payload,
        signal,
      },
    );
  }
}

export interface DrainClientToolsOutcome {
  executed: number;
  failed: number;
  skipped: number;
}

/**
 * Fetches pending client_indexeddb tool requests for a run, executes them
 * locally via the provided runner, and submits nonce-verified results back.
 */
export async function drainPendingClientTools(params: {
  client: MultiAgentApiClient;
  runId: string;
  toolRunner: LocalToolRunnerFn;
  handledIds?: Set<string>;
  signal?: AbortSignal;
}): Promise<DrainClientToolsOutcome> {
  const { client, runId, toolRunner, signal } = params;
  const handled = params.handledIds ?? new Set<string>();
  const { requests } = await client.listPendingClientTools(runId, signal);

  let executed = 0;
  let failed = 0;
  let skipped = 0;

  for (const req of requests) {
    if (signal?.aborted) break;
    if (handled.has(req.requestId)) {
      skipped += 1;
      continue;
    }
    handled.add(req.requestId);

    const startedMs = Date.now();
    try {
      const outcome = await toolRunner(req.toolName, req.arguments, signal);
      const durationMs = Math.max(0, Date.now() - startedMs);
      await client.submitClientToolResult(
        runId,
        req.requestId,
        {
          nonce: req.nonce,
          ok: outcome.ok,
          summary: redactPotentialSecrets(outcome.summary),
          result: outcome.data,
          sourceReference: outcome.sourceReference,
          durationMs,
        },
        signal,
      );
      if (outcome.ok) executed += 1;
      else failed += 1;
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedMs);
      const safeErr = redactPotentialSecrets(
        err instanceof Error ? err.message : 'Local tool execution failed.',
      );
      await client.submitClientToolResult(
        runId,
        req.requestId,
        {
          nonce: req.nonce,
          ok: false,
          summary: `${req.toolName} failed: ${safeErr}`,
          error: safeErr,
          durationMs,
        },
        signal,
      );
      failed += 1;
    }
  }

  return { executed, failed, skipped };
}

export interface MultiAgentPollerOptions {
  client: MultiAgentApiClient;
  runId: string;
  toolRunner?: LocalToolRunnerFn;
  activeIntervalMs?: number;
  pausedIntervalMs?: number;
  autoResume?: boolean;
  onSnapshot: (snapshot: MultiAgentRunSnapshot, newEvents: AgentEventRecord[]) => void;
  onError?: (error: Error) => void;
  onTerminal?: (snapshot: MultiAgentRunSnapshot) => void;
  signal?: AbortSignal;
  nowMs?: () => number;
}

export interface MultiAgentPollerHandle {
  stop: () => void;
  pollOnce: () => Promise<MultiAgentRunSnapshot | null>;
}

/**
 * Adaptive polling engine for multi-hour runs:
 * - Polls snapshot & cursor-based events without any hard wall-clock timeout.
 * - Executes pending local IndexedDB tools via nonce-verified bridge when supplied.
 * - Automatically resumes quota-paused runs once checkpoint resumeAfterIso passes.
 */
export function startMultiAgentPoller(opts: MultiAgentPollerOptions): MultiAgentPollerHandle {
  const activeIntervalMs = Math.max(250, opts.activeIntervalMs ?? 1200);
  const pausedIntervalMs = Math.max(1000, opts.pausedIntervalMs ?? 5000);
  const autoResume = opts.autoResume !== false;
  const nowMs = opts.nowMs ?? (() => Date.now());

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastEventId: string | null = null;
  const handledToolIds = new Set<string>();
  const autoResumedCheckpoints = new Set<string>();

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  if (opts.signal) {
    if (opts.signal.aborted) {
      stopped = true;
    } else {
      opts.signal.addEventListener('abort', stop, { once: true });
    }
  }

  const pollOnce = async (): Promise<MultiAgentRunSnapshot | null> => {
    if (stopped || opts.signal?.aborted) return null;
    try {
      const [snapshot, eventsResp] = await Promise.all([
        opts.client.getRunSnapshot(opts.runId, opts.signal),
        opts.client.pollEvents(opts.runId, lastEventId, 200, opts.signal),
      ]);
      if (eventsResp.lastEventId) {
        lastEventId = eventsResp.lastEventId;
      }

      if (opts.toolRunner && snapshot.pendingClientTools.length > 0) {
        await drainPendingClientTools({
          client: opts.client,
          runId: opts.runId,
          toolRunner: opts.toolRunner,
          handledIds: handledToolIds,
          signal: opts.signal,
        });
      }

      opts.onSnapshot(snapshot, eventsResp.events);

      if (isTerminalRunStatus(snapshot.run.status)) {
        stop();
        opts.onTerminal?.(snapshot);
        return snapshot;
      }

      if (autoResume && snapshot.run.status === 'PAUSED' && snapshot.latestCheckpoint) {
        const cp = snapshot.latestCheckpoint;
        const rawResumeAfter = (cp.state as Record<string, unknown> | null)?.['resumeAfterIso'];
        if (typeof rawResumeAfter === 'string' && !autoResumedCheckpoints.has(cp.id)) {
          const resumeAtMs = Date.parse(rawResumeAfter);
          if (Number.isFinite(resumeAtMs) && nowMs() >= resumeAtMs) {
            autoResumedCheckpoints.add(cp.id);
            await opts.client.resumeRun(opts.runId, undefined, opts.signal);
          }
        }
      }

      return snapshot;
    } catch (err) {
      if (!stopped && !opts.signal?.aborted) {
        opts.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
      return null;
    }
  };

  const scheduleNext = (snapshot: MultiAgentRunSnapshot | null) => {
    if (stopped || opts.signal?.aborted) return;
    const delay =
      snapshot?.run.status === 'PAUSED' || snapshot?.run.status === 'WAITING_FOR_APPROVAL'
        ? pausedIntervalMs
        : activeIntervalMs;
    timer = setTimeout(() => {
      void tick();
    }, delay);
  };

  const tick = async () => {
    if (stopped || opts.signal?.aborted) return;
    const snap = await pollOnce();
    scheduleNext(snap);
  };

  void tick();

  return { stop, pollOnce };
}
