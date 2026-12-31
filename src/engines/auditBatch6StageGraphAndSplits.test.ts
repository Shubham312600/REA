import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createHostStageExecutor } from '../../server/rebuild/stageExecutor';
import type { HostToolchainProbe } from '../../server/rebuild/toolchainRunner';
import {
  CANONICAL_STAGE_GRAPH,
  planCanonicalExecution,
  resolveHostStageArtifactFlow,
  validateCanonicalStageGraph,
} from '../features/apkBuild/canonicalStageGraph';
import {
  classifySplitEntry,
  createSplitBundleManifest,
  detectApkBundleFormat,
  inspectApkBundleArchive,
  planSplitSetBuildAndSign,
  repackDeterministicApksBundle,
  validateSplitApkSetConsistency,
  type SplitApkVerificationRecord,
} from '../features/apkBuild/splitApkBundle';
import { createBuildExecutionBridge } from '../features/apkBuild/buildExecutionBridge';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore';
import { createImmutableBuildSnapshot } from '../features/apkBuild/buildSnapshotManager';

const CERT_A = '1'.repeat(64);
const CERT_B = '2'.repeat(64);
const SHA_BASE = 'a'.repeat(64);
const SHA_ABI = 'b'.repeat(64);
const SHA_LANG = 'c'.repeat(64);

function makeFakeDeployedProbe(): HostToolchainProbe {
  return {
    deployed: true,
    availableToolNames: ['java', 'aapt2', 'apktool', 'smali', 'zipalign', 'apksigner'],
    tools: [
      { name: 'java', binary: '/usr/bin/java', available: true, version: '17' },
      { name: 'aapt2', binary: '/opt/aapt2', available: true, version: '2.19' },
      { name: 'apktool', binary: '/opt/apktool', available: true, version: '2.10.0' },
      { name: 'baksmali', binary: '/opt/baksmali', available: true, version: '2.5.2' },
      { name: 'smali', binary: '/opt/smali', available: true, version: '2.5.2' },
      { name: 'zipalign', binary: '/opt/zipalign', available: true, version: '35.0.0' },
      { name: 'apksigner', binary: '/opt/apksigner', available: true, version: '35.0.0' },
    ],
    toolchain: {
      profileId: 'linux-android-build-tools',
      aapt2Version: '2.19',
      baksmaliVersion: '2.5.2',
      zipalignVersion: '35.0.0',
      apksignerVersion: '35.0.0',
      jdkVersion: '17',
      deployed: true,
    },
  };
}

describe('Remediation Batch 6 — Canonical Compiler Stage Graph & Split APK/APKS/XAPK Handling', () => {
  it('validates the canonical DAG and ensures REBUILD_RESOURCES and PACKAGE_APK are strictly distinct', () => {
    const valid = validateCanonicalStageGraph();
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.errors, []);
    assert.equal(valid.topologicalOrder.length, CANONICAL_STAGE_GRAPH.length);

    const resNode = CANONICAL_STAGE_GRAPH.find((n) => n.hostStage === 'REBUILD_RESOURCES')!;
    const pkgNode = CANONICAL_STAGE_GRAPH.find((n) => n.hostStage === 'PACKAGE_APK')!;
    assert.notEqual(resNode.outputKind, pkgNode.outputKind);
    assert.notEqual(resNode.emittedOutput, pkgNode.emittedOutput);
    assert.ok(pkgNode.dependsOn.includes(resNode.id));

    // Tampered graph aliasing REBUILD_RESOURCES and PACKAGE_APK outputs must fail validation.
    const aliased = CANONICAL_STAGE_GRAPH.map((n) =>
      n.id === 'rebuild_resources'
        ? { ...n, outputKind: 'unsigned_apk' as const, emittedOutput: 'unsigned_apk_archive' }
        : n,
    );
    const bad = validateCanonicalStageGraph(aliased);
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('collision') || e.includes('outputKind')));

    // Cycle detection check.
    const cycled = CANONICAL_STAGE_GRAPH.map((n) =>
      n.id === 'validate_project' ? { ...n, dependsOn: ['compare_and_report'] } : n,
    );
    const cycleCheck = validateCanonicalStageGraph(cycled);
    assert.equal(cycleCheck.ok, false);
    assert.ok(cycleCheck.errors.some((e) => e.includes('cycle')));

    // Incremental skip planning & mandatory split signing/verification.
    const plan = planCanonicalExecution({
      mode: 'incremental',
      targetFormat: 'split_apks',
      hasResourceEdits: false,
      hasManifestEdits: false,
      hasSmaliEdits: false,
      cachedNodeIds: ['decode_and_stage', 'apply_edits'],
    });
    const byId = new Map(plan.map((s) => [s.nodeId, s]));
    assert.equal(byId.get('rebuild_resources')?.action, 'skip');
    assert.equal(byId.get('assemble_dex')?.action, 'skip');
    assert.equal(byId.get('sign_apk')?.action, 'run');
    assert.equal(byId.get('verify_output')?.action, 'run');

    // Non-overlapping artifact flow paths.
    const flow = resolveHostStageArtifactFlow('builds/job-42');
    assert.notEqual(flow.outputResourcesRelativePath, flow.outputUnsignedApkRelativePath);
    assert.notEqual(flow.outputUnsignedApkRelativePath, flow.outputAlignedApkRelativePath);
    assert.notEqual(flow.outputAlignedApkRelativePath, flow.outputSignedApkRelativePath);
  });

  it('runs REBUILD_RESOURCES via aapt2 compile and PACKAGE_APK via apktool with distinct output contracts', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'rea-batch6-stage-'));
    try {
      mkdirSync(path.join(tmp, 'staging/res'), { recursive: true });
      const calls: Array<{ bin: string; args: string[] }> = [];
      const exec = createHostStageExecutor({
        workspaceRoot: tmp,
        probeToolchain: async () => makeFakeDeployedProbe(),
        execTool: async (bin, args) => {
          calls.push({ bin, args });
          if (args[0] === 'compile') {
            const outIdx = args.indexOf('-o');
            mkdirSync(path.dirname(args[outIdx + 1]!), { recursive: true });
            writeFileSync(args[outIdx + 1]!, Buffer.from('AAPT2_FLAT_ARCHIVE'));
            return { stdout: 'compiled resources', stderr: '' };
          }
          if (args[0] === 'b') {
            const outIdx = args.indexOf('-o');
            mkdirSync(path.dirname(args[outIdx + 1]!), { recursive: true });
            writeFileSync(args[outIdx + 1]!, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
            return { stdout: 'packaged unsigned apk', stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
      });

      const resResult = await exec({
        stage: 'REBUILD_RESOURCES',
        projectId: 'proj-6',
        sourceApkSha256: SHA_BASE,
        payload: {
          stagingDirRelativePath: 'staging',
          outputResourcesRelativePath: 'resources/compiled-resources.flata',
        },
      });
      assert.equal(resResult.ok, true);
      if (!resResult.ok) return;
      assert.equal(resResult.data.output?.stageRole, 'COMPILED_RESOURCES');
      assert.equal(resResult.data.output?.outputKind, 'compiled_resources_archive');
      assert.equal(resResult.data.output?.distinctFromStage, 'PACKAGE_APK');
      assert.equal(resResult.data.output?.legacyPathFallback, false);

      const pkgResult = await exec({
        stage: 'PACKAGE_APK',
        projectId: 'proj-6',
        sourceApkSha256: SHA_BASE,
        payload: {
          stagingDirRelativePath: 'staging',
          compiledResourcesRelativePath: 'resources/compiled-resources.flata',
          outputApkRelativePath: 'unsigned/unsigned.apk',
        },
      });
      assert.equal(pkgResult.ok, true);
      if (!pkgResult.ok) return;
      assert.equal(pkgResult.data.output?.stageRole, 'UNSIGNED_APK_PACKAGE');
      assert.equal(pkgResult.data.output?.outputKind, 'unsigned_apk');
      assert.equal(pkgResult.data.output?.distinctFromStage, 'REBUILD_RESOURCES');
      assert.equal(pkgResult.data.output?.resourceRebuildMode, 'apktool_direct_res');
      assert.equal(pkgResult.data.output?.consumedCompiledResources, false);

      assert.equal(calls[0]?.bin, '/opt/aapt2');
      assert.equal(calls[0]?.args[0], 'compile');
      assert.equal(calls[1]?.bin, '/opt/apktool');
      assert.equal(calls[1]?.args[0], 'b');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('inspects APKS/XAPK bundles safely, validates consistency, produces deterministic manifests, and repacks deterministically', async () => {
    assert.equal(detectApkBundleFormat('app.apk', ['AndroidManifest.xml', 'classes.dex']), 'single_apk');
    assert.equal(detectApkBundleFormat('app.apks', ['base.apk', 'split_config.arm64_v8a.apk', 'toc.pb']), 'apks');
    assert.equal(detectApkBundleFormat('game.xapk', ['base.apk', 'manifest.json', 'Android/obb/com.test/main.obb']), 'xapk');

    assert.deepEqual(classifySplitEntry('base.apk'), { role: 'base', qualifier: null });
    assert.deepEqual(classifySplitEntry('split_config.arm64_v8a.apk'), { role: 'abi', qualifier: 'arm64-v8a' });
    assert.deepEqual(classifySplitEntry('split_config.xxhdpi.apk'), { role: 'density', qualifier: 'xxhdpi' });
    assert.deepEqual(classifySplitEntry('split_config.en.apk'), { role: 'language', qualifier: 'en' });
    assert.deepEqual(classifySplitEntry('split_paywall.apk'), { role: 'feature', qualifier: 'paywall' });

    const xapkBytes = zipSync({
      'manifest.json': strToU8('{"package_name":"com.example.split"}'),
      'base.apk': [strToU8('BASE_APK'), { level: 0 }],
      'split_config.arm64_v8a.apk': [strToU8('ABI_APK'), { level: 0 }],
      'Android/obb/com.example.split/main.1.obb': strToU8('OBB'),
    });
    const inspected = inspectApkBundleArchive(xapkBytes, 'game.xapk');
    assert.equal(inspected.ok, true);
    assert.equal(inspected.format, 'xapk');
    assert.equal(inspected.splits.length, 2);
    assert.deepEqual(inspected.obbPaths, ['Android/obb/com.example.split/main.1.obb']);

    // Unsafe traversal entry rejected.
    const evilZip = zipSync({
      '../escape.apk': strToU8('NOPE'),
      'base.apk': strToU8('BASE'),
    });
    const evilReport = inspectApkBundleArchive(evilZip, 'bad.apks');
    assert.equal(evilReport.ok, false);
    assert.ok(evilReport.issues.some((i) => i.code === 'UNSAFE_ENTRY_PATH'));

    // Consistent split set passes.
    const goodSplits: SplitApkVerificationRecord[] = [
      {
        fileName: 'base.apk',
        packageName: 'com.example.split',
        versionCode: 100,
        sha256Hex: SHA_BASE,
        byteSize: 1024,
        signerCertSha256: CERT_A,
        zipAligned: true,
        hasNativeLibs: false,
      },
      {
        fileName: 'split_config.arm64_v8a.apk',
        packageName: 'com.example.split',
        versionCode: 100,
        sha256Hex: SHA_ABI,
        byteSize: 2048,
        signerCertSha256: CERT_A,
        zipAligned: true,
        hasNativeLibs: true,
        aligned16Kb: true,
      },
      {
        fileName: 'split_config.en.apk',
        packageName: 'com.example.split',
        versionCode: 100,
        sha256Hex: SHA_LANG,
        byteSize: 512,
        signerCertSha256: CERT_A,
        zipAligned: true,
      },
    ];

    const okConsistency = validateSplitApkSetConsistency(goodSplits);
    assert.equal(okConsistency.ok, true);
    assert.equal(okConsistency.installableSplitSet, true);
    assert.deepEqual(okConsistency.detectedAbis, ['arm64-v8a']);
    assert.deepEqual(okConsistency.detectedLanguages, ['en']);

    // Manifest digest is deterministic regardless of input order.
    const m1 = await createSplitBundleManifest({
      projectId: 'p1',
      buildId: 'b1',
      format: 'apks',
      splits: goodSplits,
      consistency: okConsistency,
      createdAtIso: '2026-12-31T00:00:00.000Z',
    });
    const m2 = await createSplitBundleManifest({
      projectId: 'p1',
      buildId: 'b1',
      format: 'apks',
      splits: [...goodSplits].reverse(),
      consistency: okConsistency,
      createdAtIso: '2026-12-31T00:00:00.000Z',
    });
    assert.equal(m1.bundleDigestSha256, m2.bundleDigestSha256);

    // Mismatched signer / versionCode / package / 16 KiB alignment rejected.
    const badConsistency = validateSplitApkSetConsistency([
      goodSplits[0]!,
      {
        ...goodSplits[1]!,
        packageName: 'com.other.pkg',
        versionCode: 99,
        signerCertSha256: CERT_B,
        aligned16Kb: false,
      },
    ]);
    assert.equal(badConsistency.ok, false);
    const codes = new Set(badConsistency.issues.map((i) => i.code));
    assert.ok(codes.has('PACKAGE_NAME_MISMATCH'));
    assert.ok(codes.has('VERSION_CODE_MISMATCH'));
    assert.ok(codes.has('SIGNER_CERT_MISMATCH'));
    assert.ok(codes.has('SPLIT_NATIVE_16KB_UNALIGNED'));

    // Deterministic repacking blocks stale signatures & keystores.
    const badRepack = await repackDeterministicApksBundle([
      { fileName: 'META-INF/CERT.RSA', bytes: strToU8('stale') },
    ]);
    assert.equal(badRepack.ok, false);
    const okRepack = await repackDeterministicApksBundle([
      { fileName: 'split_config.arm64_v8a.apk', bytes: strToU8('ABI') },
      { fileName: 'base.apk', bytes: strToU8('BASE') },
    ]);
    assert.equal(okRepack.ok, true);
    if (okRepack.ok) {
      assert.deepEqual(okRepack.includedFiles, ['base.apk', 'split_config.arm64_v8a.apk']);
    }

    // Build & sign plan always puts base split first with shared signing profile.
    const signPlan = planSplitSetBuildAndSign(
      [
        { fileName: 'split_config.en.apk', role: 'language' },
        { fileName: 'base.apk', role: 'base' },
      ],
      'shared-profile',
    );
    assert.equal(signPlan[0]?.fileName, 'base.apk');
    assert.ok(signPlan.every((s) => s.signingProfileId === 'shared-profile'));
  });

  it('blocks split_apks builds in BuildExecutionBridge when split signatures conflict', async () => {
    const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
    const bridge = createBuildExecutionBridge({ persistence });
    const snapRes = await createImmutableBuildSnapshot({
      snapshotId: 'snap-b6',
      projectId: 'proj-b6',
      mode: 'clean',
      targetFormat: 'split_apks',
      sourceApkSha256: SHA_BASE,
      sourceRelativePath: 'projects/proj-b6/artifacts/base.apk',
      revisions: [],
      createdAtIso: '2026-12-31T00:00:00.000Z',
    });
    assert.equal(snapRes.ok, true);
    if (!snapRes.ok) return;
    const snapshot = snapRes.data;

    const result = await bridge.runBuildPlan({
      jobId: 'job-b6-split',
      projectId: 'proj-b6',
      snapshot,
      mode: 'clean',
      targetFormat: 'split_apks',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      signingProfile: {
        profileId: 'debug-1',
        label: 'Debug',
        kind: 'DEBUG_EPHEMERAL',
        certSha256: CERT_A,
      },
      splitBundleFormat: 'apks',
      splitApkRecords: [
        {
          fileName: 'base.apk',
          packageName: 'com.example.split',
          versionCode: 10,
          sha256Hex: SHA_BASE,
          byteSize: 100,
          signerCertSha256: CERT_A,
          zipAligned: true,
        },
        {
          fileName: 'split_config.arm64_v8a.apk',
          packageName: 'com.example.split',
          versionCode: 10,
          sha256Hex: SHA_ABI,
          byteSize: 200,
          signerCertSha256: CERT_B,
          zipAligned: true,
        },
      ],
      stageExecutor: async () => ({
        ok: true,
        outputDigestSha256: SHA_BASE,
        outputByteSize: 100,
        outputVerified: true,
      }),
    });

    assert.equal(result.job.status, 'failed');
    assert.match(result.job.failureSummary ?? '', /SPLIT_SET_INCONSISTENT/);
    assert.equal(result.job.splitSetSummary?.installableSplitSet, false);
    assert.equal(result.splitConsistency?.ok, false);
  });
});
