import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCommandItems, filterCommandItems } from '../ui/commandPaletteItems';
import type { InspectorProject } from '../core/models';

const sampleProject = {
  id: 'proj-1',
  name: 'MovieBox Demo',
  packageNameHint: 'com.demo.moviebox',
  appLabel: 'MovieBox',
} as InspectorProject;

describe('UI Batch 2 — AppShell, Navigation & Command Palette', () => {
  it('builds top-level navigation, theme action, and project-scoped tool commands', () => {
    const withoutProject = buildCommandItems({
      projects: [],
      selectedProjectId: null,
      resolvedTheme: 'DARK',
    });
    assert.ok(withoutProject.some((item) => item.id === 'nav-home'));
    assert.ok(withoutProject.some((item) => item.id === 'nav-ai-chat'));
    assert.ok(withoutProject.some((item) => item.id === 'nav-ai-team'));
    assert.ok(withoutProject.some((item) => item.id === 'nav-settings'));
    assert.ok(withoutProject.some((item) => item.id === 'action-toggle-theme' && item.label.includes('Light')));
    assert.equal(withoutProject.some((item) => item.category === 'Tools'), false);

    const withProject = buildCommandItems({
      projects: [sampleProject],
      selectedProjectId: 'proj-1',
      resolvedTheme: 'LIGHT',
    });
    assert.ok(withProject.some((item) => item.id === 'tool-decompiler'));
    assert.ok(withProject.some((item) => item.id === 'tool-explorer'));
    assert.ok(withProject.some((item) => item.id === 'tool-call-graph'));
    assert.ok(withProject.some((item) => item.id === 'project-proj-1' && item.label === 'MovieBox Demo'));
    assert.ok(withProject.some((item) => item.id === 'action-toggle-theme' && item.label.includes('Dark')));
  });

  it('filters and ranks command palette items by prefix and keywords', () => {
    const items = buildCommandItems({
      projects: [sampleProject],
      selectedProjectId: 'proj-1',
      resolvedTheme: 'DARK',
    });

    assert.equal(filterCommandItems(items, '').length, items.length);

    const settingsMatches = filterCommandItems(items, 'settings');
    assert.ok(settingsMatches.length > 0);
    assert.equal(settingsMatches[0].id, 'nav-settings');

    const shizukuMatches = filterCommandItems(items, 'shizuku');
    assert.ok(shizukuMatches.some((item) => item.id === 'nav-local-execution'));

    const projectMatches = filterCommandItems(items, 'moviebox');
    assert.ok(projectMatches.some((item) => item.id === 'project-proj-1'));

    assert.equal(filterCommandItems(items, 'zzzz-no-match').length, 0);
  });

  it('preserves AppShell accessibility, lazy loading, OAuth listener, and motion wiring', () => {
    const appSource = readFileSync('src/App.tsx', 'utf8');
    const cssSource = readFileSync('src/index.css', 'utf8');

    assert.match(appSource, /lazy\(/);
    assert.match(appSource, /<Suspense/);
    assert.match(appSource, /href="#main-content"/);
    assert.match(appSource, /id="main-content"/);
    assert.match(appSource, /rea:oauth-callback/);
    assert.match(appSource, /rea:open-command-palette/);
    assert.match(appSource, /<CommandPalette/);
    assert.match(appSource, /rea-route-enter/);
    assert.match(appSource, /rea-toast-enter/);
    assert.match(appSource, /pb-safe/);
    assert.match(cssSource, /@keyframes reaRouteEnter/);
    assert.match(cssSource, /\.rea-rail-btn/);
  });
});
