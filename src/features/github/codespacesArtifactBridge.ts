/**
 * Automatic chunked APK upload/download bridge between browser IndexedDB
 * and the authenticated REA server proxy for the Codespace rebuild worker.
 *
 * Security invariants:
 * - Never sends or stores raw Codespace worker bearer tokens in the browser.
 * - Verifies per-chunk SHA-256 on upload and whole-file SHA-256 on both upload finalize and download.
 * - Sanitizes file names to strict safe APK/archive identifiers before upload or local save.
 */

import {
  abortCodespaceUploadClient,
  buildCodespaceAuthHeaders,
  classifyCodespacesFetchError,
  finalizeCodespaceUploadClient,
  getCodespaceArtifactDownloadUrl,
  getCodespaceArtifactMetaClient,
  initCodespaceUploadClient,
  uploadCodespaceChunkClient,
  type CodespaceAuthTokenProvider,
  type CodespacesApiFailure,
  type CodespaceStoredArtifact,
} from './codespacesClient';

export const DEFAULT_CODESPACE_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB (well under 8 MiB worker / 9 MiB proxy limit)
export const MIN_CODESPACE_CHUNK_BYTES = 1024;
export const MAX_CODESPACE_CHUNK_BYTES = 8 * 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ALLOWED_APK_EXTS = new Set(['.apk', '.apks', '.xapk', '.zip']);

export interface ChunkRange {
  index: number;
  start: number;
  end: number;
  byteLength: number;
}

export interface TransferProgress {
  phase: 'hashing' | 'init' | 'uploading' | 'finalizing' | 'downloading' | 'verifying' | 'done';
  bytesTransferred: number;
  totalBytes: number;
  chunkIndex?: number;
  totalChunks?: number;
  percent: number;
}

export type UploadBridgeResult =
  | {
      ok: true;
      artifact: CodespaceStoredArtifact;
      chunkCount: number;
      sha256Hex: string;
    }
  | CodespacesApiFailure;

export type DownloadBridgeResult =
  | {
      ok: true;
      bytes: Uint8Array;
      fileName: string;
      sha256Hex: string;
      byteSize: number;
      contentType: string;
    }
  | CodespacesApiFailure;

export interface BridgeDeps {
  initUpload?: typeof initCodespaceUploadClient;
  uploadChunk?: typeof uploadCodespaceChunkClient;
  finalizeUpload?: typeof finalizeCodespaceUploadClient;
  abortUpload?: typeof abortCodespaceUploadClient;
  getArtifactMeta?: typeof getCodespaceArtifactMetaClient;
  getDownloadUrl?: typeof getCodespaceArtifactDownloadUrl;
  getAuthHeaders?: typeof buildCodespaceAuthHeaders;
  fetchImpl?: typeof fetch;
  maxChunkRetries?: number;
  retryBaseDelayMs?: number;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function computeChunkRanges(
  totalBytes: number,
  chunkSizeBytes: number = DEFAULT_CODESPACE_CHUNK_BYTES,
): ChunkRange[] {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return [];
  const safeTotal = Math.floor(totalBytes);
  const safeChunk = Math.max(
    MIN_CODESPACE_CHUNK_BYTES,
    Math.min(MAX_CODESPACE_CHUNK_BYTES, Math.floor(chunkSizeBytes)),
  );
  const ranges: ChunkRange[] = [];
  let offset = 0;
  let index = 0;
  while (offset < safeTotal) {
    const end = Math.min(offset + safeChunk, safeTotal);
    ranges.push({ index, start: offset, end, byteLength: end - offset });
    offset = end;
    index += 1;
  }
  return ranges;
}

export function sanitizeApkFileName(rawName: string, fallbackStem = 'input'): string {
  const base = (rawName || '').split(/[\\/]/).pop() ?? '';
  const dotIdx = base.lastIndexOf('.');
  const rawExt = dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : '.apk';
  const ext = ALLOWED_APK_EXTS.has(rawExt) ? rawExt : '.apk';
  const rawStem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const cleanedStem = rawStem
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 96);
  const safeStem = cleanedStem || fallbackStem.replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 48) || 'input';
  return `${safeStem}${ext}`;
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digestBuffer =
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer
      : (() => {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          return copy.buffer;
        })();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', digestBuffer);
  const out = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < out.length; i += 1) {
    hex += out[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function parseFileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1].trim());
  } catch {
    return match[1].trim();
  }
}

export async function uploadApkBytesToCodespace(
  input: {
    projectId: string;
    fileName: string;
    bytes: Uint8Array;
    chunkSizeBytes?: number;
    ttlMs?: number;
    signal?: AbortSignal;
    authToken?: string | null;
    getAuthToken?: CodespaceAuthTokenProvider;
    onProgress?: (progress: TransferProgress) => void;
  },
  deps?: BridgeDeps,
): Promise<UploadBridgeResult> {
  const totalBytes = input.bytes.byteLength;
  if (totalBytes === 0) {
    return {
      ok: false,
      code: 'EMPTY_UPLOAD',
      message: 'Cannot upload an empty APK archive.',
      status: 400,
    };
  }

  const initFn = deps?.initUpload ?? initCodespaceUploadClient;
  const chunkFn = deps?.uploadChunk ?? uploadCodespaceChunkClient;
  const finalizeFn = deps?.finalizeUpload ?? finalizeCodespaceUploadClient;
  const abortFn = deps?.abortUpload ?? abortCodespaceUploadClient;
  const maxRetries = Math.max(0, Math.min(3, deps?.maxChunkRetries ?? 2));
  const retryBaseDelayMs = Math.max(0, Math.min(3_000, deps?.retryBaseDelayMs ?? 350));
  const safeFileName = sanitizeApkFileName(input.fileName, input.projectId || 'input');

  input.onProgress?.({
    phase: 'hashing',
    bytesTransferred: 0,
    totalBytes,
    percent: 0,
  });
  const expectedSha256 = await sha256HexBytes(input.bytes);
  let resolvedAuthToken: string | null | undefined = input.authToken;
  if (!resolvedAuthToken && input.getAuthToken) {
    try {
      const raw = await input.getAuthToken();
      resolvedAuthToken = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
    } catch {
      resolvedAuthToken = null;
    }
  }

  const requestedChunkSize = Math.max(
    MIN_CODESPACE_CHUNK_BYTES,
    Math.min(MAX_CODESPACE_CHUNK_BYTES, Math.floor(input.chunkSizeBytes ?? DEFAULT_CODESPACE_CHUNK_BYTES)),
  );

  input.onProgress?.({
    phase: 'init',
    bytesTransferred: 0,
    totalBytes,
    percent: 0,
  });

  const initRes = await initFn({
    projectId: input.projectId.trim(),
    fileName: safeFileName,
    totalBytes,
    expectedSha256,
    chunkSizeBytes: requestedChunkSize,
    signal: input.signal,
    ...(typeof input.ttlMs === 'number' && input.ttlMs > 0 ? { ttlMs: input.ttlMs } : {}),
    ...(resolvedAuthToken ? { authToken: resolvedAuthToken } : {}),
  });
  if (!initRes.ok) return initRes;

  const uploadId = initRes.data.uploadId;
  const cleanupSession = async () => {
    try {
      await abortFn(uploadId, resolvedAuthToken);
    } catch {
      // Best-effort cleanup so failed uploads do not consume quota slots.
    }
  };

  const effectiveChunkSize = Math.max(
    MIN_CODESPACE_CHUNK_BYTES,
    Math.min(MAX_CODESPACE_CHUNK_BYTES, initRes.data.chunkSizeBytes || requestedChunkSize),
  );
  const ranges = computeChunkRanges(totalBytes, effectiveChunkSize);
  let bytesSent = 0;

  for (const range of ranges) {
    if (input.signal?.aborted) {
      await cleanupSession();
      return {
        ok: false,
        code: 'ABORTED',
        message: 'Chunked APK upload was cancelled.',
        status: 0,
      };
    }
    const slice = input.bytes.subarray(range.start, range.end);
    const chunkSha256 = await sha256HexBytes(slice);

    let lastFailure: CodespacesApiFailure | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0) {
        const delayMs = Math.min(3_000, retryBaseDelayMs * 2 ** (attempt - 1));
        const okToRetry = await sleepWithAbort(delayMs, input.signal);
        if (!okToRetry) {
          lastFailure = {
            ok: false,
            code: 'ABORTED',
            message: 'Chunked APK upload was cancelled.',
            status: 0,
          };
          break;
        }
      }
      const res = await chunkFn({
        uploadId,
        chunkIndex: range.index,
        data: slice,
        chunkSha256,
        signal: input.signal,
        ...(resolvedAuthToken ? { authToken: resolvedAuthToken } : {}),
      });
      if (res.ok) {
        lastFailure = null;
        break;
      }
      lastFailure = res;
      // Do not retry cancelled requests or non-transient client errors (4xx except 408/429)
      if (
        res.code === 'ABORTED' ||
        (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)
      ) {
        break;
      }
    }
    if (lastFailure) {
      await cleanupSession();
      return lastFailure;
    }

    bytesSent += range.byteLength;
    input.onProgress?.({
      phase: 'uploading',
      bytesTransferred: bytesSent,
      totalBytes,
      chunkIndex: range.index + 1,
      totalChunks: ranges.length,
      percent: Math.min(99, Math.round((bytesSent / totalBytes) * 100)),
    });
  }

  input.onProgress?.({
    phase: 'finalizing',
    bytesTransferred: totalBytes,
    totalBytes,
    chunkIndex: ranges.length,
    totalChunks: ranges.length,
    percent: 99,
  });

  const finalRes = await finalizeFn(uploadId, resolvedAuthToken, input.signal);
  if (!finalRes.ok) {
    if (finalRes.status !== 409) {
      await cleanupSession();
    }
    return finalRes;
  }

  const actualSha = finalRes.data.sha256Hex.trim().toLowerCase();
  if (actualSha !== expectedSha256) {
    return {
      ok: false,
      code: 'SHA256_MISMATCH',
      message: `Uploaded artifact SHA-256 mismatch (expected ${expectedSha256.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…).`,
      status: 502,
    };
  }

  input.onProgress?.({
    phase: 'done',
    bytesTransferred: totalBytes,
    totalBytes,
    chunkIndex: ranges.length,
    totalChunks: ranges.length,
    percent: 100,
  });

  return {
    ok: true,
    artifact: finalRes.data,
    chunkCount: ranges.length,
    sha256Hex: expectedSha256,
  };
}

export async function downloadAndVerifyCodespaceArtifact(
  input: {
    artifactId: string;
    expectedSha256?: string;
    signal?: AbortSignal;
    authToken?: string | null;
    getAuthToken?: CodespaceAuthTokenProvider;
    onProgress?: (progress: TransferProgress) => void;
  },
  deps?: BridgeDeps,
): Promise<DownloadBridgeResult> {
  const artifactId = input.artifactId.trim();
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(artifactId)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Invalid artifactId.',
      status: 400,
    };
  }
  const cleanExpected = input.expectedSha256?.trim().toLowerCase() ?? '';
  if (cleanExpected && !SHA256_RE.test(cleanExpected)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'expectedSha256 must be a 64-character lowercase hex SHA-256.',
      status: 400,
    };
  }

  let resolvedAuthToken: string | null | undefined = input.authToken;
  if (!resolvedAuthToken && input.getAuthToken) {
    try {
      const raw = await input.getAuthToken();
      resolvedAuthToken = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
    } catch {
      resolvedAuthToken = null;
    }
  }

  const metaFn = deps?.getArtifactMeta ?? getCodespaceArtifactMetaClient;
  const urlFn = deps?.getDownloadUrl ?? getCodespaceArtifactDownloadUrl;
  const headersFn = deps?.getAuthHeaders ?? buildCodespaceAuthHeaders;
  const fetchImpl = deps?.fetchImpl ?? fetch;

  const metaRes = await metaFn(artifactId, resolvedAuthToken);
  const metaSha = metaRes.ok ? metaRes.data.sha256Hex.trim().toLowerCase() : '';
  const metaName = metaRes.ok ? metaRes.data.fileName : `${artifactId}.apk`;
  const totalBytesHint = metaRes.ok ? metaRes.data.byteSize : 0;

  input.onProgress?.({
    phase: 'downloading',
    bytesTransferred: 0,
    totalBytes: totalBytesHint,
    percent: 0,
  });

  let res: Response;
  try {
    res = await fetchImpl(urlFn(artifactId), {
      method: 'GET',
      credentials: 'include',
      headers: headersFn(undefined, resolvedAuthToken),
      signal: input.signal,
    });
  } catch (err) {
    return classifyCodespacesFetchError(err, {
      externalAborted: Boolean(input.signal?.aborted),
    });
  }

  if (!res.ok) {
    let errCode = `HTTP_${res.status}`;
    let errMsg = `Artifact download failed (HTTP ${res.status}).`;
    try {
      const json = (await res.json()) as Record<string, unknown>;
      if (typeof json.code === 'string') errCode = json.code;
      if (typeof json.message === 'string') errMsg = json.message;
    } catch {
      // Non-JSON error body
    }
    return { ok: false, code: errCode, message: errMsg, status: res.status };
  }

  const headerLen = Number(res.headers.get('content-length') ?? '0');
  const totalBytes = totalBytesHint || (Number.isFinite(headerLen) && headerLen > 0 ? headerLen : 0);

  let bytes: Uint8Array;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        parts.push(value);
        received += value.byteLength;
        input.onProgress?.({
          phase: 'downloading',
          bytesTransferred: received,
          totalBytes: totalBytes || received,
          percent: totalBytes > 0 ? Math.min(99, Math.round((received / totalBytes) * 100)) : 0,
        });
      }
    }
    bytes = new Uint8Array(received);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  input.onProgress?.({
    phase: 'verifying',
    bytesTransferred: bytes.byteLength,
    totalBytes: bytes.byteLength,
    percent: 99,
  });

  const actualSha = await sha256HexBytes(bytes);
  const headerSha = res.headers.get('x-artifact-sha256')?.trim().toLowerCase() ?? '';
  if (headerSha && headerSha !== actualSha) {
    return {
      ok: false,
      code: 'SHA256_MISMATCH',
      message: 'Downloaded artifact conflicted with worker X-Artifact-Sha256 header.',
      status: 502,
    };
  }
  if (metaSha && metaSha !== actualSha) {
    return {
      ok: false,
      code: 'SHA256_MISMATCH',
      message: 'Downloaded artifact conflicted with worker artifact metadata SHA-256.',
      status: 502,
    };
  }
  if (cleanExpected && cleanExpected !== actualSha) {
    return {
      ok: false,
      code: 'SHA256_MISMATCH',
      message: `Downloaded artifact SHA-256 mismatch (expected ${cleanExpected.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…).`,
      status: 502,
    };
  }

  const headerName = parseFileNameFromDisposition(res.headers.get('content-disposition'));
  const fileName = sanitizeApkFileName(headerName || metaName, artifactId);
  const contentType =
    res.headers.get('content-type')?.trim() || 'application/vnd.android.package-archive';

  input.onProgress?.({
    phase: 'done',
    bytesTransferred: bytes.byteLength,
    totalBytes: bytes.byteLength,
    percent: 100,
  });

  return {
    ok: true,
    bytes,
    fileName,
    sha256Hex: actualSha,
    byteSize: bytes.byteLength,
    contentType,
  };
}

export function saveBytesAsBrowserDownload(
  bytes: Uint8Array,
  fileName: string,
  contentType = 'application/vnd.android.package-archive',
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: contentType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = sanitizeApkFileName(fileName, 'rebuilt');
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  return true;
}
