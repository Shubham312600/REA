import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LEAD_FOLLOW_UP_CONTEXT_MAX_CHARS,
  buildLeadFollowUpContext,
  buildLeadRunReport,
  buildLeadStarterPrompts,
  formatLeadRunReportMarkdown,
  type MultiAgentRunSnapshot,
} from '../features/ai/multiAgent/index.ts';

function makeSnapshot(overrides?: Partial<MultiAgentRunSnapshot>): MultiAgentRunSnapshot {
  const base: MultiAgentRunSnapshot = {
    ok: true,
    run: {
      id: 'run_report_1',
      ownerId: 'sess:test',
      projectId: 'proj_moviebox',
      status: 'PARTIAL',
      userRequest: 'Inspect MovieBox manifest and verify endpoints',
      autonomyLevel: 2,
      agentMode: 'multi',
      modelName: 'gemini-3.5-flash-lite',
      preferences: {
        includeResearch: true,
        includeIndependentReview: true,
        runAvailableTests: true,
      },
      budget: {
        maxConcurrentAgents: 5,
        maxTasksPerRun: 12,
        maxTaskAttempts: 2,
        maxAgentTurnsPerTask: 6,
        maxToolCallsPerTask: 10,
        maxToolCallsPerRun: 40,
        maxMessagesPerRun: 60,
        maxRevisionCycles: 2,
        maxReviewCycles: 2,
        maxRunDurationMs: null,
        perCallTimeoutMs: 45_000,
        heartbeatLeaseMs: 30_000,
        maxMessagePayloadBytes: 32_768,
        maxEvidenceSummaryBytes: 4_096,
      },
      timing: {
        runId: 'run_report_1',
        startedAt: '2026-12-28T10:00:00.000Z',
        completedAt: '2026-12-28T10:06:00.000Z',
        totalElapsedMs: 360_000,
        totalActiveAgentMs: 280_000,
        totalPausedMs: 0,
        perAgent: {
          lead: {
            agentId: 'lead',
            displayName: 'Lead AI',
            taskCount: 0,
            completedCount: 0,
            failedCount: 0,
            totalActiveDurationMs: 0,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 0,
            activeRunStartedAt: null,
          },
          developer: {
            agentId: 'developer',
            displayName: 'Developer AI',
            taskCount: 1,
            completedCount: 1,
            failedCount: 0,
            totalActiveDurationMs: 120_000,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 120_000,
            activeRunStartedAt: null,
          },
          reviewer: {
            agentId: 'reviewer',
            displayName: 'Reviewer AI',
            taskCount: 1,
            completedCount: 0,
            failedCount: 1,
            totalActiveDurationMs: 40_000,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 40_000,
            activeRunStartedAt: null,
          },
          research: {
            agentId: 'research',
            displayName: 'Research AI',
            taskCount: 1,
            completedCount: 1,
            failedCount: 0,
            totalActiveDurationMs: 90_000,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 90_000,
            activeRunStartedAt: null,
          },
          testing: {
            agentId: 'testing',
            displayName: 'Testing AI',
            taskCount: 1,
            completedCount: 1,
            failedCount: 0,
            totalActiveDurationMs: 30_000,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 30_000,
            activeRunStartedAt: null,
          },
        },
      },
      finalSummary: '## Lead AI Final Report: PARTIAL\nDeveloper succeeded; Reviewer hit an error.',
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:06:00.000Z',
      completedAt: '2026-12-28T10:06:00.000Z',
      lastCheckpointId: null,
    },
    tasks: [
      {
        taskId: 't_dev',
        runId: 'run_report_1',
        projectId: 'proj_moviebox',
        title: 'Inspect APK manifest & endpoints',
        objective: 'Check exported components and endpoints',
        assignedAgent: 'developer',
        priority: 'high',
        dependsOn: [],
        status: 'COMPLETED',
        inputEvidenceIds: [],
        outputEvidenceIds: ['ev_1'],
        createdAt: '2026-12-28T10:00:00.000Z',
        updatedAt: '2026-12-28T10:02:00.000Z',
        attemptCount: 1,
        maxAttempts: 2,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: true,
        timing: {
          createdAt: '2026-12-28T10:00:00.000Z',
          queuedAt: null,
          startedAt: '2026-12-28T10:00:00.000Z',
          completedAt: '2026-12-28T10:02:00.000Z',
          queueWaitMs: 0,
          activeDurationMs: 120_000,
          pausedDurationMs: 0,
          totalElapsedMs: 120_000,
          attemptCount: 1,
          lastHeartbeatAt: null,
        },
      },
      {
        taskId: 't_rev',
        runId: 'run_report_1',
        projectId: 'proj_moviebox',
        title: 'Review manifest findings',
        objective: 'Independently verify claims',
        assignedAgent: 'reviewer',
        priority: 'high',
        dependsOn: ['t_dev'],
        status: 'FAILED',
        inputEvidenceIds: ['ev_1'],
        outputEvidenceIds: [],
        createdAt: '2026-12-28T10:02:00.000Z',
        updatedAt: '2026-12-28T10:02:40.000Z',
        attemptCount: 2,
        maxAttempts: 2,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: true,
        lastError: 'Upstream timeout with token AIzaSyFakeSecretValue123456789012345',
        timing: {
          createdAt: '2026-12-28T10:02:00.000Z',
          queuedAt: null,
          startedAt: '2026-12-28T10:02:00.000Z',
          completedAt: '2026-12-28T10:02:40.000Z',
          queueWaitMs: 0,
          activeDurationMs: 40_000,
          pausedDurationMs: 0,
          totalElapsedMs: 40_000,
          attemptCount: 2,
          lastHeartbeatAt: null,
        },
      },
      {
        taskId: 't_res',
        runId: 'run_report_1',
        projectId: 'proj_moviebox',
        title: 'Research Android 16 behavior',
        objective: 'Verify targetSdk changes',
        assignedAgent: 'research',
        priority: 'medium',
        dependsOn: [],
        status: 'COMPLETED',
        inputEvidenceIds: [],
        outputEvidenceIds: [],
        createdAt: '2026-12-28T10:00:00.000Z',
        updatedAt: '2026-12-28T10:01:30.000Z',
        attemptCount: 1,
        maxAttempts: 2,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: true,
        timing: {
          createdAt: '2026-12-28T10:00:00.000Z',
          queuedAt: null,
          startedAt: '2026-12-28T10:00:00.000Z',
          completedAt: '2026-12-28T10:01:30.000Z',
          queueWaitMs: 0,
          activeDurationMs: 90_000,
          pausedDurationMs: 0,
          totalElapsedMs: 90_000,
          attemptCount: 1,
          lastHeartbeatAt: null,
        },
      },
      {
        taskId: 't_test',
        runId: 'run_report_1',
        projectId: 'proj_moviebox',
        title: 'Plan validation checks',
        objective: 'Define acceptance checks',
        assignedAgent: 'testing',
        priority: 'low',
        dependsOn: [],
        status: 'COMPLETED',
        inputEvidenceIds: [],
        outputEvidenceIds: [],
        createdAt: '2026-12-28T10:03:00.000Z',
        updatedAt: '2026-12-28T10:03:30.000Z',
        attemptCount: 1,
        maxAttempts: 2,
        timeoutAt: null,
        requiresApproval: false,
        readOnly: true,
        timing: {
          createdAt: '2026-12-28T10:03:00.000Z',
          queuedAt: null,
          startedAt: '2026-12-28T10:03:00.000Z',
          completedAt: '2026-12-28T10:03:30.000Z',
          queueWaitMs: 0,
          activeDurationMs: 30_000,
          pausedDurationMs: 0,
          totalElapsedMs: 30_000,
          attemptCount: 1,
          lastHeartbeatAt: null,
        },
      },
    ],
    messages: [
      {
        messageId: 'm_1',
        runId: 'run_report_1',
        fromAgent: 'developer',
        toAgent: 'lead',
        messageType: 'TASK_COMPLETED',
        createdAt: '2026-12-28T10:02:00.000Z',
        payload: { taskId: 't_dev', summary: 'Found 3 exported activities and 2 HTTP endpoints.' },
      },
    ],
    evidence: [
      {
        id: 'ev_1',
        runId: 'run_report_1',
        taskId: 't_dev',
        agentId: 'developer',
        evidenceType: 'TOOL_OUTPUT',
        sourceTool: 'analyze_manifest',
        sourceReference: 'AndroidManifest.xml',
        contentHash: 'abc123',
        summary: '3 exported activities detected.',
        redactedPayload: {},
        confidence: 'HIGH',
        createdAt: '2026-12-28T10:01:00.000Z',
      },
    ],
    approvals: [],
    events: [],
    latestCheckpoint: null,
    storeInfo: { mode: 'postgres', durable: true, note: 'PostgreSQL' },
    pendingClientTools: [],
  };
  return { ...base, ...overrides };
}

describe('Lead AI detailed team report & follow-up chat helpers', () => {
  it('computes accurate per-agent success, failure, and unassigned verdicts with secret redaction', () => {
    const snap = makeSnapshot();
    const report = buildLeadRunReport(snap);

    assert.equal(report.overallVerdict, 'partial');
    assert.equal(report.assignedAgentsCount, 4);
    assert.equal(report.succeededAgentsCount, 3);
    assert.equal(report.failedAgentsCount, 1);
    assert.equal(report.completedTasks, 3);
    assert.equal(report.failedTasks, 1);

    const lead = report.agents.find((a) => a.agentId === 'lead')!;
    const dev = report.agents.find((a) => a.agentId === 'developer')!;
    const rev = report.agents.find((a) => a.agentId === 'reviewer')!;
    assert.equal(lead.verdict, 'not_assigned');
    assert.equal(dev.verdict, 'succeeded');
    assert.equal(dev.tasks[0]?.outputSummary, 'Found 3 exported activities and 2 HTTP endpoints.');
    assert.equal(rev.verdict, 'failed');
    assert.equal(rev.errors[0]?.includes('AIzaSyFakeSecretValue123456789012345'), false);
  });

  it('builds bounded, secret-free follow-up chat context and contextual starter prompts', () => {
    const snap = makeSnapshot();
    const report = buildLeadRunReport(snap);
    const ctx = buildLeadFollowUpContext(snap, report);

    assert.ok(ctx.length > 100);
    assert.ok(ctx.length <= LEAD_FOLLOW_UP_CONTEXT_MAX_CHARS);
    assert.equal(ctx.includes('AIzaSyFakeSecretValue123456789012345'), false);
    assert.match(ctx, /Developer AI: Completed successfully/);
    assert.match(ctx, /Reviewer AI: Failed/);
    assert.match(ctx, /Research AI: Completed successfully/);
    assert.match(ctx, /Testing AI: Completed successfully/);

    const starters = buildLeadStarterPrompts(report);
    assert.ok(starters.length >= 3 && starters.length <= 4);
    assert.ok(starters.some((s) => /errors|incomplete/i.test(s)));

    const md = formatLeadRunReportMarkdown(snap, report);
    assert.match(md, /\[OK\] \*\*Developer AI\*\*/);
    assert.match(md, /\[FAILED\] \*\*Reviewer AI\*\*/);
    assert.match(md, /Coordinator Synthesis/);
  });

  it('wires TeamLeadReportChat into MultiAgentControlRoom and keeps orchestrator finalSummary detailed', () => {
    const controlRoomSrc = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.match(controlRoomSrc, /TeamLeadReportChat/);
    const chatSrc = fs.readFileSync('src/components/ai/TeamLeadReportChat.tsx', 'utf8');
    assert.match(chatSrc, /runReaAgentTurn/);
    assert.match(chatSrc, /buildLeadFollowUpContext/);
    assert.match(chatSrc, /Full AI Briefing/);
    const orchSrc = fs.readFileSync('server/multiAgent/orchestrator.ts', 'utf8');
    assert.match(orchSrc, /Lead AI Final Report:/);
    assert.match(orchSrc, /Agent Time Tracker & Work Status/);
  });
});
