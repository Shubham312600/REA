/**
 * Deterministic in-process APK packager, raw entry extractor, overlay repackager,
 * and split-set consistency validator using fflate deflate/inflate and explicit
 * ZIP headers with zero data descriptors and fixed DOS timestamps (1981-01-01).
 */

import { deflateSync, inflateSync } from 'fflate';
import type { SecurityLimits } from '../../core/models';
import {
  createSecurityLimitsFromPreset,
  sha256Hex,
  validateSafeArchivePath,
} from '../../core/security';
import {
  computeCrc32,
  inspectZipStructure,
  validateSplitConsistency,
  type SplitConsistencyInput,
} from '../../engines/archiveIntegrityEngine';
import {
  extractApkInventory,
  isSignatureMetaEntry,
  reconcileArchiveEntries,
  type ArchiveReconciliationReport,
} from './apkInventory';

const LFH_SIG = 0x04034b50;
const CDH_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = 0x0221; // 1981-01-01

const PRECOMPRESSED_EXT_RE =
  /\.(?:png|jpg|jpeg|webp|gif|mp3|mp4|ogg|wav|m4a|zip|gz|xz|bz2|woff2)$/i;

export type EntryCompressionPreference = 'AUTO' | 'STORE' | 'DEFLATE';

export interface ApkPackEntryInput {
  path: string;
  data: Uint8Array;
  compression?: EntryCompressionPreference;
}

export interface ApkPackSuccess {
  ok: true;
  apkBytes: Uint8Array;
  sha256Hex: string;
  entryCount: number;
  strippedSignaturePaths: string[];
}

export interface ApkPackFailure {
  ok: false;
  code: 'EMPTY_ARCHIVE' | 'DUPLICATE_ENTRY' | 'INVALID_ENTRY_PATH' | 'CORRUPT_SOURCE';
  message: string;
}

export function resolveEntryCompressionMethod(
  normalizedPath: string,
  preference: EntryCompressionPreference = 'AUTO',
): 0 | 8 {
  if (
    normalizedPath === 'resources.arsc' ||
    /^lib\/[^/]+\/[^/]+\.so$/i.test(normalizedPath)
  ) {
    return 0;
  }
  if (preference === 'STORE') return 0;
  if (preference === 'DEFLATE') return 8;
  if (PRECOMPRESSED_EXT_RE.test(normalizedPath)) return 0;
  return 8;
}

function writeU16LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
}

function writeU32LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
  buf[offset + 2] = (val >>> 16) & 0xff;
  buf[offset + 3] = (val >>> 24) & 0xff;
}

function concatBytes(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.byteLength;
  }
  return out;
}

export async function packApkArchive(
  entries: ReadonlyArray<ApkPackEntryInput>,
  options?: { stripLegacySignatures?: boolean },
): Promise<ApkPackSuccess | ApkPackFailure> {
  if (entries.length === 0) {
    return { ok: false, code: 'EMPTY_ARCHIVE', message: 'Cannot pack an empty APK archive.' };
  }

  const stripLegacy = options?.stripLegacySignatures ?? true;
  const seenPaths = new Set<string>();
  const strippedSignaturePaths: string[] = [];
  const normalizedEntries: Array<{
    normalizedPath: string;
    data: Uint8Array;
    method: 0 | 8;
  }> = [];

  const defaultLimits = createSecurityLimitsFromPreset('STANDARD');
  for (const entry of entries) {
    const safeCheck = validateSafeArchivePath(entry.path, defaultLimits);
    if (!safeCheck.ok) {
      return {
        ok: false,
        code: 'INVALID_ENTRY_PATH',
        message: `Rejected unsafe archive entry path "${entry.path}".`,
      };
    }
    const normalizedPath = safeCheck.normalizedPath;
    if (seenPaths.has(normalizedPath)) {
      return {
        ok: false,
        code: 'DUPLICATE_ENTRY',
        message: `Duplicate archive entry detected: ${normalizedPath}.`,
      };
    }
    seenPaths.add(normalizedPath);

    if (stripLegacy && isSignatureMetaEntry(normalizedPath)) {
      strippedSignaturePaths.push(normalizedPath);
      continue;
    }

    normalizedEntries.push({
      normalizedPath,
      data: entry.data,
      method: resolveEntryCompressionMethod(normalizedPath, entry.compression ?? 'AUTO'),
    });
  }

  normalizedEntries.sort((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));
  strippedSignaturePaths.sort();

  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of normalizedEntries) {
    const nameBytes = encoder.encode(entry.normalizedPath);
    const uncompressed = entry.data;
    const crc = computeCrc32(uncompressed) >>> 0;
    const compressed =
      entry.method === 0 ? uncompressed : deflateSync(uncompressed, { level: 6 });

    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    writeU32LE(lfh, 0, LFH_SIG);
    writeU16LE(lfh, 4, 20);
    writeU16LE(lfh, 6, 0x0800); // UTF-8 flag, zero data descriptor
    writeU16LE(lfh, 8, entry.method);
    writeU16LE(lfh, 10, FIXED_DOS_TIME);
    writeU16LE(lfh, 12, FIXED_DOS_DATE);
    writeU32LE(lfh, 14, crc);
    writeU32LE(lfh, 18, compressed.byteLength);
    writeU32LE(lfh, 22, uncompressed.byteLength);
    writeU16LE(lfh, 26, nameBytes.byteLength);
    writeU16LE(lfh, 28, 0);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, compressed);

    const cdh = new Uint8Array(46 + nameBytes.byteLength);
    writeU32LE(cdh, 0, CDH_SIG);
    writeU16LE(cdh, 4, 20);
    writeU16LE(cdh, 6, 20);
    writeU16LE(cdh, 8, 0x0800);
    writeU16LE(cdh, 10, entry.method);
    writeU16LE(cdh, 12, FIXED_DOS_TIME);
    writeU16LE(cdh, 14, FIXED_DOS_DATE);
    writeU32LE(cdh, 16, crc);
    writeU32LE(cdh, 20, compressed.byteLength);
    writeU32LE(cdh, 24, uncompressed.byteLength);
    writeU16LE(cdh, 28, nameBytes.byteLength);
    writeU16LE(cdh, 30, 0);
    writeU16LE(cdh, 32, 0);
    writeU16LE(cdh, 34, 0);
    writeU16LE(cdh, 36, 0);
    writeU32LE(cdh, 38, 0);
    writeU32LE(cdh, 42, offset);
    cdh.set(nameBytes, 46);
    cdParts.push(cdh);

    offset += lfh.byteLength + compressed.byteLength;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  writeU32LE(eocd, 0, EOCD_SIG);
  writeU16LE(eocd, 4, 0);
  writeU16LE(eocd, 6, 0);
  writeU16LE(eocd, 8, normalizedEntries.length);
  writeU16LE(eocd, 10, normalizedEntries.length);
  writeU32LE(eocd, 12, cdBytes.byteLength);
  writeU32LE(eocd, 16, offset);
  writeU16LE(eocd, 20, 0);

  const apkBytes = concatBytes([...localParts, cdBytes, eocd]);
  const digest = await sha256Hex(apkBytes);

  return {
    ok: true,
    apkBytes,
    sha256Hex: digest,
    entryCount: normalizedEntries.length,
    strippedSignaturePaths,
  };
}

export function extractRawApkEntries(
  apkBytes: Uint8Array,
  limits?: SecurityLimits,
):
  | { ok: true; entries: Array<{ path: string; data: Uint8Array; compressionMethod: number }> }
  | { ok: false; code: string; message: string } {
  const effectiveLimits = limits ?? createSecurityLimitsFromPreset('STANDARD');
  const report = inspectZipStructure(apkBytes, effectiveLimits, 'extract_raw');
  if (!report.ok) {
    return { ok: false, code: report.category, message: report.error.userMessage };
  }

  const view = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  const entries: Array<{ path: string; data: Uint8Array; compressionMethod: number }> = [];

  for (const meta of report.entries) {
    const lfhOffset = meta.localHeaderOffset;
    if (lfhOffset + 30 > apkBytes.byteLength) {
      return {
        ok: false,
        code: 'CORRUPT_SOURCE',
        message: `Local file header out of bounds for ${meta.normalizedPath}.`,
      };
    }
    const nameLen = view.getUint16(lfhOffset + 26, true);
    const extraLen = view.getUint16(lfhOffset + 28, true);
    const dataOffset = lfhOffset + 30 + nameLen + extraLen;
    const dataEnd = dataOffset + meta.compressedSize;
    if (dataEnd > apkBytes.byteLength) {
      return {
        ok: false,
        code: 'CORRUPT_SOURCE',
        message: `Entry payload truncated for ${meta.normalizedPath}.`,
      };
    }
    const rawSlice = apkBytes.subarray(dataOffset, dataEnd);
    const data =
      meta.compressionMethod === 0
        ? new Uint8Array(rawSlice)
        : meta.compressionMethod === 8
          ? inflateSync(rawSlice)
          : null;
    if (!data) {
      return {
        ok: false,
        code: 'CORRUPT_SOURCE',
        message: `Unsupported compression method ${meta.compressionMethod} for ${meta.normalizedPath}.`,
      };
    }
    entries.push({
      path: meta.normalizedPath,
      data,
      compressionMethod: meta.compressionMethod,
    });
  }

  return { ok: true, entries };
}

export async function repackageApkWithOverlays(
  sourceApkBytes: Uint8Array,
  overlays: ReadonlyArray<ApkPackEntryInput>,
  options?: { stripLegacySignatures?: boolean },
): Promise<
  | (ApkPackSuccess & { reconciliation: ArchiveReconciliationReport })
  | ApkPackFailure
> {
  const baseInv = await extractApkInventory(sourceApkBytes);
  if (!baseInv.ok) {
    return { ok: false, code: 'CORRUPT_SOURCE', message: baseInv.message };
  }
  const extracted = extractRawApkEntries(sourceApkBytes);
  if (!extracted.ok) {
    return { ok: false, code: 'CORRUPT_SOURCE', message: extracted.message };
  }

  const merged = new Map<string, ApkPackEntryInput>();
  for (const item of extracted.entries) {
    merged.set(item.path, {
      path: item.path,
      data: item.data,
      compression: item.compressionMethod === 0 ? 'STORE' : 'DEFLATE',
    });
  }
  const overlayLimits = createSecurityLimitsFromPreset('STANDARD');
  for (const overlay of overlays) {
    const safeCheck = validateSafeArchivePath(overlay.path, overlayLimits);
    if (!safeCheck.ok) {
      return {
        ok: false,
        code: 'INVALID_ENTRY_PATH',
        message: `Invalid overlay path: ${overlay.path}`,
      };
    }
    merged.set(safeCheck.normalizedPath, {
      ...overlay,
      path: safeCheck.normalizedPath,
    });
  }

  const packed = await packApkArchive(Array.from(merged.values()), options);
  if (!packed.ok) return packed;

  const candInv = await extractApkInventory(packed.apkBytes);
  if (!candInv.ok) {
    return { ok: false, code: 'CORRUPT_SOURCE', message: candInv.message };
  }

  const reconciliation = reconcileArchiveEntries(baseInv, candInv, {
    expectUnsignedCandidate: options?.stripLegacySignatures ?? true,
  });

  return {
    ...packed,
    reconciliation,
  };
}

export function validateSplitSetForPackaging(
  splits: ReadonlyArray<SplitConsistencyInput>,
): { ok: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (splits.length === 0) {
    blockers.push('Split set is empty.');
    return { ok: false, blockers };
  }
  const hasBase = splits.some((s) => s.isBase);
  if (!hasBase) {
    blockers.push('Split set is missing a base APK entry.');
  }
  const warnings = validateSplitConsistency([...splits]);
  for (const w of warnings) {
    blockers.push(`${w.code}: ${w.detail}`);
  }
  return { ok: blockers.length === 0, blockers };
}
