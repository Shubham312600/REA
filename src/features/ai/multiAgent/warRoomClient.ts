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

    const parsed = parseAiJsonResponse<T & { ok?: boolean; code?: string; message?: string }>(
      rawText,
      res.headers.get('content-type'),
      endpoint,
    );
    if (!parsed.ok || !parsed.data) {
      throw new AiApiError(
        redactPotentialSecrets(parsed.error || `Request failed with HTTP ${res.status}.`),
        { status: res.status },
      );
    }
    if (!res.ok || parsed.data.ok === false) {
      throw new AiApiError(
        redactPotentialSecrets(parsed.data.message || `Request failed with HTTP ${res.status}.`),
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
}
