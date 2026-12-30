/**
 * Truthful toolchain capability registry and build feasibility evaluator.
 * Never claims full local APK compilation inside web sandboxes or unverified Android runtimes.
 */

import {
  TOOLCHAIN_TOOL_IDS,
  type BuildJobMode,
  type ExecutionTarget,
  type ToolchainToolId,
} from './buildContracts';

export type ToolchainCapabilityStatus =
  | 'VERIFIED'
  | 'AVAILABLE_UNVERIFIED'
  | 'BLOCKED_DEPENDENCY'
  | 'UNSUPPORTED_PLATFORM';

export type EvidenceType =
  | 'OBSERVED_DEVICE'
  | 'OBSERVED_HOST'
  | 'IN_PROCESS_SELF_TEST'
  | 'STATIC_CONTRACT'
  | 'UNAVAILABLE';

export interface ObservedToolProbe {
  toolId: ToolchainToolId;
  detected: boolean;
  verified: boolean;
  version?: string | null;
  executionTarget: ExecutionTarget;
  evidenceType: EvidenceType;
  detail?: string;
}

export interface DeviceBuildEnvironment {
  platform: 'web' | 'android' | 'linux_host';
  sdkInt: number | null;
  release: string | null;
  supportedAbis: readonly string[];
  availableStorageBytes: number | null;
  totalStorageBytes: number | null;
  estimatedRamMb: number | null;
  rootRequired: boolean;
  observedToolProbes: readonly ObservedToolProbe[];
}

export interface ToolchainToolEntry {
  toolId: ToolchainToolId;
  status: ToolchainCapabilityStatus;
  executionTarget: ExecutionTarget;
  evidenceType: EvidenceType;
  version: string | null;
  detail: string;
}

export interface ToolchainCapabilityRegistry {
  platform: DeviceBuildEnvironment['platform'];
  sdkInt: number | null;
  checkedAtIso: string;
  rootRequired: boolean;
  requires16KbAlignment: boolean;
  canExecuteFullLocalBuild: boolean;
  canExecuteHostWorkerBuild: boolean;
  tools: Record<ToolchainToolId, ToolchainToolEntry>;
}

export const FULL_APK_BUILD_REQUIRED_TOOLS: readonly ToolchainToolId[] = [
  'zip_pack',
  'zip_align',
  'resource_compile',
  'manifest_link',
  'dex_verify',
  'smali_assemble',
  'apk_sign',
] as const;

export interface BuildRequirementEstimate {
  minFreeStorageBytes: number;
  estimatedRamMb: number;
  requires16KbAlignment: boolean;
  warnings: string[];
}

export interface BuildFeasibilityReport {
  outcome: 'READY_LOCAL' | 'REQUIRES_HOST_WORKER' | 'BLOCKED';
  blockers: string[];
  warnings: string[];
  unsupportedCases: string[];
  missingRequiredTools: ToolchainToolId[];
}

function isTrustworthyEvidence(
  platform: DeviceBuildEnvironment['platform'],
  evidenceType: EvidenceType,
): boolean {
  if (platform === 'web') return evidenceType === 'OBSERVED_HOST';
  return (
    evidenceType === 'OBSERVED_DEVICE' ||
    evidenceType === 'OBSERVED_HOST' ||
    evidenceType === 'IN_PROCESS_SELF_TEST'
  );
}

export function buildToolchainCapabilityRegistry(
  env: DeviceBuildEnvironment,
  checkedAtIso = new Date().toISOString(),
): ToolchainCapabilityRegistry {
  const probeById = new Map<ToolchainToolId, ObservedToolProbe>();
  for (const probe of env.observedToolProbes) {
    probeById.set(probe.toolId, probe);
  }

  const tools = {} as Record<ToolchainToolId, ToolchainToolEntry>;

  for (const toolId of TOOLCHAIN_TOOL_IDS) {
    const probe = probeById.get(toolId);
    if (
      env.platform === 'web' &&
      !(
        probe &&
        probe.detected &&
        probe.verified &&
        probe.executionTarget === 'OPTIONAL_HOST_WORKER' &&
        probe.evidenceType === 'OBSERVED_HOST'
      )
    ) {
      tools[toolId] = {
        toolId,
        status: 'UNSUPPORTED_PLATFORM',
        executionTarget: 'IN_PROCESS_JS',
        evidenceType: 'UNAVAILABLE',
        version: null,
        detail: 'Web browser sandbox cannot execute native Android build/signing/install binaries.',
      };
      continue;
    }
    if (!probe || !probe.detected || !isTrustworthyEvidence(env.platform, probe.evidenceType)) {
      tools[toolId] = {
        toolId,
        status: 'BLOCKED_DEPENDENCY',
        executionTarget:
          probe?.executionTarget ??
          (env.platform === 'linux_host' ? 'OPTIONAL_HOST_WORKER' : 'NATIVE_ANDROID_JVM'),
        evidenceType: probe?.evidenceType ?? 'UNAVAILABLE',
        version: null,
        detail: probe?.detail ?? `Required tool "${toolId}" is not installed or not verified.`,
      };
      continue;
    }

    tools[toolId] = {
      toolId,
      status: probe.verified ? 'VERIFIED' : 'AVAILABLE_UNVERIFIED',
      executionTarget: probe.executionTarget,
      evidenceType: probe.evidenceType,
      version: probe.version ?? null,
      detail: probe.detail ?? `Observed via ${probe.evidenceType}.`,
    };
  }

  const canExecuteFullLocalBuild =
    env.platform === 'android' &&
    FULL_APK_BUILD_REQUIRED_TOOLS.every(
      (id) =>
        tools[id].status === 'VERIFIED' &&
        (tools[id].executionTarget === 'NATIVE_ANDROID_JVM' ||
          tools[id].executionTarget === 'NATIVE_ANDROID_NDK' ||
          tools[id].executionTarget === 'IN_PROCESS_JS'),
    );

  const canExecuteHostWorkerBuild = FULL_APK_BUILD_REQUIRED_TOOLS.every(
    (id) =>
      tools[id].status === 'VERIFIED' &&
      (tools[id].executionTarget === 'OPTIONAL_HOST_WORKER' || env.platform === 'linux_host'),
  );

  return {
    platform: env.platform,
    sdkInt: env.sdkInt,
    checkedAtIso,
    rootRequired: false,
    requires16KbAlignment: (env.sdkInt ?? 0) >= 35,
    canExecuteFullLocalBuild,
    canExecuteHostWorkerBuild,
    tools,
  };
}

export interface NativeCapabilitiesSnapshotLike {
  platform: 'android' | 'web';
  sdkInt: number | null;
  release: string | null;
  supportedAbis: readonly string[];
  canRequestPackageInstalls: boolean;
  internalAvailableBytes: number | null;
  internalTotalBytes: number | null;
}

export interface NativeBuildProbeLike {
  sdkInt: number | null;
  supportedAbis: readonly string[];
  availableBytes: number | null;
  totalBytes: number | null;
  maxHeapBytes: number | null;
  availableProcessors: number | null;
  canUseJavaZip: boolean;
  localCompilerReady: boolean;
  observedNativeTools: {
    aapt2: boolean;
    smali: boolean;
    baksmali: boolean;
    apksig: boolean;
  };
}

export function createCapabilityReportFromNativeSnapshot(
  caps: NativeCapabilitiesSnapshotLike,
  probe: NativeBuildProbeLike,
  checkedAtIso = new Date().toISOString(),
): { env: DeviceBuildEnvironment; registry: ToolchainCapabilityRegistry } {
  const sdkInt = probe.sdkInt ?? caps.sdkInt ?? null;
  const supportedAbis = probe.supportedAbis.length > 0 ? probe.supportedAbis : caps.supportedAbis;
  const estimatedRamMb =
    typeof probe.maxHeapBytes === 'number' && probe.maxHeapBytes > 0
      ? Math.round(probe.maxHeapBytes / (1024 * 1024))
      : null;

  const observedToolProbes: ObservedToolProbe[] = [];
  if (caps.platform === 'android') {
    observedToolProbes.push({
      toolId: 'zip_pack',
      detected: probe.canUseJavaZip,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
      detail: probe.canUseJavaZip
        ? 'java.util.zip available (unverified for full APK packaging).'
        : 'java.util.zip unavailable.',
    });
    observedToolProbes.push({
      toolId: 'zip_align',
      detected: probe.canUseJavaZip,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'resource_compile',
      detected: probe.observedNativeTools.aapt2,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_NDK',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'manifest_link',
      detected: probe.observedNativeTools.aapt2,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_NDK',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'smali_assemble',
      detected: probe.observedNativeTools.smali,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'apk_sign',
      detected: probe.observedNativeTools.apksig,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'package_install',
      detected: caps.canRequestPackageInstalls,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
      detail: caps.canRequestPackageInstalls
        ? 'REQUEST_INSTALL_PACKAGES granted; confirmation prompt still required.'
        : 'Install-unknown-apps permission not granted.',
    });
  }

  const env: DeviceBuildEnvironment = {
    platform: caps.platform,
    sdkInt,
    release: caps.release,
    supportedAbis,
    availableStorageBytes: probe.availableBytes ?? caps.internalAvailableBytes ?? null,
    totalStorageBytes: probe.totalBytes ?? caps.internalTotalBytes ?? null,
    estimatedRamMb,
    rootRequired: false,
    observedToolProbes,
  };

  return {
    env,
    registry: buildToolchainCapabilityRegistry(env, checkedAtIso),
  };
}

export function estimateApkBuildRequirements(input: {
  apkBytes: number;
  dexCount: number;
  editCount: number;
  isSplitSet: boolean;
  mode: BuildJobMode;
  sdkInt?: number | null;
}): BuildRequirementEstimate {
  const safeBytes = Math.max(0, input.apkBytes);
  const multiplier = input.mode === 'clean' ? 4 : 2.5;
  const minFreeStorageBytes = Math.max(
    128 * 1024 * 1024,
    Math.round(safeBytes * multiplier + input.editCount * 1024 * 1024),
  );
  const estimatedRamMb = Math.max(
    256,
    Math.round(192 + input.dexCount * 64 + safeBytes / (4 * 1024 * 1024)),
  );
  const requires16KbAlignment = (input.sdkInt ?? 0) >= 35;
  const warnings: string[] = [];

  if (safeBytes >= 250 * 1024 * 1024) {
    warnings.push(
      `Large APK (${Math.round(safeBytes / (1024 * 1024))} MB) requires substantial scratch storage.`,
    );
  }
  if (input.dexCount >= 8) {
    warnings.push(`High multi-DEX count (${input.dexCount}) increases heap pressure during assembly.`);
  }
  if (input.isSplitSet) {
    warnings.push('Split APK set requires coherent package name, versionCode, and signer across splits.');
  }
  if (requires16KbAlignment) {
    warnings.push('Target/device API 35+ requires 16 KiB alignment for uncompressed native .so libraries.');
  }

  return {
    minFreeStorageBytes,
    estimatedRamMb,
    requires16KbAlignment,
    warnings,
  };
}

export function evaluateBuildFeasibility(
  registry: ToolchainCapabilityRegistry,
  requirements: BuildRequirementEstimate,
  env: DeviceBuildEnvironment,
): BuildFeasibilityReport {
  const blockers: string[] = [];
  const warnings = [...requirements.warnings];
  const unsupportedCases: string[] = [];
  const missingRequiredTools = FULL_APK_BUILD_REQUIRED_TOOLS.filter(
    (id) => registry.tools[id].status !== 'VERIFIED',
  );

  if (env.platform === 'web') {
    unsupportedCases.push(
      'Web browser sandbox cannot run aapt2, smali, baksmali, apksigner, or PackageInstaller.',
    );
    if (!registry.canExecuteHostWorkerBuild) {
      blockers.push('Full local APK compilation is unavailable in the browser sandbox.');
    }
  }

  if (
    typeof env.availableStorageBytes === 'number' &&
    env.availableStorageBytes < requirements.minFreeStorageBytes
  ) {
    blockers.push(
      `Insufficient free storage (${Math.round(env.availableStorageBytes / (1024 * 1024))} MB free; need ${Math.round(requirements.minFreeStorageBytes / (1024 * 1024))} MB).`,
    );
  }

  if (
    typeof env.estimatedRamMb === 'number' &&
    env.estimatedRamMb < requirements.estimatedRamMb
  ) {
    blockers.push(
      `Insufficient memory headroom (${env.estimatedRamMb} MB available; need ${requirements.estimatedRamMb} MB).`,
    );
  }

  if (blockers.length > 0) {
    return {
      outcome: 'BLOCKED',
      blockers,
      warnings,
      unsupportedCases,
      missingRequiredTools,
    };
  }

  if (registry.canExecuteFullLocalBuild) {
    return {
      outcome: 'READY_LOCAL',
      blockers: [],
      warnings,
      unsupportedCases,
      missingRequiredTools: [],
    };
  }

  if (registry.canExecuteHostWorkerBuild) {
    return {
      outcome: 'REQUIRES_HOST_WORKER',
      blockers: [],
      warnings,
      unsupportedCases,
      missingRequiredTools: [],
    };
  }

  return {
    outcome: 'BLOCKED',
    blockers: [
      `Missing verified required build tools: ${missingRequiredTools.join(', ')}.`,
    ],
    warnings,
    unsupportedCases,
    missingRequiredTools,
  };
}
