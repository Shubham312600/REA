import express from 'express';
import {
  CORE_AGENT_IDS,
  DEFAULT_RUN_BUDGET,
  aggregateRunTiming,
} from '../../src/features/ai/multiAgent/index.ts';
import { getMultiAgentCredentialSummary } from './geminiAdapter.ts';
import type { MultiAgentOrchestrator } from './orchestrator.ts';
import { redactForPersistence } from './store/index.ts';

export type CallerAuthSource = 'github_oauth' | 'session_bearer' | 'session_cookie';

export interface ResolvedCallerIdentity {
  ownerId: string;
  userId: string;
  authSource: CallerAuthSource;
}

export interface MultiAgentRouterOptions {
  orchestrator: MultiAgentOrchestrator;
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
  return {
    enabled: true,
    agentCount: CORE_AGENT_IDS.length,
    agentIds: [...CORE_AGENT_IDS],
    model: creds.model,
    anyAvailable: creds.anyAvailable,
    allDedicatedKeys: creds.allDedicatedKeys,
    usingSharedFallback: creds.usingSharedFallback,
    agents: CORE_AGENT_IDS.map((id) => creds.agents[id]),
    store: storeInfo,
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
  const { orchestrator, resolveCaller, issueSession, isTrustedOrigin } = options;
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

  function kickBackgroundExecution(ownerId: string, runId: string, mode: 'execute' | 'resume') {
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
        kickBackgroundExecution(caller.ownerId, created.run.id, 'execute');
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
    const pendingClientTools = orchestrator.toolBroker.listPendingClientRequests(
      runId,
      caller.ownerId,
    );
    res.json({
      ok: true,
      ...snapshot,
      pendingClientTools,
      executing: activeExecutions.has(runId),
    });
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
    kickBackgroundExecution(caller.ownerId, runId, 'resume');
    res.json({ ok: true, runId, resuming: true });
  });

  // POST /runs/:runId/cancel — cancel active/paused run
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

  // GET /runs/:runId/client-tools — pending IndexedDB tool calls with one-time nonces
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
    const requests = orchestrator.toolBroker.listPendingClientRequests(runId, caller.ownerId);
    res.json({ ok: true, runId, requests });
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
    });
    if (!submission.ok) {
      const status =
        submission.code === 'REQUEST_SCOPE_MISMATCH' || submission.code === 'INVALID_NONCE'
          ? 403
          : submission.code === 'UNKNOWN_OR_COMPLETED_REQUEST'
            ? 404
            : 400;
      res.status(status).json({ ok: false, code: submission.code, message: submission.reason });
      return;
    }
    res.json({ ok: true, ...submission });
  });

  return router;
}
