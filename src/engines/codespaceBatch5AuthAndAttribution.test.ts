import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_BUILD_INFO } from '../core/security';
import {
  getCodespaceStatusClient,
  getCodespaceWorkerHealthClient,
  getCodespaceWorkerStatusClient,
  listCodespacesClient,
  resolveCodespaceAuthToken,
  runCodespaceWorkerStageClient,
  startCodespaceClient,
  stopCodespaceClient,
} from '../features/github/codespacesClient';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';
import type { InspectorProject } from '../core/models';

const VALID_SHA = 'a'.repeat(64);
const TEST_TOKEN = 'firebase_id_token_batch5_user_1';

function createStubProject(): InspectorProject {
  return {
    id: 'proj_b5',
    name: 'TestApp.apk',
    sourceType: 'APK',
    status: 'READY',
    createdAtEpochMs: Date.now(),
    updatedAtEpochMs: Date.now(),
    fileMetadata: {
      displayName: 'TestApp.apk',
      sizeBytes: 1024,
      sha256Hex: VALID_SHA,
      extension: '.apk',
      importedAtEpochMs: Date.now(),
      archiveFormat: 'APK',
    },
    counts: {
      entries: 1,
      xmlCount: 0,
      dexCount: 1,
      soCount: 0,
      assetCount: 0,
      resCount: 0,
      warnings: 0,
    },
  } as unknown as InspectorProject;
}

function createStubContext(overrides?: Partial<ReaToolExecutionContext>): ReaToolExecutionContext {
  const project = createStubProject();
  return {
    projects: [project],
    selectedProjectId: project.id,
    logs: [],
    navigate: () => {},
    selectProject: () => {},
    recordActivity: () => {},
    appendLog: () => null,
    showSnackbar: () => {},
    ...overrides,
  };
}

describe('Codespace Batch 5 — Unified Auth Forwarding & Caller Attribution', () => {
  it('resolves dynamic auth tokens safely and forwards Authorization header on all Codespaces client calls', async () => {
    assert.equal(await resolveCodespaceAuthToken(async () => '  tok_ok  '), 'tok_ok');
    assert.equal(
      await resolveCodespaceAuthToken(async () => {
        throw new Error('token refresh failed');
      }),
      null,
    );

    const origFetch = globalThis.fetch;
    const seen: Array<{ url: string; auth: string }> = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({ url: String(url), auth: headers['Authorization'] ?? '' });
      return new Response(
        JSON.stringify({
          ok: true,
          codespaces: [],
          codespace: { name: 'rea-worker-1', displayName: 'REA', state: 'Available', repositoryFullName: null, machineDisplayName: null, webUrl: null, lastUsedAt: null },
          health: { ok: true, deployed: true, toolchainVersion: 'aapt2', tools: ['java'], operations: [], artifactTransferEnabled: true, signingProfilesConfigured: true },
          configured: true,
          online: true,
          deployed: true,
          tools: ['java'],
          stage: 'VERIFY_OUTPUT',
          detail: 'verified',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      await listCodespacesClient('owner/repo', TEST_TOKEN);
      await getCodespaceStatusClient('rea-worker-1', TEST_TOKEN);
      await startCodespaceClient('rea-worker-1', TEST_TOKEN);
      await stopCodespaceClient('rea-worker-1', TEST_TOKEN);
      await getCodespaceWorkerStatusClient(TEST_TOKEN);
      await getCodespaceWorkerHealthClient(TEST_TOKEN);
      await runCodespaceWorkerStageClient({
        stage: 'VERIFY_OUTPUT',
        projectId: 'proj_b5',
        sourceApkSha256: VALID_SHA,
        options: { targetApkRelativePath: 'signed.apk' },
        authToken: TEST_TOKEN,
      });

      assert.equal(seen.length, 7);
      for (const req of seen) {
        assert.equal(req.auth, `Bearer ${TEST_TOKEN}`, `Missing forwarded auth token on ${req.url}`);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('forwards caller auth token in executeReaTool and attributes start_apk_rebuild using trusted caller identity', async () => {
    const origFetch = globalThis.fetch;
    const captured: Array<{ url: string; auth: string; body: Record<string, unknown> | null }> = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      captured.push({
        url: String(url),
        auth: headers['Authorization'] ?? '',
        body: rawBody as Record<string, unknown> | null,
      });
      return new Response(
        JSON.stringify({
          ok: true,
          build: { buildId: 'bld_b5_1', status: 'QUEUED' },
          deduplicated: false,
          durable: true,
          codespaces: [],
          health: { ok: true, deployed: true, toolchainVersion: 'aapt2', tools: ['java'], operations: [], artifactTransferEnabled: true, signingProfilesConfigured: true },
          stage: 'VERIFY_OUTPUT',
          detail: 'ok',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const teamCtx = createStubContext({
        caller: 'team_ai',
        getAuthToken: async () => 'team_fb_token_123',
      });
      await executeReaTool(teamCtx, 'codespace_list', {});
      await executeReaTool(teamCtx, 'codespace_worker_health', {});
      await executeReaTool(teamCtx, 'codespace_run_rebuild_stage', {
        stage: 'VERIFY_OUTPUT',
        options: { targetApkRelativePath: 'signed.apk' },
      });
      // Untrusted model attempts to spoof initiatedBy: 'ui' — must stay 'team_ai'.
      await executeReaTool(teamCtx, 'start_apk_rebuild', {
        initiatedBy: 'ui',
        hasSmaliEdits: true,
      });

      const chatCtx = createStubContext({
        caller: 'chat_ai',
        getAuthToken: async () => 'chat_fb_token_456',
      });
      // Untrusted model attempts to spoof initiatedBy: 'team_ai' — must stay 'chat_ai'.
      await executeReaTool(chatCtx, 'start_apk_rebuild', {
        initiatedBy: 'team_ai',
      });

      assert.equal(captured[0]?.auth, 'Bearer team_fb_token_123');
      assert.equal(captured[1]?.auth, 'Bearer team_fb_token_123');
      assert.equal(captured[2]?.auth, 'Bearer team_fb_token_123');
      assert.equal(captured[3]?.auth, 'Bearer team_fb_token_123');
      assert.equal(captured[3]?.body?.['initiatedBy'], 'team_ai');
      assert.equal(captured[4]?.auth, 'Bearer chat_fb_token_456');
      assert.equal(captured[4]?.body?.['initiatedBy'], 'chat_ai');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps 401 auth errors distinct from 403 tenant mismatch and redacts leaked tokens from error payloads', async () => {
    const origFetch = globalThis.fetch;
    try {
      const leakedSecret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: 'AUTH_REQUIRED',
            message: `Token expired for Authorization: Bearer ${leakedSecret}`,
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const unauth = await executeReaTool(
        createStubContext({ caller: 'team_ai' }),
        'codespace_run_rebuild_stage',
        { stage: 'VERIFY_OUTPUT', options: { targetApkRelativePath: 'signed.apk' } },
      );
      assert.equal(unauth.ok, false);
      const unauthData = unauth.data as { code: string; status: number; error: string };
      assert.equal(unauthData.status, 401);
      assert.equal(unauthData.code, 'AUTH_REQUIRED');
      assert.equal(unauthData.error.includes(leakedSecret), false);

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: 'TENANT_SCOPE_MISMATCH',
            message: 'Tenant assertion does not match requested project.',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const mismatch = await executeReaTool(
        createStubContext({ caller: 'chat_ai', getAuthToken: async () => 'valid_other_user' }),
        'codespace_run_rebuild_stage',
        { stage: 'VERIFY_OUTPUT', options: { targetApkRelativePath: 'signed.apk' } },
      );
      assert.equal(mismatch.ok, false);
      const mismatchData = mismatch.data as { code: string; status: number };
      assert.equal(mismatchData.status, 403);
      assert.equal(mismatchData.code, 'TENANT_SCOPE_MISMATCH');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('wires trusted caller identity across ControlRoom, Chat AI client, AiScreen, and redacts worker errors in server.ts', () => {
    const controlRoomSrc = readFileSync(resolve('src/components/ai/MultiAgentControlRoom.tsx'), 'utf8');
    const agentClientSrc = readFileSync(resolve('src/features/ai/reaAgentClient.ts'), 'utf8');
    const aiScreenSrc = readFileSync(resolve('src/screens/AiScreen.tsx'), 'utf8');
    const serverSrc = readFileSync(resolve('server.ts'), 'utf8');

    assert.match(controlRoomSrc, /caller:\s*'team_ai'/);
    assert.match(agentClientSrc, /caller:\s*'chat_ai'/);
    assert.match(aiScreenSrc, /caller:\s*'chat_ai'[\s\S]{0,80}getAuthToken:\s*\(\)\s*=>\s*getFirebaseIdTokenOrNull\(\)/);
    assert.match(serverSrc, /message:\s*redactPotentialSecrets\(err\.message\)\.slice\(0,\s*320\)/);
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at >= 2.2.9 (286)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 286);
  });
});
