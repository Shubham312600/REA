import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DynamicTaskAllocator,
  LiveEventStream,
  OutboxPublisher,
  TaskAwarenessService,
  WorkerPoolManager,
  classifyTaskOverlap,
  normalizeScopePath,
  resolveCategoryAffectedRoles,
} from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';

function buildFixture() {
  const store = new InMemoryMultiAgentStore();
  const pool = new WorkerPoolManager(store);
  const allocator = new DynamicTaskAllocator(pool);
  const outbox = new OutboxPublisher();
  const liveStream = new LiveEventStream(outbox);
  const awareness = new TaskAwarenessService(allocator, liveStream);
  return { store, pool, allocator, outbox, liveStream, awareness };
}

describe('Batch 9 — Shared Task Awareness, Duplicate Coalescing & Change-Impact Alerts', () => {
  it('normalizes scope paths and blocks path traversal segments', () => {
    assert.equal(normalizeScopePath('./server\\multiAgent//router.ts'), 'server/multiagent/router.ts');
    assert.equal(normalizeScopePath('../secrets/.env'), '');
    assert.equal(normalizeScopePath('src/../../etc/passwd'), '');
  });

  it('classifies exact duplicates, overlapping work (no silent merge), related independent, and false positives', () => {
    const { allocator, awareness } = buildFixture();
    const reg = allocator.registerTaskTree('owner-1', [
      {
        taskId: 't_api_auth',
        ownerId: 'owner-1',
        runId: 'run-1',
        roleId: 'backend',
        title: 'Fix OAuth token refresh race condition',
        objective: 'Ensure concurrent refresh requests coalesce behind a single lock in tokenRefresh.ts',
      },
      {
        taskId: 't_unrelated_ui',
        ownerId: 'owner-1',
        runId: 'run-1',
        roleId: 'frontend',
        title: 'Adjust footer padding on light theme',
        objective: 'Increase bottom spacing in Footer.tsx for mobile viewports',
      },
    ]);
    assert.equal(reg.ok, true);
    if (!reg.ok) return;

    awareness.setTaskMetadata({
      ownerId: 'owner-1',
      taskId: 't_api_auth',
      acceptanceCriteria: ['Single lock prevents duplicate refresh calls', 'Unit test covers concurrent callers'],
      targetPaths: ['server/auth/tokenRefresh.ts'],
      targetSymbols: ['refreshAccessToken'],
      targetContracts: ['POST /auth/refresh'],
      issueRef: 'ISSUE-42',
      failureFingerprint: 'ERR_REFRESH_RACE_42',
      baseRevision: 'rev_10',
    });

    // Exact duplicate via same failure fingerprint + scope + aligned criteria
    const exact = awareness.detectDuplicates({
      ownerId: 'owner-1',
      runId: 'run-1',
      candidate: {
        title: 'Fix OAuth token refresh race condition',
        objective: 'Coalesce concurrent refresh requests behind one lock',
        acceptanceCriteria: ['Single lock prevents duplicate refresh calls', 'Unit test covers concurrent callers'],
        targetPaths: ['./server/auth/tokenRefresh.ts'],
        failureFingerprint: 'ERR_REFRESH_RACE_42',
      },
    });
    assert.equal(exact.hasExactDuplicate, true);
    assert.equal(exact.matches[0]?.classification, 'exact_duplicate');
    assert.equal(exact.matches[0]?.recommendedAction, 'coalesce_or_attach');
    assert.equal(exact.matches[0]?.silentMergeAllowed, false);

    // Overlapping work: shares contract/path but acceptance criteria clearly differ -> NO silent merge
    const overlap = classifyTaskOverlap(
      {
        title: 'Add audit telemetry for OAuth refresh',
        objective: 'Emit audit record when refresh completes or fails',
        acceptanceCriteria: ['Audit event written with redacted actor metadata', 'No PII logged'],
        targetPaths: ['server/auth/tokenRefresh.ts'],
        targetContracts: ['POST /auth/refresh'],
      },
      reg.tasks[0]!,
      awareness.getTaskMetadata('owner-1', 't_api_auth'),
    );
    assert.equal(overlap.classification, 'overlapping_work');
    assert.equal(overlap.recommendedAction, 'single_owner_or_split');
    assert.equal(overlap.silentMergeAllowed, false);

    // False positive: completely different wording & scope
    const fp = classifyTaskOverlap(
      {
        title: 'Document SQLite migration backup steps',
        objective: 'Update operator runbook for offline exports',
        targetPaths: ['docs/runbook.md'],
      },
      reg.tasks[1]!,
    );
    assert.equal(fp.classification, 'false_positive');
    assert.equal(fp.recommendedAction, 'allow_independent');
  });

  it('records auditable coalescing decisions and broadcasts them through the outbox', async () => {
    const { awareness, outbox } = buildFixture();
    const receivedEvents: string[] = [];

    const decision = await awareness.recordCoalescingDecision({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      runId: 'run-1',
      decision: 'attached',
      sourceTaskId: 't_dup_2',
      targetTaskId: 't_api_auth',
      classification: 'exact_duplicate',
      reason: 'Matched ISSUE-42 with secret token=AIzaSyDummyKeyForRedactionCheck12345',
      actorId: 'lead',
    });

    assert.equal(decision.decision, 'attached');
    assert.deepEqual(decision.affectedTaskIds, ['t_api_auth', 't_dup_2']);
    assert.equal(decision.reason.includes('AIzaSyDummyKeyForRedactionCheck12345'), false);

    const history = awareness.listCoalescingDecisions('owner-1', 'run-1');
    assert.equal(history.length, 1);

    const page = outbox.listAfterCursor({ ownerId: 'owner-1', runId: 'run-1' });
    for (const evt of page.events) receivedEvents.push(evt.eventType);
    assert.deepEqual(receivedEvents, ['TASK_COALESCING_DECISION']);
    // Owner isolation
    assert.equal(awareness.listCoalescingDecisions('owner-2').length, 0);
  });

  it('targets only subscribed workers on change-impact alerts, marks context stale, and clears on refresh', async () => {
    const { allocator, awareness, outbox } = buildFixture();
    allocator.registerTaskTree('owner-1', [
      {
        taskId: 't_fe',
        ownerId: 'owner-1',
        runId: 'run-1',
        roleId: 'frontend',
        title: 'Consume /api/workforce/status endpoint',
        objective: 'Render pool counts from API response',
      },
    ]);
    awareness.setTaskMetadata({
      ownerId: 'owner-1',
      taskId: 't_fe',
      acceptanceCriteria: ['Displays active worker counts'],
      targetPaths: ['src/features/ai/multiAgent/Panel.tsx'],
      targetSymbols: ['loadWorkforceStatus'],
      targetContracts: ['GET /api/workforce/status'],
      issueRef: null,
      failureFingerprint: null,
      baseRevision: 'rev_1',
    });

    const subA = awareness.subscribeDependency({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      subscriberWorkerId: 'worker-fe-1',
      roleId: 'frontend',
      taskId: 't_fe',
      targetContract: 'GET /api/workforce/status',
    });
    assert.equal(subA.ok, true);
    const subDup = awareness.subscribeDependency({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      subscriberWorkerId: 'worker-fe-1',
      roleId: 'frontend',
      taskId: 't_fe',
      targetContract: 'GET /api/workforce/status',
    });
    assert.equal(subDup.ok && subDup.deduplicated, true);

    // Unrelated subscriber watching a different file
    awareness.subscribeDependency({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      subscriberWorkerId: 'worker-docs-1',
      roleId: 'documentation_research',
      targetPath: 'docs/README.md',
    });

    // Cross-owner subscriber watching the same contract must NEVER be notified
    awareness.subscribeDependency({
      ownerId: 'owner-2',
      projectId: 'proj-1',
      subscriberWorkerId: 'worker-other-owner',
      targetContract: 'GET /api/workforce/status',
    });

    const alert = await awareness.publishChangeImpact({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      runId: 'run-1',
      category: 'api_contract',
      changedContracts: ['GET /api/workforce/status'],
      oldRevision: 'rev_1',
      newRevision: 'rev_2',
      impactSummary: 'Renamed activeCount to activeAssignments; bearer sk-1234567890abcdefghijklmno',
      requiredAction: 'rebase',
    });

    assert.deepEqual(alert.notifiedWorkerIds, ['worker-fe-1']);
    assert.deepEqual(alert.notifiedTaskIds, ['t_fe']);
    assert.deepEqual(alert.notifiedRoles, resolveCategoryAffectedRoles('api_contract'));
    assert.equal(alert.impactSummary.includes('sk-1234567890abcdefghijklmno'), false);

    // Subscribed worker is marked stale; unrelated worker stays fresh
    const feFreshBefore = awareness.getWorkerFreshness('owner-1', 'proj-1', 'worker-fe-1');
    assert.equal(feFreshBefore.stale, true);
    assert.equal(feFreshBefore.staleReasons.length, 1);
    assert.equal(awareness.getWorkerFreshness('owner-1', 'proj-1', 'worker-docs-1').stale, false);

    // Preflight snapshot reflects authoritative registry + stale status + revision rev_2
    const preflight = awareness.getPreflightSnapshot({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      runId: 'run-1',
      workerId: 'worker-fe-1',
      targetContracts: ['GET /api/workforce/status'],
    });
    assert.equal(preflight.authoritativeSource, 'task_registry');
    assert.equal(preflight.currentRevision, 'rev_2');
    assert.equal(preflight.workerContextFreshness?.stale, true);
    assert.equal(preflight.relatedTasks.length, 1);
    assert.equal(preflight.matchingSubscriptions.length, 1);

    // Refresh clears staleness and records alert acknowledgement
    const refreshed = awareness.refreshWorkerContext({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      workerId: 'worker-fe-1',
      alertIds: [alert.alertId],
    });
    assert.equal(refreshed.stale, false);
    assert.equal(refreshed.lastKnownRevision, 'rev_2');
    const updatedAlerts = awareness.listChangeImpactAlerts({ ownerId: 'owner-1', projectId: 'proj-1' });
    assert.deepEqual(updatedAlerts[0]?.acknowledgedBy, ['worker-fe-1']);

    // Event landed in outbox for owner-1 only
    assert.equal(outbox.listAfterCursor({ ownerId: 'owner-1' }).events[0]?.eventType, 'CHANGE_IMPACT_ALERT');
    assert.equal(outbox.listAfterCursor({ ownerId: 'owner-2' }).events.length, 0);
  });

  it('escalates overdue blocking questions from recipient -> department_core -> lead without stalling non-blocking', () => {
    const { awareness } = buildFixture();
    const baseMs = Date.parse('2026-06-01T12:00:00.000Z');
    const baseIso = new Date(baseMs).toISOString();

    const blocking = awareness.registerBlockingQuestion({
      ownerId: 'owner-1',
      runId: 'run-1',
      fromWorkerId: 'w-dev-1',
      toIdentity: 'w-db-1',
      department: 'developer',
      question: 'Confirm migration column nullability?',
      blocking: true,
      timeoutMs: 10_000,
      nowIso: baseIso,
    });
    awareness.registerBlockingQuestion({
      ownerId: 'owner-1',
      runId: 'run-1',
      fromWorkerId: 'w-dev-1',
      toIdentity: 'w-docs-1',
      department: 'research',
      question: 'FYI updating readme later',
      blocking: false,
      timeoutMs: 10_000,
      nowIso: baseIso,
    });

    // Not overdue yet
    assert.equal(awareness.escalateOverdueQuestions('owner-1', baseMs + 5_000).length, 0);

    // First timeout -> escalates to department_core; non-blocking ignored
    const step1 = awareness.escalateOverdueQuestions('owner-1', baseMs + 11_000);
    assert.equal(step1.length, 1);
    assert.equal(step1[0]?.questionId, blocking.questionId);
    assert.equal(step1[0]?.escalationLevel, 'department_core');
    assert.equal(step1[0]?.escalationTarget, 'developer:core');

    // Second timeout -> escalates to lead
    const step2 = awareness.escalateOverdueQuestions('owner-1', baseMs + 25_000);
    assert.equal(step2.length, 1);
    assert.equal(step2[0]?.escalationLevel, 'lead');
    assert.equal(step2[0]?.escalationTarget, 'lead');

    // Answering stops further escalations
    const answered = awareness.answerBlockingQuestion({
      ownerId: 'owner-1',
      questionId: blocking.questionId,
      answerSummary: 'Keep column nullable for rollback safety.',
    });
    assert.equal(answered?.status, 'answered');
    assert.equal(awareness.escalateOverdueQuestions('owner-1', baseMs + 60_000).length, 0);
  });

  it('exposes Batch 9 routes on MultiAgentRouter', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('GET /workforce/awareness/preflight'));
    assert.ok(routes.includes('POST /workforce/awareness/duplicates'));
    assert.ok(routes.includes('GET /workforce/awareness/decisions'));
    assert.ok(routes.includes('GET /workforce/subscriptions'));
    assert.ok(routes.includes('POST /workforce/subscriptions'));
    assert.ok(routes.includes('DELETE /workforce/subscriptions/:subscriptionId'));
    assert.ok(routes.includes('POST /workforce/awareness/change-impact'));
    assert.ok(routes.includes('GET /workforce/awareness/alerts'));
    assert.ok(routes.includes('POST /workforce/awareness/context/refresh'));
  });
});
