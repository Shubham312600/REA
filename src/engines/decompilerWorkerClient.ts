import type {
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
  MappingFileRecord,
  SecurityLimits,
} from '../core/models';
import {
  parseDexFile,
  parseProguardMapping,
  parseResourceTable,
  runDecompilation,
  type ArscDecodeOptions,
  type ArscParseResult,
  type DecompilerParserHooks,
} from './decompilerEngine';

interface WorkerResponse {
  requestId: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface SerializedArscResult {
  entries: ArscParseResult['entries'];
  idLookupEntries: Array<[number, string]>;
  warnings: string[];
  totalScanned: number;
  truncated: boolean;
  nextOffset: number | null;
}

/**
 * Runs ARSC and DEX parsing inside a dedicated module Web Worker when running in a browser,
 * with automatic safe fallback to synchronous parsing on error or in Node test environments.
 */
export interface DecompilationWorkerOptions {
  nativeBuildBridge?: DecompilerParserHooks['nativeBuildBridge'];
  autoEscalateNativeBaksmali?: boolean;
}

export async function runDecompilationWithWorker(
  project: InspectorProject,
  extraction: ExtractionReport,
  activeMapping: MappingFileRecord | null,
  limits: SecurityLimits,
  forceRerun: boolean,
  onProgress: (percent: number, detail: string) => void,
  options?: DecompilationWorkerOptions,
): Promise<DecompilerProjectData> {
  if (typeof Worker === 'undefined' || typeof window === 'undefined') {
    const fallbackHooks: DecompilerParserHooks | undefined = options?.nativeBuildBridge
      ? {
          nativeBuildBridge: options.nativeBuildBridge,
          autoEscalateNativeBaksmali: options.autoEscalateNativeBaksmali,
        }
      : undefined;
    return runDecompilation(project, extraction, activeMapping, limits, forceRerun, onProgress, fallbackHooks);
  }

  let worker: Worker | null = null;
  let nextReqId = 1;
  const pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();

  const teardownWorker = () => {
    if (!worker) return;
    worker.terminate();
    worker = null;
    for (const [, entry] of pending) {
      entry.reject(new Error('WORKER_TERMINATED'));
    }
    pending.clear();
  };

  try {
    worker = new Worker(new URL('./decompilerWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.requestId !== 'number') return;
      const waiter = pending.get(msg.requestId);
      if (!waiter) return;
      pending.delete(msg.requestId);
      if (msg.ok) waiter.resolve(msg.result);
      else waiter.reject(new Error(msg.error ?? 'DECOMPILER_WORKER_ERROR'));
    };
    worker.onerror = () => {
      teardownWorker();
    };
  } catch {
    worker = null;
  }

  const callWorker = <T,>(payload: Record<string, unknown>, fallback: () => T): Promise<T> => {
    if (!worker) return Promise.resolve(fallback());
    const requestId = nextReqId++;
    return new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(requestId)) {
          pending.delete(requestId);
          teardownWorker();
          resolve(fallback());
        }
      }, 30_000);
      pending.set(requestId, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: () => {
          clearTimeout(timer);
          resolve(fallback());
        },
      });
      try {
        worker?.postMessage({ ...payload, requestId });
      } catch {
        clearTimeout(timer);
        pending.delete(requestId);
        resolve(fallback());
      }
    });
  };

  const hooks: DecompilerParserHooks = {
    parseArsc: async (bytes: Uint8Array, options?: ArscDecodeOptions): Promise<ArscParseResult> => {
      const copy = new Uint8Array(bytes);
      const raw = await callWorker<SerializedArscResult | null>(
        { task: 'parseArsc', bytes: copy, options },
        () => null,
      );
      if (!raw || !Array.isArray(raw.entries)) {
        return parseResourceTable(bytes, options);
      }
      return {
        entries: raw.entries,
        idLookup: new Map(raw.idLookupEntries ?? []),
        warnings: raw.warnings ?? [],
        totalScanned: raw.totalScanned ?? raw.entries.length,
        truncated: Boolean(raw.truncated),
        nextOffset: raw.nextOffset ?? null,
      };
    },
    parseDex: async (fileName: string, bytes: Uint8Array, mappingRawText: string | null) => {
      const copy = new Uint8Array(bytes);
      const raw = await callWorker<ReturnType<typeof parseDexFile> | null>(
        { task: 'parseDex', fileName, bytes: copy, mappingRawText },
        () => null,
      );
      if (!raw || !Array.isArray(raw.classes)) {
        const mapping = mappingRawText ? parseProguardMapping(mappingRawText) : null;
        return parseDexFile(fileName, bytes, mapping);
      }
      return raw;
    },
    ...(options?.nativeBuildBridge
      ? {
          nativeBuildBridge: options.nativeBuildBridge,
          autoEscalateNativeBaksmali: options.autoEscalateNativeBaksmali,
        }
      : {}),
  };

  try {
    return await runDecompilation(project, extraction, activeMapping, limits, forceRerun, onProgress, hooks);
  } finally {
    teardownWorker();
  }
}
