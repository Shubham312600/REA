import { deflateSync, inflateSync } from 'fflate';
import { createSecurityLimitsFromPreset } from '../../core/security';
import { computeCrc32, inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import {
  extractApkInventory,
  isSignatureMetaEntry,
  reconcileArchiveEntries,
  type ReconciliationReport,
} from './apkInventory';

export type ApkCompressionPreference = 'AUTO' | 'STORE' | 'DEFLATE';

export interface ApkPackEntryInput {
  path: string;
  data: Uint8Array;
  compression?: ApkCompressionPreference;
}

export interface SplitSetPackageMember {
  archiveEntryName: string;
  splitIdentifier: string;
  isBase: boolean;
  packageName: string;
  versionCode: number;
  signingBlockSha256: string | null;
}

export type PackApkResult =
  | {
      ok: true;
      apkBytes: Uint8Array;
      sha256Hex: string;
      entryCount: number;
      strippedSignaturePaths: string[];
    }
  | {
      ok: false;
      code: 'EMPTY_ARCHIVE' | 'DUPLICATE_ENTRY' | 'INVALID_ENTRY_PATH';
      message: string;
    };

export type ExtractRawEntriesResult =
  | {
      ok: true;
      entries: Array<{ path: string; data: Uint8Array; compressionMethod: number }>;
    }
  | { ok: false; code: string; message: string };

export type RepackageApkResult =
  | {
      ok: true;
      apkBytes: Uint8Array;
      sha256Hex: string;
      entryCount: number;
      strippedSignaturePaths: string[];
      reconciliation: ReconciliationReport;
    }
  | { ok: false; code: string; message: string };

const ALREADY_COMPRESSED_EXT = /\.(?:png|jpg|jpeg|gif|webp|mp3|mp4|ogg|wav|m4a|flac|zip|jar|gz|xz)$/i;

export function resolveEntryCompressionMethod(
  entryPath: string,
  preference: ApkCompressionPreference = 'AUTO',
): 0 | 8 {
  const normalized = entryPath.replace(/\\/g, '/');
  if (normalized === 'resources.arsc' || normalized.endsWith('.so')) {
    return 0;
  }
  if (preference === 'STORE') return 0;
  if (preference === 'DEFLATE') return 8;
  if (ALREADY_COMPRESSED_EXT.test(normalized)) return 0;
  return 8;
}

function isSafeEntryPath(path: string): boolean {
  if (!path || path.length > 512) return false;
  if (/[\x00-\x1f\x7f]/.test(path) || path.includes('\\') || /^[a-zA-Z]:/.test(path)) return false;
  if (path.startsWith('/')) return false;
  const parts = path.split('/');
  return parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function writeU16(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
}

function writeU32(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
  buf[offset + 2] = (val >>> 16) & 0xff;
  buf[offset + 3] = (val >>> 24) & 0xff;
}

export async function packApkArchive(
  entries: ApkPackEntryInput[],
  options?: { stripLegacySignatures?: boolean },
): Promise<PackApkResult> {
  if (entries.length === 0) {
    return { ok: false, code: 'EMPTY_ARCHIVE', message: 'Cannot pack an empty APK archive.' };
  }

  const stripLegacy = options?.stripLegacySignatures ?? true;
  const seen = new Set<string>();
  const strippedSignaturePaths: string[] = [];
  const normalizedEntries: Array<{ path: string; data: Uint8Array; method: 0 | 8 }> = [];

  for (const entry of entries) {
    const normalizedPath = entry.path.replace(/\\/g, '/');
    if (!isSafeEntryPath(normalizedPath)) {
      return {
        ok: false,
        code: 'INVALID_ENTRY_PATH',
        message: `Unsafe APK entry path rejected: "${entry.path}".`,
      };
    }
    if (seen.has(normalizedPath)) {
      return {
        ok: false,
        code: 'DUPLICATE_ENTRY',
        message: `Duplicate APK entry path rejected: "${normalizedPath}".`,
      };
    }
    seen.add(normalizedPath);

    if (stripLegacy && isSignatureMetaEntry(normalizedPath)) {
      strippedSignaturePaths.push(normalizedPath);
      continue;
    }

    normalizedEntries.push({
      path: normalizedPath,
      data: entry.data,
      method: resolveEntryCompressionMethod(normalizedPath, entry.compression ?? 'AUTO'),
    });
  }

  if (normalizedEntries.length === 0) {
    return { ok: false, code: 'EMPTY_ARCHIVE', message: 'No packable entries remained after stripping legacy signatures.' };
  }

  // Sort deterministically for byte-for-byte reproducible archives.
  normalizedEntries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  strippedSignaturePaths.sort();

  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const item of normalizedEntries) {
    const nameBytes = encoder.encode(item.path);
    const uncompressed = item.data;
    const crc = computeCrc32(uncompressed) >>> 0;
    const compressed = item.method === 0 ? uncompressed : deflateSync(uncompressed, { level: 6 });

    const local = new Uint8Array(30 + nameBytes.byteLength);
    writeU32(local, 0, 0x04034b50);
    writeU16(local, 4, 20);
    writeU16(local, 6, 0x0800); // UTF-8
    writeU16(local, 8, item.method);
    writeU16(local, 10, 0); // deterministic time
    writeU16(local, 12, 0x0021); // deterministic DOS date (1980-01-01)
    writeU32(local, 14, crc);
    writeU32(local, 18, compressed.byteLength);
    writeU32(local, 22, uncompressed.byteLength);
    writeU16(local, 26, nameBytes.byteLength);
    writeU16(local, 28, 0);
    local.set(nameBytes, 30);

    localParts.push(local, compressed);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    writeU32(cd, 0, 0x02014b50);
    writeU16(cd, 4, 20);
    writeU16(cd, 6, 20);
    writeU16(cd, 8, 0x0800);
    writeU16(cd, 10, item.method);
    writeU16(cd, 12, 0);
    writeU16(cd, 14, 0x0021);
    writeU32(cd, 16, crc);
    writeU32(cd, 20, compressed.byteLength);
    writeU32(cd, 24, uncompressed.byteLength);
    writeU16(cd, 28, nameBytes.byteLength);
    writeU16(cd, 30, 0);
    writeU16(cd, 32, 0);
    writeU16(cd, 34, 0);
    writeU16(cd, 36, 0);
    writeU32(cd, 38, 0);
    writeU32(cd, 42, offset);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength + compressed.byteLength;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  writeU32(eocd, 0, 0x06054b50);
  writeU16(eocd, 4, 0);
  writeU16(eocd, 6, 0);
  writeU16(eocd, 8, normalizedEntries.length);
  writeU16(eocd, 10, normalizedEntries.length);
  writeU32(eocd, 12, cdBytes.byteLength);
  writeU32(eocd, 16, offset);
  writeU16(eocd, 20, 0);

  const apkBytes = concatBytes([...localParts, cdBytes, eocd]);
  const digestHex = await sha256Hex(apkBytes);

  return {
    ok: true,
    apkBytes,
    sha256Hex: digestHex,
    entryCount: normalizedEntries.length,
    strippedSignaturePaths,
  };
}

export function extractRawApkEntries(apkBytes: Uint8Array): ExtractRawEntriesResult {
  const zip = inspectZipStructure(apkBytes, createSecurityLimitsFromPreset('STANDARD'), 'apk-packager');
  if (!zip.ok) {
    return {
      ok: false,
      code: 'INVALID_ZIP_ARCHIVE',
      message: zip.error.userMessage ?? 'Archive failed structural ZIP inspection.',
    };
  }

  const view = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  const entries: Array<{ path: string; data: Uint8Array; compressionMethod: number }> = [];

  for (const meta of zip.entries) {
    const lfhOff = meta.localHeaderOffset;
    if (lfhOff + 30 > apkBytes.byteLength || view.getUint32(lfhOff, true) !== 0x04034b50) {
      return {
        ok: false,
        code: 'CORRUPT_LOCAL_HEADER',
        message: `Local file header corrupt for "${meta.fileName}".`,
      };
    }
    const nameLen = view.getUint16(lfhOff + 26, true);
    const extraLen = view.getUint16(lfhOff + 28, true);
    const dataStart = lfhOff + 30 + nameLen + extraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > apkBytes.byteLength) {
      return {
        ok: false,
        code: 'TRUNCATED_ENTRY',
        message: `Compressed entry payload truncated for "${meta.fileName}".`,
      };
    }
    const rawSlice = apkBytes.subarray(dataStart, dataEnd);
    const data =
      meta.compressionMethod === 0
        ? new Uint8Array(rawSlice)
        : inflateSync(rawSlice);

    entries.push({
      path: meta.fileName.replace(/\\/g, '/'),
      data,
      compressionMethod: meta.compressionMethod,
    });
  }

  return { ok: true, entries };
}

export async function repackageApkWithOverlays(
  sourceApkBytes: Uint8Array,
  overlays: ApkPackEntryInput[],
  options?: { stripLegacySignatures?: boolean; targetApi?: number },
): Promise<RepackageApkResult> {
  const baselineInv = await extractApkInventory(sourceApkBytes, { targetApi: options?.targetApi });
  if (!baselineInv.ok) return baselineInv;

  const extracted = extractRawApkEntries(sourceApkBytes);
  if (!extracted.ok) return extracted;

  const byPath = new Map<string, ApkPackEntryInput>();
  for (const entry of extracted.entries) {
    byPath.set(entry.path, {
      path: entry.path,
      data: entry.data,
      compression: entry.compressionMethod === 0 ? 'STORE' : 'DEFLATE',
    });
  }
  for (const overlay of overlays) {
    const normalized = overlay.path.replace(/\\/g, '/');
    byPath.set(normalized, { ...overlay, path: normalized });
  }

  const packed = await packApkArchive([...byPath.values()], {
    stripLegacySignatures: options?.stripLegacySignatures ?? true,
  });
  if (!packed.ok) return packed;

  const candidateInv = await extractApkInventory(packed.apkBytes, { targetApi: options?.targetApi });
  if (!candidateInv.ok) return candidateInv;

  const reconciliation = reconcileArchiveEntries(baselineInv, candidateInv, {
    expectUnsignedCandidate: options?.stripLegacySignatures ?? true,
  });

  return {
    ok: true,
    apkBytes: packed.apkBytes,
    sha256Hex: packed.sha256Hex,
    entryCount: packed.entryCount,
    strippedSignaturePaths: packed.strippedSignaturePaths,
    reconciliation,
  };
}

export function validateSplitSetForPackaging(members: SplitSetPackageMember[]): {
  ok: boolean;
  blockers: string[];
} {
  const blockers: string[] = [];
  if (members.length === 0) {
    return { ok: false, blockers: ['Split set is empty.'] };
  }

  const bases = members.filter((m) => m.isBase);
  if (bases.length === 0) {
    blockers.push('Split APK set is missing a base APK.');
  } else if (bases.length > 1) {
    blockers.push('Split APK set contains multiple base APKs.');
  }

  const ref = bases[0] ?? members[0];
  for (const member of members) {
    if (member.packageName !== ref.packageName) {
      blockers.push(
        `Package name mismatch in ${member.archiveEntryName}: expected "${ref.packageName}", got "${member.packageName}".`,
      );
    }
    if (member.versionCode !== ref.versionCode) {
      blockers.push(
        `versionCode mismatch in ${member.archiveEntryName}: expected ${ref.versionCode}, got ${member.versionCode}.`,
      );
    }
    if (
      ref.signingBlockSha256 &&
      member.signingBlockSha256 &&
      member.signingBlockSha256 !== ref.signingBlockSha256
    ) {
      blockers.push(`Signing digest mismatch in ${member.archiveEntryName}.`);
    }
  }

  return { ok: blockers.length === 0, blockers };
}
