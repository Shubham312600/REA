import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assessJsDecompileCompleteness,
  findClassesNeedingNativeBaksmali,
  tryRouteDecompileToNativeBaksmali,
} from '../features/apkBuild/mobileDecompileRouter';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
  type NativeApkBuildPlugins,
} from '../features/apkBuild/nativeApkBuildBridge';
import { createHash } from 'node:crypto';
import type { DecompiledClassRecord } from '../core/models';

function makeClass(overrides: Partial<DecompiledClassRecord> = {}): DecompiledClassRecord {
  return {
    classId: 'classes.dex::Lcom/example/App;',
    dexFileName: 'classes.dex',
    descriptor: 'Lcom/example/App;',
    packageName: 'com.example',
    simpleName: 'App',
    effectiveDisplayName: 'com.example.App',
    superClassDescriptor: 'Ljava/lang/Object;',
    interfaces: [],
    accessFlags: ['public'],
    fields: [],
    methods: [
      {
        stableId: 'm1',
        name: 'onCreate',
        displayName: 'onCreate',
        descriptor: 'Lcom/example/App;->onCreate()V',
        accessFlags: ['public'],
        returnType: 'void',
        parameters: [],
        codeOffset: 16,
        instructionCount: 12,
        hasDebugLines: false,
        startLine: null,
        smaliLine: 1,
        javaLine: 1,
        isSyntheticOrObfuscated: false,
        callSites: [],
      },
    ],
    stringConstants: [],
    hasLineNumbers: false,
    isObfuscated: false,
    javaLikeCode: 'class App { void onCreate() { return; } }',
    smaliCode: '.class public Lcom/example/App;\n    @0000: return-void',
    warnings: [],
    ...overrides,
  };
}

function makeMockNativeBridge(opts?: {
  baksmaliAvailable?: boolean;
  disassembled?: boolean;
  onDisassemble?: (args: Record<string, unknown>) => void;
  onChunk?: (args: Record<string, unknown>) => void;
}): NativeApkBuildBridge {
  const plugins: NativeApkBuildPlugins = {
    apkBuilder: {
      checkToolchain: async () => ({
        pluginId: 'ReaApkBuilder',
        pluginVersion: '2.0.0',
        zipPackReady: true,
        zipAlignReady: true,
        smaliReady: true,
        baksmaliReady: opts?.baksmaliAvailable !== false,
        aapt2Ready: false,
        apksigReady: true,
        dexAndSignReady: true,
        fullLocalBuildReady: false,
        rootRequired: false,
        evidenceType: 'mock',
      }),
      zipAlignApk: async () => ({
        aligned: true,
        alignNative16Kb: true,
        alignedStoredCount: 0,
        paddingBytesAdded: 0,
        outputRelativePath: 'a.apk',
        byteSize: 10,
        sha256Hex: 'a'.repeat(64),
        evidenceType: 'mock',
      }),
      assembleSmali: async () => ({
        assembled: true,
        apiLevel: 35,
        outputDexRelativePath: 'classes.dex',
        byteSize: 10,
        sha256Hex: 'a'.repeat(64),
        dexMagicValid: true,
        evidenceType: 'mock',
      }),
      disassembleDex: async (args) => {
        opts?.onDisassemble?.(args as unknown as Record<string, unknown>);
        return {
          disassembled: opts?.disassembled !== false,
          apiLevel: args.apiLevel ?? 35,
          outputDirRelativePath: args.outputDirRelativePath ?? 'smali_baksmali/classes',
          smaliFileCount: 7,
          evidenceType: 'native_baksmali_mock',
        };
      },
      compileResources: async () => ({}),
      signApk: async () => ({
        signed: true,
        verifiedIndependently: true,
        custodyMode: 'ANDROID_KEYSTORE',
        outputRelativePath: 'out.apk',
        byteSize: 10,
        sha256Hex: 'a'.repeat(64),
        signerCertSha256: 'b'.repeat(64),
        schemesApplied: ['v2'],
        originalPrivateKeyRecoverable: false,
        evidenceType: 'mock',
      }),
      verifyApk: async () => ({
        verified: true,
        signerCertSha256: 'b'.repeat(64),
        schemesApplied: ['v2'],
        errorCount: 0,
        warningCount: 0,
        byteSize: 10,
        sha256Hex: 'a'.repeat(64),
        evidenceType: 'mock',
      }),
      checkHealth: async () => ({
        pluginId: 'ReaApkBuilder',
        pluginVersion: '2.0.0',
        contractVersion: 1,
        state: 'READY',
        safeMessage: 'ok',
        supportedOperations: ['checkToolchain', 'disassembleDex'],
        evidenceType: 'mock',
      }),
    },
    capabilities: {
      getBuildToolchainProbe: async () => ({
        pluginId: 'ReaBuildCapabilities',
        pluginVersion: '1.3.0',
        sdkInt: 35,
        release: '15',
        supportedAbis: ['arm64-v8a'],
        abi64Bit: true,
        requires16KbAlignment: true,
        availableBytes: 1000000,
        totalBytes: 2000000,
        maxHeapBytes: 512000000,
        availableProcessors: 8,
        nativeLibsDir: '/data/app/lib',
        canUseJavaZip: true,
        observedNativeTools: {
          aapt2: false,
          smali: true,
          baksmali: opts?.baksmaliAvailable !== false,
          apksig: true,
        },
        dexAndSignReady: true,
        localCompilerReady: false,
        rootRequired: false,
        evidenceType: 'mock',
      }),
    },
    workspace: {
      writeBuildSnapshotChunk: async (args) => {
        opts?.onChunk?.(args as unknown as Record<string, unknown>);
        const raw = Buffer.from(args.dataBase64, 'base64');
        const digest = createHash('sha256').update(raw).digest('hex');
        return {
          written: true,
          relativePath: args.relativePath,
          bytesWritten: raw.byteLength,
          currentOffsetBytes: args.offsetBytes + raw.byteLength,
          finalized: args.isFinal,
          ...(args.isFinal ? { sha256Hex: digest } : {}),
          evidenceType: 'mock',
        };
      },
    },
    installer: {
      prepareVerifiedBuildInstall: async () => ({
        readyToPromptInstall: true,
        buildId: null,
        packageName: 'com.example',
        candidateVersionCode: 1,
        installedVersionCode: null,
        candidateSignerCertSha256: 'b'.repeat(64),
        candidateSignerCertSha256s: ['b'.repeat(64)],
        installedSignerCertSha256: null,
        installedSignerCertSha256s: [],
        splitCount: 1,
        totalBytes: 10,
        availableBytes: 1000000,
        storageOk: true,
        canRequestPackageInstalls: true,
        signerMismatch: false,
        downgradeDetected: false,
        requiresUninstallFirst: false,
        requiresUserConfirmation: true,
        autoInstalled: false,
        evidenceType: 'mock',
      }),
    },
  };
  return createNativeApkBuildBridge({ isNativeAvailable: true, plugins });
}

describe('Batch 4: Mobile decompile routing to on-device Google baksmali', () => {
  it('stays quiet for small clean classes and flags opcode, truncation, and >80-insn methods', () => {
    const clean = assessJsDecompileCompleteness(makeClass());
    assert.equal(clean.shouldEscalateToBaksmali, false);
    assert.deepEqual(clean.reasons, []);

    const opcodeClass = makeClass({
      descriptor: 'Lcom/example/Heavy;',
      warnings: ['onCreate: UNSUPPORTED_OPCODE: 3 unrecognized opcode unit(s) preserved'],
    });
    const opRes = assessJsDecompileCompleteness(opcodeClass);
    assert.equal(opRes.shouldEscalateToBaksmali, true);
    assert.ok(opRes.reasons.includes('UNSUPPORTED_OPCODE'));

    const truncatedClass = makeClass({
      descriptor: 'Lcom/example/Big;',
      smaliCode: '    # … 240 additional code unit(s) truncated for viewport safety',
    });
    const truncRes = assessJsDecompileCompleteness(truncatedClass);
    assert.equal(truncRes.shouldEscalateToBaksmali, true);
    assert.ok(truncRes.reasons.includes('TRUNCATED_BYTECODE'));

    const largeMethodClass = makeClass({
      descriptor: 'Lcom/example/LongMethod;',
      methods: [
        {
          ...makeClass().methods[0]!,
          instructionCount: 145,
        },
      ],
    });
    const largeRes = assessJsDecompileCompleteness(largeMethodClass);
    assert.equal(largeRes.shouldEscalateToBaksmali, true);
    assert.equal(largeRes.largeMethodCount, 1);

    const found = findClassesNeedingNativeBaksmali([makeClass(), opcodeClass, truncatedClass, largeMethodClass]);
    assert.deepEqual(found.affectedDescriptors, [
      'Lcom/example/Heavy;',
      'Lcom/example/Big;',
      'Lcom/example/LongMethod;',
    ]);
  });

  it('returns honest NATIVE_BRIDGE_UNAVAILABLE on web and BAKSMALI_UNAVAILABLE when toolchain lacks baksmali', async () => {
    const webBridge = createNativeApkBuildBridge({ isNativeAvailable: false });
    const webRes = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_web',
      dexFileName: 'classes.dex',
      classDescriptors: ['Lcom/example/Heavy;'],
      nativeBridge: webBridge,
    });
    assert.equal(webRes.escalated, false);
    assert.equal(webRes.provider, 'js_disassembler');
    assert.equal(webRes.reason, 'NATIVE_BRIDGE_UNAVAILABLE');

    const noBaksmali = makeMockNativeBridge({ baksmaliAvailable: false });
    const tcRes = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_mob',
      dexFileName: 'classes.dex',
      nativeBridge: noBaksmali,
    });
    assert.equal(tcRes.escalated, false);
    assert.equal(tcRes.reason, 'BAKSMALI_UNAVAILABLE');
  });

  it('rejects traversal or non-DEX filenames and stages/disassembles valid DEX classes via native baksmali', async () => {
    const calls: {
      chunkRel: string | null;
      disArgs: Record<string, unknown> | null;
    } = {
      chunkRel: null,
      disArgs: null,
    };
    const bridge = makeMockNativeBridge({
      onChunk: (args) => {
        calls.chunkRel = String(args.relativePath ?? '');
      },
      onDisassemble: (args) => {
        calls.disArgs = args;
      },
    });

    const badPath = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_mob',
      dexFileName: '../evil.dex',
      nativeBridge: bridge,
    });
    assert.equal(badPath.escalated, false);
    assert.equal(badPath.reason, 'INVALID_DEX_PATH');

    const nonDex = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_mob',
      dexFileName: 'AndroidManifest.xml',
      nativeBridge: bridge,
    });
    assert.equal(nonDex.escalated, false);
    assert.equal(nonDex.reason, 'INVALID_DEX_PATH');

    const okRes = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_mob',
      dexFileName: 'classes2.dex',
      dexBytes: new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00, 1, 2, 3, 4]),
      classDescriptors: ['Lcom/example/Heavy;', 'invalid-descriptor'],
      apiLevel: 35,
      nativeBridge: bridge,
    });
    assert.equal(okRes.escalated, true);
    assert.equal(okRes.provider, 'native_baksmali');
    assert.equal(okRes.smaliFileCount, 7);
    assert.equal(calls.chunkRel, 'classes2.dex');
    assert.equal(calls.disArgs?.inputDexRelativePath, 'staging/classes2.dex');
    assert.equal(calls.disArgs?.outputDirRelativePath, 'staging/smali_baksmali/classes2');
    assert.equal(okRes.outputDirRelativePath, 'staging/smali_baksmali/classes2');
    assert.deepEqual(calls.disArgs?.classes, ['Lcom/example/Heavy;']);

    // Passing a caller path that already starts with staging/ must not double-prefix.
    const preStaged = await tryRouteDecompileToNativeBaksmali({
      projectId: 'proj_mob',
      dexFileName: 'staging/classes3.dex',
      dexBytes: new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00, 1, 2, 3, 4]),
      nativeBridge: bridge,
    });
    assert.equal(preStaged.escalated, true);
    assert.equal(calls.chunkRel, 'classes3.dex');
    assert.equal(calls.disArgs?.inputDexRelativePath, 'staging/classes3.dex');
    assert.equal(calls.disArgs?.outputDirRelativePath, 'staging/smali_baksmali/classes3');
    assert.equal(preStaged.outputDirRelativePath, 'staging/smali_baksmali/classes3');
  });
});
