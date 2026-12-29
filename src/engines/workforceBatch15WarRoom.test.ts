import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AlertAggregator } from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';

describe('Batch 15 — War Room Backend Read-Models, Presence, Alerts & API Surface', () => {
  it('deduplicates repeated alerts, escalates severity, redacts secrets, and keeps ack != resolve', () => {
    const agg = new AlertAggregator();
    const first = agg.recordAlert({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      dedupKey: 'lease_expiry:src/app.ts',
      category: 'lease_expiry',
      severity: 'warning',
      title: 'Lease expired on src/app.ts',
      message: 'Worker stalled token=AIzaSyDummyKeyForAlertRedaction1234',
    });
    assert.ok(first);
    assert.equal(first.deduplicated, false);
    assert.equal(first.alert.occurrenceCount, 1);
    assert.equal(first.alert.message.includes('AIzaSyDummyKeyForAlertRedaction1234'), false);

    // Second occurrence with higher severity groups into same alert
    const second = agg.recordAlert({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      dedupKey: 'lease_expiry:src/app.ts',
      category: 'lease_expiry',
      severity: 'critical',
      title: 'Lease expired repeatedly on src/app.ts',
      message: 'Reassignment blocked until fenced.',
    });
    assert.ok(second);
    assert.equal(second.deduplicated, true);
    assert.equal(second.alert.alertId, first.alert.alertId);
    assert.equal(second.alert.occurrenceCount, 2);
    assert.equal(second.alert.severity, 'critical');

    // Acknowledge does NOT resolve the alert
    const acked = agg.acknowledgeAlert({
      ownerId: 'owner-1',
      alertId: first.alert.alertId,
      actorId: 'alice',
    });
    assert.equal(acked.ok, true);
    if (acked.ok) {
      assert.equal(acked.alert.status, 'acknowledged');
      assert.equal(acked.alert.resolvedAt, null);
    }

    // Owner isolation enforced
    const crossResolve = agg.resolveAlert({
      ownerId: 'owner-2',
      alertId: first.alert.alertId,
      actorId: 'mallory',
    });
    assert.equal(crossResolve.ok, false);
    if (!crossResolve.ok) assert.equal(crossResolve.code, 'OWNER_MISMATCH');

    // Resolving records actor & note
    const resolved = agg.resolveAlert({
      ownerId: 'owner-1',
      alertId: first.alert.alertId,
      actorId: 'alice',
      resolutionNote: 'Lease reconciled and worker fenced.',
    });
    assert.equal(resolved.ok, true);
    if (resolved.ok) {
      assert.equal(resolved.alert.status, 'resolved');
      assert.equal(resolved.alert.resolvedBy, 'alice');
    }

    // Disabled category suppresses new alerts
    agg.configureRule({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      category: 'queue_saturation',
      enabled: false,
      severity: 'warning',
    });
    const suppressed = agg.recordAlert({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      dedupKey: 'queue:main',
      category: 'queue_saturation',
      severity: 'warning',
      title: 'Queue high',
      message: 'Depth 90%',
    });
    assert.equal(suppressed, null);
  });

  it('returns an honest empty snapshot on inactive projects with zero synthetic messages or edges', async () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const snapshot = await orchestrator.warRoom.getProjectSnapshot({
      ownerId: 'owner-1',
      projectId: 'inactive-proj',
    });

    assert.equal(snapshot.isEmpty, true);
    assert.ok(snapshot.emptyNotice?.includes('real persisted backend records'));
    assert.deepEqual(snapshot.conversations, []);
    assert.deepEqual(snapshot.communicationEdges, []);
    assert.deepEqual(snapshot.recentEvents, []);
    assert.equal(snapshot.metrics.messagesTotal, 0);
    assert.equal(snapshot.metrics.tasksTotal, 0);
  });

  it('distinguishes live, stale, and offline worker presence based on real heartbeat timestamps', async () => {
    const nowMs = Date.parse('2026-12-29T12:00:00.000Z');
    const store = new InMemoryMultiAgentStore();
    await store.upsertWorker({
      workerId: 'w_live',
      ownerId: 'owner-1',
      poolKind: 'department',
      homeDepartment: 'engineering',
      currentDepartment: 'engineering',
      currentRoleId: 'backend_engineer',
      currentRunId: null,
      currentTaskId: null,
      activeModelSessionId: null,
      presenceState: 'working',
      contextEpoch: 1,
      lastHeartbeatAt: new Date(nowMs - 10_000).toISOString(),
      metadata: {},
      createdAt: new Date(nowMs - 60_000).toISOString(),
      updatedAt: new Date(nowMs - 10_000).toISOString(),
    });
    await store.upsertWorker({
      workerId: 'w_stale',
      ownerId: 'owner-1',
      poolKind: 'floating',
      homeDepartment: null,
      currentDepartment: 'qa',
      currentRoleId: 'qa_engineer',
      currentRunId: null,
      currentTaskId: null,
      activeModelSessionId: null,
      presenceState: 'working',
      contextEpoch: 1,
      lastHeartbeatAt: new Date(nowMs - 180_000).toISOString(),
      metadata: {},
      createdAt: new Date(nowMs - 300_000).toISOString(),
      updatedAt: new Date(nowMs - 180_000).toISOString(),
    });
    await store.upsertWorker({
      workerId: 'w_offline',
      ownerId: 'owner-1',
      poolKind: 'floating',
      homeDepartment: null,
      currentDepartment: null,
      currentRoleId: null,
      currentRunId: null,
      currentTaskId: null,
      activeModelSessionId: null,
      presenceState: 'idle',
      contextEpoch: 1,
      lastHeartbeatAt: null,
      metadata: {},
      createdAt: new Date(nowMs - 300_000).toISOString(),
      updatedAt: new Date(nowMs - 300_000).toISOString(),
    });

    const orchestrator = new MultiAgentOrchestrator({ store });
    const nodes = await orchestrator.warRoom.getProjectPresence({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      nowMs,
      staleAfterMs: 60_000,
    });

    assert.equal(nodes.find((n) => n.nodeId === 'w_live')?.dataFreshness, 'live');
    assert.equal(nodes.find((n) => n.nodeId === 'w_stale')?.dataFreshness, 'stale');
    assert.equal(nodes.find((n) => n.nodeId === 'w_offline')?.dataFreshness, 'offline');
    assert.equal(nodes.find((n) => n.nodeId === 'w_offline')?.presenceState, 'offline');
  });

  it('builds communication edges strictly from real messages, replays events by cursor, and redacts exports', async () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });

    const msg = orchestrator.messageBus.publishAnyToAny({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      fromIdentity: 'human:alice',
      toIdentity: 'lead',
      messageType: 'human_message',
      correlationId: 'conv_alpha',
      payload: {
        text: 'Check status token=AIzaSyDummyKeyForExportRedaction12',
        isHumanMessage: true,
        canApproveOrExecuteTools: false,
      },
    });
    assert.equal(msg.ok, true);

    await orchestrator.liveStream.publishAndBroadcast({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      eventType: 'TASK_UPDATED',
      payload: { taskId: 't-1', secret: 'AIzaSyDummyKeyForEventRedaction123' },
    });

    const edges = orchestrator.warRoom.getCommunicationEdges('owner-1', 'proj-1');
    assert.equal(edges.length, 1);
    assert.equal(edges[0]?.from, 'human:alice');
    assert.equal(edges[0]?.to, 'lead');

    const convs = orchestrator.messageBus.listConversations({ ownerId: 'owner-1', projectId: 'proj-1' });
    assert.equal(convs.length, 1);
    assert.equal(convs[0]?.conversationId, 'conv_alpha');

    const convMsgs = orchestrator.messageBus.getConversationMessages('owner-1', 'conv_alpha');
    assert.equal(convMsgs.length, 1);
    assert.equal(convMsgs[0]?.payload.canApproveOrExecuteTools, false);

    // Owner isolation on conversations & export
    assert.deepEqual(orchestrator.messageBus.getConversationMessages('owner-2', 'conv_alpha'), []);

    const page1 = orchestrator.warRoom.getProjectEvents({ ownerId: 'owner-1', projectId: 'proj-1', limit: 10 });
    assert.equal(page1.events.length, 1);
    const page2 = orchestrator.warRoom.getProjectEvents({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      afterCursor: page1.nextCursor,
      limit: 10,
    });
    assert.equal(page2.events.length, 0);

    const exported = await orchestrator.warRoom.buildRedactedExport({ ownerId: 'owner-1', projectId: 'proj-1' });
    assert.equal(exported.redacted, true);
    const serialized = JSON.stringify(exported.snapshot);
    assert.equal(serialized.includes('AIzaSyDummyKeyForExportRedaction12'), false);
    assert.equal(serialized.includes('AIzaSyDummyKeyForEventRedaction123'), false);
  });

  it('registers all Spec 29.11 War Room, presence, conversation, and alert routes on MultiAgentRouter', () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('GET /projects/:projectId/war-room/snapshot'));
    assert.ok(routes.includes('GET /projects/:projectId/war-room/events'));
    assert.ok(routes.includes('GET /projects/:projectId/war-room/metrics'));
    assert.ok(routes.includes('GET /projects/:projectId/war-room/export'));
    assert.ok(routes.includes('GET /projects/:projectId/agents/presence'));
    assert.ok(routes.includes('GET /projects/:projectId/conversations'));
    assert.ok(routes.includes('GET /conversations/:conversationId/messages'));
    assert.ok(routes.includes('POST /conversations/:conversationId/messages'));
    assert.ok(routes.includes('GET /projects/:projectId/war-room/alerts'));
    assert.ok(routes.includes('POST /projects/:projectId/war-room/alerts/:alertId/acknowledge'));
    assert.ok(routes.includes('POST /projects/:projectId/war-room/alerts/:alertId/resolve'));
    assert.ok(routes.includes('GET /projects/:projectId/war-room/alert-rules'));
    assert.ok(routes.includes('POST /projects/:projectId/war-room/alert-rules'));
  });
});
