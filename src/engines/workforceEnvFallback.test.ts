import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
  createMultiAgentRouter,
} from '../../server/multiAgent/index.ts';

describe('Workforce Feature Flags — Server process.env Default Fallback', () => {
  it('reads process.env.REA_FF_* when buildMultiAgentHealthPayload and createMultiAgentRouter omit env', async () => {
    const keys = ['REA_FF_WORKFORCE_V2', 'REA_FF_REPO_INTEL', 'REA_FF_WAR_ROOM_LIVE'] as const;
    const saved: Record<string, string | undefined> = {};
    for (const k of keys) {
      saved[k] = process.env[k];
      process.env[k] = 'true';
    }

    try {
      const store = new InMemoryMultiAgentStore();
      const orchestrator = new MultiAgentOrchestrator({ store });

      const health = buildMultiAgentHealthPayload(orchestrator);
      assert.equal(health.featureFlags.effective.workforce_v2_enabled, true);
      assert.equal(health.featureFlags.effective.repo_intel_enabled, true);
      assert.equal(health.featureFlags.effective.war_room_live_enabled, true);

      const app = express();
      app.use(express.json());
      app.use(
        '/api/ai',
        createMultiAgentRouter({
          orchestrator,
          isTrustedOrigin: () => true,
          resolveCaller: (req) =>
            req.headers.authorization === 'Bearer env_tok'
              ? { ownerId: 'owner_env_test', authMode: 'bearer', csrfExempt: true }
              : null,
        }),
      );

      const server = await new Promise<http.Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const addr = server.address() as { port: number };
        const res = await fetch(`http://127.0.0.1:${addr.port}/api/ai/workforce/contract`, {
          headers: { authorization: 'Bearer env_tok' },
        });
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          featureFlags: { effective: Record<string, boolean> };
        };
        assert.equal(body.featureFlags.effective.workforce_v2_enabled, true);
        assert.equal(body.featureFlags.effective.repo_intel_enabled, true);
        assert.equal(body.featureFlags.effective.war_room_live_enabled, true);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
