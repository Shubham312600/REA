import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_RUN_BUDGET,
  createEmptyTaskTiming,
  getAgentDefinition,
  isToolAllowedForAgent,
} from '../features/ai/multiAgent/agentRegistry.ts';
import {
  MultiAgentApiClient,
  drainPendingClientTools,
} from '../features/ai/multiAgent/multiAgentClient.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';
import { formatFirebaseAuthError, isCapacitorAndroidOrigin } from '../lib/firebase.ts';

describe('Multi-Agent v2.0.41: Parallel 5-Agent Execution, Live Tool Loop & Auth UX', () => {
  it('sets maxConcurrentAgents to 5 and gives Research AI full read-only inspection tools without edit rights', () => {
    assert.equal(DEFAULT_RUN_BUDGET.maxConcurrentAgents, 5);
    const research = getAgentDefinition('research');
    assert.ok(research.allowedToolNames.includes('read_manifest'));
    assert.ok(research.allowedToolNames.includes('search_code'));
    assert.ok(research.allowedToolNames.includes('read_class_code'));
    assert.equal(isToolAllowedForAgent('research', 'write_working_copy_file'), false);
    assert.equal(isToolAllowedForAgent('research', 'patch_working_copy_file'), false);
    assert.equal(research.readOnlyByDefault, true);
  });

  it('schedules all 5 agents simultaneously (dependsOn: []) in multi mode and allows Developer edits at Level 2', async () => {
    const startedAgents: string[] = [];
    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
      agentInvoker: async ({ agentId }) => {
        startedAgents.push(agentId);
        return {
          ok: true,
          agentId,
          model: 'gemini-3.5-flash-lite',
          credentialSource: 'role_key',
          text:
            agentId === 'reviewer'
              ? JSON.stringify({
                  decision: 'APPROVE',
                  summary: 'Reviewed in parallel.',
                  findings: [],
                  checksPerformed: ['Static check'],
                  checksNotPerformed: [],
                })
              : agentId === 'testing'
                ? JSON.stringify({
                    status: 'PASSED',
                    tests: [{ name: 'Preflight', status: 'PASSED', evidence: 'ok' }],
                    regressions: [],
                    remainingRisks: [],
                  })
                : `${agentId} ready`,
          steps: [],
          durationMs: 12,
          allowedToolsSent: [],
        };
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_parallel',
      request: {
        input: 'Inspect APK and adjust app label if needed',
        projectId: 'proj_parallel',
        autonomyLevel: 2,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const executed = await orch.executeRun({ ownerId: 'owner_parallel', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    const initialTasks = executed.snapshot.tasks.filter((t) =>
      ['task_lead_overview', 'task_dev_inspect', 'task_research', 'task_review', 'task_testing'].includes(t.taskId),
    );
    assert.equal(initialTasks.length, 5);
    for (const task of initialTasks) {
      assert.deepEqual(task.dependsOn, []);
    }
    const devTask = initialTasks.find((t) => t.taskId === 'task_dev_inspect');
    assert.equal(devTask?.readOnly, false);
    assert.deepEqual(
      new Set(startedAgents),
      new Set(['lead', 'developer', 'research', 'reviewer', 'testing']),
    );
  });

  it('executes live Gemini function_call loops via toolBroker, waits for client IndexedDB result, and queues post-edit review & test', async () => {
    const devRounds: Array<{ inputSteps?: unknown[] }> = [];
    let orchRef: MultiAgentOrchestrator | null = null;
    let runIdRef = '';

    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
      agentInvoker: async ({ agentId, inputSteps }) => {
        if (agentId === 'developer') {
          devRounds.push({ inputSteps });
          if (!inputSteps) {
            return {
              ok: true,
              agentId,
              model: 'gemini-3.5-flash-lite',
              credentialSource: 'role_key',
              text: '',
              steps: [
                {
                  type: 'function_call',
                  id: 'fc_patch_1',
                  name: 'patch_working_copy_file',
                  arguments: {
                    path: 'res/values/strings.xml',
                    target: 'OldApp',
                    replacement: 'NewApp',
                  },
                },
              ],
              durationMs: 15,
              allowedToolsSent: ['patch_working_copy_file'],
            };
          }
          // Second round should receive the function_result from the client tool bridge
          const resultStep = inputSteps.find(
            (s) =>
              s &&
              typeof s === 'object' &&
              (s as Record<string, unknown>)['type'] === 'function_result' &&
              (s as Record<string, unknown>)['call_id'] === 'fc_patch_1',
          ) as Record<string, unknown> | undefined;
          assert.ok(resultStep, 'Developer AI must receive function_result on round 2');
          assert.match(String(resultStep?.['result'] ?? ''), /Patched strings\.xml/);
          return {
            ok: true,
            agentId,
            model: 'gemini-3.5-flash-lite',
            credentialSource: 'role_key',
            text: 'Updated app label to NewApp in working copy.',
            steps: [],
            durationMs: 10,
            allowedToolsSent: ['patch_working_copy_file'],
          };
        }

        if (agentId === 'reviewer') {
          return {
            ok: true,
            agentId,
            model: 'gemini-3.5-flash-lite',
            credentialSource: 'role_key',
            text: JSON.stringify({
              decision: 'APPROVE',
              summary: 'Patch verified.',
              findings: [],
              checksPerformed: ['Read strings.xml'],
              checksNotPerformed: [],
            }),
            steps: [],
            durationMs: 10,
            allowedToolsSent: [],
          };
        }

        if (agentId === 'testing') {
          return {
            ok: true,
            agentId,
            model: 'gemini-3.5-flash-lite',
            credentialSource: 'role_key',
            text: JSON.stringify({
              status: 'PASSED',
              tests: [{ name: 'XML lint', status: 'PASSED', evidence: 'valid' }],
              regressions: [],
              remainingRisks: [],
            }),
            steps: [],
            durationMs: 10,
            allowedToolsSent: [],
          };
        }

        return {
          ok: true,
          agentId,
          model: 'gemini-3.5-flash-lite',
          credentialSource: 'role_key',
          text: `${agentId} finished`,
          steps: [],
          durationMs: 10,
          allowedToolsSent: [],
        };
      },
    });
    orchRef = orch;

    const created = await orch.createRun({
      ownerId: 'owner_edit',
      request: {
        input: 'Rename app label from OldApp to NewApp',
        projectId: 'proj_edit',
        autonomyLevel: 2,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    runIdRef = created.run.id;

    // Simulate the browser polling and fulfilling pending IndexedDB tool requests
    const fulfiller = setInterval(() => {
      if (!orchRef) return;
      const pending = orchRef.toolBroker.listPendingClientRequests(runIdRef, 'owner_edit');
      for (const req of pending) {
        void orchRef.toolBroker.submitClientToolResult({
          ownerId: 'owner_edit',
          runId: runIdRef,
          requestId: req.requestId,
          nonce: req.nonce,
          ok: true,
          summary: 'Patched strings.xml (1 occurrence)',
          result: { path: 'res/values/strings.xml', replacements: 1 },
        });
      }
    }, 10);

    try {
      const executed = await orch.executeRun({ ownerId: 'owner_edit', runId: runIdRef });
      assert.equal(executed.ok, true);
      if (!executed.ok) return;

      assert.equal(devRounds.length, 2);
      const eventTypes = executed.snapshot.events.map((e) => e.eventType);
      assert.ok(eventTypes.includes('AGENT_TOOL_CALL'));
      assert.ok(eventTypes.includes('AGENT_TOOL_RESULT'));
      assert.ok(eventTypes.includes('AGENT_CODE_OUTPUT'));
      assert.ok(executed.snapshot.messages.some((m) => m.messageType === 'CHANGE_APPLIED'));
      assert.ok(executed.snapshot.tasks.some((t) => t.taskId === 'task_post_edit_review'));
      assert.ok(executed.snapshot.tasks.some((t) => t.taskId === 'task_post_edit_test'));
      assert.equal(executed.snapshot.run.status, 'COMPLETED');
    } finally {
      clearInterval(fulfiller);
    }
  });

  it('cancels pending client tool waiters cleanly when a run is cancelled', async () => {
    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
    });
    const created = await orch.createRun({
      ownerId: 'owner_cancel',
      request: {
        input: 'Inspect APK',
        projectId: 'proj_c',
        autonomyLevel: 2,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    await orch.store.upsertTasks([
      {
        taskId: 'task_c',
        runId: created.run.id,
        projectId: 'proj_c',
        title: 'Inspect',
        objective: 'Inspect',
        assignedAgent: 'developer',
        priority: 'high',
        dependsOn: [],
        status: 'RUNNING',
        inputEvidenceIds: [],
        outputEvidenceIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        attemptCount: 1,
        maxAttempts: 2,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: false,
        timing: createEmptyTaskTiming(new Date().toISOString()),
      },
    ]);

    const invoked = await orch.toolBroker.invoke({
      ownerId: 'owner_cancel',
      runId: created.run.id,
      taskId: 'task_c',
      agentId: 'developer',
      toolName: 'read_manifest',
      arguments: {},
    });
    assert.equal(invoked.status, 'PENDING_CLIENT_EXECUTION');
    if (invoked.status !== 'PENDING_CLIENT_EXECUTION') return;

    const waitPromise = orch.toolBroker.waitForClientToolResult(invoked.requestId, 10_000);
    await orch.cancelRun({ ownerId: 'owner_cancel', runId: created.run.id });
    const waitResult = await waitPromise;
    assert.equal(waitResult.ok, false);
    assert.match(waitResult.error ?? '', /cancelled/i);
  });

  it('drains read-only client tools concurrently while keeping mutating tools sequential', async () => {
    const events: string[] = [];
    let releaseRead1: (() => void) | null = null;
    let releaseWrite1: (() => void) | null = null;
    let read2StartedWhileRead1Open = false;
    let write2StartedWhileWrite1Open = false;

    const fakeRequests = [
      { requestId: 'r1', nonce: 'a'.repeat(32), runId: 'run1', taskId: 't1', agentId: 'lead', ownerId: 'o1', toolName: 'read_manifest', arguments: {}, createdAt: '', expiresAtMs: Date.now() + 60_000 },
      { requestId: 'r2', nonce: 'b'.repeat(32), runId: 'run1', taskId: 't2', agentId: 'research', ownerId: 'o1', toolName: 'search_code', arguments: { query: 'x' }, createdAt: '', expiresAtMs: Date.now() + 60_000 },
      { requestId: 'w1', nonce: 'c'.repeat(32), runId: 'run1', taskId: 't3', agentId: 'developer', ownerId: 'o1', toolName: 'patch_working_copy_file', arguments: {}, createdAt: '', expiresAtMs: Date.now() + 60_000 },
      { requestId: 'w2', nonce: 'd'.repeat(32), runId: 'run1', taskId: 't3', agentId: 'developer', ownerId: 'o1', toolName: 'write_working_copy_file', arguments: {}, createdAt: '', expiresAtMs: Date.now() + 60_000 },
    ];

    const fakeClient = {
      listPendingClientTools: async () => ({ ok: true as const, runId: 'run1', requests: fakeRequests }),
      submitClientToolResult: async () => ({ ok: true as const, evidenceId: null, summary: 'ok', result: null }),
    } as unknown as MultiAgentApiClient;

    const outcome = await drainPendingClientTools({
      client: fakeClient,
      runId: 'run1',
      toolRunner: async (toolName) => {
        events.push(`start:${toolName}`);
        if (toolName === 'read_manifest') {
          await new Promise<void>((resolve) => {
            releaseRead1 = resolve;
          });
        } else if (toolName === 'search_code') {
          read2StartedWhileRead1Open = releaseRead1 !== null;
          releaseRead1?.();
        } else if (toolName === 'patch_working_copy_file') {
          await new Promise<void>((resolve) => {
            releaseWrite1 = resolve;
            setTimeout(resolve, 15);
          });
          releaseWrite1 = null;
        } else if (toolName === 'write_working_copy_file') {
          write2StartedWhileWrite1Open = releaseWrite1 !== null;
        }
        events.push(`end:${toolName}`);
        return { ok: true, summary: `${toolName} done` };
      },
    });

    assert.equal(outcome.executed, 4);
    assert.equal(outcome.failed, 0);
    assert.equal(read2StartedWhileRead1Open, true);
    assert.equal(write2StartedWhileWrite1Open, false);
    assert.ok(events.indexOf('end:patch_working_copy_file') < events.indexOf('start:write_working_copy_file'));
  });

  it('formats mobile/embedded Firebase sign-in errors into actionable plain-language guidance', () => {
    assert.match(formatFirebaseAuthError({ code: 'auth/unauthorized-domain' }), /Authorized Domains/i);
    assert.match(
      formatFirebaseAuthError({ code: 'auth/unauthorized-domain' }, 'example.run.app'),
      /example\.run\.app/,
    );
    assert.match(formatFirebaseAuthError({ code: 'auth/popup-blocked' }), /blocked/i);
    assert.match(formatFirebaseAuthError({ code: 'auth/popup-closed-by-user' }), /without signing in/i);
    assert.match(formatFirebaseAuthError(new Error('The requested action is invalid.')), /mobile\/embedded view/i);

    assert.equal(isCapacitorAndroidOrigin('https://localhost', false), true);
    assert.equal(isCapacitorAndroidOrigin('capacitor://localhost', false), true);
    assert.equal(isCapacitorAndroidOrigin('http://localhost', false), true);
    assert.equal(isCapacitorAndroidOrigin('http://localhost', true), false);
    assert.equal(isCapacitorAndroidOrigin('https://apk-inspector-rea-backend-sri3.onrender.com', false), false);
  });
});
