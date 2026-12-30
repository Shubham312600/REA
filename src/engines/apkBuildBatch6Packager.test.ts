import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import {
  extractRawApkEntries,
  packApkArchive,
  repackageApkWithOverlays,
  resolveEntryCompressionMethod,
  validateSplitSetForPackaging,
} from '../features/apkBuild/apkPackager';
import { extractApkInventory } from '../features/apkBuild/apkInventory';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe('APK Build Batch 6: Real In-Process Deterministic APK Packager', () => {
  it('enforces STORE compression for resources.arsc and native .so libraries', () => {
    assert.equal(resolveEntryCompressionMethod('resources.arsc', 'DEFLATE'), 0);
    assert.equal(resolveEntryCompressionMethod('lib/arm64-v8a/libdemo.so', 'DEFLATE'), 0);
    assert.equal(resolveEntryCompressionMethod('res/drawable/logo.png', 'AUTO'), 0);
    assert.equal(resolveEntryCompressionMethod('classes.dex', 'AUTO'), 8);
    assert.equal(resolveEntryCompressionMethod('assets/config.json', 'STORE'), 0);
  });

  it('packs reproducibly, strips legacy signatures, preserves META-INF/services, and round-trips via fflate', async () => {
    const inputs = [
      { path: 'AndroidManifest.xml', data: enc('manifest-binary-payload-'.repeat(8)) },
      { path: 'resources.arsc', data: enc('arsc-table-bytes') },
      { path: 'classes.dex', data: enc('dex-code-section-'.repeat(16)) },
      { path: 'lib/arm64-v8a/libnative.so', data: enc('elf-shared-object-'.repeat(10)) },
      { path: 'assets/data.json', data: enc('{"hello":"world"}') },
      { path: 'META-INF/services/com.example.Svc', data: enc('com.example.SvcImpl') },
      { path: 'META-INF/CERT.RSA', data: enc('old-rsa-signature') },
      { path: 'META-INF/CERT.SF', data: enc('old-sf-signature') },
      { path: 'META-INF/MANIFEST.MF', data: enc('old-manifest-mf') },
    ];

    const pack1 = await packApkArchive(inputs);
    const pack2 = await packApkArchive([...inputs].reverse());
    assert.equal(pack1.ok && pack2.ok, true);
    if (!pack1.ok || !pack2.ok) return;

    // Reproducible byte-for-byte SHA-256 regardless of input order
    assert.equal(pack1.sha256Hex, pack2.sha256Hex);
    assert.equal(pack1.entryCount, 6);
    assert.deepEqual(pack1.strippedSignaturePaths, [
      'META-INF/CERT.RSA',
      'META-INF/CERT.SF',
      'META-INF/MANIFEST.MF',
    ]);

    const inv = await extractApkInventory(pack1.apkBytes);
    assert.equal(inv.ok, true);
    if (!inv.ok) return;
    assert.equal(inv.entries.find((e) => e.normalizedPath === 'resources.arsc')?.isStored, true);
    assert.equal(inv.entries.find((e) => e.normalizedPath === 'lib/arm64-v8a/libnative.so')?.isStored, true);
    assert.equal(inv.signatureMetaPaths.length, 0);
    assert.deepEqual(inv.preservedMetaInfPaths, ['META-INF/services/com.example.Svc']);

    // Verify independent third-party extraction (fflate unzipSync) succeeds identically
    const unzipped = unzipSync(pack1.apkBytes);
    assert.equal(dec(unzipped['META-INF/services/com.example.Svc']), 'com.example.SvcImpl');
    assert.equal(dec(unzipped['assets/data.json']), '{"hello":"world"}');
  });

  it('rejects empty archives, duplicate paths, and path traversal attempts', async () => {
    const empty = await packApkArchive([]);
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.code, 'EMPTY_ARCHIVE');

    const dup = await packApkArchive([
      { path: 'classes.dex', data: enc('a') },
      { path: 'classes.dex', data: enc('b') },
    ]);
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.code, 'DUPLICATE_ENTRY');

    const bad = await packApkArchive([{ path: '../escape.dex', data: enc('x') }]);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.code, 'INVALID_ENTRY_PATH');
  });

  it('repackages a real source APK with overlays and passes baseline reconciliation', async () => {
    const orig = await packApkArchive(
      [
        { path: 'AndroidManifest.xml', data: enc('manifest-v1-'.repeat(6)) },
        { path: 'resources.arsc', data: enc('arsc-v1') },
        { path: 'classes.dex', data: enc('dex-v1-'.repeat(12)) },
        { path: 'lib/arm64-v8a/libfoo.so', data: enc('native-lib-v1') },
        { path: 'META-INF/services/com.example.Provider', data: enc('Impl') },
        { path: 'META-INF/CERT.RSA', data: enc('legacy-sig') },
      ],
      { stripLegacySignatures: false },
    );
    assert.equal(orig.ok, true);
    if (!orig.ok) return;

    const extracted = extractRawApkEntries(orig.apkBytes);
    assert.equal(extracted.ok, true);
    if (!extracted.ok) return;
    assert.equal(extracted.entries.length, 6);

    const repacked = await repackageApkWithOverlays(orig.apkBytes, [
      { path: 'classes.dex', data: enc('dex-v2-patched-'.repeat(12)) },
      { path: 'assets/patch_note.txt', data: enc('patched') },
    ]);
    assert.equal(repacked.ok, true);
    if (!repacked.ok) return;

    assert.equal(repacked.reconciliation.reconciled, true);
    assert.deepEqual(repacked.reconciliation.modifiedPaths, ['classes.dex']);
    assert.deepEqual(repacked.reconciliation.addedPaths, ['assets/patch_note.txt']);
    assert.deepEqual(repacked.reconciliation.removedPaths, ['META-INF/CERT.RSA']);
    assert.equal(repacked.reconciliation.unexpectedDroppedPaths.length, 0);
  });
});

describe('APK Build Batch 6: Split APK Consistency Check', () => {
  it('accepts consistent split sets and blocks missing base or metadata mismatches', () => {
    const ok = validateSplitSetForPackaging([
      {
        archiveEntryName: 'base.apk',
        splitIdentifier: 'base',
        isBase: true,
        packageName: 'com.example.app',
        versionCode: 42,
        signingBlockSha256: 'abc123',
      },
      {
        archiveEntryName: 'split_config.arm64_v8a.apk',
        splitIdentifier: 'config.arm64_v8a',
        isBase: false,
        packageName: 'com.example.app',
        versionCode: 42,
        signingBlockSha256: 'abc123',
      },
    ]);
    assert.equal(ok.ok, true);

    const noBase = validateSplitSetForPackaging([
      {
        archiveEntryName: 'split_config.en.apk',
        splitIdentifier: 'config.en',
        isBase: false,
        packageName: 'com.example.app',
        versionCode: 42,
        signingBlockSha256: 'abc123',
      },
    ]);
    assert.equal(noBase.ok, false);
    assert.ok(noBase.blockers.some((b) => b.includes('missing a base')));

    const mismatch = validateSplitSetForPackaging([
      {
        archiveEntryName: 'base.apk',
        splitIdentifier: 'base',
        isBase: true,
        packageName: 'com.example.app',
        versionCode: 42,
        signingBlockSha256: 'sigA',
      },
      {
        archiveEntryName: 'split_config.hdpi.apk',
        splitIdentifier: 'config.hdpi',
        isBase: false,
        packageName: 'com.example.app',
        versionCode: 43,
        signingBlockSha256: 'sigB',
      },
    ]);
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.blockers.length >= 1);
  });
});
