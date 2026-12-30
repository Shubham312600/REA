import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { packApkArchive } from '../features/apkBuild/apkPackager';
import { extractApkInventory } from '../features/apkBuild/apkInventory';
import { DEX_ENDIAN_CONSTANT, DEX_HEADER_MIN_BYTES, repairDexHeaderChecksums } from '../features/apkBuild/dexVerifier';
import { alignApkArchive } from '../features/apkBuild/zipAligner';
import { verifyBuiltApkIndependently } from '../features/apkBuild/independentApkVerifier';
import { BuildFailureInvestigator } from '../../server/multiAgent/buildFailureInvestigator';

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
  Buffer.from('com.example.rea', 'utf16le').copy(pkg, 12);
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

describe('APK Build Batch 8: Independent 7-Gate APK Verifier', () => {
  it('passes all structural gates yet refuses installableCandidate until signature is verified', async () => {
    const dex1 = await makeDex('035');
    const dex2 = await makeDex('039');
    const packed = await packApkArchive([
      { path: 'AndroidManifest.xml', data: makeAxml() },
      { path: 'resources.arsc', data: makeArsc() },
      { path: 'classes.dex', data: dex1 },
      { path: 'classes2.dex', data: dex2 },
      { path: 'lib/arm64-v8a/libdemo.so', data: new TextEncoder().encode('elf-binary-payload') },
      { path: 'META-INF/services/com.example.Svc', data: new TextEncoder().encode('Impl') },
    ]);
    assert.equal(packed.ok, true);
    if (!packed.ok) return;

    const aligned = await alignApkArchive(packed.apkBytes, { alignNative16Kb: true });
    assert.equal(aligned.ok, true);
    if (!aligned.ok) return;

    const baselineInv = await extractApkInventory(packed.apkBytes);
    assert.equal(baselineInv.ok, true);
    if (!baselineInv.ok) return;

    // Unsigned APK -> NOT installableCandidate
    const unsignedReport = await verifyBuiltApkIndependently(aligned.apkBytes, {
      baselineInventory: baselineInv,
      alignNative16Kb: true,
    });
    assert.equal(unsignedReport.installableCandidate, false);
    assert.equal(unsignedReport.checks.find((c) => c.id === 'ZIP_STRUCTURE')?.passed, true);
    assert.equal(unsignedReport.checks.find((c) => c.id === 'ALIGNMENT')?.passed, true);
    assert.equal(unsignedReport.checks.find((c) => c.id === 'MANIFEST_AXML')?.passed, true);
    assert.equal(unsignedReport.checks.find((c) => c.id === 'RESOURCES_ARSC')?.passed, true);
    assert.equal(unsignedReport.checks.find((c) => c.id === 'DEX_INTEGRITY')?.passed, true);
    assert.equal(unsignedReport.checks.find((c) => c.id === 'APK_SIGNATURE')?.passed, false);

    // Same APK with verified external signature -> installableCandidate = true
    const signedReport = await verifyBuiltApkIndependently(aligned.apkBytes, {
      baselineInventory: baselineInv,
      baselineSignerCertSha256: 'a'.repeat(64),
      alignNative16Kb: true,
      signatureVerification: {
        verified: true,
        signerCertSha256: 'b'.repeat(64),
        schemesVerified: ['v2', 'v3'],
        detail: 'apksigner verified',
      },
    });
    assert.equal(signedReport.allChecksPassed, true);
    assert.equal(signedReport.installableCandidate, true);
    assert.equal(signedReport.signingIdentityChanged, true);
  });

  it('catches corrupt DEX, misaligned native .so, and dropped service entries independently', async () => {
    const validDex = await makeDex('035');
    const badDex = new Uint8Array(validDex);
    badDex[badDex.byteLength - 1] ^= 0xff; // breaks Adler-32 + SHA-1

    const basePacked = await packApkArchive([
      { path: 'AndroidManifest.xml', data: makeAxml() },
      { path: 'resources.arsc', data: makeArsc() },
      { path: 'classes.dex', data: validDex },
      { path: 'lib/arm64-v8a/libdemo.so', data: new TextEncoder().encode('elf-binary') },
      { path: 'META-INF/services/com.example.Svc', data: new TextEncoder().encode('Impl') },
    ]);
    assert.equal(basePacked.ok, true);
    if (!basePacked.ok) return;
    const baseInv = await extractApkInventory(basePacked.apkBytes);
    assert.equal(baseInv.ok, true);
    if (!baseInv.ok) return;

    const brokenPacked = await packApkArchive([
      { path: 'AndroidManifest.xml', data: makeAxml() },
      { path: 'resources.arsc', data: makeArsc() },
      { path: 'classes.dex', data: badDex },
      { path: 'lib/arm64-v8a/libdemo.so', data: new TextEncoder().encode('elf-binary') },
      // META-INF/services/com.example.Svc intentionally dropped
    ]);
    assert.equal(brokenPacked.ok, true);
    if (!brokenPacked.ok) return;

    const report = await verifyBuiltApkIndependently(brokenPacked.apkBytes, {
      baselineInventory: baseInv,
      alignNative16Kb: true,
      signatureVerification: { verified: true, signerCertSha256: 'b'.repeat(64), schemesVerified: ['v2'], detail: 'ok' },
    });
    assert.equal(report.installableCandidate, false);
    assert.equal(report.checks.find((c) => c.id === 'INVENTORY_RECONCILIATION')?.passed, false);
    assert.equal(report.checks.find((c) => c.id === 'ALIGNMENT')?.passed, false);
    assert.equal(report.checks.find((c) => c.id === 'DEX_INTEGRITY')?.passed, false);
  });
});

describe('APK Build Batch 8: Android Compiler Error Diagnostics', () => {
  it('classifies Android compiler error logs accurately and extracts APK artifact paths', () => {
    const inv = new BuildFailureInvestigator();
    const cases: Array<{ log: string; expected: string; expectedPath?: string }> = [
      {
        log: 'ERROR: aapt2 failed linking resources.arsc in res/values/strings.xml',
        expected: 'aapt2_link',
        expectedPath: 'res/values/strings.xml',
      },
      {
        log: 'smali/com/example/Main.smali: error: no viable alternative at input',
        expected: 'smali_syntax',
        expectedPath: 'smali/com/example/Main.smali',
      },
      {
        log: 'DEX_ADLER32_MISMATCH in classes2.dex during verifyDexSet',
        expected: 'dex_verification',
        expectedPath: 'classes2.dex',
      },
      {
        log: 'ALIGNMENT_VERIFICATION_FAILED: 16 KiB page alignment failed',
        expected: 'zipalign',
      },
      {
        log: 'UNBALANCED_XML_ELEMENTS in AndroidManifest.xml',
        expected: 'manifest_invalid',
        expectedPath: 'AndroidManifest.xml',
      },
      {
        log: 'error: resource string/missing_title not found in res/layout/main.xml',
        expected: 'missing_resource',
      },
      {
        log: 'java.lang.OutOfMemoryError: DEX heap exhausted (>65536 methods)',
        expected: 'oom_dex',
      },
      {
        log: 'D8: Error: Invoke-customs are only supported starting with Android O (--min-api 26)',
        expected: 'd8_desugar',
      },
    ];

    for (const c of cases) {
      const report = inv.investigate({
        ownerId: 'owner_1',
        command: 'rea-build',
        rawLog: c.log,
      });
      assert.equal(report.failureClass, c.expected, `Failed classifying: ${c.log}`);
      assert.equal(report.verified, false);
      if (c.expectedPath) {
        assert.ok(report.linkedSymbolsOrPaths.includes(c.expectedPath));
      }
    }
  });
});
