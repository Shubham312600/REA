import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countEventsByOrigin,
  EVIDENCE_ORIGIN_META,
  isLiveProviderConnected,
  NO_LIVE_PROVIDER_MESSAGE,
  resolveEventOrigin,
} from '../features/runtime/evidenceProvenance';
import {
  computeTextSha256Hex,
  parseImportedRuntimeLog,
  RUNTIME_LOG_PARSER_VERSION,
} from './runtimeEvidenceEngine';

describe('Phase 4 (P0-05): Runtime Evidence Truth & Provenance', () => {
  it('classifies modern and legacy events strictly so self-test/unknown never masquerade as DEVICE_COMPANION', () => {
    assert.equal(resolveEventOrigin({ providerId: 'sandbox-self-test-demo' }), 'REA_SELF_TEST');
    assert.equal(resolveEventOrigin({ providerId: 'user_imported_logcat' }), 'IMPORTED_LOG');
    assert.equal(resolveEventOrigin({ providerId: 'user_imported_jsonl' }), 'IMPORTED_LOG');
    assert.equal(resolveEventOrigin({ providerId: 'companion_usb_01' }), 'DEVICE_COMPANION');
    assert.equal(resolveEventOrigin({ providerId: 'mystery_provider' }), 'SYNTHETIC_FIXTURE');
    assert.equal(
      resolveEventOrigin({ providerId: 'anything', evidenceOrigin: 'STATIC_ANALYSIS' }),
      'STATIC_ANALYSIS',
    );

    assert.equal(EVIDENCE_ORIGIN_META.REA_SELF_TEST.isLiveTargetEvidence, false);
    assert.equal(EVIDENCE_ORIGIN_META.REA_SELF_TEST.isDemoOrFixture, true);
    assert.equal(EVIDENCE_ORIGIN_META.IMPORTED_LOG.isLiveTargetEvidence, false);
    assert.equal(EVIDENCE_ORIGIN_META.STATIC_ANALYSIS.isLiveTargetEvidence, false);
    assert.equal(EVIDENCE_ORIGIN_META.DEVICE_COMPANION.isLiveTargetEvidence, true);

    const counts = countEventsByOrigin([
      { providerId: 'sandbox-self-test-demo' },
      { providerId: 'user_imported_logcat' },
      { providerId: 'companion_1' },
      { providerId: 'unknown' },
      { providerId: 'static', evidenceOrigin: 'STATIC_ANALYSIS' },
    ]);
    assert.deepEqual(counts, {
      DEVICE_COMPANION: 1,
      IMPORTED_LOG: 1,
      STATIC_ANALYSIS: 1,
      REA_SELF_TEST: 1,
      SYNTHETIC_FIXTURE: 1,
    });
  });

  it('requires real companion session + fresh heartbeat before reporting live provider connected', () => {
    const now = 1_700_000_000_000;
    assert.equal(isLiveProviderConnected(null), false);
    assert.equal(
      isLiveProviderConnected({
        providerId: 'sandbox-self-test-demo',
        sessionId: 'sess_1',
        lastHeartbeatEpochMs: now,
        nowEpochMs: now,
      }),
      false,
    );
    assert.equal(
      isLiveProviderConnected({
        providerId: 'companion_pixel',
        sessionId: 'sess_1',
        lastHeartbeatEpochMs: now - 30_000,
        nowEpochMs: now,
        maxStaleMs: 15_000,
      }),
      false,
    );
    assert.equal(
      isLiveProviderConnected({
        providerId: 'companion_pixel',
        sessionId: 'sess_1',
        lastHeartbeatEpochMs: now - 2_000,
        nowEpochMs: now,
        maxStaleMs: 15_000,
      }),
      true,
    );
  });

  it('records SHA-256 hash, parser version, format, ignored/malformed counts, and redacted malformed line refs on log import', async () => {
    const raw = [
      '',
      '--------- beginning of main',
      '12-25 10:15:30.123  1234  5678 I MainActivity: onCreate done',
      '{"category":"UI_CALLBACK","detail":"onResume fired"}',
      'bad garbage line token=Bearer sk_secret_1234567890',
    ].join('\n');

    const sha256 = await computeTextSha256Hex(raw);
    assert.match(sha256, /^[a-f0-9]{64}$/);

    const res = parseImportedRuntimeLog(raw, {
      projectId: 'proj_1',
      sessionId: 'sess_imp',
      sourceFileName: 'sample.log',
      sourceFileHash: sha256,
      referenceYear: 2026,
    });

    assert.equal(res.detectedFormat, 'MIXED');
    assert.equal(res.parserVersion, RUNTIME_LOG_PARSER_VERSION);
    assert.equal(res.sourceFileName, 'sample.log');
    assert.equal(res.sourceFileHash, sha256);
    assert.equal(res.parsedCount, 2);
    assert.equal(res.ignoredCount, 2);
    assert.equal(res.malformedCount, 1);
    assert.equal(res.malformedSamples.length, 1);
    assert.equal(res.malformedSamples[0].lineNumber, 5);
    assert.ok(!res.malformedSamples[0].preview.includes('sk_secret_1234567890'));
    assert.ok(res.events.every((e) => e.evidenceOrigin === 'IMPORTED_LOG'));
    assert.ok(res.events.every((e) => e.sourceFileHash === sha256));
    assert.ok(res.events.every((e) => typeof e.sourceLineNumber === 'number'));
  });

  it('enforces real-only state with zero demo toggles or synthetic probes in RuntimeMonitorScreen', () => {
    const src = readFileSync('src/screens/RuntimeMonitorScreen.tsx', 'utf8');
    assert.ok(src.includes('NO_LIVE_PROVIDER_MESSAGE'));
    assert.equal(NO_LIVE_PROVIDER_MESSAGE, 'No live runtime provider connected');
    assert.equal(/selfTest:\s*['"](OBSERVED|SAMPLED)['"]/.test(src), false);
    assert.equal(src.includes("packageName: project?.packageNameHint ?? 'self-test.local'"), false);
    assert.equal(src.includes('demoModeEnabled'), false);
    assert.equal(src.includes('sandbox-self-test-demo'), false);
    assert.equal(src.includes('Enable Sandbox Demo Mode'), false);
    assert.equal(src.includes('triggerBurstOverload'), false);
    assert.match(src, /evidenceOrigin:\s*'IMPORTED_LOG'/);
  });
});
