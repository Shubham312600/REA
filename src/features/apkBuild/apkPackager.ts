/**
 * Deterministic in-process APK/ZIP packager using `fflate` raw DEFLATE and IEEE CRC-32.
 * Produces byte-for-byte reproducible archives independent of input order.
 */

import { deflateSync, inflateSync } from 'fflate';
import { createSecurityLimitsFromPreset } from '../../core/security';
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
  type EntryReconciliationReport,
} from './apkInventory';
import { sha256HexBytes } from './buildContracts';

export type EntryCompressionPreference = 'AUTO' | 'STORE' | 'DEFLATE';

export interface ApkPackInputEntry {
  path: string;
  data: Uint8Array;
  compression?: EntryCompressionPreference;
}

const ALREADY_COMPRESSED_EXT =
  /\.(png|jpg|jpeg|webp|gif|mp3|mp4|ogg|wav|webm|aac|flac|zip|jar|apk|gz|xz|zst|ttf|otf|woff2?)$/i;

export function resolveEntryCompressionMethod(
  entryPath: string,
  preference: EntryCompressionPreference = 'AUTO',
): 0 | 8 {
  const normalized = entryPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized === 'resources.arsc' || /\.so$/i.test(normalized)) {
    return 0;
  }
  if (preference === 'STORE') return 0;
  if (preference === 'DEFLATE') return 8;
  if (ALREADY_COMPRESSED_EXT.test(normalized)) return 0;
  return 8;
}

function isSafeArchiveEntryPath(rawPath: string): boolean {
  if (!rawPath || rawPath.startsWith('/') || rawPath.startsWith('\\') || rawPath.includes('\\')) {
    return false;
  }
  if (/^[A-Za-z]:/.test(rawPath)) return false;
  for (let i = 0; i < rawPath.length; i += 1) {
    const code = rawPath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  const parts = rawPath.split('/');
  return parts.length > 0 && parts.every((p) => p.length > 0 && p !== '.' && p !== '..');
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

const UTF8_ENCODER = new TextEncoder();

export async function packApkArchive(
  entries: readonly ApkPackInputEntry[],
  options?: { stripLegacySignatures?: boolean },
): Promise<
  | {
      ok: true;
      apkBytes: Uint8Array;
      sha256Hex: string;
      entryCount: number;
      strippedSignaturePaths: string[];
    }
  | {
      ok: false;
      code: 'EMPTY_ARCHIVE' | 'INVALID_ENTRY_PATH' | 'DUPLICATE_ENTRY';
      message: string;
    }
> {
  if (entries.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_ARCHIVE',
      message: 'Cannot pack an empty APK archive.',
    };
  }

  const stripSigs = options?.stripLegacySignatures ?? true;
  const strippedSignaturePaths: string[] = [];
  const seen = new Set<string>();
  const kept: ApkPackInputEntry[] = [];

  for (const entry of entries) {
    if (!isSafeArchiveEntryPath(entry.path)) {
      return {
        ok: false,
        code: 'INVALID_ENTRY_PATH',
        message: `Unsafe archive entry path rejected: ${entry.path}`,
      };
    }
    if (seen.has(entry.path)) {
      return {
        ok: false,
        code: 'DUPLICATE_ENTRY',
        message: `Duplicate archive entry rejected: ${entry.path}`,
      };
    }
    seen.add(entry.path);
    if (stripSigs && isSignatureMetaEntry(entry.path)) {
      strippedSignaturePaths.push(entry.path);
      continue;
    }
    kept.push(entry);
  }

  if (kept.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_ARCHIVE',
      message: 'No entries remained after stripping legacy signature metadata.',
    };
  }

  kept.sort((a, b) => a.path.localeCompare(b.path));
  strippedSignaturePaths.sort();

  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of kept) {
    const nameBytes = UTF8_ENCODER.encode(entry.path);
    const uncompressed = entry.data;
    const crc = computeCrc32(uncompressed) >>> 0;
    const method = resolveEntryCompressionMethod(entry.path, entry.compression ?? 'AUTO');
    const compressed = method === 0 ? uncompressed : deflateSync(uncompressed, { level: 6 });

    const local = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true); // deterministic time
    lv.setUint16(12, 0x0021, true); // deterministic DOS date (1980-01-01)
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, uncompressed.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    localParts.push(local, compressed);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, uncompressed.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength + compressed.byteLength;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, kept.length, true);
  ev.setUint16(10, kept.length, true);
  ev.setUint32(12, cdBytes.byteLength, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const apkBytes = concatBytes([...localParts, cdBytes, eocd]);
  const sha256Hex = await sha256HexBytes(apkBytes);

  return {
    ok: true,
    apkBytes,
    sha256Hex,
    entryCount: kept.length,
    strippedSignaturePaths,
  };
}

export function extractRawApkEntries(
  apkBytes: Uint8Array,
):
  | { ok: true; entries: ApkPackInputEntry[] }
  | { ok: false; code: string; message: string } {
  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const inspection = inspectZipStructure(apkBytes, limits, 'apk-packager');
  if (!inspection.ok) {
    return {
      ok: false,
      code: inspection.category,
      message: inspection.error.userMessage,
    };
  }

  const view = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  const entries: ApkPackInputEntry[] = [];
  for (const meta of inspection.entries) {
    const off = meta.localHeaderOffset;
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const dataStart = off + 30 + nameLen + extraLen;
    const slice = apkBytes.subarray(dataStart, dataStart + meta.compressedSize);
    const data = meta.compressionMethod === 0 ? new Uint8Array(slice) : inflateSync(slice);
    entries.push({
      path: meta.normalizedPath,
      data,
      compression: meta.compressionMethod === 0 ? 'STORE' : 'DEFLATE',
    });
  }

  return { ok: true, entries };
}

export async function repackageApkWithOverlays(
  sourceApkBytes: Uint8Array,
  overlays: readonly ApkPackInputEntry[],
): Promise<
  | {
      ok: true;
      apkBytes: Uint8Array;
      sha256Hex: string;
      strippedSignaturePaths: string[];
      reconciliation: EntryReconciliationReport;
    }
  | { ok: false; code: string; message: string }
> {
  const baseInv = await extractApkInventory(sourceApkBytes);
  if (!baseInv.ok) return baseInv;

  const extracted = extractRawApkEntries(sourceApkBytes);
  if (!extracted.ok) return extracted;

  const merged = new Map<string, ApkPackInputEntry>();
  for (const entry of extracted.entries) merged.set(entry.path, entry);
  for (const overlay of overlays) merged.set(overlay.path, overlay);

  const packed = await packApkArchive([...merged.values()], { stripLegacySignatures: true });
  if (!packed.ok) return packed;

  const candInv = await extractApkInventory(packed.apkBytes);
  if (!candInv.ok) return candInv;

  const reconciliation = reconcileArchiveEntries(baseInv, candInv, {
    expectUnsignedCandidate: true,
  });

  return {
    ok: true,
    apkBytes: packed.apkBytes,
    sha256Hex: packed.sha256Hex,
    strippedSignaturePaths: packed.strippedSignaturePaths,
    reconciliation,
  };
}

export function validateSplitSetForPackaging(
  splits: readonly SplitConsistencyInput[],
): { ok: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (!splits.some((s) => s.isBase)) {
    blockers.push('Split APK set is missing a base APK.');
  }
  const warnings = validateSplitConsistency([...splits]);
  for (const w of warnings) {
    blockers.push(`${w.title}: ${w.detail}`);
  }
  return { ok: blockers.length === 0, blockers };
}
