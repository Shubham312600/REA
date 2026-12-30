import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Eye,
  History,
  Info,
  Layers,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Smartphone,
  Wrench,
} from 'lucide-react';
import { useAppState } from '../state/AppStateContext';
import { editorStorage } from '../core/editorStorage';
import { liveUpdateStorage } from '../core/liveUpdateStorage';
import type {
  ReconstructedPreviewSyncState,
  UpdateOutcome,
  UpdateTargetType,
  UpdateTransactionRecord,
  UpdateTransactionState,
  WorkingCopyRevision,
} from '../core/models';
import {
  buildUpdateRequestFromRevisions,
  executeLiveUpdateTransaction,
  LIVE_UPDATE_COMPATIBILITY_MATRIX,
  planLiveUpdate,
  recoverInterruptedTransactions,
} from '../engines/liveUpdateEngine';
import {
  checkHostRebuildHealth,
  validateHostRebuildEndpoint,
  type HostRebuildHealthStatus,
} from '../engines/hostRebuildClient';
import { BuildStudioPanel } from '../components/apkBuild';
import { WarRoomApiClient } from '../features/ai/multiAgent/warRoomClient';
import { getActiveNativeProvider } from '../core/providers';
import {
  ConfirmDialog,
  EmptyState,
  LoadingIndicator,
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

function outcomeTone(outcome: UpdateOutcome): 'ready' | 'info' | 'caution' | 'error' | 'secondary' {
  switch (outcome) {
    case 'LIVE_UPDATE_SUPPORTED':
      return 'ready';
    case 'RELOAD_REQUIRED':
    case 'PROCESS_RESTART_REQUIRED':
      return 'caution';
    case 'REBUILD_REQUIRED':
    case 'REINSTALL_REQUIRED':
      return 'info';
    case 'PARTIALLY_APPLIED':
      return 'caution';
    case 'FAILED':
      return 'error';
    case 'NO_CHANGES':
      return 'secondary';
    case 'UNSUPPORTED':
    default:
      return 'secondary';
  }
}

function txStateTone(state: UpdateTransactionState): 'ready' | 'info' | 'caution' | 'error' | 'secondary' {
  switch (state) {
    case 'SUCCEEDED':
      return 'ready';
    case 'ROLLED_BACK':
    case 'REBUILD_REQUIRED':
      return 'info';
    case 'PARTIALLY_APPLIED':
    case 'CANCELLED':
      return 'caution';
    case 'FAILED':
    case 'PROCESS_DIED_RECOVERY_REQUIRED':
      return 'error';
    default:
      return 'secondary';
  }
}

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getLatestRevisionsPerArtifact(revisions: WorkingCopyRevision[]): WorkingCopyRevision[] {
  const latestMap = new Map<string, WorkingCopyRevision>();
  for (const r of revisions) {
    const prev = latestMap.get(r.artifactId);
    if (!prev || r.workingRevisionNumber >= prev.workingRevisionNumber) {
      latestMap.set(r.artifactId, r);
    }
  }
  return Array.from(latestMap.values()).sort((a, b) => a.artifactPath.localeCompare(b.artifactPath));
}

export function LiveUpdateScreen({
  projectId,
  initialTarget = 'RECONSTRUCTED_PREVIEW',
}: {
  projectId: string;
  initialTarget?: UpdateTargetType;
}) {
  const { projects, goBack, navigate, showSnackbar, recordActivity } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [loading, setLoading] = useState(true);
  const [targetType, setTargetType] = useState<UpdateTargetType>(initialTarget);
  const [latestRevisions, setLatestRevisions] = useState<WorkingCopyRevision[]>([]);
  const [transactions, setTransactions] = useState<UpdateTransactionRecord[]>([]);
  const [syncState, setSyncState] = useState<ReconstructedPreviewSyncState | undefined>();
  const [recoveredCount, setRecoveredCount] = useState(0);
  const [executing, setExecuting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [part14ModalOpen, setPart14ModalOpen] = useState(false);
  // Ephemeral in-memory host rebuild probe settings (bearer token is NEVER persisted to storage).
  const [hostEndpointUrl, setHostEndpointUrl] = useState('');
  const [hostBearerToken, setHostBearerToken] = useState('');
  const [hostChecking, setHostChecking] = useState(false);
  const [hostHealth, setHostHealth] = useState<HostRebuildHealthStatus | null>(null);
  const [showBuildStudio, setShowBuildStudio] = useState(false);

  const bridgeAvailable = useMemo(() => {
    try {
      return getActiveNativeProvider().kind !== 'BROWSER_ONLY';
    } catch {
      return false;
    }
  }, []);

  const handleProbeHostRebuild = async () => {
    const check = validateHostRebuildEndpoint(hostEndpointUrl);
    if (!check.ok) {
      setHostHealth({
        reachable: false,
        toolchainVersion: null,
        supportedTools: [],
        error: check.message,
      });
      return;
    }
    setHostChecking(true);
    try {
      const status = await checkHostRebuildHealth({
        enabled: true,
        endpointUrl: hostEndpointUrl,
        bearerToken: hostBearerToken || null,
      });
      setHostHealth(status);
    } finally {
      setHostChecking(false);
    }
  };

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const [allRevs, recovered, sync] = await Promise.all([
        editorStorage.getRevisions(projectId),
        recoverInterruptedTransactions(projectId, liveUpdateStorage),
        liveUpdateStorage.getPreviewSyncState(projectId),
      ]);
      const allTxs = await liveUpdateStorage.getTransactions(projectId);
      setLatestRevisions(getLatestRevisionsPerArtifact(allRevs));
      setTransactions(allTxs);
      setSyncState(sync);
      setRecoveredCount(recovered.length);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    loadState();
  }, [loadState]);

  const targetMeta = useMemo(() => {
    if (targetType === 'RECONSTRUCTED_PREVIEW') {
      return {
        label: 'Inspector Reconstructed Preview',
        isDebuggable: false,
      };
    }
    if (targetType === 'DEBUG_SELF_TEST_TARGET') {
      return {
        label: 'Authorized Debuggable Self-Test Target',
        isDebuggable: true,
      };
    }
    return {
      label: project?.fileMetadata.displayName ?? 'Imported Release APK',
      isDebuggable: false,
    };
  }, [targetType, project?.fileMetadata.displayName]);

  const request = useMemo(
    () =>
      buildUpdateRequestFromRevisions(
        projectId,
        targetType,
        targetMeta.label,
        targetMeta.isDebuggable,
        latestRevisions,
      ),
    [projectId, targetType, targetMeta, latestRevisions],
  );

  const { plan, provider } = useMemo(() => planLiveUpdate(request), [request]);

  const executePlan = useCallback(async () => {
    setConfirmOpen(false);
    setExecuting(true);
    try {
      const res = await executeLiveUpdateTransaction(plan, request, provider, liveUpdateStorage);
      const [updatedTxs, updatedSync] = await Promise.all([
        liveUpdateStorage.getTransactions(projectId),
        liveUpdateStorage.getPreviewSyncState(projectId),
      ]);
      setTransactions(updatedTxs);
      setSyncState(updatedSync);

      if (res.state === 'SUCCEEDED' && targetType === 'RECONSTRUCTED_PREVIEW') {
        recordActivity(
          'Reconstructed Preview Refreshed',
          `Synced ${res.appliedArtifactIds.length} working-copy artifact(s) for "${project?.name ?? projectId}".`,
        );
        showSnackbar('Reconstructed Preview refreshed from working copy. Target APK is unchanged.');
      } else if (res.state === 'PARTIALLY_APPLIED') {
        showSnackbar(`Partially applied (${res.appliedArtifactIds.length} synced, ${res.failedArtifactIds.length} skipped/failed).`);
      } else if (res.state === 'REBUILD_REQUIRED') {
        setPart14ModalOpen(true);
      } else {
        showSnackbar(`Update finished with state: ${res.state}.`);
      }
    } finally {
      setExecuting(false);
    }
  }, [plan, request, provider, projectId, targetType, project?.name, recordActivity, showSnackbar]);

  if (!project) {
    return (
      <div className="min-h-full bg-canvas">
        <SubScreenTopBar title="Live Update Engine" onBack={goBack} />
        <div className="p-4">
          <EmptyState
            icon={<RefreshCw className="h-7 w-7" />}
            title="Project not found"
            body="Select an imported APK project before opening the Live Update Engine."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-canvas flex flex-col overflow-x-hidden">
      <SubScreenTopBar
        title="Live Update Engine"
        subtitle={`${project.fileMetadata.displayName} • Capability-first sync & update planner`}
        onBack={goBack}
        actions={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', projectId })}
              className="rea-btn h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5 cursor-pointer"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Code Editor</span>
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'preview', projectId })}
              className="rea-btn h-9 px-2.5 rounded-lg bg-primary-container text-xs font-semibold text-on-primary-container hover:opacity-90 flex items-center gap-1.5 cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Reconstructed Preview</span>
            </button>
          </div>
        }
      />

      <div className="rea-enter w-full max-w-6xl mx-auto px-4 py-4 pb-20 flex flex-col gap-4">
        {/* Truthfulness Banner */}
        <div className="rounded-xl border border-caution/40 bg-caution-container/80 p-3.5 flex items-start gap-2.5">
          <ShieldAlert className="h-4.5 w-4.5 text-caution shrink-0 mt-0.5" />
          <div className="text-xs text-ink-primary leading-relaxed">
            <strong>No Arbitrary APK Hot Patching:</strong> Saving working-copy revisions in the Code Editor never modifies a
            running target app automatically. Arbitrary imported/release APKs always require a full rebuild and
            reinstall via the <strong>Rebuild &amp; Signing Pipeline</strong>. Only the inspector&apos;s static <strong>Reconstructed Preview</strong>{' '}
            can refresh locally in this browser sandbox.
          </div>
        </div>

        {/* Interrupted Transaction Recovery Banner */}
        {recoveredCount > 0 && (
          <div className="rounded-xl border border-error/45 bg-error-container p-3 text-xs text-on-error-container flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              Recovered <strong>{recoveredCount}</strong> interrupted transaction(s) left active across a previous app
              restart or reload. Verify actual target state before retrying; original APK files remain unchanged.
            </div>
          </div>
        )}

        {loading ? (
          <div className="py-12 flex justify-center">
            <LoadingIndicator caption="Evaluating saved revisions and provider capabilities…" />
          </div>
        ) : (
          <>
            {/* Target Strategy Selector */}
            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionHeader title="Select Active Target" icon={<Smartphone className="h-4.5 w-4.5" />} />
                {syncState && (
                  <span className="text-[11px] font-mono-code text-ink-secondary tabular-nums">
                    Preview cache: Rev #{syncState.workingRevision} ({syncState.previewCacheKey.split('::').pop()?.slice(0, 20) ?? 'synced'})
                  </span>
                )}
              </div>
              <div className="rea-stagger grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      id: 'RECONSTRUCTED_PREVIEW' as const,
                      title: 'Reconstructed Preview',
                      badge: 'SUPPORTED',
                      tone: 'ready' as const,
                      desc: 'Refreshes inspector static layout & value preview from saved working copy. Not live target APK runtime.',
                    },
                    {
                      id: 'DEBUG_SELF_TEST_TARGET' as const,
                      title: 'Debug Self-Test Target',
                      badge: 'NO BRIDGE',
                      tone: 'caution' as const,
                      desc: 'Requires a debuggable self-test build paired with an authorized debug host bridge (unavailable in browser).',
                    },
                    {
                      id: 'IMPORTED_RELEASE_APK' as const,
                      title: 'Imported / Release APK',
                      badge: 'REBUILD REQ',
                      tone: 'info' as const,
                      desc: 'Safe default for arbitrary APKs. Hot-patching is prohibited; routes cleanly to the Rebuild & Signing Pipeline.',
                    },
                  ]
                ).map((opt) => {
                  const selected = targetType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTargetType(opt.id)}
                      className={`rea-press text-left rounded-xl border p-3 flex flex-col gap-1.5 transition-colors cursor-pointer ${
                        selected
                          ? 'border-primary bg-primary-container/25 rea-surface-card'
                          : 'border-outline-variant bg-surface hover:bg-surface-container'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-primary">{opt.title}</span>
                        <StatusChip label={opt.badge} tone={opt.tone} />
                      </div>
                      <p className="text-[11px] text-ink-secondary leading-snug">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Update Plan Summary Card */}
            <div key={targetType} className="rea-enter rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-display text-base font-semibold text-ink-primary">Update Decision Plan</h2>
                  <StatusChip label={plan.outcome} tone={outcomeTone(plan.outcome)} />
                  {!plan.affectsRunningTargetApk && (
                    <StatusChip label="Does Not Touch Target APK" tone="secondary" icon={<Lock className="h-3 w-3" />} />
                  )}
                </div>
                <span className="text-[11px] font-mono-code text-ink-secondary">
                  Provider: {plan.providerName}
                </span>
              </div>

              {latestRevisions.length === 0 ? (
                <EmptyState
                  icon={<Code2 className="h-6 w-6" />}
                  title="No saved working-copy revisions yet"
                  body="Edit and save an XML, text resource, or Smali file in the Code Editor, then return here to evaluate its update strategy."
                  action={
                    <button
                      type="button"
                      onClick={() => navigate({ name: 'editor', projectId })}
                      className="rea-btn rea-btn-primary h-10 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer"
                    >
                      Open Code Editor
                    </button>
                  }
                />
              ) : (
                <>
                  <div className="rea-stagger grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                    <div className="rounded-xl border border-outline-variant bg-surface p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-ink-secondary">Expected Interruption</div>
                      <div className="mt-1 font-medium text-ink-primary">{plan.expectedInterruption}</div>
                    </div>
                    <div className="rounded-xl border border-outline-variant bg-surface p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-ink-secondary">Rollback Support</div>
                      <div className="mt-1 flex items-center gap-1.5 font-medium text-ink-primary">
                        <RotateCcw className="h-3.5 w-3.5 text-info" />
                        {plan.rollbackSupport}
                      </div>
                      {plan.rollbackWarning && (
                        <div className="mt-1 text-[10px] text-caution">{plan.rollbackWarning}</div>
                      )}
                    </div>
                    <div className="rounded-xl border border-outline-variant bg-surface p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-ink-secondary">Validation &amp; Impact</div>
                      <div className="mt-1 flex items-center gap-1.5 font-medium text-ink-primary">
                        {plan.validationPassed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-ready" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-error" />
                        )}
                        {plan.validationPassed ? 'All revisions valid' : 'Validation errors detected'}
                      </div>
                      <div className="mt-0.5 text-[10px] text-ink-secondary font-mono-code tabular-nums">
                        {plan.affectedResourceIds.length} resource ref(s) • {plan.affectedSymbolIds.length} symbol ref(s)
                      </div>
                    </div>
                  </div>

                  {/* Changed Artifacts Table */}
                  <div className="shrink-0 overflow-x-auto rounded-lg border border-outline-variant">
                    <table className="w-full min-w-[540px] text-left text-xs border-collapse">
                      <thead className="bg-surface-container text-[10px] uppercase tracking-wider text-ink-secondary">
                        <tr>
                          <th className="px-3 py-2">Artifact</th>
                          <th className="px-3 py-2">Rev</th>
                          <th className="px-3 py-2">Pre Hash → Post Hash</th>
                          <th className="px-3 py-2">Decision</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/60 font-mono-code text-[11px]">
                        {plan.changedArtifacts.map((ch) => (
                          <tr key={ch.artifactId} className="bg-surface">
                            <td className="px-3 py-2 text-ink-primary">{ch.artifactPath}</td>
                            <td className="px-3 py-2 text-ink-secondary">r{ch.revisionNumber}</td>
                            <td className="px-3 py-2 text-ink-secondary">
                              {ch.preUpdateSha256.slice(0, 8)} → <span className="text-ink-primary">{ch.postUpdateSha256.slice(0, 8)}</span>
                            </td>
                            <td className="px-3 py-2">
                              <StatusChip label={ch.outcome} tone={outcomeTone(ch.outcome)} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Warnings & Diagnostics */}
                  {(plan.warnings.length > 0 || plan.diagnostics.length > 0) && (
                    <div className="space-y-1.5">
                      {plan.diagnostics.map((d) => (
                        <div
                          key={d.id}
                          className={`rounded-lg border px-3 py-2 text-xs ${
                            d.severity === 'ERROR'
                              ? 'border-error/40 bg-error-container/50 text-on-error-container'
                              : d.severity === 'WARN'
                                ? 'border-caution/40 bg-caution-container/60 text-caution'
                                : 'border-outline-variant bg-surface text-ink-secondary'
                          }`}
                        >
                          <strong className="font-mono-code text-[10px] mr-1.5">[{d.code}]</strong>
                          {d.message} <span className="opacity-85">— {d.detail}</span>
                        </div>
                      ))}
                      {plan.warnings.map((w, i) => (
                        <div key={i} className="flex items-start gap-2 text-[11px] text-ink-secondary">
                          <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-info" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Action Buttons (truthful wording only!) */}
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {plan.requiresPart14BuildPipeline && (
                      <button
                        type="button"
                        onClick={() => setShowBuildStudio(true)}
                        className="rea-btn h-10 px-4 rounded-xl border border-info/50 bg-info-container text-info text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
                      >
                        <Wrench className="h-4 w-4" /> Prepare rebuild
                      </button>
                    )}
                    {plan.canExecuteNow && (
                      <button
                        type="button"
                        disabled={executing}
                        onClick={() => (plan.requiresConfirmation ? setConfirmOpen(true) : executePlan())}
                        className="rea-btn rea-btn-primary h-10 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center gap-1.5 hover:opacity-95 disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`h-4 w-4 ${executing ? 'animate-spin' : ''}`} />
                        {executing ? 'Applying…' : plan.actionLabel}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Embedded Build Studio */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <SectionHeader title="Build Studio" icon={<Wrench className="h-4.5 w-4.5" />} />
                <button
                  type="button"
                  onClick={() => setShowBuildStudio((v) => !v)}
                  className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {showBuildStudio ? 'Hide Build Studio' : 'Open Build Studio'}
                </button>
              </div>
              {showBuildStudio && (
                <BuildStudioPanel
                  project={{
                    projectId: project.id,
                    projectName: project.name,
                    packageName: project.packageNameHint ?? null,
                    sourceApkSha256: project.fileMetadata.sha256Hex ?? null,
                    apkBytes: project.fileMetadata.byteSize,
                    dexCount: project.dexCount,
                    editCount: latestRevisions.length,
                    isSplitSet: project.splitCount > 0,
                    targetSdkVersion: project.targetSdkVersion,
                    revisionIds: latestRevisions.map((r) => `${r.artifactId}@r${r.workingRevisionNumber}`),
                  }}
                  bridgeAvailable={bridgeAvailable}
                  platform={bridgeAvailable ? 'android' : 'web'}
                  onSendWarRoomEvent={async (jobRecord, rawFailureLog) => {
                    const client = new WarRoomApiClient();
                    const res = await client.ingestBuildEvent({
                      projectId: project.id,
                      job: jobRecord as unknown as Record<string, unknown>,
                      rawFailureLog,
                    });
                    return res.result.summary;
                  }}
                  onNotify={showSnackbar}
                />
              )}
            </div>

            {/* Isolated Host Rebuild Service Probe (in-memory only; fail-closed) */}
            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <SectionHeader title="Isolated Host Rebuild Service" icon={<Wrench className="h-4.5 w-4.5" />} />
              <p className="text-xs text-ink-secondary">
                Connect an optional self-hosted Linux/Docker worker running <span className="font-mono-code">server/rebuild/hostServer.ts</span> for full APK rebuild, alignment, and signing. Requires HTTPS (or HTTP loopback only). Tokens stay in memory and are never saved.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_220px_auto] gap-2">
                <input
                  type="url"
                  value={hostEndpointUrl}
                  onChange={(e) => setHostEndpointUrl(e.target.value)}
                  placeholder="https://rebuild.example.com or http://127.0.0.1:4100"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs font-mono-code text-ink-primary focus:outline-none focus:border-primary"
                />
                <input
                  type="password"
                  value={hostBearerToken}
                  onChange={(e) => setHostBearerToken(e.target.value)}
                  placeholder="Bearer token (memory only)"
                  autoComplete="off"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs font-mono-code text-ink-primary focus:outline-none focus:border-primary"
                />
                <button
                  type="button"
                  disabled={hostChecking || !hostEndpointUrl.trim()}
                  onClick={handleProbeHostRebuild}
                  className="rea-btn rea-btn-primary h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${hostChecking ? 'animate-spin' : ''}`} />
                  {hostChecking ? 'Checking…' : 'Check Health'}
                </button>
              </div>
              {hostHealth && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    hostHealth.reachable
                      ? 'border-ready/40 bg-ready-container/40 text-ready'
                      : 'border-caution/40 bg-caution-container/50 text-caution'
                  }`}
                >
                  {hostHealth.reachable ? (
                    <span>
                      Reachable • Toolchain: <strong className="font-mono-code">{hostHealth.toolchainVersion ?? 'unconfigured'}</strong>
                      {hostHealth.supportedTools.length > 0
                        ? ` • Tools: ${hostHealth.supportedTools.join(', ')}`
                        : ' • No Android SDK build tools detected on host.'}
                    </span>
                  ) : (
                    <span>{hostHealth.error ?? 'Host rebuild service is unreachable.'}</span>
                  )}
                </div>
              )}
            </div>

            {/* Compatibility Matrix */}
            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <SectionHeader title="Provider Compatibility Matrix" icon={<Layers className="h-4.5 w-4.5" />} />
              <div className="shrink-0 overflow-x-auto rounded-lg border border-outline-variant">
                <table className="w-full min-w-[680px] text-left text-xs border-collapse">
                  <thead className="bg-surface-container text-[10px] uppercase tracking-wider text-ink-secondary">
                    <tr>
                      <th className="px-3 py-2">Provider</th>
                      <th className="px-3 py-2">Target</th>
                      <th className="px-3 py-2">Supported Changes</th>
                      <th className="px-3 py-2">Update Mode</th>
                      <th className="px-3 py-2">Rollback</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/60">
                    {LIVE_UPDATE_COMPATIBILITY_MATRIX.map((row) => (
                      <tr key={row.provider} className="bg-surface align-top">
                        <td className="px-3 py-2 font-semibold text-ink-primary">{row.provider}</td>
                        <td className="px-3 py-2 text-ink-secondary">{row.target}</td>
                        <td className="px-3 py-2 text-ink-secondary">{row.changeTypes}</td>
                        <td className="px-3 py-2 font-mono-code text-[11px] text-info">{row.updateMode}</td>
                        <td className="px-3 py-2 text-ink-secondary">{row.rollback}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Transaction History */}
            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <SectionHeader title={`Update Transaction Log (${transactions.length})`} icon={<History className="h-4.5 w-4.5" />} />
              {transactions.length === 0 ? (
                <div className="text-xs text-ink-secondary py-2">
                  No update transactions recorded yet for this project.
                </div>
              ) : (
                <div className="space-y-2">
                  {transactions.slice(0, 12).map((tx) => (
                    <div key={tx.transactionId} className="rounded-lg border border-outline-variant bg-surface p-3 flex flex-col gap-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <StatusChip label={tx.state} tone={txStateTone(tx.state)} />
                          <span className="text-xs font-semibold text-ink-primary">{tx.plan.providerName}</span>
                          <span className="text-[11px] text-ink-secondary">{formatTime(tx.startedAtEpochMs)}</span>
                        </div>
                        <span className="font-mono-code text-[10px] text-ink-secondary">
                          {tx.appliedArtifactIds.length} applied • {tx.failedArtifactIds.length} skipped/failed
                        </span>
                      </div>
                      {tx.verification && (
                        <div className={`text-[11px] ${tx.verification.mismatchDetected ? 'text-error' : 'text-ink-secondary'}`}>
                          Verification: {tx.verification.summary}
                        </div>
                      )}
                      {tx.rollbackDetail && (
                        <div className="text-[11px] text-info">Rollback: {tx.rollbackDetail}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Confirmation Dialog for Running Target Updates */}
      <ConfirmDialog
        open={confirmOpen}
        title="Apply supported debug update?"
        body={`Target: ${plan.targetLabel}\nInterruption: ${plan.expectedInterruption}\nRollback: ${plan.rollbackSupport}${plan.rollbackWarning ? `\nWarning: ${plan.rollbackWarning}` : ''}`}
        confirmLabel={plan.actionLabel}
        isDestructive={false}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={executePlan}
      />

      {/* Rebuild & Signing Pipeline Boundary Modal */}
      <ConfirmDialog
        open={part14ModalOpen}
        title="Rebuild & Signing Pipeline Required"
        body="Full APK re-encoding (AXML/resources), Smali-to-DEX reassembly, APK signing, and user-confirmed reinstall require the Build & Signing Pipeline.\n\nYour original APK and extracted originals remain completely untouched. Your saved revisions remain safely preserved in the isolated working copy."
        confirmLabel="Understood"
        isDestructive={false}
        onCancel={() => setPart14ModalOpen(false)}
        onConfirm={() => setPart14ModalOpen(false)}
      />
    </div>
  );
}
