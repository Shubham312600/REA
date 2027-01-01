import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { executeReaTool, type ReaToolContext } from '../features/ai/reaToolExecutor.ts';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
  type ReaApkBuilderCapacitorPlugin,
  type ReaWorkspaceCapacitorPlugin,
} from '../features/apkBuild/nativeApkBuildBridge.ts';
import type { ApkProject } from '../types.ts';

function makeCtx(nativeBuildBridge: NativeApkBuildBridge): ReaToolContext {
  const project = {
    id: 'proj_dex_diag',
    name: 'Sample.apk',
    packageName: 'com.example.sample',
    versionName: '1.0.0',
    versionCode: 1,
    sizeBytes: 256,
    importedAt: '2027-01-01T00:00:00.000Z',
    fileKind: 'APK',
    status: 'READY',
    files: [],
    diagnostics: [],
    notes: [],
  } as unknown as ApkProject;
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
    loadProjectApkBytes: async () => new Uint8Array(0),
  } as unknown as ReaToolContext;
}

describe('DEX extraction & Smali failure diagnostics fix', () => {
  it('imports ZipFile and adds safe DEX extraction and detailed failure messages in ReaApkBuilderPlugin.kt', () => {
    const kt = fs.readFileSync(path.resolve('native/android/plugins/ReaApkBuilderPlugin.kt'), 'utf8');
    assert.match(kt, /^import java\.util\.zip\.ZipFile$/m);
    assert.match(kt, /val isSafeDexEntry = Regex\("\^classes\[0-9\]\*\\\\\.dex\$"\)\.matches\(dexEntryName\)/);
    assert.match(kt, /contains zero \.smali files/);
    assert.match(kt, /smaliCount=\$discoveredSmaliCount/);
    assert.match(kt, /dexMagicValid=\$magicOk/);
    assert.match(kt, /does not exist in snapshot/);
    assert.match(kt, /does not have a valid DEX header/);
    assert.match(kt, /Received APK path/);
  });

  it('rejects .apk paths in native_disassemble_dex and preserves redacted native error messages in summaries', async () => {
    const apkBuilder: Partial<ReaApkBuilderCapacitorPlugin> = {
      async disassembleDex() {
        const err = new Error('DEX file "staging/classes9.dex" does not exist in snapshot') as Error & { code: string };
        err.code = 'INVALID_DEX';
        throw err;
      },
      async assembleSmali() {
        const err = new Error(
          'Smali assembly failed (ok=false, smaliCount=1, apiLevel=26, tmpExists=false, tmpBytes=0, dexMagicValid=false).',
        ) as Error & { code: string };
        err.code = 'SMALI_ASSEMBLY_FAILED';
        throw err;
      },
    };
    const bridge = createNativeApkBuildBridge({
      isNativeAvailable: true,
      plugins: {
        apkBuilder: apkBuilder as ReaApkBuilderCapacitorPlugin,
        workspace: {} as ReaWorkspaceCapacitorPlugin,
      },
    });
    const ctx = makeCtx(bridge);

    const apkInput = await executeReaTool(ctx, 'native_disassemble_dex', {
      projectId: 'proj_dex_diag',
      snapshotId: 'snap_1',
      inputDexRelativePath: 'staging/base.apk',
    });
    assert.equal(apkInput.ok, false);
    assert.match(apkInput.summary, /INVALID_DEX/);
    assert.match(apkInput.summary, /staging\/classes\.dex/);

    const dexMissing = await executeReaTool(ctx, 'native_disassemble_dex', {
      projectId: 'proj_dex_diag',
      snapshotId: 'snap_1',
      inputDexRelativePath: 'staging/classes9.dex',
    });
    assert.equal(dexMissing.ok, false);
    assert.match(dexMissing.summary, /does not exist in snapshot/);

    const smaliFail = await executeReaTool(ctx, 'native_assemble_smali', {
      projectId: 'proj_dex_diag',
      snapshotId: 'snap_1',
      smaliDirRelativePath: 'staging/smali',
    });
    assert.equal(smaliFail.ok, false);
    assert.match(smaliFail.summary, /SMALI_ASSEMBLY_FAILED/);
    assert.match(smaliFail.summary, /smaliCount=1/);
    assert.match(smaliFail.summary, /dexMagicValid=false/);
  });
});
