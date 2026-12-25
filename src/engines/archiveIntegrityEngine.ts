import type { AppError, ExtractionReport, ImportWarning, InspectorProject, SecurityLimits } from '../core/models';
import {
  makeAppError,
  sha256Hex,
  validateCompressionRatio,
  validateSafeArchivePath,
  validateSingleEntrySize,
} from '../core/security';
import {
  createAnalysisLimits,
  createDeadlineGuard,
  validateSafeIntegerRange,
} from '../core/analysisLimits';

export interface ZipCentralEntryMeta {
  fileName: string;
  normalizedPath: string;
  compressionMethod: number;
  generalPurposeFlags: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  externalAttributes: number;
  isEncrypted: boolean;
  isSymlink: boolean;
}

export interface ZipStructureReport {
  ok: true;
  eocdOffset: number;
  centralDirectoryOffset: number;
  centralDirectorySize: number;
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  hasZip64Marker: boolean;
  entries: ZipCentralEntryMeta[];
  warnings: ImportWarning[];
}

export type ZipCorruptionCategory =
  | 'INVALID_MAGIC'
  | 'TRUNCATED_ARCHIVE'
  | 'INVALID_EOCD'
  | 'CORRUPT_CENTRAL_DIR'
  | 'LOCAL_HEADER_MISMATCH'
  | 'OVERLAPPING_ENTRY'
  | 'ENCRYPTED_ENTRY'
  | 'UNSUPPORTED_COMPRESSION'
  | 'UNSAFE_PATH'
  | 'DUPLICATE_ENTRY'
  | 'RESOURCE_LIMIT_EXCEEDED'
  | 'ZIP64_UNSUPPORTED';

export interface ZipStructureFailure {
  ok: false;
  category: ZipCorruptionCategory;
  error: AppError;
}

export interface SplitConsistencyInput {
  archiveEntryName: string;
  splitIdentifier: string;
  isBase: boolean;
  packageName: string | null;
  versionCode: number | null;
  signingBlockSha256: string | null;
}

export type ProjectIntegrityStatus = 'HEALTHY' | 'WARNING' | 'DAMAGED' | 'MISSING_SOURCE';

export interface ProjectIntegrityReport {
  projectId: string;
  checkedAtEpochMs: number;
  status: ProjectIntegrityStatus;
  expectedSha256: string | null;
  actualSha256: string | null;
  expectedByteSize: number;
  actualByteSize: number | null;
  sourceArchivePresent: boolean;
  extractionPresent: boolean;
  issues: {
    severity: 'ERROR' | 'WARN' | 'INFO';
    code: string;
    message: string;
  }[];
  repairActions: {
    id: 'RE_IMPORT_SOURCE' | 'RE_EXTRACT_ARTIFACTS' | 'EXPORT_SAFE_METADATA';
    label: string;
    detail: string;
  }[];
}

const EOCD_SIG = 0x06054b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;

const SUPPORTED_COMPRESSION_METHODS = new Set([0, 8]); // STORE, DEFLATE
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

/**
 * Computes standard IEEE 802.3 CRC-32 for archive integrity checks.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pre-decompression ZIP central directory + local header auditor.
 * Catches truncated archives, corrupt EOCD/central directories, encrypted entries,
 * unsupported compression, header mismatches, overlapping entry ranges, symlinks,
 * Unicode NFC collisions, and ZIP-bomb expansion metadata BEFORE calling unzipSync.
 */
export function inspectZipStructure(
  bytes: Uint8Array,
  limits: SecurityLimits,
  contextLabel = 'archive',
  options?: { signal?: AbortSignal; maxParserTimeMs?: number },
): ZipStructureReport | ZipStructureFailure {
  const maxTimeMs = options?.maxParserTimeMs ?? createAnalysisLimits('STANDARD').maxParserTimeMs;
  const deadline = createDeadlineGuard(maxTimeMs, options?.signal);
  const initialCheck = deadline.check();
  if (!initialCheck.ok) {
    return {
      ok: false,
      category: 'RESOURCE_LIMIT_EXCEEDED',
      error: makeAppError('RESOURCE_LIMIT_EXCEEDED', initialCheck.userMessage, initialCheck.code),
    };
  }
  if (bytes.byteLength < 22) {
    return {
      ok: false,
      category: 'TRUNCATED_ARCHIVE',
      error: makeAppError(
        'CORRUPT_ARCHIVE',
        `The ${contextLabel} is truncated (${bytes.byteLength} bytes; minimum ZIP size is 22 bytes).`,
        `context=${contextLabel}, byteLength=${bytes.byteLength}`,
      ),
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD scanning backwards within the max 65557-byte tail window
  const searchStart = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen <= bytes.byteLength) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    return {
      ok: false,
      category: 'INVALID_EOCD',
      error: makeAppError(
        'CORRUPT_ARCHIVE',
        `The ${contextLabel} is missing a valid ZIP End of Central Directory (EOCD) record.`,
        `context=${contextLabel}, byteLength=${bytes.byteLength}`,
      ),
    };
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const hasZip64Marker =
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === ZIP64_EOCD_LOCATOR_SIG);

  if (diskNumber !== 0 || cdDisk !== 0) {
    return {
      ok: false,
      category: 'CORRUPT_CENTRAL_DIR',
      error: makeAppError(
        'CORRUPT_ARCHIVE',
        `Multi-disk split ZIP archives are not supported for ${contextLabel}.`,
        `context=${contextLabel}, disk=${diskNumber}, cdDisk=${cdDisk}`,
      ),
    };
  }

  if (hasZip64Marker) {
    return {
      ok: false,
      category: 'ZIP64_UNSUPPORTED',
      error: makeAppError(
        'UNSUPPORTED_FORMAT',
        `The ${contextLabel} uses ZIP64 structures beyond the browser preflight scanner's 32-bit bounds.`,
        `context=${contextLabel}, totalEntries=${totalEntries}, cdOffset=${cdOffset}`,
      ),
    };
  }

  if (totalEntries === 0) {
    return {
      ok: false,
      category: 'CORRUPT_CENTRAL_DIR',
      error: makeAppError('CORRUPT_ARCHIVE', `The ${contextLabel} central directory declares zero entries.`),
    };
  }

  if (totalEntries > limits.maxExtractedEntries) {
    return {
      ok: false,
      category: 'RESOURCE_LIMIT_EXCEEDED',
      error: makeAppError(
        'RESOURCE_LIMIT_EXCEEDED',
        `The ${contextLabel} exceeds the configured maximum of ${limits.maxExtractedEntries} entries.`,
        `context=${contextLabel}, declaredEntries=${totalEntries}`,
      ),
    };
  }

  const cdBounds = validateSafeIntegerRange(cdOffset, cdSize, eocdOffset, `${contextLabel} central directory`);
  if (!cdBounds.ok) {
    return {
      ok: false,
      category: 'CORRUPT_CENTRAL_DIR',
      error: makeAppError(
        'CORRUPT_ARCHIVE',
        `The ${contextLabel} central directory offset/size falls outside archive boundaries.`,
        `context=${contextLabel}, cdOffset=${cdOffset}, cdSize=${cdSize}, eocd=${eocdOffset}`,
      ),
    };
  }

  const entries: ZipCentralEntryMeta[] = [];
  const warnings: ImportWarning[] = [];
  const seenNormalized = new Set<string>();
  const seenNfc = new Map<string, string>();
  const seenLower = new Map<string, string>();
  const occupiedRanges: { start: number; end: number; name: string }[] = [];

  let pos = cdOffset;
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;

  for (let i = 0; i < totalEntries; i++) {
    if ((i & 127) === 0) {
      const check = deadline.check();
      if (!check.ok) {
        return {
          ok: false,
          category: 'RESOURCE_LIMIT_EXCEEDED',
          error: makeAppError('RESOURCE_LIMIT_EXCEEDED', check.userMessage, `${check.code}:entry=${i}`),
        };
      }
    }
    if (pos + 46 > cdOffset + cdSize || pos + 46 > bytes.byteLength) {
      return {
        ok: false,
        category: 'CORRUPT_CENTRAL_DIR',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Central directory truncated at entry ${i + 1}/${totalEntries} in ${contextLabel}.`,
          `context=${contextLabel}, pos=${pos}`,
        ),
      };
    }

    if (view.getUint32(pos, true) !== CD_HEADER_SIG) {
      return {
        ok: false,
        category: 'CORRUPT_CENTRAL_DIR',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Invalid central directory header signature at entry ${i + 1} in ${contextLabel}.`,
          `context=${contextLabel}, pos=${pos}`,
        ),
      };
    }

    const versionMadeBy = view.getUint16(pos + 4, true);
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const crc32 = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const externalAttr = view.getUint32(pos + 38, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize || headerEnd > bytes.byteLength) {
      return {
        ok: false,
        category: 'CORRUPT_CENTRAL_DIR',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Central directory entry ${i + 1} extends past directory bounds in ${contextLabel}.`,
          `context=${contextLabel}, headerEnd=${headerEnd}, cdEnd=${cdOffset + cdSize}`,
        ),
      };
    }

    const fileName = UTF8_DECODER.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos = headerEnd;

    const pathCheck = validateSafeArchivePath(fileName, limits);
    if (!pathCheck.ok) {
      return { ok: false, category: 'UNSAFE_PATH', error: pathCheck.error };
    }
    const normalizedPath = pathCheck.normalizedPath;

    if (seenNormalized.has(normalizedPath)) {
      return {
        ok: false,
        category: 'DUPLICATE_ENTRY',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Duplicate archive entry path detected in ${contextLabel}: ${normalizedPath}`,
          `context=${contextLabel}, duplicate=${normalizedPath}`,
        ),
      };
    }
    seenNormalized.add(normalizedPath);

    // Unicode NFC collision check
    const nfc = normalizedPath.normalize('NFC');
    const prevNfc = seenNfc.get(nfc);
    if (prevNfc && prevNfc !== normalizedPath) {
      warnings.push({
        code: 'UNICODE_COLLISION_PATH',
        title: 'Unicode normalization path collision',
        detail: `${contextLabel} contains "${prevNfc}" and "${normalizedPath}" which normalize identically under NFC.`,
      });
    } else {
      seenNfc.set(nfc, normalizedPath);
    }

    // Case-sensitivity collision check
    const lower = normalizedPath.toLowerCase();
    const prevLower = seenLower.get(lower);
    if (prevLower && prevLower !== normalizedPath) {
      warnings.push({
        code: 'CASE_COLLISION_PATH',
        title: 'Case-colliding archive entry path',
        detail: `${contextLabel} contains both "${prevLower}" and "${normalizedPath}", which collide on case-insensitive filesystems.`,
      });
    } else {
      seenLower.set(lower, normalizedPath);
    }

    const isEncrypted = (flags & 0x0001) !== 0;
    if (isEncrypted) {
      return {
        ok: false,
        category: 'ENCRYPTED_ENTRY',
        error: makeAppError(
          'UNSUPPORTED_FORMAT',
          `Encrypted archive entry rejected in ${contextLabel}: ${normalizedPath}`,
          `context=${contextLabel}, entry=${normalizedPath}`,
        ),
      };
    }

    if (!SUPPORTED_COMPRESSION_METHODS.has(method)) {
      return {
        ok: false,
        category: 'UNSUPPORTED_COMPRESSION',
        error: makeAppError(
          'UNSUPPORTED_FORMAT',
          `Unsupported ZIP compression method (${method}) for entry "${normalizedPath}" in ${contextLabel}.`,
          `context=${contextLabel}, method=${method}`,
        ),
      };
    }

    // Reject symlink-like entries on Unix-made ZIP records (0o120000)
    const madeByUnix = (versionMadeBy >>> 8) === 3;
    const isSymlink = madeByUnix && ((externalAttr >>> 16) & 0o170000) === 0o120000;
    if (isSymlink) {
      warnings.push({
        code: 'SYMLINK_ENTRY_WARNING',
        title: 'Symlink-like archive entry detected',
        detail: `${contextLabel} entry "${normalizedPath}" carries Unix symlink mode bits; it will be treated strictly as inert bytes.`,
      });
    }

    // Pre-decompression size & bomb checks
    const singleErr = validateSingleEntrySize(uncompressedSize, limits);
    if (singleErr) {
      return { ok: false, category: 'RESOURCE_LIMIT_EXCEEDED', error: singleErr };
    }
    const ratioErr = validateCompressionRatio(compressedSize, uncompressedSize, limits);
    if (ratioErr) {
      return { ok: false, category: 'RESOURCE_LIMIT_EXCEEDED', error: ratioErr };
    }

    totalCompressedBytes += compressedSize;
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > limits.maxTotalExtractedBytes) {
      return {
        ok: false,
        category: 'RESOURCE_LIMIT_EXCEEDED',
        error: makeAppError(
          'RESOURCE_LIMIT_EXCEEDED',
          `Declared uncompressed size for ${contextLabel} exceeds configured safety limit.`,
          `context=${contextLabel}, totalUncompressed=${totalUncompressedBytes}`,
        ),
      };
    }

    // Cross-check Local File Header against Central Directory metadata
    if (localHeaderOffset + 30 > cdOffset || localHeaderOffset + 30 > bytes.byteLength) {
      return {
        ok: false,
        category: 'LOCAL_HEADER_MISMATCH',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Local file header offset out of bounds for "${normalizedPath}" in ${contextLabel}.`,
          `context=${contextLabel}, localOffset=${localHeaderOffset}, cdOffset=${cdOffset}`,
        ),
      };
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_HEADER_SIG) {
      return {
        ok: false,
        category: 'LOCAL_HEADER_MISMATCH',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Invalid local file header signature for "${normalizedPath}" in ${contextLabel}.`,
          `context=${contextLabel}, localOffset=${localHeaderOffset}`,
        ),
      };
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const localDataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const localBounds = validateSafeIntegerRange(localDataStart, compressedSize, cdOffset, `${contextLabel} entry "${normalizedPath}"`);
    if (!localBounds.ok) {
      return {
        ok: false,
        category: 'TRUNCATED_ARCHIVE',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Entry payload "${normalizedPath}" extends into central directory in ${contextLabel}.`,
          `context=${contextLabel}, localDataStart=${localDataStart}, compressedSize=${compressedSize}, cdOffset=${cdOffset}`,
        ),
      };
    }
    const localDataEnd = localDataStart + compressedSize;

    const localFileName = UTF8_DECODER.decode(
      bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLen),
    );
    if (localFileName !== fileName) {
      return {
        ok: false,
        category: 'LOCAL_HEADER_MISMATCH',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Local header filename does not match central directory in ${contextLabel}: "${normalizedPath}".`,
          `context=${contextLabel}, localName=${localFileName}`,
        ),
      };
    }

    occupiedRanges.push({ start: localHeaderOffset, end: localDataEnd, name: normalizedPath });

    entries.push({
      fileName,
      normalizedPath,
      compressionMethod: method,
      generalPurposeFlags: flags,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      externalAttributes: externalAttr,
      isEncrypted,
      isSymlink,
    });
  }

  // Detect overlapping entry byte ranges inside archive
  occupiedRanges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < occupiedRanges.length; i++) {
    const prev = occupiedRanges[i - 1];
    const curr = occupiedRanges[i];
    if (curr.start < prev.end) {
      return {
        ok: false,
        category: 'OVERLAPPING_ENTRY',
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Overlapping ZIP entry byte ranges detected in ${contextLabel}: "${prev.name}" and "${curr.name}".`,
          `context=${contextLabel}, prevEnd=${prev.end}, currStart=${curr.start}`,
        ),
      };
    }
  }

  return {
    ok: true,
    eocdOffset,
    centralDirectoryOffset: cdOffset,
    centralDirectorySize: cdSize,
    entryCount: totalEntries,
    totalCompressedBytes,
    totalUncompressedBytes,
    hasZip64Marker,
    entries,
    warnings,
  };
}

/**
 * Validates consistency across nested APKS/XAPK split APKs.
 */
export function validateSplitConsistency(splits: SplitConsistencyInput[]): ImportWarning[] {
  const warnings: ImportWarning[] = [];
  if (splits.length === 0) return warnings;

  const baseSplits = splits.filter((s) => s.isBase);
  if (baseSplits.length === 0) {
    warnings.push({
      code: 'SPLIT_MISSING_BASE',
      title: 'Missing base APK split',
      detail: 'No split entry was identified as base.apk; metadata may be incomplete.',
    });
  } else if (baseSplits.length > 1) {
    warnings.push({
      code: 'SPLIT_DUPLICATE_BASE',
      title: 'Multiple base APK splits detected',
      detail: `Found ${baseSplits.length} candidate base splits: ${baseSplits.map((s) => s.archiveEntryName).join(', ')}.`,
    });
  }

  const seenIds = new Set<string>();
  for (const s of splits) {
    const key = s.splitIdentifier.toLowerCase();
    if (seenIds.has(key)) {
      warnings.push({
        code: 'SPLIT_DUPLICATE_ID',
        title: 'Duplicate split identifier',
        detail: `Split identifier "${s.splitIdentifier}" appears more than once in the container.`,
      });
    } else {
      seenIds.add(key);
    }
  }

  const distinctPackages = new Set(splits.map((s) => s.packageName).filter((v): v is string => Boolean(v)));
  if (distinctPackages.size > 1) {
    warnings.push({
      code: 'SPLIT_PACKAGE_MISMATCH',
      title: 'Inconsistent split package names',
      detail: `Nested splits declare multiple package names: ${Array.from(distinctPackages).join(', ')}.`,
    });
  }

  const distinctVersions = new Set(splits.map((s) => s.versionCode).filter((v): v is number => v !== null));
  if (distinctVersions.size > 1) {
    warnings.push({
      code: 'SPLIT_VERSION_MISMATCH',
      title: 'Inconsistent split versionCode values',
      detail: `Nested splits declare conflicting version codes: ${Array.from(distinctVersions).join(', ')}.`,
    });
  }

  const distinctSigners = new Set(
    splits.map((s) => s.signingBlockSha256).filter((v): v is string => Boolean(v)),
  );
  if (distinctSigners.size > 1) {
    warnings.push({
      code: 'SPLIT_SIGNING_MISMATCH',
      title: 'Split signing block digest mismatch',
      detail: `Nested splits carry ${distinctSigners.size} different v2/v3 signing block digests; Android requires matching signatures across splits.`,
    });
  }

  return warnings;
}

/**
 * Verifies a stored project's read-only source archive against its recorded SHA-256 and byte length.
 * Never mutates source archive bytes.
 */
export async function verifyStoredProjectIntegrity(
  project: InspectorProject,
  archiveBytes: Uint8Array | undefined,
  extractionReport: ExtractionReport | undefined,
): Promise<ProjectIntegrityReport> {
  const issues: ProjectIntegrityReport['issues'] = [];
  const repairActions: ProjectIntegrityReport['repairActions'] = [];
  const expectedSha256 = project.fileMetadata.sha256Hex;
  const expectedByteSize = project.fileMetadata.byteSize;

  if (!archiveBytes) {
    issues.push({
      severity: 'ERROR',
      code: 'MISSING_SOURCE_ARCHIVE',
      message: 'Read-only source archive bytes are missing from IndexedDB (possibly evicted or cleared).',
    });
    repairActions.push({
      id: 'RE_IMPORT_SOURCE',
      label: 'Re-import Original APK',
      detail: 'Select the original APK file again to restore immutable source bytes.',
    });
    return {
      projectId: project.id,
      checkedAtEpochMs: Date.now(),
      status: 'MISSING_SOURCE',
      expectedSha256,
      actualSha256: null,
      expectedByteSize,
      actualByteSize: null,
      sourceArchivePresent: false,
      extractionPresent: Boolean(extractionReport),
      issues,
      repairActions,
    };
  }

  const actualByteSize = archiveBytes.byteLength;
  const actualSha256 = await sha256Hex(archiveBytes);

  let status: ProjectIntegrityStatus = 'HEALTHY';

  if (actualByteSize !== expectedByteSize) {
    status = 'DAMAGED';
    issues.push({
      severity: 'ERROR',
      code: 'BYTE_SIZE_MISMATCH',
      message: `Stored byte length (${actualByteSize}) does not match recorded length (${expectedByteSize}).`,
    });
  }

  if (!expectedSha256) {
    if (status === 'HEALTHY') status = 'WARNING';
    issues.push({
      severity: 'WARN',
      code: 'MISSING_RECORDED_SHA256',
      message: 'No import-time SHA-256 digest was recorded for this project; current hash computed for reference.',
    });
  } else if (actualSha256 !== expectedSha256) {
    status = 'DAMAGED';
    issues.push({
      severity: 'ERROR',
      code: 'SHA256_MISMATCH',
      message: 'Stored source archive SHA-256 does not match the hash recorded at import time.',
    });
    repairActions.push({
      id: 'RE_IMPORT_SOURCE',
      label: 'Re-import Original APK',
      detail: 'Do not trust derived artifacts until the original immutable APK is re-imported.',
    });
  }

  if (!extractionReport && status === 'HEALTHY') {
    status = 'WARNING';
    issues.push({
      severity: 'INFO',
      code: 'EXTRACTION_NOT_PRESENT',
      message: 'Source archive is intact, but derived artifact extraction has not been saved yet.',
    });
    repairActions.push({
      id: 'RE_EXTRACT_ARTIFACTS',
      label: 'Run Artifact Extraction',
      detail: 'Extract manifest, DEX, and resource metadata safely from the verified source archive.',
    });
  }

  if (status === 'DAMAGED') {
    repairActions.push({
      id: 'EXPORT_SAFE_METADATA',
      label: 'Export Project Metadata',
      detail: 'Save project notes/diagnostics before removing or re-importing damaged records.',
    });
  }

  return {
    projectId: project.id,
    checkedAtEpochMs: Date.now(),
    status,
    expectedSha256,
    actualSha256,
    expectedByteSize,
    actualByteSize,
    sourceArchivePresent: true,
    extractionPresent: Boolean(extractionReport),
    issues,
    repairActions,
  };
}
