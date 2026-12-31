/**
 * Per-Entry Decompilation Completeness Ledger & APK Compatibility Profile
 * (Audit Remediation Batch 8 / P1-08, Audit §3.3).
 *
 * Guarantees honest reporting:
 * - NEVER reports "100% decompiled" just because archive extraction finished.
 * - Explicitly tracks decoded, partially decoded, preserved byte-for-byte,
 *   unsupported, and rejected entries with provider version & exact reason.
 * - Explicitly labels Java-like output as reconstructed pseudocode.
 */

import type { ApkEntryCategory, ApkInventorySuccess } from './apkInventory';
import type { ApkBundleFormat } from './splitApkBundle';

export const COMPLETENESS_LEDGER_SCHEMA = 'rea.completeness_ledger.v1' as const;

export type EntryDecodeStatus =
  | 'DECODED'
  | 'PARTIALLY_DECODED'
  | 'PRESERVED_BYTE_FOR_BYTE'
  | 'UNSUPPORTED'
  | 'REJECTED';

export type EntryEditability =
  | 'EDITABLE'
  | 'REBUILDABLE'
  | 'PRESERVE_ONLY'
  | 'READ_ONLY_SIGNATURE';

export type CompletenessOverallLabel =
  | 'EXTRACTED_ONLY'
  | 'PARTIALLY_DECODED'
  | 'STATIC_DECODED_WITH_PRESERVED_BINARIES'
  | 'INCOMPLETE_WITH_UNSUPPORTED';

export interface DecompilationProviderSpec {
  providerId: string;
  version: string;
  categories: readonly ApkEntryCategory[];
  supportsEditing: boolean;
  available: boolean;
  limitationNote: string;
}

export const DECOMPILATION_PROVIDER_REGISTRY: readonly DecompilationProviderSpec[] = [
  {
    providerId: 'binary-xml-decoder',
    version: '1.2.0',
    categories: ['MANIFEST', 'RES_XML'],
    supportsEditing: true,
    available: true,
    limitationNote: 'Decodes compiled AXML into editable XML text; full relink requires AAPT2/Apktool.',
  },
  {
    providerId: 'arsc-table-parser',
    version: '1.1.0',
    categories: ['RESOURCES_ARSC'],
    supportsEditing: false,
    available: true,
    limitationNote: 'Parses resource IDs/pools; rare Res_value types may remain raw or preserve-only.',
  },
  {
    providerId: 'dex-smali-engine',
    version: '1.3.0',
    categories: ['DEX'],
    supportsEditing: true,
    available: true,
    limitationNote:
      'Produces editable Smali and reconstructed Java-like pseudocode (NOT original Kotlin/Java source).',
  },
  {
    providerId: 'elf-static-inspector',
    version: '1.0.0',
    categories: ['NATIVE_LIB'],
    supportsEditing: false,
    available: true,
    limitationNote: 'Inspects ELF headers/symbols statically; original C/C++ source cannot be recovered.',
  },
  {
    providerId: 'signature-verifier',
    version: '1.0.0',
    categories: ['SIGNATURE_META'],
    supportsEditing: false,
    available: true,
    limitationNote: 'Old META-INF signatures are stripped and regenerated only during external signing.',
  },
  {
    providerId: 'zip-preserve',
    version: '1.0.0',
    categories: ['ASSET', 'RES_OTHER', 'META_INF_OTHER', 'KOTLIN_METADATA'],
    supportsEditing: false,
    available: true,
    limitationNote: 'Preserved byte-for-byte during rebuild unless explicitly edited by a text tool.',
  },
  {
    providerId: 'opaque-binary-fallback',
    version: '1.0.0',
    categories: ['OTHER'],
    supportsEditing: false,
    available: true,
    limitationNote: 'No dedicated parser registered; preserved byte-for-byte or flagged unsupported.',
  },
] as const;

export interface CompletenessLedgerEntry {
  normalizedPath: string;
  category: ApkEntryCategory;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  crc32: number;
  /** Real SHA-256 hex if entry bytes were hashed, otherwise null (never fabricated). */
  sha256Hex: string | null;
  providerId: string;
  providerVersion: string;
  status: EntryDecodeStatus;
  editability: EntryEditability;
  warnings: string[];
  reason: string;
}

export interface CompletenessLedgerCounts {
  archiveEntryCount: number;
  archiveExtractedCount: number;
  decodedCount: number;
  partiallyDecodedCount: number;
  preservedByteForByteCount: number;
  unsupportedCount: number;
  rejectedCount: number;
  manifestTotalCount: number;
  manifestDecodedCount: number;
  dexTotalCount: number;
  dexDecodedCount: number;
  resourceTotalCount: number;
  resourceDecodedCount: number;
  nativeTotalCount: number;
  nativeInspectedCount: number;
}

export interface ApkCompatibilityProfile {
  inputFormat: ApkBundleFormat;
  dexCount: number;
  dexVersions: string[];
  isMultidex: boolean;
  nativeAbis: string[];
  nativeLibCount: number;
  hasResourcesArsc: boolean;
  hasBinaryManifest: boolean;
  hasKotlinMetadata: boolean;
  hasDynamicFeatureIndicators: boolean;
  hasAssetPackIndicators: boolean;
  obfuscationIndicators: string[];
  packerIndicators: string[];
  encryptionIndicators: string[];
  signingSchemesObserved: string[];
  signerCertSha256: string | null;
}

export interface DecompilationCompletenessLedger {
  schema: typeof COMPLETENESS_LEDGER_SCHEMA;
  projectId: string;
  sourceApkSha256: string;
  generatedAtIso: string;
  overallLabel: CompletenessOverallLabel;
  /** Honest indicator: extracted archive entries are NOT equivalent to 100% decompiled source. */
  isFullOriginalSourceRecovered: false;
  reconstructedJavaIsPseudocode: true;
  counts: CompletenessLedgerCounts;
  compatibilityProfile: ApkCompatibilityProfile;
  entries: CompletenessLedgerEntry[];
  summary: string;
}

export interface BuildCompletenessLedgerInput {
  projectId: string;
  sourceApkSha256: string;
  inventory: ApkInventorySuccess;
  inputFormat?: ApkBundleFormat;
  decodedPaths?: Iterable<string>;
  partiallyDecodedPaths?: Iterable<string>;
  inspectedNativePaths?: Iterable<string>;
  unsupportedPaths?: Iterable<string>;
  rejectedPaths?: Iterable<string>;
  entrySha256ByPath?: Record<string, string>;
  entryWarningsByPath?: Record<string, string[]>;
  dexVersions?: readonly string[];
  obfuscationIndicators?: readonly string[];
  packerIndicators?: readonly string[];
  encryptionIndicators?: readonly string[];
  signingSchemesObserved?: readonly string[];
  signerCertSha256?: string | null;
  nowIso?: string;
}

function getProviderForCategory(category: ApkEntryCategory): DecompilationProviderSpec {
  return (
    DECOMPILATION_PROVIDER_REGISTRY.find((p) => p.categories.includes(category)) ??
    DECOMPILATION_PROVIDER_REGISTRY[DECOMPILATION_PROVIDER_REGISTRY.length - 1]!
  );
}

function isEditableTextAsset(normalizedPath: string): boolean {
  return /\.(xml|txt|json|properties|cfg|ini|html|js|css|svg|md|yaml|yml)$/i.test(normalizedPath);
}

export function buildDecompilationCompletenessLedger(
  input: BuildCompletenessLedgerInput,
): DecompilationCompletenessLedger {
  const decodedSet = new Set(input.decodedPaths ?? []);
  const partialSet = new Set(input.partiallyDecodedPaths ?? []);
  const inspectedNativeSet = new Set(input.inspectedNativePaths ?? []);
  const unsupportedSet = new Set(input.unsupportedPaths ?? []);
  const rejectedSet = new Set(input.rejectedPaths ?? []);

  const entries: CompletenessLedgerEntry[] = [];
  const counts: CompletenessLedgerCounts = {
    archiveEntryCount: input.inventory.entries.length,
    archiveExtractedCount: input.inventory.entries.length,
    decodedCount: 0,
    partiallyDecodedCount: 0,
    preservedByteForByteCount: 0,
    unsupportedCount: 0,
    rejectedCount: 0,
    manifestTotalCount: 0,
    manifestDecodedCount: 0,
    dexTotalCount: 0,
    dexDecodedCount: 0,
    resourceTotalCount: 0,
    resourceDecodedCount: 0,
    nativeTotalCount: 0,
    nativeInspectedCount: 0,
  };

  let hasDynamicFeatureIndicators = false;
  let hasAssetPackIndicators = false;

  for (const invEntry of input.inventory.entries) {
    const p = invEntry.normalizedPath;
    const provider = getProviderForCategory(invEntry.category);
    const warnings = [...(input.entryWarningsByPath?.[p] ?? [])];
    const rawHash = input.entrySha256ByPath?.[p]?.trim().toLowerCase() ?? '';
    const sha256Hex = /^[a-f0-9]{64}$/.test(rawHash) ? rawHash : null;

    if (/^assets\/.*(feature|split)/i.test(p) || p.includes('split_config.')) {
      hasDynamicFeatureIndicators = true;
    }
    if (/^assets\/.*(assetpack|play_asset)/i.test(p)) {
      hasAssetPackIndicators = true;
    }

    let status: EntryDecodeStatus;
    let editability: EntryEditability;
    let reason: string;

    if (rejectedSet.has(p)) {
      status = 'REJECTED';
      editability = 'PRESERVE_ONLY';
      reason = 'Entry was rejected by safety/integrity validation.';
    } else if (unsupportedSet.has(p)) {
      status = 'UNSUPPORTED';
      editability = 'PRESERVE_ONLY';
      reason = 'No supported decoder for this entry format; preserved/flagged as unsupported.';
    } else if (invEntry.category === 'SIGNATURE_META') {
      status = 'PRESERVED_BYTE_FOR_BYTE';
      editability = 'READ_ONLY_SIGNATURE';
      reason = 'Signature metadata is read-only and must be stripped/re-signed on rebuild.';
    } else if (invEntry.category === 'NATIVE_LIB') {
      counts.nativeTotalCount += 1;
      if (inspectedNativeSet.has(p) || decodedSet.has(p)) {
        counts.nativeInspectedCount += 1;
        status = 'PARTIALLY_DECODED';
        reason = 'Static ELF metadata inspected; original C/C++ source is not recoverable.';
      } else {
        status = 'PRESERVED_BYTE_FOR_BYTE';
        reason = 'Native .so library preserved byte-for-byte (not yet ELF-inspected).';
      }
      editability = 'PRESERVE_ONLY';
    } else if (invEntry.category === 'MANIFEST') {
      counts.manifestTotalCount += 1;
      if (partialSet.has(p)) {
        status = 'PARTIALLY_DECODED';
        editability = 'EDITABLE';
        reason = 'Binary AndroidManifest.xml partially decoded; check warnings.';
      } else if (decodedSet.has(p)) {
        counts.manifestDecodedCount += 1;
        status = 'DECODED';
        editability = 'EDITABLE';
        reason = 'Decoded from AXML to editable XML; relinking requires AAPT2/Apktool.';
      } else {
        status = 'PRESERVED_BYTE_FOR_BYTE';
        editability = 'REBUILDABLE';
        reason = 'Extracted as binary AXML; not yet decoded into XML text.';
      }
    } else if (invEntry.category === 'DEX') {
      counts.dexTotalCount += 1;
      if (partialSet.has(p)) {
        status = 'PARTIALLY_DECODED';
        editability = 'EDITABLE';
        reason = 'DEX partially decoded; Java-like output is pseudocode.';
      } else if (decodedSet.has(p)) {
        counts.dexDecodedCount += 1;
        status = 'DECODED';
        editability = 'EDITABLE';
        reason = 'Decoded to editable Smali and reconstructed Java-like pseudocode (NOT original source).';
      } else {
        status = 'PRESERVED_BYTE_FOR_BYTE';
        editability = 'REBUILDABLE';
        reason = 'DEX extracted intact; awaiting Smali/DEX decoding.';
      }
    } else if (invEntry.category === 'RESOURCES_ARSC' || invEntry.category === 'RES_XML') {
      counts.resourceTotalCount += 1;
      if (partialSet.has(p)) {
        status = 'PARTIALLY_DECODED';
        editability = invEntry.category === 'RES_XML' ? 'EDITABLE' : 'REBUILDABLE';
        reason = 'Resource entry partially decoded; rare values/qualifiers may remain raw.';
      } else if (decodedSet.has(p)) {
        counts.resourceDecodedCount += 1;
        status = 'DECODED';
        editability = invEntry.category === 'RES_XML' ? 'EDITABLE' : 'REBUILDABLE';
        reason =
          invEntry.category === 'RES_XML'
            ? 'Binary XML resource decoded to editable XML.'
            : 'ARSC table parsed; rebuild requires AAPT2/Apktool resource compiler.';
      } else {
        status = 'PRESERVED_BYTE_FOR_BYTE';
        editability = 'REBUILDABLE';
        reason = 'Resource entry preserved intact; awaiting decoding.';
      }
    } else if (invEntry.category === 'OTHER') {
      if (decodedSet.has(p)) {
        status = 'DECODED';
        editability = isEditableTextAsset(p) ? 'EDITABLE' : 'PRESERVE_ONLY';
        reason = 'Entry decoded via registered text handler.';
      } else {
        status = 'UNSUPPORTED';
        editability = 'PRESERVE_ONLY';
        reason = 'Opaque entry with no dedicated parser; preserved as-is without claiming decode.';
        warnings.push('OPAQUE_ENTRY_NO_PARSER');
      }
    } else {
      const textAsset = isEditableTextAsset(p);
      status = textAsset && decodedSet.has(p) ? 'DECODED' : 'PRESERVED_BYTE_FOR_BYTE';
      editability = textAsset ? 'EDITABLE' : 'PRESERVE_ONLY';
      reason = textAsset
        ? 'Text asset available for inspection/edit.'
        : 'Binary resource/asset preserved byte-for-byte on rebuild.';
    }

    if (status === 'DECODED') counts.decodedCount += 1;
    else if (status === 'PARTIALLY_DECODED') counts.partiallyDecodedCount += 1;
    else if (status === 'PRESERVED_BYTE_FOR_BYTE') counts.preservedByteForByteCount += 1;
    else if (status === 'UNSUPPORTED') counts.unsupportedCount += 1;
    else if (status === 'REJECTED') counts.rejectedCount += 1;

    entries.push({
      normalizedPath: p,
      category: invEntry.category,
      compressedSize: invEntry.compressedSize,
      uncompressedSize: invEntry.uncompressedSize,
      compressionMethod: invEntry.compressionMethod,
      crc32: invEntry.crc32,
      sha256Hex,
      providerId: provider.providerId,
      providerVersion: provider.version,
      status,
      editability,
      warnings,
      reason,
    });
  }

  let overallLabel: CompletenessOverallLabel;
  if (counts.unsupportedCount > 0 || counts.rejectedCount > 0) {
    overallLabel = 'INCOMPLETE_WITH_UNSUPPORTED';
  } else if (counts.decodedCount === 0 && counts.partiallyDecodedCount === 0) {
    overallLabel = 'EXTRACTED_ONLY';
  } else if (
    counts.manifestDecodedCount < counts.manifestTotalCount ||
    counts.dexDecodedCount < counts.dexTotalCount ||
    counts.resourceDecodedCount < counts.resourceTotalCount
  ) {
    overallLabel = 'PARTIALLY_DECODED';
  } else {
    overallLabel = 'STATIC_DECODED_WITH_PRESERVED_BINARIES';
  }

  const compatibilityProfile: ApkCompatibilityProfile = {
    inputFormat: input.inputFormat ?? 'single_apk',
    dexCount: input.inventory.dexPaths.length,
    dexVersions: Array.from(new Set(input.dexVersions ?? [])).sort(),
    isMultidex: input.inventory.dexPaths.length > 1,
    nativeAbis: [...input.inventory.nativeAbis].sort(),
    nativeLibCount: counts.nativeTotalCount,
    hasResourcesArsc: input.inventory.categoryCounts.RESOURCES_ARSC > 0,
    hasBinaryManifest: input.inventory.categoryCounts.MANIFEST > 0,
    hasKotlinMetadata: input.inventory.categoryCounts.KOTLIN_METADATA > 0,
    hasDynamicFeatureIndicators,
    hasAssetPackIndicators,
    obfuscationIndicators: [...(input.obfuscationIndicators ?? [])],
    packerIndicators: [...(input.packerIndicators ?? [])],
    encryptionIndicators: [...(input.encryptionIndicators ?? [])],
    signingSchemesObserved: [...(input.signingSchemesObserved ?? [])],
    signerCertSha256: input.signerCertSha256?.trim().toLowerCase() || null,
  };

  const summary =
    `Entries=${counts.archiveEntryCount}, decoded=${counts.decodedCount}, ` +
    `partial=${counts.partiallyDecodedCount}, preserved=${counts.preservedByteForByteCount}, ` +
    `unsupported=${counts.unsupportedCount}, rejected=${counts.rejectedCount} ` +
    `(${overallLabel}; Java-like output is reconstructed pseudocode, not original source).`;

  return {
    schema: COMPLETENESS_LEDGER_SCHEMA,
    projectId: input.projectId,
    sourceApkSha256: input.sourceApkSha256.trim().toLowerCase(),
    generatedAtIso: input.nowIso ?? new Date().toISOString(),
    overallLabel,
    isFullOriginalSourceRecovered: false,
    reconstructedJavaIsPseudocode: true,
    counts,
    compatibilityProfile,
    entries,
    summary,
  };
}

export interface EntryDecodeFailureInput {
  normalizedPath: string;
  severity: 'partial' | 'unsupported' | 'rejected';
  reason: string;
}

/**
 * Wires real per-file decode failures directly into the completeness ledger
 * so failed or partial files never remain labeled DECODED.
 */
export function recordEntryDecodeFailures(
  ledger: DecompilationCompletenessLedger,
  failures: readonly EntryDecodeFailureInput[],
): DecompilationCompletenessLedger {
  if (!failures.length) return ledger;
  const byPath = new Map<string, EntryDecodeFailureInput>();
  for (const f of failures) {
    const key = f.normalizedPath.replace(/^\/+/, '').trim();
    if (key) byPath.set(key, { ...f, normalizedPath: key });
  }

  const nextEntries = ledger.entries.map((entry) => {
    const hit = byPath.get(entry.normalizedPath.replace(/^\/+/, '').trim());
    if (!hit) return entry;
    const nextStatus: EntryDecodeStatus =
      hit.severity === 'rejected'
        ? 'REJECTED'
        : hit.severity === 'unsupported'
          ? 'UNSUPPORTED'
          : 'PARTIALLY_DECODED';
    return {
      ...entry,
      status: nextStatus,
      editability: nextStatus === 'PARTIALLY_DECODED' ? entry.editability : ('PRESERVE_ONLY' as EntryEditability),
      warnings: Array.from(new Set([...entry.warnings, hit.reason])),
      reason: hit.reason,
    };
  });

  let decodedCount = 0;
  let partiallyDecodedCount = 0;
  let preservedByteForByteCount = 0;
  let unsupportedCount = 0;
  let rejectedCount = 0;
  for (const e of nextEntries) {
    if (e.status === 'DECODED') decodedCount += 1;
    else if (e.status === 'PARTIALLY_DECODED') partiallyDecodedCount += 1;
    else if (e.status === 'PRESERVED_BYTE_FOR_BYTE') preservedByteForByteCount += 1;
    else if (e.status === 'UNSUPPORTED') unsupportedCount += 1;
    else if (e.status === 'REJECTED') rejectedCount += 1;
  }

  const overallLabel: CompletenessOverallLabel =
    unsupportedCount > 0 || rejectedCount > 0
      ? 'INCOMPLETE_WITH_UNSUPPORTED'
      : partiallyDecodedCount > 0
        ? 'PARTIALLY_DECODED'
        : ledger.overallLabel;

  const nextCounts: CompletenessLedgerCounts = {
    ...ledger.counts,
    decodedCount,
    partiallyDecodedCount,
    preservedByteForByteCount,
    unsupportedCount,
    rejectedCount,
  };

  const summary =
    `Entries=${nextCounts.archiveEntryCount}, decoded=${nextCounts.decodedCount}, ` +
    `partial=${nextCounts.partiallyDecodedCount}, preserved=${nextCounts.preservedByteForByteCount}, ` +
    `unsupported=${nextCounts.unsupportedCount}, rejected=${nextCounts.rejectedCount} ` +
    `(${overallLabel}; ${byPath.size} decode failure(s) recorded; Java-like output is reconstructed pseudocode, not original source).`;

  return {
    ...ledger,
    entries: nextEntries,
    counts: nextCounts,
    overallLabel,
    summary,
  };
}

