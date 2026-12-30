import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHostRebuildServer } from '../../server/rebuild/hostServer';
import type { HostToolchainProbe } from '../../server/rebuild/toolchainRunner';
import {
  REBUILD_PIPELINE_STAGES,
  createInitialBuildStageRecords,
  type BuildJobRecord,
} from '../features/apkBuild/buildContracts';
import { createBuildExecutionBridge } from '../features/apkBuild/buildExecutionBridge';
import {
  BuildManifestStore,
  createReproducibleBuildManifest,
} from '../features/apkBuild/buildManifestStore';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore';
import { createBuildStageCheckpoint } from '../features/apkBuild/buildRecoveryScheduler';
import { createImmutableBuildSnapshot } from '../features/apkBuild/buildSnapshotManager';
import { IncrementalBuildCacheStore } from '../features/apkBuild/incrementalBuildCache';
import {
  MAX_NATIVE_SNAPSHOT_CHUNK_BYTES,
  createNativeApkBuildBridge,
  type NativeApkBuildPlugins,
  type WriteBuildSnapshotChunkRequest,
} from '../features/apkBuild/nativeApkBuildBridge';

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function makeDeployedProbe(): HostToolchainProbe {
  return {
    deployed: true,
    availableToolNames: ['java', 'aapt2', 'apktool', 'smali', 'baksmali', 'zipalign', 'apksigner'],
    tools: [
      { name: 'java', binary: '/usr/bin/java', available: true, version: 'openjdk 17' },
      { name: 'aapt2', binary: '/opt/aapt2', available: true, version: 'aapt2 2.19' },
      { name: 'apktool', binary: '/usr/local/bin/apktool', available: true, version: '2.10.0' },
      { name: 'baksmali', binary: '/usr/local/bin/baksmali', available: true, version: '2.5.2' },
      { name: 'smali', binary: '/usr/local/bin/smali', available: true, version: '2.5.2' },
      { name: 'zipalign', binary: '/opt/zipalign', available: true, version: 'zipalign' },
      { name: 'apksigner', binary: '/opt/apksigner', available: true, version: '0.9' },
    ],
    toolchain: {
      profileId: 'linux-android-build-tools',
      aapt2Version: 'aapt2 2.19',
      baksmaliVersion: '2.5.2',
      zipalignVersion: 'zipalign',
      apksignerVersion: '0.9',
      jdkVersion: 'openjdk 17',
      deployed: true,
    },
  };
}

async function makeSnapshot(projectId = 'proj_b3', snapshotId = 'snap_b3_1') {
  const sourceHash = sha256Hex('source-apk-bytes');
  const res = await createImmutableBuildSnapshot({
    snapshotId,
    projectId,
    mode: 'incremental',
    targetFormat: 'single_apk',
    sourceApkSha256: sourceHash,
    sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
    revisions: [
      {
        revisionId: 'rev_1',
        projectId,
        artifactPath: 'smali/com/example/Main.smali',
        workingRevisionNumber: 1,
        contentSha256: sha256Hex('.class public Lcom/example/Main;'),
        byteSize: 128,
        timestampEpochMs: 1700000000000,
        editorKind: 'smali',
        summary: 'Test edit',
      },
    ],
  });
  assert.equal(res.ok, true);
  return res.data;
}

describe('Batch 3 — Persistent Build Storage & Bridge Layer (src/features/apkBuild/)', () => {
  it('round-trips jobs, cache, manifests, checkpoints, and snapshots with project isolation and secret rejection', async () => {
    const backend = createInMemoryBuildPersistenceBackend();
    const store = createBuildPersistenceStore(backend);
    assert.equal(store.backendKind, 'memory');

    const snapshot = await makeSnapshot('proj_a', 'snap_a');
    await store.saveSnapshot(snapshot);
    assert.equal((await store.getSnapshot('snap_a'))?.snapshotDigestSha256, snapshot.snapshotDigestSha256);
    assert.equal((await store.listSnapshots('proj_a')).length, 1);
    assert.equal((await store.listSnapshots('proj_b')).length, 0);

    const job: BuildJobRecord = {
      jobId: 'job_a1',
      projectId: 'proj_a',
      sourceApkSha256: snapshot.sourceApkSha256,
      sourcePackageName: 'com.example.demo',
      mode: 'incremental',
      targetFormat: 'single_apk',
      revisionIds: ['rev_1'],
      signingProfile: null,
      executionTarget: 'OPTIONAL_HOST_WORKER',
      status: 'running',
      currentStage: 'VALIDATE_PROJECT',
      stages: createInitialBuildStageRecords('job_a1'),
      artifacts: [],
      createdAtIso: '2026-12-30T00:00:00.000Z',
      updatedAtIso: '2026-12-30T00:00:01.000Z',
      cancelledByUser: false,
      verificationReport: null,
      outputMetadata: null,
      failureSummary: null,
    };
    await store.saveJob(job);
    assert.equal((await store.getJob('job_a1'))?.sourcePackageName, 'com.example.demo');

    // Secret keys must be rejected BEFORE hitting storage
    await assert.rejects(
      () =>
        store.saveJob({
          ...job,
          jobId: 'job_secret',
          storePassword: 'super-secret-value',
        } as unknown as BuildJobRecord),
      /forbidden secret key/i,
    );
    assert.equal(await store.getJob('job_secret'), null);

    const cp = createBuildStageCheckpoint({
      jobId: 'job_a1',
      projectId: 'proj_a',
      snapshotId: 'snap_a',
      stage: 'VALIDATE_PROJECT',
      snapshotDigestSha256: snapshot.snapshotDigestSha256,
      inputDigestSha256: sha256Hex('in'),
      outputDigestSha256: sha256Hex('out'),
      toolchainId: 'host_rebuild_worker',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      outputRelativePath: 'projects/proj_a/builds/snap_a/out/validate.bin',
      outputByteSize: 42,
      verificationPassed: true,
    });
    await store.saveCheckpoint(cp);
    assert.equal((await store.listCheckpoints('job_a1')).length, 1);

    const cache = new IncrementalBuildCacheStore();
    cache.set({
      stage: 'VALIDATE_PROJECT',
      cacheKey: sha256Hex('ck1'),
      sourceApkSha256: snapshot.sourceApkSha256,
      toolchainId: 'host_rebuild_worker',
      toolchainVersion: '1.0.0',
      targetApiLevel: 35,
      alignNative16Kb: true,
      signingCertSha256: null,
      inputPaths: ['smali/com/example/Main.smali'],
      artifactDigestSha256: sha256Hex('art'),
      artifacts: [{ relativePath: 'out/validate.bin', sha256Hex: sha256Hex('art'), byteSize: 42 }],
    });
    await store.saveCache('proj_a', cache);

    const hydratedCache = new IncrementalBuildCacheStore();
    const hydrateCacheRes = await store.hydrateCache('proj_a', hydratedCache);
    assert.equal(hydrateCacheRes.ok, true);
    assert.equal(hydratedCache.size(), 1);

    const manifest = await createReproducibleBuildManifest({
      buildId: 'job_a1',
      projectId: 'proj_a',
      snapshotId: 'snap_a',
      sourceApkSha256: snapshot.sourceApkSha256,
      revisionIds: ['rev_1'],
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      toolchainVersions: [
        { toolId: 'host_rebuild_worker', version: '1.0.0', executionTarget: 'OPTIONAL_HOST_WORKER' },
      ],
      signingProfileRef: null,
      outputApkSha256: sha256Hex('apk'),
      outputByteSize: 1024,
      outputArtifacts: [],
    });
    const manifestStore = new BuildManifestStore();
    await manifestStore.save(manifest);
    await store.saveManifestStore('proj_a', manifestStore);

    const hydratedManifests = new BuildManifestStore();
    const hydrateManifestRes = await store.hydrateManifestStore('proj_a', hydratedManifests);
    assert.equal(hydrateManifestRes.ok, true);
    if (hydrateManifestRes.ok) {
      assert.equal(hydrateManifestRes.importedCount, 1);
      assert.equal(hydrateManifestRes.rejectedCount, 0);
    }

    const cleared = await store.clearProject('proj_a');
    assert.equal(cleared.deletedJobs, 1);
    assert.equal(cleared.deletedCheckpoints, 1);
    assert.equal(cleared.deletedSnapshots, 1);
    assert.equal(cleared.deletedCache, true);
    assert.equal(cleared.deletedManifests, true);
  });

  it('fails closed on web and handles chunked snapshot writes + password redaction on native bridge', async () => {
    const webBridge = createNativeApkBuildBridge({ isNativeAvailable: false });
    const webRes = await webBridge.checkToolchain();
    assert.equal(webRes.ok, false);
    if (!webRes.ok) {
      assert.equal(webRes.code, 'NATIVE_BRIDGE_UNAVAILABLE');
    }

    const chunksSeen: WriteBuildSnapshotChunkRequest[] = [];
    const collected = new Uint8Array(MAX_NATIVE_SNAPSHOT_CHUNK_BYTES + 12_345);
    for (let i = 0; i < collected.length; i += 1) collected[i] = i % 251;
    let cursor = 0;
    const expectedHash = sha256Hex(collected);
    let installerCalled = false;

    const fakePlugins: NativeApkBuildPlugins = {
      apkBuilder: {
        async checkToolchain() {
          return {
            pluginId: 'ReaApkBuilder',
            pluginVersion: '2.0.0',
            zipPackReady: true,
            zipAlignReady: true,
            smaliReady: true,
            baksmaliReady: true,
            aapt2Ready: false,
            apksigReady: true,
            dexAndSignReady: true,
            fullLocalBuildReady: false,
            rootRequired: false,
            evidenceType: 'OBSERVED_DEVICE',
          };
        },
        async zipAlignApk() {
          throw new Error('not used');
        },
        async assembleSmali() {
          throw new Error('not used');
        },
        async disassembleDex() {
          throw new Error('not used');
        },
        async compileResources() {
          throw Object.assign(new Error('libaapt2.so missing'), { code: 'TOOLCHAIN_DEPENDENCY_MISSING' });
        },
        async signApk(opts) {
          throw Object.assign(
            new Error(`Failed unlocking keystore with ${opts.storePassword ?? ''}`),
            { code: 'SIGN_FAILED' },
          );
        },
        async verifyApk() {
          throw new Error('not used');
        },
        async checkHealth() {
          return {
            pluginId: 'ReaApkBuilder',
            pluginVersion: '2.0.0',
            contractVersion: 2,
            state: 'DEGRADED',
            safeMessage: 'dexAndSignReady=true; aapt2Ready=false',
            supportedOperations: ['checkToolchain', 'zipAlignApk', 'assembleSmali', 'disassembleDex', 'signApk', 'verifyApk'],
            evidenceType: 'OBSERVED_DEVICE',
          };
        },
      },
      capabilities: {
        async getBuildToolchainProbe() {
          return {
            pluginId: 'ReaCapabilities',
            pluginVersion: '1.3.0',
            sdkInt: 35,
            release: '15',
            supportedAbis: ['arm64-v8a'],
            abi64Bit: true,
            requires16KbAlignment: true,
            availableBytes: 4 * 1024 * 1024 * 1024,
            totalBytes: 64 * 1024 * 1024 * 1024,
            maxHeapBytes: 512 * 1024 * 1024,
            availableProcessors: 8,
            nativeLibsDir: '/data/app/lib/arm64',
            canUseJavaZip: true,
            observedNativeTools: { aapt2: false, smali: true, baksmali: true, apksig: true },
            dexAndSignReady: true,
            localCompilerReady: false,
            rootRequired: false,
            evidenceType: 'OBSERVED_DEVICE',
          };
        },
      },
      workspace: {
        async writeBuildSnapshotChunk(opts) {
          chunksSeen.push(opts);
          const decoded = Buffer.from(opts.dataBase64, 'base64');
          assert.equal(opts.offsetBytes, cursor);
          assert.ok(decoded.length <= MAX_NATIVE_SNAPSHOT_CHUNK_BYTES);
          cursor += decoded.length;
          return {
            written: true,
            relativePath: `projects/${opts.projectId}/builds/${opts.snapshotId}/staging/${opts.relativePath}`,
            bytesWritten: decoded.length,
            currentOffsetBytes: cursor,
            finalized: opts.isFinal,
            sha256Hex: opts.isFinal ? expectedHash : undefined,
            evidenceType: 'OBSERVED_DEVICE',
          };
        },
      },
      installer: {
        async prepareVerifiedBuildInstall() {
          installerCalled = true;
          return {
            readyToPromptInstall: true,
            buildId: 'job_1',
            packageName: 'com.example.demo',
            candidateVersionCode: 2,
            installedVersionCode: 1,
            candidateSignerCertSha256: 'ab'.repeat(32),
            candidateSignerCertSha256s: ['ab'.repeat(32)],
            installedSignerCertSha256: 'ab'.repeat(32),
            installedSignerCertSha256s: ['ab'.repeat(32)],
            splitCount: 1,
            totalBytes: 1024,
            availableBytes: 1024 * 1024,
            storageOk: true,
            canRequestPackageInstalls: true,
            signerMismatch: false,
            downgradeDetected: false,
            requiresUninstallFirst: false,
            requiresUserConfirmation: true,
            autoInstalled: false,
            evidenceType: 'OBSERVED_DEVICE',
          };
        },
      },
    };

    const nativeBridge = createNativeApkBuildBridge({ plugins: fakePlugins });

    const chunkRes = await nativeBridge.writeSnapshotFileChunked({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3_1',
      relativePath: 'base.apk',
      bytes: collected,
    });
    assert.equal(chunkRes.ok, true);
    if (chunkRes.ok) {
      assert.equal(chunkRes.data.chunkCount, 2);
      assert.equal(chunkRes.data.sha256Hex, expectedHash);
    }
    assert.equal(chunksSeen.length, 2);
    assert.equal(chunksSeen[0]?.isFinal, false);
    assert.equal(chunksSeen[1]?.isFinal, true);

    const signFail = await nativeBridge.signApk({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3_1',
      inputRelativePath: 'projects/proj_b3/builds/snap_b3_1/out/aligned.apk',
      outputRelativePath: 'projects/proj_b3/builds/snap_b3_1/out/signed.apk',
      custodyMode: 'USER_KEYSTORE_FILE',
      keyAlias: 'release',
      storePassword: 'MySecretPassword99!',
    });
    assert.equal(signFail.ok, false);
    if (!signFail.ok) {
      assert.ok(!signFail.message.includes('MySecretPassword99!'));
      assert.ok(signFail.message.includes('[REDACTED]'));
    }

    // Unverified build MUST be blocked before calling native installer plugin
    const blockedInstall = await nativeBridge.prepareVerifiedBuildInstall({
      verificationInstallable: false,
      projectId: 'proj_b3',
      apkRelativePaths: ['projects/proj_b3/builds/snap_b3_1/out/unsigned.apk'],
      expectedSha256s: { 'projects/proj_b3/builds/snap_b3_1/out/unsigned.apk': '0'.repeat(64) },
    });
    assert.equal(blockedInstall.ok, false);
    assert.equal(installerCalled, false);
  });

  it('performs real loopback chunked upload + verified download against hostServer and persists incremental reuse across reload', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-b3-host-'));
    const token = 'b3_test_token_1234567890_secret';
    const { server } = createHostRebuildServer({
      bearerToken: token,
      workspaceRoot,
      probeToolchain: makeDeployedProbe,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const endpointUrl = `http://127.0.0.1:${port}`;

    try {
      const backend = createInMemoryBuildPersistenceBackend();
      const persistence1 = createBuildPersistenceStore(backend);
      const bridge1 = createBuildExecutionBridge({
        persistence: persistence1,
        nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
        hostConfig: {
          enabled: true,
          endpointUrl,
          bearerToken: token,
          timeoutMs: 5000,
        },
      });

      const caps = await bridge1.probeCapabilities();
      assert.equal(caps.hostWorkerReady, true);
      assert.equal(caps.recommendedTarget, 'OPTIONAL_HOST_WORKER');

      // Real chunked binary upload (2 chunks) + download + SHA-256 verification
      const payload = new Uint8Array(6_000);
      for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 13) % 256;
      const uploadRes = await bridge1.uploadArtifactToHost({
        projectId: 'proj_b3',
        fileName: 'base.apk',
        bytes: payload,
        chunkSizeBytes: 3_500,
      });
      assert.equal(uploadRes.ok, true);
      if (!uploadRes.ok) return;
      assert.equal(uploadRes.chunkCount, 2);
      assert.equal(uploadRes.artifact.sha256Hex, sha256Hex(payload));

      const dlRes = await bridge1.downloadAndVerifyHostArtifact(uploadRes.artifact.artifactId, {
        sha256Hex: uploadRes.artifact.sha256Hex,
        byteSize: payload.byteLength,
      });
      assert.equal(dlRes.ok, true);
      if (dlRes.ok) {
        assert.deepEqual(dlRes.bytes, payload);
      }

      // Tampered expected hash MUST fail closed
      const badDl = await bridge1.downloadAndVerifyHostArtifact(uploadRes.artifact.artifactId, {
        sha256Hex: 'f'.repeat(64),
        byteSize: payload.byteLength,
      });
      assert.equal(badDl.ok, false);
      if (!badDl.ok) {
        assert.equal(badDl.code, 'SHA256_MISMATCH');
      }

      // First build populates checkpoints, incremental cache, manifest, and job history
      const snapshot = await makeSnapshot('proj_b3', 'snap_b3_run1');
      const run1 = await bridge1.runBuildPlan({
        jobId: 'job_b3_1',
        projectId: 'proj_b3',
        snapshot,
        mode: 'incremental',
        targetFormat: 'single_apk',
        targetApiLevel: 35,
        alignNative16Kb: true,
        revisionIds: ['rev_1'],
        signingProfile: {
          profileId: 'debug_local',
          label: 'Debug Key',
          kind: 'DEBUG_TEST',
          certSha256: 'ab'.repeat(32),
          keyCustody: 'ANDROID_KEYSTORE',
        },
        stageExecutor: async ({ stage }) => ({
          ok: true,
          outputDigestSha256: sha256Hex(`out_${stage}`),
          outputByteSize: 100,
        }),
      });
      assert.equal(run1.job.status, 'succeeded');
      assert.equal(run1.executedStages.length, REBUILD_PIPELINE_STAGES.length);
      assert.equal(run1.reusedStages.length, 0);
      assert.ok(run1.manifest !== null);

      // Simulate full app reload: brand new store + bridge over same backing store
      const persistence2 = createBuildPersistenceStore(backend);
      const bridge2 = createBuildExecutionBridge({
        persistence: persistence2,
        nativeBridge: createNativeApkBuildBridge({ isNativeAvailable: false }),
        hostConfig: { enabled: true, endpointUrl, bearerToken: token, timeoutMs: 5000 },
      });
      const run2 = await bridge2.runBuildPlan({
        jobId: 'job_b3_2',
        projectId: 'proj_b3',
        snapshot,
        mode: 'incremental',
        targetFormat: 'single_apk',
        targetApiLevel: 35,
        alignNative16Kb: true,
        revisionIds: ['rev_1'],
        signingProfile: {
          profileId: 'debug_local',
          label: 'Debug Key',
          kind: 'DEBUG_TEST',
          certSha256: 'ab'.repeat(32),
          keyCustody: 'ANDROID_KEYSTORE',
        },
        stageExecutor: async ({ stage }) => ({
          ok: true,
          outputDigestSha256: sha256Hex(`out_${stage}`),
          outputByteSize: 100,
        }),
      });
      assert.equal(run2.job.status, 'succeeded');
      // SIGN_APK is never silently cached/reused; stages before SIGN_APK reuse across reload!
      assert.ok(run2.reusedStages.includes('VALIDATE_PROJECT'));
      assert.ok(run2.reusedStages.includes('ALIGN_APK'));
      assert.ok(!run2.reusedStages.includes('SIGN_APK'));
      assert.ok(run2.executedStages.includes('SIGN_APK'));

      // Verify bearer token never leaked into persisted job history or manifests
      const storedJobs = await persistence2.listJobs('proj_b3');
      assert.equal(storedJobs.length, 2);
      assert.ok(!JSON.stringify(storedJobs).includes(token));

      // Unverified report MUST block prepareVerifiedInstall
      const blocked = await bridge2.prepareVerifiedInstall({
        projectId: 'proj_b3',
        buildId: 'job_b3_2',
        verification: {
          allChecksPassed: false,
          installableCandidate: false,
          signingIdentityChanged: false,
          checks: [],
          summary: 'Signature missing',
          verifiedAtIso: new Date().toISOString(),
        },
        apkRelativePaths: ['projects/proj_b3/builds/snap_b3_run1/out/unsigned.apk'],
        expectedSha256s: { 'projects/proj_b3/builds/snap_b3_run1/out/unsigned.apk': '0'.repeat(64) },
      });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) {
        assert.equal(blocked.code, 'UNVERIFIED_BUILD_REJECTED');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
