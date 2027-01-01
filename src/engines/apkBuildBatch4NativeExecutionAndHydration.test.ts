import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { WorkingCopyRevision } from '../core/models';
import { createBuildExecutionBridge } from '../features/apkBuild/buildExecutionBridge';
import {
  BuildManifestStore,
} from '../features/apkBuild/buildManifestStore';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore';
import { createImmutableBuildSnapshot } from '../features/apkBuild/buildSnapshotManager';
import { IncrementalBuildCacheStore } from '../features/apkBuild/incrementalBuildCache';
import {
  DEFAULT_MAX_HYDRATED_SMALI_FILES,
  tryRouteDecompileToNativeBaksmali,
} from '../features/apkBuild/mobileDecompileRouter';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
  type NativeApkBuildPlugins,
  type NativeApkBuilderToolchainStatus,
  type NativeBuildResult,
} from '../features/apkBuild/nativeApkBuildBridge';
import { packApkArchive } from '../features/apkBuild/apkPackager';
import { DEX_ENDIAN_CONSTANT, DEX_HEADER_MIN_BYTES, repairDexHeaderChecksums } from '../features/apkBuild/dexVerifier';
import { alignApkArchive } from '../features/apkBuild/zipAligner';

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function makeStringPool(strings: string[]): Buffer {
  const items = strings.map((s) => {
    const utf8 = Buffer.from(s, 'utf8');
    return Buffer.concat([Buffer.from([s.length, utf8.length]), utf8, Buffer.from([0])]);
  });
  const offsets: number[] = [];
  let cursor = 0;
  for (const item of items) {
    offsets.push(cursor);
    cursor += item.length;
  }
  const strData = Buffer.concat(items);
  const pad = (4 - (strData.length % 4)) % 4;
  const stringsStart = 28 + offsets.length * 4;
  const chunkSize = stringsStart + strData.length + pad;
  const out = Buffer.alloc(chunkSize);
  out.writeUInt16LE(0x0001, 0);
  out.writeUInt16LE(28, 2);
  out.writeUInt32LE(chunkSize, 4);
  out.writeUInt32LE(strings.length, 8);
  out.writeUInt32LE(1 << 8, 16);
  out.writeUInt32LE(stringsStart, 20);
  offsets.forEach((off, idx) => out.writeUInt32LE(off, 28 + idx * 4));
  strData.copy(out, stringsStart);
  return out;
}

function makeAxml(): Uint8Array {
  const pool = makeStringPool(['android', 'manifest']);
  const chunk = (type: number, size: number) => {
    const b = Buffer.alloc(size);
    b.writeUInt16LE(type, 0);
    b.writeUInt16LE(16, 2);
    b.writeUInt32LE(size, 4);
    return b;
  };
  const body = Buffer.concat([pool, chunk(0x0100, 24), chunk(0x0102, 36), chunk(0x0103, 24), chunk(0x0101, 24)]);
  const root = Buffer.alloc(8);
  root.writeUInt16LE(0x0003, 0);
  root.writeUInt16LE(8, 2);
  root.writeUInt32LE(8 + body.length, 4);
  return new Uint8Array(Buffer.concat([root, body]));
}

function makeArsc(): Uint8Array {
  const pool = makeStringPool(['app_name']);
  const pkg = Buffer.alloc(288);
  pkg.writeUInt16LE(0x0200, 0);
  pkg.writeUInt16LE(288, 2);
  pkg.writeUInt32LE(288, 4);
  pkg.writeUInt32LE(0x7f, 8);
  Buffer.from('com.example.demo', 'utf16le').copy(pkg, 12);
  const body = Buffer.concat([pool, pkg]);
  const root = Buffer.alloc(12);
  root.writeUInt16LE(0x0002, 0);
  root.writeUInt16LE(12, 2);
  root.writeUInt32LE(12 + body.length, 4);
  root.writeUInt32LE(1, 8);
  return new Uint8Array(Buffer.concat([root, body]));
}

async function makeFakeDexAsync(version = '035'): Promise<Uint8Array> {
  const total = DEX_HEADER_MIN_BYTES + 32 + 16;
  const buf = new Uint8Array(total);
  buf[0] = 0x64;
  buf[1] = 0x65;
  buf[2] = 0x78;
  buf[3] = 0x0a;
  buf[4] = version.charCodeAt(0);
  buf[5] = version.charCodeAt(1);
  buf[6] = version.charCodeAt(2);
  const v = new DataView(buf.buffer);
  v.setUint32(32, total, true);
  v.setUint32(36, DEX_HEADER_MIN_BYTES, true);
  v.setUint32(40, DEX_ENDIAN_CONSTANT, true);
  v.setUint32(96, 1, true);
  v.setUint32(100, DEX_HEADER_MIN_BYTES, true);
  v.setUint32(104, 16, true);
  v.setUint32(108, DEX_HEADER_MIN_BYTES + 32, true);
  return repairDexHeaderChecksums(buf);
}

function makeFakeDex(tag: string): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00], 0);
  const tagBytes = Buffer.from(tag, 'utf8');
  bytes.set(tagBytes.subarray(0, Math.min(20, tagBytes.length)), 40);
  return bytes;
}

async function makeMinimalValidApkBytes(): Promise<Uint8Array> {
  const packed = await packApkArchive([
    { path: 'AndroidManifest.xml', data: makeAxml() },
    { path: 'resources.arsc', data: makeArsc() },
    { path: 'classes.dex', data: await makeFakeDexAsync('035') },
    { path: 'classes2.dex', data: await makeFakeDexAsync('039') },
    { path: 'lib/arm64-v8a/libdemo.so', data: new TextEncoder().encode('elf-binary-payload') },
  ]);
  assert.equal(packed.ok, true);
  if (!packed.ok) throw new Error('packApkArchive failed');
  const aligned = await alignApkArchive(packed.apkBytes, { alignNative16Kb: true });
  assert.equal(aligned.ok, true);
  if (!aligned.ok) throw new Error('alignApkArchive failed');
  return aligned.apkBytes;
}

function makeToolchainStatus(overrides?: Partial<NativeApkBuilderToolchainStatus>): NativeApkBuilderToolchainStatus {
  const ready = { available: true, status: 'ready', version: '3.0.10', message: 'ready', evidenceType: 'REAL_NATIVE_TOOLCHAIN' };
  const missing = { available: false, status: 'not_packaged', version: null, message: 'librea_aapt2.so not staged', evidenceType: 'REAL_NATIVE_TOOLCHAIN' };
  const aapt2Ready = overrides?.aapt2Ready ?? false;
  return {
    pluginVersion: '2.1.0',
    contractVersion: 4,
    sdkInt: 35,
    supportedAbis: ['arm64-v8a'],
    smaliReady: true,
    baksmaliReady: true,
    zipAlignReady: true,
    apkSignerReady: true,
    apkVerifierReady: true,
    aapt2Ready,
    smali: ready,
    baksmali: ready,
    zipAlign: ready,
    apkSigner: ready,
    apkVerifier: ready,
    aapt2: aapt2Ready ? ready : missing,
    evidenceType: 'REAL_NATIVE_TOOLCHAIN',
    ...overrides,
  };
}

function makeWorkingCopyRevision(
  revisionId: string,
  projectId: string,
  artifactPath: string,
  content: string,
  editorKind: WorkingCopyRevision['editorKind'] = 'smali',
): WorkingCopyRevision {
  return {
    revisionId,
    projectId,
    artifactPath,
    workingRevisionNumber: 1,
    content,
    contentSha256: sha256Hex(content),
    byteSize: Buffer.byteLength(content, 'utf8'),
    timestampEpochMs: 1700000000000,
    editorKind,
    summary: `Edit ${artifactPath}`,
  };
}

interface FakeNativeHarness {
  plugins: NativeApkBuildPlugins;
  stagedFiles: Map<string, Uint8Array>;
  outFiles: Map<string, Uint8Array>;
  calls: {
    assembleSmali: Array<{ smaliRelativePaths: string[]; outputDexRelativePath: string }>;
    compileResources: Array<{ inputFiles: string[] }>;
    linkResources: Array<{ compiledResourceFiles: string[]; manifest: string; androidJar: string; outputApk: string }>;
    packageApk: Array<{ dexEntries?: Array<{ entryName: string; relativePath: string }>; overlayApkRelativePath?: string; alignNative16Kb?: boolean }>;
    signApk: Array<{ custodyMode: string; keyAlias: string; hasStorePass: boolean; hasKeyPass: boolean }>;
    verifyApk: Array<{ targetRelativePath: string }>;
  };
}

function createFakeNativePlugins(opts: {
  aapt2Ready?: boolean;
  packedApkBytes: Uint8Array;
  signErrorMessage?: string;
}): FakeNativeHarness {
  const stagedFiles = new Map<string, Uint8Array>();
  const outFiles = new Map<string, Uint8Array>();
  const calls: FakeNativeHarness['calls'] = {
    assembleSmali: [],
    compileResources: [],
    linkResources: [],
    packageApk: [],
    signApk: [],
    verifyApk: [],
  };
  const packedApk = opts.packedApkBytes;
  const certSha = sha256Hex('test-signer-cert-der');

  const plugins: NativeApkBuildPlugins = {
    apkBuilder: {
      async checkToolchain() {
        return makeToolchainStatus({ aapt2Ready: opts?.aapt2Ready ?? false });
      },
      async assembleSmali(req) {
        calls.assembleSmali.push({
          smaliRelativePaths: req.smaliRelativePaths,
          outputDexRelativePath: req.outputDexRelativePath,
        });
        const dex = makeFakeDex(req.outputDexRelativePath);
        outFiles.set(req.outputDexRelativePath.replace(/^out\//, ''), dex);
        return {
          assembled: true,
          outputDexRelativePath: req.outputDexRelativePath,
          byteSize: dex.byteLength,
          sha256Hex: sha256Hex(dex),
          dexMagicValid: true,
          inputCount: req.smaliRelativePaths.length,
          apiLevel: req.apiLevel ?? 35,
          evidenceType: 'REAL_NATIVE_TOOLCHAIN',
        };
      },
      async disassembleDex() {
        throw new Error('not used in build test');
      },
      async compileResources(req) {
        calls.compileResources.push({ inputFiles: req.inputFiles });
        return {
          success: true,
          compiledFiles: req.inputFiles.map((f) => `${f}.flat`),
          evidenceType: 'REAL_NATIVE_TOOLCHAIN',
        };
      },
      async linkResources(req) {
        calls.linkResources.push({
          compiledResourceFiles: req.compiledResourceFiles,
          manifest: req.manifest,
          androidJar: req.androidJar,
          outputApk: req.outputApk,
        });
        const overlay = Buffer.from('fake-ap-overlay');
        outFiles.set(req.outputApk.replace(/^out\//, ''), overlay);
        return {
          success: true,
          outputApk: req.outputApk,
          byteSize: overlay.byteLength,
          sha256Hex: sha256Hex(overlay),
          evidenceType: 'REAL_NATIVE_TOOLCHAIN',
        };
      },
      async packageApk(req) {
        calls.packageApk.push({
          dexEntries: req.dexEntries?.map((d) => ({ entryName: d.entryName, relativePath: d.relativePath })),
          overlayApkRelativePath: req.overlayApkRelativePath,
          alignNative16Kb: req.alignNative16Kb,
        });
        outFiles.set(req.outputRelativePath.replace(/^out\//, ''), packedApk);
        return {
          packaged: true,
          outputRelativePath: req.outputRelativePath,
          byteSize: packedApk.byteLength,
          sha256Hex: sha256Hex(packedApk),
          entryCount: 4,
          updatedDexEntries: req.dexEntries?.map((d) => d.entryName) ?? [],
          overlayEntriesMerged: req.overlayApkRelativePath ? 1 : 0,
          strippedSignatureEntries: 0,
          resourcesArscStored: true,
          nativeLibsAllStored: true,
          aligned: true,
          alignNative16Kb: Boolean(req.alignNative16Kb),
          evidenceType: 'REAL_NATIVE_TOOLCHAIN',
        };
      },
      async zipAlignApk() {
        throw new Error('should not be called when packageApk reports aligned: true');
      },
      async signApk(req) {
        calls.signApk.push({
          custodyMode: req.custodyMode,
          keyAlias: req.keyAlias,
          hasStorePass: Boolean(req.storePassword),
          hasKeyPass: Boolean(req.keyPassword),
        });
        if (opts?.signErrorMessage) {
          throw Object.assign(new Error(opts.signErrorMessage), { code: 'SIGN_FAILED' });
        }
        outFiles.set(req.outputRelativePath.replace(/^out\//, ''), packedApk);
        return {
          signed: true,
          verifiedIndependently: true,
          outputRelativePath: req.outputRelativePath,
          byteSize: packedApk.byteLength,
          sha256Hex: sha256Hex(packedApk),
          signerCertSha256: certSha,
          schemesApplied: ['v1', 'v2', 'v3'],
          custodyMode: req.custodyMode,
          originalPrivateKeyRecoverable: false,
          evidenceType: 'REAL_NATIVE_TOOLCHAIN',
        };
      },
      async verifyApk(req) {
        calls.verifyApk.push({ targetRelativePath: req.targetRelativePath });
        const outKey = req.targetRelativePath.replace(/^out\//, '');
        const bytes = outFiles.get(outKey) ?? packedApk;
        return {
          verified: true,
          targetRelativePath: req.targetRelativePath,
          byteSize: bytes.byteLength,
          sha256Hex: sha256Hex(bytes),
          signerCertSha256: certSha,
          schemesApplied: ['v1', 'v2', 'v3'],
          errorCount: 0,
          warningCount: 0,
          evidenceType: 'REAL_NATIVE_TOOLCHAIN',
        };
      },
    },
    workspace: {
      async writeBuildSnapshotChunk(req) {
        const prev = stagedFiles.get(req.relativePath) ?? new Uint8Array(0);
        const chunk = Buffer.from(req.dataBase64, 'base64');
        const next = new Uint8Array(req.offsetBytes + chunk.byteLength);
        next.set(prev.subarray(0, req.offsetBytes), 0);
        next.set(chunk, req.offsetBytes);
        stagedFiles.set(req.relativePath, next);
        return {
          written: true,
          relativePath: `staging/${req.relativePath}`,
          bytesWritten: chunk.byteLength,
          currentOffsetBytes: next.byteLength,
          finalized: req.isFinal,
          sha256Hex: req.isFinal ? sha256Hex(next) : undefined,
          evidenceType: 'REAL_NATIVE_WORKSPACE',
        };
      },
      async readBuildSnapshotChunk(req) {
        const store = req.scope === 'out' ? outFiles : stagedFiles;
        const data = store.get(req.relativePath);
        if (!data) {
          throw Object.assign(new Error(`Missing ${req.relativePath}`), { code: 'FILE_NOT_FOUND' });
        }
        const offset = req.offsetBytes ?? 0;
        const maxChunk = req.maxChunkBytes ?? 512 * 1024;
        const slice = data.subarray(offset, Math.min(data.byteLength, offset + maxChunk));
        const isFinal = offset + slice.byteLength >= data.byteLength;
        return {
          read: true,
          relativePath: req.relativePath,
          dataBase64: Buffer.from(slice).toString('base64'),
          offsetBytes: offset,
          bytesRead: slice.byteLength,
          totalBytes: data.byteLength,
          isFinal,
          sha256Hex: isFinal ? sha256Hex(data) : undefined,
          evidenceType: 'REAL_NATIVE_WORKSPACE',
        };
      },
    },
    capabilities: {
      async probeBuildToolchain() {
        return {
          sdkInt: 35,
          supportedAbis: ['arm64-v8a'],
          availableRamMb: 4096,
          availableStorageBytes: 10 * 1024 * 1024 * 1024,
          batteryPercent: 90,
          isCharging: true,
          thermalState: 'NOMINAL',
          hasInternet: true,
          evidenceType: 'REAL_NATIVE_CAPABILITIES',
        };
      },
    },
    installer: {
      async prepareVerifiedBuildInstall() {
        throw new Error('not used in build test');
      },
    },
  };

  return { plugins, stagedFiles, outFiles, calls };
}

async function createTestBridge(harness: FakeNativeHarness) {
  const persistence = createBuildPersistenceStore(createInMemoryBuildPersistenceBackend());
  const cache = new IncrementalBuildCacheStore();
  const manifests = new BuildManifestStore();
  const nativeBridge = createNativeApkBuildBridge({ plugins: harness.plugins });
  const bridge = createBuildExecutionBridge({ persistence, cache, manifests, nativeBridge });
  return { bridge, persistence, manifests };
}

describe('Batch 4 — Native Build Execution Bridge & Paginated/Chunked Smali Hydration', () => {
  it('executes full multidex Smali-only native build end-to-end without persisting ephemeral passwords', async () => {
    const baseApk = await makeMinimalValidApkBytes();
    const harness = createFakeNativePlugins({ aapt2Ready: false, packedApkBytes: baseApk });
    const { bridge, persistence, manifests } = await createTestBridge(harness);
    const projectId = 'proj_b4_mdx';
    const revs = [
      makeWorkingCopyRevision('rev_s2', projectId, 'smali_classes2/com/example/Two.smali', '.class public Lcom/example/Two;'),
      makeWorkingCopyRevision('rev_s1', projectId, 'smali/com/example/One.smali', '.class public Lcom/example/One;'),
    ];
    const snapRes = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b4_mdx',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: sha256Hex(baseApk),
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: revs,
    });
    assert.equal(snapRes.ok, true);

    const storeSecret = 'SuperSecretStorePass!#99';
    const keySecret = 'SuperSecretKeyPass!#77';
    const result = await bridge.runBuildPlan({
      jobId: 'job_b4_mdx',
      projectId,
      snapshot: snapRes.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: revs.map((r) => r.revisionId),
      revisions: revs,
      sourceApkBytes: baseApk,
      signingProfile: {
        profileId: 'prof_1',
        label: 'Local PKCS12',
        custodyMode: 'USER_KEYSTORE_FILE',
        keyAlias: 'release',
        certSha256: sha256Hex('test-signer-cert-der'),
        isDebug: false,
      },
      ephemeralSigning: {
        custodyMode: 'USER_KEYSTORE_FILE',
        keyAlias: 'release',
        keystoreRelativePath: 'keys/release.p12',
        storePassword: storeSecret,
        keyPassword: keySecret,
      },
      sourcePackageName: 'com.example.demo',
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });

    assert.equal(result.job.status, 'succeeded', result.job.failureSummary ?? 'expected succeeded');
    assert.equal(result.verification?.allChecksPassed, true);
    assert.equal(harness.stagedFiles.has('base.apk'), true);
    assert.equal(harness.stagedFiles.has('smali/com/example/One.smali'), true);
    assert.equal(harness.stagedFiles.has('smali_classes2/com/example/Two.smali'), true);
    assert.deepEqual(
      harness.calls.assembleSmali.map((c) => c.outputDexRelativePath),
      ['out/classes.dex', 'out/classes2.dex'],
    );
    assert.deepEqual(
      harness.calls.packageApk[0]?.dexEntries?.map((d) => d.entryName),
      ['classes.dex', 'classes2.dex'],
    );
    assert.equal(harness.calls.packageApk[0]?.alignNative16Kb, true);
    assert.equal(harness.calls.packageApk[0]?.overlayApkRelativePath, undefined);
    assert.equal(harness.calls.signApk[0]?.hasStorePass, true);
    assert.equal(harness.calls.signApk[0]?.hasKeyPass, true);
    assert.equal(harness.calls.verifyApk.length, 1);

    // Guarantee secrets never leaked into persisted job, checkpoints, or manifest
    const persistedJob = await persistence.getJob('job_b4_mdx');
    const serialized = JSON.stringify({
      job: persistedJob,
      manifest: result.manifest,
      checkpoints: await persistence.listCheckpoints('job_b4_mdx'),
      storedManifests: manifests.listByProject(projectId),
    });
    assert.equal(serialized.includes(storeSecret), false);
    assert.equal(serialized.includes(keySecret), false);
  });

  it('fails closed with AAPT2_NOT_PACKAGED when manifest/res edits exist and aapt2Ready is false', async () => {
    const baseApk = await makeMinimalValidApkBytes();
    const harness = createFakeNativePlugins({ aapt2Ready: false, packedApkBytes: baseApk });
    const { bridge } = await createTestBridge(harness);
    const projectId = 'proj_b4_noaapt';
    const revs = [
      makeWorkingCopyRevision('rev_m1', projectId, 'AndroidManifest.xml', '<manifest/>', 'manifest'),
    ];
    const snapRes = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b4_noaapt',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: sha256Hex(baseApk),
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: revs,
    });
    assert.equal(snapRes.ok, true);

    const result = await bridge.runBuildPlan({
      jobId: 'job_b4_noaapt',
      projectId,
      snapshot: snapRes.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: ['rev_m1'],
      revisions: revs,
      sourceApkBytes: baseApk,
      signingProfile: null,
      ephemeralSigning: { custodyMode: 'ANDROID_KEYSTORE', keyAlias: 'dev' },
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });

    assert.equal(result.job.status, 'failed');
    const compileStage = result.job.stages.find((s) => s.clientStage === 'COMPILE_RESOURCES');
    assert.equal(compileStage?.errorCode, 'AAPT2_NOT_PACKAGED');
    assert.equal(harness.calls.linkResources.length, 0);
  });

  it('invokes compileResources + linkResources and forwards overlayApkRelativePath when aapt2Ready is true', async () => {
    const baseApk = await makeMinimalValidApkBytes();
    const harness = createFakeNativePlugins({ aapt2Ready: true, packedApkBytes: baseApk });
    const { bridge } = await createTestBridge(harness);
    const projectId = 'proj_b4_aapt';
    const revs = [
      makeWorkingCopyRevision('rev_m', projectId, 'AndroidManifest.xml', '<manifest/>', 'manifest'),
      makeWorkingCopyRevision('rev_r', projectId, 'res/values/strings.xml', '<resources/>', 'xml'),
    ];
    const snapRes = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b4_aapt',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: sha256Hex(baseApk),
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: revs,
    });
    assert.equal(snapRes.ok, true);

    const result = await bridge.runBuildPlan({
      jobId: 'job_b4_aapt',
      projectId,
      snapshot: snapRes.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: revs.map((r) => r.revisionId),
      revisions: revs,
      sourceApkBytes: baseApk,
      androidJarRelativePath: 'staging/platforms/android-35/android.jar',
      signingProfile: null,
      ephemeralSigning: { custodyMode: 'ANDROID_KEYSTORE', keyAlias: 'dev' },
      preferredTarget: 'NATIVE_ANDROID_NDK',
    });

    assert.equal(result.job.status, 'succeeded', result.job.failureSummary ?? 'expected succeeded');
    assert.equal(harness.calls.compileResources.length, 1);
    assert.equal(harness.calls.linkResources.length, 1);
    assert.equal(harness.calls.linkResources[0]?.androidJar, 'staging/platforms/android-35/android.jar');
    assert.equal(harness.calls.packageApk[0]?.overlayApkRelativePath, 'out/resources.ap_');
  });

  it('fails closed on missing ephemeralSigning, source digest mismatch, unsafe path, and redacts passwords on sign error', async () => {
    const baseApk = await makeMinimalValidApkBytes();
    const harness = createFakeNativePlugins({ aapt2Ready: false, packedApkBytes: baseApk });
    const { bridge } = await createTestBridge(harness);
    const projectId = 'proj_b4_fail';

    // 1. SOURCE_APK_DIGEST_MISMATCH
    const badDigestSnap = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b4_dig',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: 'a'.repeat(64),
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: [],
    });
    assert.equal(badDigestSnap.ok, true);
    const digRes = await bridge.runBuildPlan({
      jobId: 'job_b4_dig',
      projectId,
      snapshot: badDigestSnap.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      revisions: [],
      sourceApkBytes: baseApk,
      signingProfile: null,
      ephemeralSigning: { custodyMode: 'ANDROID_KEYSTORE', keyAlias: 'dev' },
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });
    assert.equal(digRes.job.stages.find((s) => s.clientStage === 'VALIDATE_PROJECT')?.errorCode, 'SOURCE_APK_DIGEST_MISMATCH');

    // 2. INVALID_REVISION_PATH (defense-in-depth inside runBuildPlan even if caller bypasses snapshot creation)
    const badPathRev = makeWorkingCopyRevision('rev_bad', projectId, '../etc/passwd', 'nope');
    const badPathSnap = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b4_path',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: sha256Hex(baseApk),
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: [],
    });
    assert.equal(badPathSnap.ok, true);
    const pathRes = await bridge.runBuildPlan({
      jobId: 'job_b4_path',
      projectId,
      snapshot: badPathSnap.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: ['rev_bad'],
      revisions: [badPathRev],
      sourceApkBytes: baseApk,
      signingProfile: null,
      ephemeralSigning: { custodyMode: 'ANDROID_KEYSTORE', keyAlias: 'dev' },
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });
    assert.equal(pathRes.job.stages.find((s) => s.clientStage === 'VALIDATE_EDITS')?.errorCode, 'INVALID_REVISION_PATH');

    // 3. SIGNING_CREDENTIALS_REQUIRED
    const okSnap = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b4_nosign',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: sha256Hex(baseApk),
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: [],
    });
    assert.equal(okSnap.ok, true);
    const noSignRes = await bridge.runBuildPlan({
      jobId: 'job_b4_nosign',
      projectId,
      snapshot: okSnap.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      revisions: [],
      sourceApkBytes: baseApk,
      signingProfile: null,
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });
    assert.equal(noSignRes.job.stages.find((s) => s.clientStage === 'SIGN_APK')?.errorCode, 'SIGNING_CREDENTIALS_REQUIRED');

    // 4. Redacts ephemeral password on native signApk error
    const leakSecret = 'TopSecretPassword123!';
    const errHarness = createFakeNativePlugins({
      aapt2Ready: false,
      packedApkBytes: baseApk,
      signErrorMessage: `Bad password: ${leakSecret}`,
    });
    const { bridge: errBridge } = await createTestBridge(errHarness);
    const errRes = await errBridge.runBuildPlan({
      jobId: 'job_b4_redact',
      projectId,
      snapshot: okSnap.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: [],
      revisions: [],
      sourceApkBytes: baseApk,
      signingProfile: null,
      ephemeralSigning: {
        custodyMode: 'USER_KEYSTORE_FILE',
        keyAlias: 'rel',
        keystoreRelativePath: 'keys/rel.p12',
        storePassword: leakSecret,
      },
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });
    assert.equal(errRes.job.status, 'failed');
    const signStage = errRes.job.stages.find((s) => s.clientStage === 'SIGN_APK');
    assert.equal(signStage?.errorMessage?.includes(leakSecret), false);
    assert.equal(signStage?.errorMessage?.includes('[REDACTED]'), true);
  });

  it('hydrates >24 Smali classes across multiple list pages and >2 MiB files via chunked readback', async () => {
    const outputDir = 'smali_baksmali/classes';
    const largeSmaliText = `.class public Lcom/example/C0;\n${'# padding line\n'.repeat(155_000)}`;
    assert.ok(Buffer.byteLength(largeSmaliText, 'utf8') > 2 * 1024 * 1024);

    const files = Array.from({ length: 30 }, (_, i) => ({
      relativePath: `${outputDir}/com/example/C${i}.smali`,
      content: i === 0 ? largeSmaliText : `.class public Lcom/example/C${i};`,
    }));
    const listOffsets: number[] = [];
    let chunkedReadCount = 0;

    const fakeBridge: NativeApkBuildBridge = {
      isAvailable: true,
      async checkToolchain() {
        return { ok: true, data: makeToolchainStatus() };
      },
      async probeBuildToolchain() {
        throw new Error('unused');
      },
      async assembleSmali() {
        throw new Error('unused');
      },
      async disassembleDex(req) {
        assert.equal(req.inputDexRelativePath, 'staging/classes.dex');
        assert.equal(req.outputDirRelativePath, 'staging/smali_baksmali/classes');
        return {
          ok: true,
          data: {
            disassembled: true,
            outputDirRelativePath: req.outputDirRelativePath ?? `staging/${outputDir}`,
            smaliFileCount: files.length,
            apiLevel: 35,
            evidenceType: 'REAL_NATIVE_TOOLCHAIN',
          },
        };
      },
      async compileResources() {
        throw new Error('unused');
      },
      async linkResources() {
        throw new Error('unused');
      },
      async zipAlignApk() {
        throw new Error('unused');
      },
      async signApk() {
        throw new Error('unused');
      },
      async verifyApk() {
        throw new Error('unused');
      },
      async writeBuildSnapshotChunk() {
        throw new Error('unused');
      },
      async writeSnapshotFileChunked() {
        return { ok: true, data: { relativePath: 'staging/classes.dex', chunkCount: 1, totalBytes: 8, sha256Hex: sha256Hex('x') } };
      },
      async listBuildSnapshotFiles(req) {
        assert.equal(req.scope, 'staging');
        assert.equal(req.prefix, `${outputDir}/`);
        const offset = req.offset ?? 0;
        listOffsets.push(offset);
        const page = files.slice(offset, offset + 12);
        return {
          ok: true,
          data: {
            scope: 'staging',
            files: page.map((f) => ({
              relativePath: f.relativePath,
              byteSize: Buffer.byteLength(f.content, 'utf8'),
              lastModifiedMs: 1700000000000,
            })),
            totalCount: files.length,
            offset,
            limit: req.limit ?? 500,
            hasMore: offset + page.length < files.length,
            evidenceType: 'REAL_NATIVE_WORKSPACE',
          },
        };
      },
      async readSnapshotFileChunked(req) {
        assert.equal(req.scope, 'staging');
        assert.equal(req.relativePath.startsWith('staging/'), false);
        chunkedReadCount += 1;
        const found = files.find((f) => f.relativePath === req.relativePath);
        if (!found) {
          return { ok: false, code: 'FILE_NOT_FOUND', message: 'not found' };
        }
        const bytes = new Uint8Array(Buffer.from(found.content, 'utf8'));
        return {
          ok: true,
          data: {
            relativePath: req.relativePath,
            bytes,
            chunkCount: Math.ceil(bytes.byteLength / (512 * 1024)),
            totalBytes: bytes.byteLength,
            sha256Hex: sha256Hex(bytes),
          },
        };
      },
      async prepareVerifiedBuildInstall() {
        throw new Error('unused');
      },
    };

    assert.equal(DEFAULT_MAX_HYDRATED_SMALI_FILES, 200);
    const full = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_b4_hyd',
      dexFileName: 'classes.dex',
      nativeBridge: fakeBridge,
    });
    assert.equal(full.escalated, true);
    assert.equal(full.totalDiscoveredSmaliFiles, 30);
    assert.equal(full.truncatedHydration, undefined);
    assert.deepEqual(listOffsets, [0, 12, 24]);
    assert.equal(Object.keys(full.smaliByDescriptor ?? {}).length, 30);
    assert.equal(full.smaliByDescriptor?.['Lcom/example/C0;']?.length, largeSmaliText.length);
    assert.equal(chunkedReadCount, 30);

    // Truncated hydration report when maxHydratedFiles < discovered count
    const capped = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_b4_hyd',
      dexFileName: 'classes.dex',
      maxHydratedFiles: 10,
      nativeBridge: fakeBridge,
    });
    assert.equal(capped.truncatedHydration, true);
    assert.equal(capped.totalDiscoveredSmaliFiles, 30);
    assert.equal(Object.keys(capped.smaliByDescriptor ?? {}).length, 10);
    assert.match(capped.note, /10 of 30 hydrated/);

    // Backwards-compatible fallback to readBuildTextFile when chunked methods are absent
    const fallbackBridge: NativeApkBuildBridge = {
      ...fakeBridge,
      listBuildSnapshotFiles: undefined,
      readSnapshotFileChunked: undefined,
      async readBuildTextFile(req): Promise<NativeBuildResult<{ read: boolean; relativePath: string; content: string; byteSize: number; sha256Hex: string; evidenceType: string }>> {
        assert.equal(req.relativePath, 'staging/smali_baksmali/classes/com/example/Fallback.smali');
        return {
          ok: true,
          data: {
            read: true,
            relativePath: req.relativePath,
            content: '.class public Lcom/example/Fallback;',
            byteSize: 36,
            sha256Hex: sha256Hex('.class public Lcom/example/Fallback;'),
            evidenceType: 'REAL_NATIVE_TOOLCHAIN',
          },
        };
      },
    };
    const fb = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_b4_fb',
      dexFileName: 'classes.dex',
      classDescriptors: ['Lcom/example/Fallback;'],
      nativeBridge: fallbackBridge,
    });
    assert.equal(fb.escalated, true);
    assert.equal(fb.smaliByDescriptor?.['Lcom/example/Fallback;'], '.class public Lcom/example/Fallback;');
  });
});
