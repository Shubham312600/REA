/**
 * Shared client for `/api/rebuild-jobs` and verified streaming APK download (Batch 5).
 *
 * Used identically by Build Studio, Chat AI, and Team AI so all three surfaces
 * read and mutate the exact same durable rebuild queue with zero drift.
 */

export type SharedRebuildSurface = 'chat_ai' | 'team_ai' | 'ui';

export interface SharedRebuildArtifactView {
  artifactId: string;
  fileName: string;
  sha256Hex: string;
  byteSize: number;
  signerCertSha256: string | null;
  schemesVerified: string[];
  zipAligned: boolean;
  aligned16Kb: boolean | null;
  unsignedExportExplicit?: boolean;
  splitDeliveryManifest?: Record<string, unknown>;
}

export interface SharedRebuildCheckpointView {
  stage: string;
  status: 'ok' | 'failed' | 'skipped';
  outputSha256Hex: string | null;
  detail: string;
  recordedAtEpochMs: number;
}

export interface SharedRebuildJobView {
  buildId: string;
  projectId: string;
  status: string;
  initiatedBy: SharedRebuildSurface;
  mode: 'clean' | 'incremental';
  targetFormat: 'single_apk' | 'split_apks';
  sourceApkSha256: string;
  signingProfileId: string | null;
  retryCount: number;
  maxRetries: number;
  checkpoints: SharedRebuildCheckpointView[];
  outputArtifact: SharedRebuildArtifactView | null;
  errorCode: string | null;
  errorMessage: string | null;
  releaseDecision: 'NO-GO';
  dispatchOutboxStatus?: string;
  updatedAtEpochMs: number;
}

export const REMOTE_COMPILE_RESOURCES_LABEL =
  'compileResources runs on isolated remote build worker (not on-device Android JVM)';

export interface SharedRebuildClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  getAuthToken?: () => Promise<string | null>;
}

async function buildHeaders(
  opts: SharedRebuildClientOptions,
  extra?: Record<string, string>,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (opts.getAuthToken) {
    const token = await opts.getAuthToken();
    if (token?.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }
  }
  return headers;
}

function resolveUrl(opts: SharedRebuildClientOptions, path: string): string {
  const base = (opts.baseUrl ?? '').trim().replace(/\/+$/, '');
  return `${base}${path}`;
}

export function sanitizeDownloadApkFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'rebuilt.apk';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!cleaned) return 'rebuilt.apk';
  return cleaned.toLowerCase().endsWith('.apk') ? cleaned : `${cleaned}.apk`;
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function listSharedRebuildJobs(
  projectId: string | undefined,
  opts: SharedRebuildClientOptions = {},
): Promise<{ ok: true; builds: SharedRebuildJobView[]; durable: boolean; storageBackend: string } | { ok: false; message: string; status: number }> {
  const f = opts.fetchImpl ?? globalThis.fetch;
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  const headers = await buildHeaders(opts, { Accept: 'application/json' });
  const res = await f(resolveUrl(opts, `/api/rebuild-jobs${qs}`), {
    method: 'GET',
    credentials: 'include',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.ok === false) {
    return {
      ok: false,
      status: res.status,
      message: typeof data.message === 'string' ? data.message : `Failed to load rebuild jobs (HTTP ${res.status}).`,
    };
  }
  return {
    ok: true,
    builds: Array.isArray(data.builds) ? (data.builds as SharedRebuildJobView[]) : [],
    durable: data.durable === true,
    storageBackend: typeof data.storageBackend === 'string' ? data.storageBackend : 'unknown',
  };
}

export async function startSharedRebuildJob(
  input: {
    projectId: string;
    sourceApkSha256: string;
    initiatedBy: SharedRebuildSurface;
    mode?: 'clean' | 'incremental';
    targetFormat?: 'single_apk' | 'split_apks';
    signingProfileId?: string | null;
    idempotencyKey?: string;
    hasResourceEdits?: boolean;
    hasManifestEdits?: boolean;
    hasSmaliEdits?: boolean;
    overlayArtifactId?: string | null;
    edits?: Array<Record<string, unknown>>;
    transformations?: Array<Record<string, unknown>>;
    allowUnsignedOutput?: boolean;
    splitEntries?: Array<Record<string, unknown>>;
    smaliDirRelativePath?: string | null;
  },
  opts: SharedRebuildClientOptions = {},
): Promise<{ ok: true; build: SharedRebuildJobView; deduplicated: boolean } | { ok: false; message: string; status: number }> {
  const f = opts.fetchImpl ?? globalThis.fetch;
  const headers = await buildHeaders(opts, {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await f(resolveUrl(opts, '/api/rebuild-jobs'), {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.ok === false || !data.build) {
    return {
      ok: false,
      status: res.status,
      message: typeof data.message === 'string' ? data.message : `Failed to start rebuild (HTTP ${res.status}).`,
    };
  }
  return {
    ok: true,
    build: data.build as SharedRebuildJobView,
    deduplicated: data.deduplicated === true,
  };
}

export async function cancelSharedRebuildJob(
  buildId: string,
  opts: SharedRebuildClientOptions = {},
): Promise<{ ok: true; build: SharedRebuildJobView } | { ok: false; message: string }> {
  const f = opts.fetchImpl ?? globalThis.fetch;
  const headers = await buildHeaders(opts, { Accept: 'application/json' });
  const res = await f(resolveUrl(opts, `/api/rebuild-jobs/${encodeURIComponent(buildId)}/cancel`), {
    method: 'POST',
    credentials: 'include',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.ok === false || !data.build) {
    return { ok: false, message: typeof data.message === 'string' ? data.message : `Cancel failed (HTTP ${res.status}).` };
  }
  return { ok: true, build: data.build as SharedRebuildJobView };
}

export async function retrySharedRebuildJob(
  buildId: string,
  opts: SharedRebuildClientOptions = {},
): Promise<{ ok: true; build: SharedRebuildJobView } | { ok: false; message: string }> {
  const f = opts.fetchImpl ?? globalThis.fetch;
  const headers = await buildHeaders(opts, { Accept: 'application/json' });
  const res = await f(resolveUrl(opts, `/api/rebuild-jobs/${encodeURIComponent(buildId)}/retry`), {
    method: 'POST',
    credentials: 'include',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || data.ok === false || !data.build) {
    return { ok: false, message: typeof data.message === 'string' ? data.message : `Retry failed (HTTP ${res.status}).` };
  }
  return { ok: true, build: data.build as SharedRebuildJobView };
}

/**
 * Streams a verified APK from `/api/rebuild-jobs/:buildId/download?stream=1`,
 * verifies exact byte length and SHA-256 against the expected artifact digest,
 * and discards bytes cleanly on any mismatch before saving.
 */
export async function downloadVerifiedRebuildApk(
  buildId: string,
  expectedArtifact: Pick<SharedRebuildArtifactView, 'fileName' | 'sha256Hex' | 'byteSize'>,
  opts: SharedRebuildClientOptions & {
    onProgress?: (loadedBytes: number, totalBytes: number | null) => void;
    saveFile?: (fileName: string, bytes: Uint8Array) => void;
  } = {},
): Promise<
  | { ok: true; fileName: string; byteSize: number; sha256Hex: string }
  | { ok: false; code: string; message: string }
> {
  const f = opts.fetchImpl ?? globalThis.fetch;
  const headers = await buildHeaders(opts, {
    Accept: 'application/vnd.android.package-archive, application/octet-stream',
  });
  const res = await f(resolveUrl(opts, `/api/rebuild-jobs/${encodeURIComponent(buildId)}/download?stream=1`), {
    method: 'GET',
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      ok: false,
      code: typeof errJson.code === 'string' ? errJson.code : `HTTP_${res.status}`,
      message:
        typeof errJson.message === 'string'
          ? errJson.message
          : `Verified APK download failed (HTTP ${res.status}).`,
    };
  }

  const expectedHeaderSha = res.headers.get('x-rea-artifact-sha256')?.trim().toLowerCase();
  const expectedSha = expectedArtifact.sha256Hex.trim().toLowerCase();
  if (expectedHeaderSha && expectedHeaderSha !== expectedSha) {
    return {
      ok: false,
      code: 'HEADER_DIGEST_MISMATCH',
      message: 'Server artifact SHA-256 header does not match expected verified build digest.',
    };
  }

  const contentLengthRaw = Number(res.headers.get('content-length') ?? 0);
  const totalBytes = Number.isFinite(contentLengthRaw) && contentLengthRaw > 0 ? contentLengthRaw : expectedArtifact.byteSize || null;

  const chunks: Uint8Array[] = [];
  let loaded = 0;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          loaded += value.byteLength;
          opts.onProgress?.(loaded, totalBytes);
        }
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      return {
        ok: false,
        code: 'STREAM_INTERRUPTED',
        message: err instanceof Error ? err.message : 'APK download stream interrupted.',
      };
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    chunks.push(buf);
    loaded = buf.byteLength;
    opts.onProgress?.(loaded, totalBytes);
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (expectedArtifact.byteSize > 0 && merged.byteLength !== expectedArtifact.byteSize) {
    return {
      ok: false,
      code: 'BYTE_SIZE_MISMATCH',
      message: `Downloaded size (${merged.byteLength}) does not match expected verified size (${expectedArtifact.byteSize}).`,
    };
  }

  const actualSha = await sha256HexBytes(merged);
  if (actualSha !== expectedSha) {
    return {
      ok: false,
      code: 'SHA256_MISMATCH',
      message: 'Downloaded APK SHA-256 verification failed; file discarded.',
    };
  }

  const safeName = sanitizeDownloadApkFileName(expectedArtifact.fileName);
  if (opts.saveFile) {
    opts.saveFile(safeName, merged);
  } else if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const blob = new Blob([merged], { type: 'application/vnd.android.package-archive' });
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = safeName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  }

  return {
    ok: true,
    fileName: safeName,
    byteSize: merged.byteLength,
    sha256Hex: actualSha,
  };
}
