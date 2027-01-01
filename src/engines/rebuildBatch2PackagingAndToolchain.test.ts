import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { inspectApkBytes } from '../../server/rebuild/apkByteInspector.ts';
import {
  extractRawZipEntryData,
  inspectApkZipCompression,
  parseZipEntriesRaw,
  updateApkArchive,
  ZIP_METHOD_DEFLATE,
  ZIP_METHOD_STORED,
} from '../../server/rebuild/apkZipUpdater.ts';
import { createHostArtifactStore } from '../../server/rebuild/artifactStore.ts';
import { createRebuildJobQueue } from '../../server/rebuild/jobQueue.ts';
import { createRebuildJobRunner } from '../../server/rebuild/jobRunner.ts';
import { createHostStageExecutor } from '../../server/rebuild/stageExecutor.ts';
import { TOOLCHAIN_COMPATIBILITY_MATRIX } from '../../server/rebuild/toolchainRunner.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeValidDex(tag: string): Buffer {
  const buf = Buffer.alloc(160, 0);
  buf.write('dex\n035\0', 0, 'ascii');
  buf.write(tag, 112, 'ascii');
  return buf;
}

function makeZipWithMixedMethods(files: Record<string, { data: Uint8Array; level: 0 | 6 }>): Buffer {
  const input: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  for (const [k, v] of Object.entries(files)) {
    input[k] = [v.data, { level: v.level }];
  }
  return Buffer.from(zipSync(input));
}

describe('Batch 2 — Method-Preserving Multidex APK Packager, Compiled Resource Overlay & Toolchain Alignment', () => {
  it('preserves STORED compression on resources.arsc and .so libs while injecting multidex and stripping stale signatures', () => {
    const manifestOrig = strToU8('<manifest package="com.example.b2"/>');
    const arscOrig = strToU8('ARSC_TABLE_BYTES_UNCOMPRESSED');
    const soOrig = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0, 0, 0]);
    const mediaOrig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const dex1Orig = makeValidDex('orig-dex-1');
    const dex2Orig = makeValidDex('orig-dex-2');

    const sourceApk = makeZipWithMixedMethods({
      'AndroidManifest.xml': { data: manifestOrig, level: 6 },
      'resources.arsc': { data: arscOrig, level: 0 },
      'lib/arm64-v8a/libtest.so': { data: soOrig, level: 0 },
      'res/raw/image.png': { data: mediaOrig, level: 0 },
      'classes.dex': { data: dex1Orig, level: 6 },
      'classes2.dex': { data: dex2Orig, level: 0 },
      'META-INF/CERT.RSA': { data: strToU8('stale-sig'), level: 6 },
      'META-INF/MANIFEST.MF': { data: strToU8('stale-mf'), level: 6 },
    });

    const dex1New = makeValidDex('patched-dex-1');
    const dex2New = makeValidDex('patched-dex-2');
    const dex3New = makeValidDex('added-dex-3');

    const updated = updateApkArchive(
      sourceApk,
      [
        { entryName: 'classes.dex', data: dex1New },
        { entryName: 'classes2.dex', data: dex2New },
        { entryName: 'classes3.dex', data: dex3New },
      ],
      { stripStaleSignatures: true },
    );
    assert.equal(updated.ok, true);
    if (!updated.ok) return;

    assert.deepEqual(updated.strippedSignatureEntries.sort(), ['META-INF/CERT.RSA', 'META-INF/MANIFEST.MF']);
    assert.deepEqual(updated.replacedEntries.sort(), ['classes.dex', 'classes2.dex']);
    assert.deepEqual(updated.addedEntries, ['classes3.dex']);

    // Verify raw central-directory compression methods directly
    assert.equal(updated.summary.methodsByName['resources.arsc'], ZIP_METHOD_STORED);
    assert.equal(updated.summary.methodsByName['lib/arm64-v8a/libtest.so'], ZIP_METHOD_STORED);
    assert.equal(updated.summary.methodsByName['res/raw/image.png'], ZIP_METHOD_STORED);
    assert.equal(updated.summary.methodsByName['AndroidManifest.xml'], ZIP_METHOD_DEFLATE);
    assert.equal(updated.summary.methodsByName['classes.dex'], ZIP_METHOD_DEFLATE);
    assert.equal(updated.summary.methodsByName['classes2.dex'], ZIP_METHOD_STORED);
    // New classes3.dex inherits compression method from classes.dex (DEFLATE)
    assert.equal(updated.summary.methodsByName['classes3.dex'], ZIP_METHOD_DEFLATE);
    assert.equal(updated.summary.resourcesArscStored, true);
    assert.equal(updated.summary.nativeLibsAllStored, true);
    assert.deepEqual(updated.summary.dexEntryNames, ['classes.dex', 'classes2.dex', 'classes3.dex']);

    // Verify byte-for-byte payload integrity via independent fflate inspection
    const inspected = inspectApkBytes(updated.bytes);
    assert.equal(inspected.validZip, true);
    assert.equal(inspected.androidManifestSha256, sha256(manifestOrig));
    assert.equal(inspected.resourcesArscSha256, sha256(arscOrig));
    assert.deepEqual(inspected.signatureFilesPresent, []);
    const dexByName = new Map(inspected.dexFiles.map((d) => [d.name, d.sha256Hex]));
    assert.equal(dexByName.get('classes.dex'), sha256(dex1New));
    assert.equal(dexByName.get('classes2.dex'), sha256(dex2New));
    assert.equal(dexByName.get('classes3.dex'), sha256(dex3New));
  });

  it('repairs mistakenly compressed resources.arsc / .so entries back to STORED and rejects traversal names', () => {
    const brokenApk = makeZipWithMixedMethods({
      'resources.arsc': { data: strToU8('should-be-stored'), level: 6 },
      'lib/arm64-v8a/liba.so': { data: new Uint8Array([0x7f, 0x45, 0x4c, 0x46]), level: 6 },
      'classes.dex': { data: makeValidDex('base'), level: 6 },
    });

    const badName = updateApkArchive(brokenApk, [{ entryName: '../evil.dex', data: makeValidDex('evil') }]);
    assert.equal(badName.ok, false);
    if (!badName.ok) assert.equal(badName.code, 'UNSAFE_ZIP_ENTRY_NAME');

    const repaired = updateApkArchive(brokenApk, []);
    assert.equal(repaired.ok, true);
    if (!repaired.ok) return;
    assert.equal(repaired.summary.resourcesArscStored, true);
    assert.equal(repaired.summary.nativeLibsAllStored, true);
  });

  it('genuinely links REBUILD_RESOURCES via aapt2 link overlay and injects multidex DEX files in PACKAGE_APK', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-b2-pkg-'));
    const origPath = process.env.PATH;
    try {
      // Create tiny executable shims for apktool and aapt2 (no shell injection, fixed behavior).
      const binDir = path.join(tmp, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const stagingDir = path.join(tmp, 'staging');
      fs.mkdirSync(path.join(stagingDir, 'res'), { recursive: true });
      fs.writeFileSync(path.join(stagingDir, 'AndroidManifest.xml'), '<manifest package="com.example.b2"/>');

      const compiledFlata = path.join(tmp, 'compiled-resources.flata');
      fs.writeFileSync(compiledFlata, Buffer.from('AAPT2_COMPILED_FLATA'));
      const compiledSha = sha256(fs.readFileSync(compiledFlata));

      const androidJar = path.join(tmp, 'android.jar');
      fs.writeFileSync(androidJar, Buffer.from('ANDROID_JAR_STUB'));

      const baseApkTemplate = makeZipWithMixedMethods({
        'AndroidManifest.xml': { data: strToU8('OLD_MANIFEST'), level: 6 },
        'resources.arsc': { data: strToU8('OLD_ARSC'), level: 0 },
        'lib/arm64-v8a/libnative.so': { data: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), level: 0 },
        'classes.dex': { data: makeValidDex('old-dex-1'), level: 6 },
        'META-INF/OLD.RSA': { data: strToU8('old-sig'), level: 6 },
      });
      const baseApkPath = path.join(tmp, 'base-template.apk');
      fs.writeFileSync(baseApkPath, baseApkTemplate);

      const linkedManifestBytes = strToU8('LINKED_BINARY_MANIFEST');
      const linkedArscBytes = strToU8('LINKED_COMPILED_ARSC');
      const linkedResEntryBytes = strToU8('LINKED_LAYOUT_XML');
      const linkedResTemplate = makeZipWithMixedMethods({
        'AndroidManifest.xml': { data: linkedManifestBytes, level: 6 },
        'resources.arsc': { data: linkedArscBytes, level: 0 },
        'res/layout/main.xml': { data: linkedResEntryBytes, level: 6 },
      });
      const linkedTemplatePath = path.join(tmp, 'linked-template.apk');
      fs.writeFileSync(linkedTemplatePath, linkedResTemplate);

      const dex1 = makeValidDex('new-dex-1');
      const dex2 = makeValidDex('new-dex-2');
      fs.writeFileSync(path.join(tmp, 'classes.dex'), dex1);
      fs.writeFileSync(path.join(tmp, 'classes2.dex'), dex2);

      const apktoolShim = path.join(binDir, 'apktool');
      fs.writeFileSync(
        apktoolShim,
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.10.0'); process.exit(0); }
const oIdx = args.indexOf('-o');
if (oIdx >= 0 && args[oIdx + 1]) fs.copyFileSync(${JSON.stringify(baseApkPath)}, args[oIdx + 1]);
`,
        { mode: 0o755 },
      );

      const aapt2Shim = path.join(binDir, 'aapt2');
      fs.writeFileSync(
        aapt2Shim,
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'version') { console.log('Android Asset Packaging Tool (aapt) 2.19'); process.exit(0); }
if (args[0] === 'link') {
  const oIdx = args.indexOf('-o');
  if (oIdx >= 0 && args[oIdx + 1]) fs.copyFileSync(${JSON.stringify(linkedTemplatePath)}, args[oIdx + 1]);
  process.exit(0);
}
`,
        { mode: 0o755 },
      );

      const noopTool = (name: string, versionOut: string) => {
        const p = path.join(binDir, name);
        fs.writeFileSync(
          p,
          `#!/usr/bin/env node\nconsole.log(${JSON.stringify(versionOut)});\n`,
          { mode: 0o755 },
        );
      };
      noopTool('java', 'openjdk version "21.0.5"');
      noopTool('zipalign', 'Zip alignment utility');
      noopTool('apksigner', '0.9');

      const executor = createHostStageExecutor({
        workspaceRoot: tmp,
        env: {
          ...process.env,
          REA_JAVA_BIN: path.join(binDir, 'java'),
          REA_APKTOOL_BIN: apktoolShim,
          REA_AAPT2_BIN: aapt2Shim,
          REA_ZIPALIGN_BIN: path.join(binDir, 'zipalign'),
          REA_APKSIGNER_BIN: path.join(binDir, 'apksigner'),
          REA_ANDROID_JAR_PATH: androidJar,
        },
      });

      const res = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-b2',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging',
          outputApkRelativePath: 'out/unsigned.apk',
          compiledResourcesRelativePath: 'compiled-resources.flata',
          expectedCompiledResourcesSha256: compiledSha,
          assembledDexEntries: [
            { entryName: 'classes.dex', relativePath: 'classes.dex', expectedSha256: sha256(dex1) },
            { entryName: 'classes2.dex', relativePath: 'classes2.dex', expectedSha256: sha256(dex2) },
          ],
        },
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;

      assert.equal(res.data.output?.consumedCompiledResources, true);
      assert.equal(res.data.output?.resourceRebuildMode, 'aapt2_link_overlay');
      assert.equal(res.data.output?.compiledResourcesVerifiedNotInjected, false);
      assert.equal(res.data.output?.consumedAssembledDex, true);
      assert.deepEqual(res.data.output?.injectedDexEntries, ['classes.dex', 'classes2.dex']);

      const outBytes = fs.readFileSync(path.join(tmp, 'out/unsigned.apk'));
      const zipInfo = inspectApkZipCompression(outBytes);
      assert.equal(zipInfo.ok, true);
      if (!zipInfo.ok) return;
      assert.equal(zipInfo.summary.resourcesArscStored, true);
      assert.equal(zipInfo.summary.nativeLibsAllStored, true);
      assert.equal(zipInfo.summary.methodsByName['AndroidManifest.xml'], ZIP_METHOD_DEFLATE);
      assert.deepEqual(zipInfo.summary.dexEntryNames, ['classes.dex', 'classes2.dex']);

      const inspected = inspectApkBytes(outBytes);
      assert.equal(inspected.androidManifestSha256, sha256(linkedManifestBytes));
      assert.equal(inspected.resourcesArscSha256, sha256(linkedArscBytes));
      assert.deepEqual(inspected.signatureFilesPresent, []);
      const dexMap = new Map(inspected.dexFiles.map((d) => [d.name, d.sha256Hex]));
      assert.equal(dexMap.get('classes.dex'), sha256(dex1));
      assert.equal(dexMap.get('classes2.dex'), sha256(dex2));

      // Verify compiled res/layout/main.xml entry actually came from aapt2 link
      const parsedOut = parseZipEntriesRaw(outBytes);
      assert.equal(parsedOut.ok, true);
      if (parsedOut.ok) {
        const layout = parsedOut.entries.find((e) => e.name === 'res/layout/main.xml');
        assert.ok(layout);
        const rawLayout = extractRawZipEntryData(layout!);
        assert.equal(rawLayout.ok, true);
        if (rawLayout.ok) {
          assert.equal(sha256(rawLayout.data), sha256(linkedResEntryBytes));
        }
      }

      // Reject invalid DEX magic and mismatched digest fail-closed
      const badDexPath = path.join(tmp, 'bad.dex');
      fs.writeFileSync(badDexPath, Buffer.alloc(128, 0x41));
      const badMagic = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-b2',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging',
          outputApkRelativePath: 'out/bad1.apk',
          assembledDexEntries: [{ entryName: 'classes.dex', relativePath: 'bad.dex' }],
        },
      });
      assert.equal(badMagic.ok, false);
      if (!badMagic.ok) assert.equal(badMagic.code, 'ASSEMBLED_DEX_CORRUPT');

      const badHash = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-b2',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging',
          outputApkRelativePath: 'out/bad2.apk',
          assembledDexEntries: [
            { entryName: 'classes.dex', relativePath: 'classes.dex', expectedSha256: '0'.repeat(64) },
          ],
        },
      });
      assert.equal(badHash.ok, false);
      if (!badHash.ok) assert.equal(badHash.code, 'ASSEMBLED_DEX_DIGEST_MISMATCH');

      const badTraversal = await executor({
        stage: 'PACKAGE_APK',
        projectId: 'proj-b2',
        sourceApkSha256: 'a'.repeat(64),
        payload: {
          stagingDirRelativePath: 'staging',
          outputApkRelativePath: 'out/bad3.apk',
          assembledDexEntries: [{ entryName: 'classes.dex', relativePath: '../outside.dex' }],
        },
      });
      assert.equal(badTraversal.ok, false);
      if (!badTraversal.ok) assert.equal(badTraversal.code, 'INVALID_STAGE_PATH');
    } finally {
      process.env.PATH = origPath;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('forwards multidex smali_classesN assemblies and expectedDexSha256ByName through jobRunner', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-b2-runner-'));
    try {
      const store = createHostArtifactStore({ workspaceRoot: tmp });
      const srcPath = path.join(tmp, 'src.apk');
      fs.writeFileSync(srcPath, makeZipWithMixedMethods({ 'classes.dex': { data: makeValidDex('src'), level: 6 } }));
      const reg = await store.registerExistingWorkspaceFile({
        ownerId: 'owner_b2',
        projectId: 'proj_b2',
        relativePath: 'src.apk',
      });
      assert.equal(reg.ok, true);
      if (!reg.ok) return;

      const queue = createRebuildJobQueue({
        toolchain: {
          profileId: 'test',
          aapt2Version: '2.19',
          baksmaliVersion: '3.0.10',
          zipalignVersion: '35',
          apksignerVersion: '35',
          jdkVersion: '21',
          deployed: true,
        },
      });
      const sub = queue.submitJob({
        ownerId: 'owner_b2',
        projectId: 'proj_b2',
        sourceApkSha256: reg.data.sha256Hex,
        operations: ['SMALI_DEX_EDIT', 'REPACKAGE'],
        transformations: [],
        edits: [
          {
            targetPath: 'smali/com/example/A.smali',
            contentUtf8: '.class public Lcom/example/A;',
            expectedSha256: sha256(strToU8('.class public Lcom/example/A;')),
          },
        ],
        signingProfileId: 'debug',
      });
      assert.equal(sub.ok, true);
      if (!sub.ok) return;

      const dex1Sha = '1'.repeat(64);
      const dex2Sha = '2'.repeat(64);
      const seenStages: Array<{ stage: string; payload: Record<string, unknown> }> = [];
      const runner = createRebuildJobRunner({
        queue,
        artifactStore: store,
        executeStage: async ({ stage, payload }) => {
          seenStages.push({ stage, payload });
          if (stage === 'DECODE_AND_STAGE') {
            const st = path.join(tmp, String(payload.stagingDirRelativePath));
            fs.mkdirSync(path.join(st, 'smali'), { recursive: true });
            fs.mkdirSync(path.join(st, 'smali_classes2'), { recursive: true });
            return { ok: true, data: { detail: 'decoded' } };
          }
          if (stage === 'ASSEMBLE_DEX') {
            const isDex2 = String(payload.smaliDirRelativePath).endsWith('smali_classes2');
            return {
              ok: true,
              data: {
                detail: 'assembled',
                output: { sha256Hex: isDex2 ? dex2Sha : dex1Sha, byteSize: 160 },
              },
            };
          }
          return {
            ok: true,
            data: {
              detail: 'ok',
              output: { sha256Hex: 'f'.repeat(64), byteSize: 200, signerCertSha256: 'c'.repeat(64) },
            },
          };
        },
      });

      await runner.runOnce();

      const assembleCalls = seenStages.filter((s) => s.stage === 'ASSEMBLE_DEX');
      assert.equal(assembleCalls.length, 2);
      assert.ok(String(assembleCalls[0]?.payload.outputDexRelativePath).endsWith('classes.dex'));
      assert.ok(String(assembleCalls[1]?.payload.outputDexRelativePath).endsWith('classes2.dex'));

      const pkgCall = seenStages.find((s) => s.stage === 'PACKAGE_APK');
      assert.ok(pkgCall);
      assert.deepEqual(pkgCall!.payload.assembledDexEntries, [
        {
          entryName: 'classes.dex',
          relativePath: pkgCall!.payload.assembledDexRelativePath,
          expectedSha256: dex1Sha,
        },
        {
          entryName: 'classes2.dex',
          relativePath: assembleCalls[1]!.payload.outputDexRelativePath,
          expectedSha256: dex2Sha,
        },
      ]);

      const verifyCall = seenStages.find((s) => s.stage === 'VERIFY_OUTPUT');
      assert.ok(verifyCall);
      assert.deepEqual(verifyCall!.payload.expectedDexSha256ByName, {
        'classes.dex': dex1Sha,
        'classes2.dex': dex2Sha,
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('aligns Dockerfile and TOOLCHAIN_COMPATIBILITY_MATRIX on JDK 21 and verified smali 3.0.10', () => {
    const dockerfile = fs.readFileSync('server/rebuild/Dockerfile', 'utf8');
    assert.match(dockerfile, /FROM eclipse-temurin:21-jdk-jammy AS base/);
    assert.match(dockerfile, /ARG SMALI_VERSION=3\.0\.10/);
    assert.match(dockerfile, /ARG REQUIRE_SMALI_CHECKSUMS=true/);
    assert.match(dockerfile, /com\.android\.tools\.smali\.baksmali\.Main/);
    assert.match(dockerfile, /com\.android\.tools\.smali\.smali\.Main/);
    assert.doesNotMatch(dockerfile, /bitbucket\.org\/JesusFreke\/smali/);

    // Ensure every pinned SHA-256 ARG is a real 64-char hex digest (no empty strings).
    const shaArgs = [...dockerfile.matchAll(/ARG [A-Z0-9_]*SHA256="?([^"\s]*)"?/g)];
    assert.ok(shaArgs.length >= 13);
    for (const m of shaArgs) {
      assert.match(m[1]!, /^[a-f0-9]{64}$/, `Expected valid SHA-256 for ${m[0]}`);
    }

    const jdkEntry = TOOLCHAIN_COMPATIBILITY_MATRIX.entries.find((e) => e.tool === 'jdk');
    const smaliEntry = TOOLCHAIN_COMPATIBILITY_MATRIX.entries.find((e) => e.tool === 'smali/baksmali');
    assert.equal(jdkEntry?.hostWorkerVersion, 'eclipse-temurin:21-jdk-jammy');
    assert.match(smaliEntry?.hostWorkerVersion ?? '', /3\.0\.10/);
    assert.equal(smaliEntry?.onDeviceMavenVersion, 'com.android.tools.smali:3.0.10');
  });
});
