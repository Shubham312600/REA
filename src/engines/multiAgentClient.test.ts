import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import {
  MultiAgentApiClient,
  drainPendingClientTools,
  startMultiAgentPoller,
} from '../features/ai/multiAgent/multiAgentClient.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
  createMultiAgentRouter,
  type AgentTurnInvoker,
  type ResolvedCallerIdentity,
} from '../../server/multiAgent/index.ts';

function startMockServer(opts: { agentInvoker?: AgentTurnInvoker } = {}) {
  const orchestrator = new MultiAgentOrchestrator({
    store: new InMemoryMultiAgentStore(),
    agentInvoker:
      opts.agentInvoker ??
      (async (input) => ({
        ok: true,
        agentId: input.agentId,
        model: 'gemini-3.5-flash-lite',
        text: `${input.agentId} complete`,
        steps: [],
        toolCalls: [],
        durationMs: 8,
        credentialSource: 'role_key',
      })),
  });

  const app = express();
  app.use(express.json());

  const resolveCaller = (req: express.Request): ResolvedCallerIdentity | null => {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      const token = auth.slice(7).trim();
      if (token.length >= 8) {
        return {
          ownerId: `owner:${token}`,
          userId: `human:${token}`,
          authSource: 'session_bearer',
        };
      }
    }
    return null;
  };

  app.get('/api/ai/health', (_req, res) => {
    res.json({
      ok: true,
      configured: true,
      model: 'gemini-3.5-flash-lite',
      toolCount: 40,
      multiAgent: buildMultiAgentHealthPayload(orchestrator),
    });
  });

  app.use(
    '/api/ai',
    createMultiAgentRouter({
      orchestrator,
      resolveCaller,
      issueSession: (_req, _res, { isNative }) => {
        const token = crypto.randomBytes(12).toString('hex');
        return {
          identity: {
            ownerId: `owner:${token}`,
            userId: `human:${token}`,
            authSource: isNative ? 'session_bearer' : 'session_cookie',
          },
          sessionToken: token,
        };
      },
      isTrustedOrigin: () => true,
      rateLimitPerMin: 200,
    }),
  );

  return new Promise<{
    baseUrl: string;
    orchestrator: MultiAgentOrchestrator;
    close: () => Promise<void>;
  }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        orchestrator,
        close: () =>
          new Promise<void>((done, reject) => {
            server.close((err) => (err ? reject(err) : done()));
          }),
      });
    });
  });
}

describe('Multi-Agent Client API, Poller & Local Tool Runner (Batch 12)', () => {
  it('captures sessionToken in memory and runs full typed CRUD + cursor polling', async () => {
    const srv = await startMockServer();
    try {
      const client = new MultiAgentApiClient({ baseUrl: srv.baseUrl });
      const health = await client.fetchHealth();
      assert.equal(health.ok, true);
      assert.equal(health.multiAgent?.agentCount, 5);
      assert.equal(health.multiAgent?.unlimitedRunDuration, true);

      const created = await client.createRun({
        input: 'Quick single-agent check.',
        agentMode: 'single',
        clientMode: 'native',
        awaitCompletion: true,
      });
      assert.ok(client.getSessionToken());
      assert.equal(created.run.status, 'COMPLETED');

      const list = await client.listRuns();
      assert.equal(list.runs.length, 1);

      const snap = await client.getRunSnapshot(created.run.id);
      assert.equal(snap.run.id, created.run.id);

      const ev1 = await client.pollEvents(created.run.id, null, 2);
      assert.equal(ev1.events.length, 2);
      const ev2 = await client.pollEvents(created.run.id, ev1.lastEventId, 50);
      assert.ok(ev2.events.length >= 1);

      const tasks = await client.getTasks(created.run.id);
      assert.ok(tasks.tasks.length >= 1);
      const msgs = await client.getMessages(created.run.id);
      assert.ok(Array.isArray(msgs.messages));
      const evd = await client.getEvidence(created.run.id);
      assert.ok(evd.evidence.length >= 1);

      const del = await client.deleteRun(created.run.id);
      assert.equal(del.deleted, true);
    } finally {
      await srv.close();
    }
  });

  it('drains pending client_indexeddb tools with nonce verification, redaction, and error reporting', async () => {
    const srv = await startMockServer();
    try {
      const client = new MultiAgentApiClient({ baseUrl: srv.baseUrl });
      const created = await client.createRun({
        input: 'Check project list.',
        projectId: 'proj_demo',
        agentMode: 'single',
        clientMode: 'native',
        awaitCompletion: true,
      });
      const ownerId = `owner:${client.getSessionToken()}`;
      const runId = created.run.id;

      const inv1 = await srv.orchestrator.toolBroker.invoke({
        ownerId,
        runId,
        taskId: 'task_lead_answer',
        agentId: 'lead',
        toolName: 'list_projects',
        arguments: {},
      });
      assert.equal(inv1.status, 'PENDING_CLIENT_EXECUTION');
      const inv2 = await srv.orchestrator.toolBroker.invoke({
        ownerId,
        runId,
        taskId: 'task_lead_answer',
        agentId: 'lead',
        toolName: 'get_active_project_overview',
        arguments: { projectId: 'proj_demo' },
      });
      assert.equal(inv2.status, 'PENDING_CLIENT_EXECUTION');

      const handledIds = new Set<string>();
      const outcome = await drainPendingClientTools({
        client,
        runId,
        handledIds,
        toolRunner: async (toolName) => {
          if (toolName === 'list_projects') {
            return {
              ok: true,
              summary: 'Loaded projects (token AIzaSyFakeLeakKey12345678901234567890)',
              data: { count: 2 },
            };
          }
          throw new Error('IndexedDB unavailable');
        },
      });
      assert.equal(outcome.executed, 1);
      assert.equal(outcome.failed, 1);

      // Re-running drain sees no remaining pending requests
      const again = await drainPendingClientTools({
        client,
        runId,
        handledIds,
        toolRunner: async () => ({ ok: true, summary: 'should not run' }),
      });
      assert.equal(again.executed, 0);
      assert.equal(again.failed, 0);

      // Evidence recorded and secret redacted
      const { evidence } = await client.getEvidence(runId);
      const listEv = evidence.find((e) => e.sourceTool === 'list_projects');
      assert.ok(listEv);
      assert.equal(listEv.summary.includes('AIzaSyFakeLeakKey12345678901234567890'), false);
    } finally {
      await srv.close();
    }
  });

  it('auto-resumes quota-paused runs once checkpoint resumeAfterIso arrives and stops on terminal state', async () => {
    let calls = 0;
    const srv = await startMockServer({
      agentInvoker: async (input) => {
        calls += 1;
        if (calls === 1) {
          return {
            ok: false,
            agentId: input.agentId,
            error: {
              status: 429,
              code: 'RATE_LIMITED',
              message: 'Quota temporarily hit.',
              retryable: true,
              pauseForQuota: true,
              retryAfterSeconds: 1,
            },
          };
        }
        return {
          ok: true,
          agentId: input.agentId,
          model: 'gemini-3.5-flash-lite',
          text: 'Completed after auto-resume.',
          steps: [],
          toolCalls: [],
          durationMs: 10,
          credentialSource: 'role_key',
        };
      },
    });
    try {
      const client = new MultiAgentApiClient({ baseUrl: srv.baseUrl });
      const created = await client.createRun({
        input: 'Quick check.',
        agentMode: 'single',
        clientMode: 'native',
        awaitCompletion: true,
      });
      assert.equal(created.run.status, 'PAUSED');

      let terminalStatus: string | null = null;
      const seenStatuses: string[] = [];
      const futureNowMs = Date.now() + 120_000;

      const poller = startMultiAgentPoller({
        client,
        runId: created.run.id,
        activeIntervalMs: 250,
        pausedIntervalMs: 1000,
        autoResume: true,
        nowMs: () => futureNowMs,
        onSnapshot: (snap) => {
          seenStatuses.push(snap.run.status);
        },
        onTerminal: (snap) => {
          terminalStatus = snap.run.status;
        },
      });

      // Wait up to 2.5s for auto-resume + completion poll
      for (let i = 0; i < 25 && !terminalStatus; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
      }
      poller.stop();

      assert.ok(seenStatuses.includes('PAUSED'));
      assert.equal(terminalStatus, 'COMPLETED');
    } finally {
      await srv.close();
    }
  });
});
