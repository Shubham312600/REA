export const DEX_HEADER_MIN_BYTES = 112;
export const DEX_ENDIAN_CONSTANT = 0x12345678;

const SUPPORTED_DEX_VERSIONS = new Set(['035', '037', '038', '039', '040', '041']);
const DEX_NAME_RE = /^classes(\d*)\.dex$/;

export interface DexVerificationIssue {
  code: string;
  message: string;
  entryName: string;
}

export interface DexHeaderInfo {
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

export interface DexBinaryVerificationResult {
  ok: boolean;
  entryName: string;
  header: DexHeaderInfo | null;
  issues: DexVerificationIssue[];
}

export interface DexSetVerificationResult {
  ok: boolean;
  totalDexFiles: number;
  totalClasses: number;
  results: DexBinaryVerificationResult[];
  setIssues: DexVerificationIssue[];
}

function computeAdler32(bytes: Uint8Array, offset = 0): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = offset; i < bytes.byteLength; i += 1) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

async function computeSha1Hex(bytes: Uint8Array, offset = 0): Promise<string> {
  const slice = bytes.subarray(offset);
  const copy = new Uint8Array(slice.byteLength);
  copy.set(slice);
  const digest = await globalThis.crypto.subtle.digest('SHA-1', copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function repairDexHeaderChecksums(dexBytes: Uint8Array): Promise<Uint8Array> {
  const out = new Uint8Array(dexBytes);
  if (out.byteLength < DEX_HEADER_MIN_BYTES) {
    return out;
  }
  const sha1Slice = new Uint8Array(out.subarray(32));
  const sha1Digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', sha1Slice));
  out.set(sha1Digest, 12);

  const adler = computeAdler32(out, 12);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(8, adler, true);
  return out;
}

export async function verifyDexBinary(
  dexBytes: Uint8Array,
  entryName = 'classes.dex',
): Promise<DexBinaryVerificationResult> {
  const issues: DexVerificationIssue[] = [];
  if (dexBytes.byteLength < DEX_HEADER_MIN_BYTES) {
    return {
      ok: false,
      entryName,
      header: null,
      issues: [
        {
          code: 'DEX_TOO_SMALL',
          message: `${entryName} is ${dexBytes.byteLength} bytes; minimum DEX header is ${DEX_HEADER_MIN_BYTES} bytes.`,
          entryName,
        },
      ],
    };
  }

  const magicValid =
    dexBytes[0] === 0x64 &&
    dexBytes[1] === 0x65 &&
    dexBytes[2] === 0x78 &&
    dexBytes[3] === 0x0a &&
    dexBytes[7] === 0x00;
  const version = String.fromCharCode(dexBytes[4], dexBytes[5], dexBytes[6]);
  if (!magicValid || !SUPPORTED_DEX_VERSIONS.has(version)) {
    issues.push({
      code: 'DEX_INVALID_MAGIC',
      message: `${entryName} has invalid DEX magic or unsupported version "${version}".`,
      entryName,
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
      message: `${entryName} header file_size (${fileSize}) does not match actual bytes (${dexBytes.byteLength}).`,
      entryName,
    });
  }
  if (headerSize < DEX_HEADER_MIN_BYTES || headerSize > dexBytes.byteLength) {
    issues.push({
      code: 'DEX_INVALID_HEADER_SIZE',
      message: `${entryName} header_size (${headerSize}) is invalid.`,
      entryName,
    });
  }
  if (endianTag !== DEX_ENDIAN_CONSTANT) {
    issues.push({
      code: 'DEX_INVALID_ENDIAN_TAG',
      message: `${entryName} endian_tag (0x${endianTag.toString(16)}) does not equal 0x${DEX_ENDIAN_CONSTANT.toString(16)}.`,
      entryName,
    });
  }
  if (adler32Stored !== adler32Computed) {
    issues.push({
      code: 'DEX_ADLER32_MISMATCH',
      message: `${entryName} Adler-32 checksum mismatch.`,
      entryName,
    });
  }
  if (sha1StoredHex !== sha1ComputedHex) {
    issues.push({
      code: 'DEX_SHA1_MISMATCH',
      message: `${entryName} SHA-1 signature mismatch.`,
      entryName,
    });
  }

  const classDefsEnd = classDefsOff + classDefsSize * 32;
  if (classDefsSize > 0 && (classDefsOff < DEX_HEADER_MIN_BYTES || classDefsEnd > dexBytes.byteLength)) {
    issues.push({
      code: 'DEX_SECTION_OUT_OF_BOUNDS',
      message: `${entryName} class_defs section exceeds file bounds.`,
      entryName,
    });
  }
  const dataEnd = dataOff + dataSize;
  if (dataSize > 0 && (dataOff < DEX_HEADER_MIN_BYTES || dataEnd > dexBytes.byteLength)) {
    issues.push({
      code: 'DEX_SECTION_OUT_OF_BOUNDS',
      message: `${entryName} data section exceeds file bounds.`,
      entryName,
    });
  }

  return {
    ok: issues.length === 0,
    entryName,
    header: {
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

export async function verifyDexSet(
  dexFiles: Array<{ entryName: string; bytes: Uint8Array }>,
): Promise<DexSetVerificationResult> {
  const results: DexBinaryVerificationResult[] = [];
  const setIssues: DexVerificationIssue[] = [];
  const seen = new Set<string>();
  const indices: number[] = [];
  let totalClasses = 0;

  for (const file of dexFiles) {
    if (seen.has(file.entryName)) {
      setIssues.push({
        code: 'DEX_DUPLICATE_NAME',
        message: `Duplicate DEX entry "${file.entryName}".`,
        entryName: file.entryName,
      });
    }
    seen.add(file.entryName);
    const match = DEX_NAME_RE.exec(file.entryName);
    if (match) {
      indices.push(match[1] ? Number.parseInt(match[1], 10) : 1);
    }
    const res = await verifyDexBinary(file.bytes, file.entryName);
    results.push(res);
    if (res.header) totalClasses += res.header.classDefsSize;
  }

  const uniqueSorted = [...new Set(indices)].sort((a, b) => a - b);
  for (let i = 0; i < uniqueSorted.length; i += 1) {
    if (uniqueSorted[i] !== i + 1) {
      setIssues.push({
        code: 'DEX_NUMBERING_GAP',
        message: `Multi-DEX numbering gap detected (expected classes${i === 0 ? '' : i + 1}.dex, saw classes${uniqueSorted[i]}.dex).`,
        entryName: `classes${uniqueSorted[i]}.dex`,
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
