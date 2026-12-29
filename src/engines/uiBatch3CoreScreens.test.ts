import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

describe('UI Batch 3 — Home, Projects & Import APK', () => {
  it('upgrades HomeScreen with responsive KPI grid, command palette trigger, and motion classes', () => {
    const src = readFileSync('src/screens/HomeScreen.tsx', 'utf8');
    assert.match(src, /rea-hero-surface/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /lg:grid-cols-4/);
    assert.match(src, /md:grid-cols-2/);
    assert.match(src, /rea:open-command-palette/);
    assert.match(src, /tabular-nums/);
    assert.match(src, /rea-card-hover/);
  });

  it('upgrades ProjectsScreen with SegmentedControl sort and accessible animated rename dialog', () => {
    const src = readFileSync('src/screens/ProjectsScreen.tsx', 'utf8');
    assert.match(src, /SegmentedControl/);
    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal="true"/);
    assert.match(src, /rea-pop/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /findDuplicateGroups/);
  });

  it('upgrades ImportScreen with drag-and-drop intake, ProgressStepper, and copy feedback', () => {
    const src = readFileSync('src/screens/ImportScreen.tsx', 'utf8');
    assert.match(src, /onDrop=\{handleDropFile\}/);
    assert.match(src, /onDragOver/);
    assert.match(src, /<ProgressStepper/);
    assert.match(src, /copiedSha/);
    assert.match(src, /handleNativeSafStage/);
    assert.match(src, /runApkImport/);
  });
});
