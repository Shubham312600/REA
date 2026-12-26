import { useMemo, useState, useSyncExternalStore } from 'react';
import { ShieldAlert, Smartphone } from 'lucide-react';
import { getActiveNativeProvider } from '../../core/providers';
import { BLOCKED_CONSENT_PACKAGES } from '../../features/localExecution/accessibilityPolicy';
import type { ExecutionMode } from '../../features/localExecution/executionContracts';
import { buildConsentPrompt, type ConsentPrompt } from '../../features/localExecution/executionCoordinator';
import { localExecutionSessionStore } from '../../features/localExecution/executionSessionStore';
import { formatBytesCompact } from '../../features/localExecution/resourcePolicy';
import {
  MAX_CAPTURE_DURATION_MS,
  MAX_SESSION_CAPTURE_BYTES,
} from '../../features/localExecution/screenCapturePolicy';
import { ConsentConfirmationDialog } from './ConsentConfirmationDialog';

const MODE_LABELS: Record<ExecutionMode, { title: string; summary: string }> = {
  STANDARD: {
    title: 'Standard',
    summary: 'Public Android APIs and user-confirmed PackageInstaller. No Shizuku required.',
  },
  SHIZUKU_ADB: {
    title: 'Shizuku ADB',
    summary: 'Optional allowlisted Binder operations under shell UID 2000.',
  },
  SHIZUKU_ROOT: {
    title: 'Shizuku Root',
    summary: 'Optional UID 0 mode. Requires strong confirmation every session.',
  },
};

export function AdvancedAndroidAccessSection({
  onOpenLocalExecution,
  onNotify,
}: {
  onOpenLocalExecution: () => void;
  onNotify: (message: string) => void;
}) {
  const storeSnap = useSyncExternalStore(
    localExecutionSessionStore.subscribe,
    localExecutionSessionStore.getSnapshot,
    localExecutionSessionStore.getSnapshot,
  );
  const [rootPrompt, setRootPrompt] = useState<ConsentPrompt | null>(null);

  const bridgeAvailable = useMemo(() => {
    try {
      return getActiveNativeProvider().kind !== 'BROWSER_ONLY';
    } catch {
      return false;
    }
  }, []);

  const activeMode = storeSnap.activeMode;
  const maxCaptureSec = Math.floor(MAX_CAPTURE_DURATION_MS / 1000);

  const handleSelectMode = (mode: ExecutionMode) => {
    if (mode === 'SHIZUKU_ROOT' && activeMode !== 'SHIZUKU_ROOT') {
      setRootPrompt(buildConsentPrompt('ENABLE_ROOT_MODE', storeSnap.session?.targetApp?.packageName ?? null));
      return;
    }
    localExecutionSessionStore.setMode(mode);
    localExecutionSessionStore.appendLog({
      level: 'I',
      tag: 'SETTINGS',
      message: `Preferred Android execution mode set to ${mode}.`,
      evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
    });
    onNotify(`Android execution mode set to ${MODE_LABELS[mode].title}`);
  };

  const handleConfirmRoot = () => {
    setRootPrompt(null);
    localExecutionSessionStore.setMode('SHIZUKU_ROOT');
    localExecutionSessionStore.appendLog({
      level: 'W',
      tag: 'SETTINGS',
      message: 'Strong confirmation recorded for optional Shizuku Root mode (UID 0). Shell execution remains disabled.',
      evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
    });
    onNotify('Shizuku Root mode confirmed for this session');
  };

  return (
    <>
      <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-ink-primary">Local Android Execution Engine</div>
            <p className="text-xs text-ink-secondary mt-0.5">
              Optional on-device testing modes. Core APK inspection never requires Shizuku, Accessibility, or Root.
            </p>
          </div>
          <span
            className={`font-mono-code text-xs font-medium whitespace-nowrap shrink-0 ${
              bridgeAvailable ? 'text-ready' : 'text-caution'
            }`}
          >
            {bridgeAvailable ? 'Android Native Host' : 'Browser Sandbox (Unavailable)'}
          </span>
        </div>

        {/* Preferred Mode */}
        <div className="border-t border-outline-variant/60 pt-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-primary">Preferred Execution Mode</span>
            <div
              role="group"
              aria-label="Preferred Android execution mode"
              className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container border border-outline-variant max-w-full overflow-x-auto"
            >
              {(['STANDARD', 'SHIZUKU_ADB', 'SHIZUKU_ROOT'] as const).map((mode) => {
                const selected = activeMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectMode(mode)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      selected
                        ? 'bg-primary text-on-primary'
                        : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-high'
                    }`}
                  >
                    {MODE_LABELS[mode].title}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-xs text-ink-secondary">{MODE_LABELS[activeMode].summary}</p>
        </div>

        {/* Capability Boundaries */}
        <dl className="divide-y divide-outline-variant/60 border-t border-outline-variant/60 text-xs">
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <dt className="text-ink-primary font-medium">Shizuku Binder Service</dt>
            <dd className="font-mono-code text-ink-secondary sm:text-right">
              {bridgeAvailable ? 'Allowlisted operations only · Zero shell' : 'Unavailable in browser'}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <dt className="text-ink-primary font-medium">Accessibility UI Helper</dt>
            <dd className="font-mono-code text-ink-secondary tabular-nums sm:text-right">
              Optional · {BLOCKED_CONSENT_PACKAGES.size} protected packages blocked
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <dt className="text-ink-primary font-medium">MediaProjection Capture</dt>
            <dd className="font-mono-code text-ink-secondary tabular-nums sm:text-right">
              OS consent per session · {maxCaptureSec}s / {formatBytesCompact(MAX_SESSION_CAPTURE_BYTES)} cap
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <dt className="text-ink-primary font-medium">Destructive Actions (Clear Data)</dt>
            <dd className="font-mono-code text-ink-secondary sm:text-right">
              Disabled by default · Strong confirm required
            </dd>
          </div>
        </dl>

        {/* Security Note & Actions */}
        <div className="border-t border-outline-variant/60 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-[11px] text-ink-secondary flex items-start gap-2 min-w-0">
            <ShieldAlert className="h-4 w-4 shrink-0 text-caution mt-0.5" />
            <span>
              Zero pairing codes, root passwords, or raw shell strings are accepted or stored. No broad Android permissions (QUERY_ALL_PACKAGES, READ_LOGS, MANAGE_EXTERNAL_STORAGE) are requested.
            </span>
          </p>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {activeMode !== 'STANDARD' && (
              <button
                type="button"
                onClick={() => handleSelectMode('STANDARD')}
                className="h-9 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Reset to Standard
              </button>
            )}
            <button
              type="button"
              onClick={onOpenLocalExecution}
              className="h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Smartphone className="h-3.5 w-3.5" /> Open Local Execution
            </button>
          </div>
        </div>
      </div>

      <ConsentConfirmationDialog
        prompt={rootPrompt}
        onConfirm={handleConfirmRoot}
        onCancel={() => setRootPrompt(null)}
      />
    </>
  );
}
