import React from 'react';
import type { ExecutionMode } from '../../features/localExecution/executionContracts';

const MODE_OPTIONS: ReadonlyArray<{
  mode: ExecutionMode;
  label: string;
  description: string;
}> = [
  {
    mode: 'STANDARD',
    label: 'Standard',
    description: 'Public Android APIs and user-confirmed PackageInstaller. No Shizuku required.',
  },
  {
    mode: 'SHIZUKU_ADB',
    label: 'Shizuku ADB',
    description: 'Allowlisted Binder operations under shell UID 2000 when Shizuku is running and authorized.',
  },
  {
    mode: 'SHIZUKU_ROOT',
    label: 'Shizuku Root',
    description: 'Requires UID 0 and explicit strong confirmation. Never activated silently.',
  },
];

export function ExecutionModeSelector({
  activeMode,
  rootModeConfirmed,
  onSelectMode,
  onRequestRootMode,
}: {
  activeMode: ExecutionMode;
  rootModeConfirmed: boolean;
  onSelectMode: (mode: ExecutionMode) => void;
  onRequestRootMode: () => void;
}) {
  const selectedMeta = MODE_OPTIONS.find((item) => item.mode === activeMode) ?? MODE_OPTIONS[0];

  return (
    <section
      aria-label="Execution mode"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Execution Mode
          </h2>
          <p className="text-xs text-ink-secondary">
            Least-privilege routing · Explicit approval required for Root mode
          </p>
        </div>
        <div
          role="group"
          aria-label="Select Android execution mode"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant"
        >
          {MODE_OPTIONS.map((option) => {
            const active = activeMode === option.mode;
            return (
              <button
                key={option.mode}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (option.mode === 'SHIZUKU_ROOT' && !rootModeConfirmed) {
                    onRequestRootMode();
                    return;
                  }
                  onSelectMode(option.mode);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  active
                    ? 'bg-primary text-on-primary shadow-sm'
                    : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-high'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <p className="text-xs text-ink-secondary border-t border-outline-variant/60 pt-2.5">
        {selectedMeta.description}
        {activeMode === 'SHIZUKU_ROOT' && rootModeConfirmed
          ? ' Root confirmation granted for this session only.'
          : ''}
      </p>
    </section>
  );
}
