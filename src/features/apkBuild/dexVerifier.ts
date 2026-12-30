/**
 * Pure binary DEX header/checksum/section-bounds verifier and multi-DEX set validator.
 * Uses pure JS SHA-1 (no Node-only `crypto` import) so it runs identically in browsers and Node.
 */

export const DEX_HEADER_MIN_BYTES = 112;
export const DEX_ENDIAN_CONSTANT = 0x12345678;

const SUPPORTED_DEX_VERSIONS = new Set(['035', '037', '038', '039', '040', '041']);

export interface DexVerificationIssue {
  code:
    | 'DEX_TOO_SMALL'
    | 'DEX_INVALID_MAGIC'
    | 'DEX_UNSUPPORTED_VERSION'
    | 'DEX_HEADER_SIZE_MISMATCH'
    | 'DEX_FILE_SIZE_MISMATCH'
    | 'DEX_INVALID_ENDIAN_TAG'
    | 'DEX_ADLER32_MISMATCH'
    | 'DEX_SHA1_MISMATCH'
    | 'DEX_SECTION_OUT_OF_BOUNDS';
  message: string;
}

export interface DexHeaderSummary {
  version: string;
  fileSize: number;
  headerSize: number;
  endianTag: number;
  classDefsSize: number;
  classDefsOff: number;
  dataSize: number;
  dataOff: number;
  adler32Stored: number;
  adler32Computed: number;
  sha1StoredHex: string;
  sha1ComputedHex: string;
}

export interface DexVerificationReport {
  ok: boolean;
  entryName: string;
  header: DexHeaderSummary | null;
  issues: DexVerificationIssue[];
}

export interface DexSetIssue {
  code: 'DEX_DUPLICATE_NAME' | 'DEX_NUMBERING_GAP' | 'DEX_INVALID_ENTRY_NAME' | 'DEX_EMPTY_SET';
  message: string;
}

export interface DexSetVerificationReport {
  ok: boolean;
  totalDexFiles: number;
  totalClasses: number;
  fileReports: DexVerificationReport[];
  setIssues: DexSetIssue[];
}

export function computeAdler32(bytes: Uint8Array, start = 0, end = bytes.byteLength): number {
  const MOD = 65521;
  let a = 1;
  let b = 0;
  for (let i = start; i < end; i += 1) {
    a = (a + bytes[i]!) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function sha1BytesSync(data: Uint8Array): Uint8Array {
  const len = data.length;
  const bitLen = len * 8;
  const padLen = ((len + 8) % 64 === 0 ? 0 : 64 - ((len + 8) % 64)) + 1;
  const totalLen = len + 1 + ((64 - ((len + 9) % 64)) % 64) + 8;
  void padLen;
  const buf = new Uint8Array(totalLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(totalLen - 8, hi, false);
  view.setUint32(totalLen - 4, lo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  const rotl = (n: number, s: number) => ((n << s) | (n >>> (32 - s))) >>> 0;

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 80; i += 1) w[i] = rotl(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1);

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]!) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0, false);
  ov.setUint32(4, h1, false);
  ov.setUint32(8, h2, false);
  ov.setUint32(12, h3, false);
  ov.setUint32(16, h4, false);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export async function repairDexHeaderChecksums(dexBytes: Uint8Array): Promise<Uint8Array> {
  if (dexBytes.byteLength < DEX_HEADER_MIN_BYTES) {
    return new Uint8Array(dexBytes);
  }
  const out = new Uint8Array(dexBytes);
  const sha1 = sha1BytesSync(out.subarray(32));
  out.set(sha1, 12);
  const adler = computeAdler32(out, 12, out.byteLength);
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(8, adler, true);
  return out;
}

export async function verifyDexBinary(
  dexBytes: Uint8Array,
  entryName = 'classes.dex',
): Promise<DexVerificationReport> {
  if (dexBytes.byteLength < DEX_HEADER_MIN_BYTES) {
    return {
      ok: false,
      entryName,
      header: null,
      issues: [
        {
          code: 'DEX_TOO_SMALL',
          message: `${entryName} is ${dexBytes.byteLength} bytes (minimum DEX header is ${DEX_HEADER_MIN_BYTES}).`,
        },
      ],
    };
  }

  const issues: DexVerificationIssue[] = [];
  const view = new DataView(dexBytes.buffer, dexBytes.byteOffset, dexBytes.byteLength);
  const isDexMagic =
    dexBytes[0] === 0x64 &&
    dexBytes[1] === 0x65 &&
    dexBytes[2] === 0x78 &&
    dexBytes[3] === 0x0a &&
    dexBytes[7] === 0x00;
  if (!isDexMagic) {
    issues.push({ code: 'DEX_INVALID_MAGIC', message: `${entryName} has invalid DEX magic bytes.` });
  }

  const version = String.fromCharCode(dexBytes[4]!, dexBytes[5]!, dexBytes[6]!);
  if (isDexMagic && !SUPPORTED_DEX_VERSIONS.has(version)) {
    issues.push({
      code: 'DEX_UNSUPPORTED_VERSION',
      message: `${entryName} uses unsupported DEX version "${version}".`,
    });
  }

  const adler32Stored = view.getUint32(8, true);
  const adler32Computed = computeAdler32(dexBytes, 12, dexBytes.byteLength);
  if (adler32Stored !== adler32Computed) {
    issues.push({
      code: 'DEX_ADLER32_MISMATCH',
      message: `${entryName} Adler-32 checksum mismatch (stored=${adler32Stored.toString(16)}, computed=${adler32Computed.toString(16)}).`,
    });
  }

  const sha1StoredHex = bytesToHex(dexBytes.subarray(12, 32));
  const sha1ComputedHex = bytesToHex(sha1BytesSync(dexBytes.subarray(32)));
  if (sha1StoredHex !== sha1ComputedHex) {
    issues.push({
      code: 'DEX_SHA1_MISMATCH',
      message: `${entryName} SHA-1 signature mismatch.`,
    });
  }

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
      message: `${entryName} header file_size (${fileSize}) does not match buffer length (${dexBytes.byteLength}).`,
    });
  }
  if (headerSize < DEX_HEADER_MIN_BYTES) {
    issues.push({
      code: 'DEX_HEADER_SIZE_MISMATCH',
      message: `${entryName} header_size (${headerSize}) is smaller than ${DEX_HEADER_MIN_BYTES}.`,
    });
  }
  if (endianTag !== DEX_ENDIAN_CONSTANT) {
    issues.push({
      code: 'DEX_INVALID_ENDIAN_TAG',
      message: `${entryName} endian_tag (0x${endianTag.toString(16)}) does not match 0x${DEX_ENDIAN_CONSTANT.toString(16)}.`,
    });
  }
  if (classDefsSize > 0 && (classDefsOff < DEX_HEADER_MIN_BYTES || classDefsOff + classDefsSize * 32 > dexBytes.byteLength)) {
    issues.push({
      code: 'DEX_SECTION_OUT_OF_BOUNDS',
      message: `${entryName} class_defs section exceeds file bounds.`,
    });
  }
  if (dataSize > 0 && (dataOff < DEX_HEADER_MIN_BYTES || dataOff + dataSize > dexBytes.byteLength)) {
    issues.push({
      code: 'DEX_SECTION_OUT_OF_BOUNDS',
      message: `${entryName} data section exceeds file bounds.`,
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
      classDefsSize,
      classDefsOff,
      dataSize,
      dataOff,
      adler32Stored,
      adler32Computed,
      sha1StoredHex,
      sha1ComputedHex,
    },
    issues,
  };
}

export async function verifyDexSet(
  dexFiles: readonly { entryName: string; bytes: Uint8Array }[],
): Promise<DexSetVerificationReport> {
  const setIssues: DexSetIssue[] = [];
  if (dexFiles.length === 0) {
    setIssues.push({ code: 'DEX_EMPTY_SET', message: 'APK contains zero DEX files.' });
  }

  const seen = new Set<string>();
  const indices: number[] = [];
  const fileReports: DexVerificationReport[] = [];
  let totalClasses = 0;

  for (const item of dexFiles) {
    if (seen.has(item.entryName)) {
      setIssues.push({
        code: 'DEX_DUPLICATE_NAME',
        message: `Duplicate DEX entry name "${item.entryName}".`,
      });
    }
    seen.add(item.entryName);
    const match = /^classes(\d*)\.dex$/.exec(item.entryName);
    if (!match) {
      setIssues.push({
        code: 'DEX_INVALID_ENTRY_NAME',
        message: `Unexpected DEX entry name "${item.entryName}".`,
      });
    } else {
      indices.push(match[1] ? Number.parseInt(match[1], 10) : 1);
    }

    const report = await verifyDexBinary(item.bytes, item.entryName);
    fileReports.push(report);
    totalClasses += report.header?.classDefsSize ?? 0;
  }

  const uniqueSorted = [...new Set(indices)].sort((a, b) => a - b);
  for (let i = 0; i < uniqueSorted.length; i += 1) {
    if (uniqueSorted[i] !== i + 1) {
      setIssues.push({
        code: 'DEX_NUMBERING_GAP',
        message: `Multi-DEX numbering gap detected (expected classes${i + 1 === 1 ? '' : i + 1}.dex).`,
      });
      break;
    }
  }

  return {
    ok: setIssues.length === 0 && fileReports.every((r) => r.ok),
    totalDexFiles: dexFiles.length,
    totalClasses,
    fileReports,
    setIssues,
  };
}
