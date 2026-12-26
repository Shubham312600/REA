import React, { useState } from 'react';
import { isValidAndroidPackageName } from '../../features/localExecution/executionContracts';
import type { BoundTargetApp } from '../../features/localExecution/targetAppBinding';

export function TargetAppBindingCard({
  binding,
  onBindPackage,
  onClearBinding,
}: {
  binding: BoundTargetApp | null;
  onBindPackage: (packageName: string) => void;
  onClearBinding: () => void;
}) {
  const [draftPackage, setDraftPackage] = useState(binding?.packageName ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftPackage.trim();
    if (!isValidAndroidPackageName(clean)) {
      setValidationError('Enter a valid Android package name (e.g., com.example.app).');
      return;
    }
    setValidationError(null);
    onBindPackage(clean);
  };

  return (
    <section
      aria-label="Target app binding"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Target App Binding
          </h2>
          <p className="text-xs text-ink-secondary">
            Strictly scopes Accessibility, logs, and actions to one approved package
          </p>
        </div>
        {binding && (
          <button
            type="button"
            onClick={onClearBinding}
            className="px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Clear Binding
          </button>
        )}
      </div>

      {binding ? (
        <dl className="divide-y divide-outline-variant/60 text-xs border-t border-outline-variant/60">
          <div className="flex items-center justify-between gap-3 py-2">
            <dt className="text-ink-secondary">Package</dt>
            <dd className="font-mono-code text-ink-primary font-medium truncate">{binding.packageName}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2">
            <dt className="text-ink-secondary">Version</dt>
            <dd className="font-mono-code text-ink-primary tabular-nums">
              {binding.versionName ?? 'Unknown'} ({binding.versionCode ?? '—'})
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2">
            <dt className="text-ink-secondary">Signers (SHA-256)</dt>
            <dd className="font-mono-code text-ink-secondary truncate max-w-[220px]">
              {binding.signingCertSha256s.length > 0
                ? `${binding.signingCertSha256s.length} digest(s)`
                : 'Not observed on host'}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs text-ink-secondary border-t border-outline-variant/60 pt-2.5">
          No target package bound yet. Bind an explicit package name to scope local test sessions.
        </p>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2 pt-1">
        <input
          type="text"
          value={draftPackage}
          onChange={(e) => {
            setDraftPackage(e.target.value);
            if (validationError) setValidationError(null);
          }}
          placeholder="com.example.targetapp"
          aria-label="Target Android package name"
          className="flex-1 min-w-0 h-9 rounded-lg border border-outline-variant bg-surface px-3 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
        />
        <button
          type="submit"
          className="h-9 px-4 rounded-lg bg-primary text-on-primary text-xs font-medium hover:opacity-90 whitespace-nowrap shrink-0 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Bind Target
        </button>
      </form>
      {validationError && (
        <p role="alert" className="text-xs text-error">
          {validationError}
        </p>
      )}
    </section>
  );
}
