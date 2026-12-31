/**
 * Split APK / APKS / XAPK Bundle Inspection, Consistency Verification, and
 * Deterministic Repacking (Audit Remediation Batch 6 / P1-07).
 *
 * Pure browser/Node/server module (uses `fflate` only; zero Node filesystem imports).
 * Enforces strict archive safety (no traversal, no duplicates, no encrypted entries,
 * bounded entry count/bytes/compression ratio) and guarantees that rebuilt split
 * sets share identical packageName, versionCode, and signing certificate before
 * being marked installable.
 */

import { unzipSync, zipSync, type Zippable } from 'fflate';
import { sha256HexBytes, sha256HexText } from './buildContracts';

export type ApkBundleFormat = 'single_apk' | 'apks' | 'xapk' | 'unknown';
export type SplitEntryRole = 'base' | 'abi' | 'density' | 'language' | 'feature' | 'unknown';

export interface SplitBundleSafetyLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  maxSingleEntryBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_SPLIT_BUNDLE_LIMITS: Readonly<SplitBundleSafetyLimits> = {
  maxEntries: 512,
  maxTotalUncompressedBytes: 1024 * 1024 * 1024, // 1 GiB
  maxSingleEntryBytes: 512 * 1024 * 1024, // 512 MiB
  maxCompressionRatio: 100,
};

export interface ClassifiedSplitEntry {
  entryPath: string;
  fileName: string;
  role: SplitEntryRole;
  qualifier: string | null;
  compressedBytes: number;
  uncompressedBytes: number;
}

export interface SplitBundleIssue {
  severity: 'blocker' | 'warning';
  code: string;
  message: string;
  entryPath?: string;
}

export interface InspectedApkBundleReport {
  ok: boolean;
  format: ApkBundleFormat;
  splits: ClassifiedSplitEntry[];
  obbPaths: string[];
  metadataPaths: string[];
  issues: SplitBundleIssue[];
}

export interface SplitApkVerificationRecord {
  fileName: string;
  role?: SplitEntryRole;
  qualifier?: string | null;
  packageName: string | null;
  versionCode: number | null;
  sha256Hex: string;
  byteSize: number;
  signerCertSha256: string | null;
  zipAligned: boolean;
  hasNativeLibs?: boolean;
  aligned16Kb?: boolean;
  schemesVerified?: string[];
}

export interface SplitConsistencyReport {
  ok: boolean;
  installableSplitSet: boolean;
  packageName: string | null;
  versionCode: number | null;
  signerCertSha256: string | null;
  detectedAbis: string[];
  detectedDensities: string[];
  detectedLanguages: string[];
  featureSplits: string[];
  issues: SplitBundleIssue[];
  summary: string;
}

export interface SplitBundleManifestV1 {
  schemaVersion: 'rea.split_apk_bundle.v1';
  projectId: string;
  buildId: string;
  format: Exclude<ApkBundleFormat, 'unknown'>;
  packageName: string;
  versionCode: number;
  signerCertSha256: string;
  installableSplitSet: boolean;
  splits: Array<{
    fileName: string;
    role: SplitEntryRole;
    qualifier: string | null;
    sha256Hex: string;
    byteSize: number;
    zipAligned: boolean;
    aligned16Kb: boolean | null;
  }>;
  bundleDigestSha256: string;
  createdAtIso: string;
}

const KNOWN_ABIS = new Set([
  'arm64_v8a',
  'arm64-v8a',
  'armeabi_v7a',
  'armeabi-v7a',
  'armeabi',
  'x86',
  'x86_64',
  'mips',
  'mips64',
]);

const KNOWN_DENSITIES = new Set([
  'ldpi',
  'mdpi',
  'hdpi',
  'xhdpi',
  'xxhdpi',
  'xxxhdpi',
  'tvdpi',
  'anydpi',
  'nodpi',
]);

const STALE_SIGNATURE_RE = /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC|MF)$/i;
const FORBIDDEN_KEY_EXT_RE = /\.(?:jks|keystore|p12|pfx|pem|key|der|crt)$/i;
const SHA256_RE = /^[a-f0-9]{64}$/i;

function isSafeArchiveEntryPath(raw: string): boolean {
  if (!raw || raw.length > 512) return false;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\')) return false;
  if (/^[A-Za-z]:/.test(raw)) return false;
  if (/[\u0000-\u001F\u007F]/.test(raw)) return false;
  const parts = raw.split('/');
  if (parts.length === 0 || parts.length > 32) return false;
  return parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

function readU16LE(buf: Uint8Array, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8);
}

function readU32LE(buf: Uint8Array, off: number): number {
  return (buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)) >>> 0;
}

interface CentralDirMeta {
  name: string;
  flags: number;
  compressedBytes: number;
  uncompressedBytes: number;
  externalAttrs: number;
}

function scanZipCentralDirectory(bytes: Uint8Array): { ok: true; entries: CentralDirMeta[] } | { ok: false; message: string } {
  if (bytes.byteLength < 22) return { ok: false, message: 'Archive is too small to be a valid ZIP.' };
  const minEocd = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minEocd; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    return { ok: false, message: 'Missing ZIP End of Central Directory record.' };
  }

  const totalEntries = readU16LE(bytes, eocdOffset + 10);
  const cdOffset = readU32LE(bytes, eocdOffset + 16);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: CentralDirMeta[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > bytes.byteLength) {
      return { ok: false, message: 'Truncated ZIP central directory header.' };
    }
    if (readU32LE(bytes, cursor) !== 0x02014b50) {
      return { ok: false, message: 'Invalid ZIP central directory signature.' };
    }
    const flags = readU16LE(bytes, cursor + 8);
    const compressedBytes = readU32LE(bytes, cursor + 20);
    const uncompressedBytes = readU32LE(bytes, cursor + 24);
    const nameLen = readU16LE(bytes, cursor + 28);
    const extraLen = readU16LE(bytes, cursor + 30);
    const commentLen = readU16LE(bytes, cursor + 32);
    const externalAttrs = readU32LE(bytes, cursor + 38);
    if (cursor + 46 + nameLen > bytes.byteLength) {
      return { ok: false, message: 'Truncated ZIP entry file name.' };
    }
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    entries.push({ name, flags, compressedBytes, uncompressedBytes, externalAttrs });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return { ok: true, entries };
}

/**
 * Determines bundle format from filename and top-level ZIP entry names.
 */
export function detectApkBundleFormat(
  fileName: string,
  entryNames: readonly string[],
): ApkBundleFormat {
  const lowerName = fileName.trim().toLowerCase();
  const hasManifestXml = entryNames.some((n) => n === 'AndroidManifest.xml');
  const apkEntries = entryNames.filter((n) => n.toLowerCase().endsWith('.apk'));
  const hasXapkManifest = entryNames.some((n) => n.toLowerCase() === 'manifest.json');
  const hasTocPb = entryNames.some((n) => n.toLowerCase() === 'toc.pb');
  const hasObb = entryNames.some((n) => n.toLowerCase().startsWith('android/obb/'));

  if (lowerName.endsWith('.xapk') || (apkEntries.length > 0 && (hasXapkManifest || hasObb))) {
    return 'xapk';
  }
  if (lowerName.endsWith('.apks') || (apkEntries.length > 0 && (hasTocPb || apkEntries.length >= 1))) {
    return 'apks';
  }
  if (lowerName.endsWith('.apk') || hasManifestXml) {
    return 'single_apk';
  }
  return 'unknown';
}

/**
 * Classifies an individual split APK file name into its Android split role and qualifier.
 */
export function classifySplitEntry(entryPath: string): { role: SplitEntryRole; qualifier: string | null } {
  const fileName = entryPath.split('/').pop() ?? entryPath;
  const lower = fileName.toLowerCase();

  if (lower === 'base.apk' || lower === 'base-master.apk' || lower === 'base-main.apk') {
    return { role: 'base', qualifier: null };
  }

  const normalized = lower.replace(/\.apk$/, '');
  const configMatch = /(?:^|[_.-])config\.([a-z0-9_-]+)$/i.exec(normalized);
  if (configMatch) {
    const q = configMatch[1]!.toLowerCase();
    if (KNOWN_ABIS.has(q)) return { role: 'abi', qualifier: q.replace(/_/g, '-') };
    if (KNOWN_DENSITIES.has(q)) return { role: 'density', qualifier: q };
    if (/^[a-z]{2,3}(?:[_-][a-z]{2})?$/i.test(q)) return { role: 'language', qualifier: q.replace(/_/g, '-') };
  }

  const baseDashMatch = /^base-([a-z0-9_-]+)$/i.exec(normalized);
  if (baseDashMatch) {
    const q = baseDashMatch[1]!.toLowerCase();
    if (KNOWN_ABIS.has(q)) return { role: 'abi', qualifier: q.replace(/_/g, '-') };
    if (KNOWN_DENSITIES.has(q)) return { role: 'density', qualifier: q };
    if (/^[a-z]{2,3}(?:[_-][a-z]{2})?$/i.test(q)) return { role: 'language', qualifier: q.replace(/_/g, '-') };
  }

  if (/^split_/i.test(normalized) || /^feature[_.-]/i.test(normalized)) {
    return { role: 'feature', qualifier: normalized.replace(/^(?:split_|feature[_.-])/i, '') };
  }

  if (KNOWN_ABIS.has(normalized)) return { role: 'abi', qualifier: normalized.replace(/_/g, '-') };
  if (KNOWN_DENSITIES.has(normalized)) return { role: 'density', qualifier: normalized };

  return { role: 'unknown', qualifier: null };
}

/**
 * Inspects an APK / APKS / XAPK archive using pre-decompression ZIP central
 * directory checks so malicious bundles are rejected before extraction.
 */
export function inspectApkBundleArchive(
  bytes: Uint8Array,
  fileName: string,
  limits: Partial<SplitBundleSafetyLimits> = {},
): InspectedApkBundleReport {
  const effective: SplitBundleSafetyLimits = {
    ...DEFAULT_SPLIT_BUNDLE_LIMITS,
    ...limits,
  };
  const issues: SplitBundleIssue[] = [];
  const scanned = scanZipCentralDirectory(bytes);
  if (!scanned.ok) {
    return {
      ok: false,
      format: 'unknown',
      splits: [],
      obbPaths: [],
      metadataPaths: [],
      issues: [{ severity: 'blocker', code: 'INVALID_ZIP_ARCHIVE', message: scanned.message }],
    };
  }

  if (scanned.entries.length > effective.maxEntries) {
    issues.push({
      severity: 'blocker',
      code: 'TOO_MANY_BUNDLE_ENTRIES',
      message: `Bundle contains ${scanned.entries.length} entries (limit: ${effective.maxEntries}).`,
    });
  }

  const seenPaths = new Set<string>();
  const entryNames: string[] = [];
  let totalUncompressed = 0;

  for (const entry of scanned.entries) {
    if (entry.name.endsWith('/')) continue;
    entryNames.push(entry.name);

    if (!isSafeArchiveEntryPath(entry.name)) {
      issues.push({
        severity: 'blocker',
        code: 'UNSAFE_ENTRY_PATH',
        message: `Rejected unsafe archive entry path: ${entry.name.slice(0, 80)}`,
        entryPath: entry.name,
      });
      continue;
    }
    if (seenPaths.has(entry.name)) {
      issues.push({
        severity: 'blocker',
        code: 'DUPLICATE_ENTRY_PATH',
        message: `Duplicate archive entry path rejected: ${entry.name}`,
        entryPath: entry.name,
      });
    }
    seenPaths.add(entry.name);

    if ((entry.flags & 0x1) !== 0) {
      issues.push({
        severity: 'blocker',
        code: 'ENCRYPTED_ENTRY_REJECTED',
        message: `Encrypted archive entry is not allowed: ${entry.name}`,
        entryPath: entry.name,
      });
    }
    const unixMode = (entry.externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      issues.push({
        severity: 'blocker',
        code: 'SYMLINK_ENTRY_REJECTED',
        message: `Symlink archive entry is not allowed: ${entry.name}`,
        entryPath: entry.name,
      });
    }
    if (entry.uncompressedBytes > effective.maxSingleEntryBytes) {
      issues.push({
        severity: 'blocker',
        code: 'ENTRY_TOO_LARGE',
        message: `Entry exceeds single-file cap: ${entry.name}`,
        entryPath: entry.name,
      });
    }
    totalUncompressed += entry.uncompressedBytes;
    if (entry.uncompressedBytes >= 64 * 1024) {
      const ratio = entry.compressedBytes > 0 ? entry.uncompressedBytes / entry.compressedBytes : Infinity;
      if (ratio > effective.maxCompressionRatio) {
        issues.push({
          severity: 'blocker',
          code: 'ZIP_BOMB_RATIO_EXCEEDED',
          message: `Suspicious compression ratio (${ratio.toFixed(1)}:1) on ${entry.name}`,
          entryPath: entry.name,
        });
      }
    }
  }

  if (totalUncompressed > effective.maxTotalUncompressedBytes) {
    issues.push({
      severity: 'blocker',
      code: 'BUNDLE_SIZE_EXCEEDED',
      message: `Total uncompressed bundle bytes (${totalUncompressed}) exceeds limit (${effective.maxTotalUncompressedBytes}).`,
    });
  }

  const format = detectApkBundleFormat(fileName, entryNames);
  const splits: ClassifiedSplitEntry[] = [];
  const obbPaths: string[] = [];
  const metadataPaths: string[] = [];

  for (const entry of scanned.entries) {
    if (entry.name.endsWith('/')) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('.apk')) {
      const cls = classifySplitEntry(entry.name);
      splits.push({
        entryPath: entry.name,
        fileName: entry.name.split('/').pop() ?? entry.name,
        role: cls.role,
        qualifier: cls.qualifier,
        compressedBytes: entry.compressedBytes,
        uncompressedBytes: entry.uncompressedBytes,
      });
    } else if (lower.startsWith('android/obb/')) {
      obbPaths.push(entry.name);
    } else if (lower === 'manifest.json' || lower === 'toc.pb' || lower === 'info.json') {
      metadataPaths.push(entry.name);
    }
  }

  if ((format === 'apks' || format === 'xapk') && splits.filter((s) => s.role === 'base').length === 0) {
    issues.push({
      severity: 'blocker',
      code: 'MISSING_BASE_SPLIT',
      message: `${format.toUpperCase()} bundle does not contain a base APK split (base.apk).`,
    });
  }

  return {
    ok: !issues.some((i) => i.severity === 'blocker'),
    format,
    splits: splits.sort((a, b) => a.entryPath.localeCompare(b.entryPath)),
    obbPaths: obbPaths.sort(),
    metadataPaths: metadataPaths.sort(),
    issues,
  };
}

/**
 * Validates that a set of built/signed split APKs forms an internally consistent,
 * installable Android PackageInstaller split session.
 */
export function validateSplitApkSetConsistency(
  splits: readonly SplitApkVerificationRecord[],
  options: { require16KbAlignment?: boolean } = {},
): SplitConsistencyReport {
  const issues: SplitBundleIssue[] = [];
  const require16Kb = options.require16KbAlignment !== false;

  if (splits.length === 0) {
    return {
      ok: false,
      installableSplitSet: false,
      packageName: null,
      versionCode: null,
      signerCertSha256: null,
      detectedAbis: [],
      detectedDensities: [],
      detectedLanguages: [],
      featureSplits: [],
      issues: [{ severity: 'blocker', code: 'EMPTY_SPLIT_SET', message: 'Split APK set is empty.' }],
      summary: 'No split APKs provided.',
    };
  }

  const classified = splits.map((s) => {
    const inferred = classifySplitEntry(s.fileName);
    return {
      record: s,
      role: s.role ?? inferred.role,
      qualifier: s.qualifier ?? inferred.qualifier,
    };
  });

  const baseSplits = classified.filter((c) => c.role === 'base');
  if (baseSplits.length === 0) {
    issues.push({
      severity: 'blocker',
      code: 'MISSING_BASE_SPLIT',
      message: 'Split APK set must include exactly one base.apk split.',
    });
  } else if (baseSplits.length > 1) {
    issues.push({
      severity: 'blocker',
      code: 'MULTIPLE_BASE_SPLITS',
      message: `Split APK set contains ${baseSplits.length} base splits; exactly 1 is required.`,
    });
  }

  const seenFileNames = new Set<string>();
  const seenTargets = new Set<string>();
  const packageNames = new Set<string>();
  const versionCodes = new Set<number>();
  const signerCerts = new Set<string>();
  const detectedAbis = new Set<string>();
  const detectedDensities = new Set<string>();
  const detectedLanguages = new Set<string>();
  const featureSplits: string[] = [];

  for (const { record, role, qualifier } of classified) {
    if (seenFileNames.has(record.fileName)) {
      issues.push({
        severity: 'blocker',
        code: 'DUPLICATE_SPLIT_FILE',
        message: `Duplicate split APK file name: ${record.fileName}`,
        entryPath: record.fileName,
      });
    }
    seenFileNames.add(record.fileName);

    if (qualifier && role !== 'unknown') {
      const targetKey = `${role}:${qualifier}`;
      if (seenTargets.has(targetKey)) {
        issues.push({
          severity: 'blocker',
          code: 'DUPLICATE_SPLIT_CONFIG',
          message: `Duplicate split configuration target ${targetKey} (${record.fileName}).`,
          entryPath: record.fileName,
        });
      }
      seenTargets.add(targetKey);
    }

    if (role === 'abi' && qualifier) detectedAbis.add(qualifier);
    if (role === 'density' && qualifier) detectedDensities.add(qualifier);
    if (role === 'language' && qualifier) detectedLanguages.add(qualifier);
    if (role === 'feature' && qualifier) featureSplits.push(qualifier);

    if (!record.packageName || !record.packageName.trim()) {
      issues.push({
        severity: 'blocker',
        code: 'MISSING_PACKAGE_NAME',
        message: `Split ${record.fileName} is missing packageName metadata.`,
        entryPath: record.fileName,
      });
    } else {
      packageNames.add(record.packageName.trim());
    }

    if (!Number.isSafeInteger(record.versionCode) || (record.versionCode ?? 0) <= 0) {
      issues.push({
        severity: 'blocker',
        code: 'INVALID_VERSION_CODE',
        message: `Split ${record.fileName} has invalid versionCode (${String(record.versionCode)}).`,
        entryPath: record.fileName,
      });
    } else {
      versionCodes.add(record.versionCode!);
    }

    if (!SHA256_RE.test(record.sha256Hex)) {
      issues.push({
        severity: 'blocker',
        code: 'INVALID_SPLIT_DIGEST',
        message: `Split ${record.fileName} is missing a valid 64-character SHA-256 digest.`,
        entryPath: record.fileName,
      });
    }

    if (!record.signerCertSha256 || !SHA256_RE.test(record.signerCertSha256)) {
      issues.push({
        severity: 'blocker',
        code: 'UNSIGNED_OR_UNVERIFIED_SPLIT',
        message: `Split ${record.fileName} is missing a verified signer certificate SHA-256 digest.`,
        entryPath: record.fileName,
      });
    } else {
      signerCerts.add(record.signerCertSha256.toLowerCase());
    }

    if (!record.zipAligned) {
      issues.push({
        severity: 'blocker',
        code: 'SPLIT_NOT_ALIGNED',
        message: `Split ${record.fileName} is not zip-aligned.`,
        entryPath: record.fileName,
      });
    }

    if (require16Kb && record.hasNativeLibs && record.aligned16Kb === false) {
      issues.push({
        severity: 'blocker',
        code: 'SPLIT_NATIVE_16KB_UNALIGNED',
        message: `Split ${record.fileName} contains native libraries that failed 16 KiB alignment.`,
        entryPath: record.fileName,
      });
    }
  }

  if (packageNames.size > 1) {
    issues.push({
      severity: 'blocker',
      code: 'PACKAGE_NAME_MISMATCH',
      message: `Split APKs have conflicting package names: ${Array.from(packageNames).join(', ')}.`,
    });
  }
  if (versionCodes.size > 1) {
    issues.push({
      severity: 'blocker',
      code: 'VERSION_CODE_MISMATCH',
      message: `Split APKs have conflicting versionCode values: ${Array.from(versionCodes).join(', ')}.`,
    });
  }
  if (signerCerts.size > 1) {
    issues.push({
      severity: 'blocker',
      code: 'SIGNER_CERT_MISMATCH',
      message: 'Split APKs are signed with different certificates and will fail Android install.',
    });
  }

  const ok = !issues.some((i) => i.severity === 'blocker');
  const pkg = packageNames.size === 1 ? Array.from(packageNames)[0]! : null;
  const ver = versionCodes.size === 1 ? Array.from(versionCodes)[0]! : null;
  const cert = signerCerts.size === 1 ? Array.from(signerCerts)[0]! : null;

  return {
    ok,
    installableSplitSet: ok,
    packageName: pkg,
    versionCode: ver,
    signerCertSha256: cert,
    detectedAbis: Array.from(detectedAbis).sort(),
    detectedDensities: Array.from(detectedDensities).sort(),
    detectedLanguages: Array.from(detectedLanguages).sort(),
    featureSplits: featureSplits.sort(),
    issues,
    summary: ok
      ? `Verified consistent split set (${splits.length} APK(s)) for ${pkg} v${ver}.`
      : `Split set consistency check failed with ${issues.filter((i) => i.severity === 'blocker').length} blocker(s).`,
  };
}

/**
 * Emits a deterministic `rea.split_apk_bundle.v1` manifest with a SHA-256 digest
 * covering every sorted split entry.
 */
export async function createSplitBundleManifest(input: {
  projectId: string;
  buildId: string;
  format: Exclude<ApkBundleFormat, 'unknown'>;
  splits: readonly SplitApkVerificationRecord[];
  consistency: SplitConsistencyReport;
  createdAtIso?: string;
}): Promise<SplitBundleManifestV1> {
  const sortedSplits = [...input.splits]
    .map((s) => {
      const cls = classifySplitEntry(s.fileName);
      return {
        fileName: s.fileName,
        role: s.role ?? cls.role,
        qualifier: s.qualifier ?? cls.qualifier,
        sha256Hex: s.sha256Hex.toLowerCase(),
        byteSize: s.byteSize,
        zipAligned: s.zipAligned,
        aligned16Kb: s.aligned16Kb ?? null,
      };
    })
    .sort((a, b) => a.fileName.localeCompare(b.fileName));

  const digestMaterial = JSON.stringify({
    schemaVersion: 'rea.split_apk_bundle.v1',
    format: input.format,
    packageName: input.consistency.packageName ?? '',
    versionCode: input.consistency.versionCode ?? 0,
    signerCertSha256: input.consistency.signerCertSha256 ?? '',
    splits: sortedSplits,
  });
  const bundleDigestSha256 = await sha256HexText(digestMaterial);

  return {
    schemaVersion: 'rea.split_apk_bundle.v1',
    projectId: input.projectId,
    buildId: input.buildId,
    format: input.format,
    packageName: input.consistency.packageName ?? '',
    versionCode: input.consistency.versionCode ?? 0,
    signerCertSha256: input.consistency.signerCertSha256 ?? '',
    installableSplitSet: input.consistency.installableSplitSet,
    splits: sortedSplits,
    bundleDigestSha256,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };
}

/**
 * Repacks verified split APK files into a deterministic `.apks` bundle archive.
 * Uses STORE (`level: 0`) for `.apk` entries to prevent double-compression and
 * drops stale signature metadata or unsafe paths.
 */
export async function repackDeterministicApksBundle(
  entries: ReadonlyArray<{ fileName: string; bytes: Uint8Array }>,
): Promise<
  | { ok: true; bytes: Uint8Array; sha256Hex: string; includedFiles: string[] }
  | { ok: false; code: string; message: string }
> {
  if (entries.length === 0) {
    return { ok: false, code: 'EMPTY_BUNDLE', message: 'Cannot pack an empty APKS bundle.' };
  }
  const zippable: Zippable = {};
  const seen = new Set<string>();
  const sorted = [...entries].sort((a, b) => a.fileName.localeCompare(b.fileName));

  for (const entry of sorted) {
    if (!isSafeArchiveEntryPath(entry.fileName)) {
      return { ok: false, code: 'UNSAFE_ENTRY_PATH', message: `Unsafe split bundle entry: ${entry.fileName}` };
    }
    if (STALE_SIGNATURE_RE.test(entry.fileName)) {
      return { ok: false, code: 'FORBIDDEN_SIGNATURE_ENTRY', message: `Refusing stale signature entry: ${entry.fileName}` };
    }
    if (FORBIDDEN_KEY_EXT_RE.test(entry.fileName)) {
      return { ok: false, code: 'FORBIDDEN_KEY_EXTENSION', message: `Refusing key/certificate entry: ${entry.fileName}` };
    }
    if (seen.has(entry.fileName)) {
      return { ok: false, code: 'DUPLICATE_ENTRY_PATH', message: `Duplicate split entry: ${entry.fileName}` };
    }
    seen.add(entry.fileName);
    const isApk = entry.fileName.toLowerCase().endsWith('.apk');
    zippable[entry.fileName] = [entry.bytes, { level: isApk ? 0 : 6, mtime: new Date(Date.UTC(1980, 0, 1, 0, 0, 0)) }];
  }

  const packed = zipSync(zippable);
  // Sanity-check the emitted ZIP can be read back cleanly.
  const verifyEntries = unzipSync(packed);
  const includedFiles = Object.keys(verifyEntries).sort();
  const sha256Hex = await sha256HexBytes(packed);
  return { ok: true, bytes: packed, sha256Hex, includedFiles };
}

export interface SplitBuildSignStep {
  fileName: string;
  role: SplitEntryRole;
  stages: readonly ['ZIPALIGN', 'SIGN_APK', 'VERIFY_OUTPUT'];
  signingProfileId: string;
}

/**
 * Generates a deterministic align/sign/verify plan ensuring every split in a set
 * is signed with the exact same signing profile before set-consistency gating.
 */
export function planSplitSetBuildAndSign(
  splits: readonly Pick<ClassifiedSplitEntry, 'fileName' | 'role'>[],
  signingProfileId: string,
): SplitBuildSignStep[] {
  const ordered = [...splits].sort((a, b) => {
    if (a.role === 'base' && b.role !== 'base') return -1;
    if (b.role === 'base' && a.role !== 'base') return 1;
    return a.fileName.localeCompare(b.fileName);
  });
  return ordered.map((s) => ({
    fileName: s.fileName,
    role: s.role,
    stages: ['ZIPALIGN', 'SIGN_APK', 'VERIFY_OUTPUT'] as const,
    signingProfileId,
  }));
}
