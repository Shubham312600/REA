import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  checkHostRebuildHealth,
  createHostRebuildAdapter,
  validateHostRebuildEndpoint,
} from './hostRebuildClient';
import type { RebuildRequest, SigningProfileSummary } from './rebuildPipelineEngine';

const SAMPLE_SHA = 'a'.repeat(64);
const SAMPLE_CERT = 'b'.repeat(64);

function makeSampleRequest(signingProfile: SigningProfileSummary | null = {
  profileId: 'dbg_1',
  label: 'Local Debug',
  kind: 'DEBUG_TEST',
  certSha256: SAMPLE_CERT,
  keyCustody: 'OS_KEYCHAIN',
}): RebuildRequest {
  return {
    projectId: 'proj_b8',
    sourceApkSha256: SAMPLE_SHA,
    sourcePackageName: 'com.example.demo',
    sourceSigningCertSha256: SAMPLE_CERT,
    revisions: [],
    signingProfile,
  };
}

describe('Batch 8: Host Rebuild Contract, Privacy/Help Polish & Final Delivery Report', () => {
  it('enforces HTTPS or loopback-only HTTP endpoints and rejects unsafe URLs', () => {
    const https = validateHostRebuildEndpoint('https://build.example.org/rea/');
    assert.equal(https.ok, true);
    if (https.ok) {
      assert.equal(https.normalizedBaseUrl, 'https://build.example.org/rea');
      assert.equal(https.isLoopback, false);
    }

    const loopback1 = validateHostRebuildEndpoint('http://127.0.0.1:8787');
    assert.equal(loopback1.ok, true);
    if (loopback1.ok) assert.equal(loopback1.isLoopback, true);

    const loopback2 = validateHostRebuildEndpoint('http://localhost:9000/');
    assert.equal(loopback2.ok, true);

    const rejected = [
      '',
      '   ',
      'http://build.example.org',
      'javascript:alert(1)',
      'file:///tmp/server',
      'https://user:pass@build.example.org',
      'https://build.example.org?token=abc',
      'https://build.example.org#frag',
    ];
    for (const url of rejected) {
      const res = validateHostRebuildEndpoint(url);
      assert.equal(res.ok, false, `Expected endpoint to be rejected: ${url}`);
    }
  });

  it('probes /health fail-closed, validates schema, and redacts ephemeral bearer tokens', async () => {
    const disabled = await checkHostRebuildHealth({
      enabled: false,
      endpointUrl: 'https://build.example.org',
    });
    assert.equal(disabled.reachable, false);

    const okFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        toolchainVersion: 'build-tools-35.0.0',
        tools: ['aapt2', 'zipalign', 'apksigner'],
      }),
    })) as unknown as typeof fetch;

    const healthy = await checkHostRebuildHealth(
      { enabled: true, endpointUrl: 'https://build.example.org', bearerToken: 'tok_secret_123' },
      okFetch,
    );
    assert.equal(healthy.reachable, true);
    assert.equal(healthy.toolchainVersion, 'build-tools-35.0.0');
    assert.deepEqual(healthy.supportedTools, ['aapt2', 'zipalign', 'apksigner']);

    const failFetch = (async () => {
      throw new Error('Unauthorized header Bearer tok_secret_999 failed');
    }) as unknown as typeof fetch;

    const unhealthy = await checkHostRebuildHealth(
      { enabled: true, endpointUrl: 'https://build.example.org', bearerToken: 'tok_secret_999' },
      failFetch,
    );
    assert.equal(unhealthy.reachable, false);
    assert.equal(unhealthy.error?.includes('tok_secret_999'), false);
  });

  it('fails closed on disabled adapter, secret signing profiles, bad metadata, and server errors', async () => {
    const disabled = createHostRebuildAdapter({
      enabled: false,
      endpointUrl: 'https://build.example.org',
    });
    assert.equal(disabled.isAvailable(), false);
    assert.equal(disabled.executionTarget, 'ISOLATED_WORKER');
    const disabledRes = await disabled.runStage!('COMPILE_RESOURCES', makeSampleRequest());
    assert.equal(disabledRes.ok, false);

    const secretProfile = {
      profileId: 'bad',
      label: 'Bad',
      kind: 'DEBUG_TEST',
      certSha256: null,
      keyCustody: 'UNAVAILABLE',
      password: 'plaintext-password',
    } as unknown as SigningProfileSummary;

    const secretFetch = (async () => {
      throw new Error('fetch should not be called when signing profile has secrets');
    }) as unknown as typeof fetch;

    const adapterSecret = createHostRebuildAdapter(
      { enabled: true, endpointUrl: 'https://build.example.org' },
      secretFetch,
    );
    const secRes = await adapterSecret.runStage!('SIGN_APK', makeSampleRequest(secretProfile));
    assert.equal(secRes.ok, false);
    if (!secRes.ok) assert.equal(secRes.code, 'PLAINTEXT_SECRET_REJECTED');

    const badMetaFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        detail: 'Completed',
        output: { packageName: 'com.example.demo', sha256Hex: 'not-a-sha' },
      }),
    })) as unknown as typeof fetch;

    const adapterBadMeta = createHostRebuildAdapter(
      { enabled: true, endpointUrl: 'https://build.example.org' },
      badMetaFetch,
    );
    const badMetaRes = await adapterBadMeta.runStage!('VERIFY_OUTPUT', makeSampleRequest());
    assert.equal(badMetaRes.ok, false);
    if (!badMetaRes.ok) assert.equal(badMetaRes.code, 'INVALID_OUTPUT_METADATA');

    const serverErrFetch = (async () => ({
      ok: false,
      status: 500,
      json: async () => ({
        ok: false,
        code: 'AAPT2_FAIL',
        message: 'Failed with token=my_secret_tok',
      }),
    })) as unknown as typeof fetch;

    const adapterErr = createHostRebuildAdapter(
      { enabled: true, endpointUrl: 'https://build.example.org', bearerToken: 'my_secret_tok' },
      serverErrFetch,
    );
    const errRes = await adapterErr.runStage!('COMPILE_RESOURCES', makeSampleRequest());
    assert.equal(errRes.ok, false);
    if (!errRes.ok) {
      assert.equal(errRes.code, 'AAPT2_FAIL');
      assert.equal(errRes.message.includes('my_secret_tok'), false);
    }
  });

  it('verifies Settings privacy/help sections, release checklist, and final delivery report truthfulness', () => {
    const settingsSrc = readFileSync('src/screens/SettingsScreen.tsx', 'utf8');
    const checklist = readFileSync('docs/RELEASE_CHECKLIST.md', 'utf8');
    const report = readFileSync('docs/implementation/BATCH_8_FINAL_DELIVERY_REPORT.md', 'utf8');
    const hostSpec = readFileSync('docs/HOST_REBUILD_SERVICE_SPEC.md', 'utf8');

    assert.match(settingsSrc, /Privacy & Data Handling/);
    assert.match(settingsSrc, /Zero Background Telemetry/);
    assert.match(settingsSrc, /Help & Troubleshooting/);
    assert.match(settingsSrc, /<details\b/);
    assert.equal(/https?:\/\/.*(analytics|telemetry|sentry|mixpanel)/i.test(settingsSrc), false);

    assert.match(checklist, /1\.89\.0/);
    assert.match(checklist, /versionCode: 101/);
    assert.match(checklist, /\*\*`NO-GO`\*\*/);
    assert.match(report, /v1\.32\.1/);
    assert.match(report, /versionCode: 39/);
    assert.match(report, /BLOCKED_BY_PLATFORM/);
    assert.match(report, /PARTIAL/);
    assert.match(hostSpec, /GET \/health/);
    assert.match(hostSpec, /POST \/v1\/rebuild\/stage/);
  });
});
