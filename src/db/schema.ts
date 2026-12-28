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
    workspaceId: text('workspace_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_ai_approvals_run_status').on(table.runId, table.status),
    index('idx_ai_approvals_digest').on(table.runId, table.toolName, table.argumentsDigest),
    index('idx_ai_approvals_expires').on(table.expiresAt),
  ],
);

export const aiToolRequests = pgTable(
  'ai_tool_requests',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    ownerId: text('owner_id').notNull(),
    agentId: text('agent_id').notNull(),
    toolName: text('tool_name').notNull(),
    executionTarget: text('execution_target').notNull(),
    status: text('status').notNull(),
    nonceHash: text('nonce_hash'),
    argumentsDigest: text('arguments_digest').notNull(),
    redactedArgumentsJson: jsonb('redacted_arguments_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    requiredCapability: text('required_capability'),
    targetSessionId: text('target_session_id'),
    workspaceId: text('workspace_id'),
    schemaVersion: integer('schema_version').notNull().default(1),
    idempotencyKey: text('idempotency_key'),
    attemptCount: integer('attempt_count').notNull().default(0),
    progressPercent: integer('progress_percent'),
    progressMessage: text('progress_message'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_ai_tool_requests_run_status').on(table.runId, table.status),
    index('idx_ai_tool_requests_run_task').on(table.runId, table.taskId),
    index('idx_ai_tool_requests_expires').on(table.expiresAt),
    index('idx_ai_tool_requests_session').on(table.targetSessionId),
    uniqueIndex('uq_ai_tool_requests_idempotency').on(table.idempotencyKey),
  ],
);

export const aiToolReceipts = pgTable(
  'ai_tool_receipts',
  {
    id: text('id').primaryKey(),
    requestId: text('request_id')
      .notNull()
      .references(() => aiToolRequests.id, { onDelete: 'cascade' }),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    ownerId: text('owner_id').notNull(),
    agentId: text('agent_id').notNull(),
    toolName: text('tool_name').notNull(),
    ok: boolean('ok').notNull(),
    summary: text('summary').notNull(),
    redactedResultJson: jsonb('redacted_result_json').$type<unknown>().notNull().default({}),
    errorText: text('error_text'),
    sourceReference: text('source_reference'),
    evidenceId: text('evidence_id'),
    durationMs: integer('duration_ms').notNull().default(0),
    toolVersion: text('tool_version'),
    deviceContextJson: jsonb('device_context_json').$type<Record<string, unknown>>(),
    evidenceRefsJson: jsonb('evidence_refs_json').$type<string[]>().notNull().default([]),
    clientSessionId: text('client_session_id'),
    resultIdempotencyKey: text('result_idempotency_key'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_ai_tool_receipts_request').on(table.requestId),
    index('idx_ai_tool_receipts_run_created').on(table.runId, table.createdAt),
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

export const aiJobs = pgTable(
  'ai_jobs',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id').notNull(),
    workspaceId: text('workspace_id'),
    jobType: text('job_type').notNull(),
    status: text('status').notNull(),
    currentAgent: text('current_agent'),
    currentStep: text('current_step'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    checkpointId: text('checkpoint_id'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    idempotencyKey: text('idempotency_key'),
    lastError: text('last_error'),
    resultJson: jsonb('result_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_ai_jobs_status_next_attempt').on(table.status, table.nextAttemptAt),
    index('idx_ai_jobs_run_created').on(table.runId, table.createdAt),
    index('idx_ai_jobs_lease_expires').on(table.leaseExpiresAt),
    uniqueIndex('uq_ai_jobs_idempotency').on(table.idempotencyKey),
  ],
);

export const aiTaskMemory = pgTable(
  'ai_task_memory',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    category: text('category').notNull(),
    title: text('title').notNull(),
    contentText: text('content_text').notNull(),
    evidenceIdsJson: jsonb('evidence_ids_json').$type<string[]>().notNull().default([]),
    sourceAgent: text('source_agent'),
    status: text('status').notNull().default('active'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_task_memory_scope_updated').on(table.ownerId, table.projectId, table.updatedAt),
    index('idx_ai_task_memory_scope_cat').on(table.ownerId, table.projectId, table.category),
    index('idx_ai_task_memory_run_cat').on(table.runId, table.category),
    index('idx_ai_task_memory_expires').on(table.expiresAt),
  ],
);

export const aiProviderUsage = pgTable(
  'ai_provider_usage',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id'),
    agentId: text('agent_id').notNull(),
    provider: text('provider').notNull().default('gemini'),
    model: text('model').notNull(),
    credentialSource: text('credential_source').notNull(),
    ok: boolean('ok').notNull(),
    errorCode: text('error_code'),
    httpStatus: integer('http_status'),
    retryCount: integer('retry_count').notNull().default(0),
    usedFallbackModel: boolean('used_fallback_model').notNull().default(false),
    durationMs: integer('duration_ms').notNull().default(0),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    totalTokens: integer('total_tokens'),
    quotaPaused: boolean('quota_paused').notNull().default(false),
    retryAfterSeconds: integer('retry_after_seconds'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_provider_usage_owner_created').on(table.ownerId, table.createdAt),
    index('idx_ai_provider_usage_run_created').on(table.runId, table.createdAt),
    index('idx_ai_provider_usage_agent_created').on(table.agentId, table.createdAt),
  ],
);

export const aiAuditEvents = pgTable(
  'ai_audit_events',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id'),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    taskId: text('task_id'),
    agentId: text('agent_id'),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    target: text('target'),
    outcome: text('outcome').notNull(),
    summary: text('summary').notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_audit_events_owner_created').on(table.ownerId, table.createdAt),
    index('idx_ai_audit_events_run_created').on(table.runId, table.createdAt),
    index('idx_ai_audit_events_action').on(table.action, table.createdAt),
  ],
);

export const aiCodeChangesets = pgTable(
  'ai_code_changesets',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id'),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    taskId: text('task_id'),
    repoKey: text('repo_key').notNull(),
    provider: text('provider').notNull(),
    repository: text('repository').notNull(),
    baseBranch: text('base_branch').notNull(),
    taskBranch: text('task_branch').notNull(),
    baseCommitSha: text('base_commit_sha').notNull(),
    status: text('status').notNull().default('created'),
    filesChangedJson: jsonb('files_changed_json')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    unifiedDiff: text('unified_diff').notNull().default(''),
    safetyReportJson: jsonb('safety_report_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    validationSummaryJson: jsonb('validation_summary_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    reviewerDecision: text('reviewer_decision').notNull().default('pending'),
    reviewerNotes: text('reviewer_notes'),
    approvalId: text('approval_id'),
    approvalStatus: text('approval_status').notNull().default('none'),
    pushedCommitSha: text('pushed_commit_sha'),
    pushedCommitUrl: text('pushed_commit_url'),
    rollbackAvailable: boolean('rollback_available').notNull().default(false),
    rolledBackAt: timestamp('rolled_back_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_code_changesets_owner_updated').on(table.ownerId, table.updatedAt),
    index('idx_ai_code_changesets_run_updated').on(table.runId, table.updatedAt),
    index('idx_ai_code_changesets_repo_status').on(table.ownerId, table.repoKey, table.status),
  ],
);

export const reaOauthSessions = pgTable(
  'rea_oauth_sessions',
  {
    sessionId: text('session_id').primaryKey(),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    userJson: jsonb('user_json')
      .$type<{ login: string; name: string | null; avatarUrl: string | null }>()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_rea_oauth_sessions_expires').on(table.expiresAt)],
);

export const reaGitProviderSessions = pgTable(
  'rea_git_provider_sessions',
  {
    sessionId: text('session_id').notNull(),
    provider: text('provider').notNull(),
    encryptedToken: text('encrypted_token').notNull(),
    userJson: jsonb('user_json')
      .$type<{ login: string; name: string | null; avatarUrl: string | null }>()
      .notNull(),
    connectedAt: timestamp('connected_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.provider] }),
    index('idx_rea_git_provider_sessions_expires').on(table.expiresAt),
  ],
);

export const schemaMigrations = pgTable('schema_migrations', {
  version: text('version').primaryKey(),
  checksum: text('checksum').notNull(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
});



