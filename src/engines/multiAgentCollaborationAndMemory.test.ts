import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_RUN_BUDGET,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  evaluateIndependentReviewerGate,
  validateLeadPlan,
  resolveDisagreementByEvidence,
  validatePlanForExecution,
  type EvidenceRecord,
  type ReviewResult,
  type RunRecord,
  type TaskMemoryRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import { buildAgentTurnContext } from '../../server/multiAgent/contextBuilder.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';

function makeEvidence(overrides: Partial<EvidenceRecord> & { id: string; evidenceType: EvidenceRecord['evidenceType'] }): EvidenceRecord {
  return {
    runId: 'run_1',
    taskId: 't1',
    agentId: 'reviewer',
    sourceTool: 'read_working_copy_file',
    sourceReference: 'AndroidManifest.xml',
    contentHash: 'abc123',
    summary: 'Evidence summary',
    redactedPayload: {},
    confidence: 'HIGH',
    createdAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run_1',
    ownerId: 'owner_a',
    projectId: 'proj_1',
    status: 'EXECUTING',
    userRequest: 'Inspect manifest and apply safe edits',
    autonomyLevel: 2,
    agentMode: 'multi',
    modelName: 'gemini-3.5-flash-lite',
    preferences: {
      includeResearch: true,
      includeIndependentReview: true,
      runAvailableTests: true,
    },
    budget: {
      maxRunDurationMs: null,
      maxAgentTurnsPerTask: 6,
      maxToolCallsPerTask: 10,
      maxToolCallsPerRun: 40,
      maxParallelTasks: 5,
      maxReviewCycles: 2,
      maxTaskAttempts: 2,
      perCallTimeoutMs: 45_000,
    },
    timing: createEmptyRunTimingSummary('run_1'),
    finalSummary: null,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    completedAt: null,
    lastCheckpointId: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: 'task_1',
    runId: 'run_1',
    projectId: 'proj_1',
    title: 'Inspect manifest',
    objective: 'Check exported components',
    assignedAgent: 'reviewer',
    priority: 'high',
    dependsOn: [],
    status: 'RUNNING',
    inputEvidenceIds: [],
    outputEvidenceIds: [],
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    attemptCount: 1,
    maxAttempts: 2,
    timeoutAt: null,
    requiresApproval: false,
    readOnly: true,
    timing: createEmptyTaskTiming('2026-12-28T00:00:00.000Z'),
    ...overrides,
  };
}

function makeMemory(overrides: Partial<TaskMemoryRecord> & { id: string }): TaskMemoryRecord {
  return {
    ownerId: 'owner_a',
    projectId: 'proj_1',
    runId: null,
    taskId: null,
    category: 'project_fact',
    title: 'Memory item',
    content: 'Verified note',
    evidenceIds: [],
    sourceAgent: null,
    status: 'active',
    expiresAt: null,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

describe('Batch 5: Multi-Agent Collaboration, Challenge Protocol & Scoped Memory', () => {
  it('parses versioned and legacy Lead plans and validates requiredTools & acceptanceCriteria', () => {
    const legacy = validateLeadPlan({
      runId: 'run_1',
      goal: 'Legacy goal',
      projectId: 'proj_1',
      tasks: [
        {
          taskId: 't1',
          agent: 'developer',
          title: 'Inspect',
          objective: 'Read manifest',
          dependsOn: [],
          priority: 'high',
          readOnly: true,
        },
      ],
    });
    assert.equal(legacy.ok, true);

    const versioned = validateLeadPlan({
      runId: 'run_1',
      goal: 'Versioned goal',
      projectId: 'proj_1',
      version: 2,
      parentVersion: 1,
      revisionReason: 'Added verification step',
      tasks: [
        {
          taskId: 't_dev',
          agent: 'developer',
          title: 'Patch config',
          objective: 'Update network config',
          dependsOn: [],
          priority: 'high',
          readOnly: false,
          inputs: ['res/xml/network_security_config.xml'],
          expectedOutputs: ['patched config'],
          requiredTools: ['write_working_copy_file'],
          riskLevel: 'medium',
        },
      ],
    });
    assert.equal(versioned.ok, true);
    if (!versioned.ok) return;
    assert.equal(versioned.value.version, 2);
    assert.equal(versioned.value.parentVersion, 1);

    const checked = validatePlanForExecution(versioned.value, {
      expectedRunId: 'run_1',
      autonomyLevel: 2,
      budget: DEFAULT_RUN_BUDGET,
    });
    assert.equal(checked.ok, true);
    if (!checked.ok) return;
    assert.equal(
      checked.warnings.some((w) => /acceptanceCriteria/i.test(w)),
      true,
    );

    const forbiddenTool = validatePlanForExecution(
      {
        runId: 'run_1',
        goal: 'Invalid tool',
        projectId: 'proj_1',
        tasks: [
          {
            taskId: 't_rev',
            agent: 'reviewer',
            title: 'Review',
            objective: 'Try writing file',
            dependsOn: [],
            priority: 'high',
            readOnly: true,
            requiredTools: ['write_working_copy_file'],
          },
        ],
      },
      { expectedRunId: 'run_1', autonomyLevel: 2, budget: DEFAULT_RUN_BUDGET },
    );
    assert.equal(forbiddenTool.ok, false);
    if (forbiddenTool.ok) return;
    assert.match(forbiddenTool.errors.join(' '), /not allowed|write_working_copy_file/i);
  });

  it('resolves disagreements strictly by direct evidence weight and never majority vote', () => {
    const evDiff = makeEvidence({ id: 'ev_diff', evidenceType: 'REVISION_DIFF', summary: 'Direct diff' });
    const evFinding = makeEvidence({ id: 'ev_find', evidenceType: 'FINDING', summary: 'Prose claim' });
    const evTest = makeEvidence({ id: 'ev_test', evidenceType: 'TEST_RESULT', summary: 'Test output' });
    const evidenceById = new Map<string, EvidenceRecord>([
      [evDiff.id, evDiff],
      [evFinding.id, evFinding],
      [evTest.id, evTest],
    ]);

    const baseDisagreement = {
      id: 'dis_1',
      runId: 'run_1',
      taskId: 't1',
      disputedClaim: 'Exported receiver guarded by permission',
      researchEvidenceIds: [],
      testingEvidenceIds: [],
      reviewerEvidenceIds: [evDiff.id],
      acceptanceCriteria: ['Permission verified in manifest'],
      status: 'open' as const,
      winningPositionAgent: null,
      decisionSummary: null,
      remainingUncertainty: [],
      resolvedBy: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      resolvedAt: null,
    };

    // No direct evidence -> needs_evidence
    const noDirect = resolveDisagreementByEvidence({
      disagreement: {
        ...baseDisagreement,
        positions: [
          { agentId: 'developer', claim: 'Safe', evidenceIds: ['ev_find'] },
          { agentId: 'research', claim: 'Safe too', evidenceIds: [] },
        ],
      },
      evidenceById,
    });
    assert.equal(noDirect.status, 'needs_evidence');
    assert.equal(noDirect.winningPositionAgent, null);

    // Direct diff beats prose even if outnumbered
    const directWins = resolveDisagreementByEvidence({
      disagreement: {
        ...baseDisagreement,
        positions: [
          { agentId: 'developer', claim: 'Safe', evidenceIds: ['ev_find'] },
          { agentId: 'research', claim: 'Safe', evidenceIds: [] },
          { agentId: 'reviewer', claim: 'Unsafe', evidenceIds: ['ev_diff'] },
        ],
      },
      evidenceById,
      acceptanceCriteriaMetByAgent: { reviewer: true },
    });
    assert.equal(directWins.status, 'resolved');
    assert.equal(directWins.winningPositionAgent, 'reviewer');

    // Equal direct evidence score -> needs_evidence (no majority tiebreak)
    const evTool = makeEvidence({ id: 'ev_tool', evidenceType: 'TOOL_OUTPUT', summary: 'Tool output' });
    const tieMap = new Map(evidenceById);
    tieMap.set(evTool.id, evTool);
    const tied = resolveDisagreementByEvidence({
      disagreement: {
        ...baseDisagreement,
        positions: [
          { agentId: 'developer', claim: 'Option A', evidenceIds: ['ev_test'] },
          { agentId: 'reviewer', claim: 'Option B', evidenceIds: ['ev_tool'] },
        ],
      },
      evidenceById: tieMap,
    });
    assert.equal(tied.status, 'needs_evidence');
    assert.equal(tied.winningPositionAgent, null);
  });

  it('enforces Independent Reviewer Gate rules across all four outcomes', () => {
    const cleanReview: ReviewResult = {
      decision: 'APPROVE',
      summary: 'Verified patch directly.',
      findings: [],
      checksPerformed: ['Inspected diff'],
      checksNotPerformed: [],
    };
    const directEv = [makeEvidence({ id: 'ev_1', evidenceType: 'REVISION_DIFF' })];

    // Developer cannot override / approve
    const devBlocked = evaluateIndependentReviewerGate({
      reviewerAgent: 'developer',
      authorAgent: 'developer',
      review: cleanReview,
      evidenceRecords: directEv,
    });
    assert.equal(devBlocked.allowed, false);
    assert.equal(devBlocked.outcome, 'changes_requested');
    assert.equal(devBlocked.requiresNewReview, true);

    // Changed patch hash forces fresh review
    const stalePatch = evaluateIndependentReviewerGate({
      reviewerAgent: 'reviewer',
      authorAgent: 'developer',
      review: cleanReview,
      evidenceRecords: directEv,
      reviewedPatchHash: 'hash_old',
      currentPatchHash: 'hash_new',
    });
    assert.equal(stalePatch.allowed, false);
    assert.equal(stalePatch.requiresNewReview, true);

    // Missing direct artifact/diff/tool evidence -> blocked_insufficient_evidence
    const noEvidence = evaluateIndependentReviewerGate({
      reviewerAgent: 'reviewer',
      authorAgent: 'developer',
      review: cleanReview,
      evidenceRecords: [makeEvidence({ id: 'ev_prose', evidenceType: 'FINDING' })],
    });
    assert.equal(noEvidence.allowed, false);
    assert.equal(noEvidence.outcome, 'blocked_insufficient_evidence');

    // Clean direct evidence + passed tests -> approved
    const approved = evaluateIndependentReviewerGate({
      reviewerAgent: 'reviewer',
      authorAgent: 'developer',
      review: cleanReview,
      evidenceRecords: directEv,
      testResult: { status: 'PASSED', tests: [], regressions: [], remainingRisks: [] },
    });
    assert.equal(approved.allowed, true);
    assert.equal(approved.outcome, 'approved');

    // Unperformed checks / NOT_RUN tests -> approved_with_conditions
    const conditional = evaluateIndependentReviewerGate({
      reviewerAgent: 'reviewer',
      authorAgent: 'developer',
      review: { ...cleanReview, checksNotPerformed: ['Physical device test'] },
      evidenceRecords: directEv,
      testResult: { status: 'PARTIAL', tests: [], regressions: [], remainingRisks: [] },
    });
    assert.equal(conditional.allowed, true);
    assert.equal(conditional.outcome, 'approved_with_conditions');
    assert.ok(conditional.conditions.length >= 2);
  });

  it('isolates scoped task memory by owner/project, redacts secrets, prunes expired items, and guards context builder', async () => {
    const store = new InMemoryMultiAgentStore();
    await store.upsertTaskMemory(
      makeMemory({
        id: 'mem_secret',
        ownerId: 'owner_a',
        projectId: 'proj_1',
        category: 'constraint',
        title: 'API rule',
        content: 'Do not leak token AIzaSyFakeKeyValue12345678901234567890',
      }),
    );
    await store.upsertTaskMemory(
      makeMemory({
        id: 'mem_other_owner',
        ownerId: 'owner_b',
        projectId: 'proj_1',
        title: 'Other user secret',
        content: 'Must not leak to owner_a',
      }),
    );
    await store.upsertTaskMemory(
      makeMemory({
        id: 'mem_other_project',
        ownerId: 'owner_a',
        projectId: 'proj_2',
        title: 'Other project note',
        content: 'Must not leak to proj_1',
      }),
    );
    await store.upsertTaskMemory(
      makeMemory({
        id: 'mem_expired',
        ownerId: 'owner_a',
        projectId: 'proj_1',
        title: 'Old note',
        content: 'Expired content',
        expiresAt: '2026-01-01T00:00:00.000Z',
      }),
    );

    const listed = await store.listTaskMemory({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      nowIso: '2026-12-28T00:00:00.000Z',
    });
    assert.deepEqual(
      listed.map((m) => m.id),
      ['mem_secret'],
    );
    assert.doesNotMatch(listed[0]!.content, /AIzaSyFakeKeyValue/);

    // Cross-owner delete refused
    assert.equal(
      await store.deleteTaskMemory({ id: 'mem_secret', ownerId: 'owner_b', projectId: 'proj_1' }),
      false,
    );
    assert.equal(
      await store.deleteTaskMemory({ id: 'mem_secret', ownerId: 'owner_a', projectId: 'proj_2' }),
      false,
    );

    const pruned = await store.pruneExpiredTaskMemory('2026-12-28T00:00:00.000Z');
    assert.equal(pruned, 1);

    // Context builder defensively blocks cross-owner/project/inactive/expired records even if passed in
    const ctx = buildAgentTurnContext({
      agentId: 'reviewer',
      run: makeRun({ ownerId: 'owner_a', projectId: 'proj_1' }),
      task: makeTask(),
      evidenceRecords: [],
      inboxMessages: [],
      memoryRecords: [
        makeMemory({ id: 'ok', ownerId: 'owner_a', projectId: 'proj_1', title: 'Valid fact', content: 'Keep me' }),
        makeMemory({ id: 'bad_owner', ownerId: 'owner_b', projectId: 'proj_1', title: 'Bad owner', content: 'Secret' }),
        makeMemory({ id: 'bad_proj', ownerId: 'owner_a', projectId: 'proj_99', title: 'Bad proj', content: 'Other' }),
        makeMemory({ id: 'inactive', ownerId: 'owner_a', projectId: 'proj_1', status: 'superseded', title: 'Old', content: 'Superseded' }),
      ],
    });
    assert.deepEqual(ctx.includedMemoryIds, ['ok']);
    assert.match(ctx.contextText, /Valid fact/);
    assert.doesNotMatch(ctx.contextText, /Bad owner|Bad proj|Superseded/);
  });

  it('keeps migration 006_collaboration_and_memory.sql additive and free of DATABASE_URL', () => {
    const migPath = path.join(
      process.cwd(),
      'server/multiAgent/store/migrations/006_collaboration_and_memory.sql',
    );
    const sql = fs.readFileSync(migPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS\s+ai_task_memory/i);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS/i);
    assert.doesNotMatch(sql, /DROP TABLE/i);
    assert.doesNotMatch(sql, /DATABASE_URL/);
  });
});
