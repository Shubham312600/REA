/**
 * Binary Android XML (AXML) and resources.arsc structural validator.
 * Reuses `isBinaryXml` and `decodeStringPool` from `src/engines/binaryXmlDecoder.ts`.
 */

import { decodeStringPool, isBinaryXml } from '../../engines/binaryXmlDecoder';

export interface BinaryChunkIssue {
  code:
    | 'BINARY_TOO_SMALL'
    | 'INVALID_CHUNK_TYPE'
    | 'CHUNK_OUT_OF_BOUNDS'
    | 'UNBALANCED_XML_ELEMENTS'
    | 'UNBALANCED_NAMESPACES'
    | 'EMPTY_ARSC_PACKAGES'
    | 'STRING_POOL_ERROR';
  message: string;
}

export interface BinaryXmlValidationReport {
  ok: boolean;
  entryName: string;
  stringCount: number;
  resourceMapCount: number;
  elementCount: number;
  maxDepth: number;
  issues: BinaryChunkIssue[];
}

export interface ArscPackageSummary {
  id: number;
  name: string;
}

export interface ArscValidationReport {
  ok: boolean;
  entryName: string;
  declaredPackageCount: number;
  globalStringCount: number;
  packages: ArscPackageSummary[];
  issues: BinaryChunkIssue[];
}

function readUtf16LeName(bytes: Uint8Array, start: number, maxBytes: number): string {
  const end = Math.min(bytes.byteLength, start + maxBytes);
  let out = '';
  for (let i = start; i + 1 < end; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

export function validateCompiledBinaryXml(
  bytes: Uint8Array,
  entryName = 'AndroidManifest.xml',
): BinaryXmlValidationReport {
  const issues: BinaryChunkIssue[] = [];
  if (bytes.byteLength < 8) {
    return {
      ok: false,
      entryName,
      stringCount: 0,
      resourceMapCount: 0,
      elementCount: 0,
      maxDepth: 0,
      issues: [{ code: 'BINARY_TOO_SMALL', message: `${entryName} is smaller than 8 bytes.` }],
    };
  }
  if (!isBinaryXml(bytes)) {
    return {
      ok: false,
      entryName,
      stringCount: 0,
      resourceMapCount: 0,
      elementCount: 0,
      maxDepth: 0,
      issues: [{ code: 'INVALID_CHUNK_TYPE', message: `${entryName} does not start with RES_XML_TYPE (0x0003).` }],
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootHeaderSize = view.getUint16(2, true);
  const rootSize = view.getUint32(4, true);
  if (rootSize > bytes.byteLength || rootHeaderSize < 8) {
    issues.push({
      code: 'CHUNK_OUT_OF_BOUNDS',
      message: `${entryName} root chunk size (${rootSize}) exceeds buffer length (${bytes.byteLength}).`,
    });
  }

  const limit = Math.min(bytes.byteLength, rootSize);
  let offset = Math.max(8, rootHeaderSize);
  let stringCount = 0;
  let resourceMapCount = 0;
  let elementCount = 0;
  let depth = 0;
  let maxDepth = 0;
  let nsDepth = 0;

  while (offset + 8 <= limit) {
    const chunkType = view.getUint16(offset, true);
    const headerSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkSize < 8 || offset + chunkSize > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} contains invalid or out-of-bounds chunk at offset ${offset} (size=${chunkSize}).`,
      });
      break;
    }

    if (chunkType === 0x0001) {
      const pool = decodeStringPool(bytes, offset);
      stringCount = pool.strings.length;
    } else if (chunkType === 0x0180) {
      resourceMapCount = Math.max(0, Math.floor((chunkSize - headerSize) / 4));
    } else if (chunkType === 0x0100) {
      nsDepth += 1;
    } else if (chunkType === 0x0101) {
      nsDepth -= 1;
    } else if (chunkType === 0x0102) {
      elementCount += 1;
      depth += 1;
      if (depth > maxDepth) maxDepth = depth;
    } else if (chunkType === 0x0103) {
      depth -= 1;
    }

    offset += chunkSize;
  }

  if (depth !== 0) {
    issues.push({
      code: 'UNBALANCED_XML_ELEMENTS',
      message: `${entryName} has unbalanced XML element chunks (final depth=${depth}).`,
    });
  }
  if (nsDepth !== 0) {
    issues.push({
      code: 'UNBALANCED_NAMESPACES',
      message: `${entryName} has unbalanced namespace chunks (final depth=${nsDepth}).`,
    });
  }

  return {
    ok: issues.length === 0,
    entryName,
    stringCount,
    resourceMapCount,
    elementCount,
    maxDepth,
    issues,
  };
}

export function validateCompiledArscTable(
  bytes: Uint8Array,
  entryName = 'resources.arsc',
): ArscValidationReport {
  const issues: BinaryChunkIssue[] = [];
  if (bytes.byteLength < 12) {
    return {
      ok: false,
      entryName,
      declaredPackageCount: 0,
      globalStringCount: 0,
      packages: [],
      issues: [{ code: 'BINARY_TOO_SMALL', message: `${entryName} is smaller than 12 bytes.` }],
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootType = view.getUint16(0, true);
  const rootHeaderSize = view.getUint16(2, true);
  const rootSize = view.getUint32(4, true);
  const declaredPackageCount = view.getUint32(8, true);

  if (rootType !== 0x0002) {
    return {
      ok: false,
      entryName,
      declaredPackageCount,
      globalStringCount: 0,
      packages: [],
      issues: [
        {
          code: 'INVALID_CHUNK_TYPE',
          message: `${entryName} root chunk type (0x${rootType.toString(16)}) is not RES_TABLE_TYPE (0x0002).`,
        },
      ],
    };
  }

  if (rootSize > bytes.byteLength || rootHeaderSize < 12) {
    issues.push({
      code: 'CHUNK_OUT_OF_BOUNDS',
      message: `${entryName} root size (${rootSize}) exceeds buffer length (${bytes.byteLength}).`,
    });
  }

  const limit = Math.min(bytes.byteLength, rootSize);
  let offset = Math.max(12, rootHeaderSize);
  let globalStringCount = 0;
  const packages: ArscPackageSummary[] = [];

  while (offset + 8 <= limit) {
    const chunkType = view.getUint16(offset, true);
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkSize < 8 || offset + chunkSize > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} contains invalid or zero-length chunk at offset ${offset} (size=${chunkSize}).`,
      });
      break;
    }

    if (chunkType === 0x0001) {
      const pool = decodeStringPool(bytes, offset);
      globalStringCount = pool.strings.length;
    } else if (chunkType === 0x0200 && chunkSize >= 268) {
      const pkgId = view.getUint32(offset + 8, true);
      const pkgName = readUtf16LeName(bytes, offset + 12, 256);
      packages.push({ id: pkgId, name: pkgName });
    }

    offset += chunkSize;
  }

  if (declaredPackageCount > 0 && packages.length === 0) {
    issues.push({
      code: 'EMPTY_ARSC_PACKAGES',
      message: `${entryName} declares ${declaredPackageCount} package(s) but none parsed cleanly.`,
    });
  }

  return {
    ok: issues.length === 0,
    entryName,
    declaredPackageCount,
    globalStringCount,
    packages,
    issues,
  };
}
