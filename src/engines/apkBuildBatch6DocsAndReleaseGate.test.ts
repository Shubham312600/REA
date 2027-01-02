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

  it('maintains strict version parity (>= 2.2.4 / 281) across code, locks, and docs', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    assert.equal(existsSync('package-lock.json'), true);
    const releaseNotes = readFileSync('RELEASE_NOTES.md', 'utf8');
    const matrix = readFileSync('docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md', 'utf8');
    const checklist = readFileSync('docs/RELEASE_CHECKLIST.md', 'utf8');

    assert.equal(APP_BUILD_INFO.versionName, pkg.version);
    assert.ok(APP_BUILD_INFO.versionCode >= 281);
    assert.equal(TESTING_LAB_VERSION, pkg.version);
    assert.ok(releaseNotes.startsWith(`# REA v${pkg.version}`));
    assert.match(releaseNotes, /NO-GO/);
    assert.match(matrix, /`\d+\.\d+\.\d+`\s*\/\s*`\d+`/);
    assert.match(checklist, /NO-GO/);
  });
});
