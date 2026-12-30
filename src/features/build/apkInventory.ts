/**
 * Complete APK inventory and archive entry reconciliation engine.
 */

import type { ImportWarning, SecurityLimits } from '../../core/models';
import {
  createSecurityLimitsFromPreset,
  sha256Hex,
  sha256HexString,
} from '../../core/security';
import {
  inspectZipStructure,
  type ZipCorruptionCategory,
} from '../../engines/archiveIntegrityEngine';

export type ApkEntryCategory =
  | 'MANIFEST'
  | 'RESOURCES_ARSC'
  | 'DEX'
  | 'NATIVE_LIB'
  | 'RES_XML'
  | 'RES_ASSET'
  | 'ASSET'
  | 'SIGNATURE_META'
  | 'META_INF_OTHER'
  | 'KOTLIN_METADATA'
  | 'OTHER';

export type ApkEntryBuildDisposition =
  | 'PRESERVE_VERBATIM'
  | 'REBUILD_FROM_SOURCE'
  | 'STRIP_AND_RESIGN';

export interface ApkInventoryEntry {
  fileName: string;
  normalizedPath: string;
  category: ApkEntryCategory;
  disposition: ApkEntryBuildDisposition;
  compressionMethod: number;
  isStored: boolean;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  requiredAlignmentBytes: number;
  abi: string | null;
  dexIndex: number | null;
}

export interface ApkInventoryReport {
  ok: true;
  apkSha256: string;
  totalBytes: number;
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  hasZip64Marker: boolean;
  dexPaths: string[];
  nativeAbis: string[];
  signatureMetaPaths: string[];
  preservedMetaInfPaths: string[];
  categoryCounts: Record<ApkEntryCategory, number>;
  entries: ApkInventoryEntry[];
  warnings: ImportWarning[];
  inventoryDigestSha256: string;
}

export interface ApkInventoryFailure {
  ok: false;
  category: ZipCorruptionCategory;
  code: string;
  message: string;
}

export interface ArchiveReconciliationReport {
  reconciled: boolean;
  addedPaths: string[];
  removedPaths: string[];
  modifiedPaths: string[];
  unexpectedDroppedPaths: string[];
  unstrippedSignaturePaths: string[];
  alignmentRegressedPaths: string[];
  summary: string;
}

export interface RebuildEntryPlanItem {
  normalizedPath: string;
  category: ApkEntryCategory;
  disposition: ApkEntryBuildDisposition;
  isNew: boolean;
}

export interface RebuildEntryManifestPlan {
  items: RebuildEntryPlanItem[];
  stripCount: number;
  rebuildCount: number;
  preserveCount: number;
  newEntryPaths: string[];
}

const SIGNATURE_META_RE =
  /^META-INF\/(?:MANIFEST\.MF|STAMP-CERT-SHA256|[^/]+\.(?:RSA|DSA|EC|SF))$/i;
const DEX_FILE_RE = /^classes(\d*)\.dex$/;
const NATIVE_LIB_RE = /^lib\/([^/]+)\/[^/]+\.so$/;

export function isSignatureMetaEntry(normalizedPath: string): boolean {
  return SIGNATURE_META_RE.test(normalizedPath);
}

export function classifyApkEntry(normalizedPath: string): {
  category: ApkEntryCategory;
  disposition: ApkEntryBuildDisposition;
  abi: string | null;
  dexIndex: number | null;
} {
  if (normalizedPath === 'AndroidManifest.xml') {
    return { category: 'MANIFEST', disposition: 'PRESERVE_VERBATIM', abi: null, dexIndex: null };
  }
  if (normalizedPath === 'resources.arsc') {
    return { category: 'RESOURCES_ARSC', disposition: 'PRESERVE_VERBATIM', abi: null, dexIndex: null };
  }
  const dexMatch = DEX_FILE_RE.exec(normalizedPath);
  if (dexMatch) {
    const idx = dexMatch[1] === '' ? 1 : Number.parseInt(dexMatch[1], 10);
    return {
      category: 'DEX',
      disposition: 'PRESERVE_VERBATIM',
      abi: null,
      dexIndex: Number.isFinite(idx) ? idx : null,
    };
  }
  const libMatch = NATIVE_LIB_RE.exec(normalizedPath);
  if (libMatch) {
    return { category: 'NATIVE_LIB', disposition: 'PRESERVE_VERBATIM', abi: libMatch[1], dexIndex: null };
  }
  if (isSignatureMetaEntry(normalizedPath)) {
    return { category: 'SIGNATURE_META', disposition: 'STRIP_AND_RESIGN', abi: null, dexIndex: null };
  }
  if (normalizedPath.startsWith('META-INF/')) {
    return { category: 'META_INF_OTHER', disposition: 'PRESERVE_VERBATIM', abi: null, dexIndex: null };
  }
  if (normalizedPath.startsWith('res/')) {
    const isXml = normalizedPath.toLowerCase().endsWith('.xml');
    return {
      category: isXml ? 'RES_XML' : 'RES_ASSET',
      disposition: 'PRESERVE_VERBATIM',
      abi: null,
      dexIndex: null,
    };
  }
  if (normalizedPath.startsWith('assets/')) {
    return { category: 'ASSET', disposition: 'PRESERVE_VERBATIM', abi: null, dexIndex: null };
  }
  if (normalizedPath.startsWith('kotlin/') || normalizedPath.endsWith('.kotlin_builtins')) {
    return { category: 'KOTLIN_METADATA', disposition: 'PRESERVE_VERBATIM', abi: null, dexIndex: null };
  }
  return { category: 'OTHER', disposition: 'PRESERVE_VERBATIM', abi: null, dexIndex: null };
}

export function computeRequiredAlignmentBytes(
  category: ApkEntryCategory,
  compressionMethod: number,
  targetApi = 35,
): number {
  if (compressionMethod !== 0) return 1;
  if (category === 'NATIVE_LIB') {
    return targetApi >= 35 ? 16384 : 4096;
  }
  return 4;
}

function createEmptyCategoryCounts(): Record<ApkEntryCategory, number> {
  return {
    MANIFEST: 0,
    RESOURCES_ARSC: 0,
    DEX: 0,
    NATIVE_LIB: 0,
    RES_XML: 0,
    RES_ASSET: 0,
    ASSET: 0,
    SIGNATURE_META: 0,
    META_INF_OTHER: 0,
    KOTLIN_METADATA: 0,
    OTHER: 0,
  };
}

export async function extractApkInventory(
  apkBytes: Uint8Array,
  options?: { targetApi?: number; limits?: SecurityLimits },
): Promise<ApkInventoryReport | ApkInventoryFailure> {
  const limits = options?.limits ?? createSecurityLimitsFromPreset('STANDARD');
  const targetApi = options?.targetApi ?? 35;

  const zipReport = inspectZipStructure(apkBytes, limits, 'apk_inventory');
  if (!zipReport.ok) {
    return {
      ok: false,
      category: zipReport.category,
      code: zipReport.category,
      message: zipReport.error.userMessage,
    };
  }

  const categoryCounts = createEmptyCategoryCounts();
  const dexEntries: Array<{ path: string; index: number }> = [];
  const abiSet = new Set<string>();
  const signatureMetaPaths: string[] = [];
  const preservedMetaInfPaths: string[] = [];
  const entries: ApkInventoryEntry[] = [];

  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;

  for (const meta of zipReport.entries) {
    const normalizedPath = meta.normalizedPath;
    const { category, disposition, abi, dexIndex } = classifyApkEntry(normalizedPath);
    categoryCounts[category] += 1;
    totalCompressedBytes += meta.compressedSize;
    totalUncompressedBytes += meta.uncompressedSize;

    if (category === 'DEX') {
      dexEntries.push({ path: normalizedPath, index: dexIndex ?? 9999 });
    }
    if (abi) abiSet.add(abi);
    if (category === 'SIGNATURE_META') signatureMetaPaths.push(normalizedPath);
    if (category === 'META_INF_OTHER') preservedMetaInfPaths.push(normalizedPath);

    entries.push({
      fileName: meta.fileName,
      normalizedPath,
      category,
      disposition,
      compressionMethod: meta.compressionMethod,
      isStored: meta.compressionMethod === 0,
      crc32: meta.crc32,
      compressedSize: meta.compressedSize,
      uncompressedSize: meta.uncompressedSize,
      localHeaderOffset: meta.localHeaderOffset,
      requiredAlignmentBytes: computeRequiredAlignmentBytes(category, meta.compressionMethod, targetApi),
      abi,
      dexIndex,
    });
  }

  entries.sort((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));
  dexEntries.sort((a, b) => a.index - b.index || a.path.localeCompare(b.path));

  const apkSha256 = await sha256Hex(apkBytes);
  const digestSource = entries.map(
    (e) => `${e.normalizedPath}|${e.compressionMethod}|${e.crc32 >>> 0}|${e.uncompressedSize}`,
  );
  const inventoryDigestSha256 = await sha256HexString(digestSource.join('\n'));

  return {
    ok: true,
    apkSha256,
    totalBytes: apkBytes.byteLength,
    entryCount: entries.length,
    totalCompressedBytes,
    totalUncompressedBytes,
    hasZip64Marker: zipReport.hasZip64Marker,
    dexPaths: dexEntries.map((d) => d.path),
    nativeAbis: Array.from(abiSet).sort(),
    signatureMetaPaths: signatureMetaPaths.sort(),
    preservedMetaInfPaths: preservedMetaInfPaths.sort(),
    categoryCounts,
    entries,
    warnings: zipReport.warnings,
    inventoryDigestSha256,
  };
}

export function reconcileArchiveEntries(
  baseline: ApkInventoryReport,
  candidate: ApkInventoryReport,
  options?: {
    expectUnsignedCandidate?: boolean;
    allowedRemovedPaths?: ReadonlySet<string>;
  },
): ArchiveReconciliationReport {
  const baseMap = new Map(baseline.entries.map((e) => [e.normalizedPath, e]));
  const candMap = new Map(candidate.entries.map((e) => [e.normalizedPath, e]));
  const allowedRemoved = options?.allowedRemovedPaths ?? new Set<string>();

  const addedPaths: string[] = [];
  const removedPaths: string[] = [];
  const modifiedPaths: string[] = [];
  const unexpectedDroppedPaths: string[] = [];
  const alignmentRegressedPaths: string[] = [];

  for (const [path, cand] of candMap.entries()) {
    const base = baseMap.get(path);
    if (!base) {
      addedPaths.push(path);
      continue;
    }
    if (base.crc32 !== cand.crc32 || base.uncompressedSize !== cand.uncompressedSize) {
      modifiedPaths.push(path);
    }
    if (base.isStored && !cand.isStored && (base.category === 'NATIVE_LIB' || base.category === 'RESOURCES_ARSC')) {
      alignmentRegressedPaths.push(path);
    }
  }

  for (const [path, base] of baseMap.entries()) {
    if (!candMap.has(path)) {
      removedPaths.push(path);
      const expectedStrip = base.category === 'SIGNATURE_META' && options?.expectUnsignedCandidate;
      if (!expectedStrip && !allowedRemoved.has(path)) {
        unexpectedDroppedPaths.push(path);
      }
    }
  }

  const unstrippedSignaturePaths = options?.expectUnsignedCandidate
    ? candidate.signatureMetaPaths
    : [];

  addedPaths.sort();
  removedPaths.sort();
  modifiedPaths.sort();
  unexpectedDroppedPaths.sort();
  alignmentRegressedPaths.sort();

  const reconciled =
    unexpectedDroppedPaths.length === 0 &&
    unstrippedSignaturePaths.length === 0 &&
    alignmentRegressedPaths.length === 0;

  return {
    reconciled,
    addedPaths,
    removedPaths,
    modifiedPaths,
    unexpectedDroppedPaths,
    unstrippedSignaturePaths,
    alignmentRegressedPaths,
    summary: reconciled
      ? `Reconciled (+${addedPaths.length} added, -${removedPaths.length} removed, ~${modifiedPaths.length} modified).`
      : `Reconciliation failed (${unexpectedDroppedPaths.length} dropped, ${unstrippedSignaturePaths.length} unstripped sigs, ${alignmentRegressedPaths.length} alignment regressions).`,
  };
}

export function planRebuildEntryManifest(
  baseline: ApkInventoryReport,
  editedOrAddedPaths: ReadonlySet<string>,
  options?: { stripLegacySignatures?: boolean },
): RebuildEntryManifestPlan {
  const stripLegacy = options?.stripLegacySignatures ?? true;
  const items: RebuildEntryPlanItem[] = [];
  const basePaths = new Set<string>();
  const newEntryPaths: string[] = [];

  let stripCount = 0;
  let rebuildCount = 0;
  let preserveCount = 0;

  for (const entry of baseline.entries) {
    basePaths.add(entry.normalizedPath);
    if (stripLegacy && entry.category === 'SIGNATURE_META') {
      items.push({
        normalizedPath: entry.normalizedPath,
        category: entry.category,
        disposition: 'STRIP_AND_RESIGN',
        isNew: false,
      });
      stripCount += 1;
    } else if (editedOrAddedPaths.has(entry.normalizedPath)) {
      items.push({
        normalizedPath: entry.normalizedPath,
        category: entry.category,
        disposition: 'REBUILD_FROM_SOURCE',
        isNew: false,
      });
      rebuildCount += 1;
    } else {
      items.push({
        normalizedPath: entry.normalizedPath,
        category: entry.category,
        disposition: 'PRESERVE_VERBATIM',
        isNew: false,
      });
      preserveCount += 1;
    }
  }

  for (const extraPath of editedOrAddedPaths) {
    if (basePaths.has(extraPath)) continue;
    const { category } = classifyApkEntry(extraPath);
    items.push({
      normalizedPath: extraPath,
      category,
      disposition: 'REBUILD_FROM_SOURCE',
      isNew: true,
    });
    newEntryPaths.push(extraPath);
    rebuildCount += 1;
  }

  newEntryPaths.sort();
  return { items, stripCount, rebuildCount, preserveCount, newEntryPaths };
}
