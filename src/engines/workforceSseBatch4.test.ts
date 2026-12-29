import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  createMultiAgentRouter,
  type ResolvedCallerIdentity,
} from '../../server/multiAgent/index.ts';
import {
  computeReconnectDelayMs,
  connectWarRoomEventStream,
  createSseParser,
  encodeEventCursor,
  parseSseFrames,
  type WarRoomEventClient,
  type WarRoomHistoryGapPayload,
  type WarRoomStreamReadyPayload,
  type WarRoomStreamStatus,
} from '../features/ai/multiAgent/index.ts';

function startSseTestServer(env: NodeJS.ProcessEnv = { REA_FF_WORKFORCE_V2: 'true', REA_FF_WAR_ROOM_LIVE: 'true' }) {
  const orchestrator = new MultiAgentOrchestrator({
    store: new InMemoryMultiAgentStore(),
    env,
  });
  const app = express();
  app.use(express.json());

  const resolveCaller = (req: express.Request): ResolvedCallerIdentity | null => {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      const token = auth.slice(7).trim();
      if (token.length >= 4) {
        return {
          ownerId: `owner:${token}`,
          email: `${token}@example.test`,
          authMethod: 'firebase',
        };
      }
    }
    return null;
  };

  app.use('/api/ai', createMultiAgentRouter({ orchestrator, resolveCaller, env }));
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    orchestrator,
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Workforce Live SSE Batch 4: Authenticated Streaming, Replay, Gap Detection & Expanded Client', () => {
  it('parses SSE frames incrementally across arbitrary chunk boundaries, CRLF, multi-line data, and comments', () => {
    const frames: ReturnType<typeof parseSseFrames> = [];
    const parser = createSseParser((frame) => frames.push(frame));
    const raw =
      'retry: 2500\r\n\r\n' +
      ': heartbeat\n' +
      'id: cur_1\r\nevent: workforce_event\r\ndata: {"a":1,\r\ndata: "b":2}\r\n\r\n' +
      'event: stream_ready\ndata: {"replayedCount":1}\n\n';

    // Feed 5 bytes at a time to verify boundary safety
    for (let i = 0; i < raw.length; i += 5) {
      parser.push(raw.slice(i, i + 5));
    }

    assert.equal(frames.length, 3);
    assert.equal(frames[0]?.retry, 2500);
    assert.equal(frames[1]?.id, 'cur_1');
    assert.equal(frames[1]?.event, 'workforce_event');
    assert.equal(frames[1]?.data, '{"a":1,\n"b":2}');
    assert.equal(frames[2]?.event, 'stream_ready');
    assert.equal(frames[2]?.data, '{"replayedCount":1}');
  });

  it('computes capped exponential reconnect delays with bounded jitter', () => {
    const d0 = computeReconnectDelayMs(0, { baseMs: 1_000, maxMs: 10_000, jitterRatio: 0.2, randomFn: () => 0.5 });
    const d1 = computeReconnectDelayMs(1, { baseMs: 1_000, maxMs: 10_000, jitterRatio: 0.2, randomFn: () => 0.5 });
    const d5 = computeReconnectDelayMs(5, { baseMs: 1_000, maxMs: 10_000, jitterRatio: 0.2, randomFn: () => 1 });
    assert.equal(d0, 1_000);
    assert.equal(d1, 2_000);
    assert.equal(d5, 10_000);
  });

  it('accurately detects historyGap without falsely flagging caught-up clients', async () => {
    const orch = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const first = await orch.liveStream.publishAndBroadcast({
      ownerId: 'owner_gap',
      projectId: 'proj_gap',
      eventType: 'EVT_1',
      payload: { n: 1 },
    });
    const second = await orch.liveStream.publishAndBroadcast({
      ownerId: 'owner_gap',
      projectId: 'proj_gap',
      eventType: 'EVT_2',
      payload: { n: 2 },
    });

    // Caught up at head -> NO gap!
    const atHead = orch.warRoom.getProjectEvents({
      ownerId: 'owner_gap',
      projectId: 'proj_gap',
      afterCursor: second.event.cursor,
    });
    assert.equal(atHead.events.length, 0);
    assert.equal(atHead.historyGap, false);

    // Older cursor than earliest retained -> TRUE gap!
    const olderCursor = encodeEventCursor({ seq: 0, eventId: 'oevt_0' });
    const behind = orch.warRoom.getProjectEvents({
      ownerId: 'owner_gap',
      projectId: 'proj_gap',
      afterCursor: olderCursor,
    });
    assert.equal(behind.historyGap, true);
    assert.equal(behind.earliestRetainedCursor, first.event.cursor);
    assert.equal(behind.events.length, 2);

    // Unparseable cursor when events exist -> TRUE gap!
    const bad = orch.warRoom.getProjectEvents({
      ownerId: 'owner_gap',
      projectId: 'proj_gap',
      afterCursor: 'corrupted-cursor',
    });
    assert.equal(bad.historyGap, true);
  });

  it('streams authenticated SSE with Authorization Bearer, Last-Event-ID replay, live push, owner isolation, and history_gap warning', async () => {
    const srv = startSseTestServer();
    try {
      // 1. Unauthenticated request is rejected with 401
      const unauth = await fetch(`${srv.baseUrl}/api/ai/projects/proj_a/war-room/stream`);
      assert.equal(unauth.status, 401);

      // Seed 2 events for owner:alice/proj_a and 1 for owner:bob/proj_a
      const e1 = await srv.orchestrator.liveStream.publishAndBroadcast({
        ownerId: 'owner:alice',
        projectId: 'proj_a',
        eventType: 'TASK_STARTED',
        payload: { idx: 1 },
      });
      const e2 = await srv.orchestrator.liveStream.publishAndBroadcast({
        ownerId: 'owner:alice',
        projectId: 'proj_a',
        eventType: 'TASK_DONE',
        payload: { idx: 2 },
      });
      await srv.orchestrator.liveStream.publishAndBroadcast({
        ownerId: 'owner:bob',
        projectId: 'proj_a',
        eventType: 'OTHER_OWNER',
        payload: { secret: true },
      });

      // 2. Connect with Authorization Bearer + Last-Event-ID = e1.cursor -> should replay ONLY e2, then receive live e3
      const abort = new AbortController();
      const res = await fetch(`${srv.baseUrl}/api/ai/projects/proj_a/war-room/stream`, {
        headers: {
          Authorization: 'Bearer alice',
          'Last-Event-ID': e1.event.cursor,
        },
        signal: abort.signal,
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
      assert.equal(res.headers.get('x-accel-buffering'), 'no');
      assert.ok(res.body);

      const received: ReturnType<typeof parseSseFrames> = [];
      const parser = createSseParser((f) => received.push(f));
      const decoder = new TextDecoder();
      const reader = res.body.getReader();

      const readUntil = async (predicate: () => boolean) => {
        const deadline = Date.now() + 3_000;
        while (!predicate() && Date.now() < deadline) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) parser.push(decoder.decode(value, { stream: true }));
        }
      };

      await readUntil(() => received.some((f) => f.event === 'stream_ready'));

      const replayedEvents = received.filter((f) => f.event === 'workforce_event');
      assert.equal(replayedEvents.length, 1);
      assert.equal((JSON.parse(replayedEvents[0]!.data) as WarRoomEventClient).eventId, e2.event.eventId);

      // Push live event for alice AND bob/other project; alice should ONLY receive her proj_a event
      await srv.orchestrator.liveStream.publishAndBroadcast({
        ownerId: 'owner:bob',
        projectId: 'proj_a',
        eventType: 'BOB_LIVE',
        payload: {},
      });
      await srv.orchestrator.liveStream.publishAndBroadcast({
        ownerId: 'owner:alice',
        projectId: 'proj_other',
        eventType: 'OTHER_PROJ',
        payload: {},
      });
      const e3 = await srv.orchestrator.liveStream.publishAndBroadcast({
        ownerId: 'owner:alice',
        projectId: 'proj_a',
        eventType: 'LIVE_PUSH',
        payload: { idx: 3 },
      });

      await readUntil(() =>
        received.some(
          (f) =>
            f.event === 'workforce_event' &&
            (JSON.parse(f.data) as WarRoomEventClient).eventId === e3.event.eventId,
        ),
      );

      const allAliceEvents = received
        .filter((f) => f.event === 'workforce_event')
        .map((f) => JSON.parse(f.data) as WarRoomEventClient);
      assert.deepEqual(
        allAliceEvents.map((e) => e.eventId),
        [e2.event.eventId, e3.event.eventId],
      );

      abort.abort();
      reader.releaseLock();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(srv.orchestrator.liveStream.getActiveSubscriberCount('owner:alice'), 0);

      // 3. Connect with evicted/older cursor -> receives history_gap event
      const gapAbort = new AbortController();
      const gapRes = await fetch(`${srv.baseUrl}/api/ai/projects/proj_a/war-room/stream`, {
        headers: {
          Authorization: 'Bearer alice',
          'Last-Event-ID': encodeEventCursor({ seq: 0, eventId: 'oevt_0' }),
        },
        signal: gapAbort.signal,
      });
      assert.equal(gapRes.status, 200);
      const gapFrames: ReturnType<typeof parseSseFrames> = [];
      const gapParser = createSseParser((f) => gapFrames.push(f));
      const gapReader = gapRes.body!.getReader();
      const gapDeadline = Date.now() + 2_000;
      while (!gapFrames.some((f) => f.event === 'stream_ready') && Date.now() < gapDeadline) {
        const { done, value } = await gapReader.read();
        if (done) break;
        if (value) gapParser.push(decoder.decode(value, { stream: true }));
      }
      assert.ok(gapFrames.some((f) => f.event === 'history_gap'));
      const readyPayload = JSON.parse(
        gapFrames.find((f) => f.event === 'stream_ready')!.data,
      ) as WarRoomStreamReadyPayload;
      assert.equal(readyPayload.historyGap, true);
      gapAbort.abort();
      gapReader.releaseLock();
    } finally {
      await srv.close();
    }
  });

  it('reconnects with Last-Event-ID, deduplicates overlapping events, forwards history_gap, and stops on fatal 401', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const encoder = new TextEncoder();
    let callCount = 0;

    const makeStream = (chunks: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) controller.enqueue(encoder.encode(c));
          controller.close();
        },
      });

    const mockFetch: typeof fetch = async (_url, init) => {
      callCount += 1;
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenHeaders.push({ ...hdrs });

      if (callCount === 1) {
        return new Response(
          makeStream([
            `id: cur_1\nevent: workforce_event\ndata: ${JSON.stringify({
              eventId: 'ev_1',
              seq: 1,
              cursor: 'cur_1',
              ownerId: 'o1',
              projectId: 'p1',
              runId: null,
              taskId: null,
              eventType: 'A',
              payload: {},
              deliveryStatus: 'published',
              createdAt: '2026-12-29T00:00:00.000Z',
            })}\n\n`,
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }

      if (callCount === 2) {
        return new Response(
          makeStream([
            `event: history_gap\ndata: ${JSON.stringify({
              afterCursor: 'cur_1',
              earliestRetainedCursor: 'cur_1',
              reason: 'Simulated gap',
            })}\n\n`,
            // Overlapping duplicate ev_1 + new ev_2
            `id: cur_1\nevent: workforce_event\ndata: ${JSON.stringify({
              eventId: 'ev_1',
              seq: 1,
              cursor: 'cur_1',
              ownerId: 'o1',
              projectId: 'p1',
              runId: null,
              taskId: null,
              eventType: 'A',
              payload: {},
              deliveryStatus: 'published',
              createdAt: '2026-12-29T00:00:00.000Z',
            })}\n\n`,
            `id: cur_2\nevent: workforce_event\ndata: ${JSON.stringify({
              eventId: 'ev_2',
              seq: 2,
              cursor: 'cur_2',
              ownerId: 'o1',
              projectId: 'p1',
              runId: null,
              taskId: null,
              eventType: 'B',
              payload: {},
              deliveryStatus: 'published',
              createdAt: '2026-12-29T00:00:01.000Z',
            })}\n\n`,
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }

      return new Response('Unauthorized', { status: 401 });
    };

    const events: WarRoomEventClient[] = [];
    const gaps: WarRoomHistoryGapPayload[] = [];
    const statuses: WarRoomStreamStatus[] = [];
    let fatalHit = false;

    const handle = connectWarRoomEventStream({
      endpoint: '/api/ai/projects/p1/war-room/stream',
      getAuthToken: async () => 'tok_secret_123',
      fetchImpl: mockFetch,
      baseReconnectMs: 100,
      maxReconnectMs: 200,
      randomFn: () => 0.5,
      onStatus: (s) => statuses.push(s),
      onEvent: (ev) => events.push(ev),
      onHistoryGap: (g) => gaps.push(g),
      onError: (_err, fatal) => {
        if (fatal) fatalHit = true;
      },
    });

    const deadline = Date.now() + 2_000;
    while (!fatalHit && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    handle.close();

    assert.equal(callCount, 3);
    assert.equal(seenHeaders[0]?.Authorization, 'Bearer tok_secret_123');
    assert.equal(seenHeaders[0]?.['Last-Event-ID'], undefined);
    assert.equal(seenHeaders[1]?.['Last-Event-ID'], 'cur_1');
    assert.equal(seenHeaders[2]?.['Last-Event-ID'], 'cur_2');
    assert.deepEqual(
      events.map((e) => e.eventId),
      ['ev_1', 'ev_2'],
    );
    assert.equal(gaps.length, 1);
    assert.equal(fatalHit, true);
    assert.ok(statuses.includes('reconnecting'));
    assert.ok(statuses.includes('error'));
    assert.equal(handle.getLastCursor(), 'cur_2');
  });
});
