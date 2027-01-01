/**
 * Unified APK build execution bridge coordinating:
 *  - Dedicated secret-free persistent storage (buildPersistenceStore)
 *  - On-device native Android plugins (nativeApkBuildBridge)
 *  - Optional isolated host rebuild worker (HTTP chunked uploads + downloads)
 *  - Incremental stage caching, crash recovery, resource-aware scheduling
 *  - Independent 7-gate APK verification and reproducible build manifests
 *
 * Bearer tokens and ephemeral signing passwords remain strictly in memory and
 * are NEVER written to IndexedDB, localStorage, manifests, or logs.
 */

import type { WorkingCopyRevision } from '../../core/models';
import {
  checkHostRebuildHealth,
  dispatchHostRebuildStage,
  validateHostRebuildEndpoint,
  verifyDownloadedRebuildArtifact,
  type HostRebuildConfig,
  type HostRebuildHealthStatus,
} from '../../engines/hostRebuildClient';
import {
  REBUILD_PIPELINE_STAGES,
  createInitialBuildStageRecords,
  findForbiddenSecretKeys,
  isValidSha256Hex,
  mapClientStageToHostStages,
  sha256HexBytes,
  type BuildArtifactRef,
  type BuildJobMode,
  type BuildJobRecord,
  type BuildTargetFormat,
  type ExecutionTarget,
  type RebuildStage,
  type SigningProfileSummary,
} from './buildContracts';
import {
  BuildManifestStore,
  createReproducibleBuildManifest,
  type ReproducibleBuildManifest,
} from './buildManifestStore';
import { buildOverlayBundleFromRevisions } from './buildInputManifest';
import { validateCanonicalStageGraph } from './canonicalStageGraph';
import {
  createSplitBundleManifest,
  validateSplitApkSetConsistency,
  type ApkBundleFormat,
  type SplitApkVerificationRecord,
  type SplitConsistencyReport,
} from './splitApkBundle';
import type { BuildPersistenceStore } from './buildPersistenceStore';
import {
  createBuildStageCheckpoint,
  evaluateBuildScheduleDecision,
  planBuildCrashRecovery,
  type BuildRecoveryPlan,
  type BuildScheduleDecision,
} from './buildRecoveryScheduler';
import type { ImmutableBuildSnapshot } from './buildSnapshotManager';
import {
  IncrementalBuildCacheStore,
  computeStageCacheKey,
  planIncrementalStageReuse,
} from './incrementalBuildCache';
import {
  verifyBuiltApkIndependently,
  type ExternalSignatureVerificationEvidence,
  type IndependentApkVerificationReport,
} from './independentApkVerifier';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
  type NativeApkBuilderToolchainStatus,
  type NativeBuildResult,
  type NativeBuildToolchainProbe,
  type NativeSigningCustodyMode,
  type PrepareVerifiedBuildInstallResult,
} from './nativeApkBuildBridge';

export interface EphemeralNativeSigningCredentials {
  custodyMode: NativeSigningCustodyMode;
  keyAlias: string;
  keystoreRelativePath?: string;
  /** Held strictly in memory for this single call; never logged or persisted. */
  storePassword?: string;
  /** Held strictly in memory for this single call; never logged or persisted. */
  keyPassword?: string;
}

export const DEFAULT_HOST_UPLOAD_CHUNK_BYTES = 512 * 1024;

export interface HostUploadedArtifact {
  artifactId: string;
  relativePath: string;
  byteSize: number;
  sha256Hex: string;
}

export interface UnifiedBuildCapabilityProbe {
  nativeAvailable: boolean;
  nativeToolchain: NativeApkBuilderToolchainStatus | null;
  deviceProbe: NativeBuildToolchainProbe | null;
  hostEnabled: boolean;
  hostHealth: HostRebuildHealthStatus | null;
  recommendedTarget: ExecutionTarget;
  dexAndSignReady: boolean;
  fullLocalBuildReady: boolean;
  hostWorkerReady: boolean;
  summary: string;
}

export interface StageExecutionOutcome {
  ok: boolean;
  outputDigestSha256?: string;
  outputRelativePath?: string;
  outputByteSize?: number;
  outputArtifactId?: string;
  outputVerified?: boolean;
  artifactBytes?: Uint8Array;
  signatureVerification?: ExternalSignatureVerificationEvidence | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface ExecuteBuildPlanInput {
  jobId: string;
  projectId: string;
  snapshot: ImmutableBuildSnapshot;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  revisionIds: string[];
  /** Actual working-copy revisions forwarded via chunked binary overlay upload to host worker. */
  revisions?: WorkingCopyRevision[];
  /** Optional relative paths explicitly deleted in the working copy overlay. */
  deletedPaths?: string[];
  /** Optional unknown/opaque binary source APK entry paths preserved verbatim for reconciliation. */
  preservedUnknownPaths?: string[];
  /** Raw source APK bytes uploaded to the host rebuild worker before dispatching stages. */
  sourceApkBytes?: Uint8Array;
  /** Optional pre-uploaded host artifact ID when the caller already uploaded sourceApkBytes. */
  hostSourceArtifactId?: string;
  /** Optional split APK verification records required to pass consistency gating when targetFormat is 'split_apks'. */
  splitApkRecords?: SplitApkVerificationRecord[];
  /** Optional bundle container format associated with splitApkRecords. */
  splitBundleFormat?: Exclude<ApkBundleFormat, 'unknown'>;
  signingProfile: SigningProfileSummary | null;
  signingCustodyChanged?: boolean;
  /**
   * Ephemeral in-memory signing credentials used ONLY for native `signApk`.
   * NEVER written to IndexedDB, localStorage, checkpoints, manifests, or logs.
   */
  ephemeralSigning?: EphemeralNativeSigningCredentials | null;
  /** Optional signing schemes enabled when calling native `signApk`. */
  nativeSigningSchemes?: { v1?: boolean; v2?: boolean; v3?: boolean };
  /** Optional scoped `android.jar` path inside the snapshot for on-device AAPT2 linking. */
  androidJarRelativePath?: string;
  sourcePackageName?: string | null;
  /** Optional per-stage custom input hashes for deterministic incremental caching. */
  stageInputHashes?: Partial<Record<RebuildStage, Record<string, string>>>;
  /** Optional device telemetry; when omitted, native probe values are used where available. */
  telemetry?: {
    availableRamMb: number | null;
    availableStorageBytes: number | null;
    batteryPercent?: number | null;
    isCharging?: boolean | null;
    thermalState?: 'NOMINAL' | 'FAIR' | 'SEVERE' | 'CRITICAL' | 'UNKNOWN' | null;
    activeBuildCount?: number;
  };
  /** Optional host execution override when using OPTIONAL_HOST_WORKER. */
  preferredTarget?: ExecutionTarget;
  /** Optional hook to probe whether a prior checkpoint file is still present on disk. */
  probeCheckpointFile?: (relativePath: string) => {
    exists: boolean;
    sizeBytes: number;
    sha256?: string;
  };
  /**
   * Optional stage executor override for testing or custom runtime orchestration.
   * When omitted, the bridge routes stages through the selected real adapter.
   */
  stageExecutor?: (ctx: {
    stage: RebuildStage;
    target: ExecutionTarget;
    toolchainId: string;
    toolchainVersion: string;
    signal?: AbortSignal;
  }) => Promise<StageExecutionOutcome>;
  /** Optional abort signal for user cancellation. */
  signal?: AbortSignal;
  nowIso?: () => string;
}

export interface BuildExecutionResult {
  job: BuildJobRecord;
  schedule: BuildScheduleDecision;
  recovery: BuildRecoveryPlan;
  reusedStages: RebuildStage[];
  executedStages: RebuildStage[];
  manifest: ReproducibleBuildManifest | null;
  verification: IndependentApkVerificationReport | null;
  splitConsistency?: SplitConsistencyReport | null;
  persisted: boolean;
}

export interface BuildExecutionBridge {
  probeCapabilities(): Promise<UnifiedBuildCapabilityProbe>;
  stageSnapshotToNative(
    snapshot: ImmutableBuildSnapshot,
    files: ReadonlyArray<{ relativePath: string; bytes: Uint8Array }>,
  ): Promise<
    NativeBuildResult<{
      snapshotId: string;
      stagedFiles: Array<{ relativePath: string; sha256Hex: string; totalBytes: number; chunkCount: number }>;
    }>
  >;
  uploadArtifactToHost(input: {
    projectId: string;
    fileName: string;
    bytes: Uint8Array;
    chunkSizeBytes?: number;
    ttlMs?: number;
  }): Promise<
    | { ok: true; artifact: HostUploadedArtifact; chunkCount: number }
    | { ok: false; code: string; message: string }
  >;
  downloadAndVerifyHostArtifact(
    artifactId: string,
    expected: { sha256Hex: string; byteSize: number },
  ): Promise<
    | { ok: true; bytes: Uint8Array; sha256Hex: string; byteSize: number }
    | { ok: false; code: string; message: string }
  >;
  runBuildPlan(input: ExecuteBuildPlanInput): Promise<BuildExecutionResult>;
  prepareVerifiedInstall(input: {
    projectId: string;
    buildId: string;
    verification: IndependentApkVerificationReport;
    apkRelativePaths: string[];
    expectedSha256s: Record<string, string>;
    baselineCertSha256?: string;
  }): Promise<NativeBuildResult<PrepareVerifiedBuildInstallResult>>;
}

function buildAuthHeaders(
  config: HostRebuildConfig,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const token = config.bearerToken?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

const NON_ARTIFACT_VALIDATION_STAGES: ReadonlySet<RebuildStage> = new Set([
  'VALIDATE_PROJECT',
  'VALIDATE_EDITS',
  'COMPARE_AND_REPORT',
]);

const ARTIFACT_PRODUCING_STAGES: ReadonlySet<RebuildStage> = new Set([
  'PACKAGE_APK',
  'ALIGN_APK',
  'SIGN_APK',
]);

function redactToken(text: string, config?: HostRebuildConfig | null): string {
  const token = config?.bearerToken?.trim();
  if (!token) return text.slice(0, 400);
  return text.split(token).join('[REDACTED_TOKEN]').slice(0, 400);
}

function isSafeRelativeRevisionPath(raw: string): boolean {
  const normalized = raw.trim().replace(/\\/g, '/');
  if (!normalized || normalized.length > 256) return false;
  if (normalized.startsWith('/') || normalized.includes('\0') || raw.includes('\\')) return false;
  const parts = normalized.split('/');
  return parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

function parseSmaliRootDir(artifactPath: string): { smaliRoot: string; dexEntryName: string } | null {
  const normalized = artifactPath.trim().replace(/\\/g, '/');
  if (!normalized.toLowerCase().endsWith('.smali')) return null;
  const firstSlash = normalized.indexOf('/');
  if (firstSlash <= 0) return null;
  const root = normalized.slice(0, firstSlash);
  if (root === 'smali') return { smaliRoot: root, dexEntryName: 'classes.dex' };
  const match = /^smali_classes([2-9]|[1-9][0-9]+)$/.exec(root);
  if (!match) return null;
  return { smaliRoot: root, dexEntryName: `classes${match[1]}.dex` };
}

function stripOutScopePrefix(relPath: string): string {
  const clean = relPath.trim().replace(/\\/g, '/');
  return clean.startsWith('out/') ? clean.slice(4) : clean;
}

function encodeUtf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function redactEphemeralSecrets(text: string, creds?: EphemeralNativeSigningCredentials | null): string {
  let out = text;
  if (creds?.storePassword) out = out.split(creds.storePassword).join('[REDACTED]');
  if (creds?.keyPassword) out = out.split(creds.keyPassword).join('[REDACTED]');
  return out.slice(0, 400);
}

/**
 * Creates the unified BuildExecutionBridge.
 */
export function createBuildExecutionBridge(options: {
  persistence: BuildPersistenceStore;
  nativeBridge?: NativeApkBuildBridge;
  hostConfig?: HostRebuildConfig | null;
  fetchFn?: typeof fetch;
}): BuildExecutionBridge {
  const persistence = options.persistence;
  const nativeBridge = options.nativeBridge ?? createNativeApkBuildBridge();
  const hostConfig = options.hostConfig ?? null;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  const ensureHostEndpoint = () => {
    if (!hostConfig || !hostConfig.enabled) {
      return {
        ok: false as const,
        code: 'HOST_DISABLED',
        message: 'Optional host rebuild worker is disabled.',
      };
    }
    const check = validateHostRebuildEndpoint(hostConfig.endpointUrl);
    if (!check.ok) {
      return { ok: false as const, code: check.code, message: check.message };
    }
    if (typeof fetchFn !== 'function') {
      return {
        ok: false as const,
        code: 'FETCH_UNAVAILABLE',
        message: 'HTTP fetch API is unavailable in this runtime.',
      };
    }
    return { ok: true as const, baseUrl: check.normalizedBaseUrl, config: hostConfig };
  };

  return {
    async probeCapabilities(): Promise<UnifiedBuildCapabilityProbe> {
      const [toolchainRes, deviceProbeRes, hostHealth] = await Promise.all([
        nativeBridge.isAvailable ? nativeBridge.checkToolchain() : Promise.resolve(null),
        nativeBridge.isAvailable ? nativeBridge.getBuildToolchainProbe() : Promise.resolve(null),
        hostConfig?.enabled ? checkHostRebuildHealth(hostConfig, fetchFn) : Promise.resolve(null),
      ]);

      const nativeToolchain = toolchainRes && toolchainRes.ok ? toolchainRes.data : null;
      const deviceProbe = deviceProbeRes && deviceProbeRes.ok ? deviceProbeRes.data : null;
      const dexAndSignReady = Boolean(
        nativeToolchain?.dexAndSignReady || deviceProbe?.dexAndSignReady,
      );
      const fullLocalBuildReady = Boolean(
        nativeToolchain?.fullLocalBuildReady || deviceProbe?.localCompilerReady,
      );
      const hostWorkerReady = Boolean(hostHealth?.reachable);

      let recommendedTarget: ExecutionTarget = 'IN_PROCESS_JS';
      let summary = 'No full APK compiler backend is ready; only inspection and fail-closed validation are available.';
      const aapt2Status = nativeToolchain?.aapt2;
      const aapt2ProbeText = aapt2Status
        ? `[${aapt2Status.state}] ${aapt2Status.message}`
        : 'librea_aapt2.so self-test not reported';
      if (fullLocalBuildReady) {
        recommendedTarget = 'NATIVE_ANDROID_NDK';
        summary = `On-device native APK toolchain reports full local build readiness (${aapt2ProbeText}).`;
      } else if (hostWorkerReady) {
        recommendedTarget = 'OPTIONAL_HOST_WORKER';
        summary = dexAndSignReady
          ? `On-device DEX/smali/align/sign libraries are ready; resource compilation/linking uses authenticated remote host worker (version ${hostHealth?.toolchainVersion ?? 'unknown'}) because on-device AAPT2 is unavailable (${aapt2ProbeText}).`
          : `Isolated host rebuild worker is reachable (version ${hostHealth?.toolchainVersion ?? 'unknown'}).`;
      } else if (dexAndSignReady) {
        recommendedTarget = 'NATIVE_ANDROID_JVM';
        summary = `On-device DEX/smali/align/sign libraries are ready; resource linking is unavailable locally (${aapt2ProbeText}) — attach an authenticated remote host worker or package ABI-matched librea_aapt2.so.`;
      }

      return {
        nativeAvailable: nativeBridge.isAvailable,
        nativeToolchain,
        deviceProbe,
        hostEnabled: Boolean(hostConfig?.enabled),
        hostHealth,
        recommendedTarget,
        dexAndSignReady,
        fullLocalBuildReady,
        hostWorkerReady,
        summary,
      };
    },

    async stageSnapshotToNative(snapshot, files) {
      if (!nativeBridge.isAvailable) {
        return {
          ok: false,
          code: 'NATIVE_BRIDGE_UNAVAILABLE',
          message: 'Native Android workspace is unavailable for snapshot staging.',
        };
      }
      const stagedFiles: Array<{
        relativePath: string;
        sha256Hex: string;
        totalBytes: number;
        chunkCount: number;
      }> = [];

      for (const file of files) {
        const res = await nativeBridge.writeSnapshotFileChunked({
          projectId: snapshot.projectId,
          snapshotId: snapshot.snapshotId,
          relativePath: file.relativePath,
          bytes: file.bytes,
        });
        if (!res.ok) return res;
        stagedFiles.push(res.data);
      }

      await persistence.saveSnapshot(snapshot);
      return {
        ok: true,
        data: {
          snapshotId: snapshot.snapshotId,
          stagedFiles,
        },
      };
    },

    async uploadArtifactToHost(input) {
      const host = ensureHostEndpoint();
      if (!host.ok) return host;
      if (input.bytes.byteLength === 0) {
        return {
          ok: false,
          code: 'EMPTY_UPLOAD',
          message: 'Cannot upload an empty artifact to host rebuild worker.',
        };
      }

      try {
        const expectedSha256 = await sha256HexBytes(input.bytes);
        const chunkSizeBytes = Math.min(
          1024 * 1024,
          Math.max(1024, Math.floor(input.chunkSizeBytes ?? DEFAULT_HOST_UPLOAD_CHUNK_BYTES)),
        );

        const initRes = await fetchFn(`${host.baseUrl}/v1/rebuild/uploads`, {
          method: 'POST',
          headers: buildAuthHeaders(host.config, {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({
            projectId: input.projectId,
            fileName: input.fileName,
            totalBytes: input.bytes.byteLength,
            expectedSha256,
            chunkSizeBytes,
            ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
          }),
        });
        const initBody = (await initRes.json().catch(() => null)) as {
          ok?: boolean;
          upload?: { uploadId?: string; chunkSizeBytes?: number; expectedChunkCount?: number };
          error?: { code?: string; message?: string };
        } | null;
        if (!initRes.ok || !initBody?.ok || !initBody.upload?.uploadId) {
          return {
            ok: false,
            code: initBody?.error?.code ?? 'HOST_UPLOAD_INIT_FAILED',
            message: redactToken(
              initBody?.error?.message ?? `Host upload init failed with HTTP ${initRes.status}.`,
              host.config,
            ),
          };
        }

        const uploadId = initBody.upload.uploadId;
        const effectiveChunkSize = initBody.upload.chunkSizeBytes ?? chunkSizeBytes;
        let chunkIndex = 0;
        let offset = 0;

        while (offset < input.bytes.byteLength) {
          const end = Math.min(offset + effectiveChunkSize, input.bytes.byteLength);
          const slice = input.bytes.slice(offset, end);
          const chunkSha = await sha256HexBytes(slice);

          const chunkRes = await fetchFn(
            `${host.baseUrl}/v1/rebuild/uploads/${encodeURIComponent(uploadId)}/chunks/${chunkIndex}`,
            {
              method: 'PUT',
              headers: buildAuthHeaders(host.config, {
                Accept: 'application/json',
                'Content-Type': 'application/octet-stream',
                'X-Chunk-Sha256': chunkSha,
              }),
              body: slice,
            },
          );
          const chunkBody = (await chunkRes.json().catch(() => null)) as {
            ok?: boolean;
            error?: { code?: string; message?: string };
          } | null;
          if (!chunkRes.ok || !chunkBody?.ok) {
            return {
              ok: false,
              code: chunkBody?.error?.code ?? 'HOST_CHUNK_UPLOAD_FAILED',
              message: redactToken(
                chunkBody?.error?.message ??
                  `Host chunk ${chunkIndex} upload failed with HTTP ${chunkRes.status}.`,
                host.config,
              ),
            };
          }
          offset = end;
          chunkIndex += 1;
        }

        const finalRes = await fetchFn(
          `${host.baseUrl}/v1/rebuild/uploads/${encodeURIComponent(uploadId)}/finalize`,
          {
            method: 'POST',
            headers: buildAuthHeaders(host.config, {
              Accept: 'application/json',
            }),
          },
        );
        const finalBody = (await finalRes.json().catch(() => null)) as {
          ok?: boolean;
          artifact?: HostUploadedArtifact;
          error?: { code?: string; message?: string };
        } | null;
        if (!finalRes.ok || !finalBody?.ok || !finalBody.artifact) {
          return {
            ok: false,
            code: finalBody?.error?.code ?? 'HOST_UPLOAD_FINALIZE_FAILED',
            message: redactToken(
              finalBody?.error?.message ?? `Host upload finalize failed with HTTP ${finalRes.status}.`,
              host.config,
            ),
          };
        }

        if (finalBody.artifact.sha256Hex.toLowerCase() !== expectedSha256) {
          return {
            ok: false,
            code: 'HOST_UPLOAD_HASH_MISMATCH',
            message: 'Finalized host artifact digest did not match local SHA-256.',
          };
        }

        return { ok: true, artifact: finalBody.artifact, chunkCount: chunkIndex };
      } catch (err) {
        return {
          ok: false,
          code: 'HOST_UPLOAD_ERROR',
          message: redactToken(
            err instanceof Error ? err.message : 'Host chunked upload failed.',
            host.config,
          ),
        };
      }
    },

    async downloadAndVerifyHostArtifact(artifactId, expected) {
      const host = ensureHostEndpoint();
      if (!host.ok) return host;

      try {
        const res = await fetchFn(
          `${host.baseUrl}/v1/rebuild/artifacts/${encodeURIComponent(artifactId)}/download`,
          {
            method: 'GET',
            headers: buildAuthHeaders(host.config),
          },
        );
        if (!res.ok) {
          return {
            ok: false,
            code: 'HOST_DOWNLOAD_FAILED',
            message: redactToken(`Host artifact download failed with HTTP ${res.status}.`, host.config),
          };
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const verification = await verifyDownloadedRebuildArtifact(bytes, expected);
        if (!verification.ok) {
          return {
            ok: false,
            code: verification.code,
            message: verification.message,
          };
        }
        const headerSha = res.headers.get('x-artifact-sha256')?.trim().toLowerCase();
        if (headerSha && headerSha !== verification.actualSha256Hex) {
          return {
            ok: false,
            code: 'SHA256_MISMATCH',
            message: 'Response X-Artifact-Sha256 header conflicted with downloaded bytes.',
          };
        }
        return {
          ok: true,
          bytes,
          sha256Hex: verification.actualSha256Hex,
          byteSize: verification.actualByteSize,
        };
      } catch (err) {
        return {
          ok: false,
          code: 'HOST_DOWNLOAD_ERROR',
          message: redactToken(
            err instanceof Error ? err.message : 'Host artifact download failed.',
            host.config,
          ),
        };
      }
    },

    async runBuildPlan(input: ExecuteBuildPlanInput): Promise<BuildExecutionResult> {
      const nowIso = input.nowIso ?? (() => new Date().toISOString());
      const createdAt = nowIso();

      const forbiddenInput = findForbiddenSecretKeys({
        jobId: input.jobId,
        projectId: input.projectId,
        revisionIds: input.revisionIds,
        signingProfile: input.signingProfile,
        stageInputHashes: input.stageInputHashes,
      });
      if (forbiddenInput.length > 0) {
        throw new Error(
          `Build plan rejected forbidden secret key(s): ${forbiddenInput.join(', ')}. Keep passwords and tokens strictly in ephemeral memory.`,
        );
      }

      const caps = await this.probeCapabilities();
      const target: ExecutionTarget = input.preferredTarget ?? caps.recommendedTarget;
      const toolchainId =
        target === 'OPTIONAL_HOST_WORKER'
          ? 'host_rebuild_worker'
          : target === 'NATIVE_ANDROID_JVM' || target === 'NATIVE_ANDROID_NDK'
            ? 'rea_apk_builder_native'
            : 'in_process_js';
      const toolchainVersion =
        target === 'OPTIONAL_HOST_WORKER'
          ? (caps.hostHealth?.toolchainVersion ?? 'unavailable')
          : (caps.nativeToolchain?.pluginVersion ?? '1.0.0');

      const cache = new IncrementalBuildCacheStore({ nowIso });
      await persistence.hydrateCache(input.projectId, cache);

      const manifestStore = new BuildManifestStore({ nowIso });
      await persistence.hydrateManifestStore(input.projectId, manifestStore);

      const priorCheckpoints = await persistence.listCheckpoints(input.jobId);
      const telemetry = input.telemetry ?? {
        availableRamMb: caps.deviceProbe ? Math.floor(caps.deviceProbe.maxHeapBytes / (1024 * 1024)) : 1024,
        availableStorageBytes: caps.deviceProbe ? caps.deviceProbe.availableBytes : 512 * 1024 * 1024,
        thermalState: 'NOMINAL' as const,
        activeBuildCount: 0,
      };
      const schedule = evaluateBuildScheduleDecision(telemetry, {
        jobId: input.jobId,
        estimatedRamMb: 256,
        requiredStorageBytes: 64 * 1024 * 1024,
        mode: input.mode,
      });

      const recovery = planBuildCrashRecovery({
        expected: {
          jobId: input.jobId,
          projectId: input.projectId,
          snapshotId: input.snapshot.snapshotId,
          snapshotDigestSha256: input.snapshot.snapshotDigestSha256,
          toolchainId,
          toolchainVersion,
          targetApiLevel: input.targetApiLevel,
          alignNative16Kb: input.alignNative16Kb,
          mode: input.mode,
        },
        checkpoints: priorCheckpoints,
        probeFile:
          input.probeCheckpointFile ??
          ((relativePath) => {
            const match = priorCheckpoints.find((cp) => cp.outputRelativePath === relativePath);
            if (!match) return { exists: false, sizeBytes: 0 };
            return {
              exists: true,
              sizeBytes: match.outputByteSize,
              sha256: match.outputDigestSha256,
            };
          }),
      });

      const stageKeys = {} as Record<RebuildStage, string>;
      const stageInputs: Record<
        string,
        {
          cacheKey: string;
          toolchainId: string;
          toolchainVersion: string;
          signingCustodyChanged?: boolean;
        }
      > = {};

      for (const stage of REBUILD_PIPELINE_STAGES) {
        const key = await computeStageCacheKey({
          stage,
          sourceApkSha256: input.snapshot.sourceApkSha256,
          inputEntryHashes: {
            snapshotDigest: input.snapshot.snapshotDigestSha256,
            ...(input.stageInputHashes?.[stage] ?? {}),
          },
          toolchainId,
          toolchainVersion,
          targetApiLevel: input.targetApiLevel,
          alignNative16Kb: input.alignNative16Kb,
          signingCertSha256: input.signingProfile?.certSha256 ?? null,
        });
        stageKeys[stage] = key;
        stageInputs[stage] = {
          cacheKey: key,
          toolchainId,
          toolchainVersion,
          signingCustodyChanged: Boolean(input.signingCustodyChanged),
        };
      }

      const reusePlan = planIncrementalStageReuse({
        cache,
        mode: input.mode,
        stageInputs,
      });

      const job: BuildJobRecord = {
        jobId: input.jobId,
        projectId: input.projectId,
        sourceApkSha256: input.snapshot.sourceApkSha256,
        sourcePackageName: input.sourcePackageName ?? null,
        mode: input.mode,
        targetFormat: input.targetFormat,
        revisionIds: [...input.revisionIds],
        signingProfile: input.signingProfile,
        executionTarget: target,
        status: 'running',
        currentStage: null,
        stages: createInitialBuildStageRecords(input.jobId, createdAt),
        artifacts: [],
        createdAtIso: createdAt,
        updatedAtIso: createdAt,
        cancelledByUser: false,
        verificationReport: null,
        outputMetadata: null,
        failureSummary: null,
      };

      await persistence.saveSnapshot(input.snapshot);

      if (schedule.decision === 'DEFER' || schedule.decision === 'BLOCK_INSUFFICIENT_RESOURCES') {
        job.status = 'failed';
        job.failureSummary = `Build deferred by scheduler (${schedule.decision}): ${schedule.reasons.join(' ')}`;
        job.updatedAtIso = nowIso();
        await persistence.saveJob(job);
        return {
          job,
          schedule,
          recovery,
          reusedStages: [],
          executedStages: [],
          manifest: null,
          verification: null,
          persisted: true,
        };
      }

      const reusableSet = new Set<RebuildStage>([
        ...reusePlan.reusableStages,
        ...recovery.resumableStages,
      ]);
      const reusedStages: RebuildStage[] = [];
      const executedStages: RebuildStage[] = [];
      const artifacts: BuildArtifactRef[] = [];
      let emittedApkBytes: Uint8Array | null = null;
      let emittedSigEvidence: ExternalSignatureVerificationEvidence | null = null;
      const hostWorkerActive = Boolean(
        !input.stageExecutor && target === 'OPTIONAL_HOST_WORKER' && hostConfig?.enabled,
      );
      const nativeWorkerActive = Boolean(
        !input.stageExecutor &&
          (target === 'NATIVE_ANDROID_JVM' || target === 'NATIVE_ANDROID_NDK') &&
          nativeBridge.isAvailable,
      );
      let activeHostArtifactId: string | null = input.hostSourceArtifactId?.trim() || null;
      let finalHostArtifact: {
        artifactId: string;
        sha256Hex: string;
        byteSize: number;
      } | null = null;

      // Native on-device pipeline state (strictly per-run, in-memory only).
      let nativeBaseApkRel = 'staging/base.apk';
      let nativeOverlayApkRel: string | null = null;
      const nativeDexEntries: Array<{ entryName: string; relativePath: string; expectedSha256: string }> = [];
      let nativePackagedApkRel: string | null = null;
      let nativeAlignedApkRel: string | null = null;
      let nativePackagedAlreadyAligned = false;
      let nativeSignedApkRel: string | null = null;
      let nativeFinalApkRel: string | null = null;
      let nativeFinalDigestSha256: string | null = null;
      let nativeFinalByteSize = 0;

      if (hostWorkerActive && !activeHostArtifactId) {
        if (!input.sourceApkBytes || input.sourceApkBytes.byteLength === 0) {
          job.status = 'failed';
          job.currentStage = 'RECONSTRUCT_STAGING';
          job.failureSummary =
            'Host build rejected (MISSING_SOURCE_APK_BYTES): sourceApkBytes or hostSourceArtifactId is required before dispatching host rebuild stages.';
          job.updatedAtIso = nowIso();
          await persistence.saveJob(job);
          return {
            job,
            schedule,
            recovery,
            reusedStages: [],
            executedStages: [],
            manifest: null,
            verification: null,
            persisted: true,
          };
        }

        const uploadRes = await this.uploadArtifactToHost({
          projectId: input.projectId,
          fileName: 'base.apk',
          bytes: input.sourceApkBytes,
        });
        if (!uploadRes.ok) {
          job.status = 'failed';
          job.currentStage = 'RECONSTRUCT_STAGING';
          job.failureSummary = `Host source APK upload failed (${uploadRes.code}): ${uploadRes.message}`;
          job.updatedAtIso = nowIso();
          await persistence.saveJob(job);
          return {
            job,
            schedule,
            recovery,
            reusedStages: [],
            executedStages: [],
            manifest: null,
            verification: null,
            persisted: true,
          };
        }
        activeHostArtifactId = uploadRes.artifact.artifactId;
      }

      const forwardedRevisions = input.revisions ?? [];
      let hostOverlayArtifactId: string | null = null;
      let hostOverlayManifestSha256: string | null = null;
      let stageEnvelopeRevisions: WorkingCopyRevision[] = forwardedRevisions;

      if (
        hostWorkerActive &&
        (forwardedRevisions.length > 0 ||
          (input.deletedPaths && input.deletedPaths.length > 0) ||
          (input.preservedUnknownPaths && input.preservedUnknownPaths.length > 0))
      ) {
        const packedOverlay = await buildOverlayBundleFromRevisions({
          projectId: input.projectId,
          snapshotId: input.snapshot.snapshotId,
          sourceApkSha256: input.snapshot.sourceApkSha256,
          revisions: forwardedRevisions,
          deletedPaths: input.deletedPaths,
          preservedUnknownPaths: input.preservedUnknownPaths,
          createdAtIso: createdAt,
        });
        if (!packedOverlay.ok) {
          job.status = 'failed';
          job.currentStage = 'RECONSTRUCT_STAGING';
          job.failureSummary = `Overlay bundle packing failed (${packedOverlay.code}): ${packedOverlay.message}`;
          job.updatedAtIso = nowIso();
          await persistence.saveJob(job);
          return {
            job,
            schedule,
            recovery,
            reusedStages: [],
            executedStages: [],
            manifest: null,
            verification: null,
            persisted: true,
          };
        }
        const overlayUploadRes = await this.uploadArtifactToHost({
          projectId: input.projectId,
          fileName: 'overlay.zip',
          bytes: packedOverlay.bundle.bytes,
        });
        if (!overlayUploadRes.ok) {
          job.status = 'failed';
          job.currentStage = 'RECONSTRUCT_STAGING';
          job.failureSummary = `Host overlay bundle upload failed (${overlayUploadRes.code}): ${overlayUploadRes.message}`;
          job.updatedAtIso = nowIso();
          await persistence.saveJob(job);
          return {
            job,
            schedule,
            recovery,
            reusedStages: [],
            executedStages: [],
            manifest: null,
            verification: null,
            persisted: true,
          };
        }
        hostOverlayArtifactId = overlayUploadRes.artifact.artifactId;
        hostOverlayManifestSha256 = packedOverlay.bundle.manifest.manifestDigestSha256;
        // Strip raw content bodies from JSON metadata envelopes once uploaded as a binary chunked overlay.
        stageEnvelopeRevisions = forwardedRevisions.map((r) => ({ ...r, content: '' }));
      }

      for (const stage of REBUILD_PIPELINE_STAGES) {
        const rec = job.stages.find((s) => s.clientStage === stage)!;
        job.currentStage = stage;

        if (input.signal?.aborted) {
          rec.status = 'cancelled';
          rec.errorCode = 'ABORTED';
          rec.errorMessage = 'Build cancelled by user.';
          job.status = 'cancelled';
          job.cancelledByUser = true;
          job.failureSummary = `Build cancelled at stage ${stage}.`;
          break;
        }

        // Never skip output stages when a live host or native build must produce verified final bytes.
        const mustRunForLiveOutput =
          (hostWorkerActive || nativeWorkerActive) &&
          (ARTIFACT_PRODUCING_STAGES.has(stage) ||
            stage === 'VERIFY_OUTPUT' ||
            (nativeWorkerActive &&
              (stage === 'RECONSTRUCT_STAGING' ||
                stage === 'COMPILE_RESOURCES' ||
                stage === 'ASSEMBLE_SMALI')));
        // SIGN_APK is never silently reused if custody changed or it's non-resumable in recovery.
        const canReuse =
          input.mode === 'incremental' &&
          stage !== 'SIGN_APK' &&
          !mustRunForLiveOutput &&
          reusableSet.has(stage) &&
          !input.stageExecutor;
        const canReuseWithExecutor =
          input.mode === 'incremental' &&
          stage !== 'SIGN_APK' &&
          reusePlan.reusableStages.includes(stage) &&
          Boolean(input.stageExecutor);

        if (canReuse || canReuseWithExecutor) {
          const cached = cache.get(stage, stageKeys[stage], toolchainId, toolchainVersion, {
            mode: input.mode,
            signingCustodyChanged: input.signingCustodyChanged,
          });
          if (cached.reusable && cached.entry) {
            rec.status = 'skipped';
            rec.executionSucceeded = true;
            rec.artifactProduced = ARTIFACT_PRODUCING_STAGES.has(stage);
            rec.outputVerified = true;
            rec.verificationPassed = true;
            rec.outputDigestSha256 = cached.entry.artifactDigestSha256;
            rec.startedAtIso = nowIso();
            rec.completedAtIso = nowIso();
            reusedStages.push(stage);
            continue;
          }
        }

        rec.status = 'running';
        rec.attempt += 1;
        rec.startedAtIso = nowIso();

        let outcome: StageExecutionOutcome;
        if (input.stageExecutor) {
          outcome = await input.stageExecutor({
            stage,
            target,
            toolchainId,
            toolchainVersion,
            signal: input.signal,
          });
        } else if (hostWorkerActive && hostConfig) {
          if (NON_ARTIFACT_VALIDATION_STAGES.has(stage)) {
            outcome = {
              ok: true,
              outputDigestSha256: input.snapshot.snapshotDigestSha256,
              outputByteSize: 0,
              outputVerified: true,
            };
          } else {
            const hostStages = mapClientStageToHostStages(stage);
            let combinedOutcome: StageExecutionOutcome = {
              ok: false,
              errorCode: 'HOST_STAGE_UNMAPPED',
              errorMessage: `No canonical host stage mapped for ${stage}.`,
            };
            for (const hostStage of hostStages) {
              const shouldRegisterOutput =
                hostStage === 'PACKAGE_APK' ||
                hostStage === 'ZIPALIGN' ||
                hostStage === 'SIGN_APK';
              const hostRes = await dispatchHostRebuildStage(
                hostConfig,
                hostStage,
                {
                  projectId: input.projectId,
                  sourceApkSha256: input.snapshot.sourceApkSha256,
                  sourcePackageName: input.sourcePackageName ?? null,
                  sourceSigningCertSha256: input.signingProfile?.certSha256 ?? null,
                  revisions: stageEnvelopeRevisions,
                  signingProfile: input.signingProfile,
                  inputArtifactId: activeHostArtifactId ?? undefined,
                  ...(hostStage === 'APPLY_EDITS' && hostOverlayArtifactId
                    ? {
                        overlayArtifactId: hostOverlayArtifactId,
                        overlayManifestSha256: hostOverlayManifestSha256 ?? undefined,
                      }
                    : {}),
                  registerOutputArtifact: shouldRegisterOutput,
                },
                {
                  fetchFn,
                  signal: input.signal,
                },
              );
              if (!hostRes.ok) {
                combinedOutcome = {
                  ok: false,
                  errorCode: hostRes.code,
                  errorMessage: hostRes.message,
                };
                break;
              }
              const out = hostRes.output;
              if (out?.artifactId) {
                activeHostArtifactId = out.artifactId;
                if (shouldRegisterOutput) {
                  finalHostArtifact = {
                    artifactId: out.artifactId,
                    sha256Hex: out.sha256Hex,
                    byteSize: out.byteSize,
                  };
                }
              }
              const reportedSchemes = Array.isArray(out?.schemesVerified)
                ? out.schemesVerified
                : Array.isArray(out?.schemesApplied)
                  ? out.schemesApplied
                  : [];
              combinedOutcome = {
                ok: true,
                outputDigestSha256: out?.sha256Hex,
                outputByteSize: out?.byteSize,
                outputArtifactId: out?.artifactId,
                outputVerified: shouldRegisterOutput ? false : Boolean(out?.sha256Hex),
                signatureVerification: out?.signatureValid
                  ? {
                      verified: true,
                      signerCertSha256: out.signingCertSha256,
                      schemesVerified: reportedSchemes,
                      detail: hostRes.detail,
                    }
                  : null,
              };
            }
            outcome = combinedOutcome;
          }
        } else if (nativeWorkerActive) {
          const projectId = input.projectId;
          const snapshotId = input.snapshot.snapshotId;
          const nativeRevs = input.revisions ?? [];
          const smaliRevs = nativeRevs.filter((r) => parseSmaliRootDir(r.artifactPath) !== null);
          const resourceRevs = nativeRevs.filter((r) => {
            const p = r.artifactPath.trim().replace(/\\/g, '/');
            return p === 'AndroidManifest.xml' || p.startsWith('res/');
          });

          if (stage === 'VALIDATE_PROJECT') {
            if (!input.sourceApkBytes || input.sourceApkBytes.byteLength === 0) {
              outcome = {
                ok: false,
                errorCode: 'MISSING_SOURCE_APK_BYTES',
                errorMessage: 'On-device native build requires sourceApkBytes to stage base.apk.',
              };
            } else {
              const actualSha = (await sha256HexBytes(input.sourceApkBytes)).toLowerCase();
              const expectedSha = input.snapshot.sourceApkSha256.trim().toLowerCase();
              if (expectedSha && !/^0{64}$/.test(expectedSha) && actualSha !== expectedSha) {
                outcome = {
                  ok: false,
                  errorCode: 'SOURCE_APK_DIGEST_MISMATCH',
                  errorMessage: 'Provided sourceApkBytes SHA-256 did not match immutable snapshot sourceApkSha256.',
                };
              } else {
                outcome = {
                  ok: true,
                  outputDigestSha256: actualSha,
                  outputByteSize: input.sourceApkBytes.byteLength,
                  outputVerified: true,
                };
              }
            }
          } else if (stage === 'VALIDATE_EDITS') {
            const unsafe = nativeRevs.find((r) => !isSafeRelativeRevisionPath(r.artifactPath));
            if (unsafe) {
              outcome = {
                ok: false,
                errorCode: 'INVALID_REVISION_PATH',
                errorMessage: `Unsafe working-copy revision path rejected: ${unsafe.artifactPath.slice(0, 80)}.`,
              };
            } else {
              outcome = {
                ok: true,
                outputDigestSha256: input.snapshot.snapshotDigestSha256,
                outputByteSize: 0,
                outputVerified: true,
              };
            }
          } else if (stage === 'RECONSTRUCT_STAGING') {
            const baseBytes = input.sourceApkBytes;
            if (!baseBytes || baseBytes.byteLength === 0) {
              outcome = {
                ok: false,
                errorCode: 'MISSING_SOURCE_APK_BYTES',
                errorMessage: 'sourceApkBytes is required to stage base.apk on device.',
              };
            } else {
              const stageBaseRes = await nativeBridge.writeSnapshotFileChunked({
                projectId,
                snapshotId,
                relativePath: 'base.apk',
                bytes: baseBytes,
              });
              if (!stageBaseRes.ok) {
                outcome = {
                  ok: false,
                  errorCode: stageBaseRes.code,
                  errorMessage: `Failed staging base.apk: ${stageBaseRes.message}`,
                };
              } else {
                nativeBaseApkRel = stageBaseRes.data.relativePath.includes('staging/')
                  ? `staging/${stageBaseRes.data.relativePath.split('staging/').pop()!}`
                  : 'staging/base.apk';
                let stagedBytes = stageBaseRes.data.totalBytes;
                let failedMsg: { code: string; message: string } | null = null;
                for (const rev of nativeRevs) {
                  const cleanRel = rev.artifactPath.trim().replace(/\\/g, '/');
                  const payloadBytes = encodeUtf8Bytes(rev.content ?? '');
                  if (payloadBytes.byteLength === 0) continue;
                  const sRes = await nativeBridge.writeSnapshotFileChunked({
                    projectId,
                    snapshotId,
                    relativePath: cleanRel,
                    bytes: payloadBytes,
                  });
                  if (!sRes.ok) {
                    failedMsg = { code: sRes.code, message: `Failed staging ${cleanRel}: ${sRes.message}` };
                    break;
                  }
                  stagedBytes += sRes.data.totalBytes;
                }
                outcome = failedMsg
                  ? { ok: false, errorCode: failedMsg.code, errorMessage: failedMsg.message }
                  : {
                      ok: true,
                      outputDigestSha256: stageBaseRes.data.sha256Hex,
                      outputRelativePath: nativeBaseApkRel,
                      outputByteSize: stagedBytes,
                      outputVerified: true,
                    };
              }
            }
          } else if (stage === 'COMPILE_RESOURCES') {
            if (resourceRevs.length === 0) {
              outcome = {
                ok: true,
                outputDigestSha256: input.snapshot.snapshotDigestSha256,
                outputByteSize: 0,
                outputVerified: true,
              };
            } else if (!caps.nativeToolchain?.aapt2Ready) {
              const liveAapt2 = caps.nativeToolchain?.aapt2;
              const liveCode = liveAapt2?.failureCode ?? 'AAPT2_NOT_PACKAGED';
              const fallbackNote = caps.hostWorkerReady
                ? ' Authenticated remote host worker is reachable as fallback (OPTIONAL_HOST_WORKER).'
                : ' Configure an authenticated remote host worker or stage ABI-matched librea_aapt2.so.';
              outcome = {
                ok: false,
                errorCode: liveCode,
                errorMessage:
                  `${liveAapt2 ? `[${liveAapt2.state}] ${liveAapt2.message}` : 'On-device AAPT2 is not ready for resource/manifest edits.'}${fallbackNote}`,
              };
            } else if (
              typeof nativeBridge.linkResources !== 'function'
            ) {
              outcome = {
                ok: false,
                errorCode: 'AAPT2_NOT_PACKAGED',
                errorMessage: 'Native plugin does not implement linkResources.',
              };
            } else {
              const resFiles = resourceRevs
                .map((r) => `staging/${r.artifactPath.trim().replace(/\\/g, '/')}`)
                .filter((p) => p.startsWith('staging/res/'));
              const manifestRel = resourceRevs.some(
                (r) => r.artifactPath.trim().replace(/\\/g, '/') === 'AndroidManifest.xml',
              )
                ? 'staging/AndroidManifest.xml'
                : null;
              if (!manifestRel) {
                outcome = {
                  ok: false,
                  errorCode: 'MISSING_ANDROID_MANIFEST',
                  errorMessage: 'Linking modified resources on device requires staging/AndroidManifest.xml.',
                };
              } else {
                let compiledFiles: string[] = [];
                let compileError: { code: string; message: string } | null = null;
                if (resFiles.length > 0) {
                  const compRes = await nativeBridge.compileResources({
                    projectId,
                    snapshotId,
                    operationId: `${input.jobId}_compile_res`,
                    inputFiles: resFiles,
                    resourceRoot: 'staging/res',
                    outputDirectory: 'out/compiled_res',
                  });
                  if (!compRes.ok || !compRes.data.success) {
                    compileError = {
                      code: compRes.ok ? 'AAPT2_COMPILE_FAILED' : compRes.code,
                      message: compRes.ok ? 'On-device AAPT2 compile did not succeed.' : compRes.message,
                    };
                  } else {
                    compiledFiles = compRes.data.compiledFiles;
                  }
                }
                if (compileError) {
                  outcome = { ok: false, errorCode: compileError.code, errorMessage: compileError.message };
                } else {
                  const linkRes = await nativeBridge.linkResources({
                    projectId,
                    snapshotId,
                    operationId: `${input.jobId}_link_res`,
                    compiledResourceFiles: compiledFiles,
                    manifest: manifestRel,
                    androidJar: input.androidJarRelativePath ?? 'staging/android.jar',
                    outputApk: 'out/resources.ap_',
                    targetSdk: input.targetApiLevel,
                  });
                  if (!linkRes.ok || !linkRes.data.success) {
                    outcome = {
                      ok: false,
                      errorCode: linkRes.ok ? 'AAPT2_LINK_FAILED' : linkRes.code,
                      errorMessage: linkRes.ok ? 'On-device AAPT2 link did not succeed.' : linkRes.message,
                    };
                  } else {
                    nativeOverlayApkRel = linkRes.data.outputApk;
                    outcome = {
                      ok: true,
                      outputDigestSha256: linkRes.data.sha256Hex,
                      outputRelativePath: linkRes.data.outputApk,
                      outputByteSize: linkRes.data.byteSize,
                      outputVerified: true,
                    };
                  }
                }
              }
            }
          } else if (stage === 'ASSEMBLE_SMALI') {
            if (smaliRevs.length === 0) {
              outcome = {
                ok: true,
                outputDigestSha256: input.snapshot.snapshotDigestSha256,
                outputByteSize: 0,
                outputVerified: true,
              };
            } else {
              const grouped = new Map<string, { dexEntryName: string; paths: string[] }>();
              for (const rev of smaliRevs) {
                const parsed = parseSmaliRootDir(rev.artifactPath);
                if (!parsed) continue;
                const entry = grouped.get(parsed.smaliRoot) ?? {
                  dexEntryName: parsed.dexEntryName,
                  paths: [],
                };
                entry.paths.push(`staging/${rev.artifactPath.trim().replace(/\\/g, '/')}`);
                grouped.set(parsed.smaliRoot, entry);
              }
              const orderedGroups = Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
              let totalDexBytes = 0;
              let primaryDigest = '';
              let assembleError: { code: string; message: string } | null = null;
              nativeDexEntries.length = 0;

              for (const [, grp] of orderedGroups) {
                const outRel = `out/${grp.dexEntryName}`;
                const asmRes = await nativeBridge.assembleSmali({
                  projectId,
                  snapshotId,
                  smaliRelativePaths: grp.paths,
                  outputDexRelativePath: outRel,
                  apiLevel: input.targetApiLevel,
                });
                if (!asmRes.ok || !asmRes.data.assembled || !asmRes.data.dexMagicValid) {
                  assembleError = {
                    code: asmRes.ok ? 'SMALI_ASSEMBLY_FAILED' : asmRes.code,
                    message: asmRes.ok
                      ? `On-device Smali assembly failed for ${grp.dexEntryName}.`
                      : asmRes.message,
                  };
                  break;
                }
                nativeDexEntries.push({
                  entryName: grp.dexEntryName,
                  relativePath: asmRes.data.outputDexRelativePath,
                  expectedSha256: asmRes.data.sha256Hex,
                });
                totalDexBytes += asmRes.data.byteSize;
                if (!primaryDigest) primaryDigest = asmRes.data.sha256Hex;
              }

              if (assembleError) {
                outcome = { ok: false, errorCode: assembleError.code, errorMessage: assembleError.message };
              } else {
                const combinedDigest =
                  nativeDexEntries.length === 1
                    ? primaryDigest
                    : await sha256HexBytes(
                        encodeUtf8Bytes(
                          nativeDexEntries.map((d) => `${d.entryName}:${d.expectedSha256}`).join('\n'),
                        ),
                      );
                outcome = {
                  ok: true,
                  outputDigestSha256: combinedDigest,
                  outputRelativePath: nativeDexEntries[0]?.relativePath,
                  outputByteSize: totalDexBytes,
                  outputVerified: true,
                };
              }
            }
          } else if (stage === 'PACKAGE_APK') {
            if (typeof nativeBridge.packageApk !== 'function') {
              outcome = {
                ok: false,
                errorCode: 'NATIVE_METHOD_UNAVAILABLE',
                errorMessage: 'On-device ReaApkBuilderPlugin does not implement packageApk.',
              };
            } else {
              const pkgRes = await nativeBridge.packageApk({
                projectId,
                snapshotId,
                baseApkRelativePath: nativeBaseApkRel,
                outputRelativePath: 'out/rebuilt-aligned.apk',
                ...(nativeDexEntries.length > 0 ? { dexEntries: nativeDexEntries } : {}),
                ...(nativeOverlayApkRel ? { overlayApkRelativePath: nativeOverlayApkRel } : {}),
                stripStaleSignatures: true,
                alignNative16Kb: input.alignNative16Kb,
              });
              if (!pkgRes.ok || !pkgRes.data.packaged) {
                outcome = {
                  ok: false,
                  errorCode: pkgRes.ok ? 'PACKAGE_FAILED' : pkgRes.code,
                  errorMessage: pkgRes.ok ? 'On-device APK packaging failed.' : pkgRes.message,
                };
              } else if (!pkgRes.data.resourcesArscStored || !pkgRes.data.nativeLibsAllStored) {
                outcome = {
                  ok: false,
                  errorCode: 'UNCOMPRESSED_ENTRY_VIOLATION',
                  errorMessage: 'Packaged APK violated mandatory STORED compression for resources.arsc or native .so libraries.',
                };
              } else {
                nativePackagedApkRel = pkgRes.data.outputRelativePath;
                nativePackagedAlreadyAligned = Boolean(pkgRes.data.aligned);
                if (nativePackagedAlreadyAligned) {
                  nativeAlignedApkRel = pkgRes.data.outputRelativePath;
                }
                outcome = {
                  ok: true,
                  outputDigestSha256: pkgRes.data.sha256Hex,
                  outputRelativePath: pkgRes.data.outputRelativePath,
                  outputByteSize: pkgRes.data.byteSize,
                  outputVerified: true,
                };
              }
            }
          } else if (stage === 'ALIGN_APK') {
            const alignInput = nativePackagedApkRel;
            if (!alignInput) {
              outcome = {
                ok: false,
                errorCode: 'PACKAGE_OUTPUT_MISSING',
                errorMessage: 'Align stage requires a packaged APK from PACKAGE_APK.',
              };
            } else if (nativePackagedAlreadyAligned && nativeAlignedApkRel) {
              // Single-pass 0xd935 alignment was already completed inside packageApk.
              const prevPkg = job.stages.find((s) => s.clientStage === 'PACKAGE_APK');
              const pkgArt = artifacts.find(
                (a) =>
                  a.relativePath === nativeAlignedApkRel ||
                  a.relativePath.endsWith(`/${nativeAlignedApkRel}`),
              );
              outcome = {
                ok: true,
                outputDigestSha256: prevPkg?.outputDigestSha256 ?? undefined,
                outputRelativePath: nativeAlignedApkRel,
                outputByteSize: pkgArt?.byteSize ?? 0,
                outputVerified: true,
              };
            } else {
              const alignRes = await nativeBridge.zipAlignApk({
                projectId,
                snapshotId,
                inputRelativePath: alignInput,
                outputRelativePath: 'out/rebuilt-aligned.apk',
                alignNative16Kb: input.alignNative16Kb,
              });
              if (!alignRes.ok || !alignRes.data.aligned) {
                outcome = {
                  ok: false,
                  errorCode: alignRes.ok ? 'ALIGN_FAILED' : alignRes.code,
                  errorMessage: alignRes.ok ? 'On-device zipalign failed.' : alignRes.message,
                };
              } else {
                nativeAlignedApkRel = alignRes.data.outputRelativePath;
                outcome = {
                  ok: true,
                  outputDigestSha256: alignRes.data.sha256Hex,
                  outputRelativePath: alignRes.data.outputRelativePath,
                  outputByteSize: alignRes.data.byteSize,
                  outputVerified: true,
                };
              }
            }
          } else if (stage === 'SIGN_APK') {
            const creds = input.ephemeralSigning;
            if (!nativeAlignedApkRel) {
              outcome = {
                ok: false,
                errorCode: 'ALIGN_OUTPUT_MISSING',
                errorMessage: 'Sign stage requires an aligned APK from ALIGN_APK.',
              };
            } else if (!creds || !creds.keyAlias.trim()) {
              outcome = {
                ok: false,
                errorCode: 'SIGNING_CREDENTIALS_REQUIRED',
                errorMessage:
                  'Configure signing key custody (AndroidKeyStore alias or ephemeral PKCS12/JKS credentials) in memory before signing on device.',
              };
            } else {
              const signRes = await nativeBridge.signApk({
                projectId,
                snapshotId,
                inputRelativePath: nativeAlignedApkRel,
                outputRelativePath: 'out/rebuilt-signed.apk',
                custodyMode: creds.custodyMode,
                keyAlias: creds.keyAlias.trim(),
                ...(creds.keystoreRelativePath ? { keystoreRelativePath: creds.keystoreRelativePath } : {}),
                ...(creds.storePassword ? { storePassword: creds.storePassword } : {}),
                ...(creds.keyPassword ? { keyPassword: creds.keyPassword } : {}),
                v1SigningEnabled: input.nativeSigningSchemes?.v1 ?? true,
                v2SigningEnabled: input.nativeSigningSchemes?.v2 ?? true,
                v3SigningEnabled: input.nativeSigningSchemes?.v3 ?? true,
              });
              if (!signRes.ok || !signRes.data.signed || !signRes.data.verifiedIndependently) {
                outcome = {
                  ok: false,
                  errorCode: signRes.ok ? 'SIGNATURE_VERIFICATION_FAILED' : signRes.code,
                  errorMessage: redactEphemeralSecrets(
                    signRes.ok
                      ? 'On-device ApkSigner did not pass independent ApkVerifier check.'
                      : signRes.message,
                    creds,
                  ),
                };
              } else {
                nativeSignedApkRel = signRes.data.outputRelativePath;
                nativeFinalApkRel = signRes.data.outputRelativePath;
                nativeFinalDigestSha256 = signRes.data.sha256Hex;
                nativeFinalByteSize = signRes.data.byteSize;
                outcome = {
                  ok: true,
                  outputDigestSha256: signRes.data.sha256Hex,
                  outputRelativePath: signRes.data.outputRelativePath,
                  outputByteSize: signRes.data.byteSize,
                  outputVerified: true,
                  signatureVerification: {
                    verified: true,
                    signerCertSha256: signRes.data.signerCertSha256,
                    schemesVerified: signRes.data.schemesApplied,
                    detail: `Verified on device via Google ApkVerifier (${signRes.data.schemesApplied.join(', ')}).`,
                  },
                };
              }
            }
          } else if (stage === 'VERIFY_OUTPUT') {
            if (!nativeSignedApkRel) {
              outcome = {
                ok: false,
                errorCode: 'SIGNED_OUTPUT_MISSING',
                errorMessage: 'Verify stage requires a signed APK from SIGN_APK.',
              };
            } else {
              const verRes = await nativeBridge.verifyApk({
                projectId,
                snapshotId,
                targetRelativePath: nativeSignedApkRel,
              });
              if (!verRes.ok || !verRes.data.verified) {
                outcome = {
                  ok: false,
                  errorCode: verRes.ok ? 'SIGNATURE_VERIFICATION_FAILED' : verRes.code,
                  errorMessage: verRes.ok
                    ? `On-device ApkVerifier reported ${verRes.data.errorCount} error(s).`
                    : verRes.message,
                };
              } else {
                let readBackBytes: Uint8Array | undefined;
                if (typeof nativeBridge.readSnapshotFileChunked === 'function') {
                  const rb = await nativeBridge.readSnapshotFileChunked({
                    projectId,
                    snapshotId,
                    scope: 'out',
                    relativePath: stripOutScopePrefix(nativeSignedApkRel),
                    expectedSha256: verRes.data.sha256Hex,
                  });
                  if (!rb.ok) {
                    outcome = {
                      ok: false,
                      errorCode: rb.code,
                      errorMessage: `Failed reading back signed APK for independent verification: ${rb.message}`,
                    };
                  } else {
                    readBackBytes = rb.data.bytes;
                    outcome = {
                      ok: true,
                      outputDigestSha256: verRes.data.sha256Hex,
                      outputRelativePath: nativeSignedApkRel,
                      outputByteSize: verRes.data.byteSize,
                      outputVerified: true,
                      artifactBytes: readBackBytes,
                      signatureVerification: {
                        verified: true,
                        signerCertSha256: verRes.data.signerCertSha256,
                        schemesVerified: verRes.data.schemesApplied,
                        detail: `Verified on device via Google ApkVerifier (${verRes.data.schemesApplied.join(', ')}).`,
                      },
                    };
                  }
                } else {
                  outcome = {
                    ok: true,
                    outputDigestSha256: verRes.data.sha256Hex,
                    outputRelativePath: nativeSignedApkRel,
                    outputByteSize: verRes.data.byteSize,
                    outputVerified: true,
                    signatureVerification: {
                      verified: true,
                      signerCertSha256: verRes.data.signerCertSha256,
                      schemesVerified: verRes.data.schemesApplied,
                      detail: `Verified on device via Google ApkVerifier (${verRes.data.schemesApplied.join(', ')}).`,
                    },
                  };
                }
              }
            }
          } else {
            // COMPARE_AND_REPORT
            outcome = {
              ok: true,
              outputDigestSha256: nativeFinalDigestSha256 ?? input.snapshot.snapshotDigestSha256,
              outputRelativePath: nativeFinalApkRel ?? undefined,
              outputByteSize: nativeFinalByteSize,
              outputVerified: true,
            };
          }
        } else {
          outcome = {
            ok: false,
            errorCode: 'TOOLCHAIN_UNAVAILABLE',
            errorMessage: `Stage ${stage} requires a ready native APK compiler or an enabled isolated host worker.`,
          };
        }

        executedStages.push(stage);

        if (!outcome.ok) {
          rec.status = 'failed';
          rec.executionSucceeded = false;
          rec.artifactProduced = false;
          rec.outputVerified = false;
          rec.verificationPassed = false;
          rec.completedAtIso = nowIso();
          rec.errorCode = outcome.errorCode ?? 'STAGE_FAILED';
          rec.errorMessage = redactToken(
            outcome.errorMessage ?? `Stage ${stage} failed.`,
            hostConfig,
          );
          job.status = 'failed';
          job.failureSummary = `Stage ${stage} failed (${rec.errorCode}): ${rec.errorMessage}`;
          break;
        }

        rec.executionSucceeded = true;

        const isValidationStage = NON_ARTIFACT_VALIDATION_STAGES.has(stage);
        const isArtifactStage = ARTIFACT_PRODUCING_STAGES.has(stage);
        const rawDigest: string = outcome.outputDigestSha256?.trim().toLowerCase() ?? '';
        const hasValidDigest = isValidSha256Hex(rawDigest);

        // Never synthesize a fake digest by hashing the stage name.
        if (!hasValidDigest && (!isValidationStage || (rawDigest as string).length > 0)) {
          rec.status = 'failed';
          rec.artifactProduced = false;
          rec.outputVerified = false;
          rec.verificationPassed = false;
          rec.completedAtIso = nowIso();
          rec.errorCode = 'MISSING_STAGE_ARTIFACT_DIGEST';
          rec.errorMessage = `Stage ${stage} executed without returning a valid 64-character SHA-256 output digest.`;
          job.status = 'failed';
          job.failureSummary = `Stage ${stage} failed (MISSING_STAGE_ARTIFACT_DIGEST): ${rec.errorMessage}`;
          break;
        }

        if (outcome.outputVerified === false && !hostWorkerActive) {
          rec.status = 'failed';
          rec.artifactProduced = isArtifactStage || Boolean(outcome.outputArtifactId) || Boolean(outcome.artifactBytes?.byteLength);
          rec.outputVerified = false;
          rec.verificationPassed = false;
          rec.completedAtIso = nowIso();
          rec.errorCode = 'STAGE_OUTPUT_UNVERIFIED';
          rec.errorMessage = `Stage ${stage} output was explicitly marked unverified.`;
          job.status = 'failed';
          job.failureSummary = `Stage ${stage} failed (STAGE_OUTPUT_UNVERIFIED): ${rec.errorMessage}`;
          break;
        }

        const digest = hasValidDigest ? rawDigest : input.snapshot.snapshotDigestSha256;
        const byteSize = Math.max(0, outcome.outputByteSize ?? outcome.artifactBytes?.byteLength ?? 0);
        const rawRelPath = outcome.outputRelativePath?.trim();
        const relPath = rawRelPath
          ? rawRelPath.startsWith(`projects/${input.projectId}/`)
            ? rawRelPath
            : `${input.snapshot.layout.rootRelativePath}/${rawRelPath.replace(/^\/+/, '')}`
          : `${input.snapshot.layout.outputRelativePath}/${stage.toLowerCase()}.bin`;
        const stageOutputVerified =
          outcome.outputVerified !== undefined
            ? outcome.outputVerified
            : !hostWorkerActive || isValidationStage;

        rec.artifactProduced =
          isArtifactStage ||
          Boolean(outcome.outputArtifactId) ||
          Boolean(outcome.artifactBytes && outcome.artifactBytes.byteLength > 0) ||
          (!isValidationStage && hasValidDigest);
        rec.outputVerified = stageOutputVerified;
        rec.verificationPassed = stageOutputVerified;
        rec.status = 'succeeded';
        rec.completedAtIso = nowIso();
        rec.outputDigestSha256 = digest;

        if (outcome.artifactBytes) {
          emittedApkBytes = outcome.artifactBytes;
        }
        if (outcome.signatureVerification) {
          emittedSigEvidence = outcome.signatureVerification;
        }

        if (isArtifactStage) {
          artifacts.push({
            relativePath: relPath,
            kind:
              stage === 'SIGN_APK'
                ? 'signed_apk'
                : stage === 'ALIGN_APK'
                  ? 'aligned_apk'
                  : 'unsigned_apk',
            sha256Hex: digest,
            byteSize,
            verified: !hostWorkerActive && !outcome.artifactBytes && stageOutputVerified,
          });
        }

        const checkpoint = createBuildStageCheckpoint({
          jobId: input.jobId,
          projectId: input.projectId,
          snapshotId: input.snapshot.snapshotId,
          stage,
          snapshotDigestSha256: input.snapshot.snapshotDigestSha256,
          inputDigestSha256: stageKeys[stage],
          outputDigestSha256: digest,
          toolchainId,
          toolchainVersion,
          targetApiLevel: input.targetApiLevel,
          alignNative16Kb: input.alignNative16Kb,
          outputRelativePath: relPath,
          outputByteSize: byteSize,
          verificationPassed: rec.verificationPassed,
          createdAtIso: nowIso(),
        });
        await persistence.saveCheckpoint(checkpoint);

        if (stage !== 'SIGN_APK' && rec.verificationPassed) {
          cache.set({
            stage,
            cacheKey: stageKeys[stage],
            sourceApkSha256: input.snapshot.sourceApkSha256,
            toolchainId,
            toolchainVersion,
            targetApiLevel: input.targetApiLevel,
            alignNative16Kb: input.alignNative16Kb,
            signingCertSha256: input.signingProfile?.certSha256 ?? null,
            inputPaths: input.snapshot.overlays.map((o) => o.artifactPath),
            artifactDigestSha256: digest,
            artifacts: [{ relativePath: relPath, sha256Hex: digest, byteSize }],
          });
        }
      }

      let verification: IndependentApkVerificationReport | null = null;
      let manifest: ReproducibleBuildManifest | null = null;

      if (job.status === 'running' && hostWorkerActive) {
        if (!finalHostArtifact) {
          job.status = 'failed';
          job.failureSummary =
            'Host build did not register a downloadable output artifact (HOST_OUTPUT_ARTIFACT_MISSING).';
          for (const rec of job.stages) {
            if (ARTIFACT_PRODUCING_STAGES.has(rec.clientStage) || rec.clientStage === 'VERIFY_OUTPUT') {
              rec.outputVerified = false;
              rec.verificationPassed = false;
              if (rec.clientStage === 'VERIFY_OUTPUT') {
                rec.status = 'failed';
                rec.errorCode = 'HOST_OUTPUT_ARTIFACT_MISSING';
                rec.errorMessage = job.failureSummary;
              }
            }
          }
        } else {
          const downloaded = await this.downloadAndVerifyHostArtifact(
            finalHostArtifact.artifactId,
            {
              sha256Hex: finalHostArtifact.sha256Hex,
              byteSize: finalHostArtifact.byteSize,
            },
          );
          if (!downloaded.ok) {
            job.status = 'failed';
            job.failureSummary = `Host output artifact download/verification failed (${downloaded.code}): ${downloaded.message}`;
            const verifyRec = job.stages.find((s) => s.clientStage === 'VERIFY_OUTPUT');
            if (verifyRec) {
              verifyRec.status = 'failed';
              verifyRec.outputVerified = false;
              verifyRec.verificationPassed = false;
              verifyRec.errorCode = downloaded.code;
              verifyRec.errorMessage = downloaded.message;
            }
          } else {
            emittedApkBytes = downloaded.bytes;
          }
        }
      }

      if (job.status === 'running') {
        if (emittedApkBytes) {
          verification = await verifyBuiltApkIndependently(emittedApkBytes, {
            alignNative16Kb: input.alignNative16Kb,
            baselineSignerCertSha256: input.signingProfile?.certSha256 ?? null,
            signatureVerification: emittedSigEvidence,
            nowIso: nowIso(),
          });
          job.verificationReport = {
            allChecksPassed: verification.allChecksPassed,
            installableCandidate: verification.installableCandidate,
            signingIdentityChanged: verification.signingIdentityChanged,
            summary: verification.summary,
          };
          const outSha = await sha256HexBytes(emittedApkBytes);
          job.outputMetadata = {
            outputApkSha256: outSha,
            byteSize: emittedApkBytes.byteLength,
            packageName: input.sourcePackageName ?? null,
            versionCode: null,
          };

          if ((hostWorkerActive || nativeWorkerActive) && !verification.allChecksPassed) {
            job.status = 'failed';
            job.failureSummary = `Independent APK verification failed: ${verification.summary}`;
            const verifyRec = job.stages.find((s) => s.clientStage === 'VERIFY_OUTPUT');
            if (verifyRec) {
              verifyRec.status = 'failed';
              verifyRec.outputVerified = false;
              verifyRec.verificationPassed = false;
              verifyRec.errorCode = 'INDEPENDENT_VERIFICATION_FAILED';
              verifyRec.errorMessage = verification.summary;
            }
          } else if (verification.allChecksPassed) {
            for (const rec of job.stages) {
              if (rec.status === 'succeeded' && rec.outputVerified === false) {
                rec.outputVerified = true;
                rec.verificationPassed = true;
              }
            }
            for (const art of artifacts) {
              if (art.kind === 'signed_apk' || art.sha256Hex === outSha) {
                art.verified = true;
              }
            }
          }
        }

      }

      let splitConsistency: SplitConsistencyReport | null = null;
      if (job.status === 'running' && input.targetFormat === 'split_apks') {
        const graphCheck = validateCanonicalStageGraph();
        if (!graphCheck.ok) {
          job.status = 'failed';
          job.failureSummary = `Canonical stage graph validation failed: ${graphCheck.errors.join('; ')}`;
        } else if (input.splitApkRecords && input.splitApkRecords.length > 0) {
          splitConsistency = validateSplitApkSetConsistency(input.splitApkRecords, {
            require16KbAlignment: input.alignNative16Kb,
          });
          const splitManifest = await createSplitBundleManifest({
            projectId: input.projectId,
            buildId: input.jobId,
            format: input.splitBundleFormat ?? 'apks',
            splits: input.splitApkRecords,
            consistency: splitConsistency,
            createdAtIso: nowIso(),
          });
          job.splitSetSummary = {
            format: input.splitBundleFormat ?? 'apks',
            splitCount: input.splitApkRecords.length,
            installableSplitSet: splitConsistency.installableSplitSet,
            packageName: splitConsistency.packageName,
            versionCode: splitConsistency.versionCode,
            signerCertSha256: splitConsistency.signerCertSha256,
            detectedAbis: splitConsistency.detectedAbis,
            bundleDigestSha256: splitManifest.bundleDigestSha256,
            summary: splitConsistency.summary,
          };
          if (!splitConsistency.ok) {
            job.status = 'failed';
            job.failureSummary = `SPLIT_SET_INCONSISTENT: ${splitConsistency.summary}`;
            const verifyRec = job.stages.find((s) => s.clientStage === 'VERIFY_OUTPUT');
            if (verifyRec) {
              verifyRec.status = 'failed';
              verifyRec.outputVerified = false;
              verifyRec.verificationPassed = false;
              verifyRec.errorCode = 'SPLIT_SET_INCONSISTENT';
              verifyRec.errorMessage = splitConsistency.summary;
            }
          }
        }
      }

      if (job.status === 'running') {
        job.artifacts = artifacts;
        job.status = 'succeeded';
        manifest = await createReproducibleBuildManifest({
          buildId: input.jobId,
          projectId: input.projectId,
          snapshotId: input.snapshot.snapshotId,
          sourceApkSha256: input.snapshot.sourceApkSha256,
          revisionIds: input.revisionIds,
          mode: input.mode,
          targetFormat: input.targetFormat,
          targetApiLevel: input.targetApiLevel,
          alignNative16Kb: input.alignNative16Kb,
          toolchainVersions: [
            { toolId: toolchainId, version: toolchainVersion, executionTarget: target },
          ],
          signingProfileRef: input.signingProfile
            ? {
                profileId: input.signingProfile.profileId,
                label: input.signingProfile.label,
                kind: input.signingProfile.kind,
                certificateSha256: input.signingProfile.certSha256,
              }
            : null,
          outputApkSha256: job.outputMetadata?.outputApkSha256 ?? null,
          outputByteSize: job.outputMetadata?.byteSize ?? 0,
          outputArtifacts: artifacts,
          createdAtIso: nowIso(),
        });
        await manifestStore.save(manifest);
        await persistence.saveManifestStore(input.projectId, manifestStore);
      }

      job.updatedAtIso = nowIso();
      await persistence.saveCache(input.projectId, cache);
      await persistence.saveJob(job);

      return {
        job,
        schedule,
        recovery,
        reusedStages,
        executedStages,
        manifest,
        verification,
        splitConsistency,
        persisted: true,
      };
    },

    async prepareVerifiedInstall(input) {
      if (!input.verification.installableCandidate) {
        return {
          ok: false,
          code: 'UNVERIFIED_BUILD_REJECTED',
          message: 'Install pre-flight blocked: independent verification did not mark this build as an installable candidate.',
        };
      }
      return nativeBridge.prepareVerifiedBuildInstall({
        verificationInstallable: true,
        projectId: input.projectId,
        apkRelativePaths: input.apkRelativePaths,
        expectedSha256s: input.expectedSha256s,
        baselineCertSha256: input.baselineCertSha256,
        buildId: input.buildId,
      });
    },
  };
}
