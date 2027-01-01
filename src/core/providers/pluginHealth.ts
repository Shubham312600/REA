import type {
  CapabilityHealth,
  CapabilityState,
  PluginHealthProbeResponse,
  PluginHealthRegistrySnapshot,
  ReaNativePluginId,
} from './providerContracts';

export const REA_NATIVE_PLUGIN_IDS: readonly ReaNativePluginId[] = [
  'ReaCapabilities',
  'ReaDocumentPicker',
  'ReaWorkspace',
  'ReaPackageInstaller',
  'ReaInstalledApps',
  'ReaDiagnostics',
  'ReaApkBuilder',
  'ReaGoogleAuth',
  'ReaShizuku',
  'ReaScreenCapture',
] as const;

export const DEFAULT_PLUGIN_HEALTH_TIMEOUT_MS = 3000;
export const DEFAULT_PLUGIN_HEALTH_STALE_MS = 60_000;
export const EXPECTED_PLUGIN_CONTRACT_VERSION = 1;
export const EXPECTED_PLUGIN_CONTRACT_VERSIONS: Readonly<Record<ReaNativePluginId, number>> = {
  ReaCapabilities: 1,
  ReaDocumentPicker: 1,
  ReaWorkspace: 1,
  ReaPackageInstaller: 1,
  ReaInstalledApps: 1,
  ReaDiagnostics: 1,
  ReaApkBuilder: 4,
  ReaGoogleAuth: 1,
  ReaShizuku: 1,
  ReaScreenCapture: 1,
};

const VALID_STATES: ReadonlySet<CapabilityState> = new Set<CapabilityState>([
  'READY',
  'DEGRADED',
  'UNAVAILABLE',
  'PERMISSION_REQUIRED',
  'UNSUPPORTED_PLATFORM',
  'CHECKING',
  'ERROR',
]);

export type PluginProbeFn = (timeoutMs: number) => Promise<PluginHealthProbeResponse>;

function sanitizeMessage(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 240) : fallback;
}

function classifyPluginError(err: unknown): {
  state: CapabilityState;
  reasonCode: string;
  safeMessage: string;
} {
  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '').toUpperCase()
      : '';
  const msg = sanitizeMessage(
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
      ? (err as { message?: unknown }).message
      : '',
    'Plugin health check failed.',
  );
  const upperMsg = msg.toUpperCase();

  if (rawCode === 'TIMEOUT' || upperMsg.includes('TIMED OUT')) {
    return { state: 'ERROR', reasonCode: 'TIMEOUT', safeMessage: msg };
  }
  if (rawCode === 'PERMISSION_DENIED') {
    return { state: 'PERMISSION_REQUIRED', reasonCode: 'PERMISSION_DENIED', safeMessage: msg };
  }
  if (
    rawCode === 'UNIMPLEMENTED' ||
    upperMsg.includes('NOT IMPLEMENTED') ||
    upperMsg.includes('NOT REGISTERED') ||
    upperMsg.includes('PLUGIN NOT FOUND') ||
    upperMsg.includes('BRIDGE_UNAVAILABLE')
  ) {
    return { state: 'UNAVAILABLE', reasonCode: rawCode || 'PLUGIN_UNAVAILABLE', safeMessage: msg };
  }
  return { state: 'ERROR', reasonCode: rawCode || 'HEALTH_CHECK_ERROR', safeMessage: msg };
}

function withProbeTimeout<T>(promise: Promise<T>, timeoutMs: number, pluginId: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${pluginId} health check timed out after ${timeoutMs} ms.`) as Error & {
        code?: string;
      };
      err.code = 'TIMEOUT';
      reject(err);
    }, Math.max(100, timeoutMs));

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export function createBrowserUnavailableHealth(
  pluginId: ReaNativePluginId,
  nowMs = Date.now(),
): CapabilityHealth {
  return {
    id: pluginId,
    state: 'UNSUPPORTED_PLATFORM',
    checkedAt: new Date(nowMs).toISOString(),
    checkedAtEpochMs: nowMs,
    durationMs: 0,
    pluginVersion: null,
    contractVersion: null,
    reasonCode: 'BROWSER_ONLY',
    safeMessage: `${pluginId} requires the Capacitor Android runtime and is unavailable in a web browser.`,
    supportedOperations: [],
  };
}

export function createBrowserUnavailableRegistry(nowMs = Date.now()): PluginHealthRegistrySnapshot {
  const plugins = {} as Record<ReaNativePluginId, CapabilityHealth>;
  for (const id of REA_NATIVE_PLUGIN_IDS) {
    plugins[id] = createBrowserUnavailableHealth(id, nowMs);
  }
  return {
    platform: 'web',
    activeEngine: 'BROWSER_ONLY',
    contractVersion: EXPECTED_PLUGIN_CONTRACT_VERSION,
    checkedAtEpochMs: nowMs,
    staleAfterMs: DEFAULT_PLUGIN_HEALTH_STALE_MS,
    plugins,
  };
}

export function isPluginHealthStale(
  health: CapabilityHealth | null | undefined,
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_PLUGIN_HEALTH_STALE_MS,
): boolean {
  if (!health || health.checkedAtEpochMs === null) return true;
  return nowMs - health.checkedAtEpochMs >= staleAfterMs;
}

export async function probeSinglePlugin(
  pluginId: ReaNativePluginId,
  probeFn: PluginProbeFn | undefined,
  options: {
    timeoutMs?: number;
    expectedContractVersion?: number;
    now?: () => number;
  } = {},
): Promise<CapabilityHealth> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PLUGIN_HEALTH_TIMEOUT_MS;
  const expectedContract =
    options.expectedContractVersion ?? EXPECTED_PLUGIN_CONTRACT_VERSIONS[pluginId];
  const now = options.now ?? Date.now;
  const startedAt = now();

  if (typeof probeFn !== 'function') {
    const finishedAt = now();
    return {
      id: pluginId,
      state: 'UNAVAILABLE',
      checkedAt: new Date(finishedAt).toISOString(),
      checkedAtEpochMs: finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
      pluginVersion: null,
      contractVersion: null,
      reasonCode: 'PLUGIN_NOT_REGISTERED',
      safeMessage: `${pluginId} is not registered in this native build.`,
      supportedOperations: [],
    };
  }

  try {
    const raw = await withProbeTimeout(probeFn(timeoutMs), timeoutMs, pluginId);
    const finishedAt = now();
    const durationMs = Math.max(0, finishedAt - startedAt);

    if (!raw || typeof raw !== 'object') {
      return {
        id: pluginId,
        state: 'ERROR',
        checkedAt: new Date(finishedAt).toISOString(),
        checkedAtEpochMs: finishedAt,
        durationMs,
        pluginVersion: null,
        contractVersion: null,
        reasonCode: 'MALFORMED_HEALTH_RESPONSE',
        safeMessage: `${pluginId} returned a malformed health response.`,
        supportedOperations: [],
      };
    }

    if (raw.pluginId && raw.pluginId !== pluginId) {
      return {
        id: pluginId,
        state: 'ERROR',
        checkedAt: new Date(finishedAt).toISOString(),
        checkedAtEpochMs: finishedAt,
        durationMs,
        pluginVersion: typeof raw.pluginVersion === 'string' ? raw.pluginVersion : null,
        contractVersion: typeof raw.contractVersion === 'number' ? raw.contractVersion : null,
        reasonCode: 'PLUGIN_ID_MISMATCH',
        safeMessage: `${pluginId} responded with mismatched plugin identifier.`,
        supportedOperations: [],
      };
    }

    if (raw.contractVersion !== expectedContract) {
      return {
        id: pluginId,
        state: 'ERROR',
        checkedAt: new Date(finishedAt).toISOString(),
        checkedAtEpochMs: finishedAt,
        durationMs,
        pluginVersion: typeof raw.pluginVersion === 'string' ? raw.pluginVersion : null,
        contractVersion: typeof raw.contractVersion === 'number' ? raw.contractVersion : null,
        reasonCode: 'CONTRACT_VERSION_MISMATCH',
        safeMessage: `${pluginId} contract v${String(raw.contractVersion ?? 'unknown')} does not match expected v${expectedContract}.`,
        supportedOperations: [],
      };
    }

    const state: CapabilityState = VALID_STATES.has(raw.state) ? raw.state : 'ERROR';
    const supportedOperations = Array.isArray(raw.supportedOperations)
      ? raw.supportedOperations.filter((op): op is string => typeof op === 'string').slice(0, 24)
      : [];

    return {
      id: pluginId,
      state,
      checkedAt: new Date(finishedAt).toISOString(),
      checkedAtEpochMs: finishedAt,
      durationMs,
      pluginVersion: typeof raw.pluginVersion === 'string' ? raw.pluginVersion.slice(0, 32) : null,
      contractVersion: raw.contractVersion,
      reasonCode: typeof raw.reasonCode === 'string' ? raw.reasonCode.slice(0, 64) : undefined,
      safeMessage: sanitizeMessage(raw.safeMessage, `${pluginId} reported ${state}.`),
      supportedOperations,
    };
  } catch (err) {
    const finishedAt = now();
    const classified = classifyPluginError(err);
    return {
      id: pluginId,
      state: classified.state,
      checkedAt: new Date(finishedAt).toISOString(),
      checkedAtEpochMs: finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
      pluginVersion: null,
      contractVersion: null,
      reasonCode: classified.reasonCode,
      safeMessage: classified.safeMessage,
      supportedOperations: [],
    };
  }
}

export async function probeAllNativePlugins(
  probes: Partial<Record<ReaNativePluginId, PluginProbeFn>>,
  options: {
    timeoutMs?: number;
    staleAfterMs?: number;
    expectedContractVersion?: number;
    now?: () => number;
  } = {},
): Promise<PluginHealthRegistrySnapshot> {
  const now = options.now ?? Date.now;
  const results = await Promise.all(
    REA_NATIVE_PLUGIN_IDS.map((id) => probeSinglePlugin(id, probes[id], options)),
  );
  const plugins = {} as Record<ReaNativePluginId, CapabilityHealth>;
  for (const health of results) {
    plugins[health.id] = health;
  }
  return {
    platform: 'android',
    activeEngine: 'NATIVE_ANDROID_HOST',
    contractVersion: options.expectedContractVersion ?? EXPECTED_PLUGIN_CONTRACT_VERSION,
    checkedAtEpochMs: now(),
    staleAfterMs: options.staleAfterMs ?? DEFAULT_PLUGIN_HEALTH_STALE_MS,
    plugins,
  };
}

export function mergeSinglePluginHealth(
  snapshot: PluginHealthRegistrySnapshot,
  updated: CapabilityHealth,
): PluginHealthRegistrySnapshot {
  return {
    ...snapshot,
    checkedAtEpochMs: updated.checkedAtEpochMs ?? snapshot.checkedAtEpochMs,
    plugins: {
      ...snapshot.plugins,
      [updated.id]: updated,
    },
  };
}

export function summarizePluginHealth(snapshot: PluginHealthRegistrySnapshot | null): {
  ready: number;
  degraded: number;
  permissionRequired: number;
  unavailable: number;
  error: number;
  total: number;
} {
  if (!snapshot) {
    return { ready: 0, degraded: 0, permissionRequired: 0, unavailable: 0, error: 0, total: REA_NATIVE_PLUGIN_IDS.length };
  }
  let ready = 0;
  let degraded = 0;
  let permissionRequired = 0;
  let unavailable = 0;
  let error = 0;
  for (const id of REA_NATIVE_PLUGIN_IDS) {
    const state = snapshot.plugins[id]?.state ?? 'UNAVAILABLE';
    if (state === 'READY') ready += 1;
    else if (state === 'DEGRADED') degraded += 1;
    else if (state === 'PERMISSION_REQUIRED') permissionRequired += 1;
    else if (state === 'ERROR') error += 1;
    else unavailable += 1;
  }
  return { ready, degraded, permissionRequired, unavailable, error, total: REA_NATIVE_PLUGIN_IDS.length };
}
