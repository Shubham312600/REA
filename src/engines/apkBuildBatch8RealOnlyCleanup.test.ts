import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

describe('APK Build Batch 8: Real-Only Cleanup — Zero Demo Toggles or Fake Data', () => {
  it('removes sandbox demo toggle, synthetic probes, and fake JWTs from RuntimeMonitorScreen', () => {
    const src = readFileSync('src/screens/RuntimeMonitorScreen.tsx', 'utf8');
    assert.equal(src.includes('demoModeEnabled'), false);
    assert.equal(src.includes('Enable Sandbox Demo Mode'), false);
    assert.equal(src.includes('sandbox-self-test-demo'), false);
    assert.equal(src.includes('triggerBurstOverload'), false);
    assert.equal(src.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(src.includes('api.example.invalid'), false);
  });

  it('removes hardcoded fake JWT and sk-test API-key strings from DiagnosticsScreen runtime UI', () => {
    const src = readFileSync('src/screens/DiagnosticsScreen.tsx', 'utf8');
    assert.equal(src.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(src.includes('sk-test-secret123'), false);
    assert.equal(src.includes('handleSelfCheck'), false);
    assert.equal(src.includes('RedactionSelfCheck'), false);
  });

  it('removes static placeholder options/tabs and simulated input fallback from ReconstructedPreviewScreen', () => {
    const src = readFileSync('src/screens/ReconstructedPreviewScreen.tsx', 'utf8');
    assert.equal(src.includes('Option 1 (static placeholder)'), false);
    assert.equal(src.includes("['Tab 1', 'Tab 2', 'Tab 3']"), false);
    assert.equal(src.includes("'Simulated input'"), false);
  });

  it('removes fabricated fallback sample artifacts from CodeEditorScreen', () => {
    const src = readFileSync('src/screens/CodeEditorScreen.tsx', 'utf8');
    assert.equal(src.includes('assets/inspector_notes.json'), false);
    assert.equal(src.includes('rebuildDeferredToPart14'), false);
    assert.equal(src.includes('// READ-ONLY ARTIFACT: classes.dex'), false);
  });

  it('strips internal public/assets/aistudio attachments during production Vite builds', () => {
    const viteCfg = readFileSync('vite.config.ts', 'utf8');
    assert.match(viteCfg, /stripInternalAssetsPlugin/);
    assert.match(viteCfg, /'dist', 'assets', 'aistudio'/);
  });
});
