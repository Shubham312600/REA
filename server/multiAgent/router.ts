import express from 'express';
import {
  CORE_AGENT_IDS,
  DEFAULT_RUN_BUDGET,
  TASK_MEMORY_CATEGORIES,
  aggregateRunTiming,
} from '../../src/features/ai/multiAgent/index.ts';
import { getMissingSqlEnvVars, isDurableStoreRequired } from '../../src/db/migrations.ts';
import { getMultiAgentCredentialSummary } from './geminiAdapter.ts';
import type { DurableJobWorker } from './durableWorker.ts';
import type { MultiAgentOrchestrator } from './orchestrator.ts';
import { redactForPersistence } from './store/index.ts';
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
  env?: NodeJS.ProcessEnv,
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
    providerHealth,
    store: storeInfo,
    storageMode: storeInfo.mode,
    durable: storeInfo.durable,
    durableRequired: isDurableStoreRequired(env),
    missingSqlEnvVars: storeInfo.mode === 'postgres' ? [] : getMissingSqlEnvVars(env),
    unlimitedRunDuration: DEFAULT_RUN_BUDGET.maxRunDurationMs === null,
    maxRunDurationMs: DEFAULT_RUN_BUDGET.maxRunDurationMs,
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
  const rateLimitPerMin =
    typeof options.rateLimitPerMin === 'number' &&
    Number.isFinite(options.rateLimitPerMin) &&
    options.rateLimitPerMin >= 1
      ? Math.floor(options.rateLimitPerMin)
      : 30;

  const rateBuckets = new Map<string, number[]>();
  const activeExecutions = new Set<string>();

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
        })
        .catch((err) => {
          console.error(
            'Multi-agent job enqueue error:',
            sanitizeErrorMessage(err, 'Failed to enqueue job'),
          );
        });
      return;
    }
    if (activeExecutions.has(runId)) return;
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
    res.json({ ok: true, task: result.task });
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
    res.json({ ok: true, runId, requests });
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
    res.json({ ok: true, ...submission });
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
    if (!ensureTrustedOrigin(req, res)) return;
    const caller = requireCaller(req, res);
    if (!caller) return;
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
    if (!ensureTrustedOrigin(req, res)) return;
    const caller = requireCaller(req, res);
    if (!caller) return;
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
