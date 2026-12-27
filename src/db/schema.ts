import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const aiRuns = pgTable(
  'ai_runs',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id'),
    status: text('status').notNull(),
    userRequest: text('user_request').notNull(),
    autonomyLevel: smallint('autonomy_level').notNull(),
    agentMode: text('agent_mode').notNull(),
    modelName: text('model_name').notNull(),
    preferencesJson: jsonb('preferences_json').$type<Record<string, unknown>>().notNull().default({}),
    budgetJson: jsonb('budget_json').$type<Record<string, unknown>>().notNull().default({}),
    timingJson: jsonb('timing_json').$type<Record<string, unknown>>().notNull().default({}),
    finalSummary: text('final_summary'),
    lastCheckpointId: text('last_checkpoint_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_ai_runs_owner_updated').on(table.ownerId, table.updatedAt),
    index('idx_ai_runs_status').on(table.status),
  ],
);

export const aiTasks = pgTable(
  'ai_tasks',
  {
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    projectId: text('project_id'),
    title: text('title').notNull(),
    objective: text('objective').notNull(),
    agentId: text('agent_id').notNull(),
    status: text('status').notNull(),
    priority: text('priority').notNull().default('normal'),
    dependsOnJson: jsonb('depends_on_json').$type<string[]>().notNull().default([]),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(2),
    inputEvidenceIdsJson: jsonb('input_evidence_ids_json').$type<string[]>().notNull().default([]),
    outputEvidenceIdsJson: jsonb('output_evidence_ids_json').$type<string[]>().notNull().default([]),
    requiresApproval: boolean('requires_approval').notNull().default(false),
    readOnly: boolean('read_only').notNull().default(true),
    changeSetId: text('change_set_id'),
    timingJson: jsonb('timing_json').$type<Record<string, unknown>>().notNull().default({}),
    leaseWorkerId: text('lease_worker_id'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    timeoutAt: timestamp('timeout_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.id] }),
    index('idx_ai_tasks_run_status').on(table.runId, table.status),
    index('idx_ai_tasks_lease_expires').on(table.leaseExpiresAt),
  ],
);

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    fromAgent: text('from_agent').notNull(),
    toAgent: text('to_agent').notNull(),
    messageType: text('message_type').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    correlationId: text('correlation_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_messages_run_created').on(table.runId, table.createdAt),
    index('idx_ai_messages_task').on(table.runId, table.taskId),
  ],
);

export const aiEvidence = pgTable(
  'ai_evidence',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    agentId: text('agent_id').notNull(),
    evidenceType: text('evidence_type').notNull(),
    sourceTool: text('source_tool'),
    sourceReference: text('source_reference'),
    contentHash: text('content_hash').notNull(),
    summary: text('summary').notNull(),
    redactedPayloadJson: jsonb('redacted_payload_json').$type<unknown>().notNull().default({}),
    confidence: text('confidence'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_evidence_run_created').on(table.runId, table.createdAt),
    index('idx_ai_evidence_hash').on(table.runId, table.contentHash),
  ],
);

export const aiApprovals = pgTable(
  'ai_approvals',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    actionType: text('action_type').notNull(),
    actionSummary: text('action_summary').notNull(),
    requestedByAgent: text('requested_by_agent').notNull(),
    status: text('status').notNull(),
    approvedByUser: text('approved_by_user'),
    toolName: text('tool_name'),
    argumentsDigest: text('arguments_digest'),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_ai_approvals_run_status').on(table.runId, table.status),
    index('idx_ai_approvals_digest').on(table.runId, table.toolName, table.argumentsDigest),
  ],
);

export const aiAgentEvents = pgTable(
  'ai_agent_events',
  {
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    agentId: text('agent_id'),
    eventType: text('event_type').notNull(),
    safePayloadJson: jsonb('safe_payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_ai_events_run_seq').on(table.runId, table.seq)],
);

export const aiCheckpoints = pgTable(
  'ai_checkpoints',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    checkpointNumber: integer('checkpoint_number').notNull(),
    stateJson: jsonb('state_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_ai_checkpoints_run_num').on(table.runId, table.checkpointNumber),
    index('idx_ai_checkpoints_run_num').on(table.runId, table.checkpointNumber),
  ],
);
