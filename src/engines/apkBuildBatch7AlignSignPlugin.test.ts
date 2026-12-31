import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { packApkArchive } from '../features/apkBuild/apkPackager';
import { alignApkArchive, verifyApkAlignment } from '../features/apkBuild/zipAligner';
import { signAlignedApk, type ApkSignerBackend } from '../features/apkBuild/signingService';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe('APK Build Batch 7: Real 4-Byte & 16 KiB ZipAligner', () => {
  it('aligns uncompressed entries to 4-byte and 16 KiB boundaries idempotently while preserving bytes', async () => {
    const packed = await packApkArchive([
      { path: 'AndroidManifest.xml', data: enc('axml-manifest-content-'.repeat(5)) },
      { path: 'resources.arsc', data: enc('arsc-table-v1-xyz') }, // STORE -> 4-byte
      { path: 'res/drawable/a.png', data: enc('png-odd-bytes-123') }, // STORE -> 4-byte
      { path: 'lib/arm64-v8a/libdemo.so', data: enc('elf-so-payload-'.repeat(6)) }, // STORE -> 16 KiB
      { path: 'classes.dex', data: enc('dex-code-section-'.repeat(20)) }, // DEFLATE
    ]);
    assert.equal(packed.ok, true);
    if (!packed.ok) return;

    // Freshly packed APK is expected to be misaligned for 16 KiB native .so
    const preCheck = verifyApkAlignment(packed.apkBytes, { alignNative16Kb: true });
    assert.equal(preCheck.ok, false);
    assert.ok(preCheck.misalignedEntries.some((m) => m.path === 'lib/arm64-v8a/libdemo.so'));

    const aligned16 = await alignApkArchive(packed.apkBytes, { alignNative16Kb: true });
    assert.equal(aligned16.ok, true);
    if (!aligned16.ok) return;
    assert.equal(aligned16.verification.ok, true);
    assert.equal(aligned16.alignedStoredCount, 3);
    assert.ok(aligned16.paddingBytesAdded > 0);

    // Re-running zipalign on an already-aligned archive is byte-for-byte idempotent
    const reAligned = await alignApkArchive(aligned16.apkBytes, { alignNative16Kb: true });
    assert.equal(reAligned.ok, true);
    if (!reAligned.ok) return;
    assert.equal(reAligned.sha256Hex, aligned16.sha256Hex);
    assert.equal(reAligned.apkBytes.byteLength, aligned16.apkBytes.byteLength);

    // Confirm payload integrity via independent fflate unzipSync
    const entries = unzipSync(aligned16.apkBytes);
    assert.equal(dec(entries['resources.arsc']), 'arsc-table-v1-xyz');
    assert.equal(dec(entries['res/drawable/a.png']), 'png-odd-bytes-123');
    assert.equal(dec(entries['lib/arm64-v8a/libdemo.so']), 'elf-so-payload-'.repeat(6));
    assert.equal(dec(entries['classes.dex']), 'dex-code-section-'.repeat(20));

    // Also verify 4 KiB mode works cleanly
    const aligned4 = await alignApkArchive(packed.apkBytes, { alignNative16Kb: false });
    assert.equal(aligned4.ok, true);
    if (!aligned4.ok) return;
    assert.equal(aligned4.verification.ok, true);
    assert.ok(aligned4.apkBytes.byteLength < aligned16.apkBytes.byteLength);
  });

  it('rejects corrupt APK inputs cleanly', async () => {
    const res = await alignApkArchive(new Uint8Array([1, 2, 3, 4]));
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'CORRUPT_APK');
  });
});

describe('APK Build Batch 7: Zero-Secret Signing Service', () => {
  const validProfile = {
    profileId: 'prof_debug',
    label: 'Local Debug Key',
    kind: 'DEBUG_TEST' as const,
    certSha256: 'a'.repeat(64),
    keyCustody: 'ANDROID_KEYSTORE' as const,
  };

  it('blocks secret fields, fails closed when unconfigured, and discloses key non-recoverability', async () => {
    const packed = await packApkArchive([{ path: 'classes.dex', data: enc('dex-bytes') }]);
    assert.equal(packed.ok, true);
    if (!packed.ok) return;

    const leaky = await signAlignedApk({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      profile: {
        ...validProfile,
        // @ts-expect-error deliberate secret-hygiene negative test
        storePassword: 'secret-password',
      },
      alignedApkBytes: packed.apkBytes,
    });
    assert.equal(leaky.ok, false);
    if (!leaky.ok) {
      assert.equal(leaky.code, 'SECRET_KEY_HYGIENE_VIOLATION');
      assert.equal(leaky.originalPrivateKeyRecoverable, false);
    }

    const unconf = await signAlignedApk({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      profile: validProfile,
      alignedApkBytes: packed.apkBytes,
    });
    assert.equal(unconf.ok, false);
    if (!unconf.ok) {
      assert.equal(unconf.code, 'SIGNING_ENGINE_UNAVAILABLE');
      assert.equal(unconf.originalPrivateKeyRecoverable, false);
    }
  });

  it('validates backend output integrity and warns when signer certificate changes', async () => {
    const packed = await packApkArchive([{ path: 'classes.dex', data: enc('dex-bytes') }]);
    assert.equal(packed.ok, true);
    if (!packed.ok) return;

    const badBackend: ApkSignerBackend = {
      backendId: 'corrupt_signer',
      executionTarget: 'NATIVE_ANDROID_JVM',
      isAvailable: () => true,
      async sign() {
        return {
          ok: true,
          signedApkBytes: new Uint8Array([9, 9, 9]),
          signerCertSha256: 'b'.repeat(64),
          schemesApplied: ['v2', 'v3'],
        };
      },
    };
    const rejected = await signAlignedApk({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      profile: validProfile,
      alignedApkBytes: packed.apkBytes,
      backend: badBackend,
    });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.code, 'SIGNED_ARCHIVE_INVALID');

    const goodBackend: ApkSignerBackend = {
      backendId: 'apksig_verified',
      executionTarget: 'NATIVE_ANDROID_JVM',
      isAvailable: () => true,
      async sign({ alignedApkBytes }) {
        return {
          ok: true,
          signedApkBytes: alignedApkBytes,
          signerCertSha256: 'b'.repeat(64),
          schemesApplied: ['v2', 'v3'],
        };
      },
    };
    const okRes = await signAlignedApk({
      projectId: 'proj_1',
      snapshotId: 'snap_1',
      profile: validProfile,
      alignedApkBytes: packed.apkBytes,
      baselineSignerCertSha256: 'a'.repeat(64),
      backend: goodBackend,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.signingIdentityChanged, true);
      assert.equal(okRes.originalPrivateKeyRecoverable, false);
      assert.ok(okRes.warnings.some((w) => w.includes('certificate SHA-256 changed')));
    }
  });
});

describe('APK Build Batch 7: ReaApkBuilderPlugin.kt Hygiene', () => {
  it('implements pure-JVM zipalign with zero shell/exec calls and honest missing-dependency rejections', () => {
    const src = readFileSync('native/android/plugins/ReaApkBuilderPlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    assert.match(codeOnly, /class ReaApkBuilderPlugin : Plugin\(\)/);
    assert.match(codeOnly, /@PluginMethod\s+fun checkToolchain\(/);
    assert.match(codeOnly, /@PluginMethod\s+fun zipAlignApk\(/);
    assert.match(codeOnly, /@PluginMethod\s+fun assembleSmali\(/);
    assert.match(codeOnly, /@PluginMethod\s+fun compileResources\(/);
    assert.match(codeOnly, /@PluginMethod\s+fun signApk\(/);
    assert.match(codeOnly, /0xd935/);
    assert.match(codeOnly, /16384/);
    assert.match(codeOnly, /ReaAapt2Bridge\.compile\(/);
    const bridgeCode = readFileSync('native/android/aapt2/kotlin/ReaAapt2Bridge.kt', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.match(bridgeCode, /AAPT2_NOT_PACKAGED/);
    assert.match(codeOnly, /put\("rootRequired", false\)/);
    assert.equal(/ProcessBuilder|Runtime\.getRuntime\(\)\.exec|QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE/.test(codeOnly), false);
  });
});
