import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/core/accessibilityPreferences.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { parseAccessibilityPreferences } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

test('defaults safely when preferences are absent or malformed', () => {
  for (const raw of [null, '', '{', 'null', '42']) {
    assert.deepEqual(parseAccessibilityPreferences(raw), { highContrast: false, reduceMotion: false });
  }
});

test('restores only boolean true preferences', () => {
  assert.deepEqual(parseAccessibilityPreferences('{"highContrast":true,"reduceMotion":true}'), { highContrast: true, reduceMotion: true });
  assert.deepEqual(parseAccessibilityPreferences('{"highContrast":"true","reduceMotion":1}'), { highContrast: false, reduceMotion: false });
});
