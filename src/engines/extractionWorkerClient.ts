import type {
  ApkContainerType,
  AppError,
  ExtractionReport,
  InspectorProject,
  SecurityLimits,
} from '../core/models';
import {
  runArtifactExtraction,
  type ExtractionParserHooks,
} from './apkEngine';
import {
  extractAndDecodeArchive,
  isExtractionWorkerDecodedPayload,
  type ExtractionWorkerDecodedPayload,
  type ExtractionWorkerResponse,
} from './extractionWorkerHelpers';

const EXTRACTION_WORKER_TIMEOUT_MS = 45_000;

export function isExtractionWorkerSupported(): boolean {
  return typeof Worker !== 'undefined' && typeof window !== 'undefined';
}

/**
 * Runs ZIP decompression and binary AndroidManifest decoding inside a dedicated
 * module Web Worker when supported, with strict response validation, abort support,
 * timeout protection, and automatic fallback to main-thread execution on failure.
 */
export async function extractArchiveWithWorker(
  containerType: ApkContainerType,
  archiveBytes: Uint8Array,
  signal?: AbortSignal,
): Promise<
  | { ok: true; payload: ExtractionWorkerDecodedPayload; usedWorker: boolean }
  | { ok: false; code: 'NO_BASE_APK'; message: string }
> {
  if (signal?.aborted) {
    return { ok: true, payload: { entries: {}, manifestOverview: null }, usedWorker: false };
  }

  const runFallback = () => {
    const res = extractAndDecodeArchive(containerType, archiveBytes);
    if (!res.ok) return res;
    return { ok: true as const, payload: res.payload, usedWorker: false };
  };

  if (!isExtractionWorkerSupported()) {
    return runFallback();
  }

  let worker: Worker | null = null;
  const requestId = 1;

  try {
    worker = new Worker(new URL('./extractionWorker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return runFallback();
  }

  return await new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (worker) {
        worker.terminate();
        worker = null;
      }
    };

    const finish = (
      result:
        | { ok: true; payload: ExtractionWorkerDecodedPayload; usedWorker: boolean }
        | { ok: false; code: 'NO_BASE_APK'; message: string },
    ) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      finish({ ok: true, payload: { entries: {}, manifestOverview: null }, usedWorker: false });
    };

    const timer = setTimeout(() => {
      finish(runFallback());
    }, EXTRACTION_WORKER_TIMEOUT_MS);

    signal?.addEventListener('abort', onAbort, { once: true });

    worker!.onmessage = (event: MessageEvent<ExtractionWorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.requestId !== 'number' || msg.requestId !== requestId) return;
      if (msg.ok && isExtractionWorkerDecodedPayload(msg.result)) {
        finish({ ok: true, payload: msg.result, usedWorker: true });
        return;
      }
      if (!msg.ok && msg.error === 'NO_BASE_APK') {
        finish({
          ok: false,
          code: 'NO_BASE_APK',
          message: 'No base APK found inside split container.',
        });
        return;
      }
      finish(runFallback());
    };

    worker!.onerror = () => {
      finish(runFallback());
    };

    try {
      const copy = new Uint8Array(archiveBytes);
      worker!.postMessage({
        task: 'extractArchive',
        requestId,
        containerType,
        archiveBytes: copy,
      });
    } catch {
      finish(runFallback());
    }
  });
}

/**
 * Executes full artifact extraction using the dedicated Web Worker for heavy
 * ZIP decompression and manifest decoding, while preserving all existing safety
 * checks, hashing, IndexedDB persistence, and progress callbacks.
 */
export async function runArtifactExtractionWithWorker(
  project: InspectorProject,
  limits: SecurityLimits,
  onProgress: (percent: number, detail: string) => void,
  signal?: AbortSignal,
): Promise<{ ok: true; report: ExtractionReport } | { ok: false; error: AppError; cancelled?: boolean }> {
  const hooks: ExtractionParserHooks = {
    extractArchive: async (containerType, archiveBytes, abortSignal) => {
      const result = await extractArchiveWithWorker(containerType, archiveBytes, abortSignal);
      if (!result.ok) {
        return { ok: false, error: result.message };
      }
      return {
        ok: true,
        entries: result.payload.entries,
        manifestOverview: result.payload.manifestOverview,
        usedWorker: result.usedWorker,
      };
    },
  };

  return runArtifactExtraction(project, limits, onProgress, signal, hooks);
}
