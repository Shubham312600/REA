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

export type AutonomyLevel = 0 | 1 | 2 | 3;

export const AUTONOMY_LEVEL_LABELS: Record<AutonomyLevel, string> = {
  0: 'Explain only',
  1: 'Read and analyze',
  2: 'Prepare proposed changes',
  3: 'Execute approved local workflow',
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
  'FINDING_CREATED',
  'EVIDENCE_ATTACHED',
  'RESEARCH_REQUEST',
  'RESEARCH_RESULT',
  'REVIEW_REQUEST',
  'REVIEW_RESULT',
  'TEST_REQUEST',
  'TEST_RESULT',
  'CHANGE_PROPOSED',
  'CHANGE_APPLIED',
  'CHANGE_REJECTED',
  'NEEDS_CLARIFICATION',
  'BLOCKED',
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
}

export interface LeadPlan {
  runId: string;
  goal: string;
  projectId: string | null;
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
  createdAt: string;
  decidedAt: string | null;
}

export interface RunPreferences {
  includeResearch: boolean;
  includeIndependentReview: boolean;
  runAvailableTests: boolean;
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
