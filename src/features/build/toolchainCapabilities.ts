import {
  TOOLCHAIN_TOOL_IDS,
  type BuildExecutionTarget,
  type BuildJobMode,
  type ToolchainToolId,
} from './buildContracts';

export type ToolchainEvidenceType =
  | 'OBSERVED_DEVICE'
  | 'OBSERVED_HOST'
  | 'IN_PROCESS_ENGINE'
  | 'STATIC_CONTRACT'
  | 'UNAVAILABLE';

export type ToolchainToolStatus =
  | 'VERIFIED_READY'
  | 'AVAILABLE_UNVERIFIED'
  | 'BLOCKED_DEPENDENCY'
  | 'UNSUPPORTED_PLATFORM';

export const FULL_APK_BUILD_REQUIRED_TOOLS: ReadonlyArray<ToolchainToolId> = [
  'apk_decode',
  'smali_assemble',
  'dex_verify',
  'resource_compile',
  'manifest_link',
  'zip_pack',
  'zip_align',
  'apk_sign',
  'signature_verify',
];

export interface ObservedToolProbe {
  toolId: ToolchainToolId;
  detected: boolean;
  verified: boolean;
  version?: string | null;
  executionTarget: BuildExecutionTarget;
  evidenceType: ToolchainEvidenceType;
  reason?: string;
}

export interface DeviceBuildEnvironment {
  platform: 'web' | 'android' | 'linux_host';
  sdkInt: number | null;
  release: string | null;
  supportedAbis: string[];
  availableStorageBytes: number | null;
  totalStorageBytes: number | null;
  estimatedRamMb: number | null;
  rootRequired: false;
  observedToolProbes: ObservedToolProbe[];
}

export interface ToolchainToolEntry {
  toolId: ToolchainToolId;
  status: ToolchainToolStatus;
  executionTarget: BuildExecutionTarget | null;
  version: string | null;
  evidenceType: ToolchainEvidenceType;
  reason: string;
}

export interface ToolchainCapabilityRegistry {
  platform: DeviceBuildEnvironment['platform'];
  assessedAtIso: string;
  rootRequired: false;
  requires16KbAlignment: boolean;
  tools: Record<ToolchainToolId, ToolchainToolEntry>;
  canExecuteFullLocalBuild: boolean;
  canExecuteHostWorkerBuild: boolean;
  summary: string;
}

export interface ApkBuildResourceEstimate {
  minFreeStorageBytes: number;
  recommendedStorageBytes: number;
  estimatedRamMb: number;
  requires16KbAlignment: boolean;
  warnings: string[];
}

export interface BuildFeasibilityReport {
  outcome: 'READY_LOCAL' | 'REQUIRES_HOST_WORKER' | 'BLOCKED';
  blockers: string[];
  warnings: string[];
  unsupportedCases: string[];
  recommendedTarget: BuildExecutionTarget | null;
}

export interface NativeCapabilitiesSnapshotLike {
  platform?: string;
  sdkInt?: number | null;
  release?: string | null;
  supportedAbis?: string[];
  canRequestPackageInstalls?: boolean | null;
  internalAvailableBytes?: number | null;
  internalTotalBytes?: number | null;
}

export interface NativeBuildToolchainProbeLike {
  sdkInt?: number | null;
  supportedAbis?: string[];
  availableBytes?: number | null;
  totalBytes?: number | null;
  maxHeapBytes?: number | null;
  availableProcessors?: number | null;
  canUseJavaZip?: boolean;
  localCompilerReady?: boolean;
  observedNativeTools?: Partial<Record<'aapt2' | 'smali' | 'baksmali' | 'apksig', boolean>>;
}

function isTrustworthyEvidence(
  platform: DeviceBuildEnvironment['platform'],
  evidenceType: ToolchainEvidenceType,
): boolean {
  if (platform === 'web') {
    return evidenceType === 'IN_PROCESS_ENGINE';
  }
  if (platform === 'android') {
    return evidenceType === 'OBSERVED_DEVICE' || evidenceType === 'IN_PROCESS_ENGINE';
  }
  return evidenceType === 'OBSERVED_HOST' || evidenceType === 'IN_PROCESS_ENGINE';
}

function defaultUnavailableReason(
  platform: DeviceBuildEnvironment['platform'],
  toolId: ToolchainToolId,
): string {
  if (platform === 'web') {
    return `${toolId} cannot execute natively inside a browser web sandbox.`;
  }
  return `${toolId} native artifact or runtime dependency is not bundled/verified on this device.`;
}

export function buildToolchainCapabilityRegistry(
  env: DeviceBuildEnvironment,
  nowIso = new Date().toISOString(),
): ToolchainCapabilityRegistry {
  const probeByTool = new Map<ToolchainToolId, ObservedToolProbe>();
  for (const probe of env.observedToolProbes) {
    probeByTool.set(probe.toolId, probe);
  }

  const tools = {} as Record<ToolchainToolId, ToolchainToolEntry>;

  for (const toolId of TOOLCHAIN_TOOL_IDS) {
    const probe = probeByTool.get(toolId);
    if (!probe || !isTrustworthyEvidence(env.platform, probe.evidenceType)) {
      tools[toolId] = {
        toolId,
        status: env.platform === 'web' ? 'UNSUPPORTED_PLATFORM' : 'BLOCKED_DEPENDENCY',
        executionTarget: null,
        version: null,
        evidenceType: 'UNAVAILABLE',
        reason: probe
          ? `Rejected untrusted ${probe.evidenceType} probe on platform "${env.platform}".`
          : defaultUnavailableReason(env.platform, toolId),
      };
      continue;
    }

    if (!probe.detected) {
      tools[toolId] = {
        toolId,
        status: env.platform === 'web' ? 'UNSUPPORTED_PLATFORM' : 'BLOCKED_DEPENDENCY',
        executionTarget: probe.executionTarget,
        version: probe.version ?? null,
        evidenceType: probe.evidenceType,
        reason: probe.reason ?? defaultUnavailableReason(env.platform, toolId),
      };
      continue;
    }

    tools[toolId] = {
      toolId,
      status: probe.verified ? 'VERIFIED_READY' : 'AVAILABLE_UNVERIFIED',
      executionTarget: probe.executionTarget,
      version: probe.version ?? null,
      evidenceType: probe.evidenceType,
      reason:
        probe.reason ??
        (probe.verified
          ? `${toolId} verified on ${probe.executionTarget}.`
          : `${toolId} detected on ${probe.executionTarget} but not yet runtime-verified.`),
    };
  }

  const canExecuteFullLocalBuild =
    env.platform === 'android' &&
    FULL_APK_BUILD_REQUIRED_TOOLS.every((id) => {
      const t = tools[id];
      return (
        t.status === 'VERIFIED_READY' &&
        (t.executionTarget === 'NATIVE_ANDROID_JVM' ||
          t.executionTarget === 'NATIVE_ANDROID_NDK')
      );
    });

  const canExecuteHostWorkerBuild =
    env.platform === 'linux_host' &&
    FULL_APK_BUILD_REQUIRED_TOOLS.every(
      (id) =>
        tools[id].status === 'VERIFIED_READY' &&
        tools[id].executionTarget === 'OPTIONAL_HOST_WORKER',
    );

  const summary = canExecuteFullLocalBuild
    ? 'All required local Android build tools verified.'
    : canExecuteHostWorkerBuild
      ? 'Full APK build requires the verified optional host worker.'
      : env.platform === 'web'
        ? 'Browser sandbox cannot run native Android compilers, signing, or installation.'
        : 'Local on-device compiler dependencies are incomplete; build remains blocked until verified.';

  return {
    platform: env.platform,
    assessedAtIso: nowIso,
    rootRequired: false,
    requires16KbAlignment: (env.sdkInt ?? 0) >= 35,
    tools,
    canExecuteFullLocalBuild,
    canExecuteHostWorkerBuild,
    summary,
  };
}

export function createCapabilityReportFromNativeSnapshot(
  cap: NativeCapabilitiesSnapshotLike,
  buildProbe?: NativeBuildToolchainProbeLike | null,
  nowIso = new Date().toISOString(),
): { env: DeviceBuildEnvironment; registry: ToolchainCapabilityRegistry } {
  const sdkInt = buildProbe?.sdkInt ?? cap.sdkInt ?? null;
  const supportedAbis = buildProbe?.supportedAbis ?? cap.supportedAbis ?? [];
  const availableStorageBytes = buildProbe?.availableBytes ?? cap.internalAvailableBytes ?? null;
  const totalStorageBytes = buildProbe?.totalBytes ?? cap.internalTotalBytes ?? null;
  const estimatedRamMb =
    buildProbe?.maxHeapBytes != null ? Math.floor(buildProbe.maxHeapBytes / (1024 * 1024)) : null;

  const nativeTools = buildProbe?.observedNativeTools ?? {};
  const observedToolProbes: ObservedToolProbe[] = [];

  if (buildProbe?.canUseJavaZip) {
    observedToolProbes.push({
      toolId: 'zip_pack',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
      reason: 'java.util.zip available on device; full APK packaging not yet runtime-verified.',
    });
    observedToolProbes.push({
      toolId: 'zip_align',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
      reason: 'Pure-JVM zipalign staged in ReaApkBuilderPlugin; pending device verification.',
    });
  }

  observedToolProbes.push({
    toolId: 'resource_compile',
    detected: Boolean(nativeTools.aapt2),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_NDK',
    evidenceType: 'OBSERVED_DEVICE',
    reason: nativeTools.aapt2
      ? 'aapt2 detected but unverified.'
      : 'Embedded aapt2 artifact is not bundled on-device.',
  });
  observedToolProbes.push({
    toolId: 'manifest_link',
    detected: Boolean(nativeTools.aapt2),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_NDK',
    evidenceType: 'OBSERVED_DEVICE',
    reason: nativeTools.aapt2
      ? 'aapt2 linker detected but unverified.'
      : 'Embedded aapt2 linker is not bundled on-device.',
  });
  observedToolProbes.push({
    toolId: 'smali_assemble',
    detected: Boolean(nativeTools.smali),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_JVM',
    evidenceType: 'OBSERVED_DEVICE',
    reason: nativeTools.smali
      ? 'smali detected but unverified.'
      : 'Embedded smali artifact is not bundled on-device.',
  });
  observedToolProbes.push({
    toolId: 'apk_decode',
    detected: Boolean(nativeTools.baksmali),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_JVM',
    evidenceType: 'OBSERVED_DEVICE',
    reason: nativeTools.baksmali
      ? 'baksmali detected but unverified.'
      : 'Embedded baksmali artifact is not bundled on-device.',
  });
  observedToolProbes.push({
    toolId: 'apk_sign',
    detected: Boolean(nativeTools.apksig),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_JVM',
    evidenceType: 'OBSERVED_DEVICE',
    reason: nativeTools.apksig
      ? 'apksig detected but unverified.'
      : 'Embedded apksig library is not bundled on-device.',
  });
  observedToolProbes.push({
    toolId: 'signature_verify',
    detected: Boolean(nativeTools.apksig),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_JVM',
    evidenceType: 'OBSERVED_DEVICE',
    reason: nativeTools.apksig
      ? 'apksig verifier detected but unverified.'
      : 'Cryptographic APK signature verifier is not bundled on-device.',
  });
  observedToolProbes.push({
    toolId: 'package_install',
    detected: Boolean(cap.canRequestPackageInstalls),
    verified: false,
    executionTarget: 'NATIVE_ANDROID_JVM',
    evidenceType: 'OBSERVED_DEVICE',
    reason: cap.canRequestPackageInstalls
      ? 'PackageInstaller permission granted; confirmation prompt still required.'
      : 'Unknown-sources install permission is required before installing.',
  });

  const env: DeviceBuildEnvironment = {
    platform: 'android',
    sdkInt,
    release: cap.release ?? null,
    supportedAbis,
    availableStorageBytes,
    totalStorageBytes,
    estimatedRamMb,
    rootRequired: false,
    observedToolProbes,
  };

  return {
    env,
    registry: buildToolchainCapabilityRegistry(env, nowIso),
  };
}

export function estimateApkBuildRequirements(input: {
  apkBytes: number;
  dexCount: number;
  editCount: number;
  isSplitSet: boolean;
  mode: BuildJobMode;
  sdkInt?: number | null;
}): ApkBuildResourceEstimate {
  const safeBytes = Math.max(0, input.apkBytes);
  const multiplier = input.mode === 'clean' ? 4 : 2.5;
  const splitExtra = input.isSplitSet ? 1.25 : 1;
  const overheadBytes = 128 * 1024 * 1024;
  const minFreeStorageBytes = Math.round(safeBytes * multiplier * splitExtra + overheadBytes);
  const recommendedStorageBytes = Math.round(minFreeStorageBytes * 1.5);
  const estimatedRamMb = Math.max(
    256,
    Math.round(192 + input.dexCount * 64 + input.editCount * 8 + safeBytes / (4 * 1024 * 1024)),
  );
  const requires16KbAlignment = (input.sdkInt ?? 0) >= 35;

  const warnings: string[] = [];
  if (safeBytes >= 200 * 1024 * 1024) {
    warnings.push('Large APK payload increases staging I/O and packaging memory pressure.');
  }
  if (input.dexCount >= 8) {
    warnings.push('Heavy multi-DEX count may cause heap exhaustion on constrained mobile JVMs.');
  }
  if (input.isSplitSet) {
    warnings.push('Split APK rebuild requires coherent package, versionCode, and signer across every split.');
  }
  if (requires16KbAlignment) {
    warnings.push('Android 15+ (API 35+) requires 16 KiB page alignment for uncompressed native .so libraries.');
  }

  return {
    minFreeStorageBytes,
    recommendedStorageBytes,
    estimatedRamMb,
    requires16KbAlignment,
    warnings,
  };
}

export function evaluateBuildFeasibility(
  registry: ToolchainCapabilityRegistry,
  requirements: ApkBuildResourceEstimate,
  env: DeviceBuildEnvironment,
): BuildFeasibilityReport {
  const blockers: string[] = [];
  const warnings = [...requirements.warnings];
  const unsupportedCases: string[] = [];

  if (
    env.availableStorageBytes !== null &&
    env.availableStorageBytes < requirements.minFreeStorageBytes
  ) {
    blockers.push(
      `Insufficient free storage: ${Math.floor(env.availableStorageBytes / (1024 * 1024))} MB available, ${Math.ceil(requirements.minFreeStorageBytes / (1024 * 1024))} MB required.`,
    );
  }
  if (env.estimatedRamMb !== null && env.estimatedRamMb < requirements.estimatedRamMb) {
    blockers.push(
      `Insufficient memory: ${env.estimatedRamMb} MB available, ${requirements.estimatedRamMb} MB estimated.`,
    );
  }

  for (const toolId of FULL_APK_BUILD_REQUIRED_TOOLS) {
    const entry = registry.tools[toolId];
    if (entry.status === 'UNSUPPORTED_PLATFORM') {
      unsupportedCases.push(`${toolId}: ${entry.reason}`);
    } else if (entry.status !== 'VERIFIED_READY') {
      blockers.push(`${toolId}: ${entry.reason}`);
    }
  }

  if (blockers.length === 0 && unsupportedCases.length === 0) {
    if (registry.canExecuteFullLocalBuild) {
      return {
        outcome: 'READY_LOCAL',
        blockers: [],
        warnings,
        unsupportedCases: [],
        recommendedTarget: 'NATIVE_ANDROID_JVM',
      };
    }
    if (registry.canExecuteHostWorkerBuild) {
      return {
        outcome: 'REQUIRES_HOST_WORKER',
        blockers: [],
        warnings,
        unsupportedCases: [],
        recommendedTarget: 'OPTIONAL_HOST_WORKER',
      };
    }
  }

  return {
    outcome: 'BLOCKED',
    blockers: blockers.length > 0 ? blockers : ['Required build tools are not verified on this platform.'],
    warnings,
    unsupportedCases,
    recommendedTarget: null,
  };
}
