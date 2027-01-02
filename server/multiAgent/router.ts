import express from 'express';
import {
  CORE_AGENT_IDS,
  DEFAULT_RUN_BUDGET,
  DEFAULT_WORKFORCE_SIZING,
  SPECIALIST_DEPARTMENTS,
  SPECIALIST_ROLE_IDS,
  TASK_MEMORY_CATEGORIES,
  aggregateRunTiming,
  compareEventCursors,
  decodeEventCursor,
  getWorkforceContractSnapshot,
  groupSpecialistRolesByDepartment,
  listSpecialistRoleProfiles,
  readWorkforceFeatureFlagsFromEnv,
} from '../../src/features/ai/multiAgent/index.ts';
import { getMissingSqlEnvVars, isDurableStoreRequired } from '../../src/db/migrations.ts';
import { getMultiAgentCredentialSummary } from './geminiAdapter.ts';
import type { DurableJobWorker } from './durableWorker.ts';
import type { MultiAgentOrchestrator } from './orchestrator.ts';
import { redactForPersistence } from './store/index.ts';
import { BLACKBOARD_ENTRY_TYPES, type BlackboardEntryType } from './blackboardService.ts';
import type {
  ChangeImpactCategory,
  ChangeImpactRequiredAction,
  CoalescingDecisionType,
  TaskOverlapClassification,
} from './taskAwarenessService.ts';
import {
  LAYERED_MEMORY_CLASSES,
  type LayeredMemoryClass,
  type LayeredMemoryConfidence,
  type LayeredMemorySensitivity,
} from './memoryManager.ts';
import type { WorkspaceIsolationMode, WorkspaceStatus } from './workspaceManager.ts';
import type { LeaseResourceType, LeaseStatus } from './leaseManager.ts';
import type { EditTransactionStatus } from './editTransactionManager.ts';
import { threeWayMergeText } from './patchMerger.ts';
import {
  evaluateCombinedVerificationGate,
  selectRegressionTests,
  type RegressionTestCandidate,
  type VerificationCheckEvidence,
} from './verificationGate.ts';
import {
  evaluateReleaseReadiness,
  type ReleaseReadinessCheck,
} from './releaseReadinessEvaluator.ts';
import {
  previewSemanticRename,
} from './repoIntelligence/tsAstParser.ts';
import {
  generateCandidateTests,
  type BugHistoryEntry,
  type GeneratedTestCategory,
} from './testGenerator.ts';
import {
  auditSupplyChain,
  type AdvisoryProvenanceSource,
  type DependencyAdvisory,
} from './supplyChainAuditor.ts';
import {
  OsvAdvisoryProvider,
  extractPackageQueriesFromManifests,
} from './advisoryProvider.ts';
import type { ReviewerGateInput } from '../../src/features/ai/multiAgent/challengeProtocol.ts';
import { MISSION_STAGES, type MissionStage } from './missionTypes.ts';
import {
  WAR_ROOM_ALERT_CATEGORIES,
  WAR_ROOM_ALERT_SEVERITIES,
  type WarRoomAlertCategory,
  type WarRoomAlertSeverity,
  type WarRoomAlertStatus,
} from './alertAggregator.ts';
import {
  buildWarRoomBuildReadModelSummary,
  ingestBuildEventIntoWarRoom,
} from './warRoomBuildBridge.ts';
import {
  findForbiddenSecretKeys,
  type BuildJobRecord,
} from '../../src/features/apkBuild/buildContracts.ts';
import type {
  AgentJobRecord,
  AuditAction,
  CodeChangesetRecord,
  TaskMemoryCategory,
  TaskMemoryRecord,
} from '../../src/features/ai/multiAgent/types.ts';
import {
  canTransitionGitWorkflow,
  isValidGitWorkflowState,
  type GitWorkflowState,
} from '../../src/features/git/safeGitWorkflow.ts';

export type CallerAuthSource = 'github_oauth' | 'session_bearer' | 'session_cookie';

export interface ResolvedCallerIdentity {
  ownerId: string;
  userId: string;
  authSource: CallerAuthSource;
}

export interface MultiAgentRouterOptions {
  orchestrator: MultiAgentOrchestrator;
  worker?: DurableJobWorker;
  resolveCaller: (req: express.Request) => ResolvedCallerIdentity | null;
  issueSession?: (
    req: express.Request,
    res: express.Response,
    opts: { isNative: boolean },
  ) => { identity: ResolvedCallerIdentity; sessionToken?: string };
  isTrustedOrigin: (req: express.Request) => boolean;
  rateLimitPerMin?: number;
  env?: NodeJS.ProcessEnv;
  advisoryProvider?: OsvAdvisoryProvider;
}

function toSafeJobView(job: AgentJobRecord | null) {
  if (!job) return null;
  return {
    id: job.id,
    runId: job.runId,
    jobType: job.jobType,
    status: job.status,
    currentAgent: job.currentAgent,
    currentStep: job.currentStep,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    nextAttemptAt: job.nextAttemptAt,
    leaseOwner: job.leaseOwner,
    heartbeatAt: job.heartbeatAt,
    checkpointId: job.checkpointId,
    cancelRequested: job.cancelRequested,
    lastError: job.lastError,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
  };
}

const SAFE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const HEX_NONCE_RE = /^[a-f0-9]{16,128}$/i;

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value);
}

function parseLimit(raw: unknown, fallback: number, max: number): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(n)));
}

function sanitizeErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const safe = redactForPersistence(raw);
  return typeof safe === 'string' && safe.trim().length > 0 ? safe.slice(0, 420) : fallback;
}

function paramStr(req: express.Request, key: string): string {
  const val = (req.params as Record<string, string | string[] | undefined>)[key];
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
  return '';
}

/**
 * Secret-free summary for GET /api/ai/health so UI and diagnostics can
 * display agent readiness, store durability, and unlimited-duration support.
 */
export function buildMultiAgentHealthPayload(
  orchestrator: MultiAgentOrchestrator,
  env: NodeJS.ProcessEnv = process.env,
) {
  const creds = getMultiAgentCredentialSummary(env);
  const storeInfo = orchestrator.store.getInfo();
  const providerHealth = orchestrator.providerHealth.getSnapshots(creds, creds.fallbackModel);
  return {
    enabled: true,
    agentCount: CORE_AGENT_IDS.length,
    agentIds: [...CORE_AGENT_IDS],
    model: creds.model,
    fallbackModel: creds.fallbackModel,
    quotaDisclosure: creds.quotaDisclosure,
    anyAvailable: creds.anyAvailable,
    allDedicatedKeys: creds.allDedicatedKeys,
    usingSharedFallback: creds.usingSharedFallback,
    agents: CORE_AGENT_IDS.map((id) => creds.agents[id]),
    specialistCount: SPECIALIST_ROLE_IDS.length,
    allDedicatedSpecialistKeys: creds.allDedicatedSpecialistKeys,
    specialistUsingFallback: creds.specialistUsingFallback,
    specialists: SPECIALIST_ROLE_IDS.map((id) => creds.specialists[id]),
    providerHealth,
    store: storeInfo,
    storageMode: storeInfo.mode,
    durable: storeInfo.durable,
    durableRequired: isDurableStoreRequired(env),
    missingSqlEnvVars: storeInfo.mode === 'postgres' ? [] : getMissingSqlEnvVars(env),
    unlimitedRunDuration: DEFAULT_RUN_BUDGET.maxRunDurationMs === null,
    maxRunDurationMs: DEFAULT_RUN_BUDGET.maxRunDurationMs,
    workforceContract: {
      schemaVersion: getWorkforceContractSnapshot().schemaVersion,
      specialistRoleCount: getWorkforceContractSnapshot().specialistRoles.length,
      sizingDefaults: getWorkforceContractSnapshot().sizingDefaults,
    },
    featureFlags: readWorkforceFeatureFlagsFromEnv(env),
  };
}

/**
 * Express router exposing owner-scoped multi-agent orchestration endpoints:
 * - POST   /runs
 * - GET    /runs
 * - GET    /runs/:runId
 * - DELETE /runs/:runId
 * - GET    /runs/:runId/events
 * - GET    /runs/:runId/tasks
 * - GET    /runs/:runId/messages
 * - GET    /runs/:runId/evidence
 * - POST   /runs/:runId/approve
 * - POST   /runs/:runId/reject
 * - POST   /runs/:runId/resume
 * - POST   /runs/:runId/cancel
 * - POST   /runs/:runId/retry-task
 * - GET    /runs/:runId/client-tools
 * - POST   /runs/:runId/client-tools/:requestId/result
 */
export function createMultiAgentRouter(options: MultiAgentRouterOptions): express.Router {
  const router = express.Router();
  const { orchestrator, worker, resolveCaller, issueSession, isTrustedOrigin } = options;
  const effectiveEnv: NodeJS.ProcessEnv = options.env ?? process.env;
  const rateLimitPerMin =
    typeof options.rateLimitPerMin === 'number' &&
    Number.isFinite(options.rateLimitPerMin) &&
    options.rateLimitPerMin >= 1
      ? Math.floor(options.rateLimitPerMin)
      : 30;

  const rateBuckets = new Map<string, number[]>();
  const activeExecutions = new Set<string>();
  const advisoryProvider = options.advisoryProvider ?? new OsvAdvisoryProvider({ env: options.env });

  function checkRateLimit(req: express.Request, res: express.Response): boolean {
    const now = Date.now();
    const clientIp = req.ip || 'unknown';
    const windowStart = now - 60_000;
    const recent = (rateBuckets.get(clientIp) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= rateLimitPerMin) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds: 60,
        message: 'Too many multi-agent requests. Wait ~60s and retry.',
      });
      return false;
    }
    recent.push(now);
    rateBuckets.set(clientIp, recent);
    if (rateBuckets.size > 2000) {
      for (const [ip, timestamps] of rateBuckets.entries()) {
        if (timestamps.every((ts) => ts <= windowStart)) {
          rateBuckets.delete(ip);
        }
      }
    }
    return true;
  }

  function verifyMutationCsrf(
    req: express.Request,
    res: express.Response,
    caller: ResolvedCallerIdentity | null,
  ): boolean {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      if (!isTrustedOrigin(req)) {
        res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_ORIGIN',
          message: 'Cross-origin request blocked.',
        });
        return false;
      }
      return true;
    }

    // Without Origin header: cookie-authenticated mutations require X-Requested-With
    const xrw = req.headers['x-requested-with'];
    if (caller?.authSource === 'session_cookie') {
      if (typeof xrw !== 'string' || xrw.trim().length === 0) {
        res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_ORIGIN',
          message: 'Missing Origin or X-Requested-With header on cookie-authenticated mutation.',
        });
        return false;
      }
    }
    return true;
  }

  function requireCaller(
    req: express.Request,
    res: express.Response,
  ): ResolvedCallerIdentity | null {
    const caller = resolveCaller(req);
    if (!caller) {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Valid session required to access multi-agent runs.',
      });
      return null;
    }
    return caller;
  }

  const pendingReruns = new Set<string>();

  function kickBackgroundExecution(
    ownerId: string,
    runId: string,
    mode: 'execute' | 'resume',
    workspaceId: string | null = null,
  ) {
    if (worker) {
      void worker
        .enqueueRunJob({
          runId,
          ownerId,
          workspaceId,
          jobType: mode === 'resume' ? 'resume_run' : 'execute_run',
          wakeNow: true,
        })
        .catch((err) => {
          console.error(
            'Multi-agent job enqueue error:',
            sanitizeErrorMessage(err, 'Failed to enqueue job'),
          );
        });
      return;
    }
    if (activeExecutions.has(runId)) {
      pendingReruns.add(runId);
      return;
    }
    activeExecutions.add(runId);
    const job =
      mode === 'resume'
        ? orchestrator.resumeAndExecute({ ownerId, runId })
        : orchestrator.executeRun({ ownerId, runId });
    void job
      .catch((err) => {
        console.error('Multi-agent background execution error:', sanitizeErrorMessage(err, 'Execution failed'));
      })
      .finally(() => {
        activeExecutions.delete(runId);
        if (pendingReruns.delete(runId)) {
          kickBackgroundExecution(ownerId, runId, 'execute', workspaceId);
        }
      });
  }

  // POST /runs — create a new owner-scoped run
  router.post('/runs', async (req, res) => {
    if (!checkRateLimit(req, res)) return;
    const existingCaller = resolveCaller(req);
    if (!verifyMutationCsrf(req, res, existingCaller)) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const isNative = body['clientMode'] === 'native';
    const awaitCompletion = body['awaitCompletion'] === true;
    const startImmediately = body['startImmediately'] !== false;

    let caller = existingCaller;
    let issuedSessionToken: string | undefined;
    if (!caller) {
      if (!issueSession) {
        res.status(401).json({
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Valid session required to create a multi-agent run.',
        });
        return;
      }
      const issued = issueSession(req, res, { isNative });
      caller = issued.identity;
      issuedSessionToken = issued.sessionToken;
    }

    try {
      const created = await orchestrator.createRun({
        ownerId: caller.ownerId,
        request: {
          input: body['input'],
          projectId: body['projectId'] ?? null,
          autonomyLevel: body['autonomyLevel'],
          agentMode: body['agentMode'],
          preferences: body['preferences'],
          budgetOverrides: body['budgetOverrides'],
        },
      });
      if (!created.ok) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_RUN_REQUEST',
          message: created.errors.join(' '),
          errors: created.errors,
        });
        return;
      }

      if (startImmediately) {
        if (awaitCompletion) {
          activeExecutions.add(created.run.id);
          try {
            const exec = await orchestrator.executeRun({
              ownerId: caller.ownerId,
              runId: created.run.id,
            });
            if (!exec.ok) {
              res.status(500).json({ ok: false, code: 'EXECUTION_ERROR', message: exec.error });
              return;
            }
            const pendingClientTools = orchestrator.toolBroker.listPendingClientRequests(
              created.run.id,
              caller.ownerId,
            );
            res.status(201).json({
              ok: true,
              run: exec.snapshot.run,
              selectedAgents: created.selectedAgents,
              selectionReason: created.selectionReason,
              snapshot: { ...exec.snapshot, pendingClientTools },
              storeInfo: exec.snapshot.storeInfo,
              ...(issuedSessionToken ? { sessionToken: issuedSessionToken } : {}),
            });
            return;
          } finally {
            activeExecutions.delete(created.run.id);
          }
        }
        kickBackgroundExecution(caller.ownerId, created.run.id, 'execute', created.run.projectId);
      }

      res.status(201).json({
        ok: true,
        run: created.run,
        selectedAgents: created.selectedAgents,
        selectionReason: created.selectionReason,
        storeInfo: orchestrator.store.getInfo(),
        ...(issuedSessionToken ? { sessionToken: issuedSessionToken } : {}),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'RUN_CREATE_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to create multi-agent run.'),
      });
    }
  });

  // GET /runs — list runs owned by caller
  router.get('/runs', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const limit = parseLimit(req.query['limit'], 20, 100);
    try {
      const runs = await orchestrator.store.listRuns(caller.ownerId, limit);
      res.json({
        ok: true,
        runs,
        storeInfo: orchestrator.store.getInfo(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'RUN_LIST_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to list runs.'),
      });
    }
  });

  // GET /runs/:runId — full run snapshot
  router.get('/runs/:runId', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const snapshot = await orchestrator.getRunSnapshot({ ownerId: caller.ownerId, runId });
    if (!snapshot) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const pendingClientTools = await orchestrator.toolBroker.listPendingClientRequestsAsync(
      runId,
      caller.ownerId,
    );
    const latestJob = toSafeJobView(await orchestrator.store.getLatestJobForRun(runId));
    const jobActive =
      latestJob !== null &&
      (latestJob.status === 'queued' || latestJob.status === 'claimed' || latestJob.status === 'running');
    res.json({
      ok: true,
      ...snapshot,
      pendingClientTools,
      latestJob,
      executing: activeExecutions.has(runId) || jobActive,
    });
  });

  // GET /runs/:runId/jobs — owner-scoped durable worker job history
  router.get('/runs/:runId/jobs', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const limit = parseLimit(req.query['limit'], 20, 100);
    const jobs = (await orchestrator.store.listJobsForRun(runId, limit)).map(toSafeJobView);
    res.json({ ok: true, runId, jobs });
  });

  // DELETE /runs/:runId — cascade delete owner's run
  router.delete('/runs/:runId', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const deleted = await orchestrator.store.deleteRun(runId, caller.ownerId);
    if (!deleted) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    res.json({ ok: true, deleted: true, runId });
  });

  // GET /runs/:runId/events — cursor-based event polling
  router.get('/runs/:runId/events', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const afterRaw = req.query['afterEventId'];
    const afterEventId =
      typeof afterRaw === 'string' && afterRaw.trim().length > 0 && isSafeId(afterRaw.trim())
        ? afterRaw.trim()
        : undefined;
    const limit = parseLimit(req.query['limit'], 200, 500);
    const events = await orchestrator.store.listEvents(runId, afterEventId, limit);
    const lastEventId = events.length > 0 ? events[events.length - 1]!.id : (afterEventId ?? null);
    res.json({ ok: true, runId, events, lastEventId });
  });

  // GET /runs/:runId/tasks — task list with live aggregated timing
  router.get('/runs/:runId/tasks', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const tasks = await orchestrator.store.listTasks(runId);
    const timing = aggregateRunTiming(run.id, run.createdAt, run.completedAt, tasks);
    res.json({ ok: true, runId, tasks, timing });
  });

  // GET /runs/:runId/messages — inter-agent message bus thread
  router.get('/runs/:runId/messages', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const limit = parseLimit(req.query['limit'], 200, 200);
    const messages = await orchestrator.store.listMessages(runId, limit);
    res.json({ ok: true, runId, messages });
  });

  // GET /runs/:runId/evidence — recorded run evidence
  router.get('/runs/:runId/evidence', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const limit = parseLimit(req.query['limit'], 200, 200);
    const evidence = await orchestrator.evidenceStore.listByRun(runId, limit);
    res.json({ ok: true, runId, evidence });
  });

  // POST /runs/:runId/approve — single-use human approval bound to owner identity
  router.post('/runs/:runId/approve', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const body = (req.body ?? {}) as { approvalId?: unknown };
    if (!isSafeId(runId) || !isSafeId(body.approvalId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_APPROVAL_REQUEST',
        message: 'Valid runId and approvalId are required.',
      });
      return;
    }
    const result = await orchestrator.approveAction({
      ownerId: caller.ownerId,
      runId,
      approvalId: body.approvalId,
      userId: caller.userId,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: 'APPROVAL_FAILED', message: result.reason });
      return;
    }
    res.json({ ok: true, approval: result.approval });
  });

  // POST /runs/:runId/reject — human rejection of pending approval
  router.post('/runs/:runId/reject', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const body = (req.body ?? {}) as { approvalId?: unknown };
    if (!isSafeId(runId) || !isSafeId(body.approvalId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_APPROVAL_REQUEST',
        message: 'Valid runId and approvalId are required.',
      });
      return;
    }
    const result = await orchestrator.rejectAction({
      ownerId: caller.ownerId,
      runId,
      approvalId: body.approvalId,
      userId: caller.userId,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: 'REJECTION_FAILED', message: result.reason });
      return;
    }
    res.json({ ok: true, approval: result.approval });
  });

  // POST /runs/:runId/resume — resume paused run from latest checkpoint
  router.post('/runs/:runId/resume', async (req, res) => {
    if (!checkRateLimit(req, res)) return;
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const body = (req.body ?? {}) as { awaitCompletion?: unknown };
    if (body.awaitCompletion === true) {
      if (activeExecutions.has(runId)) {
        res.status(409).json({
          ok: false,
          code: 'RUN_ALREADY_EXECUTING',
          message: 'Run is already executing.',
        });
        return;
      }
      activeExecutions.add(runId);
      try {
        const result = await orchestrator.resumeAndExecute({ ownerId: caller.ownerId, runId });
        if (!result.ok) {
          res.status(400).json({ ok: false, code: 'RESUME_FAILED', message: result.error });
          return;
        }
        res.json({ ok: true, ...result.snapshot });
        return;
      } finally {
        activeExecutions.delete(runId);
      }
    }

    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    if (run.status !== 'PAUSED' && run.status !== 'WAITING_FOR_APPROVAL') {
      res.status(400).json({
        ok: false,
        code: 'RUN_NOT_RESUMABLE',
        message: `Run is currently ${run.status} and cannot be resumed.`,
      });
      return;
    }
    kickBackgroundExecution(caller.ownerId, runId, 'resume', run.projectId);
    res.json({ ok: true, runId, resuming: true });
  });

  // POST /runs/:runId/cancel — cancel active/paused run and durable jobs
  router.post('/runs/:runId/cancel', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const result = await orchestrator.cancelRun({ ownerId: caller.ownerId, runId });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: 'CANCEL_FAILED', message: result.reason });
      return;
    }
    await orchestrator.store.requestJobCancel(runId, new Date().toISOString());
    res.json({ ok: true, run: result.run });
  });

  // POST /runs/:runId/retry-task — retry a FAILED task
  router.post('/runs/:runId/retry-task', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const body = (req.body ?? {}) as { taskId?: unknown; autoExecute?: unknown };
    if (!isSafeId(runId) || !isSafeId(body.taskId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_RETRY_REQUEST',
        message: 'Valid runId and taskId are required.',
      });
      return;
    }
    const result = await orchestrator.retryTask({
      ownerId: caller.ownerId,
      runId,
      taskId: body.taskId,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: 'RETRY_FAILED', message: result.reason });
      return;
    }
    if (body.autoExecute !== false) {
      kickBackgroundExecution(caller.ownerId, runId, 'execute');
    }
    res.json({ ok: true, task: result.task, run: result.run });
  });

  // GET /runs/:runId/client-tools — durable pending IndexedDB/Android tool calls
  router.get('/runs/:runId/client-tools', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const rawSession = req.query['sessionId'] ?? req.headers['x-rea-client-session'];
    const sessionId =
      typeof rawSession === 'string' && isSafeId(rawSession.trim()) ? rawSession.trim() : null;
    const reconnect = req.query['reconnect'] === 'true' || req.query['reconnect'] === '1';
    const requests = await orchestrator.toolBroker.listPendingClientRequestsAsync(
      runId,
      caller.ownerId,
      { sessionId, reconnect },
    );
    res.json({ ok: true, runId, requests, serverNowMs: Date.now() });
  });

  // POST /runs/:runId/client-tools/:requestId/ack — acknowledge before execution
  router.post('/runs/:runId/client-tools/:requestId/ack', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const requestId = paramStr(req, 'requestId');
    const body = (req.body ?? {}) as {
      nonce?: unknown;
      sessionId?: unknown;
      workspaceId?: unknown;
    };
    if (!isSafeId(runId) || !isSafeId(requestId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TOOL_ACK_TARGET',
        message: 'Valid runId and requestId are required.',
      });
      return;
    }
    if (typeof body.nonce !== 'string' || !HEX_NONCE_RE.test(body.nonce)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_NONCE',
        message: 'Valid cryptographic nonce is required.',
      });
      return;
    }
    const sessionId =
      typeof body.sessionId === 'string' && isSafeId(body.sessionId) ? body.sessionId : null;
    const workspaceId =
      body.workspaceId === null
        ? null
        : typeof body.workspaceId === 'string' && isSafeId(body.workspaceId)
          ? body.workspaceId
          : undefined;
    const ack = await orchestrator.toolBroker.ackClientToolRequest({
      ownerId: caller.ownerId,
      runId,
      requestId,
      nonce: body.nonce,
      sessionId,
      workspaceId,
    });
    if (!ack.ok) {
      const status =
        ack.code === 'REQUEST_SCOPE_MISMATCH' ||
        ack.code === 'INVALID_NONCE' ||
        ack.code === 'SESSION_MISMATCH' ||
        ack.code === 'WORKSPACE_MISMATCH'
          ? 403
          : ack.code === 'NOT_FOUND'
            ? 404
            : 409;
      res.status(status).json({ ok: false, code: ack.code, message: ack.reason });
      return;
    }
    res.json({ ok: true, request: ack.request, deduplicated: ack.deduplicated });
  });

  // POST /runs/:runId/client-tools/:requestId/progress — report started/progress/wait state
  router.post('/runs/:runId/client-tools/:requestId/progress', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const requestId = paramStr(req, 'requestId');
    const body = (req.body ?? {}) as {
      nonce?: unknown;
      status?: unknown;
      sessionId?: unknown;
      progressPercent?: unknown;
      message?: unknown;
    };
    if (!isSafeId(runId) || !isSafeId(requestId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TOOL_PROGRESS_TARGET',
        message: 'Valid runId and requestId are required.',
      });
      return;
    }
    if (typeof body.nonce !== 'string' || !HEX_NONCE_RE.test(body.nonce)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_NONCE',
        message: 'Valid cryptographic nonce is required.',
      });
      return;
    }
    const allowedStatuses = new Set([
      'running',
      'result_pending',
      'waiting_for_device',
      'waiting_for_permission',
    ]);
    if (typeof body.status !== 'string' || !allowedStatuses.has(body.status)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TOOL_STATUS',
        message: 'status must be running, result_pending, waiting_for_device, or waiting_for_permission.',
      });
      return;
    }
    const sessionId =
      typeof body.sessionId === 'string' && isSafeId(body.sessionId) ? body.sessionId : null;
    const prog = await orchestrator.toolBroker.reportClientToolProgress({
      ownerId: caller.ownerId,
      runId,
      requestId,
      nonce: body.nonce,
      status: body.status as
        | 'running'
        | 'result_pending'
        | 'waiting_for_device'
        | 'waiting_for_permission',
      sessionId,
      progressPercent:
        typeof body.progressPercent === 'number' && Number.isFinite(body.progressPercent)
          ? body.progressPercent
          : null,
      message: typeof body.message === 'string' ? body.message.slice(0, 300) : null,
    });
    if (!prog.ok) {
      const status =
        prog.code === 'REQUEST_SCOPE_MISMATCH' ||
        prog.code === 'INVALID_NONCE' ||
        prog.code === 'SESSION_MISMATCH'
          ? 403
          : prog.code === 'NOT_FOUND'
            ? 404
            : 409;
      res.status(status).json({ ok: false, code: prog.code, message: prog.reason });
      return;
    }
    res.json({ ok: true, request: prog.request, deduplicated: prog.deduplicated });
  });

  // POST /runs/:runId/client-tools/:requestId/cancel — safe owner-scoped cancellation
  router.post('/runs/:runId/client-tools/:requestId/cancel', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const requestId = paramStr(req, 'requestId');
    if (!isSafeId(runId) || !isSafeId(requestId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TOOL_CANCEL_TARGET',
        message: 'Valid runId and requestId are required.',
      });
      return;
    }
    const cancelled = await orchestrator.toolBroker.cancelClientToolRequest({
      ownerId: caller.ownerId,
      runId,
      requestId,
    });
    if (!cancelled) {
      res.status(404).json({
        ok: false,
        code: 'UNKNOWN_OR_COMPLETED_REQUEST',
        message: 'Active client tool request not found.',
      });
      return;
    }
    res.json({ ok: true, request: cancelled });
  });

  // POST /runs/:runId/client-tools/:requestId/result — nonce-verified client tool result
  router.post('/runs/:runId/client-tools/:requestId/result', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const runId = paramStr(req, 'runId');
    const requestId = paramStr(req, 'requestId');
    const body = (req.body ?? {}) as {
      nonce?: unknown;
      ok?: unknown;
      summary?: unknown;
      result?: unknown;
      error?: unknown;
      sourceReference?: unknown;
      durationMs?: unknown;
      sessionId?: unknown;
      toolVersion?: unknown;
      deviceContext?: unknown;
      evidenceRefs?: unknown;
      resultIdempotencyKey?: unknown;
      submittedAt?: unknown;
    };
    if (!isSafeId(runId) || !isSafeId(requestId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TOOL_RESULT_TARGET',
        message: 'Valid runId and requestId are required.',
      });
      return;
    }
    if (typeof body.nonce !== 'string' || !HEX_NONCE_RE.test(body.nonce)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_NONCE',
        message: 'Valid cryptographic nonce is required.',
      });
      return;
    }
    const sessionId =
      typeof body.sessionId === 'string' && isSafeId(body.sessionId) ? body.sessionId : null;
    const resultIdempotencyKey =
      typeof body.resultIdempotencyKey === 'string' && isSafeId(body.resultIdempotencyKey)
        ? body.resultIdempotencyKey
        : null;
    const deviceContext =
      body.deviceContext &&
      typeof body.deviceContext === 'object' &&
      !Array.isArray(body.deviceContext)
        ? (body.deviceContext as Record<string, unknown>)
        : null;
    const evidenceRefs = Array.isArray(body.evidenceRefs)
      ? body.evidenceRefs.filter((r): r is string => typeof r === 'string').slice(0, 50)
      : undefined;

    const submission = await orchestrator.toolBroker.submitClientToolResult({
      ownerId: caller.ownerId,
      runId,
      requestId,
      nonce: body.nonce,
      ok: body.ok === true,
      summary: typeof body.summary === 'string' ? body.summary.slice(0, 2000) : '',
      result: body.result,
      error: typeof body.error === 'string' ? body.error.slice(0, 1000) : undefined,
      sourceReference:
        typeof body.sourceReference === 'string' ? body.sourceReference.slice(0, 300) : undefined,
      durationMs:
        typeof body.durationMs === 'number' && Number.isFinite(body.durationMs) && body.durationMs >= 0
          ? Math.floor(body.durationMs)
          : undefined,
      sessionId,
      toolVersion: typeof body.toolVersion === 'string' ? body.toolVersion.slice(0, 64) : null,
      deviceContext,
      evidenceRefs,
      resultIdempotencyKey,
      submittedAt: typeof body.submittedAt === 'string' ? body.submittedAt : null,
    });
    if (!submission.ok) {
      const status =
        submission.code === 'REQUEST_SCOPE_MISMATCH' ||
        submission.code === 'INVALID_NONCE' ||
        submission.code === 'SESSION_MISMATCH'
          ? 403
          : submission.code === 'UNKNOWN_OR_COMPLETED_REQUEST'
            ? 404
            : 400;
      res.status(status).json({ ok: false, code: submission.code, message: submission.reason });
      return;
    }
    res.json({ ...submission, ok: true });
  });

  // GET /runs/:runId/challenges — structured challenge/disagreement/review-gate messages & run memory
  router.get('/runs/:runId/challenges', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const messages = await orchestrator.store.listMessages(runId, 200);
    const challengeTypes = new Set([
      'CHALLENGE',
      'OBJECTION',
      'DISAGREEMENT_OPENED',
      'DISAGREEMENT_RESOLVED',
      'REVIEW_PASSED',
      'REVIEW_REJECTED',
      'TASK_BLOCKED',
    ]);
    const challenges = messages.filter((m) => challengeTypes.has(m.messageType));
    const memory = run.projectId
      ? await orchestrator.store.listTaskMemory({
          ownerId: caller.ownerId,
          projectId: run.projectId,
          runId: run.id,
          limit: 50,
        })
      : [];
    res.json({ ok: true, runId, challenges, memory });
  });

  // GET /memory — list owner- and project-scoped durable task memory
  router.get('/memory', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const rawProjectId = req.query['projectId'];
    const projectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_PROJECT_ID',
        message: 'Valid projectId query parameter is required.',
      });
      return;
    }
    const rawCat = req.query['category'];
    let category: TaskMemoryCategory | undefined;
    if (typeof rawCat === 'string' && rawCat.trim().length > 0) {
      if (!(TASK_MEMORY_CATEGORIES as readonly string[]).includes(rawCat.trim())) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_CATEGORY',
          message: `category must be one of: ${TASK_MEMORY_CATEGORIES.join(', ')}`,
        });
        return;
      }
      category = rawCat.trim() as TaskMemoryCategory;
    }
    const limit = parseLimit(req.query['limit'], 50, 100);
    try {
      const items = await orchestrator.store.listTaskMemory({
        ownerId: caller.ownerId,
        projectId,
        category,
        limit,
      });
      res.json({ ok: true, projectId, items });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'MEMORY_LIST_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load project memory.'),
      });
    }
  });

  // POST /memory — create/update an owner- and project-scoped memory entry
  router.post('/memory', async (req, res) => {
    if (!checkRateLimit(req, res)) return;
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;

    const body = (req.body ?? {}) as {
      id?: unknown;
      projectId?: unknown;
      category?: unknown;
      title?: unknown;
      content?: unknown;
      evidenceIds?: unknown;
      expiresAt?: unknown;
    };
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_PROJECT_ID',
        message: 'Valid projectId is required.',
      });
      return;
    }
    if (
      typeof body.category !== 'string' ||
      !(TASK_MEMORY_CATEGORIES as readonly string[]).includes(body.category)
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_CATEGORY',
        message: `category must be one of: ${TASK_MEMORY_CATEGORIES.join(', ')}`,
      });
      return;
    }
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : '';
    const content = typeof body.content === 'string' ? body.content.trim().slice(0, 4000) : '';
    if (!title || !content) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MEMORY_ENTRY',
        message: 'Both title and content are required.',
      });
      return;
    }
    const evidenceIds = Array.isArray(body.evidenceIds)
      ? body.evidenceIds.filter((e): e is string => isSafeId(e)).slice(0, 20)
      : [];
    let expiresAt: string | null = null;
    if (typeof body.expiresAt === 'string' && body.expiresAt.trim().length > 0) {
      const parsedMs = Date.parse(body.expiresAt.trim());
      if (!Number.isFinite(parsedMs)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_EXPIRES_AT',
          message: 'expiresAt must be a valid ISO timestamp.',
        });
        return;
      }
      expiresAt = new Date(parsedMs).toISOString();
    }

    const nowIso = new Date().toISOString();
    const id =
      typeof body.id === 'string' && isSafeId(body.id)
        ? body.id
        : `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const record: TaskMemoryRecord = {
      id,
      ownerId: caller.ownerId,
      projectId,
      runId: null, // User-authored facts/constraints persist independently of individual run deletes
      taskId: null,
      category: body.category as TaskMemoryCategory,
      title: String(redactForPersistence(title)),
      content: String(redactForPersistence(content)),
      evidenceIds,
      sourceAgent: null,
      status: 'active',
      expiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      const saved = await orchestrator.store.upsertTaskMemory(record);
      res.status(201).json({ ok: true, item: saved });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'MEMORY_SAVE_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to save project memory.'),
      });
    }
  });

  // DELETE /memory/:memoryId — delete an owner- and project-scoped memory entry
  router.delete('/memory/:memoryId', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const memoryId = paramStr(req, 'memoryId');
    const rawProjectId = req.query['projectId'];
    const projectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    if (!isSafeId(memoryId) || !isSafeId(projectId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MEMORY_DELETE_REQUEST',
        message: 'Valid memoryId and projectId query parameter are required.',
      });
      return;
    }
    try {
      const deleted = await orchestrator.store.deleteTaskMemory({
        id: memoryId,
        ownerId: caller.ownerId,
        projectId,
      });
      if (!deleted) {
        res.status(404).json({
          ok: false,
          code: 'MEMORY_NOT_FOUND',
          message: 'Memory entry not found.',
        });
        return;
      }
      res.json({ ok: true, deleted: true, id: memoryId });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'MEMORY_DELETE_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to delete project memory.'),
      });
    }
  });

  // GET /provider-health — secret-free per-agent model health, latency, quota cooldown & fallback disclosure
  router.get('/provider-health', (_req, res) => {
    const creds = getMultiAgentCredentialSummary(options.env);
    const providerHealth = orchestrator.providerHealth.getSnapshots(creds, creds.fallbackModel);
    res.json({
      ok: true,
      model: creds.model,
      fallbackModel: creds.fallbackModel,
      usingSharedFallback: creds.usingSharedFallback,
      quotaDisclosure: creds.quotaDisclosure,
      agents: providerHealth,
    });
  });

  // GET /workforce/contract — secret-free Workforce V2 compatibility contract & effective flags
  router.get('/workforce/contract', (_req, res) => {
    res.json({
      ok: true,
      contract: getWorkforceContractSnapshot(),
      featureFlags: readWorkforceFeatureFlagsFromEnv(effectiveEnv),
    });
  });

  // GET /roles — 12 versioned specialist role profiles (optionally filtered by department)
  router.get('/roles', (req, res) => {
    const deptParam = typeof req.query['department'] === 'string' ? req.query['department'] : undefined;
    const validDept =
      deptParam && (SPECIALIST_DEPARTMENTS as readonly string[]).includes(deptParam)
        ? (deptParam as (typeof SPECIALIST_DEPARTMENTS)[number])
        : undefined;
    if (deptParam && !validDept) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_DEPARTMENT',
        message: `Department must be one of: ${SPECIALIST_DEPARTMENTS.join(', ')}.`,
      });
      return;
    }
    const roles = listSpecialistRoleProfiles(validDept);
    res.json({
      ok: true,
      department: validDept ?? null,
      count: roles.length,
      roles,
      byDepartment: validDept ? undefined : groupSpecialistRolesByDepartment(),
      note: 'Role profiles are reusable capability definitions, not active model sessions.',
    });
  });

  // GET /workforce/pool — caller-scoped reusable worker pool snapshot (real persisted records only)
  router.get('/workforce/pool', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    try {
      const workers = await orchestrator.store.listWorkers({ ownerId: caller.ownerId });
      const activeAssignments = workers.filter((w) => w.currentTaskId !== null).length;
      const activeModelSessions = workers.filter((w) => w.activeModelSessionId !== null).length;
      res.json({
        ok: true,
        featureFlags: readWorkforceFeatureFlagsFromEnv(effectiveEnv),
        sizingDefaults: DEFAULT_WORKFORCE_SIZING,
        counts: {
          persistedWorkers: workers.length,
          floatingWorkers: workers.filter((w) => w.poolKind === 'floating').length,
          activeAssignments,
          activeModelSessions,
        },
        workers,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'WORKFORCE_POOL_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load worker pool snapshot.'),
      });
    }
  });

  // GET /workforce/workers — caller-scoped worker pool list
  router.get('/workforce/workers', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    try {
      const deptParam = typeof req.query['department'] === 'string' ? req.query['department'] : undefined;
      const validDept =
        deptParam && (SPECIALIST_DEPARTMENTS as readonly string[]).includes(deptParam)
          ? (deptParam as (typeof SPECIALIST_DEPARTMENTS)[number])
          : undefined;
      const runId = typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
      const workers = await orchestrator.store.listWorkers({
        ownerId: caller.ownerId,
        department: validDept,
        runId,
      });
      res.json({ ok: true, workers });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'WORKFORCE_WORKERS_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load workers.'),
      });
    }
  });

  // GET /workforce/assignments — caller-scoped assignment history
  router.get('/workforce/assignments', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
      ? req.query['runId']
      : undefined;
    const workerId = typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
      ? req.query['workerId']
      : undefined;
    const limit = parseLimit(req.query['limit'], 100, 500);
    try {
      const assignments = await orchestrator.store.listWorkerAssignments({
        ownerId: caller.ownerId,
        runId,
        workerId,
        limit,
      });
      res.json({ ok: true, assignments });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'WORKFORCE_ASSIGNMENTS_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load worker assignments.'),
      });
    }
  });

  // GET /workforce/events — caller-scoped workforce lifecycle events
  router.get('/workforce/events', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
      ? req.query['runId']
      : undefined;
    const workerId = typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
      ? req.query['workerId']
      : undefined;
    const limit = parseLimit(req.query['limit'], 100, 500);
    try {
      const events = await orchestrator.store.listWorkforceEvents({
        ownerId: caller.ownerId,
        runId,
        workerId,
        limit,
      });
      res.json({ ok: true, events });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'WORKFORCE_EVENTS_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load workforce events.'),
      });
    }
  });

  // POST /workforce/pool/ensure — feature-flag-gated idempotent pool initialization
  router.post('/workforce/pool/ensure', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be turned on before initializing the reusable worker pool.',
      });
      return;
    }
    try {
      const workers = await orchestrator.workerPool.ensurePoolForOwner(caller.ownerId);
      res.json({ ok: true, workers, sizing: orchestrator.workerPool.getSizing() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'WORKFORCE_POOL_INIT_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to initialize worker pool.'),
      });
    }
  });

  // POST /workforce/workers/:workerId/release — release worker and wipe private context
  router.post('/workforce/workers/:workerId/release', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const workerId = paramStr(req, 'workerId');
    if (!isSafeId(workerId)) {
      res.status(400).json({ ok: false, code: 'INVALID_WORKER_ID', message: 'Invalid worker ID.' });
      return;
    }
    const body = (req.body ?? {}) as { expectedContextEpoch?: unknown; reason?: unknown };
    const result = await orchestrator.workerPool.releaseWorker({
      ownerId: caller.ownerId,
      workerId,
      expectedContextEpoch:
        typeof body.expectedContextEpoch === 'number' && Number.isInteger(body.expectedContextEpoch)
          ? body.expectedContextEpoch
          : undefined,
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 300) : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({
      ok: true,
      worker: result.worker,
      wipedPrivateContext: result.wipedPrivateContext,
    });
  });

  // GET /workforce/tasks — owner-scoped hierarchical task list and tree summary
  router.get('/workforce/tasks', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    const tasks = orchestrator.allocator.listTasks({ ownerId: caller.ownerId, runId });
    const summary = orchestrator.allocator.getTaskTreeSummary(caller.ownerId, runId);
    res.json({ ok: true, tasks, summary });
  });

  // POST /workforce/tasks — feature-flag-gated hierarchical task tree registration
  router.post('/workforce/tasks', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to register hierarchical workforce tasks.',
      });
      return;
    }
    const body = (req.body ?? {}) as { tasks?: unknown };
    if (!Array.isArray(body.tasks)) {
      res.status(400).json({ ok: false, code: 'INVALID_TASKS_PAYLOAD', message: 'tasks[] is required.' });
      return;
    }
    const rawTasks = body.tasks.slice(0, 100).map((item) => {
      const t = (item ?? {}) as Record<string, unknown>;
      return {
        taskId: typeof t.taskId === 'string' ? t.taskId : '',
        ownerId: caller.ownerId,
        runId: typeof t.runId === 'string' ? t.runId : '',
        parentTaskId: typeof t.parentTaskId === 'string' ? t.parentTaskId : null,
        swarmId: typeof t.swarmId === 'string' ? t.swarmId : null,
        roleId: (typeof t.roleId === 'string' ? t.roleId : '') as (typeof SPECIALIST_ROLE_IDS)[number],
        title: typeof t.title === 'string' ? t.title : '',
        objective: typeof t.objective === 'string' ? t.objective : '',
        priority: (typeof t.priority === 'string' ? t.priority : 'normal') as 'low' | 'normal' | 'high' | 'critical',
        dependsOn: Array.isArray(t.dependsOn)
          ? t.dependsOn.filter((d): d is string => typeof d === 'string').slice(0, 50)
          : [],
      };
    });
    const result = orchestrator.allocator.registerTaskTree(caller.ownerId, rawTasks);
    if (!result.ok) {
      res.status(400).json({ ok: false, code: 'INVALID_TASK_HIERARCHY', errors: result.errors });
      return;
    }
    res.status(201).json({ ok: true, tasks: result.tasks, summary: result.summary });
  });

  // POST /workforce/schedule — feature-flag-gated fair scheduling tick
  router.post('/workforce/schedule', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to run the dynamic fair scheduler.',
      });
      return;
    }
    const body = (req.body ?? {}) as { maxAssignments?: unknown; providerThrottled?: unknown };
    const decision = await orchestrator.allocator.scheduleNext({
      ownerId: caller.ownerId,
      maxAssignments:
        typeof body.maxAssignments === 'number' && Number.isFinite(body.maxAssignments)
          ? body.maxAssignments
          : undefined,
      providerThrottled: body.providerThrottled === true,
    });
    res.json({ ok: true, decision });
  });

  // POST /workforce/tasks/:taskId/preempt — checkpoint & release worker safely
  router.post('/workforce/tasks/:taskId/preempt', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to preempt workforce tasks.',
      });
      return;
    }
    const taskId = paramStr(req, 'taskId');
    if (!isSafeId(taskId)) {
      res.status(400).json({ ok: false, code: 'INVALID_TASK_ID', message: 'Invalid task ID.' });
      return;
    }
    const body = (req.body ?? {}) as { checkpointSummary?: unknown; reason?: unknown };
    const result = await orchestrator.allocator.preemptAndCheckpointTask({
      ownerId: caller.ownerId,
      taskId,
      checkpointSummary:
        typeof body.checkpointSummary === 'string'
          ? body.checkpointSummary
          : 'Preempted by scheduler.',
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 300) : undefined,
    });
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, task: result.task, releasedWorkerId: result.releasedWorkerId });
  });

  // POST /workforce/tasks/:taskId/cancel — cancel parent and non-terminal descendants safely
  router.post('/workforce/tasks/:taskId/cancel', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to cancel workforce tasks.',
      });
      return;
    }
    const taskId = paramStr(req, 'taskId');
    if (!isSafeId(taskId)) {
      res.status(400).json({ ok: false, code: 'INVALID_TASK_ID', message: 'Invalid task ID.' });
      return;
    }
    const body = (req.body ?? {}) as { reason?: unknown };
    const result = await orchestrator.allocator.cancelTaskSubtree({
      ownerId: caller.ownerId,
      taskId,
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 300) : undefined,
    });
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : 403;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({
      ok: true,
      cancelledTaskIds: result.cancelledTaskIds,
      releasedWorkerIds: result.releasedWorkerIds,
    });
  });

  // GET /workforce/swarms — owner-scoped temporary task swarms
  router.get('/workforce/swarms', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    const swarms = orchestrator.swarms.listSwarms({ ownerId: caller.ownerId, runId });
    res.json({ ok: true, swarms });
  });

  // POST /workforce/swarms — propose a bounded temporary task swarm (gated on task_swarms_enabled)
  router.post('/workforce/swarms', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.task_swarms_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'task_swarms_enabled (and workforce_v2_enabled) must be enabled to create task swarms.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const roleIds = Array.isArray(body.roleIds)
      ? body.roleIds.filter((r): r is (typeof SPECIALIST_ROLE_IDS)[number] => typeof r === 'string')
      : [];
    const result = orchestrator.swarms.proposeSwarm({
      ownerId: caller.ownerId,
      runId: typeof body.runId === 'string' ? body.runId : '',
      parentTaskId: typeof body.parentTaskId === 'string' ? body.parentTaskId : '',
      purpose: typeof body.purpose === 'string' ? body.purpose : '',
      roleIds,
      workPackageCount: typeof body.workPackageCount === 'number' ? body.workPackageCount : 0,
      isSingleFileOrSimpleQuestion: body.isSingleFileOrSimpleQuestion === true,
      isMostlySequential: body.isMostlySequential === true,
      hasIntegrationAndReviewPlan: body.hasIntegrationAndReviewPlan === true,
      maxWorkers: typeof body.maxWorkers === 'number' ? body.maxWorkers : undefined,
      ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: result.code, reasons: result.reasons });
      return;
    }
    res.status(201).json({ ok: true, swarm: result.swarm });
  });

  // POST /workforce/swarms/:swarmId/activate — acquire bounded workers for swarm
  router.post('/workforce/swarms/:swarmId/activate', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.task_swarms_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'task_swarms_enabled must be enabled to activate task swarms.',
      });
      return;
    }
    const swarmId = paramStr(req, 'swarmId');
    if (!isSafeId(swarmId)) {
      res.status(400).json({ ok: false, code: 'INVALID_SWARM_ID', message: 'Invalid swarm ID.' });
      return;
    }
    const result = await orchestrator.swarms.activateSwarm({ ownerId: caller.ownerId, swarmId });
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ...result, ok: true });
  });

  // POST /workforce/swarms/:swarmId/dissolve — dissolve swarm and return workers cleanly to pool
  router.post('/workforce/swarms/:swarmId/dissolve', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.task_swarms_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'task_swarms_enabled must be enabled to dissolve task swarms.',
      });
      return;
    }
    const swarmId = paramStr(req, 'swarmId');
    if (!isSafeId(swarmId)) {
      res.status(400).json({ ok: false, code: 'INVALID_SWARM_ID', message: 'Invalid swarm ID.' });
      return;
    }
    const body = (req.body ?? {}) as { summary?: unknown; finalStatus?: unknown };
    const finalStatus =
      body.finalStatus === 'cancelled' || body.finalStatus === 'expired'
        ? body.finalStatus
        : 'dissolved';
    const result = await orchestrator.swarms.dissolveSwarm({
      ownerId: caller.ownerId,
      swarmId,
      finalStatus,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
    });
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : 403;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ...result, ok: true });
  });

  // GET /workforce/blackboard — owner- and project-scoped structured blackboard entries
  router.get('/workforce/blackboard', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = typeof req.query['projectId'] === 'string' ? req.query['projectId'].trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Valid projectId is required.' });
      return;
    }
    const rawType = typeof req.query['entryType'] === 'string' ? req.query['entryType'].trim() : '';
    const entryType =
      rawType && (BLACKBOARD_ENTRY_TYPES as readonly string[]).includes(rawType)
        ? (rawType as BlackboardEntryType)
        : undefined;
    const entries = orchestrator.blackboard.listEntries({
      ownerId: caller.ownerId,
      projectId,
      entryType,
    });
    const summary = orchestrator.blackboard.getBoundedSummary({
      ownerId: caller.ownerId,
      projectId,
    });
    res.json({ ok: true, projectId, entries, summary });
  });

  // POST /workforce/blackboard — post typed fact with automatic conflict detection
  router.post('/workforce/blackboard', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to post blackboard entries.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const entryType = typeof body.entryType === 'string' ? body.entryType.trim() : '';
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (
      !isSafeId(projectId) ||
      !(BLACKBOARD_ENTRY_TYPES as readonly string[]).includes(entryType) ||
      !key ||
      typeof body.value !== 'object' ||
      body.value === null ||
      Array.isArray(body.value)
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_BLACKBOARD_ENTRY',
        message: `Valid projectId, entryType (${BLACKBOARD_ENTRY_TYPES.join('|')}), key, and object value are required.`,
      });
      return;
    }
    const result = orchestrator.blackboard.postEntry({
      ownerId: caller.ownerId,
      projectId,
      runId: typeof body.runId === 'string' ? body.runId : null,
      swarmId: typeof body.swarmId === 'string' ? body.swarmId : null,
      entryType: entryType as BlackboardEntryType,
      key,
      value: body.value as Record<string, unknown>,
      sourceEvidenceIds: Array.isArray(body.sourceEvidenceIds)
        ? body.sourceEvidenceIds.filter((s): s is string => typeof s === 'string')
        : [],
      baseRevision: typeof body.baseRevision === 'string' ? body.baseRevision : null,
      expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
    });
    res.status(201).json({ ok: true, ...result });
  });

  // POST /workforce/blackboard/:entryId/validate — evidence-gated fact validation & conflict reconciliation
  router.post('/workforce/blackboard/:entryId/validate', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to validate blackboard entries.',
      });
      return;
    }
    const entryId = paramStr(req, 'entryId');
    if (!isSafeId(entryId)) {
      res.status(400).json({ ok: false, code: 'INVALID_ENTRY_ID', message: 'Invalid entry ID.' });
      return;
    }
    const body = (req.body ?? {}) as { evidenceIds?: unknown; resolveConflicts?: unknown };
    const evidenceIds = Array.isArray(body.evidenceIds)
      ? body.evidenceIds.filter((e): e is string => typeof e === 'string')
      : [];
    const result = orchestrator.blackboard.validateEntry({
      ownerId: caller.ownerId,
      entryId,
      evidenceIds,
      resolveConflicts: body.resolveConflicts !== false,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 400;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ...result, ok: true });
  });

  // GET /workforce/events/replay — cursor-resumable REST replay backed by outbox
  router.get('/workforce/events/replay', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const afterCursor = typeof req.query['after'] === 'string' ? req.query['after'].trim() : null;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    const limit = parseLimit(req.query['limit'], 50, 200);
    const page = orchestrator.outbox.listAfterCursor({
      ownerId: caller.ownerId,
      projectId,
      runId,
      afterCursor,
      limit,
    });
    res.json({ ok: true, ...page });
  });

  // Shared owner-isolated SSE stream handler with Last-Event-ID replay, gap warning & dedup.
  const streamWorkforceEventsSse = (
    req: express.Request,
    res: express.Response,
    ownerId: string,
    scope: { projectId?: string; runId?: string },
  ): void => {
    const headerLastEventId =
      typeof req.headers['last-event-id'] === 'string'
        ? req.headers['last-event-id'].trim()
        : Array.isArray(req.headers['last-event-id'])
          ? (req.headers['last-event-id'][0] ?? '').trim()
          : '';
    const queryAfter = typeof req.query['after'] === 'string' ? req.query['after'].trim() : '';
    const afterCursor = headerLastEventId || queryAfter || null;
    const replayLimit = parseLimit(req.query['limit'], 100, 200);

    const safeWrite = (chunk: string): boolean => {
      if (res.writableEnded || res.destroyed) return false;
      try {
        res.write(chunk);
        return true;
      } catch {
        return false;
      }
    };

    const sentEventIds = new Set<string>();
    const markSent = (eventId: string): boolean => {
      if (sentEventIds.has(eventId)) return false;
      sentEventIds.add(eventId);
      if (sentEventIds.size > 1_000) {
        const oldest = sentEventIds.values().next().value;
        if (oldest) sentEventIds.delete(oldest);
      }
      return true;
    };

    let cleanedUp = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let subRef: { unsubscribe: () => void } | null = null;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      subRef?.unsubscribe();
      subRef = null;
    };

    const sub = orchestrator.liveStream.subscribe({
      ownerId,
      projectId: scope.projectId,
      runId: scope.runId,
      onEvent: (event) => {
        if (!markSent(event.eventId)) return;
        const ok = safeWrite(
          `id: ${event.cursor}\nevent: workforce_event\ndata: ${JSON.stringify(event)}\n\n`,
        );
        if (!ok) cleanup();
      },
    });
    if (!sub.ok) {
      res.status(429).json({ ok: false, code: sub.code, message: sub.reason });
      return;
    }
    subRef = sub;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    safeWrite('retry: 3000\n\n');

    const earliest = orchestrator.outbox.listAfterCursor({
      ownerId,
      projectId: scope.projectId,
      runId: scope.runId,
      afterCursor: null,
      limit: 1,
    }).events[0];
    const earliestRetainedCursor = earliest?.cursor ?? null;

    let historyGap = false;
    if (afterCursor) {
      const parsedAfter = decodeEventCursor(afterCursor);
      const parsedEarliest = earliest ? decodeEventCursor(earliest.cursor) : null;
      if (!parsedAfter) {
        historyGap = earliest !== undefined;
      } else if (parsedEarliest && compareEventCursors(parsedAfter, parsedEarliest) < 0) {
        historyGap = true;
      }
    }

    if (historyGap) {
      safeWrite(
        `event: history_gap\ndata: ${JSON.stringify({
          afterCursor,
          earliestRetainedCursor,
          reason: 'One or more events after the requested cursor are no longer retained. Refresh snapshot to resync.',
        })}\n\n`,
      );
    }

    const replay = orchestrator.outbox.listAfterCursor({
      ownerId,
      projectId: scope.projectId,
      runId: scope.runId,
      afterCursor,
      limit: replayLimit,
    });
    let replayedCount = 0;
    for (const event of replay.events) {
      if (!markSent(event.eventId)) continue;
      replayedCount += 1;
      safeWrite(`id: ${event.cursor}\nevent: workforce_event\ndata: ${JSON.stringify(event)}\n\n`);
    }

    safeWrite(
      `event: stream_ready\ndata: ${JSON.stringify({
        projectId: scope.projectId ?? null,
        runId: scope.runId ?? null,
        replayedCount,
        hasMore: replay.hasMore,
        historyGap,
        nextCursor: replay.nextCursor ?? afterCursor ?? null,
        earliestRetainedCursor,
      })}\n\n`,
    );

    heartbeat = setInterval(() => {
      if (!safeWrite(': heartbeat\n\n')) {
        cleanup();
      }
    }, 25_000);
    if (typeof heartbeat.unref === 'function') {
      heartbeat.unref();
    }

    req.on('close', cleanup);
    res.on('close', cleanup);
  };

  // GET /workforce/events/stream — owner-isolated SSE stream with Last-Event-ID replay & gap detection
  router.get('/workforce/events/stream', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    streamWorkforceEventsSse(req, res, caller.ownerId, { projectId, runId });
  });

  // GET /workforce/outbox/dead-letters — owner-scoped dead-letter event inspection
  router.get('/workforce/outbox/dead-letters', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const limit = parseLimit(req.query['limit'], 50, 200);
    res.json({ ok: true, events: orchestrator.outbox.listDeadLetters(caller.ownerId, limit) });
  });

  // POST /workforce/messages/any-to-any — permission-scoped any-to-any messaging with idempotency
  router.post('/workforce/messages/any-to-any', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled for any-to-any workforce messaging.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = orchestrator.messageBus.publishAnyToAny({
      ownerId: caller.ownerId,
      projectId: typeof body.projectId === 'string' ? body.projectId : null,
      runId: typeof body.runId === 'string' ? body.runId : null,
      taskId: typeof body.taskId === 'string' ? body.taskId : null,
      fromIdentity: typeof body.fromIdentity === 'string' ? body.fromIdentity : '',
      toIdentity: typeof body.toIdentity === 'string' ? body.toIdentity : '',
      messageType: typeof body.messageType === 'string' ? body.messageType : '',
      payload:
        typeof body.payload === 'object' && body.payload !== null && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {},
      correlationId: typeof body.correlationId === 'string' ? body.correlationId : null,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
    });
    if (!result.ok) {
      res.status(result.code === 'PERMISSION_DENIED' ? 403 : 400).json({ ...result, ok: false });
      return;
    }
    if (!result.deduplicated) {
      await orchestrator.liveStream.publishAndBroadcast({
        ownerId: caller.ownerId,
        projectId: result.message.projectId,
        runId: result.message.runId,
        taskId: result.message.taskId,
        eventType: 'MESSAGE_SENT',
        payload: {
          messageId: result.message.messageId,
          fromIdentity: result.message.fromIdentity,
          toIdentity: result.message.toIdentity,
          messageType: result.message.messageType,
        },
        correlationId: result.message.correlationId,
        idempotencyKey: result.message.idempotencyKey
          ? `msg_evt:${result.message.idempotencyKey}`
          : null,
      });
    }
    res.status(result.deduplicated ? 200 : 201).json({ ...result, ok: true });
  });

  // POST /workforce/messages/:messageId/ack — separate delivery vs processing acknowledgement
  router.post('/workforce/messages/:messageId/ack', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const messageId = paramStr(req, 'messageId');
    if (!isSafeId(messageId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MESSAGE_ID', message: 'Invalid message ID.' });
      return;
    }
    const body = (req.body ?? {}) as {
      recipientId?: unknown;
      kind?: unknown;
      status?: unknown;
      error?: unknown;
    };
    const recipientId = typeof body.recipientId === 'string' ? body.recipientId.trim() : '';
    if (!recipientId) {
      res.status(400).json({ ok: false, code: 'INVALID_RECIPIENT', message: 'recipientId is required.' });
      return;
    }
    if (body.kind === 'processing') {
      const receipt = orchestrator.outbox.recordProcessingReceipt({
        ownerId: caller.ownerId,
        messageId,
        recipientId,
        status: body.status === 'failed' ? 'failed' : 'processed',
        error: typeof body.error === 'string' ? body.error : null,
      });
      res.json({ ok: true, receipt });
      return;
    }
    const receipt = orchestrator.outbox.recordDeliveryReceipt({
      ownerId: caller.ownerId,
      messageId,
      recipientId,
      status: body.status === 'failed' ? 'failed' : 'delivered',
      error: typeof body.error === 'string' ? body.error : null,
    });
    res.json({ ok: true, receipt });
  });

  // GET /workforce/awareness/preflight — authoritative preflight task awareness snapshot (Spec 10.3)
  router.get('/workforce/awareness/preflight', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = typeof req.query['projectId'] === 'string' ? req.query['projectId'].trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Valid projectId is required.' });
      return;
    }
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    const workerId =
      typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
        ? req.query['workerId']
        : undefined;
    const parseCsv = (val: unknown) =>
      typeof val === 'string'
        ? val.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30)
        : undefined;

    const snapshot = orchestrator.awareness.getPreflightSnapshot({
      ownerId: caller.ownerId,
      projectId,
      runId,
      workerId,
      targetPaths: parseCsv(req.query['paths']),
      targetSymbols: parseCsv(req.query['symbols']),
      targetContracts: parseCsv(req.query['contracts']),
    });
    res.json({ ok: true, snapshot });
  });

  // POST /workforce/awareness/duplicates — multi-signal duplicate/overlap detection (Spec 10.4)
  router.post('/workforce/awareness/duplicates', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled for duplicate-task awareness checks.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const objective = typeof body.objective === 'string' ? body.objective.trim() : '';
    if (!title) {
      res.status(400).json({ ok: false, code: 'INVALID_CANDIDATE', message: 'title is required.' });
      return;
    }
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];

    const detection = orchestrator.awareness.detectDuplicates({
      ownerId: caller.ownerId,
      runId: typeof body.runId === 'string' && isSafeId(body.runId) ? body.runId : undefined,
      includeTerminal: body.includeTerminal === true,
      candidate: {
        taskId: typeof body.taskId === 'string' ? body.taskId : undefined,
        parentTaskId: typeof body.parentTaskId === 'string' ? body.parentTaskId : null,
        title,
        objective,
        acceptanceCriteria: toStrArr(body.acceptanceCriteria),
        targetPaths: toStrArr(body.targetPaths),
        targetSymbols: toStrArr(body.targetSymbols),
        targetContracts: toStrArr(body.targetContracts),
        issueRef: typeof body.issueRef === 'string' ? body.issueRef : null,
        failureFingerprint: typeof body.failureFingerprint === 'string' ? body.failureFingerprint : null,
      },
    });

    let recordedDecision = null;
    if (body.recordDecision && typeof body.recordDecision === 'object') {
      const dec = body.recordDecision as Record<string, unknown>;
      const targetTaskId = typeof dec.targetTaskId === 'string' ? dec.targetTaskId.trim() : '';
      const validDecisionTypes: CoalescingDecisionType[] = [
        'coalesced', 'attached', 'split', 'reassigned', 'rejected', 'kept_independent',
      ];
      const validClasses: TaskOverlapClassification[] = [
        'exact_duplicate', 'overlapping_work', 'related_independent', 'false_positive',
      ];
      const decisionType =
        typeof dec.decision === 'string' && validDecisionTypes.includes(dec.decision as CoalescingDecisionType)
          ? (dec.decision as CoalescingDecisionType)
          : null;
      const classification =
        typeof dec.classification === 'string' && validClasses.includes(dec.classification as TaskOverlapClassification)
          ? (dec.classification as TaskOverlapClassification)
          : detection.matches[0]?.classification ?? 'related_independent';
      if (targetTaskId && decisionType) {
        recordedDecision = await orchestrator.awareness.recordCoalescingDecision({
          ownerId: caller.ownerId,
          projectId: typeof body.projectId === 'string' ? body.projectId : null,
          runId: typeof body.runId === 'string' ? body.runId : null,
          decision: decisionType,
          sourceTaskId: typeof body.taskId === 'string' ? body.taskId : null,
          targetTaskId,
          affectedTaskIds: toStrArr(dec.affectedTaskIds),
          classification,
          reason: typeof dec.reason === 'string' ? dec.reason : 'Recorded via awareness duplicate check.',
          actorId: caller.userId,
        });
      }
    }

    res.json({ ok: true, ...detection, recordedDecision });
  });

  // GET /workforce/awareness/decisions — owner-scoped coalescing/split decision audit log
  router.get('/workforce/awareness/decisions', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    const limit = parseLimit(req.query['limit'], 50, 200);
    const decisions = orchestrator.awareness.listCoalescingDecisions(caller.ownerId, runId, limit);
    res.json({ ok: true, decisions });
  });

  // GET /workforce/subscriptions — owner-scoped dependency subscriptions
  router.get('/workforce/subscriptions', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const subscriberWorkerId =
      typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
        ? req.query['workerId']
        : undefined;
    const subscriptions = orchestrator.awareness.listSubscriptions({
      ownerId: caller.ownerId,
      projectId,
      subscriberWorkerId,
    });
    res.json({ ok: true, subscriptions });
  });

  // POST /workforce/subscriptions — subscribe worker/task to path/symbol/contract changes (Spec 10.5)
  router.post('/workforce/subscriptions', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to register dependency subscriptions.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const subscriberWorkerId =
      typeof body.subscriberWorkerId === 'string' ? body.subscriberWorkerId.trim() : '';
    if (!isSafeId(projectId) || !isSafeId(subscriberWorkerId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_SUBSCRIPTION',
        message: 'Valid projectId and subscriberWorkerId are required.',
      });
      return;
    }
    const roleId =
      typeof body.roleId === 'string' && (SPECIALIST_ROLE_IDS as readonly string[]).includes(body.roleId)
        ? (body.roleId as (typeof SPECIALIST_ROLE_IDS)[number])
        : null;
    const result = orchestrator.awareness.subscribeDependency({
      ownerId: caller.ownerId,
      projectId,
      subscriberWorkerId,
      roleId,
      taskId: typeof body.taskId === 'string' ? body.taskId : null,
      targetPath: typeof body.targetPath === 'string' ? body.targetPath : null,
      targetSymbol: typeof body.targetSymbol === 'string' ? body.targetSymbol : null,
      targetContract: typeof body.targetContract === 'string' ? body.targetContract : null,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.status(result.deduplicated ? 200 : 201).json({ ...result, ok: true });
  });

  // DELETE /workforce/subscriptions/:subscriptionId — remove a dependency subscription
  router.delete('/workforce/subscriptions/:subscriptionId', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to remove dependency subscriptions.',
      });
      return;
    }
    const subscriptionId = paramStr(req, 'subscriptionId');
    if (!isSafeId(subscriptionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_SUBSCRIPTION_ID', message: 'Invalid subscriptionId.' });
      return;
    }
    const deleted = orchestrator.awareness.unsubscribeDependency(caller.ownerId, subscriptionId);
    if (!deleted) {
      res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Subscription not found.' });
      return;
    }
    res.json({ ok: true, deleted: true, subscriptionId });
  });

  // POST /workforce/awareness/change-impact — emit targeted change-impact alert & mark stale contexts
  router.post('/workforce/awareness/change-impact', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to publish change-impact alerts.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const impactSummary = typeof body.impactSummary === 'string' ? body.impactSummary.trim() : '';
    if (!isSafeId(projectId) || !impactSummary) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_CHANGE_IMPACT',
        message: 'Valid projectId and impactSummary are required.',
      });
      return;
    }
    const validCategories: ChangeImpactCategory[] = [
      'api_contract', 'android_bridge_or_permission', 'database_schema',
      'shared_interface', 'reviewed_patch', 'code_or_fixture', 'repo_evidence', 'other',
    ];
    const category =
      typeof body.category === 'string' && validCategories.includes(body.category as ChangeImpactCategory)
        ? (body.category as ChangeImpactCategory)
        : 'other';
    const validActions: ChangeImpactRequiredAction[] = ['acknowledge', 'rebase', 'recheck', 'retest', 'none'];
    const requiredAction =
      typeof body.requiredAction === 'string' && validActions.includes(body.requiredAction as ChangeImpactRequiredAction)
        ? (body.requiredAction as ChangeImpactRequiredAction)
        : 'recheck';
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];

    const alert = await orchestrator.awareness.publishChangeImpact({
      ownerId: caller.ownerId,
      projectId,
      runId: typeof body.runId === 'string' && isSafeId(body.runId) ? body.runId : null,
      category,
      changedPaths: toStrArr(body.changedPaths),
      changedSymbols: toStrArr(body.changedSymbols),
      changedContracts: toStrArr(body.changedContracts),
      oldRevision: typeof body.oldRevision === 'string' ? body.oldRevision : null,
      newRevision: typeof body.newRevision === 'string' ? body.newRevision : null,
      impactSummary,
      diffRef: typeof body.diffRef === 'string' ? body.diffRef : null,
      requiredAction,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
    });
    res.status(201).json({ ok: true, alert });
  });

  // GET /workforce/awareness/alerts — owner-scoped change-impact alert history
  router.get('/workforce/awareness/alerts', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const workerId =
      typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
        ? req.query['workerId']
        : undefined;
    const limit = parseLimit(req.query['limit'], 50, 200);
    const alerts = orchestrator.awareness.listChangeImpactAlerts({
      ownerId: caller.ownerId,
      projectId,
      workerId,
      limit,
    });
    res.json({ ok: true, alerts });
  });

  // POST /workforce/awareness/context/refresh — acknowledge stale dependency changes and clear stale flag
  router.post('/workforce/awareness/context/refresh', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to refresh worker awareness context.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : '';
    if (!isSafeId(projectId) || !isSafeId(workerId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_REFRESH_REQUEST',
        message: 'Valid projectId and workerId are required.',
      });
      return;
    }
    const freshness = orchestrator.awareness.refreshWorkerContext({
      ownerId: caller.ownerId,
      projectId,
      workerId,
      revision: typeof body.revision === 'string' ? body.revision : null,
      alertIds: Array.isArray(body.alertIds)
        ? body.alertIds.filter((x): x is string => typeof x === 'string').slice(0, 50)
        : undefined,
    });
    res.json({ ok: true, freshness });
  });

  // GET /workforce/memory — bounded, scope- & revision-aware layered project memory retrieval (Spec 28.8)
  router.get('/workforce/memory', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = typeof req.query['projectId'] === 'string' ? req.query['projectId'].trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Valid projectId is required.' });
      return;
    }
    const rawClasses = typeof req.query['classes'] === 'string' ? req.query['classes'] : '';
    const classes = rawClasses
      ? rawClasses
          .split(',')
          .map((c) => c.trim())
          .filter((c): c is LayeredMemoryClass =>
            (LAYERED_MEMORY_CLASSES as readonly string[]).includes(c),
          )
      : undefined;
    const result = orchestrator.layeredMemory.retrieveBounded({
      ownerId: caller.ownerId,
      projectId,
      classes,
      query: typeof req.query['q'] === 'string' ? req.query['q'].slice(0, 200) : undefined,
      currentRevision:
        typeof req.query['revision'] === 'string' ? req.query['revision'].slice(0, 80) : undefined,
      includeStale: req.query['includeStale'] !== 'false',
      includeDisputed: req.query['includeDisputed'] !== 'false',
      includeArchived: req.query['includeArchived'] === 'true',
      maxItems: parseLimit(req.query['limit'], 12, 50),
      maxChars: parseLimit(req.query['maxChars'], 3500, 16000),
    });
    res.json({ ok: true, projectId, ...result });
  });

  // POST /workforce/memory — propose a layered memory entry (Spec 28.8.2–28.8.3)
  router.post('/workforce/memory', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to write layered project memories.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const memoryClass = typeof body.memoryClass === 'string' ? body.memoryClass.trim() : '';
    if (!isSafeId(projectId) || !(LAYERED_MEMORY_CLASSES as readonly string[]).includes(memoryClass)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MEMORY_REQUEST',
        message: `Valid projectId and memoryClass (${LAYERED_MEMORY_CLASSES.join('|')}) are required.`,
      });
      return;
    }
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 40) : [];
    const confidence =
      body.confidence === 'LOW' || body.confidence === 'MEDIUM' || body.confidence === 'HIGH'
        ? (body.confidence as LayeredMemoryConfidence)
        : undefined;
    const sensitivity =
      body.sensitivity === 'internal' ||
      body.sensitivity === 'restricted' ||
      body.sensitivity === 'public_summary'
        ? (body.sensitivity as LayeredMemorySensitivity)
        : undefined;

    const outcome = orchestrator.layeredMemory.proposeMemory({
      ownerId: caller.ownerId,
      projectId,
      memoryClass: memoryClass as LayeredMemoryClass,
      key: typeof body.key === 'string' ? body.key : '',
      title: typeof body.title === 'string' ? body.title : '',
      content: typeof body.content === 'string' ? body.content : '',
      structuredData:
        typeof body.structuredData === 'object' &&
        body.structuredData !== null &&
        !Array.isArray(body.structuredData)
          ? (body.structuredData as Record<string, unknown>)
          : undefined,
      sourceEvidenceIds: toStrArr(body.sourceEvidenceIds),
      linkedPaths: toStrArr(body.linkedPaths),
      authorId: typeof body.authorId === 'string' && body.authorId.trim() ? body.authorId : caller.userId,
      validatorId: typeof body.validatorId === 'string' ? body.validatorId : null,
      repoRevision: typeof body.repoRevision === 'string' ? body.repoRevision : null,
      contractVersion: typeof body.contractVersion === 'string' ? body.contractVersion : null,
      confidence,
      sensitivity,
      revalidationTrigger:
        typeof body.revalidationTrigger === 'string' ? body.revalidationTrigger : null,
      expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
      supersedesId: typeof body.supersedesId === 'string' ? body.supersedesId : null,
    });
    if (!outcome.ok) {
      res.status(outcome.code === 'MEMORY_LIMIT_EXCEEDED' ? 429 : 400).json({ ...outcome, ok: false });
      return;
    }
    res.status(outcome.result.deduplicated ? 200 : 201).json({ ok: true, ...outcome.result });
  });

  // POST /workforce/memory/:memoryId/confirm — evidence-gated memory confirmation
  router.post('/workforce/memory/:memoryId/confirm', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to confirm layered memories.',
      });
      return;
    }
    const memoryId = paramStr(req, 'memoryId');
    if (!isSafeId(memoryId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MEMORY_ID', message: 'Invalid memoryId.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const evidenceIds = Array.isArray(body.evidenceIds)
      ? body.evidenceIds.filter((e): e is string => typeof e === 'string').slice(0, 30)
      : [];
    const outcome = orchestrator.layeredMemory.confirmMemory({
      ownerId: caller.ownerId,
      memoryId,
      validatorId:
        typeof body.validatorId === 'string' && body.validatorId.trim()
          ? body.validatorId
          : caller.userId,
      evidenceIds,
      supersedeDisputed: body.supersedeDisputed !== false,
    });
    if (!outcome.ok) {
      const status =
        outcome.code === 'NOT_FOUND' ? 404 : outcome.code === 'OWNER_MISMATCH' ? 403 : 400;
      res.status(status).json({ ok: false, code: outcome.code, message: outcome.reason });
      return;
    }
    res.json({ ...outcome, ok: true });
  });

  // POST /workforce/memory/invalidate — mark affected memories stale after code/revision changes
  router.post('/workforce/memory/invalidate', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to invalidate layered memories.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Valid projectId is required.' });
      return;
    }
    const result = orchestrator.layeredMemory.invalidateForChange({
      ownerId: caller.ownerId,
      projectId,
      changedPaths: Array.isArray(body.changedPaths)
        ? body.changedPaths.filter((p): p is string => typeof p === 'string').slice(0, 50)
        : undefined,
      newRevision: typeof body.newRevision === 'string' ? body.newRevision : null,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
    res.json({ ok: true, ...result });
  });

  // POST /workforce/memory/hygiene — deduplicate and archive expired/retention-stale memories
  router.post('/workforce/memory/hygiene', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to run memory hygiene.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Valid projectId is required.' });
      return;
    }
    const report = orchestrator.layeredMemory.runHygiene({
      ownerId: caller.ownerId,
      projectId,
      retentionMs:
        typeof body.retentionMs === 'number' && Number.isFinite(body.retentionMs)
          ? body.retentionMs
          : undefined,
    });
    res.json({ ok: true, projectId, report });
  });

  // DELETE /workforce/memory/project/:projectId — owner- and project-scoped layered memory wipe
  router.delete('/workforce/memory/project/:projectId', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to delete project memories.',
      });
      return;
    }
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const deletedCount = orchestrator.layeredMemory.deleteProjectMemories(caller.ownerId, projectId);
    res.json({ ok: true, projectId, deletedCount });
  });

  // GET /workforce/workspaces — owner-scoped isolated worker workspaces
  router.get('/workforce/workspaces', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const workerId =
      typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
        ? req.query['workerId']
        : undefined;
    const rawStatus = typeof req.query['status'] === 'string' ? req.query['status'] : '';
    const status =
      rawStatus === 'active' ||
      rawStatus === 'preserved' ||
      rawStatus === 'committed' ||
      rawStatus === 'archived'
        ? (rawStatus as WorkspaceStatus)
        : undefined;
    const workspaces = orchestrator.workspaces.listWorkspaces({
      ownerId: caller.ownerId,
      projectId,
      workerId,
      status,
    });
    res.json({ ok: true, workspaces });
  });

  // POST /workforce/workspaces — create isolated patch-overlay workspace anchored to immutable baseRevision
  router.post('/workforce/workspaces', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to create isolated workspaces.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : '';
    const baseRevision = typeof body.baseRevision === 'string' ? body.baseRevision.trim() : '';
    if (!isSafeId(projectId) || !isSafeId(workerId) || !baseRevision) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_WORKSPACE_REQUEST',
        message: 'Valid projectId, workerId, and immutable baseRevision are required.',
      });
      return;
    }
    const isolationMode: WorkspaceIsolationMode =
      body.isolationMode === 'git_worktree' ? 'git_worktree' : 'patch_overlay';
    const result = orchestrator.workspaces.createWorkspace({
      ownerId: caller.ownerId,
      projectId,
      runId: typeof body.runId === 'string' && isSafeId(body.runId) ? body.runId : null,
      taskId: typeof body.taskId === 'string' && isSafeId(body.taskId) ? body.taskId : null,
      workerId,
      baseRevision,
      isolationMode,
    });
    if (!result.ok) {
      res.status(result.code === 'WORKSPACE_LIMIT_EXCEEDED' ? 429 : 400).json({ ...result, ok: false });
      return;
    }
    res.status(201).json({ ok: true, workspace: result.workspace });
  });

  // POST /workforce/workspaces/:workspaceId/stage — stage an isolated file overlay inside the worker workspace
  router.post('/workforce/workspaces/:workspaceId/stage', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to stage files in workspaces.',
      });
      return;
    }
    const workspaceId = paramStr(req, 'workspaceId');
    if (!isSafeId(workspaceId)) {
      res.status(400).json({ ok: false, code: 'INVALID_WORKSPACE_ID', message: 'Invalid workspaceId.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.path !== 'string' || typeof body.content !== 'string') {
      res.status(400).json({ ok: false, code: 'INVALID_STAGE_INPUT', message: 'path and content are required.' });
      return;
    }
    const result = orchestrator.workspaces.stageFileOverlay({
      ownerId: caller.ownerId,
      workspaceId,
      filePath: body.path,
      content: body.content,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 400;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, path: result.path, workspace: result.workspace });
  });

  // POST /workforce/workspaces/:workspaceId/archive — archive/clean an isolated workspace
  router.post('/workforce/workspaces/:workspaceId/archive', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to archive workspaces.',
      });
      return;
    }
    const workspaceId = paramStr(req, 'workspaceId');
    if (!isSafeId(workspaceId)) {
      res.status(400).json({ ok: false, code: 'INVALID_WORKSPACE_ID', message: 'Invalid workspaceId.' });
      return;
    }
    const archived = orchestrator.workspaces.archiveWorkspace(caller.ownerId, workspaceId);
    if (!archived) {
      res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Workspace not found.' });
      return;
    }
    res.json({ ok: true, workspace: archived });
  });

  // GET /workforce/leases — owner-scoped file/symbol/module lease inspection
  router.get('/workforce/leases', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const workerId =
      typeof req.query['workerId'] === 'string' && isSafeId(req.query['workerId'])
        ? req.query['workerId']
        : undefined;
    const rawStatus = typeof req.query['status'] === 'string' ? req.query['status'] : '';
    const status =
      rawStatus === 'active' || rawStatus === 'expired' || rawStatus === 'released'
        ? (rawStatus as LeaseStatus)
        : undefined;
    const leases = orchestrator.leases.listLeases({
      ownerId: caller.ownerId,
      projectId,
      workerId,
      status,
    });
    res.json({ ok: true, leases });
  });

  // POST /workforce/leases/acquire — acquire exclusive file/symbol/module lease with fencing token
  router.post('/workforce/leases/acquire', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to acquire resource leases.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
    const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : '';
    const resourcePath = typeof body.resourcePath === 'string' ? body.resourcePath.trim() : '';
    const baseRevision = typeof body.baseRevision === 'string' ? body.baseRevision.trim() : '';
    if (!isSafeId(projectId) || !isSafeId(taskId) || !isSafeId(workerId) || !resourcePath || !baseRevision) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_LEASE_REQUEST',
        message: 'projectId, taskId, workerId, resourcePath, and baseRevision are required.',
      });
      return;
    }
    const resourceType: LeaseResourceType =
      body.resourceType === 'symbol' || body.resourceType === 'module'
        ? body.resourceType
        : 'file';
    const result = orchestrator.leases.acquireLease({
      ownerId: caller.ownerId,
      projectId,
      taskId,
      workerId,
      resourceType,
      resourcePath,
      symbolName: typeof body.symbolName === 'string' ? body.symbolName : null,
      baseRevision,
      ttlMs: typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) ? body.ttlMs : undefined,
    });
    if (!result.ok) {
      res.status(result.code === 'LEASE_CONFLICT' ? 409 : 400).json({ ...result, ok: false });
      return;
    }
    res.status(201).json({ ok: true, lease: result.lease });
  });

  // POST /workforce/leases/:leaseId/renew — renew active lease (rejects stale/expired workers)
  router.post('/workforce/leases/:leaseId/renew', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to renew leases.',
      });
      return;
    }
    const leaseId = paramStr(req, 'leaseId');
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (
      !isSafeId(leaseId) ||
      typeof body.workerId !== 'string' ||
      typeof body.fencingToken !== 'number'
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_RENEW_REQUEST',
        message: 'Valid leaseId, workerId, and numeric fencingToken are required.',
      });
      return;
    }
    const result = orchestrator.leases.renewLease({
      ownerId: caller.ownerId,
      leaseId,
      workerId: body.workerId.trim(),
      fencingToken: body.fencingToken,
      ttlMs: typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) ? body.ttlMs : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, lease: result.lease });
  });

  // POST /workforce/leases/:leaseId/release — release active lease cleanly
  router.post('/workforce/leases/:leaseId/release', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to release leases.',
      });
      return;
    }
    const leaseId = paramStr(req, 'leaseId');
    if (!isSafeId(leaseId)) {
      res.status(400).json({ ok: false, code: 'INVALID_LEASE_ID', message: 'Invalid leaseId.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = orchestrator.leases.releaseLease({
      ownerId: caller.ownerId,
      leaseId,
      workerId: typeof body.workerId === 'string' ? body.workerId.trim() : undefined,
      fencingToken: typeof body.fencingToken === 'number' ? body.fencingToken : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, lease: result.lease });
  });

  // POST /workforce/leases/reconcile — revoke expired/orphaned leases for caller owner
  router.post('/workforce/leases/reconcile', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to reconcile expired leases.',
      });
      return;
    }
    const expired = orchestrator.leases.reconcileExpiredLeases(caller.ownerId);
    res.json({ ok: true, expiredCount: expired.length, expired });
  });

  // GET /workforce/transactions — owner-scoped edit transaction records
  router.get('/workforce/transactions', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && isSafeId(req.query['projectId'])
        ? req.query['projectId']
        : undefined;
    const rawStatus = typeof req.query['status'] === 'string' ? req.query['status'] : '';
    const validStatuses: EditTransactionStatus[] = [
      'staged', 'conflict', 'committed', 'rolled_back', 'rejected',
    ];
    const status = validStatuses.includes(rawStatus as EditTransactionStatus)
      ? (rawStatus as EditTransactionStatus)
      : undefined;
    const transactions = orchestrator.editTransactions.listTransactions({
      ownerId: caller.ownerId,
      projectId,
      status,
    });
    res.json({ ok: true, transactions });
  });

  // POST /workforce/transactions/submit — fencing-checked three-way merge submission linked to ai_code_changesets
  router.post('/workforce/transactions/submit', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to submit edit transactions.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
    const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : '';
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
    if (
      !isSafeId(projectId) ||
      !isSafeId(taskId) ||
      !isSafeId(workerId) ||
      !isSafeId(workspaceId) ||
      typeof body.fencingToken !== 'number'
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TRANSACTION_REQUEST',
        message: 'Valid projectId, taskId, workerId, workspaceId, and numeric fencingToken are required.',
      });
      return;
    }
    const baseFiles =
      typeof body.baseFiles === 'object' && body.baseFiles !== null && !Array.isArray(body.baseFiles)
        ? (body.baseFiles as Record<string, string>)
        : undefined;
    const result = await orchestrator.editTransactions.submitTransaction({
      ownerId: caller.ownerId,
      projectId,
      runId: typeof body.runId === 'string' && isSafeId(body.runId) ? body.runId : null,
      taskId,
      workerId,
      workspaceId,
      fencingToken: body.fencingToken,
      parentTxId: typeof body.parentTxId === 'string' ? body.parentTxId : null,
      baseFiles,
      repository: typeof body.repository === 'string' ? body.repository : undefined,
      baseBranch: typeof body.baseBranch === 'string' ? body.baseBranch : undefined,
      taskBranch: typeof body.taskBranch === 'string' ? body.taskBranch : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'MERGE_CONFLICT' || result.code === 'STALE_FENCING_TOKEN' ? 409 : 400;
      res.status(status).json({ ...result, ok: false });
      return;
    }
    res.status(201).json({ ok: true, transaction: result.transaction, changeset: result.changeset });
  });

  // POST /workforce/transactions/:txId/commit — atomically commit merged transaction into integration head
  router.post('/workforce/transactions/:txId/commit', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to commit edit transactions.',
      });
      return;
    }
    const txId = paramStr(req, 'txId');
    if (!isSafeId(txId)) {
      res.status(400).json({ ok: false, code: 'INVALID_TX_ID', message: 'Invalid txId.' });
      return;
    }
    const result = await orchestrator.editTransactions.commitTransaction({
      ownerId: caller.ownerId,
      txId,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, transaction: result.transaction });
  });

  // POST /workforce/transactions/:txId/rollback — restore exact pre-commit snapshot and mark changeset rolled_back
  router.post('/workforce/transactions/:txId/rollback', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.isolated_workspaces_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'isolated_workspaces_enabled (and workforce_v2_enabled) must be enabled to roll back edit transactions.',
      });
      return;
    }
    const txId = paramStr(req, 'txId');
    if (!isSafeId(txId)) {
      res.status(400).json({ ok: false, code: 'INVALID_TX_ID', message: 'Invalid txId.' });
      return;
    }
    const body = (req.body ?? {}) as { reason?: unknown };
    const result = await orchestrator.editTransactions.rollbackTransaction({
      ownerId: caller.ownerId,
      txId,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, transaction: result.transaction });
  });

  // POST /workforce/merge/three-way — stateless deterministic three-way merge preview
  router.post('/workforce/merge/three-way', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as { base?: unknown; ours?: unknown; theirs?: unknown };
    if (
      typeof body.base !== 'string' ||
      typeof body.ours !== 'string' ||
      typeof body.theirs !== 'string'
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MERGE_INPUT',
        message: 'base, ours, and theirs strings are required.',
      });
      return;
    }
    const merged = threeWayMergeText({
      base: body.base,
      ours: body.ours,
      theirs: body.theirs,
    });
    res.json({ ...merged, ok: true });
  });

  // POST /workforce/verification/gate — combined independent review + required check gate
  router.post('/workforce/verification/gate', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as { review?: unknown; checks?: unknown };
    if (!body.review || typeof body.review !== 'object' || !Array.isArray(body.checks)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_VERIFICATION_GATE_REQUEST',
        message: 'review object and checks[] are required.',
      });
      return;
    }
    const result = evaluateCombinedVerificationGate({
      review: body.review as ReviewerGateInput,
      checks: body.checks as VerificationCheckEvidence[],
    });
    res.json({ ok: true, ...result });
  });

  // POST /workforce/verification/regression-plan — conservative changed-file to test selector
  router.post('/workforce/verification/regression-plan', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as { changedPaths?: unknown; availableTests?: unknown };
    const changedPaths = Array.isArray(body.changedPaths)
      ? body.changedPaths.filter((p): p is string => typeof p === 'string').slice(0, 200)
      : [];
    const availableTests = Array.isArray(body.availableTests)
      ? (body.availableTests as RegressionTestCandidate[]).slice(0, 500)
      : [];
    const plan = selectRegressionTests({ changedPaths, availableTests });
    res.json({ ok: true, plan });
  });

  // POST /workforce/build/investigate — redacted causal build failure analysis (Spec 28.6.2)
  router.post('/workforce/build/investigate', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as { command?: unknown; environment?: unknown; rawLog?: unknown };
    if (typeof body.command !== 'string' || typeof body.rawLog !== 'string') {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INVESTIGATE_REQUEST',
        message: 'command and rawLog strings are required.',
      });
      return;
    }
    const report = orchestrator.buildInvestigator.investigate({
      ownerId: caller.ownerId,
      command: body.command,
      environment: typeof body.environment === 'string' ? body.environment : undefined,
      rawLog: body.rawLog,
    });
    res.json({ ok: true, report });
  });

  // GET /workforce/build/regressions — owner-scoped verified regression memory entries
  router.get('/workforce/build/regressions', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const limit = parseLimit(req.query['limit'], 50, 200);
    res.json({
      ok: true,
      regressions: orchestrator.buildInvestigator.listRegressions(caller.ownerId, limit),
    });
  });

  // POST /workforce/build/events — ingest redacted APK build events into War Room alerts, blackboard, event bus & investigator
  router.post('/workforce/build/events', async (req, res) => {
    try {
      const caller = requireCaller(req, res);
      if (!caller) return;
      if (!verifyMutationCsrf(req, res, caller)) return;
      const body = (req.body ?? {}) as {
        projectId?: unknown;
        job?: unknown;
        rawFailureLog?: unknown;
      };
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      if (!projectId || projectId.length > 128) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_PROJECT_ID',
          message: 'A valid projectId string (1-128 chars) is required.',
        });
        return;
      }
      if (!body.job || typeof body.job !== 'object' || Array.isArray(body.job)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_BUILD_JOB',
          message: 'job object is required.',
        });
        return;
      }
      const forbidden = findForbiddenSecretKeys(body.job);
      if (forbidden.length > 0) {
        res.status(400).json({
          ok: false,
          code: 'FORBIDDEN_SECRET_FIELD',
          message: `Refusing build event containing forbidden secret key(s): ${forbidden.join(', ')}`,
        });
        return;
      }
      const candidateJob = body.job as Partial<BuildJobRecord>;
      if (
        typeof candidateJob.jobId !== 'string' ||
        !candidateJob.jobId.trim() ||
        !Array.isArray(candidateJob.stages)
      ) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_BUILD_JOB',
          message: 'job.jobId and job.stages[] are required.',
        });
        return;
      }
      const safeJob: BuildJobRecord = {
        ...(candidateJob as BuildJobRecord),
        projectId,
      };
      const result = ingestBuildEventIntoWarRoom(
        {
          ownerId: caller.ownerId,
          projectId,
          job: safeJob,
          rawFailureLog: typeof body.rawFailureLog === 'string' ? body.rawFailureLog : null,
        },
        {
          alerts: orchestrator.alerts,
          buildInvestigator: orchestrator.buildInvestigator,
          blackboard: orchestrator.blackboard,
          outbox: orchestrator.outbox,
        },
      );
      if (result.outboxEventId && !result.outboxDeduplicated) {
        await orchestrator.outbox.publishPending({
          ownerId: caller.ownerId,
          batchSize: 50,
          handler: (ev) => {
            orchestrator.liveStream.broadcast(ev);
          },
        });
      }
      const openBuildAlerts = orchestrator.alerts
        .listAlerts({ ownerId: caller.ownerId, projectId, status: 'open' })
        .filter((a) => a.sourceType === 'apk_build_job').length;
      const readModel = buildWarRoomBuildReadModelSummary({
        job: safeJob,
        openBuildAlerts,
        externalCiVerified: false,
        hardwareMatrixVerified: false,
      });
      res.json({ ok: true, result, readModel });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'BUILD_EVENT_INGEST_FAILED',
        message: String(
          redactForPersistence(
            err instanceof Error ? err.message : 'Failed to ingest build event.',
          ),
        ),
      });
    }
  });

  // GET /workforce/build/summary — owner/project-scoped APK build War Room alert & blackboard summary
  router.get('/workforce/build/summary', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = typeof req.query['projectId'] === 'string' ? req.query['projectId'].trim() : undefined;
    const openAlerts = projectId
      ? orchestrator.alerts
          .listAlerts({ ownerId: caller.ownerId, projectId, status: 'open' })
          .filter((a) => a.sourceType === 'apk_build_job')
      : [];
    const blackboardBuildFacts = projectId
      ? orchestrator.blackboard
          .listEntries({ ownerId: caller.ownerId, projectId })
          .filter((e) => e.key.startsWith('apk_build:')).length
      : 0;
    res.json({
      ok: true,
      projectId: projectId ?? null,
      openBuildAlerts: openAlerts.length,
      blackboardBuildFacts,
      preservesCoreAgentTopology: true,
      coreAgentCount: CORE_AGENT_IDS.length,
      releaseDecision: 'NO-GO',
      externalGatesPending: [
        'Remote GitHub Actions Kotlin/Gradle & CI build verification',
        'Physical Android 12–16 device acceptance matrix',
      ],
    });
  });

  // POST /workforce/release/evaluate — honest GO / CONDITIONAL / NO-GO evaluator (Spec 28.6.7)
  router.post('/workforce/release/evaluate', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as { checks?: unknown; unresolvedBlockers?: unknown };
    if (!Array.isArray(body.checks)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_RELEASE_EVAL_REQUEST',
        message: 'checks[] is required.',
      });
      return;
    }
    const unresolvedBlockers = Array.isArray(body.unresolvedBlockers)
      ? body.unresolvedBlockers.filter((b): b is string => typeof b === 'string').slice(0, 50)
      : undefined;
    const report = evaluateReleaseReadiness({
      checks: body.checks as ReleaseReadinessCheck[],
      unresolvedBlockers,
    });
    res.json({ ok: true, report });
  });

  // POST /workforce/repo/rename-preview — preview-only TS Compiler API semantic rename (Spec 28.2.3)
  router.post('/workforce/repo/rename-preview', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as {
      files?: unknown;
      targetFile?: unknown;
      symbolName?: unknown;
      newName?: unknown;
      line?: unknown;
      column?: unknown;
      allowGenerated?: unknown;
    };
    if (
      !Array.isArray(body.files) ||
      body.files.length === 0 ||
      body.files.length > 200 ||
      typeof body.targetFile !== 'string' ||
      typeof body.symbolName !== 'string' ||
      typeof body.newName !== 'string'
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_RENAME_PREVIEW_REQUEST',
        message: 'files[] (1..200), targetFile, symbolName, and newName are required.',
      });
      return;
    }
    const files: Array<{ path: string; content: string }> = [];
    for (const entry of body.files) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof (entry as { path?: unknown }).path !== 'string' ||
        typeof (entry as { content?: unknown }).content !== 'string'
      ) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_RENAME_FILE_ENTRY',
          message: 'Each file entry must contain string path and content.',
        });
        return;
      }
      files.push({
        path: (entry as { path: string }).path,
        content: (entry as { content: string }).content,
      });
    }
    const preview = previewSemanticRename({
      files,
      targetFile: body.targetFile,
      symbolName: body.symbolName,
      newName: body.newName,
      line: typeof body.line === 'number' && Number.isInteger(body.line) && body.line > 0 ? body.line : undefined,
      column:
        typeof body.column === 'number' && Number.isInteger(body.column) && body.column > 0
          ? body.column
          : undefined,
      allowGenerated: body.allowGenerated === true,
    });
    res.status(preview.ok ? 200 : 400).json(preview);
  });

  // POST /workforce/tests/generate — unverified candidate test generation (Spec 28.6.3)
  router.post('/workforce/tests/generate', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as {
      sourcePath?: unknown;
      sourceContent?: unknown;
      acceptanceCriteria?: unknown;
      uncoveredBranches?: unknown;
      bugHistory?: unknown;
      targetKind?: unknown;
      maxCandidates?: unknown;
    };
    if (typeof body.sourcePath !== 'string' || !body.sourcePath.trim()) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TEST_GEN_REQUEST',
        message: 'sourcePath is required.',
      });
      return;
    }
    const allowedKinds = new Set<GeneratedTestCategory>(['unit', 'integration', 'contract', 'ui', 'regression']);
    const targetKind =
      typeof body.targetKind === 'string' && allowedKinds.has(body.targetKind as GeneratedTestCategory)
        ? (body.targetKind as GeneratedTestCategory)
        : undefined;
    const report = generateCandidateTests({
      sourcePath: body.sourcePath,
      sourceContent: typeof body.sourceContent === 'string' ? body.sourceContent : undefined,
      acceptanceCriteria: Array.isArray(body.acceptanceCriteria)
        ? body.acceptanceCriteria.filter((x): x is string => typeof x === 'string').slice(0, 20)
        : undefined,
      uncoveredBranches: Array.isArray(body.uncoveredBranches)
        ? body.uncoveredBranches.filter((x): x is string => typeof x === 'string').slice(0, 20)
        : undefined,
      bugHistory: Array.isArray(body.bugHistory)
        ? (body.bugHistory as BugHistoryEntry[])
            .filter((b) => b && typeof b.id === 'string' && typeof b.summary === 'string')
            .slice(0, 20)
        : undefined,
      targetKind,
      maxCandidates:
        typeof body.maxCandidates === 'number' && Number.isFinite(body.maxCandidates)
          ? body.maxCandidates
          : undefined,
    });
    res.json({ ok: true, report });
  });

  // POST /workforce/supply-chain/audit — offline dependency & supply-chain audit + optional OSV.dev enrichment (Spec 28.6.5)
  router.post('/workforce/supply-chain/audit', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as {
      packageJsonContent?: unknown;
      previousPackageJsonContent?: unknown;
      lockfileNames?: unknown;
      gradleFiles?: unknown;
      advisories?: unknown;
      licenseInventory?: unknown;
      approvedLicenses?: unknown;
      enableLiveAdvisories?: unknown;
    };
    if (typeof body.packageJsonContent !== 'string' || !body.packageJsonContent.trim()) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_SUPPLY_CHAIN_REQUEST',
        message: 'packageJsonContent string is required.',
      });
      return;
    }
    const gradleFiles = Array.isArray(body.gradleFiles)
      ? body.gradleFiles
          .filter(
            (g): g is { path: string; content: string } =>
              Boolean(g) &&
              typeof g === 'object' &&
              typeof (g as { path?: unknown }).path === 'string' &&
              typeof (g as { content?: unknown }).content === 'string',
          )
          .slice(0, 20)
      : undefined;
    const callerAdvisories = Array.isArray(body.advisories)
      ? (body.advisories as DependencyAdvisory[]).slice(0, 200)
      : [];

    const wantsLive = body.enableLiveAdvisories === true;
    const queries = wantsLive
      ? extractPackageQueriesFromManifests(body.packageJsonContent, gradleFiles ?? [])
      : [];
    const liveResult = await advisoryProvider.queryAdvisories({
      ownerId: caller.ownerId,
      packages: queries,
      requested: wantsLive,
    });

    const mergedAdvisories: DependencyAdvisory[] = [];
    const seenAdv = new Set<string>();
    for (const adv of [...liveResult.advisories, ...callerAdvisories]) {
      if (!adv || typeof adv.packageName !== 'string' || typeof adv.id !== 'string') continue;
      const key = `${adv.packageName}:${adv.id}`;
      if (seenAdv.has(key)) continue;
      seenAdv.add(key);
      mergedAdvisories.push(adv);
    }

    const advisorySource: AdvisoryProvenanceSource =
      liveResult.status === 'queried' && wantsLive
        ? callerAdvisories.length > 0
          ? 'mixed_osv_and_caller'
          : 'live_osv'
        : 'offline_static';

    const report = auditSupplyChain({
      packageJsonContent: body.packageJsonContent,
      previousPackageJsonContent:
        typeof body.previousPackageJsonContent === 'string' ? body.previousPackageJsonContent : undefined,
      lockfileNames: Array.isArray(body.lockfileNames)
        ? body.lockfileNames.filter((x): x is string => typeof x === 'string').slice(0, 20)
        : undefined,
      gradleFiles,
      advisories: mergedAdvisories.length > 0 ? mergedAdvisories : undefined,
      licenseInventory:
        body.licenseInventory && typeof body.licenseInventory === 'object' && !Array.isArray(body.licenseInventory)
          ? (body.licenseInventory as Record<string, string>)
          : undefined,
      approvedLicenses: Array.isArray(body.approvedLicenses)
        ? body.approvedLicenses.filter((x): x is string => typeof x === 'string').slice(0, 50)
        : undefined,
      advisorySource,
      liveAdvisoryStatus: liveResult.status,
      ...(wantsLive ? { liveAdvisoryMeta: liveResult.meta } : {}),
    });
    res.json({ ok: report.ok, report });
  });

  // GET /workforce/missions — list caller-owned missions (optionally filtered by projectId)
  router.get('/workforce/missions', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
        ? req.query['projectId'].trim()
        : undefined;
    const missions = orchestrator.missions.listMissions(caller.ownerId, projectId);
    res.json({ ok: true, stages: MISSION_STAGES, missions });
  });

  // GET /workforce/missions/:missionId — fetch single caller-owned mission
  router.get('/workforce/missions/:missionId', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const mission = orchestrator.missions.getMission(caller.ownerId, missionId);
    if (!mission) {
      res.status(404).json({ ok: false, code: 'NOT_FOUND', message: `Mission "${missionId}" not found.` });
      return;
    }
    res.json({ ok: true, mission });
  });

  // POST /workforce/missions — create a new Project Mission Mode record
  router.post('/workforce/missions', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to create missions.',
      });
      return;
    }
    const body = (req.body ?? {}) as {
      projectId?: unknown;
      runId?: unknown;
      goal?: unknown;
      successCriteria?: unknown;
      nonGoals?: unknown;
      targetRevision?: unknown;
      stopConditions?: unknown;
      autonomyLevel?: unknown;
      budget?: unknown;
    };
    if (typeof body.projectId !== 'string' || typeof body.goal !== 'string') {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MISSION_INPUT',
        message: 'projectId and goal strings are required.',
      });
      return;
    }
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((item): item is string => typeof item === 'string') : undefined;
    const budget =
      body.budget && typeof body.budget === 'object'
        ? (body.budget as {
            maxConcurrentWorkers?: number;
            maxTasks?: number;
            maxDurationMs?: number | null;
          })
        : undefined;
    const result = await orchestrator.missions.createMission({
      ownerId: caller.ownerId,
      projectId: body.projectId,
      runId: typeof body.runId === 'string' ? body.runId : undefined,
      goal: body.goal,
      successCriteria: toStrArr(body.successCriteria),
      nonGoals: toStrArr(body.nonGoals),
      targetRevision: typeof body.targetRevision === 'string' ? body.targetRevision : undefined,
      stopConditions: toStrArr(body.stopConditions),
      autonomyLevel: typeof body.autonomyLevel === 'number' ? body.autonomyLevel : undefined,
      budget,
    });
    if (!result.ok) {
      const status = result.code === 'MISSION_LIMIT_EXCEEDED' ? 429 : 400;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.status(201).json({ ok: true, mission: result.mission });
  });

  // POST /workforce/missions/:missionId/approve — explicit human approval gate
  router.post('/workforce/missions/:missionId/approve', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to approve missions.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const result = await orchestrator.missions.approveMission({
      ownerId: caller.ownerId,
      missionId,
      approverId: caller.userId || caller.ownerId,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission });
  });

  // POST /workforce/missions/:missionId/advance — advance across 10-stage mission graph
  router.post('/workforce/missions/:missionId/advance', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to advance mission stages.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const body = (req.body ?? {}) as {
      targetStage?: unknown;
      reason?: unknown;
      verificationEvidenceIds?: unknown;
    };
    if (
      typeof body.targetStage !== 'string' ||
      !(MISSION_STAGES as readonly string[]).includes(body.targetStage)
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MISSION_STAGE',
        message: `targetStage must be one of: ${MISSION_STAGES.join(', ')}.`,
      });
      return;
    }
    const verificationEvidenceIds = Array.isArray(body.verificationEvidenceIds)
      ? body.verificationEvidenceIds.filter((id): id is string => typeof id === 'string')
      : undefined;
    const result = await orchestrator.missions.advanceStage({
      ownerId: caller.ownerId,
      missionId,
      targetStage: body.targetStage as MissionStage,
      actorId: caller.userId || caller.ownerId,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      verificationEvidenceIds,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission });
  });

  // POST /workforce/missions/:missionId/pause — pause mission at safe checkpoint
  router.post('/workforce/missions/:missionId/pause', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to pause missions.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const body = (req.body ?? {}) as { reason?: unknown; checkpointId?: unknown };
    const result = await orchestrator.missions.pauseMission({
      ownerId: caller.ownerId,
      missionId,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      checkpointId: typeof body.checkpointId === 'string' ? body.checkpointId : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission });
  });

  // POST /workforce/missions/:missionId/resume — resume paused mission from checkpoint
  router.post('/workforce/missions/:missionId/resume', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to resume missions.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const result = await orchestrator.missions.resumeMission({
      ownerId: caller.ownerId,
      missionId,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission });
  });

  // POST /workforce/missions/:missionId/replan — replan preserving completed milestones
  router.post('/workforce/missions/:missionId/replan', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to replan missions.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const body = (req.body ?? {}) as {
      reason?: unknown;
      preserveMilestones?: unknown;
      scopeOrBudgetIncreased?: unknown;
    };
    if (typeof body.reason !== 'string' || !body.reason.trim()) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_REPLAN_REQUEST',
        message: 'reason string is required.',
      });
      return;
    }
    const preserveMilestones = Array.isArray(body.preserveMilestones)
      ? body.preserveMilestones.filter((m): m is string => typeof m === 'string')
      : undefined;
    const result = await orchestrator.missions.replanMission({
      ownerId: caller.ownerId,
      missionId,
      actorId: caller.userId || caller.ownerId,
      reason: body.reason,
      preserveMilestones,
      scopeOrBudgetIncreased: Boolean(body.scopeOrBudgetIncreased),
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission });
  });

  // POST /workforce/missions/:missionId/complete — generate honest completion report (Spec 28.11.6)
  router.post('/workforce/missions/:missionId/complete', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to complete missions.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const body = (req.body ?? {}) as {
      completedMilestones?: unknown;
      incompleteMilestones?: unknown;
      limitations?: unknown;
      unresolvedRisks?: unknown;
      releaseChecks?: unknown;
    };
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((item): item is string => typeof item === 'string') : undefined;
    const result = await orchestrator.missions.completeMission({
      ownerId: caller.ownerId,
      missionId,
      completedMilestones: toStrArr(body.completedMilestones),
      incompleteMilestones: toStrArr(body.incompleteMilestones),
      limitations: toStrArr(body.limitations),
      unresolvedRisks: toStrArr(body.unresolvedRisks),
      releaseChecks: Array.isArray(body.releaseChecks)
        ? (body.releaseChecks as ReleaseReadinessCheck[])
        : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission, report: result.report });
  });

  // POST /workforce/missions/:missionId/cancel — cancel mission cleanly
  router.post('/workforce/missions/:missionId/cancel', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.mission_mode_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'mission_mode_enabled (and workforce_v2_enabled, task_swarms_enabled) must be enabled to cancel missions.',
      });
      return;
    }
    const missionId = paramStr(req, 'missionId');
    if (!isSafeId(missionId)) {
      res.status(400).json({ ok: false, code: 'INVALID_MISSION_ID', message: 'Invalid missionId.' });
      return;
    }
    const body = (req.body ?? {}) as { reason?: unknown };
    const result = await orchestrator.missions.cancelMission({
      ownerId: caller.ownerId,
      missionId,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, mission: result.mission });
  });

  // GET /projects/:projectId/war-room/snapshot — read-only aggregated War Room snapshot (Spec 29.11)
  router.get('/projects/:projectId/war-room/snapshot', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const eventLimit = parseLimit(req.query['eventLimit'], 50, 200);
    const snapshot = await orchestrator.warRoom.getProjectSnapshot({
      ownerId: caller.ownerId,
      projectId,
      eventLimit,
    });
    res.json({ ok: true, snapshot });
  });

  // GET /projects/:projectId/war-room/events — cursor-replayable War Room events with gap detection
  router.get('/projects/:projectId/war-room/events', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const afterCursor =
      typeof req.query['after'] === 'string' && req.query['after'].trim()
        ? req.query['after'].trim()
        : null;
    const limit = parseLimit(req.query['limit'], 50, 200);
    const page = orchestrator.warRoom.getProjectEvents({
      ownerId: caller.ownerId,
      projectId,
      afterCursor,
      limit,
    });
    res.json({ ok: true, ...page });
  });

  // GET /projects/:projectId/war-room/stream — project-scoped authenticated SSE stream
  router.get('/projects/:projectId/war-room/stream', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const runId =
      typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
        ? req.query['runId']
        : undefined;
    streamWorkforceEventsSse(req, res, caller.ownerId, { projectId, runId });
  });

  // GET /projects/:projectId/war-room/metrics — live computed War Room analytics metrics
  router.get('/projects/:projectId/war-room/metrics', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const metrics = await orchestrator.warRoom.getProjectMetrics({
      ownerId: caller.ownerId,
      projectId,
    });
    res.json({ ok: true, metrics });
  });

  // GET /projects/:projectId/war-room/export — authorized, secret-redacted War Room snapshot export
  router.get('/projects/:projectId/war-room/export', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const exported = await orchestrator.warRoom.buildRedactedExport({
      ownerId: caller.ownerId,
      projectId,
    });
    res.json({ ok: true, ...exported });
  });

  // GET /projects/:projectId/agents/presence — real presence nodes with freshness indicator
  router.get('/projects/:projectId/agents/presence', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const nodes = await orchestrator.warRoom.getProjectPresence({
      ownerId: caller.ownerId,
      projectId,
    });
    const communicationEdges = orchestrator.warRoom.getCommunicationEdges(caller.ownerId, projectId);
    res.json({ ok: true, nodes, communicationEdges });
  });

  // GET /projects/:projectId/conversations — real message-bus conversation threads
  router.get('/projects/:projectId/conversations', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const limit = parseLimit(req.query['limit'], 50, 200);
    const conversations = orchestrator.messageBus.listConversations({
      ownerId: caller.ownerId,
      projectId,
      limit,
    });
    res.json({ ok: true, conversations });
  });

  // GET /conversations/:conversationId/messages — fetch messages in an owner-scoped conversation
  router.get('/conversations/:conversationId/messages', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const conversationId = paramStr(req, 'conversationId');
    if (!conversationId || conversationId.length > 200 || /[\s\0]/.test(conversationId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_CONVERSATION_ID',
        message: 'Invalid conversationId.',
      });
      return;
    }
    const limit = parseLimit(req.query['limit'], 100, 200);
    const messages = orchestrator.messageBus.getConversationMessages(
      caller.ownerId,
      conversationId,
      limit,
    );
    res.json({ ok: true, conversationId, messages });
  });

  // POST /conversations/:conversationId/messages — send human message over the same durable bus
  // Cannot approve privileged actions or execute tools (Spec 29.4 & 29.13 test 15).
  router.post('/conversations/:conversationId/messages', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to send War Room conversation messages.',
      });
      return;
    }
    const conversationId = paramStr(req, 'conversationId');
    if (!conversationId || conversationId.length > 200 || /[\s\0]/.test(conversationId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_CONVERSATION_ID',
        message: 'Invalid conversationId.',
      });
      return;
    }
    const body = (req.body ?? {}) as {
      projectId?: unknown;
      runId?: unknown;
      taskId?: unknown;
      toIdentity?: unknown;
      messageType?: unknown;
      text?: unknown;
      idempotencyKey?: unknown;
    };
    if (
      typeof body.projectId !== 'string' ||
      typeof body.toIdentity !== 'string' ||
      typeof body.text !== 'string' ||
      !body.text.trim()
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_MESSAGE',
        message: 'projectId, toIdentity, and non-empty text are required.',
      });
      return;
    }
    const result = orchestrator.messageBus.publishAnyToAny({
      ownerId: caller.ownerId,
      projectId: body.projectId,
      runId: typeof body.runId === 'string' ? body.runId : null,
      taskId: typeof body.taskId === 'string' ? body.taskId : null,
      fromIdentity: `human:${caller.userId || caller.ownerId}`,
      toIdentity: body.toIdentity,
      messageType: typeof body.messageType === 'string' ? body.messageType : 'human_message',
      correlationId: conversationId,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : null,
      payload: {
        text: body.text.trim().slice(0, 2000),
        isHumanMessage: true,
        canApproveOrExecuteTools: false,
      },
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.status(result.deduplicated ? 200 : 201).json({
      ok: true,
      deduplicated: result.deduplicated,
      message: result.message,
    });
  });

  // GET /projects/:projectId/war-room/alerts — list deduplicated project alerts & summary
  router.get('/projects/:projectId/war-room/alerts', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const statusParam = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    const severityParam =
      typeof req.query['severity'] === 'string' ? req.query['severity'] : undefined;
    const status =
      statusParam === 'open' || statusParam === 'acknowledged' || statusParam === 'resolved'
        ? (statusParam as WarRoomAlertStatus)
        : undefined;
    const severity = (WAR_ROOM_ALERT_SEVERITIES as readonly string[]).includes(severityParam ?? '')
      ? (severityParam as WarRoomAlertSeverity)
      : undefined;
    const limit = parseLimit(req.query['limit'], 100, 200);
    const alerts = orchestrator.alerts.listAlerts({
      ownerId: caller.ownerId,
      projectId,
      status,
      severity,
      limit,
    });
    const summary = orchestrator.alerts.getSummary(caller.ownerId, projectId);
    res.json({ ok: true, alerts, summary });
  });

  // POST /projects/:projectId/war-room/alerts/:alertId/acknowledge — ack without resolving cause
  router.post('/projects/:projectId/war-room/alerts/:alertId/acknowledge', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const alertId = paramStr(req, 'alertId');
    if (!isSafeId(alertId)) {
      res.status(400).json({ ok: false, code: 'INVALID_ALERT_ID', message: 'Invalid alertId.' });
      return;
    }
    const result = orchestrator.alerts.acknowledgeAlert({
      ownerId: caller.ownerId,
      alertId,
      actorId: caller.userId || caller.ownerId,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, alert: result.alert });
  });

  // POST /projects/:projectId/war-room/alerts/:alertId/resolve — mark alert resolved with note
  router.post('/projects/:projectId/war-room/alerts/:alertId/resolve', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const alertId = paramStr(req, 'alertId');
    if (!isSafeId(alertId)) {
      res.status(400).json({ ok: false, code: 'INVALID_ALERT_ID', message: 'Invalid alertId.' });
      return;
    }
    const body = (req.body ?? {}) as { resolutionNote?: unknown };
    const result = orchestrator.alerts.resolveAlert({
      ownerId: caller.ownerId,
      alertId,
      actorId: caller.userId || caller.ownerId,
      resolutionNote: typeof body.resolutionNote === 'string' ? body.resolutionNote : undefined,
    });
    if (!result.ok) {
      const status =
        result.code === 'NOT_FOUND' ? 404 : result.code === 'OWNER_MISMATCH' ? 403 : 409;
      res.status(status).json({ ok: false, code: result.code, message: result.reason });
      return;
    }
    res.json({ ok: true, alert: result.alert });
  });

  // GET /projects/:projectId/war-room/alert-rules — list configurable alert rules
  router.get('/projects/:projectId/war-room/alert-rules', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    res.json({
      ok: true,
      categories: WAR_ROOM_ALERT_CATEGORIES,
      severities: WAR_ROOM_ALERT_SEVERITIES,
      rules: orchestrator.alerts.listRules(caller.ownerId, projectId),
    });
  });

  // POST /projects/:projectId/war-room/alert-rules — configure deduplicated alert rule
  router.post('/projects/:projectId/war-room/alert-rules', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.workforce_v2_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'workforce_v2_enabled must be enabled to configure alert rules.',
      });
      return;
    }
    const projectId = paramStr(req, 'projectId');
    if (!isSafeId(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId.' });
      return;
    }
    const body = (req.body ?? {}) as {
      category?: unknown;
      enabled?: unknown;
      severity?: unknown;
      threshold?: unknown;
    };
    if (
      typeof body.category !== 'string' ||
      !(WAR_ROOM_ALERT_CATEGORIES as readonly string[]).includes(body.category) ||
      typeof body.severity !== 'string' ||
      !(WAR_ROOM_ALERT_SEVERITIES as readonly string[]).includes(body.severity) ||
      typeof body.enabled !== 'boolean'
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_ALERT_RULE',
        message: 'Valid category, severity, and boolean enabled are required.',
      });
      return;
    }
    const rule = orchestrator.alerts.configureRule({
      ownerId: caller.ownerId,
      projectId,
      category: body.category as WarRoomAlertCategory,
      enabled: body.enabled,
      severity: body.severity as WarRoomAlertSeverity,
      threshold: typeof body.threshold === 'number' ? body.threshold : undefined,
    });
    res.json({ ok: true, rule });
  });

  // POST /repository/index — feature-flag-gated incremental repository scan
  router.post('/repository/index', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.repo_intel_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'repo_intel_enabled (and workforce_v2_enabled) must be enabled to index repositories.',
      });
      return;
    }
    const body = (req.body ?? {}) as {
      repoKey?: unknown;
      projectId?: unknown;
      baseRevision?: unknown;
      files?: unknown;
    };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim().slice(0, 260) : '';
    const baseRevision =
      typeof body.baseRevision === 'string' && body.baseRevision.trim()
        ? body.baseRevision.trim().slice(0, 80)
        : 'head';
    if (!repoKey || !Array.isArray(body.files)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INDEX_REQUEST',
        message: 'repoKey and files[] are required.',
      });
      return;
    }
    const files = body.files
      .slice(0, 2000)
      .filter(
        (f): f is { path: string; content: string } =>
          typeof f === 'object' &&
          f !== null &&
          typeof (f as { path?: unknown }).path === 'string' &&
          typeof (f as { content?: unknown }).content === 'string',
      );
    const indexed = orchestrator.repoIndex.indexFiles({
      ownerId: caller.ownerId,
      repoKey,
      projectId: typeof body.projectId === 'string' ? body.projectId.slice(0, 120) : null,
      baseRevision,
      files,
    });
    res.json({ ok: true, ...indexed });
  });

  // GET /repository/search — owner-scoped symbol & import search
  router.get('/repository/search', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    if (!repoKey || !q) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_SEARCH_QUERY',
        message: 'repoKey and q query params are required.',
      });
      return;
    }
    const limit = parseLimit(req.query['limit'], 50, 200);
    const index = orchestrator.repoIndex.getIndex(caller.ownerId, repoKey);
    const results = orchestrator.repoIndex.searchSymbols({
      ownerId: caller.ownerId,
      repoKey,
      query: q,
      limit,
    });
    res.json({
      ok: true,
      indexRevision: index?.indexRevision ?? null,
      status: index?.status ?? 'missing',
      results,
    });
  });

  // GET /repository/symbols — owner-scoped symbol listing by file or repo
  router.get('/repository/symbols', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    if (!repoKey) {
      res.status(400).json({ ok: false, code: 'INVALID_REPO_KEY', message: 'repoKey is required.' });
      return;
    }
    const filePath = typeof req.query['filePath'] === 'string' ? req.query['filePath'] : undefined;
    const limit = parseLimit(req.query['limit'], 100, 500);
    const index = orchestrator.repoIndex.getIndex(caller.ownerId, repoKey);
    const symbols = orchestrator.repoIndex.listSymbols({
      ownerId: caller.ownerId,
      repoKey,
      filePath,
      limit,
    });
    res.json({
      ok: true,
      indexRevision: index?.indexRevision ?? null,
      status: index?.status ?? 'missing',
      symbols,
    });
  });

  // GET /repository/graph — owner-scoped repository dependency graph summary
  router.get('/repository/graph', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    if (!repoKey) {
      res.status(400).json({ ok: false, code: 'INVALID_REPO_KEY', message: 'repoKey is required.' });
      return;
    }
    const index = orchestrator.repoIndex.getIndex(caller.ownerId, repoKey);
    const graph = orchestrator.repoIndex.buildDependencyGraph(caller.ownerId, repoKey);
    res.json({
      ok: true,
      status: index?.status ?? 'missing',
      graph: {
        repoKey: graph.repoKey,
        indexRevision: graph.indexRevision,
        nodeCount: graph.nodes.length,
        edgeCount: graph.edges.length,
        unresolvedImportCount: graph.unresolvedImports.length,
        nodes: graph.nodes.slice(0, 500),
        edges: graph.edges.slice(0, 1000),
        unresolvedImports: graph.unresolvedImports.slice(0, 200),
        disclosures: graph.disclosures,
      },
    });
  });

  // POST /repository/impact — feature-flag-gated conservative change impact report
  router.post('/repository/impact', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const flags = readWorkforceFeatureFlagsFromEnv(effectiveEnv);
    if (!flags.effective.repo_intel_enabled) {
      res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        message: 'repo_intel_enabled (and workforce_v2_enabled) must be enabled to run change impact analysis.',
      });
      return;
    }
    const body = (req.body ?? {}) as {
      repoKey?: unknown;
      changedPaths?: unknown;
      maxHops?: unknown;
    };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim().slice(0, 260) : '';
    if (!repoKey || !Array.isArray(body.changedPaths)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_IMPACT_REQUEST',
        message: 'repoKey and changedPaths[] are required.',
      });
      return;
    }
    const changedPaths = body.changedPaths
      .filter((p): p is string => typeof p === 'string')
      .slice(0, 200);
    const maxHops =
      typeof body.maxHops === 'number' && Number.isFinite(body.maxHops)
        ? Math.floor(body.maxHops)
        : undefined;
    const report = orchestrator.repoIndex.analyzeImpact({
      ownerId: caller.ownerId,
      repoKey,
      changedPaths,
      maxHops,
    });
    res.json({ ok: true, report });
  });

  // GET /repository/context — owner-scoped bounded, redacted context retrieval
  router.get('/repository/context', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    if (!repoKey || !q) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_CONTEXT_QUERY',
        message: 'repoKey and q query params are required.',
      });
      return;
    }
    const focusRaw = typeof req.query['focusPaths'] === 'string' ? req.query['focusPaths'] : '';
    const focusPaths = focusRaw
      ? focusRaw
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
          .slice(0, 20)
      : undefined;
    const maxChars = parseLimit(req.query['maxChars'], 4000, 32000);
    const maxItems = parseLimit(req.query['limit'], 30, 120);
    const context = orchestrator.repoIndex.retrieveContext({
      ownerId: caller.ownerId,
      repoKey,
      query: q,
      focusPaths,
      maxChars,
      maxItems,
    });
    res.json({ ok: true, context });
  });

  // GET /repository/drift — owner-scoped architecture drift & code health proposals
  router.get('/repository/drift', (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    if (!repoKey) {
      res.status(400).json({ ok: false, code: 'INVALID_REPO_KEY', message: 'repoKey is required.' });
      return;
    }
    const maxCouplingThreshold = parseLimit(req.query['maxCoupling'], 12, 80);
    const report = orchestrator.repoIndex.detectDrift({
      ownerId: caller.ownerId,
      repoKey,
      maxCouplingThreshold,
    });
    res.json({ ok: true, report });
  });

  // GET /runs/:runId/usage — owner-scoped provider request/token/latency/retry/error accounting
  router.get('/runs/:runId/usage', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const limit = parseLimit(req.query['limit'], 100, 500);
    try {
      const [summary, records] = await Promise.all([
        orchestrator.store.summarizeProviderUsage({ ownerId: caller.ownerId, runId }),
        orchestrator.store.listProviderUsage({ ownerId: caller.ownerId, runId, limit }),
      ]);
      res.json({ ok: true, runId, summary, records });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'USAGE_LIST_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load provider usage.'),
      });
    }
  });

  // GET /runs/:runId/audit — owner-scoped immutable audit trail for a run
  router.get('/runs/:runId/audit', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = paramStr(req, 'runId');
    if (!isSafeId(runId)) {
      res.status(400).json({ ok: false, code: 'INVALID_RUN_ID', message: 'Invalid run ID.' });
      return;
    }
    const run = await orchestrator.store.getRun(runId, caller.ownerId);
    if (!run) {
      res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: 'Run not found.' });
      return;
    }
    const limit = parseLimit(req.query['limit'], 100, 500);
    try {
      const events = await orchestrator.store.listAuditEvents({
        ownerId: caller.ownerId,
        runId,
        limit,
      });
      res.json({ ok: true, runId, events });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'AUDIT_LIST_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load audit trail.'),
      });
    }
  });

  // GET /audit — owner-scoped recent audit events across runs
  router.get('/audit', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const limit = parseLimit(req.query['limit'], 100, 500);
    try {
      const events = await orchestrator.store.listAuditEvents({
        ownerId: caller.ownerId,
        limit,
      });
      res.json({ ok: true, events });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'AUDIT_LIST_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load audit trail.'),
      });
    }
  });

  // GET /changesets — owner-scoped isolated code-modification changesets
  router.get('/changesets', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const runId = typeof req.query['runId'] === 'string' && isSafeId(req.query['runId'])
      ? req.query['runId']
      : undefined;
    const repoKey = typeof req.query['repoKey'] === 'string' && req.query['repoKey'].trim()
      ? req.query['repoKey'].trim().slice(0, 260)
      : undefined;
    const limit = parseLimit(req.query['limit'], 50, 200);
    try {
      const changesets = await orchestrator.store.listCodeChangesets({
        ownerId: caller.ownerId,
        runId,
        repoKey,
        limit,
      });
      res.json({ ok: true, changesets });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'CHANGESET_LIST_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to load code changesets.'),
      });
    }
  });

  // POST /changesets — create or update an owner-scoped isolated code changeset record
  router.post('/changesets', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const body = (req.body ?? {}) as Partial<CodeChangesetRecord>;
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim().slice(0, 260) : '';
    const repository = typeof body.repository === 'string' ? body.repository.trim().slice(0, 200) : '';
    const baseBranch = typeof body.baseBranch === 'string' ? body.baseBranch.trim().slice(0, 120) : 'main';
    const taskBranch = typeof body.taskBranch === 'string' ? body.taskBranch.trim().slice(0, 120) : '';
    const provider =
      body.provider === 'gitlab' || body.provider === 'bitbucket' ? body.provider : 'github';
    if (!repoKey || !repository || !taskBranch) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_CHANGESET',
        message: 'repoKey, repository, and taskBranch are required.',
      });
      return;
    }
    const nowIso = new Date().toISOString();
    const id =
      typeof body.id === 'string' && isSafeId(body.id)
        ? body.id
        : `cs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const record: CodeChangesetRecord = {
      id,
      ownerId: caller.ownerId,
      projectId: typeof body.projectId === 'string' ? body.projectId.slice(0, 120) : null,
      runId: typeof body.runId === 'string' && isSafeId(body.runId) ? body.runId : null,
      taskId: typeof body.taskId === 'string' ? body.taskId.slice(0, 120) : null,
      repoKey,
      provider,
      repository,
      baseBranch,
      taskBranch,
      baseCommitSha: typeof body.baseCommitSha === 'string' ? body.baseCommitSha.slice(0, 64) : '',
      status: isValidGitWorkflowState(body.status) ? body.status : 'created',
      filesChanged: Array.isArray(body.filesChanged) ? body.filesChanged.slice(0, 200) : [],
      unifiedDiff: typeof body.unifiedDiff === 'string' ? body.unifiedDiff.slice(0, 64_000) : '',
      safetyReport:
        body.safetyReport && typeof body.safetyReport === 'object' ? body.safetyReport : {},
      validationSummary:
        body.validationSummary && typeof body.validationSummary === 'object'
          ? body.validationSummary
          : { overall: 'not_run', ranAt: null, checks: [] },
      reviewerDecision: 'pending',
      reviewerNotes: null,
      approvalId: null,
      approvalStatus: 'none',
      pushedCommitSha: null,
      pushedCommitUrl: null,
      rollbackAvailable: Boolean(body.rollbackAvailable),
      rolledBackAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    try {
      const saved = await orchestrator.store.upsertCodeChangeset(record);
      await orchestrator.store
        .appendAuditEvent({
          id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          ownerId: caller.ownerId,
          projectId: saved.projectId,
          runId: saved.runId,
          taskId: saved.taskId,
          agentId: null,
          actorType: 'user',
          actorId: caller.userId,
          action: 'file_changed',
          target: `${saved.repository}@${saved.taskBranch}`,
          outcome: 'ok',
          summary: `Recorded changeset ${saved.id} on isolated branch ${saved.taskBranch} (${saved.status}).`,
          metadata: { changesetId: saved.id, baseCommitSha: saved.baseCommitSha },
          createdAt: nowIso,
        })
        .catch(() => {});
      res.status(201).json({ ok: true, changeset: saved });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'CHANGESET_SAVE_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to save code changeset.'),
      });
    }
  });

  // GET /changesets/:changesetId — read single changeset (owner-scoped)
  router.get('/changesets/:changesetId', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    const changesetId = paramStr(req, 'changesetId');
    if (!isSafeId(changesetId)) {
      res.status(400).json({ ok: false, code: 'INVALID_CHANGESET_ID', message: 'Invalid changeset ID.' });
      return;
    }
    const found = await orchestrator.store.getCodeChangeset(changesetId, caller.ownerId);
    if (!found) {
      res.status(404).json({ ok: false, code: 'CHANGESET_NOT_FOUND', message: 'Changeset not found.' });
      return;
    }
    res.json({ ok: true, changeset: found });
  });

  // POST /changesets/:changesetId/transition — strict state-machine transition with audit logging
  router.post('/changesets/:changesetId/transition', async (req, res) => {
    const caller = requireCaller(req, res);
    if (!caller) return;
    if (!verifyMutationCsrf(req, res, caller)) return;
    const changesetId = paramStr(req, 'changesetId');
    if (!isSafeId(changesetId)) {
      res.status(400).json({ ok: false, code: 'INVALID_CHANGESET_ID', message: 'Invalid changeset ID.' });
      return;
    }
    const existing = await orchestrator.store.getCodeChangeset(changesetId, caller.ownerId);
    if (!existing) {
      res.status(404).json({ ok: false, code: 'CHANGESET_NOT_FOUND', message: 'Changeset not found.' });
      return;
    }
    const body = (req.body ?? {}) as {
      toStatus?: unknown;
      reviewerDecision?: CodeChangesetRecord['reviewerDecision'];
      reviewerNotes?: unknown;
      approvalId?: unknown;
      approvalStatus?: CodeChangesetRecord['approvalStatus'];
      pushedCommitSha?: unknown;
      pushedCommitUrl?: unknown;
      validationSummary?: CodeChangesetRecord['validationSummary'];
    };
    if (!isValidGitWorkflowState(body.toStatus)) {
      res.status(400).json({ ok: false, code: 'INVALID_STATUS', message: 'Invalid workflow target status.' });
      return;
    }
    const toStatus = body.toStatus as GitWorkflowState;
    if (!canTransitionGitWorkflow(existing.status, toStatus)) {
      res.status(409).json({
        ok: false,
        code: 'INVALID_TRANSITION',
        message: `Cannot transition changeset from "${existing.status}" to "${toStatus}".`,
      });
      return;
    }
    const nowIso = new Date().toISOString();
    const updated: CodeChangesetRecord = {
      ...existing,
      status: toStatus,
      reviewerDecision: body.reviewerDecision ?? existing.reviewerDecision,
      reviewerNotes:
        typeof body.reviewerNotes === 'string'
          ? body.reviewerNotes.slice(0, 2000)
          : existing.reviewerNotes,
      approvalId:
        typeof body.approvalId === 'string' ? body.approvalId.slice(0, 120) : existing.approvalId,
      approvalStatus: body.approvalStatus ?? existing.approvalStatus,
      validationSummary:
        body.validationSummary && typeof body.validationSummary === 'object'
          ? body.validationSummary
          : existing.validationSummary,
      pushedCommitSha:
        typeof body.pushedCommitSha === 'string'
          ? body.pushedCommitSha.slice(0, 64)
          : existing.pushedCommitSha,
      pushedCommitUrl:
        typeof body.pushedCommitUrl === 'string' && body.pushedCommitUrl.startsWith('https://')
          ? body.pushedCommitUrl.slice(0, 400)
          : existing.pushedCommitUrl,
      rolledBackAt: toStatus === 'rolled_back' ? nowIso : existing.rolledBackAt,
      rollbackAvailable: toStatus === 'rolled_back' ? false : existing.rollbackAvailable,
      updatedAt: nowIso,
    };
    try {
      const saved = await orchestrator.store.upsertCodeChangeset(updated);
      const auditAction: AuditAction =
        toStatus === 'pushed'
          ? 'push_requested'
          : toStatus === 'rolled_back'
            ? 'rollback_requested'
            : toStatus === 'ready_to_push'
              ? 'approval_granted'
              : toStatus === 'approval_denied'
                ? 'approval_rejected'
                : 'file_changed';
      await orchestrator.store
        .appendAuditEvent({
          id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          ownerId: caller.ownerId,
          projectId: saved.projectId,
          runId: saved.runId,
          taskId: saved.taskId,
          agentId: null,
          actorType: 'user',
          actorId: caller.userId,
          action: auditAction,
          target: `${saved.repository}@${saved.taskBranch}`,
          outcome:
            toStatus === 'approval_denied'
              ? 'denied'
              : toStatus === 'validation_failed' || toStatus === 'review_rejected' || toStatus === 'conflict'
                ? 'failed'
                : 'ok',
          summary: `Changeset ${saved.id}: ${existing.status} -> ${toStatus}.`,
          metadata: {
            changesetId: saved.id,
            pushedCommitSha: saved.pushedCommitSha,
          },
          createdAt: nowIso,
        })
        .catch(() => {});
      res.json({ ok: true, changeset: saved });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'CHANGESET_TRANSITION_ERROR',
        message: sanitizeErrorMessage(err, 'Failed to update changeset status.'),
      });
    }
  });

  return router;
}
