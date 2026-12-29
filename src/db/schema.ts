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

export const agentRoleProfiles = pgTable(
  'agent_role_profiles',
  {
    roleId: text('role_id').primaryKey(),
    version: integer('version').notNull().default(1),
    department: text('department').notNull(),
    parentAgentId: text('parent_agent_id').notNull(),
    displayName: text('display_name').notNull(),
    description: text('description').notNull(),
    readOnlyByDefault: boolean('read_only_by_default').notNull().default(true),
    allowedToolNamesJson: jsonb('allowed_tool_names_json').$type<string[]>().notNull().default([]),
    capabilitiesJson: jsonb('capabilities_json').$type<string[]>().notNull().default([]),
    deliverablesJson: jsonb('deliverables_json').$type<string[]>().notNull().default([]),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_agent_role_profiles_dept').on(table.department)],
);

export const agentWorkers = pgTable(
  'agent_workers',
  {
    workerId: text('worker_id').primaryKey(),
    ownerId: text('owner_id'),
    poolKind: text('pool_kind').notNull(),
    homeDepartment: text('home_department'),
    currentDepartment: text('current_department'),
    currentRoleId: text('current_role_id').references(() => agentRoleProfiles.roleId, {
      onDelete: 'set null',
    }),
    currentRunId: text('current_run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    currentTaskId: text('current_task_id'),
    activeModelSessionId: text('active_model_session_id'),
    presenceState: text('presence_state').notNull().default('idle'),
    contextEpoch: integer('context_epoch').notNull().default(0),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_agent_workers_owner_state').on(table.ownerId, table.presenceState),
    index('idx_agent_workers_pool_dept').on(table.poolKind, table.currentDepartment),
    index('idx_agent_workers_run').on(table.currentRunId),
  ],
);

export const workerAssignments = pgTable(
  'worker_assignments',
  {
    id: text('id').primaryKey(),
    workerId: text('worker_id')
      .notNull()
      .references(() => agentWorkers.workerId, { onDelete: 'cascade' }),
    ownerId: text('owner_id').notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id').notNull(),
    department: text('department').notNull(),
    roleId: text('role_id')
      .notNull()
      .references(() => agentRoleProfiles.roleId, { onDelete: 'restrict' }),
    modelSessionId: text('model_session_id'),
    status: text('status').notNull().default('assigned'),
    reason: text('reason').notNull().default(''),
    contextEpoch: integer('context_epoch').notNull().default(0),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_worker_assignments_worker_status').on(table.workerId, table.status),
    index('idx_worker_assignments_run_task').on(table.runId, table.taskId),
    index('idx_worker_assignments_owner_created').on(table.ownerId, table.createdAt),
  ],
);

export const workforceEvents = pgTable(
  'workforce_events',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id'),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    taskId: text('task_id'),
    workerId: text('worker_id').references(() => agentWorkers.workerId, { onDelete: 'set null' }),
    roleId: text('role_id').references(() => agentRoleProfiles.roleId, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    summary: text('summary').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_workforce_events_owner_created').on(table.ownerId, table.createdAt),
    index('idx_workforce_events_run_created').on(table.runId, table.createdAt),
    index('idx_workforce_events_worker_created').on(table.workerId, table.createdAt),
  ],
);

export const repositoryIndexes = pgTable(
  'repository_indexes',
  {
    indexId: text('index_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    repoKey: text('repo_key').notNull(),
    projectId: text('project_id'),
    baseRevision: text('base_revision').notNull(),
    indexRevision: integer('index_revision').notNull().default(1),
    status: text('status').notNull().default('ready'),
    fileHashesJson: jsonb('file_hashes_json').$type<Record<string, string>>().notNull().default({}),
    statsJson: jsonb('stats_json').$type<Record<string, unknown>>().notNull().default({}),
    disclosuresJson: jsonb('disclosures_json').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_repository_indexes_owner_repo').on(table.ownerId, table.repoKey),
    index('idx_repository_indexes_project').on(table.ownerId, table.projectId),
  ],
);

export const repositorySymbols = pgTable(
  'repository_symbols',
  {
    id: text('id').primaryKey(),
    indexId: text('index_id')
      .notNull()
      .references(() => repositoryIndexes.indexId, { onDelete: 'cascade' }),
    ownerId: text('owner_id').notNull(),
    filePath: text('file_path').notNull(),
    contentHash: text('content_hash').notNull(),
    language: text('language').notNull(),
    symbolName: text('symbol_name').notNull(),
    symbolKind: text('symbol_kind').notNull(),
    lineNumber: integer('line_number').notNull().default(1),
    signature: text('signature').notNull().default(''),
    importsJson: jsonb('imports_json').$type<string[]>().notNull().default([]),
    parseStatus: text('parse_status').notNull().default('parsed'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_repository_symbols_index_file').on(table.indexId, table.filePath),
    index('idx_repository_symbols_index_name').on(table.indexId, table.symbolName),
    index('idx_repository_symbols_owner_lang').on(table.ownerId, table.language),
  ],
);

export const workforceTasks = pgTable(
  'workforce_tasks',
  {
    taskId: text('task_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    parentTaskId: text('parent_task_id'),
    rootTaskId: text('root_task_id').notNull(),
    depth: integer('depth').notNull().default(0),
    swarmId: text('swarm_id'),
    department: text('department').notNull(),
    roleId: text('role_id')
      .notNull()
      .references(() => agentRoleProfiles.roleId, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    objective: text('objective').notNull(),
    priority: text('priority').notNull().default('normal'),
    status: text('status').notNull().default('READY'),
    dependsOnJson: jsonb('depends_on_json').$type<string[]>().notNull().default([]),
    assignedWorkerId: text('assigned_worker_id').references(() => agentWorkers.workerId, {
      onDelete: 'set null',
    }),
    budgetJson: jsonb('budget_json').$type<Record<string, unknown>>().notNull().default({}),
    checkpointSummary: text('checkpoint_summary'),
    preemptCount: integer('preempt_count').notNull().default(0),
    enqueuedAt: timestamp('enqueued_at', { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_workforce_tasks_owner_status').on(table.ownerId, table.status),
    index('idx_workforce_tasks_run_parent').on(table.runId, table.parentTaskId),
    index('idx_workforce_tasks_swarm').on(table.swarmId),
  ],
);

export const taskSwarms = pgTable(
  'task_swarms',
  {
    swarmId: text('swarm_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => aiRuns.id, { onDelete: 'cascade' }),
    parentTaskId: text('parent_task_id').notNull(),
    coordinatorWorkerId: text('coordinator_worker_id').references(() => agentWorkers.workerId, {
      onDelete: 'set null',
    }),
    purpose: text('purpose').notNull(),
    status: text('status').notNull().default('proposed'),
    maxWorkers: integer('max_workers').notNull().default(4),
    memberWorkerIdsJson: jsonb('member_worker_ids_json').$type<string[]>().notNull().default([]),
    budgetJson: jsonb('budget_json').$type<Record<string, unknown>>().notNull().default({}),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    dissolvedAt: timestamp('dissolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_task_swarms_owner_status').on(table.ownerId, table.status),
    index('idx_task_swarms_run_parent').on(table.runId, table.parentTaskId),
  ],
);

export const blackboardEntries = pgTable(
  'blackboard_entries',
  {
    entryId: text('entry_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    swarmId: text('swarm_id').references(() => taskSwarms.swarmId, { onDelete: 'set null' }),
    entryType: text('entry_type').notNull(),
    key: text('key').notNull(),
    valueJson: jsonb('value_json').$type<Record<string, unknown>>().notNull().default({}),
    sourceEvidenceIdsJson: jsonb('source_evidence_ids_json').$type<string[]>().notNull().default([]),
    confidence: text('confidence').notNull().default('MEDIUM'),
    status: text('status').notNull().default('proposed'),
    authorWorkerId: text('author_worker_id').references(() => agentWorkers.workerId, {
      onDelete: 'set null',
    }),
    baseRevision: text('base_revision'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_blackboard_entries_owner_project').on(table.ownerId, table.projectId, table.status),
    index('idx_blackboard_entries_type_key').on(table.projectId, table.entryType, table.key),
  ],
);

export const workforceOutboxEvents = pgTable(
  'workforce_outbox_events',
  {
    eventId: text('event_id').primaryKey(),
    seq: integer('seq').notNull(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id'),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    taskId: text('task_id'),
    eventType: text('event_type').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    correlationId: text('correlation_id'),
    idempotencyKey: text('idempotency_key'),
    deliveryStatus: text('delivery_status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_outbox_owner_seq').on(table.ownerId, table.seq),
    index('idx_outbox_status_next_attempt').on(table.deliveryStatus, table.nextAttemptAt),
  ],
);

export const workforceMessageReceipts = pgTable(
  'workforce_message_receipts',
  {
    receiptId: text('receipt_id').primaryKey(),
    messageId: text('message_id').notNull(),
    ownerId: text('owner_id').notNull(),
    recipientId: text('recipient_id').notNull(),
    deliveryStatus: text('delivery_status').notNull().default('pending'),
    processingStatus: text('processing_status').notNull().default('pending'),
    idempotencyKey: text('idempotency_key'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    lastError: text('last_error'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_msg_receipts_owner_message').on(table.ownerId, table.messageId),
    index('idx_msg_receipts_recipient_status').on(table.recipientId, table.processingStatus),
  ],
);

export const workforceDependencySubscriptions = pgTable(
  'workforce_dependency_subscriptions',
  {
    subscriptionId: text('subscription_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    subscriberWorkerId: text('subscriber_worker_id').notNull(),
    taskId: text('task_id'),
    targetPath: text('target_path'),
    targetSymbol: text('target_symbol'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_dep_subs_owner_project_path').on(table.ownerId, table.projectId, table.targetPath),
  ],
);

export const workforceLayeredMemories = pgTable(
  'workforce_layered_memories',
  {
    memoryId: text('memory_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    memoryClass: text('memory_class').notNull(),
    memoryKey: text('memory_key').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    structuredJson: jsonb('structured_json').$type<Record<string, unknown>>().notNull().default({}),
    contentHash: text('content_hash').notNull(),
    sourceEvidenceIdsJson: jsonb('source_evidence_ids_json').$type<string[]>().notNull().default([]),
    linkedPathsJson: jsonb('linked_paths_json').$type<string[]>().notNull().default([]),
    authorId: text('author_id').notNull(),
    validatorId: text('validator_id'),
    repoRevision: text('repo_revision'),
    contractVersion: text('contract_version'),
    confidence: text('confidence').notNull().default('MEDIUM'),
    verificationStatus: text('verification_status').notNull().default('proposed'),
    sensitivity: text('sensitivity').notNull().default('internal'),
    revalidationTrigger: text('revalidation_trigger'),
    supersedesId: text('supersedes_id'),
    supersededById: text('superseded_by_id'),
    lastValidatedAt: timestamp('last_validated_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_layered_mem_owner_project_status').on(
      table.ownerId,
      table.projectId,
      table.verificationStatus,
    ),
    index('idx_layered_mem_owner_project_class_key').on(
      table.ownerId,
      table.projectId,
      table.memoryClass,
      table.memoryKey,
    ),
  ],
);

export const workforceMissions = pgTable(
  'workforce_missions',
  {
    missionId: text('mission_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    goal: text('goal').notNull(),
    stage: text('stage').notNull().default('goal_intake'),
    status: text('status').notNull().default('active'),
    autonomyLevel: integer('autonomy_level').notNull().default(1),
    stageHistoryJson: jsonb('stage_history_json').$type<unknown[]>().notNull().default([]),
    gateStatusJson: jsonb('gate_status_json').$type<Record<string, unknown>>().notNull().default({}),
    budgetJson: jsonb('budget_json').$type<Record<string, unknown>>().notNull().default({}),
    pausedReason: text('paused_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_workforce_missions_owner_project').on(table.ownerId, table.projectId, table.status),
  ],
);

export const workerWorkspaces = pgTable(
  'worker_workspaces',
  {
    workspaceId: text('workspace_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    taskId: text('task_id'),
    workerId: text('worker_id').notNull(),
    isolationMode: text('isolation_mode').notNull().default('patch_overlay'),
    baseRevision: text('base_revision').notNull(),
    status: text('status').notNull().default('active'),
    stagedFilesJson: jsonb('staged_files_json').$type<Record<string, string>>().notNull().default({}),
    preservedNote: text('preserved_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_worker_workspaces_owner_project').on(table.ownerId, table.projectId, table.status),
    index('idx_worker_workspaces_worker_task').on(table.workerId, table.taskId),
  ],
);

export const workerFileLeases = pgTable(
  'worker_file_leases',
  {
    leaseId: text('lease_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    taskId: text('task_id').notNull(),
    workerId: text('worker_id').notNull(),
    resourceType: text('resource_type').notNull().default('file'),
    resourcePath: text('resource_path').notNull(),
    symbolName: text('symbol_name'),
    baseRevision: text('base_revision').notNull(),
    fencingToken: integer('fencing_token').notNull(),
    status: text('status').notNull().default('active'),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }).defaultNow().notNull(),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_worker_leases_owner_project_status').on(table.ownerId, table.projectId, table.status),
    index('idx_worker_leases_resource').on(table.ownerId, table.projectId, table.resourcePath, table.status),
  ],
);

export const editTransactions = pgTable(
  'edit_transactions',
  {
    txId: text('tx_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    runId: text('run_id').references(() => aiRuns.id, { onDelete: 'set null' }),
    taskId: text('task_id').notNull(),
    workerId: text('worker_id').notNull(),
    workspaceId: text('workspace_id').references(() => workerWorkspaces.workspaceId, {
      onDelete: 'set null',
    }),
    changesetId: text('changeset_id').references(() => aiCodeChangesets.id, {
      onDelete: 'set null',
    }),
    baseRevision: text('base_revision').notNull(),
    fencingToken: integer('fencing_token').notNull(),
    status: text('status').notNull().default('staged'),
    targetPathsJson: jsonb('target_paths_json').$type<string[]>().notNull().default([]),
    conflictSummary: text('conflict_summary'),
    rollbackSnapshotJson: jsonb('rollback_snapshot_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    committedAt: timestamp('committed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_edit_tx_owner_project_status').on(table.ownerId, table.projectId, table.status),
  ],
);

export const warRoomAlerts = pgTable(
  'war_room_alerts',
  {
    alertId: text('alert_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    dedupKey: text('dedup_key').notNull(),
    category: text('category').notNull(),
    severity: text('severity').notNull().default('warning'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    status: text('status').notNull().default('open'),
    acknowledgedBy: text('acknowledged_by'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    resolvedBy: text('resolved_by'),
    resolutionNote: text('resolution_note'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    index('idx_war_room_alerts_owner_project_status').on(table.ownerId, table.projectId, table.status),
    index('idx_war_room_alerts_dedup').on(table.ownerId, table.projectId, table.dedupKey, table.status),
  ],
);

export const warRoomAlertRules = pgTable(
  'war_room_alert_rules',
  {
    ruleId: text('rule_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    category: text('category').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    severity: text('severity').notNull().default('warning'),
    threshold: integer('threshold').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_war_room_alert_rules_owner_project').on(table.ownerId, table.projectId),
  ],
);

export const warRoomPresenceHeartbeats = pgTable(
  'war_room_presence_heartbeats',
  {
    heartbeatId: text('heartbeat_id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    projectId: text('project_id').notNull(),
    workerId: text('worker_id').notNull(),
    nodeType: text('node_type').notNull().default('worker'),
    presenceState: text('presence_state').notNull().default('idle'),
    staleAfterMs: integer('stale_after_ms').notNull().default(60000),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    index('idx_war_room_heartbeats_owner_project_worker').on(
      table.ownerId,
      table.projectId,
      table.workerId,
      table.recordedAt,
    ),
  ],
);




