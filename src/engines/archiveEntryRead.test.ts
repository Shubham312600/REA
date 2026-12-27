import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  extractArchiveEntriesByPaths,
  isProbablyTextEntry,
  normalizeArchiveLookupPath,
  prioritizeExtractionPaths,
} from './apkEngine';
import { getArtifactEditCapability, validateArtifactContent } from './editorEngine';

describe('archiveEntryRead (v2.0.2 uncached asset reading & prioritization)', () => {
  it('normalizes extracted/vN/ and ./ prefixes while rejecting traversal paths', () => {
    const ok1 = normalizeArchiveLookupPath('extracted/v1/assets/builddatas.json');
    assert.deepEqual(ok1, { ok: true, normalizedPath: 'assets/builddatas.json' });

    const ok2 = normalizeArchiveLookupPath('./assets/therouter/routeMap.json');
    assert.deepEqual(ok2, { ok: true, normalizedPath: 'assets/therouter/routeMap.json' });

    for (const bad of ['../secret.json', '/etc/passwd', 'assets\\a.json', 'assets/a\0.json', 'assets/%2e%2e/x.json']) {
      const res = normalizeArchiveLookupPath(bad);
      assert.equal(res.ok, false, `Expected rejection for ${bad}`);
    }
  });

  it('extracts uncached JSON assets on demand from APK and split XAPK containers', () => {
    const buildDatas = JSON.stringify({ channel: 'prod', version: 42 });
    const routeMap = JSON.stringify([{ path: '/home', className: 'com.example.HomeActivity' }]);

    const innerApk = zipSync({
      'AndroidManifest.xml': strToU8('<manifest package="com.example.app" />'),
      'assets/builddatas.json': strToU8(buildDatas),
      'assets/therouter/routeMap.json': strToU8(routeMap),
      'res/raw/large.bin': new Uint8Array(4096),
    });

    // Single APK lookup using both plain and extracted/v1/ prefixed paths
    const single = extractArchiveEntriesByPaths(
      innerApk,
      'APK',
      ['extracted/v1/assets/builddatas.json', 'assets/therouter/routeMap.json', '../evil.txt'],
      1024,
    );
    assert.equal(single.entries.size, 2);
    assert.equal(new TextDecoder().decode(single.entries.get('assets/builddatas.json')), buildDatas);
    assert.equal(new TextDecoder().decode(single.entries.get('assets/therouter/routeMap.json')), routeMap);
    assert.equal(single.rejectedPaths.has('../evil.txt'), true);

    // Oversized entry enforcement
    const capped = extractArchiveEntriesByPaths(innerApk, 'APK', ['res/raw/large.bin'], 512);
    assert.equal(capped.entries.size, 0);
    assert.equal(capped.oversizedPaths.has('res/raw/large.bin'), true);

    // Split XAPK container wrapping base.apk
    const splitXapk = zipSync({
      'base.apk': innerApk,
      'config.arm64_v8a.apk': zipSync({ 'lib/arm64-v8a/libdemo.so': new Uint8Array([0x7f, 0x45, 0x4c, 0x46]) }),
    });
    const splitRes = extractArchiveEntriesByPaths(
      splitXapk,
      'XAPK',
      ['assets/builddatas.json', 'assets/therouter/routeMap.json'],
      1024,
    );
    assert.equal(splitRes.entries.size, 2);
    assert.equal(new TextDecoder().decode(splitRes.entries.get('assets/builddatas.json')), buildDatas);
    assert.equal(new TextDecoder().decode(splitRes.entries.get('assets/therouter/routeMap.json')), routeMap);
  });

  it('prioritizes text assets ahead of binary drawables while keeping res/xml higher', () => {
    assert.equal(isProbablyTextEntry('assets/config.yaml'), true);
    assert.equal(isProbablyTextEntry('assets/builddatas.json'), true);
    assert.equal(isProbablyTextEntry('assets/blob.bin'), false);

    const ordered = prioritizeExtractionPaths([
      'res/drawable/bg.png',
      'assets/video.bin',
      'assets/builddatas.json',
      'res/xml/network_security.xml',
      'assets/therouter/routeMap.json',
    ]);
    assert.deepEqual(ordered, [
      'res/xml/network_security.xml',
      'assets/builddatas.json',
      'assets/therouter/routeMap.json',
      'res/drawable/bg.png',
      'assets/video.bin',
    ]);
  });

  it('keeps JSON assets editable and reconstructed Java-like strictly read-only', () => {
    const jsonCap = getArtifactEditCapability('assets/builddatas.json');
    assert.equal(jsonCap.format, 'TEXT_RESOURCE');
    assert.equal(jsonCap.canSave, true);

    const validJson = validateArtifactContent('assets/therouter/routeMap.json', 'TEXT_RESOURCE', '[{"path":"/home"}]');
    assert.equal(validJson.status, 'VALID');

    const javaCap = getArtifactEditCapability('src/a/RouterMap__TheRouter__1561463634.java');
    assert.equal(javaCap.format, 'JAVA_LIKE_RECONSTRUCTED');
    assert.equal(javaCap.supportLevel, 'READ_ONLY');
    assert.equal(javaCap.canSave, false);

    const smaliCap = getArtifactEditCapability('smali/a/RouterMap__TheRouter__1561463634.smali');
    assert.equal(smaliCap.format, 'SMALI');
    assert.equal(smaliCap.canSave, true);
  });
});
