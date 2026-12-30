import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  CodespacesApiError,
  getCodespace,
  isValidCodespaceName,
  isValidRepoFullName,
  listCodespaces,
  mapCodespaceSummary,
  startCodespace,
  stopCodespace,
} from '../../server/codespacesClient.ts';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_SYSTEM_INSTRUCTION,
} from '../features/ai/reaAgentTools.ts';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor.ts';

function makeResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function createStubContext(): ReaToolExecutionContext {
  return {
    projects: [],
    selectedProjectId: null,
    logs: [],
    navigate: () => {},
    selectProject: () => {},
    recordActivity: () => {},
    appendLog: () => null,
    showSnackbar: () => {},
  };
}

describe('GitHub Codespaces AI control & server proxy safeguards', () => {
  it('strictly validates Codespace names and owner/repo filters', () => {
    assert.equal(isValidCodespaceName('crispy-memory-7v7j4rrp4pqghr75x'), true);
    assert.equal(isValidCodespaceName('rea-worker-01'), true);
    assert.equal(isValidCodespaceName('../etc/passwd'), false);
    assert.equal(isValidCodespaceName('bad/name'), false);
    assert.equal(isValidCodespaceName('bad name'), false);
    assert.equal(isValidCodespaceName('-leading-dash'), false);
    assert.equal(isValidCodespaceName('ab'), false);

    assert.equal(isValidRepoFullName('Shubham312600/REA'), true);
    assert.equal(isValidRepoFullName('owner/repo.name-1_2'), true);
    assert.equal(isValidRepoFullName('owner/..'), false);
    assert.equal(isValidRepoFullName('owner/repo/extra'), false);
    assert.equal(isValidRepoFullName('https://github.com/owner/repo'), false);
  });

  it('maps secret-free DTOs and drops unsafe web_url hosts', () => {
    const safe = mapCodespaceSummary({
      name: 'crispy-memory-7v7j4rrp4pqghr75x',
      display_name: 'crispy memory',
      state: 'Shutdown',
      repository: { full_name: 'Shubham312600/REA' },
      machine: { display_name: '4 cores, 16 GB RAM, 32 GB storage' },
      web_url: 'https://crispy-memory-7v7j4rrp4pqghr75x.github.dev',
      last_used_at: '2026-12-30T14:00:00Z',
    });
    assert.deepEqual(safe, {
      name: 'crispy-memory-7v7j4rrp4pqghr75x',
      displayName: 'crispy memory',
      state: 'Shutdown',
      repositoryFullName: 'Shubham312600/REA',
      machineDisplayName: '4 cores, 16 GB RAM, 32 GB storage',
      webUrl: 'https://crispy-memory-7v7j4rrp4pqghr75x.github.dev/',
      lastUsedAt: '2026-12-30T14:00:00Z',
    });

    const unsafeUrl = mapCodespaceSummary({
      name: 'safe-name-123',
      state: 'Available',
      web_url: 'https://evil.example.com/phish',
    });
    assert.equal(unsafeUrl?.webUrl, null);
  });

  it('uses fixed https://api.github.com URLs and filters listCodespaces by repo', async () => {
    const seenUrls: string[] = [];
    const seenMethods: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      seenUrls.push(String(input));
      seenMethods.push(init?.method ?? 'GET');
      return makeResponse({
        codespaces: [
          {
            name: 'crispy-memory-7v7j4rrp4pqghr75x',
            display_name: 'crispy memory',
            state: 'Shutdown',
            repository: { full_name: 'Shubham312600/REA' },
            machine: { display_name: '4-core' },
            web_url: 'https://crispy-memory-7v7j4rrp4pqghr75x.github.dev',
          },
          {
            name: 'other-project-abc123',
            display_name: 'other',
            state: 'Available',
            repository: { full_name: 'someone/other' },
          },
        ],
      });
    };

    const filtered = await listCodespaces('tok_test_value', {
      repoFullName: 'Shubham312600/REA',
      fetchImpl: mockFetch,
    });
    assert.equal(seenUrls[0], 'https://api.github.com/user/codespaces?per_page=100');
    assert.equal(seenMethods[0], 'GET');
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.name, 'crispy-memory-7v7j4rrp4pqghr75x');
  });

  it('supports getCodespace, startCodespace, and stopCodespace with redirect: error', async () => {
    const calls: Array<{ url: string; method: string; redirect: RequestRedirect | undefined }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET', redirect: init?.redirect });
      const state = url.endsWith('/start') ? 'Starting' : url.endsWith('/stop') ? 'ShuttingDown' : 'Shutdown';
      return makeResponse({
        name: 'crispy-memory-7v7j4rrp4pqghr75x',
        display_name: 'crispy memory',
        state,
        repository: { full_name: 'Shubham312600/REA' },
      });
    };

    const status = await getCodespace('tok', 'crispy-memory-7v7j4rrp4pqghr75x', { fetchImpl: mockFetch });
    const started = await startCodespace('tok', 'crispy-memory-7v7j4rrp4pqghr75x', { fetchImpl: mockFetch });
    const stopped = await stopCodespace('tok', 'crispy-memory-7v7j4rrp4pqghr75x', { fetchImpl: mockFetch });

    assert.equal(status.state, 'Shutdown');
    assert.equal(started.state, 'Starting');
    assert.equal(stopped.state, 'ShuttingDown');
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url} ${c.redirect}`),
      [
        'GET https://api.github.com/user/codespaces/crispy-memory-7v7j4rrp4pqghr75x error',
        'POST https://api.github.com/user/codespaces/crispy-memory-7v7j4rrp4pqghr75x/start error',
        'POST https://api.github.com/user/codespaces/crispy-memory-7v7j4rrp4pqghr75x/stop error',
      ],
    );
  });

  it('detects missing codespace OAuth scope and redacts secrets in error messages', async () => {
    const scopeFetch: typeof fetch = async () =>
      makeResponse(
        { message: 'Not Found' },
        404,
        { 'x-oauth-scopes': 'repo, read:user' },
      );

    await assert.rejects(
      () => listCodespaces('gho_fake123456789012345678901234', { fetchImpl: scopeFetch }),
      (err: unknown) => err instanceof CodespacesApiError && err.code === 'MISSING_CODESPACE_SCOPE' && err.status === 403,
    );

    const leakFetch: typeof fetch = async () =>
      makeResponse(
        { message: 'Bad response for ghp_123456789012345678901234567890' },
        500,
      );

    await assert.rejects(
      () => startCodespace('tok', 'crispy-memory-7v7j4rrp4pqghr75x', { fetchImpl: leakFetch }),
      (err: unknown) =>
        err instanceof CodespacesApiError &&
        !err.message.includes('ghp_123456789012345678901234567890') &&
        err.message.includes('[REDACTED_TOKEN]'),
    );
  });

  it('registers all 4 Codespaces AI tools, updates instructions, and validates missing args', async () => {
    const names = new Set(REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name));
    for (const toolName of ['codespace_list', 'codespace_status', 'codespace_start', 'codespace_stop']) {
      assert.ok(names.has(toolName), `missing tool ${toolName}`);
    }
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /codespace_start/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /scripts\/start-codespace-worker\.sh/);

    const missingStart = await executeReaTool(createStubContext(), 'codespace_start', {});
    assert.equal(missingStart.ok, false);
    assert.match(missingStart.summary, /Missing codespaceName/i);

    const missingStop = await executeReaTool(createStubContext(), 'codespace_stop', {});
    assert.equal(missingStop.ok, false);
    assert.match(missingStop.summary, /Missing codespaceName/i);
  });

  it('wires server routes with origin checks, codespace scope, and zero VITE_ secrets', () => {
    const serverSrc = readFileSync('server.ts', 'utf8');
    const envExample = readFileSync('.env.example', 'utf8');

    assert.match(serverSrc, /GITHUB_OAUTH_SCOPE\s*=\s*'repo read:user codespace'/);
    assert.match(serverSrc, /app\.get\('\/api\/github\/codespaces'/);
    assert.match(serverSrc, /app\.get\('\/api\/github\/codespaces\/:name'/);
    assert.match(serverSrc, /app\.post\('\/api\/github\/codespaces\/:name\/start'/);
    assert.match(serverSrc, /app\.post\('\/api\/github\/codespaces\/:name\/stop'/);
    assert.match(serverSrc, /GITHUB_CODESPACES_TOKEN/);
    assert.match(envExample, /^GITHUB_CODESPACES_TOKEN=/m);
    assert.doesNotMatch(envExample, /VITE_GITHUB_CODESPACES_TOKEN/);
    assert.match(serverSrc, /app\.get\('\/api\/github\/codespaces\/worker\/health'/);
    assert.match(serverSrc, /app\.post\('\/api\/github\/codespaces\/worker\/stage'/);
    assert.match(envExample, /^REA_REBUILD_WORKER_URL=/m);
    assert.doesNotMatch(envExample, /VITE_REA_REBUILD_WORKER_URL/);
    assert.doesNotMatch(envExample, /VITE_REA_REBUILD_BEARER_TOKEN/);
  });

  it('validates worker URLs, rejects arbitrary shell/secret keys, and supports allowlisted rebuild stages', async () => {
    const workerMod = await import('../../server/codespaceWorkerClient.ts');

    assert.equal(workerMod.validateWorkerBaseUrl('https://crispy-4100.app.github.dev/'), 'https://crispy-4100.app.github.dev');
    assert.equal(workerMod.validateWorkerBaseUrl('http://127.0.0.1:4100'), 'http://127.0.0.1:4100');
    assert.throws(() => workerMod.validateWorkerBaseUrl('http://evil.example.com:4100'));
    assert.throws(() => workerMod.validateWorkerBaseUrl('http://169.254.169.254/latest/meta-data'));
    assert.throws(() => workerMod.validateWorkerBaseUrl('https://user:pass@crispy-4100.app.github.dev'));

    assert.equal(workerMod.isValidWorkerStage('VERIFY_OUTPUT'), true);
    assert.equal(workerMod.isValidWorkerStage('RUN_SHELL'), false);
    assert.equal(workerMod.findForbiddenStageKey({ nested: { command: 'rm -rf /' } }), 'command');
    assert.equal(workerMod.findForbiddenStageKey({ nested: { keyPassword: 'x' } }), 'keyPassword');
    assert.equal(workerMod.findForbiddenStageKey({ alignPageSizeKb: 16 }), null);

    await assert.rejects(
      () =>
        workerMod.runCodespaceWorkerStage(
          'https://crispy-4100.app.github.dev',
          'tok_valid',
          {
            stage: 'VERIFY_OUTPUT',
            projectId: 'proj_1',
            sourceApkSha256: 'a'.repeat(64),
            options: { shell: 'bash' },
          },
          { fetchImpl: async () => makeResponse({ ok: true }) },
        ),
      (err: unknown) => err instanceof workerMod.CodespaceWorkerError && err.code === 'INVALID_INPUT',
    );

    const okHealth = await workerMod.probeCodespaceWorkerHealth('https://crispy-4100.app.github.dev', {
      fetchImpl: async () =>
        makeResponse({
          ok: true,
          deployed: true,
          toolchainVersion: 'aapt 2.19',
          tools: ['java', 'aapt2', 'zipalign', 'apksigner'],
          operations: ['PROBE_TOOLCHAIN'],
          artifactTransferEnabled: true,
          signingProfilesConfigured: false,
        }),
    });
    assert.equal(okHealth.deployed, true);
    assert.deepEqual(okHealth.tools, ['java', 'aapt2', 'zipalign', 'apksigner']);

    const devcontainer = JSON.parse(readFileSync('.devcontainer/devcontainer.json', 'utf8')) as {
      postStartCommand?: string;
    };
    assert.equal(devcontainer.postStartCommand, 'bash scripts/start-codespace-worker.sh --auto');

    const launcher = readFileSync('scripts/start-codespace-worker.sh', 'utf8');
    assert.match(launcher, /--auto/);
    assert.match(launcher, /Skipping automatic worker start because REA_REBUILD_BEARER_TOKEN is not set/);
    assert.match(launcher, /\[CONFIGURED_FROM_SECRET\]/);
  });

  it('registers worker health and stage AI tools and validates missing args', async () => {
    const names = new Set(REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name));
    assert.ok(names.has('codespace_worker_health'));
    assert.ok(names.has('codespace_run_rebuild_stage'));
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /codespace_run_rebuild_stage/);

    const missingStage = await executeReaTool(createStubContext(), 'codespace_run_rebuild_stage', {});
    assert.equal(missingStage.ok, false);
    assert.match(missingStage.summary, /Missing rebuild stage/i);

    const missingHash = await executeReaTool(createStubContext(), 'codespace_run_rebuild_stage', {
      stage: 'VERIFY_OUTPUT',
    });
    assert.equal(missingHash.ok, false);
    assert.match(missingHash.summary, /sourceApkSha256/i);
  });

  it('reports runtime-aware rebuild and actual-preview capability states truthfully', async () => {
    const { inspectCapabilities } = await import('../core/capabilities.ts');

    const browserCaps = inspectCapabilities();
    assert.equal(browserCaps.find((c) => c.id === 'cap_rebuild_sign_pipeline')?.status, 'UNAVAILABLE');
    assert.equal(browserCaps.find((c) => c.id === 'cap_actual_preview')?.status, 'UNAVAILABLE');

    const androidOnly = inspectCapabilities({ isNativeAndroid: true, hostWorkerReady: false });
    assert.equal(androidOnly.find((c) => c.id === 'cap_actual_preview')?.status, 'READY');
    assert.equal(androidOnly.find((c) => c.id === 'cap_rebuild_sign_pipeline')?.status, 'UNAVAILABLE');

    const workerReady = inspectCapabilities({
      isNativeAndroid: true,
      hostWorkerReady: true,
      hostWorkerTools: ['java', 'aapt2', 'zipalign', 'apksigner'],
    });
    assert.equal(workerReady.find((c) => c.id === 'cap_actual_preview')?.status, 'READY');
    const rebuildCap = workerReady.find((c) => c.id === 'cap_rebuild_sign_pipeline');
    assert.equal(rebuildCap?.status, 'READY');
    assert.match(rebuildCap?.summary ?? '', /aapt2, zipalign, apksigner/);

    const serverSrc = readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /app\.get\('\/api\/github\/codespaces\/worker\/status'/);
  });
});
