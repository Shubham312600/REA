import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ApprovalService,
  DEFAULT_RUN_BUDGET,
  computeArgumentsDigest,
  createEmptyRunTimingSummary,
  createEmptyTaskTiming,
  type RunRecord,
  type TaskRecord,
} from '../features/ai/multiAgent/index.ts';
import {
  CentralToolBroker,
  EvidenceStore,
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  hashToolNonce,
} from '../../server/multiAgent/index.ts';

async function seedRunAndTask(
  store: InMemoryMultiAgentStore,
  opts?: { autonomyLevel?: 0 | 1 | 2 | 3; maxToolCallsPerTask?: number; maxToolCallsPerRun?: number },
) {
  const now = '2026-12-28T01:00:00.000Z';
  const run: RunRecord = {
    id: 'run_durable_1',
    ownerId: 'owner_a',
    projectId: 'proj_a',
    status: 'EXECUTING',
    userRequest: 'Inspect and push changes safely',
    autonomyLevel: opts?.autonomyLevel ?? 3,
    agentMode: 'multi',
    modelName: 'gemini-3.5-flash-lite',
    preferences: { includeResearch: true, includeIndependentReview: true, runAvailableTests: true },
    budget: {
      ...DEFAULT_RUN_BUDGET,
      maxToolCallsPerTask: opts?.maxToolCallsPerTask ?? 10,
      maxToolCallsPerRun: opts?.maxToolCallsPerRun ?? 20,
    },
    timing: createEmptyRunTimingSummary('run_durable_1'),
    finalSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    lastCheckpointId: null,
  };
  await store.createRun(run);

  const task: TaskRecord = {
    taskId: 't_dev_1',
    runId: run.id,
    projectId: 'proj_a',
    title: 'Dev task',
    objective: 'Run tools safely across restarts',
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
    readOnly: false,
    timing: createEmptyTaskTiming(now),
  };
  await store.upsertTasks([task]);
  return { now, run, task };
}

describe('Batch 2: Persistent Approvals & Durable Tool Requests/Receipts', () => {
  it('survives simulated server restart for human approvals and blocks modified args or double consume', async () => {
    const store = new InMemoryMultiAgentStore();
    const { now } = await seedRunAndTask(store, { autonomyLevel: 3 });

    let serverExecCount = 0;
    const serverExecutor = async (toolName: string) => {
      serverExecCount += 1;
      return { ok: true, summary: `Executed ${toolName}`, result: { ok: true } };
    };

    // Instance 1 requests approval
    const orch1 = new MultiAgentOrchestrator({ store, serverToolExecutor: serverExecutor });
    const req = await orch1.toolBroker.invoke({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'acme/app', branch: 'main' },
      nowIso: now,
    });
    assert.equal(req.status, 'APPROVAL_REQUIRED');
    if (req.status !== 'APPROVAL_REQUIRED') return;

    // Simulate server restart: brand-new orchestrator & broker with empty in-memory caches
    const orch2 = new MultiAgentOrchestrator({ store, serverToolExecutor: serverExecutor });

    // Agent IDs cannot approve
    const agentApprove = await orch2.approveAction({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      approvalId: req.approvalId,
      userId: 'developer',
      nowIso: '2026-12-28T01:01:00.000Z',
    });
    assert.equal(agentApprove.ok, false);

    // Human approves after restart
    const humanApprove = await orch2.approveAction({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      approvalId: req.approvalId,
      userId: 'human:fb:uid_123',
      nowIso: '2026-12-28T01:01:00.000Z',
    });
    assert.equal(humanApprove.ok, true);

    // Modified arguments must NOT reuse the approval
    const tampered = await orch2.toolBroker.invoke({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'acme/app', branch: 'force-overwrite' },
      nowIso: '2026-12-28T01:02:00.000Z',
    });
    assert.equal(tampered.status, 'APPROVAL_REQUIRED');
    assert.equal(serverExecCount, 0);

    // Another restart before executing with the EXACT original arguments
    const orch3 = new MultiAgentOrchestrator({ store, serverToolExecutor: serverExecutor });
    const exec = await orch3.toolBroker.invoke({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'acme/app', branch: 'main' },
      nowIso: '2026-12-28T01:03:00.000Z',
    });
    assert.equal(exec.status, 'EXECUTED');
    assert.equal(serverExecCount, 1);

    // Approval must now be consumed and unusable on replay
    const stored = await store.getApproval(req.approvalId);
    assert.ok(stored?.consumedAt);

    const replay = await orch3.toolBroker.invoke({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      agentId: 'developer',
      toolName: 'git_push_changes',
      arguments: { repoKey: 'acme/app', branch: 'main' },
      nowIso: '2026-12-28T01:04:00.000Z',
    });
    assert.equal(replay.status, 'APPROVAL_REQUIRED');
    assert.equal(serverExecCount, 1);
  });

  it('guarantees strictly one winner under concurrent consumeApprovalAtomic calls', async () => {
    const store = new InMemoryMultiAgentStore();
    await seedRunAndTask(store);
    const digest = await computeArgumentsDigest('git_push_changes', { branch: 'main' });

    await store.upsertApproval({
      id: 'appr_race_1',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      actionType: 'GIT_WRITE',
      actionSummary: 'Push main',
      requestedByAgent: 'developer',
      status: 'APPROVED',
      approvedByUser: 'human:u1',
      toolName: 'git_push_changes',
      argumentsDigest: digest,
      workspaceId: 'proj_a',
      expiresAt: '2026-12-28T02:00:00.000Z',
      consumedAt: null,
      createdAt: '2026-12-28T01:00:00.000Z',
      decidedAt: '2026-12-28T01:01:00.000Z',
    });

    const results = await Promise.all([
      store.consumeApprovalAtomic({ approvalId: 'appr_race_1', nowIso: '2026-12-28T01:02:00.000Z' }),
      store.consumeApprovalAtomic({ approvalId: 'appr_race_1', nowIso: '2026-12-28T01:02:00.000Z' }),
      store.consumeApprovalAtomic({ approvalId: 'appr_race_1', nowIso: '2026-12-28T01:02:00.000Z' }),
    ]);

    const winners = results.filter((r) => r !== null);
    assert.equal(winners.length, 1);
  });

  it('persists tool requests with hashed nonces, survives restarts, enforces single immutable receipt, and restores tool budgets', async () => {
    const store = new InMemoryMultiAgentStore();
    const { now } = await seedRunAndTask(store, { autonomyLevel: 2, maxToolCallsPerTask: 1 });

    const broker1 = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());
    const dispatched = await broker1.invoke({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: now,
    });
    assert.equal(dispatched.status, 'PENDING_CLIENT_EXECUTION');
    if (dispatched.status !== 'PENDING_CLIENT_EXECUTION') return;

    // Nonce must NEVER be stored in plaintext inside ai_tool_requests
    const reqRow = await store.getToolRequest(dispatched.requestId);
    assert.ok(reqRow);
    assert.notEqual(reqRow!.nonceHash, dispatched.nonce);
    assert.equal(reqRow!.nonceHash, hashToolNonce(dispatched.nonce));

    // Simulate restart: new broker instance must STILL enforce persisted tool budget
    const broker2 = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());
    const overBudget = await broker2.invoke({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      agentId: 'developer',
      toolName: 'list_classes',
      arguments: {},
      nowIso: '2026-12-28T01:01:00.000Z',
    });
    assert.equal(overBudget.status, 'DENIED');
    if (overBudget.status === 'DENIED') {
      assert.equal(overBudget.code, 'TASK_TOOL_BUDGET_EXCEEDED');
    }

    // Wrong owner / wrong nonce rejected after restart
    const wrongOwner = await broker2.submitClientToolResult({
      ownerId: 'owner_evil',
      runId: 'run_durable_1',
      requestId: dispatched.requestId,
      nonce: dispatched.nonce,
      ok: true,
      summary: 'Spoof owner',
    });
    assert.equal(wrongOwner.ok, false);
    if (!wrongOwner.ok) assert.equal(wrongOwner.code, 'REQUEST_SCOPE_MISMATCH');

    const wrongNonce = await broker2.submitClientToolResult({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      requestId: dispatched.requestId,
      nonce: '00112233445566778899aabbccddeeff',
      ok: true,
      summary: 'Spoof nonce',
    });
    assert.equal(wrongNonce.ok, false);
    if (!wrongNonce.ok) assert.equal(wrongNonce.code, 'INVALID_NONCE');

    // Valid completion after restart writes exactly one immutable receipt
    const ok = await broker2.submitClientToolResult({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      requestId: dispatched.requestId,
      nonce: dispatched.nonce,
      ok: true,
      summary: 'Manifest read cleanly',
      result: { packageName: 'com.acme.app' },
      nowIso: '2026-12-28T01:02:00.000Z',
    });
    assert.equal(ok.ok, true);

    const replay = await broker2.submitClientToolResult({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      requestId: dispatched.requestId,
      nonce: dispatched.nonce,
      ok: true,
      summary: 'Replay attempt',
      nowIso: '2026-12-28T01:03:00.000Z',
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, 'UNKNOWN_OR_COMPLETED_REQUEST');

    const receipts = await store.listToolReceipts('run_durable_1');
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.requestId, dispatched.requestId);
    assert.equal(receipts[0]!.summary, 'Manifest read cleanly');
  });

  it('expires stale approvals and pending tool requests during recoverPendingState()', async () => {
    const store = new InMemoryMultiAgentStore();
    await seedRunAndTask(store, { autonomyLevel: 2 });

    await store.upsertApproval({
      id: 'appr_stale_1',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      actionType: 'GIT_WRITE',
      actionSummary: 'Stale approval',
      requestedByAgent: 'developer',
      status: 'PENDING',
      approvedByUser: null,
      toolName: 'git_push_changes',
      argumentsDigest: 'abc',
      workspaceId: 'proj_a',
      expiresAt: '2026-12-28T00:30:00.000Z',
      consumedAt: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      decidedAt: null,
    });

    await store.createToolRequest({
      id: 'ctool_stale_1',
      runId: 'run_durable_1',
      taskId: 't_dev_1',
      ownerId: 'owner_a',
      agentId: 'developer',
      toolName: 'read_manifest',
      executionTarget: 'client_indexeddb',
      status: 'queued',
      nonceHash: hashToolNonce('abcdef0123456789abcdef0123456789'),
      argumentsDigest: 'def',
      redactedArguments: {},
      attemptCount: 0,
      expiresAt: '2026-12-28T00:30:00.000Z',
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
      completedAt: null,
    });

    const broker = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());
    const recovered = await broker.recoverPendingState('2026-12-28T01:00:00.000Z');
    assert.equal(recovered.expiredApprovals, 1);
    assert.equal(recovered.expiredToolRequests, 1);
    assert.equal((await store.getApproval('appr_stale_1'))?.status, 'EXPIRED');
    assert.equal((await store.getToolRequest('ctool_stale_1'))?.status, 'expired');

    // Verify expired approval cannot be approved afterward
    const orch = new MultiAgentOrchestrator({ store });
    const tryApprove = await orch.approveAction({
      ownerId: 'owner_a',
      runId: 'run_durable_1',
      approvalId: 'appr_stale_1',
      userId: 'human:u1',
      nowIso: '2026-12-28T01:01:00.000Z',
    });
    assert.equal(tryApprove.ok, false);
  });

  it('ships idempotent SQL migration 003 with cascade foreign keys and uniqueness constraints', () => {
    const sqlPath = resolve(
      process.cwd(),
      'server/multiAgent/store/migrations/003_approvals_and_tool_requests.sql',
    );
    const sql = readFileSync(sqlPath, 'utf8');
    assert.match(sql, /ADD COLUMN IF NOT EXISTS workspace_id/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS expires_at/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS ai_tool_requests/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS ai_tool_receipts/i);
    assert.match(sql, /ON DELETE CASCADE/i);
    assert.match(sql, /UNIQUE INDEX IF NOT EXISTS uq_ai_tool_receipts_request/i);
    assert.match(sql, /nonce_hash/i);
  });
});
