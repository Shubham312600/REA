import type { ReaAiThinkingLevel } from '../reaAgentTools.ts';

/**
 * The five core agents in REA's multi-agent system.
 * A standalone "security" agent is explicitly excluded by architecture policy;
 * deterministic security checks remain authoritative in server policy code.
 */
export const CORE_AGENT_IDS = [
  'lead',
  'developer',
  'reviewer',
  'research',
  'testing',
] as const;

export type AgentId = (typeof CORE_AGENT_IDS)[number];

export type AutonomyLevel = 0 | 1 | 2 | 3 | 4;

export const AUTONOMY_LEVEL_LABELS: Record<AutonomyLevel, string> = {
  0: 'Explain only',
  1: 'Read and analyze',
  2: 'Prepare proposed changes',
  3: 'Execute approved local workflow',
  4: 'Compile, sign, and verify on build worker',
};

export type AgentMode = 'auto' | 'single' | 'multi';

export const RUN_STATUSES = [
  'CREATED',
  'PLANNING',
  'PLAN_VALIDATION',
  'EXECUTING',
  'WAITING_FOR_AGENTS',
  'REVIEW',
  'TESTING',
  'WAITING_FOR_APPROVAL',
  'PAUSED',
  'NEEDS_CLARIFICATION',
  'FINALIZING',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const TASK_STATUSES = [
  'QUEUED',
  'READY',
  'ASSIGNED',
  'RUNNING',
  'WAITING_FOR_AGENT',
  'WAITING_FOR_APPROVAL',
  'REVIEW_REQUIRED',
  'TEST_REQUIRED',
  'COMPLETED',
  'FAILED',
  'BLOCKED',
  'CANCELLED',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const MESSAGE_TYPES = [
  'TASK_ASSIGNED',
  'TASK_ACCEPTED',
  'TASK_PROGRESS',
  'PROPOSAL',
  'QUESTION',
  'CHALLENGE',
  'DISAGREEMENT_OPENED',
  'DISAGREEMENT_RESOLVED',
  'TOOL_REQUESTED',
  'TOOL_RESULT',
  'FINDING_CREATED',
  'EVIDENCE_ATTACHED',
  'RESEARCH_REQUEST',
  'RESEARCH_RESULT',
  'REVIEW_REQUEST',
  'REVIEW_RESULT',
  'REVIEW_PASSED',
  'REVIEW_REJECTED',
  'TEST_REQUEST',
  'TEST_RESULT',
  'CHANGE_PROPOSED',
  'CHANGE_APPLIED',
  'CHANGE_REJECTED',
  'NEEDS_CLARIFICATION',
  'BLOCKED',
  'TASK_BLOCKED',
  'TASK_COMPLETED',
  'TASK_FAILED',
  'APPROVAL_REQUIRED',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

export const REVIEW_DECISIONS = [
  'APPROVE',
  'REQUEST_CHANGES',
  'NEEDS_EVIDENCE',
  'REJECT',
] as const;

export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const TEST_EXECUTION_STATUSES = [
  'PASSED',
  'FAILED',
  'SKIPPED',
  'BLOCKED',
  'NOT_RUN',
  'INCONCLUSIVE',
] as const;

export type TestExecutionStatus = (typeof TEST_EXECUTION_STATUSES)[number];

export const TEST_OVERALL_STATUSES = ['PASSED', 'FAILED', 'PARTIAL', 'NOT_RUN'] as const;
export type TestOverallStatus = (typeof TEST_OVERALL_STATUSES)[number];

export const FINDING_CONFIDENCES = ['LOW', 'MEDIUM', 'HIGH', 'CONFIRMED'] as const;
export type FindingConfidence = (typeof FINDING_CONFIDENCES)[number];

export const FINDING_SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const EVIDENCE_TYPES = [
  'TOOL_OUTPUT',
  'ARTIFACT_READ',
  'REVISION_DIFF',
  'REVIEW_DECISION',
  'TEST_RESULT',
  'RESEARCH_REFERENCE',
  'FINDING',
  'APPROVAL_DECISION',
] as const;

export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const TOOL_CATEGORIES = [
  'project_read',
  'project_write',
  'analysis',
  'diagnostics',
  'working_copy_read',
  'working_copy_edit',
  'working_copy_restore',
  'navigation',
  'git_read',
  'git_write',
  'git_export',
] as const;

export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

/**
 * Execution target distinguishes IndexedDB/workstation tools executed by the
 * authenticated client bridge from pure-HTTPS Git tools executed on the server.
 */
export type ToolExecutionTarget = 'client_indexeddb' | 'server_git_proxy';

export interface ToolCatalogEntry {
  name: string;
  category: ToolCategory;
  executionTarget: ToolExecutionTarget;
  readOnly: boolean;
  alwaysRequiresApproval: boolean;
  summary: string;
}

export interface AgentDefinition {
  id: AgentId;
  displayName: string;
  roleTitle: string;
  description: string;
  apiKeyEnvVar: string;
  systemInstruction: string;
  allowedTaskTypes: readonly string[];
  readOnlyByDefault: boolean;
  allowedToolNames: readonly string[];
  contextBudgetChars: number;
  maxToolRounds: number;
  perCallTimeoutMs: number;
  maxRetries: number;
  defaultThinkingLevel: ReaAiThinkingLevel;
}

/**
 * Run execution limits.
 * maxRunDurationMs defaults to null (unlimited total wall-clock run duration)
 * so long engineering jobs can run for hours across checkpoints, quota pauses,
 * and worker restarts while per-call network timeouts and stuck-loop guards stay active.
 */
export interface RunBudgetConfig {
  maxConcurrentAgents: number;
  maxTasksPerRun: number;
  maxTaskAttempts: number;
  maxAgentTurnsPerTask: number;
  maxToolCallsPerTask: number;
  maxToolCallsPerRun: number;
  maxMessagesPerRun: number;
  maxRevisionCycles: number;
  maxReviewCycles: number;
  maxRunDurationMs: number | null;
  perCallTimeoutMs: number;
  heartbeatLeaseMs: number;
  maxMessagePayloadBytes: number;
  maxEvidenceSummaryBytes: number;
}

export interface TaskTimingMetrics {
  createdAt: string;
  queuedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  queueWaitMs: number;
  activeDurationMs: number;
  pausedDurationMs: number;
  totalElapsedMs: number;
  attemptCount: number;
  lastHeartbeatAt: string | null;
}

export interface AgentTimingSummary {
  agentId: AgentId;
  displayName: string;
  taskCount: number;
  completedCount: number;
  failedCount: number;
  totalActiveDurationMs: number;
  totalQueueWaitMs: number;
  totalPausedDurationMs: number;
  averageTaskDurationMs: number;
  activeRunStartedAt: string | null;
}

export interface RunTimingSummary {
  runId: string;
  startedAt: string | null;
  completedAt: string | null;
  totalElapsedMs: number;
  totalActiveAgentMs: number;
  totalPausedMs: number;
  perAgent: Record<AgentId, AgentTimingSummary>;
}

export interface LeadPlanTask {
  taskId: string;
  agent: AgentId;
  title: string;
  objective: string;
  dependsOn: string[];
  priority: TaskPriority;
  readOnly: boolean;
  requiresApproval?: boolean;
  inputs?: string[];
  expectedOutputs?: string[];
  requiredTools?: string[];
  riskLevel?: 'low' | 'medium' | 'high';
  acceptanceCriteria?: string[];
}

export interface LeadPlan {
  runId: string;
  goal: string;
  projectId: string | null;
  version?: number;
  parentVersion?: number | null;
  revisionReason?: string | null;
  tasks: LeadPlanTask[];
}

export interface ReviewFinding {
  severity: FindingSeverity;
  path: string;
  evidence: string;
  requiredAction: string;
}

export interface ReviewResult {
  decision: ReviewDecision;
  summary: string;
  findings: ReviewFinding[];
  checksPerformed: string[];
  checksNotPerformed: string[];
}

export interface ResearchReference {
  title: string;
  url: string;
  sourceType: 'official' | 'community' | 'inference';
  accessedAt: string;
}

export interface ResearchCompatibilityEntry {
  versionRange: string;
  result: 'supported' | 'limited' | 'unknown';
  notes: string;
}

export interface ResearchResult {
  question: string;
  summary: string;
  recommendation: string;
  references: ResearchReference[];
  compatibility: ResearchCompatibilityEntry[];
  uncertainties: string[];
}

export interface TestCaseResult {
  name: string;
  status: TestExecutionStatus;
  evidence?: string;
  reason?: string;
}

export interface TestResult {
  status: TestOverallStatus;
  tests: TestCaseResult[];
  regressions: string[];
  remainingRisks: string[];
}

export interface AgentMessage {
  messageId: string;
  runId: string;
  taskId: string | null;
  fromAgent: AgentId;
  toAgent: AgentId;
  messageType: MessageType;
  createdAt: string;
  correlationId?: string;
  schemaVersion?: number;
  payload: Record<string, unknown>;
}

export interface TaskRecord {
  taskId: string;
  runId: string;
  projectId: string | null;
  title: string;
  objective: string;
  assignedAgent: AgentId;
  priority: TaskPriority;
  dependsOn: string[];
  status: TaskStatus;
  inputEvidenceIds: string[];
  outputEvidenceIds: string[];
  createdAt: string;
  updatedAt: string;
  attemptCount: number;
  maxAttempts: number;
  timeoutAt: string | null;
  requiresApproval: boolean;
  readOnly: boolean;
  requiredTools?: string[];
  changeSetId?: string;
  timing: TaskTimingMetrics;
  lastError?: string;
}

export interface EvidenceRecord {
  id: string;
  runId: string;
  taskId: string | null;
  agentId: AgentId;
  evidenceType: EvidenceType;
  sourceTool: string | null;
  sourceReference: string | null;
  contentHash: string;
  summary: string;
  redactedPayload: unknown;
  confidence?: FindingConfidence;
  createdAt: string;
}

export interface ApprovalRecord {
  id: string;
  runId: string;
  taskId: string | null;
  actionType: string;
  actionSummary: string;
  requestedByAgent: AgentId;
  status: ApprovalStatus;
  approvedByUser: string | null;
  toolName?: string;
  argumentsDigest?: string;
  workspaceId?: string | null;
  expiresAt?: string | null;
  consumedAt?: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export const TOOL_REQUEST_STATUSES = [
  'queued',
  'delivered',
  'acknowledged',
  'running',
  'result_pending',
  'waiting_for_device',
  'waiting_for_permission',
  'completed',
  'failed',
  'expired',
  'cancelled',
] as const;

export type ToolRequestStatus = (typeof TOOL_REQUEST_STATUSES)[number];

export interface ToolRequestRecord {
  id: string;
  runId: string;
  taskId: string | null;
  ownerId: string;
  agentId: AgentId;
  toolName: string;
  executionTarget: ToolExecutionTarget;
  status: ToolRequestStatus;
  nonceHash: string | null;
  argumentsDigest: string;
  redactedArguments: Record<string, unknown>;
  requiredCapability?: string | null;
  targetSessionId?: string | null;
  workspaceId?: string | null;
  schemaVersion?: number;
  idempotencyKey?: string | null;
  attemptCount: number;
  progressPercent?: number | null;
  progressMessage?: string | null;
  deliveredAt?: string | null;
  acknowledgedAt?: string | null;
  startedAt?: string | null;
  lastHeartbeatAt?: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ToolReceiptRecord {
  id: string;
  requestId: string;
  runId: string;
  taskId: string | null;
  ownerId: string;
  agentId: AgentId;
  toolName: string;
  ok: boolean;
  summary: string;
  redactedResult: unknown;
  errorText: string | null;
  sourceReference: string | null;
  evidenceId: string | null;
  durationMs: number;
  toolVersion?: string | null;
  deviceContext?: Record<string, unknown> | null;
  evidenceRefs?: string[];
  clientSessionId?: string | null;
  resultIdempotencyKey?: string | null;
  submittedAt?: string | null;
  createdAt: string;
}

export const JOB_STATUSES = [
  'queued',
  'claimed',
  'running',
  'waiting_for_device',
  'waiting_for_approval',
  'retry_wait',
  'completed',
  'failed',
  'cancelled',
  'dead_letter',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobType = 'execute_run' | 'resume_run';

export interface AgentJobRecord {
  id: string;
  runId: string;
  ownerId: string;
  workspaceId: string | null;
  jobType: JobType;
  status: JobStatus;
  currentAgent: AgentId | null;
  currentStep: string | null;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  checkpointId: string | null;
  cancelRequested: boolean;
  idempotencyKey: string | null;
  lastError: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface RunPreferences {
  includeResearch: boolean;
  includeIndependentReview: boolean;
  runAvailableTests: boolean;
  signingProfileId?: string;
}

export interface CreateRunRequest {
  input: string;
  projectId: string | null;
  autonomyLevel: AutonomyLevel;
  agentMode: AgentMode;
  preferences?: Partial<RunPreferences>;
  budgetOverrides?: Partial<RunBudgetConfig>;
}

export interface RunRecord {
  id: string;
  ownerId: string;
  projectId: string | null;
  status: RunStatus;
  userRequest: string;
  autonomyLevel: AutonomyLevel;
  agentMode: AgentMode;
  modelName: string;
  preferences: RunPreferences;
  budget: RunBudgetConfig;
  timing: RunTimingSummary;
  finalSummary: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  lastCheckpointId: string | null;
}

export interface AgentEventRecord {
  id: string;
  runId: string;
  taskId: string | null;
  agentId: AgentId | null;
  eventType: string;
  schemaVersion?: number;
  safePayload: Record<string, unknown>;
  createdAt: string;
}

export interface CheckpointRecord {
  id: string;
  runId: string;
  checkpointNumber: number;
  state: Record<string, unknown>;
  createdAt: string;
}

export const TASK_MEMORY_CATEGORIES = [
  'project_fact',
  'constraint',
  'tool_result',
  'failed_approach',
  'open_question',
  'assumption',
  'plan_revision',
  'challenge',
  'resolution',
] as const;

export type TaskMemoryCategory = (typeof TASK_MEMORY_CATEGORIES)[number];
export type TaskMemoryStatus = 'active' | 'resolved' | 'superseded';

export interface TaskMemoryRecord {
  id: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  taskId: string | null;
  category: TaskMemoryCategory;
  title: string;
  content: string;
  evidenceIds: string[];
  sourceAgent: AgentId | null;
  status: TaskMemoryStatus;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ProviderHealthState = 'healthy' | 'degraded' | 'quota_paused' | 'unavailable';

export interface ProviderUsageRecord {
  id: string;
  ownerId: string;
  runId: string | null;
  taskId: string | null;
  agentId: AgentId;
  provider: string;
  model: string;
  credentialSource: 'role_key' | 'parent_role_key' | 'shared_fallback' | 'missing';
  ok: boolean;
  errorCode: string | null;
  httpStatus: number | null;
  retryCount: number;
  usedFallbackModel: boolean;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  quotaPaused: boolean;
  retryAfterSeconds: number | null;
  createdAt: string;
}

export interface AgentProviderUsageSummary {
  agentId: AgentId;
  requests: number;
  succeeded: number;
  failed: number;
  retries: number;
  quotaPauses: number;
  fallbackCalls: number;
  totalDurationMs: number;
  avgDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastErrorCode: string | null;
  lastModel: string | null;
}

export interface ProviderUsageSummary {
  totalRequests: number;
  totalSucceeded: number;
  totalFailed: number;
  totalRetries: number;
  totalQuotaPauses: number;
  totalFallbackCalls: number;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  byAgent: AgentProviderUsageSummary[];
}

export const AUDIT_ACTIONS = [
  'run_created',
  'agent_assigned',
  'tool_requested',
  'tool_completed',
  'tool_failed',
  'approval_requested',
  'approval_granted',
  'approval_rejected',
  'file_changed',
  'test_executed',
  'quota_paused',
  'run_resumed',
  'run_cancelled',
  'task_retried',
  'rollback_requested',
  'push_requested',
  'memory_saved',
  'memory_deleted',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditActorType = 'user' | 'agent' | 'system';
export type AuditOutcome = 'ok' | 'denied' | 'failed' | 'paused' | 'cancelled';

export interface AuditEventRecord {
  id: string;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  agentId: AgentId | null;
  actorType: AuditActorType;
  actorId: string;
  action: AuditAction;
  target: string | null;
  outcome: AuditOutcome;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CodeChangesetFileEntry {
  path: string;
  action: 'add' | 'modify' | 'delete';
  existedBefore: boolean;
  beforeRemoteSha: string | null;
  byteSizeBefore: number;
  byteSizeAfter: number;
  beforeContent?: string | null;
  appliedContent?: string | null;
}

export interface CodeChangesetValidationCheck {
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'not_run';
  durationMs: number;
  summary: string;
}

export interface CodeChangesetValidationSummary {
  overall: 'passed' | 'failed' | 'not_run';
  ranAt: string | null;
  checks: CodeChangesetValidationCheck[];
}

export interface CodeChangesetRecord {
  id: string;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  repoKey: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
  repository: string;
  baseBranch: string;
  taskBranch: string;
  baseCommitSha: string;
  status:
    | 'created'
    | 'editing'
    | 'validation'
    | 'review'
    | 'awaiting_approval'
    | 'ready_to_push'
    | 'pushed'
    | 'validation_failed'
    | 'review_rejected'
    | 'approval_denied'
    | 'conflict'
    | 'rolled_back';
  filesChanged: CodeChangesetFileEntry[];
  unifiedDiff: string;
  safetyReport: Record<string, unknown>;
  validationSummary: CodeChangesetValidationSummary;
  reviewerDecision:
    | 'pending'
    | 'approved'
    | 'approved_with_conditions'
    | 'changes_requested'
    | 'blocked_insufficient_evidence';
  reviewerNotes: string | null;
  approvalId: string | null;
  approvalStatus: 'none' | 'pending' | 'approved' | 'rejected';
  pushedCommitSha: string | null;
  pushedCommitUrl: string | null;
  rollbackAvailable: boolean;
  rolledBackAt: string | null;
  createdAt: string;
  updatedAt: string;
}

