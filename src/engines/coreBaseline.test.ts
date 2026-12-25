import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { classifyArchiveEntry } from './apkEngine';
import {
  isBinaryXml,
  decodeStringPool,
  decodeBinaryXmlToString,
} from './binaryXmlDecoder';
import {
  parseProguardMapping,
  parseDexFile,
  parseResourceTable,
} from './decompilerEngine';
import {
  validateSafeRegex,
  executeIndexedSearch,
  tokenizeCodeLine,
} from './explorerEngine';
import type { SearchIndexEntry } from '../core/models';

/** Helper to encode a minimal UTF-8 RES_STRING_POOL_TYPE chunk */
function buildUtf8StringPool(strings: string[]): Uint8Array {
  const enc = new TextEncoder();
  const encoded = strings.map((s) => {
    const raw = enc.encode(s);
    // 1-byte UTF-16 len, 1-byte UTF-8 len, bytes, null terminator
    const out = new Uint8Array(raw.length + 3);
    out[0] = s.length & 0x7f;
    out[1] = raw.length & 0x7f;
    out.set(raw, 2);
    out[out.length - 1] = 0;
    return out;
  });

  const offsetsSize = strings.length * 4;
  const stringsStart = 28 + offsetsSize;
  let dataLen = 0;
  for (const e of encoded) dataLen += e.length;
  // align to 4 bytes
  const paddedDataLen = (dataLen + 3) & ~3;
  const chunkSize = stringsStart + paddedDataLen;

  const buf = new Uint8Array(chunkSize);
  const view = new DataView(buf.buffer);
  view.setUint16(0, 0x0001, true); // RES_STRING_POOL_TYPE
  view.setUint16(2, 28, true); // headerSize
  view.setUint32(4, chunkSize, true);
  view.setUint32(8, strings.length, true); // stringCount
  view.setUint32(12, 0, true); // styleCount
  view.setUint32(16, 1 << 8, true); // UTF-8 flag
  view.setUint32(20, stringsStart, true);
  view.setUint32(24, 0, true); // stylesStart

  let rel = 0;
  for (let i = 0; i < encoded.length; i++) {
    view.setUint32(28 + i * 4, rel, true);
    buf.set(encoded[i], stringsStart + rel);
    rel += encoded[i].length;
  }
  return buf;
}

/** Helper to concatenate byte arrays */
function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

/** Helper to wrap chunks in a RES_XML_TYPE header */
function buildAxml(chunks: Uint8Array[]): Uint8Array {
  const body = concat(...chunks);
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint16(0, 0x0003, true); // RES_XML_TYPE
  view.setUint16(2, 8, true); // headerSize
  view.setUint32(4, 8 + body.byteLength, true);
  return concat(header, body);
}

describe('Phase 1 Core Baseline Regression Suite', () => {
  it('classifies APK archive entries accurately across all categories', () => {
    assert.equal(classifyArchiveEntry('AndroidManifest.xml'), 'MANIFEST');
    assert.equal(classifyArchiveEntry('classes.dex'), 'DEX');
    assert.equal(classifyArchiveEntry('classes2.dex'), 'DEX');
    assert.equal(classifyArchiveEntry('res/layout/activity_main.xml'), 'LAYOUTS');
    assert.equal(classifyArchiveEntry('resources.arsc'), 'RESOURCES');
    assert.equal(classifyArchiveEntry('res/values/strings.xml'), 'RESOURCES');
    assert.equal(classifyArchiveEntry('assets/config.json'), 'ASSETS');
    assert.equal(classifyArchiveEntry('lib/arm64-v8a/libnative.so'), 'NATIVE_LIBS');
    assert.equal(classifyArchiveEntry('META-INF/CERT.RSA'), 'SIGNING');
    assert.equal(classifyArchiveEntry('kotlin/collections/collections.kotlin_builtins'), 'OTHER');
  });

  it('decodes synthetic UTF-8 binary XML string pool and elements with escaping', () => {
    const strings = ['android', 'http://schemas.android.com/apk/res/android', 'manifest', 'package', 'com.example.app'];
    const pool = buildUtf8StringPool(strings);

    // RES_XML_START_NAMESPACE_TYPE
    const startNs = new Uint8Array(24);
    const nsView = new DataView(startNs.buffer);
    nsView.setUint16(0, 0x0100, true);
    nsView.setUint16(2, 16, true);
    nsView.setUint32(4, 24, true);
    nsView.setInt32(16, 0, true); // prefix 'android'
    nsView.setInt32(20, 1, true); // uri

    // RES_XML_START_ELEMENT_TYPE with 1 attribute: package="com.example.app"
    const startEl = new Uint8Array(36 + 20);
    const elView = new DataView(startEl.buffer);
    elView.setUint16(0, 0x0102, true);
    elView.setUint16(2, 16, true);
    elView.setUint32(4, startEl.byteLength, true);
    elView.setInt32(16, -1, true); // no ns
    elView.setInt32(20, 2, true); // 'manifest'
    elView.setUint16(24, 20, true); // attrStart (relative to +16)
    elView.setUint16(26, 20, true); // attrSize
    elView.setUint16(28, 1, true); // attrCount
    // Attribute 0 at offset 36
    elView.setInt32(36, -1, true); // attr ns
    elView.setInt32(40, 3, true); // 'package'
    elView.setInt32(44, 4, true); // raw 'com.example.app'
    startEl[48 + 3] = 0x03; // TYPE_STRING
    elView.setUint32(52, 4, true); // string index

    // RES_XML_END_ELEMENT_TYPE
    const endEl = new Uint8Array(24);
    const endView = new DataView(endEl.buffer);
    endView.setUint16(0, 0x0103, true);
    endView.setUint16(2, 16, true);
    endView.setUint32(4, 24, true);
    endView.setInt32(16, -1, true);
    endView.setInt32(20, 2, true);

    const axml = buildAxml([pool, startNs, startEl, endEl]);
    assert.equal(isBinaryXml(axml), true);
    assert.deepEqual(decodeStringPool(axml, 8).strings, strings);

    const decoded = decodeBinaryXmlToString(axml);
    assert.equal(decoded.isBinary, true);
    assert.equal(decoded.warnings.length, 0);
    assert.ok(decoded.xml.includes('xmlns:android="http://schemas.android.com/apk/res/android"'));
    assert.ok(decoded.xml.includes('package="com.example.app"'));
    assert.ok(decoded.xml.includes('</manifest>'));
  });

  it('rejects hostile binary XML attrSize < 20 without spinning', () => {
    const pool = buildUtf8StringPool(['manifest']);
    const startEl = new Uint8Array(36);
    const elView = new DataView(startEl.buffer);
    elView.setUint16(0, 0x0102, true);
    elView.setUint16(2, 16, true);
    elView.setUint32(4, 36, true);
    elView.setInt32(16, -1, true);
    elView.setInt32(20, 0, true); // 'manifest'
    elView.setUint16(24, 20, true); // attrStart
    elView.setUint16(26, 0, true); // hostile attrSize = 0
    elView.setUint16(28, 65535, true); // hostile attrCount = 65535

    const axml = buildAxml([pool, startEl]);
    const t0 = performance.now();
    const decoded = decodeBinaryXmlToString(axml);
    const elapsedMs = performance.now() - t0;

    assert.equal(decoded.isBinary, true);
    assert.ok(decoded.warnings.some((w) => w.includes('Invalid attribute entry size')));
    assert.ok(elapsedMs < 50, `Expected fast rejection, got ${elapsedMs.toFixed(2)}ms`);
  });

  it('passes through plain-text XML and handles truncated binary XML safely', () => {
    const plain = new TextEncoder().encode('<manifest package="a.b"/>');
    assert.equal(isBinaryXml(plain), false);
    const plainRes = decodeBinaryXmlToString(plain);
    assert.equal(plainRes.isBinary, false);
    assert.equal(plainRes.xml, '<manifest package="a.b"/>');

    // Truncated chunk header claiming huge chunkSize
    const trunc = new Uint8Array(16);
    const view = new DataView(trunc.buffer);
    view.setUint16(0, 0x0003, true);
    view.setUint16(2, 8, true);
    view.setUint32(4, 16, true);
    view.setUint16(8, 0x0102, true);
    view.setUint16(10, 16, true);
    view.setUint32(12, 99999, true);
    const truncRes = decodeBinaryXmlToString(trunc);
    assert.ok(truncRes.warnings.some((w) => w.includes('Truncated XML chunk')));
  });

  it('parses ProGuard/R8 mapping files and rejects invalid DEX / ARSC headers safely', () => {
    const mapping = parseProguardMapping([
      '# comment line',
      'com.example.MainActivity -> a.b:',
      '    int userCount -> a',
      '    1:10:void onCreate(android.os.Bundle) -> b',
    ].join('\n'));
    assert.equal(mapping.classCount, 1);
    assert.equal(mapping.classMap.get('a.b'), 'com.example.MainActivity');
    assert.equal(mapping.memberMap.get('a.b.a'), 'userCount');
    assert.equal(mapping.memberMap.get('a.b.b'), 'onCreate');

    const tooSmallDex = parseDexFile('classes.dex', new Uint8Array(16));
    assert.equal(tooSmallDex.version, 'invalid');
    assert.equal(tooSmallDex.classes.length, 0);
    assert.ok(tooSmallDex.warnings.length > 0);

    const badMagicDex = new Uint8Array(112);
    badMagicDex.set(new TextEncoder().encode('notdex\n\0'), 0);
    assert.equal(parseDexFile('classes.dex', badMagicDex).version, 'invalid');

    const badArsc = parseResourceTable(new Uint8Array(16));
    assert.equal(badArsc.entries.length, 0);
    assert.ok(badArsc.warnings.some((w) => w.includes('Invalid resources.arsc')));

    assert.ok(parseResourceTable(new Uint8Array(4)).warnings.some((w) => w.includes('too small')));
  });

  it('hardens safe regex validation, search filtering, and syntax tokenization', () => {
    assert.equal(validateSafeRegex('MainActivity'), null);
    assert.equal(validateSafeRegex('^on[A-Z]\\w+$'), null);
    assert.equal(validateSafeRegex('foo(bar)?'), null);
    assert.equal(validateSafeRegex('a{1,5}'), null);

    assert.ok(validateSafeRegex('(a+)+'));
    assert.ok(validateSafeRegex('(a+){10}'));
    assert.ok(validateSafeRegex('a{500}'));
    assert.ok(validateSafeRegex('a{1,999}'));
    assert.ok(validateSafeRegex('x'.repeat(129)));
    assert.ok(validateSafeRegex('[unclosed'));

    const index: SearchIndexEntry[] = [
      {
        id: '1',
        scope: 'CLASS',
        title: 'com.example.MainActivity',
        subtitle: 'classes.dex',
        snippet: 'public class MainActivity extends Activity',
        dexFileName: 'classes.dex',
        targetDocumentId: 'doc_1',
      },
      {
        id: '2',
        scope: 'RESOURCE',
        title: 'app_name',
        subtitle: 'strings.xml',
        snippet: 'Inspector Demo',
        targetDocumentId: 'doc_2',
      },
    ];

    assert.equal(executeIndexedSearch(index, '', new Set(), 'CONTAINS', false, null).totalMatched, 0);
    assert.equal(executeIndexedSearch(index, 'mainactivity', new Set(['CLASS']), 'CONTAINS', false, 'classes.dex').totalMatched, 1);
    assert.equal(executeIndexedSearch(index, 'mainactivity', new Set(['CLASS']), 'CONTAINS', true, 'classes.dex').totalMatched, 0);
    assert.ok(executeIndexedSearch(index, '(a+)+', new Set(), 'REGEX', false, null).error);
    assert.equal(executeIndexedSearch(index, '^app_', new Set(['RESOURCE']), 'REGEX', false, null).totalMatched, 1);

    assert.ok(tokenizeCodeLine('public class Main {}', 'java').length > 0);
    assert.ok(tokenizeCodeLine('.method public onCreate()V', 'smali').length > 0);
    assert.ok(tokenizeCodeLine('<manifest package="a.b">', 'xml').length > 0);
  });
});
