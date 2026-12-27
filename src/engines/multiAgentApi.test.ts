import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
  createMultiAgentRouter,
  type AgentTurnInvoker,
  type ResolvedCallerIdentity,
} from '../../server/multiAgent/index.ts';

function startTestServer(opts: {
  agentInvoker?: AgentTurnInvoker;
  env?: NodeJS.ProcessEnv;
  rateLimitPerMin?: number;
}) {
  const orchestrator = new MultiAgentOrchestrator({
    store: new InMemoryMultiAgentStore(),
    agentInvoker:
      opts.agentInvoker ??
      (async (input) => ({
        ok: true,
        agentId: input.agentId,
        model: 'gemini-3.5-flash-lite',
        text:
          input.agentId === 'reviewer'
            ? JSON.stringify({
                decision: 'APPROVE',
                summary: 'Verified evidence.',
                issues: [],
                missingEvidence: [],
                requiredTests: [],
              })
            : input.agentId === 'testing'
              ? JSON.stringify({
                  status: 'PASSED',
                  tests: [{ name: 'smoke', status: 'PASSED' }],
                  limitations: [],
                })
              : `${input.agentId} done`,
        steps: [],
        toolCalls: [],
        durationMs: 12,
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
    const cookieHeader = req.headers.cookie ?? '';
    const match = /rea_test_sid=([a-zA-Z0-9_-]+)/.exec(cookieHeader);
    if (match) {
      return {
        ownerId: `owner:${match[1]}`,
        userId: `human:${match[1]}`,
        authSource: 'session_cookie',
      };
    }
    return null;
  };

  app.get('/api/ai/health', (_req, res) => {
    res.json({
      ok: true,
      multiAgent: buildMultiAgentHealthPayload(orchestrator, opts.env),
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
      isTrustedOrigin: (req) => req.headers.origin === 'https://trusted.example',
      rateLimitPerMin: opts.rateLimitPerMin ?? 100,
      env: opts.env,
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

describe('Multi-Agent REST API & Health Extension (Batch 11)', () => {
  it('exposes secret-free health payload with 5 core agents and unlimited duration', async () => {
    const secretVal = 'AIzaSyFakeTestSecretValue1234567890';
    const srv = await startTestServer({
      env: {
        GEMINI_LEAD_API_KEY: secretVal,
        GEMINI_API_KEY: 'AIzaSyFallbackSecretValue9876543210',
      },
    });
    try {
      const res = await fetch(`${srv.baseUrl}/api/ai/health`);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.equal(text.includes(secretVal), false);
      assert.equal(text.includes('AIzaSyFallbackSecretValue9876543210'), false);

      const json = JSON.parse(text) as {
        ok: boolean;
        multiAgent: {
          enabled: boolean;
          agentCount: number;
          agentIds: string[];
          unlimitedRunDuration: boolean;
          maxRunDurationMs: number | null;
          usingSharedFallback: boolean;
          agents: Array<{ agentId: string; source: string; available: boolean }>;
        };
      };
      assert.equal(json.ok, true);
      assert.equal(json.multiAgent.enabled, true);
      assert.equal(json.multiAgent.agentCount, 5);
      assert.equal(json.multiAgent.agentIds.includes('security'), false);
      assert.equal(json.multiAgent.unlimitedRunDuration, true);
      assert.equal(json.multiAgent.maxRunDurationMs, null);
      assert.equal(json.multiAgent.usingSharedFallback, true);

      const lead = json.multiAgent.agents.find((a) => a.agentId === 'lead');
      assert.equal(lead?.source, 'role_key');
      assert.equal(lead?.available, true);
      const dev = json.multiAgent.agents.find((a) => a.agentId === 'developer');
      assert.equal(dev?.source, 'shared_fallback');
    } finally {
      await srv.close();
    }
  });

  it('supports create, snapshot, cursor event polling, tasks, messages, evidence, and delete', async () => {
    const srv = await startTestServer({});
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer alice_session_token',
      Origin: 'https://trusted.example',
    };
    try {
      const createRes = await fetch(`${srv.baseUrl}/api/ai/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          input: 'Inspect manifest, review findings, and run available checks.',
          projectId: 'proj_demo',
          autonomyLevel: 1,
          agentMode: 'multi',
          awaitCompletion: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as {
        ok: boolean;
        run: { id: string; status: string };
      };
      assert.equal(created.ok, true);
      assert.equal(created.run.status, 'COMPLETED');
      const runId = created.run.id;

      // List
      const listRes = await fetch(`${srv.baseUrl}/api/ai/runs`, { headers });
      assert.equal(listRes.status, 200);
      const list = (await listRes.json()) as { runs: Array<{ id: string }> };
      assert.equal(list.runs.length, 1);
      assert.equal(list.runs[0]?.id, runId);

      // Snapshot
      const snapRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}`, { headers });
      assert.equal(snapRes.status, 200);
      const snap = (await snapRes.json()) as {
        run: { status: string; timing: { totalElapsedMs: number } };
        tasks: unknown[];
        pendingClientTools: unknown[];
      };
      assert.equal(snap.run.status, 'COMPLETED');
      assert.ok(snap.tasks.length >= 2);
      assert.ok(snap.run.timing.totalElapsedMs >= 0);

      // Cursor event polling
      const ev1Res = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/events?limit=2`, { headers });
      const ev1 = (await ev1Res.json()) as { events: Array<{ id: string }>; lastEventId: string };
      assert.equal(ev1.events.length, 2);
      const ev2Res = await fetch(
        `${srv.baseUrl}/api/ai/runs/${runId}/events?afterEventId=${encodeURIComponent(ev1.lastEventId)}&limit=50`,
        { headers },
      );
      const ev2 = (await ev2Res.json()) as { events: Array<{ id: string }> };
      assert.ok(ev2.events.length >= 1);
      assert.equal(
        ev2.events.some((e) => e.id === ev1.lastEventId),
        false,
      );

      // Tasks, messages, evidence
      const tasksRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/tasks`, { headers });
      assert.equal(tasksRes.status, 200);
      const msgRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/messages`, { headers });
      assert.equal(msgRes.status, 200);
      const evdRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/evidence`, { headers });
      assert.equal(evdRes.status, 200);
      const evdJson = (await evdRes.json()) as { evidence: unknown[] };
      assert.ok(evdJson.evidence.length >= 1);

      // Delete
      const delRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}`, {
        method: 'DELETE',
        headers,
      });
      assert.equal(delRes.status, 200);
      const afterDel = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}`, { headers });
      assert.equal(afterDel.status, 404);
    } finally {
      await srv.close();
    }
  });

  it('enforces auth, cross-owner isolation, origin checks, and cookie CSRF protection', async () => {
    const srv = await startTestServer({});
    try {
      // Unauthenticated read rejected
      const unauth = await fetch(`${srv.baseUrl}/api/ai/runs`);
      assert.equal(unauth.status, 401);

      // Untrusted origin rejected
      const badOrigin = await fetch(`${srv.baseUrl}/api/ai/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer alice_session_token',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ input: 'hello' }),
      });
      assert.equal(badOrigin.status, 403);

      // Cookie-authenticated mutation without Origin or X-Requested-With rejected
      const cookieNoCsrf = await fetch(`${srv.baseUrl}/api/ai/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: 'rea_test_sid=alice_cookie_123',
        },
        body: JSON.stringify({ input: 'hello' }),
      });
      assert.equal(cookieNoCsrf.status, 403);

      // Create run as Alice via Bearer
      const createRes = await fetch(`${srv.baseUrl}/api/ai/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer alice_session_token',
        },
        body: JSON.stringify({
          input: 'Quick status check.',
          agentMode: 'single',
          awaitCompletion: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { run: { id: string } };
      const runId = created.run.id;

      // Bob cannot read, cancel, or delete Alice's run
      const bobHeaders = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer bob_session_token',
      };
      const bobGet = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}`, { headers: bobHeaders });
      assert.equal(bobGet.status, 404);
      const bobCancel = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/cancel`, {
        method: 'POST',
        headers: bobHeaders,
      });
      assert.equal(bobCancel.status, 400);
      const bobDel = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}`, {
        method: 'DELETE',
        headers: bobHeaders,
      });
      assert.equal(bobDel.status, 404);
    } finally {
      await srv.close();
    }
  });

  it('supports quota pause/resume, human approval, and nonce-verified client tool results', async () => {
    let callCount = 0;
    const srv = await startTestServer({
      agentInvoker: async (input) => {
        callCount += 1;
        if (callCount === 1) {
          return {
            ok: false,
            agentId: input.agentId,
            error: {
              status: 429,
              code: 'RATE_LIMITED',
              message: 'Quota temporarily hit.',
              retryable: true,
              pauseForQuota: true,
              retryAfterSeconds: 30,
            },
          };
        }
        return {
          ok: true,
          agentId: input.agentId,
          model: 'gemini-3.5-flash-lite',
          text: 'Recovered successfully.',
          steps: [],
          toolCalls: [],
          durationMs: 10,
          credentialSource: 'role_key',
        };
      },
    });
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer carol_session_token',
    };
    try {
      const createRes = await fetch(`${srv.baseUrl}/api/ai/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          input: 'Quick check.',
          agentMode: 'single',
          awaitCompletion: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { run: { id: string; status: string } };
      assert.equal(created.run.status, 'PAUSED');
      const runId = created.run.id;

      // Resume run and finish
      const resumeRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/resume`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ awaitCompletion: true }),
      });
      assert.equal(resumeRes.status, 200);
      const resumed = (await resumeRes.json()) as { run: { status: string } };
      assert.equal(resumed.run.status, 'COMPLETED');

      // Seed a client tool call via toolBroker and verify nonce enforcement
      const pending = await srv.orchestrator.toolBroker.invoke({
        ownerId: 'owner:carol_session_token',
        runId,
        taskId: 'task_lead_answer',
        agentId: 'lead',
        toolName: 'list_projects',
        arguments: {},
      });
      assert.equal(pending.status, 'PENDING_CLIENT_EXECUTION');

      const ctListRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/client-tools`, { headers });
      assert.equal(ctListRes.status, 200);
      const ctList = (await ctListRes.json()) as {
        requests: Array<{ requestId: string; nonce: string }>;
      };
      assert.equal(ctList.requests.length, 1);

      // Bad nonce rejected
      const badNonceRes = await fetch(
        `${srv.baseUrl}/api/ai/runs/${runId}/client-tools/${pending.requestId}/result`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            nonce: '00000000000000000000000000000000',
            ok: true,
            summary: 'forged',
          }),
        },
      );
      assert.equal(badNonceRes.status, 403);

      // Valid nonce accepted
      const goodNonceRes = await fetch(
        `${srv.baseUrl}/api/ai/runs/${runId}/client-tools/${pending.requestId}/result`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            nonce: pending.nonce,
            ok: true,
            summary: 'Found 2 projects',
            result: { count: 2 },
          }),
        },
      );
      assert.equal(goodNonceRes.status, 200);

      // Replay rejected
      const replayRes = await fetch(
        `${srv.baseUrl}/api/ai/runs/${runId}/client-tools/${pending.requestId}/result`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            nonce: pending.nonce,
            ok: true,
            summary: 'replay attempt',
          }),
        },
      );
      assert.equal(replayRes.status, 404);

      // Human approval endpoint test
      const approval = await srv.orchestrator.approvals.requestApproval({
        runId,
        taskId: 'task_lead_answer',
        agentId: 'lead',
        toolName: 'edit_project_file',
        arguments: { path: 'AndroidManifest.xml' },
        actionType: 'FILE_EDIT',
        actionSummary: 'Edit manifest',
      });
      await srv.orchestrator.store.upsertApproval(approval);

      const approveRes = await fetch(`${srv.baseUrl}/api/ai/runs/${runId}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ approvalId: approval.id }),
      });
      assert.equal(approveRes.status, 200);
      const approveJson = (await approveRes.json()) as {
        approval: { status: string; approvedByUser: string | null };
      };
      assert.equal(approveJson.approval.status, 'APPROVED');
      assert.equal(approveJson.approval.approvedByUser, 'human:carol_session_token');
    } finally {
      await srv.close();
    }
  });
});
