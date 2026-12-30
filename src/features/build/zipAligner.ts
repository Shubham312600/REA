/**
 * Real in-process 4-byte and 16 KiB (Android 15+ / API 35+) ZIP aligner and verifier.
 */

import type { SecurityLimits } from '../../core/models';
import { createSecurityLimitsFromPreset, sha256Hex } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import { classifyApkEntry } from './apkInventory';

const CD_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIPALIGN_EXTRA_TAG = 0xd935;

export interface AlignmentCheckEntryIssue {
  path: string;
  dataOffset: number;
  requiredAlignment: number;
  misalignmentBytes: number;
}

export interface ApkAlignmentVerificationReport {
  ok: boolean;
  alignNative16Kb: boolean;
  checkedStoredEntries: number;
  alignedEntries: number;
  misalignedEntries: AlignmentCheckEntryIssue[];
}

export interface ApkAlignSuccess {
  ok: true;
  apkBytes: Uint8Array;
  sha256Hex: string;
  alignNative16Kb: boolean;
  entryCount: number;
  alignedStoredCount: number;
  paddingBytesAdded: number;
  verification: ApkAlignmentVerificationReport;
}

export interface ApkAlignFailure {
  ok: false;
  code: 'CORRUPT_APK' | 'ALIGNMENT_VERIFICATION_FAILED';
  message: string;
}

function resolveAlignmentBoundary(normalizedPath: string, alignNative16Kb: boolean): number {
  const { category } = classifyApkEntry(normalizedPath);
  if (category === 'NATIVE_LIB') {
    return alignNative16Kb ? 16384 : 4096;
  }
  return 4;
}

function stripZipAlignExtra(extra: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  let cursor = 0;
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  while (cursor + 4 <= extra.byteLength) {
    const id = view.getUint16(cursor, true);
    const size = view.getUint16(cursor + 2, true);
    if (cursor + 4 + size > extra.byteLength) {
      kept.push(extra.subarray(cursor));
      break;
    }
    if (id !== ZIPALIGN_EXTRA_TAG) {
      kept.push(extra.subarray(cursor, cursor + 4 + size));
    }
    cursor += 4 + size;
  }
  const total = kept.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of kept) {
    out.set(part, off);
    off += part.byteLength;
  }
  return out;
}

function concatBytes(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

export function verifyApkAlignment(
  apkBytes: Uint8Array,
  options?: { alignNative16Kb?: boolean; limits?: SecurityLimits },
): ApkAlignmentVerificationReport {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const limits = options?.limits ?? createSecurityLimitsFromPreset('STANDARD');
  const zipCheck = inspectZipStructure(apkBytes, limits, 'verify_alignment');
  if (!zipCheck.ok) {
    return {
      ok: false,
      alignNative16Kb,
      checkedStoredEntries: 0,
      alignedEntries: 0,
      misalignedEntries: [
        { path: '<archive>', dataOffset: 0, requiredAlignment: 4, misalignmentBytes: 0 },
      ],
    };
  }

  const view = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  let checkedStoredEntries = 0;
  let alignedEntries = 0;
  const misalignedEntries: AlignmentCheckEntryIssue[] = [];

  for (const entry of zipCheck.entries) {
    if (entry.compressionMethod !== 0) continue;
    checkedStoredEntries += 1;
    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > apkBytes.byteLength) {
      misalignedEntries.push({
        path: entry.normalizedPath,
        dataOffset: lfh,
        requiredAlignment: resolveAlignmentBoundary(entry.normalizedPath, alignNative16Kb),
        misalignmentBytes: 0,
      });
      continue;
    }
    const nameLen = view.getUint16(lfh + 26, true);
    const extraLen = view.getUint16(lfh + 28, true);
    const dataOffset = lfh + 30 + nameLen + extraLen;
    const boundary = resolveAlignmentBoundary(entry.normalizedPath, alignNative16Kb);
    const rem = dataOffset % boundary;
    if (rem === 0) {
      alignedEntries += 1;
    } else {
      misalignedEntries.push({
        path: entry.normalizedPath,
        dataOffset,
        requiredAlignment: boundary,
        misalignmentBytes: boundary - rem,
      });
    }
  }

  return {
    ok: misalignedEntries.length === 0,
    alignNative16Kb,
    checkedStoredEntries,
    alignedEntries,
    misalignedEntries,
  };
}

export async function alignApkArchive(
  apkBytes: Uint8Array,
  options?: { alignNative16Kb?: boolean; limits?: SecurityLimits },
): Promise<ApkAlignSuccess | ApkAlignFailure> {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const limits = options?.limits ?? createSecurityLimitsFromPreset('STANDARD');
  const zipCheck = inspectZipStructure(apkBytes, limits, 'align_apk');
  if (!zipCheck.ok) {
    return { ok: false, code: 'CORRUPT_APK', message: zipCheck.error.userMessage };
  }

  const srcView = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let outOffset = 0;
  let alignedStoredCount = 0;
  let paddingBytesAdded = 0;

  for (const entry of zipCheck.entries) {
    const lfh = entry.localHeaderOffset;
    const nameLen = srcView.getUint16(lfh + 26, true);
    const extraLen = srcView.getUint16(lfh + 28, true);
    const headerFixed = apkBytes.subarray(lfh, lfh + 30);
    const nameBytes = apkBytes.subarray(lfh + 30, lfh + 30 + nameLen);
    const oldExtra = apkBytes.subarray(lfh + 30 + nameLen, lfh + 30 + nameLen + extraLen);
    const cleanedExtra = stripZipAlignExtra(oldExtra);
    const payloadStart = lfh + 30 + nameLen + extraLen;
    const payload = apkBytes.subarray(payloadStart, payloadStart + entry.compressedSize);

    let newExtra = cleanedExtra;
    if (entry.compressionMethod === 0) {
      alignedStoredCount += 1;
      const boundary = resolveAlignmentBoundary(entry.normalizedPath, alignNative16Kb);
      const baseDataOffset = outOffset + 30 + nameBytes.byteLength + cleanedExtra.byteLength;
      const rem = baseDataOffset % boundary;
      if (rem !== 0) {
        let padBytes = boundary - rem;
        // TLV header for 0xd935 is 4 bytes (id u16 + len u16)
        if (padBytes < 4) {
          padBytes += boundary;
        }
        const tlv = new Uint8Array(padBytes);
        const tlvView = new DataView(tlv.buffer);
        tlvView.setUint16(0, ZIPALIGN_EXTRA_TAG, true);
        tlvView.setUint16(2, padBytes - 4, true);
        newExtra = concatBytes([cleanedExtra, tlv]);
        paddingBytesAdded += padBytes;
      }
    }

    const newLfh = new Uint8Array(30);
    newLfh.set(headerFixed);
    const lfhView = new DataView(newLfh.buffer);
    lfhView.setUint16(28, newExtra.byteLength, true);

    localParts.push(newLfh, nameBytes, newExtra, payload);

    const cdEntryBytes = new Uint8Array(46 + nameBytes.byteLength);
    const cdView = new DataView(cdEntryBytes.buffer);
    cdView.setUint32(0, CD_HEADER_SIG, true);
    cdView.setUint16(4, 20, true);
    cdView.setUint16(6, 20, true);
    cdView.setUint16(8, srcView.getUint16(lfh + 6, true), true);
    cdView.setUint16(10, entry.compressionMethod, true);
    cdView.setUint16(12, srcView.getUint16(lfh + 10, true), true);
    cdView.setUint16(14, srcView.getUint16(lfh + 12, true), true);
    cdView.setUint32(16, entry.crc32 >>> 0, true);
    cdView.setUint32(20, entry.compressedSize, true);
    cdView.setUint32(24, entry.uncompressedSize, true);
    cdView.setUint16(28, nameBytes.byteLength, true);
    cdView.setUint16(30, 0, true);
    cdView.setUint16(32, 0, true);
    cdView.setUint16(34, 0, true);
    cdView.setUint16(36, 0, true);
    cdView.setUint32(38, 0, true);
    cdView.setUint32(42, outOffset, true);
    cdEntryBytes.set(nameBytes, 46);
    cdParts.push(cdEntryBytes);

    outOffset += newLfh.byteLength + nameBytes.byteLength + newExtra.byteLength + payload.byteLength;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, EOCD_SIG, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, zipCheck.entries.length, true);
  eocdView.setUint16(10, zipCheck.entries.length, true);
  eocdView.setUint32(12, cdBytes.byteLength, true);
  eocdView.setUint32(16, outOffset, true);
  eocdView.setUint16(20, 0, true);

  const alignedBytes = concatBytes([...localParts, cdBytes, eocd]);
  const verification = verifyApkAlignment(alignedBytes, { alignNative16Kb, limits });
  if (!verification.ok) {
    return {
      ok: false,
      code: 'ALIGNMENT_VERIFICATION_FAILED',
      message: `Alignment verification failed for ${verification.misalignedEntries.length} entry/entries.`,
    };
  }

  const digest = await sha256Hex(alignedBytes);
  return {
    ok: true,
    apkBytes: alignedBytes,
    sha256Hex: digest,
    alignNative16Kb,
    entryCount: zipCheck.entries.length,
    alignedStoredCount,
    paddingBytesAdded,
    verification,
  };
}
