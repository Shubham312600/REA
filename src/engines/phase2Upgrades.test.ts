import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseResourceTable } from './decompilerEngine';
import { detectPackerStubIndicators } from './previewEngine';
import { readSqliteTableRows } from './sqliteBtreeReader';
import { parseSqliteStatic, runReadOnlySqliteInspectQuery } from './advancedInspectionEngine';
import { buildResourceColorMap, parseSafeDrawableXml } from '../features/preview/drawablePreview';
import type { DecodedResourceEntry, DecompilerProjectData, ExtractionReport } from '../core/models';

function writeUtf8StringPool(strings: string[]): Uint8Array {
  const enc = new TextEncoder();
  const encoded = strings.map((s) => enc.encode(s));
  const offsets: number[] = [];
  const dataParts: number[] = [];
  for (const buf of encoded) {
    offsets.push(dataParts.length);
    dataParts.push(buf.length, buf.length);
    for (const b of buf) dataParts.push(b);
    dataParts.push(0);
  }
  while (dataParts.length % 4 !== 0) dataParts.push(0);
  const headerSize = 28;
  const stringsStart = headerSize + strings.length * 4;
  const totalSize = stringsStart + dataParts.length;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0x0001, true); // RES_STRING_POOL_TYPE
  view.setUint16(2, headerSize, true);
  view.setUint32(4, totalSize, true);
  view.setUint32(8, strings.length, true);
  view.setUint32(12, 0, true);
  view.setUint32(16, 1 << 8, true); // UTF-8 flag
  view.setUint32(20, stringsStart, true);
  view.setUint32(24, 0, true);
  offsets.forEach((off, i) => view.setUint32(headerSize + i * 4, off, true));
  out.set(dataParts, stringsStart);
  return out;
}

function buildMultiEntryArsc(count: number): Uint8Array {
  const values = Array.from({ length: count }, (_, i) => `val_${i}`);
  const keys = Array.from({ length: count }, (_, i) => `str_${i}`);
  const globalPool = writeUtf8StringPool(values);
  const typePool = writeUtf8StringPool(['string']);
  const keyPool = writeUtf8StringPool(keys);

  const typeHeaderSize = 20;
  const offsetsSize = count * 4;
  const entrySize = 16; // 8-byte header + 8-byte Res_value
  const entriesSize = count * entrySize;
  const typeChunk = new Uint8Array(typeHeaderSize + offsetsSize + entriesSize);
  const tv = new DataView(typeChunk.buffer);
  tv.setUint16(0, 0x0201, true);
  tv.setUint16(2, typeHeaderSize, true);
  tv.setUint32(4, typeChunk.byteLength, true);
  typeChunk[8] = 1; // typeId
  tv.setUint32(12, count, true);
  tv.setUint32(16, typeHeaderSize + offsetsSize, true);
  for (let i = 0; i < count; i++) {
    tv.setUint32(typeHeaderSize + i * 4, i * entrySize, true);
    const eOff = typeHeaderSize + offsetsSize + i * entrySize;
    tv.setUint16(eOff, 8, true);
    tv.setUint16(eOff + 2, 0, true);
    tv.setUint32(eOff + 4, i, true);
    tv.setUint16(eOff + 8, 8, true);
    typeChunk[eOff + 10] = 0;
    typeChunk[eOff + 11] = 0x03; // TYPE_STRING
    tv.setUint32(eOff + 12, i, true);
  }

  const pkgHeaderSize = 288;
  const pkgSize = pkgHeaderSize + typePool.byteLength + keyPool.byteLength + typeChunk.byteLength;
  const pkg = new Uint8Array(pkgSize);
  const pv = new DataView(pkg.buffer);
  pv.setUint16(0, 0x0200, true);
  pv.setUint16(2, pkgHeaderSize, true);
  pv.setUint32(4, pkgSize, true);
  pv.setUint32(8, 0x7f, true);
  pv.setUint32(268, pkgHeaderSize, true);
  pv.setUint32(276, pkgHeaderSize + typePool.byteLength, true);
  pkg.set(typePool, pkgHeaderSize);
  pkg.set(keyPool, pkgHeaderSize + typePool.byteLength);
  pkg.set(typeChunk, pkgHeaderSize + typePool.byteLength + keyPool.byteLength);

  const rootHeaderSize = 12;
  const totalSize = rootHeaderSize + globalPool.byteLength + pkg.byteLength;
  const root = new Uint8Array(totalSize);
  const rv = new DataView(root.buffer);
  rv.setUint16(0, 0x0002, true);
  rv.setUint16(2, rootHeaderSize, true);
  rv.setUint32(4, totalSize, true);
  rv.setUint32(8, 1, true);
  root.set(globalPool, rootHeaderSize);
  root.set(pkg, rootHeaderSize + globalPool.byteLength);
  return root;
}

function encodeVarint(value: number): number[] {
  const bytes: number[] = [];
  let v = value >>> 0;
  bytes.push(v & 0x7f);
  v >>>= 7;
  while (v > 0) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return bytes.reverse();
}

function encodeRecord(values: Array<string | number | null>): Uint8Array {
  const enc = new TextEncoder();
  const serialTypes: number[] = [];
  const dataBytes: number[] = [];

  for (const val of values) {
    if (val === null) {
      serialTypes.push(0);
    } else if (typeof val === 'number') {
      if (val === 0) serialTypes.push(8);
      else if (val === 1) serialTypes.push(9);
      else if (val >= -128 && val <= 127) {
        serialTypes.push(1);
        dataBytes.push(val & 0xff);
      } else {
        serialTypes.push(4);
        dataBytes.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
      }
    } else {
      const utf8 = enc.encode(val);
      serialTypes.push(utf8.length * 2 + 13);
      for (const b of utf8) dataBytes.push(b);
    }
  }

  const stBytes = serialTypes.flatMap(encodeVarint);
  const headerSize = stBytes.length + (stBytes.length + 1 >= 128 ? 2 : 1);
  const hdrLenBytes = encodeVarint(headerSize);
  return new Uint8Array([...hdrLenBytes, ...stBytes, ...dataBytes]);
}

function writeLeafPage(bytes: Uint8Array, pageNum: number, pageSize: number, rows: Array<{ rowid: number; payload: Uint8Array }>): void {
  const pageOff = (pageNum - 1) * pageSize;
  const hdrOff = pageNum === 1 ? 100 : pageOff;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  bytes[hdrOff] = 0x0d; // leaf table B-tree page
  view.setUint16(hdrOff + 3, rows.length, false);

  let contentPtr = pageSize;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const lenVar = encodeVarint(r.payload.byteLength);
    const idVar = encodeVarint(r.rowid);
    const cellLen = lenVar.length + idVar.length + r.payload.byteLength;
    contentPtr -= cellLen;
    bytes.set(lenVar, pageOff + contentPtr);
    bytes.set(idVar, pageOff + contentPtr + lenVar.length);
    bytes.set(r.payload, pageOff + contentPtr + lenVar.length + idVar.length);
    view.setUint16(hdrOff + 8 + i * 2, contentPtr, false);
  }
  view.setUint16(hdrOff + 5, contentPtr, false);
}

function buildValidTwoPageSqlite(): Uint8Array {
  const pageSize = 4096;
  const db = new Uint8Array(pageSize * 2);
  const magic = new TextEncoder().encode('SQLite format 3\0');
  db.set(magic, 0);
  const view = new DataView(db.buffer);
  view.setUint16(16, pageSize, false);
  db[18] = 1;
  db[19] = 1;
  view.setUint32(28, 2, false); // 2 pages
  view.setUint32(56, 1, false); // UTF-8

  const createSql = 'CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password TEXT, api_token TEXT)';
  writeLeafPage(db, 1, pageSize, [
    { rowid: 1, payload: encodeRecord(['table', 'users', 'users', 2, createSql]) },
  ]);

  writeLeafPage(db, 2, pageSize, [
    { rowid: 1, payload: encodeRecord([1, 'alice', 'super_secret_pw', 'tok_live_abc']) },
    { rowid: 2, payload: encodeRecord([2, 'bob', 'hunter2', 'tok_live_xyz']) },
  ]);

  return db;
}

describe('Phase 2 — ARSC pagination, packer catalog, SQLite B-tree viewer & drawables', () => {
  it('supports ARSC pagination windows and truncation metadata', () => {
    const arsc = buildMultiEntryArsc(12);
    const page1 = parseResourceTable(arsc, { maxEntries: 5, offset: 0 });
    assert.equal(page1.entries.length, 5);
    assert.equal(page1.totalScanned, 12);
    assert.equal(page1.truncated, true);
    assert.equal(page1.nextOffset, 5);
    assert.ok(page1.warnings.some((w) => w.includes('ARSC_TRUNCATED')));
    assert.equal(page1.entries[0].name, 'str_0');
    assert.equal(page1.entries[4].name, 'str_4');

    const page2 = parseResourceTable(arsc, { maxEntries: 5, offset: 5 });
    assert.equal(page2.entries.length, 5);
    assert.equal(page2.entries[0].name, 'str_5');
    assert.equal(page2.nextOffset, 10);

    const page3 = parseResourceTable(arsc, { maxEntries: 5, offset: 10 });
    assert.equal(page3.entries.length, 2);
    assert.equal(page3.nextOffset, null);
    assert.equal(page3.truncated, false);
    // idLookup remains populated for cross-references across pagination windows.
    assert.equal(page3.idLookup.get(0x7f010000), '@string/str_0');
  });

  it('detects expanded packer families with confidence and remediation guidance', () => {
    const emptyExtraction = (paths: string[]): ExtractionReport => ({
      projectId: 'p1',
      extractionVersion: 1,
      status: 'COMPLETED',
      completedAtEpochMs: 1,
      totalEntries: paths.length,
      totalUncompressedBytes: 100,
      storedEntriesCount: paths.length,
      warnings: [],
      manifestOverview: null,
      artifacts: paths.map((p, i) => ({
        id: `a_${i}`,
        projectId: 'p1',
        archivePath: p,
        displayName: p,
        category: 'OTHER',
        byteSize: 100,
        compressedSize: 50,
        crc32Hex: '00000000',
        sha256Hex: '0'.repeat(64),
        isCompressed: true,
        isEncrypted: false,
        storedContent: true,
      })),
    });

    const jiagu = detectPackerStubIndicators(null, emptyExtraction(['lib/arm64-v8a/libjiagu_a64.so']));
    assert.equal(jiagu.suspectedPacker, true);
    assert.equal(jiagu.confidence, 'HIGH');
    assert.equal(jiagu.family, 'Jiagu');
    assert.ok(jiagu.remediation.includes('Actual Preview'));

    const bangcle = detectPackerStubIndicators(null, emptyExtraction(['lib/arm64-v8a/libsecmain.so']));
    assert.equal(bangcle.suspectedPacker, true);
    assert.equal(bangcle.family, 'Bangcle/SecNeo');

    const dexProtector = detectPackerStubIndicators(null, emptyExtraction(['assets/dp.mp3']));
    assert.equal(dexProtector.suspectedPacker, true);
    assert.equal(dexProtector.family, 'DexProtector');

    const cleanDec: DecompilerProjectData = {
      job: {
        jobId: 'j1',
        projectId: 'p1',
        cacheKey: 'k1',
        providerId: 'builtin',
        providerVersion: '1.1.0',
        extractionVersion: 1,
        activeMappingSha256: null,
        status: 'COMPLETED',
        completedAtEpochMs: 1,
        totalDexCount: 1,
        totalClassCount: 1,
        decompiledClassCount: 1,
        totalMethodCount: 1,
        decodedResourceCount: 0,
        cacheHit: false,
        warnings: [],
      },
      classes: [
        {
          classId: 'c1',
          dexFileName: 'classes.dex',
          dexVersion: '035',
          descriptor: 'Lcom/example/MainActivity;',
          packageName: 'com.example',
          simpleName: 'MainActivity',
          effectiveDisplayName: 'com.example.MainActivity',
          wasDeobfuscated: false,
          accessFlags: 1,
          superClass: 'Landroid/app/Activity;',
          interfaces: [],
          fields: [],
          methods: [],
          stringConstants: [],
          javaLikeCode: 'public class MainActivity extends Activity {}',
          smaliCode: '.class public Lcom/example/MainActivity;',
          hasLineNumbers: false,
          unsupportedOpcodesCount: 0,
        },
      ],
      resources: [],
      xmlDocuments: [],
      dexVersions: [],
    };
    const clean = detectPackerStubIndicators(cleanDec, emptyExtraction(['classes.dex']));
    assert.equal(clean.suspectedPacker, false);
    assert.equal(clean.confidence, 'NONE');
  });

  it('decodes real SQLite leaf B-tree rows read-only and auto-redacts sensitive columns', () => {
    const dbBytes = buildValidTwoPageSqlite();
    const res = readSqliteTableRows(dbBytes, 'users', { maxRows: 10 });
    assert.equal(res.ok, true);
    assert.deepEqual(res.columns, ['id', 'username', 'password', 'api_token']);
    assert.equal(res.rows.length, 2);
    assert.deepEqual(res.rows[0], ['1', 'alice', '[REDACTED]', '[REDACTED]']);
    assert.deepEqual(res.rows[1], ['2', 'bob', '[REDACTED]', '[REDACTED]']);
    assert.deepEqual(res.redactedColumns, ['password', 'api_token']);

    const parsed = parseSqliteStatic(dbBytes, 'assets/app.db', 'abc');
    const queryOk = runReadOnlySqliteInspectQuery(parsed.info, 'SELECT username, password FROM users LIMIT 1', 50, dbBytes);
    assert.equal(queryOk.allowed, true);
    assert.deepEqual(queryOk.columns, ['username', 'password']);
    assert.deepEqual(queryOk.rows, [['alice', '[REDACTED]']]);
    assert.match(queryOk.note, /Redacted sensitive column/);

    // Mutating SQL remains strictly blocked even when rawBytes is present.
    assert.equal(runReadOnlySqliteInspectQuery(parsed.info, 'DELETE FROM users', 50, dbBytes).allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(parsed.info, 'DROP TABLE users', 50, dbBytes).allowed, false);
  });

  it('resolves @color references, aliases, per-corner radii, and layer-list items in drawables', () => {
    const resources: DecodedResourceEntry[] = [
      { resourceIdHex: '0x7f050001', type: 'color', name: 'brand_primary', qualifier: 'default', value: '#FF1A73E8', isFilePath: false },
      { resourceIdHex: '0x7f050002', type: 'color', name: 'brand_accent', qualifier: 'default', value: '@color/brand_primary', isFilePath: false },
      { resourceIdHex: '0x7f050003', type: 'color', name: 'border_soft', qualifier: 'default', value: '#33000000', isFilePath: false },
    ];
    const colorMap = buildResourceColorMap(resources);
    assert.equal(colorMap.get('@color/brand_primary'), '#1A73E8FF');
    assert.equal(colorMap.get('@color/brand_accent'), '#1A73E8FF');

    const shapeXml = `
      <shape android:shape="rectangle">
        <solid android:color="@color/brand_accent" />
        <stroke android:width="2dp" android:color="@color/border_soft" />
        <corners android:topLeftRadius="12dp" android:topRightRadius="12dp" android:bottomLeftRadius="4dp" android:bottomRightRadius="4dp" />
      </shape>
    `;
    const shape = parseSafeDrawableXml(shapeXml, { resolveColor: (ref) => colorMap.get(ref) });
    assert.ok(shape);
    assert.equal(shape.solidColor, '#1A73E8FF');
    assert.equal(shape.strokeColor, '#00000033');
    assert.deepEqual(shape.cornerRadiiDp, { topLeft: 12, topRight: 12, bottomRight: 4, bottomLeft: 4 });

    const layerXml = `<layer-list><item android:drawable="@color/brand_primary" /><item android:drawable="@drawable/ic_logo" /></layer-list>`;
    const layer = parseSafeDrawableXml(layerXml, { resolveColor: (ref) => colorMap.get(ref) });
    assert.ok(layer);
    assert.equal(layer.kind, 'LAYER_LIST');
    assert.equal(layer.solidColor, '#1A73E8FF');
    assert.deepEqual(layer.layerDrawables, ['#1A73E8FF', '@drawable/ic_logo']);
  });
});
