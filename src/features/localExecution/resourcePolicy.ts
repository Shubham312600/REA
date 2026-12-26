/**
 * Pure TypeScript resource-policy and diagnostics-sanitization engine aligned with
 * native/android/plugins/ReaDiagnosticsPlugin.kt (v1.2.0).
 *
 * Security & product invariants:
 * - Evaluates only device telemetry and REA's own app-private artifact usage.
 * - Flags memory, storage, thermal, and battery pressure truthfully using canonical reason codes.
 * - Never recommends uninstalling user apps to free space.
 */

import type { ExecutionEvidenceType } from './executionContracts';
import type { LocalExecutionReasonCode } from './executionErrorModel';
import { MAX_SESSION_CAPTURE_BYTES } from './screenCapturePolicy';

export const THERMAL_STATUS_LABELS = [
  'NONE',
  'LIGHT',
  'MODERATE',
  'SEVERE',
  'CRITICAL',
  'EMERGENCY',
  'SHUTDOWN',
  'UNKNOWN',
] as const;

export type ThermalStatusLabel = (typeof THERMAL_STATUS_LABELS)[number];
export type ResourcePressureLevel = 'OK' | 'CAUTION' | 'CRITICAL';

export interface DeviceResourceSnapshot {
  sdkInt: number | null;
  deviceTotalMemBytes: number | null;
  deviceAvailableMemBytes: number | null;
  deviceLowMemory: boolean;
  appJvmHeapUsedBytes: number | null;
  appJvmHeapMaxBytes: number | null;
  appProcessPssBytes: number | null;
  appProcessRssBytes: number | null;
  freeInternalStorageBytes: number | null;
  totalInternalStorageBytes: number | null;
  stagingBytes: number;
  captureBytes: number;
  workspaceBytes: number;
  thermalStatusLabel: ThermalStatusLabel;
  batteryPercent: number | null;
  batteryCharging: boolean | null;
  batteryTemperatureCelsius: number | null;
  evidenceType: ExecutionEvidenceType;
}

export interface ResourcePolicyThresholds {
  cautionFreeStorageBytes: number;
  criticalFreeStorageBytes: number;
  cautionAvailableRamBytes: number;
  criticalAvailableRamBytes: number;
  maxStagingBytes: number;
  maxCaptureBytes: number;
  cautionBatteryPercent: number;
  criticalBatteryPercent: number;
}

export const DEFAULT_RESOURCE_THRESHOLDS: Readonly<ResourcePolicyThresholds> = {
  cautionFreeStorageBytes: 512 * 1024 * 1024,
  criticalFreeStorageBytes: 256 * 1024 * 1024,
  cautionAvailableRamBytes: 600 * 1024 * 1024,
  criticalAvailableRamBytes: 300 * 1024 * 1024,
  maxStagingBytes: 512 * 1024 * 1024,
  maxCaptureBytes: MAX_SESSION_CAPTURE_BYTES,
  cautionBatteryPercent: 15,
  criticalBatteryPercent: 5,
};

export interface ResourcePolicyEvaluation {
  level: ResourcePressureLevel;
  allowHeavyOperation: boolean;
  allowNewCapture: boolean;
  reasonCodes: LocalExecutionReasonCode[];
  warnings: string[];
  recommendedActions: string[];
  evidenceType: ExecutionEvidenceType;
}

const SEVERE_THERMAL_LABELS = new Set<ThermalStatusLabel>([
  'SEVERE',
  'CRITICAL',
  'EMERGENCY',
  'SHUTDOWN',
]);

export function mapAndroidThermalStatus(code: number | null | undefined): {
  label: ThermalStatusLabel;
  throttlingLikely: boolean;
} {
  switch (code) {
    case 0:
      return { label: 'NONE', throttlingLikely: false };
    case 1:
      return { label: 'LIGHT', throttlingLikely: false };
    case 2:
      return { label: 'MODERATE', throttlingLikely: false };
    case 3:
      return { label: 'SEVERE', throttlingLikely: true };
    case 4:
      return { label: 'CRITICAL', throttlingLikely: true };
    case 5:
      return { label: 'EMERGENCY', throttlingLikely: true };
    case 6:
      return { label: 'SHUTDOWN', throttlingLikely: true };
    default:
      return { label: 'UNKNOWN', throttlingLikely: false };
  }
}

function clampNonNegativeInt(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return null;
  return Math.floor(val);
}

/** Sanitizes an untrusted native diagnostics payload into a clean typed snapshot. */
export function sanitizeDiagnosticsSnapshot(raw: Record<string, unknown>): DeviceResourceSnapshot {
  const thermalCode = typeof raw.thermalStatusCode === 'number' ? raw.thermalStatusCode : null;
  const rawLabel = typeof raw.thermalStatusLabel === 'string' ? raw.thermalStatusLabel.toUpperCase() : '';
  const thermalStatusLabel: ThermalStatusLabel = (THERMAL_STATUS_LABELS as readonly string[]).includes(rawLabel)
    ? (rawLabel as ThermalStatusLabel)
    : mapAndroidThermalStatus(thermalCode).label;

  const batteryRaw = clampNonNegativeInt(raw.batteryPercent);
  const batteryPercent = batteryRaw !== null ? Math.min(100, batteryRaw) : null;

  const tempRaw = typeof raw.batteryTemperatureCelsius === 'number' && Number.isFinite(raw.batteryTemperatureCelsius)
    ? Math.max(-50, Math.min(150, raw.batteryTemperatureCelsius))
    : null;

  return {
    sdkInt: clampNonNegativeInt(raw.sdkInt),
    deviceTotalMemBytes: clampNonNegativeInt(raw.deviceTotalMemBytes),
    deviceAvailableMemBytes: clampNonNegativeInt(raw.deviceAvailableMemBytes),
    deviceLowMemory: Boolean(raw.deviceLowMemory),
    appJvmHeapUsedBytes: clampNonNegativeInt(raw.appJvmHeapUsedBytes),
    appJvmHeapMaxBytes: clampNonNegativeInt(raw.appJvmHeapMaxBytes),
    appProcessPssBytes: clampNonNegativeInt(raw.appProcessPssBytes),
    appProcessRssBytes: clampNonNegativeInt(raw.appProcessRssBytes),
    freeInternalStorageBytes: clampNonNegativeInt(raw.freeInternalStorageBytes),
    totalInternalStorageBytes: clampNonNegativeInt(raw.totalInternalStorageBytes),
    stagingBytes: clampNonNegativeInt(raw.stagingBytes) ?? 0,
    captureBytes: clampNonNegativeInt(raw.captureBytes) ?? 0,
    workspaceBytes: clampNonNegativeInt(raw.workspaceBytes) ?? 0,
    thermalStatusLabel,
    batteryPercent,
    batteryCharging: typeof raw.batteryCharging === 'boolean' ? raw.batteryCharging : null,
    batteryTemperatureCelsius: tempRaw,
    evidenceType: raw.evidenceType === 'OBSERVED_DEVICE' ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
  };
}

export function evaluateResourcePolicy(
  snapshot: DeviceResourceSnapshot,
  thresholds: ResourcePolicyThresholds = DEFAULT_RESOURCE_THRESHOLDS,
): ResourcePolicyEvaluation {
  let level: ResourcePressureLevel = 'OK';
  let allowHeavyOperation = true;
  let allowNewCapture = true;
  const reasonCodes = new Set<LocalExecutionReasonCode>();
  const warnings: string[] = [];
  const recommendedActions: string[] = [];

  const escalate = (next: ResourcePressureLevel) => {
    if (next === 'CRITICAL') {
      level = 'CRITICAL';
    } else if (next === 'CAUTION' && level === 'OK') {
      level = 'CAUTION';
    }
  };

  // 1. Free internal storage
  if (snapshot.freeInternalStorageBytes !== null) {
    if (snapshot.freeInternalStorageBytes < thresholds.criticalFreeStorageBytes) {
      escalate('CRITICAL');
      allowHeavyOperation = false;
      allowNewCapture = false;
      reasonCodes.add('INSUFFICIENT_STORAGE');
      warnings.push('Internal free storage is critically low.');
      recommendedActions.push('Clean up REA staging files or exported captures inside Settings before continuing.');
    } else if (snapshot.freeInternalStorageBytes < thresholds.cautionFreeStorageBytes) {
      escalate('CAUTION');
      reasonCodes.add('INSUFFICIENT_STORAGE');
      warnings.push('Internal free storage is running low.');
      recommendedActions.push('Clear old REA staging artifacts or session screenshots to keep headroom.');
    }
  }

  // 2. Device RAM & low-memory signal
  if (
    snapshot.deviceLowMemory ||
    (snapshot.deviceAvailableMemBytes !== null &&
      snapshot.deviceAvailableMemBytes < thresholds.criticalAvailableRamBytes)
  ) {
    escalate('CRITICAL');
    allowHeavyOperation = false;
    allowNewCapture = false;
    reasonCodes.add('LOW_MEMORY_PRESSURE');
    warnings.push('Device available memory is critically low.');
    recommendedActions.push('Close background apps or pause active captures before starting another session.');
  } else if (
    snapshot.deviceAvailableMemBytes !== null &&
    snapshot.deviceAvailableMemBytes < thresholds.cautionAvailableRamBytes
  ) {
    escalate('CAUTION');
    reasonCodes.add('LOW_MEMORY_PRESSURE');
    warnings.push('Device available memory is constrained.');
    recommendedActions.push('Avoid concurrent capture and large archive staging.');
  }

  // 3. Thermal state
  if (SEVERE_THERMAL_LABELS.has(snapshot.thermalStatusLabel)) {
    escalate('CRITICAL');
    allowHeavyOperation = false;
    allowNewCapture = false;
    reasonCodes.add('THERMAL_THROTTLING');
    warnings.push(`Device thermal state is ${snapshot.thermalStatusLabel}.`);
    recommendedActions.push('Pause local test execution and let the device cool down before retrying.');
  } else if (snapshot.thermalStatusLabel === 'MODERATE') {
    escalate('CAUTION');
    warnings.push('Device temperature is moderately elevated.');
    recommendedActions.push('Keep capture sessions short while the device cools.');
  }

  // 4. REA app-private staging & capture budgets
  if (snapshot.stagingBytes > thresholds.maxStagingBytes) {
    escalate('CAUTION');
    reasonCodes.add('OUTPUT_LIMIT_EXCEEDED');
    warnings.push('REA staging directory exceeds the recommended storage budget.');
    recommendedActions.push('Run REA staging cleanup to remove stale extracted splits.');
  }
  if (snapshot.captureBytes >= thresholds.maxCaptureBytes) {
    escalate('CAUTION');
    allowNewCapture = false;
    reasonCodes.add('OUTPUT_LIMIT_EXCEEDED');
    warnings.push('REA capture storage has reached the session retention cap.');
    recommendedActions.push('Export or clean up existing session screenshots before starting a new capture.');
  }

  // 5. Battery (only warn/block when discharging)
  if (snapshot.batteryPercent !== null && snapshot.batteryCharging === false) {
    if (snapshot.batteryPercent <= thresholds.criticalBatteryPercent) {
      escalate('CRITICAL');
      allowHeavyOperation = false;
      allowNewCapture = false;
      warnings.push(`Battery level is critically low (${snapshot.batteryPercent}%).`);
      recommendedActions.push('Connect a charger before running extended local execution sessions.');
    } else if (snapshot.batteryPercent <= thresholds.cautionBatteryPercent) {
      escalate('CAUTION');
      warnings.push(`Battery level is low (${snapshot.batteryPercent}%).`);
      recommendedActions.push('Plug in the device before enabling screen capture or prolonged testing.');
    }
  }

  if (reasonCodes.size === 0) {
    reasonCodes.add(level === 'OK' ? 'OK' : 'OK_WITH_LIMITS');
  }

  return {
    level,
    allowHeavyOperation,
    allowNewCapture,
    reasonCodes: [...reasonCodes],
    warnings,
    recommendedActions,
    evidenceType: snapshot.evidenceType,
  };
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
