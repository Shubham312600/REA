import { unzipSync } from 'fflate';
import type { ApkContainerType, DecodedManifestOverview } from '../core/models';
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

  return {
    ok: true,
    payload: {
      entries: rawEntries,
      manifestOverview,
    },
  };
}
