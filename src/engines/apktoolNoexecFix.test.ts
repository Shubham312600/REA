import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CodespaceWorkerError } from '../../server/codespaceWorkerClient.ts';
import {
  createHostStageExecutor,
  resolveAbsoluteExecutablePath,
} from '../../server/rebuild/stageExecutor.ts';
import type { HostToolchainProbe } from '../../server/rebuild/toolchainRunner.ts';

function makeProbeWithBareAapt2(): HostToolchainProbe {
  return {
    deployed: true,
    availableToolNames: ['java', 'aapt2', 'apktool', 'zipalign', 'apksigner'],
    tools: [
      { name: 'java', binary: 'java', available: true, version: 'openjdk 21' },
      { name: 'aapt2', binary: 'aapt2', available: true, version: '2.19' },
      { name: 'apktool', binary: '/usr/local/bin/apktool', available: true, version: '2.10.0' },
      { name: 'zipalign', binary: 'zipalign', available: true, version: '35.0.0' },
      { name: 'apksigner', binary: 'apksigner', available: true, version: '0.9' },
    ],
    toolchain: {
      profileId: 'linux-android-build-tools',
      aapt2Version: '2.19',
      baksmaliVersion: null,
      zipalignVersion: '35.0.0',
      apksignerVersion: '0.9',
      jdkVersion: 'openjdk 21',
      deployed: true,
    },
  };
}

describe('apktool noexec / --aapt resolution and error tail preservation', () => {
  it('resolves bare aapt2 from PATH and passes absolute path via --aapt to apktool b', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-apktool-aapt-'));
    try {
      const fakeBin = path.join(tmp, 'sdk-bin');
      fs.mkdirSync(fakeBin, { recursive: true });
      const fakeAapt2 = path.join(fakeBin, 'aapt2');
      fs.writeFileSync(fakeAapt2, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      const resolved = resolveAbsoluteExecutablePath('aapt2', { PATH: fakeBin });
      assert.equal(resolved, path.resolve(fakeAapt2));

      const capturedArgs: string[] = [];
      const executor = createHostStageExecutor({
        workspaceRoot: tmp,
        probeToolchain: async () => makeProbeWithBareAapt2(),
        env: { PATH: fakeBin },
        execTool: async (_bin, args) => {
          capturedArgs.push(...args);
          return { stdout: 'ok', stderr: '' };
        },
      });

      const res = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-aapt',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging_proj',
          outputApkRelativePath: 'out/unsigned.apk',
        },
      });

      assert.equal(res.ok, true);
      const aaptIdx = capturedArgs.indexOf('--aapt');
      assert.ok(aaptIdx >= 0, 'expected --aapt flag to be passed to apktool b');
      assert.equal(capturedArgs[aaptIdx + 1], path.resolve(fakeAapt2));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolves aapt2 from ANDROID_HOME/build-tools when missing from PATH', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-aapt2-sdk-'));
    try {
      const v34 = path.join(tmp, 'build-tools', '34.0.0');
      const v35 = path.join(tmp, 'build-tools', '35.0.0');
      fs.mkdirSync(v34, { recursive: true });
      fs.mkdirSync(v35, { recursive: true });
      fs.writeFileSync(path.join(v34, 'aapt2'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const latestAapt2 = path.join(v35, 'aapt2');
      fs.writeFileSync(latestAapt2, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      assert.equal(
        resolveAbsoluteExecutablePath('aapt2', { PATH: '', ANDROID_HOME: tmp }),
        path.resolve(latestAapt2),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves apktool stderr root cause and adds noexec rebuild hint', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-apktool-err-'));
    try {
      const executor = createHostStageExecutor({
        workspaceRoot: tmp,
        probeToolchain: async () => makeProbeWithBareAapt2(),
        execTool: async () => {
          const err = new Error(
            'Command failed: apktool b -q --frame-path /home/rea/workspace/.apktool-framework /home/rea/workspace/staging_proj -o /home/rea/workspace/out/unsigned.apk',
          ) as Error & { stderr?: string };
          err.stderr =
            'brut.androlib.exceptions.AndrolibException: brut.common.BrutException: could not exec: [/tmp/brut_util_Jar_89010502597377968232227531975447237697.tmp, compile, --dir, /home/rea/workspace/staging_proj/res, --legacy, -o, /home/rea/workspace/staging_proj/build/resources.zip] Caused by: java.io.IOException: error=13, Permission denied';
          throw err;
        },
      });

      const res = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-err',
        sourceApkSha256: 'b'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging_proj',
          outputApkRelativePath: 'out/unsigned.apk',
        },
      });

      assert.equal(res.ok, false);
      if (res.ok) return;
      assert.equal(res.code, 'STAGE_EXECUTION_FAILED');
      assert.match(res.message, /Permission denied/);
      assert.match(res.message, /docker compose up -d --build/);

      const wrapped = new CodespaceWorkerError('WORKER_ERROR', 500, res.message);
      assert.ok(wrapped.message.includes('Permission denied'));
      assert.ok(wrapped.message.includes('--aapt'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps /usr/local/bin/apktool wrapper in Dockerfile valid POSIX sh with --aapt injection', () => {
    const dockerfile = fs.readFileSync('server/rebuild/Dockerfile', 'utf8');
    const match = /printf '%s\\n' \\\n([\s\S]*?)> \/usr\/local\/bin\/apktool/.exec(dockerfile);
    assert.ok(match, 'expected printf %s\\n block generating /usr/local/bin/apktool');

    const lines = match[1]
      .split('\n')
      .map((line) => line.trim().replace(/\\$/, '').trim())
      .filter((line) => line.startsWith("'") && line.endsWith("'"))
      .map((line) => line.slice(1, -1));

    const script = `${lines.join('\n')}\n`;
    assert.match(script, /--aapt/);
    assert.match(script, /command -v aapt2/);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-apktool-sh-'));
    try {
      const wrapperPath = path.join(tmp, 'apktool');
      fs.writeFileSync(wrapperPath, script, { mode: 0o755 });
      execFileSync('sh', ['-n', wrapperPath]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
