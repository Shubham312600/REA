import {
  AiApiError,
  DEFAULT_MULTI_AGENT_REQUEST_TIMEOUT_MS,
  createFetchTimeoutSignal,
  parseAiJsonResponse,
  resolveAiApiUrl,
} from '../reaAgentClient.ts';
import { redactPotentialSecrets } from '../reaAgentTools.ts';

export type WarRoomFreshness = 'live' | 'stale' | 'offline';
export type WarRoomNodeType = 'core_agent' | 'worker' | 'service';
export type WarRoomAlertSeverity = 'info' | 'warning' | 'error' | 'critical';
export type WarRoomAlertStatus = 'open' | 'acknowledged' | 'resolved';

export interface WarRoomPresenceNodeClient {
  nodeId: string;
  nodeType: WarRoomNodeType;
  label: string;
  department: string | null;
  roleId: string | null;
  presenceState: string;
  dataFreshness: WarRoomFreshness;
  lastHeartbeatAt: string | null;
  ageMs: number | null;
  currentRunId: string | null;
  currentTaskId: string | null;
  activeLeaseCount: number;
  providerState: string | null;
}

export interface WarRoomCommunicationEdgeClient {
  from: string;
  to: string;
  messageCount: number;
  lastMessageAt: string;
  lastMessageType: string;
}

export interface WarRoomEventClient {
  eventId: string;
  seq: number;
  cursor: string;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  deliveryStatus: string;
  createdAt: string;
}

export interface WarRoomConversationSummaryClient {
  conversationId: string;
  projectId: string;
  participants: string[];
  messageCount: number;
  lastMessageAt: string;
  lastSender: string;
  lastMessageType: string;
}

export interface WarRoomConversationMessageClient {
  messageId: string;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  fromIdentity: string;
  toIdentity: string;
  messageType: string;
  correlationId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface WarRoomTaskNodeClient {
  taskId: string;
  runId: string;
  parentTaskId: string | null;
  title: string;
  assignedRoleId?: string | null;
  assignedWorkerId?: string | null;
  assignedAgent?: string | null;
  status: string;
  priority?: string;
  dependsOn: string[];
  depth?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface WarRoomAlertClient {
  alertId: string;
  ownerId: string;
  projectId: string;
  dedupKey: string;
  category: string;
  severity: WarRoomAlertSeverity;
  title: string;
  message: string;
  sourceType: string | null;
  sourceId: string | null;
  occurrenceCount: number;
  status: WarRoomAlertStatus;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface WarRoomAlertSummaryClient {
  totalOpen: number;
  totalAcknowledged: number;
  totalResolved: number;
  bySeverity: Record<WarRoomAlertSeverity, number>;
}

export interface WarRoomMetricsClient {
  runsTotal: number;
  tasksTotal: number;
  tasksCompleted: number;
  tasksBlocked: number;
  tasksRunning: number;
  messagesTotal: number;
  conversationsTotal: number;
  swarmsActive: number;
  blackboardEntries: number;
  workspacesActive: number;
  leasesActive: number;
  leasesExpired: number;
  transactionsTotal: number;
  pendingApprovals: number;
  deadLetters: number;
  openAlerts: number;
  criticalAlerts: number;
  missionsTotal: number;
  activeSubscribers: number;
}

export interface WarRoomSnapshotClient {
  schemaVersion: 1;
  projectId: string;
  generatedAt: string;
  highWatermarkCursor: string | null;
  isEmpty: boolean;
  emptyNotice: string | null;
  presence: WarRoomPresenceNodeClient[];
  communicationEdges: WarRoomCommunicationEdgeClient[];
  tasks: WarRoomTaskNodeClient[];
  conversations: WarRoomConversationSummaryClient[];
  pendingApprovalsCount: number;
  deadLetters: WarRoomEventClient[];
  alerts: WarRoomAlertClient[];
  alertSummary: WarRoomAlertSummaryClient;
  recentEvents: WarRoomEventClient[];
  metrics: WarRoomMetricsClient;
  workspaces?: Array<Record<string, unknown>>;
  leases?: Array<Record<string, unknown>>;
  transactions?: Array<Record<string, unknown>>;
  blockingQuestions?: Array<Record<string, unknown>>;
  changeImpactAlerts?: Array<Record<string, unknown>>;
  regressions?: Array<Record<string, unknown>>;
  missions?: Array<Record<string, unknown>>;
  blackboardEntries?: Array<Record<string, unknown>>;
}

export function formatRelativeAge(isoOrNull: string | null, nowMs = Date.now()): string {
  if (!isoOrNull) return 'Never';
  const parsed = Date.parse(isoOrNull);
  if (Number.isNaN(parsed)) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function filterWarRoomEvents(
  events: WarRoomEventClient[],
  query: string,
  eventTypeFilter: string,
): WarRoomEventClient[] {
  const q = query.trim().toLowerCase();
  return events.filter((ev) => {
    if (eventTypeFilter !== 'all' && ev.eventType !== eventTypeFilter) return false;
    if (!q) return true;
    const hay = `${ev.eventType} ${ev.eventId} ${ev.taskId ?? ''} ${ev.runId ?? ''} ${JSON.stringify(ev.payload)}`.toLowerCase();
    return hay.includes(q);
  });
}

export function filterWarRoomTasks(
  tasks: WarRoomTaskNodeClient[],
  query: string,
  statusFilter: string,
): WarRoomTaskNodeClient[] {
  const q = query.trim().toLowerCase();
  return tasks.filter((t) => {
    if (statusFilter !== 'all' && t.status.toUpperCase() !== statusFilter.toUpperCase()) {
      return false;
    }
    if (!q) return true;
    const hay = `${t.title} ${t.taskId} ${t.assignedRoleId ?? ''} ${t.assignedWorkerId ?? ''} ${t.assignedAgent ?? ''}`.toLowerCase();
    return hay.includes(q);
  });
}

export interface WarRoomClientOptions {
  getAuthToken?: () => Promise<string | null>;
}

/**
 * Lightweight client for Batch 15 War Room backend read-models, presence,
 * conversations, and deduplicated alerts mounted under /api/ai.
 */
export class WarRoomApiClient {
  private readonly getAuthToken?: () => Promise<string | null>;

  constructor(opts: WarRoomClientOptions = {}) {
    this.getAuthToken = opts.getAuthToken;
  }

  private async requestJson<T>(
    endpoint: string,
    opts: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = { method: 'GET' },
  ): Promise<T> {
    const url = resolveAiApiUrl(endpoint);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.getAuthToken) {
      const token = await this.getAuthToken().catch(() => null);
      if (token) headers['Authorization'] = `Bearer ${token}`;
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const abortLink = createFetchTimeoutSignal(DEFAULT_MULTI_AGENT_REQUEST_TIMEOUT_MS, opts.signal);
    let res: Response;
    let rawText = '';
    try {
      res = await fetch(url, {
        method: opts.method,
        headers,
        credentials: 'include',
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: abortLink.signal,
      });
      rawText = await res.text();
    } finally {
      abortLink.cleanup();
    }

    const parsed = parseAiJsonResponse<
      T & { ok?: boolean; code?: string; message?: string; reason?: string }
    >(rawText, res.headers.get('content-type'), endpoint);
    if (!parsed.ok || !parsed.data) {
      throw new AiApiError(
        redactPotentialSecrets(parsed.error || `Request failed with HTTP ${res.status}.`),
        { status: res.status },
      );
    }
    if (!res.ok || parsed.data.ok === false) {
      throw new AiApiError(
        redactPotentialSecrets(
          parsed.data.message || parsed.data.reason || `Request failed with HTTP ${res.status}.`,
        ),
        { status: res.status, code: parsed.data.code },
      );
    }
    return parsed.data;
  }

  async getSnapshot(
    projectId: string,
    eventLimit = 50,
    signal?: AbortSignal,
  ): Promise<WarRoomSnapshotClient> {
    const data = await this.requestJson<{ ok: true; snapshot: WarRoomSnapshotClient }>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/snapshot?eventLimit=${eventLimit}`,
      { method: 'GET', signal },
    );
    return data.snapshot;
  }

  async getEvents(
    projectId: string,
    afterCursor?: string | null,
    limit = 50,
    signal?: AbortSignal,
  ): Promise<{
    events: WarRoomEventClient[];
    nextCursor: string | null;
    hasMore: boolean;
    historyGap: boolean;
  }> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (afterCursor) qs.set('after', afterCursor);
    const data = await this.requestJson<{
      ok: true;
      events: WarRoomEventClient[];
      nextCursor: string | null;
      hasMore: boolean;
      historyGap: boolean;
    }>(`/api/ai/projects/${encodeURIComponent(projectId)}/war-room/events?${qs.toString()}`, {
      method: 'GET',
      signal,
    });
    return {
      events: data.events,
      nextCursor: data.nextCursor,
      hasMore: data.hasMore,
      historyGap: data.historyGap,
    };
  }

  async getConversationMessages(
    conversationId: string,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<WarRoomConversationMessageClient[]> {
    const data = await this.requestJson<{
      ok: true;
      messages: WarRoomConversationMessageClient[];
    }>(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}/messages?limit=${limit}`,
      { method: 'GET', signal },
    );
    return data.messages;
  }

  async sendConversationMessage(input: {
    conversationId: string;
    projectId: string;
    toIdentity: string;
    text: string;
    taskId?: string;
    signal?: AbortSignal;
  }): Promise<WarRoomConversationMessageClient> {
    const data = await this.requestJson<{
      ok: true;
      message: WarRoomConversationMessageClient;
    }>(`/api/ai/conversations/${encodeURIComponent(input.conversationId)}/messages`, {
      method: 'POST',
      body: {
        projectId: input.projectId,
        toIdentity: input.toIdentity,
        text: input.text,
        ...(input.taskId ? { taskId: input.taskId } : {}),
      },
      signal: input.signal,
    });
    return data.message;
  }

  async acknowledgeAlert(projectId: string, alertId: string): Promise<WarRoomAlertClient> {
    const data = await this.requestJson<{ ok: true; alert: WarRoomAlertClient }>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/alerts/${encodeURIComponent(alertId)}/acknowledge`,
      { method: 'POST' },
    );
    return data.alert;
  }

  async resolveAlert(
    projectId: string,
    alertId: string,
    resolutionNote?: string,
  ): Promise<WarRoomAlertClient> {
    const data = await this.requestJson<{ ok: true; alert: WarRoomAlertClient }>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/alerts/${encodeURIComponent(alertId)}/resolve`,
      { method: 'POST', body: { resolutionNote } },
    );
    return data.alert;
  }

  async getMetrics(projectId: string, signal?: AbortSignal): Promise<WarRoomMetricsClient> {
    const data = await this.requestJson<{ ok: true; metrics: WarRoomMetricsClient }>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/metrics`,
      { method: 'GET', signal },
    );
    return data.metrics;
  }

  async exportSnapshot(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const data = await this.requestJson<Record<string, unknown>>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/export`,
      { method: 'GET', signal },
    );
    return data;
  }

  async getPresence(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<{
    nodes: WarRoomPresenceNodeClient[];
    communicationEdges: WarRoomCommunicationEdgeClient[];
  }> {
    const data = await this.requestJson<{
      ok: true;
      nodes: WarRoomPresenceNodeClient[];
      communicationEdges: WarRoomCommunicationEdgeClient[];
    }>(`/api/ai/projects/${encodeURIComponent(projectId)}/agents/presence`, {
      method: 'GET',
      signal,
    });
    return { nodes: data.nodes, communicationEdges: data.communicationEdges };
  }

  async getConversations(
    projectId: string,
    limit = 50,
    signal?: AbortSignal,
  ): Promise<WarRoomConversationSummaryClient[]> {
    const data = await this.requestJson<{
      ok: true;
      conversations: WarRoomConversationSummaryClient[];
    }>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/conversations?limit=${limit}`,
      { method: 'GET', signal },
    );
    return data.conversations;
  }

  async getAlertRules(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<{
    categories: string[];
    severities: WarRoomAlertSeverity[];
    rules: WarRoomAlertRuleClient[];
  }> {
    const data = await this.requestJson<{
      ok: true;
      categories: string[];
      severities: WarRoomAlertSeverity[];
      rules: WarRoomAlertRuleClient[];
    }>(`/api/ai/projects/${encodeURIComponent(projectId)}/war-room/alert-rules`, {
      method: 'GET',
      signal,
    });
    return { categories: data.categories, severities: data.severities, rules: data.rules };
  }

  async upsertAlertRule(
    projectId: string,
    rule: { category: string; severity: WarRoomAlertSeverity; enabled: boolean; threshold?: number },
  ): Promise<WarRoomAlertRuleClient> {
    const data = await this.requestJson<{ ok: true; rule: WarRoomAlertRuleClient }>(
      `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/alert-rules`,
      { method: 'POST', body: rule },
    );
    return data.rule;
  }

  async getMissions(
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<Array<Record<string, unknown>>> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const data = await this.requestJson<{ ok: true; missions: Array<Record<string, unknown>> }>(
      `/api/ai/workforce/missions${qs}`,
      { method: 'GET', signal },
    );
    return data.missions;
  }

  async createMission(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const data = await this.requestJson<{ ok: true; mission: Record<string, unknown> }>(
      '/api/ai/workforce/missions',
      { method: 'POST', body: input },
    );
    return data.mission;
  }

  async missionAction(
    missionId: string,
    action: 'approve' | 'advance' | 'pause' | 'resume' | 'replan' | 'complete' | 'cancel',
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const data = await this.requestJson<{ ok: true; mission: Record<string, unknown> }>(
      `/api/ai/workforce/missions/${encodeURIComponent(missionId)}/${action}`,
      { method: 'POST', body: body ?? {} },
    );
    return data.mission;
  }

  async getWorkspaces(
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<Array<Record<string, unknown>>> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const data = await this.requestJson<{ ok: true; workspaces: Array<Record<string, unknown>> }>(
      `/api/ai/workforce/workspaces${qs}`,
      { method: 'GET', signal },
    );
    return data.workspaces;
  }

  async getLeases(
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<Array<Record<string, unknown>>> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const data = await this.requestJson<{ ok: true; leases: Array<Record<string, unknown>> }>(
      `/api/ai/workforce/leases${qs}`,
      { method: 'GET', signal },
    );
    return data.leases;
  }

  async reconcileLeases(projectId?: string): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>('/api/ai/workforce/leases/reconcile', {
      method: 'POST',
      body: projectId ? { projectId } : {},
    });
  }

  async getTransactions(
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<Array<Record<string, unknown>>> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const data = await this.requestJson<{ ok: true; transactions: Array<Record<string, unknown>> }>(
      `/api/ai/workforce/transactions${qs}`,
      { method: 'GET', signal },
    );
    return data.transactions;
  }

  async getSwarms(
    runId?: string,
    signal?: AbortSignal,
  ): Promise<Array<Record<string, unknown>>> {
    const qs = runId ? `?runId=${encodeURIComponent(runId)}` : '';
    const data = await this.requestJson<{ ok: true; swarms: Array<Record<string, unknown>> }>(
      `/api/ai/workforce/swarms${qs}`,
      { method: 'GET', signal },
    );
    return data.swarms;
  }

  async getBlackboard(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<{ entries: Array<Record<string, unknown>>; summary: Record<string, unknown> }> {
    const data = await this.requestJson<{
      ok: true;
      entries: Array<Record<string, unknown>>;
      summary: Record<string, unknown>;
    }>(`/api/ai/workforce/blackboard?projectId=${encodeURIComponent(projectId)}`, {
      method: 'GET',
      signal,
    });
    return { entries: data.entries, summary: data.summary };
  }

  async getMemories(
    projectId: string,
    opts?: { query?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams({ projectId });
    if (opts?.query) qs.set('q', opts.query);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    return this.requestJson<Record<string, unknown>>(`/api/ai/workforce/memory?${qs.toString()}`, {
      method: 'GET',
      signal,
    });
  }

  async getRepositoryDrift(
    repoKey: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const data = await this.requestJson<{ ok: true; report: Record<string, unknown> }>(
      `/api/ai/repository/drift?repoKey=${encodeURIComponent(repoKey)}`,
      { method: 'GET', signal },
    );
    return data.report;
  }

  async searchRepository(
    repoKey: string,
    query: string,
    limit = 25,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams({ repoKey, q: query, limit: String(limit) });
    return this.requestJson<Record<string, unknown>>(`/api/ai/repository/search?${qs.toString()}`, {
      method: 'GET',
      signal,
    });
  }

  async previewSemanticRename(input: SemanticRenamePreviewInputClient): Promise<SemanticRenamePreviewClient> {
    const url = resolveAiApiUrl('/api/ai/workforce/repo/rename-preview');
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (this.getAuthToken) {
      const token = await this.getAuthToken().catch(() => null);
      if (token) headers['Authorization'] = `Bearer ${token}`;
    }
    const abortLink = createFetchTimeoutSignal(DEFAULT_MULTI_AGENT_REQUEST_TIMEOUT_MS);
    let res: Response;
    let rawText = '';
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify(input),
        signal: abortLink.signal,
      });
      rawText = await res.text();
    } finally {
      abortLink.cleanup();
    }
    const parsed = parseAiJsonResponse<
      SemanticRenamePreviewClient & { message?: string }
    >(rawText, res.headers.get('content-type'), '/api/ai/workforce/repo/rename-preview');
    if (!parsed.ok || !parsed.data) {
      throw new AiApiError(
        redactPotentialSecrets(parsed.error || `Request failed with HTTP ${res.status}.`),
        { status: res.status },
      );
    }
    if (res.status === 401 || res.status === 403 || res.status >= 500) {
      throw new AiApiError(
        redactPotentialSecrets(parsed.data.message || parsed.data.reason || `Request failed with HTTP ${res.status}.`),
        { status: res.status, code: parsed.data.code },
      );
    }
    return parsed.data;
  }

  async generateCandidateTests(input: {
    sourcePath: string;
    sourceContent?: string;
    acceptanceCriteria?: string[];
    uncoveredBranches?: string[];
    bugHistory?: Array<{ id: string; summary: string; reproHint?: string }>;
    targetKind?: 'unit' | 'integration' | 'contract' | 'ui' | 'regression';
    maxCandidates?: number;
  }): Promise<TestGenerationReportClient> {
    const data = await this.requestJson<{ ok: true; report: TestGenerationReportClient }>(
      '/api/ai/workforce/tests/generate',
      { method: 'POST', body: input },
    );
    return data.report;
  }

  async auditSupplyChain(input: {
    packageJsonContent: string;
    previousPackageJsonContent?: string;
    lockfileNames?: string[];
    gradleFiles?: Array<{ path: string; content: string }>;
    advisories?: Array<{
      packageName: string;
      severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
      id: string;
      summary: string;
      fixedVersion?: string;
    }>;
    licenseInventory?: Record<string, string>;
    approvedLicenses?: string[];
    enableLiveAdvisories?: boolean;
  }): Promise<SupplyChainAuditReportClient> {
    const data = await this.requestJson<{ ok: boolean; report: SupplyChainAuditReportClient }>(
      '/api/ai/workforce/supply-chain/audit',
      { method: 'POST', body: input },
    );
    return data.report;
  }

  async investigateBuildFailure(
    input: { command: string; environment?: string; rawLog: string },
    signal?: AbortSignal,
  ): Promise<WarRoomBuildInvestigationClient> {
    const data = await this.requestJson<{ ok: true; report: WarRoomBuildInvestigationClient }>(
      '/api/ai/workforce/build/investigate',
      { method: 'POST', body: input, signal },
    );
    return data.report;
  }

  async ingestBuildEvent(
    input: WarRoomBuildEventInputClient,
    signal?: AbortSignal,
  ): Promise<{
    result: WarRoomBuildEventResultClient;
    readModel: WarRoomBuildReadModelSummaryClient;
  }> {
    const data = await this.requestJson<{
      ok: true;
      result: WarRoomBuildEventResultClient;
      readModel: WarRoomBuildReadModelSummaryClient;
    }>('/api/ai/workforce/build/events', {
      method: 'POST',
      body: {
        projectId: input.projectId,
        job: input.job,
        ...(input.rawFailureLog ? { rawFailureLog: redactPotentialSecrets(input.rawFailureLog) } : {}),
      },
      signal,
    });
    return { result: data.result, readModel: data.readModel };
  }

  async getBuildSummary(
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<WarRoomBuildSummaryClient> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return this.requestJson<WarRoomBuildSummaryClient>(
      `/api/ai/workforce/build/summary${qs}`,
      { method: 'GET', signal },
    );
  }

  streamProjectEvents(
    projectId: string,
    options: Omit<WarRoomEventStreamOptions, 'endpoint' | 'getAuthToken'>,
  ): WarRoomEventStreamHandle {
    return connectWarRoomEventStream({
      ...options,
      endpoint: `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/stream`,
      getAuthToken: this.getAuthToken,
    });
  }
}

export interface SemanticRenamePreviewInputClient {
  files: Array<{ path: string; content: string }>;
  targetFile: string;
  symbolName: string;
  newName: string;
  line?: number;
  column?: number;
  allowGenerated?: boolean;
}

export interface SemanticRenamePreviewClient {
  ok: boolean;
  code: string;
  reason: string;
  targetFile: string;
  oldName: string;
  newName: string;
  totalEdits: number;
  files: Array<{
    filePath: string;
    editCount: number;
    edits: Array<{
      filePath: string;
      line: number;
      column: number;
      oldText: string;
      newText: string;
      isDefinition: boolean;
      previewLine: string;
    }>;
    updatedContent: string;
  }>;
  skippedGeneratedFiles: string[];
  diagnostics: string[];
  validationStatus: 'clean' | 'warnings' | 'blocked';
  parserEngine: 'typescript_ast';
}

export interface TestGenerationReportClient {
  sourcePath: string;
  suggestedTestPath: string;
  discoveredSymbols: string[];
  branchCount: number;
  candidates: Array<{
    id: string;
    title: string;
    category: string;
    suggestedTestPath: string;
    targetSymbol: string | null;
    rationale: string;
    reviewStatus: 'requires_review';
    verified: false;
    assertionAudit: { meaningful: boolean; warnings: string[] };
    code: string;
  }>;
  warnings: string[];
  disclosure: string;
}

export interface SupplyChainAuditReportClient {
  ok: boolean;
  overallRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  totalDirectDependencies: number;
  totalGradleDependencies: number;
  lockfilesDetected: string[];
  findings: Array<{
    id: string;
    ecosystem: string;
    packageName: string;
    specifier: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    category: string;
    message: string;
    proposedAction: string;
    requiresReview: true;
    autoApplyAllowed: false;
  }>;
  proposedUpgrades: Array<{
    packageName: string;
    fromVersion: string;
    toVersion: string;
    isMajor: boolean;
    requiresReview: true;
    autoApplyAllowed: false;
  }>;
  summary: { critical: number; high: number; medium: number; low: number };
  advisorySource?: 'offline_static' | 'live_osv' | 'mixed_osv_and_caller';
  liveAdvisoryStatus?: 'disabled' | 'queried' | 'rate_limited' | 'unavailable';
  liveAdvisoryMeta?: {
    provider: 'osv.dev';
    queriedPackages: number;
    cacheHits: number;
    fetchedAdvisories: number;
    error: string | null;
  };
  disclosure: string;
}

export interface WarRoomMinimalPatchProposalClient {
  proposalId: string;
  targetPath: string | null;
  failureClass: string;
  summary: string;
  rationale: string;
  minimalChangeSteps: string[];
  verificationCommand: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  requiresReview: true;
  autoApplyAllowed: false;
  verified: false;
}

export interface WarRoomBuildInvestigationClient {
  investigationId: string;
  ownerId: string;
  command: string;
  environment: string;
  failureClass: string;
  earliestCausalError: string | null;
  fingerprint: string;
  linkedSymbolsOrPaths: string[];
  hypotheses: Array<{
    title: string;
    evidenceLine: string;
    confidence: 'HIGH' | 'MEDIUM' | 'LOW';
    suggestedAction: string;
  }>;
  proposedPatches: WarRoomMinimalPatchProposalClient[];
  matchingPriorHypotheses: Array<{
    signatureId: string;
    remedySummary: string;
    note: string;
  }>;
  verified: false;
  createdAt: string;
}

export interface WarRoomBuildEventInputClient {
  projectId: string;
  job: Record<string, unknown>;
  rawFailureLog?: string | null;
}

export interface WarRoomBuildEventResultClient {
  status: 'alert_recorded' | 'no_alert' | 'suppressed';
  alert: WarRoomAlertClient | null;
  deduplicated: boolean;
  investigation: WarRoomBuildInvestigationClient | null;
  proposedPatchesCount?: number;
  blackboardEntryId?: string | null;
  blackboardDisputed?: boolean;
  outboxEventId?: string | null;
  outboxCursor?: string | null;
  outboxDeduplicated?: boolean;
  recommendedCoreAgentId: string;
  redacted: true;
  preservesCoreAgentTopology: true;
  summary: string;
}

export interface WarRoomBuildReadModelSummaryClient {
  projectId: string;
  jobId: string;
  jobStatus: string;
  mode: string;
  targetFormat: string;
  verifiedStageCount: number;
  totalStageCount: number;
  installableCandidate: boolean;
  quarantinedArtifactCount: number;
  recommendedCoreAgentId: string;
  openBuildAlerts: number;
  releaseDecision: 'NO-GO' | 'READY_FOR_OWNER_REVIEW';
  externalGatesPending: string[];
}

export interface WarRoomBuildSummaryClient {
  ok: true;
  projectId: string | null;
  openBuildAlerts: number;
  blackboardBuildFacts?: number;
  preservesCoreAgentTopology: true;
  coreAgentCount: number;
  releaseDecision: 'NO-GO' | 'READY_FOR_OWNER_REVIEW';
  externalGatesPending: string[];
}

export interface WarRoomAlertRuleClient {
  category: string;
  severity: WarRoomAlertSeverity;
  enabled: boolean;
  threshold?: number | null;
  updatedAt?: string;
}

export type WarRoomStreamStatus = 'connecting' | 'live' | 'reconnecting' | 'closed' | 'error';

export interface ParsedSseFrame {
  id: string | null;
  event: string;
  data: string;
  retry: number | null;
}

export interface WarRoomHistoryGapPayload {
  afterCursor: string | null;
  earliestRetainedCursor: string | null;
  reason: string;
}

export interface WarRoomStreamReadyPayload {
  projectId: string | null;
  runId: string | null;
  replayedCount: number;
  hasMore: boolean;
  historyGap: boolean;
  nextCursor: string | null;
  earliestRetainedCursor: string | null;
}

/**
 * Pure incremental SSE frame parser supporting arbitrary chunk boundaries,
 * CRLF/LF newlines, multi-line `data:` fields, `id:`, `event:`, `retry:`, and comments.
 */
export function createSseParser(onFrame: (frame: ParsedSseFrame) => void): {
  push: (chunk: string) => void;
  reset: () => void;
} {
  let buffer = '';
  let id: string | null = null;
  let event = 'message';
  let dataLines: string[] = [];
  let retry: number | null = null;

  const flushFrame = () => {
    if (dataLines.length > 0 || id !== null || retry !== null || event !== 'message') {
      onFrame({
        id,
        event,
        data: dataLines.join('\n'),
        retry,
      });
    }
    id = null;
    event = 'message';
    dataLines = [];
    retry = null;
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      flushFrame();
      return;
    }
    if (line.startsWith(':')) {
      return; // SSE heartbeat / comment
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') {
      event = value || 'message';
    } else if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'id') {
      if (!value.includes('\0')) id = value;
    } else if (field === 'retry') {
      const parsed = Number.parseInt(value, 10);
      if (Number.isFinite(parsed) && parsed >= 0) retry = parsed;
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        processLine(line);
        nlIdx = buffer.indexOf('\n');
      }
    },
    reset() {
      buffer = '';
      id = null;
      event = 'message';
      dataLines = [];
      retry = null;
    },
  };
}

export function parseSseFrames(raw: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  const parser = createSseParser((frame) => frames.push(frame));
  parser.push(raw);
  return frames;
}

export function computeReconnectDelayMs(
  attempt: number,
  opts?: { baseMs?: number; maxMs?: number; jitterRatio?: number; randomFn?: () => number },
): number {
  const baseMs = Math.max(100, opts?.baseMs ?? 1_000);
  const maxMs = Math.max(baseMs, opts?.maxMs ?? 30_000);
  const jitterRatio = Math.max(0, Math.min(0.5, opts?.jitterRatio ?? 0.2));
  const randomFn = opts?.randomFn ?? Math.random;
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const jitterSpan = exp * jitterRatio;
  return Math.round(Math.max(baseMs, Math.min(maxMs, exp + (randomFn() * 2 - 1) * jitterSpan)));
}

export interface WarRoomEventStreamOptions {
  endpoint: string;
  initialCursor?: string | null;
  runId?: string | null;
  getAuthToken?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  maxReconnectAttempts?: number;
  randomFn?: () => number;
  signal?: AbortSignal;
  onStatus?: (status: WarRoomStreamStatus, detail?: { attempt: number; error?: string }) => void;
  onReady?: (payload: WarRoomStreamReadyPayload) => void;
  onEvent: (event: WarRoomEventClient) => void;
  onHistoryGap?: (gap: WarRoomHistoryGapPayload) => void;
  onError?: (error: Error, fatal: boolean) => void;
}

export interface WarRoomEventStreamHandle {
  close: () => void;
  getLastCursor: () => string | null;
  getStatus: () => WarRoomStreamStatus;
}

const FATAL_STREAM_STATUSES = new Set([400, 401, 403, 404]);

/**
 * Authenticated fetch-based SSE client supporting `Authorization: Bearer`,
 * `Last-Event-ID` cursor replay across reconnects, gap warnings, bounded
 * event deduplication, and exponential backoff with jitter.
 */
export function connectWarRoomEventStream(
  options: WarRoomEventStreamOptions,
): WarRoomEventStreamHandle {
  const fetchFn = options.fetchImpl ?? fetch;
  const maxAttempts = options.maxReconnectAttempts ?? Infinity;
  let lastCursor: string | null = options.initialCursor ?? null;
  let status: WarRoomStreamStatus = 'connecting';
  let closed = false;
  let activeAbort: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  const seenEventIds = new Set<string>();

  const setStatus = (next: WarRoomStreamStatus, detail?: { attempt: number; error?: string }) => {
    status = next;
    options.onStatus?.(next, detail);
  };

  const rememberEvent = (eventId: string): boolean => {
    if (seenEventIds.has(eventId)) return false;
    seenEventIds.add(eventId);
    if (seenEventIds.size > 1_000) {
      const oldest = seenEventIds.values().next().value;
      if (oldest) seenEventIds.delete(oldest);
    }
    return true;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    activeAbort?.abort();
    activeAbort = null;
    setStatus('closed', { attempt });
  };

  if (options.signal) {
    if (options.signal.aborted) {
      close();
      return { close, getLastCursor: () => lastCursor, getStatus: () => status };
    }
    options.signal.addEventListener('abort', close, { once: true });
  }

  const scheduleReconnect = (errMessage: string, retryHintMs?: number | null) => {
    if (closed) return;
    if (attempt >= maxAttempts) {
      const fatalErr = new Error(redactPotentialSecrets(errMessage));
      setStatus('error', { attempt, error: fatalErr.message });
      options.onError?.(fatalErr, true);
      return;
    }
    const baseDelay = computeReconnectDelayMs(attempt, {
      baseMs: retryHintMs && retryHintMs >= 100 ? retryHintMs : options.baseReconnectMs,
      maxMs: options.maxReconnectMs,
      randomFn: options.randomFn,
    });
    attempt += 1;
    setStatus('reconnecting', { attempt, error: redactPotentialSecrets(errMessage) });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connectLoop();
    }, baseDelay);
    if (typeof (retryTimer as { unref?: () => void }).unref === 'function') {
      (retryTimer as { unref?: () => void }).unref?.();
    }
  };

  const connectLoop = async (): Promise<void> => {
    if (closed) return;
    setStatus(attempt === 0 ? 'connecting' : 'reconnecting', { attempt });
    const abortController = new AbortController();
    activeAbort = abortController;
    let serverRetryMs: number | null = null;

    try {
      const qs = new URLSearchParams();
      if (options.runId) qs.set('runId', options.runId);
      const endpointWithQs = qs.toString()
        ? `${options.endpoint}${options.endpoint.includes('?') ? '&' : '?'}${qs.toString()}`
        : options.endpoint;
      const url = resolveAiApiUrl(endpointWithQs);

      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
      };
      if (options.getAuthToken) {
        const token = await options.getAuthToken().catch(() => null);
        if (token) headers['Authorization'] = `Bearer ${token}`;
      }
      if (lastCursor) {
        headers['Last-Event-ID'] = lastCursor;
      }

      const res = await fetchFn(url, {
        method: 'GET',
        headers,
        credentials: 'include',
        signal: abortController.signal,
      });

      if (!res.ok) {
        const fatal = FATAL_STREAM_STATUSES.has(res.status);
        const message = `Live stream failed with HTTP ${res.status}.`;
        const err = new AiApiError(message, { status: res.status });
        if (fatal) {
          setStatus('error', { attempt, error: message });
          options.onError?.(err, true);
          return;
        }
        options.onError?.(err, false);
        scheduleReconnect(message);
        return;
      }

      if (!res.body) {
        scheduleReconnect('Live stream response body was empty.');
        return;
      }

      const decoder = new TextDecoder('utf-8');
      const parser = createSseParser((frame) => {
        if (frame.retry !== null) serverRetryMs = frame.retry;
        if (frame.id) lastCursor = frame.id;
        if (!frame.data) return;

        if (frame.event === 'stream_ready') {
          try {
            const payload = JSON.parse(frame.data) as WarRoomStreamReadyPayload;
            if (payload.nextCursor) lastCursor = payload.nextCursor;
            attempt = 0;
            setStatus('live', { attempt: 0 });
            options.onReady?.(payload);
          } catch {
            // Ignore malformed control frame
          }
          return;
        }

        if (frame.event === 'history_gap') {
          try {
            const gap = JSON.parse(frame.data) as WarRoomHistoryGapPayload;
            options.onHistoryGap?.(gap);
          } catch {
            // Ignore malformed gap frame
          }
          return;
        }

        if (frame.event === 'workforce_event' || frame.event === 'message') {
          try {
            const event = JSON.parse(frame.data) as WarRoomEventClient;
            if (!event || typeof event.eventId !== 'string') return;
            if (event.cursor) lastCursor = event.cursor;
            if (!rememberEvent(event.eventId)) return;
            if (status !== 'live') {
              attempt = 0;
              setStatus('live', { attempt: 0 });
            }
            options.onEvent(event);
          } catch {
            // Ignore malformed event frame
          }
        }
      });

      const reader = res.body.getReader();
      try {
        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            parser.push(decoder.decode(value, { stream: true }));
          }
        }
        const tail = decoder.decode();
        if (tail) parser.push(tail);
      } finally {
        reader.releaseLock();
      }

      if (!closed) {
        scheduleReconnect('Live stream disconnected.', serverRetryMs);
      }
    } catch (err) {
      if (closed || abortController.signal.aborted) return;
      const safeMsg = redactPotentialSecrets(
        err instanceof Error ? err.message : 'Live stream network error.',
      );
      options.onError?.(new Error(safeMsg), false);
      scheduleReconnect(safeMsg, serverRetryMs);
    } finally {
      if (activeAbort === abortController) activeAbort = null;
    }
  };

  void connectLoop();

  return {
    close,
    getLastCursor: () => lastCursor,
    getStatus: () => status,
  };
}
