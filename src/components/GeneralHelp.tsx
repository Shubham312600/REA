export function GeneralHelp() {
  return (
    <section aria-labelledby="general-help-heading" className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
      <h2 id="general-help-heading" className="font-display text-lg font-semibold">Help and preferences</h2>
      <details className="rounded-lg border border-outline-variant p-3">
        <summary className="cursor-pointer text-sm font-semibold">Keyboard navigation</summary>
        <p className="mt-2 text-xs text-ink-secondary">
          Press Tab to move between controls and Shift+Tab to move back. Use Enter or Space to activate a focused button. The first link on each page skips to the main content.
        </p>
      </details>
      <details className="rounded-lg border border-outline-variant p-3">
        <summary className="cursor-pointer text-sm font-semibold">Find your way around</summary>
        <p className="mt-2 text-xs text-ink-secondary">
          The main sections appear in the side navigation on wider screens and along the bottom on smaller screens. Use Settings to change appearance and accessibility preferences.
        </p>
      </details>
      <details className="rounded-lg border border-outline-variant p-3">
        <summary className="cursor-pointer text-sm font-semibold">Preferences and local storage</summary>
        <p className="mt-2 text-xs text-ink-secondary">
          Accessibility preferences are stored on this device when local storage is available. If they reset after closing the app, check whether your browser or WebView allows local storage.
        </p>
      </details>
    </section>
  );
}
