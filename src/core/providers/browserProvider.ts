import {
  createBrowserUnavailableHealth,
  createBrowserUnavailableRegistry,
} from './pluginHealth';
import type {
  NativeCapabilityHandshake,
  ProviderResult,
  ReaNativePluginId,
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
        'Running in a browser sandbox. Native Capacitor Android plugins (ReaCapabilities, ReaDocumentPicker, ReaWorkspace, ReaPackageInstaller, ReaInstalledApps, ReaDiagnostics, ReaApkBuilder, ReaGoogleAuth, ReaShizuku, ReaScreenCapture) are only active inside the Android APK build.',
    };
  },

  async checkPluginHealth(pluginId: ReaNativePluginId) {
    return createBrowserUnavailableHealth(pluginId);
  },

  async checkAllPluginHealth() {
    return createBrowserUnavailableRegistry();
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

  async stageDocument() {
    return unavailable('Native SAF streaming staging into rea_workspace is unavailable in browser mode.');
  },

  async cancelStage() {
    return unavailable('Native staging cancellation is unavailable in browser mode.');
  },

  async recoverWorkspaceJournal() {
    return unavailable('Native workspace journal recovery is unavailable in browser mode.');
  },

  async listQuarantineEntries() {
    return unavailable('Native workspace quarantine inspection is unavailable in browser mode.');
  },

  async deleteProjectScoped() {
    return unavailable('Native scoped project deletion is unavailable in browser mode.');
  },

  async openUnknownSourcesSettings() {
    return unavailable('Android unknown-sources install settings are unavailable inside a web browser sandbox.');
  },

  async commitWorkspaceInstallSession() {
    return unavailable('Android PackageInstaller sessions are unavailable inside a web browser sandbox.');
  },

  async getInstallSessionStatus() {
    return unavailable('Android PackageInstaller session status queries are unavailable inside a web browser sandbox.');
  },

  async launchPendingConfirmation() {
    return unavailable('Android PackageInstaller confirmation dialogs are unavailable inside a web browser sandbox.');
  },

  async abandonInstallSession() {
    return unavailable('Android PackageInstaller session cancellation is unavailable inside a web browser sandbox.');
  },

  async listActiveInstallSessions() {
    return unavailable('Android PackageInstaller session listing is unavailable inside a web browser sandbox.');
  },

  async verifyInstalledPackage() {
    return unavailable('Android PackageManager verification is unavailable inside a web browser sandbox.');
  },

  async launchInstalledPackage() {
    return unavailable('Launching verified installed packages is unavailable inside a web browser sandbox.');
  },

  async getInstallerCapabilities() {
    return unavailable('PackageInstaller capabilities are unavailable inside a web browser sandbox.');
  },

  async getLastInstallerDiagnostics() {
    return unavailable('PackageInstaller operation diagnostics are unavailable inside a web browser sandbox.');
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
