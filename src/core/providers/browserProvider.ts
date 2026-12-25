import type {
  NativeCapabilityHandshake,
  ProviderResult,
  ReaNativeProvider,
} from './providerContracts';

function makeRequestId(): string {
  return `br_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
}

function unavailable<T>(message: string): ProviderResult<T> {
  return {
    ok: false,
    evidenceType: 'UNAVAILABLE',
    requestId: makeRequestId(),
    error: {
      ok: false,
      code: 'BRIDGE_UNAVAILABLE',
      message,
    },
  };
}

/**
 * Honest BROWSER_ONLY provider that never fabricates native Android responses.
 */
export const browserProvider: ReaNativeProvider = {
  kind: 'BROWSER_ONLY',

  async handshake(): Promise<NativeCapabilityHandshake> {
    return {
      protocolVersion: 1,
      activeEngine: 'BROWSER_ONLY',
      platform: 'web',
      nativeHostAvailable: false,
      registeredPlugins: [],
      deviceInfo: null,
      checkedAtEpochMs: Date.now(),
      evidenceType: 'UNAVAILABLE',
      fallbackReason:
        'Running in a browser sandbox. Native Capacitor Android plugins (ReaCapabilities, ReaDocumentPicker, ReaWorkspace, ReaPackageInstaller, ReaInstalledApps, ReaDiagnostics) are only active inside the Android APK build.',
    };
  },

  async pickDocument() {
    return unavailable('Native SAF document picker is unavailable in browser mode. Use the standard web file picker.');
  },

  async listPersistedGrants() {
    return unavailable('Persisted Android SAF URI grants are unavailable in browser mode.');
  },

  async releasePersistedGrant() {
    return unavailable('Persisted Android SAF URI grants are unavailable in browser mode.');
  },

  async getWorkspaceStorageStatus() {
    return unavailable('Native app-private StatFs workspace inspection is unavailable in browser mode.');
  },

  async commitWorkspaceInstallSession() {
    return unavailable('Android PackageInstaller sessions are unavailable inside a web browser sandbox.');
  },

  async verifyInstalledPackage() {
    return unavailable('Android PackageManager verification is unavailable inside a web browser sandbox.');
  },

  async listVisibleApps() {
    return unavailable('Android installed-app package visibility queries are unavailable inside a web browser sandbox.');
  },

  async openAppDetails() {
    return unavailable('Android system app details settings are unavailable inside a web browser sandbox.');
  },

  async launchApp() {
    return unavailable('Launching installed Android applications is unavailable inside a web browser sandbox.');
  },

  async requestUninstall() {
    return unavailable('Android system uninstall prompts are unavailable inside a web browser sandbox.');
  },

  async getNativeDiagnostics() {
    return unavailable('Native Android device/JVM diagnostics are unavailable inside a web browser sandbox.');
  },
};
