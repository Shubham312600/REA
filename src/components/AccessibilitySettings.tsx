import { useAccessibility } from './AccessibilityPreferences';

export function AccessibilitySettings() {
  const { highContrast, reduceMotion, setHighContrast, setReduceMotion } = useAccessibility();

  return (
    <section aria-labelledby="accessibility-heading" className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
      <h2 id="accessibility-heading" className="font-display text-lg font-semibold">Accessibility</h2>
      <label className="flex min-h-11 items-center justify-between gap-4">
        <span>
          <span className="block text-sm font-semibold">High contrast</span>
          <span className="block text-xs text-ink-secondary">Increase contrast in the application palette.</span>
        </span>
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={highContrast} onChange={(event) => setHighContrast(event.target.checked)} />
      </label>
      <label className="flex min-h-11 items-center justify-between gap-4">
        <span>
          <span className="block text-sm font-semibold">Reduce motion</span>
          <span className="block text-xs text-ink-secondary">Minimize animation and transition effects. Device preferences are also respected.</span>
        </span>
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={reduceMotion} onChange={(event) => setReduceMotion(event.target.checked)} />
      </label>
    </section>
  );
}
