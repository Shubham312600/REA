import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createBuildExecutionBridge } from '../features/apkBuild/buildExecutionBridge.ts';
import {
  AAPT2_ERROR_CODES,
  type Aapt2CapabilityStatus,
  type NativeApkBuildBridge,
  type NativeApkBuilderToolchainStatus,
} from '../features/apkBuild/nativeApkBuildBridge.ts';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore.ts';
import { BuildManifestStore } from '../features/apkBuild/buildManifestStore.ts';
import { createImmutableBuildSnapshot } from '../features/apkBuild/buildSnapshotManager.ts';
import { IncrementalBuildCacheStore } from '../features/apkBuild/incrementalBuildCache.ts';
import type { WorkingCopyRevision } from '../core/models.ts';

const baseBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
const SRC_SHA = createHash('sha256').update(baseBytes).digest('hex');

function makeNativeBridge(aapt2: Aapt2CapabilityStatus): NativeApkBuildBridge {
  const ready = aapt2.state === 'LOCAL_RESOURCE_TOOLCHAIN_READY';
  const toolchain: NativeApkBuilderToolchainStatus = {
    platform: 'android',
    pluginVersion: '2.1.0',
    contractVersion: 4,
    baksmaliReady: true,
    smaliReady: true,
    zipAlignReady: true,
    apksigReady: true,
    aapt2Ready: ready,
    aapt2,
    dexAndSignReady: true,
    fullLocalBuildReady: ready,
    deviceAbi: 'arm64-v8a',
    supportedAbis: ['arm64-v8a', 'armeabi-v7a', 'x86_64'],
    requires16KbAlignment: true,
    libraries: {
      baksmali: true,
      smali: true,
      dexlib2: true,
      apksig: true,
      aapt2: aapt2.packagedForDeviceAbi,
    },
    missingDependencies: ready ? [] : ['librea_aapt2.so'],
    note: aapt2.message,
  };

  return {
    isAvailable: true,
    checkToolchain: async () => ({ ok: true, data: toolchain }),
    getBuildToolchainProbe: async () => ({
      ok: true,
      data: {
        platform: 'android',
        dexAndSignReady: true,
        localCompilerReady: ready,
        supportedAbis: ['arm64-v8a'],
        observedNativeTools: {
          baksmali: true,
          smali: true,
          zipAlign: true,
          apksig: true,
          aapt2: aapt2.packagedForDeviceAbi,
        },
        note: aapt2.message,
      },
    }),
    disassembleDex: async () => ({ ok: false, code: 'UNUSED', message: 'unused' }),
    assembleSmali: async () => ({ ok: false, code: 'UNUSED', message: 'unused' }),
    packageApk: async () => ({ ok: false, code: 'UNUSED', message: 'unused' }),
    zipAlignApk: async () => ({ ok: false, code: 'UNUSED', message: 'unused' }),
    signApk: async () => ({ ok: false, code: 'UNUSED', message: 'unused' }),
    verifyApk: async () => ({ ok: false, code: 'UNUSED', message: 'unused' }),
    linkResources: async () => ({ ok: false, code: 'AAPT2_BACKEND_NOT_LINKED', message: 'not linked' }),
    writeSnapshotFileChunked: async () => ({
      ok: true,
      data: { relativePath: 'staging/base.apk', sha256Hex: SRC_SHA, totalBytes: baseBytes.byteLength, chunkCount: 1 },
    }),
  } as unknown as NativeApkBuildBridge;
}

const ALL_STATES: Aapt2CapabilityStatus[] = [
  {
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
    message: 'Android-compatible librea_aapt2.so is not packaged for ABI arm64-v8a.',
  },
  {
    state: 'BACKEND_NOT_LINKED',
    packagedForDeviceAbi: true,
    libraryLoadable: true,
    jniInitialized: true,
    compileSelfTestPassed: false,
    linkSelfTestPassed: false,
    localResourceCompileReady: false,
    localResourceLinkReady: false,
    version: 'stub-0',
    abi: 'arm64-v8a',
    failureCode: 'AAPT2_BACKEND_NOT_LINKED',
    message: 'AOSP AAPT2 static archives were not linked.',
  },
  {
    state: 'REVISION_MISMATCH',
    packagedForDeviceAbi: true,
    libraryLoadable: true,
    jniInitialized: true,
    compileSelfTestPassed: false,
    linkSelfTestPassed: false,
    localResourceCompileReady: false,
    localResourceLinkReady: false,
    version: 'rev-mismatch',
    abi: 'arm64-v8a',
    failureCode: 'AAPT2_REVISION_MISMATCH',
    message: 'AAPT2 revision mismatch.',
  },
  {
    state: 'UNSUPPORTED_ABI',
    packagedForDeviceAbi: false,
    libraryLoadable: false,
    jniInitialized: false,
    compileSelfTestPassed: false,
    linkSelfTestPassed: false,
    localResourceCompileReady: false,
    localResourceLinkReady: false,
    version: null,
    abi: 'x86',
    failureCode: 'AAPT2_UNSUPPORTED_ABI',
    message: 'Device ABI x86 is unsupported.',
  },
  {
    state: 'LIBRARY_LOAD_FAILED',
    packagedForDeviceAbi: true,
    libraryLoadable: false,
    jniInitialized: false,
    compileSelfTestPassed: false,
    linkSelfTestPassed: false,
    localResourceCompileReady: false,
    localResourceLinkReady: false,
    version: null,
    abi: 'arm64-v8a',
    failureCode: 'AAPT2_LIBRARY_LOAD_FAILED',
    message: 'dlopen failed for librea_aapt2.so.',
  },
  {
    state: 'JNI_INITIALIZATION_FAILED',
    packagedForDeviceAbi: true,
    libraryLoadable: true,
    jniInitialized: false,
    compileSelfTestPassed: false,
    linkSelfTestPassed: false,
    localResourceCompileReady: false,
    localResourceLinkReady: false,
    version: null,
    abi: 'arm64-v8a',
    failureCode: 'AAPT2_JNI_INIT_FAILED',
    message: 'JNI_OnLoad failed.',
  },
  {
    state: 'COMPILE_SELF_TEST_FAILED',
    packagedForDeviceAbi: true,
    libraryLoadable: true,
    jniInitialized: true,
    compileSelfTestPassed: false,
    linkSelfTestPassed: false,
    localResourceCompileReady: false,
    localResourceLinkReady: false,
    version: '2.19',
    abi: 'arm64-v8a',
    failureCode: 'AAPT2_COMPILE_FAILED',
    message: 'Compile self-test failed.',
  },
  {
    state: 'LINK_SELF_TEST_FAILED',
    packagedForDeviceAbi: true,
    libraryLoadable: true,
    jniInitialized: true,
    compileSelfTestPassed: true,
    linkSelfTestPassed: false,
    localResourceCompileReady: true,
    localResourceLinkReady: false,
    version: '2.19',
    abi: 'arm64-v8a',
    failureCode: 'AAPT2_LINK_FAILED',
    message: 'Link self-test failed.',
  },
  {
    state: 'LOCAL_RESOURCE_TOOLCHAIN_READY',
    packagedForDeviceAbi: true,
    libraryLoadable: true,
    jniInitialized: true,
    compileSelfTestPassed: true,
    linkSelfTestPassed: true,
    localResourceCompileReady: true,
    localResourceLinkReady: true,
    version: '2.19',
    abi: 'arm64-v8a',
    failureCode: null,
    message: 'Compile and link self-tests passed.',
  },
];

describe('Batch 5 — AAPT2 NDK CI Recipe & Honest Fail-Closed Fallback', () => {
  it('reports exact live AAPT2 probe state across all 9 states without legacy libaapt2.so text', async () => {
    for (const status of ALL_STATES) {
      const bridge = createBuildExecutionBridge({
        nativeBridge: makeNativeBridge(status),
        persistence: createBuildPersistenceStore(createInMemoryBuildPersistenceBackend()),
        manifestStore: new BuildManifestStore(),
        cacheStore: new IncrementalBuildCacheStore(),
      });
      const probe = await bridge.probeCapabilities();
      assert.equal(probe.summary.includes('libaapt2.so'), false, `Legacy name leaked for ${status.state}`);
      assert.ok(probe.summary.includes(status.state), `Expected live state ${status.state} in summary`);
      if (status.state === 'LOCAL_RESOURCE_TOOLCHAIN_READY') {
        assert.equal(probe.recommendedTarget, 'NATIVE_ANDROID_NDK');
      } else {
        assert.equal(probe.recommendedTarget, 'NATIVE_ANDROID_JVM');
      }
    }
    assert.ok(AAPT2_ERROR_CODES.includes('AAPT2_BACKEND_NOT_LINKED'));
    assert.ok(AAPT2_ERROR_CODES.includes('AAPT2_REVISION_MISMATCH'));
  });

  it('recommends authenticated remote host worker fallback when AAPT2 is unavailable locally', async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: true, deployed: true, toolchain: { version: '35.0.0' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const bridge = createBuildExecutionBridge({
      nativeBridge: makeNativeBridge(ALL_STATES[1]!), // BACKEND_NOT_LINKED
      persistence: createBuildPersistenceStore(createInMemoryBuildPersistenceBackend()),
      manifestStore: new BuildManifestStore(),
      cacheStore: new IncrementalBuildCacheStore(),
      hostConfig: {
        enabled: true,
        endpointUrl: 'http://127.0.0.1:4100',
        bearerToken: 'secret-token-value',
      } as unknown as Parameters<typeof createBuildExecutionBridge>[0]['hostConfig'],
      fetchFn: fetchMock,
    });

    const probe = await bridge.probeCapabilities();
    assert.equal(probe.recommendedTarget, 'OPTIONAL_HOST_WORKER');
    assert.ok(probe.summary.includes('BACKEND_NOT_LINKED'));
    assert.ok(probe.summary.includes('remote host worker'));

    const projectId = 'proj_b5';
    const content = '<manifest/>';
    const rev: WorkingCopyRevision = {
      revisionId: 'rev_m1',
      projectId,
      artifactId: 'art_m1',
      artifactPath: 'AndroidManifest.xml',
      originalSha256: 'c'.repeat(64),
      contentSha256: createHash('sha256').update(content).digest('hex'),
      byteSize: Buffer.byteLength(content),
      workingRevisionNumber: 1,
      content,
      artifactType: 'manifest',
      createdAtEpochMs: Date.now(),
      updatedAtEpochMs: Date.now(),
      changeNote: 'Updated manifest',
      validationStatus: 'VALID',
      validationMessages: [],
      isDirty: true,
    } as unknown as WorkingCopyRevision;
    const snapRes = await createImmutableBuildSnapshot({
      snapshotId: 'snap_b5',
      projectId,
      mode: 'incremental',
      targetFormat: 'single_apk',
      sourceApkSha256: SRC_SHA,
      sourceRelativePath: `projects/${projectId}/artifacts/base.apk`,
      revisions: [rev],
    });
    assert.equal(snapRes.ok, true);

    const res = await bridge.runBuildPlan({
      jobId: 'job_b5',
      projectId,
      snapshot: snapRes.data,
      mode: 'incremental',
      targetFormat: 'single_apk',
      targetApiLevel: 35,
      alignNative16Kb: true,
      revisionIds: ['rev_m1'],
      revisions: [rev],
      sourceApkBytes: baseBytes,
      signingProfile: null,
      ephemeralSigning: { custodyMode: 'ANDROID_KEYSTORE', keyAlias: 'dev' },
      preferredTarget: 'NATIVE_ANDROID_JVM',
    });
    const compileStage = res.job.stages.find((s) => s.clientStage === 'COMPILE_RESOURCES');
    assert.equal(compileStage?.status, 'failed');
    assert.equal(compileStage?.errorCode, 'AAPT2_BACKEND_NOT_LINKED');
    assert.ok(compileStage?.errorMessage?.includes('OPTIONAL_HOST_WORKER'));
  });

  it('ships reproducible NDK r27c script and CI workflow with 3-ABI matrix and 16 KiB verification', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts/build-aapt2-ndk.sh');
    const wfPath = path.resolve(process.cwd(), '.github/workflows/aapt2-ndk-build.yml');
    const cmakePath = path.resolve(process.cwd(), 'native/android/aapt2/CMakeLists.txt');

    const script = fs.readFileSync(scriptPath, 'utf8');
    const wf = fs.readFileSync(wfPath, 'utf8');
    const cmake = fs.readFileSync(cmakePath, 'utf8');

    for (const abi of ['arm64-v8a', 'armeabi-v7a', 'x86_64']) {
      assert.ok(script.includes(abi), `Script missing ABI ${abi}`);
      assert.ok(wf.includes(abi), `Workflow missing ABI ${abi}`);
      assert.ok(cmake.includes(abi), `CMakeLists missing ABI ${abi}`);
    }
    assert.ok(script.includes('16384'), 'Script must verify 16 KiB PT_LOAD alignment');
    assert.ok(script.includes('REA_AAPT2_SOURCE_DIR'), 'Script must fail closed without REA_AAPT2_SOURCE_DIR');
    assert.ok(script.includes('android.jar'), 'Script must support android.jar framework fixture staging');
    assert.ok(wf.includes('ndk;27.2.12479018'), 'Workflow must pin NDK r27c');
    assert.ok(wf.includes('cmake;3.22.1'), 'Workflow must pin CMake 3.22.1');
    assert.ok(wf.includes('stub_check_only'), 'Workflow must preserve stub_check_only input');
    assert.ok(wf.includes('stage_android_jar_fixture'), 'Workflow must preserve Android JAR fixture staging input');
    assert.ok(wf.includes('PIPESTATUS'), 'Workflow must inspect PIPESTATUS for yes | sdkmanager');
    assert.ok(wf.includes('External AOSP gate blocked'), 'Workflow must fail closed when AOSP prebuilts absent');
  });

  it('handles yes SIGPIPE / Broken pipe only when sdkmanager exits 0 under bash -e -o pipefail', () => {
    const wfPath = path.resolve(process.cwd(), '.github/workflows/aapt2-ndk-build.yml');
    const wf = fs.readFileSync(wfPath, 'utf8');
    const match = wf.match(
      /- name: Ensure Android NDK r27c & CMake\n\s+shell: bash\n\s+run: \|\n([\s\S]*?)\n\s+- name:/,
    );
    assert.ok(match && match[1], 'Could not extract Ensure Android NDK r27c & CMake step');
    const stepScript = match[1]
      .split('\n')
      .map((line) => line.replace(/^ {10}/, ''))
      .join('\n');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-aapt2-wf-test-'));
    try {
      const sdkDir = path.join(tmpRoot, 'sdk');
      const sdkBinDir = path.join(sdkDir, 'cmdline-tools', 'latest', 'bin');
      const fakeYesDir = path.join(tmpRoot, 'fake-yes-bin');
      const ndkToolchainDir = path.join(sdkDir, 'ndk', '27.2.12479018', 'build', 'cmake');
      fs.mkdirSync(sdkBinDir, { recursive: true });
      fs.mkdirSync(fakeYesDir, { recursive: true });
      fs.mkdirSync(ndkToolchainDir, { recursive: true });
      fs.writeFileSync(path.join(ndkToolchainDir, 'android.toolchain.cmake'), '# stub\n');

      const sdkManagerPath = path.join(sdkBinDir, 'sdkmanager');
      const githubEnv = path.join(tmpRoot, 'github_env');
      const githubPath = path.join(tmpRoot, 'github_path');

      const runStep = (opts: {
        sdkExitCode: number;
        ignoreSigpipe?: boolean;
        extraPathPrefix?: string;
      }) => {
        fs.writeFileSync(
          sdkManagerPath,
          `#!/usr/bin/env bash\nexit ${opts.sdkExitCode}\n`,
          { mode: 0o755 },
        );
        fs.writeFileSync(githubEnv, '');
        fs.writeFileSync(githubPath, '');
        const prefix = opts.ignoreSigpipe ? 'trap "" PIPE\n' : '';
        const pathEnv = opts.extraPathPrefix
          ? `${opts.extraPathPrefix}:${process.env.PATH ?? ''}`
          : process.env.PATH ?? '';
        return spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', `${prefix}${stepScript}`], {
          env: {
            ...process.env,
            PATH: pathEnv,
            ANDROID_HOME: sdkDir,
            GITHUB_ENV: githubEnv,
            GITHUB_PATH: githubPath,
          },
          encoding: 'utf8',
        });
      };

      // Syntax check with bash -n
      execFileSync('bash', ['-n', '-c', stepScript]);

      // 1. Default SIGPIPE (yes exits 141) with sdkmanager exiting 0 -> PASS
      const sigpipePass = runStep({ sdkExitCode: 0, ignoreSigpipe: false });
      assert.equal(sigpipePass.status, 0, `Expected pass on SIGPIPE: ${sigpipePass.stderr}`);
      assert.ok(fs.readFileSync(githubEnv, 'utf8').includes('ANDROID_NDK_HOME='));
      assert.ok(fs.readFileSync(githubPath, 'utf8').includes('/cmake/3.22.1/bin'));

      // 2. Ignored SIGPIPE (GNU yes prints Broken pipe and exits 1) with sdkmanager exiting 0 -> PASS
      const brokenPipePass = runStep({ sdkExitCode: 0, ignoreSigpipe: true });
      assert.equal(brokenPipePass.status, 0, `Expected pass on Broken pipe: ${brokenPipePass.stderr}`);

      // 3. sdkmanager exits nonzero (2) -> FAIL with exit code 2
      const sdkFail = runStep({ sdkExitCode: 2, ignoreSigpipe: true });
      assert.equal(sdkFail.status, 2, `Expected sdkmanager exit 2, got ${sdkFail.status}`);
      assert.match(sdkFail.stderr, /sdkmanager failed with exit code 2/);

      // 4. yes exits 1 WITHOUT Broken pipe while sdkmanager exits 0 -> FAIL
      const fakeYesPath = path.join(fakeYesDir, 'yes');
      fs.writeFileSync(fakeYesPath, '#!/usr/bin/env bash\necho "yes: unexpected failure" >&2\nexit 1\n', {
        mode: 0o755,
      });
      const unexpectedYesFail = runStep({ sdkExitCode: 0, extraPathPrefix: fakeYesDir });
      assert.equal(unexpectedYesFail.status, 1, `Expected unexpected yes failure, got ${unexpectedYesFail.status}`);
      assert.match(unexpectedYesFail.stderr, /yes exited unexpectedly with status 1/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
