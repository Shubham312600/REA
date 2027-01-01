import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tryRouteDecompileToNativeBaksmali } from '../features/apkBuild/mobileDecompileRouter';
import type { NativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge';
import { createPostgresApkRebuildRepository } from '../../server/multiAgent/rebuildRepository';
import { buildObservedToolProbesFromBridge } from '../features/apkBuild/buildStudioController';
import { verifyAapt2ElfAbi } from '../../scripts/inject-android-plugins.mjs';

function makeHydratingBridge(smaliText: string): NativeApkBuildBridge {
  return {
    isAvailable: true,
    async checkToolchain() {
      return {
        ok: true,
        data: {
          pluginId: 'ReaApkBuilder',
          pluginVersion: '2.0.0',
          zipPackReady: true,
          zipAlignReady: true,
          smaliReady: true,
          baksmaliReady: true,
          aapt2Ready: false,
          aapt2: {
            state: 'NOT_PACKAGED',
            packagedForDeviceAbi: false,
            libraryLoadable: false,
            jniInitialized: false,
            compileSelfTestPassed: false,
            linkSelfTestPassed: false,
            localResourceCompileReady: false,
            localResourceLinkReady: false,
            version: null,
            abi: 'arm64-v8a',
            failureCode: 'AAPT2_NOT_PACKAGED',
            message: 'librea_aapt2.so is not packaged for ABI arm64-v8a.',
          },
          apksigReady: true,
          dexAndSignReady: true,
          fullLocalBuildReady: false,
          rootRequired: false,
          evidenceType: 'OBSERVED_DEVICE',
        },
      };
    },
    async getBuildToolchainProbe() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
    async checkHealth() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
    async zipAlignApk() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
    async assembleSmali() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
    async disassembleDex(opts) {
      assert.equal(opts.inputDexRelativePath, 'staging/classes.dex');
      assert.equal(opts.outputDirRelativePath, 'staging/smali_baksmali/classes');
      return {
        ok: true,
        data: {
          disassembled: true,
          apiLevel: opts.apiLevel ?? 35,
          outputDirRelativePath: opts.outputDirRelativePath ?? 'staging/smali_baksmali/classes',
          smaliFileCount: 1,
          evidenceType: 'OBSERVED_DEVICE',
        },
      };
    },
    async readBuildTextFile(opts) {
      assert.equal(opts.relativePath, 'staging/smali_baksmali/classes/com/example/Demo.smali');
      return {
        ok: true,
        data: {
          read: true,
          relativePath: opts.relativePath,
          content: smaliText,
          byteSize: Buffer.byteLength(smaliText, 'utf8'),
          sha256Hex: createHash('sha256').update(smaliText).digest('hex'),
          evidenceType: 'OBSERVED_DEVICE',
        },
      };
    },
    async compileResources() {
      return { ok: false, code: 'AAPT2_NOT_PACKAGED', message: 'not packaged' };
    },
    async signApk() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
    async verifyApk() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
    async writeSnapshotFileChunked(opts) {
      return {
        ok: true,
        data: {
          relativePath: opts.relativePath,
          chunkCount: 1,
          totalBytes: opts.bytes.byteLength,
          sha256Hex: createHash('sha256').update(opts.bytes).digest('hex'),
        },
      };
    },
    async prepareVerifiedBuildInstall() {
      return { ok: false, code: 'UNUSED', message: 'unused' };
    },
  };
}

test('mobileDecompileRouter hydrates full baksmali Smali text back via readBuildTextFile', async () => {
  const fullSmali = '.class public Lcom/example/Demo;\n.super Ljava/lang/Object;\n.method public test()V\n    return-void\n.end method\n';
  const res = await tryRouteDecompileToNativeBaksmali({
    projectId: 'proj_1',
    dexFileName: 'classes.dex',
    dexBytes: new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x39, 0x00]),
    classDescriptors: ['Lcom/example/Demo;'],
    nativeBridge: makeHydratingBridge(fullSmali),
  });
  assert.equal(res.escalated, true);
  assert.equal(res.provider, 'native_baksmali');
  assert.equal(res.smaliByDescriptor?.['Lcom/example/Demo;'], fullSmali);
});

test('decompilerWorkerClient accepts and forwards nativeBuildBridge option', () => {
  const src = readFileSync('src/engines/decompilerWorkerClient.ts', 'utf8');
  assert.match(src, /export interface DecompilationWorkerOptions/);
  assert.match(src, /nativeBuildBridge:\s*options\.nativeBuildBridge/);
  const screenSrc = readFileSync('src/screens/DecompilerScreen.tsx', 'utf8');
  assert.match(screenSrc, /createNativeApkBuildBridge\(\)/);
});

test('jobRunner and stageExecutor wire ASSEMBLE_DEX classes.dex into PACKAGE_APK', () => {
  const runnerSrc = readFileSync('server/rebuild/jobRunner.ts', 'utf8');
  const stageSrc = readFileSync('server/rebuild/stageExecutor.ts', 'utf8');
  assert.match(runnerSrc, /assembledDexRelativePath:\s*primaryDexEntry\.relativePath/);
  assert.match(runnerSrc, /assembledDexEntries/);
  assert.match(stageSrc, /updateApkArchive\(apkBytes,\s*replacements/);
  assert.match(stageSrc, /consumedAssembledDex:\s*injectedAssembledDex/);
});

test('postgres rebuild repository persists and restores all 6 Batch 3 payload fields', async () => {
  const captured: Array<{ text: string; values?: unknown[] }> = [];
  let storedRow: Record<string, unknown> = {};
  const fakePool = {
    async query(text: string, values?: unknown[]) {
      captured.push({ text, values });
      if (text.includes('INSERT INTO apk_rebuild_jobs')) {
        storedRow = {
          build_id: values?.[0],
          owner_id: values?.[1],
          project_id: values?.[2],
          idempotency_key: values?.[3],
          initiated_by: values?.[4],
          mode: values?.[5],
          target_format: values?.[6],
          source_apk_sha256: values?.[7],
          signing_profile_id: values?.[8],
          revision_ids_json: values?.[9],
          has_resource_edits: values?.[10],
          has_manifest_edits: values?.[11],
          has_smali_edits: values?.[12],
          overlay_artifact_id: values?.[13],
          edits_json: values?.[14],
          transformations_json: values?.[15],
          allow_unsigned_output: values?.[16],
          split_entries_json: values?.[17],
          smali_dir_relative_path: values?.[18],
          status: values?.[19],
          worker_job_id: values?.[20],
          retry_count: values?.[21],
          max_retries: values?.[22],
          planned_steps_json: values?.[23],
          output_artifact_json: values?.[24],
          error_code: values?.[25],
          error_message: values?.[26],
          correlation_id: values?.[27],
          dispatch_outbox_status: values?.[28],
          dispatch_attempts: values?.[29],
          last_dispatch_error: values?.[30],
          attempt_number: values?.[31],
          last_event_seq: values?.[32],
          seen_event_ids_json: values?.[33],
          last_heartbeat_at_ms: values?.[34],
          row_version: values?.[35],
          created_at_ms: values?.[36],
          updated_at_ms: values?.[37],
        };
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('SELECT * FROM apk_rebuild_jobs')) {
        return { rows: [storedRow], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const repo = createPostgresApkRebuildRepository(fakePool);
  const saveRes = await repo.saveRecord({
    buildId: 'bld_test_1',
    ownerId: 'owner_1',
    projectId: 'proj_1',
    idempotencyKey: 'idem_1',
    initiatedBy: 'chat_ai',
    mode: 'incremental',
    targetFormat: 'split_apks',
    sourceApkSha256: 'a'.repeat(64),
    signingProfileId: null,
    revisionIds: ['rev_1'],
    hasResourceEdits: true,
    hasManifestEdits: false,
    hasSmaliEdits: true,
    overlayArtifactId: 'ovl_123',
    edits: [{ targetPath: 'res/values/strings.xml', contentUtf8: '<resources/>', operation: 'RESOURCE_EDIT' }],
    transformations: [{ operation: 'RESOURCE_EDIT', targetPath: 'res/values/strings.xml', contentSha256: 'b'.repeat(64), byteLength: 12 }],
    allowUnsignedOutput: true,
    splitEntries: [],
    smaliDirRelativePath: 'staging/smali_custom',
    status: 'QUEUED',
    workerJobId: null,
    retryCount: 0,
    maxRetries: 2,
    plannedSteps: [],
    checkpoints: [],
    outputArtifact: null,
    errorCode: null,
    errorMessage: null,
    recommendedRoles: { coordinator: 'lead', executor: 'developer', verifier: 'reviewer', tester: 'testing' },
    preservesCoreAgentTopology: true,
    releaseDecision: 'NO-GO',
    createdAtEpochMs: 1000,
    updatedAtEpochMs: 2000,
  });
  assert.equal(saveRes.ok, true);

  const loaded = await repo.loadAll();
  assert.equal(loaded.records.length, 1);
  const rec = loaded.records[0]!;
  assert.equal(rec.overlayArtifactId, 'ovl_123');
  assert.equal(rec.allowUnsignedOutput, true);
  assert.equal(rec.smaliDirRelativePath, 'staging/smali_custom');
  assert.equal(rec.edits?.length, 1);
  assert.equal(rec.transformations?.length, 1);
});

test('AAPT2 architecture removes placeholder gate, enforces runtime self-test, and validates ELF ABI', () => {
  const pluginKt = readFileSync('native/android/plugins/ReaApkBuilderPlugin.kt', 'utf8');
  const capsKt = readFileSync('native/android/plugins/ReaCapabilitiesPlugin.kt', 'utf8');
  assert.doesNotMatch(pluginKt, /NATIVE_AAPT2_EXECUTION_GATED/);
  assert.match(pluginKt, /fun linkResources\(/);
  assert.match(pluginKt, /fun selfTestAapt2\(/);
  assert.match(pluginKt, /ReaAapt2Bridge\.runSelfTest\(context\)/);
  assert.match(capsKt, /ReaAapt2Bridge\.runSelfTest\(ctx\)/);

  // Verify ELF ABI guard rejects mismatched architecture & non-ELF payloads
  const bad = verifyAapt2ElfAbi(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 'arm64-v8a');
  assert.equal(bad.ok, false);
  const arm64Elf = new Uint8Array(24);
  arm64Elf.set([0x7f, 0x45, 0x4c, 0x46], 0);
  arm64Elf[18] = 183; // EM_AARCH64
  assert.equal(verifyAapt2ElfAbi(arm64Elf, 'arm64-v8a').ok, true);
  assert.equal(verifyAapt2ElfAbi(arm64Elf, 'x86_64').ok, false);

  // Build studio probes report layered AAPT2 failure state honestly (never ready when un-packaged)
  const probes = buildObservedToolProbesFromBridge({
    nativeToolchain: {
      pluginId: 'ReaApkBuilder',
      pluginVersion: '2.0.0',
      zipPackReady: true,
      zipAlignReady: true,
      smaliReady: true,
      baksmaliReady: true,
      aapt2Ready: false,
      aapt2: {
        state: 'NOT_PACKAGED',
        packagedForDeviceAbi: false,
        libraryLoadable: false,
        jniInitialized: false,
        compileSelfTestPassed: false,
        linkSelfTestPassed: false,
        localResourceCompileReady: false,
        localResourceLinkReady: false,
        version: null,
        abi: 'arm64-v8a',
        failureCode: 'AAPT2_NOT_PACKAGED',
        message: 'librea_aapt2.so is not packaged.',
      },
      apksigReady: true,
      dexAndSignReady: true,
      fullLocalBuildReady: false,
      rootRequired: false,
      evidenceType: 'OBSERVED_DEVICE',
    },
    hostHealth: null,
  } as Parameters<typeof buildObservedToolProbesFromBridge>[0]);
  const resCompile = probes.find((p) => p.toolId === 'resource_compile');
  const mfLink = probes.find((p) => p.toolId === 'manifest_link');
  assert.equal(resCompile?.verified, false);
  assert.match(resCompile?.detail ?? '', /\[NOT_PACKAGED\]/);
  assert.equal(mfLink?.verified, false);
  assert.match(mfLink?.detail ?? '', /\[NOT_PACKAGED\]/);
});
