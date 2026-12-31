/**
 * Typed Capacitor bridge wrappers for the APK build native plugins:
 *  - ReaApkBuilder (v2.0.0)
 *  - ReaCapabilities.getBuildToolchainProbe (v1.3.0)
 *  - ReaWorkspace.writeBuildSnapshotChunk (v1.3.0, <= 512 KiB chunks)
 *  - ReaPackageInstaller.prepareVerifiedBuildInstall
 *
 * Returns honest `NATIVE_BRIDGE_UNAVAILABLE` results on web/non-native runtimes
 * and accepts injectable plugin doubles for pure Node.js unit testing.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { sha256HexBytes } from './buildContracts';

export const MAX_NATIVE_SNAPSHOT_CHUNK_BYTES = 512 * 1024; // Matches ReaWorkspacePlugin.kt 512 KiB cap

export type NativeBuildResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

export type Aapt2ReadinessState =
  | 'NOT_PACKAGED'
  | 'UNSUPPORTED_ABI'
  | 'LIBRARY_LOAD_FAILED'
  | 'JNI_INITIALIZATION_FAILED'
  | 'BACKEND_NOT_LINKED'
  | 'REVISION_MISMATCH'
  | 'COMPILE_SELF_TEST_FAILED'
  | 'LINK_SELF_TEST_FAILED'
  | 'LOCAL_COMPILE_READY'
  | 'LOCAL_LINK_READY'
  | 'LOCAL_RESOURCE_TOOLCHAIN_READY';

export const AAPT2_ERROR_CODES = [
  'AAPT2_NOT_PACKAGED',
  'AAPT2_UNSUPPORTED_ABI',
  'AAPT2_LIBRARY_LOAD_FAILED',
  'AAPT2_JNI_INIT_FAILED',
  'AAPT2_BACKEND_NOT_LINKED',
  'AAPT2_REVISION_MISMATCH',
  'AAPT2_COMPILE_FAILED',
  'AAPT2_LINK_FAILED',
  'AAPT2_INPUT_INVALID',
  'AAPT2_OUTPUT_INVALID',
  'AAPT2_CANCELLED',
  'AAPT2_TIMEOUT',
  'AAPT2_RESOURCE_LIMIT',
  'AAPT2_FRAMEWORK_JAR_INVALID',
  'AAPT2_FIXTURE_MISSING',
  'AAPT2_INTERNAL_ERROR',
] as const;

export type Aapt2ErrorCode = (typeof AAPT2_ERROR_CODES)[number];

export interface Aapt2CapabilityStatus {
  state: Aapt2ReadinessState;
  packagedForDeviceAbi: boolean;
  libraryLoadable: boolean;
  jniInitialized: boolean;
  compileSelfTestPassed: boolean;
  linkSelfTestPassed: boolean;
  localResourceCompileReady: boolean;
  localResourceLinkReady: boolean;
  version: string | null;
  abi: string | null;
  failureCode: Aapt2ErrorCode | null;
  message: string;
}

export interface Aapt2CompileRequest {
  projectId: string;
  snapshotId: string;
  operationId: string;
  inputFiles: string[];
  resourceRoot: string;
  outputDirectory: string;
  includeDirectories?: string[];
  pseudoLocalize?: boolean;
  timeoutMs?: number;
}

export interface Aapt2CompileResult {
  success: boolean;
  operationId: string;
  stage: 'COMPILE';
  outputDirectory: string;
  compiledFiles: string[];
  outputSha256s: Record<string, string>;
  diagnostics: string[];
  durationMs: number;
  version: string;
  abi: string;
  cancellationRequested?: boolean;
  evidenceType: string;
}

export interface Aapt2LinkRequest {
  projectId: string;
  snapshotId: string;
  operationId: string;
  compiledResourceFiles: string[];
  manifest: string;
  resourceDirectories?: string[];
  assetsDirectory?: string;
  androidJar: string;
  outputApk: string;
  packageId?: number;
  minSdk?: number;
  targetSdk?: number;
  timeoutMs?: number;
}

export interface Aapt2LinkResult {
  success: boolean;
  operationId: string;
  stage: 'LINK';
  outputApk: string;
  byteSize: number;
  sha256Hex: string;
  diagnostics: string[];
  durationMs: number;
  version: string;
  abi: string;
  cancellationRequested?: boolean;
  evidenceType: string;
}

export interface Aapt2CancelResult {
  operationId: string;
  cancellationRequested: boolean;
  message?: string;
  evidenceType: string;
}

export interface NativeReadBuildTextFileResult {
  read: boolean;
  relativePath: string;
  content: string;
  byteSize: number;
  sha256Hex: string;
  evidenceType: string;
}

export interface NativeApkBuilderToolchainStatus {
  pluginId: string;
  pluginVersion: string;
  zipPackReady: boolean;
  zipAlignReady: boolean;
  smaliReady: boolean;
  baksmaliReady: boolean;
  aapt2Ready: boolean;
  aapt2?: Aapt2CapabilityStatus;
  apksigReady: boolean;
  dexAndSignReady: boolean;
  fullLocalBuildReady: boolean;
  rootRequired: boolean;
  evidenceType: string;
}

export interface NativeZipAlignResult {
  aligned: boolean;
  alignNative16Kb: boolean;
  alignedStoredCount: number;
  paddingBytesAdded: number;
  outputRelativePath: string;
  byteSize: number;
  sha256Hex: string;
  evidenceType: string;
}

export interface NativeSmaliAssembleResult {
  assembled: boolean;
  apiLevel: number;
  outputDexRelativePath: string;
  byteSize: number;
  sha256Hex: string;
  dexMagicValid: boolean;
  evidenceType: string;
}

export interface NativeDexDisassembleResult {
  disassembled: boolean;
  apiLevel: number;
  outputDirRelativePath: string;
  smaliFileCount: number;
  evidenceType: string;
}

export type NativeSigningCustodyMode = 'ANDROID_KEYSTORE' | 'USER_KEYSTORE_FILE';

export interface NativeSignApkRequest {
  projectId: string;
  snapshotId: string;
  inputRelativePath: string;
  outputRelativePath: string;
  custodyMode: NativeSigningCustodyMode;
  keyAlias: string;
  keystoreRelativePath?: string;
  /** Held strictly in memory for this single call; never logged or persisted. */
  storePassword?: string;
  /** Held strictly in memory for this single call; never logged or persisted. */
  keyPassword?: string;
  v1SigningEnabled?: boolean;
  v2SigningEnabled?: boolean;
  v3SigningEnabled?: boolean;
}

export interface NativeSignApkResult {
  signed: boolean;
  verifiedIndependently: boolean;
  custodyMode: NativeSigningCustodyMode;
  outputRelativePath: string;
  byteSize: number;
  sha256Hex: string;
  signerCertSha256: string | null;
  schemesApplied: string[];
  originalPrivateKeyRecoverable: false;
  evidenceType: string;
}

export interface NativeVerifyApkResult {
  verified: boolean;
  signerCertSha256: string | null;
  schemesApplied: string[];
  errorCount: number;
  warningCount: number;
  byteSize: number;
  sha256Hex: string;
  evidenceType: string;
}

export interface NativePluginHealth {
  pluginId: string;
  pluginVersion: string;
  contractVersion: number;
  state: string;
  safeMessage: string;
  supportedOperations: string[];
  evidenceType: string;
}

export interface NativeBuildToolchainProbe {
  pluginId: string;
  pluginVersion: string;
  sdkInt: number;
  release: string;
  supportedAbis: string[];
  abi64Bit: boolean;
  requires16KbAlignment: boolean;
  availableBytes: number;
  totalBytes: number;
  maxHeapBytes: number;
  availableProcessors: number;
  nativeLibsDir: string;
  canUseJavaZip: boolean;
  observedNativeTools: {
    aapt2: boolean;
    smali: boolean;
    baksmali: boolean;
    apksig: boolean;
  };
  dexAndSignReady: boolean;
  localCompilerReady: boolean;
  aapt2?: Aapt2CapabilityStatus;
  rootRequired: boolean;
  evidenceType: string;
}

export interface WriteBuildSnapshotChunkRequest {
  projectId: string;
  snapshotId: string;
  relativePath: string;
  dataBase64: string;
  offsetBytes: number;
  isFinal: boolean;
  expectedSha256?: string;
}

export interface WriteBuildSnapshotChunkResult {
  written: boolean;
  relativePath: string;
  bytesWritten: number;
  currentOffsetBytes: number;
  finalized: boolean;
  sha256Hex?: string;
  evidenceType: string;
}

export interface PrepareVerifiedBuildInstallRequest {
  verificationInstallable: boolean;
  projectId: string;
  apkRelativePaths: string[];
  expectedSha256s: Record<string, string>;
  baselineCertSha256?: string;
  buildId?: string;
}

export interface PrepareVerifiedBuildInstallResult {
  readyToPromptInstall: boolean;
  buildId: string | null;
  packageName: string;
  candidateVersionCode: number;
  installedVersionCode: number | null;
  candidateSignerCertSha256: string | null;
  candidateSignerCertSha256s: string[];
  installedSignerCertSha256: string | null;
  installedSignerCertSha256s: string[];
  splitCount: number;
  totalBytes: number;
  availableBytes: number;
  storageOk: boolean;
  canRequestPackageInstalls: boolean;
  signerMismatch: boolean;
  downgradeDetected: boolean;
  requiresUninstallFirst: boolean;
  requiresUserConfirmation: true;
  autoInstalled: false;
  evidenceType: string;
}

export interface ReaApkBuilderNativePlugin {
  checkToolchain(): Promise<NativeApkBuilderToolchainStatus>;
  zipAlignApk(opts: {
    projectId: string;
    snapshotId: string;
    inputRelativePath: string;
    outputRelativePath: string;
    alignNative16Kb?: boolean;
  }): Promise<NativeZipAlignResult>;
  assembleSmali(opts: {
    projectId: string;
    snapshotId: string;
    smaliDirRelativePath?: string;
    smaliRelativePaths?: string[];
    outputDexRelativePath?: string;
    apiLevel?: number;
  }): Promise<NativeSmaliAssembleResult>;
  disassembleDex(opts: {
    projectId: string;
    snapshotId: string;
    inputDexRelativePath: string;
    outputDirRelativePath?: string;
    apiLevel?: number;
    classes?: string[];
  }): Promise<NativeDexDisassembleResult>;
  compileResources(opts: Record<string, unknown> | Aapt2CompileRequest): Promise<Aapt2CompileResult>;
  linkResources?(opts: Aapt2LinkRequest): Promise<Aapt2LinkResult>;
  selfTestAapt2?(opts?: { forceRerun?: boolean }): Promise<Aapt2CapabilityStatus>;
  cancelAapt2Operation?(opts: { operationId: string }): Promise<Aapt2CancelResult>;
  readBuildTextFile?(opts: {
    projectId: string;
    snapshotId: string;
    relativePath: string;
  }): Promise<NativeReadBuildTextFileResult>;
  signApk(opts: NativeSignApkRequest): Promise<NativeSignApkResult>;
  verifyApk(opts: {
    projectId: string;
    snapshotId: string;
    targetRelativePath: string;
  }): Promise<NativeVerifyApkResult>;
  checkHealth(): Promise<NativePluginHealth>;
}

export interface ReaBuildCapabilitiesNativePlugin {
  getBuildToolchainProbe(): Promise<NativeBuildToolchainProbe>;
}

export interface ReaBuildWorkspaceNativePlugin {
  writeBuildSnapshotChunk(
    opts: WriteBuildSnapshotChunkRequest,
  ): Promise<WriteBuildSnapshotChunkResult>;
}

export interface ReaBuildInstallerNativePlugin {
  prepareVerifiedBuildInstall(
    opts: PrepareVerifiedBuildInstallRequest,
  ): Promise<PrepareVerifiedBuildInstallResult>;
}

export interface NativeApkBuildPlugins {
  apkBuilder: ReaApkBuilderNativePlugin;
  capabilities: ReaBuildCapabilitiesNativePlugin;
  workspace: ReaBuildWorkspaceNativePlugin;
  installer: ReaBuildInstallerNativePlugin;
}

export interface NativeApkBuildBridge {
  readonly isAvailable: boolean;
  checkToolchain(): Promise<NativeBuildResult<NativeApkBuilderToolchainStatus>>;
  getBuildToolchainProbe(): Promise<NativeBuildResult<NativeBuildToolchainProbe>>;
  checkHealth(): Promise<NativeBuildResult<NativePluginHealth>>;
  zipAlignApk(opts: {
    projectId: string;
    snapshotId: string;
    inputRelativePath: string;
    outputRelativePath: string;
    alignNative16Kb?: boolean;
  }): Promise<NativeBuildResult<NativeZipAlignResult>>;
  assembleSmali(opts: {
    projectId: string;
    snapshotId: string;
    smaliDirRelativePath?: string;
    smaliRelativePaths?: string[];
    outputDexRelativePath?: string;
    apiLevel?: number;
  }): Promise<NativeBuildResult<NativeSmaliAssembleResult>>;
  disassembleDex(opts: {
    projectId: string;
    snapshotId: string;
    inputDexRelativePath: string;
    outputDirRelativePath?: string;
    apiLevel?: number;
    classes?: string[];
  }): Promise<NativeBuildResult<NativeDexDisassembleResult>>;
  compileResources(
    opts: Record<string, unknown> | Aapt2CompileRequest,
  ): Promise<NativeBuildResult<Aapt2CompileResult>>;
  linkResources?(opts: Aapt2LinkRequest): Promise<NativeBuildResult<Aapt2LinkResult>>;
  selfTestAapt2?(opts?: { forceRerun?: boolean }): Promise<NativeBuildResult<Aapt2CapabilityStatus>>;
  cancelAapt2Operation?(opts: { operationId: string }): Promise<NativeBuildResult<Aapt2CancelResult>>;
  readBuildTextFile?(opts: {
    projectId: string;
    snapshotId: string;
    relativePath: string;
  }): Promise<NativeBuildResult<NativeReadBuildTextFileResult>>;
  signApk(opts: NativeSignApkRequest): Promise<NativeBuildResult<NativeSignApkResult>>;
  verifyApk(opts: {
    projectId: string;
    snapshotId: string;
    targetRelativePath: string;
  }): Promise<NativeBuildResult<NativeVerifyApkResult>>;
  writeSnapshotFileChunked(opts: {
    projectId: string;
    snapshotId: string;
    relativePath: string;
    bytes: Uint8Array;
    chunkSizeBytes?: number;
    expectedSha256?: string;
  }): Promise<
    NativeBuildResult<{
      relativePath: string;
      chunkCount: number;
      totalBytes: number;
      sha256Hex: string;
    }>
  >;
  prepareVerifiedBuildInstall(
    opts: PrepareVerifiedBuildInstallRequest,
  ): Promise<NativeBuildResult<PrepareVerifiedBuildInstallResult>>;
}

function isCapacitorAndroidRuntime(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

function mapError(err: unknown, secretsToRedact: readonly string[] = []): NativeBuildResult<never> {
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
      ? err.code
      : 'NATIVE_CALL_FAILED';
  let message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string'
        ? err.message
        : 'Native APK build bridge call failed.';
  for (const secret of secretsToRedact) {
    if (secret && secret.length > 0) {
      message = message.split(secret).join('[REDACTED]');
    }
  }
  return { ok: false, code, message: message.slice(0, 400) };
}

function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return globalThis.btoa(binary);
}

let cachedDefaultPlugins: NativeApkBuildPlugins | null = null;

function getDefaultCapacitorPlugins(): NativeApkBuildPlugins {
  if (!cachedDefaultPlugins) {
    cachedDefaultPlugins = {
      apkBuilder: registerPlugin<ReaApkBuilderNativePlugin>('ReaApkBuilder'),
      capabilities: registerPlugin<ReaBuildCapabilitiesNativePlugin>('ReaCapabilities'),
      workspace: registerPlugin<ReaBuildWorkspaceNativePlugin>('ReaWorkspace'),
      installer: registerPlugin<ReaBuildInstallerNativePlugin>('ReaPackageInstaller'),
    };
  }
  return cachedDefaultPlugins;
}

/**
 * Creates a typed native APK build bridge. Pass `plugins` to inject fakes in
 * Node unit tests; omit to bind Capacitor plugins on native Android devices.
 */
export function createNativeApkBuildBridge(options?: {
  plugins?: NativeApkBuildPlugins;
  isNativeAvailable?: boolean;
}): NativeApkBuildBridge {
  const isAvailable = options?.isNativeAvailable ?? (options?.plugins ? true : isCapacitorAndroidRuntime());

  const getPlugins = (): NativeApkBuildPlugins | null => {
    if (!isAvailable) return null;
    return options?.plugins ?? getDefaultCapacitorPlugins();
  };

  const unavailable = (): NativeBuildResult<never> => ({
    ok: false,
    code: 'NATIVE_BRIDGE_UNAVAILABLE',
    message: 'On-device Android APK build plugins are only available in the native Android app.',
  });

  const invoke = async <T>(
    fn: (plugins: NativeApkBuildPlugins) => Promise<T>,
    secretsToRedact: readonly string[] = [],
  ): Promise<NativeBuildResult<T>> => {
    const plugins = getPlugins();
    if (!plugins) return unavailable();
    try {
      const data = await fn(plugins);
      return { ok: true, data };
    } catch (err) {
      return mapError(err, secretsToRedact);
    }
  };

  return {
    isAvailable,

    checkToolchain() {
      return invoke((p) => p.apkBuilder.checkToolchain());
    },

    getBuildToolchainProbe() {
      return invoke((p) => p.capabilities.getBuildToolchainProbe());
    },

    checkHealth() {
      return invoke((p) => p.apkBuilder.checkHealth());
    },

    zipAlignApk(opts) {
      return invoke((p) => p.apkBuilder.zipAlignApk(opts));
    },

    assembleSmali(opts) {
      return invoke((p) => p.apkBuilder.assembleSmali(opts));
    },

    disassembleDex(opts) {
      return invoke((p) => p.apkBuilder.disassembleDex(opts));
    },

    compileResources(opts) {
      return invoke((p) => p.apkBuilder.compileResources(opts));
    },

    linkResources(opts) {
      return invoke((p) => {
        if (typeof p.apkBuilder.linkResources !== 'function') {
          throw Object.assign(new Error('Native plugin does not implement linkResources.'), {
            code: 'AAPT2_NOT_PACKAGED',
          });
        }
        return p.apkBuilder.linkResources(opts);
      });
    },

    selfTestAapt2(opts) {
      return invoke((p) => {
        if (typeof p.apkBuilder.selfTestAapt2 !== 'function') {
          throw Object.assign(new Error('Native plugin does not implement selfTestAapt2.'), {
            code: 'AAPT2_NOT_PACKAGED',
          });
        }
        return opts ? p.apkBuilder.selfTestAapt2(opts) : p.apkBuilder.selfTestAapt2();
      });
    },

    cancelAapt2Operation(opts) {
      return invoke((p) => {
        if (typeof p.apkBuilder.cancelAapt2Operation !== 'function') {
          throw Object.assign(new Error('Native plugin does not implement cancelAapt2Operation.'), {
            code: 'AAPT2_NOT_PACKAGED',
          });
        }
        return p.apkBuilder.cancelAapt2Operation(opts);
      });
    },

    readBuildTextFile(opts) {
      return invoke((p) => {
        if (typeof p.apkBuilder.readBuildTextFile !== 'function') {
          throw Object.assign(new Error('Native plugin does not implement readBuildTextFile.'), {
            code: 'NATIVE_METHOD_UNAVAILABLE',
          });
        }
        return p.apkBuilder.readBuildTextFile(opts);
      });
    },

    signApk(opts) {
      const secrets = [opts.storePassword ?? '', opts.keyPassword ?? ''];
      return invoke((p) => p.apkBuilder.signApk(opts), secrets);
    },

    verifyApk(opts) {
      return invoke((p) => p.apkBuilder.verifyApk(opts));
    },

    async writeSnapshotFileChunked(opts) {
      const plugins = getPlugins();
      if (!plugins) return unavailable();
      if (opts.bytes.byteLength === 0) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: 'Snapshot file payload must be non-empty.',
        };
      }

      const chunkSize = Math.min(
        MAX_NATIVE_SNAPSHOT_CHUNK_BYTES,
        Math.max(1024, Math.floor(opts.chunkSizeBytes ?? MAX_NATIVE_SNAPSHOT_CHUNK_BYTES)),
      );
      const computedSha256 = (opts.expectedSha256 ?? (await sha256HexBytes(opts.bytes)))
        .trim()
        .toLowerCase();

      let offset = 0;
      let chunkCount = 0;
      let finalRelativePath = opts.relativePath;

      try {
        while (offset < opts.bytes.byteLength) {
          const end = Math.min(offset + chunkSize, opts.bytes.byteLength);
          const slice = opts.bytes.subarray(offset, end);
          const isFinal = end >= opts.bytes.byteLength;
          const res = await plugins.workspace.writeBuildSnapshotChunk({
            projectId: opts.projectId,
            snapshotId: opts.snapshotId,
            relativePath: opts.relativePath,
            dataBase64: encodeBase64(slice),
            offsetBytes: offset,
            isFinal,
            expectedSha256: isFinal ? computedSha256 : undefined,
          });
          if (!res.written || res.currentOffsetBytes !== end) {
            return {
              ok: false,
              code: 'OFFSET_MISMATCH',
              message: `Snapshot chunk write offset mismatch (expected=${end}, got=${res.currentOffsetBytes}).`,
            };
          }
          if (isFinal && res.sha256Hex && res.sha256Hex.toLowerCase() !== computedSha256) {
            return {
              ok: false,
              code: 'HASH_MISMATCH',
              message: 'Final snapshot file SHA-256 reported by native workspace did not match.',
            };
          }
          finalRelativePath = res.relativePath;
          offset = end;
          chunkCount += 1;
        }
        return {
          ok: true,
          data: {
            relativePath: finalRelativePath,
            chunkCount,
            totalBytes: opts.bytes.byteLength,
            sha256Hex: computedSha256,
          },
        };
      } catch (err) {
        return mapError(err);
      }
    },

    async prepareVerifiedBuildInstall(opts) {
      if (!opts.verificationInstallable) {
        return {
          ok: false,
          code: 'UNVERIFIED_BUILD_REJECTED',
          message: 'Unsigned or unverified builds cannot be prepared for installation.',
        };
      }
      return invoke((p) => p.installer.prepareVerifiedBuildInstall(opts));
    },
  };
}
