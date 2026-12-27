import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApprovalService,
  DEFAULT_RUN_BUDGET,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import {
  CentralToolBroker,
  EvidenceStore,
  InMemoryMultiAgentStore,
} from '../../server/multiAgent/index.ts';

async function setupBroker(opts?: { autonomyLevel?: 0 | 1 | 2 | 3; maxToolCallsPerTask?: number; readOnly?: boolean }) {
  const store = new InMemoryMultiAgentStore();
  const evidence = new EvidenceStore(store);
  const approvals = new ApprovalService();
  const now = '2026-12-27T10:00:00.000Z';

  const run: RunRecord = {
    id: 'run_1',
    ownerId: 'owner_1',
    projectId: 'proj_1',
    status: 'EXECUTING',
    userRequest: 'Inspect and push safely',
    autonomyLevel: opts?.autonomyLevel ?? 3,
    agentMode: 'multi',
    modelName: 'gemini-3.5-flash-lite',
    preferences: { includeResearch: true, includeIndependentReview: true, runAvailableTests: true },
    budget: {
      ...DEFAULT_RUN_BUDGET,
      maxToolCallsPerTask: opts?.maxToolCallsPerTask ?? 10,
    },
    timing: createEmptyRunTimingSummary('run_1'),
    finalSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    lastCheckpointId: null,
  };
  await store.createRun(run);

  const task: TaskRecord = {
    taskId: 't_dev',
    runId: 'run_1',
    projectId: 'proj_1',
    title: 'Developer task',
    objective: 'Inspect manifest and push changes',
    assignedAgent: 'developer',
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
    readOnly: opts?.readOnly ?? false,
    timing: createEmptyTaskTiming(now),
  };
  await store.upsertTasks([task]);

  let serverCalls = 0;
  const broker = new CentralToolBroker(
    store,
    evidence,
    approvals,
    async (toolName, _args) => {
      serverCalls += 1;
      return {
        ok: true,
        summary: `Server executed ${toolName} token=ghp_123456789012345678901234`,
        result: { pushed: true, password: 'hidden' },
        sourceReference: 'github.com/owner/repo',
      };
    },
  );

  return { store, evidence, approvals, broker, getServerCalls: () => serverCalls };
}

describe('Multi-Agent Batch 7: Central Tool Broker (Hybrid Bridge)', () => {
  it('blocks unauthorized owner, unassigned agent, and enforces tool budgets', async () => {
    const { broker } = await setupBroker({ maxToolCallsPerTask: 1 });

    const wrongOwner = await broker.invoke({
      ownerId: 'intruder',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(wrongOwner.status, 'DENIED');
    if (wrongOwner.status === 'DENIED') assert.equal(wrongOwner.code, 'RUN_NOT_FOUND');

    const wrongAgent = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'reviewer',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(wrongAgent.status, 'DENIED');
    if (wrongAgent.status === 'DENIED') assert.equal(wrongAgent.code, 'AGENT_NOT_ASSIGNED');

    const first = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(first.status, 'PENDING_CLIENT_EXECUTION');

    const second = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'list_classes',
      arguments: {},
    });
    assert.equal(second.status, 'DENIED');
    if (second.status === 'DENIED') assert.equal(second.code, 'TASK_TOOL_BUDGET_EXCEEDED');
  });

  it('requires and consumes single-use human approval for server Git push tools and redacts evidence', async () => {
    const { broker, approvals, store, getServerCalls } = await setupBroker({ autonomyLevel: 3 });

    const needApproval = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'owner/repo', branch: 'main' },
    });
    assert.equal(needApproval.status, 'APPROVAL_REQUIRED');
    assert.equal(getServerCalls(), 0);
    if (needApproval.status !== 'APPROVAL_REQUIRED') return;

    const approved = approvals.approve(needApproval.approvalId, 'owner@example.com');
    assert.equal(approved.ok, true);

    const executed = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'owner/repo', branch: 'main' },
    });
    assert.equal(executed.status, 'EXECUTED');
    assert.equal(getServerCalls(), 1);
    if (executed.status === 'EXECUTED') {
      assert.ok(!executed.summary.includes('ghp_123456789012345678901234'));
      assert.equal((executed.result as Record<string, unknown>).password, '[REDACTED]');
      assert.ok(executed.evidenceId);
    }

    // Replaying the same call must require a fresh approval
    const replay = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'owner/repo', branch: 'main' },
    });
    assert.equal(replay.status, 'APPROVAL_REQUIRED');
    assert.equal(getServerCalls(), 1);

    assert.ok((await store.listEvidence('run_1')).length >= 1);
  });

  it('dispatches client IndexedDB tools with one-time nonces and blocks forged or replayed results', async () => {
    const { broker, store } = await setupBroker({ autonomyLevel: 2 });

    const req = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_1',
      taskId: 't_dev',
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(req.status, 'PENDING_CLIENT_EXECUTION');
    if (req.status !== 'PENDING_CLIENT_EXECUTION') return;

    assert.equal(broker.listPendingClientRequests('run_1', 'owner_1').length, 1);

    // Wrong nonce rejected
    const badNonce = await broker.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_1',
      requestId: req.requestId,
      nonce: 'deadbeef',
      ok: true,
      summary: 'Spoofed',
      result: {},
    });
    assert.equal(badNonce.ok, false);
    if (!badNonce.ok) assert.equal(badNonce.code, 'INVALID_NONCE');

    // Correct nonce accepted & secrets redacted
    const okRes = await broker.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_1',
      requestId: req.requestId,
      nonce: req.nonce,
      ok: true,
      summary: 'Read AndroidManifest.xml',
      result: { packageName: 'com.example.app', apiKey: 'AIzaSyFakeSecret1234567890' },
      sourceReference: 'AndroidManifest.xml',
      durationMs: 42,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal((okRes.result as Record<string, unknown>).apiKey, '[REDACTED]');
      assert.ok(okRes.evidenceId);
    }

    // Replaying same nonce rejected
    const replayRes = await broker.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_1',
      requestId: req.requestId,
      nonce: req.nonce,
      ok: true,
      summary: 'Replay',
      result: {},
    });
    assert.equal(replayRes.ok, false);
    assert.equal(broker.listPendingClientRequests('run_1', 'owner_1').length, 0);
    assert.equal((await store.listEvidence('run_1')).length, 1);
  });
});
