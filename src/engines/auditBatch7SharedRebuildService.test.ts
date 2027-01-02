import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSharedApkRebuildService,
  isRebuildActionAllowedForAgent,
} from '../../server/multiAgent/sharedApkRebuildService.ts';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_SYSTEM_INSTRUCTION,
} from '../features/ai/reaAgentTools.ts';
import {
  AGENT_REGISTRY,
  REA_TOOL_CATALOG,
  isToolAllowedForAgent,
} from '../features/ai/multiAgent/agentRegistry.ts';
import { evaluateToolPolicy } from '../features/ai/multiAgent/toolPolicy.ts';

const SAMPLE_SRC_HASH = 'a'.repeat(64);
const SAMPLE_OUT_HASH = 'b'.repeat(64);
const SAMPLE_CERT_HASH = 'c'.repeat(64);

describe('Autonomous Rebuild Audit Remediation — Batch 7 (Shared Durable Rebuild Service for Chat AI & Team AI)', () => {
  it('deduplicates idempotent rebuilds across chat_ai and team_ai callers while isolating owners', async () => {
    const svc = createSharedApkRebuildService({ clock: () => 1_700_000_000_000 });

    const first = await svc.startApkRebuild(
      {
        projectId: 'proj-alpha',
        sourceApkSha256: SAMPLE_SRC_HASH,
        idempotencyKey: 'idem_shared_001',
        initiatedBy: 'chat_ai',
        mode: 'clean',
        targetFormat: 'single_apk',
        hasResourceEdits: true,
      },
      'tenant_alice',
    );
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.data.deduplicated, false);
    assert.equal(first.data.build.releaseDecision, 'NO-GO');
    assert.equal(first.data.build.preservesCoreAgentTopology, true);

    const second = await svc.startApkRebuild(
      {
        projectId: 'proj-alpha',
        sourceApkSha256: SAMPLE_SRC_HASH,
        idempotencyKey: 'idem_shared_001',
        initiatedBy: 'team_ai',
        mode: 'clean',
        targetFormat: 'single_apk',
        hasResourceEdits: true,
      },
      'tenant_alice',
    );
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.data.deduplicated, true);
    assert.equal(second.data.build.buildId, first.data.build.buildId);

    const bobBuild = await svc.startApkRebuild(
      {
        projectId: 'proj-alpha',
        sourceApkSha256: SAMPLE_SRC_HASH,
        idempotencyKey: 'idem_shared_001',
        initiatedBy: 'chat_ai',
      },
      'tenant_bob',
    );
    assert.equal(bobBuild.ok, true);
    if (!bobBuild.ok) return;
    assert.equal(bobBuild.data.deduplicated, false);
    assert.notEqual(bobBuild.data.build.buildId, first.data.build.buildId);
    assert.equal(svc.size(), 2);
  });

  it('persists records and idempotency keys atomically across restart', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-batch7-'));
    const stateFilePath = path.join(tmpDir, 'shared-rebuilds.json');
    try {
      const svc1 = createSharedApkRebuildService({ stateFilePath, clock: () => 1_700_000_001_000 });
      assert.equal(svc1.isDurable(), true);

      const started = await svc1.startApkRebuild(
        {
          projectId: 'proj-persist',
          sourceApkSha256: SAMPLE_SRC_HASH,
          idempotencyKey: 'idem_restart_1',
          initiatedBy: 'chat_ai',
        },
        'tenant_alice',
      );
      assert.equal(started.ok, true);
      if (!started.ok) return;

      svc1.recordApkRebuildProgress(started.data.build.buildId, 'tenant_alice', {
        status: 'RUNNING',
        checkpoint: {
          stage: 'DECODE_AND_STAGE',
          status: 'ok',
          outputSha256Hex: SAMPLE_OUT_HASH,
          detail: 'Decoded cleanly with token=ghp_1234567890abcdefghijklmnop12345',
        },
      });

      // Reload from disk in a fresh service instance
      const svc2 = createSharedApkRebuildService({ stateFilePath, clock: () => 1_700_000_002_000 });
      const fetched = svc2.getApkRebuildStatus(started.data.build.buildId, 'tenant_alice');
      assert.equal(fetched.ok, true);
      if (!fetched.ok) return;
      assert.equal(fetched.data.status, 'RUNNING');
      assert.equal(fetched.data.checkpoints.length, 2);
      assert.doesNotMatch(fetched.data.checkpoints[1].detail, /ghp_123456/);

      const replay = await svc2.startApkRebuild(
        {
          projectId: 'proj-persist',
          sourceApkSha256: SAMPLE_SRC_HASH,
          idempotencyKey: 'idem_restart_1',
          initiatedBy: 'team_ai',
        },
        'tenant_alice',
      );
      assert.equal(replay.ok, true);
      if (!replay.ok) return;
      assert.equal(replay.data.deduplicated, true);
      assert.equal(replay.data.build.buildId, started.data.build.buildId);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces cross-tenant 403 isolation, forbidden key rejection, retry caps, and verified READY artifacts', async () => {
    const svc = createSharedApkRebuildService({ maxRetriesDefault: 1 });

    const forbidden = await svc.startApkRebuild(
      {
        projectId: 'proj-sec',
        sourceApkSha256: SAMPLE_SRC_HASH,
        initiatedBy: 'chat_ai',
        // @ts-expect-error intentional secret payload test
        keystorePassword: 'should-be-rejected',
      },
      'tenant_alice',
    );
    assert.equal(forbidden.ok, false);
    if (!forbidden.ok) assert.equal(forbidden.code, 'FORBIDDEN_FIELD');

    const started = await svc.startApkRebuild(
      {
        projectId: 'proj-sec',
        sourceApkSha256: SAMPLE_SRC_HASH,
        initiatedBy: 'team_ai',
      },
      'tenant_alice',
    );
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const id = started.data.build.buildId;

    // Cross-tenant isolation on all operations
    const bobStatus = svc.getApkRebuildStatus(id, 'tenant_bob');
    assert.equal(bobStatus.ok, false);
    if (!bobStatus.ok) assert.equal(bobStatus.status, 403);
    assert.equal(svc.getApkRebuildReport(id, 'tenant_bob').ok, false);
    assert.equal((await svc.cancelApkRebuild(id, 'tenant_bob')).ok, false);
    assert.equal((await svc.retryApkRebuild(id, 'tenant_bob')).ok, false);
    assert.equal(svc.getApkRebuildDownloadRef(id, 'tenant_bob').ok, false);

    // Download unavailable while QUEUED
    const notReadyDl = svc.getApkRebuildDownloadRef(id, 'tenant_alice');
    assert.equal(notReadyDl.ok, false);
    if (!notReadyDl.ok) assert.equal(notReadyDl.code, 'ARTIFACT_NOT_READY');

    // Cannot mark READY without verified artifactId, sha256Hex, and signerCertSha256
    const badReady = svc.recordApkRebuildProgress(id, 'tenant_alice', { status: 'READY' });
    assert.equal(badReady.ok, false);
    if (!badReady.ok) assert.equal(badReady.code, 'MISSING_VERIFIED_ARTIFACT_EVIDENCE');

    // Retry cap enforcement -> DEAD_LETTER
    svc.recordApkRebuildProgress(id, 'tenant_alice', {
      status: 'FAILED',
      errorCode: 'AAPT2_ERROR',
      errorMessage: 'Failed with Bearer abcdefghijklmnopqrstuvwxyz1234',
    });
    const retry1 = await svc.retryApkRebuild(id, 'tenant_alice');
    assert.equal(retry1.ok, true);
    if (retry1.ok) assert.equal(retry1.data.retryCount, 1);

    svc.recordApkRebuildProgress(id, 'tenant_alice', { status: 'FAILED', errorCode: 'AAPT2_ERROR' });
    const retry2 = await svc.retryApkRebuild(id, 'tenant_alice');
    assert.equal(retry2.ok, false);
    if (!retry2.ok) assert.equal(retry2.code, 'MAX_RETRIES_EXCEEDED');
    const dead = svc.getApkRebuildStatus(id, 'tenant_alice');
    assert.equal(dead.ok, true);
    if (dead.ok) {
      assert.equal(dead.data.status, 'DEAD_LETTER');
      assert.equal(dead.data.releaseDecision, 'NO-GO');
    }

    // DEAD_LETTER must not jump directly to READY
    const deadReady = svc.recordApkRebuildProgress(id, 'tenant_alice', {
      status: 'READY',
      outputArtifact: {
        artifactId: 'art_should_not_attach',
        fileName: 'rebuilt-signed.apk',
        sha256Hex: SAMPLE_OUT_HASH,
        byteSize: 123_456,
        signerCertSha256: SAMPLE_CERT_HASH,
        schemesVerified: ['v2', 'v3'],
        zipAligned: true,
        aligned16Kb: true,
      },
    });
    assert.equal(deadReady.ok, false);
    if (!deadReady.ok) assert.equal(deadReady.code, 'INVALID_STATE_TRANSITION');
    const stillDead = svc.getApkRebuildStatus(id, 'tenant_alice');
    assert.equal(stillDead.ok, true);
    if (stillDead.ok) assert.equal(stillDead.data.outputArtifact, null);

    // Verified READY on an active RUNNING job succeeds and allows download reference
    const okJob = await svc.startApkRebuild(
      {
        projectId: 'proj-sec-ready',
        sourceApkSha256: SAMPLE_SRC_HASH,
        initiatedBy: 'team_ai',
      },
      'tenant_alice',
    );
    assert.equal(okJob.ok, true);
    if (!okJob.ok) return;
    const readyId = okJob.data.build.buildId;
    assert.equal(svc.recordApkRebuildProgress(readyId, 'tenant_alice', { status: 'RUNNING' }).ok, true);
    const okReady = svc.recordApkRebuildProgress(readyId, 'tenant_alice', {
      status: 'READY',
      outputArtifact: {
        artifactId: 'art_verified_001',
        fileName: 'rebuilt-signed.apk',
        sha256Hex: SAMPLE_OUT_HASH,
        byteSize: 123_456,
        signerCertSha256: SAMPLE_CERT_HASH,
        schemesVerified: ['v2', 'v3'],
        zipAligned: true,
        aligned16Kb: true,
      },
    });
    assert.equal(okReady.ok, true);
    const dl = svc.getApkRebuildDownloadRef(readyId, 'tenant_alice');
    assert.equal(dl.ok, true);
    if (dl.ok) assert.equal(dl.data.artifact.artifactId, 'art_verified_001');
  });

  it('enforces 5-agent separation of duties, tool policy gates, 64-tool parity, and server.ts routes', () => {
    assert.equal(isRebuildActionAllowedForAgent('developer', 'start'), true);
    assert.equal(isRebuildActionAllowedForAgent('developer', 'download'), true);
    assert.equal(isRebuildActionAllowedForAgent('lead', 'start'), false);
    assert.equal(isRebuildActionAllowedForAgent('lead', 'cancel'), true);
    assert.equal(isRebuildActionAllowedForAgent('reviewer', 'start'), false);
    assert.equal(isRebuildActionAllowedForAgent('reviewer', 'report'), true);
    assert.equal(isRebuildActionAllowedForAgent('testing', 'start'), false);
    assert.equal(isRebuildActionAllowedForAgent('testing', 'status'), true);
    assert.equal(isRebuildActionAllowedForAgent('research', 'start'), false);

    assert.equal(isToolAllowedForAgent('developer', 'start_apk_rebuild'), true);
    assert.equal(isToolAllowedForAgent('reviewer', 'start_apk_rebuild'), false);
    assert.equal(isToolAllowedForAgent('lead', 'start_apk_rebuild'), false);
    assert.equal(isToolAllowedForAgent('testing', 'start_apk_rebuild'), false);
    assert.equal(isToolAllowedForAgent('reviewer', 'get_apk_rebuild_status'), true);
    assert.equal(isToolAllowedForAgent('lead', 'get_apk_rebuild_status'), true);
    assert.equal(isToolAllowedForAgent('testing', 'get_apk_rebuild_status'), true);

    for (const level of [0, 1, 2] as const) {
      const denied = evaluateToolPolicy({
        agentId: 'developer',
        toolName: 'start_apk_rebuild',
        arguments: { projectId: 'proj-1' },
        autonomyLevel: level,
        taskReadOnly: false,
        runProjectId: 'proj-1',
      });
      assert.equal(denied.verdict, 'DENY', `start_apk_rebuild must deny at level ${level}`);
    }

    const level3 = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'start_apk_rebuild',
      arguments: { projectId: 'proj-1' },
      autonomyLevel: 3,
      taskReadOnly: false,
      runProjectId: 'proj-1',
    });
    assert.equal(level3.verdict, 'REQUIRE_APPROVAL');

    const level4 = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'start_apk_rebuild',
      arguments: { projectId: 'proj-1' },
      autonomyLevel: 4,
      taskReadOnly: false,
      runProjectId: 'proj-1',
    });
    assert.equal(level4.verdict, 'ALLOW');

    assert.equal(REA_AGENT_TOOL_DECLARATIONS.length, 65);
    assert.equal(REA_TOOL_CATALOG.length, 65);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /start_apk_rebuild/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /get_apk_rebuild_status/);
    assert.match(AGENT_REGISTRY.lead.systemInstruction, /start_apk_rebuild/);
    assert.match(AGENT_REGISTRY.developer.systemInstruction, /start_apk_rebuild/);

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    for (const route of [
      "app.post('/api/rebuild-jobs'",
      "app.get('/api/rebuild-jobs'",
      "app.get('/api/rebuild-jobs/:buildId'",
      "app.get('/api/rebuild-jobs/:buildId/report'",
      "app.post('/api/rebuild-jobs/:buildId/cancel'",
      "app.post('/api/rebuild-jobs/:buildId/retry'",
      "app.get('/api/rebuild-jobs/:buildId/download'",
    ]) {
      assert.ok(serverSrc.includes(route), `server.ts must mount ${route}`);
    }

    const executorSrc = fs.readFileSync('src/features/ai/reaToolExecutor.ts', 'utf8');
    assert.match(executorSrc, /get_apk_rebuild_status is strictly read-only/);
  });
});
