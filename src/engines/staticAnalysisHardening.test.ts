import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBinaryXmlToString, decodeStringPool } from './binaryXmlDecoder';
import { computeAdler32, parseDexFile, parseResourceTable, validateDexHeader } from './decompilerEngine';
import {
  buildSearchIndex,
  checkSearchIndexConsistency,
  rebuildSearchIndex,
} from './explorerEngine';
import { RECONSTRUCTED_WATERMARK_TEXT, renderPreviewIrToSvg } from './previewExport';
import type {
  CompiledLayoutResult,
  DecompilerProjectData,
  DevicePreviewProfile,
  DiscoveredPreviewScreen,
} from '../core/models';

const encoder = new TextEncoder();

function makeUtf8StringPool(strings: string[]): Uint8Array {
  const encodedItems = strings.map((s) => {
    const utf8 = encoder.encode(s);
    const out = new Uint8Array(2 + utf8.length + 1);
    out[0] = Math.min(s.length, 0x7f);
    out[1] = Math.min(utf8.length, 0x7f);
    out.set(utf8, 2);
    out[out.length - 1] = 0;
    return out;
  });
  const offsets: number[] = [];
  let dataLen = 0;
  for (const item of encodedItems) {
    offsets.push(dataLen);
    dataLen += item.length;
  }
  const stringsStart = 28 + strings.length * 4;
  const rawSize = stringsStart + dataLen;
  const chunkSize = (rawSize + 3) & ~3;
  const buf = new Uint8Array(chunkSize);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, 0x0001, true); // RES_STRING_POOL_TYPE
  dv.setUint16(2, 28, true); // headerSize
  dv.setUint32(4, chunkSize, true);
  dv.setUint32(8, strings.length, true); // stringCount
  dv.setUint32(12, 0, true); // styleCount
  dv.setUint32(16, 1 << 8, true); // UTF-8 flag
  dv.setUint32(20, stringsStart, true);
  dv.setUint32(24, 0, true);
  for (let i = 0; i < offsets.length; i++) {
    dv.setUint32(28 + i * 4, offsets[i], true);
  }
  let pos = stringsStart;
  for (const item of encodedItems) {
    buf.set(item, pos);
    pos += item.length;
  }
  return buf;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function makeBinaryXmlEnvelope(chunks: Uint8Array[]): Uint8Array {
  const body = concatBytes(chunks);
  const header = new Uint8Array(8);
  const dv = new DataView(header.buffer);
  dv.setUint16(0, 0x0003, true); // RES_XML_TYPE
  dv.setUint16(2, 8, true);
  dv.setUint32(4, 8 + body.length, true);
  return concatBytes([header, body]);
}

function writeUleb128(out: number[], value: number): void {
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
}

function buildMinimalDex(options: {
  insns: number[];
  corruptChecksum?: boolean;
  endianTag?: number;
  badMapOffset?: number;
  truncateFileSizeDelta?: number;
}): Uint8Array {
  // Strings: ["Ldemo/App;", "V", "run"]
  const strings = ['Ldemo/App;', 'V', 'run'];
  const headerSize = 112;
  const stringIdsOff = headerSize;
  const stringIdsSize = strings.length;
  const typeIdsOff = stringIdsOff + stringIdsSize * 4;
  const typeIdsSize = 2; // Ldemo/App;, V
  const protoIdsOff = typeIdsOff + typeIdsSize * 4;
  const protoIdsSize = 1; // ()V
  const fieldIdsOff = protoIdsOff + protoIdsSize * 12;
  const methodIdsOff = fieldIdsOff;
  const methodIdsSize = 1; // Ldemo/App;->run()V
  const classDefsOff = methodIdsOff + methodIdsSize * 8;
  const classDefsSize = 1;
  const dataOff = classDefsOff + classDefsSize * 32;

  const dataBytes: number[] = [];
  const align4 = () => {
    while (dataBytes.length % 4 !== 0) dataBytes.push(0);
  };

  // String data items
  const strDataOffs: number[] = [];
  for (const s of strings) {
    strDataOffs.push(dataOff + dataBytes.length);
    writeUleb128(dataBytes, s.length);
    for (const b of encoder.encode(s)) dataBytes.push(b);
    dataBytes.push(0);
  }

  // code_item
  align4();
  const codeOff = dataOff + dataBytes.length;
  const codeHeader = new Uint8Array(16 + options.insns.length * 2);
  const cdv = new DataView(codeHeader.buffer);
  cdv.setUint16(0, 1, true); // registers_size
  cdv.setUint16(2, 0, true); // ins_size
  cdv.setUint16(4, 0, true); // outs_size
  cdv.setUint16(6, 0, true); // tries_size
  cdv.setUint32(8, 0, true); // debug_info_off
  cdv.setUint32(12, options.insns.length, true); // insns_size
  for (let i = 0; i < options.insns.length; i++) {
    cdv.setUint16(16 + i * 2, options.insns[i], true);
  }
  for (const b of codeHeader) dataBytes.push(b);

  // class_data_item: 0 static, 0 instance, 1 direct method, 0 virtual
  const classDataOff = dataOff + dataBytes.length;
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 1);
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 0); // method_idx_diff = 0
  writeUleb128(dataBytes, 0x0001); // ACC_PUBLIC
  writeUleb128(dataBytes, codeOff);

  const totalSize = dataOff + dataBytes.length;
  const bytes = new Uint8Array(totalSize);
  const dv = new DataView(bytes.buffer);
  bytes.set(encoder.encode('dex\n035\0'), 0);
  dv.setUint32(32, totalSize + (options.truncateFileSizeDelta ?? 0), true);
  dv.setUint32(36, 112, true);
  dv.setUint32(40, options.endianTag ?? 0x12345678, true);
  dv.setUint32(52, options.badMapOffset ?? 0, true);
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
    dv.setUint32(stringIdsOff + i * 4, strDataOffs[i], true);
  }
  dv.setUint32(typeIdsOff, 0, true); // Ldemo/App;
  dv.setUint32(typeIdsOff + 4, 1, true); // V

  dv.setUint32(protoIdsOff, 1, true); // shorty_idx
  dv.setUint32(protoIdsOff + 4, 1, true); // return_type_idx = V
  dv.setUint32(protoIdsOff + 8, 0, true); // parameters_off

  dv.setUint16(methodIdsOff, 0, true); // class_idx
  dv.setUint16(methodIdsOff + 2, 0, true); // proto_idx
  dv.setUint32(methodIdsOff + 4, 2, true); // name_idx = run

  dv.setUint32(classDefsOff, 0, true); // class_idx
  dv.setUint32(classDefsOff + 4, 0x0001, true); // ACC_PUBLIC
  dv.setUint32(classDefsOff + 8, 0xffffffff, true); // no superclass
  dv.setUint32(classDefsOff + 24, classDataOff, true);

  bytes.set(dataBytes, dataOff);

  const checksum = computeAdler32(bytes, 12);
  dv.setUint32(8, options.corruptChecksum ? (checksum ^ 0x12345) >>> 0 : checksum, true);
  return bytes;
}

describe('Batch 2 Static Analysis Hardening', () => {
  it('flags invalid binary XML string pools, unknown chunks, misaligned resource maps, and unclosed tags', () => {
    // 1. Invalid stringsStart in decodeStringPool
    const badPool = new Uint8Array(40);
    const pdv = new DataView(badPool.buffer);
    pdv.setUint16(0, 0x0001, true);
    pdv.setUint16(2, 28, true);
    pdv.setUint32(4, 40, true);
    pdv.setUint32(8, 2, true);
    pdv.setUint32(20, 4096, true); // out of bounds
    const poolRes = decodeStringPool(badPool, 0);
    assert.ok(poolRes.warnings.some((w) => w.includes('STRING_POOL_START_INVALID')));

    // 2. Misaligned resource map + unknown chunk + unclosed start element + out-of-range string index
    const pool = makeUtf8StringPool(['manifest']);
    const badResMap = new Uint8Array(10); // payload = 2 bytes (not divisible by 4)
    new DataView(badResMap.buffer).setUint16(0, 0x0180, true);
    new DataView(badResMap.buffer).setUint16(2, 8, true);
    new DataView(badResMap.buffer).setUint32(4, 10, true);

    const unknownChunk = new Uint8Array(12);
    new DataView(unknownChunk.buffer).setUint16(0, 0x0999, true);
    new DataView(unknownChunk.buffer).setUint16(2, 8, true);
    new DataView(unknownChunk.buffer).setUint32(4, 12, true);

    const startEl = new Uint8Array(36);
    const sdv = new DataView(startEl.buffer);
    sdv.setUint16(0, 0x0102, true);
    sdv.setUint16(2, 16, true);
    sdv.setUint32(4, 36, true);
    sdv.setInt32(16, -1, true);
    sdv.setInt32(20, 99, true); // out-of-range string index
    sdv.setUint16(24, 20, true);
    sdv.setUint16(26, 20, true);
    sdv.setUint16(28, 0, true);

    const xmlBytes = makeBinaryXmlEnvelope([pool, badResMap, unknownChunk, startEl]);
    const decoded = decodeBinaryXmlToString(xmlBytes);
    assert.equal(decoded.isBinary, true);
    assert.ok(decoded.warnings.some((w) => w.includes('XML_RESOURCE_MAP_MISALIGNED')));
    assert.ok(decoded.warnings.some((w) => w.includes('UNKNOWN_XML_CHUNK')));
    assert.ok(decoded.warnings.some((w) => w.includes('XML_STRING_INDEX_OUT_OF_RANGE')));
    assert.ok(decoded.warnings.some((w) => w.includes('XML_UNCLOSED_ELEMENTS')));

    // 3. Fuzz malformed binary XML inputs — zero uncaught exceptions
    for (let seed = 1; seed <= 40; seed++) {
      const buf = new Uint8Array(8 + (seed % 48));
      new DataView(buf.buffer).setUint16(0, 0x0003, true);
      new DataView(buf.buffer).setUint16(2, 8, true);
      new DataView(buf.buffer).setUint32(4, buf.length + (seed % 3 === 0 ? 100 : 0), true);
      for (let i = 8; i < buf.length; i++) {
        buf[i] = (seed * 37 + i * 17) & 0xff;
      }
      const res = decodeBinaryXmlToString(buf);
      assert.equal(typeof res.xml, 'string');
      assert.ok(Array.isArray(res.warnings));
    }
  });

  it('parses ARSC locale/density/SDK qualifiers, unknown chunks, and unresolved references', () => {
    const globalPool = makeUtf8StringPool([]);
    const typePool = makeUtf8StringPool(['string']);
    const keyPool = makeUtf8StringPool(['app_name']);

    // RES_TABLE_TYPE_TYPE (header 68 bytes including ResTable_config, 1 entry offset, 1 simple ref entry)
    const headerSize = 68;
    const entriesStart = headerSize + 4;
    const entryBytes = new Uint8Array(16);
    const edv = new DataView(entryBytes.buffer);
    edv.setUint16(0, 8, true); // size
    edv.setUint16(2, 0, true); // flags (simple)
    edv.setUint32(4, 0, true); // key index = app_name
    edv.setUint16(8, 8, true); // Res_value size
    entryBytes[11] = 0x01; // TYPE_REFERENCE
    edv.setUint32(12, 0x7f010099, true); // unresolved ref ID

    const typeChunk = new Uint8Array(entriesStart + entryBytes.length);
    const tdv = new DataView(typeChunk.buffer);
    tdv.setUint16(0, 0x0201, true);
    tdv.setUint16(2, headerSize, true);
    tdv.setUint32(4, typeChunk.length, true);
    typeChunk[8] = 1; // typeId
    tdv.setUint32(12, 1, true); // entryCount
    tdv.setUint32(16, entriesStart, true);
    tdv.setUint32(20, 48, true); // config.size
    typeChunk[28] = 'f'.charCodeAt(0);
    typeChunk[29] = 'r'.charCodeAt(0);
    tdv.setUint16(34, 320, true); // xhdpi density (+14 in config)
    tdv.setUint16(44, 34, true); // sdkVersion (+24 in config)
    tdv.setUint32(headerSize, 0, true);
    typeChunk.set(entryBytes, entriesStart);

    // Unknown inner chunk
    const unknownInner = new Uint8Array(12);
    new DataView(unknownInner.buffer).setUint16(0, 0x02ff, true);
    new DataView(unknownInner.buffer).setUint16(2, 8, true);
    new DataView(unknownInner.buffer).setUint32(4, 12, true);

    const pkgHeader = new Uint8Array(288);
    const pkgBody = concatBytes([typePool, keyPool, typeChunk, unknownInner]);
    const pkdv = new DataView(pkgHeader.buffer);
    pkdv.setUint16(0, 0x0200, true);
    pkdv.setUint16(2, 288, true);
    pkdv.setUint32(4, 288 + pkgBody.length, true);
    pkdv.setUint32(8, 0x7f, true);
    pkdv.setUint32(268, 288, true); // typeStringsOff
    pkdv.setUint32(276, 288 + typePool.length, true); // keyStringsOff
    const pkgChunk = concatBytes([pkgHeader, pkgBody]);

    const tableBody = concatBytes([globalPool, pkgChunk]);
    const tableHeader = new Uint8Array(12);
    const rdv = new DataView(tableHeader.buffer);
    rdv.setUint16(0, 0x0002, true);
    rdv.setUint16(2, 12, true);
    rdv.setUint32(4, 12 + tableBody.length, true);
    rdv.setUint32(8, 1, true);

    const arsc = concatBytes([tableHeader, tableBody]);
    const parsed = parseResourceTable(arsc);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].qualifier, 'fr-xhdpi-v34');
    assert.ok(parsed.entries[0].value.includes('unresolved'));
    assert.ok(parsed.warnings.some((w) => w.includes('UNKNOWN_ARSC_CHUNK')));
    assert.ok(parsed.warnings.some((w) => w.includes('ARSC_UNRESOLVED_REFS')));
  });

  it('validates DEX checksum, endianness, map bounds, goto offsets, and unsupported opcodes', () => {
    // 1. Valid minimal DEX with goto + unsupported opcode 0xff + return-void
    const validDex = buildMinimalDex({
      insns: [0x0128, 0x00ff, 0x000e], // goto +1 -> @0001, op_0xff, return-void
    });
    const hv = validateDexHeader('classes.dex', validDex);
    assert.equal(hv.valid, true);
    assert.equal(hv.checksumOk, true);
    assert.equal(hv.warnings.length, 0);

    const parsed = parseDexFile('classes.dex', validDex);
    assert.equal(parsed.classes.length, 1);
    assert.ok(parsed.classes[0].smaliCode.includes('goto label_0001 (+1)'));
    assert.ok(parsed.classes[0].smaliCode.includes('unsupported opcode'));
    assert.ok(parsed.classes[0].javaLikeCode.includes('UNSUPPORTED OPCODE 0xff'));
    assert.ok(parsed.warnings.some((w) => w.includes('UNSUPPORTED_OPCODE')));

    // 2. Corrupt checksum + wrong endian + bad map_off + wrong file size
    const badDex = buildMinimalDex({
      insns: [0x000e],
      corruptChecksum: true,
      endianTag: 0x78563412,
      badMapOffset: 9999,
      truncateFileSizeDelta: 40,
    });
    const badHeader = validateDexHeader('classes2.dex', badDex);
    assert.equal(badHeader.checksumOk, false);
    assert.equal(badHeader.valid, false);
    assert.ok(badHeader.warnings.some((w) => w.includes('DEX_CHECKSUM_MISMATCH')));
    assert.ok(badHeader.warnings.some((w) => w.includes('DEX_ENDIAN_TAG_UNSUPPORTED')));
    assert.ok(badHeader.warnings.some((w) => w.includes('DEX_MAP_BOUNDS')));
    assert.ok(badHeader.warnings.some((w) => w.includes('DEX_FILE_SIZE_MISMATCH')));
  });

  it('detects stale/duplicate/missing search index entries and repairs via rebuildSearchIndex', () => {
    const data: DecompilerProjectData = {
      job: {
        jobId: 'job1',
        projectId: 'p1',
        cacheKey: 'k1',
        providerId: 'builtin',
        providerVersion: '1',
        extractionVersion: 1,
        activeMappingSha256: null,
        status: 'COMPLETED',
        completedAtEpochMs: 1,
        totalDexCount: 1,
        totalClassCount: 1,
        decompiledClassCount: 1,
        totalMethodCount: 0,
        decodedResourceCount: 1,
        cacheHit: false,
        warnings: [],
      },
      classes: [
        {
          classId: 'classes.dex::Ldemo/Main;',
          dexFileName: 'classes.dex',
          descriptor: 'Ldemo/Main;',
          packageName: 'demo',
          simpleName: 'Main',
          effectiveDisplayName: 'demo.Main',
          superClassDescriptor: null,
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: true,
          isObfuscated: false,
          javaLikeCode: 'class Main {}',
          smaliCode: '.class Ldemo/Main;',
          warnings: [],
        },
      ],
      resources: [
        {
          resourceIdHex: '0x7f010001',
          type: 'string',
          name: 'app_name',
          qualifier: 'default',
          value: 'Demo',
          isFilePath: false,
        },
      ],
      xmlDocuments: [
        {
          path: 'AndroidManifest.xml',
          type: 'manifest',
          content: '<manifest><application><activity android:name=".Main"/></application></manifest>',
        },
      ],
      dexVersions: [],
    };

    const built = buildSearchIndex(data);
    const healthy = checkSearchIndexConsistency(built, data);
    assert.equal(healthy.healthy, true);
    assert.equal(healthy.issues.length, 0);

    // Corrupt index: duplicate ID + stale class document + missing resource/manifest
    const tampered = [
      ...built.filter((e) => e.documentId !== 'resources:arsc' && e.documentId !== 'xml:AndroidManifest.xml'),
      { ...built[0], documentId: 'class:removed::Lold/Gone;' },
    ];
    const broken = checkSearchIndexConsistency(tampered, data);
    assert.equal(broken.healthy, false);
    assert.ok(broken.duplicateIdCount >= 1);
    assert.ok(broken.staleEntryCount >= 1);
    assert.ok(broken.missingResourceCount >= 1);
    assert.equal(broken.missingManifestEntry, true);

    const rebuilt = rebuildSearchIndex(data);
    assert.equal(rebuilt.report.healthy, true);
    assert.equal(rebuilt.index.length, built.length);
  });

  it('exports inert watermarked SVG from reconstructed preview IR and escapes hostile text', () => {
    const screen: DiscoveredPreviewScreen = {
      id: 'scr1',
      title: 'Main <script>alert(1)</script>',
      subtitle: 'com.demo.MainActivity',
      layoutPath: 'res/layout/activity_main.xml',
      activityName: '.MainActivity',
      isLauncher: true,
      sourceKind: 'MANIFEST_LINKED',
      confidence: 'HIGH',
      evidenceSource: 'DECODED_XML_LAYOUT',
      qualifierLabel: 'default',
    };
    const profile: DevicePreviewProfile = {
      formFactor: 'COMPACT',
      orientation: 'PORTRAIT',
      effectiveWidthDp: 390,
      effectiveHeightDp: 844,
      densityBucket: 'xxhdpi',
      apiLevel: 35,
      localeTag: 'en-US',
      nightMode: true,
    };
    const compiled: CompiledLayoutResult = {
      screen,
      rawXml: '<LinearLayout/>',
      nodeCount: 3,
      diagnostics: [],
      usedQualifiers: ['default'],
      root: {
        id: 'n1',
        tag: 'LinearLayout',
        displayLabel: 'LinearLayout',
        attributes: {},
        resolvedProps: { orientation: 'vertical' },
        evidence: {},
        isUnsupported: false,
        children: [
          {
            id: 'n2',
            tag: 'Button',
            displayLabel: 'Button',
            attributes: {},
            resolvedProps: { text: 'Click "<script>x()</script>"' },
            evidence: {},
            isUnsupported: false,
            children: [],
          },
          {
            id: 'n3',
            tag: 'android.webkit.WebView',
            displayLabel: 'WebView',
            attributes: {},
            resolvedProps: {},
            evidence: {},
            isUnsupported: true,
            children: [],
          },
        ],
      },
    };

    const svg = renderPreviewIrToSvg(screen, compiled, profile, {
      projectName: 'DemoApp',
      workingRevision: 2,
      timestampIso: '2026-12-25 10:00:00Z',
    });
    assert.ok(svg.includes(RECONSTRUCTED_WATERMARK_TEXT));
    assert.ok(svg.includes('RECONSTRUCTED PREVIEW'));
    assert.ok(svg.includes('Working Copy Rev #2'));
    assert.ok(svg.includes('[UNSUPPORTED] WebView'));
    assert.ok(!svg.includes('<script>'));
    assert.ok(svg.includes('&lt;script&gt;'));
  });
});
