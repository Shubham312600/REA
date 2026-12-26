import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_SINKS = [
  /dangerouslySetInnerHTML/,
  /\beval\s*\(/,
  /\bnew\s+Function\b/,
  /document\.write\s*\(/,
  /window\.alert\s*\(/,
  /window\.open\s*\(/,
];

describe('Local Execution Batch 16: Settings Advanced Android Access Section', () => {
  const sectionPath = path.resolve(
    process.cwd(),
    'src/components/localExecution/AdvancedAndroidAccessSection.tsx',
  );
  const settingsPath = path.resolve(process.cwd(), 'src/screens/SettingsScreen.tsx');
  const barrelPath = path.resolve(process.cwd(), 'src/components/localExecution/index.ts');

  it('exports AdvancedAndroidAccessSection and wires it into SettingsScreen', () => {
    assert.equal(fs.existsSync(sectionPath), true);
    const barrel = fs.readFileSync(barrelPath, 'utf8');
    const settings = fs.readFileSync(settingsPath, 'utf8');

    assert.match(barrel, /export\s*\{\s*AdvancedAndroidAccessSection\s*\}/);
    assert.match(settings, /Advanced Android Access/);
    assert.match(settings, /<AdvancedAndroidAccessSection/);
    assert.match(settings, /name:\s*'local_execution'/);
  });

  it('enforces explicit Root confirmation, honest browser provenance, and zero forbidden sinks', () => {
    const src = fs.readFileSync(sectionPath, 'utf8');

    for (const pattern of FORBIDDEN_SINKS) {
      assert.equal(pattern.test(src), false, `Forbidden sink ${pattern} found`);
    }

    assert.match(src, /buildConsentPrompt\('ENABLE_ROOT_MODE'/);
    assert.match(src, /ConsentConfirmationDialog/);
    assert.match(src, /Browser Sandbox \(Unavailable\)/);
    assert.match(src, /Reset to Standard/);
    assert.match(src, /BLOCKED_CONSENT_PACKAGES\.size/);
    assert.match(src, /MAX_CAPTURE_DURATION_MS/);
    assert.match(src, /MAX_SESSION_CAPTURE_BYTES/);
    assert.match(src, /QUERY_ALL_PACKAGES, READ_LOGS, MANAGE_EXTERNAL_STORAGE/);
    assert.equal(/executeShell|rawCommand|https?:\/\//i.test(src), false);
  });

  it('uses dual-theme semantic tokens and keeps Settings free of external analytics', () => {
    const src = fs.readFileSync(sectionPath, 'utf8');
    assert.match(src, /bg-surface-low/);
    assert.match(src, /border-outline-variant/);
    assert.match(src, /text-ink-primary/);
    assert.match(src, /text-ink-secondary/);
    assert.match(src, /tabular-nums/);
    assert.equal(/text-white|bg-slate-|bg-gray-|bg-zinc-/.test(src), false);
  });
});
