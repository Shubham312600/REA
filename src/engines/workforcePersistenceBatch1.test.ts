import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';

describe('Workforce Persistence Batch 1 — Migrations 011-013 Dual-Store Parity & Restart Recovery', () => {
  it('hydrates repo indexes, symbols, task trees, swarms, blackboard, outbox, receipts, and subscriptions across restart', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch1 = new MultiAgentOrchestrator({ store });

    // Seed repository index & symbols (migration 011)
    const idxRes = orch1.repoIndex.indexFiles({
      ownerId: 'owner-a',
      repoKey: 'repo/alpha',
      projectId: 'proj-1',
      baseRevision: 'rev-1',
      files: [
        {
          path: 'src/auth.ts',
          content: 'export function verifyUser(token: string) { return Boolean(token); }\n',
        },
        {
          path: 'src/api.ts',
          content: "import { verifyUser } from './auth';\nexport const handleApi = () => verifyUser('ok');\n",
        },
      ],
    });
    assert.ok(idxRes.index.stats.totalSymbols >= 2);
    orch1.repoIndex.markStale('owner-a', 'repo/alpha', 'rev-2');

    // Seed hierarchical task tree (migration 012)
    const reg = orch1.allocator.registerTaskTree('owner-a', [
      {
        taskId: 't_root',
        ownerId: 'owner-a',
        runId: 'run-1',
        roleId: 'backend',
        title: 'Root API task',
        objective: 'Build durable endpoints',
        priority: 'high',
      },
      {
        taskId: 't_child',
        ownerId: 'owner-a',
        runId: 'run-1',
        parentTaskId: 't_root',
        roleId: 'security_regression_review',
        title: 'Child security review',
        objective: 'Verify owner isolation',
      },
    ]);
    assert.equal(reg.ok, true);
    const trans = orch1.allocator.transitionTaskStatus({
      ownerId: 'owner-a',
      taskId: 't_root',
      nextStatus: 'RUNNING',
    });
    assert.equal(trans.ok, true);

    // Seed temporary task swarm (migration 012)
    const prop = orch1.swarms.proposeSwarm({
      ownerId: 'owner-a',
      runId: 'run-1',
      parentTaskId: 't_root',
      purpose: 'Parallel API + Security audit',
      roleIds: ['backend', 'security_regression_review'],
      workPackageCount: 2,
      hasIntegrationAndReviewPlan: true,
      maxWorkers: 2,
      ttlMs: 120_000,
    });
    assert.equal(prop.ok, true);
    const act = await orch1.swarms.activateSwarm({
      ownerId: 'owner-a',
      swarmId: prop.swarm.swarmId,
    });
    assert.equal(act.ok, true);

    // Seed blackboard entries including conflict detection (migration 012)
    const bb1 = orch1.blackboard.postEntry({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      runId: 'run-1',
      swarmId: prop.swarm.swarmId,
      entryType: 'contract',
      key: 'auth.mode',
      value: { mode: 'bearer' },
      sourceEvidenceIds: ['ev_1'],
      baseRevision: 'rev-1',
    });
    const bb2 = orch1.blackboard.postEntry({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      runId: 'run-1',
      entryType: 'contract',
      key: 'auth.mode',
      value: { mode: 'cookie' },
      baseRevision: 'rev-1',
    });
    assert.deepEqual(bb2.conflictedEntryIds, [bb1.entry.entryId]);

    // Seed outbox events & message receipts (migration 013)
    const ev1 = orch1.outbox.enqueue({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      runId: 'run-1',
      eventType: 'task.started',
      payload: { taskId: 't_root', token: 'sk-secret-value-should-redact' },
      idempotencyKey: 'idem-1',
    });
    const ev2 = orch1.outbox.enqueue({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      runId: 'run-1',
      eventType: 'task.updated',
      payload: { taskId: 't_child' },
      idempotencyKey: 'idem-2',
    });
    assert.equal(ev1.deduplicated, false);
    assert.equal(ev2.event.seq, ev1.event.seq + 1);
    orch1.outbox.recordDeliveryReceipt({
      ownerId: 'owner-a',
      messageId: 'msg-1',
      recipientId: 'developer',
      status: 'delivered',
    });
    orch1.outbox.recordProcessingReceipt({
      ownerId: 'owner-a',
      messageId: 'msg-1',
      recipientId: 'developer',
      status: 'processed',
    });

    // Seed dependency subscription with contract + roleId (migration 013)
    const sub = orch1.awareness.subscribeDependency({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      subscriberWorkerId: 'w_dev_1',
      roleId: 'backend',
      taskId: 't_root',
      targetPath: 'src/auth.ts',
      targetSymbol: 'verifyUser',
      targetContract: 'AuthContractV2',
    });
    assert.equal(sub.ok, true);

    await orch1.flushWorkforceState();

    // Simulate full process restart with a brand new orchestrator sharing the same durable store
    const orch2 = new MultiAgentOrchestrator({ store });
    const hydrated = await orch2.hydrateWorkforceState();
    assert.equal(hydrated.repoIndexes, 1);
    assert.equal(hydrated.tasks, 2);
    assert.equal(hydrated.swarms, 1);
    assert.equal(hydrated.blackboardEntries, 2);
    assert.equal(hydrated.outboxEvents, 2);
    assert.equal(hydrated.messageReceipts, 1);
    assert.equal(hydrated.subscriptions, 1);

    // Verify repo index & symbol hydration + owner isolation
    const reIdx = orch2.repoIndex.getIndex('owner-a', 'repo/alpha');
    assert.ok(reIdx);
    assert.equal(reIdx.status, 'stale');
    assert.equal(orch2.repoIndex.getIndex('owner-b', 'repo/alpha'), null);
    assert.ok(orch2.repoIndex.searchSymbols({ ownerId: 'owner-a', repoKey: 'repo/alpha', query: 'verifyUser' }).length >= 1);

    // Verify hierarchical tasks hydrated + owner isolation
    assert.equal(orch2.allocator.getTask('owner-a', 't_root')?.status, 'RUNNING');
    assert.equal(orch2.allocator.getTask('owner-a', 't_child')?.depth, 1);
    assert.equal(orch2.allocator.getTask('owner-b', 't_root'), null);

    // Verify swarm hydrated including memberHistory & requestedRoleIds
    const reSwarm = orch2.swarms.getSwarm('owner-a', prop.swarm.swarmId);
    assert.ok(reSwarm);
    assert.equal(reSwarm.status, 'active');
    assert.equal(reSwarm.requestedRoleIds.length, 2);
    assert.equal(reSwarm.memberHistory.length, 2);
    assert.equal(orch2.swarms.getSwarm('owner-b', prop.swarm.swarmId), null);

    // Verify blackboard conflict state hydrated
    const reEntries = orch2.blackboard.listEntries({ ownerId: 'owner-a', projectId: 'proj-1' });
    assert.equal(reEntries.length, 2);
    assert.ok(reEntries.every((e) => e.status === 'disputed'));
    assert.equal(orch2.blackboard.listEntries({ ownerId: 'owner-b', projectId: 'proj-1' }).length, 0);

    // Verify outbox monotonic seq, deduplication, and receipts survived restart
    const replay = orch2.outbox.listAfterCursor({ ownerId: 'owner-a' });
    assert.equal(replay.events.length, 2);
    const dedup = orch2.outbox.enqueue({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      eventType: 'task.started',
      payload: { taskId: 't_root' },
      idempotencyKey: 'idem-1',
    });
    assert.equal(dedup.deduplicated, true);
    const ev3 = orch2.outbox.enqueue({
      ownerId: 'owner-a',
      projectId: 'proj-1',
      eventType: 'task.next',
      payload: {},
    });
    assert.ok(ev3.event.seq > ev2.event.seq);
    const receipt = orch2.outbox.getReceipt('owner-a', 'msg-1', 'developer');
    assert.equal(receipt?.deliveryStatus, 'delivered');
    assert.equal(receipt?.processingStatus, 'processed');

    // Verify dependency subscription survived restart and supports unsubscribe deletion
    const subs = orch2.awareness.listSubscriptions({ ownerId: 'owner-a', projectId: 'proj-1' });
    assert.equal(subs.length, 1);
    assert.equal(subs[0]!.targetContract, 'authcontractv2');
    assert.equal(subs[0]!.roleId, 'backend');
    assert.equal(orch2.awareness.unsubscribeDependency('owner-a', subs[0]!.subscriptionId), true);
    await orch2.flushWorkforceState();
    const orch3 = new MultiAgentOrchestrator({ store });
    await orch3.hydrateWorkforceState();
    assert.equal(orch3.awareness.listSubscriptions({ ownerId: 'owner-a', projectId: 'proj-1' }).length, 0);
  });

  it('wires all migration 011-013 Drizzle tables into PostgresMultiAgentStore and startup hydration in server.ts', () => {
    const pgSource = readFileSync('server/multiAgent/store/postgresStore.ts', 'utf8');
    const requiredImports = [
      'repositoryIndexes',
      'repositorySymbols',
      'workforceTasks',
      'taskSwarms',
      'blackboardEntries',
      'workforceOutboxEvents',
      'workforceMessageReceipts',
      'workforceDependencySubscriptions',
    ];
    for (const sym of requiredImports) {
      assert.match(pgSource, new RegExp(`\\b${sym}\\b`), `postgresStore.ts must reference ${sym}`);
    }
    const serverSource = readFileSync('server.ts', 'utf8');
    assert.match(serverSource, /hydrateWorkforceState\(\)/);
  });
});
