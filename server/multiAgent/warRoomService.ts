import {
  CORE_AGENT_IDS,
  compareEventCursors,
  decodeEventCursor,
} from '../../src/features/ai/multiAgent/index.ts';
import type { AlertAggregator, WarRoomAlertRecord, WarRoomAlertSummary } from './alertAggregator.ts';
import type { BlackboardService } from './blackboardService.ts';
import type { BuildFailureInvestigator } from './buildFailureInvestigator.ts';
import type { DynamicTaskAllocator } from './dynamicAllocator.ts';
import type { EditTransactionManager } from './editTransactionManager.ts';
import { getMultiAgentCredentialSummary } from './geminiAdapter.ts';
import type { LeaseManager } from './leaseManager.ts';
import type { LiveEventStream } from './liveEventStream.ts';
import type { AgentMessageBus } from './messageBus.ts';
import type { MissionController } from './missionController.ts';
import type { OutboxEventRecord, OutboxPublisher } from './outboxPublisher.ts';
import type { ProviderHealthTracker } from './providerHealth.ts';
import { redactForPersistence, type MultiAgentStore } from './store/index.ts';
import type { SwarmManager } from './swarmManager.ts';
import type { TaskAwarenessService } from './taskAwarenessService.ts';
import type { WorkspaceManager } from './workspaceManager.ts';

export const DEFAULT_PRESENCE_STALE_MS = 60_000;

export type PresenceFreshness = 'live' | 'stale' | 'offline';
export type PresenceNodeType = 'core_agent' | 'worker' | 'service';

export interface WarRoomPresenceNode {
  nodeId: string;
  nodeType: PresenceNodeType;
  label: string;
  department: string | null;
  roleId: string | null;
  presenceState: string;
  dataFreshness: PresenceFreshness;
  lastHeartbeatAt: string | null;
  ageMs: number | null;
  currentRunId: string | null;
  currentTaskId: string | null;
  activeLeaseCount: number;
  providerState: string | null;
}

export interface WarRoomCommunicationEdge {
  from: string;
  to: string;
  messageCount: number;
  lastMessageAt: string;
  lastMessageType: string;
}

export interface WarRoomMetrics {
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

export interface WarRoomProjectSnapshot {
  schemaVersion: 1;
  projectId: string;
  generatedAt: string;
  highWatermarkCursor: string | null;
  isEmpty: boolean;
  emptyNotice: string | null;
  presence: WarRoomPresenceNode[];
  communicationEdges: WarRoomCommunicationEdge[];
  tasks: ReturnType<DynamicTaskAllocator['listTasks']>;
  swarms: ReturnType<SwarmManager['listSwarms']>;
  conversations: ReturnType<AgentMessageBus['listConversations']>;
  blackboardEntries: ReturnType<BlackboardService['listEntries']>;
  workspaces: ReturnType<WorkspaceManager['listWorkspaces']>;
  leases: ReturnType<LeaseManager['listLeases']>;
  transactions: ReturnType<EditTransactionManager['listTransactions']>;
  pendingApprovalsCount: number;
  blockingQuestions: ReturnType<TaskAwarenessService['listBlockingQuestions']>;
  changeImpactAlerts: ReturnType<TaskAwarenessService['listChangeImpactAlerts']>;
  regressions: ReturnType<BuildFailureInvestigator['listRegressions']>;
  missions: ReturnType<MissionController['listMissions']>;
  deadLetters: OutboxEventRecord[];
  alerts: WarRoomAlertRecord[];
  alertSummary: WarRoomAlertSummary;
  recentEvents: OutboxEventRecord[];
  metrics: WarRoomMetrics;
}

export interface WarRoomDeps {
  store: MultiAgentStore;
  messageBus: AgentMessageBus;
  allocator: DynamicTaskAllocator;
  swarms: SwarmManager;
  blackboard: BlackboardService;
  outbox: OutboxPublisher;
  liveStream: LiveEventStream;
  awareness: TaskAwarenessService;
  workspaces: WorkspaceManager;
  leases: LeaseManager;
  editTransactions: EditTransactionManager;
  buildInvestigator: BuildFailureInvestigator;
  missions: MissionController;
  providerHealth: ProviderHealthTracker;
  alerts: AlertAggregator;
}

function computeFreshness(
  lastHeartbeatAt: string | null,
  nowMs: number,
  staleAfterMs: number,
): { freshness: PresenceFreshness; ageMs: number | null } {
  if (!lastHeartbeatAt) return { freshness: 'offline', ageMs: null };
  const parsed = Date.parse(lastHeartbeatAt);
  if (Number.isNaN(parsed)) return { freshness: 'offline', ageMs: null };
  const ageMs = Math.max(0, nowMs - parsed);
  if (ageMs <= staleAfterMs) return { freshness: 'live', ageMs };
  return { freshness: 'stale', ageMs };
}

/**
 * Read-only War Room observability and supervision facade (Spec Section 29).
 * Strictly aggregates real persisted backend records; never synthesizes fake
 * messages, fake presence, or simulated tool/task outcomes.
 */
export class WarRoomService {
  constructor(private readonly deps: WarRoomDeps) {}

  async getProjectPresence(input: {
    ownerId: string;
    projectId: string;
    nowMs?: number;
    staleAfterMs?: number;
  }): Promise<WarRoomPresenceNode[]> {
    const nowMs = input.nowMs ?? Date.now();
    const staleAfterMs = input.staleAfterMs ?? DEFAULT_PRESENCE_STALE_MS;
    const workers = await this.deps.store.listWorkers({ ownerId: input.ownerId });
    const leases = this.deps.leases.listLeases({
      ownerId: input.ownerId,
      projectId: input.projectId,
      status: 'active',
    });
    const leasesByWorker = new Map<string, number>();
    for (const l of leases) {
      leasesByWorker.set(l.workerId, (leasesByWorker.get(l.workerId) ?? 0) + 1);
    }

    const creds = getMultiAgentCredentialSummary();
    const providerSnaps = this.deps.providerHealth.getSnapshots(creds, null, nowMs);
    const providerByAgent = new Map(providerSnaps.map((s) => [s.agentId, s.state]));

    const nodes: WarRoomPresenceNode[] = [];

    // Core permanent identities
    for (const agentId of CORE_AGENT_IDS) {
      const providerState = providerByAgent.get(agentId) ?? 'unavailable';
      nodes.push({
        nodeId: `core:${agentId}`,
        nodeType: 'core_agent',
        label: agentId,
        department: null,
        roleId: null,
        presenceState: providerState === 'quota_paused' ? 'waiting' : 'idle',
        dataFreshness: providerState === 'unavailable' ? 'offline' : 'live',
        lastHeartbeatAt: new Date(nowMs).toISOString(),
        ageMs: 0,
        currentRunId: null,
        currentTaskId: null,
        activeLeaseCount: leasesByWorker.get(agentId) ?? 0,
        providerState,
      });
    }

    // Active / persisted worker pool instances (freshness reflects real heartbeat age)
    for (const w of workers) {
      const { freshness, ageMs } = computeFreshness(w.lastHeartbeatAt, nowMs, staleAfterMs);
      nodes.push({
        nodeId: w.workerId,
        nodeType: 'worker',
        label: w.currentRoleId ? `${w.currentRoleId} (${w.workerId})` : w.workerId,
        department: w.currentDepartment ?? w.homeDepartment ?? null,
        roleId: w.currentRoleId ?? null,
        presenceState: freshness === 'offline' ? 'offline' : w.presenceState,
        dataFreshness: freshness,
        lastHeartbeatAt: w.lastHeartbeatAt,
        ageMs,
        currentRunId: w.currentRunId,
        currentTaskId: w.currentTaskId,
        activeLeaseCount: leasesByWorker.get(w.workerId) ?? 0,
        providerState: null,
      });
    }

    // Orchestration service node
    nodes.push({
      nodeId: 'service:outbox_stream',
      nodeType: 'service',
      label: 'Outbox & Live Event Stream',
      department: null,
      roleId: null,
      presenceState: 'idle',
      dataFreshness: 'live',
      lastHeartbeatAt: new Date(nowMs).toISOString(),
      ageMs: 0,
      currentRunId: null,
      currentTaskId: null,
      activeLeaseCount: 0,
      providerState: null,
    });

    return nodes;
  }

  getCommunicationEdges(ownerId: string, projectId: string): WarRoomCommunicationEdge[] {
    const messages = this.deps.messageBus.listAnyToAnyMessages({
      ownerId,
      projectId,
      limit: 500,
    });
    const edgeMap = new Map<string, WarRoomCommunicationEdge>();
    for (const m of messages) {
      const key = `${m.fromIdentity}->${m.toIdentity}`;
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, {
          from: m.fromIdentity,
          to: m.toIdentity,
          messageCount: 1,
          lastMessageAt: m.createdAt,
          lastMessageType: m.messageType,
        });
      } else {
        existing.messageCount += 1;
        if (m.createdAt >= existing.lastMessageAt) {
          existing.lastMessageAt = m.createdAt;
          existing.lastMessageType = m.messageType;
        }
      }
    }
    return Array.from(edgeMap.values()).sort((a, b) =>
      b.lastMessageAt.localeCompare(a.lastMessageAt),
    );
  }

  getProjectEvents(input: {
    ownerId: string;
    projectId: string;
    afterCursor?: string | null;
    limit?: number;
  }): {
    events: OutboxEventRecord[];
    nextCursor: string | null;
    hasMore: boolean;
    historyGap: boolean;
    earliestRetainedCursor: string | null;
  } {
    const page = this.deps.outbox.listAfterCursor({
      ownerId: input.ownerId,
      projectId: input.projectId,
      afterCursor: input.afterCursor ?? null,
      limit: input.limit ?? 50,
    });

    const earliest = this.deps.outbox.listAfterCursor({
      ownerId: input.ownerId,
      projectId: input.projectId,
      afterCursor: null,
      limit: 1,
    }).events[0];
    const earliestRetainedCursor = earliest?.cursor ?? null;

    // Detect if a caller passed a cursor strictly older than the earliest retained event
    // (or unparseable) so clients never see a false gap when already caught up at head.
    let historyGap = false;
    if (input.afterCursor) {
      const parsedAfter = decodeEventCursor(input.afterCursor);
      const parsedEarliest = earliest ? decodeEventCursor(earliest.cursor) : null;
      if (!parsedAfter) {
        historyGap = earliest !== undefined;
      } else if (parsedEarliest && compareEventCursors(parsedAfter, parsedEarliest) < 0) {
        historyGap = true;
      }
    }

    return { ...page, historyGap, earliestRetainedCursor };
  }

  async getProjectSnapshot(input: {
    ownerId: string;
    projectId: string;
    nowMs?: number;
    eventLimit?: number;
  }): Promise<WarRoomProjectSnapshot> {
    const nowMs = input.nowMs ?? Date.now();
    const generatedAt = new Date(nowMs).toISOString();

    const runs = await this.deps.store.listRuns(input.ownerId, 100);
    let pendingApprovalsCount = 0;
    for (const r of runs) {
      const approvals = await this.deps.store.listApprovals(r.id);
      pendingApprovalsCount += approvals.filter((a) => a.status === 'PENDING').length;
    }

    const tasks = this.deps.allocator.listTasks({ ownerId: input.ownerId });
    const swarms = this.deps.swarms.listSwarms({ ownerId: input.ownerId });
    const conversations = this.deps.messageBus.listConversations({
      ownerId: input.ownerId,
      projectId: input.projectId,
      limit: 100,
    });
    const communicationEdges = this.getCommunicationEdges(input.ownerId, input.projectId);
    const blackboardEntries = this.deps.blackboard
      .listEntries({
        ownerId: input.ownerId,
        projectId: input.projectId,
      })
      .slice(0, 100);
    const workspaces = this.deps.workspaces.listWorkspaces({
      ownerId: input.ownerId,
      projectId: input.projectId,
    });
    const leases = this.deps.leases.listLeases({
      ownerId: input.ownerId,
      projectId: input.projectId,
    });
    const transactions = this.deps.editTransactions.listTransactions({
      ownerId: input.ownerId,
      projectId: input.projectId,
    });
    const blockingQuestions = this.deps.awareness.listBlockingQuestions(input.ownerId);
    const changeImpactAlerts = this.deps.awareness.listChangeImpactAlerts({
      ownerId: input.ownerId,
      projectId: input.projectId,
      limit: 50,
    });
    const regressions = this.deps.buildInvestigator.listRegressions(input.ownerId, 50);
    const missions = this.deps.missions.listMissions(input.ownerId, input.projectId);
    const deadLetters = this.deps.outbox.listDeadLetters(input.ownerId, 50);
    const alerts = this.deps.alerts.listAlerts({
      ownerId: input.ownerId,
      projectId: input.projectId,
      limit: 100,
    });
    const alertSummary = this.deps.alerts.getSummary(input.ownerId, input.projectId);
    const eventPage = this.deps.outbox.listAfterCursor({
      ownerId: input.ownerId,
      projectId: input.projectId,
      limit: input.eventLimit ?? 50,
    });
    const presence = await this.getProjectPresence({
      ownerId: input.ownerId,
      projectId: input.projectId,
      nowMs,
    });

    const messagesTotal = conversations.reduce((sum, c) => sum + c.messageCount, 0);
    const metrics: WarRoomMetrics = {
      runsTotal: runs.length,
      tasksTotal: tasks.length,
      tasksCompleted: tasks.filter((t) => t.status === 'COMPLETED').length,
      tasksBlocked: tasks.filter((t) => t.status === 'BLOCKED').length,
      tasksRunning: tasks.filter((t) => t.status === 'RUNNING').length,
      messagesTotal,
      conversationsTotal: conversations.length,
      swarmsActive: swarms.filter((s) => s.status === 'active').length,
      blackboardEntries: blackboardEntries.length,
      workspacesActive: workspaces.filter((w) => w.status === 'active').length,
      leasesActive: leases.filter((l) => l.status === 'active').length,
      leasesExpired: leases.filter((l) => l.status === 'expired').length,
      transactionsTotal: transactions.length,
      pendingApprovals: pendingApprovalsCount,
      deadLetters: deadLetters.length,
      openAlerts: alertSummary.totalOpen,
      criticalAlerts: alertSummary.bySeverity.critical,
      missionsTotal: missions.length,
      activeSubscribers: this.deps.liveStream.getActiveSubscriberCount(input.ownerId),
    };

    const isEmpty =
      runs.length === 0 &&
      tasks.length === 0 &&
      messagesTotal === 0 &&
      eventPage.events.length === 0 &&
      missions.length === 0 &&
      workspaces.length === 0 &&
      leases.length === 0;

    return {
      schemaVersion: 1,
      projectId: input.projectId,
      generatedAt,
      highWatermarkCursor: eventPage.nextCursor,
      isEmpty,
      emptyNotice: isEmpty
        ? 'No recorded activity for this project yet. The War Room displays real persisted backend records only.'
        : null,
      presence,
      communicationEdges,
      tasks,
      swarms,
      conversations,
      blackboardEntries,
      workspaces,
      leases,
      transactions,
      pendingApprovalsCount,
      blockingQuestions,
      changeImpactAlerts,
      regressions,
      missions,
      deadLetters,
      alerts,
      alertSummary,
      recentEvents: eventPage.events,
      metrics,
    };
  }

  async getProjectMetrics(input: {
    ownerId: string;
    projectId: string;
    nowMs?: number;
  }): Promise<WarRoomMetrics> {
    const snap = await this.getProjectSnapshot({
      ownerId: input.ownerId,
      projectId: input.projectId,
      nowMs: input.nowMs,
      eventLimit: 1,
    });
    return snap.metrics;
  }

  async buildRedactedExport(input: {
    ownerId: string;
    projectId: string;
    nowMs?: number;
  }): Promise<{ redacted: true; exportedAt: string; snapshot: Record<string, unknown> }> {
    const snap = await this.getProjectSnapshot({
      ownerId: input.ownerId,
      projectId: input.projectId,
      nowMs: input.nowMs,
      eventLimit: 200,
    });
    return {
      redacted: true,
      exportedAt: snap.generatedAt,
      snapshot: redactForPersistence(snap) as unknown as Record<string, unknown>,
    };
  }
}
