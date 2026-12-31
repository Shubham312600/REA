import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools.ts';
import {
  AGENT_REGISTRY,
  CORE_AGENT_IDS,
  DEFAULT_RUN_BUDGET,
  REA_TOOL_CATALOG,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  isRegisteredAgentId,
  isToolAllowedForAgent,
  listAgentDefinitions,
  validateAgentMessage,
  validateCreateRunRequest,
  validateLeadPlan,
  validateResearchResult,
  validateReviewResult,
  validateRunBudgetOverrides,
  validateTestResult,
} from '../features/ai/multiAgent/index.ts';

describe('Multi-Agent Batch 2: Shared Types, Schemas & 5-Agent Registry', () => {
  it('registers exactly the 5 core agents and excludes a standalone security agent', () => {
    assert.deepEqual([...CORE_AGENT_IDS], ['lead', 'developer', 'reviewer', 'research', 'testing']);
    assert.equal(listAgentDefinitions().length, 5);
    assert.equal(isRegisteredAgentId('security'), false);
    assert.equal(isRegisteredAgentId('lead'), true);
    assert.equal('security' in AGENT_REGISTRY, false);

    // Distinct env var reference per agent
    const envVars = new Set(listAgentDefinitions().map((a) => a.apiKeyEnvVar));
    assert.equal(envVars.size, 5);
  });

  it('maps all 58 live REA_AGENT_TOOL_DECLARATIONS 1:1 with execution targets', () => {
    const liveNames = REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name).sort();
    const catalogNames = REA_TOOL_CATALOG.map((t) => t.name).sort();

    assert.equal(liveNames.length, 58);
    assert.deepEqual(catalogNames, liveNames);

    const clientTools = REA_TOOL_CATALOG.filter((t) => t.executionTarget === 'client_indexeddb');
    const serverTools = REA_TOOL_CATALOG.filter((t) => t.executionTarget === 'server_git_proxy');
    assert.equal(clientTools.length, 41);
    assert.equal(serverTools.length, 17);
  });

  it('enforces read-only boundaries for reviewer, research, lead, and testing agents', () => {
    const mutatingTools = [
      'write_working_copy_file',
      'patch_working_copy_file',
      'restore_working_copy_revision',
      'git_write_cloned_file',
      'git_push_changes',
      'git_export_project_to_repo',
      'codespace_start',
      'codespace_stop',
      'codespace_run_rebuild_stage',
      'codespace_upload_active_apk',
      'codespace_download_artifact',
      'start_apk_rebuild',
    ];

    for (const tool of mutatingTools) {
      assert.equal(isToolAllowedForAgent('reviewer', tool), false, `reviewer must not allow ${tool}`);
      assert.equal(isToolAllowedForAgent('research', tool), false, `research must not allow ${tool}`);
      assert.equal(isToolAllowedForAgent('lead', tool), false, `lead must not directly allow ${tool}`);
      assert.equal(isToolAllowedForAgent('testing', tool), false, `testing must not allow ${tool}`);
      assert.equal(isToolAllowedForAgent('developer', tool), true, `developer should allow ${tool} (gated by policy)`);
    }

    assert.equal(isToolAllowedForAgent('testing', 'run_self_diagnostics'), true);
    assert.equal(isToolAllowedForAgent('testing', 'run_rebuild_preflight'), true);
    assert.equal(isToolAllowedForAgent('reviewer', 'nonexistent_tool'), false);
  });

  it('configures unlimited total run duration by default with safe per-call timeouts and timing factories', () => {
    assert.equal(DEFAULT_RUN_BUDGET.maxRunDurationMs, null);
    assert.ok(DEFAULT_RUN_BUDGET.perCallTimeoutMs >= 5_000);
    assert.ok(DEFAULT_RUN_BUDGET.heartbeatLeaseMs >= 15_000);

    const taskTiming = createEmptyTaskTiming('2026-12-27T10:00:00.000Z');
    assert.equal(taskTiming.activeDurationMs, 0);
    assert.equal(taskTiming.queueWaitMs, 0);
    assert.equal(taskTiming.startedAt, null);

    const runTiming = createEmptyRunTimingSummary('run_1');
    assert.equal(Object.keys(runTiming.perAgent).length, 5);
    assert.equal(runTiming.perAgent.developer.displayName, 'Developer AI');
  });

  it('validates LeadPlan strictly and rejects unknown agents or missing dependencies', () => {
    const valid = validateLeadPlan({
      runId: 'run_123',
      goal: 'Inspect APK and verify findings',
      projectId: 'proj_1',
      tasks: [
        {
          taskId: 't1',
          agent: 'developer',
          title: 'Inspect APK',
          objective: 'Inspect manifest and classes',
          dependsOn: [],
          priority: 'high',
          readOnly: true,
        },
        {
          taskId: 't2',
          agent: 'reviewer',
          title: 'Review findings',
          objective: 'Challenge developer findings',
          dependsOn: ['t1'],
          priority: 'normal',
          readOnly: true,
        },
      ],
    }, { expectedRunId: 'run_123' });
    assert.equal(valid.ok, true);

    const badAgent = validateLeadPlan({
      runId: 'run_123',
      goal: 'Bad plan',
      projectId: null,
      tasks: [
        {
          taskId: 't1',
          agent: 'security',
          objective: 'Should fail',
          dependsOn: [],
          priority: 'normal',
          readOnly: true,
        },
      ],
    });
    assert.equal(badAgent.ok, false);

    const badDep = validateLeadPlan({
      runId: 'run_123',
      goal: 'Bad dep',
      projectId: null,
      tasks: [
        {
          taskId: 't1',
          agent: 'lead',
          objective: 'Depends on missing',
          dependsOn: ['missing_task'],
          priority: 'normal',
          readOnly: true,
        },
      ],
    });
    assert.equal(badDep.ok, false);
  });

  it('validates ReviewResult, ResearchResult, and TestResult truthfully', () => {
    assert.equal(
      validateReviewResult({
        decision: 'REQUEST_CHANGES',
        summary: 'Missing second call site check.',
        findings: [
          {
            severity: 'high',
            path: 'smali/com/example/Foo.smali',
            evidence: 'invoke-virtual at line 42',
            requiredAction: 'Check caller FooBar',
          },
        ],
        checksPerformed: ['Read original and revision'],
        checksNotPerformed: ['Physical device test'],
      }).ok,
      true,
    );

    assert.equal(
      validateResearchResult({
        question: 'API 34 foreground service requirement?',
        summary: 'Type declaration required.',
        recommendation: 'Declare foregroundServiceType explicitly.',
        references: [
          {
            title: 'Android Docs',
            url: 'javascript:alert(1)',
            sourceType: 'official',
            accessedAt: '2026-12-27T10:00:00.000Z',
          },
        ],
        compatibility: [],
        uncertainties: [],
      }).ok,
      false,
    );

    assert.equal(
      validateTestResult({
        status: 'PASSED',
        tests: [{ name: 'Unit tests', status: 'PASSED' }],
        regressions: [],
        remainingRisks: [],
      }).ok,
      false,
    );

    assert.equal(
      validateTestResult({
        status: 'PARTIAL',
        tests: [
          { name: 'Unit tests', status: 'PASSED', evidence: '404/404 passed' },
          { name: 'Device test', status: 'NOT_RUN', reason: 'No hardware connected' },
        ],
        regressions: [],
        remainingRisks: ['No physical device test yet'],
      }).ok,
      true,
    );
  });

  it('rejects cross-run and oversized AgentMessages, and validates CreateRunRequest + unlimited budget override', () => {
    assert.equal(
      validateAgentMessage(
        {
          messageId: 'msg_1',
          runId: 'run_other',
          taskId: 't1',
          fromAgent: 'developer',
          toAgent: 'reviewer',
          messageType: 'REVIEW_REQUEST',
          createdAt: '2026-12-27T10:00:00.000Z',
          payload: { summary: 'Please review' },
        },
        { expectedRunId: 'run_1' },
      ).ok,
      false,
    );

    assert.equal(
      validateAgentMessage({
        messageId: 'msg_2',
        runId: 'run_1',
        taskId: 't1',
        fromAgent: 'developer',
        toAgent: 'reviewer',
        messageType: 'REVIEW_REQUEST',
        createdAt: '2026-12-27T10:00:00.000Z',
        payload: { blob: 'x'.repeat(35_000) },
      }).ok,
      false,
    );

    const req = validateCreateRunRequest({
      input: 'Analyze APK completely',
      projectId: 'proj_1',
      autonomyLevel: 2,
      agentMode: 'multi',
      budgetOverrides: { maxRunDurationMs: null, maxConcurrentAgents: 3 },
    });
    assert.equal(req.ok, true);

    assert.equal(validateRunBudgetOverrides({ maxRunDurationMs: 1000 }).ok, false);
    assert.equal(validateRunBudgetOverrides({ maxRunDurationMs: null }).ok, true);
  });
});
