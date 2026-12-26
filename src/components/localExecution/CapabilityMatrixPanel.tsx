import React, { useMemo, useState } from 'react';
import type { CapabilityDescriptor } from '../../features/localExecution/executionContracts';

type StateFilter = 'ALL' | 'AVAILABLE' | 'ACTION' | 'UNAVAILABLE';

const STATE_TONE: Record<string, string> = {
  AVAILABLE: 'text-ready',
  AVAILABLE_WITH_LIMITS: 'text-info',
  REQUIRES_USER_ACTION: 'text-caution',
  AUTHORIZATION_REQUIRED: 'text-caution',
  NOT_INSTALLED: 'text-caution',
  SERVICE_NOT_RUNNING: 'text-caution',
  PERMISSION_REVOKED: 'text-error',
  ERROR: 'text-error',
};

function matchesFilter(desc: CapabilityDescriptor, filter: StateFilter): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'AVAILABLE') {
    return desc.state === 'AVAILABLE' || desc.state === 'AVAILABLE_WITH_LIMITS';
  }
  if (filter === 'ACTION') {
    return desc.requiresUserAction || desc.state === 'REQUIRES_USER_ACTION' || desc.state === 'AUTHORIZATION_REQUIRED';
  }
  return (
    desc.state === 'UNSUPPORTED_ON_DEVICE' ||
    desc.state === 'NOT_INSTALLED' ||
    desc.state === 'SERVICE_NOT_RUNNING' ||
    desc.state === 'PERMISSION_REVOKED' ||
    desc.state === 'TEMPORARILY_UNAVAILABLE' ||
    desc.state === 'ERROR'
  );
}

export function CapabilityMatrixPanel({
  capabilities,
}: {
  capabilities: ReadonlyArray<CapabilityDescriptor>;
}) {
  const [filter, setFilter] = useState<StateFilter>('ALL');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return capabilities.filter((item) => {
      if (!matchesFilter(item, filter)) return false;
      if (!q) return true;
      return (
        item.id.toLowerCase().includes(q) ||
        item.provider.toLowerCase().includes(q) ||
        item.reasonCode.toLowerCase().includes(q) ||
        item.safeMessage.toLowerCase().includes(q)
      );
    });
  }, [capabilities, filter, query]);

  return (
    <section
      aria-label="Capability matrix"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Capability Matrix
          </h2>
          <p className="text-xs text-ink-secondary tabular-nums">
            {filtered.length} of {capabilities.length} capabilities shown · Provenance tracked per entry
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter capabilities…"
            aria-label="Filter capabilities"
            className="h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
          />
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant">
            {(
              [
                ['ALL', 'All'],
                ['AVAILABLE', 'Ready'],
                ['ACTION', 'Action'],
                ['UNAVAILABLE', 'Blocked'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  filter === key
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

      {filtered.length === 0 ? (
        <div className="py-8 text-center text-xs text-ink-secondary border-t border-outline-variant/60">
          No capabilities match the current filter.
        </div>
      ) : (
        <div className="overflow-x-auto border-t border-outline-variant/60">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-outline-variant/70 text-ink-secondary">
                <th className="py-2.5 pr-3 font-medium whitespace-nowrap">Capability</th>
                <th className="py-2.5 pr-3 font-medium whitespace-nowrap">State</th>
                <th className="py-2.5 pr-3 font-medium whitespace-nowrap">Provider</th>
                <th className="py-2.5 pr-3 font-medium whitespace-nowrap">Mode</th>
                <th className="py-2.5 font-medium whitespace-nowrap">Evidence</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/50">
              {filtered.map((cap) => (
                <tr key={cap.id} className="hover:bg-surface-container/60 transition-colors">
                  <td className="py-2.5 pr-3 align-top">
                    <div className="font-mono-code text-ink-primary font-medium">{cap.id}</div>
                    <div className="text-[11px] text-ink-secondary mt-0.5 max-w-md">{cap.safeMessage}</div>
                  </td>
                  <td className={`py-2.5 pr-3 align-top font-mono-code whitespace-nowrap ${STATE_TONE[cap.state] ?? 'text-ink-secondary'}`}>
                    {cap.state.replace(/_/g, ' ')}
                  </td>
                  <td className="py-2.5 pr-3 align-top font-mono-code text-ink-secondary whitespace-nowrap">
                    {cap.provider}
                  </td>
                  <td className="py-2.5 pr-3 align-top font-mono-code text-ink-secondary whitespace-nowrap">
                    {cap.requiredMode}
                  </td>
                  <td className="py-2.5 align-top font-mono-code text-ink-secondary whitespace-nowrap">
                    {cap.evidenceType}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
