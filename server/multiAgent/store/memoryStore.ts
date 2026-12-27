import { isTerminalRunStatus } from '../../../src/features/ai/multiAgent/stateMachine.ts';
import type {
  AgentEventRecord,
  AgentMessage,
  ApprovalRecord,
  CheckpointRecord,
  EvidenceRecord,
  RunRecord,
  TaskRecord,
} from '../../../src/features/ai/multiAgent/types.ts';
import { redactForPersistence } from './redact.ts';
import type { MultiAgentStore, MultiAgentStoreInfo } from './types.ts';

export interface InMemoryStoreOptions {
  maxRunsPerOwner?: number;
  maxEventsPerRun?: number;
  maxCheckpointsPerRun?: number;
}

/**
 * Bounded in-memory development/fallback store.
 * Clearly reports durable: false because process restarts clear memory.
 * Use the PostgreSQL migration (001_multi_agent.sql) for durable multi-hour resume.
 */
export class InMemoryMultiAgentStore implements MultiAgentStore {
  private readonly maxRunsPerOwner: number;
  private readonly maxEventsPerRun: number;
  private readonly maxCheckpointsPerRun: number;

  private readonly runs = new Map<string, RunRecord>();
  private readonly tasks = new Map<string, Map<string, TaskRecord>>();
  private readonly messages = new Map<string, AgentMessage[]>();
  private readonly evidence = new Map<string, EvidenceRecord[]>();
  private readonly approvals = new Map<string, ApprovalRecord>();
  private readonly approvalsByRun = new Map<string, Set<string>>();
  private readonly events = new Map<string, AgentEventRecord[]>();
  private readonly checkpoints = new Map<string, CheckpointRecord[]>();

  constructor(opts: InMemoryStoreOptions = {}) {
    this.maxRunsPerOwner = Math.max(5, opts.maxRunsPerOwner ?? 50);
    this.maxEventsPerRun = Math.max(50, opts.maxEventsPerRun ?? 1000);
    this.maxCheckpointsPerRun = Math.max(10, opts.maxCheckpointsPerRun ?? 200);
  }

  getInfo(): MultiAgentStoreInfo {
    return {
      mode: 'memory',
      durable: false,
      note: 'In-memory non-durable store. Runs do not survive server restarts; configure PostgreSQL (001_multi_agent.sql) for durable multi-hour resume.',
    };
  }

  async createRun(run: RunRecord): Promise<RunRecord> {
    const clean = redactForPersistence(run);
    this.runs.set(clean.id, clean);
    await this.pruneExpired({ maxRunsPerOwner: this.maxRunsPerOwner });
    return redactForPersistence(clean);
  }

  async getRun(runId: string, ownerId?: string): Promise<RunRecord | null> {
    const rec = this.runs.get(runId);
    if (!rec) return null;
    if (ownerId !== undefined && rec.ownerId !== ownerId) return null;
    return redactForPersistence(rec);
  }

  async listRuns(ownerId: string, limit = 50): Promise<RunRecord[]> {
    return Array.from(this.runs.values())
      .filter((r) => r.ownerId === ownerId)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, Math.max(1, Math.min(200, limit)))
      .map((r) => redactForPersistence(r));
  }

  async updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord | null> {
    const existing = this.runs.get(runId);
    if (!existing) return null;
    const cleanPatch = redactForPersistence(patch);
    const updated: RunRecord = {
      ...existing,
      ...cleanPatch,
      id: existing.id,
      ownerId: existing.ownerId,
      updatedAt: cleanPatch.updatedAt ?? new Date().toISOString(),
    };
    this.runs.set(runId, updated);
    return redactForPersistence(updated);
  }

  async deleteRun(runId: string, ownerId: string): Promise<boolean> {
    const existing = this.runs.get(runId);
    if (!existing || existing.ownerId !== ownerId) return false;
    this.runs.delete(runId);
    this.tasks.delete(runId);
    this.messages.delete(runId);
    this.evidence.delete(runId);
    this.events.delete(runId);
    this.checkpoints.delete(runId);
    const apprIds = this.approvalsByRun.get(runId);
    if (apprIds) {
      for (const id of apprIds) {
        this.approvals.delete(id);
      }
      this.approvalsByRun.delete(runId);
    }
    return true;
  }

  async listResumableRuns(): Promise<RunRecord[]> {
    return Array.from(this.runs.values())
      .filter((r) => !isTerminalRunStatus(r.status))
      .map((r) => redactForPersistence(r));
  }

  async upsertTasks(tasks: readonly TaskRecord[]): Promise<TaskRecord[]> {
    const results: TaskRecord[] = [];
    for (const raw of tasks) {
      const clean = redactForPersistence(raw);
      let runTasks = this.tasks.get(clean.runId);
      if (!runTasks) {
        runTasks = new Map();
        this.tasks.set(clean.runId, runTasks);
      }
      runTasks.set(clean.taskId, clean);
      results.push(redactForPersistence(clean));
    }
    return results;
  }

  async getTask(runId: string, taskId: string): Promise<TaskRecord | null> {
    const found = this.tasks.get(runId)?.get(taskId);
    return found ? redactForPersistence(found) : null;
  }

  async listTasks(runId: string): Promise<TaskRecord[]> {
    const runTasks = this.tasks.get(runId);
    if (!runTasks) return [];
    return Array.from(runTasks.values()).map((t) => redactForPersistence(t));
  }

  async updateTask(
    runId: string,
    taskId: string,
    patch: Partial<TaskRecord>,
  ): Promise<TaskRecord | null> {
    const runTasks = this.tasks.get(runId);
    const existing = runTasks?.get(taskId);
    if (!runTasks || !existing) return null;
    const cleanPatch = redactForPersistence(patch);
    const updated: TaskRecord = {
      ...existing,
      ...cleanPatch,
      runId: existing.runId,
      taskId: existing.taskId,
      updatedAt: cleanPatch.updatedAt ?? new Date().toISOString(),
    };
    runTasks.set(taskId, updated);
    return redactForPersistence(updated);
  }

  async appendMessage(message: AgentMessage): Promise<AgentMessage> {
    const clean = redactForPersistence(message);
    const list = this.messages.get(clean.runId) ?? [];
    list.push(clean);
    this.messages.set(clean.runId, list);
    return redactForPersistence(clean);
  }

  async listMessages(runId: string, limit = 200): Promise<AgentMessage[]> {
    const list = this.messages.get(runId) ?? [];
    return list
      .slice(-Math.max(1, Math.min(500, limit)))
      .map((m) => redactForPersistence(m));
  }

  async appendEvidence(evidence: EvidenceRecord): Promise<EvidenceRecord> {
    const clean = redactForPersistence(evidence);
    const list = this.evidence.get(clean.runId) ?? [];
    list.push(clean);
    this.evidence.set(clean.runId, list);
    return redactForPersistence(clean);
  }

  async listEvidence(runId: string, limit = 200): Promise<EvidenceRecord[]> {
    const list = this.evidence.get(runId) ?? [];
    return list
      .slice(-Math.max(1, Math.min(500, limit)))
      .map((e) => redactForPersistence(e));
  }

  async upsertApproval(approval: ApprovalRecord): Promise<ApprovalRecord> {
    const clean = redactForPersistence(approval);
    this.approvals.set(clean.id, clean);
    let set = this.approvalsByRun.get(clean.runId);
    if (!set) {
      set = new Set();
      this.approvalsByRun.set(clean.runId, set);
    }
    set.add(clean.id);
    return redactForPersistence(clean);
  }

  async getApproval(approvalId: string): Promise<ApprovalRecord | null> {
    const found = this.approvals.get(approvalId);
    return found ? redactForPersistence(found) : null;
  }

  async listApprovals(runId: string): Promise<ApprovalRecord[]> {
    const ids = this.approvalsByRun.get(runId);
    if (!ids) return [];
    const out: ApprovalRecord[] = [];
    for (const id of ids) {
      const rec = this.approvals.get(id);
      if (rec) out.push(redactForPersistence(rec));
    }
    return out;
  }

  async appendEvent(event: AgentEventRecord): Promise<AgentEventRecord> {
    const clean = redactForPersistence(event);
    const list = this.events.get(clean.runId) ?? [];
    list.push(clean);
    if (list.length > this.maxEventsPerRun) {
      list.splice(0, list.length - this.maxEventsPerRun);
    }
    this.events.set(clean.runId, list);
    return redactForPersistence(clean);
  }

  async listEvents(
    runId: string,
    afterEventId?: string,
    limit = 200,
  ): Promise<AgentEventRecord[]> {
    const list = this.events.get(runId) ?? [];
    let startIdx = 0;
    if (afterEventId) {
      const foundIdx = list.findIndex((e) => e.id === afterEventId);
      if (foundIdx >= 0) startIdx = foundIdx + 1;
    }
    return list
      .slice(startIdx, startIdx + Math.max(1, Math.min(500, limit)))
      .map((e) => redactForPersistence(e));
  }

  async saveCheckpoint(checkpoint: CheckpointRecord): Promise<CheckpointRecord> {
    const clean = redactForPersistence(checkpoint);
    const list = this.checkpoints.get(clean.runId) ?? [];
    list.push(clean);
    list.sort((a, b) => a.checkpointNumber - b.checkpointNumber);
    if (list.length > this.maxCheckpointsPerRun) {
      list.splice(0, list.length - this.maxCheckpointsPerRun);
    }
    this.checkpoints.set(clean.runId, list);
    return redactForPersistence(clean);
  }

  async getLatestCheckpoint(runId: string): Promise<CheckpointRecord | null> {
    const list = this.checkpoints.get(runId);
    if (!list || list.length === 0) return null;
    return redactForPersistence(list[list.length - 1]!);
  }

  async listCheckpoints(runId: string, limit = 50): Promise<CheckpointRecord[]> {
    const list = this.checkpoints.get(runId) ?? [];
    return list
      .slice(-Math.max(1, Math.min(200, limit)))
      .map((c) => redactForPersistence(c));
  }

  async pruneExpired(opts?: {
    maxRunsPerOwner?: number;
    maxAgeMs?: number;
    nowMs?: number;
  }): Promise<number> {
    let removed = 0;
    const nowMs = opts?.nowMs ?? Date.now();
    const maxAgeMs = opts?.maxAgeMs;

    if (typeof maxAgeMs === 'number' && maxAgeMs > 0) {
      for (const run of Array.from(this.runs.values())) {
        if (!isTerminalRunStatus(run.status)) continue;
        const updatedMs = Date.parse(run.updatedAt);
        if (Number.isFinite(updatedMs) && nowMs - updatedMs > maxAgeMs) {
          if (await this.deleteRun(run.id, run.ownerId)) removed += 1;
        }
      }
    }

    const cap = opts?.maxRunsPerOwner ?? this.maxRunsPerOwner;
    const byOwner = new Map<string, RunRecord[]>();
    for (const run of this.runs.values()) {
      const list = byOwner.get(run.ownerId) ?? [];
      list.push(run);
      byOwner.set(run.ownerId, list);
    }
    for (const [ownerId, list] of byOwner.entries()) {
      if (list.length <= cap) continue;
      // Prune oldest terminal runs first; preserve active/paused multi-hour runs
      const removable = list
        .filter((r) => isTerminalRunStatus(r.status))
        .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
      let excess = list.length - cap;
      for (const r of removable) {
        if (excess <= 0) break;
        if (await this.deleteRun(r.id, ownerId)) {
          removed += 1;
          excess -= 1;
        }
      }
    }

    return removed;
  }
}
