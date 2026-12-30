import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { KeyRound, ShieldAlert, X } from 'lucide-react';
import type { NativeSigningCustodyMode } from '../../features/apkBuild/nativeApkBuildBridge';
import {
  SIGNING_NON_RECOVERABLE_NOTICE,
  validateEphemeralSigningPrompt,
  type EphemeralSigningPromptInput,
} from '../../features/apkBuild/buildStudioController';

export interface EphemeralSigningPromptModalProps {
  open: boolean;
  defaultAlias?: string;
  onClose: () => void;
  /** Receives credentials strictly in memory; modal clears all password inputs immediately after invoking. */
  onConfirm: (credentials: EphemeralSigningPromptInput) => void;
}

export function EphemeralSigningPromptModal({
  open,
  defaultAlias = 'rea_debug',
  onClose,
  onConfirm,
}: EphemeralSigningPromptModalProps) {
  const [custodyMode, setCustodyMode] = useState<NativeSigningCustodyMode>('ANDROID_KEYSTORE');
  const [keyAlias, setKeyAlias] = useState(defaultAlias);
  const [keystoreRelativePath, setKeystoreRelativePath] = useState('');
  const [storePassword, setStorePassword] = useState('');
  const [keyPassword, setKeyPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const clearSecrets = () => {
    setStorePassword('');
    setKeyPassword('');
    setError(null);
  };

  useEffect(() => {
    if (!open) {
      clearSecrets();
      return;
    }
    setKeyAlias(defaultAlias);
    setError(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearSecrets();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      setStorePassword('');
      setKeyPassword('');
    };
  }, [open, defaultAlias, onClose]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const validation = validateEphemeralSigningPrompt({
      custodyMode,
      keyAlias,
      keystoreRelativePath,
      storePassword,
      keyPassword,
    });
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    const creds = validation.sanitized;
    clearSecrets();
    onConfirm(creds);
    onClose();
  };

  const handleCancel = () => {
    clearSecrets();
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ephemeral-signing-modal-title"
      onClick={handleCancel}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface-low p-5 shadow-2xl flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <KeyRound className="h-4 w-4 text-primary shrink-0" />
            <h2
              id="ephemeral-signing-modal-title"
              className="text-sm font-semibold text-ink-primary truncate"
            >
              Configure Ephemeral Signing Custody
            </h2>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            aria-label="Close signing prompt"
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-ink-secondary hover:bg-surface-container hover:text-ink-primary cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-xs text-ink-primary flex items-start gap-2">
          <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <span>
            {SIGNING_NON_RECOVERABLE_NOTICE} Passwords stay strictly in memory for a single build
            and are never written to storage or logs.
          </span>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3" autoComplete="off">
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Key Custody Mode
            <select
              value={custodyMode}
              onChange={(e) => {
                setCustodyMode(e.target.value as NativeSigningCustodyMode);
                setStorePassword('');
                setKeyPassword('');
                setError(null);
              }}
              className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary"
            >
              <option value="ANDROID_KEYSTORE">Android Keystore (device-managed alias)</option>
              <option value="USER_KEYSTORE_FILE">User Keystore File (ephemeral password prompt)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Key Alias
            <input
              type="text"
              value={keyAlias}
              onChange={(e) => setKeyAlias(e.target.value)}
              placeholder="rea_debug"
              className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary font-mono-code"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          {custodyMode === 'USER_KEYSTORE_FILE' && (
            <>
              <label className="flex flex-col gap-1 text-xs text-ink-secondary">
                Workspace-Relative Keystore Path
                <input
                  type="text"
                  value={keystoreRelativePath}
                  onChange={(e) => setKeystoreRelativePath(e.target.value)}
                  placeholder="keys/release.jks"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary font-mono-code"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>

              <label className="flex flex-col gap-1 text-xs text-ink-secondary">
                Keystore Password (ephemeral, cleared immediately)
                <input
                  type="password"
                  value={storePassword}
                  onChange={(e) => setStorePassword(e.target.value)}
                  placeholder="Enter keystore password"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary"
                  autoComplete="new-password"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs text-ink-secondary">
                Key Password (optional if same as keystore)
                <input
                  type="password"
                  value={keyPassword}
                  onChange={(e) => setKeyPassword(e.target.value)}
                  placeholder="Optional key password"
                  className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary"
                  autoComplete="new-password"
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
              onClick={handleCancel}
              className="h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 cursor-pointer"
            >
              Apply for This Build
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
