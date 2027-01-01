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

export interface CommitInstallSessionOptions {
  projectId?: string;
  expectedSha256s?: Record<string, string>;
}

export interface InstallSessionStatusSnapshot {
  sessionId: number;
  found: boolean;
  statusCode:
    | 'PENDING_USER_ACTION'
    | 'SUCCESS'
    | 'FAILURE_ABORTED'
    | 'FAILURE_BLOCKED'
    | 'FAILURE_CONFLICT'
    | 'FAILURE_INCOMPATIBLE'
    | 'FAILURE_INVALID'
    | 'FAILURE_STORAGE'
    | 'UNKNOWN';
  message?: string;
  isActive: boolean;
  progress: number;
  hasPendingConfirmationIntent: boolean;
  updatedAtMs?: number;
}

export interface ActiveInstallSessionInfo {
  sessionId: number;
  appPackageName: string;
  progress: number;
  active: boolean;
  hasPendingConfirmationIntent: boolean;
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

export interface LaunchInstalledPackageResult {
  launched: boolean;
  packageName: string;
  componentName?: string | null;
  reasonCode?: string;
  note: string;
  evidenceType: ProviderEvidenceType;
}

export interface InstallerCapabilitiesSnapshot {
  pluginId: string;
  pluginVersion: string;
  contractVersion: number;
  androidApiLevel: number;
  packageInstallerAvailable: boolean;
  canRequestPackageInstalls: boolean;
  canInstallApk: boolean;
  canInstallSplitSet: boolean;
  canLaunchInstalledPackage: boolean;
  canObserveInstallStatus: boolean;
  canCaptureScreen: boolean;
  evidenceType: ProviderEvidenceType;
}

export interface InstallerOperationDiagnostic {
  hasDiagnostic: boolean;
  operation?: string;
  statusCode?: string;
  reasonCode?: string;
  safeMessage?: string;
  sessionId?: number;
  timestampMs?: number;
  evidenceType: ProviderEvidenceType;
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

export type ReaNativePluginId =
  | 'ReaCapabilities'
  | 'ReaDocumentPicker'
  | 'ReaWorkspace'
  | 'ReaPackageInstaller'
  | 'ReaInstalledApps'
  | 'ReaDiagnostics'
  | 'ReaApkBuilder'
  | 'ReaGoogleAuth'
  | 'ReaShizuku'
  | 'ReaScreenCapture';

export type CapabilityState =
  | 'READY'
  | 'DEGRADED'
  | 'UNAVAILABLE'
  | 'PERMISSION_REQUIRED'
  | 'UNSUPPORTED_PLATFORM'
  | 'CHECKING'
  | 'ERROR';

export interface CapabilityHealth {
  id: ReaNativePluginId;
  state: CapabilityState;
  checkedAt: string | null;
  checkedAtEpochMs: number | null;
  durationMs: number | null;
  pluginVersion: string | null;
  contractVersion: number | null;
  reasonCode?: string;
  safeMessage?: string;
  supportedOperations: string[];
}

export interface PluginHealthProbeResponse {
  pluginId?: string;
  pluginVersion?: string;
  contractVersion: number;
  state: CapabilityState;
  reasonCode?: string;
  safeMessage?: string;
  supportedOperations?: string[];
}

export interface PluginHealthRegistrySnapshot {
  platform: 'web' | 'android';
  activeEngine: ActiveExecutionEngine;
  contractVersion: number;
  checkedAtEpochMs: number;
  staleAfterMs: number;
  plugins: Record<ReaNativePluginId, CapabilityHealth>;
}

export interface StageDocumentRequest {
  uri: string;
  projectId: string;
  artifactId: string;
  displayName?: string;
  operationId?: string;
  expectedMaxBytes?: number;
}

export interface StageDocumentResult {
  projectId: string;
  artifactId: string;
  operationId: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  stagingState: 'READY';
  integrity: 'VERIFIED';
  verifiedAtMs: number;
}

export interface NativeJournalRecoveryResult {
  completed: number;
  quarantined: number;
  failed: number;
  actions: Array<{
    operationId: string;
    projectId: string;
    decision: 'COMPLETE' | 'QUARANTINE_TEMP' | 'MARK_FAILED';
  }>;
}

export interface NativeQuarantineEntry {
  id: string;
  projectId: string;
  quarantineRelativePath: string;
  reasonCode: string;
  safeMessage: string;
  sizeBytes: number;
  quarantinedAtMs: number;
}

export interface ReaNativeProvider {
  readonly kind: ActiveExecutionEngine;
  handshake(timeoutMs?: number): Promise<NativeCapabilityHandshake>;
  checkPluginHealth(
    pluginId: ReaNativePluginId,
    timeoutMs?: number,
  ): Promise<CapabilityHealth>;
  checkAllPluginHealth(timeoutMs?: number): Promise<PluginHealthRegistrySnapshot>;
  pickDocument(options?: {
    mimeTypes?: string[];
    persistGrant?: boolean;
  }): Promise<ProviderResult<SafPickResult>>;
  listPersistedGrants(): Promise<ProviderResult<PersistedUriGrant[]>>;
  releasePersistedGrant(uri: string): Promise<ProviderResult<{ released: boolean }>>;
  getWorkspaceStorageStatus(): Promise<ProviderResult<WorkspaceStorageSnapshot>>;
  stageDocument(request: StageDocumentRequest): Promise<ProviderResult<StageDocumentResult>>;
  cancelStage(operationId: string): Promise<ProviderResult<{ cancellationRequested: boolean; operationId: string }>>;
  recoverWorkspaceJournal(): Promise<ProviderResult<NativeJournalRecoveryResult>>;
  listQuarantineEntries(): Promise<ProviderResult<NativeQuarantineEntry[]>>;
  deleteProjectScoped(projectId: string): Promise<ProviderResult<{ projectId: string; deleted: boolean }>>;
  openUnknownSourcesSettings(): Promise<ProviderResult<{ opened: boolean }>>;
  commitWorkspaceInstallSession(
    apkRelativePaths: string[],
    options?: CommitInstallSessionOptions,
  ): Promise<ProviderResult<PackageInstallCommitResult>>;
  getInstallSessionStatus(
    sessionId: number,
  ): Promise<ProviderResult<InstallSessionStatusSnapshot>>;
  launchPendingConfirmation(
    sessionId: number,
  ): Promise<ProviderResult<{ sessionId: number; launched: boolean; reason?: string }>>;
  abandonInstallSession(
    sessionId: number,
  ): Promise<ProviderResult<{ sessionId: number; abandoned: boolean; note?: string }>>;
  listActiveInstallSessions(): Promise<ProviderResult<ActiveInstallSessionInfo[]>>;
  onInstallStatus?: (
    handler: (event: InstallSessionStatusSnapshot) => void,
  ) => () => void;
  verifyInstalledPackage(packageName: string): Promise<ProviderResult<PackageInstallVerification>>;
  launchInstalledPackage(
    packageName: string,
    activityName?: string,
  ): Promise<ProviderResult<LaunchInstalledPackageResult>>;
  getInstallerCapabilities(): Promise<ProviderResult<InstallerCapabilitiesSnapshot>>;
  getLastInstallerDiagnostics(): Promise<ProviderResult<InstallerOperationDiagnostic>>;
  listVisibleApps(): Promise<ProviderResult<{ apps: VisibleInstalledApp[]; visibilityNote: string }>>;
  openAppDetails(packageName: string): Promise<ProviderResult<{ opened: boolean }>>;
  launchApp(packageName: string): Promise<ProviderResult<{ launched: boolean }>>;
  requestUninstall(packageName: string): Promise<ProviderResult<{ requestedSystemPrompt: boolean }>>;
  getNativeDiagnostics(): Promise<ProviderResult<NativeDiagnosticsSnapshot>>;
}
