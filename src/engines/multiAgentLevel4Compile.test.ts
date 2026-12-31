import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTONOMY_OPTIONS,
  DEFAULT_SIGNING_PROFILE_ID,
  evaluateToolPolicy,
  getAutonomyOption,
  getCompileTaskSummary,
  isValidSigningProfileId,
  validateCreateRunRequest,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';

function makeAgentInvoker() {
  return async ({ agentId }: { agentId: 'lead' | 'developer' | 'research' | 'reviewer' | 'testing' }) => {
    const text =
      agentId === 'reviewer'
        ? JSON.stringify({
            decision: 'APPROVE',
            summary: 'Independently reviewed edits and build plan.',
            findings: [],
            checksPerformed: ['Inspected working copy'],
            checksNotPerformed: [],
          })
        : agentId === 'testing'
          ? JSON.stringify({
              status: 'PASSED',
              tests: [{ name: 'Compile & verify', status: 'PASSED', evidence: 'Mocked worker verification' }],
              regressions: [],
              remainingRisks: [],
            })
          : `${agentId} completed task.`;
    return {
      ok: true,
      agentId,
      model: 'gemini-3.5-flash-lite',
      credentialSource: 'shared_fallback' as const,
      text,
      steps: [],
      durationMs: 10,
      allowedToolsSent: [],
    };
  };
}

describe('Multi-Agent Level 4: Compile & Build Policy, Orchestration & View Models', () => {
  it('validates autonomyLevel 4 and safe signingProfileId values in schemas', () => {
    assert.equal(DEFAULT_SIGNING_PROFILE_ID, 'debug');
    assert.equal(isValidSigningProfileId('debug'), true);
    assert.equal(isValidSigningProfileId('release_v2.1-rc'), true);
    assert.equal(isValidSigningProfileId(''), false);
    assert.equal(isValidSigningProfileId('../secret'), false);
    assert.equal(isValidSigningProfileId('debug;rm -rf /'), false);
    assert.equal(isValidSigningProfileId('a'.repeat(65)), false);

    const valid = validateCreateRunRequest({
      input: 'Patch Smali and compile signed APK',
      projectId: 'proj_moviebox',
      autonomyLevel: 4,
      agentMode: 'multi',
      preferences: { signingProfileId: 'release' },
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.value.autonomyLevel, 4);
      assert.equal(valid.value.preferences?.signingProfileId, 'release');
    }

    const badLevel = validateCreateRunRequest({
      input: 'Invalid level',
      autonomyLevel: 5,
    });
    assert.equal(badLevel.ok, false);
    if (!badLevel.ok) {
      assert.match(badLevel.errors.join(' '), /0, 1, 2, 3, or 4/);
    }

    const badProfile = validateCreateRunRequest({
      input: 'Bad signing profile',
      autonomyLevel: 4,
      preferences: { signingProfileId: 'bad profile!' },
    });
    assert.equal(badProfile.ok, false);
    if (!badProfile.ok) {
      assert.match(badProfile.errors.join(' '), /signingProfileId/);
    }
  });

  it('auto-authorizes codespace_run_rebuild_stage only for developer at Level 4 while keeping Git/external writes gated', () => {
    // Levels 0, 1, 2 deny codespace_run_rebuild_stage
    for (const level of [0, 1, 2] as const) {
      const denied = evaluateToolPolicy({
        agentId: 'developer',
        toolName: 'codespace_run_rebuild_stage',
        arguments: { stage: 'PACKAGE_APK' },
        autonomyLevel: level,
        taskReadOnly: false,
        runProjectId: 'proj_1',
      });
      assert.equal(denied.verdict, 'DENY');
      if (denied.verdict === 'DENY') assert.equal(denied.code, 'AUTONOMY_TOO_LOW');
    }

    // Level 3 requires explicit single-use approval
    const l3 = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'codespace_run_rebuild_stage',
      arguments: { stage: 'PACKAGE_APK' },
      autonomyLevel: 3,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l3.verdict, 'REQUIRE_APPROVAL');

    // Level 4 allows developer on non-read-only task without approval
    const l4Allow = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'codespace_run_rebuild_stage',
      arguments: { stage: 'SIGN_APK', options: { signingProfileId: 'debug' } },
      autonomyLevel: 4,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l4Allow.verdict, 'ALLOW');

    // Level 4 still denies read-only tasks and non-developer roles
    const l4ReadOnly = evaluateToolPolicy({
      agentId: 'developer',
      toolName: 'codespace_run_rebuild_stage',
      arguments: { stage: 'PACKAGE_APK' },
      autonomyLevel: 4,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(l4ReadOnly.verdict, 'DENY');
    if (l4ReadOnly.verdict === 'DENY') assert.equal(l4ReadOnly.code, 'TASK_READ_ONLY');

    const l4Reviewer = evaluateToolPolicy({
      agentId: 'reviewer',
      toolName: 'codespace_run_rebuild_stage',
      arguments: { stage: 'PACKAGE_APK' },
      autonomyLevel: 4,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(l4Reviewer.verdict, 'DENY');
    if (l4Reviewer.verdict === 'DENY') assert.equal(l4Reviewer.code, 'ROLE_FORBIDDEN');

    // Destructive/external tools remain approval-gated even at Level 4
    for (const gatedTool of [
      'git_push_changes',
      'git_export_project_to_repo',
      'git_write_cloned_file',
      'restore_working_copy_revision',
      'codespace_start',
      'codespace_stop',
    ]) {
      const decision = evaluateToolPolicy({
        agentId: 'developer',
        toolName: gatedTool,
        arguments: {},
        autonomyLevel: 4,
        taskReadOnly: false,
        runProjectId: 'proj_1',
      });
      assert.equal(
        decision.verdict,
        'REQUIRE_APPROVAL',
        `${gatedTool} must stay approval-gated at Level 4`,
      );
    }
  });

  it('schedules task_dev_compile at Level 4 with custom or default signingProfileId and gates task_testing on it', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      agentInvoker: makeAgentInvoker(),
    });

    const l4Created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Edit Smali popup tip, compile, sign, and verify APK',
        projectId: 'proj_1',
        autonomyLevel: 4,
        agentMode: 'multi',
        preferences: { signingProfileId: 'release' },
      },
    });
    assert.equal(l4Created.ok, true);
    if (!l4Created.ok) return;
    assert.equal(l4Created.run.preferences.signingProfileId, 'release');

    const executed = await orch.executeRun({ ownerId: 'owner_1', runId: l4Created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    const compileTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.ok(compileTask, 'Level 4 run must schedule task_dev_compile');
    assert.equal(compileTask.assignedAgent, 'developer');
    assert.equal(compileTask.readOnly, false);
    assert.deepEqual(compileTask.dependsOn, ['task_dev_inspect']);
    assert.match(compileTask.objective, /signingProfileId "release"/);

    const testingTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_testing');
    assert.ok(testingTask, 'Multi-agent run must include task_testing');
    assert.ok(
      testingTask.dependsOn.includes('task_dev_compile'),
      'task_testing must wait for task_dev_compile even in parallel mode',
    );

    const createdEvent = executed.snapshot.events.find((e) => e.eventType === 'RUN_CREATED');
    assert.equal(createdEvent?.safePayload?.['signingProfileId'], 'release');

    // Default signingProfileId falls back to debug when omitted
    const l4Default = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Compile with default debug signing profile',
        projectId: 'proj_1',
        autonomyLevel: 4,
        agentMode: 'multi',
      },
    });
    assert.equal(l4Default.ok, true);
    if (!l4Default.ok) return;
    const defaultExec = await orch.executeRun({ ownerId: 'owner_1', runId: l4Default.run.id });
    assert.equal(defaultExec.ok, true);
    if (!defaultExec.ok) return;
    const defaultCompile = defaultExec.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.ok(defaultCompile);
    assert.match(defaultCompile.objective, /signingProfileId "debug"/);

    // Level 2 & 3 runs must NOT schedule task_dev_compile
    for (const level of [2, 3] as const) {
      const created = await orch.createRun({
        ownerId: 'owner_1',
        request: {
          input: 'Inspect and edit only',
          projectId: 'proj_1',
          autonomyLevel: level,
          agentMode: 'multi',
        },
      });
      assert.equal(created.ok, true);
      if (!created.ok) continue;
      const runExec = await orch.executeRun({ ownerId: 'owner_1', runId: created.run.id });
      assert.equal(runExec.ok, true);
      if (!runExec.ok) continue;
      assert.equal(
        runExec.snapshot.tasks.some((t) => t.taskId === 'task_dev_compile'),
        false,
        `Level ${level} must not schedule task_dev_compile`,
      );
    }
  });

  it('computes accurate Level 4 control room view summaries', () => {
    assert.equal(AUTONOMY_OPTIONS.length, 5);
    const l4 = getAutonomyOption(4);
    assert.equal(l4.level, 4);
    assert.equal(l4.shortLabel, 'L4 Compile');
    assert.match(l4.label, /Compile & Build/);

    const baseRun: RunRecord = {
      id: 'run_l4',
      ownerId: 'owner_1',
      projectId: 'proj_1',
      status: 'EXECUTING',
      userRequest: 'Compile APK',
      autonomyLevel: 4,
      agentMode: 'multi',
      modelName: 'gemini-3.5-flash-lite',
      preferences: {
        includeResearch: true,
        includeIndependentReview: true,
        runAvailableTests: true,
        signingProfileId: 'release',
      },
      budget: {
        maxToolCallsPerAgent: 20,
        maxToolCallsPerRun: 80,
        maxRetriesPerTask: 3,
        maxReviewCycles: 2,
        maxConcurrentTasks: 5,
        maxRunDurationMs: null,
        maxIdleWithoutProgressMs: 600_000,
      },
      timing: {
        runId: 'run_l4',
        totalElapsedMs: 0,
        totalActiveMs: 0,
        totalPausedMs: 0,
        totalQueueWaitMs: 0,
        perAgent: {} as RunRecord['timing']['perAgent'],
      },
      finalSummary: null,
      createdAt: '2026-12-30T10:00:00.000Z',
      updatedAt: '2026-12-30T10:00:00.000Z',
      completedAt: null,
      lastCheckpointId: null,
    };

    assert.equal(getCompileTaskSummary(baseRun, []), null);

    const compileTask: TaskRecord = {
      taskId: 'task_dev_compile',
      runId: 'run_l4',
      assignedAgent: 'developer',
      title: 'Compile, Align, Sign & Verify APK',
      objective: 'Run Codespace rebuild pipeline',
      status: 'RUNNING',
      priority: 'high',
      readOnly: false,
      dependsOn: ['task_dev_inspect'],
      waivedDependencies: [],
      requiredTools: ['codespace_worker_health', 'codespace_run_rebuild_stage'],
      attemptCount: 1,
      maxAttempts: 3,
      lastError: null,
      outputSummary: null,
      timing: {
        taskId: 'task_dev_compile',
        agentId: 'developer',
        status: 'RUNNING',
        createdAt: '2026-12-30T10:00:00.000Z',
        assignedAt: '2026-12-30T10:00:00.000Z',
        startedAt: '2026-12-30T10:00:05.000Z',
        lastHeartbeatAt: '2026-12-30T10:00:15.000Z',
        pausedAt: null,
        resumedAt: null,
        completedAt: null,
        failedAt: null,
        queueWaitMs: 5_000,
        activeDurationMs: 10_000,
        pausedDurationMs: 0,
      },
      leaseOwner: 'worker_1',
      leaseExpiresAt: '2026-12-30T10:05:00.000Z',
      createdAt: '2026-12-30T10:00:00.000Z',
      updatedAt: '2026-12-30T10:00:15.000Z',
    };

    const summary = getCompileTaskSummary(baseRun, [compileTask], Date.parse('2026-12-30T10:00:25.000Z'));
    assert.ok(summary);
    assert.equal(summary.status, 'RUNNING');
    assert.equal(summary.tone, 'active');
    assert.equal(summary.statusLabel, 'Running');
    assert.equal(summary.signingProfileId, 'release');
    assert.equal(summary.activeMs, 20_000);
    assert.equal(summary.formattedActive, '20s');
    assert.deepEqual(summary.waitsOn, ['task_dev_inspect']);
  });
});
