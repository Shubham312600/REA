import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  OsvAdvisoryProvider,
  auditSupplyChain,
  createMultiAgentRouter,
  extractPackageQueriesFromManifests,
  isLiveAdvisoriesEnabled,
} from '../../server/multiAgent/index.ts';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Workforce Batch 10 — Opt-In Live OSV.dev Advisory Provider', () => {
  it('stays disabled by default and extracts bounded npm/Maven queries cleanly', async () => {
    assert.equal(isLiveAdvisoriesEnabled({}), false);
    assert.equal(isLiveAdvisoriesEnabled({ REA_FF_LIVE_ADVISORIES: 'false' }), false);
    assert.equal(isLiveAdvisoriesEnabled({ REA_FF_LIVE_ADVISORIES: 'true' }), true);

    const queries = extractPackageQueriesFromManifests(
      JSON.stringify({
        dependencies: {
          express: '^4.18.2',
          floating: '*',
          localPkg: 'file:../local',
          gitPkg: 'github:org/repo',
        },
        devDependencies: {
          typescript: '~5.6.0',
        },
      }),
      [{ path: 'build.gradle.kts', content: 'implementation("dev.rikka.shizuku:api:13.1.5")\napi("org.demo:lib:+")' }],
    );
    assert.deepEqual(queries, [
      { ecosystem: 'npm', name: 'express', version: '4.18.2' },
      { ecosystem: 'npm', name: 'typescript', version: '5.6.0' },
      { ecosystem: 'Maven', name: 'dev.rikka.shizuku:api', version: '13.1.5' },
    ]);

    let calls = 0;
    const provider = new OsvAdvisoryProvider({
      env: {},
      fetchImpl: (async () => {
        calls += 1;
        return makeJsonResponse({ results: [] });
      }) as typeof fetch,
    });
    const res = await provider.queryAdvisories({
      ownerId: 'owner_a',
      packages: queries,
      requested: true,
    });
    assert.equal(res.status, 'disabled');
    assert.equal(res.advisories.length, 0);
    assert.equal(calls, 0);
  });

  it('queries api.osv.dev over HTTPS with redirect:error, hydrates details, redacts secrets, and caches hits', async () => {
    const requestedUrls: Array<{ url: string; redirect?: RequestRedirect }> = [];
    let now = 1_000_000;
    const provider = new OsvAdvisoryProvider({
      env: { REA_FF_LIVE_ADVISORIES: 'true' },
      nowMs: () => now,
      cacheTtlMs: 60_000,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const str = String(url);
        requestedUrls.push({ url: str, redirect: init?.redirect });
        if (str === 'https://api.osv.dev/v1/querybatch') {
          return makeJsonResponse({
            results: [
              { vulns: [{ id: 'GHSA-1234-5678-9abc' }, { id: '../evil' }] },
              { vulns: [] },
            ],
          });
        }
        if (str === 'https://api.osv.dev/v1/vulns/GHSA-1234-5678-9abc') {
          return makeJsonResponse({
            summary: 'Prototype pollution leak AIzaSyFakeSecret12345678901234567890',
            database_specific: { severity: 'CRITICAL' },
            affected: [
              {
                package: { name: 'lodash' },
                ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${str}`);
      }) as typeof fetch,
    });

    const packages = [
      { ecosystem: 'npm' as const, name: 'lodash', version: '4.17.15' },
      { ecosystem: 'npm' as const, name: 'zod', version: '3.23.0' },
    ];

    const first = await provider.queryAdvisories({ ownerId: 'owner_1', packages, requested: true });
    assert.equal(first.status, 'queried');
    assert.equal(first.meta.cacheHits, 0);
    assert.equal(first.advisories.length, 1);
    assert.equal(first.advisories[0]!.id, 'GHSA-1234-5678-9abc');
    assert.equal(first.advisories[0]!.severity, 'CRITICAL');
    assert.equal(first.advisories[0]!.fixedVersion, '4.17.21');
    assert.equal(
      first.advisories[0]!.summary.includes('AIzaSyFakeSecret12345678901234567890'),
      false,
    );
    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls.every((r) => r.url.startsWith('https://api.osv.dev/') && r.redirect === 'error'));

    // Second call within TTL must hit cache with zero outbound fetches.
    now += 10_000;
    const second = await provider.queryAdvisories({ ownerId: 'owner_1', packages, requested: true });
    assert.equal(second.status, 'queried');
    assert.equal(second.meta.cacheHits, 2);
    assert.equal(requestedUrls.length, 2);
  });

  it('enforces per-owner rate limits and falls back honestly on network/HTTP failures', async () => {
    let fetchCalls = 0;
    const rateProvider = new OsvAdvisoryProvider({
      env: { REA_FF_LIVE_ADVISORIES: 'true' },
      rateLimitMaxPerMinute: 1,
      fetchImpl: (async () => {
        fetchCalls += 1;
        return makeJsonResponse({ results: [{ vulns: [] }] });
      }) as typeof fetch,
    });

    const ok1 = await rateProvider.queryAdvisories({
      ownerId: 'owner_rl',
      packages: [{ ecosystem: 'npm', name: 'pkg-a', version: '1.0.0' }],
    });
    assert.equal(ok1.status, 'queried');

    const limited = await rateProvider.queryAdvisories({
      ownerId: 'owner_rl',
      packages: [{ ecosystem: 'npm', name: 'pkg-b', version: '1.0.0' }],
    });
    assert.equal(limited.status, 'rate_limited');
    assert.equal(fetchCalls, 1);

    const failProvider = new OsvAdvisoryProvider({
      env: { REA_FF_LIVE_ADVISORIES: 'true' },
      fetchImpl: (async () => makeJsonResponse({ error: 'down' }, 503)) as typeof fetch,
    });
    const down = await failProvider.queryAdvisories({
      ownerId: 'owner_err',
      packages: [{ ecosystem: 'npm', name: 'pkg-c', version: '1.0.0' }],
    });
    assert.equal(down.status, 'unavailable');
    assert.ok(down.meta.error?.includes('503'));
  });

  it('records truthful live_osv, mixed_osv_and_caller, and offline_static provenance in supply-chain reports and router', async () => {
    const offlineReport = auditSupplyChain({
      packageJsonContent: '{"dependencies":{"express":"^4.21.0"}}',
      lockfileNames: ['package-lock.json'],
    });
    assert.equal(offlineReport.advisorySource, 'offline_static');
    assert.equal(offlineReport.liveAdvisoryStatus, 'disabled');
    assert.ok(offlineReport.disclosure.includes('No live external CVE network lookup'));

    const env = { REA_FF_LIVE_ADVISORIES: 'true' } as NodeJS.ProcessEnv;
    const provider = new OsvAdvisoryProvider({
      env,
      fetchImpl: (async (url: string | URL | Request) => {
        if (String(url).includes('querybatch')) {
          return makeJsonResponse({ results: [{ vulns: [{ id: 'OSV-2026-0001' }] }] });
        }
        return makeJsonResponse({
          summary: 'Test OSV advisory',
          database_specific: { severity: 'HIGH' },
        });
      }) as typeof fetch,
    });

    const app = express();
    app.use(express.json());
    const store = new InMemoryMultiAgentStore();
    const orchestrator = new MultiAgentOrchestrator({ store, env });
    app.use(
      '/api/ai',
      createMultiAgentRouter({
        orchestrator,
        env,
        advisoryProvider: provider,
        isTrustedOrigin: () => true,
        resolveCaller: (req) =>
          req.headers.authorization === 'Bearer test_tok'
            ? { ownerId: 'owner_route', authMode: 'bearer', csrfExempt: true }
            : null,
      }),
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const liveRes = await fetch(`${baseUrl}/api/ai/workforce/supply-chain/audit`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer test_tok',
        },
        body: JSON.stringify({
          packageJsonContent: '{"dependencies":{"demo-pkg":"1.0.0"}}',
          lockfileNames: ['package-lock.json'],
          enableLiveAdvisories: true,
        }),
      });
      assert.equal(liveRes.status, 200);
      const liveBody = (await liveRes.json()) as {
        ok: boolean;
        report: ReturnType<typeof auditSupplyChain>;
      };
      assert.equal(liveBody.report.advisorySource, 'live_osv');
      assert.equal(liveBody.report.liveAdvisoryStatus, 'queried');
      assert.ok(liveBody.report.findings.some((f) => f.category === 'advisory_match'));

      const mixedRes = await fetch(`${baseUrl}/api/ai/workforce/supply-chain/audit`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer test_tok',
        },
        body: JSON.stringify({
          packageJsonContent: '{"dependencies":{"demo-pkg":"1.0.0"}}',
          lockfileNames: ['package-lock.json'],
          enableLiveAdvisories: true,
          advisories: [
            {
              packageName: 'demo-pkg',
              id: 'LOCAL-1',
              severity: 'MEDIUM',
              summary: 'Caller supplied finding',
            },
          ],
        }),
      });
      assert.equal(mixedRes.status, 200);
      const mixedBody = (await mixedRes.json()) as {
        ok: boolean;
        report: ReturnType<typeof auditSupplyChain>;
      };
      assert.equal(mixedBody.report.advisorySource, 'mixed_osv_and_caller');
      assert.equal(mixedBody.report.liveAdvisoryMeta?.cacheHits, 1);

      // Parity check for REA_FF_LIVE_ADVISORIES default off in render.yaml, .env.example, and deploy docs.
      const renderYaml = fs.readFileSync('render.yaml', 'utf8');
      const envExample = fs.readFileSync('.env.example', 'utf8');
      const deployDoc = fs.readFileSync('docs/RENDER_BACKEND_DEPLOY.md', 'utf8');
      assert.match(renderYaml, /key:\s*REA_FF_LIVE_ADVISORIES\s*\n\s*value:\s*"false"/);
      assert.ok(envExample.includes('REA_FF_LIVE_ADVISORIES=false'));
      assert.ok(deployDoc.includes('REA_FF_LIVE_ADVISORIES'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
