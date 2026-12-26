import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createAdbEmulatorAdapter,
  detectInstalledPackageDiff,
} from '../../server/emulator/adbAdapter';

describe('Batch 8 — Docker Runtime Startup Fix & Package Auto-Detection', () => {
  it('detects newly installed valid Android packages via pm list packages diff', () => {
    const before = 'package:com.android.chrome\npackage:com.example.old\n';
    const after =
      'package:com.android.chrome\npackage:com.example.old\npackage:com.example.newapp\npackage:invalid pkg!\n';
    assert.equal(detectInstalledPackageDiff(before, after), 'com.example.newapp');
    assert.equal(detectInstalledPackageDiff(before, before), null);
    assert.equal(detectInstalledPackageDiff('', 'package:bad;rm -rf /'), null);
  });

  it('auto-detects newly installed package name inside installApk()', async () => {
    let pmCalls = 0;
    const adapter = createAdbEmulatorAdapter({
      adbHost: 'redroid:5555',
      runner: async (args) => {
        if (args.includes('pm')) {
          pmCalls += 1;
          const output =
            pmCalls === 1
              ? 'package:com.example.existing\n'
              : 'package:com.example.existing\npackage:com.example.uploaded\n';
          return { ok: true, stdout: Buffer.from(output), stderr: '' };
        }
        return { ok: true, stdout: Buffer.from('Success'), stderr: '' };
      },
    });
    const res = await adapter.installApk('emu_pkg', {
      fileName: 'uploaded.apk',
      apkBytes: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      sha256Hex: 'c'.repeat(64),
    });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.data.packageName, 'com.example.uploaded');
    assert.equal(pmCalls, 2);
  });

  it('uses tsx entrypoint with writable HOME/ANDROID_USER_HOME under /tmp in Dockerfile', () => {
    const dockerfile = readFileSync('server/emulator/Dockerfile', 'utf8');
    assert.match(dockerfile, /android-tools/);
    assert.match(dockerfile, /npm install -g tsx@4/);
    assert.match(dockerfile, /ENV HOME=\/tmp/);
    assert.match(dockerfile, /ENV ANDROID_USER_HOME=\/tmp\/\.android/);
    assert.match(dockerfile, /USER node/);
    assert.match(dockerfile, /CMD \["tsx", "server\/emulator\/gatewayServer\.ts"\]/);
    assert.equal(/--experimental-strip-types/.test(dockerfile), false);
  });

  it('sets writable HOME and ANDROID_USER_HOME in docker-compose.yml under read_only rootfs', () => {
    const compose = readFileSync('server/emulator/docker-compose.yml', 'utf8');
    assert.match(compose, /read_only:\s*true/);
    assert.match(compose, /HOME:\s*"\/tmp"/);
    assert.match(compose, /ANDROID_USER_HOME:\s*"\/tmp\/\.android"/);
  });
});
