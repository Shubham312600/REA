import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';

describe('Multi-Agent Batch 10: Orchestrator Core & Review/Testing Loops', () => {
  it('completes a full multi-agent run with real per-agent timing when review approves and tests pass', async () => {
    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
      agentInvoker: async ({ agentId }) => {
        const text =
          agentId === 'reviewer'
            ? JSON.stringify({
                decision: 'APPROVE',
                summary: 'Verified independently.',
                findings: [],
                checksPerformed: ['Read manifest'],
                checksNotPerformed: [],
              })
            : agentId === 'testing'
              ? JSON.stringify({
                  status: 'PASSED',
                  tests: [{ name: 'Static diagnostics', status: 'PASSED', evidence: '0 errors' }],
                  regressions: [],
                  remainingRisks: [],
                })
              : `${agentId} completed analysis with evidence.`;
        return {
          ok: true,
          agentId,
          model: 'gemini-3.5-flash-lite',
          credentialSource: 'shared_fallback',
          text,
          steps: [],
          durationMs: 25,
          allowedToolsSent: [],
        };
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Fix exported activity issue, check Android 14 compatibility, review and verify with tests',
        projectId: 'proj_1',
        autonomyLevel: 2,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    await orch.evidenceStore.record({
      runId: created.run.id,
      taskId: null,
      agentId: 'reviewer',
      evidenceType: 'ARTIFACT_READ',
      sourceTool: 'read_working_copy_file',
      sourceReference: 'AndroidManifest.xml',
      summary: 'Direct read of AndroidManifest.xml before review approval.',
      payload: { path: 'AndroidManifest.xml' },
      confidence: 'HIGH',
    });

    const executed = await orch.executeRun({ ownerId: 'owner_1', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    assert.equal(executed.snapshot.run.status, 'COMPLETED');
    assert.ok(executed.snapshot.tasks.length >= 4);
    assert.ok(executed.snapshot.evidence.length >= 4);
    assert.ok(executed.snapshot.run.finalSummary?.includes('Agent Time Tracker'));
    assert.equal(executed.snapshot.run.timing.perAgent.developer.completedCount, 1);
    assert.equal(executed.snapshot.run.timing.perAgent.reviewer.completedCount, 1);
    assert.equal(executed.snapshot.run.timing.perAgent.testing.completedCount, 1);
  });

  it('marks run PARTIAL truthfully when tests report NOT_RUN or review loop hits maxReviewCycles', async () => {
    let reviewCount = 0;
    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
      agentInvoker: async ({ agentId }) => {
        if (agentId === 'reviewer') {
          reviewCount += 1;
          return {
            ok: true,
            agentId,
            model: 'gemini-3.5-flash-lite',
            credentialSource: 'shared_fallback',
            text: JSON.stringify({
              decision: 'REQUEST_CHANGES',
              summary: `Objection #${reviewCount}: check secondary call site.`,
              findings: [
                {
                  severity: 'high',
                  path: 'smali/App.smali',
                  evidence: 'invoke-virtual line 12',
                  requiredAction: 'Check caller',
                },
              ],
              checksPerformed: ['Inspected diff'],
              checksNotPerformed: ['Device test'],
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
            credentialSource: 'shared_fallback',
            text: JSON.stringify({
              status: 'PARTIAL',
              tests: [{ name: 'Physical device test', status: 'NOT_RUN', reason: 'No hardware attached' }],
              regressions: [],
              remainingRisks: ['Unverified on hardware'],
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
          credentialSource: 'shared_fallback',
          text: `${agentId} completed`,
          steps: [],
          durationMs: 10,
          allowedToolsSent: [],
        };
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Audit and fix manifest permissions then verify',
        projectId: 'proj_1',
        autonomyLevel: 2,
        agentMode: 'multi',
        budgetOverrides: { maxReviewCycles: 1 },
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const executed = await orch.executeRun({ ownerId: 'owner_1', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    assert.equal(reviewCount, 2); // initial review + 1 revision re-review
    assert.equal(executed.snapshot.run.status, 'PARTIAL');
    assert.match(executed.snapshot.run.finalSummary ?? '', /REQUEST_CHANGES|NOT_RUN/);
  });

  it('pauses on quota 429, resumes cleanly, enforces owner isolation, and supports cancel', async () => {
    let hitQuotaOnce = false;
    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
      agentInvoker: async ({ agentId }) => {
        if (agentId === 'developer' && !hitQuotaOnce) {
          hitQuotaOnce = true;
          return {
            ok: false,
            agentId,
            durationMs: 5,
            error: {
              status: 429,
              code: 'RATE_LIMITED',
              message: 'Quota hit',
              retryable: false,
              pauseForQuota: true,
              retryAfterSeconds: 30,
            },
          };
        }
        return {
          ok: true,
          agentId,
          model: 'gemini-3.5-flash-lite',
          credentialSource: 'shared_fallback',
          text: 'Completed after resume.',
          steps: [],
          durationMs: 10,
          allowedToolsSent: [],
        };
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Summarize APK package name',
        projectId: 'proj_1',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    // Wrong owner cannot read or cancel
    assert.equal(await orch.getRunSnapshot({ ownerId: 'stranger', runId: created.run.id }), null);
    assert.equal((await orch.cancelRun({ ownerId: 'stranger', runId: created.run.id })).ok, false);

    // Trigger quota pause on developer-style run
    const multiCreated = await orch.createRun({
      ownerId: 'owner_1',
      request: {
        input: 'Inspect APK thoroughly',
        projectId: 'proj_1',
        autonomyLevel: 1,
        agentMode: 'multi',
      },
    });
    assert.equal(multiCreated.ok, true);
    if (!multiCreated.ok) return;

    const paused = await orch.executeRun({ ownerId: 'owner_1', runId: multiCreated.run.id });
    assert.equal(paused.ok, true);
    if (!paused.ok) return;
    assert.equal(paused.snapshot.run.status, 'PAUSED');

    const resumed = await orch.resumeAndExecute({ ownerId: 'owner_1', runId: multiCreated.run.id });
    assert.equal(resumed.ok, true);
    if (!resumed.ok) return;
    assert.equal(resumed.snapshot.run.status, 'COMPLETED');

    const cancel = await orch.cancelRun({ ownerId: 'owner_1', runId: created.run.id });
    assert.equal(cancel.ok, true);
  });
});
