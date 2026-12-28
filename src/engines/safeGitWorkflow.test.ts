import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GIT_WORKFLOW_LABELS,
  GIT_WORKFLOW_STATES,
  buildSafeTaskBranchName,
  buildUnifiedDiff,
  canTransitionGitWorkflow,
  inspectPatchSafety,
  planSafeRollback,
  validateSafePatchPath,
} from '../features/git/safeGitWorkflow.ts';
import {
  buildWorkspaceChangesetPreview,
  createTaskBranchFromWorkspace,
  rollbackWorkspaceChanges,
  type ClonedRepoWorkspace,
} from '../../server/gitService.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import type { CodeChangesetRecord } from '../features/ai/multiAgent/types.ts';

function makeWorkspace(): ClonedRepoWorkspace {
  const baseContent = 'export const version = "1.0.0";\nexport const ok = true;\n';
  const deleteContent = 'old unused helper\n';
  return {
    repoKey: 'github:acme/rea@main',
    provider: 'github',
    owner: 'acme',
    repo: 'rea',
    fullName: 'acme/rea',
    branch: 'main',
    baseBranch: 'main',
    remoteUrl: 'https://github.com/acme/rea',
    headCommitSha: 'abcdef1234567890abcdef1234567890abcdef12',
    clonedAt: '2026-12-28T00:00:00.000Z',
    lastPulledAt: '2026-12-28T00:00:00.000Z',
    totalFilesAvailable: 2,
    skippedBinaryOrLarge: 0,
    truncated: false,
    totalBytes: baseContent.length + deleteContent.length,
    files: new Map([
      [
        'src/version.ts',
        {
          path: 'src/version.ts',
          content: baseContent,
          byteSize: baseContent.length,
          remoteSha: '1111111',
          dirty: false,
          conflict: false,
        },
      ],
      [
        'src/old.ts',
        {
          path: 'src/old.ts',
          content: deleteContent,
          byteSize: deleteContent.length,
          remoteSha: '2222222',
          dirty: false,
          conflict: false,
        },
      ],
    ]),
    baseSnapshot: new Map([
      ['src/version.ts', { content: baseContent, remoteSha: '1111111' }],
      ['src/old.ts', { content: deleteContent, remoteSha: '2222222' }],
    ]),
    deletedPaths: new Set(),
    expiresAt: Date.now() + 60_000,
  };
}

describe('Batch 7: Safe GitHub & Code-Modification Hardening', () => {
  it('enforces all 12 spec workflow states, truthful labels, and strict transitions', () => {
    assert.equal(GIT_WORKFLOW_STATES.length, 12);
    assert.equal(canTransitionGitWorkflow('created', 'editing'), true);
    assert.equal(canTransitionGitWorkflow('editing', 'validation'), true);
    assert.equal(canTransitionGitWorkflow('validation', 'review'), true);
    assert.equal(canTransitionGitWorkflow('review', 'awaiting_approval'), true);
    assert.equal(canTransitionGitWorkflow('awaiting_approval', 'ready_to_push'), true);
    assert.equal(canTransitionGitWorkflow('ready_to_push', 'pushed'), true);

    // Must not allow skipping validation/review/approval
    assert.equal(canTransitionGitWorkflow('created', 'pushed'), false);
    assert.equal(canTransitionGitWorkflow('editing', 'pushed'), false);
    assert.equal(canTransitionGitWorkflow('review', 'pushed'), false);
    assert.equal(canTransitionGitWorkflow('rolled_back', 'editing'), false);

    // Truthful wording: never say "fixed"
    for (const state of GIT_WORKFLOW_STATES) {
      assert.ok(!/fixed/i.test(GIT_WORKFLOW_LABELS[state]));
    }
  });

  it('rejects traversal, .git writes, absolute paths, binaries, oversized files, and secrets', () => {
    assert.equal(validateSafePatchPath('../etc/passwd'), null);
    assert.equal(validateSafePatchPath('.git/config'), null);
    assert.equal(validateSafePatchPath('/absolute/path.ts'), null);
    assert.equal(validateSafePatchPath('C:\\Windows\\System32\\cmd.exe'), null);
    assert.equal(validateSafePatchPath('src/valid.ts'), 'src/valid.ts');

    const report = inspectPatchSafety([
      { path: '../evil.ts', action: 'add', afterContent: 'x' },
      { path: 'assets/logo.png', action: 'add', afterContent: 'not-really-png' },
      { path: 'src/nul.txt', action: 'add', afterContent: 'abc\0def' },
      { path: 'src/big.ts', action: 'add', afterContent: 'a'.repeat(600_000) },
      { path: 'src/leak.ts', action: 'add', afterContent: 'const key = "ghp_1234567890123456789012345678";' },
      { path: 'bun.lock', action: 'modify', beforeContent: '{}', afterContent: '{"a":1}' },
      { path: 'dist/app.min.js', action: 'modify', beforeContent: 'a', afterContent: 'b' },
      { path: 'src/old.ts', action: 'delete', beforeContent: 'old' },
    ]);

    assert.equal(report.safeToApply, false);
    assert.equal(report.requiresExtraApproval, true);
    const codes = new Set(report.findings.map((f) => f.code));
    assert.ok(codes.has('INVALID_PATH'));
    assert.ok(codes.has('BINARY_CHANGE'));
    assert.ok(codes.has('OVERSIZED_FILE'));
    assert.ok(codes.has('SECRET_DETECTED'));
    assert.ok(codes.has('LOCKFILE_CHANGE'));
    assert.ok(codes.has('GENERATED_FILE'));
    assert.ok(codes.has('DESTRUCTIVE_DELETE'));
  });

  it('generates secret-redacted unified diffs and isolates task branches without mutating base', async () => {
    const baseWs = makeWorkspace();
    const { taskWorkspace, taskBranch } = await createTaskBranchFromWorkspace({
      workspace: baseWs,
      taskId: 'TASK-42 Fix parser',
      createRemoteRef: false,
    });
    assert.equal(taskBranch, buildSafeTaskBranchName('TASK-42 Fix parser', 'main'));
    assert.notEqual(taskWorkspace.repoKey, baseWs.repoKey);

    // Edit only the task branch workspace
    taskWorkspace.files.set('src/version.ts', {
      path: 'src/version.ts',
      content: 'export const version = "1.0.1";\nexport const ok = true;\nexport const token = "ghp_abcdefghijklmnopqrstuvwxyz123456";\n',
      byteSize: 120,
      remoteSha: '1111111',
      dirty: true,
      conflict: false,
    });
    taskWorkspace.files.delete('src/old.ts');
    taskWorkspace.deletedPaths.add('src/old.ts');

    // Original base branch remains completely unchanged
    assert.equal(baseWs.files.get('src/version.ts')?.dirty, false);
    assert.ok(baseWs.files.has('src/old.ts'));

    const preview = buildWorkspaceChangesetPreview(taskWorkspace);
    assert.deepEqual(preview.modifiedPaths, ['src/version.ts']);
    assert.deepEqual(preview.deletedPaths, ['src/old.ts']);
    assert.ok(preview.unifiedDiff.includes('-export const version = "1.0.0";'));
    assert.ok(preview.unifiedDiff.includes('+export const version = "1.0.1";'));
    assert.ok(!preview.unifiedDiff.includes('ghp_abcdefghijklmnopqrstuvwxyz123456'));
    assert.equal(preview.safetyReport.safeToApply, false);
  });

  it('refuses rollback when files changed after changeset start and rolls back cleanly otherwise', () => {
    const ws = makeWorkspace();
    ws.files.set('src/version.ts', {
      path: 'src/version.ts',
      content: 'export const version = "1.0.2";\nexport const ok = true;\n',
      byteSize: 55,
      remoteSha: '1111111',
      dirty: true,
      conflict: false,
    });
    ws.files.set('src/added.ts', {
      path: 'src/added.ts',
      content: 'new file\n',
      byteSize: 9,
      remoteSha: '',
      dirty: true,
      conflict: false,
    });

    const preview = buildWorkspaceChangesetPreview(ws);

    // Simulate a post-task edit made by the user on src/version.ts
    const editedMap = new Map(ws.files);
    editedMap.set('src/version.ts', {
      ...editedMap.get('src/version.ts')!,
      content: 'export const version = "1.0.3-manual";\n',
    });
    const blockedPlan = planSafeRollback(editedMap, preview.snapshots);
    assert.equal(blockedPlan.canRollbackCleanly, false);
    assert.equal(blockedPlan.conflicts[0]?.path, 'src/version.ts');

    // Clean rollback restores original content and removes added file
    const rolled = rollbackWorkspaceChanges(ws, preview.snapshots);
    assert.equal(rolled.ok, true);
    assert.equal(ws.files.get('src/version.ts')?.content, 'export const version = "1.0.0";\nexport const ok = true;\n');
    assert.equal(ws.files.get('src/version.ts')?.dirty, false);
    assert.equal(ws.files.has('src/added.ts'), false);
  });

  it('persists and owner-isolates redacted code changesets in the store', async () => {
    const store = new InMemoryMultiAgentStore();
    const record: CodeChangesetRecord = {
      id: 'cs_test_1',
      ownerId: 'owner_a',
      projectId: 'proj_1',
      runId: null,
      taskId: 'task_1',
      repoKey: 'github:acme/rea@rea/main-task-1',
      provider: 'github',
      repository: 'acme/rea',
      baseBranch: 'main',
      taskBranch: 'rea/main-task-1',
      baseCommitSha: 'abcdef1234567890',
      status: 'review',
      filesChanged: [],
      unifiedDiff: '+const secret = "AIzaSyD123456789012345678901234567890123";',
      safetyReport: { safeToApply: true },
      validationSummary: {
        overall: 'passed',
        ranAt: '2026-12-28T01:00:00.000Z',
        checks: [{ name: 'typecheck', status: 'passed', durationMs: 1200, summary: '0 errors' }],
      },
      reviewerDecision: 'pending',
      reviewerNotes: null,
      approvalId: null,
      approvalStatus: 'none',
      pushedCommitSha: null,
      pushedCommitUrl: null,
      rollbackAvailable: true,
      rolledBackAt: null,
      createdAt: '2026-12-28T01:00:00.000Z',
      updatedAt: '2026-12-28T01:00:00.000Z',
    };

    const saved = await store.upsertCodeChangeset(record);
    assert.ok(!saved.unifiedDiff.includes('AIzaSyD123456789012345678901234567890123'));

    assert.equal(await store.getCodeChangeset('cs_test_1', 'owner_b'), null);
    assert.equal((await store.listCodeChangesets({ ownerId: 'owner_b' })).length, 0);
    assert.equal((await store.listCodeChangesets({ ownerId: 'owner_a' })).length, 1);
  });
});
