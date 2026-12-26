import React from 'react';
import {
  MAX_CAPTURE_DURATION_MS,
  MAX_CAPTURE_FPS,
  MAX_SESSION_CAPTURE_BYTES,
  MAX_SINGLE_SCREENSHOT_BYTES,
} from '../../features/localExecution/screenCapturePolicy';
import { formatBytesCompact } from '../../features/localExecution/resourcePolicy';

export function ScreenCaptureControlBar({
  active,
  elapsedMs,
  capturedBytes,
  bridgeAvailable,
  allowNewCapture,
  onRequestConsent,
  onStopCapture,
}: {
  active: boolean;
  elapsedMs: number;
  capturedBytes: number;
  bridgeAvailable: boolean;
  allowNewCapture: boolean;
  onRequestConsent: () => void;
  onStopCapture: () => void;
}) {
  const elapsedSec = Math.floor(elapsedMs / 1000);
  const maxSec = Math.floor(MAX_CAPTURE_DURATION_MS / 1000);

  return (
    <section
      aria-label="Screen capture controls"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Screen Capture (MediaProjection)
          </h2>
          <p className="text-xs text-ink-secondary tabular-nums">
            Single-session OS consent · Max {maxSec}s · {formatBytesCompact(MAX_SINGLE_SCREENSHOT_BYTES)}/frame · {MAX_CAPTURE_FPS} fps cap
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {active ? (
            <button
              type="button"
              onClick={onStopCapture}
              className="px-4 py-2 rounded-lg bg-error text-on-error text-xs font-medium hover:opacity-90 whitespace-nowrap shrink-0 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error"
            >
              Stop Capture
            </button>
          ) : (
            <button
              type="button"
              disabled={!allowNewCapture}
              onClick={onRequestConsent}
              className="px-4 py-2 rounded-lg bg-primary text-on-primary text-xs font-medium hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {bridgeAvailable ? 'Start Capture' : 'Preview Consent Flow'}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-outline-variant/60 pt-2.5 text-xs text-ink-secondary tabular-nums font-mono-code">
        <span>State: {active ? 'Active' : bridgeAvailable ? 'Idle' : 'Unavailable (Browser)'}</span>
        <span aria-hidden="true">·</span>
        <span>Elapsed: {elapsedSec}s / {maxSec}s</span>
        <span aria-hidden="true">·</span>
        <span>Storage: {formatBytesCompact(capturedBytes)} / {formatBytesCompact(MAX_SESSION_CAPTURE_BYTES)}</span>
      </div>
    </section>
  );
}
