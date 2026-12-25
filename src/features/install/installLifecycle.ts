import type {
  CapabilityHealth,
  NativeCapabilityHandshake,
  PackageInstallVerification,
} from '../../core/providers/providerContracts';
import {
  validateWorkspaceRelativePath,
  type NativeProjectArtifact,
} from '../workspace/workspaceJournal';

export type InstallState =
  | 'IDLE'
  | 'PREFLIGHT'
  | 'USER_CONFIRMATION'
  | 'SESSION_CREATED'
  | 'WRITING'
  | 'COMMIT_SUBMITTED'
  | 'USER_ACTION_REQUIRED'
  | 'INSTALLING'
  | 'VERIFYING'
  | 'INSTALLED_VERIFIED'
  | 'INSTALLED_UNVERIFIED'
  | 'CANCELLED'
  | 'FAILED'
  | 'TIMED_OUT'
  | 'UNKNOWN_REQUIRES_RECHECK';

export type NativeInstallStatusCode =
  | 'PENDING_USER_ACTION'
  | 'SUCCESS'
  | 'FAILURE_ABORTED'
  | 'FAILURE_BLOCKED'
  | 'FAILURE_CONFLICT'
  | 'FAILURE_INCOMPATIBLE'
  | 'FAILURE_INVALID'
  | 'FAILURE_STORAGE'
  | 'UNKNOWN';

export type InstallLifecycleEvent =
  | 'BEGIN_PREFLIGHT'
  | 'PREFLIGHT_OK'
  | 'PREFLIGHT_BLOCKED'
  | 'CONFIRM_INSTALL'
  | 'CANCEL_CONFIRMATION'
  | 'SESSION_OPENED'
  | 'WRITE_STARTED'
  | 'COMMIT_ACKNOWLEDGED'
  | 'STATUS_PENDING_USER_ACTION'
  | 'STATUS_SUCCESS'
  | 'STATUS_ABORTED'
  | 'STATUS_FAILURE'
  | 'VERIFY_CONFIRMED'
  | 'VERIFY_UNVERIFIED'
  | 'VERIFY_FAILED'
  | 'TIMEOUT'
  | 'UNKNOWN_STATUS'
  | 'RESET';

export interface InstallPreflightIssue {
  code:
    | 'BROWSER_SANDBOX'
    | 'INSTALLER_UNAVAILABLE'
    | 'INSTALLER_PERMISSION_REQUIRED'
    | 'WORKSPACE_UNAVAILABLE'
    | 'NO_STAGED_ARTIFACT'
    | 'ARTIFACT_NOT_READY'
    | 'ARTIFACT_PROJECT_MISMATCH'
    | 'ARTIFACT_PATH_UNSAFE'
    | 'FORMAT_NOT_INSTALLABLE'
    | 'INCOMPLETE_SPLIT_SET'
    | 'PACKAGE_ID_MISSING'
    | 'SDK_INCOMPATIBLE'
    | 'STORAGE_LOW'
    | 'DOWNGRADE_DETECTED'
    | 'SIGNER_MISMATCH'
    | 'EXISTING_UPDATE';
  severity: 'BLOCKING' | 'WARNING' | 'INFO';
  message: string;
}

export interface InstallPreflightInput {
  projectId: string;
  handshake: NativeCapabilityHandshake | null;
  installerHealth: CapabilityHealth | null;
  workspaceHealth: CapabilityHealth | null;
  stagedArtifact: NativeProjectArtifact | null;
  appLabel: string;
  packageName: string | null;
  versionName: string | null;
  versionCode: number | null;
  minSdk: number | null;
  targetSdk: number | null;
  signingCertSha256: string | null;
  splitPaths?: string[];
  allSplitsValidated?: boolean;
  existingInstalledPackage?: PackageInstallVerification | null;
}

export interface InstallPreflightResult {
  canInstall: boolean;
  requiresPermissionGrant: boolean;
  disabledReason: string | null;
  issues: InstallPreflightIssue[];
  isUpdate: boolean;
  isDowngrade: boolean;
  signerMismatch: boolean;
  apkRelativePaths: string[];
  expectedSha256s: Record<string, string>;
}

export interface InstallConfirmationDetails {
  appLabel: string;
  packageName: string;
  versionLabel: string;
  versionCode: number | null;
  sizeBytes: number;
  sha256: string;
  signerFingerprint: string | null;
  splitCount: number;
  isUpdate: boolean;
  isDowngrade: boolean;
  signerMismatch: boolean;
  warnings: string[];
  androidConfirmationNotice: string;
}

export interface InstallReceipt {
  receiptId: string;
  projectId: string;
  packageName: string;
  sessionId: number;
  verificationState: 'INSTALLED_VERIFIED' | 'INSTALLED_UNVERIFIED';
  observedVersionName: string | null;
  observedVersionCode: number | null;
  observedCertSha256: string | null;
  expectedVersionCode: number | null;
  expectedCertSha256: string | null;
  mismatches: string[];
  note: string;
  verifiedAtMs: number;
  evidenceType: 'OBSERVED_DEVICE';
}

export interface InstallSessionRecord {
  projectId: string;
  artifactId: string;
  sessionId: number | null;
  packageName: string;
  appLabel: string;
  expectedVersionCode: number | null;
  expectedCertSha256: string | null;
  state: InstallState;
  statusCode: NativeInstallStatusCode | null;
  reasonCode: string | null;
  message: string;
  retryable: boolean;
  hasPendingConfirmationIntent: boolean;
  startedAtMs: number;
  updatedAtMs: number;
  receipt: InstallReceipt | null;
}

export const TERMINAL_INSTALL_STATES: ReadonlySet<InstallState> = new Set([
  'INSTALLED_VERIFIED',
  'INSTALLED_UNVERIFIED',
  'CANCELLED',
  'FAILED',
  'TIMED_OUT',
  'UNKNOWN_REQUIRES_RECHECK',
]);

export const PENDING_INSTALL_STATES: ReadonlySet<InstallState> = new Set([
  'SESSION_CREATED',
  'WRITING',
  'COMMIT_SUBMITTED',
  'USER_ACTION_REQUIRED',
  'INSTALLING',
  'VERIFYING',
]);

const VALID_TRANSITIONS: Record<InstallState, Partial<Record<InstallLifecycleEvent, InstallState>>> = {
  IDLE: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    RESET: 'IDLE',
  },
  PREFLIGHT: {
    PREFLIGHT_OK: 'USER_CONFIRMATION',
    PREFLIGHT_BLOCKED: 'FAILED',
    CANCEL_CONFIRMATION: 'IDLE',
    RESET: 'IDLE',
  },
  USER_CONFIRMATION: {
    CONFIRM_INSTALL: 'SESSION_CREATED',
    CANCEL_CONFIRMATION: 'CANCELLED',
    RESET: 'IDLE',
  },
  SESSION_CREATED: {
    WRITE_STARTED: 'WRITING',
    COMMIT_ACKNOWLEDGED: 'COMMIT_SUBMITTED',
    STATUS_ABORTED: 'CANCELLED',
    STATUS_FAILURE: 'FAILED',
    TIMEOUT: 'TIMED_OUT',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  WRITING: {
    COMMIT_ACKNOWLEDGED: 'COMMIT_SUBMITTED',
    STATUS_ABORTED: 'CANCELLED',
    STATUS_FAILURE: 'FAILED',
    TIMEOUT: 'TIMED_OUT',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  // Security invariant: COMMIT_SUBMITTED can NEVER jump directly to INSTALLED_VERIFIED.
  COMMIT_SUBMITTED: {
    STATUS_PENDING_USER_ACTION: 'USER_ACTION_REQUIRED',
    STATUS_SUCCESS: 'VERIFYING',
    STATUS_ABORTED: 'CANCELLED',
    STATUS_FAILURE: 'FAILED',
    TIMEOUT: 'TIMED_OUT',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  USER_ACTION_REQUIRED: {
    STATUS_PENDING_USER_ACTION: 'USER_ACTION_REQUIRED',
    STATUS_SUCCESS: 'VERIFYING',
    STATUS_ABORTED: 'CANCELLED',
    STATUS_FAILURE: 'FAILED',
    TIMEOUT: 'TIMED_OUT',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  INSTALLING: {
    STATUS_PENDING_USER_ACTION: 'USER_ACTION_REQUIRED',
    STATUS_SUCCESS: 'VERIFYING',
    STATUS_ABORTED: 'CANCELLED',
    STATUS_FAILURE: 'FAILED',
    TIMEOUT: 'TIMED_OUT',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  VERIFYING: {
    VERIFY_CONFIRMED: 'INSTALLED_VERIFIED',
    VERIFY_UNVERIFIED: 'INSTALLED_UNVERIFIED',
    VERIFY_FAILED: 'FAILED',
    TIMEOUT: 'TIMED_OUT',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  INSTALLED_VERIFIED: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    RESET: 'IDLE',
  },
  INSTALLED_UNVERIFIED: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    RESET: 'IDLE',
  },
  CANCELLED: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    RESET: 'IDLE',
  },
  FAILED: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    RESET: 'IDLE',
  },
  TIMED_OUT: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    STATUS_PENDING_USER_ACTION: 'USER_ACTION_REQUIRED',
    STATUS_SUCCESS: 'VERIFYING',
    UNKNOWN_STATUS: 'UNKNOWN_REQUIRES_RECHECK',
    RESET: 'IDLE',
  },
  UNKNOWN_REQUIRES_RECHECK: {
    BEGIN_PREFLIGHT: 'PREFLIGHT',
    STATUS_PENDING_USER_ACTION: 'USER_ACTION_REQUIRED',
    STATUS_SUCCESS: 'VERIFYING',
    STATUS_ABORTED: 'CANCELLED',
    STATUS_FAILURE: 'FAILED',
    RESET: 'IDLE',
  },
};

export function transitionInstallState(
  current: InstallState,
  event: InstallLifecycleEvent,
): InstallState {
  const next = VALID_TRANSITIONS[current]?.[event];
  if (!next) {
    throw new Error(`Invalid install lifecycle transition: ${current} --(${event})--> ?`);
  }
  return next;
}

export function isTerminalInstallState(state: InstallState): boolean {
  return TERMINAL_INSTALL_STATES.has(state);
}

export function isPendingInstallState(state: InstallState): boolean {
  return PENDING_INSTALL_STATES.has(state);
}

export function isRetryableFailure(record: InstallSessionRecord | null): boolean {
  if (!record) return false;
  return (
    record.retryable &&
    (record.state === 'FAILED' ||
      record.state === 'CANCELLED' ||
      record.state === 'TIMED_OUT' ||
      record.state === 'UNKNOWN_REQUIRES_RECHECK')
  );
}

function normalizeCertHex(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function evaluateInstallPreflight(input: InstallPreflightInput): InstallPreflightResult {
  const issues: InstallPreflightIssue[] = [];
  let requiresPermissionGrant = false;
  let isUpdate = false;
  let isDowngrade = false;
  let signerMismatch = false;

  const isNative = Boolean(
    input.handshake?.nativeHostAvailable && input.handshake.activeEngine === 'NATIVE_ANDROID_HOST',
  );

  if (!isNative) {
    issues.push({
      code: 'BROWSER_SANDBOX',
      severity: 'BLOCKING',
      message: 'Android PackageInstaller is unavailable inside a web browser sandbox.',
    });
  } else {
    const permissionDenied =
      input.installerHealth?.state === 'PERMISSION_REQUIRED' ||
      input.handshake?.deviceInfo?.canRequestPackageInstalls === false;

    if (permissionDenied) {
      requiresPermissionGrant = true;
      issues.push({
        code: 'INSTALLER_PERMISSION_REQUIRED',
        severity: 'BLOCKING',
        message:
          input.installerHealth?.state === 'PERMISSION_REQUIRED' && input.installerHealth.safeMessage
            ? input.installerHealth.safeMessage
            : 'Grant "Install unknown apps" permission in Android settings before installing.',
      });
    } else if (!input.installerHealth || input.installerHealth.state !== 'READY') {
      issues.push({
        code: 'INSTALLER_UNAVAILABLE',
        severity: 'BLOCKING',
        message:
          input.installerHealth?.safeMessage ??
          'ReaPackageInstaller plugin is not healthy or not registered.',
      });
    }

    if (input.workspaceHealth && input.workspaceHealth.state !== 'READY') {
      issues.push({
        code: 'WORKSPACE_UNAVAILABLE',
        severity: 'BLOCKING',
        message:
          input.workspaceHealth.safeMessage ??
          'ReaWorkspace plugin is not healthy; staged APK cannot be verified.',
      });
    }
  }

  const artifact = input.stagedArtifact;
  const apkRelativePaths: string[] = [];
  const expectedSha256s: Record<string, string> = {};

  if (!artifact) {
    issues.push({
      code: 'NO_STAGED_ARTIFACT',
      severity: 'BLOCKING',
      message: 'No verified native-staged APK is linked to this project. Import via native SAF first.',
    });
  } else {
    if (artifact.projectId !== input.projectId) {
      issues.push({
        code: 'ARTIFACT_PROJECT_MISMATCH',
        severity: 'BLOCKING',
        message: 'Staged artifact belongs to a different project workspace.',
      });
    }
    if (artifact.stagingState !== 'READY' || artifact.integrity !== 'VERIFIED') {
      issues.push({
        code: 'ARTIFACT_NOT_READY',
        severity: 'BLOCKING',
        message: 'Staged artifact has not completed SHA-256 verification.',
      });
    }
    if (!validateWorkspaceRelativePath(artifact.relativePath, artifact.projectId).ok) {
      issues.push({
        code: 'ARTIFACT_PATH_UNSAFE',
        severity: 'BLOCKING',
        message: 'Staged artifact path escapes the project workspace boundary.',
      });
    }
    const containerType = artifact.sourceContainerType ?? 'APK';
    if (artifact.installable === false || (containerType !== 'APK' && containerType !== 'APKS')) {
      issues.push({
        code: 'FORMAT_NOT_INSTALLABLE',
        severity: 'BLOCKING',
        message: `Package format "${containerType}" requires validated split extraction before PackageInstaller can install it.`,
      });
    }

    const candidatePaths =
      input.splitPaths && input.splitPaths.length > 0 ? input.splitPaths : [artifact.relativePath];
    if (candidatePaths.length > 1 && input.allSplitsValidated === false) {
      issues.push({
        code: 'INCOMPLETE_SPLIT_SET',
        severity: 'BLOCKING',
        message: 'Not all split APK files are validated. Complete split validation before installing.',
      });
    }
    for (const rel of candidatePaths) {
      if (!validateWorkspaceRelativePath(rel, artifact.projectId).ok) {
        issues.push({
          code: 'ARTIFACT_PATH_UNSAFE',
          severity: 'BLOCKING',
          message: `Split path "${rel}" escapes the project workspace boundary.`,
        });
      } else {
        apkRelativePaths.push(rel);
      }
    }
    if (artifact.sha256) {
      expectedSha256s[artifact.relativePath] = artifact.sha256.toLowerCase();
    }
  }

  if (!input.packageName || input.packageName.trim().length === 0) {
    issues.push({
      code: 'PACKAGE_ID_MISSING',
      severity: 'WARNING',
      message:
        'Package name has not been parsed yet; post-install PackageManager verification requires a package ID.',
    });
  }

  const deviceSdk = input.handshake?.deviceInfo?.sdkInt ?? null;
  if (deviceSdk !== null && input.minSdk !== null && input.minSdk > deviceSdk) {
    issues.push({
      code: 'SDK_INCOMPATIBLE',
      severity: 'BLOCKING',
      message: `APK requires Android API ${input.minSdk}, but this device runs API ${deviceSdk}.`,
    });
  }

  const availableBytes = input.handshake?.deviceInfo?.internalAvailableBytes ?? null;
  if (availableBytes !== null && artifact && artifact.sizeBytes > 0) {
    const requiredBuffer = Math.max(artifact.sizeBytes * 2, 64 * 1024 * 1024);
    if (availableBytes < requiredBuffer) {
      issues.push({
        code: 'STORAGE_LOW',
        severity: 'BLOCKING',
        message: 'Insufficient internal storage headroom for safe PackageInstaller staging.',
      });
    }
  }

  const existing = input.existingInstalledPackage;
  if (existing?.installed) {
    isUpdate = true;
    issues.push({
      code: 'EXISTING_UPDATE',
      severity: 'INFO',
      message: `Package is already installed (v${existing.versionName ?? 'unknown'}, code ${existing.versionCode ?? 'unknown'}). Android will attempt an in-place update.`,
    });

    if (
      typeof existing.versionCode === 'number' &&
      typeof input.versionCode === 'number' &&
      input.versionCode < existing.versionCode
    ) {
      isDowngrade = true;
      issues.push({
        code: 'DOWNGRADE_DETECTED',
        severity: 'WARNING',
        message: `Version downgrade detected (installed code ${existing.versionCode} → staged code ${input.versionCode}). Android typically rejects downgrades.`,
      });
    }

    const existingCert = normalizeCertHex(existing.signingCertSha256);
    const stagedCert = normalizeCertHex(input.signingCertSha256);
    if (existingCert && stagedCert && existingCert !== stagedCert) {
      signerMismatch = true;
      issues.push({
        code: 'SIGNER_MISMATCH',
        severity: 'WARNING',
        message:
          'Signing certificate fingerprint differs from the installed package. Android will reject this update with a conflict error unless the existing app is uninstalled first.',
      });
    }
  }

  const blockingIssue = issues.find((i) => i.severity === 'BLOCKING') ?? null;

  return {
    canInstall: blockingIssue === null,
    requiresPermissionGrant,
    disabledReason: blockingIssue ? blockingIssue.message : null,
    issues,
    isUpdate,
    isDowngrade,
    signerMismatch,
    apkRelativePaths,
    expectedSha256s,
  };
}

export function buildInstallConfirmationDetails(
  input: InstallPreflightInput,
  preflight: InstallPreflightResult,
): InstallConfirmationDetails {
  const warnings = preflight.issues
    .filter((i) => i.severity === 'WARNING' || i.severity === 'INFO')
    .map((i) => i.message);
  return {
    appLabel: input.appLabel,
    packageName: input.packageName ?? 'Unknown package ID',
    versionLabel: input.versionName ?? 'unknown',
    versionCode: input.versionCode,
    sizeBytes: input.stagedArtifact?.sizeBytes ?? 0,
    sha256: input.stagedArtifact?.sha256 ?? 'unavailable',
    signerFingerprint: input.signingCertSha256 ?? null,
    splitCount: Math.max(preflight.apkRelativePaths.length, 1),
    isUpdate: preflight.isUpdate,
    isDowngrade: preflight.isDowngrade,
    signerMismatch: preflight.signerMismatch,
    warnings,
    androidConfirmationNotice:
      'Submitting creates an Android PackageInstaller session. Installation only completes after you confirm the official Android system prompt.',
  };
}

export interface NativeStatusOutcome {
  event: InstallLifecycleEvent;
  nextState: InstallState;
  retryable: boolean;
  reasonCode: string;
  userMessage: string;
}

export function mapNativeStatusToInstallOutcome(
  statusCode: NativeInstallStatusCode,
  rawMessage?: string | null,
): NativeStatusOutcome {
  const cleanDetail = rawMessage ? ` (${rawMessage.slice(0, 160)})` : '';
  switch (statusCode) {
    case 'PENDING_USER_ACTION':
      return {
        event: 'STATUS_PENDING_USER_ACTION',
        nextState: 'USER_ACTION_REQUIRED',
        retryable: false,
        reasonCode: 'PENDING_USER_ACTION',
        userMessage: 'Waiting for you to confirm installation in the Android system dialog.',
      };
    case 'SUCCESS':
      return {
        event: 'STATUS_SUCCESS',
        nextState: 'VERIFYING',
        retryable: false,
        reasonCode: 'STATUS_SUCCESS',
        userMessage: 'Android reported install success. Verifying package with PackageManager…',
      };
    case 'FAILURE_ABORTED':
      return {
        event: 'STATUS_ABORTED',
        nextState: 'CANCELLED',
        retryable: true,
        reasonCode: 'FAILURE_ABORTED',
        userMessage: `Installation was cancelled or aborted${cleanDetail}.`,
      };
    case 'FAILURE_BLOCKED':
      return {
        event: 'STATUS_FAILURE',
        nextState: 'FAILED',
        retryable: false,
        reasonCode: 'FAILURE_BLOCKED',
        userMessage: `Android blocked installation due to device policy or Play Protect${cleanDetail}.`,
      };
    case 'FAILURE_CONFLICT':
      return {
        event: 'STATUS_FAILURE',
        nextState: 'FAILED',
        retryable: false,
        reasonCode: 'FAILURE_CONFLICT',
        userMessage: `Package conflict (usually a different signing certificate or existing version)${cleanDetail}.`,
      };
    case 'FAILURE_INCOMPATIBLE':
      return {
        event: 'STATUS_FAILURE',
        nextState: 'FAILED',
        retryable: false,
        reasonCode: 'FAILURE_INCOMPATIBLE',
        userMessage: `APK is incompatible with this device's Android version or CPU ABI${cleanDetail}.`,
      };
    case 'FAILURE_INVALID':
      return {
        event: 'STATUS_FAILURE',
        nextState: 'FAILED',
        retryable: false,
        reasonCode: 'FAILURE_INVALID',
        userMessage: `Android rejected the APK archive as invalid or corrupt${cleanDetail}.`,
      };
    case 'FAILURE_STORAGE':
      return {
        event: 'STATUS_FAILURE',
        nextState: 'FAILED',
        retryable: true,
        reasonCode: 'FAILURE_STORAGE',
        userMessage: `Installation failed due to insufficient device storage${cleanDetail}. Free space and retry.`,
      };
    default:
      return {
        event: 'UNKNOWN_STATUS',
        nextState: 'UNKNOWN_REQUIRES_RECHECK',
        retryable: true,
        reasonCode: 'STATUS_UNKNOWN',
        userMessage: `Received an unrecognized installer status${cleanDetail}. Recheck package status before retrying.`,
      };
  }
}

export interface PostInstallVerificationOutcome {
  state: 'INSTALLED_VERIFIED' | 'INSTALLED_UNVERIFIED' | 'FAILED';
  mismatches: string[];
  note: string;
}

export function evaluatePostInstallVerification(
  expected: {
    packageName: string;
    expectedVersionCode?: number | null;
    expectedCertSha256?: string | null;
  },
  observed: PackageInstallVerification | null,
  options?: { visibilityRestricted?: boolean },
): PostInstallVerificationOutcome {
  if (!observed) {
    return {
      state: 'INSTALLED_UNVERIFIED',
      mismatches: ['PackageManager verification response was unavailable.'],
      note: 'Android reported success, but PackageManager could not confirm the package state.',
    };
  }

  if (!observed.installed) {
    if (options?.visibilityRestricted) {
      return {
        state: 'INSTALLED_UNVERIFIED',
        mismatches: ['Android package visibility restrictions prevented reading installed package details.'],
        note: 'Installation may have succeeded, but visibility limits prevent independent verification (INSTALLED_UNVERIFIED).',
      };
    }
    return {
      state: 'FAILED',
      mismatches: [`Package "${expected.packageName}" was not found in PackageManager after install.`],
      note: 'Post-install verification did not find the package on device.',
    };
  }

  const mismatches: string[] = [];
  if (
    typeof expected.expectedVersionCode === 'number' &&
    typeof observed.versionCode === 'number' &&
    observed.versionCode !== expected.expectedVersionCode
  ) {
    mismatches.push(
      `Expected versionCode ${expected.expectedVersionCode}, observed ${observed.versionCode}.`,
    );
  }

  const expCert = normalizeCertHex(expected.expectedCertSha256);
  const obsCert = normalizeCertHex(observed.signingCertSha256);
  if (expCert && obsCert && expCert !== obsCert) {
    mismatches.push(
      `Signing certificate mismatch (expected ${expCert.slice(0, 12)}…, observed ${obsCert.slice(0, 12)}…).`,
    );
  }

  if (mismatches.length > 0) {
    return {
      state: 'INSTALLED_UNVERIFIED',
      mismatches,
      note: 'Package is present on device, but one or more fields could not be matched to the staged APK metadata.',
    };
  }

  if (expected.expectedCertSha256 && !obsCert) {
    return {
      state: 'INSTALLED_UNVERIFIED',
      mismatches: ['Installed package signing certificate fingerprint was not exposed by Android.'],
      note: 'Package is installed with matching version, but signer fingerprint could not be independently confirmed.',
    };
  }

  return {
    state: 'INSTALLED_VERIFIED',
    mismatches: [],
    note: 'Verified installed package via Android PackageManager.',
  };
}

export type StrategyAReadinessLabel =
  | 'UNAVAILABLE'
  | 'NEEDS STAGED APK'
  | 'PERMISSION REQUIRED'
  | 'PREFLIGHT BLOCKED'
  | 'SESSION PENDING'
  | 'VERIFYING'
  | 'VERIFIED · LAUNCH READY'
  | 'READY TO INSTALL';

export type StrategyAReadinessAction =
  | 'UNAVAILABLE'
  | 'STAGE_APK'
  | 'GRANT_PERMISSION'
  | 'BLOCKED'
  | 'PENDING'
  | 'LAUNCH_VERIFIED'
  | 'INSTALL';

export interface StrategyAReadiness {
  label: StrategyAReadinessLabel;
  tone: 'ready' | 'caution' | 'error' | 'info';
  action: StrategyAReadinessAction;
}

const STRICT_ANDROID_PACKAGE_REGEX = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export function canLaunchVerifiedPackage(input: {
  isNative: boolean;
  verifiedPackageName: string | null | undefined;
  requestedPackageName: string | null | undefined;
  verificationState: string | null | undefined;
}): boolean {
  if (!input.isNative) return false;
  if (input.verificationState !== 'INSTALLED_VERIFIED') return false;
  const verified = (input.verifiedPackageName ?? '').trim();
  const requested = (input.requestedPackageName ?? '').trim();
  if (!verified || !requested) return false;
  if (!STRICT_ANDROID_PACKAGE_REGEX.test(verified)) return false;
  return verified === requested;
}

export function classifyStrategyAReadiness(input: {
  isNative: boolean;
  installerState: CapabilityHealth['state'] | null | undefined;
  hasStagedArtifact: boolean;
  preflight: InstallPreflightResult | null;
  installSessionState: InstallState | null | undefined;
  canLaunchVerified: boolean;
}): StrategyAReadiness {
  if (!input.isNative || input.installerState === 'UNSUPPORTED_PLATFORM') {
    return { label: 'UNAVAILABLE', tone: 'error', action: 'UNAVAILABLE' };
  }
  if (input.installSessionState && isPendingInstallState(input.installSessionState)) {
    return {
      label: input.installSessionState === 'VERIFYING' ? 'VERIFYING' : 'SESSION PENDING',
      tone: 'caution',
      action: 'PENDING',
    };
  }
  if (input.canLaunchVerified) {
    return { label: 'VERIFIED · LAUNCH READY', tone: 'ready', action: 'LAUNCH_VERIFIED' };
  }
  if (input.preflight?.requiresPermissionGrant || input.installerState === 'PERMISSION_REQUIRED') {
    return { label: 'PERMISSION REQUIRED', tone: 'caution', action: 'GRANT_PERMISSION' };
  }
  if (!input.hasStagedArtifact) {
    return { label: 'NEEDS STAGED APK', tone: 'caution', action: 'STAGE_APK' };
  }
  if (input.preflight?.canInstall) {
    return { label: 'READY TO INSTALL', tone: 'ready', action: 'INSTALL' };
  }
  if (input.installerState === 'UNAVAILABLE' || input.installerState === 'ERROR') {
    return { label: 'UNAVAILABLE', tone: 'error', action: 'UNAVAILABLE' };
  }
  return { label: 'PREFLIGHT BLOCKED', tone: 'error', action: 'BLOCKED' };
}

