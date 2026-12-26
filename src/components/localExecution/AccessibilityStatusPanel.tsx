import React from 'react';
import {
  ALLOWED_ACCESSIBILITY_ACTIONS,
  BLOCKED_CONSENT_PACKAGES,
  MAX_HIERARCHY_DEPTH,
  MAX_HIERARCHY_NODES,
} from '../../features/localExecution/accessibilityPolicy';

export function AccessibilityStatusPanel({
  enabled,
  targetPackage,
  bridgeAvailable,
  onRequestEnableInfo,
}: {
  enabled: boolean;
  targetPackage: string | null;
  bridgeAvailable: boolean;
  onRequestEnableInfo: () => void;
}) {
  return (
    <section
      aria-label="Accessibility service status"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Accessibility UI Helper
          </h2>
          <p className="text-xs text-ink-secondary">
            Optional user-enabled service · Zero keylogging · Never clicks OS dialogs
          </p>
        </div>
        <button
          type="button"
          onClick={onRequestEnableInfo}
          className="px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Setup Details
        </button>
      </div>

      <dl className="divide-y divide-outline-variant/60 text-xs">
        <div className="flex items-center justify-between gap-3 py-2">
          <dt className="text-ink-secondary">Service State</dt>
          <dd className={`font-mono-code font-medium ${enabled ? 'text-ready' : 'text-ink-secondary'}`}>
            {bridgeAvailable ? (enabled ? 'Enabled by User' : 'Disabled') : 'Unavailable in Browser'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-2">
          <dt className="text-ink-secondary">Scoped Target</dt>
          <dd className="font-mono-code text-ink-primary truncate max-w-[200px]">
            {targetPackage ?? 'None bound'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-2">
          <dt className="text-ink-secondary">Blocked Consent Packages</dt>
          <dd className="font-mono-code text-ink-primary tabular-nums">
            {BLOCKED_CONSENT_PACKAGES.size} protected
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-2">
          <dt className="text-ink-secondary">Hierarchy Bounds</dt>
          <dd className="font-mono-code text-ink-primary tabular-nums">
            {MAX_HIERARCHY_NODES} nodes / depth {MAX_HIERARCHY_DEPTH}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-2">
          <dt className="text-ink-secondary">Allowlisted Actions</dt>
          <dd className="font-mono-code text-ink-secondary tabular-nums">
            {ALLOWED_ACCESSIBILITY_ACTIONS.length} safe actions
          </dd>
        </div>
      </dl>
    </section>
  );
}
