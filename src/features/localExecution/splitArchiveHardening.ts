/**
 * Split APK and .apks/.xapk archive hardening helpers aligned with
 * native/android/plugins/ReaPackageInstallerPlugin.kt (v1.5.0).
 *
 * Security invariants:
 * - Rejects ZipSlip/traversal, null bytes, backslashes, duplicate entry names, and oversized bundles.
 * - Enforces matching packageName, versionCode, and full sorted multi-signer SHA-256 sets across splits.
 * - Never ignores a secondary signer mismatch or recommends silently installing unrelated APKs.
 */

import { isValidAndroidPackageName } from './executionContracts';
import type { LocalExecutionReasonCode } from './executionErrorModel';

export const MAX_SPLIT_APK_COUNT = 64;
export const MAX_ARCHIVE_ENTRY_COUNT = 128;
export const MAX_SINGLE_SPLIT_BYTES = 512 * 1024 * 1024;
export const MAX_TOTAL_ARCHIVE_BYTES = 1536 * 1024 * 1024;
export const MAX_EXPANSION_RATIO = 20;
export const ALLOWED_SPLIT_ARCHIVE_EXTENSIONS = ['apks', 'xapk', 'zip'] as const;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface RawArchiveEntryMeta {
  name: string;
  compressedBytes: number;
  uncompressedBytes: number;
  isDirectory?: boolean;
}

export interface SplitArchiveValidationResult {
  ok: boolean;
  reasonCode: LocalExecutionReasonCode;
  safeMessage: string;
  acceptedApkEntries: string[];
  ignoredNonApkCount: number;
  totalUncompressedBytes: number;
}

export interface SplitApkSignerMeta {
  relativePath: string;
  packageName: string;
  versionCode: number;
  signingCertSha256s: string[];
}

export interface SplitCoherenceResult {
  coherent: boolean;
  reasonCode: LocalExecutionReasonCode;
  safeMessage: string;
  packageName: string | null;
  versionCode: number | null;
  normalizedSignerSet: string[];
  splitCount: number;
}

export function isSafeSplitEntryPath(entryName: string): boolean {
  if (!entryName || entryName.startsWith('/') || entryName.includes('\\') || entryName.includes('\u0000')) {
    return false;
  }
  const segments = entryName.split('/');
  if (segments.some((seg) => seg.length === 0 || seg === '.' || seg === '..')) {
    return false;
  }
  return true;
}

export function normalizeSignerDigests(rawDigests: ReadonlyArray<string>): string[] | null {
  const seen = new Set<string>();
  for (const raw of rawDigests) {
    const clean = String(raw ?? '').replace(/:/g, '').trim().toLowerCase();
    if (!SHA256_HEX_RE.test(clean)) return null;
    seen.add(clean);
  }
  return Array.from(seen).sort();
}

export function validateSplitArchiveManifest(
  entries: ReadonlyArray<RawArchiveEntryMeta>,
  limits: {
    maxEntries?: number;
    maxSplits?: number;
    maxSingleSplitBytes?: number;
    maxTotalBytes?: number;
    maxExpansionRatio?: number;
  } = {},
): SplitArchiveValidationResult {
  const maxEntries = limits.maxEntries ?? MAX_ARCHIVE_ENTRY_COUNT;
  const maxSplits = limits.maxSplits ?? MAX_SPLIT_APK_COUNT;
  const maxSingleSplitBytes = limits.maxSingleSplitBytes ?? MAX_SINGLE_SPLIT_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_TOTAL_ARCHIVE_BYTES;
  const maxExpansionRatio = limits.maxExpansionRatio ?? MAX_EXPANSION_RATIO;

  if (entries.length > maxEntries) {
    return {
      ok: false,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: `Archive exceeds safe entry count limit (${maxEntries}).`,
      acceptedApkEntries: [],
      ignoredNonApkCount: 0,
      totalUncompressedBytes: 0,
    };
  }

  const seenNames = new Set<string>();
  const seenFlatApkNames = new Set<string>();
  const acceptedApkEntries: string[] = [];
  let ignoredNonApkCount = 0;
  let totalUncompressedBytes = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (!isSafeSplitEntryPath(entry.name)) {
      return {
        ok: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: 'Rejected unsafe archive entry path.',
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }

    const lower = entry.name.toLowerCase();
    if (seenNames.has(lower)) {
      return {
        ok: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: 'Rejected duplicate archive entry name.',
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }
    seenNames.add(lower);

    if (!lower.endsWith('.apk')) {
      ignoredNonApkCount += 1;
      continue;
    }

    const flatName = lower.split('/').pop() ?? lower;
    if (seenFlatApkNames.has(flatName)) {
      return {
        ok: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: 'Rejected colliding APK filename across archive directories.',
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }
    seenFlatApkNames.add(flatName);

    if (acceptedApkEntries.length >= maxSplits) {
      return {
        ok: false,
        reasonCode: 'SPLIT_APK_MISMATCH',
        safeMessage: `Split APK count exceeds safe maximum (${maxSplits}).`,
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }

    if (
      !Number.isFinite(entry.uncompressedBytes) ||
      entry.uncompressedBytes < 0 ||
      entry.uncompressedBytes > maxSingleSplitBytes
    ) {
      return {
        ok: false,
        reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
        safeMessage: 'Archive entry exceeds safe single-split size limit.',
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }

    totalUncompressedBytes += entry.uncompressedBytes;
    if (totalUncompressedBytes > maxTotalBytes) {
      return {
        ok: false,
        reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
        safeMessage: 'Archive exceeds safe total uncompressed size limit.',
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }

    const compressed = Math.max(1, Number.isFinite(entry.compressedBytes) ? entry.compressedBytes : 1);
    if (entry.compressedBytes > 0 && entry.uncompressedBytes > compressed * maxExpansionRatio) {
      return {
        ok: false,
        reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
        safeMessage: 'Archive entry exceeded safe expansion ratio.',
        acceptedApkEntries: [],
        ignoredNonApkCount,
        totalUncompressedBytes,
      };
    }

    acceptedApkEntries.push(entry.name);
  }

  if (acceptedApkEntries.length === 0) {
    return {
      ok: false,
      reasonCode: 'SPLIT_FORMAT_UNSUPPORTED',
      safeMessage: 'Archive contains no extractable APK splits.',
      acceptedApkEntries: [],
      ignoredNonApkCount,
      totalUncompressedBytes,
    };
  }

  return {
    ok: true,
    reasonCode: 'OK',
    safeMessage: `Validated ${acceptedApkEntries.length} APK split(s).`,
    acceptedApkEntries,
    ignoredNonApkCount,
    totalUncompressedBytes,
  };
}

export function verifySplitSetCoherence(splits: ReadonlyArray<SplitApkSignerMeta>): SplitCoherenceResult {
  if (splits.length === 0) {
    return {
      coherent: false,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: 'No APK splits were provided for coherence verification.',
      packageName: null,
      versionCode: null,
      normalizedSignerSet: [],
      splitCount: 0,
    };
  }
  if (splits.length > MAX_SPLIT_APK_COUNT) {
    return {
      coherent: false,
      reasonCode: 'SPLIT_APK_MISMATCH',
      safeMessage: `Split count (${splits.length}) exceeds safe maximum (${MAX_SPLIT_APK_COUNT}).`,
      packageName: null,
      versionCode: null,
      normalizedSignerSet: [],
      splitCount: splits.length,
    };
  }

  const seenPaths = new Set<string>();
  const normalized: Array<{
    relativePath: string;
    packageName: string;
    versionCode: number;
    signers: string[];
  }> = [];

  for (const split of splits) {
    if (!isSafeSplitEntryPath(split.relativePath)) {
      return {
        coherent: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: 'Split APK path failed safety validation.',
        packageName: null,
        versionCode: null,
        normalizedSignerSet: [],
        splitCount: splits.length,
      };
    }
    const lowerPath = split.relativePath.toLowerCase();
    if (seenPaths.has(lowerPath)) {
      return {
        coherent: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: 'Duplicate split APK path detected.',
        packageName: null,
        versionCode: null,
        normalizedSignerSet: [],
        splitCount: splits.length,
      };
    }
    seenPaths.add(lowerPath);

    if (!isValidAndroidPackageName(split.packageName)) {
      return {
        coherent: false,
        reasonCode: 'INVALID_PACKAGE_NAME',
        safeMessage: `Invalid package name in ${split.relativePath}.`,
        packageName: null,
        versionCode: null,
        normalizedSignerSet: [],
        splitCount: splits.length,
      };
    }

    if (!Number.isInteger(split.versionCode) || split.versionCode < 0) {
      return {
        coherent: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: `Invalid versionCode in ${split.relativePath}.`,
        packageName: split.packageName,
        versionCode: null,
        normalizedSignerSet: [],
        splitCount: splits.length,
      };
    }

    const signers = normalizeSignerDigests(split.signingCertSha256s);
    if (!signers) {
      return {
        coherent: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: `Malformed signing certificate SHA-256 in ${split.relativePath}.`,
        packageName: split.packageName,
        versionCode: split.versionCode,
        normalizedSignerSet: [],
        splitCount: splits.length,
      };
    }

    normalized.push({
      relativePath: split.relativePath,
      packageName: split.packageName.trim(),
      versionCode: split.versionCode,
      signers,
    });
  }

  const base = normalized[0];
  for (const split of normalized.slice(1)) {
    if (split.packageName !== base.packageName) {
      return {
        coherent: false,
        reasonCode: 'SPLIT_APK_MISMATCH',
        safeMessage: `Conflicting package names (${base.packageName} vs ${split.packageName}).`,
        packageName: base.packageName,
        versionCode: base.versionCode,
        normalizedSignerSet: base.signers,
        splitCount: normalized.length,
      };
    }
    if (split.versionCode !== base.versionCode) {
      return {
        coherent: false,
        reasonCode: 'SPLIT_APK_MISMATCH',
        safeMessage: `Conflicting version codes (${base.versionCode} vs ${split.versionCode}).`,
        packageName: base.packageName,
        versionCode: base.versionCode,
        normalizedSignerSet: base.signers,
        splitCount: normalized.length,
      };
    }
    const signersMatch =
      split.signers.length === base.signers.length &&
      split.signers.every((digest, idx) => digest === base.signers[idx]);
    if (!signersMatch) {
      return {
        coherent: false,
        reasonCode: 'SPLIT_APK_MISMATCH',
        safeMessage: 'Split APKs have mismatched signing certificate sets.',
        packageName: base.packageName,
        versionCode: base.versionCode,
        normalizedSignerSet: base.signers,
        splitCount: normalized.length,
      };
    }
  }

  return {
    coherent: true,
    reasonCode: 'OK',
    safeMessage: `All ${normalized.length} split(s) share matching package, versionCode, and signing certificate set.`,
    packageName: base.packageName,
    versionCode: base.versionCode,
    normalizedSignerSet: base.signers,
    splitCount: normalized.length,
  };
}
