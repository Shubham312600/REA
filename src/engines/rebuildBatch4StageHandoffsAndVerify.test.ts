import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import {
  inspectApkBytes,
  verifyApkMatchesExpectedEvidence,
} from '../../server/rebuild/apkByteInspector.ts';
import { createHostStageExecutor } from '../../server/rebuild/stageExecutor.ts';
import type { HostToolchainProbe } from '../../server/rebuild/toolchainRunner.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeFakeApk(files: Record<string, Uint8Array>): Buffer {
  return Buffer.from(zipSync(files));
}

function makeAvailableProbe(): HostToolchainProbe {
  const mk = (name: string) => ({ name, binary: `/usr/bin/${name}`, available: true, version: '1.0' });
  return {
    checkedAtIso: new Date().toISOString(),
    deployed: true,
    tools: [
      mk('java'),
      mk('apktool'),
      mk('aapt2'),
      mk('baksmali'),
      mk('smali'),
      mk('zipalign'),
      mk('apksigner'),
    ],
  };
}

describe('Rebuild Batch 4 — Authoritative Stage Handoffs, Unsigned Mode & Byte-Level Verification', () => {
  it('inspects real APK ZIP bytes and verifies modified DEX, manifest, resources, and native ABIs', () => {
    const dexBytes = strToU8('dex\n035\0modified-smali-bytecode');
    const manifestBytes = strToU8('<manifest package="com.example.patched"/>');
    const arscBytes = strToU8('arsc-modified-resources');
    const soBytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]);
    const apk = makeFakeApk({
      'AndroidManifest.xml': manifestBytes,
      'resources.arsc': arscBytes,
      'classes.dex': dexBytes,
      'lib/arm64-v8a/libnative.so': soBytes,
      'META-INF/CERT.SF': strToU8('sig'),
    });

    const report = inspectApkBytes(apk);
    assert.equal(report.validZip, true);
    assert.equal(report.hasAndroidManifest, true);
    assert.equal(report.hasResourcesArsc, true);
    assert.equal(report.androidManifestSha256, sha256(manifestBytes));
    assert.equal(report.resourcesArscSha256, sha256(arscBytes));
    assert.equal(report.dexFiles.length, 1);
    assert.equal(report.dexFiles[0]?.name, 'classes.dex');
    assert.equal(report.dexFiles[0]?.sha256Hex, sha256(dexBytes));
    assert.deepEqual(report.nativeAbis, ['arm64-v8a']);
    assert.deepEqual(report.signatureFilesPresent, ['META-INF/CERT.SF']);

    // Passing expected digests succeeds
    const pass = verifyApkMatchesExpectedEvidence(report, {
      expectedAndroidManifestSha256: sha256(manifestBytes),
      expectedResourcesArscSha256: sha256(arscBytes),
      expectedDexSha256ByName: { 'classes.dex': sha256(dexBytes) },
    });
    assert.equal(pass.ok, true);

    // Mismatched DEX digest fails closed
    const badDex = verifyApkMatchesExpectedEvidence(report, {
      expectedDexSha256ByName: { 'classes.dex': '0'.repeat(64) },
    });
    assert.equal(badDex.ok, false);
    if (!badDex.ok) assert.equal(badDex.code, 'DEX_DIGEST_MISMATCH');

    // Mismatched manifest digest fails closed
    const badManifest = verifyApkMatchesExpectedEvidence(report, {
      expectedAndroidManifestSha256: '1'.repeat(64),
    });
    assert.equal(badManifest.ok, false);
    if (!badManifest.ok) assert.equal(badManifest.code, 'MANIFEST_DIGEST_MISMATCH');

    // Missing manifest fails closed
    const noManifestApk = makeFakeApk({ 'classes.dex': dexBytes });
    const noManifestCheck = verifyApkMatchesExpectedEvidence(inspectApkBytes(noManifestApk), {});
    assert.equal(noManifestCheck.ok, false);
    if (!noManifestCheck.ok) assert.equal(noManifestCheck.code, 'MISSING_ANDROID_MANIFEST');

    // Corrupted archive fails closed
    const corrupt = inspectApkBytes(Buffer.from('not-a-zip-file-at-all-0000000000'));
    assert.equal(corrupt.validZip, false);
    const corruptCheck = verifyApkMatchesExpectedEvidence(corrupt, {});
    assert.equal(corruptCheck.ok, false);
    if (!corruptCheck.ok) assert.equal(corruptCheck.code, 'CORRUPT_APK_ARCHIVE');
  });

  it('never fabricates consumedCompiledResources on PACKAGE_APK and rejects unconfigured signing without explicit opt-in', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-batch4-stage-'));
    try {
      const execCalls: Array<{ bin: string; args: string[] }> = [];
      const executor = createHostStageExecutor({
        workspaceRoot: tmpDir,
        probeToolchain: () => makeAvailableProbe(),
        execTool: async (bin, args) => {
          execCalls.push({ bin, args });
          return { stdout: 'ok', stderr: '' };
        },
      });

      const pkgRes = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-b4',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging',
          outputApkRelativePath: 'unsigned.apk',
          compiledResourcesRelativePath: 'compiled-res.zip',
        },
      });
      assert.equal(pkgRes.ok, true);
      if (pkgRes.ok) {
        assert.equal(pkgRes.data.output?.consumedCompiledResources, false);
        assert.equal(pkgRes.data.output?.resourceRebuildMode, 'apktool_direct_res');
        assert.ok(pkgRes.data.output?.consumedArtifactsManifest);
      }

      // Default SIGN_APK with unconfigured profile MUST fail closed (no silent unsigned fallback)
      const signDenied = await executor({
        stage: 'SIGN_APK',
        projectId: 'proj-b4',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          inputApkRelativePath: 'aligned.apk',
          outputApkRelativePath: 'signed.apk',
          signingProfileId: 'missing-profile',
        },
      });
      assert.equal(signDenied.ok, false);
      if (!signDenied.ok) assert.equal(signDenied.code, 'SIGNING_PROFILE_NOT_CONFIGURED');

      // Explicit unsigned export succeeds honestly
      const unsignedOk = await executor({
        stage: 'SIGN_APK',
        projectId: 'proj-b4',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          inputApkRelativePath: 'aligned.apk',
          outputApkRelativePath: 'unsigned-out.apk',
          signingProfileId: 'unsigned',
          allowUnsignedOutput: true,
        },
      });
      assert.equal(unsignedOk.ok, true);
      if (unsignedOk.ok) {
        assert.equal(unsignedOk.data.output?.signed, false);
        assert.equal(unsignedOk.data.output?.unsignedExportExplicit, true);
        assert.equal(unsignedOk.data.output?.signatureVerifiedIndependently, false);
        assert.equal(unsignedOk.data.output?.signerCertSha256, null);
      }

      // VERIFY_OUTPUT with explicit allowUnsignedOutput skips apksigner honestly
      const verifyUnsigned = await executor({
        stage: 'VERIFY_OUTPUT',
        projectId: 'proj-b4',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          targetApkRelativePath: 'unsigned-out.apk',
          allowUnsignedOutput: true,
          checkAlignment: false,
        },
      });
      assert.equal(verifyUnsigned.ok, true);
      if (verifyUnsigned.ok) {
        assert.equal(verifyUnsigned.data.output?.signed, false);
        assert.equal(verifyUnsigned.data.output?.unsignedExportExplicit, true);
        assert.equal(verifyUnsigned.data.output?.signatureVerifiedIndependently, false);
      }
      assert.equal(
        execCalls.some((c) => c.bin.includes('apksigner')),
        false,
        'apksigner must not run when allowUnsignedOutput=true',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
