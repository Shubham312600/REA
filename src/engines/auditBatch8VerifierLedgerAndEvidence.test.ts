import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { extractApkInventory } from '../features/apkBuild/apkInventory';
import { packApkArchive } from '../features/apkBuild/apkPackager';
import { sha256HexBytes } from '../features/apkBuild/buildContracts';
import {
  COMPLETENESS_LEDGER_SCHEMA,
  DECOMPILATION_PROVIDER_REGISTRY,
  buildDecompilationCompletenessLedger,
} from '../features/apkBuild/decompilationCompletenessLedger';
import {
  DEX_ENDIAN_CONSTANT,
  DEX_HEADER_MIN_BYTES,
  repairDexHeaderChecksums,
} from '../features/apkBuild/dexVerifier';
import { verifyBuiltApkIndependently } from '../features/apkBuild/independentApkVerifier';
import {
  buildReleaseEvidenceMatrix,
  validateRuntimeEvidenceRecord,
} from '../features/apkBuild/runtimeTestPlan';
import { alignApkArchive } from '../features/apkBuild/zipAligner';

function makeStringPool(strings: string[]): Buffer {
  const items = strings.map((s) => {
    const utf8 = Buffer.from(s, 'utf8');
    return Buffer.concat([Buffer.from([s.length, utf8.length]), utf8, Buffer.from([0])]);
  });
  const offsets: number[] = [];
  let cursor = 0;
  for (const item of items) {
    offsets.push(cursor);
    cursor += item.length;
  }
  const strData = Buffer.concat(items);
  const pad = (4 - (strData.length % 4)) % 4;
  const stringsStart = 28 + offsets.length * 4;
  const chunkSize = stringsStart + strData.length + pad;
  const out = Buffer.alloc(chunkSize);
  out.writeUInt16LE(0x0001, 0);
  out.writeUInt16LE(28, 2);
  out.writeUInt32LE(chunkSize, 4);
  out.writeUInt32LE(strings.length, 8);
  out.writeUInt32LE(1 << 8, 16);
  out.writeUInt32LE(stringsStart, 20);
  offsets.forEach((off, idx) => out.writeUInt32LE(off, 28 + idx * 4));
  strData.copy(out, stringsStart);
  return out;
}

function makeAxml(): Uint8Array {
  const pool = makeStringPool(['android', 'manifest']);
  const chunk = (type: number, size: number) => {
    const b = Buffer.alloc(size);
    b.writeUInt16LE(type, 0);
    b.writeUInt16LE(16, 2);
    b.writeUInt32LE(size, 4);
    return b;
  };
  const body = Buffer.concat([pool, chunk(0x0100, 24), chunk(0x0102, 36), chunk(0x0103, 24), chunk(0x0101, 24)]);
  const root = Buffer.alloc(8);
  root.writeUInt16LE(0x0003, 0);
  root.writeUInt16LE(8, 2);
  root.writeUInt32LE(8 + body.length, 4);
  return new Uint8Array(Buffer.concat([root, body]));
}

function makeArsc(): Uint8Array {
  const pool = makeStringPool(['app_name']);
  const pkg = Buffer.alloc(288);
  pkg.writeUInt16LE(0x0200, 0);
  pkg.writeUInt16LE(288, 2);
  pkg.writeUInt32LE(288, 4);
  pkg.writeUInt32LE(0x7f, 8);
  Buffer.from('com.example.batch8', 'utf16le').copy(pkg, 12);
  const body = Buffer.concat([pool, pkg]);
  const root = Buffer.alloc(12);
  root.writeUInt16LE(0x0002, 0);
  root.writeUInt16LE(12, 2);
  root.writeUInt32LE(12 + body.length, 4);
  root.writeUInt32LE(1, 8);
  return new Uint8Array(Buffer.concat([root, body]));
}

async function makeDex(version = '035'): Promise<Uint8Array> {
  const total = DEX_HEADER_MIN_BYTES + 32 + 16;
  const buf = new Uint8Array(total);
  buf[0] = 0x64;
  buf[1] = 0x65;
  buf[2] = 0x78;
  buf[3] = 0x0a;
  buf[4] = version.charCodeAt(0);
  buf[5] = version.charCodeAt(1);
  buf[6] = version.charCodeAt(2);
  const v = new DataView(buf.buffer);
  v.setUint32(32, total, true);
  v.setUint32(36, DEX_HEADER_MIN_BYTES, true);
  v.setUint32(40, DEX_ENDIAN_CONSTANT, true);
  v.setUint32(96, 1, true);
  v.setUint32(100, DEX_HEADER_MIN_BYTES, true);
  v.setUint32(104, 16, true);
  v.setUint32(108, DEX_HEADER_MIN_BYTES + 32, true);
  return repairDexHeaderChecksums(buf);
}

function makeElfHeader(eiClass: 1 | 2, eMachine: number): Uint8Array {
  const b = new Uint8Array(64);
  b[0] = 0x7f;
  b[1] = 0x45;
  b[2] = 0x4c;
  b[3] = 0x46;
  b[4] = eiClass;
  b[5] = 1; // little-endian
  const v = new DataView(b.buffer);
  v.setUint16(18, eMachine, true);
  return b;
}

describe('Autonomous Rebuild Audit Remediation — Batch 8 (Verifier, Completeness Ledger & Runtime Evidence)', () => {
  it('validates output SHA-256 digest, native ELF ABI match, DEX continuity, and signature hygiene', async () => {
    const dex1 = await makeDex('035');
    const dex3 = await makeDex('039');
    const rawZipBytes = zipSync(
      {
        'AndroidManifest.xml': makeAxml(),
        'resources.arsc': makeArsc(),
        'classes.dex': dex1,
        'classes3.dex': dex3, // intentional gap at classes2.dex
        'lib/arm64-v8a/libgood.so': makeElfHeader(2, 183),
        'lib/arm64-v8a/libwrongabi.so': makeElfHeader(1, 40), // EM_ARM inside arm64-v8a
        'META-INF/CERT.SF': new TextEncoder().encode('orphaned'), // intentionally retained
      },
      { level: 0 },
    );

    const aligned = await alignApkArchive(rawZipBytes, { alignNative16Kb: true });
    assert.equal(aligned.ok, true);
    if (!aligned.ok) return;

    const actualSha = await sha256HexBytes(aligned.apkBytes);

    const strictFail = await verifyBuiltApkIndependently(aligned.apkBytes, {
      alignNative16Kb: true,
      expectedOutputSha256: '0'.repeat(64),
      failOnCorruptNativeElf: true,
      enforceSignatureHygiene: true,
      signatureVerification: {
        verified: true,
        signerCertSha256: 'c'.repeat(64),
        schemesVerified: ['v2', 'v3'],
        detail: 'verified',
      },
    });
    assert.equal(strictFail.outputSha256Hex, actualSha);
    assert.equal(strictFail.installableCandidate, false);
    assert.equal(strictFail.checks.find((c) => c.id === 'OUTPUT_DIGEST_MATCH')?.passed, false);
    assert.equal(strictFail.checks.find((c) => c.id === 'NATIVE_ELF_INTEGRITY')?.passed, false);
    assert.equal(strictFail.checks.find((c) => c.id === 'SIGNATURE_HYGIENE')?.passed, false);
    assert.deepEqual(strictFail.nativeLibrariesSummary?.abiMismatchPaths, ['lib/arm64-v8a/libwrongabi.so']);
    assert.equal(strictFail.dexContinuitySummary?.isContiguous, false);
    assert.deepEqual(strictFail.dexContinuitySummary?.missingIndices, [2]);
    assert.equal(strictFail.signatureHygiene?.orphanedSignatureFiles, true);
    assert.ok(strictFail.evidenceMap?.OUTPUT_DIGEST_MATCH);

    // Clean APK with matching SHA-256 passes all strict gates
    const cleanPacked = await packApkArchive([
      { path: 'AndroidManifest.xml', data: makeAxml() },
      { path: 'resources.arsc', data: makeArsc() },
      { path: 'classes.dex', data: dex1 },
      { path: 'lib/arm64-v8a/libgood.so', data: makeElfHeader(2, 183) },
    ]);
    assert.equal(cleanPacked.ok, true);
    if (!cleanPacked.ok) return;
    const cleanAligned = await alignApkArchive(cleanPacked.apkBytes, { alignNative16Kb: true });
    assert.equal(cleanAligned.ok, true);
    if (!cleanAligned.ok) return;
    const cleanSha = await sha256HexBytes(cleanAligned.apkBytes);

    const strictPass = await verifyBuiltApkIndependently(cleanAligned.apkBytes, {
      alignNative16Kb: true,
      expectedOutputSha256: cleanSha,
      failOnCorruptNativeElf: true,
      enforceSignatureHygiene: true,
      signatureVerification: {
        verified: true,
        signerCertSha256: 'c'.repeat(64),
        schemesVerified: ['v2', 'v3'],
        detail: 'verified',
      },
    });
    assert.equal(strictPass.allChecksPassed, true);
    assert.equal(strictPass.installableCandidate, true);
    assert.equal(strictPass.checks.length, 10);
  });

  it('builds an honest per-entry decompilation completeness ledger and APK compatibility profile', async () => {
    const dex1 = await makeDex('035');
    const dex2 = await makeDex('039');
    const rawLedgerZip = zipSync(
      {
        'AndroidManifest.xml': makeAxml(),
        'resources.arsc': makeArsc(),
        'classes.dex': dex1,
        'classes2.dex': dex2,
        'res/layout/main.xml': makeAxml(),
        'lib/arm64-v8a/libnative.so': makeElfHeader(2, 183),
        'META-INF/CERT.RSA': new TextEncoder().encode('sig'),
        'custom.opaque': new TextEncoder().encode('binary'),
      },
      { level: 0 },
    );

    const inv = await extractApkInventory(rawLedgerZip);
    assert.equal(inv.ok, true);
    if (!inv.ok) return;

    const ledger = buildDecompilationCompletenessLedger({
      projectId: 'proj-ledger',
      sourceApkSha256: 'a'.repeat(64),
      inventory: inv,
      inputFormat: 'apks',
      decodedPaths: ['AndroidManifest.xml', 'classes.dex', 'res/layout/main.xml'],
      partiallyDecodedPaths: ['classes2.dex'],
      inspectedNativePaths: ['lib/arm64-v8a/libnative.so'],
      dexVersions: ['035', '039'],
      obfuscationIndicators: ['short_class_names'],
      signingSchemesObserved: ['v2', 'v3'],
      signerCertSha256: 'b'.repeat(64),
    });

    assert.equal(ledger.schema, COMPLETENESS_LEDGER_SCHEMA);
    assert.equal(ledger.isFullOriginalSourceRecovered, false);
    assert.equal(ledger.reconstructedJavaIsPseudocode, true);
    assert.equal(ledger.overallLabel, 'INCOMPLETE_WITH_UNSUPPORTED');
    assert.equal(ledger.counts.archiveEntryCount, 8);
    assert.equal(ledger.counts.decodedCount, 3);
    assert.equal(ledger.counts.partiallyDecodedCount, 2); // classes2.dex + libnative.so
    assert.equal(ledger.counts.unsupportedCount, 1); // custom.opaque
    assert.equal(ledger.compatibilityProfile.isMultidex, true);
    assert.equal(ledger.compatibilityProfile.inputFormat, 'apks');
    assert.deepEqual(ledger.compatibilityProfile.nativeAbis, ['arm64-v8a']);
    assert.ok(DECOMPILATION_PROVIDER_REGISTRY.length >= 6);
    assert.equal(
      ledger.entries.find((e) => e.normalizedPath === 'META-INF/CERT.RSA')?.editability,
      'READ_ONLY_SIGNATURE',
    );
    assert.equal(
      ledger.entries.find((e) => e.normalizedPath === 'custom.opaque')?.status,
      'UNSUPPORTED',
    );
  });

  it('rejects fabricated physical device PASS evidence and keeps releaseDecision NO-GO without CI + device proof', () => {
    const fakePhysical = validateRuntimeEvidenceRecord({
      evidenceId: 'ev_fake',
      tier: 'PHYSICAL_DEVICE_ANDROID_12_16',
      checkName: 'cold_start',
      status: 'PASS',
      source: 'STATIC_TOOL',
      outputSha256Hex: 'a'.repeat(64),
      deviceApiLevel: 35,
      deviceModelLabel: 'Pixel',
      observedAtIso: '2026-12-31T00:00:00.000Z',
      detail: 'Should fail because source is STATIC_TOOL',
    });
    assert.equal(fakePhysical.ok, false);

    const badApi = validateRuntimeEvidenceRecord({
      evidenceId: 'ev_old_api',
      tier: 'PHYSICAL_DEVICE_ANDROID_12_16',
      checkName: 'cold_start',
      status: 'PASS',
      source: 'OBSERVED_DEVICE',
      outputSha256Hex: 'a'.repeat(64),
      deviceApiLevel: 29, // Android 10, outside 12-16
      deviceModelLabel: 'OldPhone',
      observedAtIso: '2026-12-31T00:00:00.000Z',
      detail: 'Outside API 31-36 range',
    });
    assert.equal(badApi.ok, false);

    const staticOnlyMatrix = buildReleaseEvidenceMatrix([
      {
        evidenceId: 'ev_static',
        tier: 'STATIC_ONLY',
        checkName: 'unit_tests',
        status: 'PASS',
        source: 'STATIC_TOOL',
        outputSha256Hex: 'a'.repeat(64),
        deviceApiLevel: null,
        deviceModelLabel: null,
        observedAtIso: '2026-12-31T00:00:00.000Z',
        detail: 'Passed with token ghp_1234567890abcdefghijklmnop12345',
      },
    ]);
    assert.equal(staticOnlyMatrix.releaseDecision, 'NO-GO');
    assert.equal(staticOnlyMatrix.hasVerifiedExternalCi, false);
    assert.equal(staticOnlyMatrix.hasVerifiedPhysicalAndroid12To16, false);

    const redacted = validateRuntimeEvidenceRecord({
      evidenceId: 'ev_redact',
      tier: 'STATIC_ONLY',
      checkName: 'lint',
      status: 'PASS',
      source: 'STATIC_TOOL',
      outputSha256Hex: null,
      deviceApiLevel: null,
      deviceModelLabel: null,
      observedAtIso: '2026-12-31T00:00:00.000Z',
      detail: 'Bearer abcdefghijklmnopqrstuvwxyz123456',
    });
    assert.equal(redacted.ok, true);
    if (redacted.ok) {
      assert.doesNotMatch(redacted.sanitized.detail, /abcdefghijklmnopqrstuvwxyz/);
    }

    const readyMatrix = buildReleaseEvidenceMatrix([
      {
        evidenceId: 'ev_ci',
        tier: 'LOCAL_CONTAINER',
        checkName: 'docker_smoke',
        status: 'PASS',
        source: 'CI_RUNNER',
        outputSha256Hex: 'a'.repeat(64),
        deviceApiLevel: null,
        deviceModelLabel: null,
        observedAtIso: '2026-12-31T00:00:00.000Z',
        detail: 'GitHub Actions worker smoke passed',
      },
      {
        evidenceId: 'ev_device',
        tier: 'PHYSICAL_DEVICE_ANDROID_12_16',
        checkName: 'install_launch_smoke',
        status: 'PASS',
        source: 'OBSERVED_DEVICE',
        outputSha256Hex: 'a'.repeat(64),
        deviceApiLevel: 35,
        deviceModelLabel: 'Pixel 8',
        observedAtIso: '2026-12-31T00:00:00.000Z',
        detail: 'Observed clean cold start',
      },
    ]);
    assert.equal(readyMatrix.releaseDecision, 'READY_FOR_OWNER_REVIEW');
  });
});
