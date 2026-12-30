import test from 'node:test';
import assert from 'node:assert/strict';

import type { ExtractionReport, InspectorProject } from '../core/models';
import {
  compareOriginalVsRebuiltApk,
  exportDifferentialBuildReportMarkdown,
} from './apkCompareEngine';
import {
  BuildManifestStore,
  BUILD_MANIFEST_SCHEMA_VERSION,
  compareBuildManifests,
  createReproducibleBuildManifest,
  verifyBuildManifestIntegrity,
  type ReproducibleBuildManifest,
} from '../features/apkBuild/buildManifestStore';
import { findForbiddenSecretKeys } from '../features/apkBuild/buildContracts';

const SRC_SHA = 'a'.repeat(64);
const OUT_SHA_1 = 'b'.repeat(64);
const OUT_SHA_2 = 'c'.repeat(64);
const ART_SHA_1 = '1'.repeat(64);
const ART_SHA_2 = '2'.repeat(64);
const CERT_SHA_1 = 'd'.repeat(64);
const CERT_SHA_2 = 'e'.repeat(64);

function makeProject(id: string, name: string, sha256Hex: string, byteSize: number): InspectorProject {
  return {
    id,
    name,
    packageNameHint: 'com.demo.rebuilt',
    versionName: '1.0.0',
    versionCode: 10,
    minSdkVersion: 24,
    targetSdkVersion: 35,
    appLabel: 'Demo',
    containerType: 'APK',
    internalSourceCopyPath: null,
    dexCount: 1,
    nativeAbis: ['arm64-v8a'],
    splitCount: 1,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'INDEXED',
    latestExtractionStatus: 'COMPLETED',
    latestExtractionVersion: 1,
    fileMetadata: {
      displayName: `${name}.apk`,
      byteSize,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex,
      sourceUriReference: 'file://test',
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: `projects/${id}`,
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 1000,
  };
}

function makeExtraction(
  projectId: string,
  opts: {
    debuggable?: boolean;
    permissions: string[];
    components: Array<{ kind: 'activity' | 'service' | 'receiver' | 'provider'; name: string; exported: boolean | null }>;
    artifacts: Array<{
      path: string;
      category: ExtractionReport['artifacts'][number]['category'];
      byteSize: number;
      sha256Hex: string;
    }>;
  },
): ExtractionReport {
  return {
    projectId,
    extractionVersion: 1,
    status: 'COMPLETED',
    completedAtEpochMs: 2000,
    totalEntries: opts.artifacts.length,
    totalUncompressedBytes: opts.artifacts.reduce((s, a) => s + a.byteSize, 0),
    categoryCounts: {
      MANIFEST: 1,
      DEX: 1,
      RESOURCES: 0,
      LAYOUTS: 0,
      ASSETS: 0,
      NATIVE_LIBS: 1,
      SIGNING: 0,
      OTHER: 0,
    },
    warnings: [],
    manifestOverview: {
      packageName: 'com.demo.rebuilt',
      versionName: '1.0.0',
      versionCode: 10,
      minSdkVersion: 24,
      targetSdkVersion: 35,
      appLabel: 'Demo',
      debuggable: opts.debuggable ?? false,
      resizeableActivity: true,
      permissions: opts.permissions,
      components: opts.components.map((c) => ({ ...c, isLauncher: false, intentActions: [] })),
      decodedXml: '<manifest/>',
      isBinaryDecoded: true,
      warnings: [],
    },
    artifacts: opts.artifacts.map((a, idx) => ({
      id: `art_${idx}`,
      projectId,
      extractionVersion: 1,
      archivePath: a.path,
      outputRelativePath: a.path,
      category: a.category,
      byteSize: a.byteSize,
      compressedSize: Math.max(1, Math.floor(a.byteSize / 2)),
      sha256Hex: a.sha256Hex,
      isText: false,
      storedContent: false,
    })),
  };
}

test('createReproducibleBuildManifest creates deeply frozen, tamper-evident manifests with zero secrets', async () => {
  const m1 = await createReproducibleBuildManifest({
    buildId: 'bld_001',
    projectId: 'proj_1',
    snapshotId: 'snap_1',
    sourceApkSha256: SRC_SHA,
    revisionIds: ['rev_2', 'rev_1', 'rev_1'],
    mode: 'incremental',
    targetFormat: 'single_apk',
    targetApiLevel: 35,
    alignNative16Kb: true,
    toolchainVersions: [
      { toolId: 'zip_pack', version: '1.0.0', executionTarget: 'IN_PROCESS_JS' },
      { toolId: 'zip_align', version: '1.0.0', executionTarget: 'IN_PROCESS_JS' },
    ],
    signingProfileRef: {
      profileId: 'prof_debug',
      label: 'Local Debug',
      kind: 'DEBUG_TEST',
      certificateSha256: CERT_SHA_1,
      subjectLabel: 'CN=Debug',
    } as Parameters<typeof createReproducibleBuildManifest>[0]['signingProfileRef'],
    outputApkSha256: OUT_SHA_1,
    outputByteSize: 1024,
    outputArtifacts: [
      { relativePath: 'out/app-signed.apk', kind: 'signed_apk', sha256Hex: OUT_SHA_1, byteSize: 1024, verified: true },
    ],
    createdAtIso: '2026-12-30T01:00:00.000Z',
  });

  // Deduplicated and sorted revisionIds + toolchainVersions
  assert.deepEqual(m1.revisionIds, ['rev_1', 'rev_2']);
  assert.equal(m1.toolchainVersions[0].toolId, 'zip_align');
  assert.equal(Object.isFrozen(m1), true);
  assert.equal(Object.isFrozen(m1.revisionIds), true);
  assert.deepEqual(findForbiddenSecretKeys(m1), []);

  const integrity = await verifyBuildManifestIntegrity(m1);
  assert.equal(integrity.ok, true);

  // Tampering with outputApkSha256 fails integrity verification
  const tampered: ReproducibleBuildManifest = {
    ...JSON.parse(JSON.stringify(m1)),
    outputApkSha256: OUT_SHA_2,
  };
  const tamperedCheck = await verifyBuildManifestIntegrity(tampered);
  assert.equal(tamperedCheck.ok, false);
  assert.ok(tamperedCheck.errors.some((e) => e.includes('mismatch')));

  // Secret keys rejected immediately
  await assert.rejects(() =>
    createReproducibleBuildManifest({
      buildId: 'bld_bad',
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      sourceApkSha256: SRC_SHA,
      revisionIds: ['rev_1'],
      mode: 'clean',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      toolchainVersions: [],
      signingProfileRef: null,
      outputApkSha256: null,
      outputByteSize: 0,
      outputArtifacts: [],
      storePassword: 'secret',
    } as unknown as Parameters<typeof createReproducibleBuildManifest>[0]),
  );
});

test('BuildManifestStore enforces immutability, tracing by output SHA-256, diffing, and round-trip import', async () => {
  const store = new BuildManifestStore({ nowIso: () => '2026-12-30T01:10:00.000Z' });
  const base = await createReproducibleBuildManifest({
    buildId: 'bld_base',
    projectId: 'proj_alpha',
    snapshotId: 'snap_1',
    sourceApkSha256: SRC_SHA,
    revisionIds: ['rev_1'],
    mode: 'clean',
    targetFormat: 'single_apk',
    targetApiLevel: 35,
    alignNative16Kb: true,
    toolchainVersions: [{ toolId: 'zip_pack', version: '1.0.0', executionTarget: 'IN_PROCESS_JS' }],
    signingProfileRef: {
      profileId: 'prof_1',
      label: 'Profile 1',
      kind: 'DEBUG_TEST',
      certificateSha256: CERT_SHA_1,
    } as Parameters<typeof createReproducibleBuildManifest>[0]['signingProfileRef'],
    outputApkSha256: OUT_SHA_1,
    outputByteSize: 500,
    outputArtifacts: [{ relativePath: 'out/a.apk', kind: 'signed_apk', sha256Hex: OUT_SHA_1, byteSize: 500, verified: true }],
    createdAtIso: '2026-12-30T01:00:00.000Z',
  });

  const changed = await createReproducibleBuildManifest({
    buildId: 'bld_next',
    projectId: 'proj_alpha',
    snapshotId: 'snap_2',
    sourceApkSha256: SRC_SHA,
    revisionIds: ['rev_1', 'rev_2'],
    mode: 'incremental',
    targetFormat: 'single_apk',
    targetApiLevel: 35,
    alignNative16Kb: false,
    toolchainVersions: [{ toolId: 'zip_pack', version: '1.1.0', executionTarget: 'IN_PROCESS_JS' }],
    signingProfileRef: {
      profileId: 'prof_2',
      label: 'Profile 2',
      kind: 'RELEASE',
      certificateSha256: CERT_SHA_2,
    } as Parameters<typeof createReproducibleBuildManifest>[0]['signingProfileRef'],
    outputApkSha256: OUT_SHA_2,
    outputByteSize: 650,
    outputArtifacts: [{ relativePath: 'out/b.apk', kind: 'signed_apk', sha256Hex: OUT_SHA_2, byteSize: 650, verified: true }],
    createdAtIso: '2026-12-30T01:05:00.000Z',
  });

  await store.save(base);
  // Idempotent save with identical hash succeeds
  await store.save(base);
  // Conflicting save for same buildId throws
  const conflict = await createReproducibleBuildManifest({
    buildId: 'bld_base',
    projectId: 'proj_alpha',
    snapshotId: 'snap_different',
    sourceApkSha256: SRC_SHA,
    revisionIds: ['rev_99'],
    mode: 'clean',
    targetFormat: 'single_apk',
    targetApiLevel: 35,
    alignNative16Kb: true,
    toolchainVersions: [],
    signingProfileRef: null,
    outputApkSha256: OUT_SHA_2,
    outputByteSize: 999,
    outputArtifacts: [],
  });
  await assert.rejects(() => store.save(conflict));

  await store.save(changed);
  assert.equal(store.size(), 2);
  assert.equal(store.listByProject('proj_alpha')[0].buildId, 'bld_next');
  assert.equal(store.traceByOutputSha256(OUT_SHA_1)[0].buildId, 'bld_base');

  const diff = compareBuildManifests(base, changed);
  assert.equal(diff.reproducibleMatch, false);
  assert.equal(diff.outputHashChanged, true);
  assert.equal(diff.alignmentModeChanged, true);
  assert.equal(diff.signingCertChanged, true);
  assert.deepEqual(diff.addedRevisionIds, ['rev_2']);
  assert.deepEqual(diff.toolchainChanges.versionChanged, [
    { toolId: 'zip_pack', fromVersion: '1.0.0', toVersion: '1.1.0' },
  ]);

  const exported = store.exportState();
  assert.equal(exported.schemaVersion, BUILD_MANIFEST_SCHEMA_VERSION);
  const restored = new BuildManifestStore();
  const imported = await restored.importState(exported);
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.importedCount, 2);
    assert.equal(imported.rejectedCount, 0);
  }
  assert.equal((await restored.importState({ schemaVersion: 99, manifests: [] })).ok, false);
});

test('compareOriginalVsRebuiltApk detects signer change, alignment regression, split mismatch, and risk flags', () => {
  const leftProject = makeProject('p_orig', 'original', SRC_SHA, 1000);
  const rightProject = makeProject('p_rebuilt', 'rebuilt', OUT_SHA_1, 1400);

  const leftExtraction = makeExtraction('p_orig', {
    debuggable: false,
    permissions: ['android.permission.INTERNET'],
    components: [{ kind: 'activity', name: 'com.demo.MainActivity', exported: true }],
    artifacts: [
      { path: 'classes.dex', category: 'DEX', byteSize: 400, sha256Hex: ART_SHA_1 },
      { path: 'lib/arm64-v8a/libcore.so', category: 'NATIVE_LIBS', byteSize: 500, sha256Hex: ART_SHA_1 },
    ],
  });

  const rightExtraction = makeExtraction('p_rebuilt', {
    debuggable: true,
    permissions: ['android.permission.INTERNET', 'android.permission.CAMERA'],
    components: [
      { kind: 'activity', name: 'com.demo.MainActivity', exported: true },
      { kind: 'service', name: 'com.demo.DebugService', exported: true },
    ],
    artifacts: [
      { path: 'classes.dex', category: 'DEX', byteSize: 600, sha256Hex: ART_SHA_2 },
      { path: 'lib/arm64-v8a/libcore.so', category: 'NATIVE_LIBS', byteSize: 700, sha256Hex: ART_SHA_2 },
    ],
  });

  const diff = compareOriginalVsRebuiltApk({
    baseline: { project: leftProject, extraction: leftExtraction },
    candidate: { project: rightProject, extraction: rightExtraction },
    baselineSignerCertSha256: CERT_SHA_1,
    candidateSignerCertSha256: CERT_SHA_2,
    baselineAlignment: {
      ok: true,
      alignNative16Kb: true,
      checkedStoredEntries: 2,
      alignedEntries: 2,
      misalignedEntries: [],
    },
    candidateAlignment: {
      ok: false,
      alignNative16Kb: true,
      checkedStoredEntries: 2,
      alignedEntries: 1,
      misalignedEntries: [
        { path: 'lib/arm64-v8a/libcore.so', dataOffset: 100, requiredAlignment: 16384, misalignmentBytes: 100 },
      ],
    },
    baselineSplits: [{ fileName: 'base.apk', sha256Hex: SRC_SHA, byteSize: 1000, packageName: 'com.demo.rebuilt' }],
    candidateSplits: [
      { fileName: 'base.apk', sha256Hex: OUT_SHA_1, byteSize: 1400, packageName: 'com.demo.rebuilt' },
      { fileName: 'split_arm64.apk', sha256Hex: OUT_SHA_2, byteSize: 300, packageName: 'com.other.pkg' },
    ],
    buildManifestId: 'bld_next',
    outputApkSha256: OUT_SHA_1,
  });

  assert.equal(diff.signerCertChanged, true);
  assert.equal(diff.alignment.regressedPaths[0], 'lib/arm64-v8a/libcore.so');
  assert.deepEqual(diff.dexChanges.modified, ['classes.dex']);
  assert.deepEqual(diff.nativeLibChanges.modified, ['lib/arm64-v8a/libcore.so']);
  assert.equal(diff.sizeDeltaSummary.dexByteDelta, 200);
  assert.equal(diff.sizeDeltaSummary.nativeLibByteDelta, 200);
  assert.equal(diff.splitSetDiff.packageConsistent, false);
  assert.deepEqual(diff.splitSetDiff.addedSplits, ['split_arm64.apk']);
  assert.equal(diff.safeToInstallPromptRequired, true);

  for (const flag of [
    'SIGNER_CERT_CHANGED',
    'ALIGNMENT_REGRESSED',
    'PERMISSIONS_ADDED',
    'DEBUGGABLE_ENABLED',
    'NATIVE_LIB_CHANGED',
    'SPLIT_PACKAGE_MISMATCH',
    'EXPORTED_COMPONENT_ADDED',
  ]) {
    assert.ok(diff.rebuiltRiskFlags.includes(flag), `Expected risk flag ${flag}`);
  }

  const md = exportDifferentialBuildReportMarkdown(diff);
  assert.ok(md.includes('Rebuilt APK Differential Summary'));
  assert.ok(md.includes('SIGNER_CERT_CHANGED'));
});
