import {
  AiApiError,
  DEFAULT_AI_HEALTH_TIMEOUT_MS,
  DEFAULT_MULTI_AGENT_REQUEST_TIMEOUT_MS,
  createFetchTimeoutSignal,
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
  AuditEventRecord,
  AutonomyLevel,
  CheckpointRecord,
  EvidenceRecord,
  AgentMode,
  CodeChangesetFileEntry,
  CodeChangesetRecord,
  CodeChangesetValidationSummary,
  JobStatus,
  JobType,
  ProviderHealthState,
  ProviderUsageRecord,
  ProviderUsageSummary,
  RunPreferences,
  RunRecord,
  RunTimingSummary,
  TaskMemoryCategory,
  TaskMemoryRecord,
  TaskRecord,
  ToolRequestStatus,
} from './types.ts';

export interface ProviderHealthAgentSnapshot {
  agentId: AgentId;
  state: ProviderHealthState;
  available: boolean;
  source: 'role_key' | 'shared_fallback' | 'missing';
  model: string;
  fallbackModel: string | null;
  requests: number;
  succeeded: number;
  failed: number;
  retries: number;
  quotaPauses: number;
  fallbackCalls: number;
  avgLatencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastErrorCode: string | null;
  cooldownUntilIso: string | null;
  quotaNote: string | null;
}

export interface ProviderHealthResponse {
  ok: true;
  model: string;
  fallbackModel: string | null;
  usingSharedFallback: boolean;
  quotaDisclosure: string;
  agents: ProviderHealthAgentSnapshot[];
}

export interface CreateChangesetInput {
  id?: string;
  projectId?: string | null;
  runId?: string | null;
  taskId?: string | null;
  repoKey: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
  repository: string;
  baseBranch?: string;
  taskBranch: string;
  baseCommitSha?: string;
  status?: CodeChangesetRecord['status'];
  filesChanged?: CodeChangesetFileEntry[];
  unifiedDiff?: string;
  safetyReport?: Record<string, unknown>;
  validationSummary?: CodeChangesetValidationSummary;
  rollbackAvailable?: boolean;
}

export interface TransitionChangesetInput {
  toStatus: CodeChangesetRecord['status'];
  reviewerDecision?: CodeChangesetRecord['reviewerDecision'];
  reviewerNotes?: string;
  approvalId?: string;
  approvalStatus?: CodeChangesetRecord['approvalStatus'];
  pushedCommitSha?: string;
  pushedCommitUrl?: string;
  validationSummary?: CodeChangesetValidationSummary;
}

export interface MultiAgentStoreInfoClient {
  mode: 'memory' | 'postgres';
  durable: boolean;
  note: string;
}

export interface AgentCredentialStatusClient {
  agentId: AgentId;
  displayName: string;
  available: boolean;
  source: 'role_key' | 'parent_role_key' | 'shared_fallback' | 'missing';
  envVarChecked: string;
  sharedQuotaDisclosure: string | null;
}

export interface SpecialistCredentialStatusClient {
  roleId: string;
  parentAgentId: AgentId;
  displayName: string;
  available: boolean;
  source: 'role_key' | 'parent_role_key' | 'shared_fallback' | 'missing';
  envVarChecked: string;
  fallbackEnvVarChecked: string;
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
  specialistCount?: number;
  allDedicatedSpecialistKeys?: boolean;
  specialistUsingFallback?: boolean;
  specialists?: SpecialistCredentialStatusClient[];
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
  status?: ToolRequestStatus;
  workspaceId?: string | null;
  requiredCapability?: string | null;
  targetSessionId?: string | null;
  schemaVersion?: number;
  attemptCount?: number;
  progressPercent?: number | null;
  progressMessage?: string | null;
  deliveredAt?: string | null;
  acknowledgedAt?: string | null;
  startedAt?: string | null;
  lastHeartbeatAt?: string | null;
  createdAt: string;
  expiresAtMs: number;
}

export interface MultiAgentJobView {
  id: string;
  runId: string;
  jobType: JobType;
  status: JobStatus;
  currentAgent: AgentId | null;
  currentStep: string | null;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  leaseOwner: string | null;
  heartbeatAt: string | null;
  checkpointId: string | null;
  cancelRequested: boolean;
  lastError: string | null;
  updatedAt: string;
  completedAt: string | null;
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
  latestJob?: MultiAgentJobView | null;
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
  onProgress?: (message: string, progressPercent?: number) => void,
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
function generateEphemeralSessionId(): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `cli_${hex}`;
}

export class MultiAgentApiClient {
  private readonly baseUrl?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;
  private readonly getAuthToken?: () => Promise<string | null>;
  private sessionToken: string | null;
  private readonly clientSessionId: string;

  constructor(opts: MultiAgentClientOptions & { clientSessionId?: string } = {}) {
    this.baseUrl = opts.baseUrl;
    this.fetchImpl =
      opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.defaultHeaders = { ...(opts.defaultHeaders ?? {}) };
    this.getAuthToken = opts.getAuthToken;
    this.sessionToken = opts.initialSessionToken ?? null;
    this.clientSessionId =
      opts.clientSessionId && opts.clientSessionId.trim().length > 0
        ? opts.clientSessionId.trim()
        : generateEphemeralSessionId();
  }

  getClientSessionId(): string {
    return this.clientSessionId;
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
    init: {
      method: 'GET' | 'POST' | 'DELETE';
      body?: unknown;
      signal?: AbortSignal;
      timeoutMs?: number;
    },
  ): Promise<T> {
    const endpoint = this.url(path);
    const isMutation = init.method !== 'GET';
    const headers = await this.buildHeaders(isMutation);
    const timeoutMs = init.timeoutMs ?? DEFAULT_MULTI_AGENT_REQUEST_TIMEOUT_MS;
    const abortLink = createFetchTimeoutSignal(timeoutMs, init.signal);
    let res: Response;
    try {
      res = await this.fetchImpl(endpoint, {
        method: init.method,
        headers,
        credentials: 'include',
        cache: 'no-store',
        signal: abortLink.signal,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch (err) {
      if (abortLink.didTimeout()) {
        const secs = Math.max(1, Math.round(timeoutMs / 1000));
        throw new AiApiError(
          `AI backend (${endpoint}) did not respond within ${secs}s. Check if the Render server is running or update Server URL.`,
          { status: 504, code: 'TIMEOUT' },
        );
      }
      throw err;
    }

    let rawText: string;
    try {
      rawText = await res.text();
    } catch (err) {
      if (abortLink.didTimeout()) {
        const secs = Math.max(1, Math.round(timeoutMs / 1000));
        throw new AiApiError(
          `AI backend (${endpoint}) timed out after ${secs}s while sending its response.`,
          { status: 504, code: 'TIMEOUT' },
        );
      }
      throw err;
    } finally {
      abortLink.cleanup();
    }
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

  async fetchHealth(
    signal?: AbortSignal,
    timeoutMs: number = DEFAULT_AI_HEALTH_TIMEOUT_MS,
  ): Promise<{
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
    }>('/api/ai/health', { method: 'GET', signal, timeoutMs });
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
  ): Promise<{ ok: true; task: TaskRecord; run?: RunRecord }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/retry-task`, {
      method: 'POST',
      body: { taskId, autoExecute },
      signal,
    });
  }

  async listPendingClientTools(
    runId: string,
    signal?: AbortSignal,
    opts?: { sessionId?: string; reconnect?: boolean },
  ): Promise<{
    ok: true;
    runId: string;
    requests: PendingClientToolRequestClient[];
    serverNowMs?: number;
  }> {
    const params = new URLSearchParams();
    const sid = opts?.sessionId ?? this.clientSessionId;
    if (sid) params.set('sessionId', sid);
    if (opts?.reconnect) params.set('reconnect', 'true');
    const qs = params.toString();
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/client-tools${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        signal,
      },
    );
  }

  async acknowledgeClientTool(
    runId: string,
    requestId: string,
    payload: { nonce: string; sessionId?: string; workspaceId?: string | null },
    signal?: AbortSignal,
  ): Promise<{ ok: true; request: Record<string, unknown>; deduplicated: boolean }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/client-tools/${encodeURIComponent(requestId)}/ack`,
      {
        method: 'POST',
        body: {
          nonce: payload.nonce,
          sessionId: payload.sessionId ?? this.clientSessionId,
          ...(payload.workspaceId !== undefined ? { workspaceId: payload.workspaceId } : {}),
        },
        signal,
      },
    );
  }

  async reportClientToolProgress(
    runId: string,
    requestId: string,
    payload: {
      nonce: string;
      status: 'running' | 'result_pending' | 'waiting_for_device' | 'waiting_for_permission';
      sessionId?: string;
      progressPercent?: number;
      message?: string;
    },
    signal?: AbortSignal,
  ): Promise<{ ok: true; request: Record<string, unknown>; deduplicated: boolean }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/client-tools/${encodeURIComponent(requestId)}/progress`,
      {
        method: 'POST',
        body: {
          nonce: payload.nonce,
          status: payload.status,
          sessionId: payload.sessionId ?? this.clientSessionId,
          ...(payload.progressPercent !== undefined
            ? { progressPercent: payload.progressPercent }
            : {}),
          ...(payload.message !== undefined ? { message: payload.message } : {}),
        },
        signal,
      },
    );
  }

  async cancelClientTool(
    runId: string,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; request: Record<string, unknown> }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/client-tools/${encodeURIComponent(requestId)}/cancel`,
      {
        method: 'POST',
        body: {},
        signal,
      },
    );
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
      sessionId?: string;
      toolVersion?: string;
      deviceContext?: Record<string, unknown>;
      evidenceRefs?: string[];
      resultIdempotencyKey?: string;
      submittedAt?: string;
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    evidenceId: string | null;
    summary: string;
    result: unknown;
    receiptId?: string;
    deduplicated?: boolean;
  }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/client-tools/${encodeURIComponent(requestId)}/result`,
      {
        method: 'POST',
        body: {
          ...payload,
          sessionId: payload.sessionId ?? this.clientSessionId,
        },
        signal,
      },
    );
  }

  async getRunChallenges(
    runId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    runId: string;
    challenges: AgentMessage[];
    memory: TaskMemoryRecord[];
  }> {
    return this.requestJson(`/api/ai/runs/${encodeURIComponent(runId)}/challenges`, {
      method: 'GET',
      signal,
    });
  }

  async listProjectMemory(
    projectId: string,
    opts?: { category?: TaskMemoryCategory; limit?: number },
    signal?: AbortSignal,
  ): Promise<{ ok: true; projectId: string; items: TaskMemoryRecord[] }> {
    const params = new URLSearchParams({ projectId });
    if (opts?.category) params.set('category', opts.category);
    if (opts?.limit) params.set('limit', String(opts.limit));
    return this.requestJson(`/api/ai/memory?${params.toString()}`, {
      method: 'GET',
      signal,
    });
  }

  async saveProjectMemory(
    input: {
      id?: string;
      projectId: string;
      category: TaskMemoryCategory;
      title: string;
      content: string;
      evidenceIds?: string[];
      expiresAt?: string | null;
    },
    signal?: AbortSignal,
  ): Promise<{ ok: true; item: TaskMemoryRecord }> {
    return this.requestJson('/api/ai/memory', {
      method: 'POST',
      body: input,
      signal,
    });
  }

  async deleteProjectMemory(
    memoryId: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; deleted: boolean; id: string }> {
    return this.requestJson(
      `/api/ai/memory/${encodeURIComponent(memoryId)}?projectId=${encodeURIComponent(projectId)}`,
      { method: 'DELETE', signal },
    );
  }

  async getProviderHealth(signal?: AbortSignal): Promise<ProviderHealthResponse> {
    return this.requestJson('/api/ai/provider-health', { method: 'GET', signal });
  }

  async getRunUsage(
    runId: string,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    runId: string;
    summary: ProviderUsageSummary;
    records: ProviderUsageRecord[];
  }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/usage?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', signal },
    );
  }

  async getRunAudit(
    runId: string,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<{ ok: true; runId: string; events: AuditEventRecord[] }> {
    return this.requestJson(
      `/api/ai/runs/${encodeURIComponent(runId)}/audit?limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET', signal },
    );
  }

  async listAuditTrail(
    limit = 100,
    signal?: AbortSignal,
  ): Promise<{ ok: true; events: AuditEventRecord[] }> {
    return this.requestJson(`/api/ai/audit?limit=${encodeURIComponent(String(limit))}`, {
      method: 'GET',
      signal,
    });
  }

  async listChangesets(
    params?: { runId?: string; repoKey?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<{ ok: true; changesets: CodeChangesetRecord[] }> {
    const query = new URLSearchParams();
    if (params?.runId) query.set('runId', params.runId);
    if (params?.repoKey) query.set('repoKey', params.repoKey);
    if (typeof params?.limit === 'number') query.set('limit', String(params.limit));
    const qs = query.toString();
    return this.requestJson(`/api/ai/changesets${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      signal,
    });
  }

  async createChangeset(
    input: CreateChangesetInput,
    signal?: AbortSignal,
  ): Promise<{ ok: true; changeset: CodeChangesetRecord }> {
    return this.requestJson('/api/ai/changesets', {
      method: 'POST',
      body: input,
      signal,
    });
  }

  async getChangeset(
    changesetId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; changeset: CodeChangesetRecord }> {
    return this.requestJson(`/api/ai/changesets/${encodeURIComponent(changesetId)}`, {
      method: 'GET',
      signal,
    });
  }

  async transitionChangeset(
    changesetId: string,
    body: TransitionChangesetInput,
    signal?: AbortSignal,
  ): Promise<{ ok: true; changeset: CodeChangesetRecord }> {
    return this.requestJson(
      `/api/ai/changesets/${encodeURIComponent(changesetId)}/transition`,
      {
        method: 'POST',
        body,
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

const SERIAL_CLIENT_MUTATING_TOOLS = new Set<string>([
  'select_project',
  'run_artifact_extraction',
  'run_decompilation',
  'sync_live_update_preview',
  'write_working_copy_file',
  'patch_working_copy_file',
  'restore_working_copy_revision',
  'native_stage_snapshot',
  'native_disassemble_dex',
  'native_assemble_smali',
  'native_package_apk',
  'native_zipalign_apk',
  'native_generate_keystore_key',
  'native_sign_apk',
  'native_compile_resources',
  'native_link_resources',
]);

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableDeliveryError(err: unknown): boolean {
  if (err instanceof AiApiError) {
    if (err.status === 429 || (typeof err.status === 'number' && err.status >= 500)) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Fetches pending client_indexeddb/Android tool requests for a run:
 * 1. Validates expiry, workspace binding, and required capabilities.
 * 2. Acknowledges receipt BEFORE executing.
 * 3. Reports running and result_pending progress transitions.
 * 4. Executes read-only requests in parallel and mutating requests sequentially.
 * 5. Submits nonce-verified results with idempotency key and bounded retries.
 */
export async function drainPendingClientTools(params: {
  client: MultiAgentApiClient;
  runId: string;
  toolRunner: LocalToolRunnerFn;
  handledIds?: Set<string>;
  signal?: AbortSignal;
  activeWorkspaceId?: string | null;
  availableCapabilities?: ReadonlySet<string>;
  toolVersion?: string;
  deviceContext?: Record<string, unknown>;
  maxResultRetries?: number;
  retryDelayMs?: number;
  nowMs?: () => number;
  onRequestError?: (toolName: string, message: string) => void;
}): Promise<DrainClientToolsOutcome> {
  const { client, runId, toolRunner, signal } = params;
  const handled = params.handledIds ?? new Set<string>();
  const nowMsFn = params.nowMs ?? (() => Date.now());
  const maxResultRetries = Math.max(0, Math.min(5, params.maxResultRetries ?? 2));
  const retryDelayMs = Math.max(0, params.retryDelayMs ?? 150);
  const listResp = await client.listPendingClientTools(runId, signal);
  const requests = listResp.requests;
  const serverClockOffsetMs =
    !params.nowMs &&
    typeof listResp.serverNowMs === 'number' &&
    Number.isFinite(listResp.serverNowMs)
      ? listResp.serverNowMs - nowMsFn()
      : 0;
  const effectiveNowMs = () => nowMsFn() + serverClockOffsetMs;

  let executed = 0;
  let failed = 0;
  let skipped = 0;

  const readOnlyBatch: PendingClientToolRequestClient[] = [];
  const serialBatch: PendingClientToolRequestClient[] = [];

  for (const req of requests) {
    if (signal?.aborted) break;
    if (handled.has(req.requestId)) {
      skipped += 1;
      continue;
    }
    // Never silently execute requests expired relative to the server clock
    if (Number.isFinite(req.expiresAtMs) && effectiveNowMs() > req.expiresAtMs) {
      handled.add(req.requestId);
      skipped += 1;
      continue;
    }
    // Check workspace match before acknowledging/executing
    if (
      params.activeWorkspaceId !== undefined &&
      req.workspaceId &&
      req.workspaceId !== params.activeWorkspaceId
    ) {
      handled.add(req.requestId);
      skipped += 1;
      continue;
    }
    // Report waiting_for_permission if a required native capability is unavailable
    if (
      params.availableCapabilities &&
      req.requiredCapability &&
      !params.availableCapabilities.has(req.requiredCapability)
    ) {
      if (typeof client.reportClientToolProgress === 'function') {
        await client
          .reportClientToolProgress(
            runId,
            req.requestId,
            {
              nonce: req.nonce,
              status: 'waiting_for_permission',
              message: `Waiting for device capability: ${req.requiredCapability}`,
            },
            signal,
          )
          .catch(() => {});
      }
      skipped += 1;
      continue;
    }

    handled.add(req.requestId);
    if (SERIAL_CLIENT_MUTATING_TOOLS.has(req.toolName)) {
      serialBatch.push(req);
    } else {
      readOnlyBatch.push(req);
    }
  }

  const submitWithRetry = async (
    req: PendingClientToolRequestClient,
    payload: Parameters<MultiAgentApiClient['submitClientToolResult']>[2],
  ) => {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= maxResultRetries; attempt += 1) {
      try {
        await client.submitClientToolResult(runId, req.requestId, payload, signal);
        return;
      } catch (err) {
        lastErr = err;
        if (attempt >= maxResultRetries || signal?.aborted || !isRetryableDeliveryError(err)) {
          throw err;
        }
        await sleepMs(retryDelayMs * (attempt + 1));
      }
    }
    throw lastErr;
  };

  const isReconnectableAuthMismatch = (err: unknown): boolean =>
    err instanceof AiApiError &&
    err.status === 403 &&
    (err.code === 'SESSION_MISMATCH' || err.code === 'INVALID_NONCE');

  const rebindNonceOnce = async (
    currentReq: PendingClientToolRequestClient,
  ): Promise<PendingClientToolRequestClient | null> => {
    try {
      const refreshed = await client.listPendingClientTools(runId, signal, { reconnect: true });
      const found = refreshed.requests.find((r) => r.requestId === currentReq.requestId);
      return found ?? null;
    } catch {
      return null;
    }
  };

  const runSingle = async (initialReq: PendingClientToolRequestClient) => {
    if (signal?.aborted) return;
    let req = initialReq;
    let attemptedReconnect = false;
    const sessionId =
      typeof client.getClientSessionId === 'function' ? client.getClientSessionId() : undefined;
    let resultIdempotencyKey = `res_${req.requestId}_${req.nonce.slice(0, 8)}`;

    // Acknowledge receipt before executing (with one bounded reconnect on stale session/nonce)
    if (typeof client.acknowledgeClientTool === 'function') {
      const sendAck = (target: PendingClientToolRequestClient) =>
        client.acknowledgeClientTool(
          runId,
          target.requestId,
          {
            nonce: target.nonce,
            ...(sessionId ? { sessionId } : {}),
            ...(params.activeWorkspaceId !== undefined
              ? { workspaceId: params.activeWorkspaceId }
              : {}),
          },
          signal,
        );
      try {
        await sendAck(req);
      } catch (err) {
        if (isReconnectableAuthMismatch(err) && !attemptedReconnect) {
          attemptedReconnect = true;
          const rebound = await rebindNonceOnce(req);
          if (rebound) {
            req = rebound;
            resultIdempotencyKey = `res_${req.requestId}_${req.nonce.slice(0, 8)}`;
            try {
              await sendAck(req);
            } catch (retryErr) {
              if (
                retryErr instanceof AiApiError &&
                (retryErr.status === 403 || retryErr.status === 404 || retryErr.status === 409)
              ) {
                params.onRequestError?.(
                  req.toolName,
                  `Tool "${req.toolName}" ack rejected after reconnect (${retryErr.code}): ${retryErr.message}`,
                );
                skipped += 1;
                return;
              }
              if (isRetryableDeliveryError(retryErr)) {
                handled.delete(req.requestId);
                skipped += 1;
                return;
              }
            }
          } else {
            params.onRequestError?.(
              req.toolName,
              `Tool "${req.toolName}" session mismatch could not be refreshed.`,
            );
            skipped += 1;
            return;
          }
        } else if (
          err instanceof AiApiError &&
          (err.status === 403 || err.status === 404 || err.status === 409)
        ) {
          params.onRequestError?.(
            req.toolName,
            `Tool "${req.toolName}" ack rejected (${err.code}): ${err.message}`,
          );
          skipped += 1;
          return;
        } else if (isRetryableDeliveryError(err)) {
          // Allow the next poll cycle to retry transient network/5xx ack errors
          handled.delete(req.requestId);
          skipped += 1;
          return;
        }
      }
    }

    if (typeof client.reportClientToolProgress === 'function') {
      await client
        .reportClientToolProgress(
          runId,
          req.requestId,
          {
            nonce: req.nonce,
            status: 'running',
            ...(sessionId ? { sessionId } : {}),
            progressPercent: 10,
          },
          signal,
        )
        .catch(() => {});
    }

    const startedMs = nowMsFn();
    let lastHeartbeatSentMs = startedMs;
    let lastHeartbeatPct = 10;
    const emitProgress = (message: string, progressPercent?: number) => {
      if (typeof client.reportClientToolProgress !== 'function') return;
      const now = nowMsFn();
      const clampedPct =
        typeof progressPercent === 'number' && Number.isFinite(progressPercent)
          ? Math.max(10, Math.min(94, Math.round(progressPercent)))
          : lastHeartbeatPct;
      if (now - lastHeartbeatSentMs < 1_500 && clampedPct - lastHeartbeatPct < 5) {
        return;
      }
      lastHeartbeatSentMs = now;
      lastHeartbeatPct = clampedPct;
      void client
        .reportClientToolProgress(
          runId,
          req.requestId,
          {
            nonce: req.nonce,
            status: 'running',
            ...(sessionId ? { sessionId } : {}),
            progressPercent: clampedPct,
            message: redactPotentialSecrets(message).slice(0, 280),
          },
          signal,
        )
        .catch(() => {});
    };
    const keepaliveIntervalMs = Math.max(10_000, 20_000);
    const keepaliveTimer =
      typeof client.reportClientToolProgress === 'function'
        ? setInterval(() => {
            if (signal?.aborted) return;
            const now = nowMsFn();
            if (now - lastHeartbeatSentMs < keepaliveIntervalMs - 2_000) return;
            lastHeartbeatSentMs = now;
            void client
              .reportClientToolProgress(
                runId,
                req.requestId,
                {
                  nonce: req.nonce,
                  status: 'running',
                  ...(sessionId ? { sessionId } : {}),
                  progressPercent: lastHeartbeatPct,
                  message: `Still running ${req.toolName}…`,
                },
                signal,
              )
              .catch(() => {});
          }, keepaliveIntervalMs)
        : null;
    try {
      const outcome = await toolRunner(req.toolName, req.arguments, signal, emitProgress);
      const durationMs = Math.max(0, nowMsFn() - startedMs);

      if (keepaliveTimer !== null) clearInterval(keepaliveTimer);

      if (typeof client.reportClientToolProgress === 'function') {
        await client
          .reportClientToolProgress(
            runId,
            req.requestId,
            { nonce: req.nonce, status: 'result_pending', progressPercent: 95 },
            signal,
          )
          .catch(() => {});
      }

      await submitWithRetry(req, {
        nonce: req.nonce,
        ok: outcome.ok,
        summary: redactPotentialSecrets(outcome.summary),
        result: outcome.data,
        sourceReference: outcome.sourceReference,
        durationMs,
        ...(sessionId ? { sessionId } : {}),
        ...(params.toolVersion ? { toolVersion: params.toolVersion } : {}),
        ...(params.deviceContext ? { deviceContext: params.deviceContext } : {}),
        evidenceRefs: outcome.sourceReference ? [outcome.sourceReference] : [],
        resultIdempotencyKey,
        submittedAt: new Date(nowMsFn()).toISOString(),
      });
      if (outcome.ok) executed += 1;
      else failed += 1;
    } catch (err) {
      const durationMs = Math.max(0, nowMsFn() - startedMs);
      const safeErr = redactPotentialSecrets(
        err instanceof Error ? err.message : 'Local tool execution failed.',
      );
      await submitWithRetry(req, {
        nonce: req.nonce,
        ok: false,
        summary: `${req.toolName} failed: ${safeErr}`,
        error: safeErr,
        durationMs,
        ...(sessionId ? { sessionId } : {}),
        ...(params.toolVersion ? { toolVersion: params.toolVersion } : {}),
        ...(params.deviceContext ? { deviceContext: params.deviceContext } : {}),
        resultIdempotencyKey,
        submittedAt: new Date(nowMsFn()).toISOString(),
      });
      failed += 1;
    } finally {
      if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
    }
  };

  if (readOnlyBatch.length > 0) {
    await Promise.all(readOnlyBatch.map((req) => runSingle(req)));
  }
  for (const req of serialBatch) {
    if (signal?.aborted) break;
    await runSingle(req);
  }

  return { executed, failed, skipped };
}

export interface MultiAgentPollerOptions {
  client: MultiAgentApiClient;
  runId: string;
  toolRunner?: LocalToolRunnerFn;
  activeWorkspaceId?: string | null;
  availableCapabilities?: ReadonlySet<string>;
  toolVersion?: string;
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

      opts.onSnapshot(snapshot, eventsResp.events);

      if (opts.toolRunner && snapshot.pendingClientTools.length > 0) {
        const hasUnhandled = snapshot.pendingClientTools.some((t) => !handledToolIds.has(t.requestId));
        if (hasUnhandled) {
          void drainPendingClientTools({
            client: opts.client,
            runId: opts.runId,
            toolRunner: opts.toolRunner,
            handledIds: handledToolIds,
            signal: opts.signal,
            activeWorkspaceId: opts.activeWorkspaceId,
            availableCapabilities: opts.availableCapabilities,
            toolVersion: opts.toolVersion,
            nowMs,
            onRequestError: (toolName, message) => {
              if (!stopped && !opts.signal?.aborted) {
                opts.onError?.(new Error(`${toolName}: ${message}`));
              }
            },
          }).catch((err) => {
            if (!stopped && !opts.signal?.aborted) {
              opts.onError?.(err instanceof Error ? err : new Error(String(err)));
            }
          });
        }
      }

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
