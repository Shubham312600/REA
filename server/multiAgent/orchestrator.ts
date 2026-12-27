import {
  ApprovalService,
  CORE_AGENT_IDS,
  DEFAULT_RUN_BUDGET,
  aggregateRunTiming,
  claimNextReadyTasks,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  formatDuration,
  isTerminalRunStatus,
  isTerminalTaskStatus,
  recordTaskCompleted,
  recordTaskPaused,
  recordTaskStarted,
  selectAgentsForRequest,
  transitionRunStatus,
  validateCreateRunRequest,
  validatePlanForExecution,
  validateReviewResult,
  validateTestResult,
  type AgentId,
  type AgentMessage,
  type ApprovalRecord,
  type CheckpointRecord,
  type EvidenceRecord,
  type LeadPlan,
  type RunRecord,
  type TaskRecord,
} from '../../src/features/ai/multiAgent/index.ts';
import { REA_AI_MODEL } from '../../src/features/ai/reaAgentTools.ts';
import { buildAgentTurnContext } from './contextBuilder.ts';
import { EvidenceStore } from './evidenceStore.ts';
import {
  invokeAgentTurn,
  type AgentTurnInvocationFailure,
  type AgentTurnInvocationInput,
  type AgentTurnInvocationOutput,
} from './geminiAdapter.ts';
import { AgentMessageBus } from './messageBus.ts';
import { ResumableRunner } from './resumableRunner.ts';
import { CentralToolBroker, type ServerToolExecutor } from './toolBroker.ts';
import {
  createMultiAgentStore,
  redactForPersistence,
  type MultiAgentStore,
  type MultiAgentStoreInfo,
} from './store/index.ts';

export type AgentTurnInvoker = (
  input: AgentTurnInvocationInput,
) => Promise<AgentTurnInvocationOutput | AgentTurnInvocationFailure>;

export interface OrchestratorOptions {
  store?: MultiAgentStore;
  approvalService?: ApprovalService;
  serverToolExecutor?: ServerToolExecutor;
  agentInvoker?: AgentTurnInvoker;
  modelName?: string;
  workerId?: string;
}

export interface RunSnapshot {
  run: RunRecord;
  tasks: TaskRecord[];
  messages: AgentMessage[];
  evidence: EvidenceRecord[];
  approvals: ApprovalRecord[];
  events: Awaited<ReturnType<MultiAgentStore['listEvents']>>;
  latestCheckpoint: CheckpointRecord | null;
  storeInfo: MultiAgentStoreInfo;
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

function safeSnippet(value: unknown, maxChars: number): string {
  const redacted = redactForPersistence(value);
  const raw = typeof redacted === 'string' ? redacted : JSON.stringify(redacted, null, 2);
  if (!raw) return '';
  return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n… [truncated ${raw.length - maxChars} chars]` : raw;
}

function extractLiveStepEvents(steps: unknown[]): Array<{
  eventType: 'AGENT_THOUGHT' | 'AGENT_TOOL_CALL' | 'AGENT_TOOL_RESULT';
  safePayload: Record<string, unknown>;
}> {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const out: Array<{
    eventType: 'AGENT_THOUGHT' | 'AGENT_TOOL_CALL' | 'AGENT_TOOL_RESULT';
    safePayload: Record<string, unknown>;
  }> = [];

  for (const rawStep of steps) {
    if (out.length >= 24) break;
    if (!rawStep || typeof rawStep !== 'object') continue;
    const step = rawStep as Record<string, unknown>;
    const stepType = typeof step['type'] === 'string' ? step['type'] : '';

    if (stepType === 'thought') {
      const summaryArr = Array.isArray(step['summary']) ? step['summary'] : [];
      const text = summaryArr
        .map((s) =>
          s && typeof s === 'object' && typeof (s as Record<string, unknown>)['text'] === 'string'
            ? ((s as Record<string, unknown>)['text'] as string)
            : '',
        )
        .join('')
        .trim();
      if (text) {
        out.push({
          eventType: 'AGENT_THOUGHT',
          safePayload: { text: safeSnippet(text, 2000) },
        });
      }
      continue;
    }

    if (stepType === 'function_call') {
      const name = typeof step['name'] === 'string' ? step['name'] : 'unknown_tool';
      const args = step['arguments'] ?? step['args'] ?? {};
      out.push({
        eventType: 'AGENT_TOOL_CALL',
        safePayload: {
          toolName: name,
          argumentsPreview: safeSnippet(args, 2400),
        },
      });
      continue;
    }

    if (stepType === 'function_result') {
      const name = typeof step['name'] === 'string' ? step['name'] : 'unknown_tool';
      const result = step['result'] ?? step['output'] ?? '';
      out.push({
        eventType: 'AGENT_TOOL_RESULT',
        safePayload: {
          toolName: name,
          resultPreview: safeSnippet(result, 2400),
        },
      });
      continue;
    }

    if (stepType === 'model_output' && Array.isArray(step['content'])) {
      for (const block of step['content']) {
        if (out.length >= 24) break;
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b['type'] === 'function_call') {
          out.push({
            eventType: 'AGENT_TOOL_CALL',
            safePayload: {
              toolName: typeof b['name'] === 'string' ? b['name'] : 'unknown_tool',
              argumentsPreview: safeSnippet(b['arguments'] ?? b['args'] ?? {}, 2400),
            },
          });
        }
      }
    }
  }
  return out;
}

/**
 * Deterministic multi-agent orchestrator coordinating Lead, Developer, Reviewer,
 * Research, and Testing agents across validated DAG plans, message bus, evidence
 * store, central tool broker, single-use approvals, checkpoints, and timing metrics.
 */
export class MultiAgentOrchestrator {
  readonly store: MultiAgentStore;
  readonly approvals: ApprovalService;
  readonly messageBus: AgentMessageBus;
  readonly evidenceStore: EvidenceStore;
  readonly toolBroker: CentralToolBroker;
  readonly resumableRunner: ResumableRunner;

  private readonly agentInvoker: AgentTurnInvoker;
  private readonly modelName: string;
  private readonly workerId: string;
  private readonly reviewCyclesByRun = new Map<string, number>();
  private seq = 0;

  constructor(opts: OrchestratorOptions = {}) {
    this.store = opts.store ?? createMultiAgentStore();
    this.approvals = opts.approvalService ?? new ApprovalService();
    this.messageBus = new AgentMessageBus(this.store);
    this.evidenceStore = new EvidenceStore(this.store);
    this.toolBroker = new CentralToolBroker(
      this.store,
      this.evidenceStore,
      this.approvals,
      opts.serverToolExecutor,
    );
    this.resumableRunner = new ResumableRunner(this.store);
    this.agentInvoker = opts.agentInvoker ?? invokeAgentTurn;
    this.modelName = opts.modelName ?? REA_AI_MODEL;
    this.workerId = opts.workerId ?? 'rea_orchestrator_1';
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  async createRun(input: {
    ownerId: string;
    request: unknown;
    nowIso?: string;
  }): Promise<
    | { ok: true; run: RunRecord; selectedAgents: AgentId[]; selectionReason: string }
    | { ok: false; errors: string[] }
  > {
    if (!input.ownerId.trim()) {
      return { ok: false, errors: ['Authenticated ownerId is required.'] };
    }
    const validated = validateCreateRunRequest(input.request);
    if (!validated.ok) return validated;

    const req = validated.value;
    const nowIso = input.nowIso ?? new Date().toISOString();
    const runId = this.nextId('run');
    const selection = selectAgentsForRequest({
      userRequest: req.input,
      agentMode: req.agentMode,
      hasActiveProject: req.projectId !== null,
      preferences: req.preferences,
    });

    const run: RunRecord = {
      id: runId,
      ownerId: input.ownerId.trim(),
      projectId: req.projectId,
      status: 'CREATED',
      userRequest: req.input,
      autonomyLevel: req.autonomyLevel,
      agentMode: req.agentMode,
      modelName: this.modelName,
      preferences: {
        includeResearch: req.preferences?.includeResearch ?? true,
        includeIndependentReview: req.preferences?.includeIndependentReview ?? true,
        runAvailableTests: req.preferences?.runAvailableTests ?? true,
      },
      budget: {
        ...DEFAULT_RUN_BUDGET,
        ...req.budgetOverrides,
      },
      timing: createEmptyRunTimingSummary(runId),
      finalSummary: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
      lastCheckpointId: null,
    };

    const saved = await this.store.createRun(run);
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: saved.id,
      taskId: null,
      agentId: 'lead',
      eventType: 'RUN_CREATED',
      safePayload: {
        autonomyLevel: saved.autonomyLevel,
        agentMode: saved.agentMode,
        selectedAgents: selection.selectedAgents,
        selectionReason: selection.reason,
        unlimitedDuration: saved.budget.maxRunDurationMs === null,
      },
      createdAt: nowIso,
    });

    return {
      ok: true,
      run: saved,
      selectedAgents: selection.selectedAgents,
      selectionReason: selection.reason,
    };
  }

  private buildDeterministicPlan(run: RunRecord, selectedAgents: readonly AgentId[]): LeadPlan {
    const tasks: LeadPlan['tasks'] = [];
    const wantsMutation = run.autonomyLevel >= 2 && /\b(fix|patch|edit|update|refactor|implement|add|remove)\b/i.test(run.userRequest);

    if (selectedAgents.includes('developer')) {
      tasks.push({
        taskId: 'task_dev_inspect',
        agent: 'developer',
        title: wantsMutation ? 'Investigate & Prepare Changes' : 'Inspect Project & Findings',
        objective: run.userRequest,
        dependsOn: [],
        priority: 'high',
        readOnly: !wantsMutation,
        requiresApproval: wantsMutation && run.autonomyLevel === 3,
      });
    } else {
      tasks.push({
        taskId: 'task_lead_answer',
        agent: 'lead',
        title: 'Analyze & Respond',
        objective: run.userRequest,
        dependsOn: [],
        priority: 'high',
        readOnly: true,
      });
    }

    if (selectedAgents.includes('research')) {
      tasks.push({
        taskId: 'task_research',
        agent: 'research',
        title: 'Technical & Compatibility Research',
        objective: `Research Android SDK/API compatibility and constraints relevant to: ${run.userRequest.slice(0, 300)}`,
        dependsOn: [],
        priority: 'normal',
        readOnly: true,
      });
    }

    const devId = tasks.find((t) => t.agent === 'developer')?.taskId;
    if (selectedAgents.includes('reviewer') && devId) {
      tasks.push({
        taskId: 'task_review',
        agent: 'reviewer',
        title: 'Independent Review & Challenge',
        objective: 'Independently verify findings, diffs, side effects, and missing checks.',
        dependsOn: [devId],
        priority: 'high',
        readOnly: true,
      });
    }

    if (selectedAgents.includes('testing') && devId) {
      const reviewId = tasks.find((t) => t.agent === 'reviewer')?.taskId;
      tasks.push({
        taskId: 'task_testing',
        agent: 'testing',
        title: 'Verification & Test Evidence',
        objective: 'Plan and execute available checks and report truthful PASSED/FAILED/NOT_RUN status.',
        dependsOn: reviewId ? [devId, reviewId] : [devId],
        priority: 'normal',
        readOnly: true,
      });
    }

    return {
      runId: run.id,
      goal: run.userRequest.slice(0, 500),
      projectId: run.projectId,
      tasks,
    };
  }

  private async setRunStatus(run: RunRecord, nextStatus: RunRecord['status'], nowIso: string): Promise<RunRecord> {
    if (run.status === nextStatus) return run;
    const tx = transitionRunStatus(run.status, nextStatus, 'orchestrator');
    if (!tx.ok) return run;
    const updated = await this.store.updateRun(run.id, {
      status: tx.status,
      updatedAt: nowIso,
      completedAt: isTerminalRunStatus(tx.status) ? nowIso : run.completedAt,
    });
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: null,
      agentId: 'lead',
      eventType: `RUN_STATUS_${tx.status}`,
      safePayload: { from: run.status, to: tx.status },
      createdAt: nowIso,
    });
    return updated ?? { ...run, status: tx.status };
  }

  /**
   * Drives a run through planning, validation, parallel task execution,
   * independent review/revision loops, testing gate, and final report.
   * Stops cleanly on PAUSED (quota/approval) or terminal completion.
   */
  async executeRun(input: {
    ownerId: string;
    runId: string;
    nowIso?: string;
    maxIterations?: number;
  }): Promise<{ ok: true; snapshot: RunSnapshot } | { ok: false; error: string }> {
    const startNow = input.nowIso ?? new Date().toISOString();
    let run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) {
      return { ok: false, error: `Run "${input.runId}" not found or unauthorized.` };
    }

    if (run.status === 'CREATED') {
      run = await this.setRunStatus(run, 'PLANNING', startNow);
      const selection = selectAgentsForRequest({
        userRequest: run.userRequest,
        agentMode: run.agentMode,
        hasActiveProject: run.projectId !== null,
        preferences: run.preferences,
      });

      const rawPlan = this.buildDeterministicPlan(run, selection.selectedAgents);
      run = await this.setRunStatus(run, 'PLAN_VALIDATION', startNow);

      const validatedPlan = validatePlanForExecution(rawPlan, {
        expectedRunId: run.id,
        autonomyLevel: run.autonomyLevel,
        budget: run.budget,
      });
      if (!validatedPlan.ok) {
        await this.setRunStatus(run, 'FAILED', startNow);
        const snap = await this.getRunSnapshot({ ownerId: input.ownerId, runId: run.id });
        return snap ? { ok: true, snapshot: snap } : { ok: false, error: validatedPlan.errors.join('; ') };
      }

      const taskRecords: TaskRecord[] = validatedPlan.plan.tasks.map((t) => ({
        taskId: t.taskId,
        runId: run!.id,
        projectId: validatedPlan.plan.projectId,
        title: t.title,
        objective: t.objective,
        assignedAgent: t.agent,
        priority: t.priority,
        dependsOn: t.dependsOn,
        status: 'READY',
        inputEvidenceIds: [],
        outputEvidenceIds: [],
        createdAt: startNow,
        updatedAt: startNow,
        attemptCount: 0,
        maxAttempts: run!.budget.maxTaskAttempts,
        timeoutAt: null,
        requiresApproval: Boolean(t.requiresApproval),
        readOnly: t.readOnly,
        timing: createEmptyTaskTiming(startNow),
      }));

      await this.store.upsertTasks(taskRecords);
      run = await this.setRunStatus(run, 'EXECUTING', startNow);
      await this.resumableRunner.saveCheckpoint(run.id, { phase: 'EXECUTING' }, startNow);
    }

    const maxIterations = Math.max(1, input.maxIterations ?? 40);
    const unresolvedIssues: string[] = [];
    let partialReasons: string[] = [];

    for (let iter = 0; iter < maxIterations; iter += 1) {
      const nowIso = new Date().toISOString();
      const latestRun = await this.store.getRun(run.id, input.ownerId);
      if (!latestRun) return { ok: false, error: 'Run disappeared.' };
      run = latestRun;
      if (isTerminalRunStatus(run.status) || run.status === 'PAUSED' || run.status === 'WAITING_FOR_APPROVAL') {
        break;
      }

      const tasks = await this.store.listTasks(run.id);
      const batch = claimNextReadyTasks({
        tasks,
        activeLeases: [],
        budget: run.budget,
        nowMs: Date.parse(nowIso),
        workerId: this.workerId,
      });

      if (batch.claimed.length === 0) {
        const allTerminal = tasks.every((t) => isTerminalTaskStatus(t.status));
        if (allTerminal) {
          break;
        }
        // Unresolved blocked dependencies
        partialReasons.push('One or more tasks remained blocked by unmet dependencies.');
        break;
      }

      // Execute ready independent tasks concurrently within budget
      const outcomes = await Promise.all(
        batch.claimed.map((task) => this.executeSingleTask(run!, task)),
      );

      let pausedForQuota: { retryAfterSeconds: number | null; message: string } | null = null;
      for (const outcome of outcomes) {
        if (outcome.quotaPaused) {
          pausedForQuota = outcome.quotaPaused;
        }
        if (outcome.partialReason) {
          partialReasons.push(outcome.partialReason);
        }
        if (outcome.unresolvedIssue) {
          unresolvedIssues.push(outcome.unresolvedIssue);
        }
      }

      if (pausedForQuota) {
        await this.resumableRunner.pauseRun({
          runId: run.id,
          reason: 'QUOTA_EXHAUSTED',
          retryAfterSeconds: pausedForQuota.retryAfterSeconds ?? 60,
          state: { phase: 'EXECUTING', notes: pausedForQuota.message },
          nowIso,
        });
        break;
      }

      await this.resumableRunner.saveCheckpoint(
        run.id,
        {
          phase: 'EXECUTING',
          completedTaskIds: (await this.store.listTasks(run.id))
            .filter((t) => t.status === 'COMPLETED')
            .map((t) => t.taskId),
        },
        nowIso,
      );
    }

    const afterRun = await this.store.getRun(run.id, input.ownerId);
    if (afterRun && !isTerminalRunStatus(afterRun.status) && afterRun.status !== 'PAUSED' && afterRun.status !== 'WAITING_FOR_APPROVAL') {
      const finalNow = new Date().toISOString();
      const finalizing = await this.setRunStatus(afterRun, 'FINALIZING', finalNow);
      const allTasks = await this.store.listTasks(run.id);
      const failedTasks = allTasks.filter((t) => t.status === 'FAILED');
      const allEvidence = await this.evidenceStore.listByRun(run.id, 200);

      for (const f of failedTasks) {
        partialReasons.push(`Task "${f.title}" (${f.assignedAgent}) failed: ${f.lastError ?? 'unknown error'}`);
      }

      // Deduplicate reasons
      partialReasons = Array.from(new Set(partialReasons));
      const finalStatus = partialReasons.length > 0 ? 'PARTIAL' : 'COMPLETED';
      const timing = aggregateRunTiming(run.id, run.createdAt, finalNow, allTasks, finalNow);

      const agentTimingLines = CORE_AGENT_IDS.filter((id) => timing.perAgent[id].taskCount > 0).map(
        (id) => {
          const s = timing.perAgent[id];
          return `- ${s.displayName}: ${formatDuration(s.totalActiveDurationMs)} (${s.completedCount}/${s.taskCount} tasks completed)`;
        },
      );

      const summaryParts = [
        `## Run Outcome: ${finalStatus}`,
        `Total wall-clock time: ${formatDuration(timing.totalElapsedMs)} | Active agent work: ${formatDuration(timing.totalActiveAgentMs)}`,
        '',
        '### Agent Time Tracker',
        ...(agentTimingLines.length > 0 ? agentTimingLines : ['- No agent tasks executed.']),
        '',
        `### Recorded Evidence (${allEvidence.length})`,
        ...allEvidence.slice(-10).map((e) => `- [${e.agentId} | ${e.evidenceType}] ${e.summary.slice(0, 220)}`),
      ];

      if (unresolvedIssues.length > 0) {
        summaryParts.push('', '### Unresolved Review Objections', ...unresolvedIssues.map((u) => `- ${u}`));
      }
      if (partialReasons.length > 0) {
        summaryParts.push('', '### Incomplete / Partial Reasons', ...partialReasons.map((r) => `- ${r}`));
      }

      await this.store.updateRun(run.id, {
        timing,
        finalSummary: summaryParts.join('\n'),
        updatedAt: finalNow,
      });
      await this.setRunStatus(finalizing, finalStatus, finalNow);
      await this.resumableRunner.saveCheckpoint(run.id, { phase: finalStatus }, finalNow);
    }

    const snapshot = await this.getRunSnapshot({ ownerId: input.ownerId, runId: run.id });
    return snapshot ? { ok: true, snapshot } : { ok: false, error: 'Failed to load run snapshot.' };
  }

  private async executeSingleTask(
    run: RunRecord,
    task: TaskRecord,
  ): Promise<{
    quotaPaused?: { retryAfterSeconds: number | null; message: string };
    partialReason?: string;
    unresolvedIssue?: string;
  }> {
    const startIso = new Date().toISOString();
    const startedTiming = recordTaskStarted(task.timing, startIso);
    const runningTask =
      (await this.store.updateTask(run.id, task.taskId, {
        status: 'RUNNING',
        attemptCount: startedTiming.attemptCount,
        timing: startedTiming,
        updatedAt: startIso,
      })) ?? { ...task, status: 'RUNNING', timing: startedTiming };

    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'TASK_STARTED',
      safePayload: { title: task.title, attempt: startedTiming.attemptCount },
      createdAt: startIso,
    });

    const evidenceRecords = await this.evidenceStore.listByRun(run.id, 100);
    const inboxMessages = await this.messageBus.getInbox(run.id, task.assignedAgent, { limit: 30 });
    const ctx = buildAgentTurnContext({
      agentId: task.assignedAgent,
      run,
      task: runningTask,
      evidenceRecords,
      inboxMessages,
    });

    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'AGENT_TURN_STARTED',
      safePayload: {
        title: task.title,
        objective: safeSnippet(task.objective, 400),
        promptPreview: safeSnippet(ctx.contextText, 1800),
        attempt: startedTiming.attemptCount,
        model: this.modelName,
      },
      createdAt: startIso,
    });

    const invocation = await this.agentInvoker({
      agentId: task.assignedAgent,
      inputText: ctx.contextText,
      perCallTimeoutMs: run.budget.perCallTimeoutMs,
    });

    const finishIso = new Date().toISOString();

    if (!invocation.ok) {
      if (invocation.error.pauseForQuota) {
        const pausedTiming = recordTaskPaused(runningTask.timing, finishIso);
        await this.store.updateTask(run.id, task.taskId, {
          status: 'READY',
          timing: pausedTiming,
          lastError: invocation.error.message,
          updatedAt: finishIso,
        });
        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          eventType: 'AGENT_QUOTA_PAUSE',
          safePayload: {
            message: invocation.error.message,
            retryAfterSeconds: invocation.error.retryAfterSeconds,
          },
          createdAt: finishIso,
        });
        return {
          quotaPaused: {
            retryAfterSeconds: invocation.error.retryAfterSeconds,
            message: invocation.error.message,
          },
        };
      }

      const failedTiming = recordTaskCompleted(runningTask.timing, finishIso);
      await this.store.updateTask(run.id, task.taskId, {
        status: 'FAILED',
        timing: failedTiming,
        lastError: invocation.error.message,
        updatedAt: finishIso,
      });
      await this.store.appendEvent({
        id: this.nextId('evt'),
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'TASK_FAILED',
        safePayload: {
          error: invocation.error.message,
          code: invocation.error.code,
          durationMs: failedTiming.activeDurationMs,
        },
        createdAt: finishIso,
      });
      return { partialReason: `${task.assignedAgent} task "${task.title}" failed: ${invocation.error.message}` };
    }

    const doneTiming = recordTaskCompleted(runningTask.timing, finishIso);
    const text = invocation.text || `${task.assignedAgent} completed task "${task.title}".`;

    const stepEvents = extractLiveStepEvents(invocation.steps);
    for (const stepEvt of stepEvents) {
      await this.store.appendEvent({
        id: this.nextId('evt'),
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: stepEvt.eventType,
        safePayload: stepEvt.safePayload,
        createdAt: finishIso,
      });
    }

    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'AGENT_CODE_OUTPUT',
      safePayload: {
        title: task.title,
        model: invocation.model,
        credentialSource: invocation.credentialSource,
        durationMs: invocation.durationMs,
        toolsAvailableCount: Array.isArray(invocation.allowedToolsSent)
          ? invocation.allowedToolsSent.length
          : 0,
        output: safeSnippet(text, 6000),
      },
      createdAt: finishIso,
    });

    await this.evidenceStore.record({
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      evidenceType:
        task.assignedAgent === 'reviewer'
          ? 'REVIEW_DECISION'
          : task.assignedAgent === 'testing'
            ? 'TEST_RESULT'
            : task.assignedAgent === 'research'
              ? 'RESEARCH_REFERENCE'
              : 'FINDING',
      sourceTool: null,
      sourceReference: run.projectId,
      summary: text.slice(0, 600),
      payload: { text, model: invocation.model, durationMs: invocation.durationMs },
      confidence: task.assignedAgent === 'developer' ? 'MEDIUM' : 'HIGH',
      nowIso: finishIso,
    });

    await this.messageBus.publish({
      runId: run.id,
      taskId: task.taskId,
      fromAgent: task.assignedAgent,
      toAgent: 'lead',
      messageType:
        task.assignedAgent === 'reviewer'
          ? 'REVIEW_RESULT'
          : task.assignedAgent === 'testing'
            ? 'TEST_RESULT'
            : task.assignedAgent === 'research'
              ? 'RESEARCH_RESULT'
              : 'TASK_COMPLETED',
      payload: { summary: text.slice(0, 1200) },
      nowIso: finishIso,
    });

    await this.store.updateTask(run.id, task.taskId, {
      status: 'COMPLETED',
      timing: doneTiming,
      updatedAt: finishIso,
    });
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'TASK_COMPLETED',
      safePayload: {
        title: task.title,
        activeDurationMs: doneTiming.activeDurationMs,
        queueWaitMs: doneTiming.queueWaitMs,
      },
      createdAt: finishIso,
    });

    // Review loop handling
    if (task.assignedAgent === 'reviewer') {
      const parsed = tryParseJson(text);
      const revCheck = parsed ? validateReviewResult(parsed) : null;
      if (revCheck?.ok) {
        if (revCheck.value.decision === 'REQUEST_CHANGES') {
          const used = this.reviewCyclesByRun.get(run.id) ?? 0;
          if (used < run.budget.maxReviewCycles) {
            this.reviewCyclesByRun.set(run.id, used + 1);
            const revTaskId = this.nextId('task_dev_rev');
            const reReviewId = this.nextId('task_re_review');
            const devRev: TaskRecord = {
              taskId: revTaskId,
              runId: run.id,
              projectId: run.projectId,
              title: `Address Review Objections (Cycle ${used + 1})`,
              objective: `Address reviewer findings: ${revCheck.value.summary}`,
              assignedAgent: 'developer',
              priority: 'high',
              dependsOn: [task.taskId],
              status: 'READY',
              inputEvidenceIds: [],
              outputEvidenceIds: [],
              createdAt: finishIso,
              updatedAt: finishIso,
              attemptCount: 0,
              maxAttempts: run.budget.maxTaskAttempts,
              timeoutAt: null,
              requiresApproval: false,
              readOnly: run.autonomyLevel < 2,
              timing: createEmptyTaskTiming(finishIso),
            };
            const reReview: TaskRecord = {
              taskId: reReviewId,
              runId: run.id,
              projectId: run.projectId,
              title: `Re-Review Revision (Cycle ${used + 1})`,
              objective: 'Re-verify revised findings/changes independently.',
              assignedAgent: 'reviewer',
              priority: 'high',
              dependsOn: [revTaskId],
              status: 'READY',
              inputEvidenceIds: [],
              outputEvidenceIds: [],
              createdAt: finishIso,
              updatedAt: finishIso,
              attemptCount: 0,
              maxAttempts: run.budget.maxTaskAttempts,
              timeoutAt: null,
              requiresApproval: false,
              readOnly: true,
              timing: createEmptyTaskTiming(finishIso),
            };
            await this.store.upsertTasks([devRev, reReview]);

            // Update pending testing tasks to wait for re-review
            const existing = await this.store.listTasks(run.id);
            for (const t of existing) {
              if (t.assignedAgent === 'testing' && !isTerminalTaskStatus(t.status) && t.status === 'READY') {
                await this.store.updateTask(run.id, t.taskId, {
                  dependsOn: Array.from(new Set([...t.dependsOn, reReviewId])),
                  updatedAt: finishIso,
                });
              }
            }
            return {};
          }
          return {
            partialReason: `Review cycle limit (${run.budget.maxReviewCycles}) reached with unresolved REQUEST_CHANGES.`,
            unresolvedIssue: revCheck.value.summary,
          };
        }
        if (revCheck.value.decision === 'REJECT' || revCheck.value.decision === 'NEEDS_EVIDENCE') {
          return {
            partialReason: `Reviewer returned ${revCheck.value.decision}: ${revCheck.value.summary}`,
            unresolvedIssue: revCheck.value.summary,
          };
        }
      }
    }

    // Truthful testing gate handling
    if (task.assignedAgent === 'testing') {
      const parsed = tryParseJson(text);
      const testCheck = parsed ? validateTestResult(parsed) : null;
      if (testCheck?.ok) {
        if (testCheck.value.status !== 'PASSED') {
          const reasons = testCheck.value.tests
            .filter((t) => t.status !== 'PASSED')
            .map((t) => `${t.name}: ${t.status}${t.reason ? ` (${t.reason})` : ''}`);
          return {
            partialReason:
              reasons.length > 0
                ? `Testing status ${testCheck.value.status}: ${reasons.join('; ')}`
                : `Testing status ${testCheck.value.status}.`,
          };
        }
      }
    }

    return {};
  }

  async approveAction(input: {
    ownerId: string;
    runId: string;
    approvalId: string;
    userId: string;
    nowIso?: string;
  }) {
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    const res = this.approvals.approve(input.approvalId, input.userId, input.nowIso);
    if (!res.ok) return res;
    await this.store.upsertApproval(res.approval);
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: res.approval.taskId,
      agentId: null,
      eventType: 'APPROVAL_GRANTED',
      safePayload: { approvalId: res.approval.id, toolName: res.approval.toolName },
      createdAt: input.nowIso ?? new Date().toISOString(),
    });
    return res;
  }

  async rejectAction(input: {
    ownerId: string;
    runId: string;
    approvalId: string;
    userId: string;
    nowIso?: string;
  }) {
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    const res = this.approvals.reject(input.approvalId, input.userId, input.nowIso);
    if (!res.ok) return res;
    await this.store.upsertApproval(res.approval);
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: res.approval.taskId,
      agentId: null,
      eventType: 'APPROVAL_REJECTED',
      safePayload: { approvalId: res.approval.id, toolName: res.approval.toolName },
      createdAt: input.nowIso ?? new Date().toISOString(),
    });
    return res;
  }

  async cancelRun(input: { ownerId: string; runId: string; nowIso?: string }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    if (isTerminalRunStatus(run.status)) {
      return { ok: false as const, reason: `Run is already ${run.status}.` };
    }
    const tasks = await this.store.listTasks(run.id);
    for (const t of tasks) {
      if (!isTerminalTaskStatus(t.status)) {
        await this.store.updateTask(run.id, t.taskId, {
          status: 'CANCELLED',
          updatedAt: nowIso,
        });
      }
    }
    const updatedTasks = await this.store.listTasks(run.id);
    const timing = aggregateRunTiming(run.id, run.createdAt, nowIso, updatedTasks, nowIso);
    await this.store.updateRun(run.id, { timing, updatedAt: nowIso });
    const cancelled = await this.setRunStatus(run, 'CANCELLED', nowIso);
    return { ok: true as const, run: cancelled };
  }

  async retryTask(input: { ownerId: string; runId: string; taskId: string; nowIso?: string }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    const task = await this.store.getTask(run.id, input.taskId);
    if (!task) return { ok: false as const, reason: 'Task not found.' };
    if (task.status !== 'FAILED') {
      return { ok: false as const, reason: `Only FAILED tasks can be retried (current: ${task.status}).` };
    }
    const nextMaxAttempts = Math.min(5, Math.max(task.maxAttempts, task.attemptCount + 1));
    const updated = await this.store.updateTask(run.id, task.taskId, {
      status: 'READY',
      maxAttempts: nextMaxAttempts,
      lastError: undefined,
      updatedAt: nowIso,
    });
    return { ok: true as const, task: updated! };
  }

  async resumeAndExecute(input: { ownerId: string; runId: string; nowIso?: string }) {
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, error: 'Run not found or unauthorized.' };
    const resumed = await this.resumableRunner.resumeRun(run.id, undefined, input.nowIso);
    if (!resumed.ok) return { ok: false as const, error: resumed.reason };
    return this.executeRun({ ownerId: input.ownerId, runId: run.id, nowIso: input.nowIso });
  }

  async getRunSnapshot(input: { ownerId: string; runId: string }): Promise<RunSnapshot | null> {
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return null;
    const [tasks, messages, evidence, approvals, events, latestCheckpoint] = await Promise.all([
      this.store.listTasks(run.id),
      this.store.listMessages(run.id, 200),
      this.evidenceStore.listByRun(run.id, 200),
      this.store.listApprovals(run.id),
      this.store.listEvents(run.id, undefined, 500),
      this.store.getLatestCheckpoint(run.id),
    ]);
    return {
      run: {
        ...run,
        timing: aggregateRunTiming(run.id, run.createdAt, run.completedAt, tasks),
      },
      tasks,
      messages,
      evidence,
      approvals,
      events,
      latestCheckpoint,
      storeInfo: this.store.getInfo(),
    };
  }
}
