import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { validateLockfileParity } from '../../scripts/verify-release-policy.mjs';
import { APP_BUILD_INFO } from '../core/security.ts';

function withTempRepo(
  files: Record<string, unknown>,
  run: (dir: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'rea-b8-lockfile-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), JSON.stringify(content, null, 2), 'utf8');
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Batch 8 — Dependency & Lockfile Hygiene', () => {
  it('passes when package.json and package-lock.json match (lockfileVersion >= 2)', () => {
    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.12' },
        'package-lock.json': {
          name: 'apk-inspector-studio',
          version: '2.2.12',
          lockfileVersion: 3,
          packages: {
            '': { name: 'apk-inspector-studio', version: '2.2.12' },
          },
        },
      },
      (dir) => {
        const res = validateLockfileParity(dir, { requireLockfile: true });
        assert.deepEqual(res, {
          checked: true,
          lockfileVersion: 3,
          version: '2.2.12',
          name: 'apk-inspector-studio',
          versionDrift: false,
          warnings: [],
        });
      },
    );
  });

  it('warns on root version drift by default and rejects it when strictVersion=true', () => {
    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.15' },
        'package-lock.json': {
          name: 'apk-inspector-studio',
          version: '2.2.4',
          lockfileVersion: 3,
          packages: {
            '': { name: 'apk-inspector-studio', version: '2.2.4' },
          },
        },
      },
      (dir) => {
        const warnRes = validateLockfileParity(dir, { requireLockfile: true });
        assert.equal(warnRes.checked, true);
        assert.equal(warnRes.versionDrift, true);
        assert.ok(warnRes.warnings.length >= 1);
        assert.throws(
          () => validateLockfileParity(dir, { requireLockfile: true, strictVersion: true }),
          /root version has "2\.2\.4"/,
        );
      },
    );
  });

  it('rejects packages[""].version mismatch (strict) and name mismatch (always)', () => {
    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.15' },
        'package-lock.json': {
          name: 'apk-inspector-studio',
          version: '2.2.15',
          lockfileVersion: 3,
          packages: {
            '': { name: 'apk-inspector-studio', version: '2.2.11' },
          },
        },
      },
      (dir) => {
        const warnRes = validateLockfileParity(dir, { requireLockfile: true });
        assert.equal(warnRes.versionDrift, true);
        assert.throws(
          () => validateLockfileParity(dir, { requireLockfile: true, strictVersion: true }),
          /packages\[""\]\.version mismatch/,
        );
      },
    );

    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.12' },
        'package-lock.json': {
          name: 'wrong-package',
          version: '2.2.12',
          lockfileVersion: 3,
          packages: {
            '': { name: 'apk-inspector-studio', version: '2.2.12' },
          },
        },
      },
      (dir) => {
        assert.throws(
          () => validateLockfileParity(dir, { requireLockfile: true }),
          /Lockfile name mismatch/,
        );
      },
    );

    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.12' },
        'package-lock.json': {
          name: 'apk-inspector-studio',
          version: '2.2.12',
          lockfileVersion: 3,
          packages: {
            '': { name: 'wrong-root-entry', version: '2.2.12' },
          },
        },
      },
      (dir) => {
        assert.throws(
          () => validateLockfileParity(dir, { requireLockfile: true }),
          /packages\[""\]\.name mismatch/,
        );
      },
    );
  });

  it('rejects lockfileVersion < 2 and handles absent lockfile according to requireLockfile', () => {
    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.12' },
        'package-lock.json': {
          name: 'apk-inspector-studio',
          version: '2.2.12',
          lockfileVersion: 1,
        },
      },
      (dir) => {
        assert.throws(
          () => validateLockfileParity(dir, { requireLockfile: true }),
          /lockfileVersion \(1\)/,
        );
      },
    );

    withTempRepo(
      {
        'package.json': { name: 'apk-inspector-studio', version: '2.2.12' },
      },
      (dir) => {
        const optional = validateLockfileParity(dir, { requireLockfile: false });
        assert.deepEqual(optional, { checked: false, reason: 'LOCKFILE_ABSENT' });

        assert.throws(
          () => validateLockfileParity(dir, { requireLockfile: true }),
          /Missing package-lock\.json/,
        );
      },
    );
  });

  it('enforces strict CI lockfile parity, server typecheck, Node 24 alignment, and npm ci', () => {
    const ciYml = readFileSync(resolve('.github/workflows/ci.yml'), 'utf8');
    assert.match(ciYml, /verify-release-policy\.mjs --scan-secrets --require-lockfile/);
    assert.match(ciYml, /npm run typecheck:server/);
    assert.match(ciYml, /run:\s*npm ci\b/);

    for (const wf of [
      '.github/workflows/ci.yml',
      '.github/workflows/android-apk.yml',
      '.github/workflows/android-candidate.yml',
      '.github/workflows/aapt2-ndk-build.yml',
    ]) {
      const text = readFileSync(resolve(wf), 'utf8');
      assert.match(text, /node-version:\s*'24'/, `${wf} must standardize on Node 24`);
      assert.doesNotMatch(text, /^\s*run:\s*npm install\b/m, `${wf} must not run unpinned npm install`);
    }

    const renderYaml = readFileSync(resolve('render.yaml'), 'utf8');
    assert.match(renderYaml, /npm ci --include=dev && npm run build/);
    const dockerfile = readFileSync(resolve('server/rebuild/Dockerfile'), 'utf8');
    assert.match(dockerfile, /npm ci --omit=dev/);
  });

  it('declares Node/npm engines and keeps package.json synchronized with APP_BUILD_INFO (>= 2.2.12 / 289)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      version: string;
      engines?: { node?: string; npm?: string };
      scripts?: Record<string, string>;
    };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 289);
    assert.equal(pkg.engines?.node, '>=22.0.0');
    assert.equal(pkg.engines?.npm, '>=10.0.0');
    assert.match(pkg.scripts?.['verify:policy'] ?? '', /verify-release-policy\.mjs/);
  });
});
