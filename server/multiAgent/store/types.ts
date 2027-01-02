import type {
  AgentEventRecord,
  AgentId,
  AgentJobRecord,
  AgentMessage,
  ApprovalRecord,
  AuditAction,
  AuditEventRecord,
  CheckpointRecord,
  CodeChangesetRecord,
  EvidenceRecord,
  JobStatus,
  ProviderUsageRecord,
  ProviderUsageSummary,
  RunRecord,
  TaskMemoryCategory,
  TaskMemoryRecord,
  TaskRecord,
  ToolReceiptRecord,
  ToolRequestRecord,
  ToolRequestStatus,
} from '../../../src/features/ai/multiAgent/types.ts';
import type {
  AgentWorkerRecord,
  SpecialistRoleProfile,
  WorkerAssignmentRecord,
  WorkforceEventRecord,
} from '../../../src/features/ai/multiAgent/specialistRegistry.ts';
import type {
  SpecialistDepartmentId,
  SpecialistRoleId,
  WorkforceTaskNode,
} from '../../../src/features/ai/multiAgent/index.ts';

export interface PersistedRepoIndexStats {
  totalInputFiles: number;
  indexedFiles: number;
  unchangedFiles: number;
  reparsedFiles: number;
  removedFiles: number;
  skippedIgnored: number;
  skippedOversized: number;
  skippedBinary: number;
  unsupportedFiles: number;
  partialFiles: number;
  totalSymbols: number;
  durationMs: number;
}

export interface PersistedRepositoryIndexRecord {
  indexId: string;
  ownerId: string;
  repoKey: string;
  projectId: string | null;
  baseRevision: string;
  indexRevision: number;
  status: 'ready' | 'stale' | 'partial';
  fileHashes: Record<string, string>;
  stats: PersistedRepoIndexStats;
  disclosures: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PersistedRepoSymbolRecord {
  id: string;
  indexId: string;
  ownerId: string;
  filePath: string;
  contentHash: string;
  language: string;
  symbolName: string;
  symbolKind: string;
  lineNumber: number;
  signature: string;
  imports: string[];
  parseStatus: string;
  createdAt: string;
}

export interface PersistedTaskSwarmRecord {
  swarmId: string;
  ownerId: string;
  runId: string;
  parentTaskId: string;
  coordinatorWorkerId: string | null;
  purpose: string;
  status: string;
  maxWorkers: number;
  requestedRoleIds: SpecialistRoleId[];
  memberWorkerIds: string[];
  memberHistory: Array<{
    workerId: string;
    roleId: SpecialistRoleId;
    joinedAt: string;
    releasedAt: string | null;
  }>;
  budget: Record<string, unknown>;
  deadlineAt: string;
  dissolvedAt: string | null;
  finalSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedBlackboardEntryRecord {
  entryId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  swarmId: string | null;
  entryType: string;
  key: string;
  value: Record<string, unknown>;
  sourceEvidenceIds: string[];
  confidence: string;
  status: string;
  authorWorkerId: string | null;
  baseRevision: string | null;
  disputedByEntryIds: string[];
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedOutboxEventRecord {
  eventId: string;
  seq: number;
  cursor: string;
  schemaVersion: number;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  correlationId: string | null;
  idempotencyKey: string | null;
  deliveryStatus: 'pending' | 'published' | 'retrying' | 'dead_letter';
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export interface PersistedMessageReceiptRecord {
  receiptId: string;
  messageId: string;
  ownerId: string;
  recipientId: string;
  deliveryStatus: 'pending' | 'delivered' | 'failed';
  processingStatus: 'pending' | 'processed' | 'failed';
  idempotencyKey: string | null;
  deliveredAt: string | null;
  processedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface PersistedDependencySubscriptionRecord {
  subscriptionId: string;
  ownerId: string;
  projectId: string;
  subscriberWorkerId: string;
  roleId: SpecialistRoleId | null;
  taskId: string | null;
  targetPath: string | null;
  targetSymbol: string | null;
  targetContract: string | null;
  createdAt: string;
}

export interface PersistedLayeredMemoryRecord {
  memoryId: string;
  ownerId: string;
  projectId: string;
  memoryClass: 'project' | 'technical' | 'task' | 'failure' | 'operational';
  key: string;
  title: string;
  content: string;
  structuredData: Record<string, unknown>;
  contentHash: string;
  sourceEvidenceIds: string[];
  linkedPaths: string[];
  authorId: string;
  validatorId: string | null;
  repoRevision: string | null;
  contractVersion: string | null;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  verificationStatus: 'proposed' | 'confirmed' | 'disputed' | 'stale' | 'archived';
  sensitivity: 'internal' | 'restricted' | 'public_summary';
  revalidationTrigger: string | null;
  supersedesId: string | null;
  supersededById: string | null;
  lastValidatedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedWorkforceMissionRecord {
  missionId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  goal: string;
  stage: string;
  status: string;
  autonomyLevel: number;
  stageHistory: Array<Record<string, unknown>>;
  gateStatus: Record<string, unknown>;
  budget: Record<string, unknown>;
  successCriteria: string[];
  nonGoals: string[];
  targetRevision: string | null;
  stopConditions: string[];
  planVersion: number;
  completedMilestones: string[];
  lastCheckpointId: string | null;
  completionReport: Record<string, unknown> | null;
  pausedReason: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface PersistedWorkerWorkspaceRecord {
  workspaceId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  taskId: string | null;
  workerId: string;
  isolationMode: 'patch_overlay' | 'git_worktree';
  baseRevision: string;
  status: 'active' | 'preserved' | 'committed' | 'archived';
  stagedFiles: Record<string, string>;
  preservedNote: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface PersistedWorkerFileLeaseRecord {
  leaseId: string;
  ownerId: string;
  projectId: string;
  taskId: string;
  workerId: string;
  resourceType: 'file' | 'symbol' | 'module';
  resourcePath: string;
  symbolName: string | null;
  baseRevision: string;
  fencingToken: number;
  status: 'active' | 'expired' | 'released';
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
  releasedAt: string | null;
}

export interface PersistedEditTransactionRecord {
  txId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  taskId: string;
  workerId: string;
  workspaceId: string;
  parentTxId: string | null;
  changesetId: string | null;
  baseRevision: string;
  committedRevision: string | null;
  fencingToken: number;
  status: 'staged' | 'conflict' | 'committed' | 'rolled_back' | 'rejected';
  targetPaths: string[];
  mergedFiles: Record<string, string>;
  rollbackSnapshot: Record<string, string | null>;
  conflicts: Array<{ path: string; hunks: Array<Record<string, unknown>> }>;
  conflictSummary: string | null;
  createdAt: string;
  updatedAt: string;
  committedAt: string | null;
}

export interface PersistedWarRoomAlertRecord {
  alertId: string;
  ownerId: string;
  projectId: string;
  dedupKey: string;
  category: string;
  severity: 'info' | 'warning' | 'error' | 'critical';
  title: string;
  message: string;
  sourceType: string | null;
  sourceId: string | null;
  occurrenceCount: number;
  status: 'open' | 'acknowledged' | 'resolved';
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  metadata: Record<string, unknown>;
}

export interface PersistedWarRoomAlertRuleRecord {
  ruleId: string;
  ownerId: string;
  projectId: string;
  category: string;
  enabled: boolean;
  severity: 'info' | 'warning' | 'error' | 'critical';
  threshold: number;
  updatedAt: string;
}

export interface PersistedPresenceHeartbeatRecord {
  heartbeatId: string;
  ownerId: string;
  projectId: string;
  workerId: string;
  nodeType: string;
  presenceState: string;
  staleAfterMs: number;
  recordedAt: string;
  metadata: Record<string, unknown>;
}

export interface MultiAgentStoreInfo {
  mode: 'memory' | 'postgres';
  durable: boolean;
  note: string;
}

export type DecideApprovalResult =
  | { ok: true; approval: ApprovalRecord }
  | { ok: false; code: 'NOT_FOUND' | 'ALREADY_DECIDED' | 'EXPIRED' | 'RUN_MISMATCH'; reason: string };

export type CompleteToolRequestResult =
  | { ok: true; request: ToolRequestRecord; receipt: ToolReceiptRecord; deduplicated?: boolean }
  | {
      ok: false;
      code:
        | 'UNKNOWN_OR_COMPLETED_REQUEST'
        | 'REQUEST_SCOPE_MISMATCH'
        | 'INVALID_NONCE'
        | 'SESSION_MISMATCH'
        | 'REQUEST_EXPIRED';
      reason: string;
    };

export type ToolTransitionResult =
  | { ok: true; request: ToolRequestRecord; deduplicated: boolean }
  | {
      ok: false;
      code:
        | 'NOT_FOUND'
        | 'REQUEST_SCOPE_MISMATCH'
        | 'INVALID_NONCE'
        | 'SESSION_MISMATCH'
        | 'WORKSPACE_MISMATCH'
        | 'REQUEST_EXPIRED'
        | 'INVALID_STATE';
      reason: string;
    };

export type RenewJobLeaseResult =
  | { ok: true; job: AgentJobRecord }
  | { ok: false; lostLease: boolean; cancelRequested: boolean };

export interface MultiAgentStore {
  getInfo(): MultiAgentStoreInfo;

  // Runs
  createRun(run: RunRecord): Promise<RunRecord>;
  getRun(runId: string, ownerId?: string): Promise<RunRecord | null>;
  listRuns(ownerId: string, limit?: number): Promise<RunRecord[]>;
  updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord | null>;
  deleteRun(runId: string, ownerId: string): Promise<boolean>;
  listResumableRuns(): Promise<RunRecord[]>;

  // Tasks
  upsertTasks(tasks: readonly TaskRecord[]): Promise<TaskRecord[]>;
  getTask(runId: string, taskId: string): Promise<TaskRecord | null>;
  listTasks(runId: string): Promise<TaskRecord[]>;
  updateTask(runId: string, taskId: string, patch: Partial<TaskRecord>): Promise<TaskRecord | null>;

  // Messages
  appendMessage(message: AgentMessage): Promise<AgentMessage>;
  listMessages(runId: string, limit?: number): Promise<AgentMessage[]>;

  // Evidence
  appendEvidence(evidence: EvidenceRecord): Promise<EvidenceRecord>;
  listEvidence(runId: string, limit?: number): Promise<EvidenceRecord[]>;

  // Approvals (durable & atomic)
  upsertApproval(approval: ApprovalRecord): Promise<ApprovalRecord>;
  getApproval(approvalId: string): Promise<ApprovalRecord | null>;
  listApprovals(runId: string): Promise<ApprovalRecord[]>;
  decideApprovalAtomic(input: {
    approvalId: string;
    runId: string;
    status: 'APPROVED' | 'REJECTED';
    approvedByUser: string;
    nowIso: string;
    expiresAt?: string | null;
  }): Promise<DecideApprovalResult>;
  findValidApproval(query: {
    runId: string;
    taskId: string | null;
    toolName: string;
    argumentsDigest: string;
    workspaceId?: string | null;
    nowIso: string;
  }): Promise<ApprovalRecord | null>;
  consumeApprovalAtomic(input: {
    approvalId: string;
    nowIso: string;
  }): Promise<ApprovalRecord | null>;
  expireStaleApprovals(nowIso: string): Promise<number>;

  // Tool Requests & Receipts (durable & single-completion)
  createToolRequest(request: ToolRequestRecord): Promise<ToolRequestRecord>;
  getToolRequest(requestId: string): Promise<ToolRequestRecord | null>;
  listToolRequests(runId: string): Promise<ToolRequestRecord[]>;
  listPendingToolRequests(
    runId: string,
    ownerId: string,
    nowIso?: string,
  ): Promise<ToolRequestRecord[]>;
  updateToolRequestStatus(
    requestId: string,
    status: ToolRequestStatus,
    nowIso: string,
  ): Promise<ToolRequestRecord | null>;
  bindToolRequestDelivery(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    sessionId?: string | null;
    nowIso: string;
  }): Promise<ToolRequestRecord | null>;
  acknowledgeToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    sessionId?: string | null;
    workspaceId?: string | null;
    nowIso: string;
  }): Promise<ToolTransitionResult>;
  updateToolRequestProgressAtomic(input: {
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
  }): Promise<ToolTransitionResult>;
  cancelToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nowIso: string;
  }): Promise<ToolRequestRecord | null>;
  completeToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash?: string | null;
    sessionId?: string | null;
    resultIdempotencyKey?: string | null;
    receipt: ToolReceiptRecord;
    nowIso: string;
  }): Promise<CompleteToolRequestResult>;
  attachEvidenceToToolReceipt(requestId: string, evidenceId: string): Promise<void>;
  getToolReceipt(requestId: string): Promise<ToolReceiptRecord | null>;
  listToolReceipts(runId: string): Promise<ToolReceiptRecord[]>;
  countToolRequests(runId: string, taskId?: string, sinceIso?: string): Promise<number>;
  cancelToolRequestsForRun(runId: string, nowIso: string): Promise<number>;
  expireStaleToolRequests(nowIso: string): Promise<number>;

  // Durable Background Worker Jobs & Leases
  enqueueJob(job: AgentJobRecord): Promise<AgentJobRecord>;
  getJob(jobId: string): Promise<AgentJobRecord | null>;
  getLatestJobForRun(runId: string): Promise<AgentJobRecord | null>;
  listJobsForRun(runId: string, limit?: number): Promise<AgentJobRecord[]>;
  claimNextJobAtomic(input: {
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
  }): Promise<AgentJobRecord | null>;
  renewJobLeaseAtomic(input: {
    jobId: string;
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
    status?: Extract<JobStatus, 'claimed' | 'running'>;
    currentAgent?: AgentId | null;
    currentStep?: string | null;
    checkpointId?: string | null;
  }): Promise<RenewJobLeaseResult>;
  releaseJobForWait(input: {
    jobId: string;
    workerId: string;
    status: Extract<JobStatus, 'queued' | 'waiting_for_device' | 'waiting_for_approval' | 'retry_wait'>;
    nowIso: string;
    nextAttemptAt?: string;
    lastError?: string | null;
    checkpointId?: string | null;
  }): Promise<AgentJobRecord | null>;
  completeJobAtomic(input: {
    jobId: string;
    workerId: string;
    status: Extract<JobStatus, 'completed' | 'failed' | 'cancelled' | 'dead_letter'>;
    nowIso: string;
    lastError?: string | null;
    result?: Record<string, unknown> | null;
    checkpointId?: string | null;
  }): Promise<AgentJobRecord | null>;
  requestJobCancel(runId: string, nowIso: string): Promise<number>;
  recoverExpiredJobs(nowIso: string): Promise<{ requeued: number; deadLettered: number }>;

  // Events
  appendEvent(event: AgentEventRecord): Promise<AgentEventRecord>;
  listEvents(runId: string, afterEventId?: string, limit?: number): Promise<AgentEventRecord[]>;

  // Checkpoints
  saveCheckpoint(checkpoint: CheckpointRecord): Promise<CheckpointRecord>;
  getLatestCheckpoint(runId: string): Promise<CheckpointRecord | null>;
  listCheckpoints(runId: string, limit?: number): Promise<CheckpointRecord[]>;

  // Durable Scoped Task Memory (strictly ownerId + projectId isolated)
  upsertTaskMemory(record: TaskMemoryRecord): Promise<TaskMemoryRecord>;
  listTaskMemory(query: {
    ownerId: string;
    projectId: string;
    category?: TaskMemoryCategory;
    runId?: string;
    limit?: number;
    nowIso?: string;
  }): Promise<TaskMemoryRecord[]>;
  deleteTaskMemory(input: {
    id: string;
    ownerId: string;
    projectId: string;
  }): Promise<boolean>;
  pruneExpiredTaskMemory(nowIso: string): Promise<number>;

  // Provider Usage Accounting & Audit Trail (owner-scoped & secret-free)
  recordProviderUsage(record: ProviderUsageRecord): Promise<ProviderUsageRecord>;
  listProviderUsage(query: {
    ownerId: string;
    runId?: string;
    agentId?: AgentId;
    limit?: number;
  }): Promise<ProviderUsageRecord[]>;
  summarizeProviderUsage(query: {
    ownerId: string;
    runId?: string;
  }): Promise<ProviderUsageSummary>;
  appendAuditEvent(record: AuditEventRecord): Promise<AuditEventRecord>;
  listAuditEvents(query: {
    ownerId: string;
    runId?: string;
    action?: AuditAction;
    limit?: number;
  }): Promise<AuditEventRecord[]>;

  // Durable Safe Git Changesets (owner-scoped & secret-redacted)
  upsertCodeChangeset(record: CodeChangesetRecord): Promise<CodeChangesetRecord>;
  getCodeChangeset(id: string, ownerId?: string): Promise<CodeChangesetRecord | null>;
  listCodeChangesets(query: {
    ownerId: string;
    runId?: string;
    repoKey?: string;
    limit?: number;
  }): Promise<CodeChangesetRecord[]>;

  // Workforce Specialist Roles, Pool, Assignments & Events (migration 010)
  upsertRoleProfile(profile: SpecialistRoleProfile): Promise<SpecialistRoleProfile>;
  listRoleProfiles(department?: SpecialistDepartmentId): Promise<SpecialistRoleProfile[]>;
  upsertWorker(worker: AgentWorkerRecord): Promise<AgentWorkerRecord>;
  getWorker(workerId: string): Promise<AgentWorkerRecord | null>;
  listWorkers(query?: {
    ownerId?: string;
    department?: SpecialistDepartmentId;
    runId?: string;
  }): Promise<AgentWorkerRecord[]>;
  upsertWorkerAssignment(assignment: WorkerAssignmentRecord): Promise<WorkerAssignmentRecord>;
  listWorkerAssignments(query: {
    ownerId: string;
    runId?: string;
    workerId?: string;
    roleId?: SpecialistRoleId;
    limit?: number;
  }): Promise<WorkerAssignmentRecord[]>;
  appendWorkforceEvent(event: WorkforceEventRecord): Promise<WorkforceEventRecord>;
  listWorkforceEvents(query: {
    ownerId?: string;
    runId?: string;
    workerId?: string;
    limit?: number;
  }): Promise<WorkforceEventRecord[]>;

  // Repository Intelligence Index & Symbols (migration 011)
  upsertRepositoryIndex(index: PersistedRepositoryIndexRecord): Promise<PersistedRepositoryIndexRecord>;
  getRepositoryIndex(ownerId: string, repoKey: string): Promise<PersistedRepositoryIndexRecord | null>;
  listRepositoryIndexes(ownerId?: string): Promise<PersistedRepositoryIndexRecord[]>;
  replaceRepositorySymbols(
    indexId: string,
    ownerId: string,
    symbols: readonly PersistedRepoSymbolRecord[],
  ): Promise<void>;
  listRepositorySymbols(query: {
    indexId: string;
    ownerId: string;
    filePath?: string;
    language?: string;
    limit?: number;
  }): Promise<PersistedRepoSymbolRecord[]>;

  // Hierarchical Workforce Tasks, Swarms & Blackboard (migration 012)
  upsertWorkforceTask(task: WorkforceTaskNode): Promise<WorkforceTaskNode>;
  listWorkforceTasks(query?: {
    ownerId?: string;
    runId?: string;
    status?: string;
  }): Promise<WorkforceTaskNode[]>;
  deleteWorkforceTask(ownerId: string, taskId: string): Promise<boolean>;

  upsertTaskSwarm(swarm: PersistedTaskSwarmRecord): Promise<PersistedTaskSwarmRecord>;
  listTaskSwarms(query?: {
    ownerId?: string;
    runId?: string;
    status?: string;
  }): Promise<PersistedTaskSwarmRecord[]>;

  upsertBlackboardEntry(entry: PersistedBlackboardEntryRecord): Promise<PersistedBlackboardEntryRecord>;
  listBlackboardEntries(query?: {
    ownerId?: string;
    projectId?: string;
    entryType?: string;
    status?: string;
    swarmId?: string;
  }): Promise<PersistedBlackboardEntryRecord[]>;

  // Transactional Outbox, Message Receipts & Dependency Subscriptions (migration 013)
  upsertWorkforceOutboxEvent(event: PersistedOutboxEventRecord): Promise<PersistedOutboxEventRecord>;
  listWorkforceOutboxEvents(query?: {
    ownerId?: string;
    projectId?: string;
    runId?: string;
    deliveryStatus?: string;
    limit?: number;
  }): Promise<PersistedOutboxEventRecord[]>;

  upsertWorkforceMessageReceipt(receipt: PersistedMessageReceiptRecord): Promise<PersistedMessageReceiptRecord>;
  listWorkforceMessageReceipts(query?: {
    ownerId?: string;
    messageId?: string;
    recipientId?: string;
  }): Promise<PersistedMessageReceiptRecord[]>;

  upsertDependencySubscription(
    subscription: PersistedDependencySubscriptionRecord,
  ): Promise<PersistedDependencySubscriptionRecord>;
  listDependencySubscriptions(query?: {
    ownerId?: string;
    projectId?: string;
    subscriberWorkerId?: string;
  }): Promise<PersistedDependencySubscriptionRecord[]>;
  deleteDependencySubscription(ownerId: string, subscriptionId: string): Promise<boolean>;

  // Layered Project Memory & Project Missions (migration 014)
  upsertLayeredMemory(record: PersistedLayeredMemoryRecord): Promise<PersistedLayeredMemoryRecord>;
  listLayeredMemories(query?: {
    ownerId?: string;
    projectId?: string;
    memoryClass?: string;
    verificationStatus?: string;
  }): Promise<PersistedLayeredMemoryRecord[]>;
  deleteLayeredMemoriesForProject(ownerId: string, projectId: string): Promise<number>;

  upsertWorkforceMission(
    mission: PersistedWorkforceMissionRecord,
  ): Promise<PersistedWorkforceMissionRecord>;
  listWorkforceMissions(query?: {
    ownerId?: string;
    projectId?: string;
    status?: string;
  }): Promise<PersistedWorkforceMissionRecord[]>;

  // Isolated Workspaces, File/Symbol Leases & Edit Transactions (migration 015)
  upsertWorkerWorkspace(
    workspace: PersistedWorkerWorkspaceRecord,
  ): Promise<PersistedWorkerWorkspaceRecord>;
  listWorkerWorkspaces(query?: {
    ownerId?: string;
    projectId?: string;
    workerId?: string;
    status?: string;
  }): Promise<PersistedWorkerWorkspaceRecord[]>;

  upsertWorkerFileLease(
    lease: PersistedWorkerFileLeaseRecord,
  ): Promise<PersistedWorkerFileLeaseRecord>;
  listWorkerFileLeases(query?: {
    ownerId?: string;
    projectId?: string;
    workerId?: string;
    status?: string;
  }): Promise<PersistedWorkerFileLeaseRecord[]>;

  upsertEditTransaction(tx: PersistedEditTransactionRecord): Promise<PersistedEditTransactionRecord>;
  listEditTransactions(query?: {
    ownerId?: string;
    projectId?: string;
    status?: string;
  }): Promise<PersistedEditTransactionRecord[]>;

  // War Room Alerts, Rules & Presence Heartbeats (migration 016)
  upsertWarRoomAlert(alert: PersistedWarRoomAlertRecord): Promise<PersistedWarRoomAlertRecord>;
  listWarRoomAlerts(query?: {
    ownerId?: string;
    projectId?: string;
    status?: string;
    severity?: string;
    limit?: number;
  }): Promise<PersistedWarRoomAlertRecord[]>;
  deleteWarRoomAlert(ownerId: string, alertId: string): Promise<boolean>;

  upsertWarRoomAlertRule(
    rule: PersistedWarRoomAlertRuleRecord,
  ): Promise<PersistedWarRoomAlertRuleRecord>;
  listWarRoomAlertRules(query?: {
    ownerId?: string;
    projectId?: string;
  }): Promise<PersistedWarRoomAlertRuleRecord[]>;

  recordPresenceHeartbeat(
    heartbeat: PersistedPresenceHeartbeatRecord,
  ): Promise<PersistedPresenceHeartbeatRecord>;
  listPresenceHeartbeats(query?: {
    ownerId?: string;
    projectId?: string;
    workerId?: string;
    limit?: number;
  }): Promise<PersistedPresenceHeartbeatRecord[]>;

  // Retention
  pruneExpired(opts?: {
    maxRunsPerOwner?: number;
    maxAgeMs?: number;
    nowMs?: number;
  }): Promise<number>;
}
