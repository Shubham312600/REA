import test from 'node:test';
import assert from 'node:assert/strict';

import {
  IncrementalBuildCacheStore,
  INCREMENTAL_CACHE_SCHEMA_VERSION,
  computeStageCacheKey,
  planIncrementalStageReuse,
} from '../features/apkBuild/incrementalBuildCache';
import {
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
} from '../features/apkBuild/buildContracts';
import {
  analyzeApkRebuildImpactClosure,
  analyzeChangeImpact,
} from '../../server/multiAgent/repoIntelligence/impactAnalyzer';

const SRC_SHA = 'a'.repeat(64);
const ENTRY_SHA_1 = '1'.repeat(64);
const ENTRY_SHA_2 = '2'.repeat(64);
const ARTIFACT_SHA_1 = '3'.repeat(64);
const ARTIFACT_SHA_2 = '4'.repeat(64);
const CERT_SHA_1 = '5'.repeat(64);
const CERT_SHA_2 = '6'.repeat(64);

test('computeStageCacheKey is deterministic and reacts to every build input dimension', async () => {
  const baseKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'res/values/strings.xml': ENTRY_SHA_2, 'AndroidManifest.xml': ENTRY_SHA_1 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.7.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_1,
  });

  // Key ordering of inputEntryHashes must not change the digest.
  const reorderedKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'AndroidManifest.xml': ENTRY_SHA_1, 'res/values/strings.xml': ENTRY_SHA_2 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.7.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_1,
  });
  assert.equal(baseKey, reorderedKey);

  // Input hash change -> new key
  const changedInputKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'AndroidManifest.xml': ENTRY_SHA_2, 'res/values/strings.xml': ENTRY_SHA_2 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.7.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_1,
  });
  assert.notEqual(baseKey, changedInputKey);

  // Toolchain version change -> new key
  const changedToolchainKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'AndroidManifest.xml': ENTRY_SHA_1, 'res/values/strings.xml': ENTRY_SHA_2 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.8.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_1,
  });
  assert.notEqual(baseKey, changedToolchainKey);

  // Target API change -> new key
  const changedApiKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'AndroidManifest.xml': ENTRY_SHA_1, 'res/values/strings.xml': ENTRY_SHA_2 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.7.0',
    targetApiLevel: 34,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_1,
  });
  assert.notEqual(baseKey, changedApiKey);

  // 16 KiB alignment toggle -> new key
  const changedAlignKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'AndroidManifest.xml': ENTRY_SHA_1, 'res/values/strings.xml': ENTRY_SHA_2 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.7.0',
    targetApiLevel: 35,
    alignNative16Kb: false,
    signingCertSha256: CERT_SHA_1,
  });
  assert.notEqual(baseKey, changedAlignKey);

  // Signing cert change does NOT invalidate COMPILE_RESOURCES,
  // but DOES invalidate SIGN_APK.
  const sameCompileCertKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'AndroidManifest.xml': ENTRY_SHA_1, 'res/values/strings.xml': ENTRY_SHA_2 },
    toolchainId: 'aapt2-host',
    toolchainVersion: '8.7.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_2,
  });
  assert.equal(baseKey, sameCompileCertKey);

  const signKey1 = await computeStageCacheKey({
    stage: 'SIGN_APK',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'aligned.apk': ARTIFACT_SHA_1 },
    toolchainId: 'apksigner-host',
    toolchainVersion: '35.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_1,
  });
  const signKey2 = await computeStageCacheKey({
    stage: 'SIGN_APK',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'aligned.apk': ARTIFACT_SHA_1 },
    toolchainId: 'apksigner-host',
    toolchainVersion: '35.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: CERT_SHA_2,
  });
  assert.notEqual(signKey1, signKey2);
});

test('IncrementalBuildCacheStore enforces hit/miss/corrupt/clean diagnostics, LRU pruning, and secret hygiene', async () => {
  let clock = 1000;
  const cache = new IncrementalBuildCacheStore({
    maxBytes: 300,
    maxEntries: 2,
    nowMs: () => (clock += 10),
    nowIso: () => '2026-12-30T00:00:00.000Z',
  });

  const compileKey = await computeStageCacheKey({
    stage: 'COMPILE_RESOURCES',
    sourceApkSha256: SRC_SHA,
    inputEntryHashes: { 'res/values/strings.xml': ENTRY_SHA_1 },
    toolchainId: 'aapt2',
    toolchainVersion: '1.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
  });

  cache.set({
    stage: 'COMPILE_RESOURCES',
    cacheKey: compileKey,
    sourceApkSha256: SRC_SHA,
    toolchainId: 'aapt2',
    toolchainVersion: '1.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: null,
    inputPaths: ['res/values/strings.xml'],
    artifactDigestSha256: ARTIFACT_SHA_1,
    artifacts: [{ relativePath: 'out/resources.arsc', sha256Hex: ARTIFACT_SHA_1, byteSize: 120 }],
  });

  // Clean mode always bypasses cache
  const cleanResult = cache.get('COMPILE_RESOURCES', compileKey, 'aapt2', '1.0.0', { mode: 'clean' });
  assert.equal(cleanResult.status, 'BYPASSED_CLEAN_MODE');
  assert.equal(cleanResult.reusable, false);

  // Toolchain mismatch reports MISS_TOOLCHAIN_CHANGED
  const tcMismatch = cache.get('COMPILE_RESOURCES', compileKey, 'aapt2', '2.0.0');
  assert.equal(tcMismatch.status, 'MISS_TOOLCHAIN_CHANGED');

  // Key mismatch reports MISS_KEY_CHANGED
  const keyMismatch = cache.get('COMPILE_RESOURCES', ENTRY_SHA_2, 'aapt2', '1.0.0');
  assert.equal(keyMismatch.status, 'MISS_KEY_CHANGED');

  // Matching key + matching artifact digest -> HIT
  const hit = cache.get('COMPILE_RESOURCES', compileKey, 'aapt2', '1.0.0', {
    actualArtifactDigestSha256: ARTIFACT_SHA_1,
  });
  assert.equal(hit.status, 'HIT');
  assert.equal(hit.reusable, true);

  // Corrupt artifact digest -> MISS_ARTIFACT_CORRUPT and auto-evicted
  const corrupt = cache.get('COMPILE_RESOURCES', compileKey, 'aapt2', '1.0.0', {
    actualArtifactDigestSha256: ARTIFACT_SHA_2,
  });
  assert.equal(corrupt.status, 'MISS_ARTIFACT_CORRUPT');
  assert.equal(cache.size(), 0);

  // Secret keys rejected on both key computation and cache storage
  await assert.rejects(() =>
    computeStageCacheKey({
      stage: 'SIGN_APK',
      sourceApkSha256: SRC_SHA,
      inputEntryHashes: { 'aligned.apk': ARTIFACT_SHA_1 },
      toolchainId: 'apksigner',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      password: 'should-fail',
    } as unknown as Parameters<typeof computeStageCacheKey>[0]),
  );

  assert.throws(() =>
    cache.set({
      stage: 'SIGN_APK',
      cacheKey: compileKey,
      sourceApkSha256: SRC_SHA,
      toolchainId: 'apksigner',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      signingCertSha256: CERT_SHA_1,
      inputPaths: ['aligned.apk'],
      artifactDigestSha256: ARTIFACT_SHA_1,
      artifacts: [{ relativePath: 'out/signed.apk', sha256Hex: ARTIFACT_SHA_1, byteSize: 50 }],
      privateKeyPem: 'forbidden',
    } as unknown as Parameters<IncrementalBuildCacheStore['set']>[0]),
  );

  // LRU pruning respects maxBytes
  cache.set({
    stage: 'COMPILE_RESOURCES',
    cacheKey: compileKey,
    sourceApkSha256: SRC_SHA,
    toolchainId: 'aapt2',
    toolchainVersion: '1.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: null,
    inputPaths: ['res/values/strings.xml'],
    artifactDigestSha256: ARTIFACT_SHA_1,
    artifacts: [{ relativePath: 'out/resources.arsc', sha256Hex: ARTIFACT_SHA_1, byteSize: 160 }],
  });
  cache.set({
    stage: 'ASSEMBLE_SMALI',
    cacheKey: ENTRY_SHA_1,
    sourceApkSha256: SRC_SHA,
    toolchainId: 'smali',
    toolchainVersion: '3.0.0',
    targetApiLevel: 35,
    alignNative16Kb: true,
    signingCertSha256: null,
    inputPaths: ['smali/Main.smali'],
    artifactDigestSha256: ARTIFACT_SHA_2,
    artifacts: [{ relativePath: 'out/classes.dex', sha256Hex: ARTIFACT_SHA_2, byteSize: 160 }],
  });
  assert.equal(cache.size(), 1);
  assert.equal(cache.listEntries()[0].stage, 'ASSEMBLE_SMALI');

  // Round-trip export/import & schema validation
  const exported = cache.exportState();
  assert.equal(exported.schemaVersion, INCREMENTAL_CACHE_SCHEMA_VERSION);
  assert.deepEqual(findForbiddenSecretKeys(exported), []);

  const restored = new IncrementalBuildCacheStore({ maxBytes: 300, maxEntries: 2 });
  const badImport = restored.importState({ schemaVersion: 99, entries: [] });
  assert.equal(badImport.ok, false);

  const okImport = restored.importState(exported);
  assert.equal(okImport.ok, true);
  if (okImport.ok) {
    assert.equal(okImport.importedCount, 1);
  }
  assert.equal(restored.size(), 1);
});

test('planIncrementalStageReuse propagates invalidation downstream and honors signing custody changes', async () => {
  const cache = new IncrementalBuildCacheStore();
  const stageInputs: Record<
    string,
    { cacheKey: string; toolchainId: string; toolchainVersion: string; signingCustodyChanged?: boolean }
  > = {};

  for (let i = 0; i < REBUILD_PIPELINE_STAGES.length; i += 1) {
    const stage = REBUILD_PIPELINE_STAGES[i];
    const key = await computeStageCacheKey({
      stage,
      sourceApkSha256: SRC_SHA,
      inputEntryHashes: { [`stage-${i}.bin`]: ENTRY_SHA_1 },
      toolchainId: 'rea-tool',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      signingCertSha256: stage === 'SIGN_APK' ? CERT_SHA_1 : null,
    });
    stageInputs[stage] = {
      cacheKey: key,
      toolchainId: 'rea-tool',
      toolchainVersion: '1.0.0',
    };
    cache.set({
      stage,
      cacheKey: key,
      sourceApkSha256: SRC_SHA,
      toolchainId: 'rea-tool',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      signingCertSha256: stage === 'SIGN_APK' ? CERT_SHA_1 : null,
      inputPaths: [`stage-${i}.bin`],
      artifactDigestSha256: ARTIFACT_SHA_1,
      artifacts: [{ relativePath: `out/${stage}.bin`, sha256Hex: ARTIFACT_SHA_1, byteSize: 32 }],
    });
  }

  // Miss on ASSEMBLE_SMALI invalidates ASSEMBLE_SMALI through COMPARE_AND_REPORT.
  stageInputs.ASSEMBLE_SMALI = {
    ...stageInputs.ASSEMBLE_SMALI,
    cacheKey: ENTRY_SHA_2,
  };
  const plan = planIncrementalStageReuse({
    cache,
    mode: 'incremental',
    stageInputs,
  });
  assert.deepEqual(plan.reusableStages, [
    'VALIDATE_PROJECT',
    'VALIDATE_EDITS',
    'RECONSTRUCT_STAGING',
    'COMPILE_RESOURCES',
  ]);
  assert.deepEqual(plan.stagesToRun, [
    'ASSEMBLE_SMALI',
    'PACKAGE_APK',
    'ALIGN_APK',
    'SIGN_APK',
    'VERIFY_OUTPUT',
    'COMPARE_AND_REPORT',
  ]);
  const signItem = plan.items.find((it) => it.stage === 'SIGN_APK');
  assert.equal(signItem?.invalidatedByStage, 'ASSEMBLE_SMALI');

  // Signing custody change forces SIGN_APK fresh even when cache key matches.
  const custodyRes = cache.get('SIGN_APK', stageInputs.SIGN_APK.cacheKey, 'rea-tool', '1.0.0', {
    signingCustodyChanged: true,
  });
  assert.equal(custodyRes.status, 'BYPASSED_SIGNING_CUSTODY');
  assert.equal(custodyRes.reusable, false);
});

test('analyzeApkRebuildImpactClosure maps edits accurately with cycle-safe transitive closure', () => {
  // Asset-only edit skips COMPILE_RESOURCES & ASSEMBLE_SMALI
  const assetReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['assets/config.json'],
    mode: 'incremental',
  });
  assert.deepEqual(assetReport.stagesToRun, [
    'PACKAGE_APK',
    'ALIGN_APK',
    'SIGN_APK',
    'VERIFY_OUTPUT',
    'COMPARE_AND_REPORT',
  ]);
  assert.ok(assetReport.stagesToReuse.includes('COMPILE_RESOURCES'));
  assert.ok(assetReport.stagesToReuse.includes('ASSEMBLE_SMALI'));
  assert.equal(assetReport.riskLevel, 'low');

  // Smali edit skips COMPILE_RESOURCES
  const smaliReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['smali/com/example/MainActivity.smali'],
    mode: 'incremental',
  });
  assert.ok(smaliReport.stagesToRun.includes('ASSEMBLE_SMALI'));
  assert.ok(smaliReport.stagesToReuse.includes('COMPILE_RESOURCES'));
  assert.equal(smaliReport.riskLevel, 'medium');

  // Resource edit + cycle-safe transitive dependent in smali pulls in both stages
  const transitiveReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['res/values/strings.xml'],
    mode: 'incremental',
    entryDependentsByPath: {
      'res/values/strings.xml': ['smali/com/example/Strings.smali'],
      'smali/com/example/Strings.smali': ['res/values/strings.xml'],
    },
  });
  assert.deepEqual(transitiveReport.transitiveImpactedPaths, ['smali/com/example/Strings.smali']);
  assert.ok(transitiveReport.stagesToRun.includes('COMPILE_RESOURCES'));
  assert.ok(transitiveReport.stagesToRun.includes('ASSEMBLE_SMALI'));

  // Manifest edit is critical
  const manifestReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['AndroidManifest.xml'],
    mode: 'incremental',
  });
  assert.equal(manifestReport.riskLevel, 'critical');
  assert.ok(manifestReport.stagesToRun.includes('COMPILE_RESOURCES'));

  // Native .so edit requires alignment check and high risk
  const nativeReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['lib/arm64-v8a/libcore.so'],
    mode: 'incremental',
  });
  assert.equal(nativeReport.requiresNative16KbAlignmentCheck, true);
  assert.equal(nativeReport.riskLevel, 'high');
  assert.ok(nativeReport.stagesToRun.includes('PACKAGE_APK'));
  assert.ok(nativeReport.stagesToRun.includes('ALIGN_APK'));

  // Signing-profile change only
  const signingReport = analyzeApkRebuildImpactClosure({
    changedPaths: [],
    mode: 'incremental',
    hasSigningProfileChange: true,
  });
  assert.deepEqual(signingReport.stagesToRun, ['SIGN_APK', 'VERIFY_OUTPUT', 'COMPARE_AND_REPORT']);

  // Toolchain change & clean mode force all 10 stages
  const toolchainReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['assets/a.txt'],
    mode: 'incremental',
    hasToolchainChange: true,
  });
  assert.equal(toolchainReport.stagesToRun.length, REBUILD_PIPELINE_STAGES.length);

  const cleanReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['assets/a.txt'],
    mode: 'clean',
  });
  assert.equal(cleanReport.stagesToRun.length, REBUILD_PIPELINE_STAGES.length);

  // Path traversal rejected safely
  const unsafeReport = analyzeApkRebuildImpactClosure({
    changedPaths: ['../etc/passwd'],
    mode: 'incremental',
  });
  assert.deepEqual(unsafeReport.rejectedUnsafePaths, ['../etc/passwd']);
  assert.deepEqual(unsafeReport.directlyChangedPaths, []);

  // Existing analyzeChangeImpact remains intact and callable
  const legacyReport = analyzeChangeImpact({
    repoKey: 'test/repo',
    changedPaths: ['src/app.ts'],
    symbols: [],
  });
  assert.equal(legacyReport.repoKey, 'test/repo');
});
