import { and, asc, desc, eq, gt, inArray, lt, notInArray } from 'drizzle-orm';
import { getDb, type AppDatabase } from '../../../src/db/index.ts';
import {
  aiAgentEvents,
  aiApprovals,
  aiCheckpoints,
  aiEvidence,
  aiMessages,
  aiRuns,
  aiTasks,
} from '../../../src/db/schema.ts';
import {
  RUN_STATUSES,
  type AgentEventRecord,
  type AgentId,
  type AgentMessage,
  type AgentMode,
  type ApprovalRecord,
  type ApprovalStatus,
  type AutonomyLevel,
  type CheckpointRecord,
  type EvidenceRecord,
  type EvidenceType,
  type FindingConfidence,
  type MessageType,
  type RunBudgetConfig,
  type RunPreferences,
  type RunRecord,
  type RunStatus,
  type RunTimingSummary,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
  type TaskTimingMetrics,
} from '../../../src/features/ai/multiAgent/types.ts';
import { isTerminalRunStatus } from '../../../src/features/ai/multiAgent/stateMachine.ts';
import { redactForPersistence } from './redact.ts';
import type { MultiAgentStore, MultiAgentStoreInfo } from './types.ts';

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
    createdAt: toIso(row.createdAt),
    decidedAt: toIsoOrNull(row.decidedAt),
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
