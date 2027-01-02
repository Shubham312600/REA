/**
 * Background execution loop for `createRebuildJobQueue()`.
 *
 * Claims queued jobs atomically with leases, drives allowlisted stages through
 * `stageExecutor`, emits periodic heartbeats and checkpoints, registers output
 * artifacts into `artifactStore`, cleans up scratch directories, and respects
 * owner cancellation via AbortSignal.
 *
 * Never fabricates build outputs or marks a job READY before independent
 * verification (`VERIFY_OUTPUT`) succeeds.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { HostArtifactStore } from './artifactStore';
import type {
  RebuildJobOutputInfo,
  RebuildJobRecord,
  RebuildJobState,
  RebuildServiceResult,
} from './contracts';
import type { createRebuildJobQueue } from './jobQueue';

export type RebuildJobQueueInstance = ReturnType<typeof createRebuildJobQueue>;

export interface RebuildRunnerLifecycleEvent {
  eventId: string;
  jobId: string;
  ownerId: string;
  projectId: string;
  attempt: number;
  state: RebuildJobState;
  stage?: string;
  progressPercent: number;
  detail: string;
  workerId: string;
  timestampIso: string;
  errorCode?: string | null;
  output?: RebuildJobOutputInfo | null;
  externalBuildId?: string | null;
  correlationId?: string | null;
  callbackUrl?: string | null;
}

export type RebuildRunnerStageExecutor = (params: {
  stage: string;
  projectId: string;
  sourceApkSha256: string;
  payload: Record<string, unknown>;
}) => Promise<RebuildServiceResult<{ detail: string; output?: Record<string, unknown> }>>;

export interface RebuildJobRunnerOptions {
  queue: RebuildJobQueueInstance;
  artifactStore: HostArtifactStore;
  executeStage: RebuildRunnerStageExecutor;
  workerId?: string;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  leaseMs?: number;
  cleanupScratchDirs?: boolean;
  onLifecycleEvent?: (event: RebuildRunnerLifecycleEvent) => void | Promise<void>;
}

function isAbortError(signal: AbortSignal): boolean {
  return signal.aborted;
}

export function createRebuildJobRunner(options: RebuildJobRunnerOptions) {
  const workerId = options.workerId?.trim() || `worker_${process.pid}`;
  const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 500);
  const heartbeatIntervalMs = Math.max(100, options.heartbeatIntervalMs ?? 15_000);
  const leaseMs = Math.max(1_000, options.leaseMs ?? 2 * 60 * 1000);
  const cleanupScratchDirs = options.cleanupScratchDirs !== false;

  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let activeJobPromise: Promise<boolean> | null = null;
  let eventSeq = 0;

  async function emit(
    job: RebuildJobRecord,
    state: RebuildJobState,
    progressPercent: number,
    detail: string,
    extra?: {
      stage?: string;
      errorCode?: string | null;
      output?: RebuildJobOutputInfo | null;
    },
  ): Promise<void> {
    if (!options.onLifecycleEvent) return;
    eventSeq += 1;
    try {
      await options.onLifecycleEvent({
        eventId: `${workerId}:${job.jobId}:${eventSeq}`,
        jobId: job.jobId,
        ownerId: job.ownerId,
        projectId: job.projectId,
        attempt: (job.retryCount ?? 0) + 1,
        state,
        stage: extra?.stage,
        progressPercent,
        detail,
        workerId,
        timestampIso: new Date().toISOString(),
        errorCode: extra?.errorCode ?? null,
        output: extra?.output ?? null,
        externalBuildId: job.externalBuildId ?? null,
        correlationId: job.correlationId ?? null,
        callbackUrl: job.callbackUrl ?? null,
      });
    } catch {
      // Telemetry callbacks must never crash worker execution.
    }
  }

  function safeTransition(
    job: RebuildJobRecord,
    nextState: RebuildJobState,
    patch?: {
      progressPercent?: number;
      log?: string;
      errorCode?: string;
      errorMessage?: string;
      output?: RebuildJobOutputInfo;
      workerCleanedUp?: boolean;
    },
  ): boolean {
    const res = options.queue.transitionJob(job.jobId, nextState, patch);
    return res.ok;
  }

  async function executeClaimedJob(job: RebuildJobRecord, signal: AbortSignal): Promise<void> {
    const scratchRel = path.posix.join('jobs', job.ownerId, job.jobId);
    const scratchAbs = path.resolve(options.artifactStore.workspaceRoot, scratchRel);
    const stagingRel = path.posix.join(scratchRel, 'staging');
    const unsignedApkRel = path.posix.join(scratchRel, 'unsigned.apk');
    const alignedApkRel = path.posix.join(scratchRel, 'aligned.apk');
    const signedApkRel = path.posix.join(scratchRel, 'signed.apk');

    const hbTimer = setInterval(() => {
      if (!signal.aborted) {
        options.queue.heartbeatJob(job.jobId, workerId, leaseMs);
      }
    }, heartbeatIntervalMs);
    if (typeof hbTimer.unref === 'function') hbTimer.unref();

    const fail = async (code: string, message: string, stage?: string) => {
      if (isAbortError(signal)) return;
      safeTransition(job, 'FAILED', {
        errorCode: code,
        errorMessage: message,
        log: `[${stage ?? 'PIPELINE'}] ${code}: ${message}`,
        workerCleanedUp: true,
      });
      await emit(job, 'FAILED', job.progressPercent, message, { stage, errorCode: code });
    };

    try {
      const workspaceRootResolved = path.resolve(options.artifactStore.workspaceRoot);
      if (!scratchAbs.startsWith(workspaceRootResolved + path.sep)) {
        await fail('INVALID_WORKSPACE_PATH', 'Scratch workspace path escapes worker root.', 'VALIDATING');
        return;
      }
      mkdirSync(scratchAbs, { recursive: true });
      await emit(job, 'VALIDATING', 5, `Worker ${workerId} claimed job.`);

      const sourceRef = options.artifactStore.findArtifactBySha256(
        job.ownerId,
        job.projectId,
        job.sourceApkSha256,
      );
      if (!sourceRef) {
        await fail(
          'INPUT_ARTIFACT_NOT_FOUND',
          `Source APK matching SHA-256 ${job.sourceApkSha256.slice(0, 12)}… is not uploaded for this project/owner.`,
          'VALIDATING',
        );
        return;
      }

      if (isAbortError(signal)) return;
      safeTransition(job, 'PREPARING', {
        progressPercent: 15,
        log: 'Verified source APK artifact in isolated workspace; decoding and staging.',
      });
      await emit(job, 'PREPARING', 15, 'Decoding and staging source APK.', {
        stage: 'DECODE_AND_STAGE',
      });

      const decodeRes = await options.executeStage({
        stage: 'DECODE_AND_STAGE',
        projectId: job.projectId,
        sourceApkSha256: job.sourceApkSha256,
        payload: {
          ownerId: job.ownerId,
          inputApkRelativePath: sourceRef.relativePath,
          stagingDirRelativePath: stagingRel,
        },
      });
      if (!decodeRes.ok) {
        await fail(decodeRes.code, decodeRes.message, 'DECODE_AND_STAGE');
        return;
      }
      options.queue.recordCheckpoint(job.jobId, {
        stage: 'PREPARING',
        outputSha256Hex: job.sourceApkSha256,
        attempt: (job.retryCount ?? 0) + 1,
        detail: decodeRes.data.detail,
      });

      if (isAbortError(signal)) return;
      safeTransition(job, 'BUILDING', {
        progressPercent: 40,
        log: 'Packaging rebuilt APK from staged workspace.',
      });
      await emit(job, 'BUILDING', 40, 'Applying overlays and packaging APK.', {
        stage: 'PACKAGE_APK',
      });

      const hasOverlayArtifact = Boolean(job.overlayArtifactId && job.overlayArtifactId.trim());
      const hasInlineEdits = Boolean(job.edits && job.edits.length > 0);
      const hasTransformMetadataOnly = !hasOverlayArtifact && !hasInlineEdits && job.transformations.length > 0;
      if (hasTransformMetadataOnly) {
        await fail(
          'MISSING_TRANSFORM_PAYLOAD',
          'Job declares transformation metadata without an overlayArtifactId or inline edits payload.',
          'APPLY_EDITS',
        );
        return;
      }

      if (hasOverlayArtifact || hasInlineEdits) {
        const applyPayload: Record<string, unknown> = {
          ownerId: job.ownerId,
          stagingDirRelativePath: stagingRel,
        };
        if (hasOverlayArtifact) {
          const resolvedOverlay = options.artifactStore.getArtifact(job.overlayArtifactId!.trim(), job.ownerId);
          if (!resolvedOverlay.ok) {
            await fail(resolvedOverlay.code, resolvedOverlay.message, 'APPLY_EDITS');
            return;
          }
          if (resolvedOverlay.data.projectId !== job.projectId) {
            await fail(
              'TENANT_SCOPE_MISMATCH',
              'Referenced overlayArtifactId belongs to a different project.',
              'APPLY_EDITS',
            );
            return;
          }
          applyPayload.overlayArtifactRelativePath = resolvedOverlay.data.relativePath;
          if (job.overlayManifestSha256 && job.overlayManifestSha256.trim()) {
            applyPayload.overlayManifestSha256 = job.overlayManifestSha256.trim().toLowerCase();
          }
        } else if (hasInlineEdits) {
          applyPayload.edits = job.edits;
        }
        const overlayRes = await options.executeStage({
          stage: 'APPLY_EDITS',
          projectId: job.projectId,
          sourceApkSha256: job.sourceApkSha256,
          payload: applyPayload,
        });
        if (!overlayRes.ok) {
          await fail(overlayRes.code, overlayRes.message, 'APPLY_EDITS');
          return;
        }
      }

      const needsResourceCompile =
        job.operations.includes('RESOURCE_EDIT') || job.operations.includes('MANIFEST_EDIT');
      let compiledResourcesRel: string | undefined;
      let compiledResourcesSha: string | undefined;
      if (needsResourceCompile) {
        if (isAbortError(signal)) return;
        const compiledRel = path.posix.join(scratchRel, 'compiled-resources.flata');
        const resCompile = await options.executeStage({
          stage: 'REBUILD_RESOURCES',
          projectId: job.projectId,
          sourceApkSha256: job.sourceApkSha256,
          payload: {
            ownerId: job.ownerId,
            stagingDirRelativePath: stagingRel,
            outputResourcesRelativePath: compiledRel,
          },
        });
        if (!resCompile.ok) {
          await fail(resCompile.code, resCompile.message, 'REBUILD_RESOURCES');
          return;
        }
        compiledResourcesRel = compiledRel;
        compiledResourcesSha =
          typeof resCompile.data.output?.sha256Hex === 'string'
            ? resCompile.data.output.sha256Hex
            : undefined;
      }

      const assembledDexEntries: Array<{
        entryName: string;
        relativePath: string;
        expectedSha256?: string;
      }> = [];
      const expectedDexSha256ByName: Record<string, string> = {};

      const smaliTargets: Array<{ entryName: string; smaliDirRel: string }> = [];
      if (job.smaliDirRelativePath?.trim()) {
        smaliTargets.push({
          entryName: 'classes.dex',
          smaliDirRel: job.smaliDirRelativePath.trim(),
        });
      } else if (job.operations.includes('SMALI_DEX_EDIT')) {
        const stagingAbs = path.join(scratchAbs, 'staging');
        if (existsSync(stagingAbs)) {
          try {
            const subdirs = readdirSync(stagingAbs, { withFileTypes: true })
              .filter((d) => d.isDirectory())
              .map((d) => d.name);
            const matched: Array<{ index: number; entryName: string; dirName: string }> = [];
            for (const dirName of subdirs) {
              if (dirName === 'smali') {
                matched.push({ index: 1, entryName: 'classes.dex', dirName });
              } else {
                const m = /^smali_classes([2-9]|[1-9]\d+)$/.exec(dirName);
                if (m) {
                  const idx = Number.parseInt(m[1]!, 10);
                  matched.push({ index: idx, entryName: `classes${idx}.dex`, dirName });
                }
              }
            }
            matched.sort((a, b) => a.index - b.index);
            for (const t of matched) {
              smaliTargets.push({
                entryName: t.entryName,
                smaliDirRel: path.posix.join(stagingRel, t.dirName),
              });
            }
          } catch {
            if (existsSync(path.join(stagingAbs, 'smali'))) {
              smaliTargets.push({
                entryName: 'classes.dex',
                smaliDirRel: path.posix.join(stagingRel, 'smali'),
              });
            }
          }
        }
      }

      for (const target of smaliTargets) {
        if (isAbortError(signal)) return;
        const outDexRel = path.posix.join(scratchRel, target.entryName);
        const dexRes = await options.executeStage({
          stage: 'ASSEMBLE_DEX',
          projectId: job.projectId,
          sourceApkSha256: job.sourceApkSha256,
          payload: {
            ownerId: job.ownerId,
            smaliDirRelativePath: target.smaliDirRel,
            outputDexRelativePath: outDexRel,
          },
        });
        if (!dexRes.ok) {
          await fail(dexRes.code, dexRes.message, 'ASSEMBLE_DEX');
          return;
        }
        const dexSha =
          typeof dexRes.data.output?.sha256Hex === 'string'
            ? dexRes.data.output.sha256Hex
            : null;
        if (dexSha) {
          expectedDexSha256ByName[target.entryName] = dexSha;
        }
        assembledDexEntries.push({
          entryName: target.entryName,
          relativePath: outDexRel,
          ...(dexSha ? { expectedSha256: dexSha } : {}),
        });
        options.queue.recordCheckpoint(job.jobId, {
          stage: 'BUILDING',
          outputSha256Hex: dexSha,
          attempt: (job.retryCount ?? 0) + 1,
          detail: `${target.entryName}: ${dexRes.data.detail}`.slice(0, 600),
        });
      }

      const primaryDexEntry = assembledDexEntries.find((d) => d.entryName === 'classes.dex') ?? null;

      if (isAbortError(signal)) return;
      const packageRes = await options.executeStage({
        stage: 'PACKAGE_APK',
        projectId: job.projectId,
        sourceApkSha256: job.sourceApkSha256,
        payload: {
          ownerId: job.ownerId,
          stagingDirRelativePath: stagingRel,
          outputApkRelativePath: unsignedApkRel,
          ...(compiledResourcesRel ? { compiledResourcesRelativePath: compiledResourcesRel } : {}),
          ...(compiledResourcesSha ? { expectedCompiledResourcesSha256: compiledResourcesSha } : {}),
          ...(primaryDexEntry ? { assembledDexRelativePath: primaryDexEntry.relativePath } : {}),
          ...(primaryDexEntry?.expectedSha256
            ? { expectedAssembledDexSha256: primaryDexEntry.expectedSha256 }
            : {}),
          ...(assembledDexEntries.length > 0 ? { assembledDexEntries } : {}),
        },
      });
      if (!packageRes.ok) {
        await fail(packageRes.code, packageRes.message, 'PACKAGE_APK');
        return;
      }
      const pkgSha =
        typeof packageRes.data.output?.sha256Hex === 'string'
          ? packageRes.data.output.sha256Hex
          : null;
      options.queue.recordCheckpoint(job.jobId, {
        stage: 'BUILDING',
        outputSha256Hex: pkgSha,
        attempt: (job.retryCount ?? 0) + 1,
        detail: packageRes.data.detail,
      });

      if (isAbortError(signal)) return;
      safeTransition(job, 'ALIGNING', {
        progressPercent: 60,
        log: 'Running zipalign (16 KiB native alignment) and verifying alignment.',
      });
      await emit(job, 'ALIGNING', 60, 'Aligning APK archive.', { stage: 'ZIPALIGN' });

      const alignRes = await options.executeStage({
        stage: 'ZIPALIGN',
        projectId: job.projectId,
        sourceApkSha256: job.sourceApkSha256,
        payload: {
          ownerId: job.ownerId,
          inputApkRelativePath: unsignedApkRel,
          outputApkRelativePath: alignedApkRel,
          alignNative16Kb: true,
        },
      });
      if (!alignRes.ok) {
        await fail(alignRes.code, alignRes.message, 'ZIPALIGN');
        return;
      }
      const alignedSha =
        typeof alignRes.data.output?.sha256Hex === 'string'
          ? alignRes.data.output.sha256Hex
          : null;
      options.queue.recordCheckpoint(job.jobId, {
        stage: 'ALIGNING',
        outputSha256Hex: alignedSha,
        attempt: (job.retryCount ?? 0) + 1,
        detail: alignRes.data.detail,
      });

      if (isAbortError(signal)) return;
      safeTransition(job, 'SIGNING', {
        progressPercent: 75,
        log: `Signing APK with configured profile "${job.signingProfileId}".`,
      });
      await emit(job, 'SIGNING', 75, 'Signing aligned APK.', { stage: 'SIGN_APK' });

      const allowUnsignedOutput = job.allowUnsignedOutput === true;
      const signRes = await options.executeStage({
        stage: 'SIGN_APK',
        projectId: job.projectId,
        sourceApkSha256: job.sourceApkSha256,
        payload: {
          ownerId: job.ownerId,
          inputApkRelativePath: alignedApkRel,
          outputApkRelativePath: signedApkRel,
          signingProfileId: job.signingProfileId,
          ...(allowUnsignedOutput ? { allowUnsignedOutput: true } : {}),
        },
      });
      if (!signRes.ok) {
        await fail(signRes.code, signRes.message, 'SIGN_APK');
        return;
      }
      const signedSha =
        typeof signRes.data.output?.sha256Hex === 'string'
          ? signRes.data.output.sha256Hex
          : null;
      options.queue.recordCheckpoint(job.jobId, {
        stage: 'SIGNING',
        outputSha256Hex: signedSha,
        attempt: (job.retryCount ?? 0) + 1,
        detail: signRes.data.detail,
      });

      if (isAbortError(signal)) return;
      safeTransition(job, 'VERIFYING', {
        progressPercent: 90,
        log: 'Independently verifying final APK signature and alignment.',
      });
      await emit(job, 'VERIFYING', 90, 'Independently verifying final APK.', {
        stage: 'VERIFY_OUTPUT',
      });

      const verifyRes = await options.executeStage({
        stage: 'VERIFY_OUTPUT',
        projectId: job.projectId,
        sourceApkSha256: job.sourceApkSha256,
        payload: {
          ownerId: job.ownerId,
          targetApkRelativePath: signedApkRel,
          checkAlignment: true,
          alignNative16Kb: true,
          ...(allowUnsignedOutput ? { allowUnsignedOutput: true } : {}),
          ...(Object.keys(expectedDexSha256ByName).length > 0 ? { expectedDexSha256ByName } : {}),
          ...(Array.isArray(job.splitEntries) && job.splitEntries.length > 0
            ? { splitEntries: job.splitEntries }
            : {}),
        },
      });
      if (!verifyRes.ok) {
        await fail(verifyRes.code, verifyRes.message, 'VERIFY_OUTPUT');
        return;
      }

      const verifiedOut = verifyRes.data.output ?? {};
      const signerCertSha256 =
        typeof verifiedOut.signerCertSha256 === 'string' && verifiedOut.signerCertSha256.trim()
          ? verifiedOut.signerCertSha256.trim()
          : null;
      const outSha =
        typeof verifiedOut.sha256Hex === 'string' ? verifiedOut.sha256Hex : signedSha ?? '';
      const outBytes =
        typeof verifiedOut.byteSize === 'number' && verifiedOut.byteSize > 0
          ? verifiedOut.byteSize
          : 0;
      const splitDeliveryManifest =
        verifiedOut.splitDeliveryManifest &&
        typeof verifiedOut.splitDeliveryManifest === 'object' &&
        !Array.isArray(verifiedOut.splitDeliveryManifest)
          ? (verifiedOut.splitDeliveryManifest as Record<string, unknown>)
          : undefined;

      if (!outSha || (!allowUnsignedOutput && !signerCertSha256)) {
        await fail(
          'INCOMPLETE_VERIFICATION_EVIDENCE',
          allowUnsignedOutput
            ? 'Independent verifier did not return output SHA-256.'
            : 'Independent verifier did not return both output SHA-256 and signer certificate digest.',
          'VERIFY_OUTPUT',
        );
        return;
      }

      const signedAbs = path.resolve(options.artifactStore.workspaceRoot, signedApkRel);
      let registeredByteSize = outBytes;
      if (existsSync(signedAbs)) {
        const durableOutputRel = path.posix.join(
          'artifacts',
          job.ownerId,
          `${job.jobId}-output`,
          `${job.projectId}-${job.jobId}.apk`,
        );
        const durableOutputAbs = path.resolve(options.artifactStore.workspaceRoot, durableOutputRel);
        mkdirSync(path.dirname(durableOutputAbs), { recursive: true });
        copyFileSync(signedAbs, durableOutputAbs);
        const reg = await options.artifactStore.registerExistingWorkspaceFile({
          ownerId: job.ownerId,
          projectId: job.projectId,
          relativePath: durableOutputRel,
        });
        if (!reg.ok) {
          await fail(reg.code, reg.message, 'REGISTER_ARTIFACT');
          return;
        }
        registeredByteSize = reg.data.byteSize;
      }

      const isUnsignedOutput = allowUnsignedOutput && !signerCertSha256;
      const outputInfo: RebuildJobOutputInfo = {
        sha256Hex: outSha,
        byteSize: registeredByteSize,
        signerCertSha256,
        signatureVerifiedIndependently: !isUnsignedOutput,
        zipAligned: true,
        ...(isUnsignedOutput ? { unsignedExportExplicit: true } : {}),
        ...(splitDeliveryManifest ? { splitDeliveryManifest } : {}),
      };

      const byteSummary =
        verifiedOut.byteInspection && typeof verifiedOut.byteInspection === 'object'
          ? ` | entries=${String((verifiedOut.byteInspection as Record<string, unknown>).entryCount ?? '?')}, dex=${Array.isArray((verifiedOut.byteInspection as Record<string, unknown>).dexFiles) ? ((verifiedOut.byteInspection as Record<string, unknown>).dexFiles as unknown[]).length : '?'}, abis=${Array.isArray((verifiedOut.byteInspection as Record<string, unknown>).nativeAbis) ? ((verifiedOut.byteInspection as Record<string, unknown>).nativeAbis as string[]).join(',') || 'none' : 'none'}`
          : '';

      options.queue.recordCheckpoint(job.jobId, {
        stage: 'VERIFYING',
        outputSha256Hex: outSha,
        attempt: (job.retryCount ?? 0) + 1,
        detail: `${verifyRes.data.detail}${byteSummary}`.slice(0, 600),
      });

      if (isAbortError(signal)) return;
      safeTransition(job, 'READY', {
        progressPercent: 100,
        output: outputInfo,
        log: 'Build, alignment, signing, and independent verification completed.',
        workerCleanedUp: true,
      });
      await emit(
        job,
        'READY',
        100,
        isUnsignedOutput
          ? 'Unsigned APK exported explicitly (sign before Android installation).'
          : 'Verified APK ready for download.',
        {
          stage: 'VERIFY_OUTPUT',
          output: outputInfo,
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await fail('RUNNER_EXCEPTION', msg.slice(0, 300));
    } finally {
      clearInterval(hbTimer);
      if (cleanupScratchDirs && scratchAbs.startsWith(path.resolve(options.artifactStore.workspaceRoot) + path.sep)) {
        try {
          rmSync(scratchAbs, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of ephemeral per-job scratch directory.
        }
      }
    }
  }

  async function runOnce(): Promise<boolean> {
    if (activeJobPromise) {
      return await activeJobPromise;
    }
    const claimed = options.queue.claimNextJob(workerId, leaseMs);
    if (!claimed.ok) return false;
    activeJobPromise = executeClaimedJob(claimed.data.job, claimed.data.signal)
      .then(() => true)
      .finally(() => {
        activeJobPromise = null;
      });
    return await activeJobPromise;
  }

  function start(): void {
    if (running) return;
    running = true;
    timer = setInterval(() => {
      if (!running || activeJobPromise) return;
      void runOnce();
    }, pollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async function stop(): Promise<void> {
    running = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (activeJobPromise) {
      await activeJobPromise;
    }
  }

  return {
    workerId,
    start,
    stop,
    runOnce,
    isRunning: () => running,
  };
}
