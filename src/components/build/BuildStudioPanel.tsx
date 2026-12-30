import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  Hammer,
  History,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  TOOLCHAIN_TOOL_IDS,
  type BuildJobMode,
  type BuildJobRecord,
  type BuildLifecycleStatus,
  type BuildTargetFormat,
  type ToolchainToolId,
} from '../../features/build/buildContracts';
import {
  SIGNING_NON_RECOVERABLE_NOTICE,
  applyBuildStudioAction,
  buildStudioStageRows,
  createDefaultSigningProfiles,
  createInitialBuildStudioJob,
  evaluateBuildStudioAssessment,
  formatBuildManifestExport,
  formatByteCompact,
  type BuildStudioLogEntry,
  type BuildStudioProjectContext,
} from '../../features/build/buildStudioController';
import type { DifferentialBuildComparisonReport } from '../../engines/apkCompareEngine';
import { SegmentedControl } from '../../ui/primitives';

export interface BuildStudioPanelProps {
  project: BuildStudioProjectContext | null;
  bridgeAvailable?: boolean;
  platform?: 'web' | 'android' | 'linux_host';
  sdkInt?: number | null;
  release?: string | null;
  supportedAbis?: string[];
  availableStorageBytes?: number | null;
  estimatedRamMb?: number | null;
  diffReport?: DifferentialBuildComparisonReport | null;
  onNotify?: (message: string) => void;
}

type StudioTab = 'overview' | 'capabilities' | 'stages' | 'artifacts' | 'logs';

function statusClass(status: BuildLifecycleStatus | 'VERIFIED_READY' | 'AVAILABLE_UNVERIFIED' | 'BLOCKED_DEPENDENCY' | 'UNSUPPORTED_PLATFORM'): string {
  switch (status) {
    case 'succeeded':
    case 'VERIFIED_READY':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'running':
    case 'preparing':
    case 'recovering':
    case 'AVAILABLE_UNVERIFIED':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'failed':
    case 'BLOCKED_DEPENDENCY':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300';
    default:
      return 'border-outline-variant bg-surface-container text-ink-secondary';
  }
}

export function BuildStudioPanel({
  project,
  bridgeAvailable = false,
  platform = 'web',
  sdkInt = null,
  release = null,
  supportedAbis = [],
  availableStorageBytes = null,
  estimatedRamMb = null,
  diffReport = null,
  onNotify,
}: BuildStudioPanelProps) {
  const effectivePlatform = bridgeAvailable && platform === 'web' ? 'android' : platform;
  const [tab, setTab] = useState<StudioTab>('overview');
  const [mode, setMode] = useState<BuildJobMode>('incremental');
  const [targetFormat, setTargetFormat] = useState<BuildTargetFormat>(
    project?.isSplitSet ? 'split_set' : 'single_apk',
  );
  const profiles = useMemo(
    () => createDefaultSigningProfiles(effectivePlatform === 'android'),
    [effectivePlatform],
  );
  const [selectedProfileId, setSelectedProfileId] = useState<string>(profiles[0].profileId);
  const selectedProfile =
    profiles.find((p) => p.profileId === selectedProfileId) ?? profiles[0];

  const [job, setJob] = useState<BuildJobRecord>(() =>
    createInitialBuildStudioJob({
      jobId: `bld_${project?.projectId ?? 'local'}_01`,
      project,
      mode,
      targetFormat,
      signingProfile: selectedProfile,
    }),
  );
  const [logs, setLogs] = useState<BuildStudioLogEntry[]>([]);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const assessment = useMemo(
    () =>
      evaluateBuildStudioAssessment({
        platform: effectivePlatform,
        sdkInt,
        release,
        supportedAbis,
        availableStorageBytes,
        estimatedRamMb,
        mode,
        project,
        jobId: job.jobId,
      }),
    [effectivePlatform, sdkInt, release, supportedAbis, availableStorageBytes, estimatedRamMb, mode, project, job.jobId],
  );

  const stageRows = useMemo(() => buildStudioStageRows(job.stages), [job.stages]);
  const telemetryUnavailable = availableStorageBytes === null || estimatedRamMb === null;

  const handleAction = (action: 'run' | 'cancel' | 'retry') => {
    const result = applyBuildStudioAction({
      action,
      job: {
        ...job,
        mode,
        targetFormat,
        signingProfile: selectedProfile,
      },
      assessment,
      hasProject: Boolean(project),
      nextSeq: logs.length + 1,
    });
    setJob(result.job);
    setLogs((prev) => [...prev, ...result.logs]);
    setExportStatus(null);
  };

  const handleExportManifest = () => {
    const exported = formatBuildManifestExport({
      manifest: null,
      job,
      registry: assessment.registry,
    });
    if (!exported.ok) {
      setExportStatus(exported.error);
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
    const msg = `Exported ${job.jobId}-manifest.json (secret-free).`;
    setExportStatus(msg);
    onNotify?.(msg);
  };

  return (
    <section
      aria-label="Build Studio"
      className="flex flex-col gap-4 rounded-xl border border-outline-variant bg-surface p-4 text-ink-primary"
    >
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-outline-variant bg-surface-container text-ink-primary">
            <Hammer className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-ink-primary">Build Studio</h2>
            <p className="truncate text-xs text-ink-secondary">
              {project
                ? `${project.projectName} · ${project.packageName ?? 'package pending'}`
                : 'No APK project linked — capabilities reflect live host probe.'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-md border px-2 py-1 font-mono-code text-[11px] font-medium ${statusClass(
              assessment.feasibility.outcome === 'READY_LOCAL'
                ? 'VERIFIED_READY'
                : assessment.feasibility.outcome === 'REQUIRES_HOST_WORKER'
                  ? 'AVAILABLE_UNVERIFIED'
                  : 'BLOCKED_DEPENDENCY',
            )}`}
          >
            Feasibility: {assessment.feasibility.outcome}
          </span>
          <span className="rounded-md border border-outline-variant bg-surface-container px-2 py-1 font-mono-code text-[11px] text-ink-secondary">
            Scheduler: {telemetryUnavailable ? 'TELEMETRY UNAVAILABLE' : assessment.schedule.decision}
          </span>
        </div>
      </header>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="Build Studio views"
          className="flex items-center gap-1 overflow-x-auto rounded-lg border border-outline-variant bg-surface-container p-1"
        >
          {(
            [
              { value: 'overview', label: 'Overview' },
              { value: 'capabilities', label: 'Capabilities' },
              { value: 'stages', label: `Stages (${stageRows.length})` },
              { value: 'artifacts', label: 'Artifacts & Signing' },
              { value: 'logs', label: `Logs (${logs.length})` },
            ] as const
          ).map((item) => {
            const active = tab === item.value;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.value)}
                className={`shrink-0 cursor-pointer whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-surface text-ink-primary shadow-sm'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleAction('run')}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-outline-variant bg-ink-primary px-3 text-xs font-medium text-surface hover:opacity-90"
          >
            <Hammer className="h-3.5 w-3.5" />
            Run Preflight Build
          </button>
          <button
            type="button"
            onClick={() => handleAction('cancel')}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-outline-variant bg-surface px-3 text-xs font-medium text-ink-primary hover:bg-surface-container"
          >
            <XCircle className="h-3.5 w-3.5" />
            Cancel
          </button>
          <button
            type="button"
            onClick={() => handleAction('retry')}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-outline-variant bg-surface px-3 text-xs font-medium text-ink-primary hover:bg-surface-container"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-outline-variant bg-surface-container p-3">
            <div className="text-[11px] font-medium uppercase tracking-wide text-ink-secondary">
              Verified Tools
            </div>
            <div className="mt-1 font-mono-code text-lg font-semibold tabular-nums text-ink-primary">
              {assessment.verifiedRequiredToolCount}/{assessment.totalRequiredToolCount}
            </div>
            <p className="mt-1 text-xs text-ink-secondary">{assessment.registry.summary}</p>
          </div>
          <div className="rounded-lg border border-outline-variant bg-surface-container p-3">
            <div className="text-[11px] font-medium uppercase tracking-wide text-ink-secondary">
              Recommended Storage
            </div>
            <div className="mt-1 font-mono-code text-lg font-semibold tabular-nums text-ink-primary">
              {project ? formatByteCompact(assessment.requirements.recommendedStorageBytes) : '—'}
            </div>
            <p className="mt-1 text-xs text-ink-secondary">
              {telemetryUnavailable
                ? 'Host RAM/storage telemetry unavailable on this runtime.'
                : `Estimated RAM: ${assessment.requirements.estimatedRamMb} MB`}
            </p>
          </div>
          <div className="rounded-lg border border-outline-variant bg-surface-container p-3">
            <div className="text-[11px] font-medium uppercase tracking-wide text-ink-secondary">
              Safety Policy
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              Non-destructive
            </div>
            <p className="mt-1 text-xs text-ink-secondary">Auto-delete user files: disabled</p>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-outline-variant bg-surface p-3 md:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-primary">Build Configuration</span>
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  ariaLabel="Build mode"
                  value={mode}
                  onChange={(v) => setMode(v as BuildJobMode)}
                  options={[
                    { value: 'incremental', label: 'Incremental' },
                    { value: 'clean', label: 'Clean' },
                  ]}
                />
                <SegmentedControl
                  ariaLabel="Build target format"
                  value={targetFormat}
                  onChange={(v) => setTargetFormat(v as BuildTargetFormat)}
                  options={[
                    { value: 'single_apk', label: 'Single APK' },
                    { value: 'split_set', label: 'Split Set' },
                  ]}
                />
              </div>
            </div>
            <p className="text-xs text-ink-secondary">{SIGNING_NON_RECOVERABLE_NOTICE}</p>
            {diffReport && (
              <div className="rounded-md border border-outline-variant bg-surface-container p-2 text-xs text-ink-secondary">
                Diff delta: <span className="font-mono-code tabular-nums">{diffReport.sizeDeltaSummary.totalByteDelta} B</span>
                {diffReport.rebuiltRiskFlags.length > 0 && (
                  <span> · Risk flags: {diffReport.rebuiltRiskFlags.join(', ')}</span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'capabilities' && (
        <div className="overflow-x-auto rounded-lg border border-outline-variant">
          <table className="w-full min-w-[540px] border-collapse text-left text-xs">
            <thead className="bg-surface-container text-ink-secondary">
              <tr>
                <th className="px-3 py-2 font-medium">Tool</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Target</th>
                <th className="px-3 py-2 font-medium">Evidence</th>
                <th className="px-3 py-2 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {TOOLCHAIN_TOOL_IDS.map((toolId: ToolchainToolId) => {
                const entry = assessment.registry.tools[toolId];
                return (
                  <tr key={toolId}>
                    <td className="px-3 py-2 font-mono-code text-ink-primary">{toolId}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-block rounded border px-1.5 py-0.5 font-mono-code text-[10px] ${statusClass(entry.status)}`}>
                        {entry.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono-code text-ink-secondary">
                      {entry.executionTarget ?? '—'}
                    </td>
                    <td className="px-3 py-2 font-mono-code text-ink-secondary">{entry.evidenceType}</td>
                    <td className="px-3 py-2 text-ink-secondary">{entry.reason}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'stages' && (
        <ol className="flex flex-col gap-2">
          {stageRows.map((row) => (
            <li
              key={row.clientStage}
              className="flex flex-col gap-1.5 rounded-lg border border-outline-variant bg-surface-container/60 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-code text-xs text-ink-secondary tabular-nums">
                    {String(row.order).padStart(2, '0')}
                  </span>
                  <span className="text-sm font-medium text-ink-primary">{row.label}</span>
                  <span className="font-mono-code text-[11px] text-ink-secondary">{row.clientStage}</span>
                  {!row.resumable && (
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      Non-resumable
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-ink-secondary">
                  {row.errorMessage ?? row.mandatoryVerification}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {row.status === 'succeeded' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : row.status === 'failed' ? (
                  <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                ) : null}
                <span className={`rounded border px-2 py-0.5 font-mono-code text-[10px] uppercase ${statusClass(row.status)}`}>
                  {row.status}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}

      {tab === 'artifacts' && (
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-outline-variant bg-surface-container p-3">
            <div className="flex items-center gap-2 text-xs font-medium text-ink-primary">
              <KeyRound className="h-4 w-4" />
              Signing Profile References (Secret-Free)
            </div>
            <p className="mt-1 text-xs text-ink-secondary">{SIGNING_NON_RECOVERABLE_NOTICE}</p>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {profiles.map((profile) => {
                const selected = profile.profileId === selectedProfile.profileId;
                return (
                  <button
                    key={profile.profileId}
                    type="button"
                    onClick={() => setSelectedProfileId(profile.profileId)}
                    className={`cursor-pointer rounded-lg border p-3 text-left transition ${
                      selected
                        ? 'border-ink-primary bg-surface'
                        : 'border-outline-variant bg-surface/60 hover:bg-surface'
                    }`}
                  >
                    <div className="text-xs font-medium text-ink-primary">{profile.label}</div>
                    <div className="mt-1 font-mono-code text-[11px] text-ink-secondary">
                      Kind: {profile.kind} · Custody: {profile.keyCustody}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-outline-variant bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-ink-primary">
                <FileCode2 className="h-4 w-4" />
                Build Artifacts ({job.artifacts.length})
              </div>
              <button
                type="button"
                onClick={handleExportManifest}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container px-3 text-xs font-medium text-ink-primary hover:bg-surface"
              >
                <Download className="h-3.5 w-3.5" />
                Export Manifest JSON
              </button>
            </div>
            {exportStatus && <p className="text-xs text-ink-secondary">{exportStatus}</p>}
            {job.artifacts.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                No verified build artifacts produced yet. Artifacts appear only after passing every independent verification gate.
              </p>
            ) : (
              <ul className="divide-y divide-outline-variant">
                {job.artifacts.map((art) => (
                  <li key={art.artifactId} className="flex items-center justify-between py-1.5 text-xs">
                    <span className="font-mono-code text-ink-primary">{art.relativePath}</span>
                    <span className="font-mono-code text-ink-secondary tabular-nums">
                      {formatByteCompact(art.byteSize)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'logs' && (
        <div className="flex flex-col gap-2 rounded-lg border border-outline-variant bg-surface-container p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-medium text-ink-primary">
              <Terminal className="h-4 w-4" />
              Redacted Build Log ({logs.length})
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-ink-secondary">
              <History className="h-3.5 w-3.5" />
              Job: <span className="font-mono-code">{job.jobId}</span>
            </div>
          </div>
          {logs.length === 0 ? (
            <p className="text-xs text-ink-secondary">
              No build events logged yet. Run a preflight check to inspect host capability status.
            </p>
          ) : (
            <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto font-mono-code text-[11px]">
              {logs.map((entry) => (
                <li
                  key={entry.seq}
                  className="rounded border border-outline-variant bg-surface px-2 py-1 text-ink-primary"
                >
                  <span className="text-ink-secondary">[{entry.level}]</span>{' '}
                  {entry.stage && <span className="text-ink-secondary">{entry.stage}: </span>}
                  {entry.message}
                  {entry.redactionCount > 0 && (
                    <span className="ml-2 text-amber-600 dark:text-amber-400">
                      ({entry.redactionCount} redacted)
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
