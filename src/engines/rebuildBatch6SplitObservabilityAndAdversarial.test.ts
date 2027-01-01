import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { buildSplitDeliveryManifest } from '../../server/rebuild/splitApkPackager.ts';
import { computeRebuildObservabilitySnapshot } from '../../server/multiAgent/rebuildObservability.ts';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';
import {
  buildDecompilationCompletenessLedger,
  recordEntryDecodeFailures,
} from '../features/apkBuild/decompilationCompletenessLedger.ts';
import type { ApkInventorySuccess } from '../features/apkBuild/apkInventory.ts';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const CERT_1 = 'c'.repeat(64);
const CERT_2 = 'd'.repeat(64);

describe('Rebuild Batch 6 — Split APKs, Completeness Ledger Wiring, Observability, CI Emulator & Adversarial Gate', () => {
  it('validates split-APK sets, rejects .aab direct install, and enforces signer/package consistency', () => {
    const valid = buildSplitDeliveryManifest([
      {
        fileName: 'split_config.arm64_v8a.apk',
        role: 'config_abi',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_B,
        byteSize: 2048,
        signerCertSha256: CERT_1,
      },
      {
        fileName: 'base.apk',
        role: 'base',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_A,
        byteSize: 4096,
        signerCertSha256: CERT_1,
      },
    ]);
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.manifest.signedConsistent, true);
      assert.equal(valid.manifest.installableDirectly, true);
      assert.equal(valid.manifest.entries[0]?.fileName, 'base.apk');
      assert.deepEqual(valid.manifest.adbInstallMultipleArgs, [
        'install-multiple',
        '-r',
        'base.apk',
        'split_config.arm64_v8a.apk',
      ]);
    }

    // Reject .aab direct install honestly
    const aab = buildSplitDeliveryManifest([
      {
        fileName: 'app-release.aab',
        role: 'base',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_A,
        byteSize: 4096,
        signerCertSha256: CERT_1,
      },
    ]);
    assert.equal(aab.ok, false);
    if (!aab.ok) assert.equal(aab.code, 'AAB_DIRECT_INSTALL_UNSUPPORTED');

    // Reject signer mismatch
    const badSigner = buildSplitDeliveryManifest([
      {
        fileName: 'base.apk',
        role: 'base',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_A,
        byteSize: 4096,
        signerCertSha256: CERT_1,
      },
      {
        fileName: 'split_feature.apk',
        role: 'feature',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_B,
        byteSize: 1024,
        signerCertSha256: CERT_2,
      },
    ]);
    assert.equal(badSigner.ok, false);
    if (!badSigner.ok) assert.equal(badSigner.code, 'SPLIT_SIGNER_MISMATCH');

    // Reject missing base.apk and path traversal filenames
    const missingBase = buildSplitDeliveryManifest([
      {
        fileName: 'split_config.en.apk',
        role: 'config_lang',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_B,
        byteSize: 512,
        signerCertSha256: CERT_1,
      },
    ]);
    assert.equal(missingBase.ok, false);
    if (!missingBase.ok) assert.equal(missingBase.code, 'MISSING_BASE_APK');

    const traversal = buildSplitDeliveryManifest([
      {
        fileName: '../evil.apk',
        role: 'base',
        packageName: 'com.example.app',
        versionCode: 42,
        sha256Hex: HASH_A,
        byteSize: 512,
        signerCertSha256: CERT_1,
      },
    ]);
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.code, 'INVALID_SPLIT_FILENAME');
  });

  it('wires real per-file decode failures into decompilationCompletenessLedger truthfully', () => {
    const inventory: ApkInventorySuccess = {
      ok: true,
      archiveByteSize: 1000,
      entryCount: 2,
      totalUncompressedSize: 2000,
      dexPaths: ['classes.dex'],
      nativeAbis: [],
      categoryCounts: {
        MANIFEST: 1,
        DEX: 1,
        RESOURCES_ARSC: 0,
        RES_XML: 0,
        RES_OTHER: 0,
        NATIVE_LIB: 0,
        ASSET: 0,
        SIGNATURE_META: 0,
        META_INF_OTHER: 0,
        KOTLIN_METADATA: 0,
        OTHER: 0,
      },
      entries: [
        {
          rawPath: 'AndroidManifest.xml',
          normalizedPath: 'AndroidManifest.xml',
          compressedSize: 100,
          uncompressedSize: 200,
          compressionMethod: 8,
          crc32: 1,
          category: 'MANIFEST',
          isDirectory: false,
        },
        {
          rawPath: 'classes.dex',
          normalizedPath: 'classes.dex',
          compressedSize: 400,
          uncompressedSize: 800,
          compressionMethod: 8,
          crc32: 2,
          category: 'DEX',
          isDirectory: false,
        },
      ],
      warnings: [],
    };

    const initial = buildDecompilationCompletenessLedger({
      projectId: 'proj-ledger',
      sourceApkSha256: HASH_A,
      inventory,
      decodedPaths: ['AndroidManifest.xml', 'classes.dex'],
    });
    assert.equal(initial.counts.decodedCount, 2);

    const updated = recordEntryDecodeFailures(initial, [
      {
        normalizedPath: 'classes.dex',
        severity: 'unsupported',
        reason: 'Encrypted DEX container header detected (packer protection).',
      },
    ]);
    assert.equal(updated.counts.decodedCount, 1);
    assert.equal(updated.counts.unsupportedCount, 1);
    assert.equal(updated.overallLabel, 'INCOMPLETE_WITH_UNSUPPORTED');
    assert.equal(updated.isFullOriginalSourceRecovered, false);
    assert.match(updated.summary, /1 decode failure/);
  });

  it('computes secret-free observability alerts for stuck dispatch, stale heartbeat, backlog, and dead-letter', async () => {
    const now = 1_700_001_000_000;
    const svc = createSharedApkRebuildService({ clock: () => now - 300_000, maxRetriesDefault: 0 });
    const j1 = await svc.startApkRebuild(
      { projectId: 'p1', sourceApkSha256: HASH_A, idempotencyKey: 'obs_1', initiatedBy: 'ui' },
      'tenant_alice',
    );
    const j2 = await svc.startApkRebuild(
      { projectId: 'p1', sourceApkSha256: HASH_B, idempotencyKey: 'obs_2', initiatedBy: 'chat_ai' },
      'tenant_alice',
    );
    assert.equal(j1.ok && j2.ok, true);
    if (!j1.ok || !j2.ok) return;

    svc.recordApkRebuildProgress(j2.data.build.buildId, 'tenant_alice', { status: 'RUNNING' });

    const snap = computeRebuildObservabilitySnapshot(
      svc.listApkRebuilds('tenant_alice'),
      now,
      { outboxBacklogWarnCount: 1 },
    );
    assert.equal(snap.releaseDecision, 'NO-GO');
    assert.equal(snap.totalJobs, 2);
    assert.equal(snap.stuckDispatchCount, 1);
    assert.equal(snap.staleHeartbeatCount, 1);
    assert.ok(snap.alerts.some((a) => a.code === 'STUCK_DISPATCH'));
    assert.ok(snap.alerts.some((a) => a.code === 'STALE_HEARTBEAT'));
    assert.ok(snap.alerts.some((a) => a.code === 'OUTBOX_BACKLOG'));
  });

  it('confirms CI emulator smoke-test lane and adversarial security posture invariants', () => {
    const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
    assert.match(ci, /android-emulator-smoke:/);
    assert.match(ci, /reactivecircus\/android-emulator-runner@v2/);
    assert.match(ci, /script:\s+bash \/tmp\/rea-emulator-smoke\.sh/);
    assert.match(ci, /adb install -r/);
    assert.match(ci, /FATAL EXCEPTION/);

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /app\.get\('\/api\/rebuild-jobs-metrics'/);

    const dockerfile = fs.readFileSync('server/rebuild/Dockerfile', 'utf8');
    assert.doesNotMatch(dockerfile, /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/);
    assert.doesNotMatch(dockerfile, /password=/i);
  });
});
