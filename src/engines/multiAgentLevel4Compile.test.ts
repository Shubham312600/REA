import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTONOMY_OPTIONS,
  DEFAULT_SIGNING_PROFILE_ID,
  LEVEL_4_COMPILE_REQUIRED_STAGES,
  LEVEL_4_COMPILE_REQUIRED_TOOLS,
  evaluateTaskCompletionEvidence,
  evaluateToolPolicy,
  getAutonomyOption,
  getCompileTaskSummary,
  isValidSigningProfileId,
  validateCreateRunRequest,
  type ObservedToolExecution,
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

    // Destructive/external Git-write tools remain approval-gated even at Level 4
    for (const gatedTool of [
      'git_push_changes',
      'git_export_project_to_repo',
      'git_write_cloned_file',
      'restore_working_copy_revision',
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

    // Batch 1: codespace_start / codespace_stop auto-allowed at Level 4 for developer, gated at Level 3 & read-only
    for (const vmTool of ['codespace_start', 'codespace_stop']) {
      assert.equal(
        evaluateToolPolicy({
          agentId: 'developer',
          toolName: vmTool,
          arguments: { codespaceName: 'my-cs' },
          autonomyLevel: 4,
          taskReadOnly: false,
          runProjectId: 'proj_1',
        }).verdict,
        'ALLOW',
        `${vmTool} should be allowed at Level 4 for developer`,
      );
      assert.equal(
        evaluateToolPolicy({
          agentId: 'developer',
          toolName: vmTool,
          arguments: { codespaceName: 'my-cs' },
          autonomyLevel: 3,
          taskReadOnly: false,
          runProjectId: 'proj_1',
        }).verdict,
        'REQUIRE_APPROVAL',
        `${vmTool} must stay approval-gated at Level 3`,
      );
      assert.equal(
        evaluateToolPolicy({
          agentId: 'reviewer',
          toolName: vmTool,
          arguments: { codespaceName: 'my-cs' },
          autonomyLevel: 4,
          taskReadOnly: false,
          runProjectId: 'proj_1',
        }).verdict,
        'DENY',
        `${vmTool} must stay forbidden for reviewer`,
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
    assert.deepEqual(compileTask.requiredTools, [...LEVEL_4_COMPILE_REQUIRED_TOOLS]);
    assert.match(compileTask.objective, /signingProfileId "release"/);
    // Without real tool executions, task_dev_compile must fail honestly instead of succeeding.
    assert.equal(compileTask.status, 'FAILED');
    assert.match(compileTask.lastError ?? '', /codespace_worker_health/);
    assert.equal(executed.snapshot.run.status, 'PARTIAL');

    const failedEvt = executed.snapshot.events.find(
      (e) => e.eventType === 'TASK_FAILED' && e.taskId === 'task_dev_compile',
    );
    assert.equal(failedEvt?.safePayload?.['code'], 'MISSING_REQUIRED_TOOL_EVIDENCE');

    const testingTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_testing');
    assert.ok(testingTask, 'Multi-agent run must include task_testing');
    assert.ok(
      testingTask.dependsOn.includes('task_dev_compile'),
      'task_testing must wait for task_dev_compile even in parallel mode',
    );
    assert.notEqual(
      testingTask.status,
      'COMPLETED',
      'task_testing must not complete when task_dev_compile failed',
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
    assert.equal(defaultCompile.status, 'FAILED');
    assert.equal(defaultExec.snapshot.run.status, 'PARTIAL');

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

  it('strictly enforces requiredTools and verified APK build/sign/download evidence in evaluateTaskCompletionEvidence', () => {
    const inputSha = '1'.repeat(64);
    const outSha = 'a'.repeat(64);
    const certSha = 'b'.repeat(64);
    const outArtifactId = 'art_signed_001';

    const makeFullExecutions = (): ObservedToolExecution[] => [
      {
        toolName: 'codespace_worker_health',
        ok: true,
        summary: 'Worker online',
        data: { health: { deployed: true, tools: ['apktool', 'zipalign', 'apksigner'] } },
      },
      {
        toolName: 'codespace_upload_active_apk',
        ok: true,
        summary: 'Uploaded APK',
        data: { artifactId: 'art_input_001', sha256Hex: inputSha, byteSize: 1024 },
      },
      {
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'Decoded',
        args: { stage: 'DECODE_AND_STAGE' },
        data: { stage: 'DECODE_AND_STAGE', detail: 'ok', output: {} },
      },
      {
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'Packaged',
        args: { stage: 'PACKAGE_APK' },
        data: { stage: 'PACKAGE_APK', detail: 'ok', output: {} },
      },
      {
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'Aligned',
        args: { stage: 'ZIPALIGN' },
        data: { stage: 'ZIPALIGN', detail: 'ok', output: { zipAligned: true } },
      },
      {
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'Signed',
        args: { stage: 'SIGN_APK', options: { registerOutputArtifact: true } },
        data: {
          stage: 'SIGN_APK',
          detail: 'ok',
          output: {
            artifactId: outArtifactId,
            sha256Hex: outSha,
            signerCertSha256: certSha,
            signatureVerifiedIndependently: true,
            schemesApplied: ['v2', 'v3'],
          },
        },
      },
      {
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'Verified',
        args: { stage: 'VERIFY_OUTPUT' },
        data: {
          stage: 'VERIFY_OUTPUT',
          detail: 'ok',
          output: {
            sha256Hex: outSha,
            signerCertSha256: certSha,
            signatureVerifiedIndependently: true,
            schemesApplied: ['v2', 'v3'],
            zipAligned: true,
          },
        },
      },
      {
        toolName: 'codespace_download_artifact',
        ok: true,
        summary: 'Downloaded',
        data: { artifactId: outArtifactId, sha256Hex: outSha, byteSize: 2048 },
      },
    ];

    // Full valid evidence passes
    const full = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: makeFullExecutions(),
    });
    assert.equal(full.ok, true);
    assert.deepEqual(full.reasons, []);

    // Transient failed stage followed by successful retry passes
    const retried = makeFullExecutions();
    retried.splice(3, 0, {
      toolName: 'codespace_run_rebuild_stage',
      ok: false,
      summary: 'Temporary package error',
      args: { stage: 'PACKAGE_APK' },
      error: 'transient io error',
    });
    assert.equal(
      evaluateTaskCompletionEvidence({ taskId: 'task_dev_compile', executions: retried }).ok,
      true,
    );

    // Zero tool calls fails with all 4 required tools & all 5 required stages missing
    const empty = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: [],
    });
    assert.equal(empty.ok, false);
    assert.deepEqual(empty.missingTools, [...LEVEL_4_COMPILE_REQUIRED_TOOLS]);
    assert.deepEqual(empty.missingStages, [...LEVEL_4_COMPILE_REQUIRED_STAGES]);

    // Undeployed worker fails
    const undeployed = makeFullExecutions();
    undeployed[0] = {
      toolName: 'codespace_worker_health',
      ok: true,
      summary: 'Worker missing tools',
      data: { health: { deployed: false, tools: [] } },
    };
    const undeployedRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: undeployed,
    });
    assert.equal(undeployedRes.ok, false);
    assert.ok(undeployedRes.missingArtifacts.includes('codespace_worker_deployed'));

    // Missing artifactId on SIGN_APK (forgot registerOutputArtifact: true) fails
    const noSignArt = makeFullExecutions();
    (noSignArt[5]!.data as { output: Record<string, unknown> }).output['artifactId'] = '';
    const noSignArtRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: noSignArt,
    });
    assert.equal(noSignArtRes.ok, false);
    assert.ok(noSignArtRes.missingArtifacts.includes('signed_apk_evidence'));

    // Missing VERIFY_OUTPUT stage fails
    const noVerify = makeFullExecutions().filter(
      (e) => (e.args?.['stage'] as string | undefined) !== 'VERIFY_OUTPUT',
    );
    const noVerifyRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: noVerify,
    });
    assert.equal(noVerifyRes.ok, false);
    assert.deepEqual(noVerifyRes.missingStages, ['VERIFY_OUTPUT']);

    // Mismatched download artifactId fails
    const wrongDownload = makeFullExecutions();
    (wrongDownload[7]!.data as Record<string, unknown>)['artifactId'] = 'art_wrong_999';
    const wrongDownloadRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: wrongDownload,
    });
    assert.equal(wrongDownloadRes.ok, false);
    assert.ok(wrongDownloadRes.missingArtifacts.includes('downloaded_artifact_mismatch'));

    // Mismatched VERIFY_OUTPUT sha256Hex fails
    const mismatchVerify = makeFullExecutions();
    (mismatchVerify[6]!.data as { output: Record<string, unknown> }).output['sha256Hex'] = 'c'.repeat(64);
    const mismatchVerifyRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: mismatchVerify,
    });
    assert.equal(mismatchVerifyRes.ok, false);
    assert.ok(mismatchVerifyRes.missingArtifacts.includes('verify_sha256_mismatch'));

    // Attempted APPLY_EDITS that never succeeded fails
    const failedApply = [
      ...makeFullExecutions(),
      {
        toolName: 'codespace_run_rebuild_stage',
        ok: false,
        summary: 'SHA mismatch',
        args: { stage: 'APPLY_EDITS' },
        error: 'expectedSha256 mismatch',
      },
    ];
    const failedApplyRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: failedApply,
    });
    assert.equal(failedApplyRes.ok, false);
    assert.ok(failedApplyRes.failedStages.includes('APPLY_EDITS'));

    // Generic task with requiredTools fails when a required tool is never called
    const generic = evaluateTaskCompletionEvidence({
      taskId: 'task_custom',
      requiredTools: ['read_working_copy_file', 'patch_working_copy_file'],
      executions: [
        { toolName: 'read_working_copy_file', ok: true, summary: 'Read file' },
      ],
    });
    assert.equal(generic.ok, false);
    assert.deepEqual(generic.missingTools, ['patch_working_copy_file']);
  });

  it('completes task_dev_compile and run when all 4 tools execute with verified artifact evidence', async () => {
    const store = new InMemoryMultiAgentStore();
    const inputSha = '1'.repeat(64);
    const outSha = 'd'.repeat(64);
    const certSha = 'e'.repeat(64);
    const outArtifactId = 'art_verified_007';

    let orch!: MultiAgentOrchestrator;
    let devCompileTurn = 0;
    let stopPolling = false;
    let createdRunId = '';

    orch = new MultiAgentOrchestrator({
      store,
      serverToolExecutor: async (toolName, args) => {
        if (toolName === 'codespace_worker_health') {
          return {
            ok: true,
            summary: 'Worker healthy',
            result: { health: { deployed: true, tools: ['apktool', 'zipalign', 'apksigner'] } },
          };
        }
        if (toolName === 'codespace_run_rebuild_stage') {
          const stage = String(args['stage'] ?? '').toUpperCase();
          if (stage === 'SIGN_APK') {
            return {
              ok: true,
              summary: 'Signed APK',
              result: {
                stage,
                detail: 'signed',
                output: {
                  artifactId: outArtifactId,
                  sha256Hex: outSha,
                  signerCertSha256: certSha,
                  signatureVerifiedIndependently: true,
                  schemesApplied: ['v2', 'v3'],
                },
              },
            };
          }
          if (stage === 'VERIFY_OUTPUT') {
            return {
              ok: true,
              summary: 'Verified APK',
              result: {
                stage,
                detail: 'verified',
                output: {
                  sha256Hex: outSha,
                  signerCertSha256: certSha,
                  signatureVerifiedIndependently: true,
                  schemesApplied: ['v2', 'v3'],
                  zipAligned: true,
                },
              },
            };
          }
          return {
            ok: true,
            summary: `Completed ${stage}`,
            result: { stage, detail: 'ok', output: {} },
          };
        }
        return { ok: false, summary: `Unexpected tool ${toolName}` };
      },
      agentInvoker: async ({ agentId, inputText, inputSteps }) => {
        // Auto-detect compile task via its objective
        const isCompileTask = agentId === 'developer' && /DECODE_AND_STAGE/.test(inputText);
        if (isCompileTask && !inputSteps) {
          devCompileTurn += 1;
          // Auto-fulfill queued client tool requests as soon as orchestrator dispatches them
          const autoSubmitClientTools = async () => {
            while (!stopPolling) {
              await new Promise((r) => setTimeout(r, 10));
              if (!createdRunId || stopPolling) continue;
              const pending = orch.toolBroker.listPendingClientRequests(createdRunId, 'owner_1');
              for (const req of pending) {
                if (req.toolName === 'codespace_upload_active_apk') {
                  await orch.toolBroker.submitClientToolResult({
                    ownerId: 'owner_1',
                    runId: req.runId,
                    requestId: req.requestId,
                    nonce: req.nonce,
                    ok: true,
                    summary: 'Uploaded active APK',
                    result: { artifactId: 'art_in_007', sha256Hex: inputSha, byteSize: 4096 },
                  });
                } else if (req.toolName === 'codespace_download_artifact') {
                  await orch.toolBroker.submitClientToolResult({
                    ownerId: 'owner_1',
                    runId: req.runId,
                    requestId: req.requestId,
                    nonce: req.nonce,
                    ok: true,
                    summary: 'Downloaded verified APK',
                    result: { artifactId: outArtifactId, sha256Hex: outSha, byteSize: 4096 },
                  });
                }
              }
            }
          };
          void autoSubmitClientTools();

          return {
            ok: true,
            agentId,
            model: 'gemini-3.5-flash-lite',
            credentialSource: 'shared_fallback' as const,
            text: '',
            durationMs: 10,
            allowedToolsSent: [],
            steps: [
              { type: 'function_call', id: 'c1', name: 'codespace_worker_health', arguments: {} },
              { type: 'function_call', id: 'c2', name: 'codespace_upload_active_apk', arguments: {} },
              {
                type: 'function_call',
                id: 'c3',
                name: 'codespace_run_rebuild_stage',
                arguments: { stage: 'DECODE_AND_STAGE', options: { inputArtifactId: 'art_in_007', stagingDirRelativePath: 'stage/app' } },
              },
              {
                type: 'function_call',
                id: 'c4',
                name: 'codespace_run_rebuild_stage',
                arguments: { stage: 'PACKAGE_APK', options: { stagingDirRelativePath: 'stage/app', outputApkRelativePath: 'out/pkg.apk' } },
              },
              {
                type: 'function_call',
                id: 'c5',
                name: 'codespace_run_rebuild_stage',
                arguments: { stage: 'ZIPALIGN', options: { inputApkRelativePath: 'out/pkg.apk', outputApkRelativePath: 'out/aligned.apk' } },
              },
              {
                type: 'function_call',
                id: 'c6',
                name: 'codespace_run_rebuild_stage',
                arguments: { stage: 'SIGN_APK', options: { inputApkRelativePath: 'out/aligned.apk', outputApkRelativePath: 'out/signed.apk', signingProfileId: 'debug', registerOutputArtifact: true } },
              },
              {
                type: 'function_call',
                id: 'c7',
                name: 'codespace_run_rebuild_stage',
                arguments: { stage: 'VERIFY_OUTPUT', options: { targetApkRelativePath: 'out/signed.apk' } },
              },
              {
                type: 'function_call',
                id: 'c8',
                name: 'codespace_download_artifact',
                arguments: { artifactId: outArtifactId, expectedSha256: outSha },
              },
            ],
          };
        }

        const base = makeAgentInvoker();
        return base({ agentId });
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Compile, sign, verify, and download APK',
        projectId: 'proj_1',
        autonomyLevel: 4,
        agentMode: 'multi',
        preferences: { includeIndependentReview: false },
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    createdRunId = created.run.id;

    let executed: Awaited<ReturnType<MultiAgentOrchestrator['executeRun']>>;
    try {
      executed = await orch.executeRun({ ownerId: 'owner_1', runId: createdRunId });
    } finally {
      stopPolling = true;
    }
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    assert.equal(devCompileTurn, 1);
    const compileTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.equal(compileTask?.status, 'COMPLETED');
    assert.equal(
      executed.snapshot.events.some(
        (e) => e.eventType === 'TASK_FAILED' && e.taskId === 'task_dev_compile',
      ),
      false,
    );
    const testingTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_testing');
    assert.equal(testingTask?.status, 'COMPLETED');
    assert.equal(executed.snapshot.run.status, 'COMPLETED');
  });
});
