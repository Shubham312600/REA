import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  RepositoryIndexService,
  detectRepoLanguage,
  parseRepositoryFile,
  shouldIgnoreRepoPath,
} from '../../server/multiAgent/repoIntelligence/index.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { listOrderedMigrationFiles } from '../db/migrations.ts';

describe('Workforce Batch 4 — Multi-Language Parser & Safety Guards', () => {
  it('detects languages and extracts symbols/imports across TS, Kotlin, SQL, XML, JSON, Gradle, and Markdown', () => {
    assert.equal(detectRepoLanguage('src/App.tsx'), 'typescript');
    assert.equal(detectRepoLanguage('native/Main.kt'), 'kotlin');
    assert.equal(detectRepoLanguage('app/build.gradle.kts'), 'gradle');
    assert.equal(detectRepoLanguage('schema.sql'), 'sql');
    assert.equal(detectRepoLanguage('AndroidManifest.xml'), 'xml');
    assert.equal(detectRepoLanguage('package.json'), 'json');
    assert.equal(detectRepoLanguage('README.md'), 'markdown');

    const ts = parseRepositoryFile(
      'src/service.ts',
      `import { foo } from './foo';\nexport class WorkerService {}\nexport async function runTask() {}\nexport const apiKey = 'AIzaSyFakeSecret12345678901234567890';`,
    );
    assert.equal(ts.parseStatus, 'parsed');
    assert.ok(ts.imports.includes('./foo'));
    assert.ok(ts.symbols.some((s) => s.symbolName === 'WorkerService' && s.symbolKind === 'class'));
    assert.ok(ts.symbols.some((s) => s.symbolName === 'runTask' && s.symbolKind === 'function'));
    // Secret must be redacted from signature
    const apiKeySym = ts.symbols.find((s) => s.symbolName === 'apiKey');
    assert.ok(apiKeySym);
    assert.equal(apiKeySym.signature.includes('AIzaSyFakeSecret12345678901234567890'), false);

    const kt = parseRepositoryFile(
      'ReaPlugin.kt',
      `import com.getcapacitor.Plugin\nclass ReaPlugin : Plugin() {\n  fun checkHealth() {}\n}`,
    );
    assert.ok(kt.imports.includes('com.getcapacitor.Plugin'));
    assert.ok(kt.symbols.some((s) => s.symbolName === 'ReaPlugin' && s.symbolKind === 'class'));
    assert.ok(kt.symbols.some((s) => s.symbolName === 'checkHealth' && s.symbolKind === 'method'));

    const sql = parseRepositoryFile('011.sql', 'CREATE TABLE IF NOT EXISTS repository_indexes (id text);');
    assert.ok(sql.symbols.some((s) => s.symbolName === 'repository_indexes' && s.symbolKind === 'table'));

    const xml = parseRepositoryFile(
      'AndroidManifest.xml',
      '<manifest><uses-permission android:name="android.permission.INTERNET" /></manifest>',
    );
    assert.ok(xml.symbols.some((s) => s.symbolName === 'android.permission.INTERNET'));

    const gradle = parseRepositoryFile(
      'build.gradle.kts',
      `dependencies {\n  implementation("dev.rikka.shizuku:api:13.1.5")\n}`,
    );
    assert.ok(gradle.imports.includes('dev.rikka.shizuku:api:13.1.5'));

    const md = parseRepositoryFile('README.md', '# REA Studio\n## Architecture');
    assert.equal(md.symbols.length, 2);
  });

  it('discloses binary, unsupported, malformed JSON, and ignores sensitive/generated paths', () => {
    const bin = parseRepositoryFile('blob.ts', 'abc\0def');
    assert.equal(bin.parseStatus, 'skipped_binary');
    assert.ok(bin.disclosure);

    const unk = parseRepositoryFile('notes.xyz', 'hello');
    assert.equal(unk.parseStatus, 'unsupported');
    assert.ok(unk.disclosure);

    const badJson = parseRepositoryFile('broken.json', '{ invalid');
    assert.equal(badJson.parseStatus, 'partial');
    assert.ok(badJson.disclosure);

    assert.equal(shouldIgnoreRepoPath('node_modules/pkg/index.js'), true);
    assert.equal(shouldIgnoreRepoPath('.git/config'), true);
    assert.equal(shouldIgnoreRepoPath('signing/release.jks'), true);
    assert.equal(shouldIgnoreRepoPath('.env'), true);
    assert.equal(shouldIgnoreRepoPath('.env.example'), false);
    assert.equal(shouldIgnoreRepoPath('src/App.tsx'), false);
  });
});

describe('Workforce Batch 4 — Incremental Scanning, Search, Staleness & Migration 011', () => {
  it('re-parses only changed files, drops removed files, and enforces owner isolation', () => {
    const service = new RepositoryIndexService();
    const baseFiles = [
      { path: 'src/a.ts', content: 'export function alpha() {}' },
      { path: 'src/b.ts', content: 'export function beta() {}' },
      { path: 'node_modules/ignore.js', content: 'export const x = 1;' },
      { path: '../escape.ts', content: 'export const bad = 1;' },
      { path: 'src/huge.ts', content: 'x'.repeat(300_000) },
    ];

    const first = service.indexFiles({
      ownerId: 'owner_1',
      repoKey: 'github:org/repo',
      projectId: 'proj_1',
      baseRevision: 'sha_1',
      files: baseFiles,
    });

    assert.equal(first.index.indexRevision, 1);
    assert.equal(first.index.stats.indexedFiles, 2);
    assert.equal(first.index.stats.reparsedFiles, 2);
    assert.equal(first.index.stats.skippedIgnored, 2);
    assert.equal(first.index.stats.skippedOversized, 1);
    assert.equal(first.index.status, 'partial');

    // Second incremental scan: b.ts removed, a.ts unchanged, c.ts added
    const second = service.indexFiles({
      ownerId: 'owner_1',
      repoKey: 'github:org/repo',
      projectId: 'proj_1',
      baseRevision: 'sha_2',
      files: [
        { path: 'src/a.ts', content: 'export function alpha() {}' },
        { path: 'src/c.ts', content: 'export function gamma() {}' },
      ],
    });

    assert.equal(second.index.indexRevision, 2);
    assert.equal(second.index.stats.unchangedFiles, 1);
    assert.equal(second.index.stats.reparsedFiles, 1);
    assert.equal(second.index.stats.removedFiles, 1);
    assert.deepEqual(second.changedPaths, ['src/c.ts']);
    assert.deepEqual(second.removedPaths, ['src/b.ts']);

    // Owner isolation & search
    assert.equal(service.searchSymbols({ ownerId: 'owner_1', repoKey: 'github:org/repo', query: 'gamma' }).length, 1);
    assert.equal(service.searchSymbols({ ownerId: 'owner_1', repoKey: 'github:org/repo', query: 'beta' }).length, 0);
    assert.equal(service.searchSymbols({ ownerId: 'owner_2', repoKey: 'github:org/repo', query: 'gamma' }).length, 0);

    // Staleness tracking
    assert.equal(service.markStale('owner_1', 'github:org/repo', 'sha_3'), true);
    assert.equal(service.getIndex('owner_1', 'github:org/repo')?.status, 'stale');
  });

  it('registers migration 011 and exposes repoIndex on MultiAgentOrchestrator', () => {
    const files = listOrderedMigrationFiles();
    assert.ok(files.includes('011_repository_intelligence.sql'));
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'server/multiAgent/store/migrations/011_repository_intelligence.sql'),
      'utf8',
    );
    assert.match(sql, /CREATE TABLE IF NOT EXISTS repository_indexes/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS repository_symbols/);
    assert.match(sql, /Rollback guidance/);

    const orchestrator = new MultiAgentOrchestrator();
    assert.ok(orchestrator.repoIndex instanceof RepositoryIndexService);
  });
});
