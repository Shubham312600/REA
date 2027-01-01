/**
 * Method-preserving, multidex-capable APK/ZIP container updater.
 *
 * Preserves per-entry ZIP compression methods verbatim (`0 = STORED`, `8 = DEFLATE`)
 * and copies raw compressed payloads for unchanged entries without recompressing.
 * Enforces `STORED` (method 0) for `resources.arsc` and `lib/**\/*.so` so Android 11+
 * installation and 16 KiB native page alignment remain intact.
 *
 * Pure Node.js (`node:zlib`) — zero shell execution and zero dependency on `fflate.zipSync`
 * re-deflating uncompressed Android archive entries.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const ZIP_METHOD_STORED = 0 as const;
export const ZIP_METHOD_DEFLATE = 8 as const;

export type ZipCompressionMethod = typeof ZIP_METHOD_STORED | typeof ZIP_METHOD_DEFLATE;

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;

const MAX_EOCD_SEARCH = 65_557; // 22-byte EOCD + max 65,535-byte comment
const STALE_SIGNATURE_ENTRY_RE = /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC|MF)$/i;
export const SAFE_DEX_ENTRY_NAME_RE = /^classes([2-9]|[1-9]\d+)?\.dex$/;

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32Unsigned(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ParsedRawZipEntry {
  name: string;
  nameBytes: Uint8Array;
  versionMadeBy: number;
  versionNeeded: number;
  generalPurposeBitFlag: number;
  compressionMethod: number;
  lastModTime: number;
  lastModDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  internalFileAttributes: number;
  externalFileAttributes: number;
  localExtraBytes: Uint8Array;
  cdExtraBytes: Uint8Array;
  commentBytes: Uint8Array;
  compressedData: Uint8Array;
}

export interface ApkZipReplacementEntry {
  entryName: string;
  data: Uint8Array;
  /** Optional explicit compression method override; ignored if entry MUST be STORED (`resources.arsc`, `lib/**\/*.so`). */
  compressionMethod?: ZipCompressionMethod;
}

export interface ApkZipCompressionSummary {
  entryCount: number;
  storedEntryCount: number;
  deflatedEntryCount: number;
  otherMethodEntryCount: number;
  resourcesArscPresent: boolean;
  resourcesArscStored: boolean | null;
  nativeLibCount: number;
  nativeLibsAllStored: boolean;
  dexEntryNames: string[];
  methodsByName: Record<string, number>;
}

export interface UpdateApkArchiveOptions {
  /** Strip stale JAR signature files (`META-INF/*.SF|.RSA|.DSA|.EC|.MF`) when producing an unsigned APK. */
  stripStaleSignatures?: boolean;
  /** Default compression method for newly inserted entries that are not forced STORED. */
  defaultNewEntryMethod?: ZipCompressionMethod;
  /** Deflate level (1..9) when compressing newly replaced/added DEFLATE entries. */
  deflateLevel?: number;
}

export type UpdateApkArchiveResult =
  | {
      ok: true;
      bytes: Buffer;
      replacedEntries: string[];
      addedEntries: string[];
      strippedSignatureEntries: string[];
      summary: ApkZipCompressionSummary;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

export function mustBeStoredEntry(entryName: string): boolean {
  return entryName === 'resources.arsc' || (entryName.startsWith('lib/') && entryName.endsWith('.so'));
}

export function isSafeZipEntryName(entryName: string): boolean {
  if (!entryName || entryName.length > 512) return false;
  if (entryName.includes('\0') || entryName.includes('\\')) return false;
  if (entryName.startsWith('/') || /^[A-Za-z]:/.test(entryName)) return false;
  const parts = entryName.split('/');
  if (parts.some((p) => p === '..' || p === '.')) return false;
  return true;
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - MAX_EOCD_SEARCH);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        return i;
      }
    }
  }
  return -1;
}

export function parseZipEntriesRaw(
  zipBytes: Uint8Array,
): { ok: true; entries: ParsedRawZipEntry[] } | { ok: false; code: string; message: string } {
  const buf = Buffer.isBuffer(zipBytes)
    ? zipBytes
    : Buffer.from(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  if (buf.length < 22) {
    return { ok: false, code: 'ZIP_TOO_SMALL', message: 'Buffer too small to contain a valid ZIP archive.' };
  }

  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset < 0) {
    return { ok: false, code: 'ZIP_EOCD_MISSING', message: 'ZIP end-of-central-directory record not found.' };
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return {
      ok: false,
      code: 'ZIP64_UNSUPPORTED',
      message: 'ZIP64 archives are not supported by the host APK updater.',
    };
  }
  if (cdOffset + cdSize > eocdOffset) {
    return {
      ok: false,
      code: 'ZIP_CORRUPT_CD',
      message: 'ZIP central directory bounds exceed archive size.',
    };
  }

  const entries: ParsedRawZipEntry[] = [];
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== SIG_CENTRAL_DIR_HEADER) {
      return {
        ok: false,
        code: 'ZIP_BAD_CD_HEADER',
        message: `Invalid ZIP central directory header at entry #${i}.`,
      };
    }

    const versionMadeBy = buf.readUInt16LE(ptr + 4);
    const versionNeeded = buf.readUInt16LE(ptr + 6);
    const generalPurposeBitFlag = buf.readUInt16LE(ptr + 8);
    const compressionMethod = buf.readUInt16LE(ptr + 10);
    const lastModTime = buf.readUInt16LE(ptr + 12);
    const lastModDate = buf.readUInt16LE(ptr + 14);
    const crc32 = buf.readUInt32LE(ptr + 16);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const cdExtraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const internalFileAttributes = buf.readUInt16LE(ptr + 36);
    const externalFileAttributes = buf.readUInt32LE(ptr + 38);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const headerEnd = ptr + 46 + nameLen + cdExtraLen + commentLen;
    if (headerEnd > eocdOffset) {
      return { ok: false, code: 'ZIP_CD_TRUNCATED', message: `Truncated central directory entry #${i}.` };
    }

    const nameBytes = buf.subarray(ptr + 46, ptr + 46 + nameLen);
    const name = nameBytes.toString('utf8');
    const cdExtraBytes = buf.subarray(ptr + 46 + nameLen, ptr + 46 + nameLen + cdExtraLen);
    const commentBytes = buf.subarray(ptr + 46 + nameLen + cdExtraLen, headerEnd);
    ptr = headerEnd;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== SIG_LOCAL_FILE_HEADER) {
      return {
        ok: false,
        code: 'ZIP_BAD_LOCAL_HEADER',
        message: `Invalid local file header for ZIP entry "${name}".`,
      };
    }

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const localExtraStart = localHeaderOffset + 30 + localNameLen;
    const dataStart = localExtraStart + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > cdOffset) {
      return {
        ok: false,
        code: 'ZIP_ENTRY_TRUNCATED',
        message: `Compressed payload for ZIP entry "${name}" exceeds archive bounds.`,
      };
    }

    const localExtraBytes = buf.subarray(localExtraStart, dataStart);
    const compressedData = buf.subarray(dataStart, dataEnd);

    entries.push({
      name,
      nameBytes,
      versionMadeBy,
      versionNeeded,
      generalPurposeBitFlag,
      compressionMethod,
      lastModTime,
      lastModDate,
      crc32,
      compressedSize,
      uncompressedSize,
      internalFileAttributes,
      externalFileAttributes,
      localExtraBytes,
      cdExtraBytes,
      commentBytes,
      compressedData,
    });
  }

  return { ok: true, entries };
}

export function extractRawZipEntryData(
  entry: ParsedRawZipEntry,
): { ok: true; data: Buffer } | { ok: false; code: string; message: string } {
  if (entry.compressionMethod === ZIP_METHOD_STORED) {
    return { ok: true, data: Buffer.from(entry.compressedData) };
  }
  if (entry.compressionMethod === ZIP_METHOD_DEFLATE) {
    try {
      const inflated = inflateRawSync(entry.compressedData);
      return { ok: true, data: inflated };
    } catch (err) {
      return {
        ok: false,
        code: 'ZIP_DEFLATE_READ_ERROR',
        message: `Failed to inflate entry "${entry.name}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return {
    ok: false,
    code: 'ZIP_UNSUPPORTED_METHOD',
    message: `Unsupported compression method ${entry.compressionMethod} for entry "${entry.name}".`,
  };
}

export function summarizeApkZipCompression(entries: ReadonlyArray<ParsedRawZipEntry>): ApkZipCompressionSummary {
  let storedEntryCount = 0;
  let deflatedEntryCount = 0;
  let otherMethodEntryCount = 0;
  let resourcesArscPresent = false;
  let resourcesArscStored: boolean | null = null;
  let nativeLibCount = 0;
  let nativeLibsAllStored = true;
  const dexEntryNames: string[] = [];
  const methodsByName: Record<string, number> = {};

  for (const e of entries) {
    methodsByName[e.name] = e.compressionMethod;
    if (e.compressionMethod === ZIP_METHOD_STORED) storedEntryCount += 1;
    else if (e.compressionMethod === ZIP_METHOD_DEFLATE) deflatedEntryCount += 1;
    else otherMethodEntryCount += 1;

    if (e.name === 'resources.arsc') {
      resourcesArscPresent = true;
      resourcesArscStored = e.compressionMethod === ZIP_METHOD_STORED;
    }
    if (e.name.startsWith('lib/') && e.name.endsWith('.so')) {
      nativeLibCount += 1;
      if (e.compressionMethod !== ZIP_METHOD_STORED) {
        nativeLibsAllStored = false;
      }
    }
    if (SAFE_DEX_ENTRY_NAME_RE.test(e.name)) {
      dexEntryNames.push(e.name);
    }
  }

  return {
    entryCount: entries.length,
    storedEntryCount,
    deflatedEntryCount,
    otherMethodEntryCount,
    resourcesArscPresent,
    resourcesArscStored,
    nativeLibCount,
    nativeLibsAllStored,
    dexEntryNames: dexEntryNames.sort(),
    methodsByName,
  };
}

export function inspectApkZipCompression(
  apkBytes: Uint8Array,
): { ok: true; summary: ApkZipCompressionSummary } | { ok: false; code: string; message: string } {
  const parsed = parseZipEntriesRaw(apkBytes);
  if (!parsed.ok) return parsed;
  return { ok: true, summary: summarizeApkZipCompression(parsed.entries) };
}

function encodeEntryPayload(
  entryName: string,
  rawBytes: Uint8Array,
  targetMethod: ZipCompressionMethod,
  deflateLevel: number,
): {
  compressionMethod: ZipCompressionMethod;
  crc32: number;
  compressedData: Buffer;
  uncompressedSize: number;
} {
  const buf = Buffer.isBuffer(rawBytes)
    ? rawBytes
    : Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const crc = crc32Unsigned(buf);
  const finalMethod: ZipCompressionMethod = mustBeStoredEntry(entryName)
    ? ZIP_METHOD_STORED
    : targetMethod;

  if (finalMethod === ZIP_METHOD_STORED) {
    return {
      compressionMethod: ZIP_METHOD_STORED,
      crc32: crc,
      compressedData: buf,
      uncompressedSize: buf.length,
    };
  }

  const deflated = deflateRawSync(buf, { level: deflateLevel });
  return {
    compressionMethod: ZIP_METHOD_DEFLATE,
    crc32: crc,
    compressedData: deflated,
    uncompressedSize: buf.length,
  };
}

function writeZipEntriesRaw(entries: ReadonlyArray<ParsedRawZipEntry>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const cleanFlags = (e.generalPurposeBitFlag & ~FLAG_DATA_DESCRIPTOR) | FLAG_UTF8;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0);
    localHeader.writeUInt16LE(e.versionNeeded || 20, 4);
    localHeader.writeUInt16LE(cleanFlags, 6);
    localHeader.writeUInt16LE(e.compressionMethod, 8);
    localHeader.writeUInt16LE(e.lastModTime, 10);
    localHeader.writeUInt16LE(e.lastModDate, 12);
    localHeader.writeUInt32LE(e.crc32 >>> 0, 14);
    localHeader.writeUInt32LE(e.compressedData.length, 18);
    localHeader.writeUInt32LE(e.uncompressedSize, 22);
    localHeader.writeUInt16LE(e.nameBytes.length, 26);
    localHeader.writeUInt16LE(e.localExtraBytes.length, 28);

    const localOffset = offset;
    localChunks.push(localHeader, Buffer.from(e.nameBytes), Buffer.from(e.localExtraBytes), Buffer.from(e.compressedData));
    offset += localHeader.length + e.nameBytes.length + e.localExtraBytes.length + e.compressedData.length;

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0);
    cdHeader.writeUInt16LE(e.versionMadeBy || 20, 4);
    cdHeader.writeUInt16LE(e.versionNeeded || 20, 6);
    cdHeader.writeUInt16LE(cleanFlags, 8);
    cdHeader.writeUInt16LE(e.compressionMethod, 10);
    cdHeader.writeUInt16LE(e.lastModTime, 12);
    cdHeader.writeUInt16LE(e.lastModDate, 14);
    cdHeader.writeUInt32LE(e.crc32 >>> 0, 16);
    cdHeader.writeUInt32LE(e.compressedData.length, 20);
    cdHeader.writeUInt32LE(e.uncompressedSize, 24);
    cdHeader.writeUInt16LE(e.nameBytes.length, 28);
    cdHeader.writeUInt16LE(e.cdExtraBytes.length, 30);
    cdHeader.writeUInt16LE(e.commentBytes.length, 32);
    cdHeader.writeUInt16LE(0, 34); // disk number start
    cdHeader.writeUInt16LE(e.internalFileAttributes, 36);
    cdHeader.writeUInt32LE(e.externalFileAttributes, 38);
    cdHeader.writeUInt32LE(localOffset, 42);

    cdChunks.push(cdHeader, Buffer.from(e.nameBytes), Buffer.from(e.cdExtraBytes), Buffer.from(e.commentBytes));
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const c of cdChunks) cdSize += c.length;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...cdChunks, eocd]);
}

/**
 * Updates an APK ZIP archive in-memory while preserving exact compression methods,
 * metadata, and raw compressed bytes of all untouched entries.
 *
 * Also enforces `STORED` (method 0) if an existing `resources.arsc` or `lib/**\/*.so`
 * entry was mistakenly stored as compressed in the source archive.
 */
export function updateApkArchive(
  sourceApkBytes: Uint8Array,
  replacements: ReadonlyArray<ApkZipReplacementEntry>,
  options: UpdateApkArchiveOptions = {},
): UpdateApkArchiveResult {
  const parsed = parseZipEntriesRaw(sourceApkBytes);
  if (!parsed.ok) return parsed;

  const deflateLevel = Math.max(1, Math.min(options.deflateLevel ?? 6, 9));
  const defaultNewMethod: ZipCompressionMethod = options.defaultNewEntryMethod ?? ZIP_METHOD_DEFLATE;
  const replacementMap = new Map<string, ApkZipReplacementEntry>();

  for (const r of replacements) {
    if (!isSafeZipEntryName(r.entryName)) {
      return {
        ok: false,
        code: 'UNSAFE_ZIP_ENTRY_NAME',
        message: `Refusing to inject unsafe ZIP entry name: ${r.entryName.slice(0, 80)}`,
      };
    }
    replacementMap.set(r.entryName, r);
  }

  // Inherit default DEX compression method from existing classes.dex when adding multidex entries.
  const existingPrimaryDex = parsed.entries.find((e) => e.name === 'classes.dex');
  const existingDexMethod: ZipCompressionMethod =
    existingPrimaryDex?.compressionMethod === ZIP_METHOD_STORED
      ? ZIP_METHOD_STORED
      : existingPrimaryDex?.compressionMethod === ZIP_METHOD_DEFLATE
        ? ZIP_METHOD_DEFLATE
        : defaultNewMethod;

  const outputEntries: ParsedRawZipEntry[] = [];
  const replacedEntries: string[] = [];
  const strippedSignatureEntries: string[] = [];
  const consumedReplacements = new Set<string>();

  for (const entry of parsed.entries) {
    if (options.stripStaleSignatures && STALE_SIGNATURE_ENTRY_RE.test(entry.name)) {
      strippedSignatureEntries.push(entry.name);
      continue;
    }

    const rep = replacementMap.get(entry.name);
    if (rep) {
      consumedReplacements.add(entry.name);
      replacedEntries.push(entry.name);
      const preservedMethod: ZipCompressionMethod = mustBeStoredEntry(entry.name)
        ? ZIP_METHOD_STORED
        : rep.compressionMethod ??
          (entry.compressionMethod === ZIP_METHOD_STORED ? ZIP_METHOD_STORED : ZIP_METHOD_DEFLATE);
      const encoded = encodeEntryPayload(entry.name, rep.data, preservedMethod, deflateLevel);
      outputEntries.push({
        ...entry,
        compressionMethod: encoded.compressionMethod,
        crc32: encoded.crc32,
        compressedSize: encoded.compressedData.length,
        uncompressedSize: encoded.uncompressedSize,
        compressedData: encoded.compressedData,
        localExtraBytes: Buffer.alloc(0),
      });
      continue;
    }

    // Safety guard: ensure untouched resources.arsc / lib/**/*.so remain STORED (method 0).
    if (mustBeStoredEntry(entry.name) && entry.compressionMethod !== ZIP_METHOD_STORED) {
      const inflated = extractRawZipEntryData(entry);
      if (!inflated.ok) return inflated;
      const crc = crc32Unsigned(inflated.data);
      outputEntries.push({
        ...entry,
        compressionMethod: ZIP_METHOD_STORED,
        crc32: crc,
        compressedSize: inflated.data.length,
        uncompressedSize: inflated.data.length,
        compressedData: inflated.data,
        localExtraBytes: Buffer.alloc(0),
      });
      continue;
    }

    // Copy unchanged entry raw bytes verbatim (zero recompression!).
    outputEntries.push(entry);
  }

  const addedEntries: string[] = [];
  for (const [entryName, rep] of replacementMap.entries()) {
    if (consumedReplacements.has(entryName)) continue;
    const method: ZipCompressionMethod = mustBeStoredEntry(entryName)
      ? ZIP_METHOD_STORED
      : rep.compressionMethod ??
        (SAFE_DEX_ENTRY_NAME_RE.test(entryName) ? existingDexMethod : defaultNewMethod);
    const encoded = encodeEntryPayload(entryName, rep.data, method, deflateLevel);
    const nameBytes = Buffer.from(entryName, 'utf8');
    outputEntries.push({
      name: entryName,
      nameBytes,
      versionMadeBy: 20,
      versionNeeded: 20,
      generalPurposeBitFlag: FLAG_UTF8,
      compressionMethod: encoded.compressionMethod,
      lastModTime: 0,
      lastModDate: 0x0021, // 1980-01-01 deterministic DOS timestamp
      crc32: encoded.crc32,
      compressedSize: encoded.compressedData.length,
      uncompressedSize: encoded.uncompressedSize,
      internalFileAttributes: 0,
      externalFileAttributes: 0,
      localExtraBytes: Buffer.alloc(0),
      cdExtraBytes: Buffer.alloc(0),
      commentBytes: Buffer.alloc(0),
      compressedData: encoded.compressedData,
    });
    addedEntries.push(entryName);
  }

  const bytes = writeZipEntriesRaw(outputEntries);
  return {
    ok: true,
    bytes,
    replacedEntries,
    addedEntries,
    strippedSignatureEntries,
    summary: summarizeApkZipCompression(outputEntries),
  };
}
