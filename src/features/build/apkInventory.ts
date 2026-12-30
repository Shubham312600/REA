import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';

export type ApkEntryCategory =
  | 'MANIFEST'
  | 'RESOURCES_ARSC'
  | 'RES_XML'
  | 'RES_ASSET'
  | 'ASSET'
  | 'DEX'
  | 'NATIVE_LIB'
  | 'SIGNATURE_META'
  | 'META_INF_OTHER'
  | 'KOTLIN_METADATA'
  | 'OPAQUE';

export interface ApkEntryClassification {
  category: ApkEntryCategory;
  dexIndex: number | null;
  abi: string | null;
  isSignatureMeta: boolean;
}

export interface ApkInventoryEntry {
  normalizedPath: string;
  category: ApkEntryCategory;
  dexIndex: number | null;
  abi: string | null;
  compressionMethod: number;
  isStored: boolean;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  requiredAlignmentBytes: number;
}

export interface ApkInventory {
  ok: true;
  entryCount: number;
  entries: ApkInventoryEntry[];
  dexPaths: string[];
  nativeAbis: string[];
  signatureMetaPaths: string[];
  preservedMetaInfPaths: string[];
  categoryCounts: Record<ApkEntryCategory, number>;
  inventoryDigestSha256: string;
}

export interface ApkInventoryError {
  ok: false;
  code: string;
  message: string;
}

export type ApkInventoryResult = ApkInventory | ApkInventoryError;

export interface ReconciliationReport {
  reconciled: boolean;
  modifiedPaths: string[];
  addedPaths: string[];
  removedPaths: string[];
  unexpectedDroppedPaths: string[];
  unstrippedSignaturePaths: string[];
  alignmentRegressedPaths: string[];
}

export interface RebuildEntryManifestItem {
  normalizedPath: string;
  category: ApkEntryCategory;
  disposition: 'PRESERVE_VERBATIM' | 'REBUILD' | 'ADD_NEW' | 'STRIP_SIGNATURE';
}

export interface RebuildEntryManifestPlan {
  items: RebuildEntryManifestItem[];
  stripCount: number;
  rebuildCount: number;
  preserveCount: number;
  newEntryPaths: string[];
}

const SIGNATURE_META_RE =
  /^META-INF\/(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC))$/i;
const DEX_RE = /^classes(\d*)\.dex$/;
const NATIVE_LIB_RE = /^lib\/([^/]+)\/[^/]+\.so$/;

export function isSignatureMetaEntry(path: string): boolean {
  return SIGNATURE_META_RE.test(path.replace(/\\/g, '/'));
}

export function classifyApkEntry(rawPath: string): ApkEntryClassification {
  const path = rawPath.replace(/\\/g, '/');
  if (path === 'AndroidManifest.xml') {
    return { category: 'MANIFEST', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  if (path === 'resources.arsc') {
    return { category: 'RESOURCES_ARSC', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  const dexMatch = DEX_RE.exec(path);
  if (dexMatch) {
    const idx = dexMatch[1] ? Number.parseInt(dexMatch[1], 10) : 1;
    return { category: 'DEX', dexIndex: idx, abi: null, isSignatureMeta: false };
  }
  const libMatch = NATIVE_LIB_RE.exec(path);
  if (libMatch) {
    return { category: 'NATIVE_LIB', dexIndex: null, abi: libMatch[1], isSignatureMeta: false };
  }
  if (isSignatureMetaEntry(path)) {
    return { category: 'SIGNATURE_META', dexIndex: null, abi: null, isSignatureMeta: true };
  }
  if (path.startsWith('META-INF/')) {
    return { category: 'META_INF_OTHER', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  if (path.startsWith('kotlin/')) {
    return { category: 'KOTLIN_METADATA', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  if (path.startsWith('res/')) {
    return {
      category: path.endsWith('.xml') ? 'RES_XML' : 'RES_ASSET',
      dexIndex: null,
      abi: null,
      isSignatureMeta: false,
    };
  }
  if (path.startsWith('assets/')) {
    return { category: 'ASSET', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  return { category: 'OPAQUE', dexIndex: null, abi: null, isSignatureMeta: false };
}

export function computeRequiredAlignmentBytes(
  category: ApkEntryCategory,
  compressionMethod: number,
  targetApi: number,
): number {
  if (compressionMethod !== 0) return 1;
  if (category === 'NATIVE_LIB') {
    return targetApi >= 35 ? 16384 : 4096;
  }
  return 4;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function emptyCategoryCounts(): Record<ApkEntryCategory, number> {
  return {
    MANIFEST: 0,
    RESOURCES_ARSC: 0,
    RES_XML: 0,
    RES_ASSET: 0,
    ASSET: 0,
    DEX: 0,
    NATIVE_LIB: 0,
    SIGNATURE_META: 0,
    META_INF_OTHER: 0,
    KOTLIN_METADATA: 0,
    OPAQUE: 0,
  };
}

export async function extractApkInventory(
  apkBytes: Uint8Array,
  options?: { targetApi?: number },
): Promise<ApkInventoryResult> {
  const targetApi = options?.targetApi ?? 35;
  const zip = inspectZipStructure(apkBytes, createSecurityLimitsFromPreset('STANDARD'), 'apk-inventory');
  if (!zip.ok) {
    return {
      ok: false,
      code: 'INVALID_ZIP_ARCHIVE',
      message: zip.error.userMessage ?? 'Archive failed structural ZIP validation.',
    };
  }

  const categoryCounts = emptyCategoryCounts();
  const entries: ApkInventoryEntry[] = [];
  const dexPaths: string[] = [];
  const abiSet = new Set<string>();
  const signatureMetaPaths: string[] = [];
  const preservedMetaInfPaths: string[] = [];

  for (const meta of zip.entries) {
    const normalizedPath = meta.fileName.replace(/\\/g, '/');
    const cls = classifyApkEntry(normalizedPath);
    const isStored = meta.compressionMethod === 0;
    const requiredAlignmentBytes = computeRequiredAlignmentBytes(
      cls.category,
      meta.compressionMethod,
      targetApi,
    );
    categoryCounts[cls.category] += 1;
    if (cls.category === 'DEX') dexPaths.push(normalizedPath);
    if (cls.abi) abiSet.add(cls.abi);
    if (cls.category === 'SIGNATURE_META') signatureMetaPaths.push(normalizedPath);
    if (cls.category === 'META_INF_OTHER') preservedMetaInfPaths.push(normalizedPath);

    entries.push({
      normalizedPath,
      category: cls.category,
      dexIndex: cls.dexIndex,
      abi: cls.abi,
      compressionMethod: meta.compressionMethod,
      isStored,
      compressedSize: meta.compressedSize,
      uncompressedSize: meta.uncompressedSize,
      crc32: meta.crc32,
      requiredAlignmentBytes,
    });
  }

  entries.sort((a, b) => (a.normalizedPath < b.normalizedPath ? -1 : a.normalizedPath > b.normalizedPath ? 1 : 0));
  dexPaths.sort((a, b) => {
    const ia = classifyApkEntry(a).dexIndex ?? 0;
    const ib = classifyApkEntry(b).dexIndex ?? 0;
    return ia - ib;
  });
  signatureMetaPaths.sort();
  preservedMetaInfPaths.sort();
  const nativeAbis = [...abiSet].sort();

  const inventoryDigestSha256 = await sha256Hex(
    JSON.stringify(
      entries.map((e) => [
        e.normalizedPath,
        e.category,
        e.compressionMethod,
        e.uncompressedSize,
        e.crc32,
      ]),
    ),
  );

  return {
    ok: true,
    entryCount: entries.length,
    entries,
    dexPaths,
    nativeAbis,
    signatureMetaPaths,
    preservedMetaInfPaths,
    categoryCounts,
    inventoryDigestSha256,
  };
}

export function reconcileArchiveEntries(
  baseline: ApkInventory,
  candidate: ApkInventory,
  options?: { expectUnsignedCandidate?: boolean },
): ReconciliationReport {
  const baseByPath = new Map(baseline.entries.map((e) => [e.normalizedPath, e]));
  const candByPath = new Map(candidate.entries.map((e) => [e.normalizedPath, e]));

  const modifiedPaths: string[] = [];
  const addedPaths: string[] = [];
  const removedPaths: string[] = [];
  const unexpectedDroppedPaths: string[] = [];
  const unstrippedSignaturePaths: string[] = [];
  const alignmentRegressedPaths: string[] = [];

  for (const [path, baseEntry] of baseByPath.entries()) {
    const candEntry = candByPath.get(path);
    if (!candEntry) {
      removedPaths.push(path);
      if (!isSignatureMetaEntry(path)) {
        unexpectedDroppedPaths.push(path);
      }
      continue;
    }
    if (
      candEntry.crc32 !== baseEntry.crc32 ||
      candEntry.uncompressedSize !== baseEntry.uncompressedSize
    ) {
      modifiedPaths.push(path);
    }
    if (
      (baseEntry.category === 'NATIVE_LIB' || baseEntry.category === 'RESOURCES_ARSC') &&
      baseEntry.isStored &&
      !candEntry.isStored
    ) {
      alignmentRegressedPaths.push(path);
    }
  }

  for (const path of candByPath.keys()) {
    if (!baseByPath.has(path)) {
      addedPaths.push(path);
    }
    if (options?.expectUnsignedCandidate && isSignatureMetaEntry(path)) {
      unstrippedSignaturePaths.push(path);
    }
  }

  modifiedPaths.sort();
  addedPaths.sort();
  removedPaths.sort();
  unexpectedDroppedPaths.sort();
  unstrippedSignaturePaths.sort();
  alignmentRegressedPaths.sort();

  const reconciled =
    unexpectedDroppedPaths.length === 0 &&
    unstrippedSignaturePaths.length === 0 &&
    alignmentRegressedPaths.length === 0;

  return {
    reconciled,
    modifiedPaths,
    addedPaths,
    removedPaths,
    unexpectedDroppedPaths,
    unstrippedSignaturePaths,
    alignmentRegressedPaths,
  };
}

export function planRebuildEntryManifest(
  baseline: ApkInventory,
  editedPaths: ReadonlySet<string>,
  options?: { stripLegacySignatures?: boolean },
): RebuildEntryManifestPlan {
  const stripLegacy = options?.stripLegacySignatures ?? true;
  const items: RebuildEntryManifestItem[] = [];
  const seen = new Set<string>();
  const newEntryPaths: string[] = [];
  let stripCount = 0;
  let rebuildCount = 0;
  let preserveCount = 0;

  for (const entry of baseline.entries) {
    seen.add(entry.normalizedPath);
    if (stripLegacy && isSignatureMetaEntry(entry.normalizedPath)) {
      items.push({
        normalizedPath: entry.normalizedPath,
        category: entry.category,
        disposition: 'STRIP_SIGNATURE',
      });
      stripCount += 1;
      continue;
    }
    if (editedPaths.has(entry.normalizedPath)) {
      items.push({
        normalizedPath: entry.normalizedPath,
        category: entry.category,
        disposition: 'REBUILD',
      });
      rebuildCount += 1;
      continue;
    }
    items.push({
      normalizedPath: entry.normalizedPath,
      category: entry.category,
      disposition: 'PRESERVE_VERBATIM',
    });
    preserveCount += 1;
  }

  for (const editedPath of editedPaths) {
    const normalized = editedPath.replace(/\\/g, '/');
    if (seen.has(normalized)) continue;
    const cls = classifyApkEntry(normalized);
    items.push({
      normalizedPath: normalized,
      category: cls.category,
      disposition: 'ADD_NEW',
    });
    newEntryPaths.push(normalized);
    rebuildCount += 1;
  }

  newEntryPaths.sort();
  return {
    items,
    stripCount,
    rebuildCount,
    preserveCount,
    newEntryPaths,
  };
}
