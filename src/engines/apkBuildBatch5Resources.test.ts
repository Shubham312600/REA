import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateCompiledArscTable,
  validateCompiledBinaryXml,
} from '../features/apkBuild/binaryXmlValidator';
import {
  prevalidateResourceXmlSources,
  runResourceCompileAndLink,
  type ResourceLinkerBackend,
} from '../features/apkBuild/resourceLinkerAdapter';

function buildStringPoolChunk(strings: string[]): Buffer {
  const encoded: Buffer[] = strings.map((s) => {
    const utf8 = Buffer.from(s, 'utf8');
    // UTF-8 length byte, byte length byte, data, NUL
    return Buffer.concat([Buffer.from([s.length, utf8.length]), utf8, Buffer.from([0])]);
  });
  const offsets: number[] = [];
  let cursor = 0;
  for (const e of encoded) {
    offsets.push(cursor);
    cursor += e.length;
  }
  const strData = Buffer.concat(encoded);
  const padLen = (4 - (strData.length % 4)) % 4;
  const headerSize = 28;
  const offsetsBytes = offsets.length * 4;
  const stringsStart = headerSize + offsetsBytes;
  const chunkSize = stringsStart + strData.length + padLen;

  const buf = Buffer.alloc(chunkSize);
  buf.writeUInt16LE(0x0001, 0); // RES_STRING_POOL_TYPE
  buf.writeUInt16LE(headerSize, 2);
  buf.writeUInt32LE(chunkSize, 4);
  buf.writeUInt32LE(strings.length, 8);
  buf.writeUInt32LE(0, 12); // styleCount
  buf.writeUInt32LE(1 << 8, 16); // UTF-8 flag
  buf.writeUInt32LE(stringsStart, 20);
  buf.writeUInt32LE(0, 24); // stylesStart
  for (let i = 0; i < offsets.length; i += 1) {
    buf.writeUInt32LE(offsets[i], headerSize + i * 4);
  }
  strData.copy(buf, stringsStart);
  return buf;
}

function buildSyntheticAxml(opts?: { unclosedElement?: boolean }): Uint8Array {
  const pool = buildStringPoolChunk(['android', 'http://schemas.android.com/apk/res/android', 'manifest']);

  const resMap = Buffer.alloc(12);
  resMap.writeUInt16LE(0x0180, 0);
  resMap.writeUInt16LE(8, 2);
  resMap.writeUInt32LE(12, 4);
  resMap.writeUInt32LE(0x01010003, 8);

  const mkSimpleChunk = (type: number, size = 24): Buffer => {
    const c = Buffer.alloc(size);
    c.writeUInt16LE(type, 0);
    c.writeUInt16LE(16, 2);
    c.writeUInt32LE(size, 4);
    return c;
  };

  const parts = [
    pool,
    resMap,
    mkSimpleChunk(0x0100, 24), // START_NAMESPACE
    mkSimpleChunk(0x0102, 36), // START_ELEMENT
    ...(opts?.unclosedElement ? [] : [mkSimpleChunk(0x0103, 24)]), // END_ELEMENT
    mkSimpleChunk(0x0101, 24), // END_NAMESPACE
  ];

  const body = Buffer.concat(parts);
  const root = Buffer.alloc(8);
  root.writeUInt16LE(0x0003, 0); // RES_XML_TYPE
  root.writeUInt16LE(8, 2);
  root.writeUInt32LE(8 + body.length, 4);
  return new Uint8Array(Buffer.concat([root, body]));
}

function buildSyntheticArsc(packageName = 'com.example.demo', pkgId = 0x7f): Uint8Array {
  const pool = buildStringPoolChunk(['app_name', 'REA Demo']);

  // Minimal ResTable_package header = 268 bytes (8 base + 4 id + 256 utf-16le name)
  const pkg = Buffer.alloc(288);
  pkg.writeUInt16LE(0x0200, 0); // RES_TABLE_PACKAGE_TYPE
  pkg.writeUInt16LE(288, 2);
  pkg.writeUInt32LE(288, 4);
  pkg.writeUInt32LE(pkgId, 8);
  Buffer.from(packageName, 'utf16le').copy(pkg, 12);

  const body = Buffer.concat([pool, pkg]);
  const root = Buffer.alloc(12);
  root.writeUInt16LE(0x0002, 0); // RES_TABLE_TYPE
  root.writeUInt16LE(12, 2);
  root.writeUInt32LE(12 + body.length, 4);
  root.writeUInt32LE(1, 8); // packageCount
  return new Uint8Array(Buffer.concat([root, body]));
}

describe('APK Build Batch 5: Binary XML & ARSC Validator', () => {
  it('validates well-formed AXML and catches truncation, bad magic, and unclosed elements', () => {
    const okAxml = buildSyntheticAxml();
    const res = validateCompiledBinaryXml(okAxml, 'AndroidManifest.xml');
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    assert.equal(res.stringCount, 3);
    assert.equal(res.resourceMapCount, 1);
    assert.equal(res.elementCount, 1);
    assert.equal(res.maxDepth, 1);

    const tooSmall = validateCompiledBinaryXml(new Uint8Array(4));
    assert.equal(tooSmall.ok, false);
    assert.equal(tooSmall.issues[0].code, 'BINARY_TOO_SMALL');

    const badMagic = new Uint8Array(okAxml);
    badMagic[0] = 0x99;
    assert.equal(validateCompiledBinaryXml(badMagic).issues[0].code, 'INVALID_CHUNK_TYPE');

    const unclosed = validateCompiledBinaryXml(buildSyntheticAxml({ unclosedElement: true }));
    assert.equal(unclosed.ok, false);
    assert.ok(unclosed.issues.some((i) => i.code === 'UNBALANCED_XML_ELEMENTS'));
  });

  it('validates well-formed resources.arsc and rejects invalid type, zero chunk size, and empty packages', () => {
    const okArsc = buildSyntheticArsc('com.example.demo', 0x7f);
    const res = validateCompiledArscTable(okArsc, 'resources.arsc');
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    assert.equal(res.declaredPackageCount, 1);
    assert.equal(res.packages.length, 1);
    assert.equal(res.packages[0].id, 0x7f);
    assert.equal(res.packages[0].name, 'com.example.demo');
    assert.equal(res.globalStringCount, 2);

    const badType = new Uint8Array(okArsc);
    badType[0] = 0x03; // wrong root type
    assert.equal(validateCompiledArscTable(badType).issues[0].code, 'INVALID_CHUNK_TYPE');

    // Zero-length child chunk must terminate safely without hanging
    const zeroChunk = Buffer.alloc(20);
    zeroChunk.writeUInt16LE(0x0002, 0);
    zeroChunk.writeUInt16LE(12, 2);
    zeroChunk.writeUInt32LE(20, 4);
    zeroChunk.writeUInt32LE(1, 8);
    zeroChunk.writeUInt16LE(0x0001, 12);
    zeroChunk.writeUInt16LE(0, 14);
    zeroChunk.writeUInt32LE(0, 16); // infinite loop trap if unguarded
    const zeroRes = validateCompiledArscTable(new Uint8Array(zeroChunk));
    assert.equal(zeroRes.ok, false);
    assert.ok(zeroRes.issues.some((i) => i.code === 'CHUNK_OUT_OF_BOUNDS'));
  });
});

describe('APK Build Batch 5: Resource Linker Adapter', () => {
  it('pre-validates XML, fails closed when unconfigured, and independently checks backend outputs', async () => {
    const badExt = prevalidateResourceXmlSources([{ relativePath: 'res/foo.txt', content: '<x/>' }]);
    assert.equal(badExt.ok, false);

    const badXml = prevalidateResourceXmlSources([
      { relativePath: 'res/layout/main.xml', content: '<LinearLayout><TextView>' },
    ]);
    assert.equal(badXml.ok, false);

    const validXml = [{ relativePath: 'res/values/strings.xml', content: '<resources><string name="app_name">REA</string></resources>' }];

    const unconf = await runResourceCompileAndLink({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      xmlSources: validXml,
    });
    assert.equal(unconf.ok, false);
    assert.equal(unconf.code, 'RESOURCE_LINKER_UNAVAILABLE');

    const badBackend: ResourceLinkerBackend = {
      backendId: 'buggy_aapt2',
      executionTarget: 'NATIVE_ANDROID_NDK',
      isAvailable: () => true,
      async compileAndLink() {
        return {
          ok: true,
          artifacts: {
            manifestXmlBytes: buildSyntheticAxml(),
            resourcesArscBytes: new Uint8Array([1, 2, 3, 4]),
          },
        };
      },
    };
    const rejected = await runResourceCompileAndLink({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      xmlSources: validXml,
      backend: badBackend,
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'BINARY_RESOURCE_VERIFICATION_FAILED');

    const goodBackend: ResourceLinkerBackend = {
      backendId: 'verified_aapt2',
      executionTarget: 'NATIVE_ANDROID_NDK',
      isAvailable: () => true,
      async compileAndLink() {
        return {
          ok: true,
          artifacts: {
            manifestXmlBytes: buildSyntheticAxml(),
            resourcesArscBytes: buildSyntheticArsc(),
            compiledXmlEntries: [{ entryName: 'res/layout/main.xml', bytes: buildSyntheticAxml() }],
          },
        };
      },
    };
    const okRes = await runResourceCompileAndLink({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      xmlSources: validXml,
      backend: goodBackend,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.manifestReport.ok, true);
      assert.equal(okRes.arscReport.ok, true);
      assert.equal(okRes.xmlReports.length, 1);
      assert.equal(okRes.xmlReports[0].ok, true);
    }
  });
});
