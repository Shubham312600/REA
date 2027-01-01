import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNativeApkBuildBridge, type NativeApkBuildPlugins } from '../features/apkBuild/nativeApkBuildBridge';
import { sha256HexBytes } from '../features/apkBuild/buildContracts';

function makeBasePlugins(overrides?: Partial<NativeApkBuildPlugins>): NativeApkBuildPlugins {
  return {
    apkBuilder: {
      async checkToolchain() {
        return {
          pluginId: 'ReaApkBuilder',
          pluginVersion: '2.1.0',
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
        };
      },
      async zipAlignApk(opts) {
        return {
          aligned: true,
          alignNative16Kb: opts.alignNative16Kb ?? true,
          alignedStoredCount: 2,
          paddingBytesAdded: 120,
          outputRelativePath: opts.outputRelativePath,
          byteSize: 2048,
          sha256Hex: 'a'.repeat(64),
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async assembleSmali(opts) {
        return {
          assembled: true,
          apiLevel: opts.apiLevel ?? 26,
          outputDexRelativePath: opts.outputDexRelativePath ?? 'classes.dex',
          byteSize: 512,
          sha256Hex: 'b'.repeat(64),
          dexMagicValid: true,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async disassembleDex(opts) {
        return {
          disassembled: true,
          apiLevel: opts.apiLevel ?? 26,
          outputDirRelativePath: opts.outputDirRelativePath ?? 'smali',
          smaliFileCount: 4,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async compileResources() {
        throw Object.assign(new Error('not packaged'), { code: 'AAPT2_NOT_PACKAGED' });
      },
      async signApk(opts) {
        return {
          signed: true,
          verifiedIndependently: true,
          custodyMode: opts.custodyMode,
          outputRelativePath: opts.outputRelativePath,
          byteSize: 2048,
          sha256Hex: 'c'.repeat(64),
          signerCertSha256: 'd'.repeat(64),
          schemesApplied: ['v2', 'v3'],
          originalPrivateKeyRecoverable: false,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async verifyApk() {
        return {
          verified: true,
          signerCertSha256: 'd'.repeat(64),
          schemesApplied: ['v2', 'v3'],
          errorCount: 0,
          warningCount: 0,
          byteSize: 2048,
          sha256Hex: 'c'.repeat(64),
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      async checkHealth() {
        return {
          pluginId: 'ReaApkBuilder',
          pluginVersion: '2.1.0',
          contractVersion: 4,
          state: 'READY',
          safeMessage: 'ok',
          supportedOperations: [
            'checkToolchain',
            'zipAlignApk',
            'packageApk',
            'assembleSmali',
            'disassembleDex',
            'readBuildTextFile',
            'compileResources',
            'linkResources',
            'selfTestAapt2',
            'cancelAapt2Operation',
            'listKeystoreAliases',
            'generateKeystoreKey',
            'importKeystoreFile',
            'signApk',
            'verifyApk',
            'checkHealth',
          ],
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      ...overrides?.apkBuilder,
    },
    capabilities: {
      async getBuildToolchainProbe() {
        return {
          pluginId: 'ReaCapabilities',
          pluginVersion: '1.4.0',
          sdkInt: 35,
          release: '15',
          supportedAbis: ['arm64-v8a'],
          abi64Bit: true,
          requires16KbAlignment: true,
          availableBytes: 1024 * 1024 * 1024,
          totalBytes: 4 * 1024 * 1024 * 1024,
          maxHeapBytes: 512 * 1024 * 1024,
          availableProcessors: 8,
          nativeLibsDir: '/data/app/lib/arm64',
          canUseJavaZip: true,
          observedNativeTools: { aapt2: false, smali: true, baksmali: true, apksig: true },
          dexAndSignReady: true,
          localCompilerReady: false,
          rootRequired: false,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      ...overrides?.capabilities,
    },
    workspace: {
      async writeBuildSnapshotChunk(opts) {
        return {
          written: true,
          relativePath: opts.relativePath,
          bytesWritten: 0,
          currentOffsetBytes: opts.offsetBytes,
          finalized: opts.isFinal,
          evidenceType: 'OBSERVED_DEVICE',
        };
      },
      ...overrides?.workspace,
    },
    installer: {
      async prepareVerifiedBuildInstall() {
        throw new Error('unused');
      },
      ...overrides?.installer,
    },
  };
}

describe('Batch 3: On-Device APK Packager, Dual Keystore & Snapshot Readback Contracts', () => {
  it('enforces ReaApkBuilderPlugin.kt v2.1.0 contractVersion 4 and security hygiene', () => {
    const src = readFileSync('native/android/plugins/ReaApkBuilderPlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    assert.match(codeOnly, /private const val PLUGIN_VERSION = "2\.1\.0"/);
    assert.match(codeOnly, /put\("contractVersion", 4\)/);

    for (const op of [
      'packageApk',
      'listKeystoreAliases',
      'generateKeystoreKey',
      'importKeystoreFile',
    ]) {
      assert.match(codeOnly, new RegExp(`@PluginMethod\\s+fun ${op}\\(`));
      assert.match(codeOnly, new RegExp(`put\\("${op}"\\)`));
    }

    assert.match(codeOnly, /mustBeStoredEntry/);
    assert.match(codeOnly, /isStaleSignatureEntry/);
    assert.match(codeOnly, /isResourceOverlayEntry/);
    assert.match(codeOnly, /0xd935/);
    assert.match(codeOnly, /16384/);
    assert.match(codeOnly, /KeyGenParameterSpec\.Builder/);
    assert.match(codeOnly, /KEYSTORE_FORMAT_UNSUPPORTED/);
    assert.match(codeOnly, /ALIAS_ALREADY_EXISTS/);
    assert.match(codeOnly, /Arrays\.fill\(storePassChars,\s*'\\u0000'\)/);
    assert.match(codeOnly, /Arrays\.fill\(keyPassChars,\s*'\\u0000'\)/);
    assert.equal(
      /ProcessBuilder|Runtime\.getRuntime\(\)\.exec|QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE/.test(
        codeOnly,
      ),
      false,
    );
  });

  it('enforces ReaWorkspacePlugin.kt v1.4.0 snapshot readback and listing hygiene', () => {
    const src = readFileSync('native/android/plugins/ReaWorkspacePlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    assert.match(codeOnly, /put\("pluginVersion", "1\.4\.0"\)/);
    assert.match(codeOnly, /@PluginMethod\s+fun readBuildSnapshotChunk\(/);
    assert.match(codeOnly, /@PluginMethod\s+fun listBuildSnapshotFiles\(/);
    assert.match(codeOnly, /put\("readBuildSnapshotChunk"\)/);
    assert.match(codeOnly, /put\("listBuildSnapshotFiles"\)/);
    assert.match(codeOnly, /allowedSnapshotScopes\s*=\s*setOf\("staging", "out", "reports", "checkpoints"\)/);
    assert.match(codeOnly, /coerceIn\(1024, 512 \* 1024\)/);
    assert.match(codeOnly, /coerceIn\(1, 500\)/);
    assert.match(codeOnly, /RandomAccessFile/);
    assert.equal(/ProcessBuilder|Runtime\.getRuntime\(\)\.exec/.test(codeOnly), false);
  });

  it('bridges packageApk, dual keystore methods, and redacts ephemeral passwords on errors', async () => {
    const rawSecret = 'TopSecretPassphrase987!';
    const base = makeBasePlugins();
    const bridge = createNativeApkBuildBridge({
      plugins: makeBasePlugins({
        apkBuilder: {
          ...base.apkBuilder,
          async packageApk(opts) {
            return {
              packaged: true,
              outputRelativePath: opts.outputRelativePath,
              byteSize: 4096,
              sha256Hex: '1'.repeat(64),
              entryCount: 5,
              replacedEntries: ['classes.dex'],
              addedEntries: ['classes2.dex'],
              strippedSignatureEntries: 3,
              overlayApplied: Boolean(opts.overlayApkRelativePath),
              aligned: true,
              alignNative16Kb: opts.alignNative16Kb ?? true,
              alignedStoredCount: 2,
              paddingBytesAdded: 512,
              resourcesArscStored: true,
              nativeLibsAllStored: true,
              dexEntryNames: (opts.dexEntries ?? []).map((d) => d.entryName),
              evidenceType: 'OBSERVED_DEVICE',
            };
          },
          async listKeystoreAliases() {
            throw Object.assign(new Error(`Failed unlocking keystore with ${rawSecret}`), {
              code: 'KEYSTORE_READ_FAILED',
            });
          },
          async generateKeystoreKey(opts) {
            return {
              generated: true,
              custodyMode: 'ANDROID_KEYSTORE',
              keyAlias: opts.keyAlias,
              algorithm: opts.algorithm ?? 'RSA',
              keySize: opts.keySize ?? 2048,
              subjectDn: `CN=${opts.commonName ?? 'REA Local Signing'}`,
              certSha256: 'e'.repeat(64),
              notBeforeIso: '2026-12-31T00:00:00Z',
              notAfterIso: '2027-12-31T00:00:00Z',
              originalPrivateKeyRecoverable: false,
              evidenceType: 'OBSERVED_DEVICE',
            };
          },
          async importKeystoreFile() {
            throw Object.assign(new Error(`Bad password ${rawSecret} for pkcs12`), {
              code: 'KEYSTORE_IMPORT_FAILED',
            });
          },
        },
      }),
    });

    const pkg = await bridge.packageApk!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      baseApkRelativePath: 'staging/base.apk',
      outputRelativePath: 'out/rebuilt-aligned.apk',
      overlayApkRelativePath: 'out/resources.ap_',
      dexEntries: [
        { entryName: 'classes.dex', relativePath: 'out/classes.dex' },
        { entryName: 'classes2.dex', relativePath: 'out/classes2.dex' },
      ],
      alignNative16Kb: true,
    });
    assert.equal(pkg.ok, true);
    if (pkg.ok) {
      assert.deepEqual(pkg.data.dexEntryNames, ['classes.dex', 'classes2.dex']);
      assert.equal(pkg.data.overlayApplied, true);
      assert.equal(pkg.data.resourcesArscStored, true);
      assert.equal(pkg.data.nativeLibsAllStored, true);
    }

    const aliases = await bridge.listKeystoreAliases!({
      custodyMode: 'USER_KEYSTORE_FILE',
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      keystoreRelativePath: 'keystores/user.p12',
      storePassword: rawSecret,
    });
    assert.equal(aliases.ok, false);
    if (!aliases.ok) {
      assert.equal(aliases.code, 'KEYSTORE_READ_FAILED');
      assert.equal(aliases.message.includes(rawSecret), false);
      assert.match(aliases.message, /\[REDACTED\]/);
    }

    const gen = await bridge.generateKeystoreKey!({
      keyAlias: 'rea_local_release',
      algorithm: 'RSA',
      keySize: 2048,
      commonName: 'REA Test',
    });
    assert.equal(gen.ok, true);
    if (gen.ok) {
      assert.equal(gen.data.custodyMode, 'ANDROID_KEYSTORE');
      assert.equal(gen.data.originalPrivateKeyRecoverable, false);
    }

    const imp = await bridge.importKeystoreFile!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      sourceRelativePath: 'staging/upload.p12',
      storePassword: rawSecret,
    });
    assert.equal(imp.ok, false);
    if (!imp.ok) {
      assert.equal(imp.code, 'KEYSTORE_IMPORT_FAILED');
      assert.equal(imp.message.includes(rawSecret), false);
      assert.match(imp.message, /\[REDACTED\]/);
    }
  });

  it('reassembles multi-chunk snapshot reads, verifies SHA-256, and fails closed on mismatch or missing plugin method', async () => {
    const payload = new Uint8Array(2500);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) & 0xff;
    const expectedSha = await sha256HexBytes(payload);
    const base = makeBasePlugins();

    const makeReaderBridge = (reportedShaOverride?: string, offsetDrift = 0) =>
      createNativeApkBuildBridge({
        plugins: makeBasePlugins({
          workspace: {
            ...base.workspace,
            async listBuildSnapshotFiles(opts) {
              return {
                scope: opts.scope ?? 'staging',
                files: [
                  { relativePath: 'smali/com/example/Main.smali', byteSize: payload.byteLength, lastModifiedMs: 1000 },
                ],
                totalCount: 1,
                offset: opts.offset ?? 0,
                limit: opts.limit ?? 200,
                hasMore: false,
                evidenceType: 'OBSERVED_DEVICE',
              };
            },
            async readBuildSnapshotChunk(opts) {
              const offset = opts.offsetBytes ?? 0;
              const maxChunk = opts.maxChunkBytes ?? 1024;
              const slice = payload.subarray(offset, Math.min(payload.byteLength, offset + maxChunk));
              const isFinal = offset + slice.byteLength >= payload.byteLength;
              return {
                read: true,
                relativePath: opts.relativePath,
                dataBase64: Buffer.from(slice).toString('base64'),
                offsetBytes: offset + offsetDrift,
                bytesRead: slice.byteLength,
                totalBytes: payload.byteLength,
                isFinal,
                sha256Hex: isFinal ? (reportedShaOverride ?? expectedSha) : undefined,
                evidenceType: 'OBSERVED_DEVICE',
              };
            },
          },
        }),
      });

    const okBridge = makeReaderBridge();
    const listRes = await okBridge.listBuildSnapshotFiles!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      scope: 'staging',
    });
    assert.equal(listRes.ok, true);
    if (listRes.ok) assert.equal(listRes.data.files.length, 1);

    const readOk = await okBridge.readSnapshotFileChunked!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      scope: 'staging',
      relativePath: 'smali/com/example/Main.smali',
      chunkSizeBytes: 1024,
      expectedSha256: expectedSha,
    });
    assert.equal(readOk.ok, true);
    if (readOk.ok) {
      assert.equal(readOk.data.chunkCount, 3);
      assert.equal(readOk.data.totalBytes, payload.byteLength);
      assert.equal(readOk.data.sha256Hex, expectedSha);
      assert.deepEqual(readOk.data.bytes, payload);
    }

    const badHash = await makeReaderBridge('0'.repeat(64)).readSnapshotFileChunked!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      relativePath: 'smali/com/example/Main.smali',
      chunkSizeBytes: 1024,
    });
    assert.equal(badHash.ok, false);
    if (!badHash.ok) assert.equal(badHash.code, 'HASH_MISMATCH');

    const badOffset = await makeReaderBridge(undefined, 1).readSnapshotFileChunked!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      relativePath: 'smali/com/example/Main.smali',
      chunkSizeBytes: 1024,
    });
    assert.equal(badOffset.ok, false);
    if (!badOffset.ok) assert.equal(badOffset.code, 'OFFSET_MISMATCH');

    const legacyBridge = createNativeApkBuildBridge({ plugins: base });
    const missingPkg = await legacyBridge.packageApk!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
      baseApkRelativePath: 'staging/base.apk',
      outputRelativePath: 'out/rebuilt.apk',
    });
    assert.equal(missingPkg.ok, false);
    if (!missingPkg.ok) assert.equal(missingPkg.code, 'NATIVE_METHOD_UNAVAILABLE');

    const webBridge = createNativeApkBuildBridge({ isNativeAvailable: false });
    const webRes = await webBridge.listBuildSnapshotFiles!({
      projectId: 'proj_b3',
      snapshotId: 'snap_b3',
    });
    assert.equal(webRes.ok, false);
    if (!webRes.ok) assert.equal(webRes.code, 'NATIVE_BRIDGE_UNAVAILABLE');
  });
});
