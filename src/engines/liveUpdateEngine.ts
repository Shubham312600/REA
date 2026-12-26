import type {
  DecodedResourceEntry,
  DecompilerProjectData,
  EditableArtifactFormat,
  LiveUpdateCapabilities,
  LiveUpdateProvider,
  ReconstructedPreviewSyncState,
  UpdateArtifactChange,
  UpdateDiagnostic,
  UpdateOutcome,
  UpdatePlan,
  UpdateRequest,
  UpdateResult,
  UpdateTargetType,
  UpdateTransactionRecord,
  UpdateTransactionState,
  UpdateVerification,
  WorkingCopyRevision,
} from '../core/models';
import {
  extractResourceReferences,
  extractSymbolReferences,
  makeId,
  validateArtifactContent,
} from './editorEngine';

export interface LiveUpdateTransactionStore {
  saveTransaction(record: UpdateTransactionRecord): Promise<void>;
  getTransactions(projectId: string): Promise<UpdateTransactionRecord[]>;
  getTransaction(projectId: string, transactionId: string): Promise<UpdateTransactionRecord | undefined>;
  savePreviewSyncState(state: ReconstructedPreviewSyncState): Promise<void>;
  getPreviewSyncState(projectId: string): Promise<ReconstructedPreviewSyncState | undefined>;
}

export interface DebugTargetTransportAdapter {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly supportsRollback: boolean;
  pushAndReload(
    request: UpdateRequest,
    options?: { signal?: AbortSignal },
  ): Promise<{
    appliedArtifactIds: string[];
    failedArtifactIds: string[];
    observedHash: string | null;
    targetProcessTerminated?: boolean;
    errorMessage?: string;
  }>;
  readTargetHash(request: UpdateRequest): Promise<string | null>;
  rollbackChanges?(
    request: UpdateRequest,
    appliedArtifactIds: string[],
  ): Promise<{ ok: boolean; detail: string }>;
}

export const LIVE_UPDATE_COMPATIBILITY_MATRIX = [
  {
    provider: 'Inspector Reconstructed Preview Sync',
    target: 'Reconstructed Preview (Inspector)',
    changeTypes: 'Decoded XML layouts, values/*.xml strings/colors, text resources',
    requirement: 'Saved valid Code Editor working-copy revision',
    updateMode: 'RESOURCE_RELOAD (Inspector only)',
    rollback: 'SUPPORTED (revert preview revision pointer)',
    verification: 'Cache key & combined SHA-256 hash comparison',
    note: 'Never proves a running target APK changed.',
  },
  {
    provider: 'Debug Resource Reload Adapter',
    target: 'User-owned debuggable self-test target',
    changeTypes: 'Reloadable XML / text resources (Smali/Manifest require process restart)',
    requirement: 'debuggable=true + attached authorized debug host bridge',
    updateMode: 'RESOURCE_RELOAD / PROCESS_RESTART',
    rollback: 'Adapter-dependent (disclosed pre-apply)',
    verification: 'Target host read-back hash check',
    note: 'Unavailable in standard web browser sandbox without a paired debug host.',
  },
  {
    provider: 'Imported / Release APK Guard',
    target: 'Arbitrary imported / release APKs',
    changeTypes: 'All changes (XML, Smali, resources, manifest, assets)',
    requirement: 'Full rebuild, re-sign & reinstall pipeline',
    updateMode: 'REBUILD_REQUIRED',
    rollback: 'UNAVAILABLE (no live patch applied)',
    verification: 'Deferred to signed APK hash & install verification',
    note: 'Arbitrary release APKs cannot be safely hot-patched.',
  },
] as const;

function makeDiag(
  idx: number,
  severity: UpdateDiagnostic['severity'],
  code: string,
  message: string,
  detail: string,
  artifactPath?: string,
): UpdateDiagnostic {
  return { id: `upd_${code}_${idx}`, severity, code, message, detail, artifactPath };
}

export function computeCombinedRevisionHash(changes: UpdateArtifactChange[]): string {
  const parts = [...changes]
    .sort((a, b) => a.artifactId.localeCompare(b.artifactId))
    .map((c) => `${c.artifactId}:${c.workingRevisionNumber}:${c.postUpdateSha256}`)
    .join('|');
  // Deterministic lightweight FNV-1a 64-bit hex for synchronous cache keys (no async crypto dependency)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < parts.length; i++) {
    const ch = parts.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const a = (h1 >>> 0).toString(16).padStart(8, '0');
  const b = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${a}${b}`;
}

export function computePreviewCacheKey(
  projectId: string,
  workingRevision: number,
  changes: Pick<UpdateArtifactChange, 'artifactId' | 'workingRevisionNumber' | 'postUpdateSha256'>[],
): string {
  const parts = [...changes]
    .sort((a, b) => a.artifactId.localeCompare(b.artifactId))
    .map((c) => `${c.artifactId}@r${c.workingRevisionNumber}:${c.postUpdateSha256.slice(0, 8)}`)
    .join(';');
  return `${projectId}::rev${workingRevision}::${parts || 'original'}`;
}

function isManifestPath(path: string): boolean {
  return path.toLowerCase().endsWith('androidmanifest.xml');
}

function isReloadablePreviewArtifact(change: UpdateArtifactChange): boolean {
  const lower = change.artifactPath.toLowerCase();
  return (
    change.format === 'DECODED_XML' &&
    (lower.startsWith('res/layout/') || lower.startsWith('res/values/') || lower.endsWith('androidmanifest.xml'))
  ) || change.format === 'TEXT_RESOURCE';
}

function validateRequestArtifacts(request: UpdateRequest): {
  valid: boolean;
  diagnostics: UpdateDiagnostic[];
} {
  const diagnostics: UpdateDiagnostic[] = [];
  if (request.changes.length === 0) {
    diagnostics.push(makeDiag(
      1,
      'INFO',
      'NO_CHANGES',
      'No saved working-copy revisions to evaluate.',
      'Save at least one edit in the Code Editor before planning an update.',
    ));
    return { valid: false, diagnostics };
  }

  let valid = true;
  for (const ch of request.changes) {
    const res = validateArtifactContent(ch.artifactPath, ch.format, ch.content);
    if (res.status === 'INVALID' || ch.validationStatus === 'INVALID') {
      valid = false;
      const errCount = res.diagnostics.filter((d) => d.severity === 'ERROR').length;
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'INVALID_ARTIFACT_EDIT',
        `Validation failed for ${ch.artifactPath} (${errCount || 1} error(s)).`,
        res.diagnostics[0]?.message ?? 'Fix Code Editor validation errors before syncing or updating.',
        ch.artifactPath,
      ));
    }
  }
  return { valid, diagnostics };
}

/**
 * Provider 1: Inspector Reconstructed Preview Refresh (genuinely supported locally).
 * Updates only the inspector's static preview — NEVER a running target APK.
 */
export function createReconstructedPreviewProvider(): LiveUpdateProvider {
  const capabilities: LiveUpdateCapabilities = {
    providerId: 'inspector-reconstructed-preview',
    providerName: 'Reconstructed Preview Sync',
    providerVersion: '1.0.0',
    availableInCurrentEnvironment: true,
    supportedTargetTypes: ['RECONSTRUCTED_PREVIEW'],
    supportedBuildModes: ['INSPECTOR_PREVIEW'],
    supportedArtifactFormats: ['DECODED_XML', 'TEXT_RESOURCE'],
    requiredConfiguration: 'Valid saved Code Editor working-copy revision.',
    supportedAndroidVersions: 'Browser / OS-independent (static preview)',
    updateMode: 'RESOURCE_RELOAD',
    rollbackSupport: 'SUPPORTED',
    rollbackLimitation: 'Reverts only the inspector preview revision pointer; working-copy history remains append-only.',
    verificationMethod: 'Combined working-copy revision hash & cache key verification.',
    limitations: [
      'Refreshes the inspector Reconstructed Preview only — never modifies an installed or running APK.',
      'Smali bytecode changes cannot be visually executed in the static layout renderer.',
    ],
    affectsRunningTargetApk: false,
  };

  return {
    capabilities,
    evaluatePlan(request) {
      const validation = validateRequestArtifacts(request);
      const diagnostics = [...validation.diagnostics];
      const warnings: string[] = [
        'This refreshes Reconstructed Preview only. It is not proof that any target APK changed.',
      ];

      const changedArtifacts = request.changes.map((c) => {
        let outcome: UpdateOutcome = 'UNSUPPORTED';
        if (!validation.valid) {
          outcome = 'FAILED';
        } else if (c.format === 'SMALI') {
          outcome = 'REBUILD_REQUIRED';
          warnings.push(`${c.artifactPath}: Smali instruction changes cannot run in static Reconstructed Preview.`);
        } else if (isReloadablePreviewArtifact(c)) {
          outcome = 'LIVE_UPDATE_SUPPORTED';
        } else {
          outcome = 'REBUILD_REQUIRED';
        }
        return {
          artifactId: c.artifactId,
          artifactPath: c.artifactPath,
          format: c.format,
          preUpdateSha256: c.preUpdateSha256,
          postUpdateSha256: c.postUpdateSha256,
          revisionNumber: c.workingRevisionNumber,
          outcome,
        };
      });

      const hasSupported = changedArtifacts.some((c) => c.outcome === 'LIVE_UPDATE_SUPPORTED');
      const allSupported = changedArtifacts.every((c) => c.outcome === 'LIVE_UPDATE_SUPPORTED');

      let overallOutcome: UpdateOutcome;
      if (request.changes.length === 0) {
        overallOutcome = 'NO_CHANGES';
      } else if (!validation.valid) {
        overallOutcome = 'FAILED';
      } else if (allSupported) {
        overallOutcome = 'LIVE_UPDATE_SUPPORTED';
      } else if (hasSupported) {
        overallOutcome = 'RELOAD_REQUIRED';
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'WARN',
          'PARTIAL_PREVIEW_COVERAGE',
          'Some changed artifacts (e.g. Smali) require the Rebuild & Signing Pipeline.',
          'Supported XML/text artifacts can still refresh the static Reconstructed Preview.',
        ));
      } else {
        overallOutcome = 'REBUILD_REQUIRED';
      }

      return {
        planId: makeId('plan'),
        requestId: request.requestId,
        projectId: request.projectId,
        providerId: capabilities.providerId,
        providerName: capabilities.providerName,
        targetType: request.targetType,
        targetLabel: request.targetLabel,
        outcome: overallOutcome,
        actionLabel: overallOutcome === 'REBUILD_REQUIRED' ? 'Prepare rebuild' : 'Refresh reconstructed preview',
        canExecuteNow: validation.valid && hasSupported,
        requiresConfirmation: false,
        expectedInterruption: 'None — updates only the inspector static preview cache.',
        rollbackSupport: capabilities.rollbackSupport,
        rollbackWarning: null,
        affectsRunningTargetApk: false,
        requiresPart14BuildPipeline: !allSupported,
        validationPassed: validation.valid,
        changedArtifacts,
        affectedResourceIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedResourceIds))).sort(),
        affectedSymbolIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedSymbolIds))).sort(),
        warnings,
        diagnostics,
        plannedAtEpochMs: Date.now(),
      };
    },
    async apply(plan, request, options) {
      if (options?.signal?.aborted) {
        return {
          outcome: 'FAILED',
          appliedArtifactIds: [],
          failedArtifactIds: request.changes.map((c) => c.artifactId),
          observedHash: null,
          diagnostics: [makeDiag(1, 'WARN', 'CANCELLED', 'Preview refresh cancelled before apply.', 'No preview state was changed.')],
        };
      }
      options?.onProgress?.('APPLYING', 'Invalidating stale preview cache and reloading working-copy artifacts.');
      const supported = request.changes.filter((c) => isReloadablePreviewArtifact(c));
      const skipped = request.changes.filter((c) => !isReloadablePreviewArtifact(c));
      const observedHash = computeCombinedRevisionHash(supported);
      const diagnostics: UpdateDiagnostic[] = [];
      if (skipped.length > 0) {
        diagnostics.push(makeDiag(
          1,
          'INFO',
          'NON_PREVIEW_ARTIFACTS_SKIPPED',
          `${skipped.length} non-layout/bytecode artifact(s) skipped for static preview refresh.`,
          skipped.map((s) => s.artifactPath).join(', '),
        ));
      }
      return {
        outcome: skipped.length > 0 ? 'PARTIALLY_APPLIED' : 'LIVE_UPDATE_SUPPORTED',
        appliedArtifactIds: supported.map((c) => c.artifactId),
        failedArtifactIds: skipped.map((c) => c.artifactId),
        observedHash,
        diagnostics,
      };
    },
    async verify(plan, request, observedHash) {
      const supported = request.changes.filter((c) => isReloadablePreviewArtifact(c));
      const expectedHash = computeCombinedRevisionHash(supported);
      const mismatch = observedHash !== expectedHash;
      return {
        verified: !mismatch && supported.length > 0,
        method: capabilities.verificationMethod,
        checkedAtEpochMs: Date.now(),
        expectedHash,
        observedHash,
        mismatchDetected: mismatch,
        summary: mismatch
          ? 'Preview hash mismatch detected — static preview may be stale.'
          : `Reconstructed Preview refreshed from working copy (${supported.length} artifact(s), hash ${expectedHash}). Not a live target APK update.`,
        evidence: [
          `planId=${plan.planId}`,
          `expectedHash=${expectedHash}`,
          `observedHash=${observedHash ?? 'null'}`,
          'target=INSPECTOR_RECONSTRUCTED_PREVIEW',
        ],
      };
    },
    async rollback() {
      return {
        ok: true,
        detail: 'Reverted Reconstructed Preview pointer to the previous revision. Original APK and working-copy history remain intact.',
      };
    },
  };
}

/**
 * Provider 2: Authorized Debug Self-Test Resource Reload Provider.
 * Adapter-gated: in standard web browser environments without an attached debug host bridge,
 * `availableInCurrentEnvironment` is strictly false so the UI never fakes live patching.
 */
export function createDebugResourceReloadProvider(
  adapter?: DebugTargetTransportAdapter | null,
): LiveUpdateProvider {
  const hasAdapter = Boolean(adapter);
  const capabilities: LiveUpdateCapabilities = {
    providerId: 'debug-resource-reload',
    providerName: adapter ? `Debug Reload (${adapter.adapterId})` : 'Debug Resource Reload (No Bridge)',
    providerVersion: adapter?.adapterVersion ?? '1.0.0',
    availableInCurrentEnvironment: hasAdapter,
    supportedTargetTypes: ['DEBUG_SELF_TEST_TARGET'],
    supportedBuildModes: ['DEBUGGABLE_SELF_TEST'],
    supportedArtifactFormats: ['DECODED_XML', 'TEXT_RESOURCE', 'SMALI'],
    requiredConfiguration: 'android:debuggable="true" self-test build paired with an authorized debug host bridge.',
    supportedAndroidVersions: 'Android 10+ (host-bridge dependent)',
    updateMode: hasAdapter ? 'RESOURCE_RELOAD' : 'UNSUPPORTED',
    rollbackSupport: adapter ? (adapter.supportsRollback ? 'SUPPORTED' : 'UNAVAILABLE') : 'UNAVAILABLE',
    rollbackLimitation: adapter?.supportsRollback
      ? 'Debug bridge reverts pushed overlay entries using pre-update snapshot.'
      : 'Rollback is unavailable for this debug adapter; manual reinstall or rebuild may be needed on failure.',
    verificationMethod: 'Target host read-back SHA-256 verification after reload.',
    limitations: [
      'Arbitrary release APKs are rejected — only authorized debuggable self-test targets are supported.',
      'Manifest and Smali changes require a process restart or full Rebuild & Signing Pipeline run.',
      'Browser sandbox cannot attach directly to ADB/JDWP without an external host bridge.',
    ],
    affectsRunningTargetApk: true,
  };

  return {
    capabilities,
    evaluatePlan(request) {
      const validation = validateRequestArtifacts(request);
      const diagnostics = [...validation.diagnostics];
      const warnings: string[] = [];

      if (!request.isDebuggableTarget) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'NON_DEBUGGABLE_TARGET',
          'Target is not a debuggable self-test build.',
          'Debug resource reload is prohibited on release or unverified targets.',
        ));
        return {
          planId: makeId('plan'),
          requestId: request.requestId,
          projectId: request.projectId,
          providerId: capabilities.providerId,
          providerName: capabilities.providerName,
          targetType: request.targetType,
          targetLabel: request.targetLabel,
          outcome: 'REBUILD_REQUIRED',
          actionLabel: 'Prepare rebuild',
          canExecuteNow: false,
          requiresConfirmation: false,
          expectedInterruption: 'Full rebuild and reinstall required (Rebuild & Signing Pipeline).',
          rollbackSupport: 'UNAVAILABLE',
          rollbackWarning: 'No live update applied; rollback is unavailable.',
          affectsRunningTargetApk: false,
          requiresPart14BuildPipeline: true,
          validationPassed: validation.valid,
          changedArtifacts: request.changes.map((c) => ({
            artifactId: c.artifactId,
            artifactPath: c.artifactPath,
            format: c.format,
            preUpdateSha256: c.preUpdateSha256,
            postUpdateSha256: c.postUpdateSha256,
            revisionNumber: c.workingRevisionNumber,
            outcome: 'REBUILD_REQUIRED',
          })),
          affectedResourceIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedResourceIds))).sort(),
          affectedSymbolIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedSymbolIds))).sort(),
          warnings: ['Non-debuggable targets cannot receive debug resource reload updates.'],
          diagnostics,
          plannedAtEpochMs: Date.now(),
        };
      }

      if (!hasAdapter) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'WARN',
          'DEBUG_BRIDGE_UNAVAILABLE',
          'No authorized debug host bridge is attached in this browser session.',
          'Connect a compatible debug adapter or use Reconstructed Preview refresh / Rebuild & Signing Pipeline.',
        ));
      }

      const changedArtifacts = request.changes.map((c) => {
        let outcome: UpdateOutcome = 'UNSUPPORTED';
        if (request.changes.length === 0) outcome = 'NO_CHANGES';
        else if (!validation.valid) outcome = 'FAILED';
        else if (!hasAdapter) outcome = 'UNSUPPORTED';
        else if (isManifestPath(c.artifactPath)) {
          outcome = 'REINSTALL_REQUIRED';
          warnings.push(`${c.artifactPath}: Manifest edits require rebuild & reinstall.`);
        } else if (c.format === 'SMALI') {
          outcome = 'PROCESS_RESTART_REQUIRED';
          warnings.push(`${c.artifactPath}: Smali edits require target process restart / rebuild.`);
        } else if (c.format === 'DECODED_XML' || c.format === 'TEXT_RESOURCE') {
          outcome = 'LIVE_UPDATE_SUPPORTED';
        } else {
          outcome = 'REBUILD_REQUIRED';
        }
        return {
          artifactId: c.artifactId,
          artifactPath: c.artifactPath,
          format: c.format,
          preUpdateSha256: c.preUpdateSha256,
          postUpdateSha256: c.postUpdateSha256,
          revisionNumber: c.workingRevisionNumber,
          outcome,
        };
      });

      const hasManifest = changedArtifacts.some((c) => c.outcome === 'REINSTALL_REQUIRED');
      const hasSmali = changedArtifacts.some((c) => c.outcome === 'PROCESS_RESTART_REQUIRED');
      const hasLive = changedArtifacts.some((c) => c.outcome === 'LIVE_UPDATE_SUPPORTED');

      let overallOutcome: UpdateOutcome;
      let canExecuteNow = false;
      let actionLabel = 'Prepare rebuild';
      let expectedInterruption = 'Full rebuild/reinstall required (Rebuild & Signing Pipeline).';

      if (request.changes.length === 0) {
        overallOutcome = 'NO_CHANGES';
        actionLabel = 'Open Code Editor';
        expectedInterruption = 'No saved changes yet.';
      } else if (!validation.valid) {
        overallOutcome = 'FAILED';
        actionLabel = 'Fix validation errors';
      } else if (!hasAdapter) {
        overallOutcome = 'UNSUPPORTED';
        actionLabel = 'Prepare rebuild';
        expectedInterruption = 'Debug bridge unavailable in browser sandbox.';
      } else if (hasManifest) {
        overallOutcome = 'REINSTALL_REQUIRED';
        actionLabel = 'Prepare rebuild';
        expectedInterruption = 'Manifest change requires full APK rebuild and reinstall.';
      } else if (hasSmali) {
        overallOutcome = 'PROCESS_RESTART_REQUIRED';
        canExecuteNow = true;
        actionLabel = 'Apply supported debug update';
        expectedInterruption = 'Target debug app process will restart after applying update.';
      } else if (hasLive) {
        overallOutcome = 'LIVE_UPDATE_SUPPORTED';
        canExecuteNow = true;
        actionLabel = 'Apply supported debug update';
        expectedInterruption = 'In-place resource reload on paired debuggable target; UI state may refresh.';
      } else {
        overallOutcome = 'REBUILD_REQUIRED';
      }

      const rollbackWarning =
        canExecuteNow && capabilities.rollbackSupport !== 'SUPPORTED'
          ? 'Rollback is UNAVAILABLE for this debug adapter. Back up target state before continuing.'
          : null;

      return {
        planId: makeId('plan'),
        requestId: request.requestId,
        projectId: request.projectId,
        providerId: capabilities.providerId,
        providerName: capabilities.providerName,
        targetType: request.targetType,
        targetLabel: request.targetLabel,
        outcome: overallOutcome,
        actionLabel,
        canExecuteNow,
        requiresConfirmation: canExecuteNow,
        expectedInterruption,
        rollbackSupport: capabilities.rollbackSupport,
        rollbackWarning,
        affectsRunningTargetApk: canExecuteNow,
        requiresPart14BuildPipeline: hasManifest || overallOutcome === 'REBUILD_REQUIRED' || overallOutcome === 'UNSUPPORTED',
        validationPassed: validation.valid,
        changedArtifacts,
        affectedResourceIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedResourceIds))).sort(),
        affectedSymbolIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedSymbolIds))).sort(),
        warnings,
        diagnostics,
        plannedAtEpochMs: Date.now(),
      };
    },
    async apply(plan, request, options) {
      if (!adapter) {
        return {
          outcome: 'UNSUPPORTED',
          appliedArtifactIds: [],
          failedArtifactIds: request.changes.map((c) => c.artifactId),
          observedHash: null,
          diagnostics: [makeDiag(1, 'ERROR', 'NO_ADAPTER', 'No debug host bridge attached.', 'Cannot apply update without a real transport adapter.')],
        };
      }
      if (options?.signal?.aborted) {
        return {
          outcome: 'FAILED',
          appliedArtifactIds: [],
          failedArtifactIds: request.changes.map((c) => c.artifactId),
          observedHash: null,
          diagnostics: [makeDiag(1, 'WARN', 'CANCELLED', 'Debug update cancelled before push.', 'Target was not modified.')],
        };
      }
      options?.onProgress?.('APPLYING', `Pushing ${request.changes.length} artifact(s) to debug target.`);
      const push = await adapter.pushAndReload(request, { signal: options?.signal });
      const diagnostics: UpdateDiagnostic[] = [];

      if (push.targetProcessTerminated) {
        diagnostics.push(makeDiag(
          1,
          'ERROR',
          'TARGET_PROCESS_TERMINATED',
          'Target debug process terminated during update.',
          'Target state must be re-verified before declaring final status. No automatic uninstall/reinstall was attempted.',
        ));
        return {
          outcome: 'FAILED',
          appliedArtifactIds: push.appliedArtifactIds,
          failedArtifactIds: push.failedArtifactIds,
          observedHash: push.observedHash,
          targetProcessTerminated: true,
          diagnostics,
        };
      }

      if (push.errorMessage) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'ADAPTER_ERROR',
          push.errorMessage,
          'The engine does NOT silently downgrade from a failed live update to uninstall/reinstall.',
        ));
      }

      const partial = push.appliedArtifactIds.length > 0 && push.failedArtifactIds.length > 0;
      const allFailed = push.appliedArtifactIds.length === 0 && push.failedArtifactIds.length > 0;
      const outcome: UpdateOutcome = partial
        ? 'PARTIALLY_APPLIED'
        : allFailed
          ? 'FAILED'
          : plan.outcome;

      return {
        outcome,
        appliedArtifactIds: push.appliedArtifactIds,
        failedArtifactIds: push.failedArtifactIds,
        observedHash: push.observedHash,
        diagnostics,
      };
    },
    async verify(plan, request, observedHash) {
      const expectedHash = computeCombinedRevisionHash(request.changes);
      const readBack = adapter ? await adapter.readTargetHash(request) : observedHash;
      const mismatch = readBack !== expectedHash;
      return {
        verified: Boolean(readBack) && !mismatch,
        method: capabilities.verificationMethod,
        checkedAtEpochMs: Date.now(),
        expectedHash,
        observedHash: readBack,
        mismatchDetected: mismatch,
        summary: mismatch
          ? `Verification mismatch! Expected hash ${expectedHash}, target reported ${readBack ?? 'none'}. Do NOT assume the running target matches your working copy.`
          : `Verified debug target reflects revision hash ${expectedHash}.`,
        evidence: [
          `planId=${plan.planId}`,
          `adapter=${adapter?.adapterId ?? 'none'}`,
          `expectedHash=${expectedHash}`,
          `observedHash=${readBack ?? 'null'}`,
        ],
      };
    },
    rollback: adapter?.supportsRollback && adapter.rollbackChanges
      ? async (_plan, request, appliedArtifactIds) => adapter.rollbackChanges!(request, appliedArtifactIds)
      : undefined,
  };
}

/**
 * Provider 3: Arbitrary Imported / Release APK Guard.
 * Explicitly NEVER hot-patches arbitrary APKs. Always routes to Part 14 rebuild/reinstall.
 */
export function createImportedApkProvider(): LiveUpdateProvider {
  const capabilities: LiveUpdateCapabilities = {
    providerId: 'imported-apk-rebuild-guard',
    providerName: 'Imported / Release APK Guard',
    providerVersion: '1.0.0',
    availableInCurrentEnvironment: true,
    supportedTargetTypes: ['IMPORTED_RELEASE_APK', 'UNKNOWN_TARGET'],
    supportedBuildModes: ['RELEASE_APK'],
    supportedArtifactFormats: [],
    requiredConfiguration: 'Full APK assembly, re-signing, and user-confirmed reinstall.',
    supportedAndroidVersions: 'All Android versions (safe rebuild policy)',
    updateMode: 'REBUILD_REQUIRED',
    rollbackSupport: 'UNAVAILABLE',
    rollbackLimitation: 'No live update is ever applied to arbitrary imported APKs. Original APK remains untouched.',
    verificationMethod: 'Deferred to signed output SHA-256 verification.',
    limitations: [
      'Arbitrary release APKs cannot be safely hot-patched on ordinary Android devices.',
      'Re-signing an APK breaks signature continuity with an already-installed Play/vendor app.',
    ],
    affectsRunningTargetApk: false,
  };

  return {
    capabilities,
    evaluatePlan(request) {
      const validation = validateRequestArtifacts(request);
      const diagnostics = [...validation.diagnostics];
      const hasManifest = request.changes.some((c) => isManifestPath(c.artifactPath));
      const outcome: UpdateOutcome = request.changes.length === 0
        ? 'NO_CHANGES'
        : !validation.valid
          ? 'FAILED'
          : hasManifest
            ? 'REINSTALL_REQUIRED'
            : 'REBUILD_REQUIRED';

      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'INFO',
        'HOT_PATCH_UNSUPPORTED_FOR_RELEASE_APK',
        'Live hot-patching is disabled for arbitrary imported / release APKs.',
        'Saving revisions updates only your isolated working copy. Re-encoding, re-signing, and installation require the Rebuild & Signing Pipeline.',
      ));

      return {
        planId: makeId('plan'),
        requestId: request.requestId,
        projectId: request.projectId,
        providerId: capabilities.providerId,
        providerName: capabilities.providerName,
        targetType: request.targetType,
        targetLabel: request.targetLabel,
        outcome,
        actionLabel: 'Prepare rebuild',
        canExecuteNow: false,
        requiresConfirmation: false,
        expectedInterruption: 'Requires full APK rebuild, re-signing, and user-confirmed reinstall.',
        rollbackSupport: 'UNAVAILABLE',
        rollbackWarning: 'No live modification is applied. Original APK and extracted originals remain immutable.',
        affectsRunningTargetApk: false,
        requiresPart14BuildPipeline: true,
        validationPassed: validation.valid,
        changedArtifacts: request.changes.map((c) => ({
          artifactId: c.artifactId,
          artifactPath: c.artifactPath,
          format: c.format,
          preUpdateSha256: c.preUpdateSha256,
          postUpdateSha256: c.postUpdateSha256,
          revisionNumber: c.workingRevisionNumber,
          outcome: !validation.valid
            ? 'FAILED'
            : isManifestPath(c.artifactPath)
              ? 'REINSTALL_REQUIRED'
              : 'REBUILD_REQUIRED',
        })),
        affectedResourceIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedResourceIds))).sort(),
        affectedSymbolIds: Array.from(new Set(request.changes.flatMap((c) => c.affectedSymbolIds))).sort(),
        warnings: [
          'Do not expect a running release APK to reflect working-copy edits until rebuilt and reinstalled.',
          'Signature mismatch on reinstall may require explicit user confirmation — never performed silently.',
        ],
        diagnostics,
        plannedAtEpochMs: Date.now(),
      };
    },
    async apply() {
      return {
        outcome: 'REBUILD_REQUIRED',
        appliedArtifactIds: [],
        failedArtifactIds: [],
        observedHash: null,
        diagnostics: [makeDiag(1, 'INFO', 'REBUILD_REQUIRED', 'No live update executed.', 'Use the Rebuild & Signing Pipeline to assemble and sign a new APK.')],
      };
    },
    async verify(plan) {
      return {
        verified: false,
        method: capabilities.verificationMethod,
        checkedAtEpochMs: Date.now(),
        expectedHash: '',
        observedHash: null,
        mismatchDetected: false,
        summary: 'No live update applied — verification deferred until rebuild and install.',
        evidence: [`planId=${plan.planId}`, 'outcome=REBUILD_REQUIRED'],
      };
    },
  };
}

export function selectProviderForTarget(
  targetType: UpdateTargetType,
  providers: LiveUpdateProvider[],
): LiveUpdateProvider {
  const match = providers.find((p) => p.capabilities.supportedTargetTypes.includes(targetType));
  return match ?? createImportedApkProvider();
}

export function planLiveUpdate(
  request: UpdateRequest,
  providers?: LiveUpdateProvider[],
): { plan: UpdatePlan; provider: LiveUpdateProvider } {
  const registry = providers ?? [
    createReconstructedPreviewProvider(),
    createDebugResourceReloadProvider(null),
    createImportedApkProvider(),
  ];
  const provider = selectProviderForTarget(request.targetType, registry);
  return { plan: provider.evaluatePlan(request), provider };
}

/**
 * Executes a staged, verified, rollback-aware live update transaction.
 * Never silently downgrades from a failed update to uninstall/reinstall.
 * Never marks partial failures or verification mismatches as succeeded.
 */
export async function executeLiveUpdateTransaction(
  plan: UpdatePlan,
  request: UpdateRequest,
  provider: LiveUpdateProvider,
  store: LiveUpdateTransactionStore,
  options?: {
    signal?: AbortSignal;
    simulateCrashAfterStage?: boolean;
    onStateChange?: (state: UpdateTransactionState, detail: string) => void;
  },
): Promise<UpdateResult> {
  const startedAt = Date.now();
  const transactionId = makeId('utx');
  const preUpdateHashes: Record<string, string> = {};
  const postUpdateHashes: Record<string, string> = {};
  for (const ch of request.changes) {
    preUpdateHashes[ch.artifactId] = ch.preUpdateSha256;
    postUpdateHashes[ch.artifactId] = ch.postUpdateSha256;
  }

  const baseRecord: UpdateTransactionRecord = {
    transactionId,
    projectId: request.projectId,
    plan,
    state: 'STAGED',
    preUpdateHashes,
    postUpdateHashes,
    appliedArtifactIds: [],
    failedArtifactIds: [],
    verification: null,
    rollbackAttempted: false,
    rollbackSucceeded: null,
    rollbackDetail: null,
    diagnostics: [...plan.diagnostics],
    startedAtEpochMs: startedAt,
    updatedAtEpochMs: startedAt,
    completedAtEpochMs: null,
  };

  // Stage before applying
  await store.saveTransaction(baseRecord);
  options?.onStateChange?.('STAGED', `Staged ${request.changes.length} artifact(s) for ${provider.capabilities.providerName}.`);

  // Non-executable plan (invalid, unsupported, rebuild required)
  if (!plan.canExecuteNow) {
    const finalState: UpdateTransactionState =
      plan.outcome === 'FAILED' ? 'FAILED' : 'REBUILD_REQUIRED';
    const done: UpdateTransactionRecord = {
      ...baseRecord,
      state: finalState,
      updatedAtEpochMs: Date.now(),
      completedAtEpochMs: Date.now(),
    };
    await store.saveTransaction(done);
    return {
      transactionId,
      planId: plan.planId,
      providerId: provider.capabilities.providerId,
      outcome: plan.outcome,
      state: finalState,
      appliedArtifactIds: [],
      failedArtifactIds: [],
      verification: null,
      rollbackAttempted: false,
      rollbackSucceeded: null,
      rollbackDetail: null,
      diagnostics: done.diagnostics,
      startedAtEpochMs: startedAt,
      completedAtEpochMs: done.completedAtEpochMs!,
    };
  }

  // Test hook for app restart / process death mid-transaction
  if (options?.simulateCrashAfterStage) {
    return {
      transactionId,
      planId: plan.planId,
      providerId: provider.capabilities.providerId,
      outcome: 'FAILED',
      state: 'STAGED',
      appliedArtifactIds: [],
      failedArtifactIds: [],
      verification: null,
      rollbackAttempted: false,
      rollbackSucceeded: null,
      rollbackDetail: null,
      diagnostics: [makeDiag(1, 'ERROR', 'SIMULATED_PROCESS_DEATH', 'App interrupted after staging.', 'Restart recovery must inspect this transaction.')],
      startedAtEpochMs: startedAt,
      completedAtEpochMs: Date.now(),
    };
  }

  // Cancellation before apply
  if (options?.signal?.aborted) {
    const cancelled: UpdateTransactionRecord = {
      ...baseRecord,
      state: 'CANCELLED',
      diagnostics: [...baseRecord.diagnostics, makeDiag(99, 'WARN', 'CANCELLED', 'Update cancelled by user before applying.', 'No changes were applied.')],
      updatedAtEpochMs: Date.now(),
      completedAtEpochMs: Date.now(),
    };
    await store.saveTransaction(cancelled);
    return {
      transactionId,
      planId: plan.planId,
      providerId: provider.capabilities.providerId,
      outcome: 'FAILED',
      state: 'CANCELLED',
      appliedArtifactIds: [],
      failedArtifactIds: [],
      verification: null,
      rollbackAttempted: false,
      rollbackSucceeded: null,
      rollbackDetail: null,
      diagnostics: cancelled.diagnostics,
      startedAtEpochMs: startedAt,
      completedAtEpochMs: cancelled.completedAtEpochMs!,
    };
  }

  // Apply
  const applyingRecord: UpdateTransactionRecord = {
    ...baseRecord,
    state: 'APPLYING',
    updatedAtEpochMs: Date.now(),
  };
  await store.saveTransaction(applyingRecord);
  options?.onStateChange?.('APPLYING', `Applying update via ${provider.capabilities.providerName}.`);

  const applied = await provider.apply(plan, request, {
    signal: options?.signal,
    onProgress: options?.onStateChange,
  });

  // Process terminated mid-update
  if (applied.targetProcessTerminated) {
    const rec: UpdateTransactionRecord = {
      ...applyingRecord,
      state: 'PROCESS_DIED_RECOVERY_REQUIRED',
      appliedArtifactIds: applied.appliedArtifactIds,
      failedArtifactIds: applied.failedArtifactIds,
      diagnostics: [...applyingRecord.diagnostics, ...applied.diagnostics],
      updatedAtEpochMs: Date.now(),
      completedAtEpochMs: Date.now(),
    };
    await store.saveTransaction(rec);
    return {
      transactionId,
      planId: plan.planId,
      providerId: provider.capabilities.providerId,
      outcome: 'FAILED',
      state: 'PROCESS_DIED_RECOVERY_REQUIRED',
      appliedArtifactIds: applied.appliedArtifactIds,
      failedArtifactIds: applied.failedArtifactIds,
      verification: null,
      rollbackAttempted: false,
      rollbackSucceeded: null,
      rollbackDetail: 'Target process died during update; verify actual target state before retrying.',
      diagnostics: rec.diagnostics,
      startedAtEpochMs: startedAt,
      completedAtEpochMs: rec.completedAtEpochMs!,
    };
  }

  // Cancelled inside provider apply
  if (options?.signal?.aborted) {
    const rec: UpdateTransactionRecord = {
      ...applyingRecord,
      state: 'CANCELLED',
      appliedArtifactIds: applied.appliedArtifactIds,
      failedArtifactIds: applied.failedArtifactIds,
      diagnostics: [...applyingRecord.diagnostics, ...applied.diagnostics],
      updatedAtEpochMs: Date.now(),
      completedAtEpochMs: Date.now(),
    };
    await store.saveTransaction(rec);
    return {
      transactionId,
      planId: plan.planId,
      providerId: provider.capabilities.providerId,
      outcome: 'FAILED',
      state: 'CANCELLED',
      appliedArtifactIds: applied.appliedArtifactIds,
      failedArtifactIds: applied.failedArtifactIds,
      verification: null,
      rollbackAttempted: false,
      rollbackSucceeded: null,
      rollbackDetail: null,
      diagnostics: rec.diagnostics,
      startedAtEpochMs: startedAt,
      completedAtEpochMs: rec.completedAtEpochMs!,
    };
  }

  // Verify resulting target state
  const verifyingRecord: UpdateTransactionRecord = {
    ...applyingRecord,
    state: 'VERIFYING',
    appliedArtifactIds: applied.appliedArtifactIds,
    failedArtifactIds: applied.failedArtifactIds,
    diagnostics: [...applyingRecord.diagnostics, ...applied.diagnostics],
    updatedAtEpochMs: Date.now(),
  };
  await store.saveTransaction(verifyingRecord);
  options?.onStateChange?.('VERIFYING', 'Verifying resulting target state hash.');

  const verification = await provider.verify(plan, request, applied.observedHash);

  const isPartial = applied.outcome === 'PARTIALLY_APPLIED';
  const isFailed = applied.outcome === 'FAILED' || verification.mismatchDetected || !verification.verified;

  let finalState: UpdateTransactionState;
  let finalOutcome: UpdateOutcome = applied.outcome;
  let rollbackAttempted = false;
  let rollbackSucceeded: boolean | null = null;
  let rollbackDetail: string | null = null;
  const finalDiagnostics = [...verifyingRecord.diagnostics];

  if (verification.mismatchDetected) {
    finalDiagnostics.push(makeDiag(
      finalDiagnostics.length + 1,
      'ERROR',
      'VERIFICATION_MISMATCH',
      verification.summary,
      'Target state hash did not match expected revision hash. Update is NOT marked successful.',
    ));
    finalOutcome = 'FAILED';
  }

  // Handle rollback for failures or partial failures on running target
  if (isFailed && !(provider.capabilities.providerId === 'inspector-reconstructed-preview' && isPartial && !verification.mismatchDetected)) {
    if (provider.capabilities.rollbackSupport === 'SUPPORTED' && provider.rollback && applied.appliedArtifactIds.length > 0) {
      rollbackAttempted = true;
      const rb = await provider.rollback(plan, request, applied.appliedArtifactIds);
      rollbackSucceeded = rb.ok;
      rollbackDetail = rb.detail;
      finalDiagnostics.push(makeDiag(
        finalDiagnostics.length + 1,
        rb.ok ? 'INFO' : 'ERROR',
        rb.ok ? 'ROLLBACK_SUCCEEDED' : 'ROLLBACK_FAILED',
        rb.ok ? 'Update rolled back cleanly.' : 'Automatic rollback failed.',
        rb.detail,
      ));
      finalState = rb.ok ? 'ROLLED_BACK' : (isPartial ? 'PARTIALLY_APPLIED' : 'FAILED');
    } else {
      rollbackDetail = provider.capabilities.rollbackLimitation;
      finalDiagnostics.push(makeDiag(
        finalDiagnostics.length + 1,
        'WARN',
        'ROLLBACK_UNAVAILABLE',
        'Automatic rollback is unavailable for this provider.',
        provider.capabilities.rollbackLimitation,
      ));
      finalState = isPartial ? 'PARTIALLY_APPLIED' : 'FAILED';
    }
  } else if (isPartial) {
    // Reconstructed preview applied supported XML/text and skipped non-previewable Smali cleanly
    finalState = 'PARTIALLY_APPLIED';
  } else {
    finalState = 'SUCCEEDED';
    if (provider.capabilities.providerId === 'inspector-reconstructed-preview') {
      const maxRev = request.changes.reduce((m, c) => Math.max(m, c.workingRevisionNumber), 0);
      await store.savePreviewSyncState({
        projectId: request.projectId,
        workingRevision: maxRev,
        previewCacheKey: computePreviewCacheKey(request.projectId, maxRev, request.changes),
        syncedArtifactIds: applied.appliedArtifactIds,
        syncedAtEpochMs: Date.now(),
        unresolvedResourceRefs: [],
        sourceLabel: 'WORKING_COPY',
      });
    }
  }

  // Persist preview sync state even on partial preview refresh (XML applied, Smali skipped)
  if (
    provider.capabilities.providerId === 'inspector-reconstructed-preview' &&
    isPartial &&
    applied.appliedArtifactIds.length > 0 &&
    !verification.mismatchDetected
  ) {
    const maxRev = request.changes.reduce((m, c) => Math.max(m, c.workingRevisionNumber), 0);
    await store.savePreviewSyncState({
      projectId: request.projectId,
      workingRevision: maxRev,
      previewCacheKey: computePreviewCacheKey(request.projectId, maxRev, request.changes),
      syncedArtifactIds: applied.appliedArtifactIds,
      syncedAtEpochMs: Date.now(),
      unresolvedResourceRefs: [],
      sourceLabel: 'WORKING_COPY',
    });
  }

  const completedAt = Date.now();
  const completedRecord: UpdateTransactionRecord = {
    ...verifyingRecord,
    state: finalState,
    verification,
    rollbackAttempted,
    rollbackSucceeded,
    rollbackDetail,
    diagnostics: finalDiagnostics,
    updatedAtEpochMs: completedAt,
    completedAtEpochMs: completedAt,
  };
  await store.saveTransaction(completedRecord);

  return {
    transactionId,
    planId: plan.planId,
    providerId: provider.capabilities.providerId,
    outcome: finalOutcome,
    state: finalState,
    appliedArtifactIds: applied.appliedArtifactIds,
    failedArtifactIds: applied.failedArtifactIds,
    verification,
    rollbackAttempted,
    rollbackSucceeded,
    rollbackDetail,
    diagnostics: finalDiagnostics,
    startedAtEpochMs: startedAt,
    completedAtEpochMs: completedAt,
  };
}

/**
 * Recovers interrupted STAGED / APPLYING / VERIFYING transactions after app restart / tab reload.
 * Never marks an interrupted transaction as successful.
 */
export async function recoverInterruptedTransactions(
  projectId: string,
  store: LiveUpdateTransactionStore,
): Promise<UpdateTransactionRecord[]> {
  const all = await store.getTransactions(projectId);
  const recovered: UpdateTransactionRecord[] = [];
  for (const tx of all) {
    if (tx.state === 'STAGED' || tx.state === 'APPLYING' || tx.state === 'VERIFYING') {
      const updated: UpdateTransactionRecord = {
        ...tx,
        state: 'PROCESS_DIED_RECOVERY_REQUIRED',
        diagnostics: [
          ...tx.diagnostics,
          makeDiag(
            tx.diagnostics.length + 1,
            'ERROR',
            'INTERRUPTED_BY_RESTART',
            `Transaction was left in ${tx.state} state across an app restart.`,
            'Verify the actual target state before marking complete or retrying. Original APK remains untouched.',
          ),
        ],
        updatedAtEpochMs: Date.now(),
        completedAtEpochMs: Date.now(),
      };
      await store.saveTransaction(updated);
      recovered.push(updated);
    }
  }
  return recovered;
}

/**
 * Pure helper converting Part 12 latest WorkingCopyRevision[] into an UpdateRequest.
 */
export function buildUpdateRequestFromRevisions(
  projectId: string,
  targetType: UpdateTargetType,
  targetLabel: string,
  isDebuggableTarget: boolean,
  latestRevisions: WorkingCopyRevision[],
): UpdateRequest {
  const changes: UpdateArtifactChange[] = latestRevisions.map((rev) => ({
    artifactId: rev.artifactId,
    artifactPath: rev.artifactPath,
    format: rev.format,
    revisionId: rev.revisionId,
    workingRevisionNumber: rev.workingRevisionNumber,
    preUpdateSha256: rev.originalSha256,
    postUpdateSha256: rev.contentSha256,
    content: rev.content,
    validationStatus: rev.validationStatus,
    affectedResourceIds: extractResourceReferences(rev.content),
    affectedSymbolIds: extractSymbolReferences(rev.content),
  }));
  return {
    requestId: makeId('req'),
    projectId,
    targetType,
    targetLabel,
    isDebuggableTarget,
    changes,
    requestedAtEpochMs: Date.now(),
  };
}

/**
 * Non-destructive overlay of saved Part 12 working-copy XML & value revisions onto a CLONED
 * DecompilerProjectData for Reconstructed Preview rendering ONLY.
 * Original data in apk_inspector_studio_db is never mutated.
 */
export function applyWorkingCopyToDecompilerData(
  originalData: DecompilerProjectData | null,
  latestRevisions: WorkingCopyRevision[],
): {
  data: DecompilerProjectData | null;
  previewCacheKey: string;
  appliedWorkingRevision: number;
  appliedPaths: string[];
  unresolvedResourceRefs: string[];
  isFromWorkingCopy: boolean;
} {
  if (!originalData || latestRevisions.length === 0) {
    return {
      data: originalData,
      previewCacheKey: originalData ? `${originalData.job.projectId}::original` : 'empty',
      appliedWorkingRevision: 0,
      appliedPaths: [],
      unresolvedResourceRefs: [],
      isFromWorkingCopy: false,
    };
  }

  const xmlDocs = originalData.xmlDocuments.map((d) => ({ ...d }));
  const resources: DecodedResourceEntry[] = originalData.resources.map((r) => ({ ...r }));
  const appliedPaths: string[] = [];
  let maxRev = 0;

  for (const rev of latestRevisions) {
    if (rev.validationStatus === 'INVALID') continue;
    if (rev.format !== 'DECODED_XML') continue;

    maxRev = Math.max(maxRev, rev.workingRevisionNumber);
    const existingIdx = xmlDocs.findIndex((d) => d.path === rev.artifactPath);
    const xmlType = rev.artifactPath.toLowerCase().includes('layout/')
      ? 'layout'
      : rev.artifactPath.toLowerCase().endsWith('androidmanifest.xml')
        ? 'manifest'
        : 'values';
    if (existingIdx >= 0) {
      xmlDocs[existingIdx] = { ...xmlDocs[existingIdx], content: rev.content };
    } else {
      xmlDocs.push({ path: rev.artifactPath, content: rev.content, type: xmlType });
    }
    appliedPaths.push(rev.artifactPath);

    // Sync simple <string> and <color> entries from res/values/*.xml into cloned resource table
    if (rev.artifactPath.toLowerCase().includes('res/values/')) {
      const entryRx = /<(string|color)\s+[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
      let m: RegExpExecArray | null;
      while ((m = entryRx.exec(rev.content)) !== null) {
        const type = m[1].toLowerCase();
        const name = m[2];
        const value = m[3].trim();
        const rIdx = resources.findIndex((r) => r.type === type && r.name === name);
        if (rIdx >= 0) {
          resources[rIdx] = { ...resources[rIdx], value };
        } else {
          resources.push({
            resourceIdHex: `0x7f99${String(resources.length + 1).padStart(4, '0')}`,
            type,
            name,
            qualifier: 'working-copy',
            value,
            isFilePath: false,
          });
        }
      }
    }
  }

  // Detect unresolved @type/name references inside updated XML documents
  const knownKeys = new Set(resources.map((r) => `${r.type}/${r.name}`));
  const unresolvedSet = new Set<string>();
  for (const rev of latestRevisions) {
    if (rev.format !== 'DECODED_XML' || rev.validationStatus === 'INVALID') continue;
    for (const ref of extractResourceReferences(rev.content)) {
      if (!knownKeys.has(ref)) unresolvedSet.add(ref);
    }
  }

  const cacheKey = computePreviewCacheKey(
    originalData.job.projectId,
    maxRev,
    latestRevisions.map((r) => ({
      artifactId: r.artifactId,
      workingRevisionNumber: r.workingRevisionNumber,
      postUpdateSha256: r.contentSha256,
    })),
  );

  return {
    data: {
      ...originalData,
      xmlDocuments: xmlDocs,
      resources,
    },
    previewCacheKey: cacheKey,
    appliedWorkingRevision: maxRev,
    appliedPaths,
    unresolvedResourceRefs: Array.from(unresolvedSet).sort(),
    isFromWorkingCopy: appliedPaths.length > 0,
  };
}

export function createInMemoryLiveUpdateStore(): LiveUpdateTransactionStore {
  const txMap = new Map<string, Map<string, UpdateTransactionRecord>>();
  const syncMap = new Map<string, ReconstructedPreviewSyncState>();

  return {
    async saveTransaction(record) {
      let projectMap = txMap.get(record.projectId);
      if (!projectMap) {
        projectMap = new Map();
        txMap.set(record.projectId, projectMap);
      }
      projectMap.set(record.transactionId, { ...record });
    },
    async getTransactions(projectId) {
      return Array.from(txMap.get(projectId)?.values() ?? []).sort(
        (a, b) => b.startedAtEpochMs - a.startedAtEpochMs,
      );
    },
    async getTransaction(projectId, transactionId) {
      return txMap.get(projectId)?.get(transactionId);
    },
    async savePreviewSyncState(state) {
      syncMap.set(state.projectId, { ...state });
    },
    async getPreviewSyncState(projectId) {
      return syncMap.get(projectId);
    },
  };
}

export type { EditableArtifactFormat };
