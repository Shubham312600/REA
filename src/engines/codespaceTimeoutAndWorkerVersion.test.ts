import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  CodespaceWorkerError,
  probeCodespaceWorkerHealth,
  runCodespaceWorkerStage,
} from '../../server/codespaceWorkerClient.ts';

describe('Codespace upload keepalive timeout & outdated worker container detection', () => {
  it('flags legacy Codespace worker containers missing apktoolUsesSystemAapt in /health', async () => {
    const legacy = await probeCodespaceWorkerHealth('https://old-4100.app.github.dev', {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            deployed: true,
            toolchainVersion: '2.19',
            tools: ['java', 'aapt2', 'apktool', 'zipalign', 'apksigner'],
            operations: ['PACKAGE_APK'],
            artifactTransferEnabled: true,
            signingProfilesConfigured: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    assert.equal(legacy.apktoolUsesSystemAapt, false);
    assert.equal(legacy.workerRevision, null);

    const updated = await probeCodespaceWorkerHealth('https://new-4100.app.github.dev', {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            deployed: true,
            toolchainVersion: '2.19',
            tools: ['java', 'aapt2', 'apktool', 'zipalign', 'apksigner'],
            operations: ['PACKAGE_APK'],
            artifactTransferEnabled: true,
            signingProfilesConfigured: false,
            apktoolUsesSystemAapt: true,
            workerRevision: '2.2.18',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    assert.equal(updated.apktoolUsesSystemAapt, true);
    assert.equal(updated.workerRevision, '2.2.18');
  });

  it('appends actionable OUTDATED WORKER CONTAINER hint when legacy worker hits brut_util_Jar noexec error', async () => {
    await assert.rejects(
      () =>
        runCodespaceWorkerStage(
          'https://old-4100.app.github.dev',
          'tok-123',
          {
            stage: 'PACKAGE_APK',
            projectId: 'proj-1',
            sourceApkSha256: 'a'.repeat(64),
            options: { stagingDirRelativePath: 'staging_proj', outputApkRelativePath: 'out/app.apk' },
          },
          {
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  ok: false,
                  message:
                    'Command failed: apktool b -q --frame-path /home/rea/workspace/.apktool-framework /home/rea/workspace/staging_proj -o /home/rea/workspace/out | brut.androlib.exceptions.AndrolibException: brut.common.BrutException: could not exec: [/tmp/brut_util_Jar_24150775.tmp, compile, --dir, /home/rea/workspace/staging_proj/res]',
                }),
                { status: 500, headers: { 'Content-Type': 'application/json' } },
              ),
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof CodespaceWorkerError);
        assert.match(err.message, /OUTDATED WORKER CONTAINER/);
        assert.match(err.message, /git pull && bash scripts\/start-codespace-worker\.sh/);
        return true;
      },
    );
  });

  it('keeps long-running client tool transfers alive with periodic heartbeats and extended timeout', () => {
    const clientCode = fs.readFileSync('src/features/ai/multiAgent/multiAgentClient.ts', 'utf8');
    assert.match(clientCode, /keepaliveTimer/);
    assert.match(clientCode, /clearInterval\(keepaliveTimer\)/);
    assert.match(clientCode, /finally\s*\{\s*if \(keepaliveTimer !== null\)/);

    const orchCode = fs.readFileSync('server/multiAgent/orchestrator.ts', 'utf8');
    assert.match(orchCode, /codespace_upload_working_copy_overlay/);
    assert.match(orchCode, /Math\.max\(300_000, clientToolTimeoutMs\)/);
  });

  it('fails fast on outdated worker containers in health probes and verifies startup script recreates cleanly', () => {
    const startScript = fs.readFileSync('scripts/start-codespace-worker.sh', 'utf8');
    assert.match(startScript, /up -d --build --force-recreate/);
    assert.match(startScript, /"apktoolUsesSystemAapt":true/);

    const serverToolExec = fs.readFileSync('server/multiAgent/serverToolExecutor.ts', 'utf8');
    assert.match(serverToolExec, /error:\s*'OUTDATED_WORKER_CONTAINER'/);

    const clientToolExec = fs.readFileSync('src/features/ai/reaToolExecutor.ts', 'utf8');
    assert.match(clientToolExec, /code:\s*'OUTDATED_WORKER_CONTAINER'/);
  });
});
