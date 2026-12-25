import type { ActiveExecutionEngine, NativeBridgeError } from '../nativeBridge';

export type ProviderEvidenceType = 'OBSERVED_DEVICE' | 'UNAVAILABLE';

export type ProviderResult<T> =
  | { ok: true; data: T; evidenceType: ProviderEvidenceType; requestId: string }
  | { ok: false; error: NativeBridgeError; evidenceType: 'UNAVAILABLE'; requestId: string };

export interface NativeDeviceInfo {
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
}

export interface NativeCapabilityHandshake {
  protocolVersion: 1;
  activeEngine: ActiveExecutionEngine;
  platform: 'web' | 'android';
  nativeHostAvailable: boolean;
  registeredPlugins: string[];
  deviceInfo: NativeDeviceInfo | null;
  checkedAtEpochMs: number;
  evidenceType: ProviderEvidenceType;
  fallbackReason: string | null;
}

export interface SafPickResult {
  uri: string;
  displayName: string;
  mimeType: string;
  byteSize: number;
  persisted: boolean;
  readOnly: true;
}

export interface PersistedUriGrant {
  uri: string;
  isReadPermission: boolean;
  isWritePermission: boolean;
  persistedTimeMs: number;
}

export interface WorkspaceStorageSnapshot {
  availableBytes: number;
  usedWorkspaceBytes: number;
  minFreeBufferBytes: number;
  hasSufficientSpace: boolean;
  isWritable: boolean;
}

export interface PackageInstallCommitResult {
  sessionId: number;
  status: 'SUBMITTED_PENDING_USER';
  splitCount: number;
  confirmedInstalled: false;
  note: string;
}

export interface PackageInstallVerification {
  installed: boolean;
  packageName: string;
  versionName?: string;
  versionCode?: number;
  signingCertSha256?: string | null;
}

export interface VisibleInstalledApp {
  packageName: string;
  label: string;
  versionName: string;
  versionCode: number;
  targetSdk: number;
  isSystemApp: boolean;
  installerSource: string | null;
  canLaunch: boolean;
}

export interface NativeDiagnosticsSnapshot {
  sdkInt: number;
  androidRelease: string;
  manufacturer: string;
  model: string;
  primaryAbi: string;
  deviceAvailableMemBytes: number;
  deviceLowMemory: boolean;
  appJvmHeapUsedBytes: number;
  appJvmHeapMaxBytes: number;
  freeInternalStorageBytes: number;
}

export interface ReaNativeProvider {
  readonly kind: ActiveExecutionEngine;
  handshake(timeoutMs?: number): Promise<NativeCapabilityHandshake>;
  pickDocument(options?: {
    mimeTypes?: string[];
    persistGrant?: boolean;
  }): Promise<ProviderResult<SafPickResult>>;
  listPersistedGrants(): Promise<ProviderResult<PersistedUriGrant[]>>;
  releasePersistedGrant(uri: string): Promise<ProviderResult<{ released: boolean }>>;
  getWorkspaceStorageStatus(): Promise<ProviderResult<WorkspaceStorageSnapshot>>;
  commitWorkspaceInstallSession(
    apkRelativePaths: string[],
  ): Promise<ProviderResult<PackageInstallCommitResult>>;
  verifyInstalledPackage(packageName: string): Promise<ProviderResult<PackageInstallVerification>>;
  listVisibleApps(): Promise<ProviderResult<{ apps: VisibleInstalledApp[]; visibilityNote: string }>>;
  openAppDetails(packageName: string): Promise<ProviderResult<{ opened: boolean }>>;
  launchApp(packageName: string): Promise<ProviderResult<{ launched: boolean }>>;
  requestUninstall(packageName: string): Promise<ProviderResult<{ requestedSystemPrompt: boolean }>>;
  getNativeDiagnostics(): Promise<ProviderResult<NativeDiagnosticsSnapshot>>;
}
