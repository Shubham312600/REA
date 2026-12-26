import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const COMPONENT_FILES = [
  'ExecutionModeSelector.tsx',
  'ShizukuStatusPanel.tsx',
  'CapabilityMatrixPanel.tsx',
  'PreflightSummaryCard.tsx',
  'TargetAppBindingCard.tsx',
  'AccessibilityStatusPanel.tsx',
  'ScreenCaptureControlBar.tsx',
  'SessionTimelinePanel.tsx',
  'RedactedLogViewer.tsx',
  'ConsentConfirmationDialog.tsx',
  'index.ts',
];

const FORBIDDEN_SINKS = [
  /dangerouslySetInnerHTML/,
  /\beval\s*\(/,
  /\bnew\s+Function\b/,
  /document\.write\s*\(/,
  /window\.alert\s*\(/,
  /window\.open\s*\(/,
];

describe('Local Execution UI Screen & 10 Components (Batch 15)', () => {
  const compDir = path.resolve(process.cwd(), 'src/components/localExecution');
  const screenPath = path.resolve(process.cwd(), 'src/screens/LocalExecutionScreen.tsx');
  const appPath = path.resolve(process.cwd(), 'src/App.tsx');
  const statePath = path.resolve(process.cwd(), 'src/state/AppStateContext.tsx');
  const workspacePath = path.resolve(process.cwd(), 'src/screens/WorkspaceScreen.tsx');

  it('stages all 10 components, barrel export, and LocalExecutionScreen', () => {
    for (const file of COMPONENT_FILES) {
      const fullPath = path.join(compDir, file);
      assert.equal(fs.existsSync(fullPath), true, `Missing component file: ${file}`);
    }
    assert.equal(fs.existsSync(screenPath), true, 'Missing LocalExecutionScreen.tsx');

    const barrel = fs.readFileSync(path.join(compDir, 'index.ts'), 'utf8');
    for (const file of COMPONENT_FILES.filter((f) => f.endsWith('.tsx'))) {
      const exportName = file.replace(/\.tsx$/, '');
      assert.match(barrel, new RegExp(`export\\s*\\{\\s*${exportName}\\s*\\}`));
    }
  });

  it('contains zero forbidden sinks, hardcoded secrets, or shell execution fields', () => {
    const targets = [
      ...COMPONENT_FILES.map((f) => path.join(compDir, f)),
      screenPath,
    ];
    for (const target of targets) {
      const content = fs.readFileSync(target, 'utf8');
      for (const pattern of FORBIDDEN_SINKS) {
        assert.equal(
          pattern.test(content),
          false,
          `Forbidden sink ${pattern} found in ${path.basename(target)}`,
        );
      }
      assert.equal(/executeShell|rawCommand|pairingCode|rootPassword/i.test(content), false);
    }
  });

  it('uses dual-theme semantic tokens and honest browser-sandbox provenance', () => {
    const screen = fs.readFileSync(screenPath, 'utf8');
    assert.match(screen, /bg-canvas/);
    assert.match(screen, /bg-surface-low/);
    assert.match(screen, /border-outline-variant/);
    assert.match(screen, /text-ink-primary/);
    assert.match(screen, /UNAVAILABLE/);
    assert.match(screen, /Browser Sandbox/);
    assert.match(screen, /ConsentConfirmationDialog/);

    const dialog = fs.readFileSync(path.join(compDir, 'ConsentConfirmationDialog.tsx'), 'utf8');
    assert.match(dialog, /role="dialog"/);
    assert.match(dialog, /aria-modal="true"/);
    assert.match(dialog, /Escape/);
    assert.match(dialog, /requiredPhrase/);
  });

  it('wires local_execution route in AppStateContext, App, and WorkspaceScreen', () => {
    const stateCtx = fs.readFileSync(statePath, 'utf8');
    const app = fs.readFileSync(appPath, 'utf8');
    const workspace = fs.readFileSync(workspacePath, 'utf8');

    assert.match(stateCtx, /name:\s*'local_execution'/);
    assert.match(app, /case\s*'local_execution':/);
    assert.match(app, /LocalExecutionScreen/);
    assert.match(workspace, /Open Local Execution/);
    assert.match(workspace, /name:\s*'local_execution'/);
  });

  it('supports clearLogs on LocalExecutionSessionStore without wiping active session', async () => {
    const { createLocalExecutionStoreForTesting } = await import('../executionSessionStore');
    const store = createLocalExecutionStoreForTesting();
    store.startSession({ sessionId: 'ui_log_clear_test', mode: 'STANDARD' });
    store.appendLog({ level: 'I', tag: 'UI', message: 'hello', evidenceType: 'OBSERVED_DEVICE' });
    assert.equal(store.getSnapshot().logs.length, 1);
    assert.equal(store.getSnapshot().timeline.length, 1);

    store.clearLogs();
    assert.equal(store.getSnapshot().logs.length, 0);
    assert.equal(store.getSnapshot().bufferStats.droppedLogs, 0);
    assert.equal(store.getSnapshot().timeline.length, 1);
    assert.equal(store.hasActiveSession(), true);
  });
});
