import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApprovalService,
  computeArgumentsDigest,
  evaluateToolPolicy,
  redactToolArgumentsForDisplay,
  validateWorkingCopyPath,
} from '../features/ai/multiAgent/index.ts';

describe('Multi-Agent Batch 3: Tool Policy & Approval Service', () => {
  it('enforces autonomy levels 0, 1, 2, and 3 deterministically', () => {
    // Level 0 blocks even read-only tools
    const l0 = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: {},
      autonomyLevel: 0,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(l0.verdict, 'DENY');
    if (l0.verdict === 'DENY') assert.equal(l0.code, 'AUTONOMY_TOO_LOW');

    // Level 1 allows read-only tools, denies mutations
    const l1Read = evaluateToolPolicy({
      agentId: 'reviewer',
      toolName: 'read_manifest',
      arguments: {},
      autonomyLevel: 1,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(l1Read.verdict, 'ALLOW');

    const l1Edit = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'patch_working_copy_file',
      arguments: { artifactPath: 'res/layout/main.xml', artifactFormat: 'DECODED_XML' },
      autonomyLevel: 1,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l1Edit.verdict, 'DENY');

    // Level 2 allows safe working-copy edits, denies remote push/restore
    const l2Edit = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'patch_working_copy_file',
      arguments: { artifactPath: 'res/layout/main.xml', artifactFormat: 'DECODED_XML' },
      autonomyLevel: 2,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l2Edit.verdict, 'ALLOW');

    const l2Push = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'owner/repo' },
      autonomyLevel: 2,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l2Push.verdict, 'DENY');

    // Level 3 requires explicit approval for alwaysRequiresApproval tools
    const l3PushUnapproved = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'owner/repo' },
      autonomyLevel: 3,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l3PushUnapproved.verdict, 'REQUIRE_APPROVAL');

    const l3PushApproved = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'owner/repo' },
      autonomyLevel: 3,
      taskReadOnly: false,
      runProjectId: 'proj_1',
      approved: true,
    });
    assert.equal(l3PushApproved.verdict, 'ALLOW');
  });

  it('blocks task read-only violations, unknown/security agents, and cross-project scope', () => {
    const readOnlyTask = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'write_working_copy_file',
      arguments: { artifactPath: 'smali/a.smali', artifactFormat: 'SMALI' },
      autonomyLevel: 3,
      taskReadOnly: true,
      runProjectId: 'proj_1',
      approved: true,
    });
    assert.equal(readOnlyTask.verdict, 'DENY');
    if (readOnlyTask.verdict === 'DENY') assert.equal(readOnlyTask.code, 'TASK_READ_ONLY');

    const secAgent = evaluateToolPolicy({
      agentId: 'security',
      toolName: 'read_manifest',
      arguments: {},
      autonomyLevel: 3,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(secAgent.verdict, 'DENY');
    if (secAgent.verdict === 'DENY') assert.equal(secAgent.code, 'UNKNOWN_AGENT');

    const crossProject = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: { projectId: 'proj_other' },
      autonomyLevel: 2,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(crossProject.verdict, 'DENY');
    if (crossProject.verdict === 'DENY') assert.equal(crossProject.code, 'PROJECT_SCOPE_MISMATCH');

    const compareAllowed = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'compare_apk_projects',
      arguments: { projectId: 'proj_other' },
      autonomyLevel: 1,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(compareAllowed.verdict, 'ALLOW');
  });

  it('validates working-copy paths and editable formats strictly', () => {
    assert.equal(validateWorkingCopyPath('res/layout/activity_main.xml').ok, true);
    assert.equal(validateWorkingCopyPath('smali/com/example/App.smali').ok, true);
    assert.equal(validateWorkingCopyPath('../secrets.txt').ok, false);
    assert.equal(validateWorkingCopyPath('/etc/passwd').ok, false);
    assert.equal(validateWorkingCopyPath('.git/config').ok, false);
    assert.equal(validateWorkingCopyPath('META-INF/CERT.RSA').ok, false);
    assert.equal(validateWorkingCopyPath('classes.dex').ok, false);
    assert.equal(validateWorkingCopyPath('lib/arm64-v8a/libfoo.so').ok, false);

    const badFormat = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'write_working_copy_file',
      arguments: { artifactPath: 'src/Main.java', artifactFormat: 'JAVA_LIKE' },
      autonomyLevel: 2,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(badFormat.verdict, 'DENY');
    if (badFormat.verdict === 'DENY') assert.equal(badFormat.code, 'UNSUPPORTED_FORMAT');
  });

  it('produces deterministic SHA-256 digests and redacts secrets in approval display', async () => {
    const d1 = await computeArgumentsDigest('git_push_changes', { b: 2, a: 1 });
    const d2 = await computeArgumentsDigest('git_push_changes', { a: 1, b: 2 });
    const d3 = await computeArgumentsDigest('git_push_changes', { a: 1, b: 3 });
    assert.equal(d1, d2);
    assert.notEqual(d1, d3);

    const redacted = redactToolArgumentsForDisplay({
      repoKey: 'owner/repo',
      token: 'ghp_123456789012345678901234',
      note: 'Authorization Bearer eyJhbGciOiJIUzI1NiJ9',
    });
    assert.equal(redacted.token, '[REDACTED]');
    assert.ok(String(redacted.note).includes('[REDACTED]'));
  });

  it('enforces human-only, single-use, scoped, and expiring approvals', async () => {
    const svc = new ApprovalService();
    const createdAt = '2026-12-27T10:00:00.000Z';
    const args = { repoKey: 'owner/repo', branch: 'main' };
    const req = await svc.requestApproval({
      runId: 'run_1',
      taskId: 'task_1',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: args,
      actionType: 'GIT_WRITE',
      actionSummary: 'Push commit with token=supersecretvalue123',
      nowIso: createdAt,
    });
    assert.equal(req.status, 'PENDING');
    assert.ok(!req.actionSummary.includes('supersecretvalue123'));

    // Agents cannot approve their own requests
    assert.equal(svc.approve(req.id, 'developer', createdAt).ok, false);
    assert.equal(svc.approve(req.id, 'lead', createdAt).ok, false);
    assert.equal(svc.approve(req.id, 'system:auto', createdAt).ok, false);
    assert.equal(svc.approve(req.id, '   ', createdAt).ok, false);

    // Human user approves
    const approved = svc.approve(req.id, 'owner@example.com', '2026-12-27T10:01:00.000Z');
    assert.equal(approved.ok, true);

    const digest = await computeArgumentsDigest('git_push_changes', args);
    const wrongDigest = await computeArgumentsDigest('git_push_changes', {
      repoKey: 'owner/repo',
      branch: 'other',
    });

    assert.equal(
      svc.hasValidApproval({
        runId: 'run_1',
        taskId: 'task_1',
        toolName: 'git_push_changes',
        argumentsDigest: wrongDigest,
        nowIso: '2026-12-27T10:02:00.000Z',
      }),
      null,
    );

    const match = svc.hasValidApproval({
      runId: 'run_1',
      taskId: 'task_1',
      toolName: 'git_push_changes',
      argumentsDigest: digest,
      nowIso: '2026-12-27T10:02:00.000Z',
    });
    assert.ok(match);

    // Single-use consumption prevents carryover
    assert.equal(svc.consumeApproval(match!.id), true);
    assert.equal(svc.consumeApproval(match!.id), false);
    assert.equal(
      svc.hasValidApproval({
        runId: 'run_1',
        taskId: 'task_1',
        toolName: 'git_push_changes',
        argumentsDigest: digest,
        nowIso: '2026-12-27T10:03:00.000Z',
      }),
      null,
    );

    // Expiration of stale pending requests
    const stale = await svc.requestApproval({
      runId: 'run_1',
      taskId: 'task_2',
      agentId: 'developer',
      toolName: 'restore_working_copy_revision',
      arguments: { revisionId: 'rev_1' },
      actionType: 'WORKING_COPY_RESTORE',
      actionSummary: 'Restore rev_1',
      nowIso: '2026-12-27T10:00:00.000Z',
    });
    assert.equal(svc.expireStale('2026-12-27T11:00:00.000Z'), 1);
    assert.equal(svc.getById(stale.id)?.status, 'EXPIRED');
  });
});
