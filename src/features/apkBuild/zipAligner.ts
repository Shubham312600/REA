/**
 * Pure-TS deterministic 4-byte & 16 KiB APK ZIP aligner and verifier.
 * Uses Android-compatible zero-padding in the local file header extra field (header ID 0xd935)
 * and guarantees idempotent output bytes on re-alignment.
 */

import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import { sha256HexBytes } from './buildContracts';

const ALIGNMENT_EXTRA_HEADER_ID = 0xd935;

export interface MisalignedEntry {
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
  misalignedEntries: MisalignedEntry[];
}

function requiredAlignmentForEntry(path: string, alignNative16Kb: boolean): number {
  if (/\.so$/i.test(path)) {
    return alignNative16Kb ? 16384 : 4096;
  }
  return 4;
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

function stripAlignmentExtraField(extra: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  let pos = 0;
  while (pos + 4 <= extra.byteLength) {
    const view = new DataView(extra.buffer, extra.byteOffset + pos, 4);
    const id = view.getUint16(0, true);
    const len = view.getUint16(2, true);
    const end = pos + 4 + len;
    if (end > extra.byteLength) break;
    if (id !== ALIGNMENT_EXTRA_HEADER_ID) {
      kept.push(extra.subarray(pos, end));
    }
    pos = end;
  }
  return concatBytes(kept);
}

export function verifyApkAlignment(
  apkBytes: Uint8Array,
  options?: { alignNative16Kb?: boolean },
): ApkAlignmentVerificationReport {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const inspection = inspectZipStructure(apkBytes, limits, 'zip-aligner-verify');
  if (!inspection.ok) {
    return {
      ok: false,
      alignNative16Kb,
      checkedStoredEntries: 0,
      alignedEntries: 0,
      misalignedEntries: [
        {
          path: '<archive>',
          dataOffset: 0,
          requiredAlignment: 4,
          misalignmentBytes: 1,
        },
      ],
    };
  }

  const view = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  let checkedStoredEntries = 0;
  let alignedEntries = 0;
  const misalignedEntries: MisalignedEntry[] = [];

  for (const entry of inspection.entries) {
    if (entry.compressionMethod !== 0) continue;
    checkedStoredEntries += 1;
    const nameLen = view.getUint16(entry.localHeaderOffset + 26, true);
    const extraLen = view.getUint16(entry.localHeaderOffset + 28, true);
    const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const requiredAlignment = requiredAlignmentForEntry(entry.normalizedPath, alignNative16Kb);
    const rem = dataOffset % requiredAlignment;
    if (rem === 0) {
      alignedEntries += 1;
    } else {
      misalignedEntries.push({
        path: entry.normalizedPath,
        dataOffset,
        requiredAlignment,
        misalignmentBytes: requiredAlignment - rem,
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
  options?: { alignNative16Kb?: boolean },
): Promise<
  | {
      ok: true;
      apkBytes: Uint8Array;
      sha256Hex: string;
      alignedStoredCount: number;
      paddingBytesAdded: number;
      verification: ApkAlignmentVerificationReport;
    }
  | { ok: false; code: 'CORRUPT_APK'; message: string }
> {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const inspection = inspectZipStructure(apkBytes, limits, 'zip-aligner');
  if (!inspection.ok) {
    return {
      ok: false,
      code: 'CORRUPT_APK',
      message: inspection.error.userMessage,
    };
  }

  const srcView = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let outOffset = 0;
  let alignedStoredCount = 0;
  let paddingBytesAdded = 0;

  const sortedEntries = [...inspection.entries].sort(
    (a, b) => a.localHeaderOffset - b.localHeaderOffset,
  );

  for (const meta of sortedEntries) {
    const oldOff = meta.localHeaderOffset;
    const nameLen = srcView.getUint16(oldOff + 26, true);
    const extraLen = srcView.getUint16(oldOff + 28, true);
    const nameBytes = apkBytes.subarray(oldOff + 30, oldOff + 30 + nameLen);
    const rawExtra = apkBytes.subarray(oldOff + 30 + nameLen, oldOff + 30 + nameLen + extraLen);
    const baseExtra = stripAlignmentExtraField(rawExtra);
    const dataStart = oldOff + 30 + nameLen + extraLen;
    const payload = apkBytes.subarray(dataStart, dataStart + meta.compressedSize);

    let extraBytes = baseExtra;
    if (meta.compressionMethod === 0) {
      alignedStoredCount += 1;
      const align = requiredAlignmentForEntry(meta.normalizedPath, alignNative16Kb);
      const baseDataOffset = outOffset + 30 + nameLen + baseExtra.byteLength;
      const rem = baseDataOffset % align;
      if (rem !== 0) {
        let padBytes = align - rem;
        if (padBytes < 4) padBytes += align;
        const padField = new Uint8Array(padBytes);
        const pv = new DataView(padField.buffer);
        pv.setUint16(0, ALIGNMENT_EXTRA_HEADER_ID, true);
        pv.setUint16(2, padBytes - 4, true);
        extraBytes = concatBytes([baseExtra, padField]);
        paddingBytesAdded += padBytes;
      }
    }

    const localHeader = new Uint8Array(30 + nameLen + extraBytes.byteLength);
    localHeader.set(apkBytes.subarray(oldOff, oldOff + 30), 0);
    const lv = new DataView(localHeader.buffer);
    lv.setUint16(28, extraBytes.byteLength, true);
    localHeader.set(nameBytes, 30);
    localHeader.set(extraBytes, 30 + nameLen);

    localParts.push(localHeader, payload);

    const cd = new Uint8Array(46 + nameLen);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, meta.generalPurposeFlags, true);
    cv.setUint16(10, meta.compressionMethod, true);
    cv.setUint16(12, srcView.getUint16(oldOff + 10, true), true);
    cv.setUint16(14, srcView.getUint16(oldOff + 12, true), true);
    cv.setUint32(16, meta.crc32 >>> 0, true);
    cv.setUint32(20, meta.compressedSize, true);
    cv.setUint32(24, meta.uncompressedSize, true);
    cv.setUint16(28, nameLen, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, meta.externalAttributes, true);
    cv.setUint32(42, outOffset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    outOffset += localHeader.byteLength + payload.byteLength;
  }

  const cdBytes = concatBytes(cdParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, sortedEntries.length, true);
  ev.setUint16(10, sortedEntries.length, true);
  ev.setUint32(12, cdBytes.byteLength, true);
  ev.setUint32(16, outOffset, true);
  ev.setUint16(20, 0, true);

  const alignedBytes = concatBytes([...localParts, cdBytes, eocd]);
  const verification = verifyApkAlignment(alignedBytes, { alignNative16Kb });
  const sha256Hex = await sha256HexBytes(alignedBytes);

  return {
    ok: true,
    apkBytes: alignedBytes,
    sha256Hex,
    alignedStoredCount,
    paddingBytesAdded,
    verification,
  };
}
