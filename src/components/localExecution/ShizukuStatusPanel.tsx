import React from 'react';
import type { ShizukuNativeStatus } from '../../features/localExecution/providers/shizukuProvider';
import { mapShizukuUidToIdentity } from '../../features/localExecution/executionContracts';

export function ShizukuStatusPanel({
  status,
  bridgeAvailable,
  onRefresh,
}: {
  status: ShizukuNativeStatus | null;
  bridgeAvailable: boolean;
  onRefresh: () => void;
}) {
  const installed = status?.installed ?? false;
  const binderAlive = status?.binderAlive ?? false;
  const authorized = status?.authorized ?? false;
  const identity = mapShizukuUidToIdentity(status?.backendUid);

  const rows: ReadonlyArray<{ label: string; value: string; tone: string }> = [
    {
      label: 'Bridge Host',
      value: bridgeAvailable ? 'Android Native' : 'Browser Only (Unavailable)',
      tone: bridgeAvailable ? 'text-ready' : 'text-caution',
    },
    {
      label: 'Shizuku App',
      value: bridgeAvailable ? (installed ? 'Installed' : 'Not Installed') : 'Not Observable',
      tone: bridgeAvailable && installed ? 'text-ready' : 'text-ink-secondary',
    },
    {
      label: 'Binder Service',
      value: bridgeAvailable ? (binderAlive ? 'Running' : 'Not Running') : 'Not Observable',
      tone: bridgeAvailable && binderAlive ? 'text-ready' : 'text-ink-secondary',
    },
    {
      label: 'Authorization',
      value: bridgeAvailable ? (authorized ? 'Granted' : 'Required') : 'Not Observable',
      tone: bridgeAvailable && authorized ? 'text-ready' : 'text-ink-secondary',
    },
    {
      label: 'Backend Identity',
      value:
        status?.backendUid != null
          ? `${identity} (UID ${status.backendUid})`
          : 'Unknown',
      tone: identity === 'UNKNOWN' ? 'text-ink-secondary' : 'text-ink-primary',
    },
  ];

  return (
    <section
      aria-label="Shizuku status"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Shizuku Connection
          </h2>
          <p className="text-xs text-ink-secondary">
            Zero arbitrary shell · Allowlisted Binder calls only
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Recheck
        </button>
      </div>

      <dl className="divide-y divide-outline-variant/60 text-xs">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 py-2">
            <dt className="text-ink-secondary">{row.label}</dt>
            <dd className={`font-mono-code font-medium text-right ${row.tone}`}>{row.value}</dd>
          </div>
        ))}
      </dl>

      {!bridgeAvailable && (
        <p className="text-xs text-ink-secondary">
          Running in a browser sandbox. Live Shizuku Binder status and authorization require the installed REA Android APK.
        </p>
      )}
    </section>
  );
}
