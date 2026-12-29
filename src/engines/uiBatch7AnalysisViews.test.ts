import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

describe('UI Batch 7: Decompiler, Code Explorer, Search & Call Graph', () => {
  it('upgrades DecompilerScreen with SegmentedControl, elevated cards, and motion while preserving layout invariants', () => {
    const src = fs.readFileSync('src/screens/DecompilerScreen.tsx', 'utf8');
    assert.match(src, /SegmentedControl/);
    assert.match(src, /ariaLabel="Decompiled output format"/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-stagger/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /flex-1 min-h-0 overflow-y-auto flex flex-col/);
    assert.match(src, /w-full shrink-0 text-left rounded-lg/);
    assert.match(src, /visibleClassCount/);
    assert.match(src, /Show more/);
    assert.match(src, /No Decoded Resources Found/);
    assert.match(src, /w\.includes\('ARSC'\)/);
  });

  it('upgrades CodeExplorerScreen with SegmentedControl mobile pane and format switches plus search polish', () => {
    const src = fs.readFileSync('src/screens/CodeExplorerScreen.tsx', 'utf8');
    assert.match(src, /SegmentedControl/);
    assert.match(src, /ariaLabel="Code Explorer mobile pane"/);
    assert.match(src, /ariaLabel="Code format"/);
    assert.match(src, /rea-press/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /tabular-nums/);
  });

  it('upgrades CallGraphScreen with elevated panels, tactile actions, and portaled mobile details sheet', () => {
    const src = fs.readFileSync('src/screens/CallGraphScreen.tsx', 'utf8');
    assert.match(src, /createPortal/);
    assert.match(src, /rea-sheet-enter/);
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-surface-overlay/);
    assert.match(src, /rea-btn-primary/);
    assert.match(src, /rea-enter/);
    assert.match(src, /overscroll-contain/);
  });

  it('upgrades CallGraphCanvas floating controls and smooth node/edge opacity transitions', () => {
    const src = fs.readFileSync('src/components/CallGraphCanvas.tsx', 'utf8');
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-surface-overlay/);
    assert.match(src, /rea-press/);
    assert.match(src, /transition-opacity duration-150/);
    assert.match(src, /tabular-nums/);
  });

  it('elevates InvestigationToolkitCard surface, export control, and search results entrance', () => {
    const src = fs.readFileSync('src/components/analysis/InvestigationToolkitCard.tsx', 'utf8');
    assert.match(src, /rea-surface-card/);
    assert.match(src, /rea-enter/);
    assert.match(src, /rea-press/);
    assert.match(src, /tabular-nums/);
  });
});
