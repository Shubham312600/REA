import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createHostRebuildServer } from '../../server/rebuild/hostServer';
import { createDebugSelfTestBridgeAdapter } from './debugSelfTestBridge';
import { checkHostRebuildHealth, createHostRebuildAdapter } from './hostRebuildClient';
import { computeCombinedRevisionHash } from './liveUpdateEngine';
import type { UpdateRequest } from '../core/models';

const VALID_SHA = 'a'.repeat(64);

function sampleUpdateRequest(isDebuggableTarget: boolean): UpdateRequest {
  return {
    requestId: 'req_p3_1',
    projectId: 'proj_p3',
    targetType: isDebuggableTarget ? 'DEBUG_SELF_TEST_TARGET' : 'IMPORTED_RELEASE_APK',
    targetLabel: isDebuggableTarget ? 'Debug Self-Test App' : 'Release App',
    isDebuggableTarget,
    changes: [
      {
        artifactId: 'xml:res/values/strings.xml',
        artifactPath: 'res/values/strings.xml',
        format: 'TEXT_RESOURCE',
        content: '<resources><string name="app_name">Test</string></resources>',
        preUpdateSha256: '1'.repeat(64),
        postUpdateSha256: '2'.repeat(64),
        workingRevisionNumber: 1,
        validationStatus: 'VALID',
        affectedResourceIds: ['@string/app_name'],
        affectedSymbolIds: [],
      },
    ],
    requestedAtEpochMs: 1_700_000_000_000,
  };
}

describe('Phase 3 — Host Rebuild Server, Debug Self-Test Bridge & Shizuku UserService Host', () => {
  it('serves /health, enforces auth/CORS/forbidden-key checks, and isolates job owners on loopback HTTP', async () => {
    const token = 'ephemeral_test_bearer_token_p3';
    const allowedOrigin = 'https://rea.example.test';
    const { server } = createHostRebuildServer({
      bearerToken: token,
      allowedOrigin,
      probeToolchain: async () => ({
        deployed: false,
        availableToolNames: ['java'],
        tools: [],
        toolchain: {
          profileId: 'unconfigured',
          aapt2Version: null,
          baksmaliVersion: null,
          zipalignVersion: null,
          apksignerVersion: null,
          jdkVersion: 'openjdk 17',
          deployed: false,
        },
      }),
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. /health probe via client helper works and reflects unconfigured toolchain honestly
      const health = await checkHostRebuildHealth({ enabled: true, endpointUrl: baseUrl });
      assert.equal(health.reachable, true);
      assert.equal(health.toolchainVersion, 'openjdk 17');
      assert.deepEqual(health.supportedTools, ['java']);

      // 2. CORS strictly matches allowlisted origin and omits header for untrusted origins
      const goodOriginRes = await fetch(`${baseUrl}/health`, { headers: { Origin: allowedOrigin } });
      assert.equal(goodOriginRes.headers.get('access-control-allow-origin'), allowedOrigin);
      assert.equal(goodOriginRes.headers.get('x-content-type-options'), 'nosniff');

      const badOriginRes = await fetch(`${baseUrl}/health`, { headers: { Origin: 'https://evil.example' } });
      assert.equal(badOriginRes.headers.get('access-control-allow-origin'), null);

      // 3. Unauthenticated /v1/rebuild/stage returns 401
      const unauth = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: 'DECODE_AND_STAGE', projectId: 'p1', sourceApkSha256: VALID_SHA }),
      });
      assert.equal(unauth.status, 401);

      // 4. Forbidden secret/command fields are rejected with 400
      const secretRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          stage: 'SIGN_APK',
          projectId: 'p1',
          sourceApkSha256: VALID_SHA,
          storePassword: 'nope',
        }),
      });
      assert.equal(secretRes.status, 400);
      const secretBody = (await secretRes.json()) as { code?: string };
      assert.equal(secretBody.code, 'FORBIDDEN_FIELD');

      // 5. Valid auth with unconfigured worker fails closed with 503 via hostRebuildClient adapter
      const adapter = createHostRebuildAdapter({ enabled: true, endpointUrl: baseUrl, bearerToken: token });
      const stageRes = await adapter.runStage('DECODE_AND_STAGE', {
        projectId: 'p1',
        sourceApkSha256: VALID_SHA,
        sourcePackageName: 'com.example.test',
        sourceSigningCertSha256: VALID_SHA,
        signingProfile: {
          profileId: 'prof_1',
          label: 'OS Keychain',
          keyAlias: 'dev_alias',
          storageMode: 'OS_KEYCHAIN',
          isDebugProfile: true,
        },
        revisions: [],
      });
      assert.equal(stageRes.ok, false);
      if (!stageRes.ok) assert.equal(stageRes.code, 'TOOLCHAIN_NOT_DEPLOYED');

      // 6. Job queue ignores spoofed client ownerId and supports owner read + cancel
      const createRes = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ownerId: 'spoofed_admin',
          projectId: 'proj_q1',
          sourceApkSha256: VALID_SHA,
          operations: ['REPACKAGE'],
          transformations: [],
          signingProfileId: 'prof_1',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { job: { jobId: string; ownerId: string; state: string } };
      assert.notEqual(created.job.ownerId, 'spoofed_admin');
      assert.equal(created.job.state, 'QUEUED');

      const cancelRes = await fetch(`${baseUrl}/v1/rebuild/jobs/${created.job.jobId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(cancelRes.status, 200);
      const cancelled = (await cancelRes.json()) as { job: { state: string; workerCleanedUp: boolean } };
      assert.equal(cancelled.job.state, 'CANCELLED');
      assert.equal(cancelled.job.workerCleanedUp, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('fails closed with 503 when server bearer token is not configured', async () => {
    const { server } = createHostRebuildServer({ bearerToken: '' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/rebuild/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: 'DECODE_AND_STAGE', projectId: 'p1', sourceApkSha256: VALID_SHA }),
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'AUTH_NOT_CONFIGURED');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('guards debug self-test bridge against release APKs, insecure HTTP, and token leaks', async () => {
    const secretToken = 'debug_bridge_secret_xyz';
    const releaseReq = sampleUpdateRequest(false);
    const debugReq = sampleUpdateRequest(true);
    const expectedHash = computeCombinedRevisionHash(debugReq.changes);

    // Rejects non-loopback HTTP endpoint
    const insecureAdapter = createDebugSelfTestBridgeAdapter({ endpointUrl: 'http://remote.example.com:8080' });
    const insecureRes = await insecureAdapter.pushAndReload(debugReq);
    assert.equal(insecureRes.appliedArtifactIds.length, 0);
    assert.match(insecureRes.errorMessage ?? '', /HTTPS/i);

    // Rejects non-debuggable target before touching fetch
    let fetchCalled = false;
    const bridge = createDebugSelfTestBridgeAdapter(
      { endpointUrl: 'http://127.0.0.1:4200', bearerToken: secretToken },
      async (url, init) => {
        fetchCalled = true;
        const u = String(url);
        if (u.endsWith('/v1/debug-reload/apply')) {
          return new Response(
            JSON.stringify({
              ok: true,
              appliedArtifactIds: [debugReq.changes[0].artifactId],
              failedArtifactIds: [],
              observedHash: expectedHash,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.includes('/v1/debug-reload/hash')) {
          return new Response(JSON.stringify({ observedHash: expectedHash }), { status: 200 });
        }
        if (u.endsWith('/v1/debug-reload/rollback')) {
          assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${secretToken}`);
          return new Response(JSON.stringify({ ok: true, detail: 'Overlay reverted.' }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: false, message: `leak ${secretToken}` }), { status: 500 });
      },
    );

    const refused = await bridge.pushAndReload(releaseReq);
    assert.equal(fetchCalled, false);
    assert.match(refused.errorMessage ?? '', /debuggable/i);

    const applied = await bridge.pushAndReload(debugReq);
    assert.equal(fetchCalled, true);
    assert.equal(applied.observedHash, expectedHash);
    assert.deepEqual(applied.appliedArtifactIds, [debugReq.changes[0].artifactId]);

    const readHash = await bridge.readTargetHash(debugReq);
    assert.equal(readHash, expectedHash);

    const rolledBack = await bridge.rollbackChanges!(debugReq, applied.appliedArtifactIds);
    assert.equal(rolledBack.ok, true);

    // Token must never leak in error messages
    const leakyBridge = createDebugSelfTestBridgeAdapter(
      { endpointUrl: 'http://127.0.0.1:4200', bearerToken: secretToken },
      async () => new Response(JSON.stringify({ ok: false, message: `bad auth ${secretToken}` }), { status: 403 }),
    );
    const leaked = await leakyBridge.pushAndReload(debugReq);
    assert.equal((leaked.errorMessage ?? '').includes(secretToken), false);
    assert.match(leaked.errorMessage ?? '', /REDACTED_TOKEN/);
  });

  it('maintains zero shell execution and clean death-recipient teardown in ReaShizukuUserServiceHost.kt', () => {
    const src = readFileSync('native/android/services/ReaShizukuUserServiceHost.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    assert.equal(/Runtime\.getRuntime|ProcessBuilder|executeShell|READ_LOGS|QUERY_ALL_PACKAGES/i.test(codeOnly), false);
    assert.match(codeOnly, /DeathRecipient/);
    assert.match(codeOnly, /linkToDeath/);
    assert.match(codeOnly, /unlinkToDeath/);
    assert.match(codeOnly, /ReaShizukuLogReaderHolder\.clear\(\)/);
    assert.match(codeOnly, /Shizuku\.bindUserService/);
    assert.match(codeOnly, /Shizuku\.unbindUserService/);
    assert.match(codeOnly, /ReaBoundedMemoryLogReader/);
  });
});
