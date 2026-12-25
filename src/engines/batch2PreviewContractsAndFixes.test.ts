import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prioritizeExtractionPaths } from './apkEngine';
import { parseResourceTable } from './decompilerEngine';
import {
  PREVIEW_DIAGNOSTIC_CATALOG,
  PREVIEW_IR_SCHEMA_VERSION,
  computePreviewCacheKey,
  createPreviewDiagnostic,
  createSimulatedInteractionEvent,
  describePreviewModeBoundary,
  isHeuristicEvidence,
  mapEvidenceToConfidence,
} from '../features/preview/previewContracts';
import type { DevicePreviewProfile, PreviewDiagnosticCode } from '../core/models';

function buildUtf8StringPool(strings: string[]): Uint8Array {
  const encoded: Uint8Array[] = strings.map((s) => {
    const body = new TextEncoder().encode(s);
    const out = new Uint8Array(2 + body.length + 1);
    out[0] = s.length & 0x7f;
    out[1] = body.length & 0x7f;
    out.set(body, 2);
    out[out.length - 1] = 0;
    return out;
  });

  const offsetsSize = strings.length * 4;
  let dataLen = 0;
  for (const e of encoded) dataLen += e.length;
  const paddedDataLen = (dataLen + 3) & ~3;
  const headerSize = 28;
  const stringsStart = headerSize + offsetsSize;
  const chunkSize = stringsStart + paddedDataLen;

  const buf = new Uint8Array(chunkSize);
  const view = new DataView(buf.buffer);
  view.setUint16(0, 0x0001, true); // RES_STRING_POOL_TYPE
  view.setUint16(2, headerSize, true);
  view.setUint32(4, chunkSize, true);
  view.setUint32(8, strings.length, true); // stringCount
  view.setUint32(12, 0, true); // styleCount
  view.setUint32(16, 1 << 8, true); // UTF8_FLAG
  view.setUint32(20, stringsStart, true);
  view.setUint32(24, 0, true);

  let cursor = 0;
  for (let i = 0; i < encoded.length; i++) {
    view.setUint32(headerSize + i * 4, cursor, true);
    buf.set(encoded[i], stringsStart + cursor);
    cursor += encoded[i].length;
  }
  return buf;
}

function buildMinimalArsc(mode: 'STANDARD' | 'OFFSET16' | 'SPARSE'): Uint8Array {
  const globalPool = buildUtf8StringPool(['Hello World']);
  const typePool = buildUtf8StringPool(['string']);
  const keyPool = buildUtf8StringPool(['app_name', 'greeting']);

  // Build one simple string ResTable_entry (8 bytes header + 8 bytes Res_value = 16 bytes)
  const makeEntry = (keyIdx: number, globalStrIdx: number): Uint8Array => {
    const e = new Uint8Array(16);
    const v = new DataView(e.buffer);
    v.setUint16(0, 8, true); // entry size
    v.setUint16(2, 0, true); // flags (simple)
    v.setUint32(4, keyIdx, true);
    v.setUint16(8, 8, true); // Res_value size
    v.setUint8(10, 0);
    v.setUint8(11, 0x03); // TYPE_STRING
    v.setUint32(12, globalStrIdx, true);
    return e;
  };

  const entryA = makeEntry(0, 0);
  const entryB = makeEntry(1, 0);
  const typeHeaderSize = 20;
  const entryCount = mode === 'SPARSE' ? 1 : 2;
  const flags = mode === 'SPARSE' ? 0x01 : mode === 'OFFSET16' ? 0x02 : 0x00;

  let offsetTableSize = 0;
  if (mode === 'STANDARD') offsetTableSize = 8;
  else if (mode === 'OFFSET16') offsetTableSize = 4;
  else offsetTableSize = 4; // 1 sparse pair

  const entriesDataLen = mode === 'SPARSE' ? entryB.length : entryA.length + entryB.length;
  const entriesStart = typeHeaderSize + offsetTableSize;
  const typeChunkSize = entriesStart + entriesDataLen;

  const typeChunk = new Uint8Array(typeChunkSize);
  const tv = new DataView(typeChunk.buffer);
  tv.setUint16(0, 0x0201, true); // RES_TABLE_TYPE_TYPE
  tv.setUint16(2, typeHeaderSize, true);
  tv.setUint32(4, typeChunkSize, true);
  tv.setUint8(8, 1); // typeId = 1 ('string')
  tv.setUint8(9, flags);
  tv.setUint16(10, 0, true);
  tv.setUint32(12, entryCount, true);
  tv.setUint32(16, entriesStart, true);

  if (mode === 'STANDARD') {
    tv.setUint32(typeHeaderSize, 0, true);
    tv.setUint32(typeHeaderSize + 4, 16, true);
    typeChunk.set(entryA, entriesStart);
    typeChunk.set(entryB, entriesStart + 16);
  } else if (mode === 'OFFSET16') {
    tv.setUint16(typeHeaderSize, 0, true); // 0 * 4 = 0
    tv.setUint16(typeHeaderSize + 2, 4, true); // 4 * 4 = 16
    typeChunk.set(entryA, entriesStart);
    typeChunk.set(entryB, entriesStart + 16);
  } else {
    // Sparse entry maps index 5 -> offset 0
    tv.setUint16(typeHeaderSize, 5, true);
    tv.setUint16(typeHeaderSize + 2, 0, true);
    typeChunk.set(entryB, entriesStart);
  }

  const pkgHeaderSize = 288;
  const typeStringsOff = pkgHeaderSize;
  const keyStringsOff = typeStringsOff + typePool.length;
  const pkgChunkSize = pkgHeaderSize + typePool.length + keyPool.length + typeChunk.length;
  const pkgChunk = new Uint8Array(pkgChunkSize);
  const pv = new DataView(pkgChunk.buffer);
  pv.setUint16(0, 0x0200, true); // RES_TABLE_PACKAGE_TYPE
  pv.setUint16(2, pkgHeaderSize, true);
  pv.setUint32(4, pkgChunkSize, true);
  pv.setUint32(8, 0x7f, true); // app package id
  pv.setUint32(268, typeStringsOff, true);
  pv.setUint32(276, keyStringsOff, true);
  pkgChunk.set(typePool, typeStringsOff);
  pkgChunk.set(keyPool, keyStringsOff);
  pkgChunk.set(typeChunk, keyStringsOff + keyPool.length);

  const rootHeaderSize = 12;
  const totalSize = rootHeaderSize + globalPool.length + pkgChunk.length;
  const arsc = new Uint8Array(totalSize);
  const rv = new DataView(arsc.buffer);
  rv.setUint16(0, 0x0002, true); // RES_TABLE_TYPE
  rv.setUint16(2, rootHeaderSize, true);
  rv.setUint32(4, totalSize, true);
  rv.setUint32(8, 1, true); // packageCount
  arsc.set(globalPool, rootHeaderSize);
  arsc.set(pkgChunk, rootHeaderSize + globalPool.length);
  return arsc;
}

const sampleProfile: DevicePreviewProfile = {
  id: 'phone_portrait',
  label: 'Phone (Portrait)',
  formFactor: 'PHONE',
  widthDp: 412,
  heightDp: 915,
  orientation: 'PORTRAIT',
  densityBucket: 'xxhdpi',
  apiLevel: 35,
  localeTag: 'en-US',
  nightMode: false,
  fontScale: 1,
  effectiveWidthDp: 412,
  effectiveHeightDp: 915,
};

describe('Batch 2 — prioritizeExtractionPaths (Bug B)', () => {
  it('places AndroidManifest, resources.arsc, DEX, layouts, and res XML ahead of generic assets/drawables', () => {
    const input = [
      'res/drawable-xxhdpi/bg_1.png',
      'assets/video_cache/chunk.bin',
      'res/xml/network_security.xml',
      'classes2.dex',
      'res/layout/activity_main.xml',
      'resources.arsc',
      'classes.dex',
      'res/layout/fragment_home.xml',
      'AndroidManifest.xml',
      'META-INF/CERT.SF',
    ];
    const ordered = prioritizeExtractionPaths(input);
    assert.deepEqual(ordered, [
      'AndroidManifest.xml',
      'resources.arsc',
      'classes2.dex',
      'classes.dex',
      'res/layout/activity_main.xml',
      'res/layout/fragment_home.xml',
      'res/xml/network_security.xml',
      'res/drawable-xxhdpi/bg_1.png',
      'assets/video_cache/chunk.bin',
      'META-INF/CERT.SF',
    ]);
  });
});

describe('Batch 2 — parseResourceTable modern aapt2 encodings (Bug B)', () => {
  it('decodes standard 32-bit entry offset tables', () => {
    const res = parseResourceTable(buildMinimalArsc('STANDARD'));
    assert.equal(res.entries.length, 2);
    assert.equal(res.entries[0].resourceIdHex, '0x7f010000');
    assert.equal(res.entries[0].name, 'app_name');
    assert.equal(res.entries[0].value, 'Hello World');
    assert.equal(res.entries[1].resourceIdHex, '0x7f010001');
    assert.equal(res.entries[1].name, 'greeting');
  });

  it('decodes FLAG_OFFSET16 (0x02) compact offset tables', () => {
    const res = parseResourceTable(buildMinimalArsc('OFFSET16'));
    assert.equal(res.entries.length, 2);
    assert.equal(res.entries[0].resourceIdHex, '0x7f010000');
    assert.equal(res.entries[1].resourceIdHex, '0x7f010001');
    assert.equal(res.entries[1].value, 'Hello World');
  });

  it('decodes FLAG_SPARSE (0x01) sparse index-offset pairs', () => {
    const res = parseResourceTable(buildMinimalArsc('SPARSE'));
    assert.equal(res.entries.length, 1);
    assert.equal(res.entries[0].resourceIdHex, '0x7f010005');
    assert.equal(res.entries[0].name, 'greeting');
    assert.equal(res.entries[0].value, 'Hello World');
  });
});

describe('Batch 2 — DecompilerScreen layout & empty-state invariants (Bugs A & B)', () => {
  const screenSrc = fs.readFileSync(path.resolve('src/screens/DecompilerScreen.tsx'), 'utf8');

  it('prevents flexbox row crushing with shrink-0, min-h-0, and pagination in the class list', () => {
    assert.match(screenSrc, /flex-1 min-h-0 overflow-y-auto flex flex-col/);
    assert.match(screenSrc, /w-full shrink-0 text-left rounded-lg/);
    assert.match(screenSrc, /visibleClassCount/);
    assert.match(screenSrc, /Show more/);
  });

  it('surfaces honest ARSC empty-state guidance when decoded resources are zero', () => {
    assert.match(screenSrc, /No Decoded Resources Found/);
    assert.match(screenSrc, /w\.includes\('ARSC'\)/);
  });
});

describe('Batch 2 — Dual Preview contracts & diagnostics', () => {
  it('exposes schema v2.0.0 and all 11 canonical PREVIEW_* diagnostic codes', () => {
    assert.equal(PREVIEW_IR_SCHEMA_VERSION, '2.0.0');
    const expectedCodes: PreviewDiagnosticCode[] = [
      'PREVIEW_NO_LAYOUTS',
      'PREVIEW_NO_MANIFEST',
      'PREVIEW_MALFORMED_XML',
      'PREVIEW_RESOURCE_MISSING',
      'PREVIEW_RESOURCE_CYCLE',
      'PREVIEW_UNSUPPORTED_WIDGET',
      'PREVIEW_COMPOSE_RUNTIME_REQUIRED',
      'PREVIEW_DYNAMIC_CONTENT_UNKNOWN',
      'PREVIEW_RENDERER_ERROR',
      'PREVIEW_PROFILE_UNSUPPORTED',
      'PREVIEW_CACHE_INVALIDATED',
    ];
    for (const code of expectedCodes) {
      assert.ok(PREVIEW_DIAGNOSTIC_CATALOG[code], `Missing catalog entry for ${code}`);
      const diag = createPreviewDiagnostic(code);
      assert.equal(diag.code, code);
      assert.ok((diag.recovery ?? '').length > 0);
    }
  });

  it('maps evidence provenance to honest confidence levels and heuristic flags', () => {
    assert.equal(mapEvidenceToConfidence('DECODED_XML_LAYOUT'), 'HIGH');
    assert.equal(mapEvidenceToConfidence('RESOURCE_TABLE'), 'HIGH');
    assert.equal(mapEvidenceToConfidence('COMPOSE_STATIC_METADATA'), 'MEDIUM');
    assert.equal(mapEvidenceToConfidence('INFERRED_RELATIONSHIP'), 'LOW');
    assert.equal(isHeuristicEvidence('INFERRED_RELATIONSHIP'), true);
    assert.equal(isHeuristicEvidence('SYNTHETIC_PLACEHOLDER'), true);
    assert.equal(isHeuristicEvidence('MANIFEST'), false);
  });

  it('always marks simulated interaction events with isSimulated: true', () => {
    const evt = createSimulatedInteractionEvent({
      screenId: 'scr_main',
      nodeId: 'btn_ok',
      action: 'TAP',
      result: 'Navigated locally to screen_home',
      evidenceOrigin: 'DECODED_XML_LAYOUT',
      nowMs: 1700000000000,
    });
    assert.equal(evt.isSimulated, true);
    assert.equal(evt.screenId, 'scr_main');
    assert.equal(evt.nodeId, 'btn_ok');
    assert.match(evt.timestampIso, /^2023-11-14T/);
  });

  it('computes profile-sensitive cache keys and truthful mode boundaries', () => {
    const keyLight = computePreviewCacheKey({
      projectId: 'p1',
      apkSha256: 'aaaaaaaaaaaaaaaa1111',
      layoutHash: 'bbbbbbbbbbbbbbbb2222',
      resourceHash: 'cccccccccccccccc3333',
      profile: sampleProfile,
    });
    const keyDark = computePreviewCacheKey({
      projectId: 'p1',
      apkSha256: 'aaaaaaaaaaaaaaaa1111',
      layoutHash: 'bbbbbbbbbbbbbbbb2222',
      resourceHash: 'cccccccccccccccc3333',
      profile: { ...sampleProfile, nightMode: true },
    });
    assert.notEqual(keyLight, keyDark);

    const recon = describePreviewModeBoundary('RECONSTRUCTED_SIMULATED');
    assert.equal(recon.runsTargetCode, false);
    assert.equal(recon.badge, 'RECONSTRUCTED · SIMULATED');

    const actual = describePreviewModeBoundary('ACTUAL_ANDROID');
    assert.equal(actual.runsTargetCode, true);
    assert.equal(actual.badge, 'ACTUAL ANDROID EXECUTION');
  });
});
