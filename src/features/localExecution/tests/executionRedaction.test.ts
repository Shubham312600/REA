import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EXECUTION_EVIDENCE_TYPES } from '../executionContracts';
import {
  buildBoundedEvidenceExport,
  countEvidenceByType,
  createLocalEvidenceItem,
  isLiveObservedEvidence,
  LOCAL_EVIDENCE_META,
  mapToActualExecutionOrigin,
  mapToLegacyEvidenceOrigin,
  resolveTruthfulEvidenceType,
} from '../executionEvidence';
import {
  redactAccessibilityNodeText,
  redactLocalExecutionText,
  redactObjectForAudit,
} from '../executionRedaction';
import { createLocalExecutionStoreForTesting } from '../executionSessionStore';

describe('Local Execution Batch 2: Redaction & Evidence Provenance', () => {
  it('redacts tokens, JWTs, API keys, OTPs, emails, phone numbers, and card digits without mangling normal Android metadata', () => {
    const raw =
      'Auth Bearer eyJhbGciOiJIUzI1NiJ9.abcdef12.sig1234 password=hunter2 verification code: 482910 email user@example.com phone +1-415-555-0199 card 4111-1111-1111-1111 key AIzaSyD1234567890abcdefGHIJ';
    const res = redactLocalExecutionText(raw);
    assert.equal(res.redacted, true);
    assert.ok(res.redactionCount >= 6);
    assert.equal(res.text.includes('hunter2'), false);
    assert.equal(res.text.includes('482910'), false);
    assert.equal(res.text.includes('user@example.com'), false);
    assert.equal(res.text.includes('415-555-0199'), false);
    assert.equal(res.text.includes('4111-1111-1111-1111'), false);
    assert.equal(res.text.includes('AIzaSyD1234567890abcdefGHIJ'), false);

    // Normal Android log line should remain readable and unredacted
    const benign = 'com.example.app v1.2.3 (SDK 35, pid=14289) MainActivity resumed in 142ms';
    const benignRes = redactLocalExecutionText(benign);
    assert.equal(benignRes.redacted, false);
    assert.equal(benignRes.text, benign);
  });

  it('recursively redacts sensitive keys in audit objects and blocks sensitive accessibility fields', () => {
    const audit = redactObjectForAudit({
      packageName: 'com.example.app',
      pairingCode: '998877',
      nested: {
        note: 'contact me at alice@test.org',
        rootPassword: 'nope',
      },
    }) as { packageName: string; pairingCode: string; nested: { note: string; rootPassword: string } };
    assert.equal(audit.packageName, 'com.example.app');
    assert.equal(audit.pairingCode, '[REDACTED]');
    assert.equal(audit.nested.rootPassword, '[REDACTED]');
    assert.equal(audit.nested.note.includes('alice@test.org'), false);

    const pwNode = redactAccessibilityNodeText({ text: 'SuperSecret!', isPassword: true, hint: 'Password' });
    assert.equal(pwNode.sensitiveFieldBlocked, true);
    assert.equal(pwNode.text, '[REDACTED_SENSITIVE_FIELD]');
    assert.equal(pwNode.redacted, true);

    const otpNode = redactAccessibilityNodeText({ text: '739104', hint: 'Enter 6-digit OTP' });
    assert.equal(otpNode.sensitiveFieldBlocked, true);
    assert.equal(otpNode.text, '[REDACTED_SENSITIVE_FIELD]');

    const safeNode = redactAccessibilityNodeText({ text: 'Sign In', contentDescription: 'Submit button' });
    assert.equal(safeNode.sensitiveFieldBlocked, false);
    assert.equal(safeNode.text, 'Sign In');
  });

  it('defines metadata and deterministic legacy mappers for all 7 provenance types', () => {
    for (const type of EXECUTION_EVIDENCE_TYPES) {
      const meta = LOCAL_EVIDENCE_META[type];
      assert.equal(meta.type, type);
      assert.ok(meta.label.length > 0);
      assert.ok(mapToLegacyEvidenceOrigin(type).length > 0);
      assert.ok(mapToActualExecutionOrigin(type).length > 0);
    }
    assert.equal(isLiveObservedEvidence('OBSERVED_DEVICE'), true);
    assert.equal(isLiveObservedEvidence('OBSERVED_TARGET_APP'), true);
    assert.equal(isLiveObservedEvidence('STATIC_ANALYSIS'), false);
    assert.equal(isLiveObservedEvidence('TEST_FIXTURE'), false);
    assert.equal(isLiveObservedEvidence('INFERRED'), false);
    assert.equal(isLiveObservedEvidence('USER_IMPORTED'), false);
    assert.equal(isLiveObservedEvidence('UNAVAILABLE'), false);
  });

  it('blocks spoofing static/fixture/inferred records as live observed evidence', () => {
    assert.equal(resolveTruthfulEvidenceType('STATIC_ANALYSIS', 'OBSERVED_DEVICE'), 'STATIC_ANALYSIS');
    assert.equal(resolveTruthfulEvidenceType('TEST_FIXTURE', 'OBSERVED_TARGET_APP'), 'TEST_FIXTURE');
    assert.equal(resolveTruthfulEvidenceType('INFERRED', 'OBSERVED_DEVICE'), 'INFERRED');
    assert.equal(resolveTruthfulEvidenceType('OBSERVED_DEVICE', 'OBSERVED_DEVICE'), 'OBSERVED_DEVICE');

    const item = createLocalEvidenceItem({
      id: 'ev-1',
      sourceType: 'STATIC_ANALYSIS',
      claimedType: 'OBSERVED_DEVICE',
      kind: 'preflight',
      summary: 'Reconstructed preview for user@example.com',
      sha256Hex: 'AB'.repeat(32),
      createdAtMs: 5000,
    });
    assert.equal(item.evidenceType, 'STATIC_ANALYSIS');
    assert.equal(item.summary.includes('user@example.com'), false);
    assert.equal(item.redacted, true);
    assert.equal(item.sha256Hex, 'ab'.repeat(32));
  });

  it('builds bounded, local-only redacted evidence exports and counts by provenance', () => {
    const items = [
      createLocalEvidenceItem({
        id: '1',
        sourceType: 'OBSERVED_DEVICE',
        kind: 'screenshot',
        summary: 'Captured screen frame',
        createdAtMs: 1000,
      }),
      createLocalEvidenceItem({
        id: '2',
        sourceType: 'TEST_FIXTURE',
        kind: 'test_step',
        summary: 'Fixture check with token=abcd1234',
        createdAtMs: 2000,
      }),
      createLocalEvidenceItem({
        id: '3',
        sourceType: 'STATIC_ANALYSIS',
        kind: 'preflight',
        summary: 'Static manifest check',
        createdAtMs: 3000,
      }),
    ];
    const counts = countEvidenceByType(items);
    assert.equal(counts.OBSERVED_DEVICE, 1);
    assert.equal(counts.TEST_FIXTURE, 1);
    assert.equal(counts.STATIC_ANALYSIS, 1);

    const exported = buildBoundedEvidenceExport(items, { maxItems: 2, exportedAtMs: 9000 });
    assert.equal(exported.localOnly, true);
    assert.equal(exported.uploadedToCloud, false);
    assert.equal(exported.truncated, true);
    assert.equal(exported.includedItems, 2);
    assert.equal(exported.totalSourceItems, 3);
    assert.ok(exported.totalRedactions >= 1);
    assert.equal(exported.items[1].summary.includes('abcd1234'), false);
  });

  it('auto-redacts session log entries appended to LocalExecutionSessionStore', () => {
    const store = createLocalExecutionStoreForTesting();
    store.startSession({ sessionId: 'sess-red' });
    store.appendLog({
      level: 'I',
      tag: 'TARGET',
      message: 'Login ok Bearer supersecret123 email=bob@example.org otp=654321',
      evidenceType: 'OBSERVED_TARGET_APP',
    });
    const log = store.getSnapshot().logs[0];
    assert.equal(log.message.includes('supersecret123'), false);
    assert.equal(log.message.includes('bob@example.org'), false);
    assert.equal(log.message.includes('654321'), false);
  });
});
