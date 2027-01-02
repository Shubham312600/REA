import {
  ApprovalService,
  CORE_AGENT_IDS,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_RUN_BUDGET,
  LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS,
  aggregateRunTiming,
  claimNextReadyTasks,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  evaluateIndependentReviewerGate,
  evaluateTaskCompletionEvidence,
  formatDuration,
  formatStagePlanSummary,
  getAgentDefinition,
  inferEditFlagsFromRequestText,
  isHumanApproverId,
  isTerminalRunStatus,
  isTerminalTaskStatus,
  readWorkforceFeatureFlagsFromEnv,
  planCodespaceRebuildStages,
  recordTaskCompleted,
  recordTaskPaused,
  recordTaskStarted,
  resolveRebuildRoute,
  selectAgentsForRequest,
  transitionRunStatus,
  validateCreateRunRequest,
  validatePlanForExecution,
  validateReviewResult,
  validateTestResult,
  type AgentId,
  type AgentMessage,
  type ApprovalRecord,
  type AuditAction,
  type AuditActorType,
  type AuditOutcome,
  type CheckpointRecord,
  type EffectiveWorkforceFlags,
  type EvidenceRecord,
  type LeadPlan,
  type ObservedToolExecution,
  type RunRecord,
  type SpecialistRoleId,
  type TaskRecord,
} from '../../src/features/ai/multiAgent/index.ts';
import { REA_AI_MODEL } from '../../src/features/ai/reaAgentTools.ts';
import { buildAgentTurnContext } from './contextBuilder.ts';
import { EvidenceStore } from './evidenceStore.ts';
import { WorkerPoolManager } from './workerPoolManager.ts';
import { DynamicTaskAllocator } from './dynamicAllocator.ts';
import { SwarmManager } from './swarmManager.ts';
import { BlackboardService } from './blackboardService.ts';
import { OutboxPublisher } from './outboxPublisher.ts';
import { LiveEventStream } from './liveEventStream.ts';
import { TaskAwarenessService } from './taskAwarenessService.ts';
import { LayeredMemoryManager } from './memoryManager.ts';
import { WorkspaceManager } from './workspaceManager.ts';
import { LeaseManager } from './leaseManager.ts';
import { EditTransactionManager } from './editTransactionManager.ts';
import { BuildFailureInvestigator } from './buildFailureInvestigator.ts';
import { MissionController } from './missionController.ts';
import { AlertAggregator } from './alertAggregator.ts';
import { WarRoomService } from './warRoomService.ts';
import { RepositoryIndexService } from './repoIntelligence/index.ts';
import {
  invokeAgentTurn,
  type AgentTurnInvocationFailure,
  type AgentTurnInvocationInput,
  type AgentTurnInvocationOutput,
} from './geminiAdapter.ts';
import { AgentMessageBus } from './messageBus.ts';
import { ProviderHealthTracker } from './providerHealth.ts';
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
  env?: Readonly<Record<string, string | undefined>>;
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
  readonly providerHealth: ProviderHealthTracker;
  readonly workerPool: WorkerPoolManager;
  readonly allocator: DynamicTaskAllocator;
  readonly swarms: SwarmManager;
  readonly blackboard: BlackboardService;
  readonly outbox: OutboxPublisher;
  readonly liveStream: LiveEventStream;
  readonly awareness: TaskAwarenessService;
  readonly layeredMemory: LayeredMemoryManager;
  readonly workspaces: WorkspaceManager;
  readonly leases: LeaseManager;
  readonly editTransactions: EditTransactionManager;
  readonly buildInvestigator: BuildFailureInvestigator;
  readonly missions: MissionController;
  readonly alerts: AlertAggregator;
  readonly warRoom: WarRoomService;
  readonly repoIndex: RepositoryIndexService;

  private readonly agentInvoker: AgentTurnInvoker;
  private readonly modelName: string;
  private readonly workerId: string;
  private readonly env: Readonly<Record<string, string | undefined>>;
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
    this.providerHealth = new ProviderHealthTracker();
    this.workerPool = new WorkerPoolManager(this.store);
    this.allocator = new DynamicTaskAllocator(this.workerPool, this.providerHealth, this.store);
    this.swarms = new SwarmManager(this.workerPool, this.allocator, this.store);
    this.blackboard = new BlackboardService(this.store);
    this.outbox = new OutboxPublisher({ store: this.store });
    this.liveStream = new LiveEventStream(this.outbox);
    this.awareness = new TaskAwarenessService(this.allocator, this.liveStream, this.store);
    this.layeredMemory = new LayeredMemoryManager(this.store);
    this.workspaces = new WorkspaceManager(this.store);
    this.leases = new LeaseManager(this.store);
    this.editTransactions = new EditTransactionManager(this.store, this.workspaces, this.leases);
    this.buildInvestigator = new BuildFailureInvestigator();
    this.missions = new MissionController(this.liveStream, this.store);
    this.alerts = new AlertAggregator(this.store);
    this.warRoom = new WarRoomService({
      store: this.store,
      messageBus: this.messageBus,
      allocator: this.allocator,
      swarms: this.swarms,
      blackboard: this.blackboard,
      outbox: this.outbox,
      liveStream: this.liveStream,
      awareness: this.awareness,
      workspaces: this.workspaces,
      leases: this.leases,
      editTransactions: this.editTransactions,
      buildInvestigator: this.buildInvestigator,
      missions: this.missions,
      providerHealth: this.providerHealth,
      alerts: this.alerts,
    });
    this.repoIndex = new RepositoryIndexService(this.store);
    this.agentInvoker = opts.agentInvoker ?? invokeAgentTurn;
    this.modelName = opts.modelName ?? REA_AI_MODEL;
    this.workerId = opts.workerId ?? 'rea_orchestrator_1';
    this.env = opts.env ?? process.env;
  }

  getWorkforceFlags(): EffectiveWorkforceFlags {
    return readWorkforceFeatureFlagsFromEnv(this.env);
  }

  private mapAgentToSpecialistRole(agentId: AgentId): SpecialistRoleId {
    switch (agentId) {
      case 'lead':
        return 'integration';
      case 'developer':
        return 'backend';
      case 'reviewer':
        return 'code_architecture_review';
      case 'research':
        return 'repository_explorer';
      case 'testing':
        return 'unit_integration_testing';
      default:
        return 'backend';
    }
  }

  private workforceTaskId(runId: string, taskId: string): string {
    return `${runId}:${taskId}`;
  }

  private async emitWorkforceEvent(input: {
    ownerId: string;
    projectId: string | null;
    runId: string;
    taskId?: string | null;
    eventType: string;
    payload: Record<string, unknown>;
    nowIso: string;
    idempotencyKey?: string;
  }): Promise<void> {
    if (!this.getWorkforceFlags().effective.workforce_v2_enabled) return;
    await this.liveStream
      .publishAndBroadcast({
        ownerId: input.ownerId,
        projectId: input.projectId,
        runId: input.runId,
        taskId: input.taskId ?? null,
        eventType: input.eventType,
        payload: input.payload,
        idempotencyKey: input.idempotencyKey,
        nowIso: input.nowIso,
      })
      .catch(() => {});
  }

  async hydrateWorkforceState(ownerId?: string): Promise<{
    repoIndexes: number;
    tasks: number;
    swarms: number;
    blackboardEntries: number;
    outboxEvents: number;
    messageReceipts: number;
    subscriptions: number;
    layeredMemories: number;
    missions: number;
    workspaces: number;
    leases: number;
    editTransactions: number;
    alerts: number;
    alertRules: number;
  }> {
    const [
      repoIndexes,
      tasks,
      swarms,
      blackboardEntries,
      outboxHydrated,
      subscriptions,
      layeredMemories,
      missions,
      workspaces,
      leases,
      editTransactions,
      alertsHydrated,
    ] = await Promise.all([
      this.repoIndex.hydrateFromStore(ownerId),
      this.allocator.hydrateFromStore(ownerId),
      this.swarms.hydrateFromStore(ownerId),
      this.blackboard.hydrateFromStore(ownerId),
      this.outbox.hydrateFromStore(ownerId),
      this.awareness.hydrateFromStore(ownerId),
      this.layeredMemory.hydrateFromStore(ownerId),
      this.missions.hydrateFromStore(ownerId),
      this.workspaces.hydrateFromStore(ownerId),
      this.leases.hydrateFromStore(ownerId),
      this.editTransactions.hydrateFromStore(ownerId),
      this.alerts.hydrateFromStore(ownerId),
    ]);
    return {
      repoIndexes,
      tasks,
      swarms,
      blackboardEntries,
      outboxEvents: outboxHydrated.events,
      messageReceipts: outboxHydrated.receipts,
      subscriptions,
      layeredMemories,
      missions,
      workspaces,
      leases,
      editTransactions,
      alerts: alertsHydrated.alerts,
      alertRules: alertsHydrated.rules,
    };
  }

  async flushWorkforceState(): Promise<void> {
    await Promise.all([
      this.repoIndex.flushPendingWrites(),
      this.allocator.flushPendingWrites(),
      this.swarms.flushPendingWrites(),
      this.blackboard.flushPendingWrites(),
      this.outbox.flushPendingWrites(),
      this.awareness.flushPendingWrites(),
      this.layeredMemory.flushPendingWrites(),
      this.missions.flushPendingWrites(),
      this.workspaces.flushPendingWrites(),
      this.leases.flushPendingWrites(),
      this.editTransactions.flushPendingWrites(),
      this.alerts.flushPendingWrites(),
    ]);
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  private async recordAudit(input: {
    ownerId: string;
    projectId?: string | null;
    runId?: string | null;
    taskId?: string | null;
    agentId?: AgentId | null;
    actorType: AuditActorType;
    actorId: string;
    action: AuditAction;
    target?: string | null;
    outcome: AuditOutcome;
    summary: string;
    metadata?: Record<string, unknown>;
    nowIso?: string;
  }): Promise<void> {
    await this.store
      .appendAuditEvent({
        id: this.nextId('aud'),
        ownerId: input.ownerId,
        projectId: input.projectId ?? null,
        runId: input.runId ?? null,
        taskId: input.taskId ?? null,
        agentId: input.agentId ?? null,
        actorType: input.actorType,
        actorId: input.actorId,
        action: input.action,
        target: input.target ?? null,
        outcome: input.outcome,
        summary: safeSnippet(input.summary, 500),
        metadata: input.metadata ?? {},
        createdAt: input.nowIso ?? new Date().toISOString(),
      })
      .catch(() => {});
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
        ...(req.preferences?.signingProfileId
          ? { signingProfileId: req.preferences.signingProfileId.trim() }
          : {}),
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
        ...(saved.autonomyLevel === 4
          ? { signingProfileId: saved.preferences.signingProfileId ?? 'debug' }
          : {}),
      },
      createdAt: nowIso,
    });
    await this.recordAudit({
      ownerId: saved.ownerId,
      projectId: saved.projectId,
      runId: saved.id,
      actorType: 'user',
      actorId: saved.ownerId,
      action: 'run_created',
      target: saved.projectId,
      outcome: 'ok',
      summary: `Started ${saved.agentMode} run with autonomy level ${saved.autonomyLevel} (${selection.selectedAgents.join(', ')}).`,
      metadata: { selectedAgents: selection.selectedAgents, autonomyLevel: saved.autonomyLevel },
      nowIso,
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
    // Whenever the user grants Autonomy Level 2+ (Scoped Edit / Supervised Action),
    // Developer AI is permitted to edit supported working-copy formats when desired;
    // server toolPolicy still strictly enforces path, format, scope, and approval guards.
    const allowDeveloperEdits = run.autonomyLevel >= 2;
    const isParallelTeam = selectedAgents.length >= 3;

    const clipObjective = (prefix: string, body: string, maxLen = 2000): string => {
      const combined = `${prefix}${body}`;
      if (combined.length <= maxLen) return combined;
      const budget = Math.max(16, maxLen - prefix.length - 3);
      return `${prefix}${body.slice(0, budget)}...`;
    };

    if (selectedAgents.includes('developer')) {
      if (isParallelTeam && selectedAgents.includes('lead')) {
        tasks.push({
          taskId: 'task_lead_overview',
          agent: 'lead',
          title: 'Coordinate Overview & Plan',
          objective: clipObjective(
            'Gather active project overview (call list_projects/get_active_project_overview when available) and outline a clear execution checklist for: ',
            run.userRequest,
          ),
          dependsOn: [],
          priority: 'high',
          readOnly: true,
        });
      }
      tasks.push({
        taskId: 'task_dev_inspect',
        agent: 'developer',
        title: allowDeveloperEdits ? 'Inspect & Apply Requested Edits' : 'Inspect Project & Findings',
        objective: clipObjective('', run.userRequest),
        dependsOn: [],
        priority: 'high',
        readOnly: !allowDeveloperEdits,
        requiresApproval: allowDeveloperEdits && run.autonomyLevel === 3,
      });
    } else {
      tasks.push({
        taskId: 'task_lead_answer',
        agent: 'lead',
        title: 'Analyze & Respond',
        objective: clipObjective('', run.userRequest),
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
        objective: `Inspect project metadata/manifest/packers if available and research Android SDK/API compatibility and constraints relevant to: ${run.userRequest.slice(0, 300)}`,
        dependsOn: [],
        priority: 'normal',
        readOnly: true,
      });
    }

    const devId = tasks.find((t) => t.agent === 'developer')?.taskId;
    const allowCompileBuild = run.autonomyLevel === 4;
    if (allowCompileBuild && devId) {
      const signingProfileId = run.preferences.signingProfileId?.trim() || 'debug';
      const reqText = run.userRequest;
      const mentionsNativeBuild =
        /\b(native_check_toolchain|native_stage_snapshot|native_assemble_smali|native_package_apk|native_zipalign_apk|native_sign_apk|native_verify_apk|pure[- ]jvm|on[- ]device|ReaApkBuilder)\b/i.test(
          reqText,
        );
      const explicitlyRequestsCodespace =
        /\b(codespace|codespace_worker_health|codespace_run_rebuild_stage|remote worker)\b/i.test(
          reqText,
        );
      const explicitMode =
        mentionsNativeBuild && !explicitlyRequestsCodespace
          ? 'local_pure_jvm'
          : explicitlyRequestsCodespace
            ? 'codespace'
            : null;
      const editFlags = inferEditFlagsFromRequestText(reqText);
      const route = resolveRebuildRoute({
        ...editFlags,
        explicitMode,
      });
      const preferNativeJvm = route.executionMode === 'local_pure_jvm';
      const stagePlan = planCodespaceRebuildStages(editFlags);
      const stageSummary = formatStagePlanSummary(stagePlan);
      const fallbackClause = route.requiresAapt2
        ? ' Because this request includes resource/manifest edits requiring AAPT2, do NOT fall back to on-device pure-JVM unless librea_aapt2.so is verified LOCAL_RESOURCE_TOOLCHAIN_READY.'
        : ' If codespace_worker_health fails with WORKER_UNREACHABLE on Android for a Smali-only edit, you may instead run the verified on-device pure-JVM pipeline (native_check_toolchain -> native_stage_snapshot -> native_assemble_smali -> native_package_apk -> native_zipalign_apk -> native_list_keystore_aliases -> native_sign_apk -> native_verify_apk).';
      const blockerNote = route.blocker ? ` Blocker: ${route.blocker}` : '';

      tasks.push(
        preferNativeJvm
          ? {
              taskId: 'task_dev_compile',
              agent: 'developer',
              title: 'Compile, Align, Sign & Verify APK',
              objective: `Run the on-device pure-JVM rebuild pipeline to completion without stopping early: (1) probe native_check_toolchain and confirm dexAndSignReady, (2) stage the active APK (and any Smali working-copy files via files[]) with native_stage_snapshot and use the returned snapshotRelativePath values (e.g. "staging/base.apk"), (3) assemble Smali with native_assemble_smali, (4) package via native_package_apk (keep resources.arsc uncompressed and strip stale META-INF signatures), (5) align via native_zipalign_apk (4-byte + 16 KiB), (6) list keystore aliases via native_list_keystore_aliases (or create one via native_generate_keystore_key if none exists), (7) sign via native_sign_apk (v2/v3; approval required in non-Level-4 modes, already policy-authorized at Level 4 for passwordless ANDROID_KEYSTORE aliases), and (8) verify via native_verify_apk. Report checksums, signer certificate SHA-256, and verified signing schemes. Route reason: ${route.reason}${blockerNote} Request: ${reqText.slice(0, 300)}`,
              dependsOn: [devId],
              priority: 'high',
              readOnly: false,
              requiresApproval: false,
              requiredTools: [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS],
            }
          : {
              taskId: 'task_dev_compile',
              agent: 'developer',
              title: 'Compile, Align, Sign & Verify APK',
              objective: `Probe codespace_worker_health first, call codespace_upload_active_apk to upload the active APK from IndexedDB in verified chunks, then run the allowlisted Codespace rebuild pipeline (${stagePlan.requiredStages.join(' -> ')}, passing inputArtifactId to DECODE_AND_STAGE and signingProfileId "${signingProfileId}" with registerOutputArtifact: true to SIGN_APK) using exact option keys, download the verified build via codespace_download_artifact, and report the output APK path, SHA-256 digest, signer certificate SHA-256, and verified signing schemes. ${stageSummary}${fallbackClause} Route reason: ${route.reason}${blockerNote} Request: ${reqText.slice(0, 300)}`,
              dependsOn: [devId],
              priority: 'high',
              readOnly: false,
              requiresApproval: false,
              requiredTools: [
                'codespace_worker_health',
                'codespace_upload_active_apk',
                'codespace_run_rebuild_stage',
                'codespace_download_artifact',
              ],
            },
      );
    }

    const compileId = tasks.find((t) => t.taskId === 'task_dev_compile')?.taskId;
    if (selectedAgents.includes('reviewer') && devId) {
      tasks.push({
        taskId: 'task_review',
        agent: 'reviewer',
        title: 'Independent Review & Challenge',
        objective: `Independently inspect project artifacts, manifest/permissions, security posture, and any findings or diffs for: ${run.userRequest.slice(0, 300)}`,
        // In parallel team mode, Reviewer audits independently right alongside all other agents.
        // If Developer applies real working-copy edits, a follow-up re-review task is queued dynamically.
        dependsOn: isParallelTeam ? [] : [devId],
        priority: 'high',
        readOnly: true,
      });
    }

    if (selectedAgents.includes('testing') && devId) {
      const reviewId = tasks.find((t) => t.agent === 'reviewer')?.taskId;
      const deps: string[] = [devId];
      if (reviewId) deps.push(reviewId);
      if (compileId) deps.push(compileId);
      tasks.push({
        taskId: 'task_testing',
        agent: 'testing',
        title: 'Verification & Test Evidence',
        objective: `Run available diagnostics/preflight tools (run_self_diagnostics, run_rebuild_preflight) and report truthful PASSED/FAILED/NOT_RUN verification status${compileId ? ' including final compiled APK verification results' : ''} for: ${run.userRequest.slice(0, 300)}`,
        dependsOn: isParallelTeam ? (compileId ? [compileId] : []) : deps,
        priority: 'normal',
        readOnly: true,
      });
    }

    return {
      runId: run.id,
      goal: run.userRequest.slice(0, 500),
      projectId: run.projectId,
      version: 1,
      parentVersion: null,
      revisionReason: null,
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
      completedAt: isTerminalRunStatus(tx.status) ? nowIso : null,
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
    await this.emitWorkforceEvent({
      ownerId: run.ownerId,
      projectId: run.projectId,
      runId: run.id,
      eventType: `RUN_STATUS_${tx.status}`,
      payload: { from: run.status, to: tx.status },
      nowIso,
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
        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: null,
          agentId: 'lead',
          eventType: 'PLAN_VALIDATION_FAILED',
          safePayload: { errors: validatedPlan.errors.slice(0, 12) },
          createdAt: startNow,
        });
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
        ...(t.requiredTools && t.requiredTools.length > 0
          ? { requiredTools: [...t.requiredTools] }
          : {}),
        timing: createEmptyTaskTiming(startNow),
      }));

      await this.store.upsertTasks(taskRecords);
      if (run.projectId) {
        await this.store
          .upsertTaskMemory({
            id: this.nextId('mem'),
            ownerId: run.ownerId,
            projectId: run.projectId,
            runId: run.id,
            taskId: null,
            category: 'plan_revision',
            title: `Plan v${validatedPlan.plan.version ?? 1}`,
            content: safeSnippet(
              `Scheduled ${taskRecords.length} task(s): ${taskRecords.map((t) => `${t.assignedAgent}:${t.title}`).join('; ')}`,
              1200,
            ),
            evidenceIds: [],
            sourceAgent: 'lead',
            status: 'active',
            expiresAt: null,
            createdAt: startNow,
            updatedAt: startNow,
          })
          .catch(() => {});
      }
      run = await this.setRunStatus(run, 'EXECUTING', startNow);
      if (this.getWorkforceFlags().effective.workforce_v2_enabled) {
        const wfInputs = taskRecords.map((t) => ({
          taskId: this.workforceTaskId(run!.id, t.taskId),
          ownerId: run!.ownerId,
          runId: run!.id,
          roleId: this.mapAgentToSpecialistRole(t.assignedAgent),
          title: t.title,
          objective: t.objective,
          priority: t.priority,
          dependsOn: t.dependsOn.map((depId) => this.workforceTaskId(run!.id, depId)),
        }));
        const reg = this.allocator.registerTaskTree(run.ownerId, wfInputs, startNow);
        if (reg.ok && run.projectId) {
          await this.store
            .recordPresenceHeartbeat({
              heartbeatId: this.nextId('hb'),
              ownerId: run.ownerId,
              projectId: run.projectId,
              workerId: this.workerId,
              nodeType: 'service',
              presenceState: 'busy',
              staleAfterMs: 60_000,
              recordedAt: startNow,
              metadata: { runId: run.id, taskCount: taskRecords.length },
            })
            .catch(() => {});
        }
        await this.emitWorkforceEvent({
          ownerId: run.ownerId,
          projectId: run.projectId,
          runId: run.id,
          eventType: 'RUN_PLAN_VALIDATED',
          payload: {
            taskCount: taskRecords.length,
            registeredWorkforceTasks: reg.ok ? reg.tasks.length : 0,
          },
          nowIso: startNow,
          idempotencyKey: `plan:${run.id}:v1`,
        });
      }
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

      const wfEnabled = this.getWorkforceFlags().effective.workforce_v2_enabled;
      if (wfEnabled) {
        for (const task of batch.claimed) {
          this.allocator.transitionTaskStatus({
            ownerId: run.ownerId,
            taskId: this.workforceTaskId(run.id, task.taskId),
            nextStatus: 'RUNNING',
            nowIso,
          });
        }
      }

      // Execute ready independent tasks concurrently within budget
      const outcomes = await Promise.all(
        batch.claimed.map((task) => this.executeSingleTask(run!, task)),
      );

      if (wfEnabled) {
        const doneIso = new Date().toISOString();
        const refreshedTasks = await this.store.listTasks(run.id);
        const byId = new Map(refreshedTasks.map((t) => [t.taskId, t]));
        for (const task of batch.claimed) {
          const latest = byId.get(task.taskId);
          if (!latest) continue;
          const mappedStatus:
            | 'CANCELLED'
            | 'RUNNING'
            | 'FAILED'
            | 'READY'
            | 'COMPLETED'
            | 'QUEUED'
            | 'BLOCKED'
            | 'WAITING_FOR_APPROVAL' =
            latest.status === 'COMPLETED' ||
            latest.status === 'FAILED' ||
            latest.status === 'CANCELLED' ||
            latest.status === 'BLOCKED' ||
            latest.status === 'WAITING_FOR_APPROVAL'
              ? latest.status
              : 'READY';
          this.allocator.transitionTaskStatus({
            ownerId: run.ownerId,
            taskId: this.workforceTaskId(run.id, task.taskId),
            nextStatus: mappedStatus,
            nowIso: doneIso,
          });
          if (latest.status === 'FAILED' && run.projectId) {
            this.alerts.recordAlert({
              ownerId: run.ownerId,
              projectId: run.projectId,
              dedupKey: `task-failed:${run.id}:${task.taskId}`,
              category: task.assignedAgent === 'testing' ? 'failed_build_or_test' : 'tool_failure',
              severity: 'warning',
              title: `Task failed: ${task.title}`,
              message: latest.lastError ?? `${task.assignedAgent} task failed during run ${run.id}.`,
              sourceType: 'task',
              sourceId: task.taskId,
              metadata: { runId: run.id, agentId: task.assignedAgent },
              nowIso: doneIso,
            });
          }
        }
      }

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
        if (wfEnabled && run.projectId) {
          this.alerts.recordAlert({
            ownerId: run.ownerId,
            projectId: run.projectId,
            dedupKey: `quota-paused:${run.id}`,
            category: 'provider_failure',
            severity: 'warning',
            title: 'Run paused on provider quota',
            message: pausedForQuota.message,
            sourceType: 'run',
            sourceId: run.id,
            metadata: { retryAfterSeconds: pausedForQuota.retryAfterSeconds },
            nowIso,
          });
        }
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
      const runEvents = await this.store.listEvents(run.id, undefined, 500);
      const gateEvents = runEvents.filter((e) => e.eventType === 'REVIEW_GATE_EVALUATED');
      const latestGate = gateEvents.length > 0 ? gateEvents[gateEvents.length - 1]! : null;
      if (latestGate && latestGate.safePayload?.['allowed'] === false) {
        const outcome = String(latestGate.safePayload?.['outcome'] ?? 'blocked_insufficient_evidence');
        const reasons = Array.isArray(latestGate.safePayload?.['reasons'])
          ? latestGate.safePayload['reasons'].map(String).join('; ')
          : '';
        const reasonMsg = `Independent Reviewer Gate returned ${outcome}${reasons ? `: ${reasons}` : ''}`;
        partialReasons.push(reasonMsg);
        if (reasons && !unresolvedIssues.includes(reasons)) {
          unresolvedIssues.push(reasons);
        }
      }

      for (const f of failedTasks) {
        partialReasons.push(`Task "${f.title}" (${f.assignedAgent}) failed: ${f.lastError ?? 'unknown error'}`);
      }

      // Deduplicate reasons
      partialReasons = Array.from(new Set(partialReasons));
      const finalStatus = partialReasons.length > 0 ? 'PARTIAL' : 'COMPLETED';
      const timing = aggregateRunTiming(run.id, run.createdAt, finalNow, allTasks, finalNow);

      const agentReportLines = CORE_AGENT_IDS.map((id) => {
        const s = timing.perAgent[id];
        if (s.taskCount === 0) {
          return `- **${s.displayName}:** Not assigned`;
        }
        const agentTasks = allTasks.filter((t) => t.assignedAgent === id);
        const verdict =
          s.failedCount > 0 && s.completedCount === 0
            ? 'FAILED'
            : s.failedCount > 0 || s.completedCount < s.taskCount
              ? 'PARTIAL'
              : 'SUCCEEDED';
        const lines = [
          `- **${s.displayName}:** \`${verdict}\` — ${formatDuration(s.totalActiveDurationMs)} (${s.completedCount}/${s.taskCount} tasks completed${s.failedCount > 0 ? `, ${s.failedCount} failed` : ''})`,
        ];
        for (const t of agentTasks) {
          const detail = t.lastError
            ? ` — Error: ${t.lastError.slice(0, 180)}`
            : '';
          lines.push(`  - *${t.title}* (\`${t.status}\`, ${formatDuration(t.timing.activeDurationMs)})${detail}`);
        }
        return lines.join('\n');
      });

      const summaryParts = [
        `## Lead AI Final Report: ${finalStatus}`,
        `Total wall-clock time: ${formatDuration(timing.totalElapsedMs)} | Active agent work: ${formatDuration(timing.totalActiveAgentMs)}`,
        '',
        '### Agent Time Tracker & Work Status',
        ...agentReportLines,
        '',
        `### Recorded Evidence (${allEvidence.length})`,
        ...allEvidence.slice(-12).map((e) => `- [${e.agentId} | ${e.evidenceType}] ${e.summary.slice(0, 220)}`),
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
      if (this.getWorkforceFlags().effective.workforce_v2_enabled) {
        if (run.projectId) {
          this.layeredMemory.proposeMemory({
            ownerId: run.ownerId,
            projectId: run.projectId,
            memoryClass: 'task',
            key: `run:${run.id}:summary`,
            title: `Run ${finalStatus}: ${run.userRequest.slice(0, 80)}`,
            content: safeSnippet(
              `${finalStatus} (${allTasks.filter((t) => t.status === 'COMPLETED').length}/${allTasks.length} tasks completed, ${allEvidence.length} evidence item(s)).`,
              1000,
            ),
            sourceEvidenceIds: allEvidence.slice(-5).map((e) => e.id),
            authorId: 'lead',
            validatorId: allEvidence.length > 0 ? 'lead' : null,
            nowIso: finalNow,
          });
          await this.store
            .recordPresenceHeartbeat({
              heartbeatId: this.nextId('hb'),
              ownerId: run.ownerId,
              projectId: run.projectId,
              workerId: this.workerId,
              nodeType: 'service',
              presenceState: 'idle',
              staleAfterMs: 60_000,
              recordedAt: finalNow,
              metadata: { runId: run.id, finalStatus },
            })
            .catch(() => {});
        }
        await this.emitWorkforceEvent({
          ownerId: run.ownerId,
          projectId: run.projectId,
          runId: run.id,
          eventType: 'RUN_FINALIZED',
          payload: {
            finalStatus,
            taskCount: allTasks.length,
            failedCount: failedTasks.length,
            evidenceCount: allEvidence.length,
          },
          nowIso: finalNow,
          idempotencyKey: `finalized:${run.id}`,
        });
        await this.flushWorkforceState();
      }
      await this.resumableRunner.saveCheckpoint(run.id, { phase: finalStatus }, finalNow);
    } else if (this.getWorkforceFlags().effective.workforce_v2_enabled) {
      await this.flushWorkforceState();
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
    await this.recordAudit({
      ownerId: run.ownerId,
      projectId: run.projectId,
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      actorType: 'system',
      actorId: 'orchestrator',
      action: 'agent_assigned',
      target: task.taskId,
      outcome: 'ok',
      summary: `Assigned "${task.title}" to ${task.assignedAgent} (attempt ${startedTiming.attemptCount}).`,
      nowIso: startIso,
    });

    const evidenceRecords = await this.evidenceStore.listByRun(run.id, 100);
    const inboxMessages = await this.messageBus.getInbox(run.id, task.assignedAgent, { limit: 30 });
    const memoryRecords = run.projectId
      ? await this.store
          .listTaskMemory({
            ownerId: run.ownerId,
            projectId: run.projectId,
            limit: 25,
            nowIso: startIso,
          })
          .catch(() => [])
      : [];
    const ctx = buildAgentTurnContext({
      agentId: task.assignedAgent,
      run,
      task: runningTask,
      evidenceRecords,
      inboxMessages,
      memoryRecords,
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

    const agentDef = getAgentDefinition(task.assignedAgent);
    const maxRounds = Math.max(1, Math.min(agentDef.maxToolRounds, run.budget.maxAgentTurnsPerTask));
    const workingSteps: unknown[] = [
      {
        type: 'user_input',
        content: [{ type: 'text', text: ctx.contextText }],
      },
    ];

    let finalModel = this.modelName;
    let finalCredentialSource = 'shared_fallback';
    let finalAllowedToolsCount = 0;
    let finalText = '';
    let lastInvocationDurationMs = 0;
    let appliedEditCount = 0;
    let toolCallsExecuted = 0;
    const seenToolResults: Array<{ name: string; ok: boolean; summary: string }> = [];
    const observedToolExecutions: ObservedToolExecution[] = [];
    const clientToolTimeoutMs = Math.max(15_000, Math.min(120_000, run.budget.perCallTimeoutMs * 2));
    let missingToolNudges = 0;
    const maxMissingToolNudges = 2;

    for (let round = 0; round < maxRounds; round += 1) {
      const invocation = await this.agentInvoker({
        agentId: task.assignedAgent,
        inputText: ctx.contextText,
        inputSteps: round === 0 ? undefined : workingSteps,
        perCallTimeoutMs: run.budget.perCallTimeoutMs,
      });

      const roundFinishIso = new Date().toISOString();

      if (!invocation.ok) {
        const legacyFail = invocation as unknown as {
          code?: string;
          message?: string;
          status?: number;
          pauseForQuota?: boolean;
          retryAfterSeconds?: number | null;
        };
        const invErr = invocation.error;
        const errCode = invErr?.code ?? legacyFail.code ?? 'PROVIDER_ERROR';
        const errStatus = invErr?.status ?? legacyFail.status ?? 500;
        const errMessage = invErr?.message ?? legacyFail.message ?? `Provider error (${errCode})`;
        const errQuotaPaused =
          invErr?.pauseForQuota ??
          legacyFail.pauseForQuota ??
          /RESOURCE_EXHAUSTED|RATE_LIMITED/i.test(errCode);
        const errRetryAfter = invErr?.retryAfterSeconds ?? legacyFail.retryAfterSeconds ?? null;
        const failDurationMs = typeof invocation.durationMs === 'number' ? invocation.durationMs : 0;
        const failModel = invocation.model ?? this.modelName;
        const failSource = invocation.credentialSource ?? 'shared_fallback';
        this.providerHealth.recordOutcome({
          agentId: task.assignedAgent,
          ok: false,
          model: failModel,
          durationMs: failDurationMs,
          retryCount: invocation.retryCount ?? 0,
          usedFallbackModel: invocation.usedFallbackModel ?? false,
          errorCode: errCode,
          quotaPaused: errQuotaPaused,
          retryAfterSeconds: errRetryAfter,
          nowMs: Date.parse(roundFinishIso),
        });
        await this.store
          .recordProviderUsage({
            id: this.nextId('use'),
            ownerId: run.ownerId,
            runId: run.id,
            taskId: task.taskId,
            agentId: task.assignedAgent,
            provider: 'gemini',
            model: failModel,
            credentialSource: failSource,
            ok: false,
            errorCode: errCode,
            httpStatus: errStatus,
            retryCount: invocation.retryCount ?? 0,
            usedFallbackModel: invocation.usedFallbackModel ?? false,
            durationMs: failDurationMs,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            quotaPaused: errQuotaPaused,
            retryAfterSeconds: errRetryAfter,
            createdAt: roundFinishIso,
          })
          .catch(() => {});

        if (errQuotaPaused) {
          await this.recordAudit({
            ownerId: run.ownerId,
            projectId: run.projectId,
            runId: run.id,
            taskId: task.taskId,
            agentId: task.assignedAgent,
            actorType: 'agent',
            actorId: task.assignedAgent,
            action: 'quota_paused',
            target: failModel,
            outcome: 'paused',
            summary: `${task.assignedAgent} paused on provider quota (${errRetryAfter ?? 60}s cooldown).`,
            nowIso: roundFinishIso,
          });
          const pausedTiming = recordTaskPaused(runningTask.timing, roundFinishIso);
          await this.store.updateTask(run.id, task.taskId, {
            status: 'READY',
            timing: pausedTiming,
            lastError: errMessage,
            updatedAt: roundFinishIso,
          });
          await this.store.appendEvent({
            id: this.nextId('evt'),
            runId: run.id,
            taskId: task.taskId,
            agentId: task.assignedAgent,
            eventType: 'AGENT_QUOTA_PAUSE',
            safePayload: {
              message: errMessage,
              retryAfterSeconds: errRetryAfter,
            },
            createdAt: roundFinishIso,
          });
          return {
            quotaPaused: {
              retryAfterSeconds: errRetryAfter,
              message: errMessage,
            },
          };
        }

        // If earlier tool rounds already produced real progress, finish with a truthful partial summary
        if (toolCallsExecuted > 0) {
          finalText =
            finalText ||
            `Completed ${toolCallsExecuted} tool call(s) before pausing on provider error: ${errMessage}`;
          break;
        }

        const failedTiming = recordTaskCompleted(runningTask.timing, roundFinishIso);
        await this.store.updateTask(run.id, task.taskId, {
          status: 'FAILED',
          timing: failedTiming,
          lastError: errMessage,
          updatedAt: roundFinishIso,
        });
        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          eventType: 'TASK_FAILED',
          safePayload: {
            error: errMessage,
            code: errCode,
            durationMs: failedTiming.activeDurationMs,
          },
          createdAt: roundFinishIso,
        });
        if (run.projectId) {
          await this.store
            .upsertTaskMemory({
              id: this.nextId('mem'),
              ownerId: run.ownerId,
              projectId: run.projectId,
              runId: run.id,
              taskId: task.taskId,
              category: 'failed_approach',
              title: `Failed: ${task.title}`,
              content: safeSnippet(`${task.assignedAgent} failed (${errCode}): ${errMessage}`, 1000),
              evidenceIds: [],
              sourceAgent: task.assignedAgent,
              status: 'active',
              expiresAt: null,
              createdAt: roundFinishIso,
              updatedAt: roundFinishIso,
            })
            .catch(() => {});
        }
        return { partialReason: `${task.assignedAgent} task "${task.title}" failed: ${errMessage}` };
      }

      finalModel = invocation.model;
      finalCredentialSource = invocation.credentialSource;
      finalAllowedToolsCount = Array.isArray(invocation.allowedToolsSent)
        ? invocation.allowedToolsSent.length
        : 0;
      lastInvocationDurationMs += invocation.durationMs;
      this.providerHealth.recordOutcome({
        agentId: task.assignedAgent,
        ok: true,
        model: invocation.model,
        durationMs: invocation.durationMs,
        retryCount: invocation.retryCount ?? 0,
        usedFallbackModel: invocation.usedFallbackModel ?? false,
        inputTokens: invocation.usage?.inputTokens ?? null,
        outputTokens: invocation.usage?.outputTokens ?? null,
        totalTokens: invocation.usage?.totalTokens ?? null,
        nowMs: Date.parse(roundFinishIso),
      });
      await this.store
        .recordProviderUsage({
          id: this.nextId('use'),
          ownerId: run.ownerId,
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          provider: 'gemini',
          model: invocation.model,
          credentialSource: invocation.credentialSource,
          ok: true,
          errorCode: null,
          httpStatus: 200,
          retryCount: invocation.retryCount ?? 0,
          usedFallbackModel: invocation.usedFallbackModel ?? false,
          durationMs: invocation.durationMs,
          inputTokens: invocation.usage?.inputTokens ?? null,
          outputTokens: invocation.usage?.outputTokens ?? null,
          totalTokens: invocation.usage?.totalTokens ?? null,
          quotaPaused: false,
          retryAfterSeconds: null,
          createdAt: roundFinishIso,
        })
        .catch(() => {});
      if (invocation.text && invocation.text.trim().length > 0) {
        finalText = invocation.text.trim();
      }

      const steps = Array.isArray(invocation.steps) ? invocation.steps : [];
      if (steps.length > 0) {
        workingSteps.push(...steps);
      }

      const preExecutedCallIds = new Set<string>();
      const preExecutedNamesWithoutId = new Set<string>();
      for (const s of steps) {
        if (!s || typeof s !== 'object') continue;
        const rec = s as Record<string, unknown>;
        if (rec['type'] === 'function_result') {
          if (typeof rec['call_id'] === 'string' && rec['call_id'].length > 0) {
            preExecutedCallIds.add(rec['call_id']);
          } else if (typeof rec['name'] === 'string' && rec['name'].length > 0) {
            preExecutedNamesWithoutId.add(rec['name']);
          }
        }
      }

      // Identify executable function_call steps returned by Gemini that need broker execution
      const functionCalls = steps.filter(
        (s): s is Record<string, unknown> & { type: 'function_call'; id: string; name: string } => {
          if (!s || typeof s !== 'object') return false;
          const rec = s as Record<string, unknown>;
          if (rec['type'] !== 'function_call') return false;
          if (typeof rec['id'] !== 'string' || rec['id'].length === 0) return false;
          if (typeof rec['name'] !== 'string' || rec['name'].length === 0) return false;
          return !preExecutedCallIds.has(rec['id']);
        },
      );
      const executableIds = new Set(functionCalls.map((c) => c.id));

      // Stream thoughts and any passive/pre-executed tool steps into the live event log
      const passiveSteps = steps.filter((s) => {
        if (!s || typeof s !== 'object') return false;
        const rec = s as Record<string, unknown>;
        if (rec['type'] === 'thought') return true;
        if (rec['type'] === 'function_result') return true;
        if (rec['type'] === 'function_call') {
          const id = typeof rec['id'] === 'string' ? rec['id'] : '';
          if (id && executableIds.has(id)) return false;
          return !id || preExecutedCallIds.has(id) || (typeof rec['name'] === 'string' && preExecutedNamesWithoutId.has(rec['name']));
        }
        return false;
      });
      const liveEvents = extractLiveStepEvents(passiveSteps);
      for (const stepEvt of liveEvents) {
        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          eventType: stepEvt.eventType,
          safePayload: stepEvt.safePayload,
          createdAt: roundFinishIso,
        });
      }

      if (functionCalls.length === 0) {
        if (task.taskId === 'task_dev_compile' && round + 1 < maxRounds && missingToolNudges < maxMissingToolNudges) {
          const taskEditFlags = inferEditFlagsFromRequestText(run.userRequest);
          const taskStagePlan = planCodespaceRebuildStages(taskEditFlags);
          const interimCheck = evaluateTaskCompletionEvidence({
            taskId: task.taskId,
            requiredTools: task.requiredTools,
            executions: observedToolExecutions,
            editFlags: taskEditFlags,
          });
          if (
            !interimCheck.ok &&
            interimCheck.executionMode === 'native_jvm' &&
            interimCheck.missingTools.length > 0
          ) {
            missingToolNudges += 1;
            const nudgeText = `You stopped before executing all required on-device pure-JVM build tools. Missing required tools: ${interimCheck.missingTools.join(', ')}. Use snapshot-relative paths from native_stage_snapshot (snapshotRelativePath, e.g. "staging/base.apk" and "staging/smali/..."). At Autonomy Level 4, native_sign_apk with a passwordless ANDROID_KEYSTORE alias is already policy-authorized (if native_list_keystore_aliases returns no aliases, call native_generate_keystore_key). Continue now by calling the next required tool, or if genuinely blocked explain the exact tool error.`;
            workingSteps.push({
              type: 'user_input',
              content: [{ type: 'text', text: nudgeText }],
            });
            await this.store.appendEvent({
              id: this.nextId('evt'),
              runId: run.id,
              taskId: task.taskId,
              agentId: task.assignedAgent,
              eventType: 'AGENT_PROGRESS',
              safePayload: {
                message: `Continuing compile pipeline (${missingToolNudges}/${maxMissingToolNudges}) — missing: ${interimCheck.missingTools.join(', ')}`,
                missingTools: interimCheck.missingTools,
              },
              createdAt: roundFinishIso,
            });
            continue;
          }
          const hasHardCodespaceBlocker = observedToolExecutions.some(
            (e) =>
              !e.ok &&
              /NOT_CONFIGURED|AUTH_REQUIRED|SIGNING_PROFILE_NOT_CONFIGURED|FORBIDDEN_ORIGIN|ORIGIN_NOT_ALLOWED/i.test(
                `${e.error ?? ''} ${e.summary}`,
              ),
          );
          if (
            !interimCheck.ok &&
            interimCheck.executionMode === 'codespace' &&
            (interimCheck.missingTools.length > 0 || interimCheck.missingStages.length > 0) &&
            !hasHardCodespaceBlocker
          ) {
            missingToolNudges += 1;
            const missingParts: string[] = [];
            if (interimCheck.missingTools.length > 0) {
              missingParts.push(`tools: ${interimCheck.missingTools.join(', ')}`);
            }
            if (interimCheck.missingStages.length > 0) {
              missingParts.push(`stages: ${interimCheck.missingStages.join(', ')}`);
            }
            const nudgeText = `You stopped before executing all required Codespace build tools and stages. Missing ${missingParts.join('; ')}. ${formatStagePlanSummary(taskStagePlan)} Pass inputArtifactId from codespace_upload_active_apk to DECODE_AND_STAGE, pass registerOutputArtifact: true to SIGN_APK, and finish by calling codespace_download_artifact with the signed artifactId. Continue now by calling the next required tool, or if genuinely blocked explain the exact tool error.`;
            workingSteps.push({
              type: 'user_input',
              content: [{ type: 'text', text: nudgeText }],
            });
            await this.store.appendEvent({
              id: this.nextId('evt'),
              runId: run.id,
              taskId: task.taskId,
              agentId: task.assignedAgent,
              eventType: 'AGENT_PROGRESS',
              safePayload: {
                message: `Continuing Codespace compile pipeline (${missingToolNudges}/${maxMissingToolNudges}) — missing ${missingParts.join('; ')}`,
                missingTools: interimCheck.missingTools,
                missingStages: interimCheck.missingStages,
              },
              createdAt: roundFinishIso,
            });
            continue;
          }
        }
        break;
      }

      const resultSteps: unknown[] = [];

      for (const call of functionCalls) {
        const callIso = new Date().toISOString();
        const callId = call.id;
        const toolName = call.name;
        const rawArgs = call['arguments'] ?? call['args'];
        const callArgs =
          rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};

        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          eventType: 'AGENT_TOOL_CALL',
          safePayload: {
            toolName,
            argumentsPreview: safeSnippet(callArgs, 2400),
          },
          createdAt: callIso,
        });

        const brokerRes = await this.toolBroker.invoke({
          ownerId: run.ownerId,
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          toolName,
          arguments: callArgs,
          requireEditApproval: run.autonomyLevel === 3,
          nowIso: callIso,
        });

        let toolPayload: { ok: boolean; summary: string; data?: unknown; error?: string; code?: string; approvalRequired?: boolean; approvalId?: string };

        if (brokerRes.status === 'EXECUTED') {
          toolPayload = {
            ok: brokerRes.ok,
            summary: brokerRes.summary,
            data: brokerRes.result,
          };
        } else if (brokerRes.status === 'PENDING_CLIENT_EXECUTION') {
          const isTransferTool =
            toolName === 'codespace_upload_active_apk' ||
            toolName === 'codespace_upload_working_copy_overlay' ||
            toolName === 'codespace_download_artifact';
          const effectiveTimeoutMs = isTransferTool
            ? Math.min(600_000, Math.max(300_000, clientToolTimeoutMs))
            : clientToolTimeoutMs;
          const waited = await this.toolBroker.waitForClientToolResult(
            brokerRes.requestId,
            effectiveTimeoutMs,
          );
          toolPayload = {
            ok: waited.ok,
            summary: waited.summary,
            data: waited.result,
            ...(waited.error ? { error: waited.error } : {}),
          };
        } else if (brokerRes.status === 'APPROVAL_REQUIRED') {
          toolPayload = {
            ok: false,
            approvalRequired: true,
            approvalId: brokerRes.approvalId,
            summary: `Awaiting user approval for ${toolName}: ${brokerRes.actionSummary}`,
            error: brokerRes.reason,
          };
        } else {
          toolPayload = {
            ok: false,
            code: brokerRes.code,
            summary: `Tool denied (${brokerRes.code}): ${brokerRes.reason}`,
            error: brokerRes.reason,
          };
        }

        toolCallsExecuted += 1;
        seenToolResults.push({ name: toolName, ok: toolPayload.ok, summary: toolPayload.summary });
        observedToolExecutions.push({
          toolName,
          ok: toolPayload.ok,
          summary: toolPayload.summary,
          args: callArgs,
          data: toolPayload.data,
          ...(toolPayload.error ? { error: toolPayload.error } : {}),
        });
        if (
          toolPayload.ok &&
          (toolName === 'write_working_copy_file' ||
            toolName === 'patch_working_copy_file' ||
            toolName === 'restore_working_copy_revision')
        ) {
          appliedEditCount += 1;
          await this.recordAudit({
            ownerId: run.ownerId,
            projectId: run.projectId,
            runId: run.id,
            taskId: task.taskId,
            agentId: task.assignedAgent,
            actorType: 'agent',
            actorId: task.assignedAgent,
            action: 'file_changed',
            target: typeof callArgs['path'] === 'string' ? callArgs['path'] : toolName,
            outcome: 'ok',
            summary: toolPayload.summary,
            nowIso: new Date().toISOString(),
          });
        }
        if (toolName === 'run_self_diagnostics' || toolName === 'run_rebuild_preflight') {
          await this.recordAudit({
            ownerId: run.ownerId,
            projectId: run.projectId,
            runId: run.id,
            taskId: task.taskId,
            agentId: task.assignedAgent,
            actorType: 'agent',
            actorId: task.assignedAgent,
            action: 'test_executed',
            target: toolName,
            outcome: toolPayload.ok ? 'ok' : 'failed',
            summary: toolPayload.summary,
            nowIso: new Date().toISOString(),
          });
        }

        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: task.taskId,
          agentId: task.assignedAgent,
          eventType: 'AGENT_TOOL_RESULT',
          safePayload: {
            toolName,
            ok: toolPayload.ok,
            summary: safeSnippet(toolPayload.summary, 400),
            resultPreview: safeSnippet(toolPayload.data ?? toolPayload.error ?? toolPayload.summary, 2400),
          },
          createdAt: new Date().toISOString(),
        });

        resultSteps.push({
          type: 'function_result',
          call_id: callId,
          name: toolName,
          result: JSON.stringify(toolPayload),
        });

        // Update task heartbeat so live timers stay accurate during long tool sequences
        const hbIso = new Date().toISOString();
        await this.store.updateTask(run.id, task.taskId, {
          timing: { ...runningTask.timing, lastHeartbeatAt: hbIso },
          updatedAt: hbIso,
        });
      }

      workingSteps.push(...resultSteps);
    }

    const finishIso = new Date().toISOString();
    const doneTiming = recordTaskCompleted(runningTask.timing, finishIso);
    const text =
      finalText ||
      (seenToolResults.length > 0
        ? `Executed ${seenToolResults.length} tool call(s):\n${seenToolResults
            .slice(0, 12)
            .map((r) => `- ${r.name}: ${r.summary}`)
            .join('\n')}`
        : `${task.assignedAgent} completed task "${task.title}".`);

    const completionCheck = evaluateTaskCompletionEvidence({
      taskId: task.taskId,
      requiredTools: task.requiredTools,
      executions: observedToolExecutions,
      ...(task.taskId === 'task_dev_compile'
        ? { editFlags: inferEditFlagsFromRequestText(run.userRequest) }
        : {}),
    });

    if (!completionCheck.ok) {
      const failedHelperNotes = observedToolExecutions
        .filter(
          (e) =>
            !e.ok &&
            (e.toolName === 'native_disassemble_dex' ||
              e.toolName === 'native_list_keystore_aliases' ||
              e.toolName === 'native_generate_keystore_key'),
        )
        .slice(-3)
        .map((e) => `Prerequisite tool "${e.toolName}" failed: ${e.error ?? e.summary}.`);
      const helperHint = failedHelperNotes.length > 0 ? ` ${failedHelperNotes.join(' ')}` : '';
      const unreachableHint = completionCheck.reasons.some((r) =>
        /WORKER_UNREACHABLE|NETWORK_ERROR|REQUEST_TIMEOUT|ORIGIN_NOT_ALLOWED|FORBIDDEN_ORIGIN|CORS|AUTH_REQUIRED/i.test(
          r,
        ),
      )
        ? ' Next step: verify backend URL & REA_ALLOWED_ORIGINS/CORS settings, ensure you are signed in with a valid session, start the remote Codespaces rebuild worker (REA_REBUILD_WORKER_URL / REA_REBUILD_BEARER_TOKEN), or retry on Android using the on-device pure-JVM pipeline (native_check_toolchain -> native_stage_snapshot -> native_assemble_smali -> native_package_apk -> native_zipalign_apk -> native_sign_apk -> native_verify_apk).'
        : '';
      const errorMsg = `Task "${task.title}" blocked from completion — missing required verified execution evidence: ${completionCheck.reasons.join(' ')}${helperHint}${unreachableHint}`;
      await this.store.appendEvent({
        id: this.nextId('evt'),
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'AGENT_CODE_OUTPUT',
        safePayload: {
          title: task.title,
          model: finalModel,
          credentialSource: finalCredentialSource,
          durationMs: lastInvocationDurationMs,
          toolsAvailableCount: finalAllowedToolsCount,
          toolsExecutedCount: toolCallsExecuted,
          appliedEditCount,
          completionBlocked: true,
          output: safeSnippet(`${text}\n\n[VERIFICATION BLOCKED] ${errorMsg}`, 6000),
        },
        createdAt: finishIso,
      });

      await this.evidenceStore.record({
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        evidenceType: 'FINDING',
        sourceTool: null,
        sourceReference: run.projectId,
        summary: errorMsg.slice(0, 600),
        payload: {
          text,
          model: finalModel,
          durationMs: lastInvocationDurationMs,
          appliedEditCount,
          completionBlocked: true,
          completionCheck,
        },
        confidence: 'LOW',
        nowIso: finishIso,
      });

      await this.messageBus.publish({
        runId: run.id,
        taskId: task.taskId,
        fromAgent: task.assignedAgent,
        toAgent: 'lead',
        messageType: 'TASK_FAILED',
        payload: {
          summary: errorMsg.slice(0, 1200),
          code: 'MISSING_REQUIRED_TOOL_EVIDENCE',
          missingTools: completionCheck.missingTools,
          failedTools: completionCheck.failedTools,
          missingStages: completionCheck.missingStages,
          failedStages: completionCheck.failedStages,
          missingArtifacts: completionCheck.missingArtifacts,
        },
        nowIso: finishIso,
      });

      await this.store.updateTask(run.id, task.taskId, {
        status: 'FAILED',
        timing: doneTiming,
        lastError: errorMsg.slice(0, 1500),
        updatedAt: finishIso,
      });

      await this.store.appendEvent({
        id: this.nextId('evt'),
        runId: run.id,
        taskId: task.taskId,
        agentId: task.assignedAgent,
        eventType: 'TASK_FAILED',
        safePayload: {
          title: task.title,
          code: 'MISSING_REQUIRED_TOOL_EVIDENCE',
          error: errorMsg.slice(0, 1000),
          durationMs: doneTiming.activeDurationMs,
          toolsExecutedCount: toolCallsExecuted,
          missingTools: completionCheck.missingTools,
          failedTools: completionCheck.failedTools,
          missingStages: completionCheck.missingStages,
          failedStages: completionCheck.failedStages,
          missingArtifacts: completionCheck.missingArtifacts,
          reasons: completionCheck.reasons,
        },
        createdAt: finishIso,
      });

      if (run.projectId) {
        await this.store
          .upsertTaskMemory({
            id: this.nextId('mem'),
            ownerId: run.ownerId,
            projectId: run.projectId,
            runId: run.id,
            taskId: task.taskId,
            category: 'failed_approach',
            title: `Blocked completion: ${task.title}`,
            content: safeSnippet(errorMsg, 1000),
            evidenceIds: [],
            sourceAgent: task.assignedAgent,
            status: 'active',
            expiresAt: null,
            createdAt: finishIso,
            updatedAt: finishIso,
          })
          .catch(() => {});
      }

      return { partialReason: errorMsg };
    }

    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      eventType: 'AGENT_CODE_OUTPUT',
      safePayload: {
        title: task.title,
        model: finalModel,
        credentialSource: finalCredentialSource,
        durationMs: lastInvocationDurationMs,
        toolsAvailableCount: finalAllowedToolsCount,
        toolsExecutedCount: toolCallsExecuted,
        appliedEditCount,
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
      payload: { text, model: finalModel, durationMs: lastInvocationDurationMs, appliedEditCount },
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
              : appliedEditCount > 0
                ? 'CHANGE_APPLIED'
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
        toolsExecutedCount: toolCallsExecuted,
        appliedEditCount,
      },
      createdAt: finishIso,
    });

    // When Developer actually applies working-copy edits during a parallel run,
    // queue targeted post-edit review & verification tasks so diffs are independently verified.
    if (task.assignedAgent === 'developer' && appliedEditCount > 0 && task.taskId === 'task_dev_inspect') {
      const existingTasks = await this.store.listTasks(run.id);
      const followUps: TaskRecord[] = [];
      if (run.preferences.includeIndependentReview && !existingTasks.some((t) => t.taskId === 'task_post_edit_review')) {
        followUps.push({
          taskId: 'task_post_edit_review',
          runId: run.id,
          projectId: run.projectId,
          title: 'Re-Review Applied Edits',
          objective: `Independently verify the ${appliedEditCount} working-copy edit(s) just saved by Developer AI.`,
          assignedAgent: 'reviewer',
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
          readOnly: true,
          timing: createEmptyTaskTiming(finishIso),
        });
      }
      if (run.preferences.runAvailableTests && !existingTasks.some((t) => t.taskId === 'task_post_edit_test')) {
        followUps.push({
          taskId: 'task_post_edit_test',
          runId: run.id,
          projectId: run.projectId,
          title: 'Verify Applied Edits',
          objective: `Run rebuild preflight and diagnostics against the ${appliedEditCount} working-copy edit(s) just saved by Developer AI.`,
          assignedAgent: 'testing',
          priority: 'normal',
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
          readOnly: true,
          timing: createEmptyTaskTiming(finishIso),
        });
      }
      if (followUps.length > 0) {
        await this.store.upsertTasks(followUps);
      }
    }

    // Review loop handling with Independent Reviewer Gate evaluation
    if (task.assignedAgent === 'reviewer') {
      const parsed = tryParseJson(text);
      const revCheck = parsed ? validateReviewResult(parsed) : null;
      if (revCheck?.ok) {
        const runEvidence = await this.evidenceStore.listByRun(run.id, 120);
        const gate = evaluateIndependentReviewerGate({
          reviewerAgent: 'reviewer',
          authorAgent: 'developer',
          review: revCheck.value,
          evidenceRecords: runEvidence,
        });
        await this.store.appendEvent({
          id: this.nextId('evt'),
          runId: run.id,
          taskId: task.taskId,
          agentId: 'reviewer',
          eventType: 'REVIEW_GATE_EVALUATED',
          safePayload: {
            outcome: gate.outcome,
            allowed: gate.allowed,
            requiresNewReview: gate.requiresNewReview,
            hasDirectArtifactOrDiffEvidence: gate.hasDirectArtifactOrDiffEvidence,
            conditions: gate.conditions,
            reasons: gate.reasons,
          },
          createdAt: finishIso,
        });
        await this.messageBus.publish({
          runId: run.id,
          taskId: task.taskId,
          fromAgent: 'reviewer',
          toAgent: 'lead',
          messageType: gate.allowed ? 'REVIEW_PASSED' : 'REVIEW_REJECTED',
          payload: {
            summary: `[${gate.outcome}] ${revCheck.value.summary}`.slice(0, 1200),
            outcome: gate.outcome,
            conditions: gate.conditions,
            reasons: gate.reasons,
          },
          nowIso: finishIso,
        });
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
        // Finalization checks the latest REVIEW_GATE_EVALUATED event so a parallel
        // pre-edit review lacking diffs does not override a subsequent post-edit review.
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
    ttlMs?: number;
  }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    if (!isHumanApproverId(input.userId)) {
      return {
        ok: false as const,
        reason: 'Only a verified human user can approve actions; AI agents cannot grant approval.',
      };
    }
    const nowMs = Date.parse(nowIso);
    const expiresAt = Number.isFinite(nowMs)
      ? new Date(nowMs + (input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS)).toISOString()
      : null;
    const res = await this.store.decideApprovalAtomic({
      approvalId: input.approvalId,
      runId: run.id,
      status: 'APPROVED',
      approvedByUser: input.userId.trim(),
      nowIso,
      expiresAt,
    });
    if (!res.ok) return { ok: false as const, reason: res.reason };
    this.approvals.syncRecord(res.approval);
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: res.approval.taskId,
      agentId: null,
      eventType: 'APPROVAL_GRANTED',
      safePayload: {
        approvalId: res.approval.id,
        toolName: res.approval.toolName,
        expiresAt: res.approval.expiresAt ?? null,
      },
      createdAt: nowIso,
    });
    await this.recordAudit({
      ownerId: run.ownerId,
      projectId: run.projectId,
      runId: run.id,
      taskId: res.approval.taskId,
      actorType: 'user',
      actorId: input.userId.trim(),
      action: 'approval_granted',
      target: res.approval.toolName ?? res.approval.id,
      outcome: 'ok',
      summary: `Approved action "${res.approval.actionSummary}".`,
      metadata: { approvalId: res.approval.id, expiresAt: res.approval.expiresAt ?? null },
      nowIso,
    });
    return { ok: true as const, approval: res.approval };
  }

  async rejectAction(input: {
    ownerId: string;
    runId: string;
    approvalId: string;
    userId: string;
    nowIso?: string;
  }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    if (!isHumanApproverId(input.userId)) {
      return {
        ok: false as const,
        reason: 'Only a human user can record an approval rejection.',
      };
    }
    const res = await this.store.decideApprovalAtomic({
      approvalId: input.approvalId,
      runId: run.id,
      status: 'REJECTED',
      approvedByUser: input.userId.trim(),
      nowIso,
    });
    if (!res.ok) return { ok: false as const, reason: res.reason };
    this.approvals.syncRecord(res.approval);
    await this.store.appendEvent({
      id: this.nextId('evt'),
      runId: run.id,
      taskId: res.approval.taskId,
      agentId: null,
      eventType: 'APPROVAL_REJECTED',
      safePayload: { approvalId: res.approval.id, toolName: res.approval.toolName },
      createdAt: nowIso,
    });
    await this.recordAudit({
      ownerId: run.ownerId,
      projectId: run.projectId,
      runId: run.id,
      taskId: res.approval.taskId,
      actorType: 'user',
      actorId: input.userId.trim(),
      action: 'approval_rejected',
      target: res.approval.toolName ?? res.approval.id,
      outcome: 'denied',
      summary: `Rejected action "${res.approval.actionSummary}".`,
      metadata: { approvalId: res.approval.id },
      nowIso,
    });
    return { ok: true as const, approval: res.approval };
  }

  async cancelRun(input: { ownerId: string; runId: string; nowIso?: string }) {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const run = await this.store.getRun(input.runId, input.ownerId);
    if (!run) return { ok: false as const, reason: 'Run not found or unauthorized.' };
    if (isTerminalRunStatus(run.status)) {
      return { ok: false as const, reason: `Run is already ${run.status}.` };
    }
    await this.toolBroker.cancelPendingForRunAsync(run.id, nowIso);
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
    const flags = this.getWorkforceFlags();
    if (flags.effective.workforce_v2_enabled) {
      for (const t of tasks) {
        const wfTaskId = this.workforceTaskId(run.id, t.taskId);
        if (!isTerminalTaskStatus(t.status)) {
          this.allocator.transitionTaskStatus({
            ownerId: run.ownerId,
            taskId: wfTaskId,
            nextStatus: 'CANCELLED',
            nowIso,
          });
        }
        if (flags.effective.isolated_workspaces_enabled) {
          this.leases.releaseAllForTask(run.ownerId, wfTaskId, Date.parse(nowIso) || Date.now());
        }
      }
      await this.emitWorkforceEvent({
        ownerId: run.ownerId,
        projectId: run.projectId,
        runId: run.id,
        eventType: 'RUN_CANCELLED',
        payload: { taskCount: tasks.length },
        nowIso,
        idempotencyKey: `cancelled:${run.id}`,
      });
      await this.flushWorkforceState();
    }
    await this.recordAudit({
      ownerId: run.ownerId,
      projectId: run.projectId,
      runId: run.id,
      actorType: 'user',
      actorId: run.ownerId,
      action: 'run_cancelled',
      target: run.id,
      outcome: 'cancelled',
      summary: `Cancelled run "${run.id}".`,
      nowIso,
    });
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
    if (run.status === 'CANCELLED' || run.status === 'COMPLETED') {
      return { ok: false as const, reason: `Cannot retry task on a ${run.status} run.` };
    }
    const nextMaxAttempts = Math.min(20, Math.max(task.maxAttempts, task.attemptCount + 1));
    const updated = await this.store.updateTask(run.id, task.taskId, {
      status: 'READY',
      maxAttempts: nextMaxAttempts,
      timeoutAt: null,
      lastError: undefined,
      updatedAt: nowIso,
      timing: {
        ...task.timing,
        queuedAt: nowIso,
        completedAt: null,
      },
    });
    if (this.getWorkforceFlags().effective.workforce_v2_enabled) {
      this.allocator.transitionTaskStatus({
        ownerId: run.ownerId,
        taskId: this.workforceTaskId(run.id, task.taskId),
        nextStatus: 'READY',
        nowIso,
      });
    }
    let refreshedRun: RunRecord = run;
    if (
      run.status === 'PARTIAL' ||
      run.status === 'FAILED' ||
      run.status === 'PAUSED' ||
      run.status === 'WAITING_FOR_APPROVAL'
    ) {
      refreshedRun = await this.setRunStatus(run, 'EXECUTING', nowIso);
    }
    await this.recordAudit({
      ownerId: run.ownerId,
      projectId: run.projectId,
      runId: run.id,
      taskId: task.taskId,
      agentId: task.assignedAgent,
      actorType: 'user',
      actorId: run.ownerId,
      action: 'task_retried',
      target: task.taskId,
      outcome: 'ok',
      summary: `Retried failed task "${task.title}" (${task.assignedAgent}) and activated run (${refreshedRun.status}).`,
      nowIso,
    });
    return { ok: true as const, task: updated!, run: refreshedRun };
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
