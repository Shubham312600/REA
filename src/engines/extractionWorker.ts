import {
  extractAndDecodeArchive,
  isExtractionWorkerRequest,
} from './extractionWorkerHelpers';

self.onmessage = (event: MessageEvent<unknown>) => {
  if (!isExtractionWorkerRequest(event.data)) {
    const reqId =
      event.data &&
      typeof event.data === 'object' &&
      'requestId' in event.data &&
      typeof event.data.requestId === 'number'
        ? event.data.requestId
        : -1;
    self.postMessage({
      requestId: reqId,
      ok: false,
      error: 'INVALID_EXTRACTION_WORKER_REQUEST',
    });
    return;
  }

  const req = event.data;
  try {
    const decoded = extractAndDecodeArchive(req.containerType, req.archiveBytes);
    if (!decoded.ok) {
      self.postMessage({
        requestId: req.requestId,
        ok: false,
        error: decoded.code,
      });
      return;
    }

    self.postMessage({
      requestId: req.requestId,
      ok: true,
      result: decoded.payload,
    });
  } catch (err) {
    self.postMessage({
      requestId: req.requestId,
      ok: false,
      error: err instanceof Error ? err.message : 'EXTRACTION_WORKER_FAILED',
    });
  }
};
