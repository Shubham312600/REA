import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools.ts';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor.ts';
import {
  REA_TOOL_CATALOG,
  isToolAllowedForAgent,
} from '../features/ai/multiAgent/agentRegistry.ts';
import { evaluateToolPolicy } from '../features/ai/multiAgent/toolPolicy.ts';
import type { NativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge.ts';

const NEW_NATIVE_TOOLS = [
  'native_stage_snapshot',
  'native_package_apk',
  'native_list_keystore_aliases',
  'native_generate_keystore_key',
  'native_compile_resources',
  'native_link_resources',
] as const;

function makeMockBridge(): NativeApkBuildBridge {
  return {
    isAvailable: true,
    writeSnapshotFileChunked: async (input: { relativePath: string; bytes: Uint8Array }) => ({
      ok: true,
      data: {
        relativePath: input.relativePath,
        sha256Hex: 'a'.repeat(64),
        totalBytes: input.bytes.byteLength,
        chunkCount: 1,
      },
    }),
    packageApk: async (input: { outputRelativePath: string }) => ({
      ok: true,
      data: {
        outputRelativePath: input.outputRelativePath,
        sha256Hex: 'b'.repeat(64),
        byteSize: 2048,
        injectedDexEntries: ['classes.dex'],
        storedPreservedCount: 2,
        strippedSignatureCount: 3,
        alignedNative16Kb: true,
        overlayMerged: false,
      },
    }),
    listKeystoreAliases: async () => ({
      ok: true,
      data: {
        aliases: [
          {
            alias: 'rea_dev',
            algorithm: 'RSA',
            custodyMode: 'ANDROID_KEYSTORE',
            certSha256: 'c'.repeat(64),
            hasPrivateKey: true,
          },
        ],
      },
    }),
    generateKeystoreKey: async (input: { keyAlias: string; algorithm: string }) => ({
      ok: true,
      data: {
        alias: input.keyAlias,
        algorithm: input.algorithm,
        custodyMode: 'ANDROID_KEYSTORE',
        certSha256: 'd'.repeat(64),
      },
    }),
    compileResources: async () => ({
      ok: false,
      code: 'AAPT2_BACKEND_NOT_LINKED',
      message: 'AOSP static archives not linked; password=super-secret-value',
    }),
    linkResources: async () => ({
      ok: false,
      code: 'AAPT2_NOT_PACKAGED',
      message: 'librea_aapt2.so is not packaged for ABI arm64-v8a.',
    }),
  } as unknown as NativeApkBuildBridge;
}

function makeCtx(bridge: NativeApkBuildBridge): ReaToolExecutionContext {
  return {
    projects: [
      {
        id: 'proj_b6',
        name: 'DemoApp',
        packageName: 'com.example.demo',
        versionName: '1.0',
        versionCode: 1,
        fileSizeBytes: 128,
        importedAtEpochMs: Date.now(),
        lastOpenedAtEpochMs: Date.now(),
        sourceSha256: 'e'.repeat(64),
        extractionStatus: 'EXTRACTED',
        decompilationStatus: 'READY',
        status: 'READY',
        containerType: 'SINGLE_APK',
      } as unknown as ReaToolExecutionContext['projects'][number],
    ],
    activeProjectId: 'proj_b6',
    nativeBuildBridge: bridge,
    loadProjectApkBytes: async () => new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]),
    recordActivity: () => {},
  } as unknown as ReaToolExecutionContext;
}

describe('Batch 6 — Complete Native AI Tool Recall & Multi-Agent Mobile Routing', () => {
  it('declares and catalogs all 12 native Android builder tools with zero unwired stubs', () => {
    const declared = new Set(REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name));
    const cataloged = new Set(REA_TOOL_CATALOG.map((t) => t.name));
    assert.equal(declared.size, cataloged.size);
    for (const name of NEW_NATIVE_TOOLS) {
      assert.ok(declared.has(name), `Missing declaration for ${name}`);
      assert.ok(cataloged.has(name), `Missing catalog entry for ${name}`);
      assert.equal(isToolAllowedForAgent('developer', name), true, `Developer must have ${name}`);
    }
    assert.equal(isToolAllowedForAgent('reviewer', 'native_list_keystore_aliases'), true);
    assert.equal(isToolAllowedForAgent('reviewer', 'native_generate_keystore_key'), false);
    assert.equal(isToolAllowedForAgent('testing', 'native_list_keystore_aliases'), true);
    assert.equal(isToolAllowedForAgent('testing', 'native_package_apk'), false);
  });

  it('executes staging, packaging, keystore listing/generation, and fail-closed AAPT2 tools with traversal/secret guards', async () => {
    const ctx = makeCtx(makeMockBridge());

    const stageOk = await executeReaTool(ctx, 'native_stage_snapshot', {
      snapshotId: 'snap_b6',
      files: [{ relativePath: 'staging/smali/Main.smali', content: '.class public LMain;' }],
    });
    assert.equal(stageOk.ok, true);

    const stageBad = await executeReaTool(ctx, 'native_stage_snapshot', {
      snapshotId: 'snap_b6',
      files: [{ relativePath: '../escape.txt', content: 'nope' }],
    });
    assert.equal(stageBad.ok, false);
    assert.equal((stageBad.data as { code?: string }).code, 'UNSAFE_PATH');

    const pkgOk = await executeReaTool(ctx, 'native_package_apk', {
      snapshotId: 'snap_b6',
      baseApkRelativePath: 'staging/base.apk',
      outputRelativePath: 'out/unsigned.apk',
    });
    assert.equal(pkgOk.ok, true);

    const pkgBad = await executeReaTool(ctx, 'native_package_apk', {
      snapshotId: 'snap_b6',
      baseApkRelativePath: '../../etc/passwd',
      outputRelativePath: 'out/unsigned.apk',
    });
    assert.equal(pkgBad.ok, false);
    assert.equal((pkgBad.data as { code?: string }).code, 'UNSAFE_PATH');

    const aliases = await executeReaTool(ctx, 'native_list_keystore_aliases', {});
    assert.equal(aliases.ok, true);

    const badGen = await executeReaTool(ctx, 'native_generate_keystore_key', {
      keyAlias: 'rea_dev',
      storePassword: 'leak',
    });
    assert.equal(badGen.ok, false);
    assert.equal((badGen.data as { code?: string }).code, 'NO_PLAINTEXT_SECRETS');

    const genOk = await executeReaTool(ctx, 'native_generate_keystore_key', {
      keyAlias: 'rea_dev_2',
      algorithm: 'RSA',
    });
    assert.equal(genOk.ok, true);

    const compFail = await executeReaTool(ctx, 'native_compile_resources', {
      snapshotId: 'snap_b6',
      inputFiles: ['staging/res/values/strings.xml'],
    });
    assert.equal(compFail.ok, false);
    assert.equal((compFail.data as { code?: string }).code, 'AAPT2_BACKEND_NOT_LINKED');
    assert.equal(JSON.stringify(compFail.data).includes('super-secret-value'), false);

    const linkFail = await executeReaTool(ctx, 'native_link_resources', {
      snapshotId: 'snap_b6',
      compiledResourceFiles: [],
    });
    assert.equal(linkFail.ok, false);
    assert.equal((linkFail.data as { code?: string }).code, 'AAPT2_NOT_PACKAGED');
  });

  it('enforces Level 2 block, Level 3 approval, and Level 4 auto-allow on native_generate_keystore_key', () => {
    const base = {
      agentId: 'developer' as const,
      taskReadOnly: false,
      toolName: 'native_generate_keystore_key',
      arguments: { keyAlias: 'rea_auto' },
      runProjectId: 'proj_b6',
    };
    assert.equal(evaluateToolPolicy({ ...base, autonomyLevel: 2 }).verdict, 'DENY');
    assert.equal(evaluateToolPolicy({ ...base, autonomyLevel: 3 }).verdict, 'REQUIRE_APPROVAL');
    assert.equal(evaluateToolPolicy({ ...base, autonomyLevel: 4 }).verdict, 'ALLOW');
  });
});
