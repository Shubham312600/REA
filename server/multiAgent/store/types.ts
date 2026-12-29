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
} from '../../../src/features/ai/multiAgent/workforceContracts.ts';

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
  countToolRequests(runId: string, taskId?: string): Promise<number>;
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

  // Retention
  pruneExpired(opts?: {
    maxRunsPerOwner?: number;
    maxAgeMs?: number;
    nowMs?: number;
  }): Promise<number>;
}
