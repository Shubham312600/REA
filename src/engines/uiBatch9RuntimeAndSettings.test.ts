import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('UI Batch 9 — Preview, Runtime, Local Execution, Diagnostics & Settings', () => {
  it('upgrades PreviewLabScreen with stagger grids, surface cards, tactile buttons, and preserves mode copy', () => {
    const src = read('src/screens/PreviewLabScreen.tsx');
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-surface-card rea-card-hover/);
    assert.match(src, /rea-btn rea-btn-primary/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /Explore screens built from decoded APK resources\./);
    assert.match(src, /Install and launch the original APK using Android\./);
  });

  it('portals ReconstructedPreviewScreen compare-modes modal and upgrades toolbar controls', () => {
    const src = read('src/screens/ReconstructedPreviewScreen.tsx');
    assert.match(src, /createPortal/);
    assert.match(src, /rea-backdrop/);
    assert.match(src, /rea-pop rea-surface-overlay/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-press/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /aria-label="Open Actual Android Execution"/);
    assert.match(src, /isSimulated: true/);
  });

  it('portals all 3 ActualPreviewScreen modals and adds stagger strategy cards', () => {
    const src = read('src/screens/ActualPreviewScreen.tsx');
    const portalCount = (src.match(/createPortal\(/g) ?? []).length;
    assert.equal(portalCount >= 3, true);
    assert.match(src, /rea-backdrop/);
    assert.match(src, /rea-pop rea-surface-overlay/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-surface-card rea-card-hover/);
    assert.match(src, /rea-btn rea-btn-primary/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /label="REBUILD REQUIRED"/);
    assert.match(src, /Verified plugins:/);
  });

  it('upgrades LiveUpdateScreen, RuntimeMonitorScreen, and LocalExecutionScreen with cohesive tokens', () => {
    const live = read('src/screens/LiveUpdateScreen.tsx');
    assert.match(live, /rea-enter/);
    assert.match(live, /rea-stagger/);
    assert.match(live, /rea-surface-card/);
    assert.match(live, /key=\{targetType\}/);
    assert.match(live, /rea-btn rea-btn-primary/);
    assert.match(live, /tabular-nums/);

    const runtime = read('src/screens/RuntimeMonitorScreen.tsx');
    assert.match(runtime, /rea-enter/);
    assert.match(runtime, /rea-surface-card/);
    assert.match(runtime, /rea-btn rea-btn-primary/);
    assert.match(runtime, /rea-press/);
    assert.match(runtime, /tabular-nums/);
    assert.match(runtime, /totalObservedEvents:\s*0/);

    const localExec = read('src/screens/LocalExecutionScreen.tsx');
    assert.match(localExec, /rea-enter/);
    assert.match(localExec, /rea-surface-card/);
    assert.match(localExec, /tabular-nums/);
  });

  it('portals ConfirmDialog and ConsentConfirmationDialog to document.body', () => {
    const ui = read('src/components/WorkstationUI.tsx');
    assert.match(ui, /createPortal\(modal, document\.body\)/);
    assert.match(ui, /rea-backdrop/);
    assert.match(ui, /rea-pop rea-surface-overlay/);

    const consent = read('src/components/localExecution/ConsentConfirmationDialog.tsx');
    assert.match(consent, /createPortal\(modal, document\.body\)/);
    assert.match(consent, /rea-backdrop/);
    assert.match(consent, /rea-pop rea-surface-overlay/);
  });

  it('upgrades DiagnosticsScreen and SettingsScreen with animated panels, stagger KPIs, and preserves accessibility/privacy invariants', () => {
    const diag = read('src/screens/DiagnosticsScreen.tsx');
    assert.match(diag, /rea-enter/);
    assert.match(diag, /rea-stagger/);
    assert.match(diag, /rea-surface-card rea-card-hover/);
    assert.match(diag, /rea-btn rea-btn-primary/);
    assert.match(diag, /tabular-nums/);
    assert.match(diag, /key="LOGS"/);
    assert.match(diag, /key="NATIVE_PLUGINS"/);
    assert.match(diag, /key="TESTING_LAB"/);
    assert.match(diag, /key="STORAGE"/);
    assert.match(diag, /role="tablist"/);
    assert.match(diag, /role="tabpanel"/);

    const settings = read('src/screens/SettingsScreen.tsx');
    assert.match(settings, /rea-enter/);
    assert.match(settings, /rea-stagger/);
    assert.match(settings, /rea-surface-card/);
    assert.match(settings, /rea-card-hover/);
    assert.match(settings, /rea-btn rea-btn-primary/);
    assert.match(settings, /tabular-nums/);
    assert.match(settings, /Privacy & Data Handling/);
    assert.match(settings, /Zero Background Telemetry/);
    assert.match(settings, /Help & Troubleshooting/);
  });
});
