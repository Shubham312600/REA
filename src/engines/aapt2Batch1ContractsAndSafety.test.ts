import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  AAPT2_ERROR_CODES,
  createNativeApkBuildBridge,
  type Aapt2CapabilityStatus,
  type NativeApkBuildPlugins,
} from '../features/apkBuild/nativeApkBuildBridge.ts';

describe('AAPT2 Batch 1 — Migration 018 Safety, Error/JNI Parity & Hardening', () => {
  it('keeps migration 018 untouched for Render checksum safety while 019 performs the upgrade idempotently', () => {
    const sql018 = fs.readFileSync('server/multiAgent/store/migrations/018_apk_rebuild_jobs.sql', 'utf8');
    const sql019 = fs.readFileSync('server/multiAgent/store/migrations/019_apk_rebuild_job_payloads.sql', 'utf8');

    for (const col of [
      'overlay_artifact_id',
      'edits_json',
      'transformations_json',
      'allow_unsigned_output',
      'split_entries_json',
      'smali_dir_relative_path',
    ]) {
      assert.equal(sql018.includes(col), false, `018 must not be mutated with ${col}`);
      assert.match(sql019, new RegExp(`ADD COLUMN IF NOT EXISTS ${col}`));
    }
    assert.match(sql018, /signer_cert_sha256 TEXT NOT NULL/);
    assert.match(sql019, /ALTER COLUMN signer_cert_sha256 DROP NOT NULL/);
  });

  it('maintains exact 16-code AAPT2 error parity across TypeScript and C++ diagnostics', () => {
    assert.equal(AAPT2_ERROR_CODES.length, 16);
    const diagCpp = fs.readFileSync('native/android/aapt2/src/aapt2_diagnostics.cpp', 'utf8');
    for (const code of AAPT2_ERROR_CODES) {
      assert.ok(diagCpp.includes(`"${code}"`), `Missing ${code} in aapt2_diagnostics.cpp`);
    }
  });

  it('maintains exact JNI exported symbol parity between ReaAapt2Bridge.kt and aapt2_jni.cpp', () => {
    const bridgeKt = fs.readFileSync('native/android/aapt2/kotlin/ReaAapt2Bridge.kt', 'utf8');
    const jniCpp = fs.readFileSync('native/android/aapt2/src/aapt2_jni.cpp', 'utf8');

    const externals = Array.from(bridgeKt.matchAll(/external fun\s+(native[A-Za-z0-9_]+)\s*\(/g)).map(
      (m) => m[1]!,
    );
    assert.ok(externals.length >= 6, 'Expected all 6 native AAPT2 JNI entrypoints');
    for (const fn of externals) {
      const sym = `Java_com_aistudio_apkinspector_vkmqtr_plugins_ReaAapt2Bridge_${fn}`;
      assert.ok(jniCpp.includes(sym), `Missing JNI export ${sym} in aapt2_jni.cpp`);
    }
  });

  it('enforces JNI hardening caps, exception checks, and safe UTF-8 handling', () => {
    const jniCpp = fs.readFileSync('native/android/aapt2/src/aapt2_jni.cpp', 'utf8');
    assert.match(jniCpp, /kMaxJniArrayLength\s*=\s*4096/);
    assert.match(jniCpp, /kMaxResponseJsonBytes\s*=\s*512ULL\s*\*\s*1024ULL/);
    assert.match(jniCpp, /ExceptionCheck\(\)/);
    assert.match(jniCpp, /ExceptionClear\(\)/);
    assert.match(jniCpp, /SafeNewStringUTF\(/);
    assert.match(jniCpp, /cancellationRequested/);
  });

  it('hardens C++ runner with bounded cancellation, deadline checks, optional path containment, and ZIP magic validation', () => {
    const runnerCpp = fs.readFileSync('native/android/aapt2/src/aapt2_runner.cpp', 'utf8');
    assert.match(runnerCpp, /kMaxCancelRegistryEntries\s*=\s*512/);
    assert.match(runnerCpp, /HasZipMagic\(/);
    assert.match(runnerCpp, /IsDeadlineExceeded\(/);
    assert.match(runnerCpp, /ErrorCode::kBackendNotLinked/);
    assert.match(runnerCpp, /ErrorCode::kFixtureMissing/);
    assert.match(runnerCpp, /ErrorCode::kFrameworkJarInvalid/);
    assert.match(runnerCpp, /resourceRoot escapes operation workspace/);
    assert.match(runnerCpp, /includeDirectories entry escapes operation workspace/);
    assert.match(runnerCpp, /assetsDirectory escapes operation workspace/);
    assert.match(runnerCpp, /resourceDirectories entry escapes operation workspace/);
    assert.match(runnerCpp, /fs::relative\(entry\.path\(\), ws_root, ec\)/);
  });

  it('gates ReaAapt2Bridge compile/link on verified readiness and keeps cancellation wording honest', () => {
    const bridgeKt = fs.readFileSync('native/android/aapt2/kotlin/ReaAapt2Bridge.kt', 'utf8');
    const pluginKt = fs.readFileSync('native/android/plugins/ReaApkBuilderPlugin.kt', 'utf8');
    assert.match(bridgeKt, /localResourceCompileReady/);
    assert.match(bridgeKt, /localResourceLinkReady/);
    assert.match(bridgeKt, /BACKEND_NOT_LINKED/);
    assert.match(bridgeKt, /REVISION_MISMATCH/);
    assert.match(pluginKt, /Cancellation requested; active native AAPT2 call may finish before outputs are discarded\./);
  });

  it('forwards optional forceRerun through createNativeApkBuildBridge.selfTestAapt2', async () => {
    const received: Array<{ forceRerun?: boolean } | undefined> = [];
    const status: Aapt2CapabilityStatus = {
      state: 'NOT_PACKAGED',
      packagedForDeviceAbi: false,
      libraryLoadable: false,
      jniInitialized: false,
      compileSelfTestPassed: false,
      linkSelfTestPassed: false,
      localResourceCompileReady: false,
      localResourceLinkReady: false,
      version: null,
      abi: 'arm64-v8a',
      failureCode: 'AAPT2_NOT_PACKAGED',
      message: 'not packaged',
    };
    const fakePlugins = {
      apkBuilder: {
        selfTestAapt2: async (opts?: { forceRerun?: boolean }) => {
          received.push(opts);
          return status;
        },
      },
    } as unknown as NativeApkBuildPlugins;

    const bridge = createNativeApkBuildBridge({ plugins: fakePlugins });
    const res = await bridge.selfTestAapt2?.({ forceRerun: true });
    assert.equal(res?.ok, true);
    assert.deepEqual(received, [{ forceRerun: true }]);
  });
});
