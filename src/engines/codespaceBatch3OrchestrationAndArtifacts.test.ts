import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { APP_BUILD_INFO } from '../core/security';
import { createHostArtifactStore } from '../../server/rebuild/artifactStore';
import { createHostRebuildServer } from '../../server/rebuild/hostServer';
import { evaluateTaskCompletionEvidence } from '../features/ai/multiAgent/completionEvidence';

const VALID_SHA = 'a'.repeat(64);
const TEST_BEARER = 'tok_batch3_test_secret_123456';

describe('Codespace Batch 3 — Team AI Orchestration & Worker Artifact Integrity', () => {
  it('enforces tenant namespace isolation in registerExistingWorkspaceFile while allowing root-relative paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rea-batch3-store-'));
    try {
      const store = createHostArtifactStore({ workspaceRoot: root });
      const apkBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);

      writeFileSync(join(root, 'src.apk'), apkBytes);
      mkdirSync(join(root, 'artifacts', 'owner_a'), { recursive: true });
      mkdirSync(join(root, 'artifacts', 'owner_b'), { recursive: true });
      mkdirSync(join(root, 'projects', 'owner_b'), { recursive: true });
      writeFileSync(join(root, 'artifacts', 'owner_a', 'out.apk'), apkBytes);
      writeFileSync(join(root, 'artifacts', 'owner_b', 'out.apk'), apkBytes);
      writeFileSync(join(root, 'projects', 'owner_b', 'out.apk'), apkBytes);

      const allowedRoot = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        relativePath: 'src.apk',
      });
      assert.equal(allowedRoot.ok, true);

      const allowedOwned = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        relativePath: 'artifacts/owner_a/out.apk',
      });
      assert.equal(allowedOwned.ok, true);

      const deniedArtifacts = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        relativePath: 'artifacts/owner_b/out.apk',
      });
      assert.equal(deniedArtifacts.ok, false);
      if (!deniedArtifacts.ok) {
        assert.equal(deniedArtifacts.status, 403);
        assert.equal(deniedArtifacts.code, 'FORBIDDEN');
      }

      const deniedProjects = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        relativePath: 'projects/owner_b/out.apk',
      });
      assert.equal(deniedProjects.ok, false);
      if (!deniedProjects.ok) {
        assert.equal(deniedProjects.status, 403);
        assert.equal(deniedProjects.code, 'FORBIDDEN');
      }

      // Cross-tenant missing file still returns 403 FORBIDDEN (no 404 existence oracle).
      const deniedMissing = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        relativePath: 'artifacts/owner_b/does-not-exist.apk',
      });
      assert.equal(deniedMissing.ok, false);
      if (!deniedMissing.ok) {
        assert.equal(deniedMissing.status, 403);
        assert.equal(deniedMissing.code, 'FORBIDDEN');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('surfaces registration failures and blocks cross-tenant projects/ output paths on POST /v1/rebuild/stage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rea-batch3-http-'));
    let stageCalls = 0;
    const host = createHostRebuildServer({
      bearerToken: TEST_BEARER,
      tokenOwnerId: 'owner_a',
      workspaceRoot: root,
      enableJobRunner: false,
      executeStage: async () => {
        stageCalls += 1;
        return {
          ok: true,
          data: {
            detail: 'signed ok',
            output: { stage: 'SIGN_APK' },
          },
        };
      },
    });

    await new Promise<void>((res) => host.server.listen(0, '127.0.0.1', () => res()));
    const { port } = host.server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Cross-tenant projects/ path rejected before executeStage runs.
      const forbiddenRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          stage: 'SIGN_APK',
          projectId: 'proj_1',
          sourceApkSha256: VALID_SHA,
          outputApkRelativePath: 'projects/owner_b/evil.apk',
          registerOutputArtifact: true,
        }),
      });
      assert.equal(forbiddenRes.status, 403);
      const forbiddenJson = (await forbiddenRes.json()) as { ok: boolean; code: string };
      assert.equal(forbiddenJson.ok, false);
      assert.equal(forbiddenJson.code, 'FORBIDDEN');
      assert.equal(stageCalls, 0);

      // 2. When executeStage succeeds but the declared output file is missing, return 404 ok:false.
      const missingRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          stage: 'SIGN_APK',
          projectId: 'proj_1',
          sourceApkSha256: VALID_SHA,
          outputApkRelativePath: 'artifacts/owner_a/missing-signed.apk',
          registerOutputArtifact: true,
        }),
      });
      assert.equal(missingRes.status, 404);
      const missingJson = (await missingRes.json()) as { ok: boolean; code: string };
      assert.equal(missingJson.ok, false);
      assert.equal(missingJson.code, 'ARTIFACT_FILE_MISSING');
      assert.equal(stageCalls, 1);

      // 3. When the output file exists, stage succeeds and returns registered artifactId & sha256Hex.
      mkdirSync(join(root, 'artifacts', 'owner_a'), { recursive: true });
      writeFileSync(
        join(root, 'artifacts', 'owner_a', 'signed.apk'),
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 9, 8, 7, 6]),
      );
      const okRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          stage: 'SIGN_APK',
          projectId: 'proj_1',
          sourceApkSha256: VALID_SHA,
          outputApkRelativePath: 'artifacts/owner_a/signed.apk',
          registerOutputArtifact: true,
        }),
      });
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as {
        ok: boolean;
        output?: { artifactId?: string; sha256Hex?: string; byteSize?: number };
      };
      assert.equal(okJson.ok, true);
      assert.match(okJson.output?.artifactId ?? '', /^art_/);
      assert.match(okJson.output?.sha256Hex ?? '', /^[a-f0-9]{64}$/);
      assert.equal(okJson.output?.byteSize, 8);
    } finally {
      await new Promise<void>((res) => host.server.close(() => res()));
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns executionMode: codespace from evaluateTaskCompletionEvidence for incomplete Codespace runs', () => {
    const res = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: [
        {
          toolName: 'codespace_worker_health',
          ok: true,
          summary: 'Worker ready',
          data: { health: { deployed: true } },
        },
        {
          toolName: 'codespace_upload_active_apk',
          ok: true,
          summary: 'Uploaded',
          data: { artifactId: 'art_src_1', sha256Hex: VALID_SHA },
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.equal(res.executionMode, 'codespace');
    assert.ok(res.missingTools.includes('codespace_run_rebuild_stage'));
    assert.ok(res.missingTools.includes('codespace_download_artifact'));
    assert.ok(res.missingStages.includes('DECODE_AND_STAGE'));
    assert.ok(res.missingStages.includes('SIGN_APK'));
  });

  it('nudges incomplete codespace compile tasks in orchestrator while skipping hard config/auth blockers', () => {
    const orchSrc = readFileSync(resolve('server/multiAgent/orchestrator.ts'), 'utf8');
    assert.match(orchSrc, /interimCheck\.executionMode === 'codespace'/);
    assert.match(orchSrc, /interimCheck\.missingTools\.length > 0 \|\| interimCheck\.missingStages\.length > 0/);
    assert.match(orchSrc, /hasHardCodespaceBlocker/);
    assert.match(orchSrc, /NOT_CONFIGURED\|AUTH_REQUIRED\|SIGNING_PROFILE_NOT_CONFIGURED\|FORBIDDEN_ORIGIN\|ORIGIN_NOT_ALLOWED/);
    assert.match(orchSrc, /registerOutputArtifact: true/);
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at >= 2.2.7 (284)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 284);
  });
});
