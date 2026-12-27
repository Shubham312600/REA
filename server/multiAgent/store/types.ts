import type {
  AgentEventRecord,
  AgentMessage,
  ApprovalRecord,
  CheckpointRecord,
  EvidenceRecord,
  RunRecord,
  TaskRecord,
} from '../../../src/features/ai/multiAgent/types.ts';

export interface MultiAgentStoreInfo {
  mode: 'memory' | 'postgres';
  durable: boolean;
  note: string;
}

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

  // Approvals
  upsertApproval(approval: ApprovalRecord): Promise<ApprovalRecord>;
  getApproval(approvalId: string): Promise<ApprovalRecord | null>;
  listApprovals(runId: string): Promise<ApprovalRecord[]>;

  // Events
  appendEvent(event: AgentEventRecord): Promise<AgentEventRecord>;
  listEvents(runId: string, afterEventId?: string, limit?: number): Promise<AgentEventRecord[]>;

  // Checkpoints
  saveCheckpoint(checkpoint: CheckpointRecord): Promise<CheckpointRecord>;
  getLatestCheckpoint(runId: string): Promise<CheckpointRecord | null>;
  listCheckpoints(runId: string, limit?: number): Promise<CheckpointRecord[]>;

  // Retention
  pruneExpired(opts?: {
    maxRunsPerOwner?: number;
    maxAgeMs?: number;
    nowMs?: number;
  }): Promise<number>;
}
