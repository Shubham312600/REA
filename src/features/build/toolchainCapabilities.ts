/**
 * Truthful toolchain capability registry & build feasibility evaluator.
 *
 * Pure, browser- and Node-safe module. Never claims desktop binaries run in web
 * sandboxes or Android without verified probe evidence.
 */

import { TOOLCHAIN_TOOL_IDS, type ToolchainToolId } from './buildContracts';

export const FULL_APK_BUILD_REQUIRED_TOOLS: ReadonlyArray<ToolchainToolId> = [
  'zip_pack',
  'zip_align',
  'dex_verify',
  'smali_assemble',
  'resource_compile',
  'manifest_link',
  'apk_sign',
  'apk_verify',
];

export type CapabilityExecutionTarget =
  | 'IN_PROCESS_JS'
  | 'NATIVE_ANDROID_JVM'
  | 'NATIVE_ANDROID_NDK'
  | 'OPTIONAL_HOST_WORKER';

export type CapabilityStatus =
  | 'VERIFIED'
  | 'AVAILABLE_UNVERIFIED'
  | 'BLOCKED_DEPENDENCY'
  | 'UNSUPPORTED_PLATFORM';

export interface ObservedToolProbe {
  toolId: ToolchainToolId;
  detected: boolean;
  verified: boolean;
  version?: string | null;
  executionTarget: CapabilityExecutionTarget;
  evidenceType: 'OBSERVED_DEVICE' | 'OBSERVED_HOST' | 'STATIC_CONTRACT';
}

export interface DeviceBuildEnvironment {
  platform: 'android' | 'web' | 'linux_host' | 'unknown';
  sdkInt: number | null;
  release: string | null;
  supportedAbis: ReadonlyArray<string>;
  availableStorageBytes: number | null;
  totalStorageBytes: number | null;
  estimatedRamMb: number | null;
  rootRequired: false;
  observedToolProbes: ReadonlyArray<ObservedToolProbe>;
}

export interface ToolCapabilityEntry {
  toolId: ToolchainToolId;
  status: CapabilityStatus;
  executionTarget: CapabilityExecutionTarget | null;
  version: string | null;
  evidenceType: ObservedToolProbe['evidenceType'] | null;
  detail: string;
}

export interface ToolchainCapabilityRegistry {
  platform: DeviceBuildEnvironment['platform'];
  sdkInt: number | null;
  requires16KbAlignment: boolean;
  rootRequired: false;
  canExecuteFullLocalBuild: boolean;
  canExecuteHostWorkerBuild: boolean;
  tools: Record<ToolchainToolId, ToolCapabilityEntry>;
  evaluatedAtIso: string;
}

export interface ApkBuildRequirementsInput {
  apkBytes: number;
  dexCount: number;
  editCount: number;
  isSplitSet: boolean;
  mode: 'clean' | 'incremental';
  sdkInt?: number | null;
}

export interface ApkBuildRequirements {
  minFreeStorageBytes: number;
  estimatedRamMb: number;
  requires16KbAlignment: boolean;
  warnings: string[];
}

export interface BuildFeasibilityResult {
  outcome: 'LOCAL_READY' | 'REQUIRES_HOST_WORKER' | 'BLOCKED';
  blockers: string[];
  unsupportedCases: string[];
  warnings: string[];
}

export interface NativeCapabilitiesSnapshotLike {
  platform: 'android' | 'web';
  sdkInt: number | null;
  release: string | null;
  supportedAbis: ReadonlyArray<string>;
  canRequestPackageInstalls?: boolean;
  internalAvailableBytes?: number | null;
  internalTotalBytes?: number | null;
}

export interface NativeToolchainProbeLike {
  sdkInt: number;
  supportedAbis: ReadonlyArray<string>;
  availableBytes: number;
  totalBytes: number;
  maxHeapBytes: number;
  availableProcessors: number;
  canUseJavaZip: boolean;
  localCompilerReady: boolean;
  observedNativeTools: Partial<Record<'aapt2' | 'smali' | 'baksmali' | 'apksig', boolean>>;
}

export function buildToolchainCapabilityRegistry(
  env: DeviceBuildEnvironment,
  evaluatedAtIso: string = new Date().toISOString(),
): ToolchainCapabilityRegistry {
  const probeByTool = new Map<ToolchainToolId, ObservedToolProbe>();
  for (const probe of env.observedToolProbes) {
    probeByTool.set(probe.toolId, probe);
  }

  const tools = {} as Record<ToolchainToolId, ToolCapabilityEntry>;
  const isWebOrUnknown = env.platform === 'web' || env.platform === 'unknown';

  for (const toolId of TOOLCHAIN_TOOL_IDS) {
    const probe = probeByTool.get(toolId);

    if (isWebOrUnknown) {
      tools[toolId] = {
        toolId,
        status: 'UNSUPPORTED_PLATFORM',
        executionTarget: null,
        version: null,
        evidenceType: null,
        detail: 'Native Android compiler/linker/signing tools are unsupported in web/sandbox environments.',
      };
      continue;
    }

    if (probe && probe.detected) {
      if (probe.evidenceType === 'STATIC_CONTRACT') {
        tools[toolId] = {
          toolId,
          status: 'BLOCKED_DEPENDENCY',
          executionTarget: probe.executionTarget,
          version: probe.version ?? null,
          evidenceType: probe.evidenceType,
          detail: 'Static contract alone cannot prove runtime toolchain availability.',
        };
      } else if (probe.verified && probe.evidenceType === 'OBSERVED_HOST') {
        tools[toolId] = {
          toolId,
          status: 'VERIFIED',
          executionTarget: probe.executionTarget,
          version: probe.version ?? null,
          evidenceType: probe.evidenceType,
          detail: 'Verified on isolated optional host worker.',
        };
      } else if (probe.verified && probe.evidenceType === 'OBSERVED_DEVICE') {
        tools[toolId] = {
          toolId,
          status: 'VERIFIED',
          executionTarget: probe.executionTarget,
          version: probe.version ?? null,
          evidenceType: probe.evidenceType,
          detail: 'Verified locally on Android device.',
        };
      } else {
        tools[toolId] = {
          toolId,
          status: 'AVAILABLE_UNVERIFIED',
          executionTarget: probe.executionTarget,
          version: probe.version ?? null,
          evidenceType: probe.evidenceType,
          detail: 'Detected in runtime environment; end-to-end verification pending.',
        };
      }
      continue;
    }

    tools[toolId] = {
      toolId,
      status: 'BLOCKED_DEPENDENCY',
      executionTarget: null,
      version: null,
      evidenceType: null,
      detail: `Required tool "${toolId}" is not installed or bundled in this environment.`,
    };
  }

  const canExecuteFullLocalBuild = FULL_APK_BUILD_REQUIRED_TOOLS.every((id) => {
    const t = tools[id];
    return t.status === 'VERIFIED' && t.executionTarget !== 'OPTIONAL_HOST_WORKER';
  });

  const canExecuteHostWorkerBuild =
    !canExecuteFullLocalBuild &&
    FULL_APK_BUILD_REQUIRED_TOOLS.every(
      (id) => tools[id].status === 'VERIFIED' && tools[id].executionTarget === 'OPTIONAL_HOST_WORKER',
    );

  return {
    platform: env.platform,
    sdkInt: env.sdkInt,
    requires16KbAlignment: (env.sdkInt ?? 0) >= 35,
    rootRequired: false,
    canExecuteFullLocalBuild,
    canExecuteHostWorkerBuild,
    tools,
    evaluatedAtIso,
  };
}

export function createCapabilityReportFromNativeSnapshot(
  snapshot: NativeCapabilitiesSnapshotLike,
  probe: NativeToolchainProbeLike,
): { env: DeviceBuildEnvironment; registry: ToolchainCapabilityRegistry } {
  const observedToolProbes: ObservedToolProbe[] = [];

  if (probe.canUseJavaZip) {
    observedToolProbes.push({
      toolId: 'zip_pack',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'zip_align',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  if (snapshot.canRequestPackageInstalls) {
    observedToolProbes.push({
      toolId: 'package_install',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  if (probe.observedNativeTools.aapt2) {
    observedToolProbes.push({
      toolId: 'resource_compile',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_NDK',
      evidenceType: 'OBSERVED_DEVICE',
    });
    observedToolProbes.push({
      toolId: 'manifest_link',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_NDK',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  if (probe.observedNativeTools.smali) {
    observedToolProbes.push({
      toolId: 'smali_assemble',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  if (probe.observedNativeTools.baksmali) {
    observedToolProbes.push({
      toolId: 'baksmali_disassemble',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  if (probe.observedNativeTools.apksig) {
    observedToolProbes.push({
      toolId: 'apk_sign',
      detected: true,
      verified: false,
      executionTarget: 'NATIVE_ANDROID_JVM',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  const env: DeviceBuildEnvironment = {
    platform: snapshot.platform,
    sdkInt: probe.sdkInt ?? snapshot.sdkInt,
    release: snapshot.release,
    supportedAbis: probe.supportedAbis.length > 0 ? probe.supportedAbis : snapshot.supportedAbis,
    availableStorageBytes: probe.availableBytes ?? snapshot.internalAvailableBytes ?? null,
    totalStorageBytes: probe.totalBytes ?? snapshot.internalTotalBytes ?? null,
    estimatedRamMb: Math.max(0, Math.floor(probe.maxHeapBytes / (1024 * 1024))),
    rootRequired: false,
    observedToolProbes,
  };

  const registry = buildToolchainCapabilityRegistry(env);
  return { env, registry };
}

export function estimateApkBuildRequirements(
  input: ApkBuildRequirementsInput,
): ApkBuildRequirements {
  const safeBytes = Math.max(0, input.apkBytes);
  const multiplier = input.mode === 'clean' ? 4 : 2.5;
  const dexOverheadBytes = Math.max(0, input.dexCount) * 8 * 1024 * 1024;
  const minFreeStorageBytes = Math.ceil(safeBytes * multiplier + dexOverheadBytes);
  const estimatedRamMb = Math.max(
    256,
    Math.ceil(safeBytes / (2 * 1024 * 1024) + input.dexCount * 32 + input.editCount * 8),
  );
  const requires16KbAlignment = (input.sdkInt ?? 0) >= 35;

  const warnings: string[] = [];
  if (safeBytes >= 250 * 1024 * 1024) {
    warnings.push('Large APK archive detected; staging and packaging require extra free storage.');
  }
  if (input.dexCount >= 10) {
    warnings.push('High multi-DEX count detected; assembly may encounter heap pressure.');
  }
  if (input.isSplitSet) {
    warnings.push('Split APK set detected; all splits must share package name, versionCode, and signing identity.');
  }
  if (requires16KbAlignment) {
    warnings.push('Target Android API 35+ requires 16 KiB page alignment for uncompressed native .so libraries.');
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
  requirements: ApkBuildRequirements,
  env: DeviceBuildEnvironment,
): BuildFeasibilityResult {
  const blockers: string[] = [];
  const unsupportedCases: string[] = [];
  const warnings: string[] = [...requirements.warnings];

  if (
    env.availableStorageBytes !== null &&
    env.availableStorageBytes < requirements.minFreeStorageBytes
  ) {
    blockers.push(
      `Insufficient free storage: ${env.availableStorageBytes} bytes available, ${requirements.minFreeStorageBytes} bytes recommended.`,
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
      unsupportedCases.push(`${toolId}: ${entry.detail}`);
    }
  }

  if (blockers.length > 0 || unsupportedCases.length > 0) {
    return {
      outcome: 'BLOCKED',
      blockers,
      unsupportedCases,
      warnings,
    };
  }

  if (registry.canExecuteFullLocalBuild) {
    return {
      outcome: 'LOCAL_READY',
      blockers,
      unsupportedCases,
      warnings,
    };
  }

  if (registry.canExecuteHostWorkerBuild) {
    return {
      outcome: 'REQUIRES_HOST_WORKER',
      blockers,
      unsupportedCases,
      warnings,
    };
  }

  for (const toolId of FULL_APK_BUILD_REQUIRED_TOOLS) {
    const entry = registry.tools[toolId];
    if (entry.status !== 'VERIFIED') {
      blockers.push(`${toolId} is ${entry.status}: ${entry.detail}`);
    }
  }

  return {
    outcome: 'BLOCKED',
    blockers,
    unsupportedCases,
    warnings,
  };
}
