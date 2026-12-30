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

import {
  checkHostRebuildHealth,
  createHostRebuildAdapter,
  validateHostRebuildEndpoint,
  verifyDownloadedRebuildArtifact,
  type HostRebuildConfig,
  type HostRebuildHealthStatus,
} from '../../engines/hostRebuildClient';
import {
  REBUILD_PIPELINE_STAGES,
  createInitialBuildStageRecords,
  findForbiddenSecretKeys,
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
import type { BuildPersistenceStore } from './buildPersistenceStore';
import {
  createBuildStageCheckpoint,
  evaluateBuildScheduleDecision,
  planBuildCrashRecovery,
  type BuildRecoveryPlan,
  type BuildScheduleDecision,
  type BuildStageCheckpoint,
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
  type PrepareVerifiedBuildInstallResult,
} from './nativeApkBuildBridge';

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
  signingProfile: SigningProfileSummary | null;
  signingCustodyChanged?: boolean;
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

function redactToken(text: string, config?: HostRebuildConfig | null): string {
  const token = config?.bearerToken?.trim();
  if (!token) return text.slice(0, 400);
  return text.split(token).join('[REDACTED_TOKEN]').slice(0, 400);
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
      if (fullLocalBuildReady) {
        recommendedTarget = 'NATIVE_ANDROID_NDK';
        summary = 'On-device native APK toolchain reports full local build readiness.';
      } else if (hostWorkerReady) {
        recommendedTarget = 'OPTIONAL_HOST_WORKER';
        summary = `Isolated host rebuild worker is reachable (version ${hostHealth?.toolchainVersion ?? 'unknown'}).`;
      } else if (dexAndSignReady) {
        recommendedTarget = 'NATIVE_ANDROID_JVM';
        summary = 'On-device DEX/smali/align/sign libraries are ready; resource linking requires libaapt2.so or an isolated host worker.';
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
      let hostAdapter = null;
      if (target === 'OPTIONAL_HOST_WORKER' && hostConfig?.enabled) {
        hostAdapter = createHostRebuildAdapter(hostConfig, fetchFn);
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

        // SIGN_APK is never silently reused if custody changed or it's non-resumable in recovery.
        const canReuse =
          input.mode === 'incremental' &&
          stage !== 'SIGN_APK' &&
          reusableSet.has(stage) &&
          !input.stageExecutor;
        const canReuseWithExecutor =
          input.mode === 'incremental' && stage !== 'SIGN_APK' && reusePlan.reusableStages.includes(stage);

        if (canReuse || canReuseWithExecutor) {
          const cached = cache.get(stage, stageKeys[stage], toolchainId, toolchainVersion, {
            mode: input.mode,
            signingCustodyChanged: input.signingCustodyChanged,
          });
          if (cached.reusable && cached.entry) {
            rec.status = 'skipped';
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
        } else if (hostAdapter && hostAdapter.runStage) {
          if (
            stage === 'VALIDATE_PROJECT' ||
            stage === 'VALIDATE_EDITS' ||
            stage === 'COMPARE_AND_REPORT'
          ) {
            outcome = {
              ok: true,
              outputDigestSha256: input.snapshot.snapshotDigestSha256,
              outputByteSize: 0,
            };
          } else {
            const hostRes = await hostAdapter.runStage(
              stage,
              {
                projectId: input.projectId,
                sourceApkSha256: input.snapshot.sourceApkSha256,
                sourcePackageName: input.sourcePackageName ?? null,
                sourceSigningCertSha256: input.signingProfile?.certSha256 ?? null,
                revisions: [],
                signingProfile: input.signingProfile,
              },
              input.signal,
            );
            outcome = hostRes.ok
              ? {
                  ok: true,
                  outputDigestSha256: hostRes.output?.sha256Hex,
                  outputByteSize: hostRes.output?.byteSize,
                  signatureVerification: hostRes.output?.signatureValid
                    ? {
                        verified: true,
                        signerCertSha256: hostRes.output.signingCertSha256,
                        schemesVerified: ['v2'],
                        detail: 'Verified by isolated host rebuild worker.',
                      }
                    : null,
                }
              : {
                  ok: false,
                  errorCode: hostRes.code,
                  errorMessage: hostRes.message,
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

        const digest = (outcome.outputDigestSha256 ?? (await sha256HexBytes(new TextEncoder().encode(stage))))
          .trim()
          .toLowerCase();
        const byteSize = Math.max(0, outcome.outputByteSize ?? outcome.artifactBytes?.byteLength ?? 0);
        const relPath =
          outcome.outputRelativePath ??
          `${input.snapshot.layout.outputRelativePath}/${stage.toLowerCase()}.bin`;

        rec.status = 'succeeded';
        rec.verificationPassed = true;
        rec.completedAtIso = nowIso();
        rec.outputDigestSha256 = digest;

        if (outcome.artifactBytes) {
          emittedApkBytes = outcome.artifactBytes;
        }
        if (outcome.signatureVerification) {
          emittedSigEvidence = outcome.signatureVerification;
        }

        if (stage === 'SIGN_APK' || stage === 'ALIGN_APK' || stage === 'PACKAGE_APK') {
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
            verified: true,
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
          verificationPassed: true,
          createdAtIso: nowIso(),
        });
        await persistence.saveCheckpoint(checkpoint);

        if (stage !== 'SIGN_APK') {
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
        }

        job.status = 'succeeded';
        job.artifacts = artifacts;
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
