import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor.ts';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools.ts';
import {
  REA_TOOL_CATALOG,
  evaluateToolPolicy,
  isToolAllowedForAgent,
} from '../features/ai/multiAgent/index.ts';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
} from '../features/apkBuild/nativeApkBuildBridge.ts';

function createFakeNativeBridge(): NativeApkBuildBridge {
  return createNativeApkBuildBridge({
    isNativeAvailable: true,
    plugins: {
      apkBuilder: {
        checkToolchain: async () => ({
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
        }),
        zipAlignApk: async (opts) => ({
          aligned: true,
          alignNative16Kb: opts.alignNative16Kb !== false,
          alignedStoredCount: 4,
          paddingBytesAdded: 120,
          outputRelativePath: opts.outputRelativePath,
          byteSize: 4096,
          sha256Hex: 'b'.repeat(64),
          evidenceType: 'OBSERVED_DEVICE',
        }),
        assembleSmali: async (opts) => ({
          assembled: true,
          apiLevel: opts.apiLevel ?? 26,
          outputDexRelativePath: opts.outputDexRelativePath ?? 'classes.dex',
          byteSize: 2048,
          sha256Hex: 'c'.repeat(64),
          dexMagicValid: true,
          evidenceType: 'OBSERVED_DEVICE',
        }),
        disassembleDex: async (opts) => ({
          disassembled: true,
          apiLevel: opts.apiLevel ?? 26,
          outputDirRelativePath: opts.outputDirRelativePath ?? 'smali',
          smaliFileCount: 12,
          evidenceType: 'OBSERVED_DEVICE',
        }),
        compileResources: async () => {
          throw new Error('TOOLCHAIN_DEPENDENCY_MISSING');
        },
        signApk: async (opts) => {
          assert.equal(opts.custodyMode, 'ANDROID_KEYSTORE');
          assert.equal('storePassword' in opts, false);
          return {
            signed: true,
            verifiedIndependently: true,
            custodyMode: 'ANDROID_KEYSTORE',
            outputRelativePath: opts.outputRelativePath,
            byteSize: 4096,
            sha256Hex: 'd'.repeat(64),
            signerCertSha256: 'e'.repeat(64),
            schemesApplied: ['v1', 'v2', 'v3'],
            originalPrivateKeyRecoverable: false,
            evidenceType: 'OBSERVED_DEVICE',
          };
        },
        verifyApk: async () => ({
          verified: true,
          signerCertSha256: 'e'.repeat(64),
          schemesApplied: ['v2', 'v3'],
          errorCount: 0,
          warningCount: 0,
          byteSize: 4096,
          sha256Hex: 'd'.repeat(64),
          evidenceType: 'OBSERVED_DEVICE',
        }),
        checkHealth: async () => ({
          pluginId: 'ReaApkBuilder',
          pluginVersion: '2.0.0',
          contractVersion: 2,
          state: 'READY',
          safeMessage: 'OK',
          supportedOperations: [],
          evidenceType: 'OBSERVED_DEVICE',
        }),
      },
      capabilities: {
        getBuildToolchainProbe: async () => ({
          pluginId: 'ReaCapabilities',
          pluginVersion: '1.3.0',
          sdkInt: 35,
          release: '15',
          supportedAbis: ['arm64-v8a'],
          abi64Bit: true,
          requires16KbAlignment: true,
          availableBytes: 1_000_000_000,
          totalBytes: 2_000_000_000,
          maxHeapBytes: 512_000_000,
          availableProcessors: 8,
          nativeLibsDir: '/data/app/lib/arm64',
          canUseJavaZip: true,
          observedNativeTools: { aapt2: false, smali: true, baksmali: true, apksig: true },
          dexAndSignReady: true,
          localCompilerReady: false,
          rootRequired: false,
          evidenceType: 'OBSERVED_DEVICE',
        }),
      },
      workspace: {
        writeBuildSnapshotChunk: async () => {
          throw new Error('unused');
        },
      },
      installer: {
        prepareVerifiedBuildInstall: async () => {
          throw new Error('unused');
        },
      },
    },
  });
}

function makeCtx(bridge: NativeApkBuildBridge): ReaToolExecutionContext {
  return {
    projects: [
      {
        id: 'proj_mobile',
        name: 'MobileTest.apk',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        fileMetadata: {
          displayName: 'MobileTest.apk',
          byteSize: 4096,
          extension: '.apk',
          sha256Hex: 'a'.repeat(64),
          containerFormat: 'APK',
        },
        validationStatus: 'VALID',
        extractionStatus: 'EXTRACTED',
        decompilationStatus: 'DECOMPILED',
      } as never,
    ],
    selectedProjectId: 'proj_mobile',
    logs: [],
    navigate: () => {},
    selectProject: () => {},
    recordActivity: () => {},
    appendLog: () => null,
    showSnackbar: () => {},
    nativeBuildBridge: bridge,
  };
}

describe('Batch 2 — On-Device ReaApkBuilderPlugin AI Tools', () => {
  it('declares all 6 native_* tools 1:1 between reaAgentTools.ts and agentRegistry.ts', () => {
    const names = [
      'native_check_toolchain',
      'native_disassemble_dex',
      'native_assemble_smali',
      'native_zipalign_apk',
      'native_sign_apk',
      'native_verify_apk',
    ];
    for (const name of names) {
      assert.ok(REA_AGENT_TOOL_DECLARATIONS.some((d) => d.name === name), `missing declaration ${name}`);
      const entry = REA_TOOL_CATALOG.find((c) => c.name === name);
      assert.ok(entry, `missing catalog entry ${name}`);
      assert.equal(entry?.executionTarget, 'client_indexeddb');
    }
    assert.equal(REA_AGENT_TOOL_DECLARATIONS.length, 64);
  });

  it('executes all 6 native_* tools cleanly via injectable NativeApkBuildBridge', async () => {
    const ctx = makeCtx(createFakeNativeBridge());

    const probe = await executeReaTool(ctx, 'native_check_toolchain', {});
    assert.equal(probe.ok, true);
    assert.match(probe.summary, /baksmali=true/);

    const dis = await executeReaTool(ctx, 'native_disassemble_dex', {
      snapshotId: 'snap_1',
      inputDexRelativePath: 'classes.dex',
    });
    assert.equal(dis.ok, true);
    assert.match(dis.summary, /12 \.smali/);

    const asm = await executeReaTool(ctx, 'native_assemble_smali', {
      snapshotId: 'snap_1',
      smaliDirRelativePath: 'smali',
    });
    assert.equal(asm.ok, true);
    assert.match(asm.summary, /classes\.dex/);

    const align = await executeReaTool(ctx, 'native_zipalign_apk', {
      snapshotId: 'snap_1',
      inputRelativePath: 'unsigned.apk',
      outputRelativePath: 'aligned.apk',
    });
    assert.equal(align.ok, true);
    assert.match(align.summary, /4 stored entries/);

    const sign = await executeReaTool(ctx, 'native_sign_apk', {
      snapshotId: 'snap_1',
      inputRelativePath: 'aligned.apk',
      outputRelativePath: 'signed.apk',
      keyAlias: 'rea_local_key',
    });
    assert.equal(sign.ok, true);
    assert.match(sign.summary, /v1, v2, v3/);

    const verify = await executeReaTool(ctx, 'native_verify_apk', {
      snapshotId: 'snap_1',
      targetRelativePath: 'signed.apk',
    });
    assert.equal(verify.ok, true);
    assert.match(verify.summary, /Verified/);
  });

  it('rejects plaintext passwords on native_sign_apk and reports honest web unavailability', async () => {
    const ctx = makeCtx(createFakeNativeBridge());
    const badSign = await executeReaTool(ctx, 'native_sign_apk', {
      snapshotId: 'snap_1',
      inputRelativePath: 'aligned.apk',
      outputRelativePath: 'signed.apk',
      keyAlias: 'k',
      storePassword: 'secret',
    });
    assert.equal(badSign.ok, false);
    assert.equal((badSign.data as { code?: string }).code, 'NO_PLAINTEXT_SECRETS');

    const webBridge = createNativeApkBuildBridge({ isNativeAvailable: false });
    const webProbe = await executeReaTool(makeCtx(webBridge), 'native_check_toolchain', {});
    assert.equal(webProbe.ok, false);
    assert.equal((webProbe.data as { code?: string }).code, 'NATIVE_BRIDGE_UNAVAILABLE');
  });

  it('enforces role and autonomy level policies for on-device native tools', () => {
    for (const roAgent of ['lead', 'reviewer', 'testing'] as const) {
      assert.equal(isToolAllowedForAgent(roAgent, 'native_check_toolchain'), true);
      assert.equal(isToolAllowedForAgent(roAgent, 'native_verify_apk'), true);
      assert.equal(isToolAllowedForAgent(roAgent, 'native_disassemble_dex'), false);
      assert.equal(isToolAllowedForAgent(roAgent, 'native_assemble_smali'), false);
      assert.equal(isToolAllowedForAgent(roAgent, 'native_zipalign_apk'), false);
      assert.equal(isToolAllowedForAgent(roAgent, 'native_sign_apk'), false);
    }

    assert.equal(
      evaluateToolPolicy({
        agentId: 'developer',
        toolName: 'native_sign_apk',
        arguments: { snapshotId: 's1', keyAlias: 'k' },
        autonomyLevel: 4,
        taskReadOnly: false,
        runProjectId: 'proj_mobile',
      }).verdict,
      'ALLOW',
    );
    assert.equal(
      evaluateToolPolicy({
        agentId: 'developer',
        toolName: 'native_sign_apk',
        arguments: { snapshotId: 's1', keyAlias: 'k' },
        autonomyLevel: 3,
        taskReadOnly: false,
        runProjectId: 'proj_mobile',
      }).verdict,
      'REQUIRE_APPROVAL',
    );
    assert.equal(
      evaluateToolPolicy({
        agentId: 'developer',
        toolName: 'native_sign_apk',
        arguments: { snapshotId: 's1', keyAlias: 'k' },
        autonomyLevel: 2,
        taskReadOnly: false,
        runProjectId: 'proj_mobile',
      }).verdict,
      'DENY',
    );
  });
});
