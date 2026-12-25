import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync } from 'fflate';

import { hasZipMagicBytes, auditArchiveEntries } from './apkEngine';
import { parseDexFile } from './decompilerEngine';
import { buildCrossArtifactIndex } from './explorerEngine';
import { createSecurityLimitsFromPreset } from '../core/security';
import type { DecompilerProjectData } from '../core/models';

/** Helper to encode an unsigned LEB128 value */
function writeUleb128(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

/**
 * Builds a minimal valid DEX v035 binary containing 1 class, 1 direct method,
 * and custom Dalvik code units (used to test payload skipping and Smali labels).
 */
function buildSyntheticDex(codeUnits: number[]): Uint8Array {
  const buf = new Uint8Array(1024);
  const view = new DataView(buf.buffer);
  const enc = new TextEncoder();

  // Header magic "dex\n035\0"
  buf.set(enc.encode('dex\n035\0'), 0);

  // String table: [0]="Lpkg/Main;", [1]="V", [2]="run"
  const strs = ['Lpkg/Main;', 'V', 'run'];
  const stringIdsOff = 112;
  let strDataOff = 240;
  for (let i = 0; i < strs.length; i++) {
    view.setUint32(stringIdsOff + i * 4, strDataOff, true);
    const raw = enc.encode(strs[i]);
    const uleb = writeUleb128(strs[i].length);
    buf.set(uleb, strDataOff);
    buf.set(raw, strDataOff + uleb.length);
    buf[strDataOff + uleb.length + raw.length] = 0;
    strDataOff += uleb.length + raw.length + 1;
  }

  // Type table: [0]->str 0 ("Lpkg/Main;"), [1]->str 1 ("V")
  const typeIdsOff = 128;
  view.setUint32(typeIdsOff, 0, true);
  view.setUint32(typeIdsOff + 4, 1, true);

  // Proto table: [0] -> ()V
  const protoIdsOff = 140;
  view.setUint32(protoIdsOff, 1, true); // shorty_idx
  view.setUint32(protoIdsOff + 4, 1, true); // return_type_idx = V
  view.setUint32(protoIdsOff + 8, 0, true); // parameters_off = 0

  // Method table: [0] -> class 0, proto 0, name str 2 ("run")
  const methodIdsOff = 156;
  view.setUint16(methodIdsOff, 0, true);
  view.setUint16(methodIdsOff + 2, 0, true);
  view.setUint32(methodIdsOff + 4, 2, true);

  // Code item at offset 320
  const codeOff = 320;
  view.setUint16(codeOff, 2, true); // registers_size
  view.setUint16(codeOff + 2, 0, true); // ins_size
  view.setUint16(codeOff + 4, 0, true); // outs_size
  view.setUint16(codeOff + 6, 0, true); // tries_size
  view.setUint32(codeOff + 8, 0, true); // debug_info_off
  view.setUint32(codeOff + 12, codeUnits.length, true); // insns_size
  for (let i = 0; i < codeUnits.length; i++) {
    view.setUint16(codeOff + 16 + i * 2, codeUnits[i], true);
  }

  // class_data_item at offset 420: 0 static, 0 instance, 1 direct, 0 virtual
  const classDataOff = 420;
  const classData = [
    ...writeUleb128(0),
    ...writeUleb128(0),
    ...writeUleb128(1),
    ...writeUleb128(0),
    ...writeUleb128(0), // method_idx_diff
    ...writeUleb128(0x0001), // ACC_PUBLIC
    ...writeUleb128(codeOff),
  ];
  buf.set(classData, classDataOff);

  // ClassDef at offset 180
  const classDefsOff = 180;
  view.setUint32(classDefsOff, 0, true); // class_idx = 0
  view.setUint32(classDefsOff + 4, 0x0001, true); // access_flags = public
  view.setUint32(classDefsOff + 8, 0xffffffff, true); // NO_INDEX superclass
  view.setUint32(classDefsOff + 12, 0, true); // interfaces_off
  view.setUint32(classDefsOff + 16, 0xffffffff, true); // source_file_idx
  view.setUint32(classDefsOff + 20, 0, true); // annotations_off
  view.setUint32(classDefsOff + 24, classDataOff, true); // class_data_off
  view.setUint32(classDefsOff + 28, 0, true); // static_values_off

  // Header counts & offsets
  view.setUint32(56, strs.length, true);
  view.setUint32(60, stringIdsOff, true);
  view.setUint32(64, 2, true);
  view.setUint32(68, typeIdsOff, true);
  view.setUint32(72, 1, true);
  view.setUint32(76, protoIdsOff, true);
  view.setUint32(80, 0, true);
  view.setUint32(84, 0, true);
  view.setUint32(88, 1, true);
  view.setUint32(92, methodIdsOff, true);
  view.setUint32(96, 1, true);
  view.setUint32(100, classDefsOff, true);

  return buf;
}

describe('Phase 2 Core Engine & APK Analysis Fixtures', () => {
  const limits = createSecurityLimitsFromPreset('STANDARD');
  const enc = new TextEncoder();

  it('validates ZIP magic bytes and rejects extension/MIME spoofs', () => {
    const validZip = zipSync({ 'AndroidManifest.xml': enc.encode('<manifest package="a.b"/>') });
    assert.equal(hasZipMagicBytes(validZip), true);

    assert.equal(hasZipMagicBytes(enc.encode('NOT A ZIP FILE')), false);
    assert.equal(hasZipMagicBytes(new Uint8Array([0x50, 0x4b])), false);
    assert.equal(hasZipMagicBytes(new Uint8Array([0x50, 0x4b, 0x05, 0x06])), true);
    assert.equal(hasZipMagicBytes(new Uint8Array([0x50, 0x4b, 0x07, 0x08])), true);
  });

  it('audits valid single/multidex APKs and detects duplicates, case collisions, traversal, and bombs', () => {
    const multiDexEntries = {
      'AndroidManifest.xml': enc.encode('<manifest package="com.demo.app"/>'),
      'classes.dex': new Uint8Array(64),
      'classes2.dex': new Uint8Array(64),
      'res/values/strings.xml': enc.encode('<resources/>'),
    };
    const multiDexZip = zipSync(multiDexEntries);
    const okRes = auditArchiveEntries(unzipSync(multiDexZip), multiDexZip.byteLength, limits, 'multidex.apk');
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.warnings.length, 0);
    }

    // Duplicate normalized path (a/b.txt and a//b.txt)
    const dupRes = auditArchiveEntries(
      { 'a/b.txt': new Uint8Array(4), 'a//b.txt': new Uint8Array(4) },
      64,
      limits,
      'dup.apk',
    );
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.match(dupRes.error.userMessage, /Duplicate normalized/i);

    // Case-collision warning
    const caseRes = auditArchiveEntries(
      { 'res/Logo.png': new Uint8Array(4), 'res/logo.png': new Uint8Array(4) },
      64,
      limits,
      'case.apk',
    );
    assert.equal(caseRes.ok, true);
    if (caseRes.ok) {
      assert.ok(caseRes.warnings.some((w) => w.code === 'CASE_COLLISION_PATH'));
    }

    // Traversal path rejection
    const travRes = auditArchiveEntries(
      { '../evil.so': new Uint8Array(8) },
      64,
      limits,
      'trav.apk',
    );
    assert.equal(travRes.ok, false);

    // Entry count abuse rejection
    const smallLimits = { ...limits, maxExtractedEntries: 2 };
    const countRes = auditArchiveEntries(
      { 'a.txt': new Uint8Array(1), 'b.txt': new Uint8Array(1), 'c.txt': new Uint8Array(1) },
      64,
      smallLimits,
      'many.apk',
    );
    assert.equal(countRes.ok, false);
    if (!countRes.ok) assert.equal(countRes.error.category, 'RESOURCE_LIMIT_EXCEEDED');

    // High expansion ratio (zip-bomb simulation > 64 KiB uncompressed)
    const bombRes = auditArchiveEntries(
      { 'big.bin': new Uint8Array(200_000) },
      1_000,
      limits,
      'bomb.apk',
    );
    assert.equal(bombRes.ok, false);
    if (!bombRes.ok) assert.match(bombRes.error.userMessage, /compression ratio/i);

    // Truncated ZIP fails safely inside unzipSync
    const truncZip = multiDexZip.subarray(0, Math.floor(multiDexZip.byteLength / 2));
    assert.throws(() => unzipSync(truncZip));
  });

  it('skips Dalvik switch/array payloads cleanly and labels Smali as disassembly', () => {
    // Code units:
    // 0: return-void (0x000e)
    // 1..6: packed-switch-payload (0x0100, size=1, firstKey=0,0, target=0,0) -> 6 units total
    // 7..12: sparse-switch-payload (0x0200, size=1, key=0,0, target=0,0) -> 6 units total
    // 13..18: fill-array-data-payload (0x0300, width=2, count=2,0, data=0,0) -> 6 units total
    // 19: return-void (0x000e)
    const dexBytes = buildSyntheticDex([
      0x000e,
      0x0100, 1, 0, 0, 0, 0,
      0x0200, 1, 0, 0, 0, 0,
      0x0300, 2, 2, 0, 0, 0,
      0x000e,
    ]);

    const parsed = parseDexFile('classes.dex', dexBytes);
    assert.equal(parsed.version, '035');
    assert.equal(parsed.classes.length, 1);
    const cls = parsed.classes[0];
    assert.ok(cls.smaliCode.startsWith('# Disassembly (Smali bytecode representation — not original source)'));
    assert.ok(cls.javaLikeCode.includes('Not Original Source'));
    assert.ok(cls.smaliCode.includes('.packed-switch-payload'));
    assert.ok(cls.smaliCode.includes('.sparse-switch-payload'));
    assert.ok(cls.smaliCode.includes('.fill-array-data-payload'));
    assert.ok(cls.smaliCode.includes('@0013: return-void'));
  });

  it('emits explicit DEX_BOUNDS_WARNING for malformed out-of-bounds table offsets', () => {
    const bad = new Uint8Array(112);
    bad.set(enc.encode('dex\n035\0'), 0);
    const view = new DataView(bad.buffer);
    view.setUint32(56, 10, true); // string_ids_size = 10
    view.setUint32(60, 9999, true); // out-of-bounds string_ids_off
    view.setUint32(96, 5, true); // class_defs_size = 5
    view.setUint32(100, 9999, true); // out-of-bounds class_defs_off

    const parsed = parseDexFile('classes.dex', bad);
    assert.ok(parsed.warnings.some((w) => w.includes('DEX_BOUNDS_WARNING: string_ids')));
    assert.ok(parsed.warnings.some((w) => w.includes('DEX_BOUNDS_WARNING: class_defs')));
  });

  it('builds project-scoped cross-artifact index with explicit provenance and confidence', () => {
    const decompilerData: DecompilerProjectData = {
      projectId: 'p_idx',
      extractionVersion: 1,
      providerName: 'test',
      completedAtEpochMs: Date.now(),
      dexFiles: ['classes.dex'],
      classes: [
        {
          classId: 'cls_1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/demo/MainActivity;',
          packageName: 'com.demo',
          simpleName: 'MainActivity',
          effectiveDisplayName: 'com.demo.MainActivity',
          superClassDescriptor: 'Landroid/app/Activity;',
          interfaces: [],
          accessFlags: ['public'],
          isObfuscated: false,
          hasLineNumbers: false,
          fields: [],
          methods: [
            {
              stableId: 'm_1',
              name: 'onCreate',
              displayName: 'onCreate',
              descriptor: 'Lcom/demo/MainActivity;->onCreate()void',
              accessFlags: ['public'],
              returnType: 'void',
              parameters: [],
              codeOffset: null,
              instructionCount: 0,
              hasDebugLines: false,
              startLine: null,
              smaliLineNumber: 1,
              javaLineNumber: 1,
              callSites: [],
            },
          ],
          stringConstants: ['@string/app_name', 'https://api.example.com'],
          smaliCode: '',
          javaLikeCode: '',
          warnings: [],
        },
      ],
      resources: [
        {
          resourceIdHex: '0x7f0e0001',
          type: 'string',
          name: 'app_name',
          value: 'Demo App',
          qualifier: 'default',
          isFilePath: false,
        },
      ],
      decodedXmls: [],
      warnings: [],
      mappingApplied: null,
      stats: {
        totalClasses: 1,
        totalMethods: 1,
        totalStrings: 2,
        totalResources: 1,
        totalXmlFiles: 0,
      },
    };

    const links = buildCrossArtifactIndex({
      manifestPackage: 'com.demo',
      components: [{ name: '.MainActivity', kind: 'activity' }],
      decompilerData,
      nativeLibPaths: ['lib/arm64-v8a/libcrypto.so'],
      assetPaths: ['assets/config.json'],
    });

    assert.ok(links.some((l) => l.relation === 'IMPLEMENTS_COMPONENT' && l.confidence === 'DECLARED'));
    assert.ok(links.some((l) => l.relation === 'DECLARES_METHOD' && l.confidence === 'DECLARED'));
    assert.ok(links.some((l) => l.relation === 'REFERENCES_STRING' && l.confidence === 'STATIC_REFERENCE'));
    assert.ok(links.some((l) => l.relation === 'REFERENCES_RESOURCE' && l.confidence === 'HEURISTIC_LINK'));
    assert.ok(links.some((l) => l.relation === 'BUNDLES_NATIVE_LIB' && l.targetId === 'lib/arm64-v8a/libcrypto.so'));
    assert.ok(links.some((l) => l.relation === 'BUNDLES_ASSET' && l.targetId === 'assets/config.json'));
    assert.ok(links.every((l) => Boolean(l.provenance)));
  });
});
