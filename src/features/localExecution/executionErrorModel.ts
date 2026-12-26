/**
 * Stable reason-code catalog and sanitized error model for the
 * Local Android Execution Engine.
 */

import {
  MAX_SAFE_MESSAGE_LENGTH,
  type CapabilityState,
  type ExecutionEvidenceType,
} from './executionContracts';

export type ErrorSeverity = 'info' | 'warning' | 'error';

export const LOCAL_EXECUTION_REASON_CODES = [
  'OK',
  'OK_WITH_LIMITS',
  'NATIVE_BRIDGE_UNAVAILABLE',
  'UNKNOWN_OPERATION_ID',
  'FORBIDDEN_PAYLOAD_KEY',
  'INVALID_ARGUMENT',
  'INVALID_PACKAGE_NAME',
  'CONSENT_REQUIRED',
  'USER_CANCELLED',
  'UNKNOWN_SOURCES_PERMISSION_REQUIRED',
  'INSTALLER_UNAVAILABLE',
  'INSTALL_FAILED',
  'SPLIT_APK_MISMATCH',
  'SPLIT_FORMAT_UNSUPPORTED',
  'SIGNER_MISMATCH_WARNING',
  'INTEGRITY_HASH_MISMATCH',
  'NO_LAUNCHER_ACTIVITY',
  'ACTIVITY_NOT_EXPORTED',
  'APP_DISABLED',
  'PACKAGE_NOT_FOUND',
  'PACKAGE_VISIBILITY_LIMITED',
  'SHIZUKU_NOT_INSTALLED',
  'SHIZUKU_NOT_RUNNING',
  'SHIZUKU_AUTH_REQUIRED',
  'SHIZUKU_BINDER_DEAD',
  'SHIZUKU_UID_UNKNOWN',
  'ROOT_MODE_CONFIRMATION_REQUIRED',
  'OPERATION_NOT_SUPPORTED_FOR_MODE',
  'HIGH_RISK_OPERATION_DISABLED',
  'ACCESSIBILITY_NOT_ENABLED',
  'ACCESSIBILITY_REVOKED',
  'ACCESSIBILITY_TARGET_MISMATCH',
  'MEDIA_PROJECTION_REQUIRED',
  'MEDIA_PROJECTION_DENIED',
  'MEDIA_PROJECTION_REVOKED',
  'INSUFFICIENT_STORAGE',
  'LOW_MEMORY_PRESSURE',
  'THERMAL_THROTTLING',
  'OPERATION_TIMED_OUT',
  'OUTPUT_LIMIT_EXCEEDED',
  'SESSION_CONFLICT',
  'INVALID_STATE_TRANSITION',
  'UNSUPPORTED_ON_DEVICE',
  'INTERNAL_ERROR',
] as const;

export type LocalExecutionReasonCode = (typeof LOCAL_EXECUTION_REASON_CODES)[number];

export interface ReasonCodeMeta {
  code: LocalExecutionReasonCode;
  defaultState: CapabilityState;
  requiresUserAction: boolean;
  severity: ErrorSeverity;
  safeMessage: string;
  recommendedAction: string;
  defaultEvidenceType: ExecutionEvidenceType;
}

export const REASON_CODE_CATALOG: Readonly<Record<LocalExecutionReasonCode, ReasonCodeMeta>> = {
  OK: {
    code: 'OK',
    defaultState: 'AVAILABLE',
    requiresUserAction: false,
    severity: 'info',
    safeMessage: 'Capability is available on this device.',
    recommendedAction: 'No action required.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  OK_WITH_LIMITS: {
    code: 'OK_WITH_LIMITS',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: false,
    severity: 'info',
    safeMessage: 'Capability is available subject to Android OS scope or visibility limits.',
    recommendedAction: 'Review the capability scope before running tests.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  NATIVE_BRIDGE_UNAVAILABLE: {
    code: 'NATIVE_BRIDGE_UNAVAILABLE',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'Local Android execution requires the installed REA Android app.',
    recommendedAction: 'Open this project inside REA on an Android device; browser-only static analysis remains available.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
  UNKNOWN_OPERATION_ID: {
    code: 'UNKNOWN_OPERATION_ID',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Requested operation is not in the approved local execution registry.',
    recommendedAction: 'Select a supported action from the execution panel.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
  FORBIDDEN_PAYLOAD_KEY: {
    code: 'FORBIDDEN_PAYLOAD_KEY',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Request was rejected because it contained a prohibited command or credential field.',
    recommendedAction: 'Remove unsupported fields and use typed registry arguments only.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
  INVALID_ARGUMENT: {
    code: 'INVALID_ARGUMENT',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'One or more operation arguments failed validation.',
    recommendedAction: 'Check the selected target and argument values, then retry.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
  INVALID_PACKAGE_NAME: {
    code: 'INVALID_PACKAGE_NAME',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'The target Android package name is invalid.',
    recommendedAction: 'Select a valid installed or staged Android package.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
  CONSENT_REQUIRED: {
    code: 'CONSENT_REQUIRED',
    defaultState: 'REQUIRES_USER_ACTION',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Explicit user confirmation is required before performing this action on your phone.',
    recommendedAction: 'Review the target package and consequences, then confirm to continue.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
  USER_CANCELLED: {
    code: 'USER_CANCELLED',
    defaultState: 'REQUIRES_USER_ACTION',
    requiresUserAction: false,
    severity: 'info',
    safeMessage: 'Operation was cancelled by the user.',
    recommendedAction: 'Restart the action whenever you are ready.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  UNKNOWN_SOURCES_PERMISSION_REQUIRED: {
    code: 'UNKNOWN_SOURCES_PERMISSION_REQUIRED',
    defaultState: 'REQUIRES_USER_ACTION',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Android requires "Install unknown apps" permission for REA before installing APKs.',
    recommendedAction: 'Open Android settings for REA and allow app installation, then recheck.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  INSTALLER_UNAVAILABLE: {
    code: 'INSTALLER_UNAVAILABLE',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Android PackageInstaller is unavailable on this device.',
    recommendedAction: 'Static APK analysis remains available.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  INSTALL_FAILED: {
    code: 'INSTALL_FAILED',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Android PackageInstaller reported that installation did not complete.',
    recommendedAction: 'Check storage space, ABI/SDK compatibility, and signing certificate consistency.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SPLIT_APK_MISMATCH: {
    code: 'SPLIT_APK_MISMATCH',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Split APKs do not share matching package name, version, or signing identity.',
    recommendedAction: 'Import a coherent split APK set from the same build.',
    defaultEvidenceType: 'STATIC_ANALYSIS',
  },
  SPLIT_FORMAT_UNSUPPORTED: {
    code: 'SPLIT_FORMAT_UNSUPPORTED',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'This archive format cannot be installed directly on this device.',
    recommendedAction: 'Static inspection remains available; provide a supported APK or coherent split set.',
    defaultEvidenceType: 'STATIC_ANALYSIS',
  },
  SIGNER_MISMATCH_WARNING: {
    code: 'SIGNER_MISMATCH_WARNING',
    defaultState: 'REQUIRES_USER_ACTION',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'The staged APK signing certificate differs from the currently installed app.',
    recommendedAction: 'Android will reject an in-place update unless certificates match; do not uninstall user apps automatically.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  INTEGRITY_HASH_MISMATCH: {
    code: 'INTEGRITY_HASH_MISMATCH',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Staged APK SHA-256 checksum did not match the expected digest.',
    recommendedAction: 'Re-import the APK from its original source before attempting installation.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  NO_LAUNCHER_ACTIVITY: {
    code: 'NO_LAUNCHER_ACTIVITY',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'Package is installed but declares no exported launcher activity.',
    recommendedAction: 'Inspect the manifest for exported activities or run static checks.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  ACTIVITY_NOT_EXPORTED: {
    code: 'ACTIVITY_NOT_EXPORTED',
    defaultState: 'PERMISSION_REVOKED',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'The requested activity is not exported and cannot be launched directly.',
    recommendedAction: 'Choose an exported launcher activity instead.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  APP_DISABLED: {
    code: 'APP_DISABLED',
    defaultState: 'TEMPORARILY_UNAVAILABLE',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'The selected target app is currently disabled on this device.',
    recommendedAction: 'Enable the app in Android Settings if you intend to test it.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  PACKAGE_NOT_FOUND: {
    code: 'PACKAGE_NOT_FOUND',
    defaultState: 'NOT_INSTALLED',
    requiresUserAction: false,
    severity: 'info',
    safeMessage: 'The selected package is not installed or is hidden by Android package visibility rules.',
    recommendedAction: 'Install the APK first or grant broader visibility via Shizuku if needed.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  PACKAGE_VISIBILITY_LIMITED: {
    code: 'PACKAGE_VISIBILITY_LIMITED',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: false,
    severity: 'info',
    safeMessage: 'Standard mode lists only launcher-visible apps matching Android <queries> rules.',
    recommendedAction: 'Optional Shizuku ADB mode may inspect additional packages where Android allows.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SHIZUKU_NOT_INSTALLED: {
    code: 'SHIZUKU_NOT_INSTALLED',
    defaultState: 'NOT_INSTALLED',
    requiresUserAction: true,
    severity: 'info',
    safeMessage: 'Shizuku is not installed on this device. Standard mode remains fully usable.',
    recommendedAction: 'Install Shizuku only if you want optional ADB shell or root-backed capabilities.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SHIZUKU_NOT_RUNNING: {
    code: 'SHIZUKU_NOT_RUNNING',
    defaultState: 'SERVICE_NOT_RUNNING',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Shizuku is installed but its service is not currently running.',
    recommendedAction: 'Start Shizuku via Wireless debugging (Android 11+) or root, then tap Recheck.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SHIZUKU_AUTH_REQUIRED: {
    code: 'SHIZUKU_AUTH_REQUIRED',
    defaultState: 'AUTHORIZATION_REQUIRED',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'REA is not yet authorized to use the running Shizuku service.',
    recommendedAction: 'Tap "Request Shizuku authorization" and approve inside the Shizuku prompt.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SHIZUKU_BINDER_DEAD: {
    code: 'SHIZUKU_BINDER_DEAD',
    defaultState: 'TEMPORARILY_UNAVAILABLE',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Shizuku Binder disconnected; privileged operations have been disabled safely.',
    recommendedAction: 'Restart Shizuku and recheck status, or continue in Standard mode.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SHIZUKU_UID_UNKNOWN: {
    code: 'SHIZUKU_UID_UNKNOWN',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'Shizuku reported an unrecognized backend UID; privileged operations stay disabled.',
    recommendedAction: 'Verify Shizuku backend configuration or continue in Standard mode.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  ROOT_MODE_CONFIRMATION_REQUIRED: {
    code: 'ROOT_MODE_CONFIRMATION_REQUIRED',
    defaultState: 'AUTHORIZATION_REQUIRED',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Shizuku is running with root UID 0. Explicit confirmation is required to enable root-backed mode.',
    recommendedAction: 'Confirm root-backed mode only if you want allowlisted root operations.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  OPERATION_NOT_SUPPORTED_FOR_MODE: {
    code: 'OPERATION_NOT_SUPPORTED_FOR_MODE',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'info',
    safeMessage: 'This operation is not permitted under the active execution mode.',
    recommendedAction: 'Switch to a mode that supports this capability or review the permission matrix.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  HIGH_RISK_OPERATION_DISABLED: {
    code: 'HIGH_RISK_OPERATION_DISABLED',
    defaultState: 'PERMISSION_REVOKED',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'This high-risk operation is disabled by default to protect device data.',
    recommendedAction: 'Enable it explicitly for this session and confirm the target package before running.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  ACCESSIBILITY_NOT_ENABLED: {
    code: 'ACCESSIBILITY_NOT_ENABLED',
    defaultState: 'REQUIRES_USER_ACTION',
    requiresUserAction: true,
    severity: 'info',
    safeMessage: 'REA Accessibility service is disabled. Enable it in Android Settings only for active UI testing.',
    recommendedAction: 'Open Accessibility Settings and enable REA when you want scoped automation.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  ACCESSIBILITY_REVOKED: {
    code: 'ACCESSIBILITY_REVOKED',
    defaultState: 'PERMISSION_REVOKED',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'REA Accessibility service was disabled or revoked; UI automation has stopped.',
    recommendedAction: 'Re-enable it in Android Accessibility Settings to resume automation.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  ACCESSIBILITY_TARGET_MISMATCH: {
    code: 'ACCESSIBILITY_TARGET_MISMATCH',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Automation paused because the foreground app is no longer the selected target package.',
    recommendedAction: 'Return to the selected target app or confirm changing the test target.',
    defaultEvidenceType: 'OBSERVED_TARGET_APP',
  },
  MEDIA_PROJECTION_REQUIRED: {
    code: 'MEDIA_PROJECTION_REQUIRED',
    defaultState: 'REQUIRES_USER_ACTION',
    requiresUserAction: true,
    severity: 'info',
    safeMessage: 'Screen observation requires Android MediaProjection user consent.',
    recommendedAction: 'Tap "Start screen observation" and approve the system capture prompt.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  MEDIA_PROJECTION_DENIED: {
    code: 'MEDIA_PROJECTION_DENIED',
    defaultState: 'PERMISSION_REVOKED',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Screen capture permission was denied. No live screen frames are being observed.',
    recommendedAction: 'Approve the Android screen capture prompt if you want a live device view.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  MEDIA_PROJECTION_REVOKED: {
    code: 'MEDIA_PROJECTION_REVOKED',
    defaultState: 'PERMISSION_REVOKED',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Screen capture stopped because consent was revoked, the screen locked, or the system ended projection.',
    recommendedAction: 'Restart screen observation with fresh consent when ready.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  INSUFFICIENT_STORAGE: {
    code: 'INSUFFICIENT_STORAGE',
    defaultState: 'TEMPORARILY_UNAVAILABLE',
    requiresUserAction: true,
    severity: 'error',
    safeMessage: 'Not enough free internal storage for APK staging, extraction, and safety margin.',
    recommendedAction: 'Free internal storage on this device and re-run preflight.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  LOW_MEMORY_PRESSURE: {
    code: 'LOW_MEMORY_PRESSURE',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'Device is under low-memory pressure; frame rate and background analysis may be throttled.',
    recommendedAction: 'Close unused apps or pause heavy static analysis during live testing.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  THERMAL_THROTTLING: {
    code: 'THERMAL_THROTTLING',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'Device thermal status is elevated; screen capture frame rate will be reduced.',
    recommendedAction: 'Allow the device to cool down or stop screen observation temporarily.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  OPERATION_TIMED_OUT: {
    code: 'OPERATION_TIMED_OUT',
    defaultState: 'TEMPORARILY_UNAVAILABLE',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'The operation exceeded its time limit and was stopped safely.',
    recommendedAction: 'Check service state and retry.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  OUTPUT_LIMIT_EXCEEDED: {
    code: 'OUTPUT_LIMIT_EXCEEDED',
    defaultState: 'AVAILABLE_WITH_LIMITS',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'Output was truncated to stay within safe memory and byte caps.',
    recommendedAction: 'Narrow the filter or package scope for more targeted results.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  SESSION_CONFLICT: {
    code: 'SESSION_CONFLICT',
    defaultState: 'TEMPORARILY_UNAVAILABLE',
    requiresUserAction: true,
    severity: 'warning',
    safeMessage: 'Another local execution session is already active.',
    recommendedAction: 'Stop the current session before starting a new target app test.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  INVALID_STATE_TRANSITION: {
    code: 'INVALID_STATE_TRANSITION',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'Requested lifecycle transition is not allowed from the current session state.',
    recommendedAction: 'Reset or stop the session before starting this step.',
    defaultEvidenceType: 'INFERRED',
  },
  UNSUPPORTED_ON_DEVICE: {
    code: 'UNSUPPORTED_ON_DEVICE',
    defaultState: 'UNSUPPORTED_ON_DEVICE',
    requiresUserAction: false,
    severity: 'warning',
    safeMessage: 'This capability is not supported on this Android version or device configuration.',
    recommendedAction: 'Use an alternative supported capability or inspect statically.',
    defaultEvidenceType: 'OBSERVED_DEVICE',
  },
  INTERNAL_ERROR: {
    code: 'INTERNAL_ERROR',
    defaultState: 'ERROR',
    requiresUserAction: false,
    severity: 'error',
    safeMessage: 'An unexpected local execution error occurred.',
    recommendedAction: 'Recheck device capabilities and retry.',
    defaultEvidenceType: 'UNAVAILABLE',
  },
};

export interface LocalExecutionError {
  code: LocalExecutionReasonCode;
  state: CapabilityState;
  severity: ErrorSeverity;
  safeMessage: string;
  recommendedAction: string;
  requiresUserAction: boolean;
  evidenceType: ExecutionEvidenceType;
  timestampMs: number;
}

/** Removes control characters and bounds message length before surfacing to UI/logs. */
export function sanitizeSafeMessage(raw: string, maxLen = MAX_SAFE_MESSAGE_LENGTH): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function createLocalExecutionError(
  code: LocalExecutionReasonCode,
  overrides: Partial<Pick<LocalExecutionError, 'safeMessage' | 'recommendedAction' | 'evidenceType' | 'timestampMs'>> = {},
): LocalExecutionError {
  const meta = REASON_CODE_CATALOG[code] ?? REASON_CODE_CATALOG.INTERNAL_ERROR;
  const message = overrides.safeMessage ? sanitizeSafeMessage(overrides.safeMessage) : '';
  const action = overrides.recommendedAction ? sanitizeSafeMessage(overrides.recommendedAction) : '';
  return {
    code: meta.code,
    state: meta.defaultState,
    severity: meta.severity,
    safeMessage: message || meta.safeMessage,
    recommendedAction: action || meta.recommendedAction,
    requiresUserAction: meta.requiresUserAction,
    evidenceType: overrides.evidenceType ?? meta.defaultEvidenceType,
    timestampMs: overrides.timestampMs ?? Date.now(),
  };
}

export function getReasonCodeMeta(code: string): ReasonCodeMeta {
  if (code in REASON_CODE_CATALOG) {
    return REASON_CODE_CATALOG[code as LocalExecutionReasonCode];
  }
  return REASON_CODE_CATALOG.INTERNAL_ERROR;
}
