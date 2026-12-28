import React from 'react';
import type { ShizukuNativeStatus } from '../../features/localExecution/providers/shizukuProvider';
import { mapShizukuUidToIdentity } from '../../features/localExecution/executionContracts';
import {
  deriveShizukuLifecycleState,
  type ShizukuLifecycleSnapshot,
} from '../../features/localExecution/androidReliability';

export function ShizukuStatusPanel({
  status,
  bridgeAvailable,
  lifecycle,
  onRefresh,
}: {
  status: ShizukuNativeStatus | null;
  bridgeAvailable: boolean;
  lifecycle?: ShizukuLifecycleSnapshot | null;
  onRefresh: () => void;
}) {
  const effectiveLifecycle =
    lifecycle ??
    deriveShizukuLifecycleState({
      bridgeAvailable,
      status,
    });
  const identity = mapShizukuUidToIdentity(status?.backendUid);

  const lifecycleTone =
    effectiveLifecycle.state === 'connected'
      ? 'text-ready'
      : effectiveLifecycle.state === 'permission_required' || effectiveLifecycle.state === 'disconnected'
        ? 'text-caution'
        : 'text-ink-secondary';

  const rows: ReadonlyArray<{ label: string; value: string; tone: string }> = [
    {
      label: 'Lifecycle State',
      value: effectiveLifecycle.label,
      tone: lifecycleTone,
    },
    {
      label: 'Bridge Host',
      value: bridgeAvailable ? 'Android Native' : 'Browser Only (Unavailable)',
      tone: bridgeAvailable ? 'text-ready' : 'text-caution',
    },
    {
      label: 'Shizuku App',
      value: bridgeAvailable
        ? effectiveLifecycle.installed
          ? 'Installed (not proof of auth)'
          : 'Not Installed'
        : 'Not Observable',
      tone: bridgeAvailable && effectiveLifecycle.installed ? 'text-ink-primary' : 'text-ink-secondary',
    },
    {
      label: 'Binder Service',
      value: bridgeAvailable
        ? effectiveLifecycle.running
          ? 'Running'
          : 'Not Running'
        : 'Not Observable',
      tone: bridgeAvailable && effectiveLifecycle.running ? 'text-ready' : 'text-ink-secondary',
    },
    {
      label: 'Runtime Authorization',
      value: bridgeAvailable
        ? effectiveLifecycle.authorized
          ? 'Granted'
          : 'Required'
        : 'Not Observable',
      tone: bridgeAvailable && effectiveLifecycle.authorized ? 'text-ready' : 'text-caution',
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

      <p className="text-xs text-ink-secondary leading-relaxed">
        {effectiveLifecycle.safeMessage} {effectiveLifecycle.remediation}
      </p>
    </section>
  );
}
