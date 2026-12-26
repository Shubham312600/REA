import {
  EMULATOR_PROTOCOL_VERSION,
  buildEmulatorWsUrl,
  containsForbiddenEmulatorKey,
  validateEmulatorHostUrl,
  type EmulatorCapabilities,
  type EmulatorHostProfile,
  type EmulatorInputEvent,
  type EmulatorLogcatEntry,
  type EmulatorSessionRecord,
} from './emulatorContracts';
import { emulatorSessionStore } from './emulatorSessionStore';

export type EmulatorClientResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; status: number; message: string };

export interface EmulatorRequestOptions {
  timeoutMs?: number;
  allowPrivateLanHttp?: boolean;
  ownerId?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function redactToken(text: string, token: string | null): string {
  if (!token) return text;
  return text.split(token).join('[REDACTED]');
}

async function gatewayFetch<T>(
  baseUrl: string,
  path: string,
  authToken: string | null,
  init: RequestInit & { timeoutMs?: number; allowPrivateLanHttp?: boolean; ownerId?: string } = {},
): Promise<EmulatorClientResult<T>> {
  const urlCheck = validateEmulatorHostUrl(baseUrl, { allowPrivateLanHttp: init.allowPrivateLanHttp });
  if (!urlCheck.ok) {
    return { ok: false, code: urlCheck.code, status: 0, message: urlCheck.message };
  }
  const headers = new Headers(init.headers ?? {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (init.ownerId) {
    headers.set('X-Owner-Id', init.ownerId);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(`${urlCheck.normalizedUrl}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const code = typeof parsed?.code === 'string' ? parsed.code : `HTTP_${res.status}`;
      const rawMsg = typeof parsed?.message === 'string' ? parsed.message : `Gateway request failed (HTTP ${res.status}).`;
      return { ok: false, code, status: res.status, message: redactToken(rawMsg, authToken) };
    }
    const payload = parsed && 'data' in parsed ? parsed.data : parsed;
    return { ok: true, data: payload as T };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const rawMsg = isAbort
      ? 'Request timed out waiting for the emulator gateway.'
      : err instanceof Error
        ? err.message
        : 'Unable to reach emulator gateway.';
    return {
      ok: false,
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      status: 0,
      message: redactToken(rawMsg, authToken),
    };
  } finally {
    clearTimeout(timer);
  }
}

function getActiveConnection(): EmulatorClientResult<{ baseUrl: string; token: string }> {
  const snap = emulatorSessionStore.getSnapshot();
  const token = emulatorSessionStore.getAuthToken();
  if (!snap.host || !token) {
    return {
      ok: false,
      code: 'NOT_CONNECTED',
      status: 0,
      message: 'Connect and pair an emulator gateway host first.',
    };
  }
  return { ok: true, data: { baseUrl: snap.host.baseUrl, token } };
}

/** Validates gateway reachability, token, and protocol version without persisting credentials. */
export async function probeEmulatorCapabilities(
  baseUrl: string,
  authToken: string,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<{ normalizedUrl: string; isTls: boolean; capabilities: EmulatorCapabilities }>> {
  const urlCheck = validateEmulatorHostUrl(baseUrl, { allowPrivateLanHttp: options.allowPrivateLanHttp });
  if (!urlCheck.ok) {
    return { ok: false, code: urlCheck.code, status: 0, message: urlCheck.message };
  }
  const cleanToken = authToken.trim();
  if (!cleanToken) {
    return { ok: false, code: 'MISSING_TOKEN', status: 0, message: 'Enter a gateway pairing token.' };
  }
  const res = await gatewayFetch<EmulatorCapabilities>(urlCheck.normalizedUrl, '/v1/capabilities', cleanToken, {
    method: 'GET',
    timeoutMs: options.timeoutMs,
    allowPrivateLanHttp: options.allowPrivateLanHttp,
    ownerId: options.ownerId,
  });
  if (!res.ok) return res;
  if (res.data.protocolVersion !== EMULATOR_PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'PROTOCOL_MISMATCH',
      status: 409,
      message: `Gateway protocol v${res.data.protocolVersion} does not match client v${EMULATOR_PROTOCOL_VERSION}.`,
    };
  }
  return {
    ok: true,
    data: { normalizedUrl: urlCheck.normalizedUrl, isTls: urlCheck.isTls, capabilities: res.data },
  };
}

/** Probes the host and stores non-secret metadata + in-memory Bearer token in emulatorSessionStore. */
export async function connectEmulatorHost(
  label: string,
  baseUrl: string,
  authToken: string,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<EmulatorHostProfile>> {
  const probe = await probeEmulatorCapabilities(baseUrl, authToken, options);
  if (!probe.ok) return probe;
  const host: EmulatorHostProfile = {
    hostId: `host_${probe.data.normalizedUrl}`,
    label: label.trim() || 'Self-Hosted Docker Emulator',
    baseUrl: probe.data.normalizedUrl,
    isTls: probe.data.isTls,
    capabilities: probe.data.capabilities,
    connectedAtEpochMs: Date.now(),
  };
  emulatorSessionStore.setConnectedHost(host, authToken.trim());
  return { ok: true, data: host };
}

export function disconnectEmulatorHost(): void {
  emulatorSessionStore.disconnect();
}

export async function createEmulatorSession(
  input: { projectId?: string; autoReinstallOnSave?: boolean } = {},
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<EmulatorSessionRecord>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const res = await gatewayFetch<EmulatorSessionRecord>(conn.data.baseUrl, '/v1/sessions', conn.data.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    ...options,
  });
  if (res.ok) emulatorSessionStore.setSession(res.data);
  return res;
}

export async function bootEmulatorSession(
  sessionId: string,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<EmulatorSessionRecord>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const res = await gatewayFetch<EmulatorSessionRecord>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/boot`,
    conn.data.token,
    { method: 'POST', ...options },
  );
  if (res.ok) emulatorSessionStore.setSession(res.data);
  return res;
}

export async function uploadAndInstallEmulatorApk(
  sessionId: string,
  input: { fileName: string; apkBytes: ArrayBuffer | Uint8Array; expectedSha256Hex?: string },
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<{ session: EmulatorSessionRecord; sha256Hex: string; packageName: string | null }>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const bodyBytes =
    input.apkBytes instanceof Uint8Array
      ? new Uint8Array(input.apkBytes)
      : new Uint8Array(input.apkBytes);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Apk-Filename': input.fileName,
  };
  if (input.expectedSha256Hex) {
    headers['X-Apk-Sha256'] = input.expectedSha256Hex;
  }
  const res = await gatewayFetch<{ session: EmulatorSessionRecord; sha256Hex: string; packageName: string | null }>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/apk`,
    conn.data.token,
    { method: 'POST', headers, body: bodyBytes, ...options },
  );
  if (res.ok) emulatorSessionStore.setSession(res.data.session);
  return res;
}

export async function launchEmulatorPackage(
  sessionId: string,
  input: { packageName: string; activity?: string | null },
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<EmulatorSessionRecord>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const res = await gatewayFetch<EmulatorSessionRecord>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/launch`,
    conn.data.token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      ...options,
    },
  );
  if (res.ok) emulatorSessionStore.setSession(res.data);
  return res;
}

export async function sendEmulatorInputEvent(
  sessionId: string,
  event: EmulatorInputEvent,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<EmulatorInputEvent>> {
  const forbidden = containsForbiddenEmulatorKey(event);
  if (forbidden) {
    return { ok: false, code: 'FORBIDDEN_FIELD', status: 0, message: `Blocked forbidden field "${forbidden}".` };
  }
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  return gatewayFetch<EmulatorInputEvent>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/input`,
    conn.data.token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      ...options,
    },
  );
}

export async function fetchEmulatorLogcat(
  sessionId: string,
  afterSeq = 0,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<{ entries: EmulatorLogcatEntry[]; latestSeq: number }>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  return gatewayFetch<{ entries: EmulatorLogcatEntry[]; latestSeq: number }>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/logcat?afterSeq=${encodeURIComponent(String(afterSeq))}`,
    conn.data.token,
    { method: 'GET', ...options },
  );
}

export async function captureEmulatorScreenshot(
  sessionId: string,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<{ pngBytes: Uint8Array; captureId: string | null; sha256Hex: string | null }>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const urlCheck = validateEmulatorHostUrl(conn.data.baseUrl, { allowPrivateLanHttp: options.allowPrivateLanHttp });
  if (!urlCheck.ok) return { ok: false, code: urlCheck.code, status: 0, message: urlCheck.message };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${conn.data.token}` };
    if (options.ownerId) headers['X-Owner-Id'] = options.ownerId;
    const res = await fetch(`${urlCheck.normalizedUrl}/v1/sessions/${encodeURIComponent(sessionId)}/screenshot`, {
      method: 'POST',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, code: `HTTP_${res.status}`, status: res.status, message: `Screenshot failed (HTTP ${res.status}).` };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    return {
      ok: true,
      data: {
        pngBytes: buf,
        captureId: res.headers.get('X-Capture-Id'),
        sha256Hex: res.headers.get('X-Capture-Sha256'),
      },
    };
  } catch (err) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      status: 0,
      message: redactToken(err instanceof Error ? err.message : 'Screenshot request failed.', conn.data.token),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function requestEmulatorWsTicket(
  sessionId: string,
  channel: 'stream' | 'logcat',
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<{ wsUrl: string; expiresAtMs: number }>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const res = await gatewayFetch<{ ticket: string; expiresAtMs: number }>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/ws-ticket`,
    conn.data.token,
    { method: 'POST', ...options },
  );
  if (!res.ok) return res;
  const wsUrl = `${buildEmulatorWsUrl(conn.data.baseUrl, `/v1/sessions/${encodeURIComponent(sessionId)}/${channel}`)}?ticket=${encodeURIComponent(res.data.ticket)}`;
  return { ok: true, data: { wsUrl, expiresAtMs: res.data.expiresAtMs } };
}

export async function recordEmulatorCaptureMeta(
  sessionId: string,
  input: {
    kind: 'screenshot' | 'recording';
    byteSize: number;
    sha256Hex: string;
    durationMs?: number | null;
    width?: number | null;
    height?: number | null;
  },
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<import('./emulatorContracts').EmulatorCaptureRecord>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  return gatewayFetch<import('./emulatorContracts').EmulatorCaptureRecord>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/captures`,
    conn.data.token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      ...options,
    },
  );
}

export async function stopEmulatorSession(
  sessionId: string,
  wipeData = false,
  options: EmulatorRequestOptions = {},
): Promise<EmulatorClientResult<EmulatorSessionRecord>> {
  const conn = getActiveConnection();
  if (!conn.ok) return conn;
  const action = wipeData ? 'wipe' : 'stop';
  const res = await gatewayFetch<EmulatorSessionRecord>(
    conn.data.baseUrl,
    `/v1/sessions/${encodeURIComponent(sessionId)}/${action}`,
    conn.data.token,
    { method: 'POST', ...options },
  );
  if (res.ok) emulatorSessionStore.setSession(res.data);
  return res;
}
