import type { NativeCapabilityHandshake, PluginHealthRegistrySnapshot } from './providerContracts';
import { summarizePluginHealth } from './pluginHealth';

/**
 * Single authoritative capability & host-runtime contract (Repair Plan §§15–16, §21).
 * Every screen (ActualPreviewScreen, PreviewLabScreen, WorkspaceScreen, and
 * buildCompatibilityReport) must derive host labels and execution gates from here.
 */
export type HostRuntime = 'browser' | 'android-native' | 'unknown';

export interface PreviewCapabilities {
  hostRuntime: HostRuntime;
  hostLabel: string;
  hostStatusBadge: string;
  nativeBridgeAvailable: boolean;
  packageInstallerAvailable: boolean;
  canInstallApk: boolean;
  canInstallSplitSet: boolean;
  canLaunchInstalledPackage: boolean;
  canObserveInstallStatus: boolean;
  canCaptureScreen: boolean;
  androidApiLevel?: number;
  androidRelease?: string;
  deviceLabel?: string;
  supportedAbis: string[];
  canRequestPackageInstalls?: boolean;
  appVersion?: string;
  pluginVersion?: string;
  verifiedPluginsReady: number;
  verifiedPluginsTotal: number;
  limitations: string[];
}

export type VirtualizationStatus =
  | 'SUPPORTED'
  | 'SUPPORTED_WITH_USER_CONSENT'
  | 'DEVICE_TEST_REQUIRED'
  | 'NOT_INSTALLED'
  | 'NOT_EMBEDDED'
  | 'OS_RESTRICTED'
  | 'UNSUPPORTED_ON_THIS_HOST'
  | 'BLOCKED_BY_POLICY'
  | 'ERROR';

export interface VirtualizationAssessment {
  id: 'virtual_app' | 'blackbox_sandvxposed' | 'avf_pkvm_microdroid';
  name: string;
  status: VirtualizationStatus;
  displayLabel: string;
  tone: 'error' | 'caution' | 'info' | 'ready';
  reason: string;
  evidence: string;
  nextAction: string;
}

export function derivePreviewCapabilities(
  handshake: NativeCapabilityHandshake | null | undefined,
  pluginHealth: PluginHealthRegistrySnapshot | null | undefined,
): PreviewCapabilities {
  const isNativeHost = Boolean(
    handshake?.nativeHostAvailable && handshake.activeEngine === 'NATIVE_ANDROID_HOST',
  );
  const summary = summarizePluginHealth(pluginHealth ?? null);
  const limitations: string[] = [];

  if (!isNativeHost || !handshake) {
    limitations.push(
      'Web browsers cannot invoke Android PackageInstaller or execute Dalvik/ART APKs.',
    );
    return {
      hostRuntime: 'browser',
      hostLabel: 'Web Browser Sandbox',
      hostStatusBadge: 'BROWSER RUNTIME',
      nativeBridgeAvailable: false,
      packageInstallerAvailable: false,
      canInstallApk: false,
      canInstallSplitSet: false,
      canLaunchInstalledPackage: false,
      canObserveInstallStatus: false,
      canCaptureScreen: false,
      supportedAbis: [],
      verifiedPluginsReady: 0,
      verifiedPluginsTotal: summary.total || 10,
      limitations,
    };
  }

  const device = handshake.deviceInfo ?? null;
  const installerHealth = pluginHealth?.plugins.ReaPackageInstaller ?? null;
  const workspaceHealth = pluginHealth?.plugins.ReaWorkspace ?? null;
  const installerProbedReady = installerHealth?.state === 'READY';
  const installerProbedPermDenied =
    installerHealth?.state === 'PERMISSION_REQUIRED' ||
    device?.canRequestPackageInstalls === false;
  const workspaceReady = workspaceHealth?.state === 'READY';

  if (installerProbedPermDenied) {
    limitations.push(
      'Install unknown apps permission is not granted for REA in Android Settings.',
    );
  }
  if (!installerProbedReady && !installerProbedPermDenied) {
    limitations.push(
      `ReaPackageInstaller plugin state is ${installerHealth?.state ?? 'NOT_PROBED'}.`,
    );
  }
  if (!workspaceReady) {
    limitations.push(
      `ReaWorkspace plugin state is ${workspaceHealth?.state ?? 'NOT_PROBED'} (SAF staging required before install).`,
    );
  }

  const deviceLabel = device
    ? `${device.manufacturer} ${device.model} (Android ${device.release}, API ${device.sdkInt})`
    : 'Native Android Capacitor Bridge';

  const canInstall =
    installerProbedReady &&
    device?.canRequestPackageInstalls !== false;

  const optionalRegistered = [
    ...(handshake.registeredPlugins ?? []),
    ...((handshake as NativeCapabilityHandshake & { optionalLocalExecutionPlugins?: string[] }).optionalLocalExecutionPlugins ?? []),
  ];
  const screenCaptureHealth = pluginHealth?.plugins?.ReaScreenCapture;
  const screenCaptureBlocked =
    screenCaptureHealth &&
    (screenCaptureHealth.state === 'UNAVAILABLE' ||
      screenCaptureHealth.state === 'ERROR' ||
      screenCaptureHealth.state === 'UNSUPPORTED_PLATFORM');
  const hasScreenCapturePlugin =
    optionalRegistered.includes('ReaScreenCapture') &&
    (device?.sdkInt ?? 0) >= 21 &&
    !screenCaptureBlocked;

  const nonReadyPlugins: string[] = [];
  if (pluginHealth?.plugins) {
    for (const [id, health] of Object.entries(pluginHealth.plugins)) {
      if (health && health.state !== 'READY') {
        nonReadyPlugins.push(`${id}: ${health.state}`);
      }
    }
  }

  return {
    hostRuntime: 'android-native',
    hostLabel: deviceLabel,
    hostStatusBadge: 'NATIVE ANDROID',
    nativeBridgeAvailable: true,
    packageInstallerAvailable: installerProbedReady || installerHealth?.state === 'PERMISSION_REQUIRED',
    canInstallApk: canInstall,
    canInstallSplitSet: canInstall,
    canLaunchInstalledPackage: installerProbedReady,
    canObserveInstallStatus: installerProbedReady || installerHealth?.state === 'PERMISSION_REQUIRED',
    canCaptureScreen: hasScreenCapturePlugin,
    androidApiLevel: device?.sdkInt,
    androidRelease: device?.release,
    deviceLabel,
    supportedAbis: device?.supportedAbis ?? [],
    canRequestPackageInstalls: device?.canRequestPackageInstalls,
    pluginVersion: installerHealth?.pluginVersion ?? undefined,
    verifiedPluginsReady: summary.ready,
    verifiedPluginsTotal: summary.total || 10,
    limitations:
      nonReadyPlugins.length > 0
        ? [...limitations, `Non-ready core plugin(s): ${nonReadyPlugins.join(', ')}.`]
        : limitations,
  };
}

export function getVirtualizationAssessments(
  capabilities: PreviewCapabilities,
): VirtualizationAssessment[] {
  const isBrowser = capabilities.hostRuntime === 'browser';
  const hostNote = isBrowser
    ? 'Running inside a web browser sandbox; Android container engines cannot run here.'
    : `Running on unprivileged Android host (${capabilities.deviceLabel ?? 'Android device'}).`;

  return [
    {
      id: 'virtual_app',
      name: 'VirtualApp',
      status: isBrowser ? 'UNSUPPORTED_ON_THIS_HOST' : 'NOT_EMBEDDED',
      displayLabel: isBrowser ? 'UNSUPPORTED ON HOST' : 'NOT EMBEDDED',
      tone: 'error',
      reason:
        'Relies on private binder/process virtualization hooks with strict Android 14–16 compatibility, licensing, and policy risks.',
      evidence: `${hostNote} No VirtualApp source or binary is bundled in package.json or native/.`,
      nextAction:
        'Use consent-first Android PackageInstaller on a physical Android device or static Reconstructed Preview.',
    },
    {
      id: 'blackbox_sandvxposed',
      name: 'BlackBox / SandVXposed',
      status: isBrowser ? 'UNSUPPORTED_ON_THIS_HOST' : 'NOT_EMBEDDED',
      displayLabel: isBrowser ? 'UNSUPPORTED ON HOST' : 'NOT EMBEDDED',
      tone: 'error',
      reason:
        'Hook-based user-space containers are unsupported on unprivileged Android hosts and unavailable inside web browsers.',
      evidence: `${hostNote} No BlackBox or SandVXposed dependency is packaged or compiled.`,
      nextAction:
        'Keep disabled; evaluate only under a separate security, licensing, and device-compatibility review.',
    },
    {
      id: 'avf_pkvm_microdroid',
      name: 'AVF / pKVM Microdroid',
      status: isBrowser ? 'UNSUPPORTED_ON_THIS_HOST' : 'OS_RESTRICTED',
      displayLabel: isBrowser ? 'UNSUPPORTED ON HOST' : 'OS-RESTRICTED',
      tone: 'caution',
      reason:
        'Android Virtualization Framework requires hardware-backed pKVM and privileged OS permissions unavailable to standard apps or browsers.',
      evidence: `${hostNote} Standard Capacitor apps do not hold privileged hypervisor permissions.`,
      nextAction:
        'Do not attempt privilege escalation or hidden-API bypasses. Use local Android PackageInstaller or static preview.',
    },
  ];
}
