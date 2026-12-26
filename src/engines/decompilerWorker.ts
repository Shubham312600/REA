import {
  parseDexFile,
  parseProguardMapping,
  parseResourceTable,
  type ArscDecodeOptions,
} from './decompilerEngine';

type WorkerRequest =
  | {
      task: 'parseArsc';
      requestId: number;
      bytes: Uint8Array;
      options?: ArscDecodeOptions;
    }
  | {
      task: 'parseDex';
      requestId: number;
      fileName: string;
      bytes: Uint8Array;
      mappingRawText: string | null;
    };

function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<WorkerRequest>;
  if (typeof v.requestId !== 'number' || !Number.isFinite(v.requestId)) return false;
  if (v.task === 'parseArsc') return v.bytes instanceof Uint8Array;
  if (v.task === 'parseDex') return typeof v.fileName === 'string' && v.bytes instanceof Uint8Array;
  return false;
}

self.onmessage = (event: MessageEvent<unknown>) => {
  if (!isWorkerRequest(event.data)) {
    const reqId =
      event.data && typeof event.data === 'object' && 'requestId' in event.data && typeof event.data.requestId === 'number'
        ? event.data.requestId
        : -1;
    self.postMessage({ requestId: reqId, ok: false, error: 'INVALID_DECOMPILER_WORKER_REQUEST' });
    return;
  }

  const req = event.data;
  try {
    if (req.task === 'parseArsc') {
      const parsed = parseResourceTable(req.bytes, req.options);
      // Map is structured-cloneable in modern browsers/WebViews, serialize entries array for broadest compatibility.
      self.postMessage({
        requestId: req.requestId,
        ok: true,
        result: {
          entries: parsed.entries,
          idLookupEntries: Array.from(parsed.idLookup.entries()),
          warnings: parsed.warnings,
          totalScanned: parsed.totalScanned,
          truncated: parsed.truncated,
          nextOffset: parsed.nextOffset,
        },
      });
      return;
    }

    const mapping = req.mappingRawText ? parseProguardMapping(req.mappingRawText) : null;
    const parsed = parseDexFile(req.fileName, req.bytes, mapping);
    self.postMessage({ requestId: req.requestId, ok: true, result: parsed });
  } catch (err) {
    self.postMessage({
      requestId: req.requestId,
      ok: false,
      error: err instanceof Error ? err.message : 'DECOMPILER_WORKER_FAILED',
    });
  }
};
