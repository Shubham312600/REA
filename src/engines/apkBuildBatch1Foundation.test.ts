import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CANONICAL_STAGE_MAP,
  HOST_REBUILD_STAGES,
  REBUILD_PIPELINE_STAGES,
  TOOLCHAIN_TOOL_IDS,
  createInitialBuildStageRecords,
  findForbiddenSecretKeys,
  getCanonicalStageSpec,
  isTerminalBuildStageStatus,
  listAllMappedHostStages,
  mapClientStageToHostStages,
  mapHostStageToClientStage,
  mapLifecycleStatusToLegacyStageStatus,
  validateBuildJobRecord,
  type BuildJobRecord,
} from '../features/apkBuild/buildContracts';
import {
  FULL_APK_BUILD_REQUIRED_TOOLS,
  buildToolchainCapabilityRegistry,
  createCapabilityReportFromNativeSnapshot,
  estimateApkBuildRequirements,
  evaluateBuildFeasibility,
  type DeviceBuildEnvironment,
} from '../features/apkBuild/toolchainCapabilities';

const SAMPLE_SHA256 = 'a'.repeat(64);
const SAMPLE_SHA256_B = 'b'.repeat(64);

function makeSampleJob(overrides: Partial<BuildJobRecord> = {}): BuildJobRecord {
  const now = '2026-12-30T00:00:00.000Z';
  return {
    jobId: 'job_batch1_001',
    projectId: 'proj_demo',
    sourceApkSha256: SAMPLE_SHA256,
    sourcePackageName: 'com.example.demo',
    mode: 'clean',
    targetFormat: 'single_apk',
    revisionIds: ['rev_1'],
    signingProfile: {
      profileId: 'prof_debug',
      label: 'Local Debug Key',
      kind: 'DEBUG_TEST',
      certSha256: SAMPLE_SHA256_B,
      keyCustody: 'ANDROID_KEYSTORE',
    },
    executionTarget: 'NATIVE_ANDROID_JVM',
    status: 'queued',
    currentStage: 'VALIDATE_PROJECT',
    stages: createInitialBuildStageRecords('job_batch1_001', now),
    artifacts: [],
    createdAtIso: now,
    updatedAtIso: now,
    cancelledByUser: false,
    verificationReport: null,
    outputMetadata: null,
    failureSummary: null,
    ...overrides,
  };
}

describe('APK Build Batch 1: Unified Contracts & Canonical Stage Map', () => {
  it('maps all 10 client stages and all 8 host stages bidirectionally with zero orphans', () => {
    assert.equal(REBUILD_PIPELINE_STAGES.length, 10);
    assert.equal(HOST_REBUILD_STAGES.length, 8);

    const mappedHostStages = listAllMappedHostStages();
    assert.deepEqual([...mappedHostStages].sort(), [...HOST_REBUILD_STAGES].sort());

    for (const clientStage of REBUILD_PIPELINE_STAGES) {
      const spec = getCanonicalStageSpec(clientStage);
      assert.equal(spec.clientStage, clientStage);
      assert.ok(spec.mandatoryVerification.length > 10);
      for (const hostStage of mapClientStageToHostStages(clientStage)) {
        assert.equal(mapHostStageToClientStage(hostStage), clientStage);
      }
    }

    assert.deepEqual(mapClientStageToHostStages('RECONSTRUCT_STAGING'), [
      'DECODE_AND_STAGE',
      'APPLY_EDITS',
    ]);
    assert.deepEqual(mapClientStageToHostStages('COMPILE_RESOURCES'), ['REBUILD_RESOURCES']);
    assert.deepEqual(mapClientStageToHostStages('ASSEMBLE_SMALI'), ['ASSEMBLE_DEX']);
    assert.deepEqual(mapClientStageToHostStages('ALIGN_APK'), ['ZIPALIGN']);
    assert.deepEqual(mapClientStageToHostStages('VALIDATE_PROJECT'), []);
    assert.deepEqual(mapClientStageToHostStages('VALIDATE_EDITS'), []);
    assert.deepEqual(mapClientStageToHostStages('COMPARE_AND_REPORT'), []);

    // Verify canonical host stage names match server/rebuild/hostServer.ts
    const hostSrc = readFileSync('server/rebuild/hostServer.ts', 'utf8');
    for (const hostStage of HOST_REBUILD_STAGES) {
      assert.match(hostSrc, new RegExp(`'${hostStage}'`), `hostServer.ts missing ${hostStage}`);
    }

    // SIGN_APK must not be blindly resumable
    assert.equal(CANONICAL_STAGE_MAP.SIGN_APK.resumable, false);
  });

  it('validates BuildJobRecord, forbids fake succeeded stages, and rejects secret/shell keys', () => {
    const cleanJob = makeSampleJob();
    const okResult = validateBuildJobRecord(cleanJob);
    assert.equal(okResult.ok, true);
    assert.equal(okResult.errors.length, 0);

    // Stage marked succeeded without verificationPassed=true must fail validation
    const unverifiedStages = createInitialBuildStageRecords('job_batch1_001');
    unverifiedStages[0] = {
      ...unverifiedStages[0],
      status: 'succeeded',
      verificationPassed: false,
      outputDigestSha256: SAMPLE_SHA256_B,
    };
    const unverifiedResult = validateBuildJobRecord(makeSampleJob({ stages: unverifiedStages }));
    assert.equal(unverifiedResult.ok, false);
    assert.match(unverifiedResult.errors.join(' '), /verificationPassed=true/);

    // Recursive secret/shell key detection
    const leakyJob = makeSampleJob({
      signingProfile: {
        profileId: 'prof_leak',
        label: 'Leaky',
        kind: 'RELEASE',
        certSha256: null,
        keyCustody: 'EPHEMERAL_USER_PROMPT',
        // @ts-expect-error deliberate secret-hygiene negative test
        storePassword: 'not-allowed-value',
      },
    });
    const leakPaths = findForbiddenSecretKeys(leakyJob);
    assert.ok(leakPaths.some((p) => p.endsWith('.storePassword')));
    const leakResult = validateBuildJobRecord(leakyJob);
    assert.equal(leakResult.ok, false);
    assert.ok(leakResult.forbiddenKeyPaths.length > 0);
  });

  it('maps lifecycle statuses to legacy RebuildStageStatus consistently', () => {
    assert.equal(mapLifecycleStatusToLegacyStageStatus('queued'), 'PENDING');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('preparing'), 'PENDING');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('running'), 'RUNNING');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('recovering'), 'RUNNING');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('succeeded'), 'SUCCEEDED');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('failed'), 'FAILED');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('cancelled'), 'CANCELLED');
    assert.equal(mapLifecycleStatusToLegacyStageStatus('skipped'), 'SKIPPED');

    assert.equal(isTerminalBuildStageStatus('succeeded'), true);
    assert.equal(isTerminalBuildStageStatus('failed'), true);
    assert.equal(isTerminalBuildStageStatus('cancelled'), true);
    assert.equal(isTerminalBuildStageStatus('skipped'), true);
    assert.equal(isTerminalBuildStageStatus('running'), false);
    assert.equal(isTerminalBuildStageStatus('recovering'), false);
  });
});

describe('APK Build Batch 1: Truthful Capability Registry & Feasibility', () => {
  it('never claims full local build readiness in web sandbox and rejects spoofed native probes', () => {
    const webEnv: DeviceBuildEnvironment = {
      platform: 'web',
      sdkInt: null,
      release: null,
      supportedAbis: [],
      availableStorageBytes: 1024 * 1024 * 1024,
      totalStorageBytes: 4 * 1024 * 1024 * 1024,
      estimatedRamMb: 2048,
      rootRequired: false,
      observedToolProbes: [
        {
          toolId: 'resource_compile',
          detected: true,
          verified: true,
          executionTarget: 'NATIVE_ANDROID_NDK',
          evidenceType: 'STATIC_CONTRACT',
        },
      ],
    };

    const registry = buildToolchainCapabilityRegistry(webEnv, '2026-12-30T00:00:00.000Z');
    assert.equal(registry.canExecuteFullLocalBuild, false);
    assert.equal(registry.rootRequired, false);
    assert.equal(registry.tools.resource_compile.status, 'UNSUPPORTED_PLATFORM');
    assert.equal(registry.tools.manifest_link.status, 'UNSUPPORTED_PLATFORM');
    assert.equal(registry.tools.apk_sign.status, 'UNSUPPORTED_PLATFORM');
    assert.equal(registry.tools.package_install.status, 'UNSUPPORTED_PLATFORM');

    const req = estimateApkBuildRequirements({
      apkBytes: 25 * 1024 * 1024,
      dexCount: 2,
      editCount: 3,
      isSplitSet: false,
      mode: 'clean',
    });
    const feasibility = evaluateBuildFeasibility(registry, req, webEnv);
    assert.equal(feasibility.outcome, 'BLOCKED');
    assert.ok(feasibility.unsupportedCases.length > 0);
  });

  it('reports truthful Android capability states across API 31–36 and ABIs', () => {
    for (const [sdkInt, abi] of [
      [31, 'armeabi-v7a'],
      [33, 'arm64-v8a'],
      [35, 'arm64-v8a'],
      [36, 'x86_64'],
    ] as const) {
      const { env, registry } = createCapabilityReportFromNativeSnapshot(
        {
          platform: 'android',
          sdkInt,
          release: String(sdkInt - 19),
          supportedAbis: [abi],
          canRequestPackageInstalls: sdkInt >= 33,
          internalAvailableBytes: 2 * 1024 * 1024 * 1024,
          internalTotalBytes: 64 * 1024 * 1024 * 1024,
        },
        {
          sdkInt,
          supportedAbis: [abi],
          availableBytes: 2 * 1024 * 1024 * 1024,
          totalBytes: 64 * 1024 * 1024 * 1024,
          maxHeapBytes: 512 * 1024 * 1024,
          availableProcessors: 8,
          canUseJavaZip: true,
          localCompilerReady: false,
          observedNativeTools: {
            aapt2: false,
            smali: false,
            baksmali: false,
            apksig: false,
          },
        },
      );

      assert.equal(env.platform, 'android');
      assert.equal(registry.rootRequired, false);
      assert.equal(registry.requires16KbAlignment, sdkInt >= 35);
      // zip_pack detected via java.util.zip is AVAILABLE_UNVERIFIED (never blindly VERIFIED)
      assert.equal(registry.tools.zip_pack.status, 'AVAILABLE_UNVERIFIED');
      assert.equal(registry.tools.resource_compile.status, 'BLOCKED_DEPENDENCY');
      assert.equal(registry.tools.smali_assemble.status, 'BLOCKED_DEPENDENCY');
      assert.equal(registry.tools.apk_sign.status, 'BLOCKED_DEPENDENCY');
      assert.equal(registry.canExecuteFullLocalBuild, false);
      assert.equal(
        registry.tools.package_install.status,
        sdkInt >= 33 ? 'AVAILABLE_UNVERIFIED' : 'BLOCKED_DEPENDENCY',
      );
    }
  });

  it('returns REQUIRES_HOST_WORKER when only optional host worker tools are verified', () => {
    const hostEnv: DeviceBuildEnvironment = {
      platform: 'linux_host',
      sdkInt: 35,
      release: '15',
      supportedAbis: ['x86_64'],
      availableStorageBytes: 10 * 1024 * 1024 * 1024,
      totalStorageBytes: 50 * 1024 * 1024 * 1024,
      estimatedRamMb: 8192,
      rootRequired: false,
      observedToolProbes: FULL_APK_BUILD_REQUIRED_TOOLS.map((toolId) => ({
        toolId,
        detected: true,
        verified: true,
        version: 'verified-test',
        executionTarget: 'OPTIONAL_HOST_WORKER' as const,
        evidenceType: 'OBSERVED_HOST' as const,
      })),
    };

    const registry = buildToolchainCapabilityRegistry(hostEnv);
    assert.equal(registry.canExecuteFullLocalBuild, false);
    assert.equal(registry.canExecuteHostWorkerBuild, true);

    const req = estimateApkBuildRequirements({
      apkBytes: 40 * 1024 * 1024,
      dexCount: 3,
      editCount: 5,
      isSplitSet: false,
      mode: 'incremental',
      sdkInt: 35,
    });
    const feasibility = evaluateBuildFeasibility(registry, req, hostEnv);
    assert.equal(feasibility.outcome, 'REQUIRES_HOST_WORKER');
    assert.equal(feasibility.blockers.length, 0);
  });

  it('flags low storage, huge multi-DEX heap pressure, and split-set warnings accurately', () => {
    const req = estimateApkBuildRequirements({
      apkBytes: 600 * 1024 * 1024,
      dexCount: 16,
      editCount: 20,
      isSplitSet: true,
      mode: 'clean',
      sdkInt: 35,
    });
    assert.equal(req.requires16KbAlignment, true);
    assert.ok(req.minFreeStorageBytes > 2 * 1024 * 1024 * 1024);
    assert.ok(req.warnings.some((w) => w.includes('Large APK')));
    assert.ok(req.warnings.some((w) => w.includes('multi-DEX')));
    assert.ok(req.warnings.some((w) => w.includes('Split APK')));
    assert.ok(req.warnings.some((w) => w.includes('16 KiB')));

    const env: DeviceBuildEnvironment = {
      platform: 'android',
      sdkInt: 35,
      release: '15',
      supportedAbis: ['arm64-v8a'],
      availableStorageBytes: 256 * 1024 * 1024,
      totalStorageBytes: 64 * 1024 * 1024 * 1024,
      estimatedRamMb: 256,
      rootRequired: false,
      observedToolProbes: [],
    };
    const feasibility = evaluateBuildFeasibility(buildToolchainCapabilityRegistry(env), req, env);
    assert.equal(feasibility.outcome, 'BLOCKED');
    assert.ok(feasibility.blockers.some((b) => b.includes('Insufficient free storage')));
    assert.ok(feasibility.blockers.some((b) => b.includes('Insufficient memory')));
    assert.equal(TOOLCHAIN_TOOL_IDS.length, 10);
  });
});

describe('APK Build Batch 1: ReaCapabilitiesPlugin.kt Hygiene', () => {
  it('exposes getBuildToolchainProbe honestly without shell/exec calls or root privileges', () => {
    const src = readFileSync('native/android/plugins/ReaCapabilitiesPlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    assert.match(codeOnly, /put\("pluginVersion", "1\.4\.0"\)/);
    assert.match(codeOnly, /@PluginMethod\s+fun getBuildToolchainProbe\(/);
    assert.match(codeOnly, /put\("getBuildToolchainProbe"\)/);
    assert.match(codeOnly, /put\("requires16KbAlignment", Build\.VERSION\.SDK_INT >= 35\)/);
    assert.match(codeOnly, /val dexAndSignReady = zipPresent && smaliPresent && baksmaliPresent && apksigPresent/);
    assert.match(codeOnly, /val localCompilerReady = dexAndSignReady && aapt2Verified/);
    assert.match(codeOnly, /put\("localCompilerReady", localCompilerReady\)/);
    assert.match(codeOnly, /put\("rootRequired", false\)/);
    assert.match(codeOnly, /put\("evidenceType", "OBSERVED_DEVICE"\)/);
    assert.equal(/ProcessBuilder|Runtime\.getRuntime\(\)\.exec|QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE/.test(codeOnly), false);
  });
});
