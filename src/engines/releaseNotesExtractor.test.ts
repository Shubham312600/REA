import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  DEFAULT_SAFE_MAX_CHARS,
  GITHUB_RELEASE_BODY_MAX_CHARS,
  extractReleaseNotesSection,
} from '../../scripts/extract-release-notes.mjs';

describe('Release Notes Extractor (GitHub Release 125k Limit Guard)', () => {
  it('extracts only the requested tag section and stays well under GitHub 125k limit', () => {
    const sample = [
      '# REA v2.0.100 (`versionCode: 202`, tag `v2.0.100`)',
      '- Fixed release body limit.',
      '',
      '# REA v2.0.99 (`versionCode: 201`, tag `v2.0.99`)',
      '- Older entry that must not bloat v2.0.100.',
    ].join('\n');

    const extracted = extractReleaseNotesSection(sample, 'v2.0.100');
    assert.ok(extracted.includes('# REA v2.0.100'));
    assert.ok(extracted.includes('Fixed release body limit.'));
    assert.equal(extracted.includes('# REA v2.0.99'), false);
    assert.ok(extracted.includes('RELEASE_NOTES.md'));

    // Real cumulative RELEASE_NOTES.md check
    const realNotes = fs.readFileSync('RELEASE_NOTES.md', 'utf8');
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };
    const realSection = extractReleaseNotesSection(realNotes, `v${pkg.version}`);
    assert.ok(realSection.includes(`# REA v${pkg.version}`));
    assert.ok(realSection.length < GITHUB_RELEASE_BODY_MAX_CHARS);
    assert.ok(realSection.length <= DEFAULT_SAFE_MAX_CHARS);
  });

  it('falls back to the topmost section when tag is absent and enforces hard character cap', () => {
    const huge = `# REA v9.9.9\n${'x'.repeat(160_000)}\n\n# REA v9.9.8\n- older`;
    const capped = extractReleaseNotesSection(huge, 'v0.0.0');
    assert.ok(capped.includes('# REA v9.9.9'));
    assert.equal(capped.includes('# REA v9.9.8'), false);
    assert.ok(capped.includes('truncated'));
    assert.ok(capped.length <= DEFAULT_SAFE_MAX_CHARS);
  });

  it('wires scripts/extract-release-notes.mjs into android-apk.yml instead of raw RELEASE_NOTES.md', () => {
    const wf = fs.readFileSync('.github/workflows/android-apk.yml', 'utf8');
    assert.ok(wf.includes('node scripts/extract-release-notes.mjs'));
    assert.ok(wf.includes('--notes-file "$NOTES_FILE"'));
    assert.equal(wf.includes('--notes-file RELEASE_NOTES.md'), false);
  });
});
