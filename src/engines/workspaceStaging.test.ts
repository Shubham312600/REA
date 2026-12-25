import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserProvider } from '../core/providers';
import { ALLOWED_NATIVE_BRIDGE_COMMANDS } from '../core/nativeBridge';
import {
  buildCorruptionDiagnosis,
  buildProjectArtifactRelativePath,
  classifyPackageFormat,
  createEmptyWorkspaceManifest,
  planJournalRecovery,
  recordArtifactInManifest,
  sanitizeArtifactDisplayName,
  validateWorkspaceManifestSchema,
  validateWorkspaceRelativePath,
  type WorkspaceJournalEntry,
} from '../features/workspace/workspaceJournal';

describe('Phase 2 (P0-02 & P0-04): Native SAF Staging & Workspace Integrity/Recovery', () => {
  it('enforces safe canonical workspace relative paths and project boundary isolation', () => {
    const ok = validateWorkspaceRelativePath('projects/proj_1/artifacts/art_1_app.apk', 'proj_1');
    assert.equal(ok.ok, true);

    const badPaths = [
      '',
      '/etc/passwd',
      '\\windows\\system32\\cmd.exe',
      'C:/temp/app.apk',
      'projects/proj_1/../../secret.txt',
      'projects/proj_2/artifacts/art_1_app.apk', // Escapes proj_1 boundary
      'projects/proj_1/artifacts/bad\u0000name.apk',
      'projects/proj_1/artifacts/./app.apk',
    ];

    for (const p of badPaths) {
      const res = validateWorkspaceRelativePath(p, 'proj_1');
      assert.equal(res.ok, false, `Expected "${p}" to be rejected`);
      if (!res.ok) assert.equal(res.code, 'PATH_TRAVERSAL_REJECTED');
    }

    assert.equal(sanitizeArtifactDisplayName('../../evil name?.apk'), '._._evil_name_.apk');
    assert.equal(
      buildProjectArtifactRelativePath('proj_abc', 'art_1', 'demo app.apk'),
      'projects/proj_abc/artifacts/art_1_demo_app.apk',
    );
    assert.throws(() => buildProjectArtifactRelativePath('../bad', 'art_1', 'a.apk'));
  });

  it('validates workspace manifest schema and records verified artifacts', () => {
    const manifest = createEmptyWorkspaceManifest('2026-12-25T00:00:00.000Z');
    const updated = recordArtifactInManifest(manifest, {
      projectId: 'proj_a',
      artifactId: 'art_1',
      displayName: 'sample.apk',
      relativePath: 'projects/proj_a/artifacts/art_1_sample.apk',
      sizeBytes: 4096,
      sha256: 'a'.repeat(64),
      importedAt: '2026-12-25T00:00:00.000Z',
      stagingState: 'READY',
      integrity: 'VERIFIED',
    });

    const parsed = validateWorkspaceManifestSchema(updated);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.manifest.projects.proj_a.length, 1);
      assert.equal(parsed.manifest.projects.proj_a[0].sha256, 'a'.repeat(64));
    }

    const badSchema = validateWorkspaceManifestSchema({ schemaVersion: 99, projects: {} });
    assert.equal(badSchema.ok, false);
    if (!badSchema.ok) {
      assert.equal(badSchema.diagnosis.code, 'INVALID_WORKSPACE_SCHEMA');
      assert.equal(badSchema.diagnosis.recoveryAction, 'REIMPORT_SOURCE');
    }

    assert.equal(buildCorruptionDiagnosis('STALE_INDEX', 'stale').recoveryAction, 'REBUILD_DERIVED_INDEX');
    assert.equal(buildCorruptionDiagnosis('HASH_MISMATCH', 'mismatch').recoveryAction, 'INSPECT_QUARANTINE');
    assert.equal(buildCorruptionDiagnosis('STORAGE_EXHAUSTED', 'full').recoveryAction, 'FREE_STORAGE_AND_RETRY');
  });

  it('recovers unfinished journal entries safely without fabricating empty projects', () => {
    const expectedSha = 'b'.repeat(64);
    const entries: WorkspaceJournalEntry[] = [
      {
        operationId: 'op_durable',
        operationType: 'STAGE_IMPORT',
        projectId: 'p1',
        finalRelativePath: 'projects/p1/artifacts/a1.apk',
        lastStage: 'MANIFEST_COMMITTED',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      {
        operationId: 'op_complete',
        operationType: 'STAGE_IMPORT',
        projectId: 'p1',
        finalRelativePath: 'projects/p1/artifacts/a2.apk',
        expectedSha256: expectedSha,
        expectedSizeBytes: 1234,
        lastStage: 'RENAMED',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      {
        operationId: 'op_corrupt_final',
        operationType: 'STAGE_IMPORT',
        projectId: 'p1',
        finalRelativePath: 'projects/p1/artifacts/a3.apk',
        expectedSha256: expectedSha,
        expectedSizeBytes: 1234,
        lastStage: 'RENAMED',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      {
        operationId: 'op_partial_temp',
        operationType: 'STAGE_IMPORT',
        projectId: 'p1',
        tempRelativePath: 'temp/p1_a4.part',
        lastStage: 'STARTED',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      {
        operationId: 'op_missing',
        operationType: 'STAGE_IMPORT',
        projectId: 'p1',
        tempRelativePath: 'temp/p1_a5.part',
        lastStage: 'STARTED',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
    ];

    const actions = planJournalRecovery(entries, (path) => {
      if (path === 'projects/p1/artifacts/a2.apk') return { exists: true, sizeBytes: 1234, sha256: expectedSha };
      if (path === 'projects/p1/artifacts/a3.apk') return { exists: true, sizeBytes: 1234, sha256: 'c'.repeat(64) };
      if (path === 'temp/p1_a4.part') return { exists: true, sizeBytes: 512 };
      return { exists: false, sizeBytes: 0 };
    });

    assert.equal(actions[0].decision, 'ALREADY_DURABLE');
    assert.equal(actions[1].decision, 'COMPLETE');
    assert.equal(actions[2].decision, 'QUARANTINE_TEMP');
    assert.equal(actions[2].reasonCode, 'HASH_MISMATCH');
    assert.equal(actions[3].decision, 'QUARANTINE_TEMP');
    assert.equal(actions[3].reasonCode, 'PARTIAL_WRITE');
    assert.equal(actions[4].decision, 'MARK_FAILED');
    assert.equal(actions[4].reasonCode, 'MISSING_ARTIFACT');
  });

  it('classifies single APK vs split container formats truthfully', () => {
    assert.equal(classifyPackageFormat('app.apk').directlyInstallable, true);
    assert.equal(classifyPackageFormat('bundle.apks').requiresSplitExtraction, true);
    assert.equal(classifyPackageFormat('bundle.apks').directlyInstallable, false);
    assert.equal(classifyPackageFormat('game.xapk').requiresSplitExtraction, true);
    assert.equal(classifyPackageFormat('split.apkm').format, 'APKM');
    assert.equal(classifyPackageFormat('notes.txt').format, 'UNKNOWN');
    assert.equal(classifyPackageFormat('notes.txt').directlyInstallable, false);
  });

  it('browserProvider fails closed on workspace staging & recovery and bridge allowlist includes new commands', async () => {
    for (const cmd of [
      'WORKSPACE_STAGE_DOCUMENT',
      'WORKSPACE_CANCEL_STAGE',
      'WORKSPACE_RECOVER_JOURNAL',
      'WORKSPACE_LIST_QUARANTINE',
      'WORKSPACE_DELETE_PROJECT',
    ]) {
      assert.ok(ALLOWED_NATIVE_BRIDGE_COMMANDS.includes(cmd as never));
    }

    const calls = [
      browserProvider.stageDocument({ uri: 'content://a/1', projectId: 'p1', artifactId: 'a1' }),
      browserProvider.cancelStage('op_1'),
      browserProvider.recoverWorkspaceJournal(),
      browserProvider.listQuarantineEntries(),
      browserProvider.deleteProjectScoped('p1'),
    ];
    for (const p of calls) {
      const res = await p;
      assert.equal(res.ok, false);
      assert.equal(res.evidenceType, 'UNAVAILABLE');
      if (!res.ok) assert.equal(res.error.code, 'BRIDGE_UNAVAILABLE');
    }
  });

  it('verifies ReaWorkspacePlugin implements streaming stageDocument, dual-pass SHA-256, journal recovery, and quarantine safely', () => {
    const src = readFileSync(
      join(process.cwd(), 'native', 'android', 'plugins', 'ReaWorkspacePlugin.kt'),
      'utf8',
    );
    assert.match(src, /fun stageDocument\(/);
    assert.match(src, /fun cancelStage\(/);
    assert.match(src, /fun recoverWorkspaceJournal\(/);
    assert.match(src, /fun listQuarantineEntries\(/);
    assert.match(src, /fun deleteProjectScoped\(/);
    assert.match(src, /out\.fd\.sync\(\)/);
    assert.match(src, /computeSha256\(finalFile\)/);
    assert.match(src, /quarantineFile\(/);
    assert.equal(/Runtime\.getRuntime\(\)\.exec/.test(src), false);
    assert.equal(/\bProcessBuilder\b/.test(src), false);
  });
});
