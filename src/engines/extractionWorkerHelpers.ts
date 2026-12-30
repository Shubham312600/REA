import { unzipSync } from 'fflate';
import type { ApkContainerType, DecodedManifestOverview, ExtractionInventorySummary } from '../core/models';
import { classifyApkEntry } from '../features/apkBuild/apkInventory';
import { parseStructuredManifest } from './binaryXmlDecoder';

export interface ExtractionWorkerRequest {
  task: 'extractArchive';
  requestId: number;
  containerType: ApkContainerType;
  archiveBytes: Uint8Array;
}

export interface ExtractionWorkerDecodedPayload {
  entries: Record<string, Uint8Array>;
  manifestOverview: DecodedManifestOverview | null;
  inventorySummary?: ExtractionInventorySummary;
}

export interface ExtractionWorkerResponse {
  requestId: number;
  ok: boolean;
  result?: ExtractionWorkerDecodedPayload;
  error?: string;
}

const VALID_CONTAINER_TYPES = new Set<ApkContainerType>(['APK', 'APKS', 'XAPK']);

export function isExtractionWorkerRequest(value: unknown): value is ExtractionWorkerRequest {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ExtractionWorkerRequest>;
  if (v.task !== 'extractArchive') return false;
  if (typeof v.requestId !== 'number' || !Number.isFinite(v.requestId) || v.requestId < 0) {
    return false;
  }
  if (!v.containerType || !VALID_CONTAINER_TYPES.has(v.containerType)) return false;
  return v.archiveBytes instanceof Uint8Array;
}

export function isExtractionWorkerDecodedPayload(
  value: unknown,
): value is ExtractionWorkerDecodedPayload {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ExtractionWorkerDecodedPayload>;
  if (!v.entries || typeof v.entries !== 'object' || Array.isArray(v.entries)) return false;
  if (v.manifestOverview !== null && typeof v.manifestOverview !== 'object') return false;
  return true;
}

/**
 * Pure archive decompression and binary AndroidManifest decoding function
 * shared between the dedicated extraction Web Worker and synchronous fallback.
 */
export function extractAndDecodeArchive(
  containerType: ApkContainerType,
  archiveBytes: Uint8Array,
): { ok: true; payload: ExtractionWorkerDecodedPayload } | { ok: false; code: 'NO_BASE_APK'; message: string } {
  let rawEntries: Record<string, Uint8Array>;
  if (containerType === 'APK') {
    rawEntries = unzipSync(archiveBytes);
  } else {
    const outer = unzipSync(archiveBytes);
    const baseApkKey =
      Object.keys(outer).find((k) => k.toLowerCase().endsWith('base.apk')) ||
      Object.keys(outer).find((k) => k.toLowerCase().endsWith('.apk'));
    if (!baseApkKey) {
      return {
        ok: false,
        code: 'NO_BASE_APK',
        message: 'No base APK found inside split container.',
      };
    }
    rawEntries = unzipSync(outer[baseApkKey]!);
  }

  const manifestData = rawEntries['AndroidManifest.xml'];
  const manifestOverview = manifestData ? parseStructuredManifest(manifestData) : null;

  let dexCount = 0;
  let storedCount = 0;
  let signatureMetaCount = 0;
  const abiSet = new Set<string>();
  const entryKeys = Object.keys(rawEntries);
  for (const key of entryKeys) {
    const cls = classifyApkEntry(key);
    if (cls.category === 'DEX') dexCount += 1;
    if (cls.category === 'RESOURCES_ARSC' || cls.category === 'NATIVE_LIB') storedCount += 1;
    if (cls.isSignatureMeta) signatureMetaCount += 1;
    if (cls.abi) abiSet.add(cls.abi);
  }

  return {
    ok: true,
    payload: {
      entries: rawEntries,
      manifestOverview,
      inventorySummary: {
        entryCount: entryKeys.length,
        dexCount,
        nativeAbis: [...abiSet].sort(),
        storedCount,
        signatureMetaCount,
      },
    },
  };
}
