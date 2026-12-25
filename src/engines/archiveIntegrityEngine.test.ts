import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCrc32,
  inspectZipStructure,
  validateSplitConsistency,
  verifyStoredProjectIntegrity,
} from './archiveIntegrityEngine';
import { createSecurityLimitsFromPreset, sha256Hex } from '../core/security';
import type { InspectorProject } from '../core/models';

const ENC = new TextEncoder();

interface SyntheticZipEntry {
  name: string;
  data: Uint8Array;
  method?: number;
  flags?: number;
  localNameOverride?: string;
  versionMadeBy?: number;
  externalAttr?: number;
  uncompressedSizeOverride?: number;
  compressedSizeOverride?: number;
  localOffsetOverride?: number;
  forceBadCdSig?: boolean;
}

function buildSyntheticZip(entries: SyntheticZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = ENC.encode(e.name);
    const localNameBytes = ENC.encode(e.localNameOverride ?? e.name);
    const method = e.method ?? 0;
    const flags = e.flags ?? 0;
    const crc = computeCrc32(e.data);
    const compSize = e.compressedSizeOverride ?? e.data.byteLength;
    const uncompSize = e.uncompressedSizeOverride ?? e.data.byteLength;

    const localHeader = new Uint8Array(30 + localNameBytes.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compSize, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, localNameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    localHeader.set(localNameBytes, 30);

    const actualLocalOffset = e.localOffsetOverride ?? offset;
    localParts.push(localHeader, e.data);
    offset += localHeader.byteLength + e.data.byteLength;

    const cdHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cdHeader.buffer);
    cv.setUint32(0, e.forceBadCdSig ? 0xdeadbeef : 0x02014b50, true);
    cv.setUint16(4, e.versionMadeBy ?? 0x0314, true); // Unix
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compSize, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint32(38, e.externalAttr ?? 0, true);
    cv.setUint32(42, actualLocalOffset, true);
    cdHeader.set(nameBytes, 46);
    cdParts.push(cdHeader);
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((sum, p) => sum + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const total = cdOffset + cdSize + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

describe('Batch 1 Archive Integrity & Hardened Import', () => {
  const limits = createSecurityLimitsFromPreset('STANDARD');

  it('validates a clean synthetic APK archive and computes CRC-32 accurately', () => {
    const zip = buildSyntheticZip([
      { name: 'AndroidManifest.xml', data: ENC.encode('<manifest package="com.fixture.app"/>') },
      { name: 'classes.dex', data: new Uint8Array([0x64, 0x65, 0x78, 0x0a]) },
    ]);
    const res = inspectZipStructure(zip, limits);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.entryCount, 2);
      assert.equal(res.warnings.length, 0);
      assert.equal(res.entries[0].crc32, computeCrc32(ENC.encode('<manifest package="com.fixture.app"/>')));
    }
  });

  it('rejects truncated, invalid-EOCD, and corrupt central directory archives', () => {
    const trunc = inspectZipStructure(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), limits);
    assert.equal(trunc.ok, false);
    if (!trunc.ok) assert.equal(trunc.category, 'TRUNCATED_ARCHIVE');

    const badEocd = inspectZipStructure(new Uint8Array(64), limits);
    assert.equal(badEocd.ok, false);
    if (!badEocd.ok) assert.equal(badEocd.category, 'INVALID_EOCD');

    const badCd = buildSyntheticZip([{ name: 'a.txt', data: ENC.encode('ok'), forceBadCdSig: true }]);
    const cdRes = inspectZipStructure(badCd, limits);
    assert.equal(cdRes.ok, false);
    if (!cdRes.ok) assert.equal(cdRes.category, 'CORRUPT_CENTRAL_DIR');
  });

  it('rejects encrypted entries, unsupported compression methods, and local header mismatches', () => {
    const encZip = buildSyntheticZip([{ name: 'secret.txt', data: ENC.encode('abc'), flags: 0x0001 }]);
    const encRes = inspectZipStructure(encZip, limits);
    assert.equal(encRes.ok, false);
    if (!encRes.ok) assert.equal(encRes.category, 'ENCRYPTED_ENTRY');

    const bzipZip = buildSyntheticZip([{ name: 'data.bin', data: ENC.encode('abc'), method: 12 }]);
    const bzipRes = inspectZipStructure(bzipZip, limits);
    assert.equal(bzipRes.ok, false);
    if (!bzipRes.ok) assert.equal(bzipRes.category, 'UNSUPPORTED_COMPRESSION');

    const mismatchZip = buildSyntheticZip([
      { name: 'AndroidManifest.xml', data: ENC.encode('ok'), localNameOverride: 'evil.xml' },
    ]);
    const mismatchRes = inspectZipStructure(mismatchZip, limits);
    assert.equal(mismatchRes.ok, false);
    if (!mismatchRes.ok) assert.equal(mismatchRes.category, 'LOCAL_HEADER_MISMATCH');
  });

  it('blocks pre-decompression ZIP bombs and overlapping byte ranges', () => {
    const bombZip = buildSyntheticZip([
      {
        name: 'bomb.bin',
        data: new Uint8Array(100),
        compressedSizeOverride: 100,
        uncompressedSizeOverride: 50 * 1024 * 1024,
      },
    ]);
    const bombRes = inspectZipStructure(bombZip, limits);
    assert.equal(bombRes.ok, false);
    if (!bombRes.ok) assert.equal(bombRes.category, 'RESOURCE_LIMIT_EXCEEDED');

    const overlapZip = buildSyntheticZip([
      { name: 'one.txt', data: ENC.encode('0123456789'), compressedSizeOverride: 50 },
      { name: 'two.txt', data: ENC.encode('abcdefghij') },
    ]);
    const overlapRes = inspectZipStructure(overlapZip, limits);
    assert.equal(overlapRes.ok, false);
    if (!overlapRes.ok) assert.equal(overlapRes.category, 'OVERLAPPING_ENTRY');
  });

  it('warns on Unicode NFC path collisions and Unix symlink entries', () => {
    const nfcName = 'res/\u00e9.txt';
    const nfdName = 'res/e\u0301.txt';
    const zip = buildSyntheticZip([
      { name: nfcName, data: ENC.encode('1') },
      { name: nfdName, data: ENC.encode('2') },
      { name: 'lib/link.so', data: ENC.encode('target'), versionMadeBy: 0x0314, externalAttr: 0o120777 << 16 },
    ]);
    const res = inspectZipStructure(zip, limits);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.ok(res.warnings.some((w) => w.code === 'UNICODE_COLLISION_PATH'));
      assert.ok(res.warnings.some((w) => w.code === 'SYMLINK_ENTRY_WARNING'));
    }
  });

  it('detects split APK inconsistencies (missing base, duplicate ID, package/version/signing mismatch)', () => {
    const warnings = validateSplitConsistency([
      {
        archiveEntryName: 'split_a.apk',
        splitIdentifier: 'split_a.apk',
        isBase: false,
        packageName: 'com.a',
        versionCode: 1,
        signingBlockSha256: 'aaa',
      },
      {
        archiveEntryName: 'copy/split_a.apk',
        splitIdentifier: 'split_a.apk',
        isBase: false,
        packageName: 'com.b',
        versionCode: 2,
        signingBlockSha256: 'bbb',
      },
    ]);
    const codes = new Set(warnings.map((w) => w.code));
    assert.ok(codes.has('SPLIT_MISSING_BASE'));
    assert.ok(codes.has('SPLIT_DUPLICATE_ID'));
    assert.ok(codes.has('SPLIT_PACKAGE_MISMATCH'));
    assert.ok(codes.has('SPLIT_VERSION_MISMATCH'));
    assert.ok(codes.has('SPLIT_SIGNING_MISMATCH'));
  });

  it('handles 200 deterministic mutated/malformed buffers without throwing uncaught exceptions', () => {
    const base = buildSyntheticZip([{ name: 'AndroidManifest.xml', data: ENC.encode('manifest') }]);
    let seed = 0x13579bdf;
    const nextByte = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed >>> 16) & 0xff;
    };

    for (let i = 0; i < 200; i++) {
      const mut = base.slice();
      const flips = 1 + (i % 5);
      for (let f = 0; f < flips; f++) {
        mut[nextByte() % mut.byteLength] = nextByte();
      }
      const res = inspectZipStructure(mut, limits);
      assert.equal(typeof res.ok, 'boolean');
    }
  });

  it('verifies stored project archive integrity across healthy, missing, and tampered states', async () => {
    const archive = ENC.encode('immutable-fixture-apk-bytes');
    const sha = await sha256Hex(archive);
    const project: InspectorProject = {
      id: 'proj_int_1',
      name: 'Integrity Test',
      packageNameHint: 'com.fixture.integrity',
      versionName: '1.0.0',
      versionCode: 1,
      minSdkVersion: 24,
      targetSdkVersion: 34,
      appLabel: 'Integrity Test',
      containerType: 'APK',
      internalSourceCopyPath: 'workspaces/proj_int_1/source/test.apk',
      dexCount: 1,
      nativeAbis: [],
      splitCount: 0,
      validationStatus: 'VALID',
      warningsSummary: null,
      projectState: 'READY',
      analysisStatus: 'INDEXED',
      latestExtractionStatus: 'COMPLETED',
      latestExtractionVersion: 1,
      fileMetadata: {
        displayName: 'test.apk',
        byteSize: archive.byteLength,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: sha,
        sourceUriReference: 'file://readonly/test.apk',
        importedAtEpochMs: 1_700_000_000_000,
        isReadOnlySource: true,
      },
      workspaceRelativePath: 'workspaces/proj_int_1',
      createdAtEpochMs: 1_700_000_000_000,
      lastOpenedAtEpochMs: 1_700_000_000_000,
    };

    const missing = await verifyStoredProjectIntegrity(project, undefined, undefined);
    assert.equal(missing.status, 'MISSING_SOURCE');

    const tampered = archive.slice();
    tampered[0] ^= 0xff;
    const damaged = await verifyStoredProjectIntegrity(project, tampered, undefined);
    assert.equal(damaged.status, 'DAMAGED');
    assert.ok(damaged.issues.some((i) => i.code === 'SHA256_MISMATCH'));

    const warning = await verifyStoredProjectIntegrity(project, archive, undefined);
    assert.equal(warning.status, 'WARNING');
  });
});
