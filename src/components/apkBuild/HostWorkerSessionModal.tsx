import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Server, X } from 'lucide-react';
import { validateHostRebuildEndpoint } from '../../engines/hostRebuildClient';

export interface HostWorkerSessionModalProps {
  open: boolean;
  initialEnabled: boolean;
  initialEndpointUrl: string;
  onClose: () => void;
  /** Applies host worker config strictly in memory; modal clears bearer token input immediately after submit/close. */
  onApply: (config: { enabled: boolean; endpointUrl: string; bearerToken: string }) => void;
}

export function HostWorkerSessionModal({
  open,
  initialEnabled,
  initialEndpointUrl,
  onClose,
  onApply,
}: HostWorkerSessionModalProps) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [endpointUrl, setEndpointUrl] = useState(initialEndpointUrl);
  const [bearerToken, setBearerToken] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setBearerToken('');
      setError(null);
      return;
    }
    setEnabled(initialEnabled);
    setEndpointUrl(initialEndpointUrl);
    setError(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setBearerToken('');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      setBearerToken('');
    };
  }, [open, initialEnabled, initialEndpointUrl, onClose]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = endpointUrl.trim();
    if (enabled) {
      const check = validateHostRebuildEndpoint(trimmed);
      if (!check.ok) {
        setError(check.message);
        return;
      }
    }
    const token = bearerToken.trim();
    setBearerToken('');
    setError(null);
    onApply({ enabled, endpointUrl: trimmed, bearerToken: token });
    onClose();
  };

  const handleClose = () => {
    setBearerToken('');
    setError(null);
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="host-worker-modal-title"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface-low p-5 shadow-2xl flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Server className="h-4 w-4 text-primary shrink-0" />
            <h2
              id="host-worker-modal-title"
              className="text-sm font-semibold text-ink-primary truncate"
            >
              Isolated Host Rebuild Worker
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close host worker configuration"
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-ink-secondary hover:bg-surface-container hover:text-ink-primary cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs text-ink-secondary">
          Configure an optional user-hosted HTTPS (or loopback HTTP) rebuild worker. Session tokens
          stay strictly in memory and are cleared when this dialog or screen closes.
        </p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3" autoComplete="off">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-primary cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="rounded border-outline-variant"
            />
            Enable optional isolated host worker for this session
          </label>

          {enabled && (
            <>
              <label className="flex flex-col gap-1 text-xs text-ink-secondary">
                Endpoint URL (HTTPS or loopback HTTP only)
                <input
                  type="url"
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://rebuild.example.com"
                  autoComplete="off"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary font-mono-code"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs text-ink-secondary">
                Bearer Token (in memory only)
                <input
                  type="password"
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  placeholder="Paste session token"
                  autoComplete="new-password"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary font-mono-code"
                />
              </label>
            </>
          )}

          {error && (
            <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 cursor-pointer"
            >
              Apply for Session
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
