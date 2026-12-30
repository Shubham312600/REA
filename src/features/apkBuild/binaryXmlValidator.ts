/**
 * Structural validator for compiled Android binary XML (AXML) and resources.arsc tables.
 * Guards against zero-length chunk infinite loops and truncated/out-of-bounds headers.
 */

export interface BinaryResourceIssue {
  code:
    | 'BINARY_TOO_SMALL'
    | 'INVALID_CHUNK_TYPE'
    | 'CHUNK_OUT_OF_BOUNDS'
    | 'UNBALANCED_XML_ELEMENTS'
    | 'EMPTY_PACKAGE_TABLE';
  message: string;
}

export interface BinaryXmlValidationReport {
  ok: boolean;
  entryName: string;
  stringCount: number;
  resourceMapCount: number;
  elementCount: number;
  maxDepth: number;
  issues: BinaryResourceIssue[];
}

export interface ArscPackageSummary {
  id: number;
  name: string;
}

export interface ArscValidationReport {
  ok: boolean;
  entryName: string;
  declaredPackageCount: number;
  packages: ArscPackageSummary[];
  globalStringCount: number;
  issues: BinaryResourceIssue[];
}

const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_TABLE_PACKAGE_TYPE = 0x0200;

function readUtf16Z(bytes: Uint8Array, start: number, maxBytes: number): string {
  const end = Math.min(bytes.byteLength, start + maxBytes);
  const chars: number[] = [];
  for (let i = start; i + 1 < end; i += 2) {
    const code = bytes[i]! | (bytes[i + 1]! << 8);
    if (code === 0) break;
    chars.push(code);
  }
  return String.fromCharCode(...chars);
}

export function validateCompiledBinaryXml(
  bytes: Uint8Array,
  entryName = 'AndroidManifest.xml',
): BinaryXmlValidationReport {
  const issues: BinaryResourceIssue[] = [];
  if (bytes.byteLength < 8) {
    return {
      ok: false,
      entryName,
      stringCount: 0,
      resourceMapCount: 0,
      elementCount: 0,
      maxDepth: 0,
      issues: [
        {
          code: 'BINARY_TOO_SMALL',
          message: `${entryName} is ${bytes.byteLength} bytes (minimum AXML header is 8 bytes).`,
        },
      ],
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootType = view.getUint16(0, true);
  const rootHeaderSize = view.getUint16(2, true);
  const rootSize = view.getUint32(4, true);

  if (rootType !== RES_XML_TYPE) {
    return {
      ok: false,
      entryName,
      stringCount: 0,
      resourceMapCount: 0,
      elementCount: 0,
      maxDepth: 0,
      issues: [
        {
          code: 'INVALID_CHUNK_TYPE',
          message: `${entryName} root chunk type 0x${rootType.toString(16)} is not RES_XML_TYPE (0x0003).`,
        },
      ],
    };
  }

  if (rootHeaderSize < 8 || rootSize > bytes.byteLength || rootSize < rootHeaderSize) {
    issues.push({
      code: 'CHUNK_OUT_OF_BOUNDS',
      message: `${entryName} root chunk size (${rootSize}) exceeds buffer length (${bytes.byteLength}).`,
    });
  }

  let offset = rootHeaderSize;
  const limit = Math.min(rootSize, bytes.byteLength);
  let stringCount = 0;
  let resourceMapCount = 0;
  let elementCount = 0;
  let depth = 0;
  let maxDepth = 0;

  while (offset < limit) {
    if (offset + 8 > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} truncated chunk header at offset ${offset}.`,
      });
      break;
    }
    const type = view.getUint16(offset, true);
    const headerSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkSize < 8 || headerSize > chunkSize || offset + chunkSize > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} invalid chunk bounds at offset ${offset} (size=${chunkSize}).`,
      });
      break;
    }

    if (type === RES_STRING_POOL_TYPE && chunkSize >= 28) {
      stringCount = view.getUint32(offset + 8, true);
    } else if (type === RES_XML_RESOURCE_MAP_TYPE) {
      resourceMapCount = Math.floor((chunkSize - headerSize) / 4);
    } else if (type === RES_XML_START_ELEMENT_TYPE) {
      elementCount += 1;
      depth += 1;
      if (depth > maxDepth) maxDepth = depth;
    } else if (type === RES_XML_END_ELEMENT_TYPE) {
      depth -= 1;
      if (depth < 0) {
        issues.push({
          code: 'UNBALANCED_XML_ELEMENTS',
          message: `${entryName} encountered unexpected END_ELEMENT at offset ${offset}.`,
        });
        depth = 0;
      }
    }

    offset += chunkSize;
  }

  if (depth !== 0) {
    issues.push({
      code: 'UNBALANCED_XML_ELEMENTS',
      message: `${entryName} has ${depth} unclosed XML element(s).`,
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
  const issues: BinaryResourceIssue[] = [];
  if (bytes.byteLength < 12) {
    return {
      ok: false,
      entryName,
      declaredPackageCount: 0,
      packages: [],
      globalStringCount: 0,
      issues: [
        {
          code: 'BINARY_TOO_SMALL',
          message: `${entryName} is ${bytes.byteLength} bytes (minimum ARSC header is 12 bytes).`,
        },
      ],
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootType = view.getUint16(0, true);
  const rootHeaderSize = view.getUint16(2, true);
  const rootSize = view.getUint32(4, true);
  const declaredPackageCount = view.getUint32(8, true);

  if (rootType !== RES_TABLE_TYPE) {
    return {
      ok: false,
      entryName,
      declaredPackageCount: 0,
      packages: [],
      globalStringCount: 0,
      issues: [
        {
          code: 'INVALID_CHUNK_TYPE',
          message: `${entryName} root chunk type 0x${rootType.toString(16)} is not RES_TABLE_TYPE (0x0002).`,
        },
      ],
    };
  }

  if (rootHeaderSize < 12 || rootSize > bytes.byteLength || rootSize < rootHeaderSize) {
    issues.push({
      code: 'CHUNK_OUT_OF_BOUNDS',
      message: `${entryName} root chunk size (${rootSize}) exceeds buffer length (${bytes.byteLength}).`,
    });
  }

  let offset = rootHeaderSize;
  const limit = Math.min(rootSize, bytes.byteLength);
  let globalStringCount = 0;
  const packages: ArscPackageSummary[] = [];

  while (offset < limit) {
    if (offset + 8 > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} truncated chunk header at offset ${offset}.`,
      });
      break;
    }
    const type = view.getUint16(offset, true);
    const headerSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkSize < 8 || headerSize > chunkSize || offset + chunkSize > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} invalid chunk bounds at offset ${offset} (size=${chunkSize}).`,
      });
      break;
    }

    if (type === RES_STRING_POOL_TYPE && chunkSize >= 28) {
      globalStringCount = view.getUint32(offset + 8, true);
    } else if (type === RES_TABLE_PACKAGE_TYPE && chunkSize >= 268) {
      const id = view.getUint32(offset + 8, true);
      const name = readUtf16Z(bytes, offset + 12, 256);
      packages.push({ id, name });
    }

    offset += chunkSize;
  }

  if (declaredPackageCount === 0 || (packages.length === 0 && issues.length === 0)) {
    issues.push({
      code: 'EMPTY_PACKAGE_TABLE',
      message: `${entryName} contains no resource packages.`,
    });
  }

  return {
    ok: issues.length === 0,
    entryName,
    declaredPackageCount,
    packages,
    globalStringCount,
    issues,
  };
}
