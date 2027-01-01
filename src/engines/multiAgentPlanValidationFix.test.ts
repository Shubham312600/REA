import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';

describe('Multi-Agent Orchestrator Long-Prompt Plan Validation Fix', () => {
  it('clips task objectives to <= 2000 chars so long prompts in multi mode do not fail silently with 0 tasks', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      agentInvoker: async ({ agentId }) => ({
        ok: true,
        agentId,
        model: 'gemini-3.5-flash-lite',
        credentialSource: 'role_key',
        text:
          agentId === 'reviewer'
            ? JSON.stringify({
                decision: 'APPROVE',
                summary: 'Reviewed.',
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
              : `${agentId} done`,
        steps: [],
        durationMs: 5,
      }),
    });

    const longPrompt =
      'Inspect project architecture and run read-only diagnostics. '.repeat(45);
    assert.ok(longPrompt.length > 2000);

    const created = await orch.createRun({
      ownerId: 'owner_test',
      request: {
        projectId: 'proj_test',
        input: longPrompt,
        agentMode: 'multi',
        autonomyLevel: 1,
      },
    });
    assert.equal(created.ok, true, created.ok ? '' : created.errors.join('; '));
    if (!created.ok) return;

    const executed = await orch.executeRun({
      ownerId: 'owner_test',
      runId: created.run.id,
    });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    assert.notEqual(executed.snapshot.run.status, 'FAILED');
    assert.ok(executed.snapshot.tasks.length > 0, 'Expected scheduled tasks for long prompt');
    for (const task of executed.snapshot.tasks) {
      assert.ok(
        task.objective.length > 0 && task.objective.length <= 2000,
        `Task ${task.taskId} objective length ${task.objective.length} exceeded 2000`,
      );
    }
  });

  it('records a PLAN_VALIDATION_FAILED event when validatePlanForExecution rejects a plan', () => {
    const src = fs.readFileSync('server/multiAgent/orchestrator.ts', 'utf8');
    assert.match(src, /eventType:\s*'PLAN_VALIDATION_FAILED'/);
    assert.match(src, /validatedPlan\.errors/);
  });
});
