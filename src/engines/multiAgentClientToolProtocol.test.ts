import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  ApprovalService,
  drainPendingClientTools,
  type MultiAgentApiClient,
} from '../features/ai/multiAgent/index.ts';
import { EvidenceStore } from '../../server/multiAgent/evidenceStore.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/index.ts';
import { CentralToolBroker } from '../../server/multiAgent/toolBroker.ts';

async function seedRun(store: InMemoryMultiAgentStore) {
  const now = '2026-12-28T02:00:00.000Z';
  await store.createRun({
    id: 'run_proto_1',
    ownerId: 'owner_1',
    projectId: 'proj_1',
    status: 'EXECUTING',
    userRequest: 'Inspect manifest safely',
    autonomyLevel: 1,
    agentMode: 'single',
    modelName: 'gemini-3.5-flash-lite',
    preferences: {
      includeResearch: false,
      includeIndependentReview: false,
      runAvailableTests: false,
    },
    budget: {
      maxConcurrentAgents: 1,
      maxTasksPerRun: 5,
      maxTaskAttempts: 2,
      maxAgentTurnsPerTask: 4,
      maxToolCallsPerTask: 10,
      maxToolCallsPerRun: 20,
      maxMessagesPerRun: 20,
      maxRevisionCycles: 1,
      maxReviewCycles: 1,
      maxRunDurationMs: null,
      perCallTimeoutMs: 10_000,
      heartbeatLeaseMs: 30_000,
      maxMessagePayloadBytes: 16_384,
      maxEvidenceSummaryBytes: 4096,
    },
    timing: {
      runId: 'run_proto_1',
      startedAt: now,
      completedAt: null,
      totalElapsedMs: 0,
      totalActiveAgentMs: 0,
      totalPausedMs: 0,
      perAgent: {
        lead: {
          agentId: 'lead',
          displayName: 'Lead AI',
          taskCount: 1,
          completedCount: 0,
          failedCount: 0,
          totalActiveDurationMs: 0,
          totalQueueWaitMs: 0,
          totalPausedDurationMs: 0,
          averageTaskDurationMs: 0,
          activeRunStartedAt: now,
        },
        developer: {
          agentId: 'developer',
          displayName: 'Developer AI',
          taskCount: 0,
          completedCount: 0,
          failedCount: 0,
          totalActiveDurationMs: 0,
          totalQueueWaitMs: 0,
          totalPausedDurationMs: 0,
          averageTaskDurationMs: 0,
          activeRunStartedAt: null,
        },
        reviewer: {
          agentId: 'reviewer',
          displayName: 'Reviewer AI',
          taskCount: 0,
          completedCount: 0,
          failedCount: 0,
          totalActiveDurationMs: 0,
          totalQueueWaitMs: 0,
          totalPausedDurationMs: 0,
          averageTaskDurationMs: 0,
          activeRunStartedAt: null,
        },
        research: {
          agentId: 'research',
          displayName: 'Research AI',
          taskCount: 0,
          completedCount: 0,
          failedCount: 0,
          totalActiveDurationMs: 0,
          totalQueueWaitMs: 0,
          totalPausedDurationMs: 0,
          averageTaskDurationMs: 0,
          activeRunStartedAt: null,
        },
        testing: {
          agentId: 'testing',
          displayName: 'Testing AI',
          taskCount: 0,
          completedCount: 0,
          failedCount: 0,
          totalActiveDurationMs: 0,
          totalQueueWaitMs: 0,
          totalPausedDurationMs: 0,
          averageTaskDurationMs: 0,
          activeRunStartedAt: null,
        },
      },
    },
    finalSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    lastCheckpointId: null,
  });

  await store.upsertTasks([
    {
      taskId: 't_lead_1',
      runId: 'run_proto_1',
      projectId: 'proj_1',
      title: 'Read Manifest',
      objective: 'Read AndroidManifest.xml',
      assignedAgent: 'lead',
      priority: 'normal',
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
      timing: {
        createdAt: now,
        queuedAt: now,
        startedAt: now,
        completedAt: null,
        queueWaitMs: 0,
        activeDurationMs: 0,
        pausedDurationMs: 0,
        totalElapsedMs: 0,
        attemptCount: 1,
        lastHeartbeatAt: now,
      },
    },
  ]);
}

describe('Batch 4: Reliable Android <-> Backend Tool Protocol', () => {
  it('advances queued -> delivered -> acknowledged -> running -> result_pending -> completed with linked evidence', async () => {
    const store = new InMemoryMultiAgentStore();
    await seedRun(store);
    const broker = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());

    const inv = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      taskId: 't_lead_1',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
      nowIso: '2026-12-28T02:01:00.000Z',
    });
    assert.equal(inv.status, 'PENDING_CLIENT_EXECUTION');
    if (inv.status !== 'PENDING_CLIENT_EXECUTION') return;

    const delivered = await broker.listPendingClientRequestsAsync('run_proto_1', 'owner_1', {
      sessionId: 'cli_sess_1',
      nowIso: '2026-12-28T02:01:05.000Z',
    });
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]!.status, 'delivered');
    assert.equal(delivered[0]!.deliveredAt, '2026-12-28T02:01:05.000Z');

    // Workspace mismatch rejected
    const badWs = await broker.ackClientToolRequest({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      workspaceId: 'proj_wrong',
      nowIso: '2026-12-28T02:01:06.000Z',
    });
    assert.equal(badWs.ok, false);
    if (!badWs.ok) assert.equal(badWs.code, 'WORKSPACE_MISMATCH');

    const ack1 = await broker.ackClientToolRequest({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      workspaceId: 'proj_1',
      nowIso: '2026-12-28T02:01:10.000Z',
    });
    assert.equal(ack1.ok, true);
    if (ack1.ok) {
      assert.equal(ack1.deduplicated, false);
      assert.equal(ack1.request.status, 'acknowledged');
      assert.equal(ack1.request.acknowledgedAt, '2026-12-28T02:01:10.000Z');
    }

    // Duplicate ack is safely deduplicated
    const ack2 = await broker.ackClientToolRequest({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      nowIso: '2026-12-28T02:01:11.000Z',
    });
    assert.equal(ack2.ok, true);
    if (ack2.ok) assert.equal(ack2.deduplicated, true);

    const runProg = await broker.reportClientToolProgress({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      status: 'running',
      progressPercent: 45,
      message: 'Parsing manifest XML',
      nowIso: '2026-12-28T02:01:15.000Z',
    });
    assert.equal(runProg.ok, true);
    if (runProg.ok) {
      assert.equal(runProg.request.status, 'running');
      assert.equal(runProg.request.progressPercent, 45);
      assert.equal(runProg.request.startedAt, '2026-12-28T02:01:15.000Z');
    }

    const resPend = await broker.reportClientToolProgress({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      status: 'result_pending',
      progressPercent: 95,
      nowIso: '2026-12-28T02:01:20.000Z',
    });
    assert.equal(resPend.ok, true);

    const submitted = await broker.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      ok: true,
      summary: 'Manifest parsed',
      result: { packageName: 'com.demo.rea' },
      sourceReference: 'AndroidManifest.xml',
      toolVersion: '2.0.45',
      deviceContext: { platform: 'android', shizuku: false },
      evidenceRefs: ['AndroidManifest.xml'],
      resultIdempotencyKey: 'res_idem_1',
      submittedAt: '2026-12-28T02:01:22.000Z',
      nowIso: '2026-12-28T02:01:22.000Z',
    });
    assert.equal(submitted.ok, true);
    if (!submitted.ok) return;
    assert.equal(submitted.deduplicated, false);
    assert.ok(submitted.evidenceId);

    const receipt = await store.getToolReceipt(inv.requestId);
    assert.ok(receipt);
    assert.equal(receipt.evidenceId, submitted.evidenceId);
    assert.equal(receipt.toolVersion, '2.0.45');
    assert.equal(receipt.clientSessionId, 'cli_sess_1');
    assert.deepEqual(receipt.evidenceRefs, ['AndroidManifest.xml']);

    // Idempotent retry with matching resultIdempotencyKey succeeds without duplicate evidence
    const retry = await broker.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      ok: true,
      summary: 'Manifest parsed',
      resultIdempotencyKey: 'res_idem_1',
      nowIso: '2026-12-28T02:01:25.000Z',
    });
    assert.equal(retry.ok, true);
    if (retry.ok) {
      assert.equal(retry.deduplicated, true);
      assert.equal(retry.evidenceId, submitted.evidenceId);
    }
    assert.equal((await store.listEvidence('run_proto_1')).length, 1);

    // Non-idempotent replay without matching key stays rejected
    const replay = await broker.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_sess_1',
      ok: true,
      summary: 'Spoof replay',
      nowIso: '2026-12-28T02:01:26.000Z',
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, 'UNKNOWN_OR_COMPLETED_REQUEST');
  });

  it('recovers durable requests after restart and rejects stale sessions after reconnect nonce rotation', async () => {
    const store = new InMemoryMultiAgentStore();
    await seedRun(store);
    const broker1 = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());

    const inv = await broker1.invoke({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      taskId: 't_lead_1',
      agentId: 'lead',
      toolName: 'list_projects',
      arguments: {},
      nowIso: '2026-12-28T02:02:00.000Z',
    });
    assert.equal(inv.status, 'PENDING_CLIENT_EXECUTION');
    if (inv.status !== 'PENDING_CLIENT_EXECUTION') return;

    await broker1.listPendingClientRequestsAsync('run_proto_1', 'owner_1', {
      sessionId: 'cli_old',
      nowIso: '2026-12-28T02:02:05.000Z',
    });

    // Simulate backend restart with fresh broker instance
    const broker2 = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());
    const recovered = await broker2.listPendingClientRequestsAsync('run_proto_1', 'owner_1', {
      sessionId: 'cli_new',
      reconnect: true,
      nowIso: '2026-12-28T02:02:30.000Z',
    });
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]!.requestId, inv.requestId);
    assert.notEqual(recovered[0]!.nonce, inv.nonce);
    assert.equal(recovered[0]!.targetSessionId, 'cli_new');

    // Old session using new nonce is rejected as SESSION_MISMATCH
    const staleAck = await broker2.ackClientToolRequest({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: recovered[0]!.nonce,
      sessionId: 'cli_old',
      nowIso: '2026-12-28T02:02:35.000Z',
    });
    assert.equal(staleAck.ok, false);
    if (!staleAck.ok) assert.equal(staleAck.code, 'SESSION_MISMATCH');

    // Old nonce from old session is rejected as INVALID_NONCE
    const staleResult = await broker2.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: inv.nonce,
      sessionId: 'cli_old',
      ok: true,
      summary: 'Old session spoof',
      nowIso: '2026-12-28T02:02:36.000Z',
    });
    assert.equal(staleResult.ok, false);
    if (!staleResult.ok) assert.equal(staleResult.code, 'INVALID_NONCE');

    // New session completes cleanly
    const freshOk = await broker2.submitClientToolResult({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
      nonce: recovered[0]!.nonce,
      sessionId: 'cli_new',
      ok: true,
      summary: 'Reconnected session completed',
      result: { count: 1 },
      nowIso: '2026-12-28T02:02:40.000Z',
    });
    assert.equal(freshOk.ok, true);
  });

  it('reports waiting_for_permission when required capability is missing and skips expired requests', async () => {
    const reported: string[] = [];
    let runnerCalls = 0;
    const mockClient = {
      getClientSessionId: () => 'cli_test',
      listPendingClientTools: async () => ({
        ok: true as const,
        runId: 'run_1',
        requests: [
          {
            requestId: 'req_cap',
            nonce: 'aabbccddeeff00112233445566778899',
            runId: 'run_1',
            taskId: 't1',
            agentId: 'lead' as const,
            ownerId: 'owner_1',
            toolName: 'run_shizuku_probe',
            arguments: {},
            requiredCapability: 'shizuku_permission',
            createdAt: '2026-12-28T02:00:00.000Z',
            expiresAtMs: Date.parse('2026-12-28T03:00:00.000Z'),
          },
          {
            requestId: 'req_exp',
            nonce: '11223344556677889900aabbccddeeff',
            runId: 'run_1',
            taskId: 't1',
            agentId: 'lead' as const,
            ownerId: 'owner_1',
            toolName: 'read_manifest',
            arguments: {},
            createdAt: '2026-12-28T01:00:00.000Z',
            expiresAtMs: Date.parse('2026-12-28T01:10:00.000Z'),
          },
        ],
      }),
      acknowledgeClientTool: async () => ({ ok: true as const, request: {}, deduplicated: false }),
      reportClientToolProgress: async (_r: string, id: string, p: { status: string }) => {
        reported.push(`${id}:${p.status}`);
        return { ok: true as const, request: {}, deduplicated: false };
      },
      submitClientToolResult: async () => ({
        ok: true as const,
        evidenceId: null,
        summary: 'ok',
        result: null,
      }),
    } as unknown as MultiAgentApiClient;

    const outcome = await drainPendingClientTools({
      client: mockClient,
      runId: 'run_1',
      availableCapabilities: new Set<string>(['indexeddb']),
      nowMs: () => Date.parse('2026-12-28T02:05:00.000Z'),
      retryDelayMs: 0,
      toolRunner: async () => {
        runnerCalls += 1;
        return { ok: true, summary: 'Should not run' };
      },
    });

    assert.equal(runnerCalls, 0);
    assert.equal(outcome.skipped, 2);
    assert.deepEqual(reported, ['req_cap:waiting_for_permission']);
  });

  it('supports owner-scoped single client tool cancellation', async () => {
    const store = new InMemoryMultiAgentStore();
    await seedRun(store);
    const broker = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());
    const inv = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      taskId: 't_lead_1',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(inv.status, 'PENDING_CLIENT_EXECUTION');
    if (inv.status !== 'PENDING_CLIENT_EXECUTION') return;

    const wrongOwner = await broker.cancelClientToolRequest({
      ownerId: 'owner_other',
      runId: 'run_proto_1',
      requestId: inv.requestId,
    });
    assert.equal(wrongOwner, null);

    const cancelled = await broker.cancelClientToolRequest({
      ownerId: 'owner_1',
      runId: 'run_proto_1',
      requestId: inv.requestId,
    });
    assert.ok(cancelled);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(broker.listPendingClientRequests('run_proto_1', 'owner_1').length, 0);
  });

  it('keeps migration 005_client_tool_protocol.sql additive and secret-free', () => {
    const sql = readFileSync(
      join(process.cwd(), 'server/multiAgent/store/migrations/005_client_tool_protocol.sql'),
      'utf8',
    );
    assert.match(sql, /ALTER TABLE ai_tool_requests/i);
    assert.match(sql, /ALTER TABLE ai_tool_receipts/i);
    assert.match(sql, /idx_ai_tool_requests_session/i);
    assert.match(sql, /delivered_at/i);
    assert.match(sql, /acknowledged_at/i);
    assert.match(sql, /tool_version/i);
    assert.match(sql, /device_context_json/i);
    assert.match(sql, /result_idempotency_key/i);
    assert.equal(/DATABASE_URL/i.test(sql), false);
  });
});
