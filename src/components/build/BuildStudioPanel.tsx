import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  Hammer,
  History,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  TOOLCHAIN_TOOL_IDS,
  type BuildJobMode,
  type BuildTargetFormat,
  type SigningProfileSummary,
} from '../../features/build/buildContracts';
import type { CapabilityStatus, ObservedToolProbe } from '../../features/build/toolchainCapabilities';
import type { DeviceThermalState, BuildRecoveryPlan } from '../../features/build/buildRecoveryScheduler';
import type { IndependentApkVerificationReport } from '../../features/build/independentApkVerifier';
import type { ReproducibleBuildManifest } from '../../features/build/buildManifestStore';
import type { DifferentialBuildComparisonReport } from '../../engines/apkCompareEngine';
import {
  SIGNING_NON_RECOVERABLE_NOTICE,
  TOOL_DISPLAY_LABELS,
  applyBuildStudioAction,
  buildStudioStageRows,
  createBuildStudioLogEntry,
  createDefaultSigningProfiles,
  createInitialBuildStudioJob,
  evaluateBuildStudioAssessment,
  formatBuildManifestExport,
  formatByteCompact,
  type BuildStudioAction,
  type BuildStudioLogEntry,
  type BuildStudioProjectContext,
  type BuildStudioTab,
} from '../../features/build/buildStudioController';
import { SegmentedControl } from '../../ui/primitives';

export interface BuildStudioPanelProps {
  project: BuildStudioProjectContext | null;
  bridgeAvailable: boolean;
  platform?: 'android' | 'web' | 'linux_host' | 'unknown';
  sdkInt?: number | null;
  release?: string | null;
  supportedAbis?: ReadonlyArray<string>;
  availableStorageBytes?: number | null;
  totalStorageBytes?: number | null;
  estimatedRamMb?: number | null;
  thermalState?: DeviceThermalState;
  batteryPercent?: number | null;
  isCharging?: boolean;
  observedToolProbes?: ReadonlyArray<ObservedToolProbe>;
  manifestHistory?: ReadonlyArray<ReproducibleBuildManifest>;
  verificationReport?: IndependentApkVerificationReport | null;
  differentialReport?: DifferentialBuildComparisonReport | null;
  recoveryPlan?: BuildRecoveryPlan | null;
  onNotify?: (message: string) => void;
}

type ToolFilter = 'ALL' | CapabilityStatus;
type LogLevelFilter = 'ALL' | 'I' | 'W' | 'E';

const STATUS_TEXT_CLASS: Record<string, string> = {
  queued: 'text-ink-secondary',
  preparing: 'text-info',
  running: 'text-primary',
  recovering: 'text-caution',
  succeeded: 'text-ready',
  failed: 'text-error',
  cancelled: 'text-caution',
  skipped: 'text-ink-secondary',
};

const CAP_TEXT_CLASS: Record<CapabilityStatus, string> = {
  VERIFIED: 'text-ready',
  AVAILABLE_UNVERIFIED: 'text-info',
  BLOCKED_DEPENDENCY: 'text-caution',
  UNSUPPORTED_PLATFORM: 'text-error',
};

const SCHEDULE_STYLE: Record<string, string> = {
  RUN_NOW: 'border-ready/35 bg-ready-container/40 text-ink-primary',
  THROTTLE_SINGLE_THREAD: 'border-caution/40 bg-caution-container/45 text-ink-primary',
  DEFER: 'border-caution/45 bg-caution-container/55 text-ink-primary',
  BLOCK_INSUFFICIENT_RESOURCES: 'border-error/40 bg-error-container/45 text-ink-primary',
};

function triggerJsonDownload(filename: string, jsonText: string): void {
  const blob = new Blob([jsonText], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function BuildStudioPanel({
  project,
  bridgeAvailable,
  platform,
  sdkInt = null,
  release = null,
  supportedAbis = [],
  availableStorageBytes = null,
  totalStorageBytes = null,
  estimatedRamMb = null,
  thermalState = 'NOMINAL',
  batteryPercent = null,
  isCharging,
  observedToolProbes = [],
  manifestHistory = [],
  verificationReport = null,
  differentialReport = null,
  recoveryPlan = null,
  onNotify,
}: BuildStudioPanelProps) {
  const resolvedPlatform = platform ?? (bridgeAvailable ? 'android' : 'web');
  const signingProfiles = useMemo(
    () => createDefaultSigningProfiles(bridgeAvailable),
    [bridgeAvailable],
  );

  const [activeTab, setActiveTab] = useState<BuildStudioTab>('overview');
  const [buildMode, setBuildMode] = useState<BuildJobMode>('incremental');
  const [targetFormat, setTargetFormat] = useState<BuildTargetFormat>(
    project?.isSplitSet ? 'split_set' : 'single_apk',
  );
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    signingProfiles[0]?.profileId ?? '',
  );
  const [toolFilter, setToolFilter] = useState<ToolFilter>('ALL');
  const [toolQuery, setToolQuery] = useState('');
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>('ALL');
  const [logQuery, setLogQuery] = useState('');
  const [manifestTraceQuery, setManifestTraceQuery] = useState('');
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const nextSeqRef = useRef(2);
  const jobIdRef = useRef(`bld_${Date.now().toString(36)}`);

  const selectedProfile: SigningProfileSummary | null = useMemo(
    () => signingProfiles.find((p) => p.profileId === selectedProfileId) ?? signingProfiles[0] ?? null,
    [signingProfiles, selectedProfileId],
  );

  const assessment = useMemo(
    () =>
      evaluateBuildStudioAssessment({
        platform: resolvedPlatform,
        sdkInt,
        release,
        supportedAbis,
        availableStorageBytes,
        totalStorageBytes,
        estimatedRamMb,
        thermalState,
        batteryPercent,
        isCharging,
        observedToolProbes,
        mode: buildMode,
        project,
        jobId: jobIdRef.current,
      }),
    [
      resolvedPlatform,
      sdkInt,
      release,
      supportedAbis,
      availableStorageBytes,
      totalStorageBytes,
      estimatedRamMb,
      thermalState,
      batteryPercent,
      isCharging,
      observedToolProbes,
      buildMode,
      project,
    ],
  );

  const [job, setJob] = useState(() =>
    createInitialBuildStudioJob({
      jobId: jobIdRef.current,
      project,
      mode: buildMode,
      targetFormat,
      signingProfile: selectedProfile,
      executionTarget: assessment.registry.canExecuteHostWorkerBuild
        ? 'OPTIONAL_HOST_WORKER'
        : 'NATIVE_ANDROID_JVM',
    }),
  );

  const [logs, setLogs] = useState<BuildStudioLogEntry[]>(() => [
    createBuildStudioLogEntry({
      seq: 1,
      level: 'I',
      stage: 'SYSTEM',
      message:
        resolvedPlatform === 'web'
          ? 'Build Studio initialized in browser sandbox. Native compilers (aapt2, smali, apksigner) are unavailable here.'
          : `Build Studio initialized on ${resolvedPlatform} host. Toolchain verification is required before running builds.`,
    }),
  ]);

  const effectiveJob = useMemo(
    () => ({
      ...job,
      mode: buildMode,
      targetFormat,
      signingProfile: selectedProfile,
      projectId: project?.projectId ?? 'unlinked',
      sourcePackageName: project?.packageName ?? null,
    }),
    [job, buildMode, targetFormat, selectedProfile, project],
  );

  const stageRows = useMemo(() => buildStudioStageRows(effectiveJob.stages), [effectiveJob.stages]);
  const verifiedStageCount = stageRows.filter((s) => s.status === 'succeeded' && s.verificationPassed).length;

  const filteredTools = useMemo(() => {
    const q = toolQuery.trim().toLowerCase();
    return TOOLCHAIN_TOOL_IDS.map((id) => assessment.registry.tools[id]).filter((entry) => {
      if (toolFilter !== 'ALL' && entry.status !== toolFilter) return false;
      if (!q) return true;
      return (
        entry.toolId.toLowerCase().includes(q) ||
        TOOL_DISPLAY_LABELS[entry.toolId].toLowerCase().includes(q) ||
        entry.detail.toLowerCase().includes(q)
      );
    });
  }, [assessment.registry.tools, toolFilter, toolQuery]);

  const filteredLogs = useMemo(() => {
    const q = logQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (logLevelFilter !== 'ALL' && entry.level !== logLevelFilter) return false;
      if (!q) return true;
      return entry.stage.toLowerCase().includes(q) || entry.message.toLowerCase().includes(q);
    });
  }, [logs, logLevelFilter, logQuery]);

  const totalRedactions = useMemo(
    () => logs.reduce((acc, entry) => acc + entry.redactionCount, 0),
    [logs],
  );

  const filteredManifests = useMemo(() => {
    const q = manifestTraceQuery.trim().toLowerCase();
    if (!q) return manifestHistory;
    return manifestHistory.filter(
      (m) =>
        m.buildId.toLowerCase().includes(q) ||
        (m.outputApkSha256?.toLowerCase().includes(q) ?? false) ||
        m.reproducibilityHashSha256.toLowerCase().includes(q),
    );
  }, [manifestHistory, manifestTraceQuery]);

  const runAction = (action: BuildStudioAction) => {
    if (action === 'clean') setBuildMode('clean');
    if (action === 'incremental') setBuildMode('incremental');

    const result = applyBuildStudioAction({
      action,
      job: effectiveJob,
      assessment,
      hasProject: Boolean(project),
      nextSeq: nextSeqRef.current,
    });
    nextSeqRef.current += result.logs.length;
    setJob(result.job);
    setLogs((prev) => [...prev, ...result.logs]);
    setInlineNotice(result.notice);
    onNotify?.(result.notice);
  };

  const handleExportManifest = () => {
    const latestManifest = manifestHistory[0] ?? null;
    const exported = formatBuildManifestExport({
      manifest: latestManifest,
      job: effectiveJob,
      registry: assessment.registry,
    });
    if (!exported.ok) {
      setInlineNotice(exported.error);
      onNotify?.(exported.error);
      return;
    }
    triggerJsonDownload(`rea-build-manifest-${effectiveJob.projectId}-${Date.now()}.json`, exported.json);
    const msg = latestManifest
      ? `Exported reproducible build manifest ${latestManifest.buildId}.`
      : 'Exported Build Studio plan snapshot (no verified build output yet).';
    setInlineNotice(msg);
    onNotify?.(msg);
  };

  const handleExportLogs = () => {
    const payload = {
      exportedAtIso: new Date().toISOString(),
      projectId: effectiveJob.projectId,
      platform: assessment.registry.platform,
      totalRedactions,
      logs,
    };
    triggerJsonDownload(`rea-build-logs-${effectiveJob.projectId}-${Date.now()}.json`, JSON.stringify(payload, null, 2));
    onNotify?.('Exported redacted Build Studio logs.');
  };

  const handleClearLogs = () => {
    setLogs([]);
    setInlineNotice('Cleared in-memory Build Studio log view.');
  };

  const feasibilityTone =
    assessment.feasibility.outcome === 'LOCAL_READY'
      ? 'text-ready'
      : assessment.feasibility.outcome === 'REQUIRES_HOST_WORKER'
        ? 'text-info'
        : 'text-caution';

  const feasibilityLabel =
    assessment.feasibility.outcome === 'LOCAL_READY'
      ? 'Local Ready'
      : assessment.feasibility.outcome === 'REQUIRES_HOST_WORKER'
        ? 'Requires Host Worker'
        : 'Blocked';

  return (
    <section
      aria-label="Build Studio"
      data-testid="build-studio-panel"
      className="w-full flex flex-col gap-4"
    >
      {/* Top Workspace Strip */}
      <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Hammer className="h-4.5 w-4.5 text-primary shrink-0" />
              <h2 className="font-display text-lg font-semibold text-ink-primary truncate">
                Build Studio
              </h2>
            </div>
            <p className="text-xs text-ink-secondary mt-0.5 font-mono-code break-words">
              {project
                ? `${project.projectName} · ${project.packageName ?? 'package unknown'} · ${formatByteCompact(project.apkBytes)} · ${project.dexCount} DEX`
                : 'No project linked · Select an indexed APK project to validate edits and plan rebuilds'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => runAction('run')}
              className="rea-btn rea-btn-primary h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Hammer className="h-3.5 w-3.5" />
              Run Build
            </button>
            <button
              type="button"
              onClick={() => runAction('cancel')}
              disabled={effectiveJob.status !== 'running' && effectiveJob.status !== 'preparing'}
              className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Square className="h-3.5 w-3.5" />
              Cancel
            </button>
            <button
              type="button"
              onClick={() => runAction('retry')}
              className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </button>
            <button
              type="button"
              onClick={handleExportManifest}
              className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Export Manifest
            </button>
          </div>
        </div>

        {/* Mode / Target / Honest Feasibility Row */}
        <div className="pt-3 border-t border-outline-variant/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-ink-secondary whitespace-nowrap">Mode</span>
              <SegmentedControl<BuildJobMode>
                ariaLabel="Build mode"
                value={buildMode}
                onChange={setBuildMode}
                options={[
                  { value: 'incremental', label: 'Incremental' },
                  { value: 'clean', label: 'Clean' },
                ]}
              />
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-ink-secondary whitespace-nowrap">Target</span>
              <SegmentedControl<BuildTargetFormat>
                ariaLabel="Target output format"
                value={targetFormat}
                onChange={setTargetFormat}
                options={[
                  { value: 'single_apk', label: 'Single APK' },
                  { value: 'split_set', label: 'Split Set' },
                ]}
              />
            </div>
          </div>

          <div className="text-xs font-mono-code tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={`font-semibold ${feasibilityTone}`}>{feasibilityLabel}</span>
            <span className="text-ink-secondary">·</span>
            <span className="text-ink-secondary">
              Host: {assessment.registry.platform}
            </span>
            <span className="text-ink-secondary">·</span>
            <span className="text-ink-primary">
              Job: {effectiveJob.status}
            </span>
          </div>
        </div>

        {inlineNotice && (
          <div
            role="status"
            className="text-xs text-ink-primary bg-surface-container border border-outline-variant rounded-lg px-3 py-2"
          >
            {inlineNotice}
          </div>
        )}
      </div>

      {/* Primary Section Tabs */}
      <div className="overflow-x-auto pb-0.5">
        <SegmentedControl<BuildStudioTab>
          ariaLabel="Build Studio sections"
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'capabilities', label: 'Capabilities' },
            { value: 'stages', label: 'Stages (10)' },
            { value: 'artifacts', label: 'Artifacts & Signing' },
            { value: 'logs', label: 'Logs & Reports' },
          ]}
        />
      </div>

      {/* TAB: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="flex flex-col gap-4">
          {/* Scheduler Decision Banner */}
          <div
            role="note"
            className={`rounded-xl border px-4 py-3 flex flex-col gap-1.5 ${SCHEDULE_STYLE[assessment.schedule.decision]}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold font-mono-code">
                Scheduler: {assessment.schedule.decision.replace(/_/g, ' ')}
              </span>
              <span className="text-[11px] font-mono-code text-ink-secondary tabular-nums">
                Max concurrent stages: {assessment.schedule.maxConcurrentStages} · Auto-delete user files: disabled
              </span>
            </div>
            <p className="text-xs text-ink-secondary">
              {assessment.schedule.reasons.join(' ')} {assessment.schedule.recommendedAction}
            </p>
          </div>

          {/* Flat Single-Elevation Metrics Strip */}
          <div className="rounded-xl border border-outline-variant bg-surface-low grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x-0 sm:divide-x divide-outline-variant/60">
            <div className="p-4 flex flex-col gap-1">
              <span className="text-[11px] text-ink-secondary">Verified Stages</span>
              <span className="font-mono-code text-lg font-semibold text-ink-primary tabular-nums">
                {verifiedStageCount} / 10
              </span>
              <span className="text-[11px] text-ink-secondary">No estimated percentages</span>
            </div>
            <div className="p-4 flex flex-col gap-1">
              <span className="text-[11px] text-ink-secondary">Required Tools Verified</span>
              <span className="font-mono-code text-lg font-semibold text-ink-primary tabular-nums">
                {assessment.verifiedRequiredToolCount} / {assessment.totalRequiredToolCount}
              </span>
              <span className="text-[11px] text-ink-secondary">
                {assessment.registry.requires16KbAlignment ? '16 KiB .so alignment required' : '4-byte ZIP alignment target'}
              </span>
            </div>
            <div className="p-4 flex flex-col gap-1">
              <span className="text-[11px] text-ink-secondary">Recommended Storage</span>
              <span className="font-mono-code text-lg font-semibold text-ink-primary tabular-nums">
                {project ? formatByteCompact(assessment.requirements.minFreeStorageBytes) : '—'}
              </span>
              <span className="text-[11px] text-ink-secondary tabular-nums">
                Available: {availableStorageBytes !== null ? formatByteCompact(availableStorageBytes) : 'Unknown'}
              </span>
            </div>
            <div className="p-4 flex flex-col gap-1">
              <span className="text-[11px] text-ink-secondary">Estimated RAM</span>
              <span className="font-mono-code text-lg font-semibold text-ink-primary tabular-nums">
                {assessment.requirements.estimatedRamMb} MB
              </span>
              <span className="text-[11px] text-ink-secondary tabular-nums">
                Available: {estimatedRamMb !== null ? `${estimatedRamMb} MB` : 'Unknown'}
              </span>
            </div>
          </div>

          {/* Quick Action Triggers */}
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-ink-primary">
                Build Feasibility &amp; Controls
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => runAction('clean')}
                  className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Clean Rebuild
                </button>
                <button
                  type="button"
                  onClick={() => runAction('incremental')}
                  className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Incremental Run
                </button>
              </div>
            </div>

            {assessment.feasibility.unsupportedCases.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-outline-variant/60 pt-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-error">
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>Unsupported Platform Capabilities ({assessment.feasibility.unsupportedCases.length})</span>
                </div>
                <p className="text-xs text-ink-secondary">
                  Desktop and native Android compilation binaries (aapt2, smali, zipalign, apksigner) cannot execute inside a web sandbox. Connect a verified Android native host or an isolated host worker to run full rebuilds.
                </p>
              </div>
            )}

            {assessment.feasibility.blockers.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-outline-variant/60 pt-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-caution">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>Active Blockers ({assessment.feasibility.blockers.length})</span>
                </div>
                <ul className="space-y-1 text-xs text-ink-secondary">
                  {assessment.feasibility.blockers.slice(0, 6).map((b, i) => (
                    <li key={i} className="font-mono-code text-[11px] break-words">
                      · {b}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {assessment.feasibility.warnings.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-outline-variant/60 pt-3">
                <div className="text-xs font-semibold text-ink-primary">Notes</div>
                <ul className="space-y-1 text-xs text-ink-secondary">
                  {assessment.feasibility.warnings.map((w, i) => (
                    <li key={i}>· {w}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="border-t border-outline-variant/60 pt-3 flex items-start gap-2 text-xs text-ink-secondary">
              <KeyRound className="h-4 w-4 text-caution shrink-0 mt-0.5" />
              <span>{SIGNING_NON_RECOVERABLE_NOTICE}</span>
            </div>
          </div>
        </div>
      )}

      {/* TAB: CAPABILITIES */}
      {activeTab === 'capabilities' && (
        <div className="rounded-xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden">
          <div className="p-4 border-b border-outline-variant/60 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-ink-primary">
                Toolchain Capability Matrix
              </h3>
              <p className="text-xs text-ink-secondary tabular-nums">
                Showing {filteredTools.length} of {TOOLCHAIN_TOOL_IDS.length} tools · Root required: No
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={toolQuery}
                onChange={(e) => setToolQuery(e.target.value)}
                placeholder="Filter tool…"
                aria-label="Filter toolchain capabilities"
                className="h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
              />
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant">
                {(
                  [
                    ['ALL', 'All'],
                    ['VERIFIED', 'Verified'],
                    ['AVAILABLE_UNVERIFIED', 'Unverified'],
                    ['BLOCKED_DEPENDENCY', 'Blocked'],
                    ['UNSUPPORTED_PLATFORM', 'Unsupported'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={toolFilter === value}
                    onClick={() => setToolFilter(value)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      toolFilter === value
                        ? 'bg-surface text-ink-primary shadow-sm'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-xs border-collapse">
              <thead className="bg-surface-container text-[11px] text-ink-secondary">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Tool</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Target</th>
                  <th className="px-4 py-2.5 font-medium">Version</th>
                  <th className="px-4 py-2.5 font-medium">Evidence</th>
                  <th className="px-4 py-2.5 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/60">
                {filteredTools.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-ink-secondary">
                      No toolchain entries match the current filter.
                    </td>
                  </tr>
                ) : (
                  filteredTools.map((tool) => (
                    <tr key={tool.toolId} className="bg-surface hover:bg-surface-low/80 align-top">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-ink-primary">
                          {TOOL_DISPLAY_LABELS[tool.toolId]}
                        </div>
                        <div className="font-mono-code text-[11px] text-ink-secondary">
                          {tool.toolId}
                        </div>
                      </td>
                      <td className={`px-4 py-2.5 font-mono-code text-[11px] font-semibold whitespace-nowrap ${CAP_TEXT_CLASS[tool.status]}`}>
                        {tool.status.replace(/_/g, ' ')}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary whitespace-nowrap">
                        {tool.executionTarget ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
                        {tool.version ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary whitespace-nowrap">
                        {tool.evidenceType ?? 'NONE'}
                      </td>
                      <td className="px-4 py-2.5 text-ink-secondary max-w-sm">
                        {tool.detail}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: REAL 10-STAGE TIMELINE */}
      {activeTab === 'stages' && (
        <div className="rounded-xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden">
          <div className="p-4 border-b border-outline-variant/60 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-ink-primary">
                Canonical 10-Stage Build Timeline
              </h3>
              <p className="text-xs text-ink-secondary tabular-nums">
                {verifiedStageCount} of 10 verified · Reported from actual stage lifecycle state only (never synthetic progress)
              </p>
            </div>
            <span className="font-mono-code text-[11px] text-ink-secondary">
              Job: {effectiveJob.jobId}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-xs border-collapse">
              <thead className="bg-surface-container text-[11px] text-ink-secondary">
                <tr>
                  <th className="px-4 py-2.5 font-medium w-10">#</th>
                  <th className="px-4 py-2.5 font-medium">Stage &amp; Phase</th>
                  <th className="px-4 py-2.5 font-medium">Host Stages</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Duration</th>
                  <th className="px-4 py-2.5 font-medium">Input / Output SHA-256</th>
                  <th className="px-4 py-2.5 font-medium">Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/60">
                {stageRows.map((row) => (
                  <tr key={row.clientStage} className="bg-surface hover:bg-surface-low/80 align-top">
                    <td className="px-4 py-2.5 font-mono-code text-ink-secondary tabular-nums">
                      {row.order}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-ink-primary">{row.label}</div>
                      <div className="font-mono-code text-[11px] text-ink-secondary">
                        {row.clientStage} · {row.phase}
                        {!row.resumable ? ' · non-resumable' : ''}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary">
                      {row.hostStages.length > 0 ? row.hostStages.join(', ') : 'Client pre/post'}
                    </td>
                    <td className={`px-4 py-2.5 font-mono-code text-[11px] font-semibold uppercase whitespace-nowrap ${STATUS_TEXT_CLASS[row.status] ?? 'text-ink-secondary'}`}>
                      {row.status}
                    </td>
                    <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary text-right tabular-nums whitespace-nowrap">
                      {row.durationLabel}
                    </td>
                    <td className="px-4 py-2.5 font-mono-code text-[11px] text-ink-secondary whitespace-nowrap">
                      {row.inputDigestShort} / {row.outputDigestShort}
                    </td>
                    <td className="px-4 py-2.5 max-w-xs">
                      {row.verificationPassed ? (
                        <div className="inline-flex items-center gap-1 text-ready font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>Verified</span>
                        </div>
                      ) : row.errorCode ? (
                        <div className="text-error font-mono-code text-[11px] break-words">
                          {row.errorCode}: {row.errorMessage}
                        </div>
                      ) : (
                        <span className="text-ink-secondary text-[11px]">
                          {row.mandatoryVerification}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: ARTIFACTS & SIGNING */}
      {activeTab === 'artifacts' && (
        <div className="grid grid-cols-1 xl:grid-cols-[1.4fr_1fr] gap-4">
          {/* Output Artifact Browser */}
          <div className="rounded-xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden">
            <div className="p-4 border-b border-outline-variant/60 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileCode2 className="h-4 w-4 text-primary shrink-0" />
                <h3 className="font-display text-sm font-semibold text-ink-primary truncate">
                  Output Artifact Browser
                </h3>
              </div>
              <span className="font-mono-code text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
                {effectiveJob.artifacts.length} items
              </span>
            </div>

            {effectiveJob.artifacts.length === 0 ? (
              <div className="p-8 text-center flex flex-col items-center gap-2">
                <p className="text-sm font-medium text-ink-primary">No output artifacts generated yet</p>
                <p className="text-xs text-ink-secondary max-w-sm">
                  Verified APK, split set, DEX, and manifest artifacts appear here only after a real native Android or isolated host-worker build passes verification.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-xs border-collapse">
                  <thead className="bg-surface-container text-[11px] text-ink-secondary">
                    <tr>
                      <th className="px-4 py-2 font-medium">Relative Path</th>
                      <th className="px-4 py-2 font-medium">Kind</th>
                      <th className="px-4 py-2 font-medium text-right">Size</th>
                      <th className="px-4 py-2 font-medium">SHA-256</th>
                      <th className="px-4 py-2 font-medium">Verified</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/60">
                    {effectiveJob.artifacts.map((art) => (
                      <tr key={art.artifactId} className="bg-surface">
                        <td className="px-4 py-2 font-mono-code text-[11px] text-ink-primary break-all">
                          {art.relativePath}
                        </td>
                        <td className="px-4 py-2 font-mono-code text-[11px] text-ink-secondary whitespace-nowrap">
                          {art.kind}
                        </td>
                        <td className="px-4 py-2 font-mono-code text-[11px] text-ink-primary text-right tabular-nums whitespace-nowrap">
                          {formatByteCompact(art.byteSize)}
                        </td>
                        <td className="px-4 py-2 font-mono-code text-[11px] text-ink-secondary whitespace-nowrap">
                          {art.sha256Hex.slice(0, 12)}
                        </td>
                        <td className={`px-4 py-2 font-mono-code text-[11px] font-semibold whitespace-nowrap ${art.verified ? 'text-ready' : 'text-caution'}`}>
                          {art.verified ? 'YES' : 'NO'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Non-Secret Signing Identity Configuration */}
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary shrink-0" />
              <h3 className="font-display text-sm font-semibold text-ink-primary">
                Signing Identity (Non-Secret)
              </h3>
            </div>

            <div className="rounded-lg border border-caution/40 bg-caution-container/40 p-3 flex items-start gap-2 text-xs text-ink-primary">
              <ShieldAlert className="h-4 w-4 text-caution shrink-0 mt-0.5" />
              <span>{SIGNING_NON_RECOVERABLE_NOTICE}</span>
            </div>

            <div className="flex flex-col divide-y divide-outline-variant/60 border border-outline-variant rounded-lg overflow-hidden">
              {signingProfiles.map((profile) => {
                const selected = profile.profileId === selectedProfile?.profileId;
                return (
                  <button
                    key={profile.profileId}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setSelectedProfileId(profile.profileId)}
                    className={`w-full text-left px-3.5 py-3 flex flex-col gap-1 cursor-pointer transition-colors ${
                      selected
                        ? 'bg-primary-container/60 text-ink-primary'
                        : 'bg-surface hover:bg-surface-container/60 text-ink-primary'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{profile.label}</span>
                      <span className="font-mono-code text-[11px] text-ink-secondary">
                        {profile.kind}
                      </span>
                    </div>
                    <div className="font-mono-code text-[11px] text-ink-secondary">
                      Custody: {profile.keyCustody} · Cert: {profile.certSha256 ? profile.certSha256.slice(0, 16) : 'Unbound'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB: LOGS & REPORTS */}
      {activeTab === 'logs' && (
        <div className="flex flex-col gap-4">
          {/* Redacted Log Viewer */}
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-ink-primary">
                  Redacted Build Logs
                </h3>
                <p className="text-xs text-ink-secondary tabular-nums">
                  {filteredLogs.length} of {logs.length} lines · Automatic secret redaction active
                  {totalRedactions > 0 ? ` · ${totalRedactions} value(s) redacted` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={logQuery}
                  onChange={(e) => setLogQuery(e.target.value)}
                  placeholder="Search stage or message…"
                  aria-label="Search build logs"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
                />
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant">
                  {(['ALL', 'I', 'W', 'E'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      aria-pressed={logLevelFilter === lvl}
                      onClick={() => setLogLevelFilter(lvl)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                        logLevelFilter === lvl
                          ? 'bg-surface text-ink-primary shadow-sm'
                          : 'text-ink-secondary hover:text-ink-primary'
                      }`}
                    >
                      {lvl === 'ALL' ? 'All' : lvl}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleExportLogs}
                  className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={handleClearLogs}
                  className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear
                </button>
              </div>
            </div>

            {filteredLogs.length === 0 ? (
              <div className="py-6 text-center text-xs text-ink-secondary border-t border-outline-variant/60">
                No redacted build log lines recorded yet.
              </div>
            ) : (
              <div className="border-t border-outline-variant/60 max-h-64 overflow-y-auto divide-y divide-outline-variant/40 font-mono-code text-[11px]">
                {filteredLogs.map((entry) => (
                  <div key={entry.seq} className="py-1.5 flex items-start gap-2.5">
                    <span className="text-ink-secondary tabular-nums shrink-0 w-9">#{entry.seq}</span>
                    <span
                      className={`font-semibold shrink-0 w-4 ${
                        entry.level === 'E' ? 'text-error' : entry.level === 'W' ? 'text-caution' : 'text-info'
                      }`}
                    >
                      {entry.level}
                    </span>
                    <span className="text-ink-secondary shrink-0 max-w-[160px] truncate">
                      {entry.stage}
                    </span>
                    <span className="text-ink-primary break-words flex-1 min-w-0">
                      {entry.message}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Reports & Reproducible Manifest History */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <h3 className="font-display text-sm font-semibold text-ink-primary">
                Verification, Diff &amp; Recovery Reports
              </h3>
              <div className="flex flex-col divide-y divide-outline-variant/60 text-xs">
                <div className="py-2 flex items-start justify-between gap-3">
                  <span className="text-ink-secondary">Independent Verifier</span>
                  <span className={`font-mono-code font-medium text-right ${verificationReport ? (verificationReport.allChecksPassed ? 'text-ready' : 'text-error') : 'text-ink-secondary'}`}>
                    {verificationReport
                      ? `${verificationReport.allChecksPassed ? 'PASS' : 'FAIL'} · ${verificationReport.checks.length} checks`
                      : 'Not run'}
                  </span>
                </div>
                <div className="py-2 flex items-start justify-between gap-3">
                  <span className="text-ink-secondary">Original vs Rebuilt Diff</span>
                  <span className="font-mono-code text-ink-primary text-right">
                    {differentialReport
                      ? `Δ ${formatByteCompact(Math.abs(differentialReport.sizeDeltaSummary.totalByteDelta))} · ${differentialReport.rebuiltRiskFlags.length} risk flag(s)`
                      : 'No baseline diff yet'}
                  </span>
                </div>
                <div className="py-2 flex items-start justify-between gap-3">
                  <span className="text-ink-secondary">Crash Recovery Plan</span>
                  <span className="font-mono-code text-ink-primary text-right">
                    {recoveryPlan
                      ? recoveryPlan.canResumePartially
                        ? `Resume from ${recoveryPlan.resumeFromStage ?? 'complete'} (${recoveryPlan.resumableStages.length} verified)`
                        : `Full rerun (${recoveryPlan.quarantineEntries.length} quarantined)`
                      : 'No interrupted session'}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-primary shrink-0" />
                  <h3 className="font-display text-sm font-semibold text-ink-primary">
                    Build Manifest History
                  </h3>
                </div>
                <input
                  type="search"
                  value={manifestTraceQuery}
                  onChange={(e) => setManifestTraceQuery(e.target.value)}
                  placeholder="Trace SHA-256 or build ID…"
                  aria-label="Trace build manifest by SHA-256 or build ID"
                  className="h-8 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
                />
              </div>

              {filteredManifests.length === 0 ? (
                <div className="py-4 text-center text-xs text-ink-secondary border-t border-outline-variant/60">
                  No immutable build manifests recorded for this project yet.
                </div>
              ) : (
                <div className="divide-y divide-outline-variant/60 border-t border-outline-variant/60 text-xs">
                  {filteredManifests.map((m) => (
                    <div key={m.buildId} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono-code font-medium text-ink-primary truncate">
                          {m.buildId}
                        </div>
                        <div className="font-mono-code text-[11px] text-ink-secondary truncate">
                          hash {m.reproducibilityHashSha256.slice(0, 12)} · {m.mode} · API {m.targetApiLevel}
                        </div>
                      </div>
                      <span className="font-mono-code text-[11px] text-ink-secondary tabular-nums shrink-0">
                        {formatByteCompact(m.outputByteSize)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
