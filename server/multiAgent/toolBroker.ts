import {
  ApprovalService,
  computeArgumentsDigest,
  evaluateToolPolicy,
  redactToolArgumentsForDisplay,
  type AgentId,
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

export interface PendingClientToolRequest {
  requestId: string;
  nonce: string;
  runId: string;
  taskId: string;
  agentId: AgentId;
  ownerId: string;
  toolName: string;
  arguments: Record<string, unknown>;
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
  nowIso?: string;
}

const DEFAULT_CLIENT_REQUEST_TTL_MS = 10 * 60 * 1000;

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Central hybrid tool broker owning all authorization, role policy, single-use
 * approvals, tool-call budgets, secret redaction, and evidence provenance.
 * - Executes the 9 server Git proxy tools directly via serverExecutor.
 * - Dispatches the 31 IndexedDB workstation tools via nonce-verified client requests.
 */
export class CentralToolBroker {
  private readonly pendingClient = new Map<string, PendingClientToolRequest>();
  private readonly taskToolCounts = new Map<string, number>();
  private readonly runToolCounts = new Map<string, number>();
  private seq = 0;

  constructor(
    private readonly store: MultiAgentStore,
    private readonly evidenceStore: EvidenceStore,
    private readonly approvalService: ApprovalService,
    private readonly serverExecutor?: ServerToolExecutor,
    private readonly clientRequestTtlMs: number = DEFAULT_CLIENT_REQUEST_TTL_MS,
  ) {}

  async invoke(input: InvokeToolInput): Promise<ToolBrokerResult> {
    const nowIso = input.nowIso ?? new Date().toISOString();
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

    // Tool-call budget guards
    const taskKey = `${run.id}:${task.taskId}`;
    const taskCount = this.taskToolCounts.get(taskKey) ?? 0;
    const runCount = this.runToolCounts.get(run.id) ?? 0;
    if (taskCount >= run.budget.maxToolCallsPerTask) {
      return {
        status: 'DENIED',
        code: 'TASK_TOOL_BUDGET_EXCEEDED',
        reason: `Task "${task.taskId}" reached max tool calls (${run.budget.maxToolCallsPerTask}).`,
      };
    }
    if (runCount >= run.budget.maxToolCallsPerRun) {
      return {
        status: 'DENIED',
        code: 'RUN_TOOL_BUDGET_EXCEEDED',
        reason: `Run "${run.id}" reached max tool calls (${run.budget.maxToolCallsPerRun}).`,
      };
    }

    // Check whether an unconsumed human approval exists for this exact digest
    const digest = await computeArgumentsDigest(input.toolName, input.arguments);
    const matchingApproval = this.approvalService.hasValidApproval({
      runId: run.id,
      taskId: task.taskId,
      toolName: input.toolName,
      argumentsDigest: digest,
      nowIso,
    });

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
        id: `evt_deny_${Date.now()}_${++this.seq}`,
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
        nowIso,
      });
      await this.store.upsertApproval(approval);
      await this.store.appendEvent({
        id: `evt_appr_${Date.now()}_${++this.seq}`,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'APPROVAL_REQUIRED',
        safePayload: {
          approvalId: approval.id,
          toolName: input.toolName,
          actionType: approval.actionType,
          actionSummary: approval.actionSummary,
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

    // Consume single-use approval right before executing
    if (matchingApproval) {
      const consumed = this.approvalService.consumeApproval(matchingApproval.id);
      if (!consumed) {
        return {
          status: 'DENIED',
          code: 'APPROVAL_ALREADY_USED',
          reason: `Approval "${matchingApproval.id}" was already consumed.`,
        };
      }
      await this.store.appendEvent({
        id: `evt_appr_used_${Date.now()}_${++this.seq}`,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'APPROVAL_CONSUMED',
        safePayload: { approvalId: matchingApproval.id, toolName: input.toolName },
        createdAt: nowIso,
      });
    }

    // Reserve tool-call budget slot
    this.taskToolCounts.set(taskKey, taskCount + 1);
    this.runToolCounts.set(run.id, runCount + 1);

    // Hybrid dispatch: server Git proxy vs client IndexedDB workstation
    if (decision.tool.executionTarget === 'client_indexeddb') {
      const requestId = `ctool_${Date.now()}_${++this.seq}`;
      const nonce = generateNonce();
      const pending: PendingClientToolRequest = {
        requestId,
        nonce,
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        ownerId: input.ownerId,
        toolName: input.toolName,
        arguments: redactToolArgumentsForDisplay(input.arguments),
        createdAt: nowIso,
        expiresAtMs: Date.parse(nowIso) + this.clientRequestTtlMs,
      };
      this.pendingClient.set(requestId, pending);
      await this.store.appendEvent({
        id: `evt_ctool_${Date.now()}_${++this.seq}`,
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

    const startedMs = Date.now();
    const exec = await this.serverExecutor(input.toolName, input.arguments, {
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      ownerId: input.ownerId,
    });
    const durationMs = Math.max(0, Date.now() - startedMs);

    const safeResult = redactForPersistence(exec.result ?? (exec.error ? { error: exec.error } : null));
    const safeSummary = redactForPersistence(exec.summary || (exec.ok ? `${input.toolName} completed.` : `${input.toolName} failed.`));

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

    await this.store.appendEvent({
      id: `evt_tool_${Date.now()}_${++this.seq}`,
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'TOOL_EXECUTED',
      safePayload: {
        toolName: input.toolName,
        target: 'server_git_proxy',
        ok: exec.ok,
        durationMs,
        evidenceId: ev.ok ? ev.evidence.id : null,
      },
      createdAt: nowIso,
    });

    return {
      status: 'EXECUTED',
      toolName: input.toolName,
      ok: exec.ok,
      summary: safeSummary,
      result: safeResult,
      evidenceId: ev.ok ? ev.evidence.id : null,
      durationMs,
    };
  }

  async submitClientToolResult(
    submission: ClientToolResultSubmission,
  ): Promise<
    | { ok: true; evidenceId: string | null; summary: string; result: unknown }
    | { ok: false; code: string; reason: string }
  > {
    const nowIso = submission.nowIso ?? new Date().toISOString();
    const pending = this.pendingClient.get(submission.requestId);
    if (!pending) {
      return {
        ok: false,
        code: 'UNKNOWN_OR_COMPLETED_REQUEST',
        reason: `Client tool request "${submission.requestId}" not found or already completed.`,
      };
    }
    if (pending.ownerId !== submission.ownerId || pending.runId !== submission.runId) {
      return {
        ok: false,
        code: 'REQUEST_SCOPE_MISMATCH',
        reason: 'Client tool result does not match request owner/run.',
      };
    }
    if (pending.nonce !== submission.nonce) {
      return {
        ok: false,
        code: 'INVALID_NONCE',
        reason: 'Client tool result nonce verification failed.',
      };
    }
    const nowMs = Date.parse(nowIso);
    if (Number.isFinite(nowMs) && nowMs > pending.expiresAtMs) {
      this.pendingClient.delete(submission.requestId);
      return {
        ok: false,
        code: 'REQUEST_EXPIRED',
        reason: `Client tool request "${submission.requestId}" expired.`,
      };
    }

    // Consume pending request immediately to block replay attacks
    this.pendingClient.delete(submission.requestId);

    const safeResult = redactForPersistence(
      submission.result ?? (submission.error ? { error: submission.error } : null),
    );
    const safeSummary = redactForPersistence(
      submission.summary || (submission.ok ? `${pending.toolName} completed.` : `${pending.toolName} failed.`),
    );

    const ev = await this.evidenceStore.record({
      runId: pending.runId,
      taskId: pending.taskId,
      agentId: pending.agentId,
      evidenceType: 'TOOL_OUTPUT',
      sourceTool: pending.toolName,
      sourceReference: submission.sourceReference ?? null,
      summary: safeSummary,
      payload: safeResult,
      confidence: submission.ok ? 'CONFIRMED' : 'LOW',
      nowIso,
    });

    await this.store.appendEvent({
      id: `evt_ctool_done_${Date.now()}_${++this.seq}`,
      runId: pending.runId,
      taskId: pending.taskId,
      agentId: pending.agentId,
      eventType: 'TOOL_EXECUTED',
      safePayload: {
        requestId: pending.requestId,
        toolName: pending.toolName,
        target: 'client_indexeddb',
        ok: submission.ok,
        durationMs: submission.durationMs ?? 0,
        evidenceId: ev.ok ? ev.evidence.id : null,
      },
      createdAt: nowIso,
    });

    return {
      ok: true,
      evidenceId: ev.ok ? ev.evidence.id : null,
      summary: safeSummary,
      result: safeResult,
    };
  }

  listPendingClientRequests(runId: string, ownerId: string): PendingClientToolRequest[] {
    return Array.from(this.pendingClient.values())
      .filter((r) => r.runId === runId && r.ownerId === ownerId)
      .map((r) => ({ ...r }));
  }
}
