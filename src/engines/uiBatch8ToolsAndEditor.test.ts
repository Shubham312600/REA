import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('UI Batch 8 — APK Compare, Advanced Tools, Installed Apps & Code Editor', () => {
  it('upgrades ApkCompareScreen with cohesive surfaces, motion, and tabular numerals', () => {
    const src = read('src/screens/ApkCompareScreen.tsx');
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-btn rea-btn-primary/);
    assert.match(src, /rea-press/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /key="OVERVIEW"/);
    assert.match(src, /key="PERMISSIONS"/);
    assert.match(src, /key="COMPONENTS"/);
    assert.match(src, /key=\{tab\}/);
  });

  it('upgrades AdvancedToolsScreen with stagger KPI grids, surface cards, and press feedback', () => {
    const src = read('src/screens/AdvancedToolsScreen.tsx');
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-card-hover/);
    assert.match(src, /rea-btn rea-btn-primary/);
    assert.match(src, /rea-press/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /key="DASHBOARD"/);
    assert.match(src, /key="NATIVE_ELF"/);
    assert.match(src, /key="NETWORK"/);
    assert.match(src, /key="SECURITY"/);
    assert.match(src, /key="ROOT_ADAPTER"/);
  });

  it('upgrades InstalledAppsScreen with portaled uninstall modal, Escape handler, and preserves privacy rules', () => {
    const src = read('src/screens/InstalledAppsScreen.tsx');
    assert.match(src, /createPortal/);
    assert.match(src, /rea-backdrop/);
    assert.match(src, /rea-pop/);
    assert.match(src, /rea-surface-overlay/);
    assert.match(src, /e\.key === 'Escape'/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-surface-card rea-card-hover/);
    assert.match(src, /listVisibleApps/);
    assert.match(src, /Native Installed-App Query Unavailable/);
    assert.equal(/SampleApp|FakeApp|mockApps/i.test(src), false);
  });

  it('upgrades CodeEditorScreen with portaled drawer and XML modal, Escape handler, and tabular numerals', () => {
    const src = read('src/screens/CodeEditorScreen.tsx');
    assert.match(src, /createPortal/);
    assert.match(src, /rea-drawer-enter/);
    assert.match(src, /rea-backdrop/);
    assert.match(src, /rea-pop/);
    assert.match(src, /e\.key === 'Escape'/);
    assert.match(src, /rea-btn rea-btn-primary/);
    assert.match(src, /rea-press/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /key="IMPACT"/);
    assert.match(src, /key="HISTORY"/);
  });

  it('upgrades DiffViewer with SegmentedControl, animated mode swap, and tabular numerals', () => {
    const src = read('src/components/DiffViewer.tsx');
    assert.match(src, /SegmentedControl/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-press/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /key=\{`unified-\$\{contextOnly\}`\}/);
    assert.match(src, /key=\{`split-\$\{contextOnly\}`\}/);
  });
});
