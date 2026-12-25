import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildCompatibilityReport } from './previewEngine';
import type { InspectorProject } from '../core/models';

const FIXTURE_PROJECT: InspectorProject = {
  id: 'fixture_p0',
  name: 'Fixture App',
  containerType: 'APK',
  validationStatus: 'VALID',
  analysisStatus: 'INDEXED',
  packageNameHint: 'com.fixture.app',
  versionName: '1.0.0',
  versionCode: 1,
  minSdkVersion: 24,
  targetSdkVersion: 34,
  dexCount: 1,
  splitCount: 0,
  nativeAbis: ['arm64-v8a'],
  latestExtractionVersion: 1,
  fileMetadata: {
    displayName: 'fixture.apk',
    byteSize: 1024,
    sha256: '0'.repeat(64),
    importedAtEpochMs: 1_700_000_000_000,
    sourceLabel: 'SYNTHETIC_FIXTURE',
  },
  warnings: [],
};

describe('Phase 0 truthfulness & evidence integrity', () => {
  it('never reports static manifest/archive checks as runtime PASS without a connected device', () => {
    const report = buildCompatibilityReport(FIXTURE_PROJECT, null);
    assert.equal(report.recommendedStrategy, 'STRATEGY_C_STATIC_FALLBACK');
    assert.ok(report.blockingCount >= 1);

    const sandboxCheck = report.checks.find((c) => c.id === 'chk_browser_sandbox');
    assert.equal(sandboxCheck?.status, 'BLOCKING');
    assert.equal(sandboxCheck?.evidenceSource, 'BROWSER_RUNTIME');

    for (const chk of report.checks) {
      assert.ok(chk.evidenceSource, `Missing evidenceSource on ${chk.id}`);
      assert.ok(chk.limitation && chk.limitation.length > 0, `Missing limitation on ${chk.id}`);
      assert.notEqual(
        chk.status,
        'PASS',
        `Static/browser check ${chk.id} must not claim PASS without device verification`,
      );
    }
  });
});
