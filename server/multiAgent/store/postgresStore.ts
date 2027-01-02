import { timingSafeEqual } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { getDb, type AppDatabase } from '../../../src/db/index.ts';
import {
  agentRoleProfiles,
  agentWorkers,
  aiAgentEvents,
  aiApprovals,
  aiAuditEvents,
  aiCheckpoints,
  aiCodeChangesets,
  aiEvidence,
  aiJobs,
  aiMessages,
  aiProviderUsage,
  aiRuns,
  aiTaskMemory,
  aiTasks,
  aiToolReceipts,
  aiToolRequests,
  blackboardEntries,
  editTransactions,
  repositoryIndexes,
  repositorySymbols,
  taskSwarms,
  warRoomAlertRules,
  warRoomAlerts,
  warRoomPresenceHeartbeats,
  workerAssignments,
  workerFileLeases,
  workerWorkspaces,
  workforceDependencySubscriptions,
  workforceEvents,
  workforceLayeredMemories,
  workforceMessageReceipts,
  workforceMissions,
  workforceOutboxEvents,
  workforceTasks,
} from '../../../src/db/schema.ts';
import type {
  AgentWorkerRecord,
  SpecialistRoleProfile,
  WorkerAssignmentRecord,
  WorkforceEventRecord,
} from '../../../src/features/ai/multiAgent/specialistRegistry.ts';
import { getSpecialistRoleProfile } from '../../../src/features/ai/multiAgent/specialistRegistry.ts';
import {
  DEFAULT_WORKFORCE_TASK_BUDGET,
  WORKFORCE_CONTRACT_SCHEMA_VERSION,
  encodeEventCursor,
  type SpecialistDepartmentId,
  type SpecialistRoleId,
  type WorkforceTaskBudget,
  type WorkforceTaskNode,
} from '../../../src/features/ai/multiAgent/index.ts';
import {
  RUN_STATUSES,
  type AgentEventRecord,
  type AgentId,
  type AgentJobRecord,
  type AgentMessage,
  type AgentMode,
  type ApprovalRecord,
  type ApprovalStatus,
  type AuditAction,
  type AuditActorType,
  type AuditEventRecord,
  type AuditOutcome,
  type AutonomyLevel,
  type CheckpointRecord,
  type CodeChangesetFileEntry,
  type CodeChangesetRecord,
  type CodeChangesetValidationSummary,
  type EvidenceRecord,
  type EvidenceType,
  type FindingConfidence,
  type JobStatus,
  type JobType,
  type MessageType,
  type ProviderUsageRecord,
  type ProviderUsageSummary,
  type RunBudgetConfig,
  type RunPreferences,
  type RunRecord,
  type RunStatus,
  type RunTimingSummary,
  type TaskMemoryCategory,
  type TaskMemoryRecord,
  type TaskMemoryStatus,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
  type TaskTimingMetrics,
  type ToolExecutionTarget,
  type ToolReceiptRecord,
  type ToolRequestRecord,
  type ToolRequestStatus,
} from '../../../src/features/ai/multiAgent/types.ts';
import { isTerminalRunStatus } from '../../../src/features/ai/multiAgent/stateMachine.ts';
import { redactForPersistence } from './redact.ts';
import type {
  CompleteToolRequestResult,
  DecideApprovalResult,
  MultiAgentStore,
  MultiAgentStoreInfo,
  PersistedBlackboardEntryRecord,
  PersistedDependencySubscriptionRecord,
  PersistedEditTransactionRecord,
  PersistedLayeredMemoryRecord,
  PersistedMessageReceiptRecord,
  PersistedOutboxEventRecord,
  PersistedPresenceHeartbeatRecord,
  PersistedRepoIndexStats,
  PersistedRepoSymbolRecord,
  PersistedRepositoryIndexRecord,
  PersistedTaskSwarmRecord,
  PersistedWarRoomAlertRecord,
  PersistedWarRoomAlertRuleRecord,
  PersistedWorkerFileLeaseRecord,
  PersistedWorkerWorkspaceRecord,
  PersistedWorkforceMissionRecord,
  RenewJobLeaseResult,
  ToolTransitionResult,
} from './types.ts';

const TERMINAL_JOB_STATUSES: JobStatus[] = ['completed', 'failed', 'cancelled', 'dead_letter'];
const WAIT_JOB_STATUSES: JobStatus[] = ['waiting_for_device', 'waiting_for_approval'];

const ACTIVE_TOOL_REQUEST_STATUSES: ToolRequestStatus[] = [
  'queued',
  'delivered',
  'acknowledged',
  'running',
  'result_pending',
  'waiting_for_device',
  'waiting_for_permission',
];

function safeHashEqual(expectedHex: string | null | undefined, providedHex: string | null | undefined): boolean {
  if (!expectedHex || !providedHex) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(providedHex.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function sanitizeDbError(context: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : 'Unknown database error';
  console.error(`PostgresMultiAgentStore ${context}:`, detail);
  return new Error(`Failed to ${context}.`, { cause: error });
}

function mapRunRow(row: typeof aiRuns.$inferSelect): RunRecord {
  return redactForPersistence({
    id: row.id,
    ownerId: row.ownerId,
    projectId: row.projectId ?? null,
    status: row.status as RunStatus,
    userRequest: row.userRequest,
    autonomyLevel: row.autonomyLevel as AutonomyLevel,
    agentMode: row.agentMode as AgentMode,
    modelName: row.modelName,
    preferences: row.preferencesJson as unknown as RunPreferences,
    budget: row.budgetJson as unknown as RunBudgetConfig,
    timing: row.timingJson as unknown as RunTimingSummary,
    finalSummary: row.finalSummary ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    completedAt: toIsoOrNull(row.completedAt),
    lastCheckpointId: row.lastCheckpointId ?? null,
  });
}

function mapTaskRow(row: typeof aiTasks.$inferSelect): TaskRecord {
  return redactForPersistence({
    taskId: row.id,
    runId: row.runId,
    projectId: row.projectId ?? null,
    title: row.title,
    objective: row.objective,
    assignedAgent: row.agentId as AgentId,
    priority: row.priority as TaskPriority,
    dependsOn: Array.isArray(row.dependsOnJson) ? row.dependsOnJson : [],
    status: row.status as TaskStatus,
    inputEvidenceIds: Array.isArray(row.inputEvidenceIdsJson) ? row.inputEvidenceIdsJson : [],
    outputEvidenceIds: Array.isArray(row.outputEvidenceIdsJson) ? row.outputEvidenceIdsJson : [],
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    timeoutAt: toIsoOrNull(row.timeoutAt),
    requiresApproval: row.requiresApproval,
    readOnly: row.readOnly,
    ...(row.changeSetId ? { changeSetId: row.changeSetId } : {}),
    timing: row.timingJson as unknown as TaskTimingMetrics,
    ...(row.lastError ? { lastError: row.lastError } : {}),
  });
}

function mapMessageRow(row: typeof aiMessages.$inferSelect): AgentMessage {
  return redactForPersistence({
    messageId: row.id,
    runId: row.runId,
    taskId: row.taskId ?? null,
    fromAgent: row.fromAgent as AgentId,
    toAgent: row.toAgent as AgentId,
    messageType: row.messageType as MessageType,
    createdAt: toIso(row.createdAt),
    ...(row.correlationId ? { correlationId: row.correlationId } : {}),
    payload: row.payloadJson ?? {},
  });
}

function mapEvidenceRow(row: typeof aiEvidence.$inferSelect): EvidenceRecord {
  return redactForPersistence({
    id: row.id,
    runId: row.runId,
    taskId: row.taskId ?? null,
    agentId: row.agentId as AgentId,
    evidenceType: row.evidenceType as EvidenceType,
    sourceTool: row.sourceTool ?? null,
    sourceReference: row.sourceReference ?? null,
    contentHash: row.contentHash,
    summary: row.summary,
    redactedPayload: row.redactedPayloadJson,
    ...(row.confidence ? { confidence: row.confidence as FindingConfidence } : {}),
    createdAt: toIso(row.createdAt),
  });
}

function mapApprovalRow(row: typeof aiApprovals.$inferSelect): ApprovalRecord {
  return redactForPersistence({
    id: row.id,
    runId: row.runId,
    taskId: row.taskId ?? null,
    actionType: row.actionType,
    actionSummary: row.actionSummary,
    requestedByAgent: row.requestedByAgent as AgentId,
    status: row.status as ApprovalStatus,
    approvedByUser: row.approvedByUser ?? null,
    ...(row.toolName ? { toolName: row.toolName } : {}),
    ...(row.argumentsDigest ? { argumentsDigest: row.argumentsDigest } : {}),
    workspaceId: row.workspaceId ?? null,
    expiresAt: toIsoOrNull(row.expiresAt),
    consumedAt: toIsoOrNull(row.consumedAt),
    createdAt: toIso(row.createdAt),
    decidedAt: toIsoOrNull(row.decidedAt),
  });
}

function mapToolRequestRow(row: typeof aiToolRequests.$inferSelect): ToolRequestRecord {
  return redactForPersistence({
    id: row.id,
    runId: row.runId,
    taskId: row.taskId ?? null,
    ownerId: row.ownerId,
    agentId: row.agentId as AgentId,
    toolName: row.toolName,
    executionTarget: row.executionTarget as ToolExecutionTarget,
    status: row.status as ToolRequestStatus,
    nonceHash: row.nonceHash ?? null,
    argumentsDigest: row.argumentsDigest,
    redactedArguments: row.redactedArgumentsJson ?? {},
    requiredCapability: row.requiredCapability ?? null,
    targetSessionId: row.targetSessionId ?? null,
    workspaceId: row.workspaceId ?? null,
    schemaVersion: row.schemaVersion ?? 1,
    idempotencyKey: row.idempotencyKey ?? null,
    attemptCount: row.attemptCount,
    progressPercent: row.progressPercent ?? null,
    progressMessage: row.progressMessage ?? null,
    deliveredAt: toIsoOrNull(row.deliveredAt),
    acknowledgedAt: toIsoOrNull(row.acknowledgedAt),
    startedAt: toIsoOrNull(row.startedAt),
    lastHeartbeatAt: toIsoOrNull(row.lastHeartbeatAt),
    expiresAt: toIso(row.expiresAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    completedAt: toIsoOrNull(row.completedAt),
  });
}

function mapToolReceiptRow(row: typeof aiToolReceipts.$inferSelect): ToolReceiptRecord {
  return redactForPersistence({
    id: row.id,
    requestId: row.requestId,
    runId: row.runId,
    taskId: row.taskId ?? null,
    ownerId: row.ownerId,
    agentId: row.agentId as AgentId,
    toolName: row.toolName,
    ok: row.ok,
    summary: row.summary,
    redactedResult: row.redactedResultJson,
    errorText: row.errorText ?? null,
    sourceReference: row.sourceReference ?? null,
    evidenceId: row.evidenceId ?? null,
    durationMs: row.durationMs,
    toolVersion: row.toolVersion ?? null,
    deviceContext: row.deviceContextJson ?? null,
    evidenceRefs: Array.isArray(row.evidenceRefsJson) ? row.evidenceRefsJson : [],
    clientSessionId: row.clientSessionId ?? null,
    resultIdempotencyKey: row.resultIdempotencyKey ?? null,
    submittedAt: toIsoOrNull(row.submittedAt),
    createdAt: toIso(row.createdAt),
  });
}

function mapJobRow(row: typeof aiJobs.$inferSelect): AgentJobRecord {
  return redactForPersistence({
    id: row.id,
    runId: row.runId,
    ownerId: row.ownerId,
    workspaceId: row.workspaceId ?? null,
    jobType: row.jobType as JobType,
    status: row.status as JobStatus,
    currentAgent: (row.currentAgent as AgentId | null) ?? null,
    currentStep: row.currentStep ?? null,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: toIso(row.nextAttemptAt),
    leaseOwner: row.leaseOwner ?? null,
    leaseExpiresAt: toIsoOrNull(row.leaseExpiresAt),
    heartbeatAt: toIsoOrNull(row.heartbeatAt),
    checkpointId: row.checkpointId ?? null,
    cancelRequested: row.cancelRequested,
    idempotencyKey: row.idempotencyKey ?? null,
    lastError: row.lastError ?? null,
    result: row.resultJson ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    completedAt: toIsoOrNull(row.completedAt),
  });
}

function mapEventRow(row: typeof aiAgentEvents.$inferSelect): AgentEventRecord {
  return redactForPersistence({
    id: row.id,
    runId: row.runId,
    taskId: row.taskId ?? null,
    agentId: (row.agentId as AgentId | null) ?? null,
    eventType: row.eventType,
    safePayload: row.safePayloadJson ?? {},
    createdAt: toIso(row.createdAt),
  });
}

function mapCheckpointRow(row: typeof aiCheckpoints.$inferSelect): CheckpointRecord {
  return redactForPersistence({
    id: row.id,
    runId: row.runId,
    checkpointNumber: row.checkpointNumber,
    state: row.stateJson ?? {},
    createdAt: toIso(row.createdAt),
  });
}

function mapTaskMemoryRow(row: typeof aiTaskMemory.$inferSelect): TaskMemoryRecord {
  return redactForPersistence({
    id: row.id,
    ownerId: row.ownerId,
    projectId: row.projectId,
    runId: row.runId ?? null,
    taskId: row.taskId ?? null,
    category: row.category as TaskMemoryCategory,
    title: row.title,
    content: row.contentText,
    evidenceIds: Array.isArray(row.evidenceIdsJson) ? row.evidenceIdsJson : [],
    sourceAgent: (row.sourceAgent as AgentId | null) ?? null,
    status: row.status as TaskMemoryStatus,
    expiresAt: toIsoOrNull(row.expiresAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  });
}

function mapProviderUsageRow(row: typeof aiProviderUsage.$inferSelect): ProviderUsageRecord {
  return redactForPersistence({
    id: row.id,
    ownerId: row.ownerId,
    runId: row.runId ?? null,
    taskId: row.taskId ?? null,
    agentId: row.agentId as AgentId,
    provider: row.provider,
    model: row.model,
    credentialSource: row.credentialSource as ProviderUsageRecord['credentialSource'],
    ok: row.ok,
    errorCode: row.errorCode ?? null,
    httpStatus: row.httpStatus ?? null,
    retryCount: row.retryCount,
    usedFallbackModel: row.usedFallbackModel,
    durationMs: row.durationMs,
    inputTokens: row.inputTokens ?? null,
    outputTokens: row.outputTokens ?? null,
    totalTokens: row.totalTokens ?? null,
    quotaPaused: row.quotaPaused,
    retryAfterSeconds: row.retryAfterSeconds ?? null,
    createdAt: toIso(row.createdAt),
  });
}

function mapAuditEventRow(row: typeof aiAuditEvents.$inferSelect): AuditEventRecord {
  return redactForPersistence({
    id: row.id,
    ownerId: row.ownerId,
    projectId: row.projectId ?? null,
    runId: row.runId ?? null,
    taskId: row.taskId ?? null,
    agentId: (row.agentId as AgentId | null) ?? null,
    actorType: row.actorType as AuditActorType,
    actorId: row.actorId,
    action: row.action as AuditAction,
    target: row.target ?? null,
    outcome: row.outcome as AuditOutcome,
    summary: row.summary,
    metadata: row.metadataJson ?? {},
    createdAt: toIso(row.createdAt),
  });
}

function mapCodeChangesetRow(row: typeof aiCodeChangesets.$inferSelect): CodeChangesetRecord {
  const defaultValidation: CodeChangesetValidationSummary = {
    overall: 'not_run',
    ranAt: null,
    checks: [],
  };
  return redactForPersistence({
    id: row.id,
    ownerId: row.ownerId,
    projectId: row.projectId ?? null,
    runId: row.runId ?? null,
    taskId: row.taskId ?? null,
    repoKey: row.repoKey,
    provider: row.provider as CodeChangesetRecord['provider'],
    repository: row.repository,
    baseBranch: row.baseBranch,
    taskBranch: row.taskBranch,
    baseCommitSha: row.baseCommitSha,
    status: row.status as CodeChangesetRecord['status'],
    filesChanged: (Array.isArray(row.filesChangedJson)
      ? row.filesChangedJson
      : []) as unknown as CodeChangesetFileEntry[],
    unifiedDiff: row.unifiedDiff ?? '',
    safetyReport: row.safetyReportJson ?? {},
    validationSummary:
      row.validationSummaryJson && typeof row.validationSummaryJson === 'object' && 'overall' in row.validationSummaryJson
        ? (row.validationSummaryJson as unknown as CodeChangesetValidationSummary)
        : defaultValidation,
    reviewerDecision: row.reviewerDecision as CodeChangesetRecord['reviewerDecision'],
    reviewerNotes: row.reviewerNotes ?? null,
    approvalId: row.approvalId ?? null,
    approvalStatus: row.approvalStatus as CodeChangesetRecord['approvalStatus'],
    pushedCommitSha: row.pushedCommitSha ?? null,
    pushedCommitUrl: row.pushedCommitUrl ?? null,
    rollbackAvailable: Boolean(row.rollbackAvailable),
    rolledBackAt: row.rolledBackAt ? toIso(row.rolledBackAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  });
}

function mapPersistedMissionRow(
  row: typeof workforceMissions.$inferSelect,
): PersistedWorkforceMissionRecord {
  const rawBudget = ((row.budgetJson ?? {}) as Record<string, unknown>) || {};
  const meta =
    rawBudget.__missionMeta &&
    typeof rawBudget.__missionMeta === 'object' &&
    !Array.isArray(rawBudget.__missionMeta)
      ? (rawBudget.__missionMeta as Record<string, unknown>)
      : {};
  const budget: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawBudget)) {
    if (k !== '__missionMeta') budget[k] = v;
  }
  return redactForPersistence({
    missionId: row.missionId,
    ownerId: row.ownerId,
    projectId: row.projectId,
    runId: row.runId ?? null,
    goal: row.goal,
    stage: row.stage,
    status: row.status,
    autonomyLevel: row.autonomyLevel,
    stageHistory: Array.isArray(row.stageHistoryJson)
      ? (row.stageHistoryJson as Array<Record<string, unknown>>)
      : [],
    gateStatus: (row.gateStatusJson ?? {}) as Record<string, unknown>,
    budget,
    successCriteria: Array.isArray(meta.successCriteria)
      ? meta.successCriteria.map((v) => String(v))
      : [],
    nonGoals: Array.isArray(meta.nonGoals) ? meta.nonGoals.map((v) => String(v)) : [],
    targetRevision: typeof meta.targetRevision === 'string' ? meta.targetRevision : null,
    stopConditions: Array.isArray(meta.stopConditions)
      ? meta.stopConditions.map((v) => String(v))
      : [],
    planVersion: typeof meta.planVersion === 'number' && Number.isFinite(meta.planVersion)
      ? meta.planVersion
      : 1,
    completedMilestones: Array.isArray(meta.completedMilestones)
      ? meta.completedMilestones.map((v) => String(v))
      : [],
    lastCheckpointId: typeof meta.lastCheckpointId === 'string' ? meta.lastCheckpointId : null,
    completionReport:
      meta.completionReport &&
      typeof meta.completionReport === 'object' &&
      !Array.isArray(meta.completionReport)
        ? (meta.completionReport as Record<string, unknown>)
        : null,
    pausedReason: row.pausedReason ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    completedAt: toIsoOrNull(row.completedAt),
  });
}

function mapPersistedEditTxRow(
  row: typeof editTransactions.$inferSelect,
): PersistedEditTransactionRecord {
  const raw =
    row.rollbackSnapshotJson &&
    typeof row.rollbackSnapshotJson === 'object' &&
    !Array.isArray(row.rollbackSnapshotJson)
      ? (row.rollbackSnapshotJson as Record<string, unknown>)
      : {};
  const isWrapped = '__snapshot' in raw || '__txMeta' in raw;
  const meta =
    isWrapped &&
    raw.__txMeta &&
    typeof raw.__txMeta === 'object' &&
    !Array.isArray(raw.__txMeta)
      ? (raw.__txMeta as Record<string, unknown>)
      : {};
  const rollbackSnapshot = (
    isWrapped &&
    raw.__snapshot &&
    typeof raw.__snapshot === 'object' &&
    !Array.isArray(raw.__snapshot)
      ? raw.__snapshot
      : raw
  ) as Record<string, string | null>;
  return redactForPersistence({
    txId: row.txId,
    ownerId: row.ownerId,
    projectId: row.projectId,
    runId: row.runId ?? null,
    taskId: row.taskId,
    workerId: row.workerId,
    workspaceId: row.workspaceId ?? '',
    parentTxId: typeof meta.parentTxId === 'string' ? meta.parentTxId : null,
    changesetId: row.changesetId ?? null,
    baseRevision: row.baseRevision,
    committedRevision: typeof meta.committedRevision === 'string' ? meta.committedRevision : null,
    fencingToken: row.fencingToken,
    status: row.status as PersistedEditTransactionRecord['status'],
    targetPaths: Array.isArray(row.targetPathsJson) ? row.targetPathsJson : [],
    mergedFiles:
      meta.mergedFiles &&
      typeof meta.mergedFiles === 'object' &&
      !Array.isArray(meta.mergedFiles)
        ? (meta.mergedFiles as Record<string, string>)
        : {},
    rollbackSnapshot,
    conflicts: Array.isArray(meta.conflicts)
      ? (meta.conflicts as PersistedEditTransactionRecord['conflicts'])
      : [],
    conflictSummary: row.conflictSummary ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    committedAt: toIsoOrNull(row.committedAt),
  });
}

const TERMINAL_RUN_STATUSES: RunStatus[] = RUN_STATUSES.filter((status) =>
  isTerminalRunStatus(status),
);

export class PostgresMultiAgentStore implements MultiAgentStore {
  private readonly maxRunsPerOwner: number;
  private readonly dbOverride?: AppDatabase;

  constructor(opts: { maxRunsPerOwner?: number; db?: AppDatabase } = {}) {
    this.maxRunsPerOwner = Math.max(5, opts.maxRunsPerOwner ?? 50);
    this.dbOverride = opts.db;
  }

  private get db(): AppDatabase {
    return this.dbOverride ?? getDb();
  }

  getInfo(): MultiAgentStoreInfo {
    return {
      mode: 'postgres',
      durable: true,
      note: 'Durable PostgreSQL store (Cloud SQL). Runs and checkpoints persist across restarts.',
    };
  }

  async createRun(run: RunRecord): Promise<RunRecord> {
    try {
      const clean = redactForPersistence(run);
      const [row] = await this.db
        .insert(aiRuns)
        .values({
          id: clean.id,
          ownerId: clean.ownerId,
          projectId: clean.projectId ?? null,
          status: clean.status,
          userRequest: clean.userRequest,
          autonomyLevel: clean.autonomyLevel,
          agentMode: clean.agentMode,
          modelName: clean.modelName,
          preferencesJson: clean.preferences as unknown as Record<string, unknown>,
          budgetJson: clean.budget as unknown as Record<string, unknown>,
          timingJson: clean.timing as unknown as Record<string, unknown>,
          finalSummary: clean.finalSummary ?? null,
          lastCheckpointId: clean.lastCheckpointId ?? null,
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
          completedAt: toDate(clean.completedAt),
        })
        .returning();

      await this.pruneExpired({ maxRunsPerOwner: this.maxRunsPerOwner });
      return mapRunRow(row!);
    } catch (error) {
      throw sanitizeDbError('create multi-agent run', error);
    }
  }

  async getRun(runId: string, ownerId?: string): Promise<RunRecord | null> {
    try {
      const condition =
        ownerId !== undefined
          ? and(eq(aiRuns.id, runId), eq(aiRuns.ownerId, ownerId))
          : eq(aiRuns.id, runId);
      const [row] = await this.db.select().from(aiRuns).where(condition).limit(1);
      return row ? mapRunRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch multi-agent run', error);
    }
  }

  async listRuns(ownerId: string, limit = 50): Promise<RunRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
      const rows = await this.db
        .select()
        .from(aiRuns)
        .where(eq(aiRuns.ownerId, ownerId))
        .orderBy(desc(aiRuns.updatedAt))
        .limit(safeLimit);
      return rows.map(mapRunRow);
    } catch (error) {
      throw sanitizeDbError('list multi-agent runs', error);
    }
  }

  async updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord | null> {
    try {
      const clean = redactForPersistence(patch);
      const values: Partial<typeof aiRuns.$inferInsert> = {
        updatedAt: toDate(clean.updatedAt) ?? new Date(),
      };
      if ('projectId' in clean) values.projectId = clean.projectId ?? null;
      if (clean.status !== undefined) values.status = clean.status;
      if (clean.userRequest !== undefined) values.userRequest = clean.userRequest;
      if (clean.autonomyLevel !== undefined) values.autonomyLevel = clean.autonomyLevel;
      if (clean.agentMode !== undefined) values.agentMode = clean.agentMode;
      if (clean.modelName !== undefined) values.modelName = clean.modelName;
      if (clean.preferences !== undefined) {
        values.preferencesJson = clean.preferences as unknown as Record<string, unknown>;
      }
      if (clean.budget !== undefined) {
        values.budgetJson = clean.budget as unknown as Record<string, unknown>;
      }
      if (clean.timing !== undefined) {
        values.timingJson = clean.timing as unknown as Record<string, unknown>;
      }
      if ('finalSummary' in clean) values.finalSummary = clean.finalSummary ?? null;
      if ('lastCheckpointId' in clean) values.lastCheckpointId = clean.lastCheckpointId ?? null;
      if ('completedAt' in clean) values.completedAt = toDate(clean.completedAt);

      const [row] = await this.db
        .update(aiRuns)
        .set(values)
        .where(eq(aiRuns.id, runId))
        .returning();
      return row ? mapRunRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('update multi-agent run', error);
    }
  }

  async deleteRun(runId: string, ownerId: string): Promise<boolean> {
    try {
      const deleted = await this.db
        .delete(aiRuns)
        .where(and(eq(aiRuns.id, runId), eq(aiRuns.ownerId, ownerId)))
        .returning({ id: aiRuns.id });
      return deleted.length > 0;
    } catch (error) {
      throw sanitizeDbError('delete multi-agent run', error);
    }
  }

  async listResumableRuns(): Promise<RunRecord[]> {
    try {
      const rows = await this.db
        .select()
        .from(aiRuns)
        .where(notInArray(aiRuns.status, TERMINAL_RUN_STATUSES))
        .orderBy(asc(aiRuns.updatedAt));
      return rows.map(mapRunRow);
    } catch (error) {
      throw sanitizeDbError('list resumable runs', error);
    }
  }

  async upsertTasks(tasks: readonly TaskRecord[]): Promise<TaskRecord[]> {
    if (tasks.length === 0) return [];
    try {
      const out: TaskRecord[] = [];
      for (const raw of tasks) {
        const clean = redactForPersistence(raw);
        const now = new Date();
        const [row] = await this.db
          .insert(aiTasks)
          .values({
            runId: clean.runId,
            id: clean.taskId,
            projectId: clean.projectId ?? null,
            title: clean.title,
            objective: clean.objective,
            agentId: clean.assignedAgent,
            status: clean.status,
            priority: clean.priority,
            dependsOnJson: clean.dependsOn,
            attemptCount: clean.attemptCount,
            maxAttempts: clean.maxAttempts,
            inputEvidenceIdsJson: clean.inputEvidenceIds,
            outputEvidenceIdsJson: clean.outputEvidenceIds,
            requiresApproval: clean.requiresApproval,
            readOnly: clean.readOnly,
            changeSetId: clean.changeSetId ?? null,
            timingJson: clean.timing as unknown as Record<string, unknown>,
            timeoutAt: toDate(clean.timeoutAt),
            lastError: clean.lastError ?? null,
            createdAt: toDate(clean.createdAt) ?? now,
            updatedAt: toDate(clean.updatedAt) ?? now,
          })
          .onConflictDoUpdate({
            target: [aiTasks.runId, aiTasks.id],
            set: {
              projectId: clean.projectId ?? null,
              title: clean.title,
              objective: clean.objective,
              agentId: clean.assignedAgent,
              status: clean.status,
              priority: clean.priority,
              dependsOnJson: clean.dependsOn,
              attemptCount: clean.attemptCount,
              maxAttempts: clean.maxAttempts,
              inputEvidenceIdsJson: clean.inputEvidenceIds,
              outputEvidenceIdsJson: clean.outputEvidenceIds,
              requiresApproval: clean.requiresApproval,
              readOnly: clean.readOnly,
              changeSetId: clean.changeSetId ?? null,
              timingJson: clean.timing as unknown as Record<string, unknown>,
              timeoutAt: toDate(clean.timeoutAt),
              lastError: clean.lastError ?? null,
              updatedAt: toDate(clean.updatedAt) ?? now,
            },
          })
          .returning();
        if (row) out.push(mapTaskRow(row));
      }
      return out;
    } catch (error) {
      throw sanitizeDbError('upsert tasks', error);
    }
  }

  async getTask(runId: string, taskId: string): Promise<TaskRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(aiTasks)
        .where(and(eq(aiTasks.runId, runId), eq(aiTasks.id, taskId)))
        .limit(1);
      return row ? mapTaskRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch task', error);
    }
  }

  async listTasks(runId: string): Promise<TaskRecord[]> {
    try {
      const rows = await this.db
        .select()
        .from(aiTasks)
        .where(eq(aiTasks.runId, runId))
        .orderBy(asc(aiTasks.createdAt));
      return rows.map(mapTaskRow);
    } catch (error) {
      throw sanitizeDbError('list tasks', error);
    }
  }

  async updateTask(
    runId: string,
    taskId: string,
    patch: Partial<TaskRecord>,
  ): Promise<TaskRecord | null> {
    try {
      const clean = redactForPersistence(patch);
      const values: Partial<typeof aiTasks.$inferInsert> = {
        updatedAt: toDate(clean.updatedAt) ?? new Date(),
      };
      if ('projectId' in clean) values.projectId = clean.projectId ?? null;
      if (clean.title !== undefined) values.title = clean.title;
      if (clean.objective !== undefined) values.objective = clean.objective;
      if (clean.assignedAgent !== undefined) values.agentId = clean.assignedAgent;
      if (clean.priority !== undefined) values.priority = clean.priority;
      if (clean.dependsOn !== undefined) values.dependsOnJson = clean.dependsOn;
      if (clean.status !== undefined) values.status = clean.status;
      if (clean.inputEvidenceIds !== undefined) {
        values.inputEvidenceIdsJson = clean.inputEvidenceIds;
      }
      if (clean.outputEvidenceIds !== undefined) {
        values.outputEvidenceIdsJson = clean.outputEvidenceIds;
      }
      if (clean.attemptCount !== undefined) values.attemptCount = clean.attemptCount;
      if (clean.maxAttempts !== undefined) values.maxAttempts = clean.maxAttempts;
      if ('timeoutAt' in clean) values.timeoutAt = toDate(clean.timeoutAt);
      if (clean.requiresApproval !== undefined) values.requiresApproval = clean.requiresApproval;
      if (clean.readOnly !== undefined) values.readOnly = clean.readOnly;
      if ('changeSetId' in clean) values.changeSetId = clean.changeSetId ?? null;
      if (clean.timing !== undefined) {
        values.timingJson = clean.timing as unknown as Record<string, unknown>;
      }
      if ('lastError' in clean) values.lastError = clean.lastError ?? null;

      const [row] = await this.db
        .update(aiTasks)
        .set(values)
        .where(and(eq(aiTasks.runId, runId), eq(aiTasks.id, taskId)))
        .returning();
      return row ? mapTaskRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('update task', error);
    }
  }

  async appendMessage(message: AgentMessage): Promise<AgentMessage> {
    try {
      const clean = redactForPersistence(message);
      const [row] = await this.db
        .insert(aiMessages)
        .values({
          id: clean.messageId,
          runId: clean.runId,
          taskId: clean.taskId ?? null,
          fromAgent: clean.fromAgent,
          toAgent: clean.toAgent,
          messageType: clean.messageType,
          payloadJson: clean.payload ?? {},
          correlationId: clean.correlationId ?? null,
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (row) return mapMessageRow(row);
      const [existing] = await this.db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.id, clean.messageId))
        .limit(1);
      return existing ? mapMessageRow(existing) : clean;
    } catch (error) {
      throw sanitizeDbError('append message', error);
    }
  }

  async listMessages(runId: string, limit = 200): Promise<AgentMessage[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
      const rows = await this.db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.runId, runId))
        .orderBy(desc(aiMessages.createdAt))
        .limit(safeLimit);
      return rows.reverse().map(mapMessageRow);
    } catch (error) {
      throw sanitizeDbError('list messages', error);
    }
  }

  async appendEvidence(evidence: EvidenceRecord): Promise<EvidenceRecord> {
    try {
      const clean = redactForPersistence(evidence);
      const [row] = await this.db
        .insert(aiEvidence)
        .values({
          id: clean.id,
          runId: clean.runId,
          taskId: clean.taskId ?? null,
          agentId: clean.agentId,
          evidenceType: clean.evidenceType,
          sourceTool: clean.sourceTool ?? null,
          sourceReference: clean.sourceReference ?? null,
          contentHash: clean.contentHash,
          summary: clean.summary,
          redactedPayloadJson: clean.redactedPayload ?? {},
          confidence: clean.confidence ?? null,
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (row) return mapEvidenceRow(row);
      const [existing] = await this.db
        .select()
        .from(aiEvidence)
        .where(eq(aiEvidence.id, clean.id))
        .limit(1);
      return existing ? mapEvidenceRow(existing) : clean;
    } catch (error) {
      throw sanitizeDbError('append evidence', error);
    }
  }

  async listEvidence(runId: string, limit = 200): Promise<EvidenceRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
      const rows = await this.db
        .select()
        .from(aiEvidence)
        .where(eq(aiEvidence.runId, runId))
        .orderBy(desc(aiEvidence.createdAt))
        .limit(safeLimit);
      return rows.reverse().map(mapEvidenceRow);
    } catch (error) {
      throw sanitizeDbError('list evidence', error);
    }
  }

  async upsertApproval(approval: ApprovalRecord): Promise<ApprovalRecord> {
    try {
      const clean = redactForPersistence(approval);
      const [row] = await this.db
        .insert(aiApprovals)
        .values({
          id: clean.id,
          runId: clean.runId,
          taskId: clean.taskId ?? null,
          actionType: clean.actionType,
          actionSummary: clean.actionSummary,
          requestedByAgent: clean.requestedByAgent,
          status: clean.status,
          approvedByUser: clean.approvedByUser ?? null,
          toolName: clean.toolName ?? null,
          argumentsDigest: clean.argumentsDigest ?? null,
          workspaceId: clean.workspaceId ?? null,
          expiresAt: toDate(clean.expiresAt),
          consumedAt: toDate(clean.consumedAt),
          createdAt: toDate(clean.createdAt) ?? new Date(),
          decidedAt: toDate(clean.decidedAt),
        })
        .onConflictDoUpdate({
          target: aiApprovals.id,
          set: {
            status: clean.status,
            approvedByUser: clean.approvedByUser ?? null,
            decidedAt: toDate(clean.decidedAt),
            ...(clean.toolName ? { toolName: clean.toolName } : {}),
            ...(clean.argumentsDigest ? { argumentsDigest: clean.argumentsDigest } : {}),
            ...(clean.workspaceId !== undefined ? { workspaceId: clean.workspaceId ?? null } : {}),
            ...(clean.expiresAt !== undefined ? { expiresAt: toDate(clean.expiresAt) } : {}),
            ...(clean.consumedAt !== undefined ? { consumedAt: toDate(clean.consumedAt) } : {}),
          },
        })
        .returning();
      return mapApprovalRow(row!);
    } catch (error) {
      throw sanitizeDbError('upsert approval', error);
    }
  }

  async getApproval(approvalId: string): Promise<ApprovalRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(aiApprovals)
        .where(eq(aiApprovals.id, approvalId))
        .limit(1);
      return row ? mapApprovalRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch approval', error);
    }
  }

  async listApprovals(runId: string): Promise<ApprovalRecord[]> {
    try {
      const rows = await this.db
        .select()
        .from(aiApprovals)
        .where(eq(aiApprovals.runId, runId))
        .orderBy(asc(aiApprovals.createdAt));
      return rows.map(mapApprovalRow);
    } catch (error) {
      throw sanitizeDbError('list approvals', error);
    }
  }

  async decideApprovalAtomic(input: {
    approvalId: string;
    runId: string;
    status: 'APPROVED' | 'REJECTED';
    approvedByUser: string;
    nowIso: string;
    expiresAt?: string | null;
  }): Promise<DecideApprovalResult> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const [updated] = await this.db
        .update(aiApprovals)
        .set({
          status: input.status,
          approvedByUser: input.approvedByUser.trim(),
          decidedAt: nowDate,
          ...(input.status === 'APPROVED' && input.expiresAt !== undefined
            ? { expiresAt: toDate(input.expiresAt) }
            : {}),
        })
        .where(
          and(
            eq(aiApprovals.id, input.approvalId),
            eq(aiApprovals.runId, input.runId),
            eq(aiApprovals.status, 'PENDING'),
            or(isNull(aiApprovals.expiresAt), gt(aiApprovals.expiresAt, nowDate)),
          ),
        )
        .returning();
      if (updated) {
        return { ok: true, approval: mapApprovalRow(updated) };
      }

      const [existing] = await this.db
        .select()
        .from(aiApprovals)
        .where(eq(aiApprovals.id, input.approvalId))
        .limit(1);
      if (!existing) {
        return {
          ok: false,
          code: 'NOT_FOUND',
          reason: `Approval "${input.approvalId}" not found.`,
        };
      }
      if (existing.runId !== input.runId) {
        return {
          ok: false,
          code: 'RUN_MISMATCH',
          reason: `Approval "${input.approvalId}" does not belong to run "${input.runId}".`,
        };
      }
      if (existing.status !== 'PENDING') {
        return {
          ok: false,
          code: 'ALREADY_DECIDED',
          reason: `Approval "${input.approvalId}" is already ${existing.status}.`,
        };
      }
      await this.db
        .update(aiApprovals)
        .set({ status: 'EXPIRED', decidedAt: existing.decidedAt ?? nowDate })
        .where(and(eq(aiApprovals.id, input.approvalId), eq(aiApprovals.status, 'PENDING')));
      return {
        ok: false,
        code: 'EXPIRED',
        reason: `Approval "${input.approvalId}" has expired.`,
      };
    } catch (error) {
      throw sanitizeDbError('decide approval', error);
    }
  }

  async findValidApproval(query: {
    runId: string;
    taskId: string | null;
    toolName: string;
    argumentsDigest: string;
    workspaceId?: string | null;
    nowIso: string;
  }): Promise<ApprovalRecord | null> {
    try {
      const nowDate = toDate(query.nowIso) ?? new Date();
      const conditions = [
        eq(aiApprovals.runId, query.runId),
        query.taskId === null ? isNull(aiApprovals.taskId) : eq(aiApprovals.taskId, query.taskId),
        eq(aiApprovals.toolName, query.toolName),
        eq(aiApprovals.argumentsDigest, query.argumentsDigest),
        eq(aiApprovals.status, 'APPROVED'),
        isNull(aiApprovals.consumedAt),
        or(isNull(aiApprovals.expiresAt), gt(aiApprovals.expiresAt, nowDate)),
      ];
      if (query.workspaceId !== undefined) {
        conditions.push(
          query.workspaceId === null
            ? isNull(aiApprovals.workspaceId)
            : eq(aiApprovals.workspaceId, query.workspaceId),
        );
      }
      const [row] = await this.db
        .select()
        .from(aiApprovals)
        .where(and(...conditions))
        .orderBy(desc(aiApprovals.decidedAt))
        .limit(1);
      return row ? mapApprovalRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('find valid approval', error);
    }
  }

  async consumeApprovalAtomic(input: {
    approvalId: string;
    nowIso: string;
  }): Promise<ApprovalRecord | null> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const [row] = await this.db
        .update(aiApprovals)
        .set({ consumedAt: nowDate })
        .where(
          and(
            eq(aiApprovals.id, input.approvalId),
            eq(aiApprovals.status, 'APPROVED'),
            isNull(aiApprovals.consumedAt),
            or(isNull(aiApprovals.expiresAt), gt(aiApprovals.expiresAt, nowDate)),
          ),
        )
        .returning();
      return row ? mapApprovalRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('consume approval', error);
    }
  }

  async expireStaleApprovals(nowIso: string): Promise<number> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const expired = await this.db
        .update(aiApprovals)
        .set({ status: 'EXPIRED', decidedAt: nowDate })
        .where(
          and(
            or(
              eq(aiApprovals.status, 'PENDING'),
              and(eq(aiApprovals.status, 'APPROVED'), isNull(aiApprovals.consumedAt)),
            ),
            lte(aiApprovals.expiresAt, nowDate),
          ),
        )
        .returning({ id: aiApprovals.id });
      return expired.length;
    } catch (error) {
      throw sanitizeDbError('expire stale approvals', error);
    }
  }

  async createToolRequest(request: ToolRequestRecord): Promise<ToolRequestRecord> {
    try {
      const clean = redactForPersistence(request);
      const [row] = await this.db
        .insert(aiToolRequests)
        .values({
          id: clean.id,
          runId: clean.runId,
          taskId: clean.taskId ?? null,
          ownerId: clean.ownerId,
          agentId: clean.agentId,
          toolName: clean.toolName,
          executionTarget: clean.executionTarget,
          status: clean.status,
          nonceHash: clean.nonceHash ?? null,
          argumentsDigest: clean.argumentsDigest,
          redactedArgumentsJson: clean.redactedArguments ?? {},
          requiredCapability: clean.requiredCapability ?? null,
          targetSessionId: clean.targetSessionId ?? null,
          workspaceId: clean.workspaceId ?? null,
          schemaVersion: clean.schemaVersion ?? 1,
          idempotencyKey: clean.idempotencyKey ?? null,
          attemptCount: clean.attemptCount,
          progressPercent: clean.progressPercent ?? null,
          progressMessage: clean.progressMessage ?? null,
          deliveredAt: toDate(clean.deliveredAt),
          acknowledgedAt: toDate(clean.acknowledgedAt),
          startedAt: toDate(clean.startedAt),
          lastHeartbeatAt: toDate(clean.lastHeartbeatAt),
          expiresAt: toDate(clean.expiresAt) ?? new Date(Date.now() + 10 * 60 * 1000),
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
          completedAt: toDate(clean.completedAt),
        })
        .onConflictDoNothing()
        .returning();
      if (row) return mapToolRequestRow(row);
      if (clean.idempotencyKey) {
        const [byKey] = await this.db
          .select()
          .from(aiToolRequests)
          .where(eq(aiToolRequests.idempotencyKey, clean.idempotencyKey))
          .limit(1);
        if (byKey) return mapToolRequestRow(byKey);
      }
      const [existing] = await this.db
        .select()
        .from(aiToolRequests)
        .where(eq(aiToolRequests.id, clean.id))
        .limit(1);
      return existing ? mapToolRequestRow(existing) : clean;
    } catch (error) {
      throw sanitizeDbError('create tool request', error);
    }
  }

  async getToolRequest(requestId: string): Promise<ToolRequestRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(aiToolRequests)
        .where(eq(aiToolRequests.id, requestId))
        .limit(1);
      return row ? mapToolRequestRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch tool request', error);
    }
  }

  async listToolRequests(runId: string): Promise<ToolRequestRecord[]> {
    try {
      const rows = await this.db
        .select()
        .from(aiToolRequests)
        .where(eq(aiToolRequests.runId, runId))
        .orderBy(asc(aiToolRequests.createdAt));
      return rows.map(mapToolRequestRow);
    } catch (error) {
      throw sanitizeDbError('list tool requests', error);
    }
  }

  async listPendingToolRequests(
    runId: string,
    ownerId: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<ToolRequestRecord[]> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const rows = await this.db
        .select()
        .from(aiToolRequests)
        .where(
          and(
            eq(aiToolRequests.runId, runId),
            eq(aiToolRequests.ownerId, ownerId),
            inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
            gt(aiToolRequests.expiresAt, nowDate),
          ),
        )
        .orderBy(asc(aiToolRequests.createdAt));
      return rows.map(mapToolRequestRow);
    } catch (error) {
      throw sanitizeDbError('list pending tool requests', error);
    }
  }

  async updateToolRequestStatus(
    requestId: string,
    status: ToolRequestStatus,
    nowIso: string,
  ): Promise<ToolRequestRecord | null> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const isDone =
        status === 'completed' || status === 'failed' || status === 'expired' || status === 'cancelled';
      const [row] = await this.db
        .update(aiToolRequests)
        .set({
          status,
          updatedAt: nowDate,
          ...(isDone ? { completedAt: nowDate } : {}),
        })
        .where(eq(aiToolRequests.id, requestId))
        .returning();
      return row ? mapToolRequestRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('update tool request status', error);
    }
  }

  async bindToolRequestDelivery(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    sessionId?: string | null;
    nowIso: string;
  }): Promise<ToolRequestRecord | null> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      return await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(aiToolRequests)
          .where(
            and(
              eq(aiToolRequests.id, input.requestId),
              eq(aiToolRequests.ownerId, input.ownerId),
              eq(aiToolRequests.runId, input.runId),
            ),
          )
          .limit(1);
        if (!existing) return null;
        if (!ACTIVE_TOOL_REQUEST_STATUSES.includes(existing.status as ToolRequestStatus)) {
          return null;
        }
        if (existing.expiresAt.getTime() < nowDate.getTime()) {
          await tx
            .update(aiToolRequests)
            .set({ status: 'expired', updatedAt: nowDate, completedAt: nowDate })
            .where(eq(aiToolRequests.id, existing.id));
          return null;
        }
        const nextStatus: ToolRequestStatus =
          existing.status === 'queued' || existing.status === 'waiting_for_device'
            ? 'delivered'
            : (existing.status as ToolRequestStatus);
        const [updated] = await tx
          .update(aiToolRequests)
          .set({
            status: nextStatus,
            nonceHash: input.nonceHash,
            targetSessionId: input.sessionId ?? existing.targetSessionId ?? null,
            deliveredAt: existing.deliveredAt ?? nowDate,
            lastHeartbeatAt: nowDate,
            updatedAt: nowDate,
          })
          .where(
            and(
              eq(aiToolRequests.id, existing.id),
              inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
            ),
          )
          .returning();
        return updated ? mapToolRequestRow(updated) : null;
      });
    } catch (error) {
      throw sanitizeDbError('bind tool request delivery', error);
    }
  }

  async acknowledgeToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    sessionId?: string | null;
    workspaceId?: string | null;
    nowIso: string;
  }): Promise<ToolTransitionResult> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      return await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(aiToolRequests)
          .where(eq(aiToolRequests.id, input.requestId))
          .limit(1);
        if (!existing) {
          return {
            ok: false as const,
            code: 'NOT_FOUND' as const,
            reason: `Tool request "${input.requestId}" not found.`,
          };
        }
        if (existing.ownerId !== input.ownerId || existing.runId !== input.runId) {
          return {
            ok: false as const,
            code: 'REQUEST_SCOPE_MISMATCH' as const,
            reason: 'Tool acknowledgement does not match request owner/run.',
          };
        }
        if (existing.expiresAt.getTime() < nowDate.getTime()) {
          await tx
            .update(aiToolRequests)
            .set({ status: 'expired', updatedAt: nowDate, completedAt: nowDate })
            .where(
              and(
                eq(aiToolRequests.id, existing.id),
                inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
              ),
            );
          return {
            ok: false as const,
            code: 'REQUEST_EXPIRED' as const,
            reason: `Tool request "${input.requestId}" expired.`,
          };
        }
        if (!ACTIVE_TOOL_REQUEST_STATUSES.includes(existing.status as ToolRequestStatus)) {
          return {
            ok: false as const,
            code: 'INVALID_STATE' as const,
            reason: `Tool request "${input.requestId}" is already ${existing.status}.`,
          };
        }
        if (existing.nonceHash && !safeHashEqual(existing.nonceHash, input.nonceHash)) {
          return {
            ok: false as const,
            code: 'INVALID_NONCE' as const,
            reason: 'Tool acknowledgement nonce verification failed.',
          };
        }
        if (
          existing.targetSessionId &&
          input.sessionId &&
          existing.targetSessionId !== input.sessionId
        ) {
          return {
            ok: false as const,
            code: 'SESSION_MISMATCH' as const,
            reason: 'Tool request is bound to a newer device session.',
          };
        }
        if (
          existing.workspaceId &&
          input.workspaceId !== undefined &&
          input.workspaceId !== existing.workspaceId
        ) {
          return {
            ok: false as const,
            code: 'WORKSPACE_MISMATCH' as const,
            reason: 'Active workspace does not match the tool request workspace.',
          };
        }
        if (
          existing.status === 'acknowledged' ||
          existing.status === 'running' ||
          existing.status === 'result_pending'
        ) {
          return { ok: true as const, request: mapToolRequestRow(existing), deduplicated: true };
        }
        const [updated] = await tx
          .update(aiToolRequests)
          .set({
            status: 'acknowledged',
            targetSessionId: input.sessionId ?? existing.targetSessionId ?? null,
            attemptCount: existing.attemptCount + 1,
            acknowledgedAt: existing.acknowledgedAt ?? nowDate,
            lastHeartbeatAt: nowDate,
            updatedAt: nowDate,
          })
          .where(eq(aiToolRequests.id, existing.id))
          .returning();
        return {
          ok: true as const,
          request: mapToolRequestRow(updated!),
          deduplicated: false,
        };
      });
    } catch (error) {
      throw sanitizeDbError('acknowledge tool request', error);
    }
  }

  async updateToolRequestProgressAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    status: Extract<
      ToolRequestStatus,
      'running' | 'result_pending' | 'waiting_for_device' | 'waiting_for_permission'
    >;
    sessionId?: string | null;
    progressPercent?: number | null;
    progressMessage?: string | null;
    nowIso: string;
  }): Promise<ToolTransitionResult> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      return await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(aiToolRequests)
          .where(eq(aiToolRequests.id, input.requestId))
          .limit(1);
        if (!existing) {
          return {
            ok: false as const,
            code: 'NOT_FOUND' as const,
            reason: `Tool request "${input.requestId}" not found.`,
          };
        }
        if (existing.ownerId !== input.ownerId || existing.runId !== input.runId) {
          return {
            ok: false as const,
            code: 'REQUEST_SCOPE_MISMATCH' as const,
            reason: 'Tool progress update does not match request owner/run.',
          };
        }
        if (existing.expiresAt.getTime() < nowDate.getTime()) {
          await tx
            .update(aiToolRequests)
            .set({ status: 'expired', updatedAt: nowDate, completedAt: nowDate })
            .where(eq(aiToolRequests.id, existing.id));
          return {
            ok: false as const,
            code: 'REQUEST_EXPIRED' as const,
            reason: `Tool request "${input.requestId}" expired.`,
          };
        }
        if (!ACTIVE_TOOL_REQUEST_STATUSES.includes(existing.status as ToolRequestStatus)) {
          return {
            ok: false as const,
            code: 'INVALID_STATE' as const,
            reason: `Tool request "${input.requestId}" is already ${existing.status}.`,
          };
        }
        if (existing.nonceHash && !safeHashEqual(existing.nonceHash, input.nonceHash)) {
          return {
            ok: false as const,
            code: 'INVALID_NONCE' as const,
            reason: 'Tool progress nonce verification failed.',
          };
        }
        if (
          existing.targetSessionId &&
          input.sessionId &&
          existing.targetSessionId !== input.sessionId
        ) {
          return {
            ok: false as const,
            code: 'SESSION_MISMATCH' as const,
            reason: 'Tool request is bound to a newer device session.',
          };
        }
        const clampedPct =
          typeof input.progressPercent === 'number' && Number.isFinite(input.progressPercent)
            ? Math.max(0, Math.min(100, Math.round(input.progressPercent)))
            : (existing.progressPercent ?? null);
        const safeMsg =
          typeof input.progressMessage === 'string'
            ? String(redactForPersistence(input.progressMessage)).slice(0, 300)
            : (existing.progressMessage ?? null);
        const deduplicated =
          existing.status === input.status && existing.progressPercent === clampedPct;
        const [updated] = await tx
          .update(aiToolRequests)
          .set({
            status: input.status,
            progressPercent: clampedPct,
            progressMessage: safeMsg,
            startedAt:
              input.status === 'running' ? (existing.startedAt ?? nowDate) : existing.startedAt,
            lastHeartbeatAt: nowDate,
            updatedAt: nowDate,
          })
          .where(eq(aiToolRequests.id, existing.id))
          .returning();
        return {
          ok: true as const,
          request: mapToolRequestRow(updated!),
          deduplicated,
        };
      });
    } catch (error) {
      throw sanitizeDbError('update tool request progress', error);
    }
  }

  async cancelToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nowIso: string;
  }): Promise<ToolRequestRecord | null> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const [row] = await this.db
        .update(aiToolRequests)
        .set({ status: 'cancelled', updatedAt: nowDate, completedAt: nowDate })
        .where(
          and(
            eq(aiToolRequests.id, input.requestId),
            eq(aiToolRequests.ownerId, input.ownerId),
            eq(aiToolRequests.runId, input.runId),
            inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
          ),
        )
        .returning();
      return row ? mapToolRequestRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('cancel tool request', error);
    }
  }

  async completeToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash?: string | null;
    sessionId?: string | null;
    resultIdempotencyKey?: string | null;
    receipt: ToolReceiptRecord;
    nowIso: string;
  }): Promise<CompleteToolRequestResult> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      return await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(aiToolRequests)
          .where(eq(aiToolRequests.id, input.requestId))
          .limit(1);
        if (!existing) {
          return {
            ok: false as const,
            code: 'UNKNOWN_OR_COMPLETED_REQUEST' as const,
            reason: `Tool request "${input.requestId}" not found or already completed.`,
          };
        }
        if (existing.ownerId !== input.ownerId || existing.runId !== input.runId) {
          return {
            ok: false as const,
            code: 'REQUEST_SCOPE_MISMATCH' as const,
            reason: 'Tool result does not match request owner/run.',
          };
        }
        if (input.nonceHash !== undefined && existing.nonceHash) {
          if (!safeHashEqual(existing.nonceHash, input.nonceHash)) {
            return {
              ok: false as const,
              code: 'INVALID_NONCE' as const,
              reason: 'Client tool result nonce verification failed.',
            };
          }
        }
        if (
          existing.targetSessionId &&
          input.sessionId &&
          existing.targetSessionId !== input.sessionId
        ) {
          return {
            ok: false as const,
            code: 'SESSION_MISMATCH' as const,
            reason: 'Tool result came from a stale device session.',
          };
        }
        if (!ACTIVE_TOOL_REQUEST_STATUSES.includes(existing.status as ToolRequestStatus)) {
          if (input.resultIdempotencyKey) {
            const [existingReceipt] = await tx
              .select()
              .from(aiToolReceipts)
              .where(eq(aiToolReceipts.requestId, existing.id))
              .limit(1);
            if (
              existingReceipt &&
              existingReceipt.resultIdempotencyKey &&
              existingReceipt.resultIdempotencyKey === input.resultIdempotencyKey
            ) {
              return {
                ok: true as const,
                request: mapToolRequestRow(existing),
                receipt: mapToolReceiptRow(existingReceipt),
                deduplicated: true,
              };
            }
          }
          return {
            ok: false as const,
            code: 'UNKNOWN_OR_COMPLETED_REQUEST' as const,
            reason: `Tool request "${input.requestId}" is already ${existing.status}.`,
          };
        }
        if (existing.expiresAt.getTime() < nowDate.getTime()) {
          await tx
            .update(aiToolRequests)
            .set({ status: 'expired', updatedAt: nowDate, completedAt: nowDate })
            .where(
              and(
                eq(aiToolRequests.id, existing.id),
                inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
              ),
            );
          return {
            ok: false as const,
            code: 'REQUEST_EXPIRED' as const,
            reason: `Tool request "${input.requestId}" expired.`,
          };
        }

        const nextStatus: ToolRequestStatus = input.receipt.ok ? 'completed' : 'failed';
        const [updatedReq] = await tx
          .update(aiToolRequests)
          .set({
            status: nextStatus,
            attemptCount: existing.attemptCount + 1,
            progressPercent: input.receipt.ok ? 100 : (existing.progressPercent ?? null),
            lastHeartbeatAt: nowDate,
            updatedAt: nowDate,
            completedAt: nowDate,
          })
          .where(
            and(
              eq(aiToolRequests.id, existing.id),
              inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
              gt(aiToolRequests.expiresAt, nowDate),
            ),
          )
          .returning();
        if (!updatedReq) {
          return {
            ok: false as const,
            code: 'UNKNOWN_OR_COMPLETED_REQUEST' as const,
            reason: `Tool request "${input.requestId}" was already completed concurrently.`,
          };
        }

        const cleanReceipt = redactForPersistence(input.receipt);
        const [insertedReceipt] = await tx
          .insert(aiToolReceipts)
          .values({
            id: cleanReceipt.id,
            requestId: existing.id,
            runId: existing.runId,
            taskId: existing.taskId ?? null,
            ownerId: existing.ownerId,
            agentId: existing.agentId,
            toolName: existing.toolName,
            ok: cleanReceipt.ok,
            summary: cleanReceipt.summary,
            redactedResultJson: cleanReceipt.redactedResult ?? {},
            errorText: cleanReceipt.errorText ?? null,
            sourceReference: cleanReceipt.sourceReference ?? null,
            evidenceId: cleanReceipt.evidenceId ?? null,
            durationMs: cleanReceipt.durationMs,
            toolVersion: cleanReceipt.toolVersion ?? null,
            deviceContextJson: cleanReceipt.deviceContext ?? null,
            evidenceRefsJson: Array.isArray(cleanReceipt.evidenceRefs)
              ? cleanReceipt.evidenceRefs
              : [],
            clientSessionId: cleanReceipt.clientSessionId ?? input.sessionId ?? null,
            resultIdempotencyKey:
              input.resultIdempotencyKey ?? cleanReceipt.resultIdempotencyKey ?? null,
            submittedAt: toDate(cleanReceipt.submittedAt) ?? nowDate,
            createdAt: toDate(cleanReceipt.createdAt) ?? nowDate,
          })
          .returning();

        return {
          ok: true as const,
          request: mapToolRequestRow(updatedReq),
          receipt: mapToolReceiptRow(insertedReceipt!),
          deduplicated: false,
        };
      });
    } catch (error) {
      throw sanitizeDbError('complete tool request', error);
    }
  }

  async attachEvidenceToToolReceipt(requestId: string, evidenceId: string): Promise<void> {
    try {
      await this.db
        .update(aiToolReceipts)
        .set({ evidenceId })
        .where(eq(aiToolReceipts.requestId, requestId));
    } catch (error) {
      throw sanitizeDbError('attach evidence to tool receipt', error);
    }
  }

  async getToolReceipt(requestId: string): Promise<ToolReceiptRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(aiToolReceipts)
        .where(eq(aiToolReceipts.requestId, requestId))
        .limit(1);
      return row ? mapToolReceiptRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch tool receipt', error);
    }
  }

  async listToolReceipts(runId: string): Promise<ToolReceiptRecord[]> {
    try {
      const rows = await this.db
        .select()
        .from(aiToolReceipts)
        .where(eq(aiToolReceipts.runId, runId))
        .orderBy(asc(aiToolReceipts.createdAt));
      return rows.map(mapToolReceiptRow);
    } catch (error) {
      throw sanitizeDbError('list tool receipts', error);
    }
  }

  async countToolRequests(runId: string, taskId?: string, sinceIso?: string): Promise<number> {
    try {
      const clauses = [eq(aiToolRequests.runId, runId)];
      if (taskId !== undefined) {
        clauses.push(eq(aiToolRequests.taskId, taskId));
      }
      if (sinceIso) {
        const sinceDate = toDate(sinceIso);
        if (sinceDate) {
          clauses.push(gte(aiToolRequests.createdAt, sinceDate));
        }
      }
      const condition = clauses.length === 1 ? clauses[0]! : and(...clauses);
      const [row] = await this.db.select({ value: count() }).from(aiToolRequests).where(condition);
      return Number(row?.value ?? 0);
    } catch (error) {
      throw sanitizeDbError('count tool requests', error);
    }
  }

  async cancelToolRequestsForRun(runId: string, nowIso: string): Promise<number> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const updated = await this.db
        .update(aiToolRequests)
        .set({ status: 'cancelled', updatedAt: nowDate, completedAt: nowDate })
        .where(
          and(
            eq(aiToolRequests.runId, runId),
            inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
          ),
        )
        .returning({ id: aiToolRequests.id });
      return updated.length;
    } catch (error) {
      throw sanitizeDbError('cancel tool requests for run', error);
    }
  }

  async expireStaleToolRequests(nowIso: string): Promise<number> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const expired = await this.db
        .update(aiToolRequests)
        .set({ status: 'expired', updatedAt: nowDate, completedAt: nowDate })
        .where(
          and(
            inArray(aiToolRequests.status, ACTIVE_TOOL_REQUEST_STATUSES),
            lte(aiToolRequests.expiresAt, nowDate),
          ),
        )
        .returning({ id: aiToolRequests.id });
      return expired.length;
    } catch (error) {
      throw sanitizeDbError('expire stale tool requests', error);
    }
  }

  async enqueueJob(job: AgentJobRecord): Promise<AgentJobRecord> {
    try {
      const clean = redactForPersistence(job);
      const [row] = await this.db
        .insert(aiJobs)
        .values({
          id: clean.id,
          runId: clean.runId,
          ownerId: clean.ownerId,
          workspaceId: clean.workspaceId ?? null,
          jobType: clean.jobType,
          status: clean.status,
          currentAgent: clean.currentAgent ?? null,
          currentStep: clean.currentStep ?? null,
          attemptCount: clean.attemptCount,
          maxAttempts: clean.maxAttempts,
          nextAttemptAt: toDate(clean.nextAttemptAt) ?? new Date(),
          leaseOwner: clean.leaseOwner ?? null,
          leaseExpiresAt: toDate(clean.leaseExpiresAt),
          heartbeatAt: toDate(clean.heartbeatAt),
          checkpointId: clean.checkpointId ?? null,
          cancelRequested: clean.cancelRequested,
          idempotencyKey: clean.idempotencyKey ?? null,
          lastError: clean.lastError ?? null,
          resultJson: clean.result ?? null,
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
          completedAt: toDate(clean.completedAt),
        })
        .onConflictDoNothing()
        .returning();
      if (row) return mapJobRow(row);
      if (clean.idempotencyKey) {
        const [byKey] = await this.db
          .select()
          .from(aiJobs)
          .where(eq(aiJobs.idempotencyKey, clean.idempotencyKey))
          .limit(1);
        if (byKey) return mapJobRow(byKey);
      }
      const [existing] = await this.db
        .select()
        .from(aiJobs)
        .where(eq(aiJobs.id, clean.id))
        .limit(1);
      return existing ? mapJobRow(existing) : clean;
    } catch (error) {
      throw sanitizeDbError('enqueue worker job', error);
    }
  }

  async getJob(jobId: string): Promise<AgentJobRecord | null> {
    try {
      const [row] = await this.db.select().from(aiJobs).where(eq(aiJobs.id, jobId)).limit(1);
      return row ? mapJobRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch worker job', error);
    }
  }

  async getLatestJobForRun(runId: string): Promise<AgentJobRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(aiJobs)
        .where(eq(aiJobs.runId, runId))
        .orderBy(desc(aiJobs.createdAt))
        .limit(1);
      return row ? mapJobRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch latest worker job', error);
    }
  }

  async listJobsForRun(runId: string, limit = 20): Promise<AgentJobRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const rows = await this.db
        .select()
        .from(aiJobs)
        .where(eq(aiJobs.runId, runId))
        .orderBy(desc(aiJobs.createdAt))
        .limit(safeLimit);
      return rows.map(mapJobRow);
    } catch (error) {
      throw sanitizeDbError('list worker jobs', error);
    }
  }

  async claimNextJobAtomic(input: {
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
  }): Promise<AgentJobRecord | null> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const leaseExpires = new Date(
        nowDate.getTime() + Math.max(5_000, input.leaseDurationMs),
      );
      return await this.db.transaction(async (tx) => {
        // Select one eligible queued/retry_wait/expired-lease job with SKIP LOCKED
        const candidateRows = await tx
          .select({ id: aiJobs.id, status: aiJobs.status, attemptCount: aiJobs.attemptCount, maxAttempts: aiJobs.maxAttempts })
          .from(aiJobs)
          .where(
            and(
              eq(aiJobs.cancelRequested, false),
              or(
                and(
                  inArray(aiJobs.status, ['queued', 'retry_wait']),
                  lte(aiJobs.nextAttemptAt, nowDate),
                ),
                and(
                  inArray(aiJobs.status, ['claimed', 'running']),
                  lte(aiJobs.leaseExpiresAt, nowDate),
                ),
              ),
            ),
          )
          .orderBy(asc(aiJobs.nextAttemptAt))
          .limit(1)
          .for('update', { skipLocked: true });

        const picked = candidateRows[0];
        if (!picked) return null;

        if (
          picked.attemptCount >= picked.maxAttempts &&
          (picked.status === 'claimed' || picked.status === 'running')
        ) {
          await tx
            .update(aiJobs)
            .set({
              status: 'dead_letter',
              leaseOwner: null,
              leaseExpiresAt: null,
              lastError: 'Max worker attempts exceeded after lease expiry.',
              updatedAt: nowDate,
              completedAt: nowDate,
            })
            .where(eq(aiJobs.id, picked.id));
          return null;
        }

        const [claimed] = await tx
          .update(aiJobs)
          .set({
            status: 'claimed',
            attemptCount: sql`${aiJobs.attemptCount} + 1`,
            leaseOwner: input.workerId,
            leaseExpiresAt: leaseExpires,
            heartbeatAt: nowDate,
            updatedAt: nowDate,
          })
          .where(eq(aiJobs.id, picked.id))
          .returning();

        return claimed ? mapJobRow(claimed) : null;
      });
    } catch (error) {
      throw sanitizeDbError('claim next worker job', error);
    }
  }

  async renewJobLeaseAtomic(input: {
    jobId: string;
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
    status?: Extract<JobStatus, 'claimed' | 'running'>;
    currentAgent?: AgentId | null;
    currentStep?: string | null;
    checkpointId?: string | null;
  }): Promise<RenewJobLeaseResult> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const leaseExpires = new Date(
        nowDate.getTime() + Math.max(5_000, input.leaseDurationMs),
      );
      const setValues: Partial<typeof aiJobs.$inferInsert> = {
        leaseExpiresAt: leaseExpires,
        heartbeatAt: nowDate,
        updatedAt: nowDate,
      };
      if (input.status !== undefined) setValues.status = input.status;
      if (input.currentAgent !== undefined) setValues.currentAgent = input.currentAgent;
      if (input.currentStep !== undefined) setValues.currentStep = input.currentStep;
      if (input.checkpointId !== undefined) setValues.checkpointId = input.checkpointId;

      const [updated] = await this.db
        .update(aiJobs)
        .set(setValues)
        .where(
          and(
            eq(aiJobs.id, input.jobId),
            eq(aiJobs.leaseOwner, input.workerId),
            eq(aiJobs.cancelRequested, false),
            notInArray(aiJobs.status, TERMINAL_JOB_STATUSES),
          ),
        )
        .returning();
      if (updated) return { ok: true, job: mapJobRow(updated) };

      const [existing] = await this.db
        .select({ leaseOwner: aiJobs.leaseOwner, cancelRequested: aiJobs.cancelRequested })
        .from(aiJobs)
        .where(eq(aiJobs.id, input.jobId))
        .limit(1);
      return {
        ok: false,
        lostLease: !existing || existing.leaseOwner !== input.workerId,
        cancelRequested: Boolean(existing?.cancelRequested),
      };
    } catch (error) {
      throw sanitizeDbError('renew worker job lease', error);
    }
  }

  async releaseJobForWait(input: {
    jobId: string;
    workerId: string;
    status: Extract<JobStatus, 'queued' | 'waiting_for_device' | 'waiting_for_approval' | 'retry_wait'>;
    nowIso: string;
    nextAttemptAt?: string;
    lastError?: string | null;
    checkpointId?: string | null;
  }): Promise<AgentJobRecord | null> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const [existing] = await this.db
        .select({ cancelRequested: aiJobs.cancelRequested })
        .from(aiJobs)
        .where(and(eq(aiJobs.id, input.jobId), eq(aiJobs.leaseOwner, input.workerId)))
        .limit(1);
      if (!existing) return null;

      const isCancelled = existing.cancelRequested;
      const [updated] = await this.db
        .update(aiJobs)
        .set({
          status: isCancelled ? 'cancelled' : input.status,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextAttemptAt: toDate(input.nextAttemptAt) ?? nowDate,
          ...(input.lastError !== undefined
            ? {
                lastError: input.lastError
                  ? String(redactForPersistence(input.lastError)).slice(0, 420)
                  : null,
              }
            : {}),
          ...(input.checkpointId !== undefined ? { checkpointId: input.checkpointId } : {}),
          updatedAt: nowDate,
          ...(isCancelled ? { completedAt: nowDate } : {}),
        })
        .where(
          and(
            eq(aiJobs.id, input.jobId),
            eq(aiJobs.leaseOwner, input.workerId),
            notInArray(aiJobs.status, TERMINAL_JOB_STATUSES),
          ),
        )
        .returning();
      return updated ? mapJobRow(updated) : null;
    } catch (error) {
      throw sanitizeDbError('release worker job', error);
    }
  }

  async completeJobAtomic(input: {
    jobId: string;
    workerId: string;
    status: Extract<JobStatus, 'completed' | 'failed' | 'cancelled' | 'dead_letter'>;
    nowIso: string;
    lastError?: string | null;
    result?: Record<string, unknown> | null;
    checkpointId?: string | null;
  }): Promise<AgentJobRecord | null> {
    try {
      const nowDate = toDate(input.nowIso) ?? new Date();
      const [updated] = await this.db
        .update(aiJobs)
        .set({
          status: input.status,
          leaseOwner: null,
          leaseExpiresAt: null,
          ...(input.lastError !== undefined
            ? {
                lastError: input.lastError
                  ? String(redactForPersistence(input.lastError)).slice(0, 420)
                  : null,
              }
            : {}),
          ...(input.result !== undefined ? { resultJson: redactForPersistence(input.result) } : {}),
          ...(input.checkpointId !== undefined ? { checkpointId: input.checkpointId } : {}),
          updatedAt: nowDate,
          completedAt: nowDate,
        })
        .where(
          and(
            eq(aiJobs.id, input.jobId),
            eq(aiJobs.leaseOwner, input.workerId),
            notInArray(aiJobs.status, TERMINAL_JOB_STATUSES),
          ),
        )
        .returning();
      return updated ? mapJobRow(updated) : null;
    } catch (error) {
      throw sanitizeDbError('complete worker job', error);
    }
  }

  async requestJobCancel(runId: string, nowIso: string): Promise<number> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const immediate = await this.db
        .update(aiJobs)
        .set({
          cancelRequested: true,
          status: 'cancelled',
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowDate,
          completedAt: nowDate,
        })
        .where(
          and(
            eq(aiJobs.runId, runId),
            inArray(aiJobs.status, ['queued', 'retry_wait', ...WAIT_JOB_STATUSES]),
          ),
        )
        .returning({ id: aiJobs.id });

      const active = await this.db
        .update(aiJobs)
        .set({ cancelRequested: true, updatedAt: nowDate })
        .where(
          and(eq(aiJobs.runId, runId), inArray(aiJobs.status, ['claimed', 'running'])),
        )
        .returning({ id: aiJobs.id });

      return immediate.length + active.length;
    } catch (error) {
      throw sanitizeDbError('request worker job cancellation', error);
    }
  }

  async recoverExpiredJobs(nowIso: string): Promise<{ requeued: number; deadLettered: number }> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const cancelled = await this.db
        .update(aiJobs)
        .set({
          status: 'cancelled',
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowDate,
          completedAt: nowDate,
        })
        .where(
          and(
            inArray(aiJobs.status, ['claimed', 'running']),
            lte(aiJobs.leaseExpiresAt, nowDate),
            eq(aiJobs.cancelRequested, true),
          ),
        )
        .returning({ id: aiJobs.id });
      void cancelled;

      const dead = await this.db
        .update(aiJobs)
        .set({
          status: 'dead_letter',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: 'Worker lease expired after max attempts.',
          updatedAt: nowDate,
          completedAt: nowDate,
        })
        .where(
          and(
            inArray(aiJobs.status, ['claimed', 'running']),
            lte(aiJobs.leaseExpiresAt, nowDate),
            eq(aiJobs.cancelRequested, false),
            sql`${aiJobs.attemptCount} >= ${aiJobs.maxAttempts}`,
          ),
        )
        .returning({ id: aiJobs.id });

      const requeued = await this.db
        .update(aiJobs)
        .set({
          status: 'queued',
          leaseOwner: null,
          leaseExpiresAt: null,
          nextAttemptAt: nowDate,
          updatedAt: nowDate,
        })
        .where(
          and(
            inArray(aiJobs.status, ['claimed', 'running']),
            lte(aiJobs.leaseExpiresAt, nowDate),
            eq(aiJobs.cancelRequested, false),
            sql`${aiJobs.attemptCount} < ${aiJobs.maxAttempts}`,
          ),
        )
        .returning({ id: aiJobs.id });

      return { requeued: requeued.length, deadLettered: dead.length };
    } catch (error) {
      throw sanitizeDbError('recover expired worker jobs', error);
    }
  }

  async appendEvent(event: AgentEventRecord): Promise<AgentEventRecord> {
    try {
      const clean = redactForPersistence(event);
      const [row] = await this.db
        .insert(aiAgentEvents)
        .values({
          id: clean.id,
          runId: clean.runId,
          taskId: clean.taskId ?? null,
          agentId: clean.agentId ?? null,
          eventType: clean.eventType,
          safePayloadJson: clean.safePayload ?? {},
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (row) return mapEventRow(row);
      return clean;
    } catch (error) {
      throw sanitizeDbError('append event', error);
    }
  }

  async listEvents(
    runId: string,
    afterEventId?: string,
    limit = 200,
  ): Promise<AgentEventRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
      let afterSeq: number | null = null;
      if (afterEventId) {
        const [cursor] = await this.db
          .select({ seq: aiAgentEvents.seq })
          .from(aiAgentEvents)
          .where(and(eq(aiAgentEvents.runId, runId), eq(aiAgentEvents.id, afterEventId)))
          .limit(1);
        if (cursor) afterSeq = cursor.seq;
      }

      const condition =
        afterSeq !== null
          ? and(eq(aiAgentEvents.runId, runId), gt(aiAgentEvents.seq, afterSeq))
          : eq(aiAgentEvents.runId, runId);

      const rows = await this.db
        .select()
        .from(aiAgentEvents)
        .where(condition)
        .orderBy(asc(aiAgentEvents.seq))
        .limit(safeLimit);
      return rows.map(mapEventRow);
    } catch (error) {
      throw sanitizeDbError('list events', error);
    }
  }

  async saveCheckpoint(checkpoint: CheckpointRecord): Promise<CheckpointRecord> {
    try {
      const clean = redactForPersistence(checkpoint);
      const [row] = await this.db
        .insert(aiCheckpoints)
        .values({
          id: clean.id,
          runId: clean.runId,
          checkpointNumber: clean.checkpointNumber,
          stateJson: clean.state ?? {},
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: [aiCheckpoints.runId, aiCheckpoints.checkpointNumber],
          set: {
            stateJson: clean.state ?? {},
            createdAt: toDate(clean.createdAt) ?? new Date(),
          },
        })
        .returning();
      return mapCheckpointRow(row!);
    } catch (error) {
      throw sanitizeDbError('save checkpoint', error);
    }
  }

  async getLatestCheckpoint(runId: string): Promise<CheckpointRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(aiCheckpoints)
        .where(eq(aiCheckpoints.runId, runId))
        .orderBy(desc(aiCheckpoints.checkpointNumber))
        .limit(1);
      return row ? mapCheckpointRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('fetch latest checkpoint', error);
    }
  }

  async listCheckpoints(runId: string, limit = 50): Promise<CheckpointRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
      const rows = await this.db
        .select()
        .from(aiCheckpoints)
        .where(eq(aiCheckpoints.runId, runId))
        .orderBy(desc(aiCheckpoints.checkpointNumber))
        .limit(safeLimit);
      return rows.reverse().map(mapCheckpointRow);
    } catch (error) {
      throw sanitizeDbError('list checkpoints', error);
    }
  }

  async upsertTaskMemory(record: TaskMemoryRecord): Promise<TaskMemoryRecord> {
    try {
      const clean = redactForPersistence(record);
      const now = new Date();
      const [row] = await this.db
        .insert(aiTaskMemory)
        .values({
          id: clean.id,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          runId: clean.runId ?? null,
          taskId: clean.taskId ?? null,
          category: clean.category,
          title: String(clean.title).slice(0, 240),
          contentText: String(clean.content).slice(0, 4000),
          evidenceIdsJson: Array.isArray(clean.evidenceIds) ? clean.evidenceIds.slice(0, 50) : [],
          sourceAgent: clean.sourceAgent ?? null,
          status: clean.status,
          expiresAt: toDate(clean.expiresAt),
          createdAt: toDate(clean.createdAt) ?? now,
          updatedAt: toDate(clean.updatedAt) ?? now,
        })
        .onConflictDoUpdate({
          target: aiTaskMemory.id,
          set: {
            category: clean.category,
            title: String(clean.title).slice(0, 240),
            contentText: String(clean.content).slice(0, 4000),
            evidenceIdsJson: Array.isArray(clean.evidenceIds) ? clean.evidenceIds.slice(0, 50) : [],
            status: clean.status,
            expiresAt: toDate(clean.expiresAt),
            updatedAt: toDate(clean.updatedAt) ?? now,
          },
        })
        .returning();
      return mapTaskMemoryRow(row!);
    } catch (error) {
      throw sanitizeDbError('upsert task memory', error);
    }
  }

  async listTaskMemory(query: {
    ownerId: string;
    projectId: string;
    category?: TaskMemoryCategory;
    runId?: string;
    limit?: number;
    nowIso?: string;
  }): Promise<TaskMemoryRecord[]> {
    try {
      const nowDate = toDate(query.nowIso) ?? new Date();
      const safeLimit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
      const conditions = [
        eq(aiTaskMemory.ownerId, query.ownerId),
        eq(aiTaskMemory.projectId, query.projectId),
        or(isNull(aiTaskMemory.expiresAt), gt(aiTaskMemory.expiresAt, nowDate)),
      ];
      if (query.category) conditions.push(eq(aiTaskMemory.category, query.category));
      if (query.runId) conditions.push(eq(aiTaskMemory.runId, query.runId));

      const rows = await this.db
        .select()
        .from(aiTaskMemory)
        .where(and(...conditions))
        .orderBy(desc(aiTaskMemory.updatedAt))
        .limit(safeLimit);
      return rows.map(mapTaskMemoryRow);
    } catch (error) {
      throw sanitizeDbError('list task memory', error);
    }
  }

  async deleteTaskMemory(input: {
    id: string;
    ownerId: string;
    projectId: string;
  }): Promise<boolean> {
    try {
      const deleted = await this.db
        .delete(aiTaskMemory)
        .where(
          and(
            eq(aiTaskMemory.id, input.id),
            eq(aiTaskMemory.ownerId, input.ownerId),
            eq(aiTaskMemory.projectId, input.projectId),
          ),
        )
        .returning({ id: aiTaskMemory.id });
      return deleted.length > 0;
    } catch (error) {
      throw sanitizeDbError('delete task memory', error);
    }
  }

  async pruneExpiredTaskMemory(nowIso: string): Promise<number> {
    try {
      const nowDate = toDate(nowIso) ?? new Date();
      const deleted = await this.db
        .delete(aiTaskMemory)
        .where(lte(aiTaskMemory.expiresAt, nowDate))
        .returning({ id: aiTaskMemory.id });
      return deleted.length;
    } catch (error) {
      throw sanitizeDbError('prune expired task memory', error);
    }
  }

  async recordProviderUsage(record: ProviderUsageRecord): Promise<ProviderUsageRecord> {
    try {
      const clean = redactForPersistence(record);
      const [row] = await this.db
        .insert(aiProviderUsage)
        .values({
          id: clean.id,
          ownerId: clean.ownerId,
          runId: clean.runId ?? null,
          taskId: clean.taskId ?? null,
          agentId: clean.agentId,
          provider: clean.provider || 'gemini',
          model: clean.model,
          credentialSource: clean.credentialSource,
          ok: clean.ok,
          errorCode: clean.errorCode ?? null,
          httpStatus: clean.httpStatus ?? null,
          retryCount: clean.retryCount,
          usedFallbackModel: clean.usedFallbackModel,
          durationMs: clean.durationMs,
          inputTokens: clean.inputTokens ?? null,
          outputTokens: clean.outputTokens ?? null,
          totalTokens: clean.totalTokens ?? null,
          quotaPaused: clean.quotaPaused,
          retryAfterSeconds: clean.retryAfterSeconds ?? null,
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      return row ? mapProviderUsageRow(row) : clean;
    } catch (error) {
      throw sanitizeDbError('record provider usage', error);
    }
  }

  async listProviderUsage(query: {
    ownerId: string;
    runId?: string;
    agentId?: AgentId;
    limit?: number;
  }): Promise<ProviderUsageRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
      const conditions = [eq(aiProviderUsage.ownerId, query.ownerId)];
      if (query.runId) conditions.push(eq(aiProviderUsage.runId, query.runId));
      if (query.agentId) conditions.push(eq(aiProviderUsage.agentId, query.agentId));
      const rows = await this.db
        .select()
        .from(aiProviderUsage)
        .where(and(...conditions))
        .orderBy(desc(aiProviderUsage.createdAt))
        .limit(safeLimit);
      return rows.map(mapProviderUsageRow);
    } catch (error) {
      throw sanitizeDbError('list provider usage', error);
    }
  }

  async summarizeProviderUsage(query: {
    ownerId: string;
    runId?: string;
  }): Promise<ProviderUsageSummary> {
    const records = await this.listProviderUsage({
      ownerId: query.ownerId,
      runId: query.runId,
      limit: 500,
    });
    const byAgentMap = new Map<
      AgentId,
      {
        agentId: AgentId;
        requests: number;
        succeeded: number;
        failed: number;
        retries: number;
        quotaPauses: number;
        fallbackCalls: number;
        totalDurationMs: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        lastErrorCode: string | null;
        lastModel: string | null;
      }
    >();
    let totalSucceeded = 0;
    let totalFailed = 0;
    let totalRetries = 0;
    let totalQuotaPauses = 0;
    let totalFallbackCalls = 0;
    let totalDurationMs = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    for (const r of records) {
      let cur = byAgentMap.get(r.agentId);
      if (!cur) {
        cur = {
          agentId: r.agentId,
          requests: 0,
          succeeded: 0,
          failed: 0,
          retries: 0,
          quotaPauses: 0,
          fallbackCalls: 0,
          totalDurationMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          lastErrorCode: null,
          lastModel: null,
        };
        byAgentMap.set(r.agentId, cur);
      }
      cur.requests += 1;
      cur.lastModel = r.model;
      cur.retries += r.retryCount;
      cur.totalDurationMs += r.durationMs;
      cur.inputTokens += r.inputTokens ?? 0;
      cur.outputTokens += r.outputTokens ?? 0;
      cur.totalTokens += r.totalTokens ?? 0;
      if (r.ok) {
        cur.succeeded += 1;
        totalSucceeded += 1;
      } else {
        cur.failed += 1;
        totalFailed += 1;
        cur.lastErrorCode = r.errorCode;
      }
      if (r.quotaPaused) {
        cur.quotaPauses += 1;
        totalQuotaPauses += 1;
      }
      if (r.usedFallbackModel) {
        cur.fallbackCalls += 1;
        totalFallbackCalls += 1;
      }
      totalRetries += r.retryCount;
      totalDurationMs += r.durationMs;
      inputTokens += r.inputTokens ?? 0;
      outputTokens += r.outputTokens ?? 0;
      totalTokens += r.totalTokens ?? 0;
    }
    return {
      totalRequests: records.length,
      totalSucceeded,
      totalFailed,
      totalRetries,
      totalQuotaPauses,
      totalFallbackCalls,
      totalDurationMs,
      inputTokens,
      outputTokens,
      totalTokens,
      byAgent: Array.from(byAgentMap.values()).map((a) => ({
        ...a,
        avgDurationMs: a.requests > 0 ? Math.round(a.totalDurationMs / a.requests) : 0,
      })),
    };
  }

  async appendAuditEvent(record: AuditEventRecord): Promise<AuditEventRecord> {
    try {
      const clean = redactForPersistence({
        ...record,
        summary: String(record.summary).slice(0, 600),
      });
      const [row] = await this.db
        .insert(aiAuditEvents)
        .values({
          id: clean.id,
          ownerId: clean.ownerId,
          projectId: clean.projectId ?? null,
          runId: clean.runId ?? null,
          taskId: clean.taskId ?? null,
          agentId: clean.agentId ?? null,
          actorType: clean.actorType,
          actorId: clean.actorId,
          action: clean.action,
          target: clean.target ?? null,
          outcome: clean.outcome,
          summary: clean.summary,
          metadataJson: clean.metadata ?? {},
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      return row ? mapAuditEventRow(row) : clean;
    } catch (error) {
      throw sanitizeDbError('append audit event', error);
    }
  }

  async listAuditEvents(query: {
    ownerId: string;
    runId?: string;
    action?: AuditAction;
    limit?: number;
  }): Promise<AuditEventRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
      const conditions = [eq(aiAuditEvents.ownerId, query.ownerId)];
      if (query.runId) conditions.push(eq(aiAuditEvents.runId, query.runId));
      if (query.action) conditions.push(eq(aiAuditEvents.action, query.action));
      const rows = await this.db
        .select()
        .from(aiAuditEvents)
        .where(and(...conditions))
        .orderBy(desc(aiAuditEvents.createdAt))
        .limit(safeLimit);
      return rows.map(mapAuditEventRow);
    } catch (error) {
      throw sanitizeDbError('list audit events', error);
    }
  }

  async upsertCodeChangeset(record: CodeChangesetRecord): Promise<CodeChangesetRecord> {
    try {
      const clean = redactForPersistence({
        ...record,
        unifiedDiff: String(record.unifiedDiff ?? '').slice(0, 64_000),
        reviewerNotes: record.reviewerNotes ? String(record.reviewerNotes).slice(0, 2000) : null,
      });
      const createdAt = toDate(clean.createdAt) ?? new Date();
      const updatedAt = toDate(clean.updatedAt) ?? new Date();
      const rolledBackAt = toDate(clean.rolledBackAt);
      const values = {
        id: clean.id,
        ownerId: clean.ownerId,
        projectId: clean.projectId ?? null,
        runId: clean.runId ?? null,
        taskId: clean.taskId ?? null,
        repoKey: clean.repoKey,
        provider: clean.provider,
        repository: clean.repository,
        baseBranch: clean.baseBranch,
        taskBranch: clean.taskBranch,
        baseCommitSha: clean.baseCommitSha,
        status: clean.status,
        filesChangedJson: clean.filesChanged as unknown as Array<Record<string, unknown>>,
        unifiedDiff: clean.unifiedDiff,
        safetyReportJson: clean.safetyReport ?? {},
        validationSummaryJson: clean.validationSummary as unknown as Record<string, unknown>,
        reviewerDecision: clean.reviewerDecision,
        reviewerNotes: clean.reviewerNotes ?? null,
        approvalId: clean.approvalId ?? null,
        approvalStatus: clean.approvalStatus,
        pushedCommitSha: clean.pushedCommitSha ?? null,
        pushedCommitUrl: clean.pushedCommitUrl ?? null,
        rollbackAvailable: Boolean(clean.rollbackAvailable),
        rolledBackAt: rolledBackAt ?? null,
        createdAt,
        updatedAt,
      };
      const [row] = await this.db
        .insert(aiCodeChangesets)
        .values(values)
        .onConflictDoUpdate({
          target: aiCodeChangesets.id,
          set: {
            status: values.status,
            taskBranch: values.taskBranch,
            filesChangedJson: values.filesChangedJson,
            unifiedDiff: values.unifiedDiff,
            safetyReportJson: values.safetyReportJson,
            validationSummaryJson: values.validationSummaryJson,
            reviewerDecision: values.reviewerDecision,
            reviewerNotes: values.reviewerNotes,
            approvalId: values.approvalId,
            approvalStatus: values.approvalStatus,
            pushedCommitSha: values.pushedCommitSha,
            pushedCommitUrl: values.pushedCommitUrl,
            rollbackAvailable: values.rollbackAvailable,
            rolledBackAt: values.rolledBackAt,
            updatedAt: values.updatedAt,
          },
        })
        .returning();
      return row ? mapCodeChangesetRow(row) : clean;
    } catch (error) {
      throw sanitizeDbError('upsert code changeset', error);
    }
  }

  async getCodeChangeset(id: string, ownerId?: string): Promise<CodeChangesetRecord | null> {
    try {
      const conditions = [eq(aiCodeChangesets.id, id)];
      if (ownerId) conditions.push(eq(aiCodeChangesets.ownerId, ownerId));
      const [row] = await this.db
        .select()
        .from(aiCodeChangesets)
        .where(and(...conditions))
        .limit(1);
      return row ? mapCodeChangesetRow(row) : null;
    } catch (error) {
      throw sanitizeDbError('get code changeset', error);
    }
  }

  async listCodeChangesets(query: {
    ownerId: string;
    runId?: string;
    repoKey?: string;
    limit?: number;
  }): Promise<CodeChangesetRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
      const conditions = [eq(aiCodeChangesets.ownerId, query.ownerId)];
      if (query.runId) conditions.push(eq(aiCodeChangesets.runId, query.runId));
      if (query.repoKey) conditions.push(eq(aiCodeChangesets.repoKey, query.repoKey));
      const rows = await this.db
        .select()
        .from(aiCodeChangesets)
        .where(and(...conditions))
        .orderBy(desc(aiCodeChangesets.updatedAt))
        .limit(safeLimit);
      return rows.map(mapCodeChangesetRow);
    } catch (error) {
      throw sanitizeDbError('list code changesets', error);
    }
  }

  async upsertRoleProfile(profile: SpecialistRoleProfile): Promise<SpecialistRoleProfile> {
    try {
      const now = new Date();
      await this.db
        .insert(agentRoleProfiles)
        .values({
          roleId: profile.roleId,
          version: profile.version,
          department: profile.department,
          parentAgentId: profile.parentAgentId,
          displayName: profile.displayName,
          description: profile.description,
          readOnlyByDefault: profile.readOnlyByDefault,
          allowedToolNamesJson: [...profile.allowedToolNames],
          capabilitiesJson: [...profile.capabilities],
          deliverablesJson: [...profile.deliverables],
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: agentRoleProfiles.roleId,
          set: {
            version: profile.version,
            department: profile.department,
            parentAgentId: profile.parentAgentId,
            displayName: profile.displayName,
            description: profile.description,
            readOnlyByDefault: profile.readOnlyByDefault,
            allowedToolNamesJson: [...profile.allowedToolNames],
            capabilitiesJson: [...profile.capabilities],
            deliverablesJson: [...profile.deliverables],
            updatedAt: now,
          },
        });
      return {
        ...profile,
        allowedToolNames: [...profile.allowedToolNames],
        capabilities: [...profile.capabilities],
        deliverables: [...profile.deliverables],
      };
    } catch (error) {
      throw sanitizeDbError('upsert role profile', error);
    }
  }

  async listRoleProfiles(department?: SpecialistDepartmentId): Promise<SpecialistRoleProfile[]> {
    try {
      const rows = department
        ? await this.db
            .select()
            .from(agentRoleProfiles)
            .where(eq(agentRoleProfiles.department, department))
            .orderBy(asc(agentRoleProfiles.roleId))
        : await this.db.select().from(agentRoleProfiles).orderBy(asc(agentRoleProfiles.roleId));
      return rows.map((r) => {
        const canonical = getSpecialistRoleProfile(r.roleId);
        return {
          roleId: r.roleId as SpecialistRoleId,
          version: r.version,
          department: r.department as SpecialistDepartmentId,
          parentAgentId: r.parentAgentId as SpecialistDepartmentId,
          displayName: r.displayName,
          description: r.description,
          readOnlyByDefault: r.readOnlyByDefault,
          allowedToolNames: Array.isArray(r.allowedToolNamesJson) ? r.allowedToolNamesJson : [],
          capabilities: Array.isArray(r.capabilitiesJson) ? r.capabilitiesJson : [],
          deliverables: Array.isArray(r.deliverablesJson) ? r.deliverablesJson : [],
          systemDirective: canonical?.systemDirective ?? '',
          apiKeyEnvVar: canonical?.apiKeyEnvVar ?? '',
        };
      });
    } catch (error) {
      throw sanitizeDbError('list role profiles', error);
    }
  }

  async upsertWorker(worker: AgentWorkerRecord): Promise<AgentWorkerRecord> {
    try {
      const clean = redactForPersistence(worker);
      const [row] = await this.db
        .insert(agentWorkers)
        .values({
          workerId: clean.workerId,
          ownerId: clean.ownerId ?? null,
          poolKind: clean.poolKind,
          homeDepartment: clean.homeDepartment ?? null,
          currentDepartment: clean.currentDepartment ?? null,
          currentRoleId: clean.currentRoleId ?? null,
          currentRunId: clean.currentRunId ?? null,
          currentTaskId: clean.currentTaskId ?? null,
          activeModelSessionId: clean.activeModelSessionId ?? null,
          presenceState: clean.presenceState,
          contextEpoch: clean.contextEpoch,
          lastHeartbeatAt: toDate(clean.lastHeartbeatAt),
          metadataJson: clean.metadata ?? {},
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: agentWorkers.workerId,
          set: {
            ownerId: clean.ownerId ?? null,
            poolKind: clean.poolKind,
            homeDepartment: clean.homeDepartment ?? null,
            currentDepartment: clean.currentDepartment ?? null,
            currentRoleId: clean.currentRoleId ?? null,
            currentRunId: clean.currentRunId ?? null,
            currentTaskId: clean.currentTaskId ?? null,
            activeModelSessionId: clean.activeModelSessionId ?? null,
            presenceState: clean.presenceState,
            contextEpoch: clean.contextEpoch,
            lastHeartbeatAt: toDate(clean.lastHeartbeatAt),
            metadataJson: clean.metadata ?? {},
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      return redactForPersistence({
        workerId: row!.workerId,
        ownerId: row!.ownerId ?? null,
        poolKind: row!.poolKind as AgentWorkerRecord['poolKind'],
        homeDepartment: (row!.homeDepartment as SpecialistDepartmentId | null) ?? null,
        currentDepartment: (row!.currentDepartment as SpecialistDepartmentId | null) ?? null,
        currentRoleId: (row!.currentRoleId as SpecialistRoleId | null) ?? null,
        currentRunId: row!.currentRunId ?? null,
        currentTaskId: row!.currentTaskId ?? null,
        activeModelSessionId: row!.activeModelSessionId ?? null,
        presenceState: row!.presenceState as AgentWorkerRecord['presenceState'],
        contextEpoch: row!.contextEpoch,
        lastHeartbeatAt: row!.lastHeartbeatAt ? toIso(row!.lastHeartbeatAt) : null,
        metadata: row!.metadataJson ?? {},
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert worker', error);
    }
  }

  async getWorker(workerId: string): Promise<AgentWorkerRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(agentWorkers)
        .where(eq(agentWorkers.workerId, workerId))
        .limit(1);
      if (!row) return null;
      return redactForPersistence({
        workerId: row.workerId,
        ownerId: row.ownerId ?? null,
        poolKind: row.poolKind as AgentWorkerRecord['poolKind'],
        homeDepartment: (row.homeDepartment as SpecialistDepartmentId | null) ?? null,
        currentDepartment: (row.currentDepartment as SpecialistDepartmentId | null) ?? null,
        currentRoleId: (row.currentRoleId as SpecialistRoleId | null) ?? null,
        currentRunId: row.currentRunId ?? null,
        currentTaskId: row.currentTaskId ?? null,
        activeModelSessionId: row.activeModelSessionId ?? null,
        presenceState: row.presenceState as AgentWorkerRecord['presenceState'],
        contextEpoch: row.contextEpoch,
        lastHeartbeatAt: row.lastHeartbeatAt ? toIso(row.lastHeartbeatAt) : null,
        metadata: row.metadataJson ?? {},
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('get worker', error);
    }
  }

  async listWorkers(query?: {
    ownerId?: string;
    department?: SpecialistDepartmentId;
    runId?: string;
  }): Promise<AgentWorkerRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(agentWorkers.ownerId, query.ownerId));
      if (query?.department) conditions.push(eq(agentWorkers.currentDepartment, query.department));
      if (query?.runId) conditions.push(eq(agentWorkers.currentRunId, query.runId));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(agentWorkers)
              .where(and(...conditions))
              .orderBy(asc(agentWorkers.workerId))
          : await this.db.select().from(agentWorkers).orderBy(asc(agentWorkers.workerId));
      return rows.map((row) =>
        redactForPersistence({
          workerId: row.workerId,
          ownerId: row.ownerId ?? null,
          poolKind: row.poolKind as AgentWorkerRecord['poolKind'],
          homeDepartment: (row.homeDepartment as SpecialistDepartmentId | null) ?? null,
          currentDepartment: (row.currentDepartment as SpecialistDepartmentId | null) ?? null,
          currentRoleId: (row.currentRoleId as SpecialistRoleId | null) ?? null,
          currentRunId: row.currentRunId ?? null,
          currentTaskId: row.currentTaskId ?? null,
          activeModelSessionId: row.activeModelSessionId ?? null,
          presenceState: row.presenceState as AgentWorkerRecord['presenceState'],
          contextEpoch: row.contextEpoch,
          lastHeartbeatAt: row.lastHeartbeatAt ? toIso(row.lastHeartbeatAt) : null,
          metadata: row.metadataJson ?? {},
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list workers', error);
    }
  }

  async upsertWorkerAssignment(
    assignment: WorkerAssignmentRecord,
  ): Promise<WorkerAssignmentRecord> {
    try {
      const clean = redactForPersistence(assignment);
      const [row] = await this.db
        .insert(workerAssignments)
        .values({
          id: clean.id,
          workerId: clean.workerId,
          ownerId: clean.ownerId,
          runId: clean.runId,
          taskId: clean.taskId,
          department: clean.department,
          roleId: clean.roleId,
          modelSessionId: clean.modelSessionId ?? null,
          status: clean.status,
          reason: clean.reason,
          contextEpoch: clean.contextEpoch,
          assignedAt: toDate(clean.assignedAt) ?? new Date(),
          releasedAt: toDate(clean.releasedAt),
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: workerAssignments.id,
          set: {
            status: clean.status,
            modelSessionId: clean.modelSessionId ?? null,
            reason: clean.reason,
            contextEpoch: clean.contextEpoch,
            releasedAt: toDate(clean.releasedAt),
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      return redactForPersistence({
        id: row!.id,
        workerId: row!.workerId,
        ownerId: row!.ownerId,
        runId: row!.runId,
        taskId: row!.taskId,
        department: row!.department as SpecialistDepartmentId,
        roleId: row!.roleId as SpecialistRoleId,
        modelSessionId: row!.modelSessionId ?? null,
        status: row!.status as WorkerAssignmentRecord['status'],
        reason: row!.reason,
        contextEpoch: row!.contextEpoch,
        assignedAt: toIso(row!.assignedAt),
        releasedAt: row!.releasedAt ? toIso(row!.releasedAt) : null,
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert worker assignment', error);
    }
  }

  async listWorkerAssignments(query: {
    ownerId: string;
    runId?: string;
    workerId?: string;
    roleId?: SpecialistRoleId;
    limit?: number;
  }): Promise<WorkerAssignmentRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
      const conditions = [eq(workerAssignments.ownerId, query.ownerId)];
      if (query.runId) conditions.push(eq(workerAssignments.runId, query.runId));
      if (query.workerId) conditions.push(eq(workerAssignments.workerId, query.workerId));
      if (query.roleId) conditions.push(eq(workerAssignments.roleId, query.roleId));
      const rows = await this.db
        .select()
        .from(workerAssignments)
        .where(and(...conditions))
        .orderBy(desc(workerAssignments.createdAt))
        .limit(safeLimit);
      return rows.map((row) =>
        redactForPersistence({
          id: row.id,
          workerId: row.workerId,
          ownerId: row.ownerId,
          runId: row.runId,
          taskId: row.taskId,
          department: row.department as SpecialistDepartmentId,
          roleId: row.roleId as SpecialistRoleId,
          modelSessionId: row.modelSessionId ?? null,
          status: row.status as WorkerAssignmentRecord['status'],
          reason: row.reason,
          contextEpoch: row.contextEpoch,
          assignedAt: toIso(row.assignedAt),
          releasedAt: row.releasedAt ? toIso(row.releasedAt) : null,
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list worker assignments', error);
    }
  }

  async appendWorkforceEvent(event: WorkforceEventRecord): Promise<WorkforceEventRecord> {
    try {
      const clean = redactForPersistence(event);
      const [row] = await this.db
        .insert(workforceEvents)
        .values({
          id: clean.id,
          ownerId: clean.ownerId ?? null,
          runId: clean.runId ?? null,
          taskId: clean.taskId ?? null,
          workerId: clean.workerId ?? null,
          roleId: clean.roleId ?? null,
          eventType: clean.eventType,
          summary: clean.summary,
          payloadJson: clean.payload ?? {},
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .returning();
      return redactForPersistence({
        id: row!.id,
        ownerId: row!.ownerId ?? null,
        runId: row!.runId ?? null,
        taskId: row!.taskId ?? null,
        workerId: row!.workerId ?? null,
        roleId: (row!.roleId as SpecialistRoleId | null) ?? null,
        eventType: row!.eventType,
        summary: row!.summary,
        payload: row!.payloadJson ?? {},
        createdAt: toIso(row!.createdAt),
      });
    } catch (error) {
      throw sanitizeDbError('append workforce event', error);
    }
  }

  async listWorkforceEvents(query: {
    ownerId?: string;
    runId?: string;
    workerId?: string;
    limit?: number;
  }): Promise<WorkforceEventRecord[]> {
    try {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
      const conditions = [];
      if (query.ownerId) conditions.push(eq(workforceEvents.ownerId, query.ownerId));
      if (query.runId) conditions.push(eq(workforceEvents.runId, query.runId));
      if (query.workerId) conditions.push(eq(workforceEvents.workerId, query.workerId));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceEvents)
              .where(and(...conditions))
              .orderBy(desc(workforceEvents.createdAt))
              .limit(safeLimit)
          : await this.db
              .select()
              .from(workforceEvents)
              .orderBy(desc(workforceEvents.createdAt))
              .limit(safeLimit);
      return rows.map((row) =>
        redactForPersistence({
          id: row.id,
          ownerId: row.ownerId ?? null,
          runId: row.runId ?? null,
          taskId: row.taskId ?? null,
          workerId: row.workerId ?? null,
          roleId: (row.roleId as SpecialistRoleId | null) ?? null,
          eventType: row.eventType,
          summary: row.summary,
          payload: row.payloadJson ?? {},
          createdAt: toIso(row.createdAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list workforce events', error);
    }
  }

  // Migration 011: Repository Intelligence Index & Symbols
  async upsertRepositoryIndex(
    index: PersistedRepositoryIndexRecord,
  ): Promise<PersistedRepositoryIndexRecord> {
    try {
      const clean = redactForPersistence(index);
      const [row] = await this.db
        .insert(repositoryIndexes)
        .values({
          indexId: clean.indexId,
          ownerId: clean.ownerId,
          repoKey: clean.repoKey,
          projectId: clean.projectId,
          baseRevision: clean.baseRevision,
          indexRevision: clean.indexRevision,
          status: clean.status,
          fileHashesJson: clean.fileHashes,
          statsJson: clean.stats as unknown as Record<string, unknown>,
          disclosuresJson: clean.disclosures,
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: repositoryIndexes.indexId,
          set: {
            projectId: clean.projectId,
            baseRevision: clean.baseRevision,
            indexRevision: clean.indexRevision,
            status: clean.status,
            fileHashesJson: clean.fileHashes,
            statsJson: clean.stats as unknown as Record<string, unknown>,
            disclosuresJson: clean.disclosures,
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      return redactForPersistence({
        indexId: row!.indexId,
        ownerId: row!.ownerId,
        repoKey: row!.repoKey,
        projectId: row!.projectId ?? null,
        baseRevision: row!.baseRevision,
        indexRevision: row!.indexRevision,
        status: row!.status as PersistedRepositoryIndexRecord['status'],
        fileHashes: row!.fileHashesJson ?? {},
        stats: row!.statsJson as unknown as PersistedRepoIndexStats,
        disclosures: row!.disclosuresJson ?? [],
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert repository index', error);
    }
  }

  async getRepositoryIndex(
    ownerId: string,
    repoKey: string,
  ): Promise<PersistedRepositoryIndexRecord | null> {
    try {
      const [row] = await this.db
        .select()
        .from(repositoryIndexes)
        .where(and(eq(repositoryIndexes.ownerId, ownerId), eq(repositoryIndexes.repoKey, repoKey)))
        .orderBy(desc(repositoryIndexes.indexRevision))
        .limit(1);
      if (!row) return null;
      return redactForPersistence({
        indexId: row.indexId,
        ownerId: row.ownerId,
        repoKey: row.repoKey,
        projectId: row.projectId ?? null,
        baseRevision: row.baseRevision,
        indexRevision: row.indexRevision,
        status: row.status as PersistedRepositoryIndexRecord['status'],
        fileHashes: row.fileHashesJson ?? {},
        stats: row.statsJson as unknown as PersistedRepoIndexStats,
        disclosures: row.disclosuresJson ?? [],
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('get repository index', error);
    }
  }

  async listRepositoryIndexes(ownerId?: string): Promise<PersistedRepositoryIndexRecord[]> {
    try {
      const rows = ownerId
        ? await this.db
            .select()
            .from(repositoryIndexes)
            .where(eq(repositoryIndexes.ownerId, ownerId))
            .orderBy(desc(repositoryIndexes.updatedAt))
        : await this.db.select().from(repositoryIndexes).orderBy(desc(repositoryIndexes.updatedAt));
      return rows.map((row) =>
        redactForPersistence({
          indexId: row.indexId,
          ownerId: row.ownerId,
          repoKey: row.repoKey,
          projectId: row.projectId ?? null,
          baseRevision: row.baseRevision,
          indexRevision: row.indexRevision,
          status: row.status as PersistedRepositoryIndexRecord['status'],
          fileHashes: row.fileHashesJson ?? {},
          stats: row.statsJson as unknown as PersistedRepoIndexStats,
          disclosures: row.disclosuresJson ?? [],
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list repository indexes', error);
    }
  }

  async replaceRepositorySymbols(
    indexId: string,
    ownerId: string,
    symbols: readonly PersistedRepoSymbolRecord[],
  ): Promise<void> {
    try {
      const filtered = symbols.filter((s) => s.ownerId === ownerId && s.indexId === indexId);
      await this.db.transaction(async (tx) => {
        await tx
          .delete(repositorySymbols)
          .where(and(eq(repositorySymbols.indexId, indexId), eq(repositorySymbols.ownerId, ownerId)));
        const CHUNK = 500;
        for (let i = 0; i < filtered.length; i += CHUNK) {
          const chunk = filtered.slice(i, i + CHUNK).map((raw) => {
            const s = redactForPersistence(raw);
            return {
              id: s.id,
              indexId: s.indexId,
              ownerId: s.ownerId,
              filePath: s.filePath,
              contentHash: s.contentHash,
              language: s.language,
              symbolName: s.symbolName,
              symbolKind: s.symbolKind,
              lineNumber: s.lineNumber,
              signature: s.signature,
              importsJson: s.imports,
              parseStatus: s.parseStatus,
              createdAt: toDate(s.createdAt) ?? new Date(),
            };
          });
          if (chunk.length > 0) {
            await tx.insert(repositorySymbols).values(chunk).onConflictDoNothing();
          }
        }
      });
    } catch (error) {
      throw sanitizeDbError('replace repository symbols', error);
    }
  }

  async listRepositorySymbols(query: {
    indexId: string;
    ownerId: string;
    filePath?: string;
    language?: string;
    limit?: number;
  }): Promise<PersistedRepoSymbolRecord[]> {
    try {
      const conditions = [
        eq(repositorySymbols.indexId, query.indexId),
        eq(repositorySymbols.ownerId, query.ownerId),
      ];
      if (query.filePath) conditions.push(eq(repositorySymbols.filePath, query.filePath));
      if (query.language) conditions.push(eq(repositorySymbols.language, query.language));
      const base = this.db
        .select()
        .from(repositorySymbols)
        .where(and(...conditions))
        .orderBy(asc(repositorySymbols.filePath), asc(repositorySymbols.lineNumber));
      const rows =
        query.limit !== undefined
          ? await base.limit(Math.max(1, Math.min(50_000, Math.floor(query.limit))))
          : await base;
      return rows.map((row) =>
        redactForPersistence({
          id: row.id,
          indexId: row.indexId,
          ownerId: row.ownerId,
          filePath: row.filePath,
          contentHash: row.contentHash,
          language: row.language,
          symbolName: row.symbolName,
          symbolKind: row.symbolKind,
          lineNumber: row.lineNumber,
          signature: row.signature,
          imports: row.importsJson ?? [],
          parseStatus: row.parseStatus,
          createdAt: toIso(row.createdAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list repository symbols', error);
    }
  }

  // Migration 012: Hierarchical Workforce Tasks, Swarms & Blackboard
  async upsertWorkforceTask(task: WorkforceTaskNode): Promise<WorkforceTaskNode> {
    try {
      const clean = redactForPersistence(task);
      const [row] = await this.db
        .insert(workforceTasks)
        .values({
          taskId: clean.taskId,
          ownerId: clean.ownerId,
          runId: clean.runId,
          parentTaskId: clean.parentTaskId,
          rootTaskId: clean.rootTaskId,
          depth: clean.depth,
          swarmId: clean.swarmId,
          department: clean.department,
          roleId: clean.roleId,
          title: clean.title,
          objective: clean.objective,
          priority: clean.priority,
          status: clean.status,
          dependsOnJson: clean.dependsOn,
          assignedWorkerId: clean.assignedWorkerId,
          budgetJson: clean.budget as unknown as Record<string, unknown>,
          checkpointSummary: clean.checkpointSummary,
          preemptCount: clean.preemptCount,
          enqueuedAt: toDate(clean.enqueuedAt) ?? new Date(),
          startedAt: toDate(clean.startedAt),
          completedAt: toDate(clean.completedAt),
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: workforceTasks.taskId,
          set: {
            parentTaskId: clean.parentTaskId,
            rootTaskId: clean.rootTaskId,
            depth: clean.depth,
            swarmId: clean.swarmId,
            priority: clean.priority,
            status: clean.status,
            dependsOnJson: clean.dependsOn,
            assignedWorkerId: clean.assignedWorkerId,
            budgetJson: clean.budget as unknown as Record<string, unknown>,
            checkpointSummary: clean.checkpointSummary,
            preemptCount: clean.preemptCount,
            startedAt: toDate(clean.startedAt),
            completedAt: toDate(clean.completedAt),
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      return redactForPersistence({
        taskId: row!.taskId,
        ownerId: row!.ownerId,
        runId: row!.runId,
        parentTaskId: row!.parentTaskId ?? null,
        rootTaskId: row!.rootTaskId,
        depth: row!.depth,
        swarmId: row!.swarmId ?? null,
        department: row!.department as SpecialistDepartmentId,
        roleId: row!.roleId as SpecialistRoleId,
        title: row!.title,
        objective: row!.objective,
        priority: row!.priority as TaskPriority,
        status: row!.status as TaskStatus,
        dependsOn: row!.dependsOnJson ?? [],
        assignedWorkerId: row!.assignedWorkerId ?? null,
        budget: {
          ...DEFAULT_WORKFORCE_TASK_BUDGET,
          ...(row!.budgetJson as Partial<WorkforceTaskBudget>),
        },
        checkpointSummary: row!.checkpointSummary ?? null,
        preemptCount: row!.preemptCount,
        enqueuedAt: toIso(row!.enqueuedAt),
        startedAt: toIsoOrNull(row!.startedAt),
        completedAt: toIsoOrNull(row!.completedAt),
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert workforce task', error);
    }
  }

  async listWorkforceTasks(query?: {
    ownerId?: string;
    runId?: string;
    status?: string;
  }): Promise<WorkforceTaskNode[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workforceTasks.ownerId, query.ownerId));
      if (query?.runId) conditions.push(eq(workforceTasks.runId, query.runId));
      if (query?.status) conditions.push(eq(workforceTasks.status, query.status));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceTasks)
              .where(and(...conditions))
              .orderBy(asc(workforceTasks.createdAt))
          : await this.db.select().from(workforceTasks).orderBy(asc(workforceTasks.createdAt));
      return rows.map((row) =>
        redactForPersistence({
          taskId: row.taskId,
          ownerId: row.ownerId,
          runId: row.runId,
          parentTaskId: row.parentTaskId ?? null,
          rootTaskId: row.rootTaskId,
          depth: row.depth,
          swarmId: row.swarmId ?? null,
          department: row.department as SpecialistDepartmentId,
          roleId: row.roleId as SpecialistRoleId,
          title: row.title,
          objective: row.objective,
          priority: row.priority as TaskPriority,
          status: row.status as TaskStatus,
          dependsOn: row.dependsOnJson ?? [],
          assignedWorkerId: row.assignedWorkerId ?? null,
          budget: {
            ...DEFAULT_WORKFORCE_TASK_BUDGET,
            ...(row.budgetJson as Partial<WorkforceTaskBudget>),
          },
          checkpointSummary: row.checkpointSummary ?? null,
          preemptCount: row.preemptCount,
          enqueuedAt: toIso(row.enqueuedAt),
          startedAt: toIsoOrNull(row.startedAt),
          completedAt: toIsoOrNull(row.completedAt),
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list workforce tasks', error);
    }
  }

  async deleteWorkforceTask(ownerId: string, taskId: string): Promise<boolean> {
    try {
      const deleted = await this.db
        .delete(workforceTasks)
        .where(and(eq(workforceTasks.taskId, taskId), eq(workforceTasks.ownerId, ownerId)))
        .returning({ taskId: workforceTasks.taskId });
      return deleted.length > 0;
    } catch (error) {
      throw sanitizeDbError('delete workforce task', error);
    }
  }

  async upsertTaskSwarm(swarm: PersistedTaskSwarmRecord): Promise<PersistedTaskSwarmRecord> {
    try {
      const clean = redactForPersistence(swarm);
      const budgetEnvelope: Record<string, unknown> = {
        ...clean.budget,
        __swarmMeta: {
          requestedRoleIds: clean.requestedRoleIds,
          memberHistory: clean.memberHistory,
          finalSummary: clean.finalSummary,
        },
      };
      const [row] = await this.db
        .insert(taskSwarms)
        .values({
          swarmId: clean.swarmId,
          ownerId: clean.ownerId,
          runId: clean.runId,
          parentTaskId: clean.parentTaskId,
          coordinatorWorkerId: clean.coordinatorWorkerId,
          purpose: clean.purpose,
          status: clean.status,
          maxWorkers: clean.maxWorkers,
          memberWorkerIdsJson: clean.memberWorkerIds,
          budgetJson: budgetEnvelope,
          deadlineAt: toDate(clean.deadlineAt),
          dissolvedAt: toDate(clean.dissolvedAt),
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: taskSwarms.swarmId,
          set: {
            coordinatorWorkerId: clean.coordinatorWorkerId,
            status: clean.status,
            maxWorkers: clean.maxWorkers,
            memberWorkerIdsJson: clean.memberWorkerIds,
            budgetJson: budgetEnvelope,
            deadlineAt: toDate(clean.deadlineAt),
            dissolvedAt: toDate(clean.dissolvedAt),
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      const rawBudget = { ...(row!.budgetJson ?? {}) };
      const meta = (rawBudget['__swarmMeta'] as Record<string, unknown> | undefined) ?? {};
      delete rawBudget['__swarmMeta'];
      return redactForPersistence({
        swarmId: row!.swarmId,
        ownerId: row!.ownerId,
        runId: row!.runId,
        parentTaskId: row!.parentTaskId,
        coordinatorWorkerId: row!.coordinatorWorkerId ?? null,
        purpose: row!.purpose,
        status: row!.status,
        maxWorkers: row!.maxWorkers,
        requestedRoleIds: Array.isArray(meta['requestedRoleIds'])
          ? (meta['requestedRoleIds'] as SpecialistRoleId[])
          : [],
        memberWorkerIds: row!.memberWorkerIdsJson ?? [],
        memberHistory: Array.isArray(meta['memberHistory'])
          ? (meta['memberHistory'] as PersistedTaskSwarmRecord['memberHistory'])
          : [],
        budget: rawBudget,
        deadlineAt: toIso(row!.deadlineAt),
        dissolvedAt: toIsoOrNull(row!.dissolvedAt),
        finalSummary: typeof meta['finalSummary'] === 'string' ? meta['finalSummary'] : null,
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert task swarm', error);
    }
  }

  async listTaskSwarms(query?: {
    ownerId?: string;
    runId?: string;
    status?: string;
  }): Promise<PersistedTaskSwarmRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(taskSwarms.ownerId, query.ownerId));
      if (query?.runId) conditions.push(eq(taskSwarms.runId, query.runId));
      if (query?.status) conditions.push(eq(taskSwarms.status, query.status));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(taskSwarms)
              .where(and(...conditions))
              .orderBy(asc(taskSwarms.createdAt))
          : await this.db.select().from(taskSwarms).orderBy(asc(taskSwarms.createdAt));
      return rows.map((row) => {
        const rawBudget = { ...(row.budgetJson ?? {}) };
        const meta = (rawBudget['__swarmMeta'] as Record<string, unknown> | undefined) ?? {};
        delete rawBudget['__swarmMeta'];
        return redactForPersistence({
          swarmId: row.swarmId,
          ownerId: row.ownerId,
          runId: row.runId,
          parentTaskId: row.parentTaskId,
          coordinatorWorkerId: row.coordinatorWorkerId ?? null,
          purpose: row.purpose,
          status: row.status,
          maxWorkers: row.maxWorkers,
          requestedRoleIds: Array.isArray(meta['requestedRoleIds'])
            ? (meta['requestedRoleIds'] as SpecialistRoleId[])
            : [],
          memberWorkerIds: row.memberWorkerIdsJson ?? [],
          memberHistory: Array.isArray(meta['memberHistory'])
            ? (meta['memberHistory'] as PersistedTaskSwarmRecord['memberHistory'])
            : [],
          budget: rawBudget,
          deadlineAt: toIso(row.deadlineAt),
          dissolvedAt: toIsoOrNull(row.dissolvedAt),
          finalSummary: typeof meta['finalSummary'] === 'string' ? meta['finalSummary'] : null,
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        });
      });
    } catch (error) {
      throw sanitizeDbError('list task swarms', error);
    }
  }

  async upsertBlackboardEntry(
    entry: PersistedBlackboardEntryRecord,
  ): Promise<PersistedBlackboardEntryRecord> {
    try {
      const clean = redactForPersistence(entry);
      const valueEnvelope: Record<string, unknown> =
        clean.disputedByEntryIds.length > 0
          ? { __bbValue: clean.value, __disputedByEntryIds: clean.disputedByEntryIds }
          : clean.value;
      const [row] = await this.db
        .insert(blackboardEntries)
        .values({
          entryId: clean.entryId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          runId: clean.runId,
          swarmId: clean.swarmId,
          entryType: clean.entryType,
          key: clean.key,
          valueJson: valueEnvelope,
          sourceEvidenceIdsJson: clean.sourceEvidenceIds,
          confidence: clean.confidence,
          status: clean.status,
          authorWorkerId: clean.authorWorkerId,
          baseRevision: clean.baseRevision,
          expiresAt: toDate(clean.expiresAt),
          createdAt: toDate(clean.createdAt) ?? new Date(),
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: blackboardEntries.entryId,
          set: {
            valueJson: valueEnvelope,
            sourceEvidenceIdsJson: clean.sourceEvidenceIds,
            confidence: clean.confidence,
            status: clean.status,
            baseRevision: clean.baseRevision,
            expiresAt: toDate(clean.expiresAt),
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      const raw = row!.valueJson ?? {};
      const wrapped =
        typeof raw['__bbValue'] === 'object' &&
        raw['__bbValue'] !== null &&
        Array.isArray(raw['__disputedByEntryIds']);
      return redactForPersistence({
        entryId: row!.entryId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        runId: row!.runId ?? null,
        swarmId: row!.swarmId ?? null,
        entryType: row!.entryType,
        key: row!.key,
        value: wrapped ? (raw['__bbValue'] as Record<string, unknown>) : raw,
        sourceEvidenceIds: row!.sourceEvidenceIdsJson ?? [],
        confidence: row!.confidence,
        status: row!.status,
        authorWorkerId: row!.authorWorkerId ?? null,
        baseRevision: row!.baseRevision ?? null,
        disputedByEntryIds: wrapped ? (raw['__disputedByEntryIds'] as string[]) : [],
        expiresAt: toIsoOrNull(row!.expiresAt),
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert blackboard entry', error);
    }
  }

  async listBlackboardEntries(query?: {
    ownerId?: string;
    projectId?: string;
    entryType?: string;
    status?: string;
    swarmId?: string;
  }): Promise<PersistedBlackboardEntryRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(blackboardEntries.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(blackboardEntries.projectId, query.projectId));
      if (query?.entryType) conditions.push(eq(blackboardEntries.entryType, query.entryType));
      if (query?.status) conditions.push(eq(blackboardEntries.status, query.status));
      if (query?.swarmId) conditions.push(eq(blackboardEntries.swarmId, query.swarmId));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(blackboardEntries)
              .where(and(...conditions))
              .orderBy(asc(blackboardEntries.createdAt))
          : await this.db.select().from(blackboardEntries).orderBy(asc(blackboardEntries.createdAt));
      return rows.map((row) => {
        const raw = row.valueJson ?? {};
        const wrapped =
          typeof raw['__bbValue'] === 'object' &&
          raw['__bbValue'] !== null &&
          Array.isArray(raw['__disputedByEntryIds']);
        return redactForPersistence({
          entryId: row.entryId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          runId: row.runId ?? null,
          swarmId: row.swarmId ?? null,
          entryType: row.entryType,
          key: row.key,
          value: wrapped ? (raw['__bbValue'] as Record<string, unknown>) : raw,
          sourceEvidenceIds: row.sourceEvidenceIdsJson ?? [],
          confidence: row.confidence,
          status: row.status,
          authorWorkerId: row.authorWorkerId ?? null,
          baseRevision: row.baseRevision ?? null,
          disputedByEntryIds: wrapped ? (raw['__disputedByEntryIds'] as string[]) : [],
          expiresAt: toIsoOrNull(row.expiresAt),
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        });
      });
    } catch (error) {
      throw sanitizeDbError('list blackboard entries', error);
    }
  }

  // Migration 013: Outbox Events, Message Receipts & Dependency Subscriptions
  async upsertWorkforceOutboxEvent(
    event: PersistedOutboxEventRecord,
  ): Promise<PersistedOutboxEventRecord> {
    try {
      const clean = redactForPersistence(event);
      const [row] = await this.db
        .insert(workforceOutboxEvents)
        .values({
          eventId: clean.eventId,
          seq: clean.seq,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          runId: clean.runId,
          taskId: clean.taskId,
          eventType: clean.eventType,
          payloadJson: clean.payload,
          correlationId: clean.correlationId,
          idempotencyKey: clean.idempotencyKey,
          deliveryStatus: clean.deliveryStatus,
          attempts: clean.attempts,
          maxAttempts: clean.maxAttempts,
          nextAttemptAt: toDate(clean.nextAttemptAt) ?? new Date(),
          lastError: clean.lastError,
          createdAt: toDate(clean.createdAt) ?? new Date(),
          publishedAt: toDate(clean.publishedAt),
        })
        .onConflictDoUpdate({
          target: workforceOutboxEvents.eventId,
          set: {
            deliveryStatus: clean.deliveryStatus,
            attempts: clean.attempts,
            nextAttemptAt: toDate(clean.nextAttemptAt) ?? new Date(),
            lastError: clean.lastError,
            publishedAt: toDate(clean.publishedAt),
          },
        })
        .returning();
      return redactForPersistence({
        eventId: row!.eventId,
        seq: row!.seq,
        cursor: encodeEventCursor({ seq: row!.seq, eventId: row!.eventId }),
        schemaVersion: WORKFORCE_CONTRACT_SCHEMA_VERSION,
        ownerId: row!.ownerId,
        projectId: row!.projectId ?? null,
        runId: row!.runId ?? null,
        taskId: row!.taskId ?? null,
        eventType: row!.eventType,
        payload: row!.payloadJson ?? {},
        correlationId: row!.correlationId ?? null,
        idempotencyKey: row!.idempotencyKey ?? null,
        deliveryStatus: row!.deliveryStatus as PersistedOutboxEventRecord['deliveryStatus'],
        attempts: row!.attempts,
        maxAttempts: row!.maxAttempts,
        nextAttemptAt: toIso(row!.nextAttemptAt),
        lastError: row!.lastError ?? null,
        createdAt: toIso(row!.createdAt),
        publishedAt: toIsoOrNull(row!.publishedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert workforce outbox event', error);
    }
  }

  async listWorkforceOutboxEvents(query?: {
    ownerId?: string;
    projectId?: string;
    runId?: string;
    deliveryStatus?: string;
    limit?: number;
  }): Promise<PersistedOutboxEventRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workforceOutboxEvents.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(workforceOutboxEvents.projectId, query.projectId));
      if (query?.runId) conditions.push(eq(workforceOutboxEvents.runId, query.runId));
      if (query?.deliveryStatus) {
        conditions.push(eq(workforceOutboxEvents.deliveryStatus, query.deliveryStatus));
      }
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceOutboxEvents)
              .where(and(...conditions))
              .orderBy(asc(workforceOutboxEvents.seq))
          : await this.db.select().from(workforceOutboxEvents).orderBy(asc(workforceOutboxEvents.seq));
      const slice =
        query?.limit !== undefined
          ? rows.slice(-Math.max(1, Math.min(10_000, Math.floor(query.limit))))
          : rows;
      return slice.map((row) =>
        redactForPersistence({
          eventId: row.eventId,
          seq: row.seq,
          cursor: encodeEventCursor({ seq: row.seq, eventId: row.eventId }),
          schemaVersion: WORKFORCE_CONTRACT_SCHEMA_VERSION,
          ownerId: row.ownerId,
          projectId: row.projectId ?? null,
          runId: row.runId ?? null,
          taskId: row.taskId ?? null,
          eventType: row.eventType,
          payload: row.payloadJson ?? {},
          correlationId: row.correlationId ?? null,
          idempotencyKey: row.idempotencyKey ?? null,
          deliveryStatus: row.deliveryStatus as PersistedOutboxEventRecord['deliveryStatus'],
          attempts: row.attempts,
          maxAttempts: row.maxAttempts,
          nextAttemptAt: toIso(row.nextAttemptAt),
          lastError: row.lastError ?? null,
          createdAt: toIso(row.createdAt),
          publishedAt: toIsoOrNull(row.publishedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list workforce outbox events', error);
    }
  }

  async upsertWorkforceMessageReceipt(
    receipt: PersistedMessageReceiptRecord,
  ): Promise<PersistedMessageReceiptRecord> {
    try {
      const clean = redactForPersistence(receipt);
      const [row] = await this.db
        .insert(workforceMessageReceipts)
        .values({
          receiptId: clean.receiptId,
          messageId: clean.messageId,
          ownerId: clean.ownerId,
          recipientId: clean.recipientId,
          deliveryStatus: clean.deliveryStatus,
          processingStatus: clean.processingStatus,
          idempotencyKey: clean.idempotencyKey,
          deliveredAt: toDate(clean.deliveredAt),
          processedAt: toDate(clean.processedAt),
          lastError: clean.lastError,
          updatedAt: toDate(clean.updatedAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: workforceMessageReceipts.receiptId,
          set: {
            deliveryStatus: clean.deliveryStatus,
            processingStatus: clean.processingStatus,
            idempotencyKey: clean.idempotencyKey,
            deliveredAt: toDate(clean.deliveredAt),
            processedAt: toDate(clean.processedAt),
            lastError: clean.lastError,
            updatedAt: toDate(clean.updatedAt) ?? new Date(),
          },
        })
        .returning();
      return redactForPersistence({
        receiptId: row!.receiptId,
        messageId: row!.messageId,
        ownerId: row!.ownerId,
        recipientId: row!.recipientId,
        deliveryStatus: row!.deliveryStatus as PersistedMessageReceiptRecord['deliveryStatus'],
        processingStatus: row!.processingStatus as PersistedMessageReceiptRecord['processingStatus'],
        idempotencyKey: row!.idempotencyKey ?? null,
        deliveredAt: toIsoOrNull(row!.deliveredAt),
        processedAt: toIsoOrNull(row!.processedAt),
        lastError: row!.lastError ?? null,
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert workforce message receipt', error);
    }
  }

  async listWorkforceMessageReceipts(query?: {
    ownerId?: string;
    messageId?: string;
    recipientId?: string;
  }): Promise<PersistedMessageReceiptRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workforceMessageReceipts.ownerId, query.ownerId));
      if (query?.messageId) conditions.push(eq(workforceMessageReceipts.messageId, query.messageId));
      if (query?.recipientId) {
        conditions.push(eq(workforceMessageReceipts.recipientId, query.recipientId));
      }
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceMessageReceipts)
              .where(and(...conditions))
          : await this.db.select().from(workforceMessageReceipts);
      return rows.map((row) =>
        redactForPersistence({
          receiptId: row.receiptId,
          messageId: row.messageId,
          ownerId: row.ownerId,
          recipientId: row.recipientId,
          deliveryStatus: row.deliveryStatus as PersistedMessageReceiptRecord['deliveryStatus'],
          processingStatus: row.processingStatus as PersistedMessageReceiptRecord['processingStatus'],
          idempotencyKey: row.idempotencyKey ?? null,
          deliveredAt: toIsoOrNull(row.deliveredAt),
          processedAt: toIsoOrNull(row.processedAt),
          lastError: row.lastError ?? null,
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list workforce message receipts', error);
    }
  }

  async upsertDependencySubscription(
    subscription: PersistedDependencySubscriptionRecord,
  ): Promise<PersistedDependencySubscriptionRecord> {
    try {
      const clean = redactForPersistence(subscription);
      const encodedTargetSymbol =
        clean.targetContract || clean.roleId
          ? `__sub:${JSON.stringify({
              s: clean.targetSymbol,
              c: clean.targetContract,
              r: clean.roleId,
            })}`
          : clean.targetSymbol;
      const [row] = await this.db
        .insert(workforceDependencySubscriptions)
        .values({
          subscriptionId: clean.subscriptionId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          subscriberWorkerId: clean.subscriberWorkerId,
          taskId: clean.taskId,
          targetPath: clean.targetPath,
          targetSymbol: encodedTargetSymbol,
          createdAt: toDate(clean.createdAt) ?? new Date(),
        })
        .onConflictDoUpdate({
          target: workforceDependencySubscriptions.subscriptionId,
          set: {
            taskId: clean.taskId,
            targetPath: clean.targetPath,
            targetSymbol: encodedTargetSymbol,
          },
        })
        .returning();
      let targetSymbol: string | null = row!.targetSymbol ?? null;
      let targetContract: string | null = null;
      let roleId: SpecialistRoleId | null = null;
      if (targetSymbol?.startsWith('__sub:')) {
        try {
          const parsed = JSON.parse(targetSymbol.slice(6)) as {
            s?: string | null;
            c?: string | null;
            r?: SpecialistRoleId | null;
          };
          targetSymbol = typeof parsed.s === 'string' ? parsed.s : null;
          targetContract = typeof parsed.c === 'string' ? parsed.c : null;
          roleId = parsed.r ?? null;
        } catch {
          // Leave raw symbol intact if malformed
        }
      }
      return redactForPersistence({
        subscriptionId: row!.subscriptionId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        subscriberWorkerId: row!.subscriberWorkerId,
        roleId,
        taskId: row!.taskId ?? null,
        targetPath: row!.targetPath ?? null,
        targetSymbol,
        targetContract,
        createdAt: toIso(row!.createdAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert dependency subscription', error);
    }
  }

  async listDependencySubscriptions(query?: {
    ownerId?: string;
    projectId?: string;
    subscriberWorkerId?: string;
  }): Promise<PersistedDependencySubscriptionRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) {
        conditions.push(eq(workforceDependencySubscriptions.ownerId, query.ownerId));
      }
      if (query?.projectId) {
        conditions.push(eq(workforceDependencySubscriptions.projectId, query.projectId));
      }
      if (query?.subscriberWorkerId) {
        conditions.push(
          eq(workforceDependencySubscriptions.subscriberWorkerId, query.subscriberWorkerId),
        );
      }
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceDependencySubscriptions)
              .where(and(...conditions))
              .orderBy(asc(workforceDependencySubscriptions.createdAt))
          : await this.db
              .select()
              .from(workforceDependencySubscriptions)
              .orderBy(asc(workforceDependencySubscriptions.createdAt));
      return rows.map((row) => {
        let targetSymbol: string | null = row.targetSymbol ?? null;
        let targetContract: string | null = null;
        let roleId: SpecialistRoleId | null = null;
        if (targetSymbol?.startsWith('__sub:')) {
          try {
            const parsed = JSON.parse(targetSymbol.slice(6)) as {
              s?: string | null;
              c?: string | null;
              r?: SpecialistRoleId | null;
            };
            targetSymbol = typeof parsed.s === 'string' ? parsed.s : null;
            targetContract = typeof parsed.c === 'string' ? parsed.c : null;
            roleId = parsed.r ?? null;
          } catch {
            // Leave raw symbol intact if malformed
          }
        }
        return redactForPersistence({
          subscriptionId: row.subscriptionId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          subscriberWorkerId: row.subscriberWorkerId,
          roleId,
          taskId: row.taskId ?? null,
          targetPath: row.targetPath ?? null,
          targetSymbol,
          targetContract,
          createdAt: toIso(row.createdAt),
        });
      });
    } catch (error) {
      throw sanitizeDbError('list dependency subscriptions', error);
    }
  }

  async deleteDependencySubscription(ownerId: string, subscriptionId: string): Promise<boolean> {
    try {
      const deleted = await this.db
        .delete(workforceDependencySubscriptions)
        .where(
          and(
            eq(workforceDependencySubscriptions.subscriptionId, subscriptionId),
            eq(workforceDependencySubscriptions.ownerId, ownerId),
          ),
        )
        .returning({ subscriptionId: workforceDependencySubscriptions.subscriptionId });
      return deleted.length > 0;
    } catch (error) {
      throw sanitizeDbError('delete dependency subscription', error);
    }
  }

  // Migration 014: Layered Project Memory & Workforce Missions
  async upsertLayeredMemory(
    record: PersistedLayeredMemoryRecord,
  ): Promise<PersistedLayeredMemoryRecord> {
    try {
      const clean = redactForPersistence(record);
      const now = new Date();
      const [row] = await this.db
        .insert(workforceLayeredMemories)
        .values({
          memoryId: clean.memoryId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          memoryClass: clean.memoryClass,
          memoryKey: clean.key,
          title: clean.title,
          content: clean.content,
          structuredJson: clean.structuredData,
          contentHash: clean.contentHash,
          sourceEvidenceIdsJson: clean.sourceEvidenceIds,
          linkedPathsJson: clean.linkedPaths,
          authorId: clean.authorId,
          validatorId: clean.validatorId,
          repoRevision: clean.repoRevision,
          contractVersion: clean.contractVersion,
          confidence: clean.confidence,
          verificationStatus: clean.verificationStatus,
          sensitivity: clean.sensitivity,
          revalidationTrigger: clean.revalidationTrigger,
          supersedesId: clean.supersedesId,
          supersededById: clean.supersededById,
          lastValidatedAt: toDate(clean.lastValidatedAt),
          expiresAt: toDate(clean.expiresAt),
          createdAt: toDate(clean.createdAt) ?? now,
          updatedAt: toDate(clean.updatedAt) ?? now,
        })
        .onConflictDoUpdate({
          target: workforceLayeredMemories.memoryId,
          set: {
            title: clean.title,
            content: clean.content,
            structuredJson: clean.structuredData,
            contentHash: clean.contentHash,
            sourceEvidenceIdsJson: clean.sourceEvidenceIds,
            linkedPathsJson: clean.linkedPaths,
            validatorId: clean.validatorId,
            repoRevision: clean.repoRevision,
            contractVersion: clean.contractVersion,
            confidence: clean.confidence,
            verificationStatus: clean.verificationStatus,
            sensitivity: clean.sensitivity,
            revalidationTrigger: clean.revalidationTrigger,
            supersedesId: clean.supersedesId,
            supersededById: clean.supersededById,
            lastValidatedAt: toDate(clean.lastValidatedAt),
            expiresAt: toDate(clean.expiresAt),
            updatedAt: toDate(clean.updatedAt) ?? now,
          },
        })
        .returning();
      return redactForPersistence({
        memoryId: row!.memoryId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        memoryClass: row!.memoryClass as PersistedLayeredMemoryRecord['memoryClass'],
        key: row!.memoryKey,
        title: row!.title,
        content: row!.content,
        structuredData: (row!.structuredJson ?? {}) as Record<string, unknown>,
        contentHash: row!.contentHash,
        sourceEvidenceIds: Array.isArray(row!.sourceEvidenceIdsJson)
          ? row!.sourceEvidenceIdsJson
          : [],
        linkedPaths: Array.isArray(row!.linkedPathsJson) ? row!.linkedPathsJson : [],
        authorId: row!.authorId,
        validatorId: row!.validatorId ?? null,
        repoRevision: row!.repoRevision ?? null,
        contractVersion: row!.contractVersion ?? null,
        confidence: row!.confidence as PersistedLayeredMemoryRecord['confidence'],
        verificationStatus:
          row!.verificationStatus as PersistedLayeredMemoryRecord['verificationStatus'],
        sensitivity: row!.sensitivity as PersistedLayeredMemoryRecord['sensitivity'],
        revalidationTrigger: row!.revalidationTrigger ?? null,
        supersedesId: row!.supersedesId ?? null,
        supersededById: row!.supersededById ?? null,
        lastValidatedAt: toIsoOrNull(row!.lastValidatedAt),
        expiresAt: toIsoOrNull(row!.expiresAt),
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert layered memory', error);
    }
  }

  async listLayeredMemories(query?: {
    ownerId?: string;
    projectId?: string;
    memoryClass?: string;
    verificationStatus?: string;
  }): Promise<PersistedLayeredMemoryRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workforceLayeredMemories.ownerId, query.ownerId));
      if (query?.projectId) {
        conditions.push(eq(workforceLayeredMemories.projectId, query.projectId));
      }
      if (query?.memoryClass) {
        conditions.push(eq(workforceLayeredMemories.memoryClass, query.memoryClass));
      }
      if (query?.verificationStatus) {
        conditions.push(
          eq(workforceLayeredMemories.verificationStatus, query.verificationStatus),
        );
      }
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceLayeredMemories)
              .where(and(...conditions))
              .orderBy(asc(workforceLayeredMemories.createdAt))
          : await this.db
              .select()
              .from(workforceLayeredMemories)
              .orderBy(asc(workforceLayeredMemories.createdAt));
      return rows.map((row) =>
        redactForPersistence({
          memoryId: row.memoryId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          memoryClass: row.memoryClass as PersistedLayeredMemoryRecord['memoryClass'],
          key: row.memoryKey,
          title: row.title,
          content: row.content,
          structuredData: (row.structuredJson ?? {}) as Record<string, unknown>,
          contentHash: row.contentHash,
          sourceEvidenceIds: Array.isArray(row.sourceEvidenceIdsJson)
            ? row.sourceEvidenceIdsJson
            : [],
          linkedPaths: Array.isArray(row.linkedPathsJson) ? row.linkedPathsJson : [],
          authorId: row.authorId,
          validatorId: row.validatorId ?? null,
          repoRevision: row.repoRevision ?? null,
          contractVersion: row.contractVersion ?? null,
          confidence: row.confidence as PersistedLayeredMemoryRecord['confidence'],
          verificationStatus:
            row.verificationStatus as PersistedLayeredMemoryRecord['verificationStatus'],
          sensitivity: row.sensitivity as PersistedLayeredMemoryRecord['sensitivity'],
          revalidationTrigger: row.revalidationTrigger ?? null,
          supersedesId: row.supersedesId ?? null,
          supersededById: row.supersededById ?? null,
          lastValidatedAt: toIsoOrNull(row.lastValidatedAt),
          expiresAt: toIsoOrNull(row.expiresAt),
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list layered memories', error);
    }
  }

  async deleteLayeredMemoriesForProject(ownerId: string, projectId: string): Promise<number> {
    try {
      const deleted = await this.db
        .delete(workforceLayeredMemories)
        .where(
          and(
            eq(workforceLayeredMemories.ownerId, ownerId),
            eq(workforceLayeredMemories.projectId, projectId),
          ),
        )
        .returning({ memoryId: workforceLayeredMemories.memoryId });
      return deleted.length;
    } catch (error) {
      throw sanitizeDbError('delete layered memories for project', error);
    }
  }

  async upsertWorkforceMission(
    mission: PersistedWorkforceMissionRecord,
  ): Promise<PersistedWorkforceMissionRecord> {
    try {
      const clean = redactForPersistence(mission);
      const now = new Date();
      const packedBudget: Record<string, unknown> = {
        ...clean.budget,
        __missionMeta: {
          successCriteria: clean.successCriteria,
          nonGoals: clean.nonGoals,
          targetRevision: clean.targetRevision,
          stopConditions: clean.stopConditions,
          planVersion: clean.planVersion,
          completedMilestones: clean.completedMilestones,
          lastCheckpointId: clean.lastCheckpointId,
          completionReport: clean.completionReport,
        },
      };
      const [row] = await this.db
        .insert(workforceMissions)
        .values({
          missionId: clean.missionId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          runId: clean.runId,
          goal: clean.goal,
          stage: clean.stage,
          status: clean.status,
          autonomyLevel: clean.autonomyLevel,
          stageHistoryJson: clean.stageHistory,
          gateStatusJson: clean.gateStatus,
          budgetJson: packedBudget,
          pausedReason: clean.pausedReason,
          createdAt: toDate(clean.createdAt) ?? now,
          updatedAt: toDate(clean.updatedAt) ?? now,
          completedAt: toDate(clean.completedAt),
        })
        .onConflictDoUpdate({
          target: workforceMissions.missionId,
          set: {
            runId: clean.runId,
            goal: clean.goal,
            stage: clean.stage,
            status: clean.status,
            autonomyLevel: clean.autonomyLevel,
            stageHistoryJson: clean.stageHistory,
            gateStatusJson: clean.gateStatus,
            budgetJson: packedBudget,
            pausedReason: clean.pausedReason,
            updatedAt: toDate(clean.updatedAt) ?? now,
            completedAt: toDate(clean.completedAt),
          },
        })
        .returning();
      return mapPersistedMissionRow(row!);
    } catch (error) {
      throw sanitizeDbError('upsert workforce mission', error);
    }
  }

  async listWorkforceMissions(query?: {
    ownerId?: string;
    projectId?: string;
    status?: string;
  }): Promise<PersistedWorkforceMissionRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workforceMissions.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(workforceMissions.projectId, query.projectId));
      if (query?.status) conditions.push(eq(workforceMissions.status, query.status));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workforceMissions)
              .where(and(...conditions))
              .orderBy(asc(workforceMissions.createdAt))
          : await this.db
              .select()
              .from(workforceMissions)
              .orderBy(asc(workforceMissions.createdAt));
      return rows.map(mapPersistedMissionRow);
    } catch (error) {
      throw sanitizeDbError('list workforce missions', error);
    }
  }

  // Migration 015: Isolated Workspaces, File/Symbol Leases & Edit Transactions
  async upsertWorkerWorkspace(
    workspace: PersistedWorkerWorkspaceRecord,
  ): Promise<PersistedWorkerWorkspaceRecord> {
    try {
      const clean = redactForPersistence(workspace);
      const now = new Date();
      const [row] = await this.db
        .insert(workerWorkspaces)
        .values({
          workspaceId: clean.workspaceId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          runId: clean.runId,
          taskId: clean.taskId,
          workerId: clean.workerId,
          isolationMode: clean.isolationMode,
          baseRevision: clean.baseRevision,
          status: clean.status,
          stagedFilesJson: clean.stagedFiles,
          preservedNote: clean.preservedNote,
          createdAt: toDate(clean.createdAt) ?? now,
          updatedAt: toDate(clean.updatedAt) ?? now,
          closedAt: toDate(clean.closedAt),
        })
        .onConflictDoUpdate({
          target: workerWorkspaces.workspaceId,
          set: {
            status: clean.status,
            stagedFilesJson: clean.stagedFiles,
            preservedNote: clean.preservedNote,
            updatedAt: toDate(clean.updatedAt) ?? now,
            closedAt: toDate(clean.closedAt),
          },
        })
        .returning();
      return redactForPersistence({
        workspaceId: row!.workspaceId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        runId: row!.runId ?? null,
        taskId: row!.taskId ?? null,
        workerId: row!.workerId,
        isolationMode: row!.isolationMode as PersistedWorkerWorkspaceRecord['isolationMode'],
        baseRevision: row!.baseRevision,
        status: row!.status as PersistedWorkerWorkspaceRecord['status'],
        stagedFiles: (row!.stagedFilesJson ?? {}) as Record<string, string>,
        preservedNote: row!.preservedNote ?? null,
        createdAt: toIso(row!.createdAt),
        updatedAt: toIso(row!.updatedAt),
        closedAt: toIsoOrNull(row!.closedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert worker workspace', error);
    }
  }

  async listWorkerWorkspaces(query?: {
    ownerId?: string;
    projectId?: string;
    workerId?: string;
    status?: string;
  }): Promise<PersistedWorkerWorkspaceRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workerWorkspaces.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(workerWorkspaces.projectId, query.projectId));
      if (query?.workerId) conditions.push(eq(workerWorkspaces.workerId, query.workerId));
      if (query?.status) conditions.push(eq(workerWorkspaces.status, query.status));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workerWorkspaces)
              .where(and(...conditions))
              .orderBy(asc(workerWorkspaces.createdAt))
          : await this.db
              .select()
              .from(workerWorkspaces)
              .orderBy(asc(workerWorkspaces.createdAt));
      return rows.map((row) =>
        redactForPersistence({
          workspaceId: row.workspaceId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          runId: row.runId ?? null,
          taskId: row.taskId ?? null,
          workerId: row.workerId,
          isolationMode: row.isolationMode as PersistedWorkerWorkspaceRecord['isolationMode'],
          baseRevision: row.baseRevision,
          status: row.status as PersistedWorkerWorkspaceRecord['status'],
          stagedFiles: (row.stagedFilesJson ?? {}) as Record<string, string>,
          preservedNote: row.preservedNote ?? null,
          createdAt: toIso(row.createdAt),
          updatedAt: toIso(row.updatedAt),
          closedAt: toIsoOrNull(row.closedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list worker workspaces', error);
    }
  }

  async upsertWorkerFileLease(
    lease: PersistedWorkerFileLeaseRecord,
  ): Promise<PersistedWorkerFileLeaseRecord> {
    try {
      const clean = redactForPersistence(lease);
      const now = new Date();
      const [row] = await this.db
        .insert(workerFileLeases)
        .values({
          leaseId: clean.leaseId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          taskId: clean.taskId,
          workerId: clean.workerId,
          resourceType: clean.resourceType,
          resourcePath: clean.resourcePath,
          symbolName: clean.symbolName,
          baseRevision: clean.baseRevision,
          fencingToken: clean.fencingToken,
          status: clean.status,
          acquiredAt: toDate(clean.acquiredAt) ?? now,
          heartbeatAt: toDate(clean.heartbeatAt) ?? now,
          expiresAt: toDate(clean.expiresAt) ?? now,
          releasedAt: toDate(clean.releasedAt),
        })
        .onConflictDoUpdate({
          target: workerFileLeases.leaseId,
          set: {
            status: clean.status,
            heartbeatAt: toDate(clean.heartbeatAt) ?? now,
            expiresAt: toDate(clean.expiresAt) ?? now,
            releasedAt: toDate(clean.releasedAt),
          },
        })
        .returning();
      return redactForPersistence({
        leaseId: row!.leaseId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        taskId: row!.taskId,
        workerId: row!.workerId,
        resourceType: row!.resourceType as PersistedWorkerFileLeaseRecord['resourceType'],
        resourcePath: row!.resourcePath,
        symbolName: row!.symbolName ?? null,
        baseRevision: row!.baseRevision,
        fencingToken: row!.fencingToken,
        status: row!.status as PersistedWorkerFileLeaseRecord['status'],
        acquiredAt: toIso(row!.acquiredAt),
        heartbeatAt: toIso(row!.heartbeatAt),
        expiresAt: toIso(row!.expiresAt),
        releasedAt: toIsoOrNull(row!.releasedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert worker file lease', error);
    }
  }

  async listWorkerFileLeases(query?: {
    ownerId?: string;
    projectId?: string;
    workerId?: string;
    status?: string;
  }): Promise<PersistedWorkerFileLeaseRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(workerFileLeases.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(workerFileLeases.projectId, query.projectId));
      if (query?.workerId) conditions.push(eq(workerFileLeases.workerId, query.workerId));
      if (query?.status) conditions.push(eq(workerFileLeases.status, query.status));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(workerFileLeases)
              .where(and(...conditions))
              .orderBy(asc(workerFileLeases.fencingToken))
          : await this.db
              .select()
              .from(workerFileLeases)
              .orderBy(asc(workerFileLeases.fencingToken));
      return rows.map((row) =>
        redactForPersistence({
          leaseId: row.leaseId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          taskId: row.taskId,
          workerId: row.workerId,
          resourceType: row.resourceType as PersistedWorkerFileLeaseRecord['resourceType'],
          resourcePath: row.resourcePath,
          symbolName: row.symbolName ?? null,
          baseRevision: row.baseRevision,
          fencingToken: row.fencingToken,
          status: row.status as PersistedWorkerFileLeaseRecord['status'],
          acquiredAt: toIso(row.acquiredAt),
          heartbeatAt: toIso(row.heartbeatAt),
          expiresAt: toIso(row.expiresAt),
          releasedAt: toIsoOrNull(row.releasedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list worker file leases', error);
    }
  }

  async upsertEditTransaction(
    tx: PersistedEditTransactionRecord,
  ): Promise<PersistedEditTransactionRecord> {
    try {
      const clean = redactForPersistence(tx);
      const now = new Date();
      const packedSnapshot: Record<string, unknown> = {
        __snapshot: clean.rollbackSnapshot,
        __txMeta: {
          parentTxId: clean.parentTxId,
          committedRevision: clean.committedRevision,
          mergedFiles: clean.mergedFiles,
          conflicts: clean.conflicts,
        },
      };
      const [row] = await this.db
        .insert(editTransactions)
        .values({
          txId: clean.txId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          runId: clean.runId,
          taskId: clean.taskId,
          workerId: clean.workerId,
          workspaceId: clean.workspaceId,
          changesetId: clean.changesetId,
          baseRevision: clean.baseRevision,
          fencingToken: clean.fencingToken,
          status: clean.status,
          targetPathsJson: clean.targetPaths,
          conflictSummary: clean.conflictSummary,
          rollbackSnapshotJson: packedSnapshot,
          createdAt: toDate(clean.createdAt) ?? now,
          updatedAt: toDate(clean.updatedAt) ?? now,
          committedAt: toDate(clean.committedAt),
        })
        .onConflictDoUpdate({
          target: editTransactions.txId,
          set: {
            changesetId: clean.changesetId,
            status: clean.status,
            targetPathsJson: clean.targetPaths,
            conflictSummary: clean.conflictSummary,
            rollbackSnapshotJson: packedSnapshot,
            updatedAt: toDate(clean.updatedAt) ?? now,
            committedAt: toDate(clean.committedAt),
          },
        })
        .returning();
      return mapPersistedEditTxRow(row!);
    } catch (error) {
      throw sanitizeDbError('upsert edit transaction', error);
    }
  }

  async listEditTransactions(query?: {
    ownerId?: string;
    projectId?: string;
    status?: string;
  }): Promise<PersistedEditTransactionRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(editTransactions.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(editTransactions.projectId, query.projectId));
      if (query?.status) conditions.push(eq(editTransactions.status, query.status));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(editTransactions)
              .where(and(...conditions))
              .orderBy(asc(editTransactions.createdAt))
          : await this.db
              .select()
              .from(editTransactions)
              .orderBy(asc(editTransactions.createdAt));
      return rows.map(mapPersistedEditTxRow);
    } catch (error) {
      throw sanitizeDbError('list edit transactions', error);
    }
  }

  // Migration 016: War Room Alerts, Rules & Presence Heartbeats
  async upsertWarRoomAlert(
    alert: PersistedWarRoomAlertRecord,
  ): Promise<PersistedWarRoomAlertRecord> {
    try {
      const clean = redactForPersistence(alert);
      const now = new Date();
      const [row] = await this.db
        .insert(warRoomAlerts)
        .values({
          alertId: clean.alertId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          dedupKey: clean.dedupKey,
          category: clean.category,
          severity: clean.severity,
          title: clean.title,
          message: clean.message,
          sourceType: clean.sourceType,
          sourceId: clean.sourceId,
          occurrenceCount: clean.occurrenceCount,
          status: clean.status,
          acknowledgedBy: clean.acknowledgedBy,
          acknowledgedAt: toDate(clean.acknowledgedAt),
          resolvedBy: clean.resolvedBy,
          resolutionNote: clean.resolutionNote,
          resolvedAt: toDate(clean.resolvedAt),
          firstSeenAt: toDate(clean.firstSeenAt) ?? now,
          lastSeenAt: toDate(clean.lastSeenAt) ?? now,
          metadataJson: clean.metadata,
        })
        .onConflictDoUpdate({
          target: warRoomAlerts.alertId,
          set: {
            severity: clean.severity,
            title: clean.title,
            message: clean.message,
            occurrenceCount: clean.occurrenceCount,
            status: clean.status,
            acknowledgedBy: clean.acknowledgedBy,
            acknowledgedAt: toDate(clean.acknowledgedAt),
            resolvedBy: clean.resolvedBy,
            resolutionNote: clean.resolutionNote,
            resolvedAt: toDate(clean.resolvedAt),
            lastSeenAt: toDate(clean.lastSeenAt) ?? now,
            metadataJson: clean.metadata,
          },
        })
        .returning();
      return redactForPersistence({
        alertId: row!.alertId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        dedupKey: row!.dedupKey,
        category: row!.category,
        severity: row!.severity as PersistedWarRoomAlertRecord['severity'],
        title: row!.title,
        message: row!.message,
        sourceType: row!.sourceType ?? null,
        sourceId: row!.sourceId ?? null,
        occurrenceCount: row!.occurrenceCount,
        status: row!.status as PersistedWarRoomAlertRecord['status'],
        acknowledgedBy: row!.acknowledgedBy ?? null,
        acknowledgedAt: toIsoOrNull(row!.acknowledgedAt),
        resolvedBy: row!.resolvedBy ?? null,
        resolutionNote: row!.resolutionNote ?? null,
        resolvedAt: toIsoOrNull(row!.resolvedAt),
        firstSeenAt: toIso(row!.firstSeenAt),
        lastSeenAt: toIso(row!.lastSeenAt),
        metadata: (row!.metadataJson ?? {}) as Record<string, unknown>,
      });
    } catch (error) {
      throw sanitizeDbError('upsert war room alert', error);
    }
  }

  async listWarRoomAlerts(query?: {
    ownerId?: string;
    projectId?: string;
    status?: string;
    severity?: string;
    limit?: number;
  }): Promise<PersistedWarRoomAlertRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(warRoomAlerts.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(warRoomAlerts.projectId, query.projectId));
      if (query?.status) conditions.push(eq(warRoomAlerts.status, query.status));
      if (query?.severity) conditions.push(eq(warRoomAlerts.severity, query.severity));
      const baseQuery =
        conditions.length > 0
          ? this.db
              .select()
              .from(warRoomAlerts)
              .where(and(...conditions))
              .orderBy(desc(warRoomAlerts.lastSeenAt))
          : this.db.select().from(warRoomAlerts).orderBy(desc(warRoomAlerts.lastSeenAt));
      const rows =
        query?.limit !== undefined
          ? await baseQuery.limit(Math.max(1, Math.min(2000, Math.floor(query.limit))))
          : await baseQuery;
      return rows.map((row) =>
        redactForPersistence({
          alertId: row.alertId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          dedupKey: row.dedupKey,
          category: row.category,
          severity: row.severity as PersistedWarRoomAlertRecord['severity'],
          title: row.title,
          message: row.message,
          sourceType: row.sourceType ?? null,
          sourceId: row.sourceId ?? null,
          occurrenceCount: row.occurrenceCount,
          status: row.status as PersistedWarRoomAlertRecord['status'],
          acknowledgedBy: row.acknowledgedBy ?? null,
          acknowledgedAt: toIsoOrNull(row.acknowledgedAt),
          resolvedBy: row.resolvedBy ?? null,
          resolutionNote: row.resolutionNote ?? null,
          resolvedAt: toIsoOrNull(row.resolvedAt),
          firstSeenAt: toIso(row.firstSeenAt),
          lastSeenAt: toIso(row.lastSeenAt),
          metadata: (row.metadataJson ?? {}) as Record<string, unknown>,
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list war room alerts', error);
    }
  }

  async deleteWarRoomAlert(ownerId: string, alertId: string): Promise<boolean> {
    try {
      const deleted = await this.db
        .delete(warRoomAlerts)
        .where(and(eq(warRoomAlerts.alertId, alertId), eq(warRoomAlerts.ownerId, ownerId)))
        .returning({ alertId: warRoomAlerts.alertId });
      return deleted.length > 0;
    } catch (error) {
      throw sanitizeDbError('delete war room alert', error);
    }
  }

  async upsertWarRoomAlertRule(
    rule: PersistedWarRoomAlertRuleRecord,
  ): Promise<PersistedWarRoomAlertRuleRecord> {
    try {
      const clean = redactForPersistence(rule);
      const now = new Date();
      const [row] = await this.db
        .insert(warRoomAlertRules)
        .values({
          ruleId: clean.ruleId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          category: clean.category,
          enabled: clean.enabled,
          severity: clean.severity,
          threshold: clean.threshold,
          updatedAt: toDate(clean.updatedAt) ?? now,
        })
        .onConflictDoUpdate({
          target: warRoomAlertRules.ruleId,
          set: {
            enabled: clean.enabled,
            severity: clean.severity,
            threshold: clean.threshold,
            updatedAt: toDate(clean.updatedAt) ?? now,
          },
        })
        .returning();
      return redactForPersistence({
        ruleId: row!.ruleId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        category: row!.category,
        enabled: row!.enabled,
        severity: row!.severity as PersistedWarRoomAlertRuleRecord['severity'],
        threshold: row!.threshold,
        updatedAt: toIso(row!.updatedAt),
      });
    } catch (error) {
      throw sanitizeDbError('upsert war room alert rule', error);
    }
  }

  async listWarRoomAlertRules(query?: {
    ownerId?: string;
    projectId?: string;
  }): Promise<PersistedWarRoomAlertRuleRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(warRoomAlertRules.ownerId, query.ownerId));
      if (query?.projectId) conditions.push(eq(warRoomAlertRules.projectId, query.projectId));
      const rows =
        conditions.length > 0
          ? await this.db
              .select()
              .from(warRoomAlertRules)
              .where(and(...conditions))
              .orderBy(asc(warRoomAlertRules.updatedAt))
          : await this.db
              .select()
              .from(warRoomAlertRules)
              .orderBy(asc(warRoomAlertRules.updatedAt));
      return rows.map((row) =>
        redactForPersistence({
          ruleId: row.ruleId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          category: row.category,
          enabled: row.enabled,
          severity: row.severity as PersistedWarRoomAlertRuleRecord['severity'],
          threshold: row.threshold,
          updatedAt: toIso(row.updatedAt),
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list war room alert rules', error);
    }
  }

  async recordPresenceHeartbeat(
    heartbeat: PersistedPresenceHeartbeatRecord,
  ): Promise<PersistedPresenceHeartbeatRecord> {
    try {
      const clean = redactForPersistence(heartbeat);
      const now = new Date();
      const [row] = await this.db
        .insert(warRoomPresenceHeartbeats)
        .values({
          heartbeatId: clean.heartbeatId,
          ownerId: clean.ownerId,
          projectId: clean.projectId,
          workerId: clean.workerId,
          nodeType: clean.nodeType,
          presenceState: clean.presenceState,
          staleAfterMs: clean.staleAfterMs,
          recordedAt: toDate(clean.recordedAt) ?? now,
          metadataJson: clean.metadata,
        })
        .onConflictDoUpdate({
          target: warRoomPresenceHeartbeats.heartbeatId,
          set: {
            presenceState: clean.presenceState,
            staleAfterMs: clean.staleAfterMs,
            recordedAt: toDate(clean.recordedAt) ?? now,
            metadataJson: clean.metadata,
          },
        })
        .returning();
      return redactForPersistence({
        heartbeatId: row!.heartbeatId,
        ownerId: row!.ownerId,
        projectId: row!.projectId,
        workerId: row!.workerId,
        nodeType: row!.nodeType,
        presenceState: row!.presenceState,
        staleAfterMs: row!.staleAfterMs,
        recordedAt: toIso(row!.recordedAt),
        metadata: (row!.metadataJson ?? {}) as Record<string, unknown>,
      });
    } catch (error) {
      throw sanitizeDbError('record presence heartbeat', error);
    }
  }

  async listPresenceHeartbeats(query?: {
    ownerId?: string;
    projectId?: string;
    workerId?: string;
    limit?: number;
  }): Promise<PersistedPresenceHeartbeatRecord[]> {
    try {
      const conditions = [];
      if (query?.ownerId) conditions.push(eq(warRoomPresenceHeartbeats.ownerId, query.ownerId));
      if (query?.projectId) {
        conditions.push(eq(warRoomPresenceHeartbeats.projectId, query.projectId));
      }
      if (query?.workerId) {
        conditions.push(eq(warRoomPresenceHeartbeats.workerId, query.workerId));
      }
      const baseQuery =
        conditions.length > 0
          ? this.db
              .select()
              .from(warRoomPresenceHeartbeats)
              .where(and(...conditions))
              .orderBy(desc(warRoomPresenceHeartbeats.recordedAt))
          : this.db
              .select()
              .from(warRoomPresenceHeartbeats)
              .orderBy(desc(warRoomPresenceHeartbeats.recordedAt));
      const rows =
        query?.limit !== undefined
          ? await baseQuery.limit(Math.max(1, Math.min(2000, Math.floor(query.limit))))
          : await baseQuery;
      return rows.map((row) =>
        redactForPersistence({
          heartbeatId: row.heartbeatId,
          ownerId: row.ownerId,
          projectId: row.projectId,
          workerId: row.workerId,
          nodeType: row.nodeType,
          presenceState: row.presenceState,
          staleAfterMs: row.staleAfterMs,
          recordedAt: toIso(row.recordedAt),
          metadata: (row.metadataJson ?? {}) as Record<string, unknown>,
        }),
      );
    } catch (error) {
      throw sanitizeDbError('list presence heartbeats', error);
    }
  }

  async pruneExpired(opts?: {
    maxRunsPerOwner?: number;
    maxAgeMs?: number;
    nowMs?: number;
  }): Promise<number> {
    try {
      let removed = 0;
      const nowMs = opts?.nowMs ?? Date.now();
      const maxAgeMs = opts?.maxAgeMs;

      if (typeof maxAgeMs === 'number' && maxAgeMs > 0) {
        const cutoff = new Date(nowMs - maxAgeMs);
        const deleted = await this.db
          .delete(aiRuns)
          .where(
            and(
              inArray(aiRuns.status, TERMINAL_RUN_STATUSES),
              lt(aiRuns.updatedAt, cutoff),
            ),
          )
          .returning({ id: aiRuns.id });
        removed += deleted.length;
      }

      const cap = opts?.maxRunsPerOwner ?? this.maxRunsPerOwner;
      const rows = await this.db
        .select({
          id: aiRuns.id,
          ownerId: aiRuns.ownerId,
          status: aiRuns.status,
          updatedAt: aiRuns.updatedAt,
        })
        .from(aiRuns)
        .orderBy(asc(aiRuns.updatedAt));

      const byOwner = new Map<string, typeof rows>();
      for (const r of rows) {
        const list = byOwner.get(r.ownerId) ?? [];
        list.push(r);
        byOwner.set(r.ownerId, list);
      }

      const toDelete: string[] = [];
      for (const list of byOwner.values()) {
        if (list.length <= cap) continue;
        let excess = list.length - cap;
        for (const r of list) {
          if (excess <= 0) break;
          if (!isTerminalRunStatus(r.status as RunStatus)) continue;
          toDelete.push(r.id);
          excess -= 1;
        }
      }

      if (toDelete.length > 0) {
        const deleted = await this.db
          .delete(aiRuns)
          .where(inArray(aiRuns.id, toDelete))
          .returning({ id: aiRuns.id });
        removed += deleted.length;
      }

      return removed;
    } catch (error) {
      throw sanitizeDbError('prune expired runs', error);
    }
  }
}
