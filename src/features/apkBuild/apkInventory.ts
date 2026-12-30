/**
 * Deterministic APK entry inventory, classification, alignment calculation,
 * rebuild entry planning, and baseline-vs-candidate reconciliation.
 */

import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import { sha256HexText } from './buildContracts';

export type ApkEntryCategory =
  | 'MANIFEST'
  | 'RESOURCES_ARSC'
  | 'DEX'
  | 'NATIVE_LIB'
  | 'RES_XML'
  | 'RES_OTHER'
  | 'ASSET'
  | 'SIGNATURE_META'
  | 'META_INF_OTHER'
  | 'KOTLIN_METADATA'
  | 'OTHER';

export interface ApkEntryClassification {
  normalizedPath: string;
  category: ApkEntryCategory;
  dexIndex: number | null;
  abi: string | null;
  isSignatureMeta: boolean;
}

export interface ApkInventoryEntry extends ApkEntryClassification {
  compressionMethod: number;
  isStored: boolean;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  requiredAlignmentBytes: number;
}

export interface ApkInventorySuccess {
  ok: true;
  targetApi: number;
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  dexPaths: string[];
  nativeAbis: string[];
  signatureMetaPaths: string[];
  preservedMetaInfPaths: string[];
  categoryCounts: Record<ApkEntryCategory, number>;
  entries: ApkInventoryEntry[];
  inventoryDigestSha256: string;
}

export interface ApkInventoryFailure {
  ok: false;
  code: string;
  message: string;
}

export type ApkInventoryResult = ApkInventorySuccess | ApkInventoryFailure;

export function isSignatureMetaEntry(entryPath: string): boolean {
  const upper = entryPath.replace(/\\/g, '/').replace(/^\.\//, '').toUpperCase();
  if (!upper.startsWith('META-INF/')) return false;
  const rel = upper.slice('META-INF/'.length);
  if (rel.includes('/')) return false;
  if (rel === 'MANIFEST.MF') return true;
  if (/\.(SF|RSA|DSA|EC)$/.test(rel)) return true;
  if (rel.startsWith('SIG-')) return true;
  return false;
}

export function classifyApkEntry(rawPath: string): ApkEntryClassification {
  const normalizedPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalizedPath === 'AndroidManifest.xml') {
    return { normalizedPath, category: 'MANIFEST', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  if (normalizedPath === 'resources.arsc') {
    return {
      normalizedPath,
      category: 'RESOURCES_ARSC',
      dexIndex: null,
      abi: null,
      isSignatureMeta: false,
    };
  }
  const dexMatch = /^classes(\d*)\.dex$/.exec(normalizedPath);
  if (dexMatch) {
    const dexIndex = dexMatch[1] ? Number.parseInt(dexMatch[1], 10) : 1;
    return { normalizedPath, category: 'DEX', dexIndex, abi: null, isSignatureMeta: false };
  }
  const libMatch = /^lib\/([^/]+)\/[^/]+\.so$/.exec(normalizedPath);
  if (libMatch) {
    return {
      normalizedPath,
      category: 'NATIVE_LIB',
      dexIndex: null,
      abi: libMatch[1]!,
      isSignatureMeta: false,
    };
  }
  if (normalizedPath.startsWith('res/')) {
    return {
      normalizedPath,
      category: normalizedPath.toLowerCase().endsWith('.xml') ? 'RES_XML' : 'RES_OTHER',
      dexIndex: null,
      abi: null,
      isSignatureMeta: false,
    };
  }
  if (normalizedPath.startsWith('assets/')) {
    return { normalizedPath, category: 'ASSET', dexIndex: null, abi: null, isSignatureMeta: false };
  }
  if (isSignatureMetaEntry(normalizedPath)) {
    return {
      normalizedPath,
      category: 'SIGNATURE_META',
      dexIndex: null,
      abi: null,
      isSignatureMeta: true,
    };
  }
  if (normalizedPath.startsWith('META-INF/')) {
    return {
      normalizedPath,
      category: 'META_INF_OTHER',
      dexIndex: null,
      abi: null,
      isSignatureMeta: false,
    };
  }
  if (normalizedPath.startsWith('kotlin/')) {
    return {
      normalizedPath,
      category: 'KOTLIN_METADATA',
      dexIndex: null,
      abi: null,
      isSignatureMeta: false,
    };
  }
  return { normalizedPath, category: 'OTHER', dexIndex: null, abi: null, isSignatureMeta: false };
}

export function computeRequiredAlignmentBytes(
  category: ApkEntryCategory,
  compressionMethod: number,
  targetApi: number,
): number {
  if (compressionMethod !== 0) return 1;
  if (category === 'NATIVE_LIB') return targetApi >= 35 ? 16384 : 4096;
  return 4;
}

function createEmptyCategoryCounts(): Record<ApkEntryCategory, number> {
  return {
    MANIFEST: 0,
    RESOURCES_ARSC: 0,
    DEX: 0,
    NATIVE_LIB: 0,
    RES_XML: 0,
    RES_OTHER: 0,
    ASSET: 0,
    SIGNATURE_META: 0,
    META_INF_OTHER: 0,
    KOTLIN_METADATA: 0,
    OTHER: 0,
  };
}

export async function extractApkInventory(
  apkBytes: Uint8Array,
  options?: { targetApi?: number },
): Promise<ApkInventoryResult> {
  const targetApi = options?.targetApi ?? 35;
  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const inspection = inspectZipStructure(apkBytes, limits, 'apk-inventory');
  if (!inspection.ok) {
    return {
      ok: false,
      code: inspection.category,
      message: inspection.error.userMessage,
    };
  }

  const categoryCounts = createEmptyCategoryCounts();
  const entries: ApkInventoryEntry[] = [];
  const dexPaths: string[] = [];
  const abiSet = new Set<string>();
  const signatureMetaPaths: string[] = [];
  const preservedMetaInfPaths: string[] = [];

  for (const zipEntry of inspection.entries) {
    const cls = classifyApkEntry(zipEntry.normalizedPath);
    const isStored = zipEntry.compressionMethod === 0;
    const requiredAlignmentBytes = computeRequiredAlignmentBytes(
      cls.category,
      zipEntry.compressionMethod,
      targetApi,
    );
    categoryCounts[cls.category] += 1;
    if (cls.category === 'DEX') dexPaths.push(cls.normalizedPath);
    if (cls.abi) abiSet.add(cls.abi);
    if (cls.isSignatureMeta) signatureMetaPaths.push(cls.normalizedPath);
    else if (cls.category === 'META_INF_OTHER') preservedMetaInfPaths.push(cls.normalizedPath);

    entries.push({
      ...cls,
      compressionMethod: zipEntry.compressionMethod,
      isStored,
      crc32: zipEntry.crc32 >>> 0,
      compressedSize: zipEntry.compressedSize,
      uncompressedSize: zipEntry.uncompressedSize,
      localHeaderOffset: zipEntry.localHeaderOffset,
      requiredAlignmentBytes,
    });
  }

  entries.sort((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));
  dexPaths.sort((a, b) => {
    const idxA = classifyApkEntry(a).dexIndex ?? 0;
    const idxB = classifyApkEntry(b).dexIndex ?? 0;
    return idxA - idxB;
  });
  signatureMetaPaths.sort();
  preservedMetaInfPaths.sort();
  const nativeAbis = [...abiSet].sort();

  const digestPayload = JSON.stringify({
    targetApi,
    entries: entries.map((e) => [
      e.normalizedPath,
      e.compressionMethod,
      e.crc32,
      e.uncompressedSize,
    ]),
  });
  const inventoryDigestSha256 = await sha256HexText(digestPayload);

  return {
    ok: true,
    targetApi,
    entryCount: entries.length,
    totalCompressedBytes: inspection.totalCompressedBytes,
    totalUncompressedBytes: inspection.totalUncompressedBytes,
    dexPaths,
    nativeAbis,
    signatureMetaPaths,
    preservedMetaInfPaths,
    categoryCounts,
    entries,
    inventoryDigestSha256,
  };
}

export interface EntryReconciliationReport {
  reconciled: boolean;
  addedPaths: string[];
  removedPaths: string[];
  modifiedPaths: string[];
  unexpectedDroppedPaths: string[];
  unstrippedSignaturePaths: string[];
  alignmentRegressedPaths: string[];
}

export function reconcileArchiveEntries(
  baseline: ApkInventorySuccess,
  candidate: ApkInventorySuccess,
  options?: { expectUnsignedCandidate?: boolean },
): EntryReconciliationReport {
  const expectUnsigned = options?.expectUnsignedCandidate ?? false;
  const baseByPath = new Map(baseline.entries.map((e) => [e.normalizedPath, e]));
  const candByPath = new Map(candidate.entries.map((e) => [e.normalizedPath, e]));

  const addedPaths: string[] = [];
  const removedPaths: string[] = [];
  const modifiedPaths: string[] = [];
  const unexpectedDroppedPaths: string[] = [];
  const unstrippedSignaturePaths: string[] = [];
  const alignmentRegressedPaths: string[] = [];

  for (const [entryPath, baseEntry] of baseByPath.entries()) {
    const candEntry = candByPath.get(entryPath);
    if (!candEntry) {
      removedPaths.push(entryPath);
      if (!(expectUnsigned && baseEntry.isSignatureMeta)) {
        unexpectedDroppedPaths.push(entryPath);
      }
      continue;
    }
    if (
      candEntry.crc32 !== baseEntry.crc32 ||
      candEntry.uncompressedSize !== baseEntry.uncompressedSize
    ) {
      modifiedPaths.push(entryPath);
    }
    if (baseEntry.isStored && !candEntry.isStored) {
      alignmentRegressedPaths.push(entryPath);
    }
  }

  for (const [entryPath, candEntry] of candByPath.entries()) {
    if (!baseByPath.has(entryPath)) {
      addedPaths.push(entryPath);
    }
    if (expectUnsigned && candEntry.isSignatureMeta) {
      unstrippedSignaturePaths.push(entryPath);
    }
  }

  addedPaths.sort();
  removedPaths.sort();
  modifiedPaths.sort();
  unexpectedDroppedPaths.sort();
  unstrippedSignaturePaths.sort();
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
  };
}

export type RebuildEntryDisposition = 'PRESERVE_VERBATIM' | 'REBUILD_REPLACE' | 'STRIP_SIGNATURE';

export interface RebuildEntryManifestPlanItem {
  normalizedPath: string;
  disposition: RebuildEntryDisposition;
}

export interface RebuildEntryManifestPlan {
  items: RebuildEntryManifestPlanItem[];
  preserveCount: number;
  rebuildCount: number;
  stripCount: number;
  newEntryPaths: string[];
}

export function planRebuildEntryManifest(
  baseline: ApkInventorySuccess,
  editedPaths: ReadonlySet<string>,
  options?: { stripLegacySignatures?: boolean },
): RebuildEntryManifestPlan {
  const stripSigs = options?.stripLegacySignatures ?? true;
  const items: RebuildEntryManifestPlanItem[] = [];
  const seen = new Set<string>();
  let preserveCount = 0;
  let rebuildCount = 0;
  let stripCount = 0;

  for (const entry of baseline.entries) {
    seen.add(entry.normalizedPath);
    if (stripSigs && entry.isSignatureMeta) {
      items.push({ normalizedPath: entry.normalizedPath, disposition: 'STRIP_SIGNATURE' });
      stripCount += 1;
    } else if (editedPaths.has(entry.normalizedPath)) {
      items.push({ normalizedPath: entry.normalizedPath, disposition: 'REBUILD_REPLACE' });
      rebuildCount += 1;
    } else {
      items.push({ normalizedPath: entry.normalizedPath, disposition: 'PRESERVE_VERBATIM' });
      preserveCount += 1;
    }
  }

  const newEntryPaths: string[] = [];
  for (const edited of editedPaths) {
    if (!seen.has(edited)) {
      newEntryPaths.push(edited);
      items.push({ normalizedPath: edited, disposition: 'REBUILD_REPLACE' });
      rebuildCount += 1;
    }
  }
  newEntryPaths.sort();
  items.sort((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));

  return {
    items,
    preserveCount,
    rebuildCount,
    stripCount,
    newEntryPaths,
  };
}
