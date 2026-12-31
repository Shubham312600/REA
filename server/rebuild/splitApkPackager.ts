/**
 * Split-APK Set Validator & Delivery Manifest Builder (Batch 6 / P1).
 *
 * Enforces Android split-APK installation invariants:
 * - Requires exactly one `base` APK (`base.apk` or role `'base'`).
 * - Rejects `.aab` (Android App Bundle) direct installation honestly.
 * - Requires unique split file names and consistent packageName, versionCode,
 *   and signer certificate SHA-256 across every split in a signed set.
 * - Emits deterministic `rea.split_delivery_manifest.v1` with tokenized
 *   `adb install-multiple` args (never raw shell strings).
 */

export const SPLIT_DELIVERY_MANIFEST_SCHEMA = 'rea.split_delivery_manifest.v1' as const;

export type SplitApkRole = 'base' | 'config_abi' | 'config_density' | 'config_lang' | 'feature';

export interface SplitApkEntryInput {
  fileName: string;
  role: SplitApkRole;
  packageName: string;
  versionCode: number;
  sha256Hex: string;
  byteSize: number;
  signerCertSha256: string | null;
  splitName?: string;
}

export interface SplitDeliveryManifest {
  schema: typeof SPLIT_DELIVERY_MANIFEST_SCHEMA;
  packageName: string;
  versionCode: number;
  signedConsistent: boolean;
  signerCertSha256: string | null;
  totalByteSize: number;
  entries: Array<SplitApkEntryInput & { sha256Hex: string }>;
  adbInstallMultipleArgs: string[];
  installableDirectly: boolean;
  note: string;
}

const SAFE_APK_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.apk$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

export function buildSplitDeliveryManifest(
  rawEntries: readonly SplitApkEntryInput[],
  options?: { allowUnsigned?: boolean },
): { ok: true; manifest: SplitDeliveryManifest } | { ok: false; code: string; message: string } {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    return { ok: false, code: 'EMPTY_SPLIT_SET', message: 'Split APK set must contain at least base.apk.' };
  }

  const seenFiles = new Set<string>();
  const normalized: SplitApkEntryInput[] = [];

  for (const entry of rawEntries) {
    const fileName = String(entry.fileName ?? '').trim();
    if (/\.aab$/i.test(fileName)) {
      return {
        ok: false,
        code: 'AAB_DIRECT_INSTALL_UNSUPPORTED',
        message: `Android App Bundle (${fileName}) cannot be installed directly via PackageInstaller or adb. Convert to APK set with bundletool first.`,
      };
    }
    if (!SAFE_APK_FILE_RE.test(fileName)) {
      return {
        ok: false,
        code: 'INVALID_SPLIT_FILENAME',
        message: `Unsafe or non-APK split filename rejected: ${fileName}`,
      };
    }
    const lowerName = fileName.toLowerCase();
    if (seenFiles.has(lowerName)) {
      return {
        ok: false,
        code: 'DUPLICATE_SPLIT_FILENAME',
        message: `Duplicate split filename in set: ${fileName}`,
      };
    }
    seenFiles.add(lowerName);

    if (!SHA256_RE.test(entry.sha256Hex)) {
      return {
        ok: false,
        code: 'INVALID_SPLIT_DIGEST',
        message: `Split ${fileName} is missing a valid 64-char SHA-256 digest.`,
      };
    }
    if (!Number.isFinite(entry.byteSize) || entry.byteSize <= 0) {
      return {
        ok: false,
        code: 'INVALID_SPLIT_SIZE',
        message: `Split ${fileName} must have a positive byteSize.`,
      };
    }
    normalized.push({
      ...entry,
      fileName,
      sha256Hex: entry.sha256Hex.toLowerCase(),
      signerCertSha256: entry.signerCertSha256 ? entry.signerCertSha256.toLowerCase() : null,
    });
  }

  const baseEntries = normalized.filter((e) => e.role === 'base');
  if (baseEntries.length !== 1) {
    return {
      ok: false,
      code: baseEntries.length === 0 ? 'MISSING_BASE_APK' : 'MULTIPLE_BASE_APKS',
      message: `Split APK set requires exactly one base APK (found ${baseEntries.length}).`,
    };
  }

  const base = baseEntries[0]!;
  for (const entry of normalized) {
    if (entry.packageName !== base.packageName) {
      return {
        ok: false,
        code: 'SPLIT_PACKAGE_MISMATCH',
        message: `Split ${entry.fileName} package (${entry.packageName}) does not match base (${base.packageName}).`,
      };
    }
    if (entry.versionCode !== base.versionCode) {
      return {
        ok: false,
        code: 'SPLIT_VERSION_MISMATCH',
        message: `Split ${entry.fileName} versionCode (${entry.versionCode}) does not match base (${base.versionCode}).`,
      };
    }
  }

  const signerSet = new Set(normalized.map((e) => e.signerCertSha256 ?? 'UNSIGNED'));
  const allowUnsigned = options?.allowUnsigned === true;
  if (signerSet.has('UNSIGNED') && !allowUnsigned) {
    return {
      ok: false,
      code: 'UNSIGNED_SPLIT_NOT_INSTALLABLE',
      message: 'All split APKs must be signed before Android installation (or opt into allowUnsigned explicitly).',
    };
  }
  if (signerSet.size > 1) {
    return {
      ok: false,
      code: 'SPLIT_SIGNER_MISMATCH',
      message: 'All split APKs in a set must share the exact same signer certificate SHA-256.',
    };
  }

  const ordered = [...normalized].sort((a, b) => {
    if (a.role === 'base' && b.role !== 'base') return -1;
    if (b.role === 'base' && a.role !== 'base') return 1;
    return a.fileName.localeCompare(b.fileName);
  });

  const signedConsistent = !signerSet.has('UNSIGNED') && signerSet.size === 1;
  const signerCertSha256 = signedConsistent ? base.signerCertSha256 : null;
  const totalByteSize = ordered.reduce((sum, e) => sum + e.byteSize, 0);

  return {
    ok: true,
    manifest: {
      schema: SPLIT_DELIVERY_MANIFEST_SCHEMA,
      packageName: base.packageName,
      versionCode: base.versionCode,
      signedConsistent,
      signerCertSha256,
      totalByteSize,
      entries: ordered,
      adbInstallMultipleArgs: ['install-multiple', '-r', ...ordered.map((e) => e.fileName)],
      installableDirectly: signedConsistent,
      note: signedConsistent
        ? 'All splits share matching package, versionCode, and signer certificate digest.'
        : 'Unsigned split set exported explicitly; sign all splits with one key before Android installation.',
    },
  };
}
