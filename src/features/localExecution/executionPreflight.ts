/**
 * APK, split-coherence, storage, SDK, ABI, signer, RAM, battery, and thermal
 * preflight engine for the REA Local Android Execution Engine.
 *
 * Truthfulness rules:
 * - Strictly distinguishes total/available device RAM from REA JVM heap and process memory.
 * - Never claims access to arbitrary process memory or recommends auto-uninstalling user apps.
 * - Flags unsupported archive formats honestly while preserving static inspection.
 */

import {
  isValidAndroidPackageName,
  type ExecutionEvidenceType,
} from './executionContracts';
import {
  createLocalExecutionError,
  type LocalExecutionReasonCode,
} from './executionErrorModel';

export const MAX_SPLIT_APK_COUNT = 64;
export const DEFAULT_EXTRACTION_MULTIPLIER = 2.5;
export const DEFAULT_SAFETY_MARGIN_BYTES = 128 * 1024 * 1024; // 128 MiB
export const DEFAULT_LOW_BATTERY_PERCENT = 15;
export const DEFAULT_LOW_RAM_BYTES = 512 * 1024 * 1024; // 512 MiB
export const DEFAULT_LOW_RAM_FRACTION = 0.15;

export type PreflightArchiveFormat = 'APK' | 'APKS' | 'XAPK' | 'SPLIT_SET' | 'UNKNOWN';
export type PreflightCheckStatus = 'PASS' | 'WARN' | 'BLOCK';
export type PreflightOverallStatus = 'READY' | 'READY_WITH_WARNINGS' | 'BLOCKED';
export type ThermalStatus =
  | 'NONE'
  | 'LIGHT'
  | 'MODERATE'
  | 'SEVERE'
  | 'CRITICAL'
  | 'EMERGENCY'
  | 'SHUTDOWN'
  | 'UNKNOWN';

export interface PreflightArtifactEntry {
  relativePath: string;
  sizeBytes: number;
  sha256: string | null;
  expectedSha256?: string | null;
  packageName: string | null;
  versionCode: number | null;
  versionName: string | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  abis: string[];
  signingCertSha256: string | null;
  isBaseSplit: boolean;
  format: PreflightArchiveFormat;
}

export interface InstalledTargetSummary {
  packageName: string;
  versionCode: number | null;
  signingCertSha256: string | null;
}

export interface PreflightDeviceSnapshot {
  androidSdk: number | null;
  supportedAbis: string[];
  freeInternalStorageBytes: number | null;
  /** Distinct device-wide metrics (never labelled as REA usage). */
  totalDeviceRamBytes: number | null;
  availableDeviceRamBytes: number | null;
  lowMemory: boolean | null;
  /** Distinct REA process/JVM metrics. */
  reaHeapUsedBytes: number | null;
  reaHeapMaxBytes: number | null;
  reaProcessMemoryBytes: number | null;
  batteryPercent: number | null;
  isCharging: boolean | null;
  thermalStatus: ThermalStatus;
  installerAvailable: boolean | null;
  unknownSourcesAllowed: boolean | null;
  installedTarget?: InstalledTargetSummary | null;
}

export interface PreflightPolicy {
  extractionMultiplier?: number;
  safetyMarginBytes?: number;
  maxSplitCount?: number;
  lowBatteryPercent?: number;
  lowAvailableRamBytes?: number;
  lowAvailableRamFraction?: number;
}

export interface PreflightCheckResult {
  id: string;
  status: PreflightCheckStatus;
  reasonCode: LocalExecutionReasonCode;
  safeMessage: string;
  recommendedAction: string;
  requiresUserAction: boolean;
  evidenceType: ExecutionEvidenceType;
}

export interface PreflightStorageEstimate {
  apkTotalBytes: number;
  estimatedExtractionBytes: number;
  safetyMarginBytes: number;
  requiredBytes: number;
  freeInternalStorageBytes: number | null;
  deficitBytes: number;
}

export interface PreflightResourceSummary {
  totalDeviceRamBytes: number | null;
  availableDeviceRamBytes: number | null;
  lowMemory: boolean | null;
  reaHeapUsedBytes: number | null;
  reaHeapMaxBytes: number | null;
  reaProcessMemoryBytes: number | null;
  batteryPercent: number | null;
  isCharging: boolean | null;
  thermalStatus: ThermalStatus;
}

export interface PreflightResourcePolicy {
  recommendedCaptureFps: number;
  pauseNonEssentialWorkers: boolean;
  shouldWarnUser: boolean;
}

export interface ExecutionPreflightReport {
  overallStatus: PreflightOverallStatus;
  canProceed: boolean;
  requiresUserAction: boolean;
  targetPackage: string | null;
  splitCount: number;
  checks: PreflightCheckResult[];
  storage: PreflightStorageEstimate;
  resources: PreflightResourceSummary;
  recommendedPolicy: PreflightResourcePolicy;
  checkedAt: string;
  evidenceType: ExecutionEvidenceType;
}

const SHA256_RE = /^[a-f0-9]{64}$/i;
const SAFE_RELATIVE_PATH_RE = /^[A-Za-z0-9._\-/]+$/;

function normalizeDigest(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/:/g, '').trim().toLowerCase();
  return SHA256_RE.test(cleaned) ? cleaned : null;
}

function isSafeRelativePath(raw: string): boolean {
  if (!raw || raw.startsWith('/') || raw.includes('\\') || raw.includes('..')) return false;
  return SAFE_RELATIVE_PATH_RE.test(raw);
}

export function formatStorageBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return 'Unknown';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function computePreflightStorageEstimate(
  artifacts: PreflightArtifactEntry[],
  freeInternalStorageBytes: number | null,
  policy: PreflightPolicy = {},
): PreflightStorageEstimate {
  const multiplier = policy.extractionMultiplier ?? DEFAULT_EXTRACTION_MULTIPLIER;
  const safetyMarginBytes = policy.safetyMarginBytes ?? DEFAULT_SAFETY_MARGIN_BYTES;
  const apkTotalBytes = artifacts.reduce(
    (sum, item) => sum + (Number.isFinite(item.sizeBytes) && item.sizeBytes > 0 ? item.sizeBytes : 0),
    0,
  );
  const estimatedExtractionBytes = Math.ceil(apkTotalBytes * multiplier);
  const requiredBytes = estimatedExtractionBytes + safetyMarginBytes;
  const free =
    freeInternalStorageBytes !== null && Number.isFinite(freeInternalStorageBytes) && freeInternalStorageBytes >= 0
      ? freeInternalStorageBytes
      : null;
  const deficitBytes = free !== null && free < requiredBytes ? requiredBytes - free : 0;
  return {
    apkTotalBytes,
    estimatedExtractionBytes,
    safetyMarginBytes,
    requiredBytes,
    freeInternalStorageBytes: free,
    deficitBytes,
  };
}

function makeCheck(
  id: string,
  status: PreflightCheckStatus,
  reasonCode: LocalExecutionReasonCode,
  options: {
    safeMessage?: string;
    recommendedAction?: string;
    requiresUserAction?: boolean;
    evidenceType?: ExecutionEvidenceType;
  } = {},
): PreflightCheckResult {
  const err = createLocalExecutionError(reasonCode, {
    safeMessage: options.safeMessage,
    recommendedAction: options.recommendedAction,
    evidenceType: options.evidenceType,
  });
  return {
    id,
    status,
    reasonCode: err.code,
    safeMessage: err.safeMessage,
    recommendedAction: err.recommendedAction,
    requiresUserAction: options.requiresUserAction ?? err.requiresUserAction,
    evidenceType: options.evidenceType ?? err.evidenceType,
  };
}

function isSevereThermal(status: ThermalStatus): boolean {
  return status === 'SEVERE' || status === 'CRITICAL' || status === 'EMERGENCY' || status === 'SHUTDOWN';
}

/** Runs deterministic preflight checks before APK install or local execution. */
export function runExecutionPreflight(
  artifacts: PreflightArtifactEntry[],
  device: PreflightDeviceSnapshot,
  policy: PreflightPolicy = {},
  nowIso: string = new Date().toISOString(),
): ExecutionPreflightReport {
  const checks: PreflightCheckResult[] = [];
  const maxSplitCount = policy.maxSplitCount ?? MAX_SPLIT_APK_COUNT;
  const lowBatteryThreshold = policy.lowBatteryPercent ?? DEFAULT_LOW_BATTERY_PERCENT;
  const lowRamBytes = policy.lowAvailableRamBytes ?? DEFAULT_LOW_RAM_BYTES;
  const lowRamFraction = policy.lowAvailableRamFraction ?? DEFAULT_LOW_RAM_FRACTION;

  const storage = computePreflightStorageEstimate(artifacts, device.freeInternalStorageBytes, policy);

  // 1. Artifact presence & bounds
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    checks.push(
      makeCheck('artifacts_present', 'BLOCK', 'INVALID_ARGUMENT', {
        safeMessage: 'No APK artifacts were provided for preflight.',
        recommendedAction: 'Select an APK, APKS, or XAPK file before running preflight.',
        evidenceType: 'STATIC_ANALYSIS',
      }),
    );
  } else {
    if (artifacts.length > maxSplitCount) {
      checks.push(
        makeCheck('split_count', 'BLOCK', 'SPLIT_APK_MISMATCH', {
          safeMessage: `Artifact count (${artifacts.length}) exceeds the safe limit of ${maxSplitCount} splits.`,
          recommendedAction: 'Import a smaller coherent APK split set.',
          evidenceType: 'STATIC_ANALYSIS',
        }),
      );
    }

    // Unsafe path & duplicate check
    const seenPaths = new Set<string>();
    let badPath = false;
    let dupPath = false;
    let unsupportedFormat = false;
    let hashMismatch = false;
    for (const item of artifacts) {
      if (!isSafeRelativePath(item.relativePath)) badPath = true;
      const key = item.relativePath.toLowerCase();
      if (seenPaths.has(key)) dupPath = true;
      seenPaths.add(key);
      if (item.format === 'UNKNOWN') unsupportedFormat = true;
      const actual = normalizeDigest(item.sha256);
      const expected = normalizeDigest(item.expectedSha256);
      if (expected && (!actual || actual !== expected)) {
        hashMismatch = true;
      }
    }

    if (badPath || dupPath) {
      checks.push(
        makeCheck('artifact_paths', 'BLOCK', 'INVALID_ARGUMENT', {
          safeMessage: badPath
            ? 'One or more staged artifact paths are unsafe.'
            : 'Duplicate split APK relative paths were detected.',
          recommendedAction: 'Re-import a clean archive with unique, safe entry names.',
          evidenceType: 'STATIC_ANALYSIS',
        }),
      );
    } else {
      checks.push(
        makeCheck('artifact_paths', 'PASS', 'OK', {
          safeMessage: 'Artifact paths are safe and unique.',
          evidenceType: 'STATIC_ANALYSIS',
        }),
      );
    }

    if (unsupportedFormat) {
      checks.push(
        makeCheck('archive_format', 'BLOCK', 'SPLIT_FORMAT_UNSUPPORTED', {
          evidenceType: 'STATIC_ANALYSIS',
        }),
      );
    }

    if (hashMismatch) {
      checks.push(
        makeCheck('integrity_sha256', 'BLOCK', 'INTEGRITY_HASH_MISMATCH', {
          evidenceType: 'OBSERVED_DEVICE',
        }),
      );
    } else if (artifacts.some((a) => normalizeDigest(a.expectedSha256))) {
      checks.push(
        makeCheck('integrity_sha256', 'PASS', 'OK', {
          safeMessage: 'All expected SHA-256 digests match staged artifacts.',
          evidenceType: 'OBSERVED_DEVICE',
        }),
      );
    }
  }

  const baseArtifact = artifacts.find((a) => a.isBaseSplit) ?? artifacts[0] ?? null;
  const targetPackage = baseArtifact?.packageName ?? null;

  // 2. Package name & split coherence
  if (baseArtifact) {
    if (!isValidAndroidPackageName(baseArtifact.packageName)) {
      checks.push(
        makeCheck('package_name', 'BLOCK', 'INVALID_PACKAGE_NAME', {
          evidenceType: 'STATIC_ANALYSIS',
        }),
      );
    }

    if (artifacts.length > 1) {
      const pkgs = new Set(artifacts.map((a) => a.packageName).filter(Boolean));
      const versions = new Set(
        artifacts.map((a) => a.versionCode).filter((v): v is number => typeof v === 'number'),
      );
      const signers = new Set(
        artifacts.map((a) => normalizeDigest(a.signingCertSha256)).filter((s): s is string => s !== null),
      );
      if (pkgs.size > 1 || versions.size > 1 || signers.size > 1) {
        checks.push(
          makeCheck('split_coherence', 'BLOCK', 'SPLIT_APK_MISMATCH', {
            safeMessage:
              pkgs.size > 1
                ? 'Split APKs declare different package names.'
                : versions.size > 1
                  ? 'Split APKs declare different version codes.'
                  : 'Split APKs are signed with different certificates.',
            evidenceType: 'STATIC_ANALYSIS',
          }),
        );
      } else {
        checks.push(
          makeCheck('split_coherence', 'PASS', 'OK', {
            safeMessage: `All ${artifacts.length} splits share coherent package/version/signer metadata.`,
            evidenceType: 'STATIC_ANALYSIS',
          }),
        );
      }
    }
  }

  // 3. SDK compatibility
  if (baseArtifact?.minSdkVersion !== null && baseArtifact?.minSdkVersion !== undefined && device.androidSdk !== null) {
    if (baseArtifact.minSdkVersion > device.androidSdk) {
      checks.push(
        makeCheck('sdk_compatibility', 'BLOCK', 'UNSUPPORTED_ON_DEVICE', {
          safeMessage: `APK requires Android API ${baseArtifact.minSdkVersion}, but this device runs API ${device.androidSdk}.`,
          recommendedAction: 'Test on a newer Android version; static analysis remains available.',
          evidenceType: 'OBSERVED_DEVICE',
        }),
      );
    } else {
      checks.push(
        makeCheck('sdk_compatibility', 'PASS', 'OK', {
          safeMessage: `minSdk ${baseArtifact.minSdkVersion} is compatible with device API ${device.androidSdk}.`,
          evidenceType: 'OBSERVED_DEVICE',
        }),
      );
    }
  }
  if (baseArtifact?.targetSdkVersion !== null && baseArtifact?.targetSdkVersion !== undefined && baseArtifact.targetSdkVersion < 28) {
    checks.push(
      makeCheck('target_sdk_age', 'WARN', 'OK_WITH_LIMITS', {
        safeMessage: `APK targets older Android API ${baseArtifact.targetSdkVersion}; modern devices may restrict install or runtime behavior.`,
        recommendedAction: 'Review Android compatibility warnings before testing.',
        evidenceType: 'STATIC_ANALYSIS',
      }),
    );
  }

  // 4. ABI compatibility (empty artifact ABIs = universal/no native libs)
  const artifactAbis = Array.from(new Set(artifacts.flatMap((a) => a.abis).filter(Boolean)));
  if (artifactAbis.length > 0 && device.supportedAbis.length > 0) {
    const deviceAbiSet = new Set(device.supportedAbis);
    const matching = artifactAbis.filter((abi) => deviceAbiSet.has(abi));
    if (matching.length === 0) {
      checks.push(
        makeCheck('abi_compatibility', 'BLOCK', 'UNSUPPORTED_ON_DEVICE', {
          safeMessage: `APK native ABIs (${artifactAbis.join(', ')}) do not match device ABIs (${device.supportedAbis.join(', ')}).`,
          recommendedAction: 'Use an APK build containing a compatible ABI split.',
          evidenceType: 'OBSERVED_DEVICE',
        }),
      );
    } else {
      checks.push(
        makeCheck('abi_compatibility', 'PASS', 'OK', {
          safeMessage: `Compatible native ABI found: ${matching.join(', ')}.`,
          evidenceType: 'OBSERVED_DEVICE',
        }),
      );
    }
  }

  // 5. Signer comparison vs. installed target (never recommends auto-uninstall)
  const stagedSigner = normalizeDigest(baseArtifact?.signingCertSha256);
  const installedSigner = normalizeDigest(device.installedTarget?.signingCertSha256);
  if (
    device.installedTarget &&
    targetPackage &&
    device.installedTarget.packageName === targetPackage &&
    stagedSigner &&
    installedSigner &&
    stagedSigner !== installedSigner
  ) {
    checks.push(
      makeCheck('signer_comparison', 'WARN', 'SIGNER_MISMATCH_WARNING', {
        requiresUserAction: true,
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }

  // 6. Installer & Unknown Sources permission
  if (device.installerAvailable === false) {
    checks.push(
      makeCheck('installer_available', 'BLOCK', 'INSTALLER_UNAVAILABLE', {
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }
  if (device.unknownSourcesAllowed === false) {
    checks.push(
      makeCheck('unknown_sources', 'WARN', 'UNKNOWN_SOURCES_PERMISSION_REQUIRED', {
        requiresUserAction: true,
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }

  // 7. Storage preflight
  if (storage.freeInternalStorageBytes === null) {
    checks.push(
      makeCheck('storage_space', 'WARN', 'OK_WITH_LIMITS', {
        safeMessage: `Free internal storage could not be measured (estimated need: ${formatStorageBytes(storage.requiredBytes)}).`,
        recommendedAction: 'Ensure sufficient free storage before installing.',
        evidenceType: 'UNAVAILABLE',
      }),
    );
  } else if (storage.deficitBytes > 0) {
    checks.push(
      makeCheck('storage_space', 'BLOCK', 'INSUFFICIENT_STORAGE', {
        safeMessage: `Need ${formatStorageBytes(storage.requiredBytes)} free (APK + extraction + margin), only ${formatStorageBytes(storage.freeInternalStorageBytes)} available.`,
        requiresUserAction: true,
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  } else if (storage.freeInternalStorageBytes < storage.requiredBytes * 1.25) {
    checks.push(
      makeCheck('storage_space', 'WARN', 'OK_WITH_LIMITS', {
        safeMessage: `Storage is tight: ${formatStorageBytes(storage.freeInternalStorageBytes)} free vs ${formatStorageBytes(storage.requiredBytes)} estimated need.`,
        recommendedAction: 'Consider freeing extra storage before large captures.',
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  } else {
    checks.push(
      makeCheck('storage_space', 'PASS', 'OK', {
        safeMessage: `Sufficient storage: ${formatStorageBytes(storage.freeInternalStorageBytes)} free (${formatStorageBytes(storage.requiredBytes)} estimated need).`,
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }

  // 8. Honest device RAM pressure check (distinct from REA heap metrics)
  const ramFractionLow =
    device.totalDeviceRamBytes !== null &&
    device.totalDeviceRamBytes > 0 &&
    device.availableDeviceRamBytes !== null &&
    device.availableDeviceRamBytes / device.totalDeviceRamBytes < lowRamFraction;
  const ramBytesLow =
    device.availableDeviceRamBytes !== null && device.availableDeviceRamBytes < lowRamBytes;
  const lowMemDetected = device.lowMemory === true || ramBytesLow || ramFractionLow;

  if (lowMemDetected) {
    checks.push(
      makeCheck('memory_pressure', 'WARN', 'LOW_MEMORY_PRESSURE', {
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }

  // 9. Thermal & battery checks
  const thermalElevated =
    device.thermalStatus === 'MODERATE' || isSevereThermal(device.thermalStatus);
  if (thermalElevated) {
    checks.push(
      makeCheck('thermal_status', 'WARN', 'THERMAL_THROTTLING', {
        safeMessage: `Device thermal status is ${device.thermalStatus}; screen capture frame rate will be reduced.`,
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }

  if (
    device.batteryPercent !== null &&
    device.batteryPercent <= lowBatteryThreshold &&
    device.isCharging !== true
  ) {
    checks.push(
      makeCheck('battery_level', 'WARN', 'OK_WITH_LIMITS', {
        safeMessage: `Battery is at ${device.batteryPercent}% and not charging; live observation may drain quickly.`,
        recommendedAction: 'Connect a charger for extended testing sessions.',
        evidenceType: 'OBSERVED_DEVICE',
      }),
    );
  }

  // Determine overall status and adaptive resource policy
  const hasBlock = checks.some((c) => c.status === 'BLOCK');
  const hasWarn = checks.some((c) => c.status === 'WARN');
  const requiresUserAction = checks.some((c) => c.requiresUserAction);
  const overallStatus: PreflightOverallStatus = hasBlock
    ? 'BLOCKED'
    : hasWarn
      ? 'READY_WITH_WARNINGS'
      : 'READY';

  let recommendedCaptureFps = 15;
  if (device.thermalStatus === 'EMERGENCY' || device.thermalStatus === 'SHUTDOWN') {
    recommendedCaptureFps = 0;
  } else if (isSevereThermal(device.thermalStatus)) {
    recommendedCaptureFps = 4;
  } else if (device.thermalStatus === 'MODERATE' || lowMemDetected) {
    recommendedCaptureFps = 8;
  }

  const pauseNonEssentialWorkers = lowMemDetected || isSevereThermal(device.thermalStatus);

  return {
    overallStatus,
    canProceed: !hasBlock,
    requiresUserAction,
    targetPackage,
    splitCount: artifacts.length,
    checks,
    storage,
    resources: {
      totalDeviceRamBytes: device.totalDeviceRamBytes,
      availableDeviceRamBytes: device.availableDeviceRamBytes,
      lowMemory: device.lowMemory,
      reaHeapUsedBytes: device.reaHeapUsedBytes,
      reaHeapMaxBytes: device.reaHeapMaxBytes,
      reaProcessMemoryBytes: device.reaProcessMemoryBytes,
      batteryPercent: device.batteryPercent,
      isCharging: device.isCharging,
      thermalStatus: device.thermalStatus,
    },
    recommendedPolicy: {
      recommendedCaptureFps,
      pauseNonEssentialWorkers,
      shouldWarnUser: hasWarn || hasBlock,
    },
    checkedAt: nowIso,
    evidenceType:
      device.androidSdk !== null || device.freeInternalStorageBytes !== null
        ? 'OBSERVED_DEVICE'
        : 'STATIC_ANALYSIS',
  };
}
