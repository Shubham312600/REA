import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const ROOT = process.cwd();

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('UI Batch 10 — Full Cross-Screen Polish & Regression Gate', () => {
  it('portals every fixed modal and drawer overlay across the app to document.body', () => {
    const overlayFiles = [
      'src/components/WorkstationUI.tsx',
      'src/components/localExecution/ConsentConfirmationDialog.tsx',
      'src/components/ai/AgentLiveInspectorDrawer.tsx',
      'src/screens/InstalledAppsScreen.tsx',
      'src/screens/CodeEditorScreen.tsx',
      'src/screens/ReconstructedPreviewScreen.tsx',
      'src/screens/ActualPreviewScreen.tsx',
      'src/screens/HistoryScreen.tsx',
      'src/screens/ProjectsScreen.tsx',
      'src/screens/AiScreen.tsx',
    ];

    for (const file of overlayFiles) {
      const src = read(file);
      assert.match(src, /createPortal\(/, `${file} must portal overlays via createPortal`);
      assert.match(src, /document\.body/, `${file} must target document.body`);
      assert.doesNotMatch(src, /backdrop-blur-xs/, `${file} should use normalized backdrop-blur-[2px]`);
    }
  });

  it('guards overflow-x-auto tables and filter strips against flex-col squishing with shrink-0', () => {
    const checks: Array<[string, RegExp]> = [
      ['src/screens/RuntimeMonitorScreen.tsx', /shrink-0 rea-surface-card rounded-2xl border border-outline-variant bg-surface-low overflow-x-auto/],
      ['src/screens/LiveUpdateScreen.tsx', /shrink-0 overflow-x-auto rounded-lg border border-outline-variant/],
      ['src/screens/DiagnosticsScreen.tsx', /shrink-0 flex items-center gap-1\.5 overflow-x-auto pb-1/],
      ['src/screens/HistoryScreen.tsx', /shrink-0 flex items-center gap-2 overflow-x-auto pb-1/],
      ['src/screens/ProjectDetailScreen.tsx', /shrink-0 flex items-center gap-2 overflow-x-auto pb-1/],
      ['src/screens/AdvancedToolsScreen.tsx', /shrink-0 overflow-x-auto rounded-lg border border-outline-variant/],
      ['src/screens/AdvancedToolsScreen.tsx', /shrink-0 overflow-x-auto rounded border border-outline-variant/],
    ];

    for (const [file, pattern] of checks) {
      const src = read(file);
      assert.match(src, pattern, `${file} must preserve shrink-0 guard matching ${pattern}`);
    }
  });

  it('keeps core motion, surface elevation, and reduced-motion tokens in index.css', () => {
    const css = read('src/index.css');
    for (const token of [
      '.rea-enter',
      '.rea-stagger',
      '.rea-btn',
      '.rea-surface-card',
      '.rea-surface-overlay',
      '.rea-backdrop',
      '.rea-pop',
      '.rea-drawer-enter',
      'prefers-reduced-motion',
    ]) {
      assert.ok(css.includes(token), `src/index.css must define ${token}`);
    }
  });

  it('preserves security and clean-UI hygiene across all screens and components', () => {
    const files = [
      ...listFilesRecursive(path.join(ROOT, 'src/screens')),
      ...listFilesRecursive(path.join(ROOT, 'src/components')),
    ];
    assert.ok(files.length > 20, 'expected to scan full screen and component surface');

    const forbidden = [
      /\bwindow\.alert\s*\(/,
      /\bwindow\.open\s*\(/,
      /dangerouslySetInnerHTML/,
      /\beval\s*\(/,
      /\bnew\s+Function\s*\(/,
    ];

    for (const file of files) {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      const src = fs.readFileSync(file, 'utf8');
      for (const re of forbidden) {
        if (re.source.includes('window\\.open') && rel === 'src/components/github/GitHubAccountCard.tsx') {
          continue;
        }
        assert.doesNotMatch(src, re, `${rel} must not match ${re}`);
      }
    }
  });

  it('keeps version parity aligned across core files (>= 2.2.4 / 281)', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string };
    const sec = read('src/core/security.ts');
    const nameMatch = /versionName:\s*'([^']+)'/.exec(sec);
    const codeMatch = /versionCode:\s*(\d+)/.exec(sec);
    assert.equal(nameMatch?.[1], pkg.version);
    assert.ok(Number(codeMatch?.[1] ?? 0) >= 281);
    assert.match(read('src/engines/testingLabEngine.ts'), /TESTING_LAB_VERSION\s*=\s*APP_BUILD_INFO\.versionName/);
    assert.ok(read('RELEASE_NOTES.md').startsWith(`# REA v${pkg.version}`));
    assert.match(read('RELEASE_NOTES.md'), /NO-GO/);
  });
});
