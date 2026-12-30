import type { AppError, SecurityLimitPreset, SecurityLimits } from './models';

export const SECURITY_POLICY = {
  AUTO_INSTALL_ALLOWED: false,
  DYNAMIC_CODE_LOADING_ALLOWED: false,
  EXTRACTED_NATIVE_EXECUTION_ALLOWED: false,
  ORIGINAL_SOURCE_READ_ONLY: true,
  BROAD_STORAGE_PERMISSION_REQUIRED: false,
  ACCESSIBILITY_WORKAROUND_ALLOWED: false,
  ROOT_REQUIRED_FOR_STANDARD_MODE: false,
} as const;

export const APP_BUILD_INFO = {
  versionName: '2.0.106',
  versionCode: 208,
  applicationId: 'com.aistudio.apkinspector.vkmqtr',
  modeValue: 'Offline-first • Static-safe',
} as const;

export function createSecurityLimitsFromPreset(preset: SecurityLimitPreset): SecurityLimits {
  switch (preset) {
    case 'CONSERVATIVE':
      return {
        maxApkSizeBytes: 100 * 1024 * 1024,
        maxExtractedEntries: 10_000,
        maxTotalExtractedBytes: 512 * 1024 * 1024,
        maxSingleEntryBytes: 64 * 1024 * 1024,
        maxEntryPathLength: 512,
        maxDirectoryDepth: 32,
        maxCompressionRatio: 50.0,
        minCompressionRatioCheckBytes: 64 * 1024,
        minFreeStorageBufferBytes: 32 * 1024 * 1024,
      };
    case 'WORKSTATION':
      return {
        maxApkSizeBytes: 512 * 1024 * 1024,
        maxExtractedEntries: 60_000,
        maxTotalExtractedBytes: 2 * 1024 * 1024 * 1024,
        maxSingleEntryBytes: 256 * 1024 * 1024,
        maxEntryPathLength: 512,
        maxDirectoryDepth: 32,
        maxCompressionRatio: 150.0,
        minCompressionRatioCheckBytes: 64 * 1024,
        minFreeStorageBufferBytes: 32 * 1024 * 1024,
      };
    case 'STANDARD':
    default:
      return {
        maxApkSizeBytes: 250 * 1024 * 1024,
        maxExtractedEntries: 25_000,
        maxTotalExtractedBytes: 1024 * 1024 * 1024,
        maxSingleEntryBytes: 128 * 1024 * 1024,
        maxEntryPathLength: 512,
        maxDirectoryDepth: 32,
        maxCompressionRatio: 100.0,
        minCompressionRatioCheckBytes: 64 * 1024,
        minFreeStorageBufferBytes: 32 * 1024 * 1024,
      };
  }
}

export function formatMegabytes(bytes: number): string {
  const mb = Math.round(bytes / (1024 * 1024));
  if (mb >= 1024 && mb % 1024 === 0) {
    return `${mb / 1024} GB`;
  }
  return `${mb} MB`;
}

export function makeDiagnosticId(prefix = 'DIAG'): string {
  const rand = Math.random().toString(16).slice(2, 8).toUpperCase();
  const ts = Date.now().toString(36).slice(-4).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
}

export function makeAppError(
  category: AppError['category'],
  userMessage: string,
  technicalDetail?: string,
): AppError {
  return {
    category,
    userMessage,
    technicalDetail,
    diagnosticId: makeDiagnosticId(category.slice(0, 3)),
  };
}

export function validateApkSize(byteSize: number, limits: SecurityLimits): AppError | null {
  if (byteSize <= 0) {
    return makeAppError(
      'INVALID_INPUT',
      'Selected file size must be greater than zero bytes.',
      `byteSize=${byteSize}`,
    );
  }
  if (byteSize > limits.maxApkSizeBytes) {
    return makeAppError(
      'RESOURCE_LIMIT_EXCEEDED',
      `APK exceeds the configured ${formatMegabytes(limits.maxApkSizeBytes)} size limit.`,
      `byteSize=${byteSize}, limit=${limits.maxApkSizeBytes}`,
    );
  }
  return null;
}

export function validateSingleEntrySize(entryBytes: number, limits: SecurityLimits): AppError | null {
  if (entryBytes > limits.maxSingleEntryBytes) {
    return makeAppError(
      'RESOURCE_LIMIT_EXCEEDED',
      `An archive entry exceeds the configured ${formatMegabytes(limits.maxSingleEntryBytes)} per-entry limit.`,
      `entryBytes=${entryBytes}, limit=${limits.maxSingleEntryBytes}`,
    );
  }
  return null;
}

export function validateCompressionRatio(
  compressedBytes: number,
  uncompressedBytes: number,
  limits: SecurityLimits,
): AppError | null {
  if (uncompressedBytes < limits.minCompressionRatioCheckBytes) {
    return null;
  }
  if (compressedBytes <= 0) {
    return makeAppError(
      'RESOURCE_LIMIT_EXCEEDED',
      'Archive entry has suspicious compression metadata (possible decompression bomb).',
      `compressed=${compressedBytes}, uncompressed=${uncompressedBytes}`,
    );
  }
  const ratio = uncompressedBytes / compressedBytes;
  if (ratio > limits.maxCompressionRatio) {
    return makeAppError(
      'RESOURCE_LIMIT_EXCEEDED',
      `Archive compression ratio (${ratio.toFixed(1)}:1) exceeds the ${Math.floor(limits.maxCompressionRatio)}:1 safety cap.`,
      `ratio=${ratio.toFixed(2)}, limit=${limits.maxCompressionRatio}`,
    );
  }
  return null;
}

/**
 * Validates untrusted relative archive or workspace entry paths (SafePathValidator.kt)
 */
export function validateSafeArchivePath(
  untrustedRelativePath: string,
  limits: SecurityLimits,
): { ok: true; normalizedPath: string } | { ok: false; error: AppError } {
  if (!untrustedRelativePath || untrustedRelativePath.trim().length === 0) {
    return {
      ok: false,
      error: makeAppError('INVALID_INPUT', 'Entry path cannot be empty.', 'blank_entry_path'),
    };
  }
  if (untrustedRelativePath.length > limits.maxEntryPathLength) {
    return {
      ok: false,
      error: makeAppError(
        'RESOURCE_LIMIT_EXCEEDED',
        `Entry path exceeds maximum allowed length (${limits.maxEntryPathLength}).`,
        `length=${untrustedRelativePath.length}`,
      ),
    };
  }
  for (let i = 0; i < untrustedRelativePath.length; i++) {
    const code = untrustedRelativePath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return {
        ok: false,
        error: makeAppError(
          'INVALID_INPUT',
          'Entry path contains forbidden control characters.',
          'control_char_rejected',
        ),
      };
    }
  }
  if (/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(untrustedRelativePath)) {
    return {
      ok: false,
      error: makeAppError(
        'INVALID_INPUT',
        'Entry path contains forbidden Unicode bidirectional override characters.',
        'bidi_control_rejected',
      ),
    };
  }
  if (
    untrustedRelativePath.startsWith('/') ||
    untrustedRelativePath.startsWith('\\') ||
    untrustedRelativePath.includes('\\') ||
    /^[A-Za-z]:/.test(untrustedRelativePath)
  ) {
    return {
      ok: false,
      error: makeAppError(
        'INVALID_INPUT',
        'Absolute or non-POSIX entry paths are not permitted.',
        'absolute_or_backslash_path_rejected',
      ),
    };
  }
  const segments = untrustedRelativePath.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) {
    return {
      ok: false,
      error: makeAppError(
        'INVALID_INPUT',
        'Entry path does not resolve to a valid child name.',
        'empty_segments',
      ),
    };
  }
  if (segments.some((s) => s === '.' || s === '..')) {
    return {
      ok: false,
      error: makeAppError(
        'INVALID_INPUT',
        'Relative traversal segments are not permitted in entry paths.',
        'traversal_segment_rejected',
      ),
    };
  }
  if (segments.length > limits.maxDirectoryDepth) {
    return {
      ok: false,
      error: makeAppError(
        'RESOURCE_LIMIT_EXCEEDED',
        `Entry path exceeds maximum directory depth (${limits.maxDirectoryDepth}).`,
        `depth=${segments.length}`,
      ),
    };
  }
  return { ok: true, normalizedPath: segments.join('/') };
}

export async function sha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const digestInput = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : bytes.slice().buffer;
  const hashBuffer = await crypto.subtle.digest('SHA-256', digestInput);
  const hashArray = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < hashArray.length; i++) {
    hex += hashArray[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function sha256HexString(text: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(text));
}
