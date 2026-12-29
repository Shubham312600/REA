import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { AgentMessageBus } from '../../server/multiAgent/messageBus.ts';
import { OutboxPublisher } from '../../server/multiAgent/outboxPublisher.ts';
import { LiveEventStream } from '../../server/multiAgent/liveEventStream.ts';

describe('Workforce Batch 8: Universal Any-to-Any Message Bus, Outbox & Live Stream', () => {
  it('supports permission-scoped any-to-any messaging with idempotency deduplication and redaction', () => {
    const store = new InMemoryMultiAgentStore();
    const bus = new AgentMessageBus(store);

    const denied = bus.publishAnyToAny({
      ownerId: 'owner_a',
      fromIdentity: 'worker:float_1',
      toIdentity: 'core:lead',
      messageType: 'PROPOSAL',
      payload: { summary: 'Unauthorized' },
      senderAllowed: false,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.code, 'PERMISSION_DENIED');

    const first = bus.publishAnyToAny({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      fromIdentity: 'role:android',
      toIdentity: 'role:security_regression_review',
      messageType: 'REVIEW_REQUEST',
      payload: { summary: 'Check manifest', apiKey: 'secret-value' },
      idempotencyKey: 'idem_123',
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.deduplicated, false);
    assert.equal(first.message.schemaVersion, 1);
    assert.notEqual(first.message.payload['apiKey'], 'secret-value');

    const dup = bus.publishAnyToAny({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      fromIdentity: 'role:android',
      toIdentity: 'role:security_regression_review',
      messageType: 'REVIEW_REQUEST',
      payload: { summary: 'Check manifest retry' },
      idempotencyKey: 'idem_123',
    });
    assert.equal(dup.ok, true);
    if (!dup.ok) return;
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.message.messageId, first.message.messageId);

    // Owner isolation
    assert.equal(bus.getAnyToAnyInbox('owner_b', 'role:security_regression_review').length, 0);
    assert.equal(bus.getAnyToAnyInbox('owner_a', 'role:security_regression_review').length, 1);
  });

  it('deduplicates outbox events, retries with backoff, moves exhausted events to dead-letter, and replays safely', async () => {
    const outbox = new OutboxPublisher();
    const baseMs = Date.parse('2026-12-29T14:00:00.000Z');

    const e1 = outbox.enqueue({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      eventType: 'TASK_CREATED',
      payload: { taskId: 't1' },
      idempotencyKey: 'evt_idem_1',
      maxAttempts: 2,
      nowIso: new Date(baseMs).toISOString(),
    });
    assert.equal(e1.deduplicated, false);

    const e1Dup = outbox.enqueue({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      eventType: 'TASK_CREATED',
      payload: { taskId: 't1' },
      idempotencyKey: 'evt_idem_1',
    });
    assert.equal(e1Dup.deduplicated, true);
    assert.equal(e1Dup.event.eventId, e1.event.eventId);

    // First failure -> retrying
    const fail1 = await outbox.publishPending({
      ownerId: 'owner_a',
      nowMs: baseMs,
      handler: () => {
        throw new Error('transient network fault');
      },
    });
    assert.equal(fail1.retrying, 1);
    assert.equal(outbox.listDeadLetters('owner_a').length, 0);

    // Second failure after backoff -> dead_letter
    const fail2 = await outbox.publishPending({
      ownerId: 'owner_a',
      nowMs: baseMs + 5_000,
      handler: () => {
        throw new Error('permanent fault');
      },
    });
    assert.equal(fail2.deadLettered, 1);
    assert.equal(outbox.listDeadLetters('owner_a').length, 1);

    // Replay dead letter -> publishes cleanly
    const replayed = outbox.replayDeadLetter('owner_a', e1.event.eventId, new Date(baseMs + 10_000).toISOString());
    assert.ok(replayed);
    const okRun = await outbox.publishPending({
      ownerId: 'owner_a',
      nowMs: baseMs + 10_000,
      handler: () => {
        // success
      },
    });
    assert.equal(okRun.published, 1);
    assert.equal(outbox.listDeadLetters('owner_a').length, 0);
  });

  it('tracks delivery and processing acknowledgements separately', () => {
    const outbox = new OutboxPublisher();
    const delivered = outbox.recordDeliveryReceipt({
      ownerId: 'owner_a',
      messageId: 'amsg_1',
      recipientId: 'role:frontend',
      status: 'delivered',
    });
    assert.equal(delivered.deliveryStatus, 'delivered');
    assert.equal(delivered.processingStatus, 'pending');
    assert.ok(delivered.deliveredAt);
    assert.equal(delivered.processedAt, null);

    const processed = outbox.recordProcessingReceipt({
      ownerId: 'owner_a',
      messageId: 'amsg_1',
      recipientId: 'role:frontend',
      status: 'processed',
    });
    assert.equal(processed.deliveryStatus, 'delivered');
    assert.equal(processed.processingStatus, 'processed');
    assert.ok(processed.processedAt);
  });

  it('replays missed events by monotonic EventCursor and isolates subscriber disconnects', async () => {
    const outbox = new OutboxPublisher();
    const stream = new LiveEventStream(outbox);

    const seenA: string[] = [];
    const seenB: string[] = [];
    const subA = stream.subscribe({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      onEvent: (ev) => seenA.push(ev.eventId),
    });
    const subBroken = stream.subscribe({
      ownerId: 'owner_a',
      onEvent: () => {
        throw new Error('client disconnected');
      },
    });
    const subB = stream.subscribe({
      ownerId: 'owner_b',
      projectId: 'proj_1',
      onEvent: (ev) => seenB.push(ev.eventId),
    });
    assert.equal(subA.ok && subBroken.ok && subB.ok, true);

    const pub1 = await stream.publishAndBroadcast({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      eventType: 'E1',
      payload: { n: 1 },
    });
    const pub2 = await stream.publishAndBroadcast({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      eventType: 'E2',
      payload: { n: 2 },
    });

    assert.deepEqual(seenA, [pub1.event.eventId, pub2.event.eventId]);
    assert.deepEqual(seenB, []); // owner_b isolated!

    // Broken subscriber auto-evicted without disrupting owner_a stream
    assert.equal(stream.getActiveSubscriberCount('owner_a'), 1);

    // Cursor replay returns strictly events after pub1.cursor
    const replay = outbox.listAfterCursor({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      afterCursor: pub1.event.cursor,
    });
    assert.deepEqual(replay.events.map((e) => e.eventId), [pub2.event.eventId]);
    assert.equal(replay.nextCursor, pub2.event.cursor);
    assert.equal(replay.hasMore, false);
  });
});
