import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import type { DecompilerProjectData, WorkingCopyRevision } from '../core/models';
import {
  DEFAULT_GITHUB_EXPORT_OPTIONS,
  buildGitHubExportBundle,
  type GitHubExportExtras,
} from '../features/github/githubExportBuilder';

describe('Expanded Git export bundle (Batch 1)', () => {
  it('includes res/ mirror, redacted text assets, native ELF & SQLite reports, APK analysis summary, CI workflow, and completeness checklist', () => {
    const decompiled: DecompilerProjectData = {
      job: {
        jobId: 'job-exp-1',
        projectId: 'proj-exp',
        cacheKey: 'k-exp',
        providerId: 'local',
        providerVersion: '1.0',
        extractionVersion: 1,
        activeMappingSha256: null,
        status: 'COMPLETED',
        completedAtEpochMs: 1_700_000_000_000,
        totalDexCount: 1,
        totalClassCount: 1,
        decompiledClassCount: 1,
        totalMethodCount: 2,
        decodedResourceCount: 2,
        cacheHit: false,
        warnings: [],
      },
      classes: [
        {
          classId: 'c1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/example/full/App;',
          packageName: 'com.example.full',
          simpleName: 'App',
          effectiveDisplayName: 'App',
          superClassDescriptor: 'Landroid/app/Application;',
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: false,
          isObfuscated: false,
          javaLikeCode: 'public class App {}',
          smaliCode: '.class public Lcom/example/full/App;',
          warnings: [],
        },
      ],
      resources: [
        {
          resourceIdHex: '0x7f010001',
          type: 'string',
          name: 'app_name',
          qualifier: 'default',
          value: 'FullApp',
          isFilePath: false,
        },
      ],
      xmlDocuments: [
        {
          path: 'AndroidManifest.xml',
          content: '<manifest package="com.example.full" />',
          type: 'MANIFEST',
        },
        {
          path: 'res/layout/activity_main.xml',
          content: '<LinearLayout />',
          type: 'LAYOUT',
        },
      ],
      dexVersions: [
        { dexFileName: 'classes.dex', version: '035', classCount: 1, methodCount: 2, stringCount: 1, warnings: [] },
      ],
    };

    const revisions: WorkingCopyRevision[] = [
      {
        revisionId: 'r1',
        projectId: 'proj-exp',
        artifactId: 'file:res/layout/activity_main.xml',
        artifactPath: 'res/layout/activity_main.xml',
        format: 'DECODED_XML',
        workingRevisionNumber: 1,
        parentRevisionId: null,
        restoredFromRevisionId: null,
        changeType: 'EDIT',
        timestampEpochMs: 1_700_000_001_000,
        originalSha256: 'aa',
        contentSha256: 'bb',
        byteSize: 28,
        content: '<LinearLayout tag="edited" />',
        validationStatus: 'VALID',
        diagnosticsCount: 0,
        note: 'Overlay layout edit',
      },
    ];

    const extras: GitHubExportExtras = {
      textAssets: [
        {
          archivePath: 'assets/config.json',
          content: '{"api_key":"super_secret_token_value_123","featureFlag":true}',
          byteSize: 60,
        },
        {
          archivePath: '../evil/escape.txt',
          content: 'should still sanitize safely',
          byteSize: 28,
        },
      ],
      skippedAssets: [{ path: 'assets/hero.png', reason: 'Binary asset' }],
      nativeReports: [
        {
          archivePath: 'lib/arm64-v8a/libnative.so',
          abi: 'arm64-v8a',
          byteSize: 24576,
          sha256Hex: 'deadbeef',
          parseStatus: 'PARSED',
          elfClass: 'ELF64',
          machine: 'AArch64 / ARM64 (EM_AARCH64)',
          soname: 'libnative.so',
          hasRelro: true,
          hasExecutableStack: false,
          neededLibraries: ['libc.so'],
          exportedSymbols: ['Java_com_example_full_Native_init'],
          importedSymbols: ['malloc'],
          warnings: [],
        },
      ],
      databaseReports: [
        {
          archivePath: 'assets/cache.db',
          byteSize: 16384,
          sha256Hex: 'cafebabe',
          parseStatus: 'PARSED',
          pageSize: 4096,
          textEncoding: 'UTF-8',
          redactedFieldCount: 1,
          tables: [
            {
              name: 'notes',
              sql: 'CREATE TABLE notes (id INTEGER, body TEXT)',
              columns: [
                { name: 'id', declaredType: 'INTEGER' },
                { name: 'body', declaredType: 'TEXT' },
              ],
              sampleRows: [{ id: 1, body: 'hello' }],
            },
          ],
          warnings: [],
        },
      ],
      analysisSummary: {
        packageName: 'com.example.full',
        token: 'ghp_1234567890abcdefghij123456',
      },
    };

    const bundle = buildGitHubExportBundle(
      {
        id: 'proj-exp',
        name: 'FullApp',
        packageNameHint: 'com.example.full',
        versionName: '1.2.3',
        versionCode: 42,
      },
      decompiled,
      revisions,
      DEFAULT_GITHUB_EXPORT_OPTIONS,
      extras,
    );

    const byPath = new Map(bundle.files.map((f) => [f.path, f]));

    // res/ mirror has overlaid edit applied
    assert.equal(byPath.get('res/layout/activity_main.xml')?.content, '<LinearLayout tag="edited" />');
    assert.equal(byPath.get('xml/res/layout/activity_main.xml')?.content, '<LinearLayout tag="edited" />');

    // Text asset present & redacted; traversal path normalized safely
    const configAsset = byPath.get('assets/config.json')?.content ?? '';
    assert.ok(configAsset.includes('featureFlag'));
    assert.ok(!configAsset.includes('super_secret_token_value_123'));
    assert.ok(!bundle.files.some((f) => f.path.includes('..')));

    // Native ELF report + index present
    assert.ok(byPath.has('reports/native-libs/arm64-v8a/libnative.so.json'));
    assert.ok(byPath.has('reports/native-libs/index.json'));

    // Database report + index present
    assert.ok(byPath.has('reports/databases/assets__cache.db.json'));
    assert.ok(byPath.has('reports/databases/index.json'));

    // APK analysis summary redacted
    const summaryText = byPath.get('reports/apk-analysis-summary.json')?.content ?? '';
    assert.ok(summaryText.includes('com.example.full'));
    assert.ok(!summaryText.includes('ghp_1234567890'));

    // CI workflow & runnable verification script present
    assert.ok(byPath.has('.github/workflows/verify-export.yml'));
    assert.ok(byPath.has('scripts/verify-export.mjs'));

    // README & manifest contain honest checklist
    const readme = byPath.get('README.md')?.content ?? '';
    assert.match(readme, /Export Completeness Checklist/);
    assert.match(readme, /not original Kotlin\/Java source/i);
    assert.ok(bundle.checklist.some((c) => c.label.includes('Database exports') && c.status === 'summary_only'));
    assert.ok(bundle.checklist.some((c) => c.label.includes('Native libraries') && c.status === 'summary_only'));

    // Execute generated scripts/verify-export.mjs in a temp directory!
    const tmp = mkdtempSync(join(tmpdir(), 'rea-export-verify-'));
    try {
      for (const file of bundle.files) {
        const dest = join(tmp, file.path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, file.content, 'utf8');
      }
      const stdout = execFileSync(process.execPath, ['scripts/verify-export.mjs'], {
        cwd: tmp,
        encoding: 'utf8',
      });
      assert.match(stdout, /Verified export for "FullApp"/);
      assert.match(stdout, /0 finding\(s\)/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
