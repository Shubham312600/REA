import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_SPLIT_APK_COUNT,
  isSafeSplitEntryPath,
  normalizeSignerDigests,
  validateSplitArchiveManifest,
  verifySplitSetCoherence,
} from '../splitArchiveHardening';

const CERT_A = 'a'.repeat(64);
const CERT_B = 'b'.repeat(64);
const CERT_C = 'c'.repeat(64);

describe('Local Execution Batch 10: ReaPackageInstallerPlugin & Split APK Hardening', () => {
  it('blocks traversal, duplicate names, colliding flattened APK names, and zip-bomb expansion ratios', () => {
    assert.equal(isSafeSplitEntryPath('base.apk'), true);
    assert.equal(isSafeSplitEntryPath('splits/config.arm64_v8a.apk'), true);
    assert.equal(isSafeSplitEntryPath('../evil.apk'), false);
    assert.equal(isSafeSplitEntryPath('/abs/base.apk'), false);
    assert.equal(isSafeSplitEntryPath('dir\\base.apk'), false);
    assert.equal(isSafeSplitEntryPath('base.apk\u0000.txt'), false);

    // Traversal rejected
    const traversal = validateSplitArchiveManifest([
      { name: '../escape.apk', compressedBytes: 100, uncompressedBytes: 200 },
    ]);
    assert.equal(traversal.ok, false);
    assert.equal(traversal.reasonCode, 'INVALID_ARGUMENT');

    // Duplicate case-insensitive entry rejected
    const dup = validateSplitArchiveManifest([
      { name: 'base.apk', compressedBytes: 100, uncompressedBytes: 200 },
      { name: 'BASE.APK', compressedBytes: 100, uncompressedBytes: 200 },
    ]);
    assert.equal(dup.ok, false);

    // Flattened filename collision rejected
    const collide = validateSplitArchiveManifest([
      { name: 'a/split.apk', compressedBytes: 100, uncompressedBytes: 200 },
      { name: 'b/split.apk', compressedBytes: 100, uncompressedBytes: 200 },
    ]);
    assert.equal(collide.ok, false);

    // Zip bomb expansion ratio rejected
    const bomb = validateSplitArchiveManifest([
      { name: 'base.apk', compressedBytes: 1000, uncompressedBytes: 50_000 },
    ]);
    assert.equal(bomb.ok, false);
    assert.equal(bomb.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');

    // Max split count enforced
    const tooMany = Array.from({ length: MAX_SPLIT_APK_COUNT + 1 }, (_, i) => ({
      name: `split_${i}.apk`,
      compressedBytes: 100,
      uncompressedBytes: 100,
    }));
    const capRes = validateSplitArchiveManifest(tooMany);
    assert.equal(capRes.ok, false);
    assert.equal(capRes.reasonCode, 'SPLIT_APK_MISMATCH');

    // Valid APKS bundle ignores non-APK metadata cleanly
    const valid = validateSplitArchiveManifest([
      { name: 'manifest.json', compressedBytes: 50, uncompressedBytes: 80 },
      { name: 'base.apk', compressedBytes: 10_000, uncompressedBytes: 15_000 },
      { name: 'split_config.arm64_v8a.apk', compressedBytes: 5_000, uncompressedBytes: 8_000 },
    ]);
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.acceptedApkEntries, ['base.apk', 'split_config.arm64_v8a.apk']);
    assert.equal(valid.ignoredNonApkCount, 1);
  });

  it('verifies full sorted multi-signer SHA-256 coherence across split sets', () => {
    assert.deepEqual(normalizeSignerDigests([CERT_B.toUpperCase(), CERT_A, CERT_A]), [CERT_A, CERT_B]);
    assert.equal(normalizeSignerDigests(['not-a-digest']), null);

    // Coherent multi-signer set regardless of order
    const ok = verifySplitSetCoherence([
      { relativePath: 'base.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_B, CERT_A] },
      { relativePath: 'split_en.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_A, CERT_B] },
    ]);
    assert.equal(ok.coherent, true);
    assert.deepEqual(ok.normalizedSignerSet, [CERT_A, CERT_B]);

    // Missing secondary signer rejected
    const secondaryMismatch = verifySplitSetCoherence([
      { relativePath: 'base.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_A, CERT_B] },
      { relativePath: 'split_en.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_A] },
    ]);
    assert.equal(secondaryMismatch.coherent, false);
    assert.equal(secondaryMismatch.reasonCode, 'SPLIT_APK_MISMATCH');

    // Different signer rejected
    const diffSigner = verifySplitSetCoherence([
      { relativePath: 'base.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_A] },
      { relativePath: 'split_en.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_C] },
    ]);
    assert.equal(diffSigner.coherent, false);

    // Package & version mismatch rejected
    const pkgMismatch = verifySplitSetCoherence([
      { relativePath: 'base.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_A] },
      { relativePath: 'other.apk', packageName: 'com.evil.app', versionCode: 42, signingCertSha256s: [CERT_A] },
    ]);
    assert.equal(pkgMismatch.coherent, false);
    assert.equal(pkgMismatch.reasonCode, 'SPLIT_APK_MISMATCH');

    const verMismatch = verifySplitSetCoherence([
      { relativePath: 'base.apk', packageName: 'com.example.app', versionCode: 42, signingCertSha256s: [CERT_A] },
      { relativePath: 'old.apk', packageName: 'com.example.app', versionCode: 41, signingCertSha256s: [CERT_A] },
    ]);
    assert.equal(verMismatch.coherent, false);
    assert.equal(verMismatch.reasonCode, 'SPLIT_APK_MISMATCH');
  });

  it('hardens ReaPackageInstallerPlugin.kt with strict package regex, multi-signer checks, and safe split archive staging', () => {
    const src = readFileSync('native/android/plugins/ReaPackageInstallerPlugin.kt', 'utf8');
    assert.match(src, /put\("pluginVersion", "1\.5\.0"\)/);
    assert.match(src, /private val PACKAGE_NAME_RE = Regex\("\^\[A-Za-z\]\[A-Za-z0-9_\]\*\(\\\\\.\[A-Za-z\]\[A-Za-z0-9_\]\*\)\+\$"\)/);
    assert.match(src, /private const val MAX_SPLIT_APK_COUNT = 64/);
    assert.match(src, /private const val MAX_EXPANSION_RATIO = 20L/);
    assert.match(src, /fun extractAllCertSha256s\(/);
    assert.match(src, /fun inspectArchiveSplitSet\(/);
    assert.match(src, /@PluginMethod\s+fun stageSafeSplitArchive\(/);
    assert.match(src, /@PluginMethod\s+fun inspectSplitSetCoherence\(/);
    assert.match(src, /params\.setAppPackageName\(coherence\.base\.packageName\)/);
    assert.match(src, /signingCertSha256s/);
    assert.match(src, /seenRel\.add\(rel\.lowercase\(\)\)/);
    assert.match(src, /seenCanon\.add\(resolved\.path\)/);
    assert.equal(src.includes('Regex("^[A-Za-z0-9._]+$")'), false);

    // Zero shell / forbidden permissions
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.equal(/Runtime\.getRuntime\(\)\.exec|ProcessBuilder|pm\s+install/i.test(codeOnly), false);
    assert.equal(/QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE/.test(codeOnly), false);
  });

  it('reports all 14 supported operations inside ReaPackageInstallerPlugin.checkHealth', () => {
    const src = readFileSync('native/android/plugins/ReaPackageInstallerPlugin.kt', 'utf8');
    for (const op of [
      'stageSafeSplitArchive',
      'inspectSplitSetCoherence',
      'commitWorkspaceInstallSession',
      'verifyInstalledPackage',
      'launchInstalledPackage',
      'getCapabilities',
      'getLastOperationDiagnostics',
      'checkHealth',
    ]) {
      assert.match(src, new RegExp(`put\\("${op}"\\)`), `Missing ${op} in checkHealth supportedOperations`);
    }
  });
});
