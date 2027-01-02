import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AiApiError } from '../features/ai/reaAgentClient.ts';
import {
  drainPendingClientTools,
  startMultiAgentPoller,
  type MultiAgentApiClient,
  type MultiAgentRunSnapshot,
} from '../features/ai/multiAgent/multiAgentClient.ts';
import { evaluateTaskCompletionEvidence } from '../features/ai/multiAgent/completionEvidence.ts';
import { ApprovalService } from '../features/ai/multiAgent/approvalService.ts';
import { DEFAULT_RUN_BUDGET, aggregateRunTiming } from '../features/ai/multiAgent/index.ts';
import { EvidenceStore } from '../../server/multiAgent/evidenceStore.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { CentralToolBroker } from '../../server/multiAgent/toolBroker.ts';

async function seedRunForTimeoutTest(store: InMemoryMultiAgentStore) {
  const now = new Date().toISOString();
  const timing = aggregateRunTiming('run_timeout_1', now, null, [], now);
  await store.createRun({
    id: 'run_timeout_1',
    ownerId: 'owner_1',
    projectId: 'proj_1',
    status: 'EXECUTING',
    userRequest: 'Inspect manifest',
    autonomyLevel: 2,
    agentMode: 'single',
    modelName: 'gemini-3.5-flash-lite',
    preferences: {
      includeResearch: false,
      includeIndependentReview: false,
      runAvailableTests: false,
    },
    budget: { ...DEFAULT_RUN_BUDGET },
    timing,
    finalSummary: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    lastCheckpointId: null,
  });
  await store.upsertTasks([
    {
      taskId: 'task_dev_1',
      runId: 'run_timeout_1',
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

describe('Codespace CLIENT_TOOL_TIMEOUT root-cause fixes (v2.2.19)', () => {
  it('recovers from 403 SESSION_MISMATCH on ack via one bounded reconnect instead of silently poisoning handledIds', async () => {
    const oldNonce = '11111111111111112222222222222222';
    const newNonce = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    let reconnectCalls = 0;
    const ackNonces: string[] = [];
    const submittedNonces: string[] = [];

    const mockClient = {
      getClientSessionId: () => 'cli_newsession',
      listPendingClientTools: async (_runId: string, _signal?: AbortSignal, opts?: { reconnect?: boolean }) => {
        if (opts?.reconnect) {
          reconnectCalls += 1;
          return {
            ok: true as const,
            runId: 'run_1',
            serverNowMs: Date.now(),
            requests: [
              {
                requestId: 'ctool_up_1',
                nonce: newNonce,
                runId: 'run_1',
                taskId: 't1',
                agentId: 'developer' as const,
                ownerId: 'owner_1',
                toolName: 'codespace_upload_active_apk',
                arguments: {},
                createdAt: new Date().toISOString(),
                expiresAtMs: Date.now() + 60_000,
              },
            ],
          };
        }
        return {
          ok: true as const,
          runId: 'run_1',
          serverNowMs: Date.now(),
          requests: [
            {
              requestId: 'ctool_up_1',
              nonce: oldNonce,
              runId: 'run_1',
              taskId: 't1',
              agentId: 'developer' as const,
              ownerId: 'owner_1',
              toolName: 'codespace_upload_active_apk',
              arguments: {},
              createdAt: new Date().toISOString(),
              expiresAtMs: Date.now() + 60_000,
            },
          ],
        };
      },
      acknowledgeClientTool: async (_r: string, _id: string, p: { nonce: string }) => {
        ackNonces.push(p.nonce);
        if (p.nonce === oldNonce) {
          throw new AiApiError('Tool request is bound to a newer device session.', {
            status: 403,
            code: 'SESSION_MISMATCH',
          });
        }
        return { ok: true as const, request: {}, deduplicated: false };
      },
      reportClientToolProgress: async () => ({ ok: true as const, request: {}, deduplicated: false }),
      submitClientToolResult: async (_r: string, _id: string, p: { nonce: string }) => {
        submittedNonces.push(p.nonce);
        return { ok: true as const, evidenceId: 'ev_1', summary: 'uploaded', result: {} };
      },
    } as unknown as MultiAgentApiClient;

    const outcome = await drainPendingClientTools({
      client: mockClient,
      runId: 'run_1',
      retryDelayMs: 0,
      toolRunner: async () => ({ ok: true, summary: 'Uploaded ok' }),
    });

    assert.equal(reconnectCalls, 1);
    assert.deepEqual(ackNonces, [oldNonce, newNonce]);
    assert.deepEqual(submittedNonces, [newNonce]);
    assert.equal(outcome.executed, 1);
    assert.equal(outcome.skipped, 0);
  });

  it('releases handledIds on transient 503 ack failures so the next poll retries', async () => {
    let ackAttempt = 0;
    const handled = new Set<string>();
    const mockClient = {
      getClientSessionId: () => 'cli_1',
      listPendingClientTools: async () => ({
        ok: true as const,
        runId: 'run_1',
        serverNowMs: Date.now(),
        requests: [
          {
            requestId: 'ctool_retry_1',
            nonce: 'bbbbbbbbbbbbbbbbcccccccccccccccc',
            runId: 'run_1',
            taskId: 't1',
            agentId: 'developer' as const,
            ownerId: 'owner_1',
            toolName: 'codespace_upload_active_apk',
            arguments: {},
            createdAt: new Date().toISOString(),
            expiresAtMs: Date.now() + 60_000,
          },
        ],
      }),
      acknowledgeClientTool: async () => {
        ackAttempt += 1;
        if (ackAttempt === 1) {
          throw new AiApiError('Backend temporarily unavailable', { status: 503, code: 'UNAVAILABLE' });
        }
        return { ok: true as const, request: {}, deduplicated: false };
      },
      submitClientToolResult: async () => ({
        ok: true as const,
        evidenceId: 'ev_1',
        summary: 'ok',
        result: {},
      }),
    } as unknown as MultiAgentApiClient;

    const first = await drainPendingClientTools({
      client: mockClient,
      runId: 'run_1',
      handledIds: handled,
      retryDelayMs: 0,
      toolRunner: async () => ({ ok: true, summary: 'ok' }),
    });
    assert.equal(first.skipped, 1);
    assert.equal(handled.has('ctool_retry_1'), false);

    const second = await drainPendingClientTools({
      client: mockClient,
      runId: 'run_1',
      handledIds: handled,
      retryDelayMs: 0,
      toolRunner: async () => ({ ok: true, summary: 'ok' }),
    });
    assert.equal(second.executed, 1);
    assert.equal(ackAttempt, 2);
  });

  it('uses serverNowMs offset so skewed device clocks do not silently drop valid requests', async () => {
    const serverNow = Date.now() - 25 * 60 * 1000;
    let ran = 0;
    const mockClient = {
      getClientSessionId: () => 'cli_clock',
      listPendingClientTools: async () => ({
        ok: true as const,
        runId: 'run_1',
        serverNowMs: serverNow,
        requests: [
          {
            requestId: 'ctool_skew_1',
            nonce: 'ddddddddddddddddeeeeeeeeeeeeeeee',
            runId: 'run_1',
            taskId: 't1',
            agentId: 'developer' as const,
            ownerId: 'owner_1',
            toolName: 'codespace_upload_active_apk',
            arguments: {},
            createdAt: new Date(serverNow).toISOString(),
            expiresAtMs: serverNow + 10 * 60 * 1000,
          },
        ],
      }),
      acknowledgeClientTool: async () => ({ ok: true as const, request: {}, deduplicated: false }),
      submitClientToolResult: async () => ({
        ok: true as const,
        evidenceId: 'ev_1',
        summary: 'ok',
        result: {},
      }),
    } as unknown as MultiAgentApiClient;

    const outcome = await drainPendingClientTools({
      client: mockClient,
      runId: 'run_1',
      retryDelayMs: 0,
      toolRunner: async () => {
        ran += 1;
        return { ok: true, summary: 'ok' };
      },
    });
    assert.equal(ran, 1);
    assert.equal(outcome.executed, 1);
  });

  it('delivers onSnapshot immediately in startMultiAgentPoller without stalling behind slow client tool execution', async () => {
    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    let snapshotDelivered = false;
    const now = new Date().toISOString();
    const snap = {
      run: {
        id: 'run_nb_1',
        ownerId: 'owner_1',
        projectId: 'proj_1',
        status: 'EXECUTING',
        userRequest: 'Upload',
        autonomyLevel: 4,
        agentMode: 'multi',
        modelName: 'gemini-3.5-flash-lite',
        preferences: {
          includeResearch: false,
          includeIndependentReview: false,
          runAvailableTests: false,
        },
        budget: { ...DEFAULT_RUN_BUDGET },
        timing: aggregateRunTiming('run_nb_1', now, null, [], now),
        finalSummary: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        lastCheckpointId: null,
      },
      tasks: [],
      approvals: [],
      messages: [],
      evidence: [],
      pendingClientTools: [
        {
          requestId: 'ctool_slow_1',
          nonce: '1234567890abcdef1234567890abcdef',
          runId: 'run_nb_1',
          taskId: 't1',
          agentId: 'developer' as const,
          ownerId: 'owner_1',
          toolName: 'codespace_upload_active_apk',
          arguments: {},
          createdAt: now,
          expiresAtMs: Date.now() + 60_000,
        },
      ],
      latestCheckpoint: null,
      executing: true,
    } as unknown as MultiAgentRunSnapshot;

    const mockClient = {
      getClientSessionId: () => 'cli_nb',
      getRunSnapshot: async () => snap,
      pollEvents: async () => ({ ok: true as const, events: [], lastEventId: null }),
      listPendingClientTools: async () => ({
        ok: true as const,
        runId: 'run_nb_1',
        serverNowMs: Date.now(),
        requests: snap.pendingClientTools,
      }),
      acknowledgeClientTool: async () => ({ ok: true as const, request: {}, deduplicated: false }),
      submitClientToolResult: async () => ({
        ok: true as const,
        evidenceId: null,
        summary: 'ok',
        result: null,
      }),
    } as unknown as MultiAgentApiClient;

    const poller = startMultiAgentPoller({
      client: mockClient,
      runId: 'run_nb_1',
      activeIntervalMs: 5000,
      toolRunner: async () => {
        await toolGate;
        return { ok: true, summary: 'done' };
      },
      onSnapshot: () => {
        snapshotDelivered = true;
      },
    });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(snapshotDelivered, true);
    releaseTool();
    poller.stop();
  });

  it('produces actionable stage-specific CLIENT_TOOL_TIMEOUT summaries and preserves them in completionEvidence', async () => {
    const store = new InMemoryMultiAgentStore();
    await seedRunForTimeoutTest(store);
    const broker = new CentralToolBroker(store, new EvidenceStore(store), new ApprovalService());

    const inv1 = await broker.invoke({
      ownerId: 'owner_1',
      runId: 'run_timeout_1',
      taskId: 'task_dev_1',
      agentId: 'lead',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(inv1.status, 'PENDING_CLIENT_EXECUTION');
    const waitedQueued = await broker.waitForClientToolResult(inv1.requestId, 500);
    assert.equal(waitedQueued.error, 'CLIENT_TOOL_TIMEOUT');
    assert.match(waitedQueued.summary, /status: queued/i);
    assert.match(waitedQueued.summary, /read_manifest/);

    const evidence = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      taskTitle: 'Compile, Align, Sign & Verify APK',
      taskObjective: 'Compile APK via Codespace worker',
      readOnly: false,
      requiredTools: ['codespace_upload_active_apk'],
      executions: [
        {
          toolName: 'codespace_upload_active_apk',
          ok: false,
          error: 'CLIENT_TOOL_TIMEOUT',
          summary:
            'Timed out waiting for browser workstation to poll "codespace_upload_active_apk" (300s; status: queued — keep the Team AI screen open with the APK imported).',
        },
      ],
    });
    assert.equal(evidence.ok, false);
    const combined = evidence.reasons.join(' | ');
    assert.match(combined, /CLIENT_TOOL_TIMEOUT/);
    assert.match(combined, /status: queued/i);
  });
});
