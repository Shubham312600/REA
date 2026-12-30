export interface BinaryXmlIssue {
  code: string;
  message: string;
  entryName: string;
}

export interface BinaryXmlValidationResult {
  ok: boolean;
  entryName: string;
  stringCount: number;
  resourceMapCount: number;
  elementCount: number;
  maxDepth: number;
  issues: BinaryXmlIssue[];
}

export interface ArscPackageSummary {
  id: number;
  name: string;
}

export interface ArscValidationResult {
  ok: boolean;
  entryName: string;
  declaredPackageCount: number;
  packages: ArscPackageSummary[];
  globalStringCount: number;
  issues: BinaryXmlIssue[];
}

const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_NAMESPACE_TYPE = 0x0100;
const RES_XML_END_NAMESPACE_TYPE = 0x0101;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_TABLE_PACKAGE_TYPE = 0x0200;

function readUtf16LeNullTerminated(bytes: Uint8Array, start: number, maxBytes: number): string {
  const end = Math.min(bytes.byteLength, start + maxBytes);
  const chars: number[] = [];
  for (let i = start; i + 1 < end; i += 2) {
    const codeUnit = bytes[i] | (bytes[i + 1] << 8);
    if (codeUnit === 0) break;
    chars.push(codeUnit);
  }
  return String.fromCharCode(...chars);
}

export function validateCompiledBinaryXml(
  bytes: Uint8Array,
  entryName = 'AndroidManifest.xml',
): BinaryXmlValidationResult {
  const issues: BinaryXmlIssue[] = [];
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
          message: `${entryName} is too small (${bytes.byteLength} bytes) for a valid AXML header.`,
          entryName,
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
          entryName,
        },
      ],
    };
  }

  if (rootHeaderSize < 8 || rootSize < rootHeaderSize || rootSize > bytes.byteLength) {
    issues.push({
      code: 'CHUNK_OUT_OF_BOUNDS',
      message: `${entryName} root chunk size (${rootSize}) exceeds buffer bounds (${bytes.byteLength}).`,
      entryName,
    });
  }

  const limit = Math.min(rootSize, bytes.byteLength);
  let offset = rootHeaderSize;
  let stringCount = 0;
  let resourceMapCount = 0;
  let elementCount = 0;
  let depth = 0;
  let maxDepth = 0;
  let nsDepth = 0;

  while (offset + 8 <= limit) {
    const chunkType = view.getUint16(offset, true);
    const chunkHeaderSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkSize < 8 || chunkHeaderSize > chunkSize || offset + chunkSize > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} child chunk at offset ${offset} has invalid size (${chunkSize}).`,
        entryName,
      });
      break;
    }

    if (chunkType === RES_STRING_POOL_TYPE && chunkSize >= 28) {
      stringCount += view.getUint32(offset + 8, true);
    } else if (chunkType === RES_XML_RESOURCE_MAP_TYPE) {
      resourceMapCount += Math.floor((chunkSize - chunkHeaderSize) / 4);
    } else if (chunkType === RES_XML_START_NAMESPACE_TYPE) {
      nsDepth += 1;
    } else if (chunkType === RES_XML_END_NAMESPACE_TYPE) {
      nsDepth -= 1;
    } else if (chunkType === RES_XML_START_ELEMENT_TYPE) {
      elementCount += 1;
      depth += 1;
      if (depth > maxDepth) maxDepth = depth;
    } else if (chunkType === RES_XML_END_ELEMENT_TYPE) {
      depth -= 1;
    }

    offset += chunkSize;
  }

  if (depth !== 0) {
    issues.push({
      code: 'UNBALANCED_XML_ELEMENTS',
      message: `${entryName} has unbalanced XML element nesting (final depth=${depth}).`,
      entryName,
    });
  }
  if (nsDepth !== 0) {
    issues.push({
      code: 'UNBALANCED_XML_NAMESPACES',
      message: `${entryName} has unbalanced XML namespace declarations (final depth=${nsDepth}).`,
      entryName,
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
): ArscValidationResult {
  const issues: BinaryXmlIssue[] = [];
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
          message: `${entryName} is too small (${bytes.byteLength} bytes) for a valid ResTable header.`,
          entryName,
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
          entryName,
        },
      ],
    };
  }

  if (rootHeaderSize < 12 || rootSize < rootHeaderSize || rootSize > bytes.byteLength) {
    issues.push({
      code: 'CHUNK_OUT_OF_BOUNDS',
      message: `${entryName} root chunk size (${rootSize}) exceeds buffer bounds (${bytes.byteLength}).`,
      entryName,
    });
  }

  const limit = Math.min(rootSize, bytes.byteLength);
  let offset = rootHeaderSize;
  let globalStringCount = 0;
  const packages: ArscPackageSummary[] = [];

  while (offset + 8 <= limit) {
    const chunkType = view.getUint16(offset, true);
    const chunkHeaderSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkSize < 8 || chunkHeaderSize > chunkSize || offset + chunkSize > limit) {
      issues.push({
        code: 'CHUNK_OUT_OF_BOUNDS',
        message: `${entryName} child chunk at offset ${offset} has invalid size (${chunkSize}).`,
        entryName,
      });
      break;
    }

    if (chunkType === RES_STRING_POOL_TYPE && chunkSize >= 28 && packages.length === 0) {
      globalStringCount = view.getUint32(offset + 8, true);
    } else if (chunkType === RES_TABLE_PACKAGE_TYPE && chunkHeaderSize >= 268) {
      const id = view.getUint32(offset + 8, true);
      const name = readUtf16LeNullTerminated(bytes, offset + 12, 256);
      packages.push({ id, name });
    }

    offset += chunkSize;
  }

  if (declaredPackageCount === 0 || packages.length === 0) {
    issues.push({
      code: 'ARSC_NO_PACKAGES',
      message: `${entryName} contains no valid resource packages.`,
      entryName,
    });
  } else if (packages.length !== declaredPackageCount) {
    issues.push({
      code: 'ARSC_PACKAGE_COUNT_MISMATCH',
      message: `${entryName} declared ${declaredPackageCount} packages, found ${packages.length}.`,
      entryName,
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
