import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareApkPackages,
  exportComparisonReportJson,
  exportComparisonReportMarkdown,
  findDuplicateGroups,
} from './apkCompareEngine';
import type { ExtractionReport, InspectorProject } from '../core/models';

function makeProject(overrides: Partial<InspectorProject> & { id: string; name: string }): InspectorProject {
  const sha = overrides.fileMetadata?.sha256Hex !== undefined ? overrides.fileMetadata.sha256Hex : 'aaaa1111';
  return {
    id: overrides.id,
    name: overrides.name,
    packageNameHint: overrides.packageNameHint ?? 'com.demo.app',
    versionName: overrides.versionName ?? '1.0.0',
    versionCode: overrides.versionCode ?? 1,
    minSdkVersion: overrides.minSdkVersion ?? 24,
    targetSdkVersion: overrides.targetSdkVersion ?? 34,
    appLabel: overrides.appLabel ?? 'Demo',
    containerType: overrides.containerType ?? 'APK',
    internalSourceCopyPath: null,
    dexCount: overrides.dexCount ?? 1,
    nativeAbis: overrides.nativeAbis ?? ['arm64-v8a'],
    splitCount: overrides.splitCount ?? 1,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'INDEXED',
    latestExtractionStatus: 'COMPLETED',
    latestExtractionVersion: 1,
    fileMetadata: {
      displayName: `${overrides.name}.apk`,
      byteSize: overrides.fileMetadata?.byteSize ?? 1000,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: sha,
      sourceUriReference: 'file://test',
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: `projects/${overrides.id}`,
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 1000,
  };
}

function makeExtraction(
  projectId: string,
  opts: {
    pkg: string;
    versionName: string;
    versionCode: number;
    permissions: string[];
    components: { kind: 'activity' | 'service' | 'receiver' | 'provider'; name: string; exported: boolean | null }[];
    artifacts: { path: string; category: ExtractionReport['artifacts'][number]['category']; byteSize: number; sha256Hex: string }[];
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
      NATIVE_LIBS: 0,
      SIGNING: 0,
      OTHER: 0,
    },
    warnings: [],
    manifestOverview: {
      packageName: opts.pkg,
      versionName: opts.versionName,
      versionCode: opts.versionCode,
      minSdkVersion: 24,
      targetSdkVersion: 34,
      appLabel: 'Demo',
      debuggable: false,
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

describe('Batch 3 APK Comparison & Duplicate Detection', () => {
  it('separates exact SHA-256 duplicates from same-package different-hash projects safely', () => {
    const p1 = makeProject({
      id: 'p1',
      name: 'App A',
      packageNameHint: 'com.demo.app',
      fileMetadata: {
        displayName: 'a.apk',
        byteSize: 1000,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: 'deadbeef01',
        sourceUriReference: 'u1',
        importedAtEpochMs: 1,
        isReadOnlySource: true,
      },
    });
    const p2 = makeProject({
      id: 'p2',
      name: 'App A Copy',
      packageNameHint: 'com.demo.app',
      fileMetadata: {
        displayName: 'a-copy.apk',
        byteSize: 1000,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: 'DEADBEEF01',
        sourceUriReference: 'u2',
        importedAtEpochMs: 2,
        isReadOnlySource: true,
      },
    });
    const p3 = makeProject({
      id: 'p3',
      name: 'App A v2',
      packageNameHint: 'com.demo.app',
      fileMetadata: {
        displayName: 'a-v2.apk',
        byteSize: 1200,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: 'cafebabe02',
        sourceUriReference: 'u3',
        importedAtEpochMs: 3,
        isReadOnlySource: true,
      },
    });
    const p4 = makeProject({
      id: 'p4',
      name: 'No Hash Project',
      packageNameHint: 'com.other.app',
      fileMetadata: {
        displayName: 'other.apk',
        byteSize: 500,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: null,
        sourceUriReference: 'u4',
        importedAtEpochMs: 4,
        isReadOnlySource: true,
      },
    });

    const groups = findDuplicateGroups([p1, p2, p3, p4]);
    assert.equal(groups.length, 2);
    assert.ok(groups.some((g) => g.kind === 'EXACT_SHA256_DUPLICATE' && g.projectIds.includes('p1') && g.projectIds.includes('p2')));
    assert.ok(groups.some((g) => g.kind === 'SAME_PACKAGE_DIFFERENT_HASH' && g.projectIds.includes('p3')));
  });

  it('computes byte-level vs semantic diffs across manifest, permissions, components, DEX, ABIs, and signing metadata', () => {
    const leftP = makeProject({
      id: 'left',
      name: 'Demo v1',
      versionName: '1.0.0',
      versionCode: 1,
      dexCount: 1,
      nativeAbis: ['arm64-v8a'],
      fileMetadata: {
        displayName: 'v1.apk',
        byteSize: 1000,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: 'hash_v1',
        sourceUriReference: 'u1',
        importedAtEpochMs: 1,
        isReadOnlySource: true,
      },
    });
    const rightP = makeProject({
      id: 'right',
      name: 'Demo v2',
      versionName: '2.0.0',
      versionCode: 2,
      dexCount: 2,
      nativeAbis: ['arm64-v8a', 'x86_64'],
      fileMetadata: {
        displayName: 'v2.apk',
        byteSize: 1450,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: 'hash_v2',
        sourceUriReference: 'u2',
        importedAtEpochMs: 2,
        isReadOnlySource: true,
      },
    });

    const leftExt = makeExtraction('left', {
      pkg: 'com.demo.app',
      versionName: '1.0.0',
      versionCode: 1,
      permissions: ['android.permission.INTERNET', 'android.permission.VIBRATE'],
      components: [
        { kind: 'activity', name: '.MainActivity', exported: true },
        { kind: 'service', name: '.SyncService', exported: false },
      ],
      artifacts: [
        { path: 'AndroidManifest.xml', category: 'MANIFEST', byteSize: 200, sha256Hex: 'm1' },
        { path: 'classes.dex', category: 'DEX', byteSize: 800, sha256Hex: 'd1' },
      ],
    });
    const rightExt = makeExtraction('right', {
      pkg: 'com.demo.app',
      versionName: '2.0.0',
      versionCode: 2,
      permissions: ['android.permission.INTERNET', 'android.permission.CAMERA'],
      components: [
        { kind: 'activity', name: '.MainActivity', exported: true },
        { kind: 'service', name: '.SyncService', exported: true },
        { kind: 'receiver', name: '.BootReceiver', exported: false },
      ],
      artifacts: [
        { path: 'AndroidManifest.xml', category: 'MANIFEST', byteSize: 250, sha256Hex: 'm2' },
        { path: 'classes.dex', category: 'DEX', byteSize: 800, sha256Hex: 'd1' },
        { path: 'classes2.dex', category: 'DEX', byteSize: 400, sha256Hex: 'd2' },
      ],
    });

    const report = compareApkPackages(
      {
        project: leftP,
        extraction: leftExt,
        signingSchemeLabel: 'APK Signature Scheme v2',
        signingDigestSha256: 'sig_aaa',
      },
      {
        project: rightP,
        extraction: rightExt,
        signingSchemeLabel: 'APK Signature Scheme v3',
        signingDigestSha256: 'sig_bbb',
      },
    );

    assert.equal(report.identity, 'SAME_PACKAGE_VERSION_BUMP');
    assert.equal(report.byteLevel.sha256Match, false);
    assert.equal(report.byteLevel.byteDelta, 450);
    assert.equal(report.byteLevel.addedFileCount, 1);
    assert.equal(report.byteLevel.modifiedFileCount, 1);
    assert.equal(report.byteLevel.unchangedFileCount, 1);
    assert.equal(report.semantic.versionCodeDelta, 1);
    assert.equal(report.semantic.dexCountDelta, 1);
    assert.deepEqual(report.splitsAndAbis.addedAbis, ['x86_64']);
    assert.deepEqual(report.permissions.added, ['android.permission.CAMERA']);
    assert.deepEqual(report.permissions.removed, ['android.permission.VIBRATE']);
    assert.equal(report.components.addedCount, 1);
    assert.equal(report.components.exportedChangedCount, 1);
    assert.equal(report.signing.digestMatch, false);
    assert.equal(report.signing.verificationStatus, 'UNVERIFIED');

    const md = exportComparisonReportMarkdown(report);
    assert.ok(md.includes('SAME_PACKAGE_VERSION_BUMP'));
    assert.ok(md.includes('Different SHA-256 hashes do NOT indicate malware'));
    assert.ok(md.includes('UNVERIFIED'));

    const parsedJson = JSON.parse(exportComparisonReportJson(report));
    assert.equal(parsedJson.identity, 'SAME_PACKAGE_VERSION_BUMP');
    assert.equal(parsedJson.byteLevel.changedFileCount, 2);
  });

  it('classifies exact byte duplicates and different packages accurately', () => {
    const a = makeProject({ id: 'a', name: 'A', packageNameHint: 'com.one' });
    const b = makeProject({ id: 'b', name: 'B', packageNameHint: 'com.one' });
    const dup = compareApkPackages({ project: a, extraction: null }, { project: b, extraction: null });
    assert.equal(dup.identity, 'EXACT_BYTE_DUPLICATE');
    assert.equal(dup.byteLevel.sha256Match, true);
    assert.ok(dup.caveats.some((c) => c.includes('not been extracted')));

    const c = makeProject({
      id: 'c',
      name: 'C',
      packageNameHint: 'com.two',
      fileMetadata: {
        displayName: 'c.apk',
        byteSize: 900,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: 'bbbb2222',
        sourceUriReference: 'u',
        importedAtEpochMs: 1,
        isReadOnlySource: true,
      },
    });
    const diff = compareApkPackages({ project: a, extraction: null }, { project: c, extraction: null });
    assert.equal(diff.identity, 'DIFFERENT_PACKAGES');
    assert.equal(diff.semantic.packageNameMatch, false);
  });
});
