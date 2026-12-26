import React, { useEffect, useState } from 'react';
import type { ConsentPrompt } from '../../features/localExecution/executionCoordinator';

export function ConsentConfirmationDialog({
  prompt,
  onConfirm,
  onCancel,
}: {
  prompt: ConsentPrompt | null;
  onConfirm: (typedPhrase: string | null) => void;
  onCancel: () => void;
}) {
  const [typedPhrase, setTypedPhrase] = useState('');

  useEffect(() => {
    setTypedPhrase('');
  }, [prompt]);

  useEffect(() => {
    if (!prompt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [prompt, onCancel]);

  if (!prompt) return null;

  const phraseRequired = prompt.requiredPhrase;
  const phraseMatches = !phraseRequired || typedPhrase.trim() === phraseRequired;
  const isStrong = prompt.tier === 'STRONG_CONFIRM';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rea-consent-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3 shadow-xl"
      >
        <div>
          <p className="text-xs font-mono-code text-ink-secondary">
            {isStrong ? 'Strong Confirmation Required' : 'Explicit User Consent'}
            {prompt.targetPackage ? ` · ${prompt.targetPackage}` : ''}
          </p>
          <h3 id="rea-consent-dialog-title" className="font-display text-lg font-semibold text-ink-primary mt-0.5">
            {prompt.title}
          </h3>
        </div>

        <ul className="space-y-1.5 text-sm text-ink-secondary list-disc pl-5">
          {prompt.consequences.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>

        {phraseRequired && (
          <div className="flex flex-col gap-1.5 pt-1">
            <label htmlFor="rea-consent-phrase-input" className="text-xs text-ink-primary font-medium">
              Type <span className="font-mono-code font-semibold">{phraseRequired}</span> to confirm:
            </label>
            <input
              id="rea-consent-phrase-input"
              type="text"
              value={typedPhrase}
              onChange={(e) => setTypedPhrase(e.target.value)}
              placeholder={phraseRequired}
              className="h-10 rounded-lg border border-outline-variant bg-surface-low px-3 text-sm font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-outline-variant/60">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!phraseMatches}
            onClick={() => onConfirm(phraseRequired ? typedPhrase.trim() : null)}
            className={`px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:bg-surface-container disabled:text-ink-secondary disabled:border disabled:border-outline-variant disabled:cursor-not-allowed ${
              isStrong
                ? 'bg-error text-on-error hover:opacity-90'
                : 'bg-primary text-on-primary hover:opacity-90'
            }`}
          >
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
