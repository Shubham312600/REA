import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTUAL_EXECUTION_ERROR_CATALOG,
  type ActualExecutionErrorCode,
  redactExecutionDetail,
  mapRawExecutionErrorToCode,
  createActualExecutionDiagnostic,
} from '../features/install/actualExecutionErrors';

const ALL_SPEC_SECTION_10_CODES: ActualExecutionErrorCode[] = [
  'NATIVE_EXECUTION_UNAVAILABLE',
  'NATIVE_PLUGIN_NOT_REGISTERED',
  'NATIVE_CAPABILITY_TIMEOUT',
  'APK_STAGING_FAILED',
  'APK_HASH_MISMATCH',
  'APK_TOO_LARGE',
  'APK_INVALID_PACKAGE',
  'APK_SPLIT_SET_INVALID',
  'APK_SIGNATURE_MISMATCH',
  'APK_SDK_INCOMPATIBLE',
  'APK_ABI_INCOMPATIBLE',
  'INSTALL_STORAGE_INSUFFICIENT',
  'INSTALL_SESSION_CREATE_FAILED',
  'INSTALL_SESSION_WRITE_FAILED',
  'INSTALL_USER_ACTION_REQUIRED',
  'INSTALL_USER_CANCELLED',
  'INSTALL_FAILED',
  'INSTALL_SESSION_EXPIRED',
  'INSTALL_VERIFICATION_FAILED',
  'INSTALLED_PACKAGE_NOT_FOUND',
  'LAUNCH_ACTIVITY_NOT_FOUND',
  'LAUNCH_FAILED',
];

describe('Dual Preview Batch 6 — Evidence Boundaries, Error Catalog & Audit Fixes', () => {
  it('defines all 22 spec §10 ActualExecutionErrorCode entries with valid metadata', () => {
    const keys = Object.keys(ACTUAL_EXECUTION_ERROR_CATALOG).sort();
    assert.equal(keys.length, 22);
    assert.deepEqual(keys, [...ALL_SPEC_SECTION_10_CODES].sort());

    const allowedOrigins = new Set(['OBSERVED_DEVICE', 'STATIC_ANALYSIS', 'UNAVAILABLE']);
    for (const code of ALL_SPEC_SECTION_10_CODES) {
      const entry = ACTUAL_EXECUTION_ERROR_CATALOG[code];
      assert.equal(entry.code, code);
      assert.ok(entry.safeMessage.trim().length > 10, `safeMessage too short for ${code}`);
      assert.ok(entry.suggestedRecovery.trim().length > 10, `suggestedRecovery too short for ${code}`);
      assert.ok(allowedOrigins.has(entry.defaultEvidenceOrigin), `invalid evidenceOrigin for ${code}`);
      assert.equal(typeof entry.retryable, 'boolean');
    }
  });

  it('redacts stack frames, Bearer tokens, secret query params, and POSIX/Windows absolute paths', () => {
    const raw =
      'Failed reading /data/user/0/com.example.app/files/secret.apk and C:\\Users\\dev\\keys\\release.jks ' +
      'with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def and ?token=mysecret&api_key=xyz123 ' +
      'at com.example.Installer.commit(Installer.kt:42)\nsecond line dropped';

    const redacted = redactExecutionDetail(raw);
    assert.ok(redacted);
    assert.ok(!redacted.includes('/data/user/0'), 'POSIX path leaked');
    assert.ok(!redacted.includes('C:\\Users\\dev'), 'Windows path leaked');
    assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiJ9'), 'Bearer token leaked');
    assert.ok(!redacted.includes('mysecret'), 'token query param leaked');
    assert.ok(!redacted.includes('xyz123'), 'api_key query param leaked');
    assert.ok(!redacted.includes('Installer.kt:42'), 'stack frame leaked');
    assert.ok(!redacted.includes('second line dropped'), 'multi-line trace leaked');
    assert.ok(redacted.includes('Bearer [REDACTED]'));
    assert.ok(redacted.includes('[REDACTED_PATH]'));
    assert.ok(redacted.includes('token=[REDACTED]'));
    assert.ok(redacted.includes('api_key=[REDACTED]'));
  });

  it('caps redacted technical detail length at 200 characters and handles empty input', () => {
    assert.equal(redactExecutionDetail(''), null);
    assert.equal(redactExecutionDetail('   \n  '), null);
    assert.equal(redactExecutionDetail(null), null);
    assert.equal(redactExecutionDetail(undefined), null);
    const longDetail = 'E'.repeat(500);
    assert.equal(redactExecutionDetail(longDetail)?.length, 200);
  });

  it('maps raw platform/plugin error codes cleanly to stable spec §10 codes', () => {
    assert.equal(mapRawExecutionErrorToCode('BRIDGE_UNAVAILABLE'), 'NATIVE_EXECUTION_UNAVAILABLE');
    assert.equal(mapRawExecutionErrorToCode('INTEGRITY_MISMATCH'), 'APK_HASH_MISMATCH');
    assert.equal(mapRawExecutionErrorToCode('FAILURE_CONFLICT'), 'APK_SIGNATURE_MISMATCH');
    assert.equal(mapRawExecutionErrorToCode('FAILURE_ABORTED'), 'INSTALL_USER_CANCELLED');
    assert.equal(mapRawExecutionErrorToCode('SDK_INCOMPATIBLE'), 'APK_SDK_INCOMPATIBLE');
    assert.equal(mapRawExecutionErrorToCode('STORAGE_LOW'), 'INSTALL_STORAGE_INSUFFICIENT');
    assert.equal(mapRawExecutionErrorToCode('PACKAGE_NOT_FOUND'), 'INSTALLED_PACKAGE_NOT_FOUND');
    assert.equal(mapRawExecutionErrorToCode('NO_LAUNCHER_ACTIVITY'), 'LAUNCH_ACTIVITY_NOT_FOUND');
    assert.equal(mapRawExecutionErrorToCode('APP_DISABLED'), 'LAUNCH_FAILED');
    assert.equal(mapRawExecutionErrorToCode('TIMEOUT'), 'NATIVE_CAPABILITY_TIMEOUT');
    assert.equal(mapRawExecutionErrorToCode('COMPLETELY_UNKNOWN_CODE'), 'INSTALL_FAILED');
    // Passes through canonical spec §10 codes untouched
    assert.equal(mapRawExecutionErrorToCode('APK_SPLIT_SET_INVALID'), 'APK_SPLIT_SET_INVALID');
  });

  it('builds structured ActualExecutionDiagnostic with redacted detail and provenance', () => {
    const diag = createActualExecutionDiagnostic({
      rawCode: 'FAILURE_CONFLICT',
      rawDetail: 'Signature mismatch at /data/app/base.apk',
      projectId: 'proj-123',
      sessionId: 42,
    });
    assert.equal(diag.code, 'APK_SIGNATURE_MISMATCH');
    assert.equal(diag.projectId, 'proj-123');
    assert.equal(diag.sessionId, 42);
    assert.equal(diag.evidenceOrigin, 'OBSERVED_DEVICE');
    assert.equal(diag.retryable, false);
    assert.ok(diag.redactedTechnicalDetail?.includes('[REDACTED_PATH]'));
    assert.ok(!diag.redactedTechnicalDetail?.includes('/data/app/base.apk'));
  });

  it('keeps RuntimeMonitorScreen evidence boundary honest and self-test starting at 0 observed events', () => {
    const src = fs.readFileSync(path.resolve('src/screens/RuntimeMonitorScreen.tsx'), 'utf8');
    assert.match(src, /totalObservedEvents:\s*0/);
    assert.match(src, /evidenceOrigin:\s*'REA_SELF_TEST'/);
    assert.match(src, /Evidence boundary:\s*Reconstructed Preview[\s\S]*?SIMULATED[\s\S]*?stay inside Preview Lab/);
  });

  it('wires createActualExecutionDiagnostic and non-truncating chip label in ActualPreviewScreen', () => {
    const src = fs.readFileSync(path.resolve('src/screens/ActualPreviewScreen.tsx'), 'utf8');
    assert.match(src, /import\s*\{[^}]*createActualExecutionDiagnostic[^}]*\}\s*from\s*'\.\.\/features\/install\/actualExecutionErrors'/);
    assert.match(src, /createActualExecutionDiagnostic\(/);
    assert.match(src, /label="REBUILD REQUIRED"/);
    assert.ok(!src.includes('label="IMPORTED PACKAGE • REBUILD REQ"'));
  });

  it('gives ReconstructedPreviewScreen mobile Android button an explicit aria-label', () => {
    const src = fs.readFileSync(path.resolve('src/screens/ReconstructedPreviewScreen.tsx'), 'utf8');
    assert.match(src, /aria-label="Open Actual Android Execution"/);
  });
});
