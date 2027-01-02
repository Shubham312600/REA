import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyUnknownError,
  createTypedError,
  ERROR_CATALOG,
  formatSafeErrorForExport,
  mapNativeBridgeErrorToAppError,
} from '../core/errorModel';
import {
  buildTestingLabReportExport,
  runTestingLabSuite,
  TESTING_LAB_CASES,
  TESTING_LAB_SCHEMA_VERSION,
} from './testingLabEngine';
import { buildLocalDiagnosticBundle } from './reliabilityEngine';
import { inspectCapabilities } from '../core/capabilities';

describe('Batch 5: Automated Testing Lab, Typed Errors & Crash Diagnostics', () => {
  it('classifies errors into typed codes with secret redaction and remediation', () => {
    const quota = classifyUnknownError(
      new DOMException('Quota exceeded api_key=SuperSecret99', 'QuotaExceededError'),
      'import_commit',
    );
    assert.equal(quota.category, 'QUOTA_EXCEEDED');
    assert.equal(quota.code, ERROR_CATALOG.QUOTA_EXCEEDED.code);
    assert.equal(quota.retryable, true);
    assert.equal(quota.sourceStage, 'import_commit');
    assert.ok(quota.remediation && quota.remediation.length > 0);
    assert.equal(quota.technicalDetail?.includes('SuperSecret99'), false);

    const cancelled = classifyUnknownError(
      new DOMException('Cancelled by analyst', 'AbortError'),
      'extract',
    );
    assert.equal(cancelled.category, 'CANCELLED');

    const integrity = classifyUnknownError(new Error('SHA-256 hash mismatch detected'), 'verify');
    assert.equal(integrity.category, 'INTEGRITY_MISMATCH');
    assert.equal(integrity.retryable, false);

    const corrupt = classifyUnknownError(new Error('Truncated ZIP EOCD record'), 'zip_audit');
    assert.equal(corrupt.category, 'CORRUPT_ARCHIVE');

    const bridgeErr = mapNativeBridgeErrorToAppError({
      ok: false,
      code: 'UNTRUSTED_ORIGIN',
      message: 'Origin rejected: https://evil.test?token=LeakMe123',
    });
    assert.equal(bridgeErr.category, 'PERMISSION_DENIED');
    assert.equal(bridgeErr.code, 'BRIDGE_UNTRUSTED_ORIGIN');
    assert.equal(bridgeErr.userMessage.includes('LeakMe123'), false);

    const exported = formatSafeErrorForExport(
      createTypedError({
        category: 'PARSER_FAILURE',
        userMessage: 'Failed email=user@example.com',
        technicalDetail: 'password=HiddenPass',
        sourceStage: 'dex_parser',
      }),
    );
    assert.equal(exported.userMessage.includes('user@example.com'), false);
    assert.equal(exported.technicalDetail?.includes('HiddenPass'), false);
  });

  it('runs the deterministic TEST_FIXTURE suite with SHA-256 hashes and zero failures', async () => {
    const report = await runTestingLabSuite({ environment: 'NODE_TEST' });
    assert.equal(report.schemaVersion, TESTING_LAB_SCHEMA_VERSION);
    assert.equal(report.evidenceType, 'TEST_FIXTURE');
    assert.equal(report.environment, 'NODE_TEST');
    assert.equal(report.results.length, TESTING_LAB_CASES.length);
    assert.equal(report.failedCount, 0, JSON.stringify(report.results.filter((r) => r.outcome === 'FAIL')));
    assert.equal(report.passedCount, TESTING_LAB_CASES.length);
    assert.match(report.disclaimer, /TEST_FIXTURE/);

    for (const r of report.results) {
      assert.equal(r.evidenceType, 'TEST_FIXTURE');
      assert.match(r.fixtureSha256, /^[0-9a-f]{64}$/);
      assert.ok(r.logs.length > 0);
      assert.ok(r.startedAtIso.length > 0 && r.endedAtIso.length > 0);
    }

    const exported = JSON.parse(buildTestingLabReportExport(report)) as {
      localOnly: boolean;
      evidenceType: string;
      exportedByAppVersion: string;
    };
    assert.equal(exported.localOnly, true);
    assert.equal(exported.evidenceType, 'TEST_FIXTURE');
    assert.equal(exported.exportedByAppVersion, report.runnerVersion);
  });

  it('includes schemaVersion, context, cache stats, and redacted crash stack in diagnostic bundle', () => {
    const bundle = buildLocalDiagnosticBundle({
      versionName: '2.2.4',
      versionCode: 281,
      buildMode: 'production',
      storageSummary: {
        workspacePathLabel: 'IndexedDB / Local Browser Sandbox',
        availableBytes: 50_000_000,
        usedWorkspaceBytes: 4096,
        usedDiagnosticsBytes: 1024,
        isWritable: true,
      },
      sourceBlobsBytes: 2048,
      derivedCacheBytes: 1024,
      derivedCacheEntries: 3,
      lastOperation: 'Import APK: token=SecretOp123',
      lastProjectId: 'proj_123',
      crashReport: {
        diagnosticId: 'INT-1234-ABCD',
        exceptionType: 'TypeError',
        errorCode: 'ERR_INTERNAL',
        sourceStage: 'react_render',
        redactedMessage: 'Cannot read property foo with api_key=SecretCrash456',
        redactedStack: 'at Screen (/Users/analyst/app/Screen.tsx:10:5)',
        timestampEpochMs: 1_700_000_000_000,
      },
      capabilities: inspectCapabilities(),
      logs: [],
      nowEpochMs: 1_700_000_000_000,
    });

    const json = JSON.stringify(bundle);
    assert.equal(bundle.schemaVersion, '1.1');
    assert.equal(bundle.storage.sourceBlobsBytes, 2048);
    assert.equal(bundle.storage.derivedCacheBytes, 1024);
    assert.equal(bundle.storage.derivedCacheEntries, 3);
    assert.equal(bundle.context.lastProjectId, 'proj_123');
    assert.equal(json.includes('SecretOp123'), false);
    assert.equal(json.includes('SecretCrash456'), false);
    assert.equal(json.includes('/Users/analyst/app/Screen.tsx'), false);
    assert.equal(bundle.crashReport?.diagnosticId, 'INT-1234-ABCD');
  });
});
