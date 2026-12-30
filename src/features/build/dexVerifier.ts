/**
 * Real binary DEX verifier and header checksum repair utility.
 * Validates magic (035–041), file size, header size (112), endian tag,
 * Adler-32 checksum, WebCrypto SHA-1 signature, section bounds, and multi-DEX continuity.
 */

export const DEX_HEADER_MIN_BYTES = 112;
export const DEX_ENDIAN_CONSTANT = 0x12345678;

const SUPPORTED_DEX_VERSIONS = new Set(['035', '037', '038', '039', '040', '041']);

export interface DexValidationIssue {
  code:
    | 'DEX_TOO_SMALL'
    | 'DEX_INVALID_MAGIC'
    | 'DEX_UNSUPPORTED_VERSION'
    | 'DEX_FILE_SIZE_MISMATCH'
    | 'DEX_INVALID_HEADER_SIZE'
    | 'DEX_INVALID_ENDIAN_TAG'
    | 'DEX_ADLER32_MISMATCH'
    | 'DEX_SHA1_MISMATCH'
    | 'DEX_SECTION_OUT_OF_BOUNDS'
    | 'DEX_NUMBERING_GAP'
    | 'DEX_DUPLICATE_NAME';
  message: string;
}

export interface DexHeaderSummary {
  entryName: string;
  version: string;
  fileSize: number;
  headerSize: number;
  endianTag: number;
  adler32Stored: number;
  adler32Computed: number;
  sha1StoredHex: string;
  sha1ComputedHex: string;
  classDefsSize: number;
  classDefsOff: number;
  dataSize: number;
  dataOff: number;
}

export interface DexVerificationResult {
  ok: boolean;
  entryName: string;
  header: DexHeaderSummary | null;
  issues: DexValidationIssue[];
}

export interface DexSetVerificationReport {
  ok: boolean;
  totalDexFiles: number;
  totalClasses: number;
  results: DexVerificationResult[];
  setIssues: DexValidationIssue[];
}

function computeAdler32(bytes: Uint8Array, startOffset: number): number {
  const MOD = 65521;
  let a = 1;
  let b = 0;
  for (let i = startOffset; i < bytes.byteLength; i += 1) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

async function computeSha1Hex(bytes: Uint8Array, startOffset: number): Promise<string> {
  const slice = bytes.slice(startOffset);
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-1', slice);
  const hashBytes = new Uint8Array(hashBuffer);
  return Array.from(hashBytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function repairDexHeaderChecksums(dexBytes: Uint8Array): Promise<Uint8Array> {
  if (dexBytes.byteLength < DEX_HEADER_MIN_BYTES) {
    throw new Error('DEX buffer is smaller than the minimum 112-byte header.');
  }
  const copy = new Uint8Array(dexBytes);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);

  // SHA-1 signature covers bytes [32..end)
  const sha1Slice = copy.slice(32);
  const sha1Digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', sha1Slice));
  copy.set(sha1Digest, 12);

  // Adler-32 checksum covers bytes [12..end)
  const adler = computeAdler32(copy, 12);
  view.setUint32(8, adler, true);
  return copy;
}

export async function verifyDexBinary(
  dexBytes: Uint8Array,
  entryName = 'classes.dex',
): Promise<DexVerificationResult> {
  const issues: DexValidationIssue[] = [];

  if (dexBytes.byteLength < DEX_HEADER_MIN_BYTES) {
    return {
      ok: false,
      entryName,
      header: null,
      issues: [
        {
          code: 'DEX_TOO_SMALL',
          message: `${entryName} is ${dexBytes.byteLength} bytes; minimum DEX header is ${DEX_HEADER_MIN_BYTES} bytes.`,
        },
      ],
    };
  }

  const magicPrefixOk =
    dexBytes[0] === 0x64 &&
    dexBytes[1] === 0x65 &&
    dexBytes[2] === 0x78 &&
    dexBytes[3] === 0x0a &&
    dexBytes[7] === 0x00;

  if (!magicPrefixOk) {
    return {
      ok: false,
      entryName,
      header: null,
      issues: [{ code: 'DEX_INVALID_MAGIC', message: `${entryName} has an invalid DEX magic header.` }],
    };
  }

  const version = String.fromCharCode(dexBytes[4], dexBytes[5], dexBytes[6]);
  if (!SUPPORTED_DEX_VERSIONS.has(version)) {
    issues.push({
      code: 'DEX_UNSUPPORTED_VERSION',
      message: `${entryName} declares unsupported DEX version "${version}".`,
    });
  }

  const view = new DataView(dexBytes.buffer, dexBytes.byteOffset, dexBytes.byteLength);
  const adler32Stored = view.getUint32(8, true);
  const adler32Computed = computeAdler32(dexBytes, 12);
  const sha1StoredHex = bytesToHex(dexBytes.subarray(12, 32));
  const sha1ComputedHex = await computeSha1Hex(dexBytes, 32);

  const fileSize = view.getUint32(32, true);
  const headerSize = view.getUint32(36, true);
  const endianTag = view.getUint32(40, true);
  const classDefsSize = view.getUint32(96, true);
  const classDefsOff = view.getUint32(100, true);
  const dataSize = view.getUint32(104, true);
  const dataOff = view.getUint32(108, true);

  if (fileSize !== dexBytes.byteLength) {
    issues.push({
      code: 'DEX_FILE_SIZE_MISMATCH',
      message: `${entryName} header file_size (${fileSize}) does not match actual byte length (${dexBytes.byteLength}).`,
    });
  }
  if (headerSize !== DEX_HEADER_MIN_BYTES) {
    issues.push({
      code: 'DEX_INVALID_HEADER_SIZE',
      message: `${entryName} header_size (${headerSize}) must equal ${DEX_HEADER_MIN_BYTES}.`,
    });
  }
  if (endianTag !== DEX_ENDIAN_CONSTANT) {
    issues.push({
      code: 'DEX_INVALID_ENDIAN_TAG',
      message: `${entryName} endian_tag (0x${endianTag.toString(16)}) does not match 0x${DEX_ENDIAN_CONSTANT.toString(16)}.`,
    });
  }
  if (adler32Stored !== adler32Computed) {
    issues.push({
      code: 'DEX_ADLER32_MISMATCH',
      message: `${entryName} Adler-32 checksum mismatch (stored=0x${adler32Stored.toString(16)}, computed=0x${adler32Computed.toString(16)}).`,
    });
  }
  if (sha1StoredHex !== sha1ComputedHex) {
    issues.push({
      code: 'DEX_SHA1_MISMATCH',
      message: `${entryName} SHA-1 signature mismatch.`,
    });
  }

  if (classDefsSize > 0) {
    const classDefsEnd = classDefsOff + classDefsSize * 32;
    if (classDefsOff < DEX_HEADER_MIN_BYTES || classDefsEnd > dexBytes.byteLength) {
      issues.push({
        code: 'DEX_SECTION_OUT_OF_BOUNDS',
        message: `${entryName} class_defs section exceeds file bounds.`,
      });
    }
  }
  if (dataSize > 0) {
    const dataEnd = dataOff + dataSize;
    if (dataOff < DEX_HEADER_MIN_BYTES || dataEnd > dexBytes.byteLength) {
      issues.push({
        code: 'DEX_SECTION_OUT_OF_BOUNDS',
        message: `${entryName} data section exceeds file bounds.`,
      });
    }
  }

  return {
    ok: issues.length === 0,
    entryName,
    header: {
      entryName,
      version,
      fileSize,
      headerSize,
      endianTag,
      adler32Stored,
      adler32Computed,
      sha1StoredHex,
      sha1ComputedHex,
      classDefsSize,
      classDefsOff,
      dataSize,
      dataOff,
    },
    issues,
  };
}

function parseDexIndex(entryName: string): number | null {
  const match = /^classes(\d*)\.dex$/.exec(entryName);
  if (!match) return null;
  return match[1] === '' ? 1 : Number.parseInt(match[1], 10);
}

export async function verifyDexSet(
  dexFiles: ReadonlyArray<{ entryName: string; bytes: Uint8Array }>,
): Promise<DexSetVerificationReport> {
  const results: DexVerificationResult[] = [];
  const setIssues: DexValidationIssue[] = [];
  const seenNames = new Set<string>();
  const indices: number[] = [];
  let totalClasses = 0;

  for (const item of dexFiles) {
    if (seenNames.has(item.entryName)) {
      setIssues.push({
        code: 'DEX_DUPLICATE_NAME',
        message: `Duplicate DEX entry name detected: ${item.entryName}.`,
      });
    }
    seenNames.add(item.entryName);
    const idx = parseDexIndex(item.entryName);
    if (idx !== null) indices.push(idx);

    const res = await verifyDexBinary(item.bytes, item.entryName);
    results.push(res);
    if (res.header) totalClasses += res.header.classDefsSize;
  }

  const uniqueSortedIndices = Array.from(new Set(indices)).sort((a, b) => a - b);
  for (let i = 0; i < uniqueSortedIndices.length; i += 1) {
    const expected = i + 1;
    if (uniqueSortedIndices[i] !== expected) {
      setIssues.push({
        code: 'DEX_NUMBERING_GAP',
        message: `Multi-DEX numbering gap detected (expected index ${expected}, found ${uniqueSortedIndices[i]}).`,
      });
      break;
    }
  }

  return {
    ok: setIssues.length === 0 && results.every((r) => r.ok),
    totalDexFiles: dexFiles.length,
    totalClasses,
    results,
    setIssues,
  };
}
