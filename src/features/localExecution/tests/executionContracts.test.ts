import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_STATES,
  EXECUTION_EVIDENCE_TYPES,
  EXECUTION_MODES,
  EXECUTION_PROVIDERS,
  EXECUTION_SESSION_STATES,
  TEST_RESULT_STATES,
  clampNormalizedCoord,
  containsForbiddenLocalExecutionKey,
  isCapabilityUsable,
  isTerminalSessionState,
  isValidAndroidPackageName,
  mapShizukuUidToIdentity,
  validateCapabilityDescriptor,
  type CapabilityDescriptor,
} from '../executionContracts';
import {
  LOCAL_EXECUTION_REASON_CODES,
  REASON_CODE_CATALOG,
  createLocalExecutionError,
  getReasonCodeMeta,
  sanitizeSafeMessage,
} from '../executionErrorModel';

describe('Local Execution Batch 1: Contracts & Error Model', () => {
  it('defines the exact spec counts for modes, states, results, evidence types, and providers', () => {
    assert.deepEqual([...EXECUTION_MODES], ['STANDARD', 'SHIZUKU_ADB', 'SHIZUKU_ROOT']);
    assert.equal(EXECUTION_SESSION_STATES.length, 12);
    assert.deepEqual([...EXECUTION_SESSION_STATES], [
      'IDLE',
      'PREFLIGHT',
      'AWAITING_INSTALL_CONFIRMATION',
      'INSTALLING',
      'INSTALLED',
      'LAUNCHING',
      'RUNNING',
      'OBSERVING',
      'PAUSED',
      'STOPPING',
      'COMPLETED',
      'FAILED',
    ]);
    assert.equal(CAPABILITY_STATES.length, 10);
    assert.equal(TEST_RESULT_STATES.length, 7);
    assert.deepEqual([...EXECUTION_EVIDENCE_TYPES], [
      'OBSERVED_DEVICE',
      'OBSERVED_TARGET_APP',
      'USER_IMPORTED',
      'STATIC_ANALYSIS',
      'TEST_FIXTURE',
      'INFERRED',
      'UNAVAILABLE',
    ]);
    assert.equal(EXECUTION_PROVIDERS.length, 6);
  });

  it('maps Shizuku UIDs strictly without granting unknown UIDs elevated identity', () => {
    assert.equal(mapShizukuUidToIdentity(2000), 'SHIZUKU_ADB');
    assert.equal(mapShizukuUidToIdentity(0), 'SHIZUKU_ROOT');
    assert.equal(mapShizukuUidToIdentity(1000), 'UNKNOWN');
    assert.equal(mapShizukuUidToIdentity(10234), 'UNKNOWN');
    assert.equal(mapShizukuUidToIdentity(null), 'UNKNOWN');
    assert.equal(mapShizukuUidToIdentity(undefined), 'UNKNOWN');
    assert.equal(mapShizukuUidToIdentity(Number.NaN), 'UNKNOWN');
  });

  it('validates Android package names strictly and clamps normalized coordinates', () => {
    assert.equal(isValidAndroidPackageName('com.example.app'), true);
    assert.equal(isValidAndroidPackageName('com.aistudio.apkinspector.vkmqtr'), true);
    assert.equal(isValidAndroidPackageName('singleword'), false);
    assert.equal(isValidAndroidPackageName('com.example..bad'), false);
    assert.equal(isValidAndroidPackageName('com.example.app;rm -rf /'), false);
    assert.equal(isValidAndroidPackageName('1bad.pkg'), false);
    assert.equal(isValidAndroidPackageName(`com.${'a'.repeat(260)}.app`), false);

    assert.equal(clampNormalizedCoord(-0.5), 0);
    assert.equal(clampNormalizedCoord(0.42), 0.42);
    assert.equal(clampNormalizedCoord(1.8), 1);
    assert.equal(clampNormalizedCoord(Number.NaN), 0);
    assert.equal(clampNormalizedCoord(Number.POSITIVE_INFINITY), 0);
  });

  it('detects prohibited shell and credential keys at any nesting depth', () => {
    assert.equal(containsForbiddenLocalExecutionKey({ packageName: 'com.example.app' }), null);
    assert.equal(containsForbiddenLocalExecutionKey({ shell: 'id' }), 'shell');
    assert.equal(containsForbiddenLocalExecutionKey({ nested: { list: [{ command: 'pm list' }] } }), 'command');
    assert.equal(containsForbiddenLocalExecutionKey({ args: { pairingCode: '123456' } }), 'args');
    assert.equal(containsForbiddenLocalExecutionKey({ rootPassword: 'secret' }), 'rootPassword');
  });

  it('validates CapabilityDescriptor shapes and rejects malformed or unsafe descriptors', () => {
    const valid: CapabilityDescriptor = {
      id: 'SHIZUKU_BINDER',
      state: 'SERVICE_NOT_RUNNING',
      provider: 'SHIZUKU_ADB',
      requiredMode: 'SHIZUKU_ADB',
      reasonCode: 'SHIZUKU_NOT_RUNNING',
      safeMessage: 'Shizuku service is not running.',
      requiresUserAction: true,
      lastCheckedAt: '2026-12-26T12:00:00.000Z',
      androidSdk: 35,
      evidenceType: 'OBSERVED_DEVICE',
    };
    assert.deepEqual(validateCapabilityDescriptor(valid), { valid: true, errors: [] });
    assert.equal(isCapabilityUsable('AVAILABLE'), true);
    assert.equal(isCapabilityUsable('AVAILABLE_WITH_LIMITS'), true);
    assert.equal(isCapabilityUsable('SERVICE_NOT_RUNNING'), false);
    assert.equal(isTerminalSessionState('COMPLETED'), true);
    assert.equal(isTerminalSessionState('FAILED'), true);
    assert.equal(isTerminalSessionState('OBSERVING'), false);

    const invalid = {
      ...valid,
      state: 'MAYBE_READY',
      reasonCode: 'not_upper',
      lastCheckedAt: 'not-a-date',
      androidSdk: -1,
      exec: 'sh',
    };
    const res = validateCapabilityDescriptor(invalid);
    assert.equal(res.valid, false);
    assert.ok(res.errors.length >= 4);
  });

  it('provides complete catalog metadata and sanitizes error messages', () => {
    for (const code of LOCAL_EXECUTION_REASON_CODES) {
      const meta = REASON_CODE_CATALOG[code];
      assert.equal(meta.code, code);
      assert.ok(meta.safeMessage.length > 0);
      assert.ok(meta.recommendedAction.length > 0);
    }

    assert.equal(sanitizeSafeMessage('line1\n\u0007line2   ok'), 'line1 line2 ok');
    const longMsg = sanitizeSafeMessage('x'.repeat(500), 40);
    assert.equal(longMsg.length, 40);
    assert.ok(longMsg.endsWith('…'));

    const err = createLocalExecutionError('SHIZUKU_BINDER_DEAD', { timestampMs: 1234 });
    assert.equal(err.code, 'SHIZUKU_BINDER_DEAD');
    assert.equal(err.state, 'TEMPORARILY_UNAVAILABLE');
    assert.equal(err.requiresUserAction, true);
    assert.equal(err.timestampMs, 1234);

    assert.equal(getReasonCodeMeta('NON_EXISTENT_CODE').code, 'INTERNAL_ERROR');
  });
});
