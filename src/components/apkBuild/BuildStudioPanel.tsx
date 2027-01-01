import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  KeyRound,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { DifferentialBuildComparisonReport } from '../../engines/apkCompareEngine';
import type { HostRebuildConfig } from '../../engines/hostRebuildClient';
import {
  findForbiddenSecretKeys,
  TOOLCHAIN_TOOL_IDS,
  type BuildJobMode,
  type BuildJobRecord,
  type BuildTargetFormat,
} from '../../features/apkBuild/buildContracts';
import {
  getLatestBuildDiffReportForProject,
  subscribeLatestBuildDiffReport,
} from '../../features/apkBuild/buildDiffHandoffStore';
import {
  createBuildExecutionBridge,
  type BuildExecutionBridge,
  type UnifiedBuildCapabilityProbe,
} from '../../features/apkBuild/buildExecutionBridge';
import type { ReproducibleBuildManifest } from '../../features/apkBuild/buildManifestStore';
import {
  createBuildPersistenceStore,
  type BuildPersistenceStore,
} from '../../features/apkBuild/buildPersistenceStore';
import { createImmutableBuildSnapshot } from '../../features/apkBuild/buildSnapshotManager';
import type { IndependentApkVerificationReport } from '../../features/apkBuild/independentApkVerifier';
import {
  SIGNING_NON_RECOVERABLE_NOTICE,
  applyBuildStudioAction,
  buildObservedToolProbesFromBridge,
  buildSigningPromptSummary,
  buildStudioStageRows,
  createBuildStudioLogEntry,
  createDefaultSigningProfiles,
  createInitialBuildStudioJob,
  evaluateBuildStudioAssessment,
  formatBuildManifestExport,
  formatByteCompact,
  type BuildStudioLogEntry,
  type BuildStudioProjectContext,
  type EphemeralSigningPromptInput,
} from '../../features/apkBuild/buildStudioController';
import { EphemeralSigningPromptModal } from './EphemeralSigningPromptModal';
import { HostWorkerSessionModal } from './HostWorkerSessionModal';
import { SharedRebuildJobsBar } from './SharedRebuildJobsBar';

type BuildStudioTab = 'overview' | 'capabilities' | 'timeline' | 'verification' | 'logs';

const STUDIO_TABS: readonly { value: BuildStudioTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'capabilities', label: 'Capabilities' },
  { value: 'timeline', label: 'Timeline' },
  { value: 'verification', label: 'Verification' },
  { value: 'logs', label: 'Logs' },
];

export interface BuildStudioPanelProps {
  project: BuildStudioProjectContext | null;
  bridgeAvailable: boolean;
  platform: 'android' | 'web' | 'linux_host';
  sdkInt?: number | null;
  diffReport?: DifferentialBuildComparisonReport | null;
  executionBridge?: BuildExecutionBridge;
  persistenceStore?: BuildPersistenceStore;
  initialHostConfig?: HostRebuildConfig | null;
  onSendWarRoomEvent?: (
    jobRecord: BuildJobRecord,
    rawFailureLog: string | null,
  ) => Promise<string>;
  onNotify?: (message: string) => void;
}

function statusBadgeTone(status: string): string {
  switch (status) {
    case 'VERIFIED':
    case 'succeeded':
    case 'READY_LOCAL':
    case 'RUN_NOW':
      return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
    case 'AVAILABLE_UNVERIFIED':
    case 'REQUIRES_HOST_WORKER':
    case 'preparing':
    case 'running':
    case 'THROTTLE_SINGLE_THREAD':
      return 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30';
    case 'BLOCKED':
    case 'BLOCKED_DEPENDENCY':
    case 'BLOCK_INSUFFICIENT_RESOURCES':
    case 'UNSUPPORTED_PLATFORM':
    case 'failed':
      return 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30';
    default:
      return 'bg-surface-container text-ink-secondary border-outline-variant';
  }
}

export function BuildStudioPanel({
  project,
  bridgeAvailable,
  platform,
  sdkInt = null,
  diffReport: explicitDiffReport = null,
  executionBridge: injectedBridge,
  persistenceStore: injectedPersistence,
  initialHostConfig = null,
  onSendWarRoomEvent,
  onNotify,
}: BuildStudioPanelProps) {
  const [activeTab, setActiveTab] = useState<BuildStudioTab>('overview');
  const [mode, setMode] = useState<BuildJobMode>('incremental');
  const [targetFormat, setTargetFormat] = useState<BuildTargetFormat>('single_apk');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('profile_debug_local');
  const [sendingWarRoom, setSendingWarRoom] = useState(false);
  const [warRoomSummary, setWarRoomSummary] = useState<string | null>(null);
  const [logs, setLogs] = useState<BuildStudioLogEntry[]>([]);
  const [history, setHistory] = useState<BuildJobRecord[]>([]);
  const [latestManifest, setLatestManifest] = useState<ReproducibleBuildManifest | null>(null);
  const [latestVerification, setLatestVerification] =
    useState<IndependentApkVerificationReport | null>(null);
  const [isRunningBuild, setIsRunningBuild] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<UnifiedBuildCapabilityProbe | null>(null);
  const [installPreflightMessage, setInstallPreflightMessage] = useState<string | null>(null);
  const [signingModalOpen, setSigningModalOpen] = useState(false);
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [signingCustodySummary, setSigningCustodySummary] = useState<string | null>(null);

  // Ephemeral in-memory host worker configuration (never persisted).
  const [hostEnabled, setHostEnabled] = useState<boolean>(Boolean(initialHostConfig?.enabled));
  const [hostEndpointUrl, setHostEndpointUrl] = useState<string>(initialHostConfig?.endpointUrl ?? '');
  const hostBearerTokenRef = useRef<string>(initialHostConfig?.bearerToken ?? '');
  const [hostConfigRevision, setHostConfigRevision] = useState(0);

  // Ephemeral signing credentials held strictly in a mutable ref; cleared after use and unmount.
  const ephemeralSigningRef = useRef<EphemeralSigningPromptInput | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      ephemeralSigningRef.current = null;
      hostBearerTokenRef.current = '';
    };
  }, []);

  const persistence = useMemo(
    () => injectedPersistence ?? createBuildPersistenceStore(),
    [injectedPersistence],
  );

  const effectiveHostConfig = useMemo<HostRebuildConfig | null>(() => {
    void hostConfigRevision;
    if (!hostEnabled || !hostEndpointUrl.trim()) return null;
    return {
      enabled: true,
      endpointUrl: hostEndpointUrl.trim(),
      bearerToken: hostBearerTokenRef.current.trim() || null,
      timeoutMs: 15_000,
    };
  }, [hostEnabled, hostEndpointUrl, hostConfigRevision]);

  const bridge = useMemo(
    () =>
      injectedBridge ??
      createBuildExecutionBridge({
        persistence,
        hostConfig: effectiveHostConfig,
      }),
    [injectedBridge, persistence, effectiveHostConfig],
  );

  const hostOrNativeSigningReady = Boolean(
    probeResult?.hostWorkerReady || probeResult?.dexAndSignReady,
  );
  const profiles = useMemo(
    () => createDefaultSigningProfiles(hostOrNativeSigningReady),
    [hostOrNativeSigningReady],
  );
  const selectedProfile =
    profiles.find((p) => p.profileId === selectedProfileId) ?? profiles[0]!;

  const jobId = useMemo(
    () => `bld_${project?.projectId ?? 'unlinked'}_${mode}`,
    [project?.projectId, mode],
  );

  const [job, setJob] = useState<BuildJobRecord>(() =>
    createInitialBuildStudioJob({
      jobId,
      project,
      mode,
      targetFormat,
      signingProfile: selectedProfile,
      executionTarget: bridgeAvailable ? 'NATIVE_ANDROID_JVM' : 'IN_PROCESS_JS',
    }),
  );

  const appendLog = useCallback(
    (level: 'I' | 'W' | 'E', stage: BuildJobRecord['currentStage'], message: string) => {
      setLogs((prev) => [
        createBuildStudioLogEntry({
          seq: prev.length + 1,
          level,
          stage,
          message,
        }),
        ...prev,
      ].slice(0, 100));
    },
    [],
  );

  // Hydrate persisted secret-free job history when the linked project changes.
  useEffect(() => {
    let active = true;
    const projectId = project?.projectId;
    if (!projectId) {
      setHistory([]);
      return;
    }
    persistence
      .listJobs(projectId, 20)
      .then((jobs) => {
        if (!active) return;
        setHistory(jobs);
        if (jobs.length > 0 && jobs[0]) {
          setJob(jobs[0]);
        }
      })
      .catch(() => {
        // Keep honest empty state if storage cannot be opened.
      });
    return () => {
      active = false;
    };
  }, [persistence, project?.projectId]);

  const runCapabilityProbe = useCallback(async () => {
    setIsProbing(true);
    try {
      const caps = await bridge.probeCapabilities();
      setProbeResult(caps);
      appendLog('I', 'VALIDATE_PROJECT', `Capability probe complete: ${caps.summary}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Capability probe failed.';
      appendLog('W', 'VALIDATE_PROJECT', `Capability probe error: ${msg}`);
    } finally {
      setIsProbing(false);
    }
  }, [bridge, appendLog]);

  useEffect(() => {
    void runCapabilityProbe();
  }, [runCapabilityProbe]);

  const observedToolProbes = useMemo(
    () => (probeResult ? buildObservedToolProbesFromBridge(probeResult) : []),
    [probeResult],
  );

  const assessment = useMemo(
    () =>
      evaluateBuildStudioAssessment({
        platform,
        sdkInt: probeResult?.deviceProbe?.sdkInt ?? sdkInt,
        release: probeResult?.deviceProbe?.release ?? null,
        availableStorageBytes: probeResult?.deviceProbe?.availableBytes ?? null,
        estimatedRamMb: probeResult?.deviceProbe
          ? Math.floor(probeResult.deviceProbe.maxHeapBytes / (1024 * 1024))
          : null,
        observedToolProbes,
        mode,
        project,
        jobId: job.jobId,
      }),
    [platform, sdkInt, probeResult, observedToolProbes, mode, project, job.jobId],
  );

  const subscribedDiff = useSyncExternalStore(
    subscribeLatestBuildDiffReport,
    () => getLatestBuildDiffReportForProject(project?.projectId),
    () => null,
  );
  const effectiveDiffReport = explicitDiffReport ?? subscribedDiff;

  const stageRows = useMemo(() => buildStudioStageRows(job.stages), [job.stages]);

  const refreshHistory = useCallback(async () => {
    if (!project?.projectId) return;
    try {
      const jobs = await persistence.listJobs(project.projectId, 20);
      setHistory(jobs);
    } catch {
      // Ignore storage read failure without masking build outcome.
    }
  }, [persistence, project?.projectId]);

  const handleRunBuild = async () => {
    if (isRunningBuild) return;
    const canAttemptBridge =
      Boolean(project) &&
      Boolean(project?.sourceApkSha256) &&
      (Boolean(probeResult?.hostWorkerReady) || Boolean(probeResult?.fullLocalBuildReady));

    if (!canAttemptBridge || !project) {
      const result = applyBuildStudioAction({
        action: 'run',
        job: {
          ...job,
          jobId,
          mode,
          targetFormat,
          signingProfile: selectedProfile,
          projectId: project?.projectId ?? 'unlinked',
        },
        assessment,
        hasProject: Boolean(project),
        nextSeq: logs.length + 1,
      });
      const forbidden = findForbiddenSecretKeys(result.job);
      if (forbidden.length > 0) {
        onNotify?.(`Blocked build update containing forbidden secret keys: ${forbidden.join(', ')}`);
        return;
      }
      setJob(result.job);
      setLogs((prev) => [result.log, ...prev].slice(0, 100));
      if (project?.projectId) {
        await persistence.saveJob(result.job).catch(() => undefined);
        await refreshHistory();
      } else {
        setHistory((prev) =>
          [result.job, ...prev.filter((item) => item.jobId !== result.job.jobId)].slice(0, 20),
        );
      }
      onNotify?.(result.log.message);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsRunningBuild(true);
    setInstallPreflightMessage(null);
    const activeJobId = `bld_${project.projectId}_${Date.now().toString(36)}`;
    appendLog(
      'I',
      'VALIDATE_PROJECT',
      `Starting build ${activeJobId} via ${probeResult?.recommendedTarget ?? 'IN_PROCESS_JS'} (${mode}).`,
    );

    try {
      const snapshotRes = await createImmutableBuildSnapshot({
        snapshotId: `snap_${Date.now().toString(36)}`,
        projectId: project.projectId,
        mode,
        targetFormat,
        sourceApkSha256: project.sourceApkSha256 ?? '0'.repeat(64),
        sourceRelativePath: `projects/${project.projectId}/artifacts/base.apk`,
        revisions: project.revisions ?? [],
      });
      if (!snapshotRes.ok) {
        appendLog('E', 'RECONSTRUCT_STAGING', `Snapshot failed: ${snapshotRes.message}`);
        onNotify?.(snapshotRes.message);
        return;
      }

      const result = await bridge.runBuildPlan({
        jobId: activeJobId,
        projectId: project.projectId,
        snapshot: snapshotRes.data,
        mode,
        targetFormat,
        targetApiLevel: project.targetSdkVersion ?? sdkInt ?? 35,
        alignNative16Kb: assessment.requirements.requires16KbAlignment,
        revisionIds: project.revisionIds,
        revisions: project.revisions ?? [],
        sourceApkBytes: project.sourceApkBytes ?? undefined,
        signingProfile: selectedProfile,
        ephemeralSigning: ephemeralSigningRef.current ?? undefined,
        sourcePackageName: project.packageName,
        signal: controller.signal,
      });

      setJob(result.job);
      setLatestManifest(result.manifest);
      setLatestVerification(result.verification);
      if (result.reusedStages.length > 0) {
        appendLog(
          'I',
          'VALIDATE_PROJECT',
          `Reused ${result.reusedStages.length} cached stage(s): ${result.reusedStages.join(', ')}.`,
        );
      }
      if (result.job.status === 'succeeded') {
        appendLog('I', 'COMPARE_AND_REPORT', `Build ${result.job.jobId} succeeded and persisted.`);
        onNotify?.(`Build ${result.job.jobId} completed.`);
      } else {
        appendLog(
          result.job.status === 'cancelled' ? 'W' : 'E',
          result.job.currentStage,
          result.job.failureSummary ?? `Build ended with status ${result.job.status}.`,
        );
        onNotify?.(result.job.failureSummary ?? `Build ${result.job.status}.`);
      }
      await refreshHistory();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Build execution failed.';
      appendLog('E', job.currentStage, msg);
      onNotify?.(msg);
    } finally {
      // Always scrub ephemeral signing credentials immediately after a build attempt.
      ephemeralSigningRef.current = null;
      abortControllerRef.current = null;
      setIsRunningBuild(false);
    }
  };

  const handleCancel = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      appendLog('W', job.currentStage, 'Cancellation requested for active build.');
      return;
    }
    const result = applyBuildStudioAction({
      action: 'cancel',
      job,
      assessment,
      hasProject: Boolean(project),
      nextSeq: logs.length + 1,
    });
    setJob(result.job);
    setLogs((prev) => [result.log, ...prev].slice(0, 100));
    onNotify?.(result.log.message);
  };

  const handleReset = () => {
    const result = applyBuildStudioAction({
      action: 'retry',
      job,
      assessment,
      hasProject: Boolean(project),
      nextSeq: logs.length + 1,
    });
    setJob(result.job);
    setLatestManifest(null);
    setLatestVerification(null);
    setInstallPreflightMessage(null);
    setLogs((prev) => [result.log, ...prev].slice(0, 100));
    onNotify?.(result.log.message);
  };

  const handleExportManifest = () => {
    const exported = formatBuildManifestExport({
      manifest: latestManifest,
      job,
      registry: assessment.registry,
    });
    if (!exported.ok) {
      onNotify?.(exported.error);
      return;
    }
    const blob = new Blob([exported.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${job.jobId}-manifest.json`;
    link.click();
    URL.revokeObjectURL(url);
    onNotify?.('Exported secret-free build manifest JSON.');
  };

  const handlePrepareVerifiedInstall = async () => {
    if (!project || !latestVerification) {
      setInstallPreflightMessage('Run a signed build passing all 7 verification gates before preparing install.');
      return;
    }
    const signedArtifact = job.artifacts.find((a) => a.kind === 'signed_apk');
    if (!signedArtifact) {
      setInstallPreflightMessage('No verified signed APK artifact is attached to this job.');
      return;
    }
    const res = await bridge.prepareVerifiedInstall({
      projectId: project.projectId,
      buildId: job.jobId,
      verification: latestVerification,
      apkRelativePaths: [signedArtifact.relativePath],
      expectedSha256s: { [signedArtifact.relativePath]: signedArtifact.sha256Hex },
      baselineCertSha256: selectedProfile.certSha256 ?? undefined,
    });
    if (!res.ok) {
      const msg = `${res.code}: ${res.message}`;
      setInstallPreflightMessage(msg);
      appendLog('W', 'VERIFY_OUTPUT', msg);
      onNotify?.(msg);
      return;
    }
    const msg = res.data.readyToPromptInstall
      ? `Pre-flight passed for ${res.data.packageName} (v${res.data.candidateVersionCode}); awaiting explicit user install confirmation.`
      : 'Pre-flight blocked: missing install permission or insufficient storage.';
    setInstallPreflightMessage(msg);
    appendLog('I', 'VERIFY_OUTPUT', msg);
    onNotify?.(msg);
  };

  const handleClearProjectHistory = async () => {
    if (!project?.projectId) return;
    const cleared = await persistence.clearProject(project.projectId);
    setHistory([]);
    setLatestManifest(null);
    setLatestVerification(null);
    const msg = `Cleared ${cleared.deletedJobs} saved job(s), ${cleared.deletedCheckpoints} checkpoint(s), and cache state.`;
    appendLog('I', null, msg);
    onNotify?.(msg);
  };

  const handleSendToWarRoom = async () => {
    if (!onSendWarRoomEvent) return;
    setSendingWarRoom(true);
    try {
      const latestError =
        logs.find((entry) => entry.level === 'E')?.message ?? job.failureSummary ?? null;
      const summary = await onSendWarRoomEvent(job, latestError);
      setWarRoomSummary(summary);
      onNotify?.(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send build event to War Room.';
      setWarRoomSummary(message);
      onNotify?.(message);
    } finally {
      setSendingWarRoom(false);
    }
  };

  return (
    <section
      aria-label="Build Studio"
      className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Wrench className="h-4 w-4 text-primary shrink-0" />
            <h3 className="text-sm font-semibold text-ink-primary truncate">
              APK Build Studio
            </h3>
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium font-mono-code ${statusBadgeTone(
                assessment.feasibility.outcome,
              )}`}
            >
              {assessment.feasibility.outcome}
            </span>
          </div>
          <p className="text-xs text-ink-secondary break-words">
            {project
              ? `${project.projectName} · ${project.packageName ?? 'package pending'} · ${formatByteCompact(project.apkBytes)} · ${project.dexCount} DEX`
              : 'No APK project linked. Select a project to evaluate build feasibility.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRunningBuild}
            onClick={() => void handleRunBuild()}
            className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 disabled:opacity-50 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            {isRunningBuild ? 'Running…' : 'Run Check / Build'}
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5" />
            Cancel
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
          <button
            type="button"
            disabled={isProbing}
            onClick={() => void runCapabilityProbe()}
            className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
            {isProbing ? 'Probing…' : 'Probe'}
          </button>
          {onSendWarRoomEvent && (
            <button
              type="button"
              disabled={sendingWarRoom}
              onClick={handleSendToWarRoom}
              className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              {sendingWarRoom ? 'Sending…' : 'Send to War Room'}
            </button>
          )}
        </div>
      </div>

      {/* Honest signing and safety disclosures */}
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2.5 text-xs text-ink-primary flex items-start gap-2">
        <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="flex flex-col gap-1">
          <span>{SIGNING_NON_RECOVERABLE_NOTICE}</span>
          <span className="text-[11px] text-ink-secondary font-mono-code">
            Auto-delete user files: disabled · Storage: {persistence.backendKind} · Root required: {String(assessment.registry.rootRequired)} · Verified required tools: {assessment.verifiedRequiredToolCount}/{assessment.totalRequiredToolCount}
          </span>
        </div>
      </div>

      {warRoomSummary && (
        <div
          role="status"
          className="rounded-xl border border-outline-variant bg-surface px-3 py-2 text-xs text-ink-secondary"
        >
          War Room response: <span className="text-ink-primary font-medium">{warRoomSummary}</span>
        </div>
      )}

      {/* Tab strip */}
      <div
        role="tablist"
        aria-label="Build Studio sections"
        className="flex items-center gap-1 overflow-x-auto shrink-0 pb-1 border-b border-outline-variant"
      >
        {STUDIO_TABS.map((tab) => {
          const active = activeTab === tab.value;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.value)}
              className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-primary text-on-primary'
                  : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2.5">
            <h4 className="text-xs font-semibold text-ink-primary">Build Configuration</h4>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Build Mode
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as BuildJobMode)}
                className="h-8 rounded-lg border border-outline-variant bg-surface-low px-2 text-xs text-ink-primary"
              >
                <option value="incremental">Incremental (reuse verified stage cache)</option>
                <option value="clean">Clean (run all 10 stages fresh)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Target Output Format
              <select
                value={targetFormat}
                onChange={(e) => setTargetFormat(e.target.value as BuildTargetFormat)}
                className="h-8 rounded-lg border border-outline-variant bg-surface-low px-2 text-xs text-ink-primary"
              >
                <option value="single_apk">Single APK</option>
                <option value="split_apks">Split APK Set</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Signing Profile (metadata only, zero secrets)
              <select
                value={selectedProfileId}
                onChange={(e) => setSelectedProfileId(e.target.value)}
                className="h-8 rounded-lg border border-outline-variant bg-surface-low px-2 text-xs text-ink-primary"
              >
                {profiles.map((p) => (
                  <option key={p.profileId} value={p.profileId}>
                    {p.label} ({p.keyCustody})
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => setSigningModalOpen(true)}
                className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Signing Prompt
              </button>
              {signingCustodySummary && (
                <span className="text-[11px] text-ink-secondary break-words">
                  {signingCustodySummary}
                </span>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-ink-primary">Resource & Feasibility Summary</h4>
              <span
                className={`px-2 py-0.5 rounded-md border text-[11px] font-mono-code ${statusBadgeTone(
                  assessment.schedule.decision,
                )}`}
              >
                {assessment.schedule.decision}
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-ink-secondary">Estimated scratch storage</dt>
                <dd className="text-ink-primary font-mono-code">
                  {formatByteCompact(assessment.requirements.minFreeStorageBytes)}
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Estimated RAM headroom</dt>
                <dd className="text-ink-primary font-mono-code">
                  {assessment.requirements.estimatedRamMb} MB
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">16 KiB native alignment</dt>
                <dd className="text-ink-primary font-mono-code">
                  {assessment.requirements.requires16KbAlignment ? 'Required (API 35+)' : '4 KiB (API < 35)'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Current job status</dt>
                <dd className="text-ink-primary font-mono-code">{job.status}</dd>
              </div>
            </dl>
            {assessment.feasibility.blockers.length > 0 && (
              <ul className="mt-1 flex flex-col gap-1 text-xs text-rose-700 dark:text-rose-300">
                {assessment.feasibility.blockers.map((blocker) => (
                  <li key={blocker} className="flex items-start gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{blocker}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="pt-1 mt-auto flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleExportManifest}
                className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Export Manifest JSON
              </button>
            </div>
          </div>

          {/* Optional isolated host rebuild worker (in-memory only, never persisted) */}
          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-wrap items-center justify-between gap-2 md:col-span-2">
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="text-xs font-semibold text-ink-primary">
                Optional Isolated Host Rebuild Worker (ephemeral session only)
              </span>
              <span className="text-[11px] text-ink-secondary font-mono-code break-all">
                {hostEnabled && hostEndpointUrl ? hostEndpointUrl : 'Disabled — no external host configured'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`px-2 py-0.5 rounded-md border text-[11px] font-mono-code ${statusBadgeTone(
                  probeResult?.hostWorkerReady ? 'VERIFIED' : 'AVAILABLE_UNVERIFIED',
                )}`}
              >
                {probeResult?.hostWorkerReady ? 'HOST READY' : 'HOST NOT READY'}
              </span>
              <button
                type="button"
                onClick={() => setHostModalOpen(true)}
                className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                Configure Host
              </button>
            </div>
          </div>

          <div className="md:col-span-2">
            <SharedRebuildJobsBar
              projectId={project?.projectId ?? null}
              surface="ui"
              onNotify={onNotify}
            />
          </div>
        </div>
      )}

      {activeTab === 'capabilities' && (
        <div className="overflow-x-auto shrink-0 rounded-xl border border-outline-variant bg-surface">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="border-b border-outline-variant bg-surface-low text-ink-secondary">
              <tr>
                <th className="py-2 px-3 font-semibold">Tool</th>
                <th className="py-2 px-3 font-semibold">Status</th>
                <th className="py-2 px-3 font-semibold">Target</th>
                <th className="py-2 px-3 font-semibold">Evidence</th>
                <th className="py-2 px-3 font-semibold">Detail</th>
              </tr>
            </thead>
            <tbody>
              {TOOLCHAIN_TOOL_IDS.map((toolId) => {
                const entry = assessment.registry.tools[toolId];
                return (
                  <tr key={toolId} className="border-b border-outline-variant last:border-b-0">
                    <td className="py-2 px-3 font-mono-code text-ink-primary whitespace-nowrap">
                      {toolId}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-mono-code ${statusBadgeTone(
                          entry.status,
                        )}`}
                      >
                        {entry.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-mono-code text-ink-secondary whitespace-nowrap">
                      {entry.executionTarget}
                    </td>
                    <td className="py-2 px-3 font-mono-code text-ink-secondary whitespace-nowrap">
                      {entry.evidenceType}
                    </td>
                    <td className="py-2 px-3 text-ink-secondary">{entry.detail}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'timeline' && (
        <ol className="flex flex-col gap-2">
          {stageRows.map((row) => (
            <li
              key={row.clientStage}
              className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-wrap items-start justify-between gap-2"
            >
              <div className="flex flex-col gap-0.5 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono-code text-ink-secondary tabular-nums">
                    {String(row.order).padStart(2, '0')}
                  </span>
                  <span className="text-xs font-semibold text-ink-primary">{row.label}</span>
                  <span className="text-[11px] font-mono-code text-ink-secondary">
                    ({row.clientStage})
                  </span>
                </div>
                <p className="text-[11px] text-ink-secondary">{row.mandatoryVerification}</p>
                {row.record.errorMessage && (
                  <p className="text-[11px] text-rose-700 dark:text-rose-300 font-mono-code">
                    {row.record.errorCode ? `${row.record.errorCode}: ` : ''}
                    {row.record.errorMessage}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!row.resumable && (
                  <span className="text-[11px] font-mono-code text-amber-700 dark:text-amber-300">
                    non-resumable
                  </span>
                )}
                <span
                  className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-mono-code ${statusBadgeTone(
                    row.record.status,
                  )}`}
                >
                  {row.record.status}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}

      {activeTab === 'verification' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2">
            <h4 className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-primary" />
              Compatibility Breakdown
            </h4>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-ink-secondary">Runtime platform</dt>
                <dd className="font-mono-code text-ink-primary">{platform}</dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Target / device SDK</dt>
                <dd className="font-mono-code text-ink-primary">
                  {project?.targetSdkVersion ?? probeResult?.deviceProbe?.sdkInt ?? sdkInt ?? 'Unknown'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">Split APK set</dt>
                <dd className="font-mono-code text-ink-primary">
                  {project?.isSplitSet ? 'Yes' : 'Single APK'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-secondary">16 KiB alignment check</dt>
                <dd className="font-mono-code text-ink-primary">
                  {assessment.requirements.requires16KbAlignment ? 'Enforced' : '4 KiB mode'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2">
            <h4 className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 text-primary" />
              Independent Verification Gate
            </h4>
            {job.verificationReport ? (
              <div className="text-xs flex flex-col gap-1">
                <p className="text-ink-primary font-medium">{job.verificationReport.summary}</p>
                <p className="text-ink-secondary font-mono-code">
                  installableCandidate={String(job.verificationReport.installableCandidate)} · signingIdentityChanged={String(job.verificationReport.signingIdentityChanged)}
                </p>
              </div>
            ) : (
              <p className="text-xs text-ink-secondary">
                No signed candidate APK has passed all 7 independent verification gates yet. Install prompts remain blocked until verification completes.
              </p>
            )}
            <div className="pt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!job.verificationReport?.installableCandidate}
                onClick={() => void handlePrepareVerifiedInstall()}
                className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-45 cursor-pointer"
              >
                Prepare Verified Install
              </button>
              {installPreflightMessage && (
                <span className="text-[11px] text-ink-secondary break-words">
                  {installPreflightMessage}
                </span>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2 lg:col-span-2">
            <h4 className="text-xs font-semibold text-ink-primary">Differential Build Comparison</h4>
            {effectiveDiffReport ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div>
                  <span className="text-ink-secondary block">Total delta</span>
                  <span className="font-mono-code text-ink-primary">
                    {effectiveDiffReport.sizeDeltaSummary.totalByteDelta >= 0 ? '+' : '-'}
                    {formatByteCompact(Math.abs(effectiveDiffReport.sizeDeltaSummary.totalByteDelta))}
                  </span>
                </div>
                <div>
                  <span className="text-ink-secondary block">DEX delta</span>
                  <span className="font-mono-code text-ink-primary">
                    {effectiveDiffReport.dexChanges.modified.length} mod / {effectiveDiffReport.dexChanges.added.length} add
                  </span>
                </div>
                <div>
                  <span className="text-ink-secondary block">Signer changed</span>
                  <span className="font-mono-code text-ink-primary">
                    {effectiveDiffReport.signerCertChanged === null
                      ? 'Unknown'
                      : effectiveDiffReport.signerCertChanged
                        ? 'Yes'
                        : 'No'}
                  </span>
                </div>
                <div>
                  <span className="text-ink-secondary block">Risk flags</span>
                  <span className="font-mono-code text-ink-primary">
                    {effectiveDiffReport.rebuiltRiskFlags.length > 0
                      ? effectiveDiffReport.rebuiltRiskFlags.join(', ')
                      : 'None'}
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-ink-secondary">
                Run an APK Compare between the baseline and candidate APK to populate live differential deltas here.
              </p>
            )}
          </div>
        </div>
      )}

      {activeTab === 'logs' && (
        <div className="flex flex-col gap-3">
          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2">
            <h4 className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
              <Terminal className="h-3.5 w-3.5 text-primary" />
              Redacted Build Logs
            </h4>
            {logs.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                No build events recorded in this session yet.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5 max-h-56 overflow-y-auto font-mono-code text-[11px]">
                {logs.map((entry) => (
                  <li
                    key={entry.seq}
                    className="rounded-lg border border-outline-variant bg-surface-low px-2.5 py-1.5 text-ink-primary break-words"
                  >
                    <span className="text-ink-secondary">
                      [{entry.level}] #{entry.seq} {entry.stage ?? 'PIPELINE'} ·{' '}
                    </span>
                    {entry.message}
                    {entry.redactionCount > 0 && (
                      <span className="text-amber-700 dark:text-amber-300">
                        {' '}
                        ({entry.redactionCount} redacted)
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-outline-variant bg-surface p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-ink-primary">
                Saved Build History ({persistence.backendKind})
              </h4>
              {project && history.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearProjectHistory()}
                  className="h-7 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear Project History
                </button>
              )}
            </div>
            {history.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                No secret-free build job snapshots saved yet for this project.
              </p>
            ) : (
              <div className="overflow-x-auto shrink-0">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="border-b border-outline-variant text-ink-secondary">
                    <tr>
                      <th className="py-1.5 pr-3 font-semibold">Job ID</th>
                      <th className="py-1.5 pr-3 font-semibold">Mode</th>
                      <th className="py-1.5 pr-3 font-semibold">Status</th>
                      <th className="py-1.5 font-semibold">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((item) => (
                      <tr key={item.jobId} className="border-b border-outline-variant last:border-b-0">
                        <td className="py-1.5 pr-3 font-mono-code text-ink-primary">{item.jobId}</td>
                        <td className="py-1.5 pr-3 font-mono-code text-ink-secondary">{item.mode}</td>
                        <td className="py-1.5 pr-3 font-mono-code text-ink-secondary">{item.status}</td>
                        <td className="py-1.5 font-mono-code text-ink-secondary">{item.updatedAtIso}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <EphemeralSigningPromptModal
        open={signingModalOpen}
        defaultAlias="rea_debug"
        onClose={() => setSigningModalOpen(false)}
        onConfirm={(creds) => {
          ephemeralSigningRef.current = creds;
          const summary = buildSigningPromptSummary(creds);
          setSigningCustodySummary(summary);
          appendLog('I', 'SIGN_APK', `Ephemeral signing configured: ${summary}`);
          onNotify?.('Signing custody configured in memory for the next build.');
        }}
      />

      <HostWorkerSessionModal
        open={hostModalOpen}
        initialEnabled={hostEnabled}
        initialEndpointUrl={hostEndpointUrl}
        onClose={() => setHostModalOpen(false)}
        onApply={(cfg) => {
          setHostEnabled(cfg.enabled);
          setHostEndpointUrl(cfg.endpointUrl);
          hostBearerTokenRef.current = cfg.enabled ? cfg.bearerToken : '';
          setHostConfigRevision((v) => v + 1);
          appendLog(
            'I',
            'VALIDATE_PROJECT',
            cfg.enabled
              ? `Optional host rebuild worker configured for session (${cfg.endpointUrl}).`
              : 'Optional host rebuild worker disabled for session.',
          );
          onNotify?.(cfg.enabled ? 'Host rebuild worker updated for this session.' : 'Host worker disabled.');
        }}
      />
    </section>
  );
}
