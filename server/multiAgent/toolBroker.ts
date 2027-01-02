import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ApprovalService,
  computeArgumentsDigest,
  evaluateToolPolicy,
  redactToolArgumentsForDisplay,
  type AgentId,
  type ToolReceiptRecord,
  type ToolRequestRecord,
} from '../../src/features/ai/multiAgent/index.ts';
import type { EvidenceStore } from './evidenceStore.ts';
import { redactForPersistence, type MultiAgentStore } from './store/index.ts';

export type ServerToolExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  ctx: { runId: string; taskId: string; agentId: AgentId; ownerId: string },
) => Promise<{
  ok: boolean;
  summary: string;
  result?: unknown;
  error?: string;
  sourceReference?: string;
}>;

import type { ToolRequestStatus } from '../../src/features/ai/multiAgent/types.ts';

export interface PendingClientToolRequest {
  requestId: string;
  nonce: string;
  runId: string;
  taskId: string;
  agentId: AgentId;
  ownerId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status?: ToolRequestStatus;
  workspaceId?: string | null;
  requiredCapability?: string | null;
  targetSessionId?: string | null;
  schemaVersion?: number;
  attemptCount?: number;
  progressPercent?: number | null;
  progressMessage?: string | null;
  deliveredAt?: string | null;
  acknowledgedAt?: string | null;
  startedAt?: string | null;
  lastHeartbeatAt?: string | null;
  createdAt: string;
  expiresAtMs: number;
}

export interface InvokeToolInput {
  ownerId: string;
  runId: string;
  taskId: string;
  agentId: AgentId | string;
  toolName: string;
  arguments: Record<string, unknown>;
  requireEditApproval?: boolean;
  idempotencyKey?: string;
  nowIso?: string;
}

export type ToolBrokerResult =
  | {
      status: 'EXECUTED';
      toolName: string;
      ok: boolean;
      summary: string;
      result: unknown;
      evidenceId: string | null;
      durationMs: number;
    }
  | {
      status: 'PENDING_CLIENT_EXECUTION';
      requestId: string;
      nonce: string;
      toolName: string;
      arguments: Record<string, unknown>;
      taskId: string;
    }
  | {
      status: 'APPROVAL_REQUIRED';
      approvalId: string;
      toolName: string;
      actionType: string;
      actionSummary: string;
      reason: string;
    }
  | {
      status: 'DENIED';
      code: string;
      reason: string;
    };

export interface ClientToolResultSubmission {
  ownerId: string;
  runId: string;
  requestId: string;
  nonce: string;
  ok: boolean;
  summary: string;
  result?: unknown;
  error?: string;
  sourceReference?: string;
  durationMs?: number;
  sessionId?: string | null;
  toolVersion?: string | null;
  deviceContext?: Record<string, unknown> | null;
  evidenceRefs?: string[];
  resultIdempotencyKey?: string | null;
  submittedAt?: string | null;
  nowIso?: string;
}

export interface ClientToolWaitOutcome {
  ok: boolean;
  summary: string;
  result: unknown;
  evidenceId: string | null;
  timedOut?: boolean;
  cancelled?: boolean;
  error?: string;
}

const DEFAULT_CLIENT_REQUEST_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SERVER_REQUEST_TTL_MS = 5 * 60 * 1000;

function generateNonce(): string {
  return randomBytes(16).toString('hex');
}

export function hashToolNonce(nonce: string): string {
  return createHash('sha256').update(nonce).digest('hex');
}

function hashesMatch(expectedHex: string | null | undefined, providedHex: string): boolean {
  if (!expectedHex) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(providedHex.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Central hybrid tool broker owning all authorization, role policy, single-use
 * durable approvals, store-derived tool-call budgets, persistent tool requests
 * and immutable receipts, secret redaction, and evidence provenance.
 * - Executes the 9 server Git proxy tools directly via serverExecutor.
 * - Dispatches the 31 IndexedDB workstation tools via nonce-hashed client requests.
 */
export class CentralToolBroker {
  private readonly pendingClient = new Map<string, PendingClientToolRequest>();
  private readonly clientWaiters = new Map<
    string,
    {
      resolve: (outcome: ClientToolWaitOutcome) => void;
      timer: ReturnType<typeof setTimeout>;
      idleTimeoutMs: number;
      deadlineMs: number;
    }
  >();
  private seq = 0;

  constructor(
    private readonly store: MultiAgentStore,
    private readonly evidenceStore: EvidenceStore,
    private readonly approvalService: ApprovalService,
    private readonly serverExecutor?: ServerToolExecutor,
    private readonly clientRequestTtlMs: number = DEFAULT_CLIENT_REQUEST_TTL_MS,
  ) {}

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  /**
   * Expires stale approvals and tool requests in the durable store and clears
   * any expired in-memory pending entries/waiters. Safe to run on startup.
   */
  async recoverPendingState(nowIso: string = new Date().toISOString()): Promise<{
    expiredApprovals: number;
    expiredToolRequests: number;
  }> {
    const [expiredApprovals, expiredToolRequests] = await Promise.all([
      this.store.expireStaleApprovals(nowIso),
      this.store.expireStaleToolRequests(nowIso),
    ]);
    this.approvalService.expireStale(nowIso);

    const nowMs = Date.parse(nowIso);
    if (Number.isFinite(nowMs)) {
      for (const [reqId, req] of this.pendingClient.entries()) {
        if (nowMs > req.expiresAtMs) {
          this.pendingClient.delete(reqId);
          const waiter = this.clientWaiters.get(reqId);
          if (waiter) {
            clearTimeout(waiter.timer);
            this.clientWaiters.delete(reqId);
            waiter.resolve({
              ok: false,
              summary: 'Client tool request expired during recovery.',
              result: null,
              evidenceId: null,
              timedOut: true,
              error: 'REQUEST_EXPIRED',
            });
          }
        }
      }
    }
    return { expiredApprovals, expiredToolRequests };
  }

  async invoke(input: InvokeToolInput): Promise<ToolBrokerResult> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) {
      return {
        status: 'DENIED',
        code: 'RUN_NOT_FOUND',
        reason: `Run "${input.runId}" not found or not owned by caller.`,
      };
    }

    const task = await this.store.getTask(input.runId, input.taskId);
    if (!task) {
      return {
        status: 'DENIED',
        code: 'TASK_NOT_FOUND',
        reason: `Task "${input.taskId}" does not belong to run "${input.runId}".`,
      };
    }

    if (task.assignedAgent !== input.agentId) {
      return {
        status: 'DENIED',
        code: 'AGENT_NOT_ASSIGNED',
        reason: `Agent "${String(input.agentId)}" is not assigned to task "${task.taskId}" (owned by "${task.assignedAgent}").`,
      };
    }

    // Store-derived tool-call budget guards (survive server restarts).
    // On retried tasks, scope the per-task budget to the current attempt's queuedAt
    // so previous failed attempts do not permanently exhaust maxToolCallsPerTask.
    const taskBudgetSinceIso =
      task.attemptCount > 1 && task.timing?.queuedAt ? task.timing.queuedAt : undefined;
    const [taskCount, runCount] = await Promise.all([
      this.store.countToolRequests(run.id, task.taskId, taskBudgetSinceIso),
      this.store.countToolRequests(run.id),
    ]);
    if (taskCount >= run.budget.maxToolCallsPerTask) {
      return {
        status: 'DENIED',
        code: 'TASK_TOOL_BUDGET_EXCEEDED',
        reason: `Task "${task.taskId}" reached max tool calls (${run.budget.maxToolCallsPerTask}) for this attempt.`,
      };
    }
    if (runCount >= run.budget.maxToolCallsPerRun) {
      return {
        status: 'DENIED',
        code: 'RUN_TOOL_BUDGET_EXCEEDED',
        reason: `Run "${run.id}" reached max tool calls (${run.budget.maxToolCallsPerRun}).`,
      };
    }

    const workspaceId = run.projectId ?? null;
    const digest = await computeArgumentsDigest(input.toolName, input.arguments);

    // Durable store is authoritative; sync local ApprovalService only if store row is still PENDING
    let matchingApproval = await this.store.findValidApproval({
      runId: run.id,
      taskId: task.taskId,
      toolName: input.toolName,
      argumentsDigest: digest,
      workspaceId,
      nowIso,
    });
    if (!matchingApproval) {
      const localMatch = this.approvalService.hasValidApproval({
        runId: run.id,
        taskId: task.taskId,
        toolName: input.toolName,
        argumentsDigest: digest,
        workspaceId,
        nowIso,
      });
      if (localMatch && localMatch.approvedByUser) {
        const persisted = await this.store.decideApprovalAtomic({
          approvalId: localMatch.id,
          runId: run.id,
          status: 'APPROVED',
          approvedByUser: localMatch.approvedByUser,
          nowIso: localMatch.decidedAt ?? nowIso,
          expiresAt: localMatch.expiresAt ?? null,
        });
        if (persisted.ok) {
          matchingApproval = persisted.approval;
        } else {
          this.approvalService.syncRecord(
            (await this.store.getApproval(localMatch.id)) ?? localMatch,
          );
        }
      }
    }

    const decision = evaluateToolPolicy({
      agentId: input.agentId,
      toolName: input.toolName,
      arguments: input.arguments,
      autonomyLevel: run.autonomyLevel,
      taskReadOnly: task.readOnly,
      runProjectId: run.projectId,
      approved: matchingApproval !== null,
      requireEditApproval: input.requireEditApproval,
    });

    if (decision.verdict === 'DENY') {
      await this.store.appendEvent({
        id: `evt_deny_${Date.now()}_${this.nextSeq()}`,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'TOOL_DENIED',
        safePayload: {
          toolName: input.toolName,
          code: decision.code,
          reason: decision.reason,
        },
        createdAt: nowIso,
      });
      return { status: 'DENIED', code: decision.code, reason: decision.reason };
    }

    if (decision.verdict === 'REQUIRE_APPROVAL') {
      const approval = await this.approvalService.requestApproval({
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        toolName: input.toolName,
        arguments: input.arguments,
        actionType: decision.actionType,
        actionSummary: decision.actionSummary,
        workspaceId,
        nowIso,
      });
      await this.store.upsertApproval(approval);
      await this.store.appendEvent({
        id: `evt_appr_${Date.now()}_${this.nextSeq()}`,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'APPROVAL_REQUIRED',
        safePayload: {
          approvalId: approval.id,
          toolName: input.toolName,
          actionType: approval.actionType,
          actionSummary: approval.actionSummary,
          expiresAt: approval.expiresAt ?? null,
        },
        createdAt: nowIso,
      });
      return {
        status: 'APPROVAL_REQUIRED',
        approvalId: approval.id,
        toolName: input.toolName,
        actionType: decision.actionType,
        actionSummary: decision.actionSummary,
        reason: decision.reasons[0] ?? 'Explicit approval required.',
      };
    }

    // Atomically consume single-use approval right before executing
    if (matchingApproval) {
      const consumedRecord = await this.store.consumeApprovalAtomic({
        approvalId: matchingApproval.id,
        nowIso,
      });
      if (!consumedRecord) {
        return {
          status: 'DENIED',
          code: 'APPROVAL_ALREADY_USED',
          reason: `Approval "${matchingApproval.id}" was already consumed or expired.`,
        };
      }
      this.approvalService.consumeApproval(matchingApproval.id, nowIso);
      await this.store.appendEvent({
        id: `evt_appr_used_${Date.now()}_${this.nextSeq()}`,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'APPROVAL_CONSUMED',
        safePayload: { approvalId: matchingApproval.id, toolName: input.toolName },
        createdAt: nowIso,
      });
    }

    const safeArgs = redactToolArgumentsForDisplay(input.arguments);
    const baseMs = Number.isFinite(nowMs) ? nowMs : Date.now();

    // Hybrid dispatch: client IndexedDB workstation vs server Git proxy
    if (decision.tool.executionTarget === 'client_indexeddb') {
      const requestId = `ctool_${Date.now()}_${this.nextSeq()}`;
      const nonce = generateNonce();
      const nonceHash = hashToolNonce(nonce);
      const expiresAtMs = baseMs + this.clientRequestTtlMs;
      const reqRecord: ToolRequestRecord = {
        id: requestId,
        runId: run.id,
        taskId: task.taskId,
        ownerId: input.ownerId,
        agentId: task.assignedAgent,
        toolName: input.toolName,
        executionTarget: 'client_indexeddb',
        status: 'queued',
        nonceHash,
        argumentsDigest: digest,
        redactedArguments: safeArgs,
        workspaceId,
        schemaVersion: 1,
        idempotencyKey: input.idempotencyKey ?? null,
        attemptCount: 0,
        expiresAt: new Date(expiresAtMs).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      };
      await this.store.createToolRequest(reqRecord);

      const pending: PendingClientToolRequest = {
        requestId,
        nonce,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        ownerId: input.ownerId,
        toolName: input.toolName,
        arguments: safeArgs,
        status: 'queued',
        workspaceId,
        schemaVersion: 1,
        attemptCount: 0,
        createdAt: nowIso,
        expiresAtMs,
      };
      this.pendingClient.set(requestId, pending);
      await this.store.appendEvent({
        id: `evt_ctool_${Date.now()}_${this.nextSeq()}`,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'CLIENT_TOOL_REQUESTED',
        safePayload: { requestId, toolName: input.toolName },
        createdAt: nowIso,
      });
      return {
        status: 'PENDING_CLIENT_EXECUTION',
        requestId,
        nonce,
        toolName: input.toolName,
        arguments: pending.arguments,
        taskId: task.taskId,
      };
    }

    if (!this.serverExecutor) {
      return {
        status: 'DENIED',
        code: 'SERVER_EXECUTOR_UNAVAILABLE',
        reason: `No server executor registered for "${input.toolName}".`,
      };
    }

    const requestId = `stool_${Date.now()}_${this.nextSeq()}`;
    await this.store.createToolRequest({
      id: requestId,
      runId: run.id,
      taskId: task.taskId,
      ownerId: input.ownerId,
      agentId: task.assignedAgent,
      toolName: input.toolName,
      executionTarget: 'server_git_proxy',
      status: 'running',
      nonceHash: null,
      argumentsDigest: digest,
      redactedArguments: safeArgs,
      idempotencyKey: input.idempotencyKey ?? null,
      attemptCount: 1,
      expiresAt: new Date(baseMs + DEFAULT_SERVER_REQUEST_TTL_MS).toISOString(),
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    });

    const startedMs = Date.now();
    const exec = await this.serverExecutor(input.toolName, input.arguments, {
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      ownerId: input.ownerId,
    });
    const durationMs = Math.max(0, Date.now() - startedMs);

    const safeResult = redactForPersistence(
      exec.result ?? (exec.error ? { error: exec.error } : null),
    );
    const safeSummary = redactForPersistence(
      exec.summary || (exec.ok ? `${input.toolName} completed.` : `${input.toolName} failed.`),
    );

    const ev = await this.evidenceStore.record({
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      evidenceType: 'TOOL_OUTPUT',
      sourceTool: input.toolName,
      sourceReference: exec.sourceReference ?? null,
      summary: safeSummary,
      payload: safeResult,
      confidence: exec.ok ? 'CONFIRMED' : 'LOW',
      nowIso,
    });
    const evidenceId = ev.ok ? ev.evidence.id : null;

    const receipt: ToolReceiptRecord = {
      id: `rcpt_${Date.now()}_${this.nextSeq()}`,
      requestId,
      runId: run.id,
      taskId: task.taskId,
      ownerId: input.ownerId,
      agentId: task.assignedAgent,
      toolName: input.toolName,
      ok: exec.ok,
      summary: safeSummary,
      redactedResult: safeResult,
      errorText: exec.ok ? null : redactForPersistence(exec.error ?? safeSummary),
      sourceReference: exec.sourceReference ?? null,
      evidenceId,
      durationMs,
      createdAt: nowIso,
    };
    await this.store.completeToolRequestAtomic({
      requestId,
      ownerId: input.ownerId,
      runId: run.id,
      receipt,
      nowIso,
    });

    await this.store.appendEvent({
      id: `evt_tool_${Date.now()}_${this.nextSeq()}`,
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'TOOL_EXECUTED',
      safePayload: {
        requestId,
        toolName: input.toolName,
        target: 'server_git_proxy',
        ok: exec.ok,
        durationMs,
        evidenceId,
      },
      createdAt: nowIso,
    });

    return {
      status: 'EXECUTED',
      toolName: input.toolName,
      ok: exec.ok,
      summary: safeSummary,
      result: safeResult,
      evidenceId,
      durationMs,
    };
  }

  async submitClientToolResult(
    submission: ClientToolResultSubmission,
  ): Promise<
    | {
        ok: true;
        evidenceId: string | null;
        summary: string;
        result: unknown;
        receiptId?: string;
        deduplicated?: boolean;
      }
    | { ok: false; code: string; reason: string }
  > {
    const nowIso = submission.nowIso ?? new Date().toISOString();
    const providedHash = hashToolNonce(submission.nonce);

    // Check durable store first so restarts and concurrent replays are enforced
    const storedReq = await this.store.getToolRequest(submission.requestId);
    if (!storedReq) {
      return {
        ok: false,
        code: 'UNKNOWN_OR_COMPLETED_REQUEST',
        reason: `Client tool request "${submission.requestId}" not found or already completed.`,
      };
    }
    if (storedReq.ownerId !== submission.ownerId || storedReq.runId !== submission.runId) {
      return {
        ok: false,
        code: 'REQUEST_SCOPE_MISMATCH',
        reason: 'Client tool result does not match request owner/run.',
      };
    }
    if (!hashesMatch(storedReq.nonceHash, providedHash)) {
      return {
        ok: false,
        code: 'INVALID_NONCE',
        reason: 'Client tool result nonce verification failed.',
      };
    }
    if (
      storedReq.targetSessionId &&
      submission.sessionId &&
      storedReq.targetSessionId !== submission.sessionId
    ) {
      return {
        ok: false,
        code: 'SESSION_MISMATCH',
        reason: 'Client tool result came from a stale device session.',
      };
    }

    const isTerminalStatus =
      storedReq.status === 'completed' ||
      storedReq.status === 'failed' ||
      storedReq.status === 'expired' ||
      storedReq.status === 'cancelled';
    if (isTerminalStatus) {
      this.pendingClient.delete(submission.requestId);
      if (submission.resultIdempotencyKey) {
        const existingReceipt = await this.store.getToolReceipt(storedReq.id);
        if (
          existingReceipt &&
          existingReceipt.resultIdempotencyKey &&
          existingReceipt.resultIdempotencyKey === submission.resultIdempotencyKey
        ) {
          return {
            ok: true,
            evidenceId: existingReceipt.evidenceId,
            summary: existingReceipt.summary,
            result: existingReceipt.redactedResult,
            receiptId: existingReceipt.id,
            deduplicated: true,
          };
        }
      }
      return {
        ok: false,
        code: 'UNKNOWN_OR_COMPLETED_REQUEST',
        reason: `Client tool request "${submission.requestId}" is already ${storedReq.status}.`,
      };
    }

    const safeResult = redactForPersistence(
      submission.result ?? (submission.error ? { error: submission.error } : null),
    );
    const safeSummary = redactForPersistence(
      submission.summary ||
        (submission.ok
          ? `${storedReq.toolName} completed.`
          : `${storedReq.toolName} failed.`),
    );
    const safeDeviceContext = submission.deviceContext
      ? (redactForPersistence(submission.deviceContext) as Record<string, unknown>)
      : null;
    const safeEvidenceRefs = Array.isArray(submission.evidenceRefs)
      ? submission.evidenceRefs
          .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          .slice(0, 50)
      : [];
    const safeToolVersion =
      typeof submission.toolVersion === 'string' && submission.toolVersion.trim().length > 0
        ? submission.toolVersion.trim().slice(0, 64)
        : null;
    const safeSubmittedAt =
      typeof submission.submittedAt === 'string' && Number.isFinite(Date.parse(submission.submittedAt))
        ? submission.submittedAt
        : nowIso;

    const receipt: ToolReceiptRecord = {
      id: `rcpt_${Date.now()}_${this.nextSeq()}`,
      requestId: storedReq.id,
      runId: storedReq.runId,
      taskId: storedReq.taskId,
      ownerId: storedReq.ownerId,
      agentId: storedReq.agentId,
      toolName: storedReq.toolName,
      ok: submission.ok,
      summary: safeSummary,
      redactedResult: safeResult,
      errorText: submission.ok ? null : redactForPersistence(submission.error ?? safeSummary),
      sourceReference: submission.sourceReference ?? null,
      evidenceId: null,
      durationMs: Math.max(0, Math.floor(submission.durationMs ?? 0)),
      toolVersion: safeToolVersion,
      deviceContext: safeDeviceContext,
      evidenceRefs: safeEvidenceRefs,
      clientSessionId: submission.sessionId ?? storedReq.targetSessionId ?? null,
      resultIdempotencyKey: submission.resultIdempotencyKey ?? null,
      submittedAt: safeSubmittedAt,
      createdAt: nowIso,
    };

    const completion = await this.store.completeToolRequestAtomic({
      requestId: storedReq.id,
      ownerId: submission.ownerId,
      runId: submission.runId,
      nonceHash: providedHash,
      sessionId: submission.sessionId ?? null,
      resultIdempotencyKey: submission.resultIdempotencyKey ?? null,
      receipt,
      nowIso,
    });
    if (!completion.ok) {
      if (completion.code === 'REQUEST_EXPIRED' || completion.code === 'UNKNOWN_OR_COMPLETED_REQUEST') {
        this.pendingClient.delete(submission.requestId);
      }
      return { ok: false, code: completion.code, reason: completion.reason };
    }

    this.pendingClient.delete(submission.requestId);

    if (completion.deduplicated) {
      return {
        ok: true,
        evidenceId: completion.receipt.evidenceId,
        summary: completion.receipt.summary,
        result: completion.receipt.redactedResult,
        receiptId: completion.receipt.id,
        deduplicated: true,
      };
    }

    const ev = await this.evidenceStore.record({
      runId: storedReq.runId,
      taskId: storedReq.taskId,
      agentId: storedReq.agentId,
      evidenceType: 'TOOL_OUTPUT',
      sourceTool: storedReq.toolName,
      sourceReference: submission.sourceReference ?? null,
      summary: safeSummary,
      payload: safeResult,
      confidence: submission.ok ? 'CONFIRMED' : 'LOW',
      nowIso,
    });
    const evidenceId = ev.ok ? ev.evidence.id : null;
    if (evidenceId) {
      await this.store.attachEvidenceToToolReceipt(storedReq.id, evidenceId);
    }

    await this.store.appendEvent({
      id: `evt_ctool_done_${Date.now()}_${this.nextSeq()}`,
      runId: storedReq.runId,
      taskId: storedReq.taskId,
      agentId: storedReq.agentId,
      eventType: 'TOOL_EXECUTED',
      safePayload: {
        requestId: storedReq.id,
        receiptId: completion.receipt.id,
        toolName: storedReq.toolName,
        target: 'client_indexeddb',
        ok: submission.ok,
        durationMs: receipt.durationMs,
        toolVersion: safeToolVersion,
        evidenceId,
        evidenceRefsCount: safeEvidenceRefs.length,
      },
      createdAt: nowIso,
    });

    const waiter = this.clientWaiters.get(storedReq.id);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.clientWaiters.delete(storedReq.id);
      waiter.resolve({
        ok: submission.ok,
        summary: safeSummary,
        result: safeResult,
        evidenceId,
        error: submission.ok ? undefined : submission.error,
      });
    }

    return {
      ok: true,
      evidenceId,
      summary: safeSummary,
      result: safeResult,
      receiptId: completion.receipt.id,
      deduplicated: false,
    };
  }

  async ackClientToolRequest(input: {
    ownerId: string;
    runId: string;
    requestId: string;
    nonce: string;
    sessionId?: string | null;
    workspaceId?: string | null;
    nowIso?: string;
  }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const res = await this.store.acknowledgeToolRequestAtomic({
      requestId: input.requestId,
      ownerId: input.ownerId,
      runId: input.runId,
      nonceHash: hashToolNonce(input.nonce),
      sessionId: input.sessionId ?? null,
      workspaceId: input.workspaceId,
      nowIso,
    });
    if (!res.ok) return res;

    const mem = this.pendingClient.get(input.requestId);
    if (mem) {
      mem.status = res.request.status;
      mem.targetSessionId = res.request.targetSessionId;
      mem.acknowledgedAt = res.request.acknowledgedAt;
      mem.attemptCount = res.request.attemptCount;
      mem.lastHeartbeatAt = res.request.lastHeartbeatAt;
    }

    if (!res.deduplicated) {
      await this.store.appendEvent({
        id: `evt_ctool_ack_${Date.now()}_${this.nextSeq()}`,
        runId: res.request.runId,
        taskId: res.request.taskId,
        agentId: res.request.agentId,
        eventType: 'CLIENT_TOOL_ACKNOWLEDGED',
        safePayload: {
          requestId: res.request.id,
          toolName: res.request.toolName,
          attemptCount: res.request.attemptCount,
        },
        createdAt: nowIso,
      });
    }
    return res;
  }

  async reportClientToolProgress(input: {
    ownerId: string;
    runId: string;
    requestId: string;
    nonce: string;
    status: Extract<
      ToolRequestStatus,
      'running' | 'result_pending' | 'waiting_for_device' | 'waiting_for_permission'
    >;
    sessionId?: string | null;
    progressPercent?: number | null;
    message?: string | null;
    nowIso?: string;
  }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const res = await this.store.updateToolRequestProgressAtomic({
      requestId: input.requestId,
      ownerId: input.ownerId,
      runId: input.runId,
      nonceHash: hashToolNonce(input.nonce),
      status: input.status,
      sessionId: input.sessionId ?? null,
      progressPercent: input.progressPercent ?? null,
      progressMessage: input.message ?? null,
      nowIso,
    });
    if (!res.ok) return res;

    const mem = this.pendingClient.get(input.requestId);
    if (mem) {
      mem.status = res.request.status;
      mem.progressPercent = res.request.progressPercent;
      mem.progressMessage = res.request.progressMessage;
      mem.startedAt = res.request.startedAt;
      mem.lastHeartbeatAt = res.request.lastHeartbeatAt;
    }

    const activeWaiter = this.clientWaiters.get(input.requestId);
    if (activeWaiter) {
      const remainingMs = activeWaiter.deadlineMs - Date.now();
      if (remainingMs > 0) {
        clearTimeout(activeWaiter.timer);
        const nextDelayMs = Math.max(500, Math.min(activeWaiter.idleTimeoutMs, remainingMs));
        activeWaiter.timer = setTimeout(() => {
          const summary = this.buildClientToolTimeoutSummary(
            input.requestId,
            activeWaiter.idleTimeoutMs,
            true,
          );
          this.clientWaiters.delete(input.requestId);
          this.pendingClient.delete(input.requestId);
          void this.store.updateToolRequestStatus(input.requestId, 'expired', new Date().toISOString());
          activeWaiter.resolve({
            ok: false,
            summary,
            result: null,
            evidenceId: null,
            timedOut: true,
            error: 'CLIENT_TOOL_TIMEOUT',
          });
        }, nextDelayMs);
      }
    }

    if (!res.deduplicated) {
      await this.store.appendEvent({
        id: `evt_ctool_prog_${Date.now()}_${this.nextSeq()}`,
        runId: res.request.runId,
        taskId: res.request.taskId,
        agentId: res.request.agentId,
        eventType:
          res.request.status === 'waiting_for_permission' ||
          res.request.status === 'waiting_for_device'
            ? 'CLIENT_TOOL_WAITING'
            : 'CLIENT_TOOL_PROGRESS',
        safePayload: {
          requestId: res.request.id,
          toolName: res.request.toolName,
          status: res.request.status,
          progressPercent: res.request.progressPercent ?? null,
          message: res.request.progressMessage ?? null,
        },
        createdAt: nowIso,
      });
    }
    return res;
  }

  async cancelClientToolRequest(input: {
    ownerId: string;
    runId: string;
    requestId: string;
    nowIso?: string;
  }): Promise<ToolRequestRecord | null> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const cancelled = await this.store.cancelToolRequestAtomic({
      requestId: input.requestId,
      ownerId: input.ownerId,
      runId: input.runId,
      nowIso,
    });
    if (!cancelled) return null;

    this.pendingClient.delete(input.requestId);
    const waiter = this.clientWaiters.get(input.requestId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.clientWaiters.delete(input.requestId);
      waiter.resolve({
        ok: false,
        summary: 'Client tool request was cancelled by the user.',
        result: null,
        evidenceId: null,
        cancelled: true,
        error: 'TOOL_CANCELLED',
      });
    }
    await this.store.appendEvent({
      id: `evt_ctool_cancel_${Date.now()}_${this.nextSeq()}`,
      runId: cancelled.runId,
      taskId: cancelled.taskId,
      agentId: cancelled.agentId,
      eventType: 'CLIENT_TOOL_CANCELLED',
      safePayload: { requestId: cancelled.id, toolName: cancelled.toolName },
      createdAt: nowIso,
    });
    return cancelled;
  }

  /**
   * Waits for an authenticated browser client to submit the nonce-verified result
   * of a pending IndexedDB tool request. Resolves immediately upon submission,
   * cancellation, or timeout (never leaves dangling timers or stale requests).
   */
  waitForClientToolResult(
    requestId: string,
    timeoutMs = 120_000,
  ): Promise<ClientToolWaitOutcome> {
    if (!this.pendingClient.has(requestId)) {
      return Promise.resolve({
        ok: false,
        summary: 'Client tool request was already completed or missing.',
        result: null,
        evidenceId: null,
        error: 'UNKNOWN_OR_COMPLETED_REQUEST',
      });
    }
    const existing = this.clientWaiters.get(requestId);
    if (existing) {
      clearTimeout(existing.timer);
      this.clientWaiters.delete(requestId);
    }
    const clampedMs = Math.max(500, Math.min(timeoutMs, DEFAULT_CLIENT_REQUEST_TTL_MS));
    const pendingRec = this.pendingClient.get(requestId);
    const deadlineMs = pendingRec?.expiresAtMs ?? Date.now() + DEFAULT_CLIENT_REQUEST_TTL_MS;
    const effectiveInitialMs = Math.max(500, Math.min(clampedMs, deadlineMs - Date.now()));
    return new Promise<ClientToolWaitOutcome>((resolve) => {
      const timer = setTimeout(() => {
        const summary = this.buildClientToolTimeoutSummary(requestId, clampedMs, false);
        this.clientWaiters.delete(requestId);
        this.pendingClient.delete(requestId);
        void this.store.updateToolRequestStatus(requestId, 'expired', new Date().toISOString());
        resolve({
          ok: false,
          summary,
          result: null,
          evidenceId: null,
          timedOut: true,
          error: 'CLIENT_TOOL_TIMEOUT',
        });
      }, effectiveInitialMs);
      this.clientWaiters.set(requestId, {
        resolve,
        timer,
        idleTimeoutMs: clampedMs,
        deadlineMs,
      });
    });
  }

  private buildClientToolTimeoutSummary(
    requestId: string,
    timeoutMs: number,
    isIdle: boolean,
  ): string {
    const secs = Math.round(timeoutMs / 1000);
    const rec = this.pendingClient.get(requestId);
    const label = rec?.toolName ? `"${rec.toolName}"` : 'tool';
    const status = rec?.status ?? 'queued';
    const idleSuffix = isIdle ? ' idle' : '';
    if (status === 'queued') {
      return `Timed out waiting for browser workstation to poll ${label} (${secs}s${idleSuffix}; status: queued — keep the Team AI screen open with the APK imported).`;
    }
    if (status === 'delivered') {
      return `Timed out waiting for browser workstation to acknowledge ${label} (${secs}s${idleSuffix}; status: delivered — check for a stale tab, SESSION_MISMATCH, or device clock skew).`;
    }
    const pct =
      typeof rec?.progressPercent === 'number' && Number.isFinite(rec.progressPercent)
        ? ` at ${Math.round(rec.progressPercent)}%`
        : '';
    const msg = rec?.progressMessage ? ` (${rec.progressMessage.slice(0, 140)})` : '';
    const hb = rec?.lastHeartbeatAt ? `, last heartbeat ${rec.lastHeartbeatAt}` : '';
    return `Timed out waiting for browser workstation to finish ${label} (${secs}s${idleSuffix}; status: ${status}${pct}${msg}${hb}).`;
  }

  /**
   * Cancels and unblocks all pending browser tool requests for a run in memory
   * and marks active requests cancelled in the durable store.
   */
  cancelPendingForRun(runId: string, nowIso: string = new Date().toISOString()): number {
    let cancelledCount = 0;
    for (const [reqId, req] of this.pendingClient.entries()) {
      if (req.runId !== runId) continue;
      this.pendingClient.delete(reqId);
      const waiter = this.clientWaiters.get(reqId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.clientWaiters.delete(reqId);
        waiter.resolve({
          ok: false,
          summary: 'Client tool request cancelled because the run stopped.',
          result: null,
          evidenceId: null,
          cancelled: true,
          error: 'RUN_CANCELLED',
        });
      }
      cancelledCount += 1;
    }
    void this.store.cancelToolRequestsForRun(runId, nowIso).catch(() => {});
    return cancelledCount;
  }

  async cancelPendingForRunAsync(
    runId: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<number> {
    const localCount = this.cancelPendingForRun(runId, nowIso);
    const dbCount = await this.store.cancelToolRequestsForRun(runId, nowIso);
    return Math.max(localCount, dbCount);
  }

  listPendingClientRequests(runId: string, ownerId: string): PendingClientToolRequest[] {
    const nowMs = Date.now();
    return Array.from(this.pendingClient.values())
      .filter((r) => r.runId === runId && r.ownerId === ownerId && nowMs <= r.expiresAtMs)
      .map((r) => ({ ...r }));
  }

  /**
   * Store-backed delivery list that survives server restarts and app closures.
   * Re-binds a fresh cryptographic nonce + targetSessionId when recovering a
   * persisted request whose in-memory plaintext nonce was lost or on reconnect.
   */
  async listPendingClientRequestsAsync(
    runId: string,
    ownerId: string,
    opts?: { sessionId?: string | null; reconnect?: boolean; nowIso?: string },
  ): Promise<PendingClientToolRequest[]> {
    const nowIso = opts?.nowIso ?? new Date().toISOString();
    const rows = await this.store.listPendingToolRequests(runId, ownerId, nowIso);
    const results: PendingClientToolRequest[] = [];

    for (const row of rows) {
      if (row.executionTarget !== 'client_indexeddb') continue;
      const existing = this.pendingClient.get(row.id);
      const needsNonceRotation =
        !existing ||
        (opts?.reconnect === true &&
          Boolean(opts.sessionId) &&
          existing.targetSessionId !== opts.sessionId);

      if (needsNonceRotation) {
        const nonce = generateNonce();
        const nonceHash = hashToolNonce(nonce);
        const bound = await this.store.bindToolRequestDelivery({
          requestId: row.id,
          ownerId,
          runId,
          nonceHash,
          sessionId: opts?.sessionId ?? row.targetSessionId ?? null,
          nowIso,
        });
        if (!bound) continue;
        const entry: PendingClientToolRequest = {
          requestId: bound.id,
          nonce,
          runId: bound.runId,
          taskId: bound.taskId ?? '',
          agentId: bound.agentId,
          ownerId: bound.ownerId,
          toolName: bound.toolName,
          arguments: bound.redactedArguments,
          status: bound.status,
          workspaceId: bound.workspaceId ?? null,
          requiredCapability: bound.requiredCapability ?? null,
          targetSessionId: bound.targetSessionId ?? null,
          schemaVersion: bound.schemaVersion ?? 1,
          attemptCount: bound.attemptCount,
          progressPercent: bound.progressPercent ?? null,
          progressMessage: bound.progressMessage ?? null,
          deliveredAt: bound.deliveredAt ?? null,
          acknowledgedAt: bound.acknowledgedAt ?? null,
          startedAt: bound.startedAt ?? null,
          lastHeartbeatAt: bound.lastHeartbeatAt ?? null,
          createdAt: bound.createdAt,
          expiresAtMs: Date.parse(bound.expiresAt),
        };
        this.pendingClient.set(entry.requestId, entry);
        results.push({ ...entry });
        continue;
      }

      if (row.status === 'queued' || row.status === 'waiting_for_device') {
        const bound = await this.store.bindToolRequestDelivery({
          requestId: row.id,
          ownerId,
          runId,
          nonceHash: hashToolNonce(existing.nonce),
          sessionId: opts?.sessionId ?? existing.targetSessionId ?? row.targetSessionId ?? null,
          nowIso,
        });
        if (bound) {
          existing.status = bound.status;
          existing.targetSessionId = bound.targetSessionId ?? existing.targetSessionId ?? null;
          existing.deliveredAt = bound.deliveredAt ?? existing.deliveredAt ?? null;
          existing.lastHeartbeatAt = bound.lastHeartbeatAt ?? existing.lastHeartbeatAt ?? null;
        }
      } else {
        existing.status = row.status;
        existing.progressPercent = row.progressPercent ?? existing.progressPercent ?? null;
        existing.progressMessage = row.progressMessage ?? existing.progressMessage ?? null;
        existing.attemptCount = row.attemptCount;
        existing.acknowledgedAt = row.acknowledgedAt ?? existing.acknowledgedAt ?? null;
        existing.startedAt = row.startedAt ?? existing.startedAt ?? null;
        existing.lastHeartbeatAt = row.lastHeartbeatAt ?? existing.lastHeartbeatAt ?? null;
      }
      results.push({ ...existing });
    }

    return results;
  }
}
