/**
 * Stable Actual Android Execution diagnostic catalog & error mapper (Spec §10).
 * Ensures every error shown in ActualPreviewScreen carries:
 * - stable code
 * - safe human-readable primary message (never raw stack traces)
 * - redacted technical detail (strips absolute paths, tokens, and frames)
 * - retryability, project/session ID, evidence origin, and suggested recovery.
 */

export type ActualExecutionErrorCode =
  | 'NATIVE_EXECUTION_UNAVAILABLE'
  | 'NATIVE_PLUGIN_NOT_REGISTERED'
  | 'NATIVE_CAPABILITY_TIMEOUT'
  | 'APK_STAGING_FAILED'
  | 'APK_HASH_MISMATCH'
  | 'APK_TOO_LARGE'
  | 'APK_INVALID_PACKAGE'
  | 'APK_SPLIT_SET_INVALID'
  | 'APK_SIGNATURE_MISMATCH'
  | 'APK_SDK_INCOMPATIBLE'
  | 'APK_ABI_INCOMPATIBLE'
  | 'INSTALL_STORAGE_INSUFFICIENT'
  | 'INSTALL_SESSION_CREATE_FAILED'
  | 'INSTALL_SESSION_WRITE_FAILED'
  | 'INSTALL_USER_ACTION_REQUIRED'
  | 'INSTALL_USER_CANCELLED'
  | 'INSTALL_FAILED'
  | 'INSTALL_SESSION_EXPIRED'
  | 'INSTALL_VERIFICATION_FAILED'
  | 'INSTALLED_PACKAGE_NOT_FOUND'
  | 'LAUNCH_ACTIVITY_NOT_FOUND'
  | 'LAUNCH_FAILED';

export type ActualExecutionEvidenceOrigin = 'OBSERVED_DEVICE' | 'STATIC_ANALYSIS' | 'UNAVAILABLE';

export interface ActualExecutionDiagnosticMeta {
  code: ActualExecutionErrorCode;
  safeMessage: string;
  retryable: boolean;
  defaultEvidenceOrigin: ActualExecutionEvidenceOrigin;
  suggestedRecovery: string;
}

export interface ActualExecutionDiagnostic {
  code: ActualExecutionErrorCode;
  safeMessage: string;
  redactedTechnicalDetail: string | null;
  retryable: boolean;
  projectId?: string;
  sessionId?: string | number | null;
  evidenceOrigin: ActualExecutionEvidenceOrigin;
  suggestedRecovery: string;
}

export const ACTUAL_EXECUTION_ERROR_CATALOG: Readonly<
  Record<ActualExecutionErrorCode, ActualExecutionDiagnosticMeta>
> = {
  NATIVE_EXECUTION_UNAVAILABLE: {
    code: 'NATIVE_EXECUTION_UNAVAILABLE',
    safeMessage: 'Android execution is unavailable in this web browser sandbox.',
    retryable: false,
    defaultEvidenceOrigin: 'UNAVAILABLE',
    suggestedRecovery: 'Use Reconstructed Preview here, or open the signed Android APK build of REA.',
  },
  NATIVE_PLUGIN_NOT_REGISTERED: {
    code: 'NATIVE_PLUGIN_NOT_REGISTERED',
    safeMessage: 'Required native Android plugin is not registered in this build.',
    retryable: false,
    defaultEvidenceOrigin: 'UNAVAILABLE',
    suggestedRecovery: 'Verify CI plugin injection ran cleanly and rebuild the Android APK.',
  },
  NATIVE_CAPABILITY_TIMEOUT: {
    code: 'NATIVE_CAPABILITY_TIMEOUT',
    safeMessage: 'Native Android capability probe timed out before responding.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Tap Refresh Status or reopen the app to re-probe native plugins.',
  },
  APK_STAGING_FAILED: {
    code: 'APK_STAGING_FAILED',
    safeMessage: 'Failed to copy the selected APK into the app-private workspace.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Re-select the APK via the Android document picker and confirm storage space.',
  },
  APK_HASH_MISMATCH: {
    code: 'APK_HASH_MISMATCH',
    safeMessage: 'Staged APK SHA-256 digest did not match the expected file integrity hash.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Re-stage the APK via Android SAF before creating an install session.',
  },
  APK_TOO_LARGE: {
    code: 'APK_TOO_LARGE',
    safeMessage: 'Selected APK exceeds the configured workspace size limit.',
    retryable: false,
    defaultEvidenceOrigin: 'STATIC_ANALYSIS',
    suggestedRecovery: 'Adjust the security limit preset in Settings or verify the selected archive.',
  },
  APK_INVALID_PACKAGE: {
    code: 'APK_INVALID_PACKAGE',
    safeMessage: 'Android rejected the package archive as invalid, corrupt, or unsupported.',
    retryable: false,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Re-download or verify the source APK before retrying.',
  },
  APK_SPLIT_SET_INVALID: {
    code: 'APK_SPLIT_SET_INVALID',
    safeMessage: 'Split APK set is incomplete or contains mismatched split archives.',
    retryable: false,
    defaultEvidenceOrigin: 'STATIC_ANALYSIS',
    suggestedRecovery: 'Provide a matching base and split APK set with consistent package and version.',
  },
  APK_SIGNATURE_MISMATCH: {
    code: 'APK_SIGNATURE_MISMATCH',
    safeMessage: 'Signing certificate conflicts with the currently installed app.',
    retryable: false,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Uninstall the conflicting copy manually if authorized, or use a matching signed build.',
  },
  APK_SDK_INCOMPATIBLE: {
    code: 'APK_SDK_INCOMPATIBLE',
    safeMessage: 'This APK requires a newer Android API level than the current device.',
    retryable: false,
    defaultEvidenceOrigin: 'STATIC_ANALYSIS',
    suggestedRecovery: 'Test on a device or emulator meeting the APK minimum SDK version.',
  },
  APK_ABI_INCOMPATIBLE: {
    code: 'APK_ABI_INCOMPATIBLE',
    safeMessage: 'Native libraries in this APK do not match this device CPU architecture.',
    retryable: false,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Install a universal APK or a split matching this device ABI.',
  },
  INSTALL_STORAGE_INSUFFICIENT: {
    code: 'INSTALL_STORAGE_INSUFFICIENT',
    safeMessage: 'Device storage is too low to safely stage and install this APK.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Free internal storage headroom and retry installation.',
  },
  INSTALL_SESSION_CREATE_FAILED: {
    code: 'INSTALL_SESSION_CREATE_FAILED',
    safeMessage: 'Could not create an Android PackageInstaller session.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Check unknown-sources permission and retry session creation.',
  },
  INSTALL_SESSION_WRITE_FAILED: {
    code: 'INSTALL_SESSION_WRITE_FAILED',
    safeMessage: 'Failed while streaming APK bytes into the PackageInstaller session.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Verify staged file integrity and free space, then retry.',
  },
  INSTALL_USER_ACTION_REQUIRED: {
    code: 'INSTALL_USER_ACTION_REQUIRED',
    safeMessage: 'Waiting for your confirmation in the official Android installer prompt.',
    retryable: false,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Tap Open Android Confirmation to complete or cancel installation.',
  },
  INSTALL_USER_CANCELLED: {
    code: 'INSTALL_USER_CANCELLED',
    safeMessage: 'Installation was cancelled or aborted before completion.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Start a new install session when you are ready to approve the prompt.',
  },
  INSTALL_FAILED: {
    code: 'INSTALL_FAILED',
    safeMessage: 'Android PackageInstaller could not complete installation.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Review the redacted status code and retry after resolving the block.',
  },
  INSTALL_SESSION_EXPIRED: {
    code: 'INSTALL_SESSION_EXPIRED',
    safeMessage: 'The pending Android install session expired or is no longer cached.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Check installed status first, then start a new install session if needed.',
  },
  INSTALL_VERIFICATION_FAILED: {
    code: 'INSTALL_VERIFICATION_FAILED',
    safeMessage: 'Post-install PackageManager check could not confirm the package details.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Recheck package status or verify Android package visibility rules.',
  },
  INSTALLED_PACKAGE_NOT_FOUND: {
    code: 'INSTALLED_PACKAGE_NOT_FOUND',
    safeMessage: 'Verified package is not currently installed or is hidden by visibility rules.',
    retryable: false,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Install the verified APK via PackageInstaller before attempting launch.',
  },
  LAUNCH_ACTIVITY_NOT_FOUND: {
    code: 'LAUNCH_ACTIVITY_NOT_FOUND',
    safeMessage: 'Package is installed but has no launchable main Activity.',
    retryable: false,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'This may be a library, service, or plugin package without a launcher icon.',
  },
  LAUNCH_FAILED: {
    code: 'LAUNCH_FAILED',
    safeMessage: 'Android could not open the verified package launcher.',
    retryable: true,
    defaultEvidenceOrigin: 'OBSERVED_DEVICE',
    suggestedRecovery: 'Confirm the app is enabled in Android App Info and try again.',
  },
};

const STACK_FRAME_RE = /\bat\s+[\w$.<>]+\([^)]*\)/g;
const SECRET_PARAM_RE = /(token|password|secret|apikey|api_key|authorization)=([^&\s]+)/gi;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._-]+/gi;
const ABS_PATH_RE = /(?:\/[A-Za-z0-9._-]+){3,}/g;
const WIN_PATH_RE = /[A-Za-z]:\\(?:[^\\\s]+\\){2,}[^\\\s]+/g;

export function redactExecutionDetail(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const firstLine = raw.split(/\r?\n/)[0] ?? '';
  const cleaned = firstLine
    .replace(STACK_FRAME_RE, '')
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(SECRET_PARAM_RE, '$1=[REDACTED]')
    .replace(ABS_PATH_RE, '[REDACTED_PATH]')
    .replace(WIN_PATH_RE, '[REDACTED_PATH]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 200);
}

export function mapRawExecutionErrorToCode(rawCode?: string | null): ActualExecutionErrorCode {
  const code = (rawCode ?? '').trim().toUpperCase();
  switch (code) {
    case 'BRIDGE_UNAVAILABLE':
    case 'BROWSER_SANDBOX':
      return 'NATIVE_EXECUTION_UNAVAILABLE';
    case 'PLUGIN_NOT_REGISTERED':
      return 'NATIVE_PLUGIN_NOT_REGISTERED';
    case 'TIMEOUT':
      return 'NATIVE_CAPABILITY_TIMEOUT';
    case 'INTEGRITY_MISMATCH':
    case 'HASH_MISMATCH':
      return 'APK_HASH_MISMATCH';
    case 'PAYLOAD_TOO_LARGE':
    case 'TOO_LARGE':
      return 'APK_TOO_LARGE';
    case 'FAILURE_INVALID':
    case 'INVALID_INPUT':
    case 'FORMAT_NOT_INSTALLABLE':
      return 'APK_INVALID_PACKAGE';
    case 'INCOMPLETE_SPLIT_SET':
      return 'APK_SPLIT_SET_INVALID';
    case 'FAILURE_CONFLICT':
    case 'SIGNER_MISMATCH':
      return 'APK_SIGNATURE_MISMATCH';
    case 'SDK_INCOMPATIBLE':
      return 'APK_SDK_INCOMPATIBLE';
    case 'FAILURE_INCOMPATIBLE':
      return 'APK_ABI_INCOMPATIBLE';
    case 'FAILURE_STORAGE':
    case 'STORAGE_LOW':
      return 'INSTALL_STORAGE_INSUFFICIENT';
    case 'PENDING_USER_ACTION':
      return 'INSTALL_USER_ACTION_REQUIRED';
    case 'FAILURE_ABORTED':
    case 'USER_ABANDONED':
      return 'INSTALL_USER_CANCELLED';
    case 'POST_INSTALL_NOT_FOUND':
    case 'PACKAGE_NOT_FOUND':
      return 'INSTALLED_PACKAGE_NOT_FOUND';
    case 'NO_LAUNCHER_ACTIVITY':
    case 'ACTIVITY_NOT_FOUND':
      return 'LAUNCH_ACTIVITY_NOT_FOUND';
    case 'ACTIVITY_NOT_EXPORTED':
    case 'APP_DISABLED':
    case 'LAUNCH_FAILED':
      return 'LAUNCH_FAILED';
    case 'INSTALL_FAILURE':
      return 'INSTALL_FAILED';
    case 'HEALTH_CHECK_FAILED':
    case 'CAPABILITIES_UNAVAILABLE':
      return 'NATIVE_PLUGIN_NOT_REGISTERED';
    case 'PERMISSION_DENIED':
      return 'INSTALL_SESSION_CREATE_FAILED';
    case 'STAGING_FAILED':
    case 'URI_GRANT_REVOKED':
      return 'APK_STAGING_FAILED';
    default:
      if (code in ACTUAL_EXECUTION_ERROR_CATALOG) {
        return code as ActualExecutionErrorCode;
      }
      return 'INSTALL_FAILED';
  }
}

export function createActualExecutionDiagnostic(params: {
  rawCode?: string | null;
  rawDetail?: string | null;
  projectId?: string;
  sessionId?: string | number | null;
  evidenceOrigin?: ActualExecutionEvidenceOrigin;
}): ActualExecutionDiagnostic {
  const code = mapRawExecutionErrorToCode(params.rawCode);
  const meta = ACTUAL_EXECUTION_ERROR_CATALOG[code];
  return {
    code,
    safeMessage: meta.safeMessage,
    redactedTechnicalDetail: redactExecutionDetail(params.rawDetail),
    retryable: meta.retryable,
    projectId: params.projectId,
    sessionId: params.sessionId ?? null,
    evidenceOrigin: params.evidenceOrigin ?? meta.defaultEvidenceOrigin,
    suggestedRecovery: meta.suggestedRecovery,
  };
}
