import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('Batch 8 — Docker Host Rebuild Worker Recipe & Runtime Smoke', () => {
  it('hardens server/rebuild/Dockerfile with pinned tsx, writable rootless workspace, and HEALTHCHECK', () => {
    const dockerfile = readFileSync('server/rebuild/Dockerfile', 'utf8');
    assert.match(dockerfile, /ARG TSX_VERSION=4\.23\.16/);
    assert.match(dockerfile, /ENV REA_REBUILD_WORKSPACE_ROOT=\/home\/rea\/workspace/);
    assert.match(dockerfile, /chmod 0700 "\$\{REA_REBUILD_WORKSPACE_ROOT\}"/);
    assert.match(dockerfile, /USER rea/);
    assert.match(dockerfile, /HEALTHCHECK[\s\S]*\/health/);
    assert.match(dockerfile, /CMD \["tsx", "server\/rebuild\/hostServer\.ts"\]/);
    assert.doesNotMatch(dockerfile, /--experimental-strip-types/);
    assert.doesNotMatch(dockerfile, /REA_REBUILD_BEARER_TOKEN=/);
    assert.match(dockerfile, /FROM eclipse-temurin:21-jdk-jammy AS base/);
    assert.match(dockerfile, /dl\.google\.com\/dl\/android\/maven2\/com\/android\/tools\/smali\/smali-baksmali\/\$\{SMALI_VERSION\}\/smali-baksmali-\$\{SMALI_VERSION\}\.jar/);
    assert.match(dockerfile, /dl\.google\.com\/dl\/android\/maven2\/com\/android\/tools\/smali\/smali\/\$\{SMALI_VERSION\}\/smali-\$\{SMALI_VERSION\}\.jar/);
    assert.doesNotMatch(dockerfile, /bitbucket\.org\/JesusFreke\/smali/);
    assert.doesNotMatch(dockerfile, /github\.com\/JesusFreke\/smali\/releases/);
    assert.match(dockerfile, /ARG ANDROID_CMDLINE_TOOLS_SHA256=[a-f0-9]{64}/);
    assert.match(dockerfile, /ARG APKTOOL_SHA256=[a-f0-9]{64}/);
    assert.match(dockerfile, /ARG SMALI_SHA256="[a-f0-9]{64}"/);
    assert.match(dockerfile, /ARG BAKSMALI_SHA256="[a-f0-9]{64}"/);
    assert.match(dockerfile, /ARG REQUIRE_SMALI_CHECKSUMS=true/);
    assert.match(dockerfile, /sha256sum -c -/);
    assert.match(dockerfile, /\/opt\/rea-toolchain-digests\.json/);
    assert.doesNotMatch(dockerfile, /storePassword|keyPassword|PRIVATE KEY/i);
  });

  it('hardens server/rebuild/docker-compose.yml for loopback-bound rootless runtime deployment', () => {
    const compose = readFileSync('server/rebuild/docker-compose.yml', 'utf8');
    assert.match(compose, /127\.0\.0\.1:4100:4100/);
    assert.match(compose, /read_only:\s*true/);
    assert.match(compose, /no-new-privileges:true/);
    assert.match(compose, /cap_drop:\s*\n\s*-\s*ALL/);
    assert.match(compose, /REA_REBUILD_BEARER_TOKEN:\s*"\$\{REA_REBUILD_BEARER_TOKEN:\?/);
    assert.match(compose, /REA_REBUILD_WORKSPACE_ROOT:\s*"\/home\/rea\/workspace"/);
    assert.match(compose, /REA_REBUILD_DURABLE_QUEUE:\s*"true"/);
    assert.match(compose, /REA_REBUILD_MAX_WORKSPACE_BYTES:/);
    assert.match(compose, /REA_REBUILD_MAX_JOB_DISK_BYTES:/);
    assert.match(compose, /mem_limit:\s*"\$\{REA_REBUILD_MEM_LIMIT:-3072m\}"/);
    assert.match(compose, /memswap_limit:\s*"\$\{REA_REBUILD_MEMSWAP_LIMIT:-3072m\}"/);
    assert.match(compose, /pids_limit:/);
  });

  it('configures GitHub Codespaces devcontainer and secret-free launcher for 200 MB APKs', () => {
    const devcontainer = JSON.parse(readFileSync('.devcontainer/devcontainer.json', 'utf8')) as {
      image?: string;
      hostRequirements?: { cpus?: number; memory?: string; storage?: string };
      forwardPorts?: number[];
    };
    assert.equal(devcontainer.image, 'mcr.microsoft.com/devcontainers/universal:2');
    assert.equal(devcontainer.hostRequirements?.memory, '4gb');
    assert.ok(devcontainer.forwardPorts?.includes(4100));

    const launcher = readFileSync('scripts/start-codespace-worker.sh', 'utf8');
    assert.match(launcher, /openssl rand -hex 32/);
    assert.match(launcher, /docker compose -f server\/rebuild\/docker-compose\.yml up -d --build/);
    assert.doesNotMatch(launcher, /REA_REBUILD_MEM_LIMIT/);
    assert.match(launcher, /\/health/);
    assert.doesNotMatch(launcher, /storePassword|keyPassword|PRIVATE KEY/i);
  });

  it('boots server/rebuild/hostServer.ts directly via tsx, serves /health, and fails closed on unauthenticated stage calls', async () => {
    const tempWorkspace = mkdtempSync(path.join(os.tmpdir(), 'rea-batch8-docker-smoke-'));
    const port = 41900 + Math.floor(Math.random() * 500);
    const child = spawn(
      path.resolve('node_modules/.bin/tsx'),
      ['server/rebuild/hostServer.ts'],
      {
        env: {
          ...process.env,
          REA_REBUILD_HOST: '127.0.0.1',
          REA_REBUILD_PORT: String(port),
          REA_REBUILD_BEARER_TOKEN: 'smoke_test_ephemeral_token_123456',
          REA_REBUILD_WORKSPACE_ROOT: tempWorkspace,
          REA_REBUILD_ALLOWED_ORIGIN: 'https://example.invalid',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('hostServer startup timed out')), 8_000);
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
          stdout += String(chunk);
          if (stdout.includes('REA Isolated Host Rebuild Server listening')) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`hostServer exited early (code=${code}): ${stderr}`));
        });
      });

      const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(healthRes.status, 200);
      const healthBody = (await healthRes.json()) as { ok: boolean; authRequired?: boolean; deployed?: boolean };
      assert.equal(healthBody.ok, true);
      assert.equal(typeof healthBody.deployed, 'boolean');

      const unauthRes = await fetch(`http://127.0.0.1:${port}/v1/rebuild/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(unauthRes.status, 401);
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 2_000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
      rmSync(tempWorkspace, { recursive: true, force: true });
    }
  });
});
