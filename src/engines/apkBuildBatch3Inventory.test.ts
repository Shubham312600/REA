import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { computeCrc32 } from '../engines/archiveIntegrityEngine';
import {
  classifyApkEntry,
  computeRequiredAlignmentBytes,
  extractApkInventory,
  isSignatureMetaEntry,
  planRebuildEntryManifest,
  reconcileArchiveEntries,
} from '../features/apkBuild/apkInventory';

interface SyntheticEntry {
  name: string;
  data: Buffer;
  store?: boolean;
}

/**
 * Builds a minimal standards-compliant binary ZIP/APK in memory for deterministic tests.
 */
function buildSyntheticZip(entries: SyntheticEntry[]): Uint8Array {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const crc = computeCrc32(uncompressed);
    const method = entry.store ? 0 : 8;
    const compressed = method === 0 ? uncompressed : deflateRawSync(uncompressed);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(uncompressed.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc >>> 0, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(uncompressed.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

const BASE_ENTRIES: SyntheticEntry[] = [
  { name: 'AndroidManifest.xml', data: Buffer.from('axml-manifest-v1') },
  { name: 'resources.arsc', data: Buffer.from('arsc-table-v1'), store: true },
  { name: 'classes2.dex', data: Buffer.from('dex2-v1') },
  { name: 'classes.dex', data: Buffer.from('dex1-v1') },
  { name: 'lib/arm64-v8a/libdemo.so', data: Buffer.from('elf-so-binary'), store: true },
  { name: 'res/layout/activity_main.xml', data: Buffer.from('<LinearLayout/>') },
  { name: 'res/drawable/icon.png', data: Buffer.from('png-bytes'), store: true },
  { name: 'assets/config.json', data: Buffer.from('{"ok":true}') },
  { name: 'META-INF/CERT.RSA', data: Buffer.from('rsa-sig') },
  { name: 'META-INF/CERT.SF', data: Buffer.from('sf-sig') },
  { name: 'META-INF/MANIFEST.MF', data: Buffer.from('mf-sig') },
  { name: 'META-INF/services/com.example.Plugin', data: Buffer.from('com.example.Impl') },
  { name: 'kotlin/kotlin.kotlin_builtins', data: Buffer.from('kt-meta') },
];

describe('APK Build Batch 3: APK Inventory & Entry Classification', () => {
  it('classifies APK entries and alignment requirements accurately', () => {
    assert.equal(classifyApkEntry('AndroidManifest.xml').category, 'MANIFEST');
    assert.equal(classifyApkEntry('resources.arsc').category, 'RESOURCES_ARSC');
    assert.equal(classifyApkEntry('classes.dex').dexIndex, 1);
    assert.equal(classifyApkEntry('classes12.dex').dexIndex, 12);
    assert.equal(classifyApkEntry('lib/arm64-v8a/libfoo.so').abi, 'arm64-v8a');
    assert.equal(isSignatureMetaEntry('META-INF/CERT.RSA'), true);
    assert.equal(isSignatureMetaEntry('META-INF/MANIFEST.MF'), true);
    assert.equal(isSignatureMetaEntry('META-INF/services/com.example.Service'), false);

    assert.equal(computeRequiredAlignmentBytes('NATIVE_LIB', 0, 35), 16384);
    assert.equal(computeRequiredAlignmentBytes('NATIVE_LIB', 0, 34), 4096);
    assert.equal(computeRequiredAlignmentBytes('RESOURCES_ARSC', 0, 35), 4);
    assert.equal(computeRequiredAlignmentBytes('ASSET', 8, 35), 1);
  });

  it('extracts a complete deterministic inventory from a real binary ZIP/APK', async () => {
    const apk = buildSyntheticZip(BASE_ENTRIES);
    const inv = await extractApkInventory(apk, { targetApi: 35 });
    assert.equal(inv.ok, true);
    if (!inv.ok) return;

    assert.equal(inv.entryCount, BASE_ENTRIES.length);
    assert.deepEqual(inv.dexPaths, ['classes.dex', 'classes2.dex']);
    assert.deepEqual(inv.nativeAbis, ['arm64-v8a']);
    assert.equal(inv.signatureMetaPaths.length, 3);
    assert.deepEqual(inv.preservedMetaInfPaths, ['META-INF/services/com.example.Plugin']);
    assert.equal(inv.categoryCounts.MANIFEST, 1);
    assert.equal(inv.categoryCounts.RESOURCES_ARSC, 1);
    assert.equal(inv.categoryCounts.DEX, 2);
    assert.equal(inv.categoryCounts.NATIVE_LIB, 1);
    assert.equal(inv.categoryCounts.META_INF_OTHER, 1);
    assert.equal(inv.categoryCounts.KOTLIN_METADATA, 1);
    assert.equal(inv.inventoryDigestSha256.length, 64);

    const soEntry = inv.entries.find((e) => e.normalizedPath === 'lib/arm64-v8a/libdemo.so');
    assert.equal(soEntry?.requiredAlignmentBytes, 16384);
    assert.equal(soEntry?.isStored, true);

    const truncated = await extractApkInventory(apk.slice(0, 12));
    assert.equal(truncated.ok, false);
  });
});

describe('APK Build Batch 3: Reconciliation & Packaging Plan', () => {
  it('reconciles a rebuilt APK cleanly when only expected signatures are stripped', async () => {
    const baseInv = await extractApkInventory(buildSyntheticZip(BASE_ENTRIES));
    const rebuiltEntries = BASE_ENTRIES
      .filter((e) => !isSignatureMetaEntry(e.name))
      .map((e) =>
        e.name === 'classes.dex' ? { ...e, data: Buffer.from('dex1-v2-patched') } : e,
      );
    const candInv = await extractApkInventory(buildSyntheticZip(rebuiltEntries));
    assert.equal(baseInv.ok && candInv.ok, true);
    if (!baseInv.ok || !candInv.ok) return;

    const report = reconcileArchiveEntries(baseInv, candInv, { expectUnsignedCandidate: true });
    assert.equal(report.reconciled, true);
    assert.deepEqual(report.modifiedPaths, ['classes.dex']);
    assert.equal(report.unexpectedDroppedPaths.length, 0);
    assert.equal(report.unstrippedSignaturePaths.length, 0);
    assert.equal(report.alignmentRegressedPaths.length, 0);
  });

  it('flags unexpected dropped entries, alignment regression, and unstripped signatures', async () => {
    const baseInv = await extractApkInventory(buildSyntheticZip(BASE_ENTRIES));
    const badEntries = BASE_ENTRIES
      .filter((e) => e.name !== 'META-INF/services/com.example.Plugin') // accidentally dropped!
      .map((e) =>
        e.name === 'lib/arm64-v8a/libdemo.so' ? { ...e, store: false } : e, // alignment regression!
      );
    const candInv = await extractApkInventory(buildSyntheticZip(badEntries));
    assert.equal(baseInv.ok && candInv.ok, true);
    if (!baseInv.ok || !candInv.ok) return;

    const report = reconcileArchiveEntries(baseInv, candInv, { expectUnsignedCandidate: true });
    assert.equal(report.reconciled, false);
    assert.deepEqual(report.unexpectedDroppedPaths, ['META-INF/services/com.example.Plugin']);
    assert.deepEqual(report.alignmentRegressedPaths, ['lib/arm64-v8a/libdemo.so']);
    assert.equal(report.unstrippedSignaturePaths.length, 3);
  });

  it('plans verbatim preservation, edited replacements, new entries, and signature stripping', async () => {
    const baseInv = await extractApkInventory(buildSyntheticZip(BASE_ENTRIES));
    assert.equal(baseInv.ok, true);
    if (!baseInv.ok) return;

    const plan = planRebuildEntryManifest(
      baseInv,
      new Set(['res/layout/activity_main.xml', 'assets/new_note.txt']),
      { stripLegacySignatures: true },
    );
    assert.equal(plan.stripCount, 3);
    assert.equal(plan.rebuildCount, 2);
    assert.equal(plan.preserveCount, BASE_ENTRIES.length - 3 - 1);
    assert.deepEqual(plan.newEntryPaths, ['assets/new_note.txt']);
    assert.equal(
      plan.items.find((i) => i.normalizedPath === 'META-INF/services/com.example.Plugin')?.disposition,
      'PRESERVE_VERBATIM',
    );
  });
});
