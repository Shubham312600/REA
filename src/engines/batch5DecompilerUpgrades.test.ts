import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAdler32,
  DEFAULT_DEX_MAX_CLASSES,
  DEFAULT_DEX_MAX_CODE_UNITS,
  DEFAULT_DEX_MAX_INSNS_PER_METHOD,
  DEFAULT_DEX_MAX_MEMBERS_PER_KIND,
  DEFAULT_MAX_DECODED_XML_FILES,
  parseDexFile,
} from './decompilerEngine';

const encoder = new TextEncoder();

function writeUleb128(out: number[], value: number): void {
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
}

function buildTestDex(options: {
  insns: number[];
  triesSize?: number;
  classCount?: number;
}): Uint8Array {
  const classCount = options.classCount ?? 1;
  const strings = ['Ldemo/App;', 'Ljava/lang/String;', 'V', 'run', 'helper'];
  for (let i = 1; i < classCount; i++) {
    strings.push(`Ldemo/Extra${i};`);
  }
  const headerSize = 112;
  const stringIdsOff = headerSize;
  const stringIdsSize = strings.length;
  const typeIdsOff = stringIdsOff + stringIdsSize * 4;
  // typeIds: 0 = Ldemo/App;, 1 = Ljava/lang/String;, 2 = V, 3+ = Ldemo/ExtraN;
  const typeIdsSize = 3 + (classCount - 1);
  const protoIdsOff = typeIdsOff + typeIdsSize * 4;
  const protoIdsSize = 1; // ()V
  const fieldIdsOff = protoIdsOff + protoIdsSize * 12;
  const methodIdsOff = fieldIdsOff;
  const methodIdsSize = 2; // 0: Ldemo/App;->run()V, 1: Ldemo/App;->helper()V
  const classDefsOff = methodIdsOff + methodIdsSize * 8;
  const classDefsSize = classCount;
  const dataOff = classDefsOff + classDefsSize * 32;

  const dataBytes: number[] = [];
  const align4 = () => {
    while (dataBytes.length % 4 !== 0) dataBytes.push(0);
  };

  const strDataOffs: number[] = [];
  for (const s of strings) {
    strDataOffs.push(dataOff + dataBytes.length);
    writeUleb128(dataBytes, s.length);
    for (const b of encoder.encode(s)) dataBytes.push(b);
    dataBytes.push(0);
  }

  align4();
  const codeOff = dataOff + dataBytes.length;
  const codeHeader = new Uint8Array(16 + options.insns.length * 2);
  const cdv = new DataView(codeHeader.buffer);
  cdv.setUint16(0, 4, true); // registers_size
  cdv.setUint16(2, 0, true); // ins_size
  cdv.setUint16(4, 0, true); // outs_size
  cdv.setUint16(6, options.triesSize ?? 0, true); // tries_size
  cdv.setUint32(8, 0, true); // debug_info_off
  cdv.setUint32(12, options.insns.length, true); // insns_size
  for (let i = 0; i < options.insns.length; i++) {
    cdv.setUint16(16 + i * 2, options.insns[i]!, true);
  }
  for (const b of codeHeader) dataBytes.push(b);

  const classDataOff = dataOff + dataBytes.length;
  writeUleb128(dataBytes, 0); // static_fields
  writeUleb128(dataBytes, 0); // instance_fields
  writeUleb128(dataBytes, 1); // direct_methods
  writeUleb128(dataBytes, 0); // virtual_methods
  writeUleb128(dataBytes, 0); // method_idx_diff = 0 (run)
  writeUleb128(dataBytes, 0x0001); // ACC_PUBLIC
  writeUleb128(dataBytes, codeOff);

  const totalSize = dataOff + dataBytes.length;
  const bytes = new Uint8Array(totalSize);
  const dv = new DataView(bytes.buffer);
  bytes.set(encoder.encode('dex\n035\0'), 0);
  dv.setUint32(32, totalSize, true);
  dv.setUint32(36, 112, true);
  dv.setUint32(40, 0x12345678, true);
  dv.setUint32(56, stringIdsSize, true);
  dv.setUint32(60, stringIdsOff, true);
  dv.setUint32(64, typeIdsSize, true);
  dv.setUint32(68, typeIdsOff, true);
  dv.setUint32(72, protoIdsSize, true);
  dv.setUint32(76, protoIdsOff, true);
  dv.setUint32(80, 0, true);
  dv.setUint32(84, fieldIdsOff, true);
  dv.setUint32(88, methodIdsSize, true);
  dv.setUint32(92, methodIdsOff, true);
  dv.setUint32(96, classDefsSize, true);
  dv.setUint32(100, classDefsOff, true);
  dv.setUint32(104, dataBytes.length, true);
  dv.setUint32(108, dataOff, true);

  for (let i = 0; i < strDataOffs.length; i++) {
    dv.setUint32(stringIdsOff + i * 4, strDataOffs[i]!, true);
  }
  dv.setUint32(typeIdsOff, 0, true); // Ldemo/App;
  dv.setUint32(typeIdsOff + 4, 1, true); // Ljava/lang/String;
  dv.setUint32(typeIdsOff + 8, 2, true); // V
  for (let i = 1; i < classCount; i++) {
    dv.setUint32(typeIdsOff + (2 + i) * 4, 4 + i, true);
  }

  dv.setUint32(protoIdsOff, 2, true); // shorty_idx = V
  dv.setUint32(protoIdsOff + 4, 2, true); // return_type_idx = V
  dv.setUint32(protoIdsOff + 8, 0, true); // parameters_off

  dv.setUint16(methodIdsOff, 0, true); // Ldemo/App;
  dv.setUint16(methodIdsOff + 2, 0, true); // ()V
  dv.setUint32(methodIdsOff + 4, 3, true); // run

  dv.setUint16(methodIdsOff + 8, 0, true); // Ldemo/App;
  dv.setUint16(methodIdsOff + 10, 0, true); // ()V
  dv.setUint32(methodIdsOff + 12, 4, true); // helper

  // Primary class with code
  dv.setUint32(classDefsOff, 0, true);
  dv.setUint32(classDefsOff + 4, 0x0001, true);
  dv.setUint32(classDefsOff + 8, 0xffffffff, true);
  dv.setUint32(classDefsOff + 24, classDataOff, true);

  for (let i = 1; i < classCount; i++) {
    const off = classDefsOff + i * 32;
    dv.setUint32(off, 2 + i, true);
    dv.setUint32(off + 4, 0x0001, true);
    dv.setUint32(off + 8, 0xffffffff, true);
    dv.setUint32(off + 24, 0, true);
  }

  bytes.set(dataBytes, dataOff);
  const checksum = computeAdler32(bytes, 12);
  dv.setUint32(8, checksum, true);
  return bytes;
}

describe('Batch 5 Decompiler Upgrades', () => {
  it('exposes raised default decode caps and supports backwards-compatible DexDecodeOptions', () => {
    assert.equal(DEFAULT_DEX_MAX_CLASSES, 1_000);
    assert.equal(DEFAULT_DEX_MAX_CODE_UNITS, 2_000);
    assert.equal(DEFAULT_DEX_MAX_INSNS_PER_METHOD, 240);
    assert.equal(DEFAULT_DEX_MAX_MEMBERS_PER_KIND, 500);
    assert.equal(DEFAULT_MAX_DECODED_XML_FILES, 800);

    const dex = buildTestDex({
      classCount: 4,
      insns: [...Array(19).fill(0x0000), 0x000e],
    });

    const numericLimit = parseDexFile('classes.dex', dex, null, 2);
    assert.equal(numericLimit.classes.length, 2);

    const optsLimit = parseDexFile('classes.dex', dex, null, {
      maxClasses: 3,
      maxInsnsPerMethod: 16,
    });
    assert.equal(optsLimit.classes.length, 3);
    const runClass = optsLimit.classes[0]!;
    assert.match(runClass.smaliCode, /# … 4 additional code unit\(s\) truncated for viewport safety/);
    assert.ok(runClass.warnings.some((w) => /truncated/i.test(w)));
  });

  it('decodes newly added Dalvik opcodes accurately and records invoke-*/range call sites', () => {
    const insns = [
      // @0000: move v0, v1 (0x01, vA=0, vB=1)
      0x1001,
      // @0001: move/from16 v2, v3 (0x02, vA=2, vB=3)
      0x0202, 0x0003,
      // @0003: move-result v0 (0x0a)
      0x000a,
      // @0004: move-exception v1 (0x0d)
      0x010d,
      // @0005: const/high16 v0, 0x12340000 (0x15)
      0x0015, 0x1234,
      // @0007: const-wide/16 v0, 42L (0x16)
      0x0016, 0x002a,
      // @0009: monitor-enter v0 (0x1d)
      0x001d,
      // @000a: monitor-exit v0 (0x1e)
      0x001e,
      // @000b: check-cast v0, Ljava/lang/String; (0x1f, typeIdx=1)
      0x001f, 0x0001,
      // @000d: instance-of v0, v1, Ljava/lang/String; (0x20, vA=0, vB=1, typeIdx=1)
      0x1020, 0x0001,
      // @000f: array-length v0, v1 (0x21)
      0x1021,
      // @0010: new-array v0, v1, Ljava/lang/String; (0x23)
      0x1023, 0x0001,
      // @0012: aget v0, v1, v2 (0x44)
      0x0044, 0x0201,
      // @0014: aput v0, v1, v2 (0x4b)
      0x004b, 0x0201,
      // @0016: cmp-long v0, v1, v2 (0x31)
      0x0031, 0x0201,
      // @0018: invoke-static/range {v0..v1}, Ldemo/App;->helper()V (0x77, methodIdx=1)
      0x0277, 0x0001, 0x0000,
      // @001b: neg-int v0, v1 (0x7b)
      0x107b,
      // @001c: add-int v0, v1, v2 (0x90)
      0x0090, 0x0201,
      // @001e: add-int/2addr v0, v1 (0xb0)
      0x10b0,
      // @001f: add-int/lit16 v0, v1, 300 (0xd0)
      0x10d0, 0x012c,
      // @0021: add-int/lit8 v0, v1, -5 (0xd8, -5 = 0xfb)
      0x00d8, 0xfb01,
      // @0023: return-void
      0x000e,
    ];

    const dex = buildTestDex({ insns });
    const result = parseDexFile('classes.dex', dex);
    const cls = result.classes[0]!;
    const method = cls.methods[0]!;

    assert.equal(result.warnings.filter((w) => w.includes('UNSUPPORTED_OPCODE')).length, 0);
    assert.match(cls.smaliCode, /@0000: move v0, v1/);
    assert.match(cls.smaliCode, /@0001: move\/from16 v2, v3/);
    assert.match(cls.smaliCode, /@0003: move-result v0/);
    assert.match(cls.smaliCode, /@0004: move-exception v1/);
    assert.match(cls.smaliCode, /@0005: const\/high16 v0, 0x12340000/);
    assert.match(cls.smaliCode, /@0007: const-wide\/16 v0, 42L/);
    assert.match(cls.smaliCode, /@0009: monitor-enter v0/);
    assert.match(cls.smaliCode, /@000a: monitor-exit v0/);
    assert.match(cls.smaliCode, /@000b: check-cast v0, Ljava\/lang\/String;/);
    assert.match(cls.smaliCode, /@000d: instance-of v0, v1, Ljava\/lang\/String;/);
    assert.match(cls.smaliCode, /@000f: array-length v0, v1/);
    assert.match(cls.smaliCode, /@0010: new-array v0, v1, Ljava\/lang\/String;/);
    assert.match(cls.smaliCode, /@0012: aget v0, v1, v2/);
    assert.match(cls.smaliCode, /@0014: aput v0, v1, v2/);
    assert.match(cls.smaliCode, /@0016: cmp-long v0, v1, v2/);
    assert.match(cls.smaliCode, /@0018: invoke-static\/range demo\.App->helper/);
    assert.match(cls.smaliCode, /@001b: neg-int v0, v1/);
    assert.match(cls.smaliCode, /@001c: add-int v0, v1, v2/);
    assert.match(cls.smaliCode, /@001e: add-int\/2addr v0, v1/);
    assert.match(cls.smaliCode, /@001f: add-int\/lit16 v0, v1, 300/);
    assert.match(cls.smaliCode, /@0021: add-int\/lit8 v0, v1, -5/);

    const callSites = method.callSites ?? [];
    assert.equal(callSites.length, 1);
    assert.equal(callSites[0]!.invokeKind, 'INVOKE_STATIC');
    assert.equal(callSites[0]!.targetMethodName, 'helper');
  });

  it('emits CFG summary headers, branch labels, loop back-edge hints, and switch hints while keeping 0xff unsupported', () => {
    const insns = [
      // @0000: const/4 v0, 0 (loop header target label_0000)
      0x0012,
      // @0001: if-eq v0, v1, +3 (-> @0004)
      0x1032, 0x0003,
      // @0003: goto -3 (-> @0000, back-edge)
      0xfd28,
      // @0004: packed-switch v0, +5 (-> @0009)
      0x002b, 0x0005, 0x0000,
      // @0007: if-eqz v0, -7 (-> @0000, back-edge)
      0x0038, 0xfff9,
      // @0009: packed-switch-payload (size=1, firstKey=0, target=0)
      0x0100, 0x0001, 0x0000, 0x0000, 0x0000, 0x0000,
      // @000f: unmapped opcode 0xff
      0x00ff,
      // @0010: return-void
      0x000e,
    ];

    const dex = buildTestDex({ insns, triesSize: 2 });
    const result = parseDexFile('classes.dex', dex);
    const javaSrc = result.classes[0]!.javaLikeCode;

    assert.match(javaSrc, /\/\/ cfg: 3 branch\(es\), 2 loop back-edge\(s\), 1 switch\(es\), 2 try\/catch region\(s\)/);
    assert.match(javaSrc, /label_0000:/);
    assert.match(javaSrc, /label_0004:/);
    assert.match(javaSrc, /if \(v0 == v1\) goto label_0004;/);
    assert.match(javaSrc, /if \(v0 == 0\) goto label_0000; \/\* loop back-edge \*\//);
    assert.match(javaSrc, /switch \(v0\) \{ \/\* packed-switch table @label_0009 \*\/ \}/);
    assert.ok(
      result.classes[0]!.warnings.some(
        (w) => w.includes('UNSUPPORTED_OPCODE') && w.includes('0xff'),
      ),
    );
  });
});
