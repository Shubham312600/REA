import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_BUILD_INFO } from '../core/security';
import {
  DEFAULT_ANDROID_BACKEND_URL,
  checkReaAiHealth,
  getEffectiveAiBackendUrlInfo,
} from '../features/ai/reaAgentClient';

describe('Codespace Batch 4 — Origin/Backend Defaults & End-to-End Regression Gate', () => {
  it('removes stale preview origin default from start-codespace-worker.sh and rejects wildcard CORS', () => {
    const script = readFileSync(resolve('scripts/start-codespace-worker.sh'), 'utf8');
    assert.doesNotMatch(script, /ais-pre-q3lxnbmsmyuoe76qmrefab/);
    assert.match(script, /REA_REBUILD_ALLOWED_ORIGIN:-}" == "\*"/);
    assert.match(script, /must not be '\*'/);
    assert.match(script, /export REA_REBUILD_ALLOWED_ORIGIN="\$\{REA_REBUILD_ALLOWED_ORIGIN:-\}"/);
    assert.match(script, /server-to-server proxy only/);
  });

  it('reports backend URL source accurately across stored, env, default_android, and same_origin', () => {
    assert.deepEqual(
      getEffectiveAiBackendUrlInfo({
        storedUrl: 'https://custom.example.com/',
        envUrl: 'https://env.example.com',
        origin: 'https://localhost',
        isDev: false,
      }),
      { url: 'https://custom.example.com', source: 'stored' },
    );

    assert.deepEqual(
      getEffectiveAiBackendUrlInfo({
        storedUrl: null,
        envUrl: 'https://env.example.com/',
        origin: 'https://localhost',
        isDev: false,
      }),
      { url: 'https://env.example.com', source: 'env' },
    );

    assert.deepEqual(
      getEffectiveAiBackendUrlInfo({
        storedUrl: null,
        envUrl: null,
        origin: 'https://localhost',
        isDev: false,
      }),
      { url: DEFAULT_ANDROID_BACKEND_URL, source: 'default_android' },
    );

    assert.deepEqual(
      getEffectiveAiBackendUrlInfo({
        storedUrl: null,
        envUrl: null,
        origin: 'https://ais-dev-example.run.app',
        isDev: false,
      }),
      { url: null, source: 'same_origin' },
    );
  });

  it('distinguishes REQUEST_TIMEOUT from NETWORK_ERROR and surfaces CORS guidance in checkReaAiHealth', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Simulate network / CORS failure
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;

      const netRes = await checkReaAiHealth(200);
      assert.equal(netRes.ok, false);
      assert.equal(netRes.errorCode, 'NETWORK_ERROR');
      assert.equal(netRes.backendSource, 'same_origin');
      assert.equal(netRes.usingDefaultAndroidBackend, false);
      assert.match(netRes.error ?? '', /REA_ALLOWED_ORIGINS|CORS/i);

      // Simulate request timeout via AbortSignal
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        return await new Promise<Response>((_res, rej) => {
          const onAbort = () => rej(init?.signal?.reason ?? new Error('aborted'));
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }) as typeof fetch;

      const timeoutRes = await checkReaAiHealth(100);
      assert.equal(timeoutRes.ok, false);
      assert.equal(timeoutRes.errorCode, 'REQUEST_TIMEOUT');
      assert.match(timeoutRes.error ?? '', /did not respond/i);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at 2.2.8 (285)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, '2.2.8');
    assert.equal(APP_BUILD_INFO.versionName, '2.2.8');
    assert.equal(APP_BUILD_INFO.versionCode, 285);
  });
});
