import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
} from 'lucide-react';
import {
  REMOTE_COMPILE_RESOURCES_LABEL,
  cancelSharedRebuildJob,
  downloadVerifiedRebuildApk,
  listSharedRebuildJobs,
  retrySharedRebuildJob,
  type SharedRebuildJobView,
  type SharedRebuildSurface,
} from '../../features/apkBuild/sharedRebuildClient';
import { getFirebaseIdTokenOrNull } from '../../lib/firebase';

export interface SharedRebuildJobsBarProps {
  projectId: string | null;
  surface: SharedRebuildSurface;
  compact?: boolean;
  onNotify?: (message: string) => void;
}

function badgeTone(status: string): string {
  switch (status) {
    case 'READY':
      return 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'RUNNING':
    case 'DISPATCHING':
    case 'WORKER_ACCEPTED':
    case 'VERIFYING':
      return 'border-primary/35 bg-primary/12 text-primary';
    case 'QUEUED':
    case 'RECOVERY_PENDING':
      return 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300';
    case 'FAILED':
    case 'DEAD_LETTER':
    case 'INTERRUPTED':
      return 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300';
    default:
      return 'border-outline-variant bg-surface-container text-ink-secondary';
  }
}

export function SharedRebuildJobsBar({
  projectId,
  surface,
  compact = false,
  onNotify,
}: SharedRebuildJobsBarProps) {
  const [builds, setBuilds] = useState<SharedRebuildJobView[]>([]);
  const [storageBackend, setStorageBackend] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyBuildId, setBusyBuildId] = useState<string | null>(null);

  const clientOpts = useMemo(
    () => ({
      getAuthToken: getFirebaseIdTokenOrNull,
    }),
    [],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listSharedRebuildJobs(projectId ?? undefined, clientOpts);
      if (res.ok) {
        setBuilds(res.builds.slice(0, compact ? 2 : 5));
        setStorageBackend(res.storageBackend);
      } else if (res.status !== 401) {
        setError(res.message);
      } else {
        setBuilds([]);
      }
    } catch {
      setError('Unable to reach /api/rebuild-jobs right now.');
    } finally {
      setLoading(false);
    }
  }, [projectId, compact, clientOpts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCancel = async (buildId: string) => {
    setBusyBuildId(buildId);
    const res = await cancelSharedRebuildJob(buildId, clientOpts);
    setBusyBuildId(null);
    if (!res.ok) {
      setError(res.message);
      onNotify?.(res.message);
      return;
    }
    onNotify?.(`Cancelled rebuild ${buildId}.`);
    void refresh();
  };

  const handleRetry = async (buildId: string) => {
    setBusyBuildId(buildId);
    const res = await retrySharedRebuildJob(buildId, clientOpts);
    setBusyBuildId(null);
    if (!res.ok) {
      setError(res.message);
      onNotify?.(res.message);
      return;
    }
    onNotify?.(`Requeued rebuild ${buildId}.`);
    void refresh();
  };

  const handleDownload = async (job: SharedRebuildJobView) => {
    if (!job.outputArtifact) return;
    setBusyBuildId(job.buildId);
    const res = await downloadVerifiedRebuildApk(job.buildId, job.outputArtifact, clientOpts);
    setBusyBuildId(null);
    if (!res.ok) {
      setError(res.message);
      onNotify?.(res.message);
      return;
    }
    onNotify?.(`Verified APK downloaded: ${res.fileName} (${res.sha256Hex.slice(0, 10)}…).`);
  };

  if (compact && builds.length === 0 && !error) {
    return null;
  }

  return (
    <section
      aria-label="Shared remote rebuild queue"
      data-surface={surface}
      className="rounded-xl border border-outline-variant bg-surface px-3 py-2 flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h4 className="text-xs font-semibold text-ink-primary">Shared Rebuild Queue</h4>
          {storageBackend && (
            <span className="px-1.5 py-0.5 rounded border border-outline-variant bg-surface-low text-[10px] font-mono-code text-ink-secondary">
              store:{storageBackend}
            </span>
          )}
          <span className="px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-[10px] font-mono-code text-rose-700 dark:text-rose-300">
            NO-GO
          </span>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          aria-label="Refresh shared rebuild jobs"
          className="h-7 px-2 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-medium text-ink-primary hover:bg-surface-container inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {!compact && (
        <p className="text-[11px] text-ink-secondary flex items-center gap-1.5">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{REMOTE_COMPILE_RESOURCES_LABEL}.</span>
        </p>
      )}

      {error && (
        <p className="text-[11px] text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      )}

      {builds.length === 0 ? (
        <p className="text-[11px] text-ink-secondary">
          No shared remote rebuild jobs queued yet for this view.
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {builds.map((job) => {
            const busy = busyBuildId === job.buildId;
            const canCancel = job.status !== 'READY' && job.status !== 'CANCELLED';
            const canRetry = job.status === 'FAILED' || job.status === 'DEAD_LETTER' || job.status === 'RECOVERY_PENDING';
            const canDownload = job.status === 'READY' && Boolean(job.outputArtifact);
            return (
              <div
                key={job.buildId}
                className="rounded-lg border border-outline-variant bg-surface-low px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span className={`px-1.5 py-0.5 rounded border font-mono-code text-[10px] ${badgeTone(job.status)}`}>
                    {job.status}
                  </span>
                  <span className="font-mono-code text-ink-primary truncate max-w-[140px]">
                    {job.buildId}
                  </span>
                  <span className="text-ink-secondary">
                    via {job.initiatedBy}
                  </span>
                  {job.outputArtifact && (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-mono-code text-[10px]">
                      <CheckCircle2 className="h-3 w-3" />
                      {job.outputArtifact.sha256Hex.slice(0, 8)}…
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {canDownload && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDownload(job)}
                      className="h-6 px-2 rounded border border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="h-3 w-3" />
                      Download APK
                    </button>
                  )}
                  {canRetry && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRetry(job.buildId)}
                      className="h-6 px-2 rounded border border-outline-variant bg-surface text-ink-primary inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry
                    </button>
                  )}
                  {canCancel && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancel(job.buildId)}
                      className="h-6 px-2 rounded border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Square className="h-3 w-3" />
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
