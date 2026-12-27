import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RUN_BUDGET,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import {
  AgentMessageBus,
  EvidenceStore,
  InMemoryMultiAgentStore,
  buildAgentTurnContext,
} from '../../server/multiAgent/index.ts';

async function setupFixture() {
  const store = new InMemoryMultiAgentStore();
  const now = '2026-12-27T10:00:00.000Z';
  const run: RunRecord = {
    id: 'run_1',
    ownerId: 'user_1',
    projectId: 'proj_1',
    status: 'EXECUTING',
    userRequest: 'Inspect APK and review patches',
    autonomyLevel: 2,
    agentMode: 'multi',
    modelName: 'gemini-3.5-flash-lite',
    preferences: { includeResearch: true, includeIndependentReview: true, runAvailableTests: true },
    budget: { ...DEFAULT_RUN_BUDGET, maxMessagesPerRun: 3 },
    timing: createEmptyRunTimingSummary('run_1'),
    finalSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    lastCheckpointId: null,
  };
  await store.createRun(run);
  const task: TaskRecord = {
    taskId: 't1',
    runId: 'run_1',
    projectId: 'proj_1',
    title: 'Review changes',
    objective: 'Independently verify patch',
    assignedAgent: 'reviewer',
    priority: 'high',
    dependsOn: [],
    status: 'RUNNING',
    inputEvidenceIds: [],
    outputEvidenceIds: [],
    createdAt: now,
    updatedAt: now,
    attemptCount: 1,
    maxAttempts: 2,
    timeoutAt: null,
    requiresApproval: false,
    readOnly: true,
    timing: createEmptyTaskTiming(now),
  };
  await store.upsertTasks([task]);
  return { store, run, task, bus: new AgentMessageBus(store), evidence: new EvidenceStore(store) };
}

describe('Multi-Agent Batch 6: Message Bus, Evidence Store & Context Builder', () => {
  it('validates, redacts, audits, and caps agent-to-agent messages', async () => {
    const { bus, store } = await setupFixture();

    const badAgent = await bus.publish({
      runId: 'run_1',
      taskId: 't1',
      fromAgent: 'security',
      toAgent: 'reviewer',
      messageType: 'REVIEW_REQUEST',
      payload: { summary: 'nope' },
    });
    assert.equal(badAgent.ok, false);

    const badTask = await bus.publish({
      runId: 'run_1',
      taskId: 'foreign_task',
      fromAgent: 'developer',
      toAgent: 'reviewer',
      messageType: 'REVIEW_REQUEST',
      payload: { summary: 'nope' },
    });
    assert.equal(badTask.ok, false);

    const m1 = await bus.publish({
      runId: 'run_1',
      taskId: 't1',
      fromAgent: 'developer',
      toAgent: 'reviewer',
      messageType: 'REVIEW_REQUEST',
      correlationId: 'corr_1',
      payload: { summary: 'Check patch token=ghp_123456789012345678901234' },
    });
    assert.equal(m1.ok, true);
    if (m1.ok) {
      assert.ok(!String(m1.message.payload.summary).includes('ghp_123456789012345678901234'));
    }

    assert.equal((await bus.getInbox('run_1', 'reviewer', { taskId: 't1' })).length, 1);
    assert.equal((await bus.getThread('run_1', 'corr_1')).length, 1);
    assert.equal((await store.listEvents('run_1')).length, 1);

    await bus.publish({ runId: 'run_1', taskId: 't1', fromAgent: 'reviewer', toAgent: 'lead', messageType: 'REVIEW_RESULT', payload: { summary: '2' } });
    await bus.publish({ runId: 'run_1', taskId: 't1', fromAgent: 'lead', toAgent: 'testing', messageType: 'TEST_REQUEST', payload: { summary: '3' } });
    const overCap = await bus.publish({ runId: 'run_1', taskId: 't1', fromAgent: 'testing', toAgent: 'lead', messageType: 'TEST_RESULT', payload: { summary: '4' } });
    assert.equal(overCap.ok, false);
  });

  it('records SHA-256 redacted evidence, bounds summaries, and links to task outputs', async () => {
    const { evidence, store } = await setupFixture();
    const res = await evidence.record({
      runId: 'run_1',
      taskId: 't1',
      agentId: 'developer',
      evidenceType: 'ARTIFACT_READ',
      sourceTool: 'read_manifest',
      sourceReference: 'AndroidManifest.xml',
      summary: `Found key AIzaSySecretKeyValue123456789 ${'A'.repeat(10_000)}`,
      payload: { ok: true, secret: 'should_redact' },
      confidence: 'HIGH',
      maxSummaryBytes: 512,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.evidence.contentHash.length, 64);
    assert.ok(!res.evidence.summary.includes('AIzaSySecretKeyValue123456789'));
    assert.ok(new TextEncoder().encode(res.evidence.summary).byteLength <= 512);
    assert.equal((res.evidence.redactedPayload as Record<string, unknown>).secret, '[REDACTED]');

    const updatedTask = await store.getTask('run_1', 't1');
    assert.ok(updatedTask?.outputEvidenceIds.includes(res.evidence.id));

    const found = await evidence.findByHash('run_1', res.evidence.contentHash);
    assert.equal(found?.id, res.evidence.id);
  });

  it('builds budget-bounded context prioritizing direct artifact evidence for Reviewer independence', async () => {
    const { run, task, evidence, bus } = await setupFixture();

    const emptyCtx = buildAgentTurnContext({
      agentId: 'reviewer',
      run,
      task,
      evidenceRecords: [],
      inboxMessages: [],
    });
    assert.equal(emptyCtx.hasDirectArtifactEvidence, false);
    assert.match(emptyCtx.contextText, /Independence Notice/);

    const evFinding = await evidence.record({
      runId: 'run_1',
      taskId: 't1',
      agentId: 'developer',
      evidenceType: 'FINDING',
      sourceTool: null,
      sourceReference: null,
      summary: 'Prose explanation from developer',
      payload: { prose: true },
    });
    const evDiff = await evidence.record({
      runId: 'run_1',
      taskId: 't1',
      agentId: 'developer',
      evidenceType: 'REVISION_DIFF',
      sourceTool: 'patch_working_copy_file',
      sourceReference: 'res/layout/main.xml',
      summary: 'Diff: replaced wrap_content with match_parent',
      payload: { diff: '---' },
      confidence: 'CONFIRMED',
    });
    const msg = await bus.publish({
      runId: 'run_1',
      taskId: 't1',
      fromAgent: 'developer',
      toAgent: 'reviewer',
      messageType: 'REVIEW_REQUEST',
      payload: { summary: 'Please review rev_1' },
    });

    assert.equal(evFinding.ok && evDiff.ok && msg.ok, true);
    if (!evFinding.ok || !evDiff.ok || !msg.ok) return;

    const fullCtx = buildAgentTurnContext({
      agentId: 'reviewer',
      run,
      task,
      evidenceRecords: [evFinding.evidence, evDiff.evidence],
      inboxMessages: [msg.message],
      budgetCharsOverride: 1500,
    });
    assert.equal(fullCtx.hasDirectArtifactEvidence, true);
    assert.ok(fullCtx.contextText.indexOf(evDiff.evidence.id) < fullCtx.contextText.indexOf(evFinding.evidence.id));
    assert.ok(fullCtx.charCount <= 1650);
  });
});
