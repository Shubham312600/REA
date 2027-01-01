import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { APP_BUILD_INFO } from '../core/security';
import { inspectCapabilities, inspectPermissionAudit } from '../core/capabilities';
import { TESTING_LAB_VERSION } from './testingLabEngine';

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.test.ts') && !entry.endsWith('.test.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('Batch 6: Performance, Accessibility, Documentation & v1.30.0 Release Readiness', () => {
  it('maintains version parity across package.json, APP_BUILD_INFO, Testing Lab, and docs', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const releaseNotes = readFileSync('RELEASE_NOTES.md', 'utf8');
    const archDoc = readFileSync('docs/ARCHITECTURE.md', 'utf8');
    const androidDoc = readFileSync('docs/ANDROID_APK_BUILD_AND_SIGNING.md', 'utf8');

    assert.equal(pkg.version, '2.1.47');
    assert.equal(APP_BUILD_INFO.versionName, pkg.version);
    assert.equal(APP_BUILD_INFO.versionCode, 274);
    assert.equal(TESTING_LAB_VERSION, pkg.version);

    assert.match(releaseNotes, /# REA v2\.1\.47/);
    assert.match(releaseNotes, /`2\.1\.47`/);
    assert.match(releaseNotes, /`versionCode: 274`/);
    assert.match(releaseNotes, /`v2\.1\.47`/);
    assert.match(archDoc, /2\.1\.47/);
    assert.match(archDoc, /versionCode: 274/);
    assert.match(androidDoc, /2\.1\.47/);
    assert.match(androidDoc, /versionCode 274/);
  });

  it('keeps index.html metadata synced with metadata.json and free of external scripts', () => {
    const metadata = JSON.parse(readFileSync('metadata.json', 'utf8')) as {
      name: string;
      description: string;
    };
    const html = readFileSync('index.html', 'utf8');

    assert.ok(html.includes(`<title>${metadata.name}</title>`));
    assert.ok(html.includes(`content="${metadata.description}"`));
    assert.ok(html.includes(`property="og:title" content="${metadata.name}"`));
    assert.ok(html.includes(`property="og:description" content="${metadata.description}"`));
    assert.equal(/<script[^>]+src=["']https?:\/\//i.test(html), false);
  });

  it('verifies production source code contains zero unsafe DOM/code sinks or test imports', () => {
    const files = collectSourceFiles('src');
    assert.ok(files.length >= 20);

    const forbiddenPatterns: { label: string; regex: RegExp }[] = [
      { label: 'eval(', regex: /\beval\s*\(/ },
      { label: 'new Function', regex: /\bnew\s+Function\s*\(/ },
      { label: 'dangerouslySetInnerHTML', regex: /dangerouslySetInnerHTML/ },
      { label: 'document.write', regex: /document\.write\s*\(/ },
      { label: 'test file import', regex: /from\s+['"][^'"]*\.test['"]/ },
    ];

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const { label, regex } of forbiddenPatterns) {
        assert.equal(regex.test(content), false, `Forbidden ${label} found in ${file}`);
      }
    }
  });

  it('verifies lazy-loaded route shell, accessibility hooks, and honest capability audits', () => {
    const appSrc = readFileSync('src/App.tsx', 'utf8');
    const cssSrc = readFileSync('src/index.css', 'utf8');
    const diagSrc = readFileSync('src/screens/DiagnosticsScreen.tsx', 'utf8');

    assert.match(appSrc, /lazy\(/);
    assert.match(appSrc, /<Suspense\b/);
    assert.match(appSrc, /href="#main-content"/);
    assert.match(appSrc, /id="main-content"/);
    assert.match(cssSrc, /:focus-visible/);
    assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/);
    assert.match(diagSrc, /role="tablist"/);
    assert.match(diagSrc, /role="tabpanel"/);
    assert.match(diagSrc, /ArrowRight/);
    assert.match(diagSrc, /ArrowLeft/);

    const caps = inspectCapabilities();
    for (const c of caps) {
      assert.ok(c.readinessStatus, `Missing readinessStatus for ${c.id}`);
      assert.ok(c.platform && c.platform.length > 0, `Missing platform for ${c.id}`);
      assert.ok(c.limitations && c.limitations.length > 0, `Missing limitations for ${c.id}`);
      assert.ok(c.evidence && c.evidence.length > 0, `Missing evidence for ${c.id}`);
    }

    const perms = inspectPermissionAudit();
    assert.ok(perms.every((p) => p.isRequested === false));
  });
});
