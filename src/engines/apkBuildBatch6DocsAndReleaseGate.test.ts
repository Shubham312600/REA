import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { APP_BUILD_INFO } from '../core/security';
import { TESTING_LAB_VERSION } from './testingLabEngine';

describe('Batch 6 — Docs Sync (apkBuild/) & Final In-Repo Release Gate', () => {
  it('replaces all stale src/features/build/ and src/components/build/ paths in the roadmap', () => {
    const roadmap = readFileSync('docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md', 'utf8');
    assert.doesNotMatch(roadmap, /src\/features\/build\//);
    assert.doesNotMatch(roadmap, /src\/components\/build\//);
    assert.match(roadmap, /src\/features\/apkBuild\//);
    assert.match(roadmap, /src\/components\/apkBuild\//);
    assert.match(roadmap, /Post-Audit Execution Batches \(1–6/);
  });

  it('confirms all Post-Audit Batch 1–5 deliverables exist and audit reflects truthful NO-GO status', () => {
    const requiredFiles = [
      'server/rebuild/artifactStore.ts',
      'server/rebuild/stageExecutor.ts',
      'server/rebuild/hostServer.ts',
      'native/android/plugins/ReaApkBuilderPlugin.kt',
      'native/android/plugins/ReaCapabilitiesPlugin.kt',
      'src/features/apkBuild/buildPersistenceStore.ts',
      'src/features/apkBuild/nativeApkBuildBridge.ts',
      'src/features/apkBuild/buildExecutionBridge.ts',
      'src/components/apkBuild/BuildStudioPanel.tsx',
      'src/components/apkBuild/EphemeralSigningPromptModal.tsx',
      'src/components/apkBuild/HostWorkerSessionModal.tsx',
      'server/multiAgent/buildRepairLoop.ts',
    ];
    for (const file of requiredFiles) {
      assert.equal(existsSync(file), true, `Missing required deliverable: ${file}`);
    }

    const audit = readFileSync('docs/REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md', 'utf8');
    assert.match(audit, /NO-GO/);
    assert.match(audit, /ReaApkBuilderPlugin\.kt/);
    assert.match(audit, /buildRepairLoop\.ts/);
    assert.match(audit, /buildExecutionBridge\.ts/);
    assert.doesNotMatch(audit, /On-Device APK Compiler .*Not implemented/i);
  });

  it('maintains strict version parity on v2.1.23 / versionCode 250 across code, locks, and docs', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    assert.equal(existsSync('bun.lock'), true);
    if (existsSync('package-lock.json')) {
      const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
        version: string;
        packages?: { ''?: { version?: string } };
      };
      assert.equal(lock.version, '2.1.23');
      assert.equal(lock.packages?.['']?.version, '2.1.23');
    }
    const releaseNotes = readFileSync('RELEASE_NOTES.md', 'utf8');
    const matrix = readFileSync('docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md', 'utf8');
    const checklist = readFileSync('docs/RELEASE_CHECKLIST.md', 'utf8');

    assert.equal(pkg.version, '2.1.23');
    assert.equal(APP_BUILD_INFO.versionName, '2.1.23');
    assert.equal(APP_BUILD_INFO.versionCode, 250);
    assert.equal(TESTING_LAB_VERSION, '2.1.23');
    assert.match(releaseNotes, /^# REA v2\.1\.23/);
    assert.match(releaseNotes, /NO-GO/);
    assert.match(matrix, /`2\.1\.23`\s*\/\s*`250`/);
    assert.match(checklist, /2\.1\.23/);
    assert.match(checklist, /250/);
  });
});
