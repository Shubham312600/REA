import type { AppError, ErrorCategory } from './models';
import { sanitizeRuntimeDetail } from './logger';
import { makeDiagnosticId } from './security';
import type { NativeBridgeError } from './nativeBridge';

export interface TypedErrorMetadata {
  code: string;
  retryable: boolean;
  defaultRemediation: string;
}

export const ERROR_CATALOG: Record<ErrorCategory, TypedErrorMetadata> = {
  INVALID_INPUT: {
    code: 'ERR_INVALID_INPUT',
    retryable: true,
    defaultRemediation: 'Check the selected file or input parameters and try again.',
  },
  PERMISSION_DENIED: {
    code: 'ERR_PERMISSION_DENIED',
    retryable: true,
    defaultRemediation: 'Grant the requested file or platform permission, or use a local read-only file.',
  },
  STORAGE_UNAVAILABLE: {
    code: 'ERR_STORAGE_UNAVAILABLE',
    retryable: false,
    defaultRemediation: 'Disable private browsing storage restrictions or use a standard browser window.',
  },
  QUOTA_EXCEEDED: {
    code: 'ERR_QUOTA_EXCEEDED',
    retryable: true,
    defaultRemediation: 'Clear derived caches or remove unused projects in Diagnostics → Storage & Cache.',
  },
  RESOURCE_LIMIT_EXCEEDED: {
    code: 'ERR_RESOURCE_LIMIT_EXCEEDED',
    retryable: true,
    defaultRemediation: 'Adjust the safety preset in Settings or inspect a smaller APK package.',
  },
  CORRUPT_ARCHIVE: {
    code: 'ERR_CORRUPT_ARCHIVE',
    retryable: false,
    defaultRemediation: 'Verify the source file checksum and re-export or obtain an intact APK archive.',
  },
  UNSUPPORTED_FORMAT: {
    code: 'ERR_UNSUPPORTED_FORMAT',
    retryable: false,
    defaultRemediation: 'Select a valid .apk, .apks, or .xapk file or supported static artifact.',
  },
  PARSER_FAILURE: {
    code: 'ERR_PARSER_FAILURE',
    retryable: false,
    defaultRemediation: 'Inspect the diagnostic ID and warnings. The file may use unsupported or malformed encoding.',
  },
  BRIDGE_UNAVAILABLE: {
    code: 'ERR_BRIDGE_UNAVAILABLE',
    retryable: false,
    defaultRemediation: 'This operation requires a native Android host; continue using static inspection in browser mode.',
  },
  PROVIDER_UNAVAILABLE: {
    code: 'ERR_PROVIDER_UNAVAILABLE',
    retryable: true,
    defaultRemediation: 'Connect an authorized provider or attach an exported test log file instead.',
  },
  SIGNING_FAILURE: {
    code: 'ERR_SIGNING_FAILURE',
    retryable: false,
    defaultRemediation: 'Signing requires an isolated Android build toolchain with user-supplied credentials.',
  },
  INSTALL_FAILURE: {
    code: 'ERR_INSTALL_FAILURE',
    retryable: false,
    defaultRemediation: 'Package installation is unavailable in web browsers. Use an Android device with PackageInstaller.',
  },
  INTEGRITY_MISMATCH: {
    code: 'ERR_INTEGRITY_MISMATCH',
    retryable: false,
    defaultRemediation: 'Do not trust stale or modified data. Re-import the original immutable APK or clear derived cache.',
  },
  CANCELLED: {
    code: 'ERR_CANCELLED',
    retryable: true,
    defaultRemediation: 'Operation cancelled by user. Restart it anytime.',
  },
  INTERNAL: {
    code: 'ERR_INTERNAL',
    retryable: true,
    defaultRemediation: 'Retry once. If the issue repeats, export a redacted diagnostic bundle.',
  },
};

export interface CreateTypedErrorOptions {
  category: ErrorCategory;
  userMessage: string;
  sourceStage: string;
  technicalDetail?: string;
  code?: string;
  retryable?: boolean;
  remediation?: string;
  diagnosticId?: string;
}

/**
 * Builds a structured, redacted AppError carrying stable code, retryability,
 * remediation guidance, source stage, and a traceable diagnostic ID.
 */
export function createTypedError(options: CreateTypedErrorOptions): AppError {
  const catalog = ERROR_CATALOG[options.category];
  const safeUser = sanitizeRuntimeDetail(options.userMessage, 320).text;
  const safeDetail = options.technicalDetail
    ? sanitizeRuntimeDetail(options.technicalDetail, 480).text
    : undefined;
  return {
    category: options.category,
    code: options.code ?? catalog.code,
    userMessage: safeUser,
    technicalDetail: safeDetail,
    retryable: options.retryable ?? catalog.retryable,
    remediation: options.remediation ?? catalog.defaultRemediation,
    sourceStage: sanitizeRuntimeDetail(options.sourceStage, 80).text,
    diagnosticId: options.diagnosticId ?? makeDiagnosticId(options.category.slice(0, 3)),
  };
}

/**
 * Classifies an unknown thrown value into a safe, typed AppError with redacted details.
 */
export function classifyUnknownError(err: unknown, sourceStage: string): AppError {
  if (
    err &&
    typeof err === 'object' &&
    'category' in err &&
    'diagnosticId' in err &&
    'userMessage' in err
  ) {
    const existing = err as AppError;
    return createTypedError({
      category: existing.category,
      code: existing.code,
      userMessage: existing.userMessage,
      technicalDetail: existing.technicalDetail,
      retryable: existing.retryable,
      remediation: existing.remediation,
      sourceStage: existing.sourceStage ?? sourceStage,
      diagnosticId: existing.diagnosticId,
    });
  }

  const name =
    err && typeof err === 'object' && 'name' in err && typeof err.name === 'string'
      ? err.name
      : '';
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : String(err ?? 'Unknown error');
  const combined = `${name ? `${name}: ` : ''}${rawMessage}`;

  if (name === 'AbortError' || /aborted|cancelled/i.test(rawMessage)) {
    return createTypedError({
      category: 'CANCELLED',
      userMessage: 'The operation was cancelled before completing.',
      technicalDetail: combined,
      sourceStage,
    });
  }
  if (name === 'QuotaExceededError' || /quota/i.test(rawMessage)) {
    return createTypedError({
      category: 'QUOTA_EXCEEDED',
      userMessage: 'Local browser storage quota was exceeded while saving data.',
      technicalDetail: combined,
      sourceStage,
    });
  }
  if (
    name === 'SecurityError' ||
    name === 'InvalidStateError' ||
    /indexeddb is unavailable|private browsing/i.test(rawMessage)
  ) {
    return createTypedError({
      category: 'STORAGE_UNAVAILABLE',
      userMessage: 'Local browser storage is unavailable in this session.',
      technicalDetail: combined,
      sourceStage,
    });
  }
  if (/integrity|checksum|hash mismatch/i.test(rawMessage)) {
    return createTypedError({
      category: 'INTEGRITY_MISMATCH',
      userMessage: 'Data integrity verification failed and the operation was halted safely.',
      technicalDetail: combined,
      sourceStage,
    });
  }
  if (/corrupt|truncated|eocd|invalid zip/i.test(rawMessage)) {
    return createTypedError({
      category: 'CORRUPT_ARCHIVE',
      userMessage: 'The selected archive appears truncated or corrupted.',
      technicalDetail: combined,
      sourceStage,
    });
  }

  return createTypedError({
    category: 'INTERNAL',
    userMessage: 'An unexpected error occurred during this operation.',
    technicalDetail: combined,
    sourceStage,
  });
}

/**
 * Maps a strict NativeBridgeError response into the shared typed AppError model.
 */
export function mapNativeBridgeErrorToAppError(
  bridgeErr: NativeBridgeError,
  sourceStage = 'native_bridge',
): AppError {
  const categoryMap: Record<NativeBridgeError['code'], ErrorCategory> = {
    BRIDGE_UNAVAILABLE: 'BRIDGE_UNAVAILABLE',
    UNTRUSTED_ORIGIN: 'PERMISSION_DENIED',
    INVALID_SESSION: 'PERMISSION_DENIED',
    PAYLOAD_TOO_LARGE: 'RESOURCE_LIMIT_EXCEEDED',
    MALFORMED_MESSAGE: 'INVALID_INPUT',
    COMMAND_NOT_ALLOWED: 'PERMISSION_DENIED',
    PERMISSION_DENIED: 'PERMISSION_DENIED',
    URI_GRANT_REVOKED: 'PERMISSION_DENIED',
  };
  return createTypedError({
    category: categoryMap[bridgeErr.code],
    code: `BRIDGE_${bridgeErr.code}`,
    userMessage: bridgeErr.message,
    technicalDetail: `code=${bridgeErr.code}`,
    sourceStage,
    retryable: bridgeErr.code === 'URI_GRANT_REVOKED' || bridgeErr.code === 'PERMISSION_DENIED',
  });
}

/**
 * Formats an AppError into a compact, redacted object safe for diagnostic export.
 */
export function formatSafeErrorForExport(err: AppError): AppError {
  return createTypedError({
    category: err.category,
    code: err.code,
    userMessage: err.userMessage,
    technicalDetail: err.technicalDetail,
    retryable: err.retryable,
    remediation: err.remediation,
    sourceStage: err.sourceStage ?? 'unknown',
    diagnosticId: err.diagnosticId,
  });
}
