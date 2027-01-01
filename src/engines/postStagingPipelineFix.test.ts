import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools.ts';
import { executeReaTool, type ReaToolContext } from '../features/ai/reaToolExecutor.ts';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
  type ReaApkBuilderCapacitorPlugin,
  type ReaWorkspaceCapacitorPlugin,
} from '../features/apkBuild/nativeApkBuildBridge.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';
import type { ApkProject } from '../types.ts';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeProject(): ApkProject {
  return {
    id: 'proj_post_stage',
    name: 'Sample.apk',
    packageName: 'com.example.sample',
    versionName: '1.0.0',
    versionCode: 1,
    sizeBytes: 256,
    importedAt: '2027-01-01T00:00:00.000Z',
    fileKind: 'APK',
    status: 'READY',
    files: [],
    manifestSummary: {
      packageName: 'com.example.sample',
      versionName: '1.0.0',
      versionCode: '1',
      minSdkVersion: '26',
      targetSdkVersion: '35',
      debuggable: true,
      permissions: [],
      activities: [],
      services: [],
      receivers: [],
      providers: [],
    },
    diagnostics: [],
    notes: [],
  } as unknown as ApkProject;
}

function makeToolCtx(nativeBuildBridge: NativeApkBuildBridge, apkBytes: Uint8Array): ReaToolContext {
  const project = makeProject();
  return {
    projects: [project],
    activeProject: project,
    activeProjectId: project.id,
    activeFilePath: null,
    activeFileContent: '',
    searchQuery: '',
    activities: [],
    selectProject: () => {},
    openFile: () => {},
    navigate: () => {},
    runSearch: () => {},
    recordActivity: () => {},
    nativeBuildBridge,
    loadProjectApkBytes: async () => apkBytes,
  } as unknown as ReaToolContext;
}

describe('Post-staging pure-JVM compile pipeline fixes', () => {
  it('defines explicit JSON Schema items for every array parameter on native_* tools', () => {
    const nativeTools = REA_AGENT_TOOL_DECLARATIONS.filter((t) => t.name.startsWith('native_'));
    assert.ok(nativeTools.length >= 10);
    for (const tool of nativeTools) {
      const props = (tool.parameters?.properties ?? {}) as Record<string, { type?: string; items?: unknown }>;
      for (const [paramName, schema] of Object.entries(props)) {
        if (schema?.type === 'array') {
          assert.ok(
            schema.items && typeof schema.items === 'object',
            `Expected items schema on ${tool.name}.${paramName}`,
          );
        }
      }
    }
  });

  it('returns snapshotRelativePath from native_stage_snapshot and normalizes workspace-root paths in downstream native tools', async () => {
    const apkBytes = new Uint8Array(1024).fill(42);
    const fakeSha = sha256Hex(apkBytes);
    const capturedCalls: Record<string, Record<string, unknown>> = {};

    const workspace: Partial<ReaWorkspaceCapacitorPlugin> = {
      async writeBuildSnapshotChunk(req) {
        const chunkBytes = new Uint8Array(Buffer.from(req.dataBase64, 'base64'));
        const targetRel = `projects/${req.projectId}/builds/${req.snapshotId}/staging/${req.relativePath}`;
        return {
          written: true,
          relativePath: targetRel,
          bytesWritten: chunkBytes.byteLength,
          currentOffsetBytes: chunkBytes.byteLength,
          finalized: Boolean(req.isFinal),
          sha256Hex: sha256Hex(chunkBytes),
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
    };

    const apkBuilder: Partial<ReaApkBuilderCapacitorPlugin> = {
      async disassembleDex(req) {
        capturedCalls.disassembleDex = req as unknown as Record<string, unknown>;
        return {
          disassembled: true,
          inputDexRelativePath: req.inputDexRelativePath,
          outputDirRelativePath: req.outputDirRelativePath ?? 'smali',
          smaliFileCount: 1,
          classCount: 1,
          apiLevel: 26,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async assembleSmali(req) {
        capturedCalls.assembleSmali = req as unknown as Record<string, unknown>;
        return {
          assembled: true,
          outputDexRelativePath: req.outputDexRelativePath ?? 'classes.dex',
          byteSize: 128,
          sha256Hex: fakeSha,
          dexMagicValid: true,
          smaliFileCount: 1,
          apiLevel: 26,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async packageApk(req) {
        capturedCalls.packageApk = req as unknown as Record<string, unknown>;
        return {
          packaged: true,
          outputRelativePath: req.outputRelativePath,
          byteSize: 1024,
          sha256Hex: fakeSha,
          resourcesArscStored: true,
          alignedNative16Kb: true,
          strippedSignatureEntries: 0,
          injectedDexCount: 1,
          entryCount: 5,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async zipAlignApk(req) {
        capturedCalls.zipAlignApk = req as unknown as Record<string, unknown>;
        return {
          aligned: true,
          inputRelativePath: req.inputRelativePath,
          outputRelativePath: req.outputRelativePath,
          alignNative16Kb: true,
          alignedStoredCount: 2,
          byteSize: 1024,
          sha256Hex: fakeSha,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async signApk(req) {
        capturedCalls.signApk = req as unknown as Record<string, unknown>;
        return {
          signed: true,
          verifiedIndependently: true,
          outputRelativePath: req.outputRelativePath,
          byteSize: 1024,
          sha256Hex: fakeSha,
          signerCertSha256: fakeSha,
          schemesApplied: ['v2', 'v3'],
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async verifyApk(req) {
        capturedCalls.verifyApk = req as unknown as Record<string, unknown>;
        return {
          verified: true,
          errorCount: 0,
          warningCount: 0,
          targetRelativePath: req.targetRelativePath,
          sha256Hex: fakeSha,
          signerCertSha256: fakeSha,
          schemesApplied: ['v2', 'v3'],
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
    };

    const bridge = createNativeApkBuildBridge({
      isNativeAvailable: true,
      plugins: {
        apkBuilder: apkBuilder as ReaApkBuilderCapacitorPlugin,
        workspace: workspace as ReaWorkspaceCapacitorPlugin,
      },
    });
    const ctx = makeToolCtx(bridge, apkBytes);

    const stageRes = await executeReaTool(ctx, 'native_stage_snapshot', {
      projectId: 'proj_post_stage',
      snapshotId: 'snap_1',
      includeBaseApk: true,
      files: [{ relativePath: 'smali/Main.smali', content: '.class public LMain;' }],
    });
    assert.equal(stageRes.ok, true);
    const stageData = stageRes.data as {
      baseApkRelativePath?: string;
      stagedSmaliPaths?: string[];
      stagedFiles: Array<{ relativePath: string; snapshotRelativePath: string }>;
    };
    assert.equal(stageData.baseApkRelativePath, 'staging/base.apk');
    assert.deepEqual(stageData.stagedSmaliPaths, ['staging/smali/Main.smali']);
    assert.equal(stageData.stagedFiles[0]!.snapshotRelativePath, 'staging/base.apk');
    assert.equal(stageData.stagedFiles[1]!.snapshotRelativePath, 'staging/smali/Main.smali');

    const rootPrefix = 'projects/proj_post_stage/builds/snap_1/';
    assert.equal(
      (
        await executeReaTool(ctx, 'native_disassemble_dex', {
          projectId: 'proj_post_stage',
          snapshotId: 'snap_1',
          inputDexRelativePath: `${rootPrefix}staging/classes.dex`,
          outputDirRelativePath: `${rootPrefix}staging/smali`,
        })
      ).ok,
      true,
    );
    assert.equal(capturedCalls.disassembleDex.inputDexRelativePath, 'staging/classes.dex');
    assert.equal(capturedCalls.disassembleDex.outputDirRelativePath, 'staging/smali');

    assert.equal(
      (
        await executeReaTool(ctx, 'native_assemble_smali', {
          projectId: 'proj_post_stage',
          snapshotId: 'snap_1',
          smaliDirRelativePath: `${rootPrefix}staging/smali`,
          outputDexRelativePath: `${rootPrefix}out/classes.dex`,
        })
      ).ok,
      true,
    );
    assert.equal(capturedCalls.assembleSmali.smaliDirRelativePath, 'staging/smali');
    assert.equal(capturedCalls.assembleSmali.outputDexRelativePath, 'out/classes.dex');

    assert.equal(
      (
        await executeReaTool(ctx, 'native_package_apk', {
          projectId: 'proj_post_stage',
          snapshotId: 'snap_1',
          baseApkRelativePath: `${rootPrefix}staging/base.apk`,
          outputRelativePath: `${rootPrefix}out/unsigned.apk`,
          dexEntries: [{ entryName: 'classes.dex', relativePath: `${rootPrefix}out/classes.dex` }],
        })
      ).ok,
      true,
    );
    assert.equal(capturedCalls.packageApk.baseApkRelativePath, 'staging/base.apk');
    assert.equal(capturedCalls.packageApk.outputRelativePath, 'out/unsigned.apk');
    assert.deepEqual(capturedCalls.packageApk.dexEntries, [
      { entryName: 'classes.dex', relativePath: 'out/classes.dex' },
    ]);

    assert.equal(
      (
        await executeReaTool(ctx, 'native_zipalign_apk', {
          projectId: 'proj_post_stage',
          snapshotId: 'snap_1',
          inputRelativePath: `${rootPrefix}out/unsigned.apk`,
          outputRelativePath: `${rootPrefix}out/aligned.apk`,
        })
      ).ok,
      true,
    );
    assert.equal(capturedCalls.zipAlignApk.inputRelativePath, 'out/unsigned.apk');
    assert.equal(capturedCalls.zipAlignApk.outputRelativePath, 'out/aligned.apk');

    assert.equal(
      (
        await executeReaTool(ctx, 'native_sign_apk', {
          projectId: 'proj_post_stage',
          snapshotId: 'snap_1',
          inputRelativePath: `${rootPrefix}out/aligned.apk`,
          outputRelativePath: `${rootPrefix}out/signed.apk`,
          keyAlias: 'rea_debug',
        })
      ).ok,
      true,
    );
    assert.equal(capturedCalls.signApk.inputRelativePath, 'out/aligned.apk');
    assert.equal(capturedCalls.signApk.outputRelativePath, 'out/signed.apk');

    assert.equal(
      (
        await executeReaTool(ctx, 'native_verify_apk', {
          projectId: 'proj_post_stage',
          snapshotId: 'snap_1',
          targetRelativePath: `${rootPrefix}out/signed.apk`,
        })
      ).ok,
      true,
    );
    assert.equal(capturedCalls.verifyApk.targetRelativePath, 'out/signed.apk');

    // Traversal must remain strictly blocked even with the snapshot prefix
    const badPkg = await executeReaTool(ctx, 'native_package_apk', {
      projectId: 'proj_post_stage',
      snapshotId: 'snap_1',
      baseApkRelativePath: `${rootPrefix}../secret.apk`,
      outputRelativePath: 'out/unsigned.apk',
    });
    assert.equal(badPkg.ok, false);
    assert.equal((badPkg.data as { code?: string }).code, 'UNSAFE_PATH');
  });

  it('nudges Developer AI instead of breaking early on a text-only turn after native_stage_snapshot, and surfaces failed helper errors', async () => {
    const sha = 'a'.repeat(64);
    const cert = 'b'.repeat(64);
    let compileStep = 0;

    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      serverToolExecutor: async () => ({ ok: false, summary: 'unused' }),
      agentInvoker: async ({ inputText, inputSteps }) => {
        // Complete non-compile tasks immediately
        if (!/pure-JVM rebuild pipeline/i.test(inputText)) {
          return {
            ok: true,
            model: 'mock-model',
            credentialSource: 'owner_byok',
            text: 'Inspected.',
            steps: [],
            durationMs: 5,
            allowedToolsCount: 0,
          };
        }

        compileStep += 1;
        // Round 1: check toolchain + stage snapshot
        if (compileStep === 1) {
          return {
            ok: true,
            model: 'mock-model',
            credentialSource: 'owner_byok',
            text: '',
            steps: [
              { type: 'function_call', id: 'c1', name: 'native_check_toolchain', arguments: {} },
              { type: 'function_call', id: 'c2', name: 'native_stage_snapshot', arguments: { snapshotId: 'snap_1' } },
            ],
            durationMs: 5,
            allowedToolsCount: 7,
          };
        }
        // Round 2: simulate premature text-only stop (exact failure mode from screenshot)
        if (compileStep === 2) {
          return {
            ok: true,
            model: 'mock-model',
            credentialSource: 'owner_byok',
            text: 'Snapshot staged. Ready to continue.',
            steps: [],
            durationMs: 5,
            allowedToolsCount: 7,
          };
        }
        // Round 3: verify orchestrator injected continuation prompt with missing tools
        const serialized = JSON.stringify(inputSteps ?? []);
        assert.match(serialized, /native_assemble_smali/);
        assert.match(serialized, /native_verify_apk/);
        return {
          ok: true,
          model: 'mock-model',
          credentialSource: 'owner_byok',
          text: '',
          steps: [
            { type: 'function_call', id: 'c3', name: 'native_assemble_smali', arguments: { snapshotId: 'snap_1' } },
            { type: 'function_call', id: 'c4', name: 'native_package_apk', arguments: { snapshotId: 'snap_1' } },
            { type: 'function_call', id: 'c5', name: 'native_zipalign_apk', arguments: { snapshotId: 'snap_1' } },
            { type: 'function_call', id: 'c6', name: 'native_sign_apk', arguments: { snapshotId: 'snap_1', keyAlias: 'k1' } },
            { type: 'function_call', id: 'c7', name: 'native_verify_apk', arguments: { snapshotId: 'snap_1' } },
          ],
          durationMs: 5,
          allowedToolsCount: 7,
        };
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_nudge',
      request: {
        input: 'Run an on-device pure-JVM rebuild using native_check_toolchain',
        projectId: 'proj_post_stage',
        autonomyLevel: 4,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const clientResults: Record<string, { ok: boolean; summary: string; data: unknown }> = {
      native_check_toolchain: { ok: true, summary: 'Ready', data: { toolchain: { dexAndSignReady: true } } },
      native_stage_snapshot: {
        ok: true,
        summary: 'Staged',
        data: { snapshotId: 'snap_1', baseApkRelativePath: 'staging/base.apk', stagedFiles: [{ relativePath: 'base.apk', sha256Hex: sha, totalBytes: 100 }] },
      },
      native_assemble_smali: { ok: true, summary: 'Assembled', data: { assembled: true, dexMagicValid: true, sha256Hex: sha } },
      native_package_apk: { ok: true, summary: 'Packaged', data: { packaged: true, resourcesArscStored: true, sha256Hex: sha } },
      native_zipalign_apk: { ok: true, summary: 'Aligned', data: { aligned: true, sha256Hex: sha } },
      native_sign_apk: {
        ok: true,
        summary: 'Signed',
        data: { signed: true, verifiedIndependently: true, sha256Hex: sha, signerCertSha256: cert, schemesApplied: ['v2', 'v3'] },
      },
      native_verify_apk: {
        ok: true,
        summary: 'Verified',
        data: { verified: true, errorCount: 0, sha256Hex: sha, signerCertSha256: cert, schemesApplied: ['v2', 'v3'] },
      },
    };

    orch.toolBroker.invoke = async (req) => {
      const mock = clientResults[req.toolName];
      if (!mock) return { status: 'DENIED', code: 'UNKNOWN', reason: 'unexpected tool' };
      return {
        status: 'EXECUTED',
        ok: mock.ok,
        summary: mock.summary,
        result: mock.data,
        evidenceId: null,
      };
    };

    const executed = await orch.executeRun({ ownerId: 'owner_nudge', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    const compileTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.ok(compileTask);
    assert.equal(compileTask.status, 'COMPLETED');
    assert.ok(compileStep >= 3, 'Expected orchestrator to continue after premature text-only turn');

    // Also verify failed prerequisite helper tool error surfaces in the blocked compile task summary
    const store2 = new InMemoryMultiAgentStore();
    const orch2 = new MultiAgentOrchestrator({
      store: store2,
      serverToolExecutor: async () => ({ ok: false, summary: 'unused' }),
      agentInvoker: async ({ inputText, inputSteps }) => {
        if (!/pure-JVM rebuild pipeline/i.test(inputText) || inputSteps) {
          return {
            ok: true,
            model: 'mock-model',
            credentialSource: 'owner_byok',
            text: 'Stopped waiting on keystore alias.',
            steps: [],
            durationMs: 5,
            allowedToolsCount: 0,
          };
        }
        return {
          ok: true,
          model: 'mock-model',
          credentialSource: 'owner_byok',
          text: '',
          steps: [
            { type: 'function_call', id: 'h1', name: 'native_check_toolchain', arguments: {} },
            { type: 'function_call', id: 'h2', name: 'native_stage_snapshot', arguments: { snapshotId: 'snap_2' } },
            { type: 'function_call', id: 'h3', name: 'native_list_keystore_aliases', arguments: {} },
          ],
          durationMs: 5,
          allowedToolsCount: 7,
        };
      },
    });
    orch2.toolBroker.invoke = async (req) => {
      if (req.toolName === 'native_list_keystore_aliases') {
        return {
          status: 'EXECUTED',
          ok: false,
          summary: 'KEYSTORE_UNAVAILABLE: AndroidKeyStore returned no aliases',
          result: { code: 'KEYSTORE_UNAVAILABLE', error: 'AndroidKeyStore returned no aliases' },
          evidenceId: null,
        };
      }
      const mock = clientResults[req.toolName];
      return {
        status: 'EXECUTED',
        ok: mock?.ok ?? false,
        summary: mock?.summary ?? 'missing',
        result: mock?.data ?? {},
        evidenceId: null,
      };
    };
    const created2 = await orch2.createRun({
      ownerId: 'owner_nudge_2',
      request: {
        input: 'Run an on-device pure-JVM rebuild using native_check_toolchain',
        projectId: 'proj_post_stage',
        autonomyLevel: 4,
        agentMode: 'multi',
      },
    });
    assert.equal(created2.ok, true);
    if (!created2.ok) return;
    const exec2 = await orch2.executeRun({ ownerId: 'owner_nudge_2', runId: created2.run.id });
    assert.equal(exec2.ok, true);
    if (!exec2.ok) return;
    const failedTask = exec2.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.ok(failedTask);
    assert.equal(failedTask.status, 'FAILED');
    assert.match(failedTask.lastError ?? '', /native_list_keystore_aliases/);
    assert.match(failedTask.lastError ?? '', /AndroidKeyStore returned no aliases/);
  });
});
