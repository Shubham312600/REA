import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NativeBridgeError } from '../nativeBridge';
import { browserProvider } from './browserProvider';
import {
  createBrowserUnavailableHealth,
  createBrowserUnavailableRegistry,
  DEFAULT_PLUGIN_HEALTH_TIMEOUT_MS,
  probeAllNativePlugins,
  probeSinglePlugin,
  type PluginProbeFn,
} from './pluginHealth';
import type {
  ActiveInstallSessionInfo,
  CommitInstallSessionOptions,
  InstallSessionStatusSnapshot,
  InstallerCapabilitiesSnapshot,
  InstallerOperationDiagnostic,
  LaunchInstalledPackageResult,
  NativeCapabilityHandshake,
  NativeDiagnosticsSnapshot,
  NativeJournalRecoveryResult,
  NativeQuarantineEntry,
  PackageInstallCommitResult,
  PackageInstallVerification,
  PersistedUriGrant,
  PluginHealthProbeResponse,
  ProviderResult,
  ReaNativePluginId,
  ReaNativeProvider,
  SafPickResult,
  StageDocumentRequest,
  StageDocumentResult,
  VisibleInstalledApp,
  WorkspaceStorageSnapshot,
} from './providerContracts';

interface ReaCapabilitiesNativePlugin {
  getCapabilitySnapshot(): Promise<{
    protocolVersion: number;
    activeEngine: string;
    platform: string;
    manufacturer: string;
    model: string;
    sdkInt: number;
    release: string;
    supportedAbis: string[];
    appPackage: string;
    appVersionName: string;
    appVersionCode: number;
    canRequestPackageInstalls: boolean;
    internalAvailableBytes: number;
    internalTotalBytes: number;
    registeredPlugins: string[];
  }>;
}

interface ReaDocumentPickerNativePlugin {
  pickDocument(opts: { mimeTypes?: string[]; persistGrant?: boolean }): Promise<SafPickResult>;
  listPersistedGrants(): Promise<{ grants: PersistedUriGrant[] }>;
  releasePersistedGrant(opts: { uri: string }): Promise<{ released: boolean }>;
}

interface ReaWorkspaceNativePlugin {
  getStorageStatus(): Promise<WorkspaceStorageSnapshot>;
  stageDocument(opts: StageDocumentRequest): Promise<StageDocumentResult>;
  cancelStage(opts: { operationId: string }): Promise<{ cancellationRequested: boolean; operationId: string }>;
  recoverWorkspaceJournal(): Promise<NativeJournalRecoveryResult>;
  listQuarantineEntries(): Promise<{ entries: NativeQuarantineEntry[] }>;
  deleteProjectScoped(opts: { projectId: string }): Promise<{ projectId: string; deleted: boolean }>;
}

interface ReaPackageInstallerNativePlugin {
  openUnknownSourcesSettings(): Promise<{ opened: boolean }>;
  commitWorkspaceInstallSession(opts: {
    apkRelativePaths: string[];
    projectId?: string;
    expectedSha256s?: Record<string, string>;
  }): Promise<PackageInstallCommitResult>;
  getInstallSessionStatus(opts: {
    sessionId: number;
  }): Promise<InstallSessionStatusSnapshot>;
  launchPendingConfirmation(opts: {
    sessionId: number;
  }): Promise<{ sessionId: number; launched: boolean; reason?: string }>;
  abandonInstallSession(opts: {
    sessionId: number;
  }): Promise<{ sessionId: number; abandoned: boolean; note?: string }>;
  listActiveSessions(): Promise<{ sessions: ActiveInstallSessionInfo[] }>;
  addListener?(
    eventName: 'installStatus',
    listenerFunc: (event: InstallSessionStatusSnapshot) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  verifyInstalledPackage(opts: { packageName: string }): Promise<PackageInstallVerification>;
  launchInstalledPackage(opts: { packageName: string; activityName?: string }): Promise<LaunchInstalledPackageResult>;
  getCapabilities(): Promise<InstallerCapabilitiesSnapshot>;
  getLastOperationDiagnostics(): Promise<InstallerOperationDiagnostic>;
}

interface ReaInstalledAppsNativePlugin {
  listVisibleApps(): Promise<{ apps: VisibleInstalledApp[]; visibilityNote: string }>;
  openAppDetails(opts: { packageName: string }): Promise<{ opened: boolean }>;
  launchApp(opts: { packageName: string }): Promise<{ launched: boolean }>;
  requestUninstall(opts: { packageName: string }): Promise<{ requestedSystemPrompt: boolean }>;
}

interface ReaDiagnosticsNativePlugin {
  getNativeDiagnosticsSnapshot(): Promise<NativeDiagnosticsSnapshot>;
  checkHealth(): Promise<PluginHealthProbeResponse>;
}

interface HealthCheckableNativePlugin {
  checkHealth(): Promise<PluginHealthProbeResponse>;
}

const DEFAULT_TIMEOUT_MS = 6000;

function makeRequestId(): string {
  return `an_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
}

function isCapacitorAndroidRuntime(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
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

function mapPluginError(err: unknown): NativeBridgeError {
  const codeRaw =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const msgRaw =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message ?? 'Native plugin call failed.')
      : 'Native plugin call failed.';

  let code: NativeBridgeError['code'] = 'BRIDGE_UNAVAILABLE';
  if (codeRaw === 'PERMISSION_DENIED') code = 'PERMISSION_DENIED';
  else if (codeRaw === 'URI_GRANT_REVOKED') code = 'URI_GRANT_REVOKED';
  else if (codeRaw === 'INVALID_INPUT') code = 'MALFORMED_MESSAGE';
  else if (codeRaw === 'UNTRUSTED_ORIGIN') code = 'UNTRUSTED_ORIGIN';
  else if (codeRaw === 'PAYLOAD_TOO_LARGE') code = 'PAYLOAD_TOO_LARGE';
  else if (codeRaw === 'COMMAND_NOT_ALLOWED') code = 'COMMAND_NOT_ALLOWED';

  return {
    ok: false,
    code,
    message: msgRaw.slice(0, 240),
  };
}

async function invokeSafe<T>(
  label: string,
  fn: () => Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ProviderResult<T>> {
  const requestId = makeRequestId();
  if (!isCapacitorAndroidRuntime()) {
    return {
      ok: false,
      evidenceType: 'UNAVAILABLE',
      requestId,
      error: {
        ok: false,
        code: 'BRIDGE_UNAVAILABLE',
        message: `${label} requires the Capacitor Android runtime.`,
      },
    };
  }
  try {
    const data = await withTimeout(fn(), timeoutMs, label);
    return { ok: true, data, evidenceType: 'OBSERVED_DEVICE', requestId };
  } catch (err) {
    return { ok: false, error: mapPluginError(err), evidenceType: 'UNAVAILABLE', requestId };
  }
}

function getCapabilitiesPlugin(): ReaCapabilitiesNativePlugin {
  return registerPlugin<ReaCapabilitiesNativePlugin>('ReaCapabilities');
}
function getPickerPlugin(): ReaDocumentPickerNativePlugin {
  return registerPlugin<ReaDocumentPickerNativePlugin>('ReaDocumentPicker');
}
function getWorkspacePlugin(): ReaWorkspaceNativePlugin {
  return registerPlugin<ReaWorkspaceNativePlugin>('ReaWorkspace');
}
function getInstallerPlugin(): ReaPackageInstallerNativePlugin {
  return registerPlugin<ReaPackageInstallerNativePlugin>('ReaPackageInstaller');
}
function getInstalledAppsPlugin(): ReaInstalledAppsNativePlugin {
  return registerPlugin<ReaInstalledAppsNativePlugin>('ReaInstalledApps');
}
function getDiagnosticsPlugin(): ReaDiagnosticsNativePlugin {
  return registerPlugin<ReaDiagnosticsNativePlugin>('ReaDiagnostics');
}

export const capacitorAndroidProvider: ReaNativeProvider = {
  kind: 'NATIVE_ANDROID_HOST',

  async handshake(timeoutMs = 4000): Promise<NativeCapabilityHandshake> {
    if (!isCapacitorAndroidRuntime()) {
      return browserProvider.handshake();
    }
    try {
      const snap = await withTimeout(
        getCapabilitiesPlugin().getCapabilitySnapshot(),
        timeoutMs,
        'ReaCapabilities.getCapabilitySnapshot',
      );
      if (snap.protocolVersion !== 1 || snap.activeEngine !== 'NATIVE_ANDROID_HOST') {
        throw new Error('Unexpected native plugin handshake response.');
      }
      return {
        protocolVersion: 1,
        activeEngine: 'NATIVE_ANDROID_HOST',
        platform: 'android',
        nativeHostAvailable: true,
        registeredPlugins: Array.isArray(snap.registeredPlugins) ? snap.registeredPlugins : [],
        deviceInfo: {
          manufacturer: snap.manufacturer,
          model: snap.model,
          sdkInt: snap.sdkInt,
          release: snap.release,
          supportedAbis: Array.isArray(snap.supportedAbis) ? snap.supportedAbis : [],
          appPackage: snap.appPackage,
          appVersionName: snap.appVersionName,
          appVersionCode: snap.appVersionCode,
          canRequestPackageInstalls: Boolean(snap.canRequestPackageInstalls),
          internalAvailableBytes: Number(snap.internalAvailableBytes) || 0,
          internalTotalBytes: Number(snap.internalTotalBytes) || 0,
        },
        checkedAtEpochMs: Date.now(),
        evidenceType: 'OBSERVED_DEVICE',
        fallbackReason: null,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Native capability handshake failed.';
      return {
        protocolVersion: 1,
        activeEngine: 'BROWSER_ONLY',
        platform: 'android',
        nativeHostAvailable: false,
        registeredPlugins: [],
        deviceInfo: null,
        checkedAtEpochMs: Date.now(),
        evidenceType: 'UNAVAILABLE',
        fallbackReason: `Android WebView detected, but native plugin handshake failed (${reason}). Remaining in browser-only static mode.`,
      };
    }
  },

  async checkPluginHealth(pluginId: ReaNativePluginId, timeoutMs = DEFAULT_PLUGIN_HEALTH_TIMEOUT_MS) {
    if (!isCapacitorAndroidRuntime()) {
      return createBrowserUnavailableHealth(pluginId);
    }
    const probe: PluginProbeFn = () =>
      registerPlugin<HealthCheckableNativePlugin>(pluginId).checkHealth();
    return probeSinglePlugin(pluginId, probe, { timeoutMs });
  },

  async checkAllPluginHealth(timeoutMs = DEFAULT_PLUGIN_HEALTH_TIMEOUT_MS) {
    if (!isCapacitorAndroidRuntime()) {
      return createBrowserUnavailableRegistry();
    }
    const probes: Record<ReaNativePluginId, PluginProbeFn> = {
      ReaCapabilities: () => registerPlugin<HealthCheckableNativePlugin>('ReaCapabilities').checkHealth(),
      ReaDocumentPicker: () => registerPlugin<HealthCheckableNativePlugin>('ReaDocumentPicker').checkHealth(),
      ReaWorkspace: () => registerPlugin<HealthCheckableNativePlugin>('ReaWorkspace').checkHealth(),
      ReaPackageInstaller: () => registerPlugin<HealthCheckableNativePlugin>('ReaPackageInstaller').checkHealth(),
      ReaInstalledApps: () => registerPlugin<HealthCheckableNativePlugin>('ReaInstalledApps').checkHealth(),
      ReaDiagnostics: () => registerPlugin<HealthCheckableNativePlugin>('ReaDiagnostics').checkHealth(),
      ReaApkBuilder: () => registerPlugin<HealthCheckableNativePlugin>('ReaApkBuilder').checkHealth(),
      ReaGoogleAuth: () => registerPlugin<HealthCheckableNativePlugin>('ReaGoogleAuth').checkHealth(),
      ReaShizuku: () => registerPlugin<HealthCheckableNativePlugin>('ReaShizuku').checkHealth(),
      ReaScreenCapture: () => registerPlugin<HealthCheckableNativePlugin>('ReaScreenCapture').checkHealth(),
    };
    return probeAllNativePlugins(probes, { timeoutMs });
  },

  pickDocument(options = {}) {
    return invokeSafe('ReaDocumentPicker.pickDocument', () =>
      getPickerPlugin().pickDocument({
        mimeTypes: options.mimeTypes,
        persistGrant: Boolean(options.persistGrant),
      }),
      60_000,
    );
  },

  listPersistedGrants() {
    return invokeSafe('ReaDocumentPicker.listPersistedGrants', async () => {
      const res = await getPickerPlugin().listPersistedGrants();
      return Array.isArray(res.grants) ? res.grants : [];
    });
  },

  releasePersistedGrant(uri: string) {
    return invokeSafe('ReaDocumentPicker.releasePersistedGrant', () =>
      getPickerPlugin().releasePersistedGrant({ uri }),
    );
  },

  getWorkspaceStorageStatus() {
    return invokeSafe('ReaWorkspace.getStorageStatus', () =>
      getWorkspacePlugin().getStorageStatus(),
    );
  },

  stageDocument(request: StageDocumentRequest) {
    return invokeSafe(
      'ReaWorkspace.stageDocument',
      () => getWorkspacePlugin().stageDocument(request),
      120_000,
    );
  },

  cancelStage(operationId: string) {
    return invokeSafe('ReaWorkspace.cancelStage', () =>
      getWorkspacePlugin().cancelStage({ operationId }),
    );
  },

  recoverWorkspaceJournal() {
    return invokeSafe('ReaWorkspace.recoverWorkspaceJournal', () =>
      getWorkspacePlugin().recoverWorkspaceJournal(),
    );
  },

  listQuarantineEntries() {
    return invokeSafe('ReaWorkspace.listQuarantineEntries', async () => {
      const res = await getWorkspacePlugin().listQuarantineEntries();
      return Array.isArray(res.entries) ? res.entries : [];
    });
  },

  deleteProjectScoped(projectId: string) {
    return invokeSafe('ReaWorkspace.deleteProjectScoped', () =>
      getWorkspacePlugin().deleteProjectScoped({ projectId }),
    );
  },

  openUnknownSourcesSettings() {
    return invokeSafe('ReaPackageInstaller.openUnknownSourcesSettings', () =>
      getInstallerPlugin().openUnknownSourcesSettings(),
    );
  },

  commitWorkspaceInstallSession(
    apkRelativePaths: string[],
    options?: CommitInstallSessionOptions,
  ) {
    return invokeSafe(
      'ReaPackageInstaller.commitWorkspaceInstallSession',
      () =>
        getInstallerPlugin().commitWorkspaceInstallSession({
          apkRelativePaths,
          projectId: options?.projectId,
          expectedSha256s: options?.expectedSha256s,
        }),
      30_000,
    );
  },

  getInstallSessionStatus(sessionId: number) {
    return invokeSafe('ReaPackageInstaller.getInstallSessionStatus', () =>
      getInstallerPlugin().getInstallSessionStatus({ sessionId }),
    );
  },

  launchPendingConfirmation(sessionId: number) {
    return invokeSafe('ReaPackageInstaller.launchPendingConfirmation', () =>
      getInstallerPlugin().launchPendingConfirmation({ sessionId }),
    );
  },

  abandonInstallSession(sessionId: number) {
    return invokeSafe('ReaPackageInstaller.abandonInstallSession', () =>
      getInstallerPlugin().abandonInstallSession({ sessionId }),
    );
  },

  listActiveInstallSessions() {
    return invokeSafe('ReaPackageInstaller.listActiveSessions', async () => {
      const res = await getInstallerPlugin().listActiveSessions();
      return Array.isArray(res.sessions) ? res.sessions : [];
    });
  },

  onInstallStatus(handler: (event: InstallSessionStatusSnapshot) => void) {
    if (!isCapacitorAndroidRuntime()) {
      return () => undefined;
    }
    let removed = false;
    let handle: { remove: () => Promise<void> } | null = null;
    const plugin = getInstallerPlugin();
    if (typeof plugin.addListener === 'function') {
      void plugin
        .addListener('installStatus', (event) => {
          if (!removed) handler(event);
        })
        .then((listenerHandle) => {
          if (removed) {
            void listenerHandle.remove();
          } else {
            handle = listenerHandle;
          }
        })
        .catch(() => undefined);
    }
    return () => {
      removed = true;
      if (handle) {
        void handle.remove();
        handle = null;
      }
    };
  },

  verifyInstalledPackage(packageName: string) {
    return invokeSafe('ReaPackageInstaller.verifyInstalledPackage', () =>
      getInstallerPlugin().verifyInstalledPackage({ packageName }),
    );
  },

  launchInstalledPackage(packageName: string, activityName?: string) {
    return invokeSafe('ReaPackageInstaller.launchInstalledPackage', () =>
      getInstallerPlugin().launchInstalledPackage(
        activityName ? { packageName, activityName } : { packageName },
      ),
    );
  },

  getInstallerCapabilities() {
    return invokeSafe('ReaPackageInstaller.getCapabilities', () =>
      getInstallerPlugin().getCapabilities(),
    );
  },

  getLastInstallerDiagnostics() {
    return invokeSafe('ReaPackageInstaller.getLastOperationDiagnostics', () =>
      getInstallerPlugin().getLastOperationDiagnostics(),
    );
  },

  listVisibleApps() {
    return invokeSafe('ReaInstalledApps.listVisibleApps', () =>
      getInstalledAppsPlugin().listVisibleApps(),
    );
  },

  openAppDetails(packageName: string) {
    return invokeSafe('ReaInstalledApps.openAppDetails', () =>
      getInstalledAppsPlugin().openAppDetails({ packageName }),
    );
  },

  launchApp(packageName: string) {
    return invokeSafe('ReaInstalledApps.launchApp', () =>
      getInstalledAppsPlugin().launchApp({ packageName }),
    );
  },

  requestUninstall(packageName: string) {
    return invokeSafe('ReaInstalledApps.requestUninstall', () =>
      getInstalledAppsPlugin().requestUninstall({ packageName }),
    );
  },

  getNativeDiagnostics() {
    return invokeSafe('ReaDiagnostics.getNativeDiagnosticsSnapshot', () =>
      getDiagnosticsPlugin().getNativeDiagnosticsSnapshot(),
    );
  },
};
