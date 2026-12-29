import { timingSafeEqual } from 'node:crypto';
import { isTerminalRunStatus } from '../../../src/features/ai/multiAgent/stateMachine.ts';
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
import { redactForPersistence } from './redact.ts';
import type {
  CompleteToolRequestResult,
  DecideApprovalResult,
  MultiAgentStore,
  MultiAgentStoreInfo,
  RenewJobLeaseResult,
  ToolTransitionResult,
} from './types.ts';

const TERMINAL_JOB_STATUSES: ReadonlySet<JobStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
  'dead_letter',
]);

const WAIT_JOB_STATUSES: ReadonlySet<JobStatus> = new Set([
  'waiting_for_device',
  'waiting_for_approval',
]);

const ACTIVE_TOOL_REQUEST_STATUSES: ReadonlySet<ToolRequestStatus> = new Set([
  'queued',
  'delivered',
  'acknowledged',
  'running',
  'result_pending',
  'waiting_for_device',
  'waiting_for_permission',
]);

function safeHashEqual(expectedHex: string | null | undefined, providedHex: string | null | undefined): boolean {
  if (!expectedHex || !providedHex) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(providedHex.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isIsoExpired(expiresAt: string | null | undefined, nowIso: string): boolean {
  if (!expiresAt) return false;
  const expMs = Date.parse(expiresAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return false;
  return nowMs > expMs;
}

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
  private readonly toolRequests = new Map<string, ToolRequestRecord>();
  private readonly toolRequestsByRun = new Map<string, Set<string>>();
  private readonly toolReceiptsByRequest = new Map<string, ToolReceiptRecord>();
  private readonly toolReceiptsByRun = new Map<string, Set<string>>();
  private readonly jobs = new Map<string, AgentJobRecord>();
  private readonly jobsByRun = new Map<string, Set<string>>();
  private readonly taskMemory = new Map<string, TaskMemoryRecord>();
  private readonly providerUsage: ProviderUsageRecord[] = [];
  private readonly auditEvents: AuditEventRecord[] = [];
  private readonly codeChangesets = new Map<string, CodeChangesetRecord>();
  private readonly events = new Map<string, AgentEventRecord[]>();
  private readonly checkpoints = new Map<string, CheckpointRecord[]>();
  private readonly roleProfiles = new Map<string, SpecialistRoleProfile>();
  private readonly workers = new Map<string, AgentWorkerRecord>();
  private readonly workerAssignments = new Map<string, WorkerAssignmentRecord>();
  private readonly workforceEvents: WorkforceEventRecord[] = [];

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
    const reqIds = this.toolRequestsByRun.get(runId);
    if (reqIds) {
      for (const id of reqIds) {
        this.toolRequests.delete(id);
        this.toolReceiptsByRequest.delete(id);
      }
      this.toolRequestsByRun.delete(runId);
    }
    this.toolReceiptsByRun.delete(runId);
    const jobIds = this.jobsByRun.get(runId);
    if (jobIds) {
      for (const id of jobIds) {
        this.jobs.delete(id);
      }
      this.jobsByRun.delete(runId);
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

  async decideApprovalAtomic(input: {
    approvalId: string;
    runId: string;
    status: 'APPROVED' | 'REJECTED';
    approvedByUser: string;
    nowIso: string;
    expiresAt?: string | null;
  }): Promise<DecideApprovalResult> {
    const rec = this.approvals.get(input.approvalId);
    if (!rec) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        reason: `Approval "${input.approvalId}" not found.`,
      };
    }
    if (rec.runId !== input.runId) {
      return {
        ok: false,
        code: 'RUN_MISMATCH',
        reason: `Approval "${input.approvalId}" does not belong to run "${input.runId}".`,
      };
    }
    if (rec.status !== 'PENDING') {
      return {
        ok: false,
        code: 'ALREADY_DECIDED',
        reason: `Approval "${input.approvalId}" is already ${rec.status}.`,
      };
    }
    if (isIsoExpired(rec.expiresAt, input.nowIso)) {
      const expired: ApprovalRecord = {
        ...rec,
        status: 'EXPIRED',
        decidedAt: rec.decidedAt ?? input.nowIso,
      };
      this.approvals.set(expired.id, expired);
      return {
        ok: false,
        code: 'EXPIRED',
        reason: `Approval "${input.approvalId}" has expired.`,
      };
    }
    const updated: ApprovalRecord = {
      ...rec,
      status: input.status,
      approvedByUser: input.approvedByUser.trim(),
      decidedAt: input.nowIso,
      expiresAt: input.status === 'APPROVED' ? (input.expiresAt ?? rec.expiresAt ?? null) : rec.expiresAt ?? null,
    };
    this.approvals.set(updated.id, updated);
    return { ok: true, approval: redactForPersistence(updated) };
  }

  async findValidApproval(query: {
    runId: string;
    taskId: string | null;
    toolName: string;
    argumentsDigest: string;
    workspaceId?: string | null;
    nowIso: string;
  }): Promise<ApprovalRecord | null> {
    const ids = this.approvalsByRun.get(query.runId);
    if (!ids) return null;
    for (const id of ids) {
      const rec = this.approvals.get(id);
      if (!rec) continue;
      if (rec.status !== 'APPROVED' || rec.consumedAt) continue;
      if (isIsoExpired(rec.expiresAt, query.nowIso)) {
        this.approvals.set(rec.id, { ...rec, status: 'EXPIRED' });
        continue;
      }
      if (
        query.workspaceId !== undefined &&
        (rec.workspaceId ?? null) !== (query.workspaceId ?? null)
      ) {
        continue;
      }
      if (
        rec.taskId === query.taskId &&
        rec.toolName === query.toolName &&
        rec.argumentsDigest === query.argumentsDigest
      ) {
        return redactForPersistence(rec);
      }
    }
    return null;
  }

  async consumeApprovalAtomic(input: {
    approvalId: string;
    nowIso: string;
  }): Promise<ApprovalRecord | null> {
    const rec = this.approvals.get(input.approvalId);
    if (!rec) return null;
    if (rec.status !== 'APPROVED' || rec.consumedAt) return null;
    if (isIsoExpired(rec.expiresAt, input.nowIso)) {
      this.approvals.set(rec.id, { ...rec, status: 'EXPIRED' });
      return null;
    }
    const updated: ApprovalRecord = { ...rec, consumedAt: input.nowIso };
    this.approvals.set(updated.id, updated);
    return redactForPersistence(updated);
  }

  async expireStaleApprovals(nowIso: string): Promise<number> {
    let count = 0;
    for (const [id, rec] of this.approvals.entries()) {
      if (
        (rec.status === 'PENDING' || (rec.status === 'APPROVED' && !rec.consumedAt)) &&
        isIsoExpired(rec.expiresAt, nowIso)
      ) {
        this.approvals.set(id, {
          ...rec,
          status: 'EXPIRED',
          decidedAt: rec.decidedAt ?? nowIso,
        });
        count += 1;
      }
    }
    return count;
  }

  async createToolRequest(request: ToolRequestRecord): Promise<ToolRequestRecord> {
    const clean = redactForPersistence(request);
    if (clean.idempotencyKey) {
      for (const existing of this.toolRequests.values()) {
        if (existing.idempotencyKey === clean.idempotencyKey) {
          return redactForPersistence(existing);
        }
      }
    }
    this.toolRequests.set(clean.id, clean);
    let set = this.toolRequestsByRun.get(clean.runId);
    if (!set) {
      set = new Set();
      this.toolRequestsByRun.set(clean.runId, set);
    }
    set.add(clean.id);
    return redactForPersistence(clean);
  }

  async getToolRequest(requestId: string): Promise<ToolRequestRecord | null> {
    const found = this.toolRequests.get(requestId);
    return found ? redactForPersistence(found) : null;
  }

  async listToolRequests(runId: string): Promise<ToolRequestRecord[]> {
    const ids = this.toolRequestsByRun.get(runId);
    if (!ids) return [];
    const out: ToolRequestRecord[] = [];
    for (const id of ids) {
      const rec = this.toolRequests.get(id);
      if (rec) out.push(redactForPersistence(rec));
    }
    return out.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async listPendingToolRequests(
    runId: string,
    ownerId: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<ToolRequestRecord[]> {
    const ids = this.toolRequestsByRun.get(runId);
    if (!ids) return [];
    const out: ToolRequestRecord[] = [];
    for (const id of ids) {
      const rec = this.toolRequests.get(id);
      if (!rec || rec.ownerId !== ownerId) continue;
      if (!ACTIVE_TOOL_REQUEST_STATUSES.has(rec.status)) continue;
      if (isIsoExpired(rec.expiresAt, nowIso)) continue;
      out.push(redactForPersistence(rec));
    }
    return out.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async updateToolRequestStatus(
    requestId: string,
    status: ToolRequestStatus,
    nowIso: string,
  ): Promise<ToolRequestRecord | null> {
    const existing = this.toolRequests.get(requestId);
    if (!existing) return null;
    const updated: ToolRequestRecord = {
      ...existing,
      status,
      updatedAt: nowIso,
      completedAt:
        status === 'completed' || status === 'failed' || status === 'expired' || status === 'cancelled'
          ? (existing.completedAt ?? nowIso)
          : existing.completedAt,
    };
    this.toolRequests.set(requestId, updated);
    return redactForPersistence(updated);
  }

  async bindToolRequestDelivery(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    sessionId?: string | null;
    nowIso: string;
  }): Promise<ToolRequestRecord | null> {
    const req = this.toolRequests.get(input.requestId);
    if (!req) return null;
    if (req.ownerId !== input.ownerId || req.runId !== input.runId) return null;
    if (!ACTIVE_TOOL_REQUEST_STATUSES.has(req.status)) return null;
    if (isIsoExpired(req.expiresAt, input.nowIso)) {
      this.toolRequests.set(req.id, {
        ...req,
        status: 'expired',
        updatedAt: input.nowIso,
        completedAt: input.nowIso,
      });
      return null;
    }
    const updated: ToolRequestRecord = {
      ...req,
      status: req.status === 'queued' || req.status === 'waiting_for_device' ? 'delivered' : req.status,
      nonceHash: input.nonceHash,
      targetSessionId: input.sessionId ?? req.targetSessionId ?? null,
      deliveredAt: req.deliveredAt ?? input.nowIso,
      lastHeartbeatAt: input.nowIso,
      updatedAt: input.nowIso,
    };
    this.toolRequests.set(req.id, updated);
    return redactForPersistence(updated);
  }

  async acknowledgeToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash: string;
    sessionId?: string | null;
    workspaceId?: string | null;
    nowIso: string;
  }): Promise<ToolTransitionResult> {
    const req = this.toolRequests.get(input.requestId);
    if (!req) {
      return { ok: false, code: 'NOT_FOUND', reason: `Tool request "${input.requestId}" not found.` };
    }
    if (req.ownerId !== input.ownerId || req.runId !== input.runId) {
      return {
        ok: false,
        code: 'REQUEST_SCOPE_MISMATCH',
        reason: 'Tool acknowledgement does not match request owner/run.',
      };
    }
    if (isIsoExpired(req.expiresAt, input.nowIso)) {
      this.toolRequests.set(req.id, {
        ...req,
        status: 'expired',
        updatedAt: input.nowIso,
        completedAt: input.nowIso,
      });
      return { ok: false, code: 'REQUEST_EXPIRED', reason: `Tool request "${input.requestId}" expired.` };
    }
    if (!ACTIVE_TOOL_REQUEST_STATUSES.has(req.status)) {
      return {
        ok: false,
        code: 'INVALID_STATE',
        reason: `Tool request "${input.requestId}" is already ${req.status}.`,
      };
    }
    if (req.nonceHash && !safeHashEqual(req.nonceHash, input.nonceHash)) {
      return { ok: false, code: 'INVALID_NONCE', reason: 'Tool acknowledgement nonce verification failed.' };
    }
    if (req.targetSessionId && input.sessionId && req.targetSessionId !== input.sessionId) {
      return {
        ok: false,
        code: 'SESSION_MISMATCH',
        reason: 'Tool request is bound to a newer device session.',
      };
    }
    if (req.workspaceId && input.workspaceId !== undefined && input.workspaceId !== req.workspaceId) {
      return {
        ok: false,
        code: 'WORKSPACE_MISMATCH',
        reason: 'Active workspace does not match the tool request workspace.',
      };
    }
    if (
      req.status === 'acknowledged' ||
      req.status === 'running' ||
      req.status === 'result_pending'
    ) {
      return { ok: true, request: redactForPersistence(req), deduplicated: true };
    }
    const updated: ToolRequestRecord = {
      ...req,
      status: 'acknowledged',
      targetSessionId: input.sessionId ?? req.targetSessionId ?? null,
      attemptCount: req.attemptCount + 1,
      acknowledgedAt: req.acknowledgedAt ?? input.nowIso,
      lastHeartbeatAt: input.nowIso,
      updatedAt: input.nowIso,
    };
    this.toolRequests.set(req.id, updated);
    return { ok: true, request: redactForPersistence(updated), deduplicated: false };
  }

  async updateToolRequestProgressAtomic(input: {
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
  }): Promise<ToolTransitionResult> {
    const req = this.toolRequests.get(input.requestId);
    if (!req) {
      return { ok: false, code: 'NOT_FOUND', reason: `Tool request "${input.requestId}" not found.` };
    }
    if (req.ownerId !== input.ownerId || req.runId !== input.runId) {
      return {
        ok: false,
        code: 'REQUEST_SCOPE_MISMATCH',
        reason: 'Tool progress update does not match request owner/run.',
      };
    }
    if (isIsoExpired(req.expiresAt, input.nowIso)) {
      this.toolRequests.set(req.id, {
        ...req,
        status: 'expired',
        updatedAt: input.nowIso,
        completedAt: input.nowIso,
      });
      return { ok: false, code: 'REQUEST_EXPIRED', reason: `Tool request "${input.requestId}" expired.` };
    }
    if (!ACTIVE_TOOL_REQUEST_STATUSES.has(req.status)) {
      return {
        ok: false,
        code: 'INVALID_STATE',
        reason: `Tool request "${input.requestId}" is already ${req.status}.`,
      };
    }
    if (req.nonceHash && !safeHashEqual(req.nonceHash, input.nonceHash)) {
      return { ok: false, code: 'INVALID_NONCE', reason: 'Tool progress nonce verification failed.' };
    }
    if (req.targetSessionId && input.sessionId && req.targetSessionId !== input.sessionId) {
      return {
        ok: false,
        code: 'SESSION_MISMATCH',
        reason: 'Tool request is bound to a newer device session.',
      };
    }
    const clampedPct =
      typeof input.progressPercent === 'number' && Number.isFinite(input.progressPercent)
        ? Math.max(0, Math.min(100, Math.round(input.progressPercent)))
        : (req.progressPercent ?? null);
    const safeMsg =
      typeof input.progressMessage === 'string'
        ? String(redactForPersistence(input.progressMessage)).slice(0, 300)
        : (req.progressMessage ?? null);
    const deduplicated = req.status === input.status && req.progressPercent === clampedPct;
    const updated: ToolRequestRecord = {
      ...req,
      status: input.status,
      progressPercent: clampedPct,
      progressMessage: safeMsg,
      startedAt: input.status === 'running' ? (req.startedAt ?? input.nowIso) : req.startedAt ?? null,
      lastHeartbeatAt: input.nowIso,
      updatedAt: input.nowIso,
    };
    this.toolRequests.set(req.id, updated);
    return { ok: true, request: redactForPersistence(updated), deduplicated };
  }

  async cancelToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nowIso: string;
  }): Promise<ToolRequestRecord | null> {
    const req = this.toolRequests.get(input.requestId);
    if (!req || req.ownerId !== input.ownerId || req.runId !== input.runId) return null;
    if (!ACTIVE_TOOL_REQUEST_STATUSES.has(req.status)) return null;
    const updated: ToolRequestRecord = {
      ...req,
      status: 'cancelled',
      updatedAt: input.nowIso,
      completedAt: input.nowIso,
    };
    this.toolRequests.set(req.id, updated);
    return redactForPersistence(updated);
  }

  async completeToolRequestAtomic(input: {
    requestId: string;
    ownerId: string;
    runId: string;
    nonceHash?: string | null;
    sessionId?: string | null;
    resultIdempotencyKey?: string | null;
    receipt: ToolReceiptRecord;
    nowIso: string;
  }): Promise<CompleteToolRequestResult> {
    const req = this.toolRequests.get(input.requestId);
    if (!req) {
      return {
        ok: false,
        code: 'UNKNOWN_OR_COMPLETED_REQUEST',
        reason: `Tool request "${input.requestId}" not found or already completed.`,
      };
    }
    if (req.ownerId !== input.ownerId || req.runId !== input.runId) {
      return {
        ok: false,
        code: 'REQUEST_SCOPE_MISMATCH',
        reason: 'Tool result does not match request owner/run.',
      };
    }
    if (input.nonceHash !== undefined && req.nonceHash) {
      if (!safeHashEqual(req.nonceHash, input.nonceHash)) {
        return {
          ok: false,
          code: 'INVALID_NONCE',
          reason: 'Client tool result nonce verification failed.',
        };
      }
    }
    if (req.targetSessionId && input.sessionId && req.targetSessionId !== input.sessionId) {
      return {
        ok: false,
        code: 'SESSION_MISMATCH',
        reason: 'Tool result came from a stale device session.',
      };
    }
    const existingReceipt = this.toolReceiptsByRequest.get(req.id);
    if (!ACTIVE_TOOL_REQUEST_STATUSES.has(req.status) || existingReceipt) {
      if (
        existingReceipt &&
        input.resultIdempotencyKey &&
        existingReceipt.resultIdempotencyKey &&
        existingReceipt.resultIdempotencyKey === input.resultIdempotencyKey
      ) {
        return {
          ok: true,
          request: redactForPersistence(req),
          receipt: redactForPersistence(existingReceipt),
          deduplicated: true,
        };
      }
      return {
        ok: false,
        code: 'UNKNOWN_OR_COMPLETED_REQUEST',
        reason: `Tool request "${input.requestId}" is already ${req.status}.`,
      };
    }
    if (isIsoExpired(req.expiresAt, input.nowIso)) {
      this.toolRequests.set(req.id, {
        ...req,
        status: 'expired',
        updatedAt: input.nowIso,
        completedAt: input.nowIso,
      });
      return {
        ok: false,
        code: 'REQUEST_EXPIRED',
        reason: `Tool request "${input.requestId}" expired.`,
      };
    }

    const nextStatus: ToolRequestStatus = input.receipt.ok ? 'completed' : 'failed';
    const updatedReq: ToolRequestRecord = {
      ...req,
      status: nextStatus,
      attemptCount: req.attemptCount + 1,
      lastHeartbeatAt: input.nowIso,
      progressPercent: input.receipt.ok ? 100 : (req.progressPercent ?? null),
      updatedAt: input.nowIso,
      completedAt: input.nowIso,
    };
    const cleanReceipt = redactForPersistence({
      ...input.receipt,
      requestId: req.id,
      runId: req.runId,
      ownerId: req.ownerId,
      agentId: req.agentId,
      toolName: req.toolName,
      taskId: req.taskId,
      resultIdempotencyKey: input.resultIdempotencyKey ?? input.receipt.resultIdempotencyKey ?? null,
    });
    this.toolRequests.set(req.id, updatedReq);
    this.toolReceiptsByRequest.set(req.id, cleanReceipt);
    let rSet = this.toolReceiptsByRun.get(req.runId);
    if (!rSet) {
      rSet = new Set();
      this.toolReceiptsByRun.set(req.runId, rSet);
    }
    rSet.add(req.id);
    return {
      ok: true,
      request: redactForPersistence(updatedReq),
      receipt: redactForPersistence(cleanReceipt),
      deduplicated: false,
    };
  }

  async attachEvidenceToToolReceipt(requestId: string, evidenceId: string): Promise<void> {
    const existing = this.toolReceiptsByRequest.get(requestId);
    if (!existing) return;
    this.toolReceiptsByRequest.set(requestId, { ...existing, evidenceId });
  }

  async getToolReceipt(requestId: string): Promise<ToolReceiptRecord | null> {
    const rec = this.toolReceiptsByRequest.get(requestId);
    return rec ? redactForPersistence(rec) : null;
  }

  async listToolReceipts(runId: string): Promise<ToolReceiptRecord[]> {
    const ids = this.toolReceiptsByRun.get(runId);
    if (!ids) return [];
    const out: ToolReceiptRecord[] = [];
    for (const id of ids) {
      const rec = this.toolReceiptsByRequest.get(id);
      if (rec) out.push(redactForPersistence(rec));
    }
    return out.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async countToolRequests(runId: string, taskId?: string): Promise<number> {
    const ids = this.toolRequestsByRun.get(runId);
    if (!ids) return 0;
    if (taskId === undefined) return ids.size;
    let count = 0;
    for (const id of ids) {
      const rec = this.toolRequests.get(id);
      if (rec && rec.taskId === taskId) count += 1;
    }
    return count;
  }

  async cancelToolRequestsForRun(runId: string, nowIso: string): Promise<number> {
    const ids = this.toolRequestsByRun.get(runId);
    if (!ids) return 0;
    let count = 0;
    for (const id of ids) {
      const rec = this.toolRequests.get(id);
      if (rec && ACTIVE_TOOL_REQUEST_STATUSES.has(rec.status)) {
        this.toolRequests.set(id, {
          ...rec,
          status: 'cancelled',
          updatedAt: nowIso,
          completedAt: nowIso,
        });
        count += 1;
      }
    }
    return count;
  }

  async expireStaleToolRequests(nowIso: string): Promise<number> {
    let count = 0;
    for (const [id, rec] of this.toolRequests.entries()) {
      if (ACTIVE_TOOL_REQUEST_STATUSES.has(rec.status) && isIsoExpired(rec.expiresAt, nowIso)) {
        this.toolRequests.set(id, {
          ...rec,
          status: 'expired',
          updatedAt: nowIso,
          completedAt: nowIso,
        });
        count += 1;
      }
    }
    return count;
  }

  async enqueueJob(job: AgentJobRecord): Promise<AgentJobRecord> {
    const clean = redactForPersistence(job);
    if (clean.idempotencyKey) {
      for (const existing of this.jobs.values()) {
        if (existing.idempotencyKey === clean.idempotencyKey) {
          return redactForPersistence(existing);
        }
      }
    }
    this.jobs.set(clean.id, clean);
    let set = this.jobsByRun.get(clean.runId);
    if (!set) {
      set = new Set();
      this.jobsByRun.set(clean.runId, set);
    }
    set.add(clean.id);
    return redactForPersistence(clean);
  }

  async getJob(jobId: string): Promise<AgentJobRecord | null> {
    const found = this.jobs.get(jobId);
    return found ? redactForPersistence(found) : null;
  }

  async getLatestJobForRun(runId: string): Promise<AgentJobRecord | null> {
    const list = await this.listJobsForRun(runId, 1);
    return list[0] ?? null;
  }

  async listJobsForRun(runId: string, limit = 20): Promise<AgentJobRecord[]> {
    const ids = this.jobsByRun.get(runId);
    if (!ids) return [];
    const out: AgentJobRecord[] = [];
    for (const id of ids) {
      const rec = this.jobs.get(id);
      if (rec) out.push(redactForPersistence(rec));
    }
    return out
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, Math.max(1, Math.min(100, limit)));
  }

  async claimNextJobAtomic(input: {
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
  }): Promise<AgentJobRecord | null> {
    const nowMs = Date.parse(input.nowIso);
    const leaseExpiresAt = new Date(
      (Number.isFinite(nowMs) ? nowMs : Date.now()) + Math.max(5_000, input.leaseDurationMs),
    ).toISOString();

    const candidates = Array.from(this.jobs.values())
      .filter((job) => {
        if (job.cancelRequested) return false;
        if (job.status === 'queued' || job.status === 'retry_wait') {
          const nextMs = Date.parse(job.nextAttemptAt);
          return !Number.isFinite(nextMs) || nextMs <= nowMs;
        }
        if (job.status === 'claimed' || job.status === 'running') {
          if (!job.leaseExpiresAt) return false;
          const expMs = Date.parse(job.leaseExpiresAt);
          return Number.isFinite(expMs) && expMs <= nowMs;
        }
        return false;
      })
      .sort((a, b) => Date.parse(a.nextAttemptAt) - Date.parse(b.nextAttemptAt));

    for (const candidate of candidates) {
      if (candidate.attemptCount >= candidate.maxAttempts && (candidate.status === 'claimed' || candidate.status === 'running')) {
        this.jobs.set(candidate.id, {
          ...candidate,
          status: 'dead_letter',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: candidate.lastError ?? 'Max worker attempts exceeded after lease expiry.',
          updatedAt: input.nowIso,
          completedAt: input.nowIso,
        });
        continue;
      }
      const claimed: AgentJobRecord = {
        ...candidate,
        status: 'claimed',
        attemptCount: candidate.attemptCount + 1,
        leaseOwner: input.workerId,
        leaseExpiresAt,
        heartbeatAt: input.nowIso,
        updatedAt: input.nowIso,
      };
      this.jobs.set(claimed.id, claimed);
      return redactForPersistence(claimed);
    }
    return null;
  }

  async renewJobLeaseAtomic(input: {
    jobId: string;
    workerId: string;
    leaseDurationMs: number;
    nowIso: string;
    status?: Extract<JobStatus, 'claimed' | 'running'>;
    currentAgent?: AgentId | null;
    currentStep?: string | null;
    checkpointId?: string | null;
  }): Promise<RenewJobLeaseResult> {
    const rec = this.jobs.get(input.jobId);
    if (!rec || rec.leaseOwner !== input.workerId || TERMINAL_JOB_STATUSES.has(rec.status)) {
      return {
        ok: false,
        lostLease: true,
        cancelRequested: Boolean(rec?.cancelRequested),
      };
    }
    if (rec.cancelRequested) {
      return { ok: false, lostLease: false, cancelRequested: true };
    }
    const nowMs = Date.parse(input.nowIso);
    const leaseExpiresAt = new Date(
      (Number.isFinite(nowMs) ? nowMs : Date.now()) + Math.max(5_000, input.leaseDurationMs),
    ).toISOString();
    const updated: AgentJobRecord = {
      ...rec,
      status: input.status ?? rec.status,
      leaseExpiresAt,
      heartbeatAt: input.nowIso,
      currentAgent: input.currentAgent !== undefined ? input.currentAgent : rec.currentAgent,
      currentStep: input.currentStep !== undefined ? input.currentStep : rec.currentStep,
      checkpointId: input.checkpointId !== undefined ? input.checkpointId : rec.checkpointId,
      updatedAt: input.nowIso,
    };
    this.jobs.set(updated.id, updated);
    return { ok: true, job: redactForPersistence(updated) };
  }

  async releaseJobForWait(input: {
    jobId: string;
    workerId: string;
    status: Extract<JobStatus, 'queued' | 'waiting_for_device' | 'waiting_for_approval' | 'retry_wait'>;
    nowIso: string;
    nextAttemptAt?: string;
    lastError?: string | null;
    checkpointId?: string | null;
  }): Promise<AgentJobRecord | null> {
    const rec = this.jobs.get(input.jobId);
    if (!rec || rec.leaseOwner !== input.workerId || TERMINAL_JOB_STATUSES.has(rec.status)) {
      return null;
    }
    const updated: AgentJobRecord = {
      ...rec,
      status: rec.cancelRequested ? 'cancelled' : input.status,
      leaseOwner: null,
      leaseExpiresAt: null,
      nextAttemptAt: input.nextAttemptAt ?? input.nowIso,
      lastError:
        input.lastError !== undefined
          ? (input.lastError ? String(redactForPersistence(input.lastError)).slice(0, 420) : null)
          : rec.lastError,
      checkpointId: input.checkpointId !== undefined ? input.checkpointId : rec.checkpointId,
      updatedAt: input.nowIso,
      completedAt: rec.cancelRequested ? input.nowIso : rec.completedAt,
    };
    this.jobs.set(updated.id, updated);
    return redactForPersistence(updated);
  }

  async completeJobAtomic(input: {
    jobId: string;
    workerId: string;
    status: Extract<JobStatus, 'completed' | 'failed' | 'cancelled' | 'dead_letter'>;
    nowIso: string;
    lastError?: string | null;
    result?: Record<string, unknown> | null;
    checkpointId?: string | null;
  }): Promise<AgentJobRecord | null> {
    const rec = this.jobs.get(input.jobId);
    if (!rec || rec.leaseOwner !== input.workerId || TERMINAL_JOB_STATUSES.has(rec.status)) {
      return null;
    }
    const updated: AgentJobRecord = {
      ...rec,
      status: input.status,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError:
        input.lastError !== undefined
          ? (input.lastError ? String(redactForPersistence(input.lastError)).slice(0, 420) : null)
          : rec.lastError,
      result: input.result !== undefined ? redactForPersistence(input.result) : rec.result,
      checkpointId: input.checkpointId !== undefined ? input.checkpointId : rec.checkpointId,
      updatedAt: input.nowIso,
      completedAt: input.nowIso,
    };
    this.jobs.set(updated.id, updated);
    return redactForPersistence(updated);
  }

  async requestJobCancel(runId: string, nowIso: string): Promise<number> {
    const ids = this.jobsByRun.get(runId);
    if (!ids) return 0;
    let updatedCount = 0;
    for (const id of ids) {
      const rec = this.jobs.get(id);
      if (!rec || TERMINAL_JOB_STATUSES.has(rec.status)) continue;
      if (rec.status === 'queued' || rec.status === 'retry_wait' || WAIT_JOB_STATUSES.has(rec.status)) {
        this.jobs.set(id, {
          ...rec,
          cancelRequested: true,
          status: 'cancelled',
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowIso,
          completedAt: nowIso,
        });
      } else {
        this.jobs.set(id, {
          ...rec,
          cancelRequested: true,
          updatedAt: nowIso,
        });
      }
      updatedCount += 1;
    }
    return updatedCount;
  }

  async recoverExpiredJobs(nowIso: string): Promise<{ requeued: number; deadLettered: number }> {
    const nowMs = Date.parse(nowIso);
    let requeued = 0;
    let deadLettered = 0;
    for (const [id, rec] of this.jobs.entries()) {
      if (rec.status !== 'claimed' && rec.status !== 'running') continue;
      if (!rec.leaseExpiresAt) continue;
      const expMs = Date.parse(rec.leaseExpiresAt);
      if (!Number.isFinite(expMs) || expMs > nowMs) continue;
      if (rec.cancelRequested) {
        this.jobs.set(id, {
          ...rec,
          status: 'cancelled',
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: nowIso,
          completedAt: nowIso,
        });
      } else if (rec.attemptCount >= rec.maxAttempts) {
        this.jobs.set(id, {
          ...rec,
          status: 'dead_letter',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: rec.lastError ?? 'Worker lease expired after max attempts.',
          updatedAt: nowIso,
          completedAt: nowIso,
        });
        deadLettered += 1;
      } else {
        this.jobs.set(id, {
          ...rec,
          status: 'queued',
          leaseOwner: null,
          leaseExpiresAt: null,
          nextAttemptAt: nowIso,
          updatedAt: nowIso,
        });
        requeued += 1;
      }
    }
    return { requeued, deadLettered };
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

  async upsertTaskMemory(record: TaskMemoryRecord): Promise<TaskMemoryRecord> {
    const clean = redactForPersistence(record);
    this.taskMemory.set(clean.id, {
      ...clean,
      title: String(clean.title).slice(0, 240),
      content: String(clean.content).slice(0, 4000),
      evidenceIds: Array.isArray(clean.evidenceIds) ? [...clean.evidenceIds].slice(0, 50) : [],
    });
    return redactForPersistence(this.taskMemory.get(clean.id)!);
  }

  async listTaskMemory(query: {
    ownerId: string;
    projectId: string;
    category?: TaskMemoryCategory;
    runId?: string;
    limit?: number;
    nowIso?: string;
  }): Promise<TaskMemoryRecord[]> {
    const nowIso = query.nowIso ?? new Date().toISOString();
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    const out: TaskMemoryRecord[] = [];
    for (const rec of this.taskMemory.values()) {
      if (rec.ownerId !== query.ownerId || rec.projectId !== query.projectId) continue;
      if (query.category && rec.category !== query.category) continue;
      if (query.runId && rec.runId !== query.runId) continue;
      if (isIsoExpired(rec.expiresAt, nowIso)) continue;
      out.push(redactForPersistence(rec));
    }
    return out
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, limit);
  }

  async deleteTaskMemory(input: {
    id: string;
    ownerId: string;
    projectId: string;
  }): Promise<boolean> {
    const existing = this.taskMemory.get(input.id);
    if (!existing) return false;
    if (existing.ownerId !== input.ownerId || existing.projectId !== input.projectId) return false;
    return this.taskMemory.delete(input.id);
  }

  async pruneExpiredTaskMemory(nowIso: string): Promise<number> {
    let removed = 0;
    for (const [id, rec] of this.taskMemory.entries()) {
      if (isIsoExpired(rec.expiresAt, nowIso)) {
        this.taskMemory.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  async recordProviderUsage(record: ProviderUsageRecord): Promise<ProviderUsageRecord> {
    const clean = redactForPersistence({ ...record });
    this.providerUsage.push(clean);
    if (this.providerUsage.length > 5000) {
      this.providerUsage.splice(0, this.providerUsage.length - 5000);
    }
    return redactForPersistence(clean);
  }

  async listProviderUsage(query: {
    ownerId: string;
    runId?: string;
    agentId?: AgentId;
    limit?: number;
  }): Promise<ProviderUsageRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
    return this.providerUsage
      .filter((r) => {
        if (r.ownerId !== query.ownerId) return false;
        if (query.runId && r.runId !== query.runId) return false;
        if (query.agentId && r.agentId !== query.agentId) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((r) => redactForPersistence(r));
  }

  async summarizeProviderUsage(query: {
    ownerId: string;
    runId?: string;
  }): Promise<ProviderUsageSummary> {
    const filtered = this.providerUsage.filter(
      (r) => r.ownerId === query.ownerId && (!query.runId || r.runId === query.runId),
    );
    const byAgentMap = new Map<
      AgentId,
      {
        agentId: AgentId;
        requests: number;
        succeeded: number;
        failed: number;
        retries: number;
        quotaPauses: number;
        fallbackCalls: number;
        totalDurationMs: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        lastErrorCode: string | null;
        lastModel: string | null;
      }
    >();
    let totalSucceeded = 0;
    let totalFailed = 0;
    let totalRetries = 0;
    let totalQuotaPauses = 0;
    let totalFallbackCalls = 0;
    let totalDurationMs = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;

    for (const r of filtered) {
      let cur = byAgentMap.get(r.agentId);
      if (!cur) {
        cur = {
          agentId: r.agentId,
          requests: 0,
          succeeded: 0,
          failed: 0,
          retries: 0,
          quotaPauses: 0,
          fallbackCalls: 0,
          totalDurationMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          lastErrorCode: null,
          lastModel: null,
        };
        byAgentMap.set(r.agentId, cur);
      }
      cur.requests += 1;
      cur.lastModel = r.model;
      cur.retries += r.retryCount;
      cur.totalDurationMs += r.durationMs;
      cur.inputTokens += r.inputTokens ?? 0;
      cur.outputTokens += r.outputTokens ?? 0;
      cur.totalTokens += r.totalTokens ?? 0;
      if (r.ok) {
        cur.succeeded += 1;
        totalSucceeded += 1;
      } else {
        cur.failed += 1;
        totalFailed += 1;
        cur.lastErrorCode = r.errorCode;
      }
      if (r.quotaPaused) {
        cur.quotaPauses += 1;
        totalQuotaPauses += 1;
      }
      if (r.usedFallbackModel) {
        cur.fallbackCalls += 1;
        totalFallbackCalls += 1;
      }
      totalRetries += r.retryCount;
      totalDurationMs += r.durationMs;
      inputTokens += r.inputTokens ?? 0;
      outputTokens += r.outputTokens ?? 0;
      totalTokens += r.totalTokens ?? 0;
    }

    return {
      totalRequests: filtered.length,
      totalSucceeded,
      totalFailed,
      totalRetries,
      totalQuotaPauses,
      totalFallbackCalls,
      totalDurationMs,
      inputTokens,
      outputTokens,
      totalTokens,
      byAgent: Array.from(byAgentMap.values()).map((a) => ({
        ...a,
        avgDurationMs: a.requests > 0 ? Math.round(a.totalDurationMs / a.requests) : 0,
      })),
    };
  }

  async appendAuditEvent(record: AuditEventRecord): Promise<AuditEventRecord> {
    const clean = redactForPersistence({
      ...record,
      summary: String(record.summary).slice(0, 600),
      metadata: record.metadata ? { ...record.metadata } : {},
    });
    this.auditEvents.push(clean);
    if (this.auditEvents.length > 5000) {
      this.auditEvents.splice(0, this.auditEvents.length - 5000);
    }
    return redactForPersistence(clean);
  }

  async listAuditEvents(query: {
    ownerId: string;
    runId?: string;
    action?: AuditAction;
    limit?: number;
  }): Promise<AuditEventRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
    return this.auditEvents
      .filter((e) => {
        if (e.ownerId !== query.ownerId) return false;
        if (query.runId && e.runId !== query.runId) return false;
        if (query.action && e.action !== query.action) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((e) => redactForPersistence(e));
  }

  async upsertCodeChangeset(record: CodeChangesetRecord): Promise<CodeChangesetRecord> {
    const clean = redactForPersistence({
      ...record,
      unifiedDiff: String(record.unifiedDiff ?? '').slice(0, 64_000),
      reviewerNotes: record.reviewerNotes ? String(record.reviewerNotes).slice(0, 2000) : null,
    });
    this.codeChangesets.set(clean.id, clean);
    if (this.codeChangesets.size > 1000) {
      const oldestKey = this.codeChangesets.keys().next().value;
      if (oldestKey) this.codeChangesets.delete(oldestKey);
    }
    return redactForPersistence(clean);
  }

  async getCodeChangeset(id: string, ownerId?: string): Promise<CodeChangesetRecord | null> {
    const found = this.codeChangesets.get(id);
    if (!found) return null;
    if (ownerId && found.ownerId !== ownerId) return null;
    return redactForPersistence(found);
  }

  async listCodeChangesets(query: {
    ownerId: string;
    runId?: string;
    repoKey?: string;
    limit?: number;
  }): Promise<CodeChangesetRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    return Array.from(this.codeChangesets.values())
      .filter((c) => {
        if (c.ownerId !== query.ownerId) return false;
        if (query.runId && c.runId !== query.runId) return false;
        if (query.repoKey && c.repoKey !== query.repoKey) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, limit)
      .map((c) => redactForPersistence(c));
  }

  async upsertRoleProfile(profile: SpecialistRoleProfile): Promise<SpecialistRoleProfile> {
    const clean: SpecialistRoleProfile = {
      ...profile,
      allowedToolNames: [...profile.allowedToolNames],
      capabilities: [...profile.capabilities],
      deliverables: [...profile.deliverables],
    };
    this.roleProfiles.set(clean.roleId, clean);
    return { ...clean };
  }

  async listRoleProfiles(department?: SpecialistDepartmentId): Promise<SpecialistRoleProfile[]> {
    const all = Array.from(this.roleProfiles.values());
    const filtered = department ? all.filter((p) => p.department === department) : all;
    return filtered.map((p) => ({
      ...p,
      allowedToolNames: [...p.allowedToolNames],
      capabilities: [...p.capabilities],
      deliverables: [...p.deliverables],
    }));
  }

  async upsertWorker(worker: AgentWorkerRecord): Promise<AgentWorkerRecord> {
    const clean = redactForPersistence({ ...worker });
    this.workers.set(clean.workerId, clean);
    return redactForPersistence(clean);
  }

  async getWorker(workerId: string): Promise<AgentWorkerRecord | null> {
    const found = this.workers.get(workerId);
    return found ? redactForPersistence(found) : null;
  }

  async listWorkers(query?: {
    ownerId?: string;
    department?: SpecialistDepartmentId;
    runId?: string;
  }): Promise<AgentWorkerRecord[]> {
    return Array.from(this.workers.values())
      .filter((w) => {
        if (query?.ownerId && w.ownerId !== query.ownerId) return false;
        if (query?.department && w.currentDepartment !== query.department) return false;
        if (query?.runId && w.currentRunId !== query.runId) return false;
        return true;
      })
      .sort((a, b) => a.workerId.localeCompare(b.workerId))
      .map((w) => redactForPersistence(w));
  }

  async upsertWorkerAssignment(assignment: WorkerAssignmentRecord): Promise<WorkerAssignmentRecord> {
    const clean = redactForPersistence({ ...assignment });
    this.workerAssignments.set(clean.id, clean);
    return redactForPersistence(clean);
  }

  async listWorkerAssignments(query: {
    ownerId: string;
    runId?: string;
    workerId?: string;
    roleId?: SpecialistRoleId;
    limit?: number;
  }): Promise<WorkerAssignmentRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
    return Array.from(this.workerAssignments.values())
      .filter((a) => {
        if (a.ownerId !== query.ownerId) return false;
        if (query.runId && a.runId !== query.runId) return false;
        if (query.workerId && a.workerId !== query.workerId) return false;
        if (query.roleId && a.roleId !== query.roleId) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((a) => redactForPersistence(a));
  }

  async appendWorkforceEvent(event: WorkforceEventRecord): Promise<WorkforceEventRecord> {
    const clean = redactForPersistence({ ...event });
    this.workforceEvents.push(clean);
    if (this.workforceEvents.length > 5000) {
      this.workforceEvents.splice(0, this.workforceEvents.length - 5000);
    }
    return redactForPersistence(clean);
  }

  async listWorkforceEvents(query: {
    ownerId?: string;
    runId?: string;
    workerId?: string;
    limit?: number;
  }): Promise<WorkforceEventRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
    return this.workforceEvents
      .filter((e) => {
        if (query.ownerId && e.ownerId !== query.ownerId) return false;
        if (query.runId && e.runId !== query.runId) return false;
        if (query.workerId && e.workerId !== query.workerId) return false;
        return true;
      })
      .slice(-limit)
      .reverse()
      .map((e) => redactForPersistence(e));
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
