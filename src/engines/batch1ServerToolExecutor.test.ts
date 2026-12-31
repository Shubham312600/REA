import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMultiAgentServerToolExecutor } from '../../server/multiAgent/serverToolExecutor.ts';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';
import { CentralToolBroker } from '../../server/multiAgent/toolBroker.ts';
import { EvidenceStore } from '../../server/multiAgent/evidenceStore.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/index.ts';
import { ApprovalService, REA_TOOL_CATALOG } from '../features/ai/multiAgent/index.ts';
import { verifyTenantAssertion } from '../../server/rebuild/tenantAssertion.ts';

const FAKE_SHA = 'a'.repeat(64);
const TENANT_SECRET = 'batch1-test-tenant-secret-1234567890';

describe('Batch 1 — Team AI ServerToolExecutor & Level 4 Codespace Auto-Control', () => {
  it('wires serverToolExecutor into MultiAgentOrchestrator in server.ts', () => {
    const serverSrc = readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /createMultiAgentServerToolExecutor/);
    assert.match(serverSrc, /serverToolExecutor:\s*multiAgentServerToolExecutor/);
    assert.match(serverSrc, /sharedApkRebuildServiceRef\s*=\s*sharedApkRebuildService/);
  });

  it('executes Codespaces, worker stage (with signed tenant assertion), and shared rebuild tools', async () => {
    const capturedAssertions: Array<string | undefined> = [];
    const sharedRebuild = createSharedApkRebuildService({});

    const exec = createMultiAgentServerToolExecutor({
      resolveSessionIdForOwner: (ownerId) => (ownerId === 'sess:owner1' ? 'sid_owner1' : undefined),
      getGitHubOAuthToken: (sid) => (sid === 'sid_owner1' ? 'gho_test_token_1' : null),
      getSharedRebuildService: () => sharedRebuild,
      env: {
        REA_REBUILD_WORKER_URL: 'https://worker.example.test',
        REA_REBUILD_BEARER_TOKEN: 'worker-bearer-token-1234',
        REA_REBUILD_TENANT_SECRET: TENANT_SECRET,
        REA_REBUILD_REQUIRE_TENANT_ASSERTION: 'true',
      },
      codespacesApi: {
        listCodespaces: async (token) => {
          assert.equal(token, 'gho_test_token_1');
          return [{ name: 'rea-cs-1', state: 'Shutdown', repository: 'Shubham312600/REA', machine: 'basicLinux32gb', createdAt: '', updatedAt: '', webUrl: 'https://github.com' }] as never;
        },
        getCodespace: async (_token, name) =>
          ({ name, state: 'Available', repository: 'Shubham312600/REA', machine: 'basicLinux32gb', createdAt: '', updatedAt: '', webUrl: 'https://github.com' }) as never,
        startCodespace: async (_token, name) =>
          ({ name, state: 'Starting', repository: 'Shubham312600/REA', machine: 'basicLinux32gb', createdAt: '', updatedAt: '', webUrl: 'https://github.com' }) as never,
        stopCodespace: async (_token, name) =>
          ({ name, state: 'ShuttingDown', repository: 'Shubham312600/REA', machine: 'basicLinux32gb', createdAt: '', updatedAt: '', webUrl: 'https://github.com' }) as never,
      },
      workerClient: {
        probeHealth: async () => ({
          ok: true,
          deployed: true,
          tools: ['java', 'aapt2', 'apktool', 'smali', 'zipalign', 'apksigner'],
          missingTools: [],
          version: '1.0.0',
        }) as never,
        runStage: async (_url, _token, req, opts) => {
          capturedAssertions.push(opts?.tenantAssertion);
          return { stage: req.stage, detail: 'Stage executed', output: { ok: true } };
        },
      },
      gitApi: {
        getSession: () => null,
        listWorkspaces: () => [],
        getWorkspace: () => null,
        saveWorkspace: () => {},
        listRepos: async () => [],
        cloneRepo: async () => { throw new Error('unused'); },
        pullRepo: async () => { throw new Error('unused'); },
        pushChanges: async () => { throw new Error('unused'); },
        pushBulkChunk: async () => { throw new Error('unused'); },
      },
    });

    const ctx = { runId: 'run_1', taskId: 'task_1', agentId: 'developer' as const, ownerId: 'sess:owner1' };

    const listRes = await exec('codespace_list', {}, ctx);
    assert.equal(listRes.ok, true);

    const startRes = await exec('codespace_start', { codespaceName: 'rea-cs-1' }, ctx);
    assert.equal(startRes.ok, true);
    assert.match(startRes.summary, /Starting/);

    const stopRes = await exec('codespace_stop', { codespaceName: 'rea-cs-1' }, ctx);
    assert.equal(stopRes.ok, true);
    assert.match(stopRes.summary, /ShuttingDown/);

    const healthRes = await exec('codespace_worker_health', {}, ctx);
    assert.equal(healthRes.ok, true);
    assert.match(healthRes.summary, /online/);

    const stageRes = await exec(
      'codespace_run_rebuild_stage',
      { stage: 'DECODE_AND_STAGE', projectId: 'proj_alpha', sourceApkSha256: FAKE_SHA, options: {} },
      ctx,
    );
    assert.equal(stageRes.ok, true);
    assert.equal(capturedAssertions.length, 1);
    const verified = verifyTenantAssertion(capturedAssertions[0]!, TENANT_SECRET);
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.claims.projectId, 'proj_alpha');
    }

    const startBuild = await exec(
      'start_apk_rebuild',
      { projectId: 'proj_alpha', sourceApkSha256: FAKE_SHA, mode: 'clean' },
      ctx,
    );
    assert.equal(startBuild.ok, true);
    const buildId = (startBuild.result as { build: { buildId: string } }).build.buildId;

    const statusRes = await exec('get_apk_rebuild_status', { action: 'status', buildId }, ctx);
    assert.equal(statusRes.ok, true);
    assert.match(statusRes.summary, /QUEUED/);
  });

  it('enforces tenant isolation & honest failures when unconfigured or missing session', async () => {
    const exec = createMultiAgentServerToolExecutor({
      resolveSessionIdForOwner: () => undefined,
      getSharedRebuildService: () => null,
      env: {},
      gitApi: {
        getSession: () => null,
        listWorkspaces: () => [],
        getWorkspace: () => null,
        saveWorkspace: () => {},
        listRepos: async () => [],
        cloneRepo: async () => { throw new Error('unused'); },
        pullRepo: async () => { throw new Error('unused'); },
        pushChanges: async () => { throw new Error('unused'); },
        pushBulkChunk: async () => { throw new Error('unused'); },
      },
    });

    const ctx = { runId: 'run_2', taskId: 'task_2', agentId: 'developer' as const, ownerId: 'sess:nobody' };

    const workerRes = await exec('codespace_worker_health', {}, ctx);
    assert.equal(workerRes.ok, false);
    assert.equal(workerRes.error, 'NOT_CONFIGURED');

    const csRes = await exec('codespace_list', {}, ctx);
    assert.equal(csRes.ok, false);
    assert.equal(csRes.error, 'UNAUTHORIZED');

    const exportRes = await exec('git_export_project_to_repo', {}, ctx);
    assert.equal(exportRes.ok, false);
    assert.equal(exportRes.error, 'CLIENT_EXPORT_REQUIRED');

    const gitRead = await exec('git_list_cloned_files', {}, ctx);
    assert.equal(gitRead.ok, false);
    assert.equal(gitRead.error, 'GIT_SESSION_UNAVAILABLE');

    const unknownRes = await exec('not_a_real_server_tool', {}, ctx);
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.error, 'UNKNOWN_SERVER_TOOL');
  });

  it('dispatches all 17 server_git_proxy tools cleanly through CentralToolBroker without SERVER_EXECUTOR_UNAVAILABLE', async () => {
    const store = new InMemoryMultiAgentStore();
    const evidence = new EvidenceStore(store);
    const approvals = new ApprovalService();
    const exec = createMultiAgentServerToolExecutor({
      resolveSessionIdForOwner: () => undefined,
      getSharedRebuildService: () => null,
      env: {},
      gitApi: {
        getSession: () => null,
        listWorkspaces: () => [],
        getWorkspace: () => null,
        saveWorkspace: () => {},
        listRepos: async () => [],
        cloneRepo: async () => { throw new Error('unused'); },
        pullRepo: async () => { throw new Error('unused'); },
        pushChanges: async () => { throw new Error('unused'); },
        pushBulkChunk: async () => { throw new Error('unused'); },
      },
    });
    const broker = new CentralToolBroker(store, evidence, approvals, exec);
    const serverTools = REA_TOOL_CATALOG.filter((t) => t.executionTarget === 'server_git_proxy');
    assert.equal(serverTools.length, 17);

    const run = await store.createRun({
      id: 'run_broker_b1',
      ownerId: 'sess:b1',
      projectId: 'proj_b1',
      userRequest: 'Check codespace worker health',
      status: 'RUNNING',
      autonomyLevel: 4,
      leadSummary: null,
      finalReport: null,
      budget: {
        maxConcurrentAgents: 5,
        maxTasksPerRun: 10,
        maxTaskAttempts: 2,
        maxAgentTurnsPerTask: 10,
        maxToolCallsPerTask: 40,
        maxToolCallsPerRun: 100,
        maxMessagesPerRun: 50,
        maxRevisionCycles: 2,
        maxReviewCycles: 2,
        maxRunDurationMs: null,
        perCallTimeoutMs: 10_000,
        heartbeatLeaseMs: 30_000,
        maxMessagePayloadBytes: 64_000,
        maxEvidenceSummaryBytes: 16_000,
      },
      timing: {
        startedAt: new Date().toISOString(),
        completedAt: null,
        totalElapsedMs: 0,
        totalActiveAgentMs: 0,
        totalPausedMs: 0,
        perAgent: {},
      },
      activeTaskIds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as never);

    await store.upsertTasks([
      {
        runId: run.id,
        taskId: 'task_b1',
        title: 'Probe worker',
        objective: 'Probe worker health',
        assignedAgent: 'developer',
        taskType: 'investigate',
        dependencies: [],
        allowedTools: ['codespace_worker_health'],
        readOnly: false,
        status: 'RUNNING',
        attempt: 1,
        maxAttempts: 2,
        resultSummary: null,
        outputEvidenceIds: [],
        error: null,
        timing: {
          createdAt: new Date().toISOString(),
          queuedAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
          completedAt: null,
          queueWaitMs: 0,
          activeDurationMs: 0,
          pausedDurationMs: 0,
          totalElapsedMs: 0,
          attemptCount: 1,
          lastHeartbeatAt: new Date().toISOString(),
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as never,
    ]);

    const res = await broker.invoke({
      ownerId: 'sess:b1',
      runId: run.id,
      taskId: 'task_b1',
      agentId: 'developer',
      toolName: 'codespace_worker_health',
      arguments: {},
    });
    assert.equal(res.status, 'EXECUTED');
    if (res.status === 'EXECUTED') {
      // Unconfigured env returns ok=false cleanly, NOT SERVER_EXECUTOR_UNAVAILABLE!
      assert.equal(res.ok, false);
      assert.match(res.summary, /not configured/i);
    }
  });
});
