import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';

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

export type AlignApkResult =
  | {
      ok: true;
      apkBytes: Uint8Array;
      sha256Hex: string;
      alignedStoredCount: number;
      paddingBytesAdded: number;
      verification: ApkAlignmentVerificationReport;
    }
  | {
      ok: false;
      code: 'CORRUPT_APK';
      message: string;
    };

const ZIPALIGN_EXTRA_HEADER_ID = 0xd935;

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeU16(bytes: Uint8Array, offset: number, val: number): void {
  bytes[offset] = val & 0xff;
  bytes[offset + 1] = (val >>> 8) & 0xff;
}

function writeU32(bytes: Uint8Array, offset: number, val: number): void {
  bytes[offset] = val & 0xff;
  bytes[offset + 1] = (val >>> 8) & 0xff;
  bytes[offset + 2] = (val >>> 16) & 0xff;
  bytes[offset + 3] = (val >>> 24) & 0xff;
}

function requiredAlignmentForEntry(path: string, alignNative16Kb: boolean): number {
  if (path.endsWith('.so')) {
    return alignNative16Kb ? 16384 : 4096;
  }
  return 4;
}

function stripZipAlignExtraField(extra: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  let offset = 0;
  while (offset + 4 <= extra.byteLength) {
    const id = readU16(extra, offset);
    const len = readU16(extra, offset + 2);
    if (offset + 4 + len > extra.byteLength) {
      return extra;
    }
    if (id !== ZIPALIGN_EXTRA_HEADER_ID) {
      kept.push(extra.subarray(offset, offset + 4 + len));
    }
    offset += 4 + len;
  }
  const total = kept.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const k of kept) {
    out.set(k, cursor);
    cursor += k.byteLength;
  }
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function verifyApkAlignment(
  apkBytes: Uint8Array,
  options?: { alignNative16Kb?: boolean },
): ApkAlignmentVerificationReport {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const zip = inspectZipStructure(apkBytes, createSecurityLimitsFromPreset('STANDARD'), 'zip-align-verify');
  if (!zip.ok) {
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

  let checkedStoredEntries = 0;
  let alignedEntries = 0;
  const misalignedEntries: MisalignedEntry[] = [];

  for (const meta of zip.entries) {
    if (meta.compressionMethod !== 0) continue;
    const lfh = meta.localHeaderOffset;
    if (lfh + 30 > apkBytes.byteLength || readU32(apkBytes, lfh) !== 0x04034b50) {
      misalignedEntries.push({
        path: meta.fileName,
        dataOffset: lfh,
        requiredAlignment: requiredAlignmentForEntry(meta.fileName, alignNative16Kb),
        misalignmentBytes: 1,
      });
      continue;
    }
    const nameLen = readU16(apkBytes, lfh + 26);
    const extraLen = readU16(apkBytes, lfh + 28);
    const dataOffset = lfh + 30 + nameLen + extraLen;
    const required = requiredAlignmentForEntry(meta.fileName, alignNative16Kb);
    const rem = dataOffset % required;

    checkedStoredEntries += 1;
    if (rem === 0) {
      alignedEntries += 1;
    } else {
      misalignedEntries.push({
        path: meta.fileName,
        dataOffset,
        requiredAlignment: required,
        misalignmentBytes: rem,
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
): Promise<AlignApkResult> {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const zip = inspectZipStructure(apkBytes, createSecurityLimitsFromPreset('STANDARD'), 'zip-align');
  if (!zip.ok) {
    return {
      ok: false,
      code: 'CORRUPT_APK',
      message: zip.error.userMessage ?? 'Archive is corrupt or truncated.',
    };
  }

  const ordered = [...zip.entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  const newOffsetByOrigOffset = new Map<number, number>();
  let cursor = 0;
  let alignedStoredCount = 0;
  let paddingBytesAdded = 0;

  for (const meta of ordered) {
    const lfh = meta.localHeaderOffset;
    if (lfh + 30 > apkBytes.byteLength || readU32(apkBytes, lfh) !== 0x04034b50) {
      return { ok: false, code: 'CORRUPT_APK', message: `Invalid local header for "${meta.fileName}".` };
    }
    const nameLen = readU16(apkBytes, lfh + 26);
    const extraLen = readU16(apkBytes, lfh + 28);
    const nameBytes = apkBytes.subarray(lfh + 30, lfh + 30 + nameLen);
    const origExtra = apkBytes.subarray(lfh + 30 + nameLen, lfh + 30 + nameLen + extraLen);
    const cleanedExtra = stripZipAlignExtraField(origExtra);
    const dataStart = lfh + 30 + nameLen + extraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > apkBytes.byteLength) {
      return { ok: false, code: 'CORRUPT_APK', message: `Truncated payload for "${meta.fileName}".` };
    }
    const payload = apkBytes.subarray(dataStart, dataEnd);

    let extraToWrite = cleanedExtra;
    if (meta.compressionMethod === 0) {
      const required = requiredAlignmentForEntry(meta.fileName, alignNative16Kb);
      const unpaddedDataOffset = cursor + 30 + nameLen + cleanedExtra.byteLength;
      const rem = unpaddedDataOffset % required;
      if (rem !== 0) {
        // Reserve 4 bytes for the 0xd935 extra field header (id + len).
        let padBytes = (required - rem) % required;
        if (padBytes < 4) padBytes += required;
        const alignField = new Uint8Array(padBytes);
        writeU16(alignField, 0, ZIPALIGN_EXTRA_HEADER_ID);
        writeU16(alignField, 2, padBytes - 4);
        extraToWrite = concatBytes([cleanedExtra, alignField]);
        paddingBytesAdded += padBytes;
      }
      alignedStoredCount += 1;
    }

    const header = new Uint8Array(apkBytes.subarray(lfh, lfh + 30));
    writeU16(header, 28, extraToWrite.byteLength);

    newOffsetByOrigOffset.set(lfh, cursor);
    localParts.push(header, nameBytes, extraToWrite, payload);
    cursor += header.byteLength + nameBytes.byteLength + extraToWrite.byteLength + payload.byteLength;
  }

  // Locate original central directory and rewrite localHeaderOffset pointers.
  let eocdOff = -1;
  for (let i = apkBytes.byteLength - 22; i >= Math.max(0, apkBytes.byteLength - 65557); i -= 1) {
    if (readU32(apkBytes, i) === 0x06054b50) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) {
    return { ok: false, code: 'CORRUPT_APK', message: 'ZIP end-of-central-directory record missing.' };
  }
  const cdStart = readU32(apkBytes, eocdOff + 16);
  const cdSize = readU32(apkBytes, eocdOff + 12);
  let cdCursor = cdStart;
  const cdEnd = Math.min(apkBytes.byteLength, cdStart + cdSize);

  while (cdCursor + 46 <= cdEnd && readU32(apkBytes, cdCursor) === 0x02014b50) {
    const nLen = readU16(apkBytes, cdCursor + 28);
    const eLen = readU16(apkBytes, cdCursor + 30);
    const cLen = readU16(apkBytes, cdCursor + 32);
    const recLen = 46 + nLen + eLen + cLen;
    if (cdCursor + recLen > cdEnd) {
      return { ok: false, code: 'CORRUPT_APK', message: 'Truncated central directory entry.' };
    }
    const origLfhOff = readU32(apkBytes, cdCursor + 42);
    const newLfhOff = newOffsetByOrigOffset.get(origLfhOff);
    if (newLfhOff === undefined) {
      return { ok: false, code: 'CORRUPT_APK', message: 'Central directory offset mismatch.' };
    }
    const cdRec = new Uint8Array(apkBytes.subarray(cdCursor, cdCursor + recLen));
    writeU32(cdRec, 42, newLfhOff);
    cdParts.push(cdRec);
    cdCursor += recLen;
  }

  const cdBytes = concatBytes(cdParts);
  const eocdLen = apkBytes.byteLength - eocdOff;
  const eocd = new Uint8Array(apkBytes.subarray(eocdOff, eocdOff + eocdLen));
  writeU32(eocd, 12, cdBytes.byteLength);
  writeU32(eocd, 16, cursor);

  const alignedBytes = concatBytes([...localParts, cdBytes, eocd]);
  const verification = verifyApkAlignment(alignedBytes, { alignNative16Kb });
  const sha256 = await sha256Hex(alignedBytes);

  return {
    ok: true,
    apkBytes: alignedBytes,
    sha256Hex: sha256,
    alignedStoredCount,
    paddingBytesAdded,
    verification,
  };
}
