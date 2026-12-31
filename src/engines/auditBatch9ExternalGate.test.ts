import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BATCH9_REPORT_SCHEMA,
  buildBatch9AcceptanceReport,
  validateExternalEvidenceRecord,
} from '../../scripts/verify-external-batch9.mjs';

describe('External Batch 9 — Truthful Acceptance Gate Runner & Evidence Validator', () => {
  it('reports BLOCKED/NOT_RUN honestly inside this container and holds releaseDecision at NO-GO', () => {
    const out = execFileSync(process.execPath, ['scripts/verify-external-batch9.mjs', '--dry-run', '--json'], {
      encoding: 'utf8',
    });
    const report = JSON.parse(out) as {
      schema: string;
      releaseDecision: string;
      gates: Array<{ id: string; status: string }>;
      pendingGates: string[];
    };
    assert.equal(report.schema, BATCH9_REPORT_SCHEMA);
    assert.equal(report.releaseDecision, 'NO-GO');
    assert.equal(report.gates.length, 3);
    assert.ok(report.pendingGates.length >= 1);
    for (const gate of report.gates) {
      assert.ok(gate.status === 'BLOCKED' || gate.status === 'NOT_RUN');
    }
  });

  it('rejects fabricated physical device passes and forbidden secret keys while accepting complete real evidence', () => {
    const secretHit = validateExternalEvidenceRecord({
      evidenceId: 'ev_secret',
      tier: 'LOCAL_CONTAINER',
      status: 'PASS',
      source: 'CI_RUNNER',
      keystorePassword: 'nope',
      observedAtIso: '2026-12-31T00:00:00.000Z',
    });
    assert.equal(secretHit.ok, false);

    const fakeDevice = validateExternalEvidenceRecord({
      evidenceId: 'ev_fake_dev',
      tier: 'PHYSICAL_DEVICE_ANDROID_12_16',
      status: 'PASS',
      source: 'STATIC_TOOL',
      deviceApiLevel: 35,
      outputSha256Hex: 'a'.repeat(64),
      observedAtIso: '2026-12-31T00:00:00.000Z',
    });
    assert.equal(fakeDevice.ok, false);

    const ready = buildBatch9AcceptanceReport({
      envCaps: {
        hasGitDir: false,
        dockerAvailable: false,
        adbAvailable: false,
        connectedAndroidDeviceCount: 0,
        workerUrlConfigured: false,
        workerTokenConfigured: false,
      },
      evidenceRecords: [
        {
          evidenceId: 'ev_ci_worker',
          tier: 'LOCAL_CONTAINER',
          checkName: 'worker_health_smoke',
          status: 'PASS',
          source: 'CI_RUNNER',
          outputSha256Hex: 'a'.repeat(64),
          observedAtIso: '2026-12-31T00:00:00.000Z',
        },
        {
          evidenceId: 'ev_pixel',
          tier: 'PHYSICAL_DEVICE_ANDROID_12_16',
          checkName: 'android_12_16_matrix',
          status: 'PASS',
          source: 'OBSERVED_DEVICE',
          deviceApiLevel: 35,
          outputSha256Hex: 'a'.repeat(64),
          observedAtIso: '2026-12-31T00:00:00.000Z',
        },
      ],
    });
    assert.equal(ready.releaseDecision, 'READY_FOR_OWNER_REVIEW');
    assert.equal(ready.pendingGates.length, 0);
  });

  it('exits non-zero under --require-go when external gates are pending', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-batch9-'));
    const emptyFile = path.join(tmpDir, 'evidence.json');
    try {
      fs.writeFileSync(emptyFile, '[]', 'utf8');
      let exitedWith = 0;
      try {
        execFileSync(
          process.execPath,
          ['scripts/verify-external-batch9.mjs', '--evidence-file', emptyFile, '--require-go'],
          { stdio: 'pipe' },
        );
      } catch (err) {
        exitedWith = (err as { status?: number }).status ?? 1;
      }
      assert.equal(exitedWith, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
