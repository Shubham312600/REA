import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEX_ENDIAN_CONSTANT,
  DEX_HEADER_MIN_BYTES,
  repairDexHeaderChecksums,
  verifyDexBinary,
  verifyDexSet,
} from '../features/apkBuild/dexVerifier';
import {
  prevalidateSmaliSources,
  runSmaliAssembly,
  type SmaliCompilerBackend,
} from '../features/apkBuild/smaliAssemblerAdapter';
import { createHostStageExecutor } from '../../server/rebuild/stageExecutor';
import type { HostToolchainProbe } from '../../server/rebuild/toolchainRunner';

async function buildSyntheticDex(version = '035', classDefsSize = 1): Promise<Uint8Array> {
  // 112-byte header + 32-byte class_def slot + 16-byte data section
  const total = DEX_HEADER_MIN_BYTES + classDefsSize * 32 + 16;
  const buf = new Uint8Array(total);
  buf[0] = 0x64; // d
  buf[1] = 0x65; // e
  buf[2] = 0x78; // x
  buf[3] = 0x0a; // \n
  buf[4] = version.charCodeAt(0);
  buf[5] = version.charCodeAt(1);
  buf[6] = version.charCodeAt(2);
  buf[7] = 0x00;

  const view = new DataView(buf.buffer);
  view.setUint32(32, total, true); // file_size
  view.setUint32(36, DEX_HEADER_MIN_BYTES, true); // header_size
  view.setUint32(40, DEX_ENDIAN_CONSTANT, true); // endian_tag
  view.setUint32(96, classDefsSize, true); // class_defs_size
  view.setUint32(100, classDefsSize > 0 ? DEX_HEADER_MIN_BYTES : 0, true); // class_defs_off
  view.setUint32(104, 16, true); // data_size
  view.setUint32(108, DEX_HEADER_MIN_BYTES + classDefsSize * 32, true); // data_off

  return repairDexHeaderChecksums(buf);
}

const VALID_SMALI = `.class public Lcom/example/Demo;
.super Ljava/lang/Object;

.method public constructor <init>()V
    .locals 1
    invoke-direct {p0}, Ljava/lang/Object;-><init>()V
    return-void
.end method
`;

function makeMockProbe(deployed: boolean): HostToolchainProbe {
  const names = ['java', 'aapt2', 'apktool', 'baksmali', 'smali', 'zipalign', 'apksigner'] as const;
  return {
    toolchain: {
      profileId: deployed ? 'linux-android-build-tools' : 'unconfigured',
      aapt2Version: deployed ? '2.19' : null,
      baksmaliVersion: deployed ? '3.0.7' : null,
      zipalignVersion: deployed ? '35.0.0' : null,
      apksignerVersion: deployed ? '0.9' : null,
      jdkVersion: deployed ? '17.0.12' : null,
      deployed,
    },
    tools: names.map((name) => ({
      name,
      binary: `/opt/android/${name}`,
      available: deployed,
      version: deployed ? '1.0' : null,
    })),
    availableToolNames: deployed ? [...names] : [],
    deployed,
  };
}

describe('APK Build Batch 4: Binary DEX Verifier', () => {
  it('accepts valid synthetic DEX files across supported versions (035, 039, 041)', async () => {
    for (const ver of ['035', '039', '041']) {
      const dex = await buildSyntheticDex(ver, 2);
      const res = await verifyDexBinary(dex, 'classes.dex');
      assert.equal(res.ok, true, `Expected DEX ${ver} to pass: ${JSON.stringify(res.issues)}`);
      assert.equal(res.header?.version, ver);
      assert.equal(res.header?.classDefsSize, 2);
      assert.equal(res.header?.adler32Computed, res.header?.adler32Stored);
      assert.equal(res.header?.sha1ComputedHex, res.header?.sha1StoredHex);
    }
  });

  it('catches magic, truncation, endian, file size, Adler-32, SHA-1, and section-bounds defects', async () => {
    const tooSmall = await verifyDexBinary(new Uint8Array(16), 'classes.dex');
    assert.equal(tooSmall.ok, false);
    assert.equal(tooSmall.issues[0].code, 'DEX_TOO_SMALL');

    const badMagic = await buildSyntheticDex('035', 1);
    badMagic[0] = 0x58;
    const magicRes = await verifyDexBinary(badMagic);
    assert.equal(magicRes.ok, false);
    assert.equal(magicRes.issues[0].code, 'DEX_INVALID_MAGIC');

    // Flip a byte in the data section -> breaks BOTH Adler-32 and SHA-1
    const flipped = await buildSyntheticDex('035', 1);
    flipped[flipped.byteLength - 1] ^= 0xff;
    const flippedRes = await verifyDexBinary(flipped);
    assert.equal(flippedRes.ok, false);
    const codes = new Set(flippedRes.issues.map((i) => i.code));
    assert.ok(codes.has('DEX_ADLER32_MISMATCH'));
    assert.ok(codes.has('DEX_SHA1_MISMATCH'));

    // Repairing checksums restores validity
    const repaired = await repairDexHeaderChecksums(flipped);
    assert.equal((await verifyDexBinary(repaired)).ok, true);

    // Wrong endian tag and out-of-bounds class_defs
    const badBounds = await buildSyntheticDex('035', 1);
    const v = new DataView(badBounds.buffer);
    v.setUint32(40, 0x78563412, true);
    v.setUint32(96, 50, true); // far exceeds buffer
    const repairedBadBounds = await repairDexHeaderChecksums(badBounds);
    const boundsRes = await verifyDexBinary(repairedBadBounds);
    assert.equal(boundsRes.ok, false);
    const bCodes = new Set(boundsRes.issues.map((i) => i.code));
    assert.ok(bCodes.has('DEX_INVALID_ENDIAN_TAG'));
    assert.ok(bCodes.has('DEX_SECTION_OUT_OF_BOUNDS'));
  });

  it('verifies multi-DEX sets and detects numbering gaps and duplicate names', async () => {
    const dex1 = await buildSyntheticDex('035', 1);
    const dex2 = await buildSyntheticDex('035', 2);

    const okSet = await verifyDexSet([
      { entryName: 'classes.dex', bytes: dex1 },
      { entryName: 'classes2.dex', bytes: dex2 },
    ]);
    assert.equal(okSet.ok, true);
    assert.equal(okSet.totalDexFiles, 2);
    assert.equal(okSet.totalClasses, 3);

    const gapSet = await verifyDexSet([
      { entryName: 'classes.dex', bytes: dex1 },
      { entryName: 'classes3.dex', bytes: dex2 },
    ]);
    assert.equal(gapSet.ok, false);
    assert.ok(gapSet.setIssues.some((i) => i.code === 'DEX_NUMBERING_GAP'));

    const dupSet = await verifyDexSet([
      { entryName: 'classes.dex', bytes: dex1 },
      { entryName: 'classes.dex', bytes: dex2 },
    ]);
    assert.equal(dupSet.ok, false);
    assert.ok(dupSet.setIssues.some((i) => i.code === 'DEX_DUPLICATE_NAME'));
  });
});

describe('APK Build Batch 4: Smali Assembler Adapter', () => {
  it('fails closed when unconfigured and rejects non-smali or invalid smali pre-assembly', async () => {
    const preBadExt = prevalidateSmaliSources([{ relativePath: 'notes.txt', content: 'hi' }]);
    assert.equal(preBadExt.ok, false);

    const preBadSmali = prevalidateSmaliSources([
      { relativePath: 'smali/Broken.smali', content: '.method public broken()V\n  return-void\n' },
    ]);
    assert.equal(preBadSmali.ok, false);

    const unavailable = await runSmaliAssembly({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      sources: [{ relativePath: 'smali/com/example/Demo.smali', content: VALID_SMALI }],
    });
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.code, 'SMALI_ASSEMBLER_UNAVAILABLE');
  });

  it('independently verifies emitted DEX binaries from an attached backend', async () => {
    const corruptBackend: SmaliCompilerBackend = {
      backendId: 'buggy_test_backend',
      executionTarget: 'NATIVE_ANDROID_JVM',
      isAvailable: () => true,
      async assemble() {
        return {
          ok: true,
          dexFiles: [{ entryName: 'classes.dex', bytes: new Uint8Array([1, 2, 3, 4]) }],
        };
      },
    };
    const rejected = await runSmaliAssembly({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      sources: [{ relativePath: 'smali/com/example/Demo.smali', content: VALID_SMALI }],
      backend: corruptBackend,
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'DEX_VERIFICATION_FAILED');

    const validDex = await buildSyntheticDex('035', 1);
    const validBackend: SmaliCompilerBackend = {
      backendId: 'verified_test_backend',
      executionTarget: 'NATIVE_ANDROID_JVM',
      isAvailable: () => true,
      async assemble() {
        return { ok: true, dexFiles: [{ entryName: 'classes.dex', bytes: validDex }], compilerVersion: '3.0.7' };
      },
    };
    const okRes = await runSmaliAssembly({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      sources: [{ relativePath: 'smali/com/example/Demo.smali', content: VALID_SMALI }],
      backend: validBackend,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.verification.ok, true);
      assert.equal(okRes.compilerVersion, '3.0.7');
    }
  });
});

describe('APK Build Batch 4: Host Stage Executor', () => {
  it('fails closed when toolchain is missing, blocks traversal, and runs allowlisted execFile args only', async () => {
    const tempWorkspace = mkdtempSync(path.join(os.tmpdir(), 'rea-batch4-stage-'));
    try {
      const unconfiguredExec = createHostStageExecutor({
        workspaceRoot: tempWorkspace,
        probeToolchain: async () => makeMockProbe(false),
      });
      const unconfRes = await unconfiguredExec({
        stage: 'ZIPALIGN',
        projectId: 'proj_1',
        sourceApkSha256: 'a'.repeat(64),
        payload: { inputApkRelativePath: 'a.apk', outputApkRelativePath: 'b.apk' },
      });
      assert.equal(unconfRes.ok, false);
      if (!unconfRes.ok) assert.equal(unconfRes.code, 'TOOLCHAIN_NOT_DEPLOYED');

      const calls: Array<{ binary: string; args: string[] }> = [];
      const configuredExec = createHostStageExecutor({
        workspaceRoot: tempWorkspace,
        probeToolchain: async () => makeMockProbe(true),
        execTool: async (binary, args) => {
          calls.push({ binary, args });
          return { stdout: 'token=supersecret123 ok', stderr: '' };
        },
      });

      const badStage = await configuredExec({
        stage: 'DROP_TABLE',
        projectId: 'proj_1',
        sourceApkSha256: 'a'.repeat(64),
        payload: {},
      });
      assert.equal(badStage.ok, false);

      const traversal = await configuredExec({
        stage: 'ZIPALIGN',
        projectId: 'proj_1',
        sourceApkSha256: 'a'.repeat(64),
        payload: { inputApkRelativePath: '../etc/passwd', outputApkRelativePath: 'out.apk' },
      });
      assert.equal(traversal.ok, false);
      if (!traversal.ok) assert.equal(traversal.code, 'INVALID_STAGE_PATH');

      const okZipalign = await configuredExec({
        stage: 'ZIPALIGN',
        projectId: 'proj_1',
        sourceApkSha256: 'a'.repeat(64),
        payload: { inputApkRelativePath: 'builds/s1/raw.apk', outputApkRelativePath: 'builds/s1/aligned.apk' },
      });
      assert.equal(okZipalign.ok, true);
      if (okZipalign.ok) {
        assert.equal(okZipalign.data.detail.includes('supersecret123'), false);
        assert.ok(okZipalign.data.detail.includes('[REDACTED]'));
      }
      assert.equal(calls.length, 2);
      assert.equal(calls[0].binary, '/opt/android/zipalign');
      assert.deepEqual(calls[0].args.slice(0, 4), ['-f', '-P', '16', '4']);
      assert.equal(calls[1].binary, '/opt/android/zipalign');
      assert.equal(calls[1].args[0], '-c');

      // Static check: no shell: true or execSync in executable code of stageExecutor.ts
      const executorSrc = readFileSync('server/rebuild/stageExecutor.ts', 'utf8');
      const codeOnly = executorSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      assert.equal(/shell:\s*true|\bexecSync\b|\bspawnSync\b/.test(codeOnly), false);
    } finally {
      rmSync(tempWorkspace, { recursive: true, force: true });
    }
  });
});
