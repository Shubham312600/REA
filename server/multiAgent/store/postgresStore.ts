import { timingSafeEqual } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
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
  workerAssignments,
  workforceEvents,
} from '../../../src/db/schema.ts';
import type {
  AgentWorkerRecord,
  SpecialistRoleProfile,
  WorkerAssignmentRecord,
  WorkforceEventRecord,
} from '../../../src/features/ai/multiAgent/specialistRegistry.ts';
import { getSpecialistRoleProfile } from '../../../src/features/ai/multiAgent/specialistRegistry.ts';
import type {
  SpecialistDepartmentId,
  SpecialistRoleId,
} from '../../../src/features/ai/multiAgent/workforceContracts.ts';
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

  async countToolRequests(runId: string, taskId?: string): Promise<number> {
    try {
      const condition =
        taskId === undefined
          ? eq(aiToolRequests.runId, runId)
          : and(eq(aiToolRequests.runId, runId), eq(aiToolRequests.taskId, taskId));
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
